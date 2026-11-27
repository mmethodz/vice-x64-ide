import {
    isSharedAudioRing,
    resetSharedAudioRing,
    sharedAudioRingStatus,
    writeSharedAudioSamples
} from './shared-audio-ring.mjs';
import { createViceEmulator } from './runtime-api.mjs';
import { profilerSnapshotTransferList } from './profiler-capture.mjs';

const DEFAULT_AUDIO_POLL_MS = 5;
const DEFAULT_VIDEO_POLL_MS = 20;
const MEDIA_TRANSITION_METHODS = new Set(['loadSnapshot', 'restoreSession', 'importReproBundle']);

let runtime = null;
let audioAdapter = null;
let videoAdapter = null;
let audioTimer = null;
let videoTimer = null;
let lastStatePostTime = 0;
let memoryWatch = null;

self.onmessage = async (event) => {
    const message = event.data || {};
    try {
        if (message.type === 'init') {
            await initializeRuntime(message);
            return;
        }
        if (message.type === 'call') {
            await handleCall(message);
            return;
        }
        if (message.type === 'audioStatus' && audioAdapter) {
            audioAdapter.updateStatus(message.status || {});
            return;
        }
        if (message.type === 'attachAudioPort' && audioAdapter) {
            audioAdapter.attachPort(message.port);
            return;
        }
        if (message.type === 'frameAck' && videoAdapter) {
            videoAdapter.ackFrame(message.deliveryId ?? message.frameNumber);
            return;
        }
        if (message.type === 'watchMemory') {
            configureMemoryWatch(message);
        }
    } catch (error) {
        postError(error, message.id);
    }
};

async function initializeRuntime(message) {
    postStatus('worker: loading runtime api');
    if (typeof createViceEmulator !== 'function') {
        throw new TypeError('runtime api did not export createViceEmulator');
    }

    postStatus('worker: loading wasm module');
    const moduleUrl = stampedUrl(message.moduleUrl, message.stamp);
    const wasmBaseUrl = message.wasmBaseUrl || new URL('./out/build/src/', self.location.href).href;
    const runtimeFiles = message.runtimeFiles || {};
    const imported = await import(moduleUrl);
    const createModule = imported.default || imported;
    if (typeof createModule !== 'function') {
        throw new TypeError('expected an Emscripten module factory export');
    }
    audioAdapter = createWorkerAudioAdapter(message.sharedAudioRing);
    videoAdapter = createWorkerVideoAdapter(() => runtime && typeof runtime.captureDriveStatus === 'function' ? runtime.captureDriveStatus() : []);
    postStatus('worker: instantiating wasm module');
    const module = await createModule({
        noInitialRun: true,
        locateFile: (path) => stampedUrl(runtimeFiles[path] || new URL(path, wasmBaseUrl).href, message.stamp),
        print: (line) => postLog('stdout', line),
        printErr: (line) => postLog('stderr', line)
    });
    postStatus('worker: creating runtime');
    runtime = await createViceEmulator(module, {
        machine: message.machine || 'c64sc',
        persistMedia: false,
        audio: audioAdapter,
        video: videoAdapter
    });
    postStatus('worker: ready');
    postMessage({ type: 'ready', state: runtime.readState() });
}

async function handleCall(message) {
    if (!runtime) {
        throw new Error('worker runtime is not initialized');
    }
    const method = String(message.method || '');
    if (typeof runtime[method] !== 'function') {
        throw new Error(`worker runtime method is unavailable: ${method}`);
    }
    if (MEDIA_TRANSITION_METHODS.has(method)) {
        stopPollLoops();
    }
    const result = await runtime[method](...(message.args || []));
    if (runtime.state === 'running') {
        startPollLoops();
    } else if (runtime.state === 'paused' || runtime.state === 'destroyed') {
        stopPollLoops();
    }
    try {
        postMessage({ type: 'response', id: message.id, result, state: runtime.readState() },
            method === 'captureProfilerSnapshot' ? profilerSnapshotTransferList(result) :
                method === 'exportProfilerChunk' && result?.bytes ? [result.bytes.buffer] :
                    method === 'exportReuImage' && result?.bytes ? [result.bytes.buffer] :
                        method === 'detachReuImage' && result?.preserved?.bytes ? [result.preserved.bytes.buffer] : []);
    } catch (error) {
        if (method === 'captureProfilerSnapshot') runtime.releaseProfilerSnapshot(result.lease);
        if (method === 'exportProfilerChunk') await runtime.exportProfilerChunk({ cancel: true });
        throw error;
    }
}

function startPollLoops() {
    if (!videoTimer) {
        videoTimer = setInterval(() => {
            try {
                if (!videoAdapter || videoAdapter.canAcceptFrame()) {
                    runtime.pollVideoFrame();
                }
                pollWatchedMemory();
                postRuntimeStateSoon();
            } catch (error) {
                postError(error);
            }
        }, DEFAULT_VIDEO_POLL_MS);
    }
    if (audioAdapter && audioAdapter.unlocked && audioAdapter.active !== false) {
        if (!audioTimer) {
            audioTimer = setInterval(() => {
                try {
                    runtime.pollAudioSamples();
                } catch (error) {
                    postError(error);
                }
            }, DEFAULT_AUDIO_POLL_MS);
        }
    } else if (audioTimer) {
        clearInterval(audioTimer);
        audioTimer = null;
    }
}

function stopPollLoops() {
    if (videoTimer) {
        clearInterval(videoTimer);
        videoTimer = null;
    }
    if (audioTimer) {
        clearInterval(audioTimer);
        audioTimer = null;
    }
    lastStatePostTime = 0;
}

function configureMemoryWatch(message) {
    const length = Math.max(0, Math.min(0x10000, Math.trunc(Number(message.length) || 0)));
    if (!length) {
        memoryWatch = null;
        return;
    }
    memoryWatch = {
        address: Math.trunc(Number(message.address) || 0) & 0xffff,
        length,
        bytes: null
    };
    pollWatchedMemory();
}

function pollWatchedMemory() {
    if (!runtime || !memoryWatch) {
        return;
    }
    const inspected = runtime.inspectMemory(memoryWatch.address, memoryWatch.length);
    const source = inspected?.bytes instanceof Uint8Array
        ? inspected.bytes
        : new Uint8Array(inspected?.bytes || 0);
    if (source.byteLength !== memoryWatch.length || bytesEqual(source, memoryWatch.bytes)) {
        return;
    }
    const bytes = new Uint8Array(source);
    memoryWatch.bytes = new Uint8Array(bytes);
    postMessage({
        type: 'memoryWatch',
        address: memoryWatch.address,
        length: bytes.byteLength,
        bytes
    }, [bytes.buffer]);
}

function bytesEqual(left, right) {
    if (!right || left.byteLength !== right.byteLength) {
        return false;
    }
    for (let index = 0; index < left.byteLength; index += 1) {
        if (left[index] !== right[index]) {
            return false;
        }
    }
    return true;
}

function postRuntimeStateSoon() {
    const now = Date.now();
    if (!runtime || now - lastStatePostTime < 1000) {
        return;
    }
    lastStatePostTime = now;
    postMessage({ type: 'state', state: runtime.readState() });
}

function createWorkerVideoAdapter(readDriveStatus = () => []) {
    const status = {
        width: 384,
        height: 272,
        frameNumber: 0,
        ready: false,
        running: false,
        scale: 1,
        frameRate: 50,
        droppedFrames: 0,
        lastFrameTime: 0,
        renderer: 'worker-frame-pump'
    };
    let frameInFlight = false;
    let inFlightDeliveryId = 0;
    let nextDeliveryId = 0;
    let pendingStoppedFrame = null;
    return {
        canAcceptFrame: () => !frameInFlight && !pendingStoppedFrame,
        ackFrame: (deliveryId) => {
            const number = Number(deliveryId);
            if (number === inFlightDeliveryId) {
                frameInFlight = false;
                if (pendingStoppedFrame) {
                    const pending = pendingStoppedFrame;
                    pendingStoppedFrame = null;
                    submitWorkerFrame(pending);
                }
            }
            return Object.freeze({ ...status });
        },
        bindCanvas: () => Object.freeze({ ...status }),
        start: () => {
            status.running = true;
            return Object.freeze({ ...status });
        },
        stop: () => {
            status.running = false;
            return Object.freeze({ ...status });
        },
        resize: (width, height, scale = status.scale) => {
            status.width = positiveInt(width, status.width);
            status.height = positiveInt(height, status.height);
            status.scale = scale;
            return Object.freeze({ ...status });
        },
        submitFrame: (frame = {}) => {
            if (frameInFlight) {
                if (frame.stoppedPresentation) pendingStoppedFrame = frame;
                else status.droppedFrames += 1;
                return Object.freeze({ ...status });
            }
            return submitWorkerFrame(frame);
        },
        resetFrameCounters: () => {
            status.frameNumber = 0;
            status.droppedFrames = 0;
            status.lastFrameTime = 0;
            frameInFlight = false;
            inFlightDeliveryId = 0;
            pendingStoppedFrame = null;
            return Object.freeze({ ...status });
        },
        status: () => Object.freeze({ ...status })
    };

    function submitWorkerFrame(frame = {}) {
            const pixels = frame.pixels instanceof Uint8ClampedArray
                ? frame.pixels
                : new Uint8ClampedArray(frame.pixels || 0);
            status.width = positiveInt(frame.width, status.width);
            status.height = positiveInt(frame.height, status.height);
            status.frameNumber = Number.isFinite(frame.frameNumber) ? Math.trunc(frame.frameNumber) : status.frameNumber + 1;
            status.ready = true;
            status.lastFrameTime = Date.now();
            frameInFlight = true;
            inFlightDeliveryId = ++nextDeliveryId;
            postMessage({
                type: 'frame',
                drives: readDriveStatus(),
                frame: {
                    width: status.width,
                    height: status.height,
                    frameNumber: status.frameNumber,
                    deliveryId: inFlightDeliveryId,
                    pixels
                }
            }, [pixels.buffer]);
            return Object.freeze({ ...status });
    }
}

function createWorkerAudioAdapter(sharedAudioRing = null) {
    const ring = isSharedAudioRing(sharedAudioRing) ? sharedAudioRing : null;
    let directAudioPort = null;
    const initialRingStatus = sharedAudioRingStatus(ring);
    const status = {
        sampleRate: initialRingStatus.sampleRate || 48000,
        queuedSamples: 0,
        underruns: 0,
        overruns: 0,
        active: false,
        unlocked: false,
        muted: false,
        volume: 1,
        channels: initialRingStatus.channels || 1,
        totalSamples: 0,
        droppedSamples: 0,
        bufferLimit: initialRingStatus.bufferLimit || 48000,
        targetQueueMs: 80,
        outputMode: ring ? 'worker-shared-ring' : 'worker-proxy',
        sharedAudioRing: Boolean(ring),
        directWorkerAudio: false
    };
    syncSharedRingStatus();
    return {
        get unlocked() {
            return status.unlocked;
        },
        get active() {
            return status.active;
        },
        unlock: async () => {
            status.unlocked = true;
            status.active = true;
            startPollLoops();
            return Object.freeze({ ...status });
        },
        pause: () => {
            status.active = false;
            return Object.freeze({ ...status });
        },
        resume: () => {
            if (status.unlocked) {
                status.active = true;
            }
            return Object.freeze({ ...status });
        },
        reset: () => {
            status.queuedSamples = 0;
            status.underruns = 0;
            status.overruns = 0;
            status.totalSamples = 0;
            status.droppedSamples = 0;
            if (ring) {
                resetSharedAudioRing(ring);
                syncSharedRingStatus();
            }
            return Object.freeze({ ...status });
        },
        enqueue: (samples, options = {}) => {
            const data = samples instanceof Float32Array ? samples : new Float32Array(samples || 0);
            status.sampleRate = positiveInt(options.sampleRate, status.sampleRate);
            status.channels = positiveInt(options.channels, status.channels);
            if (ring) {
                writeSharedAudioSamples(ring, data, {
                    sampleRate: status.sampleRate,
                    channels: status.channels
                });
                syncSharedRingStatus();
                return Object.freeze({ ...status });
            }
            status.queuedSamples += data.length;
            status.totalSamples += data.length;
            const message = {
                type: 'audioSamples',
                samples: data,
                sampleRate: status.sampleRate,
                channels: status.channels
            };
            if (directAudioPort) {
                directAudioPort.postMessage({
                    type: 'samples',
                    samples: data,
                    sampleRate: status.sampleRate,
                    channels: status.channels
                }, [data.buffer]);
            } else {
                postMessage(message, [data.buffer]);
            }
            return Object.freeze({ ...status });
        },
        setMuted: (muted) => {
            status.muted = Boolean(muted);
            return Object.freeze({ ...status });
        },
        setVolume: (volume) => {
            const number = Number(volume);
            if (Number.isFinite(number)) {
                status.volume = Math.max(0, Math.min(1, number));
            }
            return Object.freeze({ ...status });
        },
        setRefillCallback: () => Object.freeze({ ...status }),
        attachPort: (port) => {
            if (ring || !port || typeof port.postMessage !== 'function') {
                port?.close?.();
                return Object.freeze({ ...status });
            }
            directAudioPort?.close?.();
            directAudioPort = port;
            directAudioPort.onmessage = (event) => {
                const message = event?.data;
                if (message?.type === 'status') {
                    updateStatus(message);
                }
            };
            directAudioPort.start?.();
            status.outputMode = 'worker-worklet-port';
            status.directWorkerAudio = true;
            return Object.freeze({ ...status });
        },
        updateStatus: (nextStatus = {}) => {
            updateStatus(nextStatus);
        },
        drainDiagnostics: () => [],
        status: () => {
            if (ring) {
                syncSharedRingStatus();
            }
            return Object.freeze({ ...status });
        }
    };

    function syncSharedRingStatus() {
        if (!ring) {
            return;
        }
        const ringStatus = sharedAudioRingStatus(ring);
        status.sampleRate = ringStatus.sampleRate || status.sampleRate;
        status.channels = ringStatus.channels || status.channels;
        status.queuedSamples = ringStatus.queuedSamples;
        status.underruns = ringStatus.underruns;
        status.droppedSamples = ringStatus.droppedSamples;
        status.totalSamples = ringStatus.totalSamples;
        status.bufferLimit = ringStatus.bufferLimit || status.bufferLimit;
        status.sharedAudioRing = true;
    }

    function updateStatus(nextStatus = {}) {
        for (const [key, value] of Object.entries(nextStatus)) {
            if (key in status) {
                status[key] = value;
            }
        }
        if (ring) {
            syncSharedRingStatus();
        }
    }
}

function stampedUrl(url, stamp) {
    const next = new URL(url, self.location.href);
    if (stamp) {
        next.searchParams.set('stamp', stamp);
    }
    return next.href;
}

function positiveInt(value, fallback) {
    const number = Number(value);
    return Number.isFinite(number) && number > 0 ? Math.trunc(number) : fallback;
}

function postLog(channel, line) {
    postMessage({ type: 'log', channel, line: String(line) });
}

function postStatus(message) {
    postMessage({ type: 'status', message });
}

function postError(error, id = null) {
    const payload = {
        message: error && error.message ? error.message : String(error),
        stack: error && error.stack ? error.stack : undefined,
        debuggerStopInvalidated: error?.debuggerStopInvalidated === true,
        mutationUncertain: error?.mutationUncertain === true
    };
    if (id !== null && id !== undefined) {
        postMessage({ type: 'response', id, error: payload });
        return;
    }
    postMessage({ type: 'error', error: payload });
}
