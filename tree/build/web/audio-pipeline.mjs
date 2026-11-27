import {
    canUseSharedAudioRing,
    createSharedAudioRing,
    isSharedAudioRing,
    resetSharedAudioRing,
    sharedAudioRingStatus,
    writeSharedAudioSamples
} from './shared-audio-ring.mjs';

const DEFAULT_SAMPLE_RATE = 48000;
const DEFAULT_CHANNELS = 2;
const DEFAULT_BUFFER_SECONDS = 0.16;
const WORKLET_BUFFER_SECONDS = 0.5;
const SHARED_RING_SECONDS = 1;
const MIN_BUFFER_FRAMES = 4096;
const SCRIPT_REFILL_TARGET_SECONDS = 0.08;
const WORKLET_REFILL_TARGET_SECONDS = 0.24;
const WORKLET_PROCESSOR_PATH = './audio-worklet-processor.mjs';
const MAX_DIAGNOSTICS = 64;

function defaultBufferLimit(sampleRate, channels, seconds = DEFAULT_BUFFER_SECONDS) {
    const frames = Math.max(MIN_BUFFER_FRAMES, Math.round(sampleRate * seconds));
    return frames * Math.max(1, channels);
}

function toFloat32Array(samples) {
    if (samples instanceof Float32Array) {
        return new Float32Array(samples);
    }
    if (ArrayBuffer.isView(samples)) {
        return Float32Array.from(samples);
    }
    if (samples instanceof ArrayBuffer) {
        return new Float32Array(samples.slice(0));
    }
    if (Array.isArray(samples)) {
        return Float32Array.from(samples);
    }
    return new Float32Array();
}

function createBrowserAudioContext() {
    const AudioContextCtor = globalThis.AudioContext || globalThis.webkitAudioContext;
    if (typeof AudioContextCtor !== 'function') {
        return null;
    }
    try {
        return new AudioContextCtor({
            sampleRate: DEFAULT_SAMPLE_RATE,
            latencyHint: 'interactive'
        });
    } catch {
        return new AudioContextCtor();
    }
}

function stampWorkletUrl(path) {
    const url = new URL(path, import.meta.url);
    const self = new URL(import.meta.url);
    const stamp = self.searchParams.get('stamp') || self.searchParams.get('v');
    if (stamp) {
        url.searchParams.set('stamp', stamp);
    }
    return url.href;
}

export class ViceWebAudioPipeline {
    constructor(options = {}) {
        this.sampleRate = Number.isFinite(options.sampleRate) && options.sampleRate > 0 ? Math.trunc(options.sampleRate) : DEFAULT_SAMPLE_RATE;
        this.channels = Number.isFinite(options.channels) && options.channels > 0 ? Math.trunc(options.channels) : DEFAULT_CHANNELS;
        this.explicitBufferLimit = Number.isFinite(options.bufferLimit) && options.bufferLimit > 0;
        this.bufferLimit = this.explicitBufferLimit ? Math.trunc(options.bufferLimit) : defaultBufferLimit(this.sampleRate, this.channels);
        this.volume = Number.isFinite(options.volume) ? Math.min(1, Math.max(0, options.volume)) : 1;
        this.muted = Boolean(options.muted);
        this.context = options.context || null;
        this.ownsContext = false;
        this.workletNode = options.workletNode || null;
        this.processorNode = options.processorNode || null;
        this.gainNode = options.gainNode || null;
        this.queue = [];
        this.queuedSamples = 0;
        this.workletQueuedSamples = 0;
        this.workletUnderruns = 0;
        this.workletDroppedSamples = 0;
        this.underruns = 0;
        this.overruns = 0;
        this.droppedSamples = 0;
        this.totalSamples = 0;
        this.active = false;
        this.unlocked = false;
        this.preferAudioWorklet = options.preferAudioWorklet !== false;
        this.preferSharedAudioRing = Boolean(options.preferSharedAudioRing);
        this.preferDirectWorkerAudio = options.preferDirectWorkerAudio !== false;
        this.workletRefillTargetSeconds = Number.isFinite(options.workletRefillTargetSeconds)
            && options.workletRefillTargetSeconds > 0
            ? options.workletRefillTargetSeconds
            : WORKLET_REFILL_TARGET_SECONDS;
        this.workerAudioPort = null;
        this.directWorkerAudio = false;
        this.sharedAudioRing = isSharedAudioRing(options.sharedAudioRing)
            ? options.sharedAudioRing
            : (this.preferSharedAudioRing && canUseSharedAudioRing()
                ? createSharedAudioRing({
                    sampleRate: this.sampleRate,
                    channels: this.channels,
                    seconds: options.sharedAudioSeconds || SHARED_RING_SECONDS
                })
                : null);
        this.outputMode = this.workletNode ? (this.sharedAudioRing ? 'shared-worklet' : 'worklet') : 'none';
        this.workletProcessorPath = options.workletProcessorPath || WORKLET_PROCESSOR_PATH;
        this.refillCallback = typeof options.refillCallback === 'function' ? options.refillCallback : null;
        this.refilling = false;
        this.diagnostics = [];
        if (this.workletNode) {
            this.installWorkletMessageHandler(this.workletNode);
            this.createWorkerAudioChannel(this.workletNode);
            this.configureBufferLimitForMode(this.outputMode);
        }
    }

    async unlock(context = this.context) {
        if (context) {
            if (context !== this.context && (this.workletNode || this.processorNode || this.gainNode)) {
                this.release();
            }
            if (context !== this.context) {
                this.ownsContext = false;
            }
            this.context = context;
        }
        if (!this.context) {
            this.context = createBrowserAudioContext();
            this.ownsContext = Boolean(this.context);
        }
        if (this.context && Number.isFinite(this.context.sampleRate) && this.context.sampleRate > 0) {
            this.sampleRate = Math.trunc(this.context.sampleRate);
        }
        await this.connectOutput();
        this.postWorkletConfig();
        if (this.context && typeof this.context.resume === 'function') {
            await this.context.resume();
        }
        this.unlocked = true;
        this.active = true;
        return this.status();
    }

    pause() {
        this.active = false;
        if (this.context && typeof this.context.suspend === 'function') {
            this.context.suspend();
        }
        return this.status();
    }

    release() {
        this.active = false;
        this.unlocked = false;
        this.refillCallback = null;
        this.refilling = false;
        if (this.workletNode) {
            this.postWorkletMessage({ type: 'destroy' });
            if (this.workletNode.port) {
                this.workletNode.port.onmessage = null;
                this.workletNode.port.close?.();
            }
            this.workletNode.disconnect?.();
        }
        if (this.processorNode) {
            this.processorNode.onaudioprocess = null;
            this.processorNode.disconnect?.();
        }
        this.gainNode?.disconnect?.();
        this.workerAudioPort?.close?.();
        this.workerAudioPort = null;
        this.workletNode = null;
        this.processorNode = null;
        this.gainNode = null;
        this.directWorkerAudio = false;
        this.outputMode = 'none';
        this.queue = [];
        this.queuedSamples = 0;
        this.workletQueuedSamples = 0;
        if (this.sharedAudioRing) {
            resetSharedAudioRing(this.sharedAudioRing);
        }
        const context = this.context;
        this.context = null;
        if (context && context.state === 'running' && typeof context.suspend === 'function') {
            Promise.resolve(context.suspend()).catch(() => {});
        }
        return this.status();
    }

    async destroy() {
        const context = this.context;
        const closeContext = this.ownsContext;
        this.release();
        this.ownsContext = false;
        if (closeContext && context && context.state !== 'closed' && typeof context.close === 'function') {
            await context.close();
        }
        return this.status();
    }

    resume() {
        if (this.unlocked) {
            this.active = true;
        }
        if (this.context && typeof this.context.resume === 'function') {
            this.context.resume();
        }
        return this.status();
    }

    async connectOutput() {
        if (!this.context || this.workletNode || this.processorNode) {
            return;
        }
        if (this.preferAudioWorklet && await this.connectAudioWorklet()) {
            return;
        }
        this.connectScriptProcessor();
    }

    async connectAudioWorklet() {
        const AudioWorkletNodeCtor = globalThis.AudioWorkletNode;
        if (!this.context.audioWorklet || typeof this.context.audioWorklet.addModule !== 'function' || typeof AudioWorkletNodeCtor !== 'function') {
            return false;
        }
        try {
            await this.context.audioWorklet.addModule(stampWorkletUrl(this.workletProcessorPath));
            const outputChannels = Math.max(1, Math.min(this.channels, DEFAULT_CHANNELS));
            const node = new AudioWorkletNodeCtor(this.context, 'vice-web-audio-processor', {
                numberOfInputs: 0,
                numberOfOutputs: 1,
                outputChannelCount: [outputChannels],
                processorOptions: {
                    sampleRate: this.sampleRate,
                    channels: this.channels,
                    bufferLimit: defaultBufferLimit(this.sampleRate, this.channels, WORKLET_BUFFER_SECONDS),
                    sharedAudioRing: this.sharedAudioRing
                }
            });
            this.workletNode = node;
            this.outputMode = this.sharedAudioRing ? 'shared-worklet' : 'worklet';
            this.workletQueuedSamples = 0;
            this.installWorkletMessageHandler(node);
            this.createWorkerAudioChannel(node);
            this.configureBufferLimitForMode(this.outputMode);
            this.connectNodeToDestination(node);
            this.postWorkletConfig();
            return true;
        } catch (error) {
            this.workletNode = null;
            this.outputMode = 'none';
            this.pushDiagnostic({
                channel: 'audio',
                message: `AudioWorklet unavailable: ${error && error.message || error}`,
                severity: 'warning'
            });
            return false;
        }
    }

    connectScriptProcessor() {
        if (!this.context || typeof this.context.createScriptProcessor !== 'function') {
            return false;
        }
        const bufferSize = 1024;
        const outputChannels = Math.max(1, Math.min(this.channels, DEFAULT_CHANNELS));
        const processor = this.context.createScriptProcessor(bufferSize, 0, outputChannels);
        processor.onaudioprocess = (event) => this.processAudio(event);
        this.processorNode = processor;
        this.outputMode = 'script';
        this.configureBufferLimitForMode('script');
        this.connectNodeToDestination(processor);
        return true;
    }

    connectNodeToDestination(node) {
        if (!this.context || !node || typeof node.connect !== 'function') {
            return;
        }
        if (typeof this.context.createGain === 'function') {
            this.gainNode = this.context.createGain();
            this.updateGain();
            node.connect(this.gainNode);
            this.gainNode.connect(this.context.destination);
        } else {
            node.connect(this.context.destination);
        }
    }

    configureBufferLimitForMode(mode = this.outputMode) {
        if (this.explicitBufferLimit) {
            return;
        }
        const seconds = mode === 'worklet' || mode === 'shared-worklet' ? WORKLET_BUFFER_SECONDS : DEFAULT_BUFFER_SECONDS;
        this.bufferLimit = defaultBufferLimit(this.sampleRate, this.channels, seconds);
    }

    installWorkletMessageHandler(node) {
        if (!node || !node.port) {
            return;
        }
        node.port.onmessage = (event) => this.handleWorkletMessage(event && event.data);
    }

    createWorkerAudioChannel(node = this.workletNode) {
        const MessageChannelCtor = globalThis.MessageChannel;
        if (this.sharedAudioRing
            || !this.preferDirectWorkerAudio
            || this.workerAudioPort
            || typeof MessageChannelCtor !== 'function'
            || !node?.port
            || typeof node.port.postMessage !== 'function') {
            return false;
        }
        const channel = new MessageChannelCtor();
        try {
            node.port.postMessage({
                type: 'attach-source-port',
                port: channel.port1
            }, [channel.port1]);
        } catch {
            channel.port1?.close?.();
            channel.port2?.close?.();
            return false;
        }
        this.workerAudioPort = channel.port2;
        this.directWorkerAudio = true;
        return true;
    }

    takeWorkerAudioPort() {
        const port = this.workerAudioPort;
        this.workerAudioPort = null;
        return port;
    }

    handleWorkletMessage(message) {
        if (!message || message.type !== 'status') {
            return;
        }
        const previousUnderruns = this.workletUnderruns;
        const previousDroppedSamples = this.workletDroppedSamples;
        if (Number.isFinite(message.queuedSamples)) {
            this.workletQueuedSamples = Math.max(0, Math.trunc(message.queuedSamples));
        }
        if (Number.isFinite(message.underruns)) {
            this.workletUnderruns = Math.max(0, Math.trunc(message.underruns));
        }
        if (Number.isFinite(message.droppedSamples)) {
            this.workletDroppedSamples = Math.max(0, Math.trunc(message.droppedSamples));
        }
        if (this.workletUnderruns > previousUnderruns) {
            this.pushDiagnostic({
                channel: 'audio',
                message: 'AudioWorklet playback underrun',
                severity: 'warning',
                underruns: this.workletUnderruns - previousUnderruns
            });
        }
        if (this.workletDroppedSamples > previousDroppedSamples) {
            this.overruns += 1;
            this.pushDiagnostic({
                channel: 'audio',
                message: 'AudioWorklet queue exceeded buffer limit',
                severity: 'warning',
                droppedSamples: this.workletDroppedSamples - previousDroppedSamples
            });
        }
        if (this.workletQueuedSamples < this.targetQueuedSamples()) {
            this.refill(0);
        }
    }

    postWorkletConfig() {
        if (!this.isWorkletMode()) {
            return;
        }
        this.postWorkletMessage({
            type: 'config',
            sampleRate: this.sampleRate,
            channels: this.channels,
            bufferLimit: this.bufferLimit,
            sharedAudioRing: this.sharedAudioRing,
            volume: this.gainNode ? 1 : this.volume,
            muted: this.gainNode ? false : this.muted
        });
    }

    postWorkletMessage(message, transfer = []) {
        const port = this.workletNode && this.workletNode.port;
        if (!port || typeof port.postMessage !== 'function') {
            return false;
        }
        try {
            port.postMessage(message, transfer);
        } catch {
            port.postMessage(message);
        }
        return true;
    }

    processAudio(event) {
        const outputBuffer = event && event.outputBuffer;
        if (!outputBuffer || typeof outputBuffer.getChannelData !== 'function') {
            return;
        }
        const frames = outputBuffer.length || 0;
        const outputChannels = outputBuffer.numberOfChannels || this.channels;
        this.refill(frames * this.channels);
        const samples = this.consume(frames * this.channels);
        const gain = this.muted ? 0 : this.volume;
        for (let channel = 0; channel < outputChannels; channel += 1) {
            const out = outputBuffer.getChannelData(channel);
            for (let frame = 0; frame < frames; frame += 1) {
                const sourceIndex = frame * this.channels + Math.min(channel, this.channels - 1);
                out[frame] = (samples[sourceIndex] || 0) * gain;
            }
        }
    }

    updateGain() {
        if (this.gainNode && this.gainNode.gain) {
            this.gainNode.gain.value = this.muted ? 0 : this.volume;
        }
    }

    reset() {
        this.queue = [];
        this.queuedSamples = 0;
        this.workletQueuedSamples = 0;
        this.workletUnderruns = 0;
        this.workletDroppedSamples = 0;
        this.underruns = 0;
        this.overruns = 0;
        this.droppedSamples = 0;
        this.totalSamples = 0;
        if (this.sharedAudioRing) {
            resetSharedAudioRing(this.sharedAudioRing);
        }
        if (this.isWorkletMode()) {
            this.postWorkletMessage({ type: 'reset' });
            this.postWorkletConfig();
        }
        return this.status();
    }

    enqueue(samples, options = {}) {
        let data = toFloat32Array(samples);
        if (data.length === 0) {
            this.underruns += 1;
            this.pushDiagnostic({ channel: 'audio', message: 'empty audio buffer', severity: 'warning' });
            return this.status();
        }
        const sampleRate = Number.isFinite(options.sampleRate) && options.sampleRate > 0 ? Math.trunc(options.sampleRate) : this.sampleRate;
        const channels = Number.isFinite(options.channels) && options.channels > 0 ? Math.trunc(options.channels) : this.channels;
        const changedFormat = sampleRate !== this.sampleRate || channels !== this.channels;
        if (sampleRate !== this.sampleRate) {
            this.sampleRate = sampleRate;
        }
        if (channels !== this.channels) {
            this.channels = channels;
        }
        this.configureBufferLimitForMode();
        if (changedFormat) {
            this.postWorkletConfig();
        }
        if (data.length > this.bufferLimit) {
            const dropped = data.length - this.bufferLimit;
            data = new Float32Array(data.subarray(dropped));
            this.recordAudioDrop(dropped, 'audio input exceeded buffer limit');
        }
        if (this.isSharedRingMode()) {
            const ringStatus = writeSharedAudioSamples(this.sharedAudioRing, data, {
                sampleRate: this.sampleRate,
                channels: this.channels
            });
            this.workletQueuedSamples = ringStatus.queuedSamples;
            this.workletUnderruns = ringStatus.underruns;
            this.workletDroppedSamples = ringStatus.droppedSamples;
            this.totalSamples = ringStatus.totalSamples;
            return this.status();
        }
        if (this.isWorkletMode()) {
            this.totalSamples += data.length;
            this.workletQueuedSamples = Math.min(this.bufferLimit, this.workletQueuedSamples + data.length);
            this.postWorkletMessage(
                { type: 'samples', samples: data, sampleRate: this.sampleRate, channels: this.channels },
                [data.buffer]
            );
            return this.status();
        }
        this.queue.push(data);
        this.queuedSamples += data.length;
        this.totalSamples += data.length;
        this.dropOldest(Math.max(0, this.queuedSamples - this.bufferLimit), 'audio queue exceeded buffer limit');
        return this.status();
    }

    recordAudioDrop(count, message) {
        if (count <= 0) {
            return;
        }
        this.overruns += 1;
        this.droppedSamples += count;
        this.pushDiagnostic({ channel: 'audio', message, severity: 'warning', droppedSamples: count });
    }

    dropOldest(count, message = 'audio queue exceeded buffer limit') {
        let remaining = Number.isFinite(count) && count > 0 ? Math.trunc(count) : 0;
        if (!remaining) {
            return 0;
        }
        const requested = remaining;
        while (remaining > 0 && this.queue.length) {
            const head = this.queue[0];
            const take = Math.min(head.length, remaining);
            if (take === head.length) {
                this.queue.shift();
            } else {
                this.queue[0] = head.subarray(take);
            }
            this.queuedSamples -= take;
            remaining -= take;
        }
        const dropped = requested - remaining;
        this.recordAudioDrop(dropped, message);
        return dropped;
    }

    setRefillCallback(callback) {
        this.refillCallback = typeof callback === 'function' ? callback : null;
        return this.status();
    }

    targetQueueSeconds() {
        return this.isWorkletMode() ? this.workletRefillTargetSeconds : SCRIPT_REFILL_TARGET_SECONDS;
    }

    targetQueuedSamples(minSamples = 0) {
        const minimum = Number.isFinite(minSamples) && minSamples > 0 ? Math.trunc(minSamples) : 0;
        const target = Math.round(this.sampleRate * this.channels * this.targetQueueSeconds());
        return Math.max(minimum * 3, target);
    }

    currentQueuedSamples() {
        if (this.isSharedRingMode()) {
            return sharedAudioRingStatus(this.sharedAudioRing).queuedSamples;
        }
        return this.isWorkletMode() ? this.workletQueuedSamples : this.queuedSamples;
    }

    refill(minSamples = 0) {
        if (!this.refillCallback || this.refilling || !this.unlocked || !this.active) {
            return this.status();
        }
        const minimum = Number.isFinite(minSamples) && minSamples > 0 ? Math.trunc(minSamples) : 0;
        const target = this.targetQueuedSamples(minimum);
        if (this.currentQueuedSamples() >= target) {
            return this.status();
        }
        this.refilling = true;
        try {
            this.refillCallback(Object.freeze({
                queuedSamples: this.currentQueuedSamples(),
                minimumSamples: minimum,
                targetSamples: target,
                sampleRate: this.sampleRate,
                channels: this.channels,
                outputMode: this.outputMode
            }));
        } finally {
            this.refilling = false;
        }
        return this.status();
    }

    consume(count) {
        const wanted = Number.isFinite(count) && count > 0 ? Math.trunc(count) : 0;
        if (!wanted) {
            return new Float32Array();
        }
        const output = new Float32Array(wanted);
        let offset = 0;
        while (offset < wanted && this.queue.length) {
            const head = this.queue[0];
            const take = Math.min(head.length, wanted - offset);
            output.set(head.subarray(0, take), offset);
            offset += take;
            if (take === head.length) {
                this.queue.shift();
            } else {
                this.queue[0] = head.subarray(take);
            }
            this.queuedSamples -= take;
        }
        if (offset < wanted) {
            this.underruns += 1;
            this.pushDiagnostic({ channel: 'audio', message: 'audio consume underrun', severity: 'warning' });
        }
        return output;
    }

    pushDiagnostic(event) {
        this.diagnostics.push(event);
        if (this.diagnostics.length > MAX_DIAGNOSTICS) {
            this.diagnostics.splice(0, this.diagnostics.length - MAX_DIAGNOSTICS);
        }
    }

    setMuted(muted) {
        this.muted = Boolean(muted);
        this.updateGain();
        this.postWorkletConfig();
        return this.status();
    }

    setVolume(volume) {
        if (!Number.isFinite(volume)) {
            throw new TypeError('volume must be a finite number');
        }
        this.volume = Math.min(1, Math.max(0, volume));
        this.updateGain();
        this.postWorkletConfig();
        return this.status();
    }

    isWorkletMode() {
        return (this.outputMode === 'worklet' || this.outputMode === 'shared-worklet') && Boolean(this.workletNode);
    }

    isSharedRingMode() {
        return this.outputMode === 'shared-worklet' && Boolean(this.workletNode) && isSharedAudioRing(this.sharedAudioRing);
    }

    drainDiagnostics() {
        const events = this.diagnostics.slice();
        this.diagnostics.length = 0;
        return events;
    }

    status() {
        const ringStatus = this.isSharedRingMode() ? sharedAudioRingStatus(this.sharedAudioRing) : null;
        if (ringStatus) {
            this.sampleRate = ringStatus.sampleRate || this.sampleRate;
            this.channels = ringStatus.channels || this.channels;
            this.workletQueuedSamples = ringStatus.queuedSamples;
            this.workletUnderruns = ringStatus.underruns;
            this.workletDroppedSamples = ringStatus.droppedSamples;
            this.totalSamples = ringStatus.totalSamples;
            this.bufferLimit = ringStatus.bufferLimit || this.bufferLimit;
        }
        const queuedSamples = this.currentQueuedSamples();
        const underruns = this.underruns + this.workletUnderruns;
        const droppedSamples = this.droppedSamples + this.workletDroppedSamples;
        return Object.freeze({
            sampleRate: this.sampleRate,
            queuedSamples,
            underruns,
            overruns: this.overruns,
            active: this.active && this.unlocked && !this.muted,
            unlocked: this.unlocked,
            muted: this.muted,
            volume: this.volume,
            channels: this.channels,
            totalSamples: this.totalSamples,
            droppedSamples,
            bufferLimit: this.bufferLimit,
            targetQueuedSamples: this.targetQueuedSamples(),
            targetQueueMs: Math.round(this.targetQueueSeconds() * 1000),
            outputMode: this.outputMode,
            worklet: this.isWorkletMode(),
            sharedAudioRing: this.isSharedRingMode(),
            directWorkerAudio: this.directWorkerAudio,
            diagnostics: this.diagnostics.slice()
        });
    }
}

export function createViceWebAudioPipeline(options = {}) {
    return new ViceWebAudioPipeline(options);
}
