import { createViceWebAudioPipeline } from './audio-pipeline.mjs';
import { createViceWebInputController } from './input-controls.mjs';
import {
    getViceWebMachineProfile,
    listViceWebMachineProfiles,
    normalizeViceWebMachineId,
    validateViceWebMediaForMachine
} from './machine-catalog.mjs';
import { createViceWebVideoRenderer } from './video-renderer.mjs';

const DEFAULT_WORKER_PATH = './emulator-worker.mjs';
const DEFAULT_INIT_TIMEOUT_MS = 12000;
const DEFAULT_DESTROY_TIMEOUT_MS = 1000;
const MAX_CLIENT_ERRORS = 32;

export class ViceWorkerRuntimeClient {
    constructor(options = {}) {
        if (typeof Worker !== 'function') {
            throw new Error('Web Worker runtime is unavailable in this browser');
        }
        this.worker = options.worker || new Worker(stampedUrl(options.workerUrl || DEFAULT_WORKER_PATH, options.stamp), { type: 'module' });
        this.nextId = 1;
        this.pending = new Map();
        this.destroyPromise = null;
        this.frameAckHandles = new Set();
        this.errors = [];
        this.remoteErrors = [];
        this.memoryWatch = null;
        this.onStatus = typeof options.onStatus === 'function' ? options.onStatus : null;
        this.machine = normalizeViceWebMachineId(options.machine || 'c64sc');
        this.machineProfile = getViceWebMachineProfile(this.machine);
        this.availableMachines = new Set([this.machine]);
        this.localConfiguration = {};
        this.stateSnapshot = {
            lifecycle: 'created',
            machine: this.machine,
            machineProfile: this.machineProfile,
            resources: {},
            media: [],
            mediaAttachments: [],
            configuration: {},
            frame: { width: 0, height: 0, frameNumber: 0, ready: false },
            audio: { sampleRate: 0, queuedSamples: 0, underruns: 0, active: false, unlocked: false },
            drives: [],
            input: null,
            monitor: null,
            session: null,
            errors: []
        };
        this.video = options.video || createViceWebVideoRenderer(options.videoOptions || {});
        this.audio = options.audio || createViceWebAudioPipeline({
            preferSharedAudioRing: options.preferSharedAudioRing !== false,
            workletRefillTargetSeconds: 0.08,
            ...(options.audioOptions || {})
        });
        this.sharedAudioRing = this.audio.sharedAudioRing || null;
        this.input = options.input || createViceWebInputController({ ...(options.inputOptions || {}), machine: this.machine });
        if (this.input && typeof this.input.setWriter === 'function') {
            this.input.setWriter((event) => {
                this.call('writeInput', [event]).catch((error) => this.reportError(error, 'worker-input'));
            });
        }
        this.worker.onmessage = (event) => this.handleWorkerMessage(event.data || {});
        this.worker.onerror = (event) => this.rejectAll(new Error(event.message || 'worker error'));
    }

    get state() {
        return this.stateSnapshot.lifecycle;
    }

    async init(options = {}) {
        const timeoutMs = Number.isFinite(options.workerInitTimeoutMs) && options.workerInitTimeoutMs > 0
            ? Math.trunc(options.workerInitTimeoutMs)
            : DEFAULT_INIT_TIMEOUT_MS;
        let timer = null;
        const initPromise = new Promise((resolve, reject) => {
            this.readyResolve = resolve;
            this.readyReject = reject;
            timer = setTimeout(() => {
                const error = new Error(`worker runtime init exceeded ${timeoutMs}ms`);
                this.rejectAll(error);
                if (this.worker && typeof this.worker.terminate === 'function') {
                    this.worker.terminate();
                }
                reject(error);
            }, timeoutMs);
        });
        try {
            this.worker.postMessage({
                type: 'init',
                moduleUrl: options.moduleUrl,
                wasmBaseUrl: options.wasmBaseUrl,
                runtimeFiles: options.runtimeFiles,
                stamp: options.stamp,
                machine: this.machine,
                sharedAudioRing: this.sharedAudioRing
            });
        } catch (error) {
            clearTimeout(timer);
            this.rejectAll(error);
            throw error;
        }
        await initPromise.finally(() => clearTimeout(timer));
        return this;
    }

    handleWorkerMessage(message) {
        if (message.state) {
            this.updateState(message.state);
        }
        if (message.type === 'ready') {
            this.updateState(message.state);
            if (this.readyResolve) {
                this.readyResolve(this);
                this.readyResolve = null;
                this.readyReject = null;
            }
            return;
        }
        if (message.type === 'status') {
            if (this.onStatus) {
                this.onStatus(String(message.message || 'worker status'));
            }
            return;
        }
        if (message.type === 'memoryWatch') {
            const watch = this.memoryWatch;
            if (!watch || Number(message.address) !== watch.address) {
                return;
            }
            const bytes = message.bytes instanceof Uint8Array
                ? message.bytes
                : new Uint8Array(message.bytes || 0);
            try {
                watch.listener(Object.freeze({
                    address: watch.address,
                    length: bytes.byteLength,
                    bytes
                }));
            } catch (error) {
                this.reportError(error, 'memory-watch');
            }
            return;
        }
        if (message.type === 'response') {
            const pending = this.pending.get(message.id);
            if (!pending) {
                return;
            }
            this.pending.delete(message.id);
            if (message.error) {
                const error = new Error(message.error.message || 'worker call failed');
                if (message.error.debuggerStopInvalidated) error.debuggerStopInvalidated = true;
                if (message.error.mutationUncertain) error.mutationUncertain = true;
                pending.reject(error);
            } else {
                pending.resolve(message.result);
            }
            return;
        }
        if (message.type === 'frame' && message.frame) {
            this.video.submitFrame(message.frame);
            if (Array.isArray(message.drives)) {
                this.stateSnapshot.drives = message.drives;
            }
            this.scheduleFrameAck(message.frame.deliveryId ?? message.frame.frameNumber,
                message.frame.deliveryId !== undefined);
            this.mergeLocalState();
            return;
        }
        if (message.type === 'audioSamples') {
            const status = this.audio.enqueue(message.samples || new Float32Array(), {
                sampleRate: message.sampleRate,
                channels: message.channels
            });
            this.postAudioStatus(status);
            this.mergeLocalState();
            return;
        }
        if (message.type === 'error') {
            this.reportError(new Error(message.error && message.error.message || 'worker error'), 'worker');
        }
    }

    scheduleFrameAck(deliveryId, hasDeliveryId = false) {
        const acknowledgement = hasDeliveryId ? { type: 'frameAck', deliveryId }
            : { type: 'frameAck', frameNumber: deliveryId };
        const view = typeof globalThis !== 'undefined' ? globalThis : null;
        const requestFrame = view && typeof view.requestAnimationFrame === 'function'
            ? (callback) => view.requestAnimationFrame(callback)
            : null;
        if (requestFrame) {
            const handle = { type: 'animation-frame', id: 0 };
            handle.id = requestFrame(() => {
                this.frameAckHandles.delete(handle);
                this.worker?.postMessage(acknowledgement);
            });
            this.frameAckHandles.add(handle);
            return;
        }
        const handle = { type: 'timeout', id: 0 };
        handle.id = setTimeout(() => {
            this.frameAckHandles.delete(handle);
            this.worker?.postMessage(acknowledgement);
        }, 16);
        this.frameAckHandles.add(handle);
    }

    cancelFrameAcks() {
        const view = typeof globalThis !== 'undefined' ? globalThis : null;
        for (const handle of this.frameAckHandles) {
            if (handle.type === 'animation-frame' && typeof view?.cancelAnimationFrame === 'function') {
                view.cancelAnimationFrame(handle.id);
            } else {
                clearTimeout(handle.id);
            }
        }
        this.frameAckHandles.clear();
    }

    updateState(state = {}) {
        const remoteConfiguration = state.configuration !== undefined
            ? (state.configuration || {})
            : (this.stateSnapshot.configuration || {});
        this.stateSnapshot = {
            ...this.stateSnapshot,
            ...state,
            configuration: { ...remoteConfiguration, ...this.localConfiguration },
            frame: { ...this.stateSnapshot.frame, ...(state.frame || {}) },
            audio: { ...this.stateSnapshot.audio, ...(state.audio || {}) },
            drives: Array.isArray(state.drives) ? state.drives : this.stateSnapshot.drives,
            input: state.input || this.stateSnapshot.input,
            errors: state.errors || this.remoteErrors
        };
        if (Array.isArray(state.errors)) {
            this.remoteErrors = state.errors.slice(-MAX_CLIENT_ERRORS);
        }
        this.machine = this.stateSnapshot.machine || this.machine;
        this.machineProfile = this.stateSnapshot.machineProfile || getViceWebMachineProfile(this.machine);
        this.availableMachines.add(this.machine);
        this.mergeLocalState();
    }

    mergeLocalState() {
        const errors = this.errors.concat(this.remoteErrors).slice(-MAX_CLIENT_ERRORS);
        const frame = this.captureFrameStatus();
        const audio = this.captureAudioStatus();
        this.stateSnapshot = {
            ...this.stateSnapshot,
            configuration: { ...(this.stateSnapshot.configuration || {}), ...this.localConfiguration },
            frame: { ...(this.stateSnapshot.frame || {}), ...frame },
            audio: { ...(this.stateSnapshot.audio || {}), ...audio },
            input: this.captureInputStatus(),
            errors
        };
        return this.stateSnapshot;
    }

    call(method, args = [], transfer = []) {
        if (!this.worker) {
            return Promise.reject(new Error('worker runtime has been destroyed'));
        }
        const id = this.nextId++;
        const promise = new Promise((resolve, reject) => {
            this.pending.set(id, { resolve, reject });
        });
        this.worker.postMessage({ type: 'call', id, method, args }, transfer);
        return promise.then((result) => {
            this.mergeLocalState();
            return result;
        });
    }

    postAudioStatus(status = this.audio.status(), options = {}) {
        if (status && status.sharedAudioRing && !options.force) {
            return;
        }
        this.worker.postMessage({ type: 'audioStatus', status: sanitizeAudioStatus(status) });
    }

    listMachineProfiles() {
        return listViceWebMachineProfiles();
    }

    listAvailableMachineProfiles() {
        return this.listMachineProfiles().filter((profile) => this.availableMachines.has(profile.id));
    }

    isMachineAvailable(machine) {
        return this.availableMachines.has(normalizeViceWebMachineId(machine));
    }

    getMachineProfile(machine = this.machine) {
        return getViceWebMachineProfile(machine);
    }

    validateMediaAttachment(media, machine = this.machine) {
        return validateViceWebMediaForMachine(machine, media);
    }

    readState() {
        return Object.freeze({ ...this.mergeLocalState() });
    }

    readProfilerStatus() { return this.call('readProfilerStatus'); }
    startProfilerCapture(options) { return this.call('startProfilerCapture', [options]); }
    stopProfilerCapture(token) { return this.call('stopProfilerCapture', [token]); }
    clearProfilerCapture(token) { return this.call('clearProfilerCapture', [token]); }
    captureProfilerSnapshot(token) { return this.call('captureProfilerSnapshot', [token]); }
    releaseProfilerSnapshot(lease) { return this.call('releaseProfilerSnapshot', [lease]); }
    enableProfilerAnalysis(options) { return this.call('enableProfilerAnalysis', [options]); }
    registerProfilerBuild(options) { return this.call('registerProfilerBuild', [options], [options.result.prgBytes.buffer]); }
    registerProfilerRange(options) {
        const buffers = ['bytes', 'rows', 'strings'].map(name => options?.manifest?.[name]?.buffer);
        if (buffers.some(b => !(b instanceof ArrayBuffer)) || new Set(buffers).size !== 3) throw new TypeError('Invalid profiler artifact transfer');
        return this.call('registerProfilerRange', [options], buffers);
    }
    analyzeProfilerCapture(token) { return this.call('analyzeProfilerCapture', [token]); }
    importProfilerCapture(file) { return this.call('importProfilerCapture', [file]); }
    queryProfilerAnalysis(options) { return this.call('queryProfilerAnalysis', [options]); }
    exportProfilerChunk(options) { return this.call('exportProfilerChunk', [options]); }
    clearProfilerAnalysis() { return this.call('clearProfilerAnalysis'); }

    boot(options = {}) {
        return this.call('boot', [options]);
    }

    destroy() {
        if (this.destroyPromise) {
            return this.destroyPromise;
        }
        this.destroyPromise = this.destroyRuntime();
        return this.destroyPromise;
    }

    async destroyRuntime() {
        this.clearMemoryWatch();
        this.audio?.pause?.();
        const worker = this.worker;
        let timeout = null;
        try {
            await Promise.race([
                this.call('destroy'),
                new Promise((_, reject) => {
                    timeout = setTimeout(() => reject(new Error('worker runtime destroy timed out')), DEFAULT_DESTROY_TIMEOUT_MS);
                })
            ]);
        } catch {
            // Local termination remains authoritative if the worker cannot acknowledge shutdown.
        } finally {
            clearTimeout(timeout);
            this.cancelFrameAcks();
            this.video?.stop?.();
            this.input?.detach?.();
            if (typeof this.audio?.destroy === 'function') {
                await this.audio.destroy();
            } else {
                this.audio?.release?.();
            }
            if (worker) {
                worker.onmessage = null;
                worker.onerror = null;
                worker.terminate?.();
            }
            this.worker = null;
            this.stateSnapshot.lifecycle = 'destroyed';
            this.rejectAll(new Error('worker runtime has been destroyed'));
        }
        return this.readState();
    }

    reset(mode = 'soft') {
        return this.call('reset', [mode]);
    }

    async pause() {
        this.audio.pause();
        await this.call('pause');
        this.stateSnapshot.lifecycle = 'paused';
        return this.readState();
    }

    async resume() {
        await this.call('resume');
        this.audio.resume();
        this.stateSnapshot.lifecycle = 'running';
        return this.readState();
    }

    step(cycles = 1) {
        return this.call('step', [cycles]);
    }

    async loadMedia(media) {
        const { payload, transfers } = await normalizeMediaForWorker(media);
        return this.call('loadMedia', [payload], transfers);
    }

    async stageDiskSet(diskSet = {}) {
        const disks = [];
        const transfers = [];
        for (const disk of diskSet.disks || []) {
            const bytes = disk.bytes instanceof Uint8Array ? new Uint8Array(disk.bytes) : new Uint8Array(disk.bytes || []);
            disks.push({ ...disk, bytes });
            transfers.push(bytes.buffer);
        }
        return this.call('stageDiskSet', [{ ...diskSet, disks }], transfers);
    }

    mountStagedDisk(diskId, unit = 8) {
        return this.call('mountStagedDisk', [diskId, unit]);
    }

    captureDisk(unit = 8, options = {}) {
        return this.call('captureDisk', [unit, options]);
    }

    getDiskDirtyState(unit = 8) {
        return this.call('getDiskDirtyState', [unit]);
    }

    getReuStatus() {
        return this.call('getReuStatus');
    }

    attachReuImage({ bytes, capacityKiB } = {}) {
        if (!(bytes instanceof Uint8Array) && !ArrayBuffer.isView(bytes) && !(bytes instanceof ArrayBuffer)) {
            throw new TypeError('REU image must be binary bytes.');
        }
        if (![128, 256, 512, 1024, 2048, 4096, 8192, 16384].includes(capacityKiB)
            || bytes.byteLength !== capacityKiB * 1024) {
            throw new RangeError('REU image size must match a supported capacity exactly.');
        }
        const image = bytes instanceof Uint8Array ? new Uint8Array(bytes)
            : ArrayBuffer.isView(bytes) ? new Uint8Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength))
                : new Uint8Array(bytes.slice(0));
        return this.call('attachReuImage', [{ bytes: image, capacityKiB }], [image.buffer]);
    }

    exportReuImage() {
        return this.call('exportReuImage');
    }

    detachReuImage(options = {}) {
        return this.call('detachReuImage', [options]);
    }

    async startProgram(loadAddress, bytes, options = {}) {
        const data = bytes instanceof Uint8Array
            ? new Uint8Array(bytes)
            : ArrayBuffer.isView(bytes)
                ? new Uint8Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength))
                : bytes instanceof ArrayBuffer
                    ? new Uint8Array(bytes.slice(0))
                    : new Uint8Array(bytes || 0);
        const manifest = options.profilerArtifact;
        const transfer = [data.buffer];
        if (manifest && typeof manifest !== 'string') {
            for (const name of ['bytes', 'rows', 'strings']) {
                const buffer = manifest[name]?.buffer;
                if (!(buffer instanceof ArrayBuffer) || transfer.includes(buffer)) throw new TypeError('Invalid profiler artifact transfer');
                transfer.push(buffer);
            }
        }
        return this.call('startProgram', [loadAddress, data, options], transfer);
    }

    async importMediaFiles(files, options = {}) {
        const values = [];
        const transfers = [];
        for (const file of Array.from(files || [])) {
            const { payload, transfers: fileTransfers } = await normalizeMediaForWorker(file, options);
            values.push(payload);
            transfers.push(...fileTransfers);
        }
        return this.call('importMediaFiles', [values, options], transfers);
    }

    listMedia(kind) {
        const items = this.stateSnapshot.media || [];
        return kind === undefined ? items.slice() : items.filter((item) => item.kind === kind);
    }

    attachDiskImage(unit, path, name = '') {
        return this.call('attachDiskImage', [unit, path, name]);
    }

    autostartProgram(path, options = {}) {
        return this.call('autostartProgram', [path, options]);
    }

    attachCartridgeImage(path, name = '', bytes = null) {
        return this.call('attachCartridgeImage', [path, name, bytes]);
    }

    cartridgeCapabilities() {
        return this.call('cartridgeCapabilities');
    }

    detachCartridge() {
        return this.call('detachCartridge');
    }

    detachDisk(unit) {
        return this.call('detachDisk', [unit]);
    }

    readMedia() {
        return null;
    }

    async writeMemory(address, bytes, options = {}) {
        const data = bytes instanceof Uint8Array
            ? new Uint8Array(bytes)
            : ArrayBuffer.isView(bytes)
                ? new Uint8Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength))
                : bytes instanceof ArrayBuffer
                    ? new Uint8Array(bytes.slice(0))
                    : new Uint8Array(bytes || 0);
        return this.call('writeMemory', [address, data, options], [data.buffer]);
    }

    addMonitorBreakpoint(address, options = {}) {
        return this.call('addMonitorBreakpoint', [address, options]);
    }

    removeMonitorBreakpoint(address) {
        return this.call('removeMonitorBreakpoint', [address]);
    }

    listMonitorBreakpoints() {
        return this.call('listMonitorBreakpoints');
    }

    readMonitorBreakpointHit() {
        return this.call('readMonitorBreakpointHit');
    }

    readDebuggerCapabilities() {
        return this.call('readDebuggerCapabilities');
    }

    captureDebuggerStop(length = 16) {
        return this.call('captureDebuggerStop', [length]);
    }

    inspectAtStop(stopToken, ranges = []) {
        return this.call('inspectAtStop', [stopToken, ranges]);
    }

    canEditDebuggerRam(stopToken, address, length = 1) {
        return this.call('canEditDebuggerRam', [stopToken, address, length]);
    }

    commitDebuggerMutation(stopToken, edit) {
        return this.call('commitDebuggerMutation', [stopToken, edit]);
    }

    addMonitorBreakpointGuard(address, mapping, bytes, memspace = 1) {
        return this.call('addMonitorBreakpointGuard', [address, mapping, bytes, memspace]);
    }

    removeMonitorBreakpointGuard(guardId) {
        return this.call('removeMonitorBreakpointGuard', [guardId]);
    }

    addMonitorBreakpointOwner(address, mapping, bytes, program, memspace = 1) {
        return this.call('addMonitorBreakpointOwner', [address, mapping, bytes, program, memspace]);
    }

    removeMonitorBreakpointOwner(ownerId) {
        return this.call('removeMonitorBreakpointOwner', [ownerId]);
    }

    stepPastMonitorBreakpoint(address) {
        return this.call('stepPastMonitorBreakpoint', [address]);
    }

    stepMonitorInstruction() {
        return this.call('stepMonitorInstruction');
    }

    stepMonitorFrame(stopToken) {
        return this.call('stepMonitorFrame', [stopToken]);
    }

    readMonitorFrameStepStatus() {
        return this.call('readMonitorFrameStepStatus');
    }

    clearMonitorBreakpointHit() {
        return this.call('clearMonitorBreakpointHit');
    }

    readRegisters() {
        return this.call('readRegisters');
    }

    inspectMemory(address, length) {
        return this.call('inspectMemory', [address, length]);
    }

    subscribeMemory(address, length, listener) {
        if (typeof listener !== 'function') {
            throw new TypeError('memory subscription requires a listener');
        }
        const watch = {
            address: Math.trunc(Number(address) || 0) & 0xffff,
            length: Math.max(1, Math.min(0x10000, Math.trunc(Number(length) || 1))),
            listener
        };
        this.memoryWatch = watch;
        this.worker.postMessage({
            type: 'watchMemory',
            address: watch.address,
            length: watch.length
        });
        return () => this.clearMemoryWatch(watch);
    }

    clearMemoryWatch(expectedWatch = null) {
        if (expectedWatch && this.memoryWatch !== expectedWatch) {
            return;
        }
        if (!this.memoryWatch) {
            return;
        }
        this.memoryWatch = null;
        this.worker?.postMessage({ type: 'watchMemory', length: 0 });
    }

    saveConfiguration(configuration = {}) {
        this.localConfiguration = { ...this.localConfiguration, ...configuration };
        this.stateSnapshot.configuration = { ...(this.stateSnapshot.configuration || {}), ...this.localConfiguration };
        return this.stateSnapshot.configuration;
    }

    loadConfiguration() {
        return Object.freeze({ ...(this.stateSnapshot.configuration || {}), ...this.localConfiguration });
    }

    resetLocalMediaPipelines() {
        if (this.video && typeof this.video.resetFrameCounters === 'function') {
            this.video.resetFrameCounters();
        }
        if (this.audio && typeof this.audio.reset === 'function') {
            const status = this.audio.reset();
            this.postAudioStatus(status, { force: true });
        }
        return this.mergeLocalState();
    }

    async callWithLocalMediaReset(method, args = []) {
        this.resetLocalMediaPipelines();
        try {
            const result = await this.call(method, args);
            this.resetLocalMediaPipelines();
            return result && typeof result === 'object' && result.lifecycle ? this.readState() : result;
        } catch (error) {
            this.resetLocalMediaPipelines();
            throw error;
        }
    }

    saveSnapshot(name = 'snapshot.vsf') {
        return this.call('saveSnapshot', [name]);
    }

    loadSnapshot(snapshot) {
        return this.callWithLocalMediaReset('loadSnapshot', [snapshot]);
    }

    saveSession(name = 'snapshot.vsf', options = {}) {
        return this.call('saveSession', [name, options]);
    }

    restoreSession(record) {
        return record === undefined
            ? this.callWithLocalMediaReset('restoreSession')
            : this.callWithLocalMediaReset('restoreSession', [record]);
    }

    async setResource(name, value) {
        return this.call('setResource', [name, value]);
    }

    async setWarpEnabled(enabled) {
        return this.call('setWarpEnabled', [Boolean(enabled)]);
    }

    getResource(name) {
        return this.stateSnapshot.resources ? this.stateSnapshot.resources[name] : undefined;
    }

    writeInput(input) {
        this.call('writeInput', [input]).catch((error) => this.reportError(error, 'worker-input'));
        return Object.freeze({ ...input, source: input.source || 'api' });
    }

    bindVideoTarget(canvas, options = {}) {
        const status = this.video.bindCanvas(canvas, options);
        this.mergeLocalState();
        return status;
    }

    submitVideoFrame(frame = {}) {
        return this.video.submitFrame(frame);
    }

    pollVideoFrame() {
        return this.captureFrameStatus();
    }

    presentStoppedVideoFrame(stopToken) {
        return this.call('presentStoppedVideoFrame', [stopToken]);
    }

    pollAudioSamples() {
        const status = this.captureAudioStatus();
        this.postAudioStatus(status);
        return status;
    }

    resizeVideo(width, height, scale) {
        const status = this.video.resize(width, height, scale);
        this.mergeLocalState();
        return status;
    }

    captureScreenshot(type, quality) {
        return this.video.screenshot(type, quality);
    }

    async unlockAudio(context) {
        const status = await this.audio.unlock(context);
        const workerAudioPort = typeof this.audio.takeWorkerAudioPort === 'function'
            ? this.audio.takeWorkerAudioPort()
            : null;
        if (workerAudioPort) {
            this.worker.postMessage({
                type: 'attachAudioPort',
                port: workerAudioPort
            }, [workerAudioPort]);
        }
        this.postAudioStatus(status, { force: true });
        await this.call('unlockAudio');
        return this.captureAudioStatus();
    }

    async setAudioEnabled(enabled) {
        const active = Boolean(enabled);
        const status = active ? this.audio.resume() : this.audio.pause();
        this.postAudioStatus(status, { force: true });
        await this.call('setAudioEnabled', [active]);
        return this.captureAudioStatus();
    }

    async releaseAudio() {
        const status = this.audio.pause();
        this.postAudioStatus(status, { force: true });
        await this.call('setAudioEnabled', [false]);
        this.audio.release?.();
        return this.captureAudioStatus();
    }

    enqueueAudioSamples(samples, options = {}) {
        const status = this.audio.enqueue(samples, options);
        this.postAudioStatus(status);
        return status;
    }

    setAudioMuted(muted) {
        const status = this.audio.setMuted(muted);
        this.postAudioStatus(status, { force: true });
        return status;
    }

    setAudioVolume(volume) {
        const status = this.audio.setVolume(volume);
        this.postAudioStatus(status, { force: true });
        return status;
    }

    configureInputKeymap(entries, options) {
        return this.input.configureKeymap(entries, options);
    }

    resetInputKeymap(options) {
        return this.input.resetKeymap(options);
    }

    configureJoystick(options = {}) {
        if (typeof this.input.configureJoystick === 'function') {
            return this.input.configureJoystick(options);
        }
        return this.captureInputStatus();
    }

    setGamepadEnabled(enabled) {
        if (typeof this.input.setGamepadEnabled === 'function') {
            return this.input.setGamepadEnabled(enabled);
        }
        return this.configureJoystick({ gamepadEnabled: enabled });
    }

    swapJoystickPorts() {
        if (typeof this.input.swapJoystickPorts === 'function') {
            return this.input.swapJoystickPorts();
        }
        return this.configureJoystick({ swapPorts: !Boolean(this.input.swapPorts) });
    }

    attachInputTarget(target) {
        return this.input.attach(target);
    }

    handlePaste(text, options = {}) {
        return this.input.handlePaste(text, options);
    }

    handleTouchControl(control, pressed = true, port = 2) {
        return this.input.handleTouchControl(control, pressed, port);
    }

    pollGamepads(gamepads) {
        return this.input.pollGamepads(gamepads);
    }

    captureFrameStatus() {
        return this.video.status();
    }

    captureAudioStatus() {
        return this.audio.status();
    }

    captureInputStatus() {
        return this.input.status();
    }

    reportError(error, channel = 'runtime') {
        const event = Object.freeze({
            channel: String(channel),
            message: error && error.message ? error.message : String(error),
            stack: error && error.stack ? error.stack : undefined
        });
        this.errors.push(event);
        if (this.errors.length > MAX_CLIENT_ERRORS) {
            this.errors.splice(0, this.errors.length - MAX_CLIENT_ERRORS);
        }
        return event;
    }

    rejectAll(error) {
        for (const { reject } of this.pending.values()) {
            reject(error);
        }
        this.pending.clear();
        if (this.readyReject) {
            this.readyReject(error);
            this.readyReject = null;
            this.readyResolve = null;
        }
    }
}

async function normalizeMediaForWorker(media = {}, options = {}) {
    const name = media.name || options.name || 'media.bin';
    let bytes = media.bytes || media.data || media.content || new Uint8Array();
    if (typeof media.arrayBuffer === 'function') {
        bytes = await media.arrayBuffer();
    }
    const data = bytes instanceof Uint8Array
        ? new Uint8Array(bytes)
        : ArrayBuffer.isView(bytes)
            ? new Uint8Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength))
            : bytes instanceof ArrayBuffer
                ? new Uint8Array(bytes.slice(0))
                : new Uint8Array();
    return {
        payload: {
            ...options,
            name,
            kind: media.kind || options.kind,
            unit: media.unit ?? options.unit,
            tune: media.tune ?? options.tune,
            autorun: media.autorun ?? options.autorun,
            lastModified: media.lastModified,
            bytes: data
        },
        transfers: [data.buffer]
    };
}

function sanitizeAudioStatus(status = {}) {
    return Object.freeze({
        sampleRate: finiteNumber(status.sampleRate, 48000),
        channels: finiteNumber(status.channels, 1),
        queuedSamples: finiteNumber(status.queuedSamples, 0),
        underruns: finiteNumber(status.underruns, 0),
        overruns: finiteNumber(status.overruns, 0),
        active: Boolean(status.active),
        unlocked: Boolean(status.unlocked),
        muted: Boolean(status.muted),
        volume: finiteNumber(status.volume, 1),
        targetQueueMs: finiteNumber(status.targetQueueMs, 240),
        outputMode: status.outputMode || 'audio',
        sharedAudioRing: Boolean(status.sharedAudioRing),
        directWorkerAudio: Boolean(status.directWorkerAudio)
    });
}

function finiteNumber(value, fallback) {
    const number = Number(value);
    return Number.isFinite(number) ? number : fallback;
}

function stampedUrl(path, stamp) {
    const url = new URL(path, import.meta.url);
    if (stamp) {
        url.searchParams.set('stamp', stamp);
    }
    return url.href;
}

export async function createViceWorkerRuntimeClient(options = {}) {
    const client = new ViceWorkerRuntimeClient(options);
    return client.init(options);
}
