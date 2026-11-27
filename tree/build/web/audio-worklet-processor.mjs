const AUDIO_RING_CONTROL = Object.freeze({
    readIndex: 0,
    writeIndex: 1,
    queuedSamples: 2,
    capacity: 3,
    channels: 4,
    sampleRate: 5,
    underruns: 6,
    droppedSamples: 7,
    totalWritten: 8,
    totalRead: 9,
    resets: 10
});

class ViceWebAudioProcessor extends AudioWorkletProcessor {
    constructor(options = {}) {
        super();
        const processorOptions = options.processorOptions || {};
        this.sampleRate = finitePositive(processorOptions.sampleRate, globalThis.sampleRate || 48000);
        this.channels = Math.max(1, Math.trunc(finitePositive(processorOptions.channels, 2)));
        this.bufferLimit = Math.max(128, Math.trunc(finitePositive(processorOptions.bufferLimit, this.sampleRate * this.channels * 0.5)));
        this.volume = finiteUnit(processorOptions.volume, 1);
        this.muted = Boolean(processorOptions.muted);
        this.queue = [];
        this.readOffset = 0;
        this.queuedSamples = 0;
        this.underruns = 0;
        this.droppedSamples = 0;
        this.callbacksSinceStatus = 0;
        this.sharedControl = null;
        this.sharedSamples = null;
        this.sourcePort = null;
        this.frameSamples = new Float32Array(32);
        this.destroyed = false;
        this.configureSharedRing(processorOptions.sharedAudioRing);
        this.port.onmessage = (event) => this.handleMessage(event && event.data);
        this.postStatus();
    }

    handleMessage(message) {
        if (!message || typeof message !== 'object') {
            return;
        }
        if (message.type === 'destroy') {
            this.destroyed = true;
            this.queue = [];
            this.readOffset = 0;
            this.queuedSamples = 0;
            if (this.sourcePort) {
                this.sourcePort.onmessage = null;
                this.sourcePort.close?.();
                this.sourcePort = null;
            }
            this.port.onmessage = null;
            return;
        }
        if (message.type === 'attach-source-port' && message.port) {
            this.sourcePort?.close?.();
            this.sourcePort = message.port;
            this.sourcePort.onmessage = (event) => this.handleMessage(event && event.data);
            this.sourcePort.start?.();
            this.postStatus();
            return;
        }
        if (message.type === 'config') {
            this.sampleRate = finitePositive(message.sampleRate, this.sampleRate);
            this.channels = Math.max(1, Math.trunc(finitePositive(message.channels, this.channels)));
            this.bufferLimit = Math.max(128, Math.trunc(finitePositive(message.bufferLimit, this.bufferLimit)));
            this.volume = finiteUnit(message.volume, this.volume);
            this.muted = Boolean(message.muted);
            this.configureSharedRing(message.sharedAudioRing);
            this.dropOldest(Math.max(0, this.queuedSamples - this.bufferLimit));
            this.postStatus();
            return;
        }
        if (message.type === 'reset') {
            this.queue = [];
            this.readOffset = 0;
            this.queuedSamples = 0;
            this.underruns = 0;
            this.droppedSamples = 0;
            if (this.sharedControl) {
                Atomics.store(this.sharedControl, AUDIO_RING_CONTROL.readIndex, 0);
                Atomics.store(this.sharedControl, AUDIO_RING_CONTROL.writeIndex, 0);
                Atomics.store(this.sharedControl, AUDIO_RING_CONTROL.queuedSamples, 0);
                Atomics.store(this.sharedControl, AUDIO_RING_CONTROL.underruns, 0);
                Atomics.store(this.sharedControl, AUDIO_RING_CONTROL.droppedSamples, 0);
                Atomics.store(this.sharedControl, AUDIO_RING_CONTROL.totalWritten, 0);
                Atomics.store(this.sharedControl, AUDIO_RING_CONTROL.totalRead, 0);
                Atomics.add(this.sharedControl, AUDIO_RING_CONTROL.resets, 1);
            }
            this.postStatus();
            return;
        }
        if (message.type === 'samples') {
            this.sampleRate = finitePositive(message.sampleRate, this.sampleRate);
            this.channels = Math.max(1, Math.trunc(finitePositive(message.channels, this.channels)));
            this.pushSamples(message.samples);
        }
    }

    configureSharedRing(ring) {
        if (typeof SharedArrayBuffer !== 'function' || !ring || !(ring.controlBuffer instanceof SharedArrayBuffer) || !(ring.sampleBuffer instanceof SharedArrayBuffer)) {
            return;
        }
        this.sharedControl = new Int32Array(ring.controlBuffer);
        this.sharedSamples = new Float32Array(ring.sampleBuffer);
        this.bufferLimit = Math.max(128, Atomics.load(this.sharedControl, AUDIO_RING_CONTROL.capacity) - 1);
        this.sampleRate = finitePositive(Atomics.load(this.sharedControl, AUDIO_RING_CONTROL.sampleRate), this.sampleRate);
        this.channels = Math.max(1, Math.trunc(finitePositive(Atomics.load(this.sharedControl, AUDIO_RING_CONTROL.channels), this.channels)));
    }

    pushSamples(samples) {
        let data = samples instanceof Float32Array ? samples : new Float32Array(samples || 0);
        if (!data.length) {
            return;
        }
        if (data.length > this.bufferLimit) {
            const dropped = data.length - this.bufferLimit;
            data = data.subarray(dropped);
            this.droppedSamples += dropped;
        }
        this.queue.push(data);
        this.queuedSamples += data.length;
        this.dropOldest(Math.max(0, this.queuedSamples - this.bufferLimit));
        this.postStatus();
    }

    dropOldest(count) {
        let remaining = Number.isFinite(count) && count > 0 ? Math.trunc(count) : 0;
        while (remaining > 0 && this.queue.length) {
            const head = this.queue[0];
            const available = head.length - this.readOffset;
            const take = Math.min(available, remaining);
            this.readOffset += take;
            this.queuedSamples -= take;
            this.droppedSamples += take;
            remaining -= take;
            if (this.readOffset >= head.length) {
                this.queue.shift();
                this.readOffset = 0;
            }
        }
    }

    popSample() {
        if (this.queuedSamples <= 0 || !this.queue.length) {
            return 0;
        }
        const head = this.queue[0];
        const sample = head[this.readOffset] || 0;
        this.readOffset += 1;
        this.queuedSamples -= 1;
        if (this.readOffset >= head.length) {
            this.queue.shift();
            this.readOffset = 0;
        }
        return sample;
    }

    process(inputs, outputs) {
        if (this.destroyed) {
            return false;
        }
        const output = outputs && outputs[0];
        if (!output || !output.length) {
            return true;
        }
        if (this.sharedControl && this.sharedSamples) {
            return this.processSharedRing(output);
        }
        const outputChannels = output.length;
        const frames = output[0].length;
        const sourceChannels = Math.max(1, this.channels);
        const gain = this.muted ? 0 : this.volume;
        let hadUnderrun = false;
        const frameSampleCount = Math.min(sourceChannels, outputChannels, this.frameSamples.length);
        const frameSamples = this.frameSamples;

        for (let frame = 0; frame < frames; frame += 1) {
            const hadFrame = this.queuedSamples >= sourceChannels;
            for (let channel = 0; channel < sourceChannels; channel += 1) {
                const sample = hadFrame ? this.popSample() : 0;
                if (channel < frameSampleCount) {
                    frameSamples[channel] = sample;
                }
            }
            if (!hadFrame) {
                hadUnderrun = true;
            }
            for (let channel = 0; channel < outputChannels; channel += 1) {
                output[channel][frame] = frameSamples[Math.min(channel, frameSampleCount - 1)] * gain;
            }
        }

        if (hadUnderrun) {
            this.underruns += 1;
        }
        this.callbacksSinceStatus += 1;
        if (hadUnderrun || this.callbacksSinceStatus >= 16) {
            this.postStatus();
        }
        return true;
    }

    processSharedRing(output) {
        const outputChannels = output.length;
        const frames = output[0].length;
        const control = this.sharedControl;
        const samples = this.sharedSamples;
        const capacity = Atomics.load(control, AUDIO_RING_CONTROL.capacity) || samples.length;
        let readIndex = Atomics.load(control, AUDIO_RING_CONTROL.readIndex);
        const writeIndex = Atomics.load(control, AUDIO_RING_CONTROL.writeIndex);
        let queuedSamples = queuedFromIndexes(readIndex, writeIndex, capacity);
        const sourceChannels = Math.max(1, Atomics.load(control, AUDIO_RING_CONTROL.channels) || this.channels);
        const gain = this.muted ? 0 : this.volume;
        let readSamples = 0;
        let hadUnderrun = false;
        const frameSampleCount = Math.min(sourceChannels, outputChannels, this.frameSamples.length);
        const frameSamples = this.frameSamples;

        this.channels = sourceChannels;
        this.sampleRate = finitePositive(Atomics.load(control, AUDIO_RING_CONTROL.sampleRate), this.sampleRate);

        for (let frame = 0; frame < frames; frame += 1) {
            const hadFrame = queuedSamples >= sourceChannels;
            for (let channel = 0; channel < sourceChannels; channel += 1) {
                const sample = hadFrame ? samples[readIndex] || 0 : 0;
                if (hadFrame) {
                    readIndex = (readIndex + 1) % capacity;
                    queuedSamples -= 1;
                    readSamples += 1;
                }
                if (channel < frameSampleCount) {
                    frameSamples[channel] = sample;
                }
            }
            if (!hadFrame) {
                hadUnderrun = true;
            }
            for (let channel = 0; channel < outputChannels; channel += 1) {
                output[channel][frame] = frameSamples[Math.min(channel, frameSampleCount - 1)] * gain;
            }
        }

        if (readSamples) {
            Atomics.store(control, AUDIO_RING_CONTROL.readIndex, readIndex);
            Atomics.store(control, AUDIO_RING_CONTROL.queuedSamples, queuedSamples);
            Atomics.add(control, AUDIO_RING_CONTROL.totalRead, readSamples);
        }
        if (hadUnderrun) {
            this.underruns += 1;
            Atomics.add(control, AUDIO_RING_CONTROL.underruns, 1);
        }
        this.callbacksSinceStatus += 1;
        if (hadUnderrun || this.callbacksSinceStatus >= 16) {
            this.postStatus();
        }
        return true;
    }

    postStatus() {
        this.callbacksSinceStatus = 0;
        if (this.sharedControl) {
            const capacity = Atomics.load(this.sharedControl, AUDIO_RING_CONTROL.capacity);
            const readIndex = Atomics.load(this.sharedControl, AUDIO_RING_CONTROL.readIndex);
            const writeIndex = Atomics.load(this.sharedControl, AUDIO_RING_CONTROL.writeIndex);
            const queuedSamples = queuedFromIndexes(readIndex, writeIndex, capacity);
            Atomics.store(this.sharedControl, AUDIO_RING_CONTROL.queuedSamples, queuedSamples);
            this.sendStatus({
                type: 'status',
                queuedSamples,
                underruns: Atomics.load(this.sharedControl, AUDIO_RING_CONTROL.underruns),
                droppedSamples: Atomics.load(this.sharedControl, AUDIO_RING_CONTROL.droppedSamples),
                sharedAudioRing: true
            });
            return;
        }
        this.sendStatus({
            type: 'status',
            queuedSamples: this.queuedSamples,
            underruns: this.underruns,
            droppedSamples: this.droppedSamples
        });
    }

    sendStatus(status) {
        this.port.postMessage(status);
        this.sourcePort?.postMessage(status);
    }
}

function queuedFromIndexes(readIndex, writeIndex, capacity) {
    if (!Number.isFinite(capacity) || capacity <= 0) {
        return 0;
    }
    return writeIndex >= readIndex
        ? writeIndex - readIndex
        : capacity - readIndex + writeIndex;
}

function finitePositive(value, fallback) {
    const number = Number(value);
    return Number.isFinite(number) && number > 0 ? number : fallback;
}

function finiteUnit(value, fallback) {
    const number = Number(value);
    if (!Number.isFinite(number)) {
        return fallback;
    }
    return Math.max(0, Math.min(1, number));
}

registerProcessor('vice-web-audio-processor', ViceWebAudioProcessor);
