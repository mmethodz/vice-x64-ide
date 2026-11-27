import { createViceWebAudioPipeline } from './audio-pipeline.mjs';
import { createViceWebInputController } from './input-controls.mjs';
import { createViceWebMonitorDebugger } from './monitor-debugger.mjs';
import { createViceWebSessionManager } from './session-manager.mjs';
import {
    createViceWebAttachmentPlan,
    getViceWebMachineProfile,
    listViceWebMachineProfiles,
    normalizeViceWebMachineId,
    validateViceWebMediaForMachine,
    viceWebMachineProfiles
} from './machine-catalog.mjs';
import { createViceWebMediaManager, inferMediaKind } from './media-persistence.mjs';
import { createViceWebVideoRenderer } from './video-renderer.mjs';
import { ViceWebProfilerCapture } from './profiler-capture.mjs';
import { inspectWeb64CartridgeImage } from './cartridge-image.mjs';

const DEFAULT_MACHINE = 'x64sc';
const STATE_CREATED = 'created';
const STATE_RUNNING = 'running';
const STATE_PAUSED = 'paused';
const STATE_DESTROYED = 'destroyed';
const REU_CAPACITIES_KIB = new Set([128, 256, 512, 1024, 2048, 4096, 8192, 16384]);
const AUDIO_TARGET_QUEUE_MS = 110;
const AUDIO_MAX_NATIVE_LATENCY_MS = 220;
const AUDIO_MAX_CHUNK_MS = 25;
const AUDIO_MAX_POLL_CHUNKS = 8;

function normalizeMachine(machine) {
    return normalizeViceWebMachineId(machine || DEFAULT_MACHINE);
}

function normalizeJoystickPort(value, fallback = 2) {
    const port = Number(value);
    return port === 1 || port === 2 ? port : fallback;
}

function normalizeKeyboardJoystickProfile(value, fallback = 'numpad') {
    const profile = String(value || '').trim().toLowerCase();
    return profile === 'none' || profile === 'numpad' || profile === 'arrows' ? profile : fallback;
}

function normalizeOptionalJoystickPort(value) {
    const port = Number(value);
    return port === 1 || port === 2 ? port : 0;
}

function normalizeGamepadPortRoutes(value) {
    const routes = {};
    const entries = Array.isArray(value) ? value.entries() : Object.entries(value || {});
    for (const [rawIndex, rawPort] of entries) {
        const index = Math.trunc(Number(rawIndex));
        if (index < 0 || !Number.isFinite(index)) continue;
        routes[index] = normalizeOptionalJoystickPort(rawPort);
    }
    return routes;
}

function copyBytes(value) {
    if (value instanceof Uint8Array) {
        return new Uint8Array(value);
    }
    if (ArrayBuffer.isView(value)) {
        return new Uint8Array(value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength));
    }
    if (value instanceof ArrayBuffer) {
        return new Uint8Array(value.slice(0));
    }
    if (typeof value === 'string') {
        return new TextEncoder().encode(value);
    }
    throw new TypeError('expected bytes or a string');
}

function maybeCall(module, names, args = []) {
    for (const name of names) {
        const fn = module && module[name];
        if (typeof fn === 'function') {
            return fn.apply(module, args);
        }
    }
    return undefined;
}

function callBridge(module, name, returnType, argTypes, args = [], fallbackNames = []) {
    if (module && typeof module.ccall === 'function') {
        return module.ccall(name, returnType, argTypes, args);
    }
    return maybeCall(module, fallbackNames.length ? fallbackNames : [`_${name}`, name], args);
}

function delay(milliseconds) {
    return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

function findCallable(module, names) {
    for (const name of names) {
        const fn = module && module[name];
        if (typeof fn === 'function') {
            return { name, fn };
        }
    }
    return null;
}

async function waitForSnapshotBridge(module, scheduledResult, options = {}) {
    if (Number(scheduledResult) < 0) {
        return scheduledResult;
    }
    const pending = findCallable(module, ['_vice_web_snapshot_pending', 'vice_web_snapshot_pending']);
    const result = findCallable(module, ['_vice_web_snapshot_result', 'vice_web_snapshot_result']);
    if (!pending || !result) {
        return scheduledResult;
    }
    const timeoutMs = Number.isFinite(options.timeoutMs) && options.timeoutMs > 0 ? Math.trunc(options.timeoutMs) : 30000;
    const intervalMs = Number.isFinite(options.intervalMs) && options.intervalMs > 0 ? Math.trunc(options.intervalMs) : 10;
    const deadline = Date.now() + timeoutMs;
    while (Number(pending.fn.call(module)) !== 0) {
        if (Date.now() > deadline) {
            throw new Error('snapshot operation timed out');
        }
        await delay(intervalMs);
    }
    return result.fn.call(module);
}

async function waitForProgramBridge(module, scheduledResult, options = {}) {
    if (Number(scheduledResult) < 0) {
        return scheduledResult;
    }
    const pending = findCallable(module, ['_vice_web_run_program_pending', 'vice_web_run_program_pending']);
    const result = findCallable(module, ['_vice_web_run_program_result', 'vice_web_run_program_result']);
    if (!pending || !result) {
        return scheduledResult;
    }
    const timeoutMs = Number.isFinite(options.timeoutMs) && options.timeoutMs > 0 ? Math.trunc(options.timeoutMs) : 10000;
    const deadline = Date.now() + timeoutMs;
    while (Number(pending.fn.call(module)) !== 0) {
        if (Date.now() > deadline) {
            throw new Error('program start timed out');
        }
        await delay(10);
    }
    return result.fn.call(module);
}

async function waitForPauseBridge(module, options = {}) {
    const status = findCallable(module, ['_vice_web_pause_status', 'vice_web_pause_status']);
    if (!status) {
        return;
    }
    const timeoutMs = Number.isFinite(options.timeoutMs) && options.timeoutMs > 0 ? Math.trunc(options.timeoutMs) : 2000;
    const deadline = Date.now() + timeoutMs;
    while (Number(status.fn.call(module)) === 0) {
        if (Date.now() > deadline) {
            throw new Error('emulator pause acknowledgement timed out');
        }
        await delay(1);
    }
}

function describeErrorValue(value) {
    if (value instanceof Error) {
        return value.message || value.name || 'Error';
    }
    if (typeof value === 'string') {
        return value;
    }
    if (value && typeof value === 'object') {
        if (typeof value.message === 'string' && value.message) {
            return value.message;
        }
        try {
            const json = JSON.stringify(value);
            if (json && json !== '{}') {
                return json;
            }
        } catch {
            // Fall through to String(value).
        }
    }
    return String(value);
}

function createMissingWebBridgeError(module) {
    const hasCliMain = typeof (module && module._main) === 'function';
    const hasCallMain = typeof (module && module.callMain) === 'function';
    const hasPackagedData = hasVirtualSysfileData(module);
    let detail = '';
    if (hasCliMain || hasCallMain) {
        detail = hasPackagedData
            ? ' The CLI entry point and packaged VICE data are present, but the browser-safe boot loop and video frame bridge are still missing.'
            : ' Only the CLI entry point is present; the browser shell also needs ROM/data files packaged into the Emscripten virtual filesystem before the C core can see them.';
    }
    return new Error(`The loaded Wasm module does not expose vice_web_boot, so real emulation and video output are not wired in this build.${detail}`);
}

function hasVirtualSysfileData(module) {
    const fs = module && module.FS;
    try {
        if (fs && typeof fs.analyzePath === 'function') {
            return Boolean(fs.analyzePath('/vice/share/vice/C64/basic-901226-01.bin').exists);
        }
        if (fs && typeof fs.readFile === 'function') {
            return fs.readFile('/vice/share/vice/C64/basic-901226-01.bin').byteLength === 8192;
        }
    } catch {
        return false;
    }
    return false;
}

function readCString(module, pointer) {
    if (!pointer) {
        return '';
    }
    if (typeof module.UTF8ToString === 'function') {
        return module.UTF8ToString(pointer);
    }
    return String(pointer);
}

function maybeNumber(module, names, args = [], fallback = 0) {
    const value = maybeCall(module, names, args);
    const number = Number(value);
    return Number.isFinite(number) ? Math.trunc(number) : fallback;
}

function nullablePositiveInt(value) {
    const number = Number(value);
    return Number.isFinite(number) && number > 0 ? Math.trunc(number) : null;
}

function nullableNonNegativeInt(value) {
    const number = Number(value);
    return Number.isFinite(number) && number >= 0 ? Math.trunc(number) : null;
}

function moduleHeapU8(module) {
    if (module && module.HEAPU8 instanceof Uint8Array) {
        return module.HEAPU8;
    }
    const memory = module && (module.wasmMemory || module.memory);
    if (memory && memory.buffer instanceof ArrayBuffer) {
        return new Uint8Array(memory.buffer);
    }
    return null;
}

function audioSampleBudget(sampleRate, channels, milliseconds) {
    const rate = Number.isFinite(sampleRate) && sampleRate > 0 ? sampleRate : 48000;
    const channelCount = Number.isFinite(channels) && channels > 0 ? channels : 1;
    const duration = Number.isFinite(milliseconds) && milliseconds > 0 ? milliseconds : AUDIO_MAX_CHUNK_MS;
    return Math.max(1, Math.round(rate * channelCount * duration / 1000));
}

function audioTargetQueueMs(status = {}) {
    const requested = Number(status.targetQueueMs);
    return Number.isFinite(requested) && requested > 0 ? Math.trunc(requested) : AUDIO_TARGET_QUEUE_MS;
}

function consumeModuleAudio(module, sampleCount) {
    const count = Number.isFinite(sampleCount) && sampleCount > 0 ? Math.trunc(sampleCount) : 0;
    if (count > 0) {
        maybeCall(module, ['_vice_web_audio_consume', 'vice_web_audio_consume'], [count]);
    }
    return count;
}

function discardModuleAudioBacklog(module, keepSamples = 0) {
    const reset = findCallable(module, ['_vice_web_audio_reset', 'vice_web_audio_reset']);
    if (reset) {
        reset.fn.call(module);
        return 0;
    }
    const queued = maybeNumber(module, ['_vice_web_audio_queued_samples', 'vice_web_audio_queued_samples'], [], 0);
    const keep = Number.isFinite(keepSamples) && keepSamples > 0 ? Math.trunc(keepSamples) : 0;
    return consumeModuleAudio(module, Math.max(0, queued - keep));
}

function setModuleAudioEnabled(module, enabled) {
    return maybeCall(module, ['_vice_web_audio_set_enabled', 'vice_web_audio_set_enabled'], [enabled ? 1 : 0]);
}

function readModuleAudioChunk(module, options = {}) {
    const sampleRate = maybeNumber(module, ['_vice_web_audio_sample_rate', 'vice_web_audio_sample_rate'], [], 48000);
    const channels = maybeNumber(module, ['_vice_web_audio_channels', 'vice_web_audio_channels'], [], 1);
    const maxNativeSamples = audioSampleBudget(sampleRate, channels, options.maxNativeLatencyMs ?? AUDIO_MAX_NATIVE_LATENCY_MS);
    const nativeQueued = maybeNumber(module, ['_vice_web_audio_queued_samples', 'vice_web_audio_queued_samples'], [], 0);
    const droppedSamples = consumeModuleAudio(module, Math.max(0, nativeQueued - maxNativeSamples));
    const available = maybeNumber(module, ['_vice_web_audio_sample_count', 'vice_web_audio_sample_count'], [], 0);
    const maxChunkSamples = audioSampleBudget(sampleRate, channels, options.maxChunkMs ?? AUDIO_MAX_CHUNK_MS);
    const count = Math.min(available, maxChunkSamples);
    const pointer = maybeNumber(module, ['_vice_web_audio_samples', 'vice_web_audio_samples'], [], 0);
    if (count <= 0 || pointer <= 0) {
        return null;
    }
    const heap = moduleHeapU8(module);
    if (!heap || pointer + count * 2 > heap.byteLength) {
        return null;
    }
    const source = new Int16Array(heap.buffer, pointer, count);
    const samples = new Float32Array(count);
    for (let index = 0; index < count; index += 1) {
        samples[index] = Math.max(-1, Math.min(1, source[index] / 32768));
    }
    consumeModuleAudio(module, count);
    return Object.freeze({
        samples,
        sampleRate,
        channels,
        droppedSamples
    });
}

function mkdirTree(module, path) {
    const fs = module && module.FS;
    if (!fs || !path || path === '/') {
        return;
    }
    if (typeof fs.mkdirTree === 'function') {
        fs.mkdirTree(path);
        return;
    }
    const parts = path.split('/').filter(Boolean);
    let current = '';
    for (const part of parts) {
        current += `/${part}`;
        try {
            if (!fs.analyzePath || !fs.analyzePath(current).exists) {
                fs.mkdir(current);
            }
        } catch {
            // Another step may have created it; keep walking.
        }
    }
}

function dirname(path) {
    const text = String(path || '').replace(/\\/g, '/');
    const index = text.lastIndexOf('/');
    return index > 0 ? text.slice(0, index) : '/';
}

function basename(path) {
    const text = String(path || '').replace(/\\/g, '/');
    const index = text.lastIndexOf('/');
    return index >= 0 ? text.slice(index + 1) : text;
}

function writeModuleFile(module, path, bytes) {
    const fs = module && module.FS;
    if (!fs || typeof fs.writeFile !== 'function' || !path || !bytes) {
        return false;
    }
    mkdirTree(module, dirname(path));
    fs.writeFile(path, bytes);
    return true;
}

function readModuleFile(module, path) {
    const fs = module && module.FS;
    if (!fs || typeof fs.readFile !== 'function' || !path) {
        return null;
    }
    try {
        return copyBytes(fs.readFile(path, { encoding: 'binary' }));
    } catch {
        return null;
    }
}

function equalBytes(left, right) {
    if (!(left instanceof Uint8Array) || !(right instanceof Uint8Array) || left.byteLength !== right.byteLength) return false;
    for (let index = 0; index < left.byteLength; index += 1) {
        if (left[index] !== right[index]) return false;
    }
    return true;
}

function keyboardBufferPayload(event) {
    if (!event || !event.pressed) {
        return null;
    }
    if (event.type === 'text' || event.type === 'paste') {
        const text = typeof event.value === 'string' ? event.value : '';
        // The native bridge uses VICE's monitor-string parser. Clipboard text
        // must quote its backslashes, not execute \n/\xNN escape syntax. Keep
        // the recorded event raw so replay/worker routing cannot quote twice.
        return event.literal === true ? text.replace(/\r\n?/g, '\n').replace(/\\/g, '\\\\') : text;
    }
    if (event.type === 'key') {
        return typeof event.value === 'string' ? event.value : '';
    }
    return null;
}

function readModuleFrame(module, lastFrameNumber = -1) {
    const ready = maybeNumber(module, ['_vice_web_frame_ready', 'vice_web_frame_ready'], [], 0);
    if (!ready) {
        return null;
    }
    const frameNumber = maybeNumber(module, ['_vice_web_frame_number', 'vice_web_frame_number'], [], 0);
    if (frameNumber <= lastFrameNumber) {
        return null;
    }
    const width = maybeNumber(module, ['_vice_web_frame_width', 'vice_web_frame_width'], [], 0);
    const height = maybeNumber(module, ['_vice_web_frame_height', 'vice_web_frame_height'], [], 0);
    const pointer = maybeNumber(module, ['_vice_web_frame_pixels', 'vice_web_frame_pixels'], [], 0);
    if (width <= 0 || height <= 0 || pointer <= 0) {
        return null;
    }
    const heap = moduleHeapU8(module);
    const byteLength = width * height * 4;
    if (!heap || pointer + byteLength > heap.byteLength) {
        return null;
    }
    return Object.freeze({
        width,
        height,
        frameNumber,
        pixels: new Uint8ClampedArray(heap.subarray(pointer, pointer + byteLength))
    });
}

function currentModuleFrameNumber(module, fallback = -1) {
    return maybeNumber(module, ['_vice_web_frame_number', 'vice_web_frame_number'], [], fallback);
}

let nextDebuggerRuntimeIdentity = 0;
function createDebuggerRuntimeIdentity() {
    const nonce = globalThis.crypto?.randomUUID?.()
        || `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
    return `${nonce}:${++nextDebuggerRuntimeIdentity}`;
}

export class ViceEmulatorRuntime {
    constructor(module, options = {}) {
        if (!module || typeof module !== 'object') {
            throw new TypeError('runtime requires an Emscripten module instance');
        }
        this.module = module;
        this.platform = options.platform || module.viceWebPlatform || null;
        this.machine = normalizeMachine(options.machine || module.viceMachine || DEFAULT_MACHINE);
        this.machineProfile = getViceWebMachineProfile(this.machine);
        const availableMachines = options.availableMachines || module.viceWebAvailableMachines || [this.machine];
        const availableMachineList = typeof availableMachines === 'string' ? [availableMachines] : Array.from(availableMachines);
        this.availableMachines = new Set(availableMachineList.map((machine) => normalizeMachine(machine)));
        this.availableMachines.add(this.machine);
        this.state = STATE_CREATED;
        this.debugRuntimeIdentity = createDebuggerRuntimeIdentity();
        this.debugStopEpoch = 0;
        this.debugStopSerial = 0;
        this.debugStopToken = null;
        this.resources = new Map(Object.entries({ ...this.machineProfile.resources, ...(options.resources || {}) }));
        this.media = new Map();
        this.mediaAttachments = [];
        this.reuImagePath = null;
        this.nextReuFileId = 0;
        this.stagedDisks = new Map();
        this.diskBaselines = new Map();
        this.inputs = [];
        this.errors = [];
        // No native polling, buffers or timers until explicitly requested.
        this.profiler = null;
        this.profilerAnalysis = null;
        this.video = options.video || createViceWebVideoRenderer(options.videoOptions || {});
        this.audio = options.audio || createViceWebAudioPipeline(options.audioOptions || {});
        this.input = options.input || createViceWebInputController({ ...(options.inputOptions || {}), machine: this.machine });
        this.persistence = options.persistence || createViceWebMediaManager({
            ...(options.persistenceOptions || {}),
            platform: this.platform,
            storage: options.storage,
            persist: options.persistMedia
        });
        this.monitor = options.monitor || createViceWebMonitorDebugger({ ...(options.monitorOptions || {}), runtime: this });
        this.sessions = options.sessions || createViceWebSessionManager({
            ...(options.sessionOptions || {}),
            runtime: this,
            storage: options.sessionStorage || options.storage
        });
        if (this.persistence && typeof this.persistence.listMedia === 'function') {
            this.media = new Map(this.persistence.listMedia().map((record) => [record.key, record]));
        }
        if (this.input && typeof this.input.setWriter === 'function') {
            this.input.setWriter((event) => {
                this.inputs.push(event);
                this.emitInputToModule(event);
            });
        }
        this.frameStatus = { width: 0, height: 0, frameNumber: 0, ready: false };
        this.lastModuleFrameNumber = -1;
        this.mediaTransitionActive = false;
        this.audioStatus = { sampleRate: 0, queuedSamples: 0, underruns: 0, active: false };
        if (this.audio && typeof this.audio.setRefillCallback === 'function') {
            this.audio.setRefillCallback(() => {
                if (this.state === STATE_RUNNING) {
                    this.pollAudioSamples();
                }
            });
        }
    }

    async boot(options = {}) {
        this.assertUsable();
        if (this.state !== STATE_CREATED && this.state !== STATE_PAUSED) {
            throw new Error(`cannot boot while ${this.state}`);
        }
        this.invalidateDebuggerStop();
        if (options.machine) {
            const machine = normalizeMachine(options.machine);
            if (!this.isMachineAvailable(machine)) {
                throw new Error(`${this.getMachineProfile(machine).label} is not available in this loaded web build`);
            }
            this.machine = machine;
            this.machineProfile = getViceWebMachineProfile(this.machine);
        }
        const bootExport = findCallable(this.module, ['_vice_web_boot', 'vice_web_boot']);
        if (!bootExport) {
            throw createMissingWebBridgeError(this.module);
        }
        const resources = Object.entries({ ...this.machineProfile.resources, ...(options.resources || {}) });
        const bootResources = new Set(['SidEngine', 'SidResidSampling']);
        // These two settings have explicit pre-initialization native support.
        // Other resources do not exist until the asynchronously booted VICE
        // main program has registered them; rejecting them here prevents boot.
        for (const [name, value] of resources) {
            if (bootResources.has(name)) await this.setResource(name, value);
        }
        maybeCall(this.module, ['_vice_web_select_machine', 'vice_web_select_machine'], [this.machine]);
        bootExport.fn.apply(this.module, []);
        const deferred = resources.filter(([name]) => !bootResources.has(name));
        const nativeGetter = findCallable(this.module, ['_vice_web_get_resource', 'vice_web_get_resource']);
        if (deferred.length && nativeGetter) {
            const probe = Object.keys(this.machineProfile.resources)[0] || deferred[0][0];
            const deadline = Date.now() + 10000;
            while (!callBridge(this.module, 'vice_web_get_resource', 'string', ['string'], [probe], ['_vice_web_get_resource', 'vice_web_get_resource'])) {
                if (Date.now() >= deadline) throw new Error('VICE resources did not become ready after boot');
                await new Promise(resolve => setTimeout(resolve, 10));
            }
        }
        for (const [name, requested] of deferred) {
            // Keep the documented PAL/NTSC boot aliases, but pass the native
            // integer resource representation rather than atoi("PAL") == 0.
            const video = name === 'MachineVideoStandard' ? String(requested).toUpperCase() : '';
            const value = video === 'PAL' ? '1' : video === 'NTSC' ? '2' : requested;
            await this.setResource(name, value);
        }
        this.state = STATE_RUNNING;
        if (this.video && typeof this.video.start === 'function') {
            this.video.start();
        }
        return this.readState();
    }

    async destroy() {
        if (this.state === STATE_DESTROYED) {
            return;
        }
        this.invalidateDebuggerStop();
        this.profilerAnalysis?.destroy();
        this.profilerAnalysis = null;
        this.profiler?.invalidate();
        maybeCall(this.module, ['_vice_web_destroy', 'vice_web_destroy', '_machine_shutdown'], []);
        if (this.video && typeof this.video.stop === 'function') {
            this.video.stop();
        }
        if (this.audio && typeof this.audio.destroy === 'function') {
            await this.audio.destroy();
        } else if (this.audio && typeof this.audio.pause === 'function') {
            this.audio.pause();
        }
        if (this.input && typeof this.input.detach === 'function') {
            this.input.detach();
        }
        this.state = STATE_DESTROYED;
    }

    async releaseAudio() {
        this.assertUsable();
        setModuleAudioEnabled(this.module, false);
        discardModuleAudioBacklog(this.module);
        if (this.audio && typeof this.audio.release === 'function') {
            this.audioStatus = await this.audio.release();
        } else if (this.audio && typeof this.audio.pause === 'function') {
            this.audioStatus = this.audio.pause();
        }
        return this.captureAudioStatus();
    }

    async reset(mode = 'soft') {
        this.assertUsable();
        this.invalidateDebuggerStop();
        const resetMode = mode === 'power' || mode === 'hard' ? 1 : 0;
        this.profiler?.invalidate();
        maybeCall(this.module, ['_vice_web_reset', 'vice_web_reset', '_machine_trigger_reset'], [resetMode]);
        this.lastModuleFrameNumber = currentModuleFrameNumber(this.module, this.lastModuleFrameNumber);
        if (this.video && typeof this.video.resetFrameCounters === 'function') {
            this.video.resetFrameCounters();
        }
        if (this.audio && typeof this.audio.reset === 'function') {
            this.audio.reset();
        }
        return this.readState();
    }

    async pause() {
        this.assertUsable();
        maybeCall(this.module, ['_vice_web_pause', 'vice_web_pause'], []);
        await waitForPauseBridge(this.module);
        if (this.video && typeof this.video.stop === 'function') {
            this.video.stop();
        }
        if (this.audio && typeof this.audio.pause === 'function') {
            this.audio.pause();
        }
        this.state = STATE_PAUSED;
        return this.readState();
    }

    resume() {
        this.assertUsable();
        this.invalidateDebuggerStop();
        maybeCall(this.module, ['_vice_web_resume', 'vice_web_resume'], []);
        if (this.video && typeof this.video.start === 'function') {
            this.video.start();
        }
        if (this.audio && typeof this.audio.resume === 'function') {
            this.audio.resume();
        }
        this.state = STATE_RUNNING;
        return this.readState();
    }

    async step(cycles = 1) {
        this.assertUsable();
        if (!Number.isFinite(cycles) || cycles < 1) {
            throw new RangeError('step cycles must be a positive finite number');
        }
        this.invalidateDebuggerStop();
        maybeCall(this.module, ['_vice_web_step', 'vice_web_step'], [Math.trunc(cycles)]);
        return this.readState();
    }

    beginSnapshotMediaTransition() {
        this.invalidateDebuggerStop();
        this.profiler?.invalidate();
        const audioStatus = this.audio && typeof this.audio.status === 'function' ? this.audio.status() : {};
        const videoStatus = this.video && typeof this.video.status === 'function' ? this.video.status() : {};
        const transition = Object.freeze({
            audioActive: Boolean(audioStatus.unlocked && audioStatus.active !== false && !audioStatus.muted),
            videoRunning: Boolean(this.state === STATE_RUNNING && videoStatus.running !== false)
        });

        this.mediaTransitionActive = true;
        this.lastModuleFrameNumber = currentModuleFrameNumber(this.module, this.lastModuleFrameNumber);
        if (this.video && typeof this.video.stop === 'function') {
            this.frameStatus = this.video.stop();
        }
        if (this.audio && typeof this.audio.pause === 'function') {
            this.audioStatus = this.audio.pause();
        }
        if (this.audio && typeof this.audio.reset === 'function') {
            this.audioStatus = this.audio.reset();
        }
        setModuleAudioEnabled(this.module, false);
        discardModuleAudioBacklog(this.module);
        return transition;
    }

    finishSnapshotMediaTransition(transition = {}) {
        this.lastModuleFrameNumber = currentModuleFrameNumber(this.module, this.lastModuleFrameNumber);
        if (this.video && typeof this.video.resetFrameCounters === 'function') {
            this.frameStatus = this.video.resetFrameCounters();
        }
        if (this.audio && typeof this.audio.reset === 'function') {
            this.audioStatus = this.audio.reset();
        }
        discardModuleAudioBacklog(this.module);
        if (transition.audioActive) {
            if (this.audio && typeof this.audio.resume === 'function') {
                this.audioStatus = this.audio.resume();
            }
            setModuleAudioEnabled(this.module, true);
        } else {
            setModuleAudioEnabled(this.module, false);
        }
        if (transition.videoRunning && this.video && typeof this.video.start === 'function') {
            this.frameStatus = this.video.start();
        }
        this.mediaTransitionActive = false;
        return this.readState();
    }

    async loadMedia(media) {
        this.assertUsable();
        if (!media || typeof media !== 'object') {
            throw new TypeError('media must be an object');
        }
        if (inferMediaKind(media.name || media.path, media.kind) === 'cartridge') {
            this.assertCartridgeCapability();
            if (!media.bytes) throw new Error('Cartridge bytes are required for validation before import.');
            inspectWeb64CartridgeImage(media.bytes);
        }
        if (inferMediaKind(media.name || media.path, media.kind) === 'program'
            && this.mediaAttachments.some(item => item.kind === 'cartridge')) {
            await this.detachCartridge();
        }
        const record = this.persistence && typeof this.persistence.importMedia === 'function'
            ? this.persistence.importMedia(media)
            : this.importMediaFallback(media);
        this.media.set(record.key, record);
        if (record.kind === 'disk' && media.bytes) {
            this.diskBaselines.set(record.path, copyBytes(media.bytes));
        }
        this.attachMedia({ ...record, autorun: media.autorun, tune: media.tune });
        return record;
    }

    async stageDiskSet(diskSet = {}) {
        this.assertUsable();
        const setId = String(diskSet.id || 'disk-set');
        const disks = Array.isArray(diskSet.disks) ? diskSet.disks : [];
        const staged = [];
        for (const disk of disks) {
            const input = {
                kind: 'disk',
                unit: Number.isInteger(disk.unit) ? disk.unit : Number.isInteger(diskSet.unit) ? diskSet.unit : 8,
                name: disk.name || `${disk.id || 'disk'}.d64`,
                bytes: copyBytes(disk.bytes)
            };
            const record = this.persistence && typeof this.persistence.importMedia === 'function'
                ? this.persistence.importMedia(input)
                : this.importMediaFallback(input);
            const diskId = String(disk.id || record.key);
            this.media.set(record.key, record);
            if (!writeModuleFile(this.module, record.path, input.bytes) && this.platform && typeof this.platform.writeFile === 'function') {
                this.platform.writeFile(record.path, input.bytes);
            }
            const stagedRecord = Object.freeze({ ...record, diskId, setId, unit: input.unit });
            this.stagedDisks.set(diskId, stagedRecord);
            this.diskBaselines.set(record.path, new Uint8Array(input.bytes));
            staged.push(stagedRecord);
        }
        return Object.freeze({
            id: setId,
            unit: Number.isInteger(diskSet.unit) ? diskSet.unit : 8,
            disks: Object.freeze(staged)
        });
    }

    mountStagedDisk(diskId, unit = 8) {
        this.assertUsable();
        const record = this.stagedDisks.get(String(diskId || ''));
        if (!record) {
            throw new Error(`staged disk ${diskId || '(empty)'} is unavailable`);
        }
        return this.attachDiskImage(unit, record.path, record.name);
    }

    captureDisk(unit = 8, options = {}) {
        this.assertUsable();
        const driveUnit = this.normalizeDriveUnit(unit);
        const attachment = this.mediaAttachments.find((item) => item.kind === 'disk' && item.unit === driveUnit);
        if (!attachment) {
            throw new Error(`drive ${driveUnit} has no disk to capture`);
        }
        const keepAttached = options.keepAttached !== false;
        // Emscripten ccall throws for an absent optional export; it does not
        // return undefined. Keep the existing detach/reattach flush fallback.
        const flush = findCallable(this.module, ['_vice_web_flush_disk', 'vice_web_flush_disk']);
        const flushResult = flush ? callBridge(this.module, 'vice_web_flush_disk', 'number', ['number'], [driveUnit], ['_vice_web_flush_disk', 'vice_web_flush_disk']) : undefined;
        if (flushResult === undefined) {
            callBridge(this.module, 'vice_web_detach_disk', null, ['number'], [driveUnit], ['_vice_web_detach_disk', 'vice_web_detach_disk']);
        } else if (Number(flushResult) < 0) {
            throw new Error(`failed to flush drive ${driveUnit}`);
        }
        const bytes = readModuleFile(this.module, attachment.path)
            || (this.platform && typeof this.platform.readFile === 'function' ? copyBytes(this.platform.readFile(attachment.path)) : null);
        if (!bytes) {
            throw new Error(`failed to read captured disk ${attachment.path}`);
        }
        if (keepAttached) {
            const result = callBridge(this.module, 'vice_web_attach_disk', 'number', ['number', 'string'], [driveUnit, attachment.path], ['_vice_web_attach_disk', 'vice_web_attach_disk']);
            if (Number(result) < 0) throw new Error(`failed to reattach captured disk to drive ${driveUnit}`);
        } else {
            this.mediaAttachments = this.mediaAttachments.filter((item) => !(item.kind === 'disk' && item.unit === driveUnit));
        }
        const baseline = this.diskBaselines.get(attachment.path);
        return Object.freeze({
            unit: driveUnit,
            name: options.name || attachment.name || basename(attachment.path),
            path: attachment.path,
            bytes,
            dirty: baseline ? !equalBytes(bytes, baseline) : true,
            attached: keepAttached
        });
    }

    getDiskDirtyState(unit = 8) {
        const capture = this.captureDisk(unit, { keepAttached: true });
        return Object.freeze({ unit: capture.unit, dirty: capture.dirty, byteLength: capture.bytes.byteLength });
    }

    async startProgram(loadAddress, bytes, options = {}) {
        this.assertUsable();
        this.invalidateDebuggerStop();
        if (this.mediaAttachments.some(item => item.kind === 'cartridge')) {
            await this.detachCartridge();
        }
        const address = Number(loadAddress);
        const startAddress = Number(options.startAddress ?? loadAddress);
        const data = copyBytes(bytes);
        if (!Number.isInteger(address) || address < 0 || address > 0xffff) {
            throw new RangeError('program load address must be between 0 and 65535');
        }
        if (!Number.isInteger(startAddress) || startAddress < 0 || startAddress > 0xffff) {
            throw new RangeError('program start address must be between 0 and 65535');
        }
        if (data.byteLength > 0x10000 - address) {
            throw new RangeError('program bytes exceed C64 address space');
        }
        const run = findCallable(this.module, ['_vice_web_run_program', 'vice_web_run_program']);
        const malloc = findCallable(this.module, ['_malloc', 'malloc']);
        const free = findCallable(this.module, ['_free', 'free']);
        if (!run || !malloc || !free) {
            throw new Error('native direct program start bridge is unavailable');
        }
        this.profiler?.invalidate();
        const pointer = malloc.fn.call(this.module, Math.max(1, data.byteLength));
        if (!pointer) {
            throw new Error('failed to allocate program transfer buffer');
        }
        try {
            const heap = moduleHeapU8(this.module);
            if (!heap || pointer + data.byteLength > heap.byteLength) {
                throw new Error('program transfer buffer is outside Wasm memory');
            }
            heap.set(data, pointer);
            const result = await waitForProgramBridge(
                this.module,
                run.fn.call(this.module, address, startAddress, pointer, data.byteLength),
                options
            );
            if (Number(result) < 0) {
                throw new Error(`failed to start program at 0x${startAddress.toString(16).padStart(4, '0')}`);
            }
        } finally {
            free.fn.call(this.module, pointer);
        }
        // Explicit analysis is optional and never runs in the ordinary core.
        // A manifest failure cannot make an already successful guest load fail.
        let profilerBinding = null;
        if (this.profilerAnalysis) {
            try { profilerBinding = await this.profilerAnalysis.programLoaded(address, data, options.profilerArtifact); }
            catch (error) { profilerBinding = { sourceBound: false, reason: error.message }; }
        }
        this.state = STATE_RUNNING;
        if (this.video && typeof this.video.start === 'function') {
            this.video.start();
        }
        return Object.freeze({
            loadAddress: address,
            startAddress,
            byteLength: data.byteLength,
            ...(profilerBinding ? { profilerBinding } : {}),
            state: this.readState()
        });
    }

    async importMediaFiles(files, options = {}) {
        this.assertUsable();
        if (!this.persistence || typeof this.persistence.importFiles !== 'function') {
            throw new Error('media persistence adapter is unavailable');
        }
        // Validate every cartridge before importFiles persists any of the batch.
        // A rejected CRT must not be retained as apparently usable media.
        const selected = Array.from(files || []);
        for (const file of selected) {
            if (inferMediaKind(file?.name, options.kind) !== 'cartridge') continue;
            this.assertCartridgeCapability();
            const bytes = typeof file.arrayBuffer === 'function'
                ? new Uint8Array(await file.arrayBuffer())
                : file.bytes || file.data || file.content;
            if (!bytes) throw new Error('Cartridge bytes are required for validation before import.');
            inspectWeb64CartridgeImage(bytes);
        }
        const records = await this.persistence.importFiles(selected, options);
        for (const record of records) {
            if (record.kind === 'program' && this.mediaAttachments.some(item => item.kind === 'cartridge')) {
                await this.detachCartridge();
            }
            this.media.set(record.key, record);
            this.attachMedia({ ...record, autorun: options.autorun });
        }
        return records;
    }

    listMachineProfiles() {
        return listViceWebMachineProfiles();
    }

    listAvailableMachineProfiles() {
        return this.listMachineProfiles().filter((profile) => this.availableMachines.has(profile.id));
    }

    isMachineAvailable(machine) {
        return this.availableMachines.has(normalizeMachine(machine));
    }

    getMachineProfile(machine = this.machine) {
        return getViceWebMachineProfile(machine);
    }

    validateMediaAttachment(media, machine = this.machine) {
        return validateViceWebMediaForMachine(machine, media);
    }

    cartridgeCapabilities() {
        const supported = this.machine === 'x64sc';
        const attach = typeof this.module?._vice_web_attach_cartridge === 'function';
        const detach = typeof this.module?._vice_web_detach_cartridge === 'function';
        const status = typeof this.module?._vice_web_cartridge_id === 'function';
        const reset = typeof this.module?._vice_web_reset === 'function';
        const nativeId = status ? this.module._vice_web_cartridge_id() : null;
        return Object.freeze({ supported: supported && attach && detach && status && reset,
            attach, detach, status, reset, machine: this.machine,
            profiles: Object.freeze(['standard-8k', 'standard-16k', 'easyflash', 'magic-desk']),
            // VICE assigns negative IDs to generic 8/16 KiB cartridges (-3/-2).
            // Only CARTRIDGE_NONE (-1) denotes an empty main slot.
            nativeId, attached: nativeId !== null && nativeId !== -1 });
    }

    assertCartridgeCapability() {
        const capability = this.cartridgeCapabilities();
        if (!capability.supported) {
            throw new Error('Cartridge attach/detach/reset requires the current C64 Web64 emulator core; this runtime is missing a native cartridge capability.');
        }
        return capability;
    }

    attachMedia(media) {
        this.assertUsable();
        const plan = createViceWebAttachmentPlan(this.machine, media);
        const bytes = media.bytes ? copyBytes(media.bytes) : this.readMedia(media.key);
        let cartridgeProfile = null;
        if (plan.kind === 'cartridge') {
            this.assertCartridgeCapability();
            if (!bytes) throw new Error('Cartridge bytes are required for validation before attach.');
            cartridgeProfile = inspectWeb64CartridgeImage(bytes).profile;
        }
        const previous = plan.kind === 'cartridge' ? this.mediaAttachments.find(item => item.kind === 'cartridge') : null;
        const previousBytes = previous ? readModuleFile(this.module, previous.path) : null;
        if (['program', 'cartridge', 'psid'].includes(plan.kind)) this.profiler?.invalidate();
        if (bytes) {
            writeModuleFile(this.module, media.path || plan.path, bytes);
        }
        let attachResult;
        if (plan.kind === 'disk') {
            attachResult = callBridge(this.module, 'vice_web_attach_disk', 'number', ['number', 'string'], [plan.unit, media.path || plan.path], ['_vice_web_attach_disk', 'vice_web_attach_disk']);
        } else if (plan.kind === 'program') {
            attachResult = callBridge(this.module, 'vice_web_autostart_prg', 'number', ['string', 'number'], [media.path || plan.path, media.autorun === false ? 0 : 1], ['_vice_web_autostart_prg', 'vice_web_autostart_prg']);
        } else if (plan.kind === 'cartridge') {
            try {
                attachResult = callBridge(this.module, 'vice_web_attach_cartridge', 'number', ['string'], [media.path || plan.path], ['_vice_web_attach_cartridge', 'vice_web_attach_cartridge']);
            } catch (error) {
                this.restorePreviousCartridge(previous, previousBytes);
                throw error;
            }
        } else if (plan.kind === 'psid') {
            const tune = Number.isFinite(media.tune) ? Math.trunc(media.tune) : 0;
            attachResult = callBridge(this.module, 'vice_web_load_psid', 'number', ['string', 'number'], [media.path || plan.path, tune], ['_vice_web_load_psid', 'vice_web_load_psid']);
        }
        if (attachResult === undefined) {
            attachResult = maybeCall(this.module, ['_vice_web_load_media', 'vice_web_load_media'], [plan.kind, plan.unit, media.path || plan.path]);
        }
        if (Number(attachResult) < 0) {
            if (plan.kind === 'cartridge') this.restorePreviousCartridge(previous, previousBytes);
            throw new Error(`failed to attach ${plan.kind} media to ${plan.peripheral}: ${media.name || media.path || plan.path}`);
        }
        this.recordMediaAttachment(cartridgeProfile ? { ...plan, profile: cartridgeProfile } : plan);
        return plan;
    }

    autostartProgram(path, options = {}) {
        this.assertUsable();
        this.invalidateDebuggerStop();
        if (this.mediaAttachments.some(item => item.kind === 'cartridge')) {
            throw new Error('Eject the active cartridge before direct PRG autostart.');
        }
        const programPath = this.assertName(path, 'program path');
        this.profiler?.invalidate();
        const result = callBridge(this.module, 'vice_web_autostart_prg', 'number', ['string', 'number'], [programPath, options.autorun === false ? 0 : 1], ['_vice_web_autostart_prg', 'vice_web_autostart_prg']);
        if (result === undefined) {
            throw new Error('program autostart bridge is unavailable');
        }
        if (Number(result) < 0) {
            throw new Error(`failed to autostart program: ${programPath}`);
        }
        const plan = Object.freeze({
            machine: this.machine,
            family: this.machineProfile.family,
            executable: this.machineProfile.executable,
            kind: 'program',
            unit: 0,
            peripheral: 'runtime',
            path: programPath,
            name: options.name || basename(programPath)
        });
        return this.recordMediaAttachment(plan);
    }

    attachCartridgeImage(path, name = '', bytes = null) {
        this.assertUsable();
        this.invalidateDebuggerStop();
        const cartridgePath = this.assertName(path, 'cartridge path');
        this.assertCartridgeCapability();
        const image = bytes ? copyBytes(bytes) : readModuleFile(this.module, cartridgePath);
        if (!image) throw new Error('Cartridge bytes are required for validation before attach.');
        const descriptor = inspectWeb64CartridgeImage(image);
        const previous = this.mediaAttachments.find(item => item.kind === 'cartridge');
        const previousBytes = previous ? readModuleFile(this.module, previous.path) : null;
        this.profiler?.invalidate();
        if (bytes) writeModuleFile(this.module, cartridgePath, image);
        let result;
        try {
            result = callBridge(this.module, 'vice_web_attach_cartridge', 'number', ['string'], [cartridgePath], ['_vice_web_attach_cartridge', 'vice_web_attach_cartridge']);
        } catch (error) {
            this.restorePreviousCartridge(previous, previousBytes);
            throw error;
        }
        if (result === undefined) {
            throw new Error('cartridge attach bridge is unavailable');
        }
        if (Number(result) < 0) {
            this.restorePreviousCartridge(previous, previousBytes);
            throw new Error(`failed to attach cartridge: ${cartridgePath}`);
        }
        const plan = Object.freeze({
            machine: this.machine,
            family: this.machineProfile.family,
            executable: this.machineProfile.executable,
            kind: 'cartridge',
            unit: 0,
            peripheral: 'cartridge',
            path: cartridgePath,
            name: name || basename(cartridgePath),
            profile: descriptor.profile
        });
        return this.recordMediaAttachment(plan);
    }

    restorePreviousCartridge(previous, bytes) {
        if (!previous) return;
        if (bytes) writeModuleFile(this.module, previous.path, bytes);
        const restored = callBridge(this.module, 'vice_web_attach_cartridge', 'number', ['string'],
            [previous.path], ['_vice_web_attach_cartridge', 'vice_web_attach_cartridge']);
        if (Number(restored) < 0) throw new Error(`Cartridge attach failed and previous cartridge ${previous.name} could not be restored.`);
    }

    async detachCartridge() {
        this.assertUsable();
        this.assertCartridgeCapability();
        this.profiler?.invalidate();
        const result = callBridge(this.module, 'vice_web_detach_cartridge', 'number', [], [], ['_vice_web_detach_cartridge']);
        if (Number(result) < 0 || this.module._vice_web_cartridge_id() !== -1) {
            throw new Error('Native cartridge detach failed.');
        }
        this.mediaAttachments = this.mediaAttachments.filter(item => item.kind !== 'cartridge');
        await this.reset('power');
        return this.readState();
    }

    attachDiskImage(unit, path, name = '') {
        this.assertUsable();
        this.invalidateDebuggerStop();
        const driveUnit = this.normalizeDriveUnit(unit);
        const diskPath = this.assertName(path, 'disk path');
        const attachResult = callBridge(this.module, 'vice_web_attach_disk', 'number', ['number', 'string'], [driveUnit, diskPath], ['_vice_web_attach_disk', 'vice_web_attach_disk']);
        if (attachResult === undefined) {
            throw new Error('disk attach bridge is unavailable');
        }
        if (Number(attachResult) < 0) {
            throw new Error(`failed to attach disk to drive ${driveUnit}: ${diskPath}`);
        }
        const plan = Object.freeze({
            machine: this.machine,
            family: this.machineProfile.family,
            executable: this.machineProfile.executable,
            kind: 'disk',
            unit: driveUnit,
            peripheral: `drive${driveUnit}`,
            path: diskPath,
            name: name || basename(diskPath)
        });
        return this.recordMediaAttachment(plan);
    }

    detachDisk(unit) {
        this.assertUsable();
        this.invalidateDebuggerStop();
        const driveUnit = this.normalizeDriveUnit(unit);
        callBridge(this.module, 'vice_web_detach_disk', null, ['number'], [driveUnit], ['_vice_web_detach_disk', 'vice_web_detach_disk']);
        this.mediaAttachments = this.mediaAttachments.filter((item) => !(item.kind === 'disk' && item.unit === driveUnit));
        return this.readState();
    }

    recordMediaAttachment(plan) {
        if (plan.kind === 'disk') {
            this.mediaAttachments = this.mediaAttachments.filter((item) => !(item.kind === 'disk' && item.unit === plan.unit));
        } else if (plan.kind === 'cartridge') {
            this.mediaAttachments = this.mediaAttachments.filter(item => item.kind !== 'cartridge');
        }
        this.mediaAttachments.push(plan);
        return plan;
    }

    listMedia(kind) {
        const records = this.persistence && typeof this.persistence.listMedia === 'function'
            ? this.persistence.listMedia(kind)
            : Array.from(this.media.values());
        return records.map((record) => Object.freeze({ ...record }));
    }

    readMedia(key) {
        if (this.persistence && typeof this.persistence.readMedia === 'function') {
            return this.persistence.readMedia(key);
        }
        const record = this.media.get(String(key));
        return record && record.bytes ? copyBytes(record.bytes) : null;
    }

    exportPersistentState() {
        this.assertUsable();
        if (!this.persistence || typeof this.persistence.exportPersistentState !== 'function') {
            throw new Error('media persistence adapter is unavailable');
        }
        return this.persistence.exportPersistentState();
    }

    importPersistentState(state) {
        this.assertUsable();
        if (!this.persistence || typeof this.persistence.importPersistentState !== 'function') {
            throw new Error('media persistence adapter is unavailable');
        }
        const imported = this.persistence.importPersistentState(state);
        this.media = new Map(this.persistence.listMedia().map((record) => [record.key, record]));
        return imported;
    }

    saveConfiguration(configuration = {}) {
        this.assertUsable();
        if (!this.persistence || typeof this.persistence.saveConfiguration !== 'function') {
            throw new Error('media persistence adapter is unavailable');
        }
        return this.persistence.saveConfiguration(configuration);
    }

    loadConfiguration() {
        if (!this.persistence || typeof this.persistence.loadConfiguration !== 'function') {
            return {};
        }
        return this.persistence.loadConfiguration();
    }

    async setResource(name, value) {
        this.assertUsable();
        this.invalidateDebuggerStop();
        const key = this.assertName(name, 'resource name');
        // Hardware resources can replace RAM/ROM/expansion ownership without
        // changing the video model. Only explicitly presentation-only controls
        // retain a capture; an unknown/new resource conservatively ends its epoch.
        if (!['WarpMode', 'InitialWarpMode', 'Speed', 'SoundVolume', 'SoundBufferSize', 'SoundFragmentSize',
            'SidModel', 'SidEngine', 'SidResidSampling', 'DriveSoundEmulation'].includes(key)) this.profiler?.invalidate();
        const result = callBridge(this.module, 'vice_web_set_resource', 'number', ['string', 'string'], [key, String(value)], ['_vice_web_set_resource', 'vice_web_set_resource']);
        if (typeof result === 'number' && result < 0) {
            throw new Error(`resource ${key} was rejected by the emulator (${result})`);
        }
        this.resources.set(key, value);
        return this.getResource(key);
    }

    getReuStatus() {
        this.assertUsable();
        const nativeGetter = findCallable(this.module, ['_vice_web_get_resource', 'vice_web_get_resource']);
        if (this.machine !== 'x64sc' || !nativeGetter) {
            return Object.freeze({ supported: false, enabled: false, capacityKiB: 0 });
        }
        const read = name => String(callBridge(this.module, 'vice_web_get_resource', 'string', ['string'],
            [name], ['_vice_web_get_resource', 'vice_web_get_resource']) || '');
        const enabled = read('REU') === '1';
        const capacityKiB = Number(read('REUsize'));
        const supported = REU_CAPACITIES_KIB.has(capacityKiB)
            && Boolean(findCallable(this.module, ['_vice_web_reu_export', 'vice_web_reu_export']));
        return Object.freeze({
            supported,
            enabled,
            capacityKiB: REU_CAPACITIES_KIB.has(capacityKiB) ? capacityKiB : 0
        });
    }

    async attachReuImage({ bytes, capacityKiB } = {}) {
        this.assertUsable();
        if (this.state === STATE_CREATED) throw new Error('Boot the C64 runtime before attaching an REU image.');
        if (!REU_CAPACITIES_KIB.has(capacityKiB)) throw new RangeError('Unsupported REU capacity.');
        if (!(bytes instanceof Uint8Array) && !ArrayBuffer.isView(bytes) && !(bytes instanceof ArrayBuffer)) {
            throw new TypeError('REU image must be binary bytes.');
        }
        if (bytes.byteLength !== capacityKiB * 1024) throw new RangeError('REU image size must match its capacity exactly.');
        const image = copyBytes(bytes);
        const before = this.getReuStatus();
        if (!before.supported) throw new Error('This emulator build has no REU resource support.');
        if (before.enabled) throw new Error('Detach and preserve the current REU image before replacing it.');
        const path = `/vice/reu/web64-${++this.nextReuFileId}.reu`;
        if (!writeModuleFile(this.module, path, image)) throw new Error('The emulator filesystem cannot stage the REU image.');
        try {
            await this.setResource('REUImageWrite', 0);
            await this.setResource('REUsize', capacityKiB);
            await this.setResource('REUfilename', path);
            await this.setResource('REU', 1);
            const status = this.getReuStatus();
            if (!status.enabled || status.capacityKiB !== capacityKiB) throw new Error('The emulator did not attach the requested REU.');
            const readback = await this.exportReuImage();
            if (!equalBytes(image, readback.bytes)) throw new Error('The emulator REU image differs after import.');
            this.reuImagePath = path;
            return status;
        } catch (error) {
            try {
                await this.setResource('REU', 0);
                await this.setResource('REUfilename', '');
                this.module.FS?.unlink?.(path);
            } catch (cleanupError) {
                error.mutationUncertain = true;
                error.message += ` REU cleanup also failed: ${cleanupError.message}`;
            }
            throw error;
        }
    }

    async exportReuImage() {
        this.assertUsable();
        const status = this.getReuStatus();
        if (!status.enabled) throw new Error('No active REU image to export.');
        if (!status.supported) throw new Error('This emulator build lacks non-destructive REU export.');
        const path = `/vice/reu/web64-${++this.nextReuFileId}-export.reu`;
        mkdirTree(this.module, dirname(path));
        try {
            const result = callBridge(this.module, 'vice_web_reu_export', 'number', ['string'], [path],
                ['_vice_web_reu_export', 'vice_web_reu_export']);
            if (Number(result) !== 0) throw new Error('Native REU export failed.');
            const bytes = readModuleFile(this.module, path);
            if (!bytes || bytes.length !== status.capacityKiB * 1024) {
                throw new Error('Native REU export did not produce the expected image size.');
            }
            return Object.freeze({ capacityKiB: status.capacityKiB, bytes });
        } finally {
            try { this.module.FS?.unlink?.(path); } catch { /* Only this temporary export is owned here. */ }
        }
    }

    async detachReuImage({ discard = false } = {}) {
        this.assertUsable();
        const status = this.getReuStatus();
        if (!status.enabled) return Object.freeze({ detached: false, preserved: null });
        const preserved = discard ? null : await this.exportReuImage();
        await this.setResource('REUImageWrite', 0);
        await this.setResource('REU', 0);
        await this.setResource('REUfilename', '');
        const oldPath = this.reuImagePath;
        this.reuImagePath = null;
        if (oldPath) {
            try { this.module.FS?.unlink?.(oldPath); } catch { /* Detach already succeeded. */ }
        }
        return Object.freeze({ detached: true, preserved });
    }

    async setWarpEnabled(enabled) {
        this.assertUsable();
        const active = Boolean(enabled);
        const result = callBridge(this.module, 'vice_web_set_warp_enabled', 'number', ['number'], [active ? 1 : 0], ['_vice_web_set_warp_enabled', 'vice_web_set_warp_enabled']);
        if (result === undefined) {
            await this.setResource('InitialWarpMode', active ? '1' : '0');
        }
        return this.captureFrameStatus();
    }

    getResource(name) {
        const key = this.assertName(name, 'resource name');
        if (this.resources.has(key)) {
            return this.resources.get(key);
        }
        const result = callBridge(this.module, 'vice_web_get_resource', 'string', ['string'], [key], ['_vice_web_get_resource', 'vice_web_get_resource']);
        return typeof result === 'number' ? readCString(this.module, result) : result;
    }

    readState() {
        return Object.freeze({
            lifecycle: this.state,
            machine: this.machine,
            machineProfile: this.getMachineProfile(),
            resources: Object.fromEntries(this.resources),
            media: this.listMedia(),
            mediaAttachments: this.mediaAttachments.slice(),
            cartridge: this.cartridgeCapabilities(),
            configuration: this.loadConfiguration(),
            frame: this.captureFrameStatus(),
            audio: this.captureAudioStatus(),
            drives: this.captureDriveStatus(),
            input: this.captureInputStatus(),
            monitor: this.monitor ? { breakpoints: this.monitor.listBreakpoints(), logs: this.monitor.logs.slice(), telemetry: this.monitor.telemetry.slice() } : null,
            session: this.sessions ? { autosave: this.sessions.autosave, saved: Boolean(this.sessions.loadSavedState()) } : null,
            profiler: this.profiler?.cachedStatus ?? null,
            errors: this.errors.slice()
        });
    }

    writeInput(input) {
        this.assertUsable();
        if (!input || typeof input !== 'object') {
            throw new TypeError('input must be an object');
        }
        const event = Object.freeze({
            type: String(input.type || 'key'),
            code: input.code === undefined ? null : String(input.code),
            pressed: Boolean(input.pressed),
            port: input.port === undefined ? null : Math.trunc(input.port),
            value: input.value === undefined ? null : input.value,
            source: input.source || 'api',
            ...(input.literal === true ? { literal: true } : {})
        });
        this.inputs.push(event);
        this.emitInputToModule(event);
        return event;
    }

    bindVideoTarget(canvas, options = {}) {
        this.assertUsable();
        this.frameStatus = this.video.bindCanvas(canvas, options);
        return this.captureFrameStatus();
    }

    submitVideoFrame(frame = {}) {
        this.assertUsable();
        this.frameStatus = this.video.submitFrame(frame);
        maybeCall(this.module, ['_vice_web_frame_presented', 'vice_web_frame_presented'], [this.frameStatus.frameNumber, this.frameStatus.width, this.frameStatus.height]);
        return this.captureFrameStatus();
    }

    pollVideoFrame() {
        this.assertUsable();
        if (this.mediaTransitionActive) {
            return this.captureFrameStatus();
        }
        const frame = readModuleFrame(this.module, this.lastModuleFrameNumber);
        if (frame) {
            this.lastModuleFrameNumber = frame.frameNumber;
            this.frameStatus = this.video.submitFrame(frame);
            maybeCall(this.module, ['_vice_web_frame_presented', 'vice_web_frame_presented'], [this.frameStatus.frameNumber, this.frameStatus.width, this.frameStatus.height]);
        }
        return this.captureFrameStatus();
    }

    presentStoppedVideoFrame(stopToken) {
        this.assertUsable();
        this.assertDebuggerStopToken(stopToken);
        const frame = readModuleFrame(this.module, -1);
        if (!frame) return Object.freeze({ presented: false, reason: 'no-completed-frame' });
        const changed = frame.frameNumber > this.lastModuleFrameNumber;
        this.lastModuleFrameNumber = Math.max(this.lastModuleFrameNumber, frame.frameNumber);
        this.frameStatus = this.video.submitFrame({ ...frame, stoppedPresentation: true });
        this.assertDebuggerStopToken(stopToken);
        return Object.freeze({ presented: true, frameNumber: frame.frameNumber, changed });
    }

    pollAudioSamples() {
        this.assertUsable();
        if (this.mediaTransitionActive) {
            return this.captureAudioStatus();
        }
        const audioStatus = this.audio && typeof this.audio.status === 'function' ? this.audio.status() : {};
        if (!audioStatus.unlocked) {
            return this.captureAudioStatus();
        }
        let status = audioStatus;
        let targetMs = audioTargetQueueMs(status);
        let targetSamples = audioSampleBudget(status.sampleRate || status.nativeSampleRate || 48000, status.channels || status.nativeChannels || 1, targetMs);
        const maxPollChunks = Math.max(AUDIO_MAX_POLL_CHUNKS, Math.ceil(targetMs / AUDIO_MAX_CHUNK_MS) + 1);
        let chunks = 0;
        while ((status.queuedSamples || 0) < targetSamples && chunks < maxPollChunks) {
            const chunk = readModuleAudioChunk(this.module, {
                maxNativeLatencyMs: Math.max(AUDIO_MAX_NATIVE_LATENCY_MS, targetMs + AUDIO_MAX_CHUNK_MS)
            });
            if (!chunk) {
                break;
            }
            if (chunk.channels && this.audio) {
                this.audio.channels = chunk.channels;
            }
            this.enqueueAudioSamples(chunk.samples, { sampleRate: chunk.sampleRate, channels: chunk.channels });
            status = this.audio && typeof this.audio.status === 'function' ? this.audio.status() : status;
            targetMs = audioTargetQueueMs(status);
            targetSamples = audioSampleBudget(chunk.sampleRate, chunk.channels, targetMs);
            chunks++;
        }
        return this.captureAudioStatus();
    }

    resizeVideo(width, height, scale) {
        this.assertUsable();
        this.frameStatus = this.video.resize(width, height, scale);
        return this.captureFrameStatus();
    }

    captureScreenshot(type, quality) {
        this.assertUsable();
        return this.video.screenshot(type, quality);
    }

    async unlockAudio(context) {
        this.assertUsable();
        this.audioStatus = await this.audio.unlock(context);
        if (this.audio && typeof this.audio.reset === 'function') {
            this.audio.reset();
        }
        setModuleAudioEnabled(this.module, true);
        discardModuleAudioBacklog(this.module);
        return this.captureAudioStatus();
    }

    setAudioEnabled(enabled) {
        this.assertUsable();
        const active = Boolean(enabled);
        if (active) {
            if (this.audio && typeof this.audio.resume === 'function') {
                this.audioStatus = this.audio.resume();
            }
            setModuleAudioEnabled(this.module, true);
        } else {
            if (this.audio && typeof this.audio.pause === 'function') {
                this.audioStatus = this.audio.pause();
            }
            setModuleAudioEnabled(this.module, false);
            discardModuleAudioBacklog(this.module);
        }
        return this.captureAudioStatus();
    }

    enqueueAudioSamples(samples, options = {}) {
        this.assertUsable();
        this.audioStatus = this.audio.enqueue(samples, options);
        const diagnosticEvents = typeof this.audio.drainDiagnostics === 'function' ? this.audio.drainDiagnostics() : [];
        for (const event of diagnosticEvents) {
            if (this.platform && typeof this.platform.emitDiagnostic === 'function') {
                this.platform.emitDiagnostic(event.severity || 'warning', event.channel || 'audio', event.message, event);
            }
        }
        return this.captureAudioStatus();
    }

    setAudioMuted(muted) {
        this.assertUsable();
        this.audioStatus = this.audio.setMuted(muted);
        return this.captureAudioStatus();
    }

    setAudioVolume(volume) {
        this.assertUsable();
        this.audioStatus = this.audio.setVolume(volume);
        return this.captureAudioStatus();
    }

    configureInputKeymap(entries, options) {
        this.assertUsable();
        return this.input.configureKeymap(entries, options);
    }

    resetInputKeymap(options) {
        this.assertUsable();
        return this.input.resetKeymap(options);
    }

    configureJoystick(options) {
        this.assertUsable();
        if (this.input && typeof this.input.configureJoystick === 'function') {
            return this.input.configureJoystick(options);
        }
        this.patchInputJoystickState(options);
        return this.captureInputStatus();
    }

    setGamepadEnabled(enabled) {
        this.assertUsable();
        if (this.input && typeof this.input.setGamepadEnabled === 'function') {
            return this.input.setGamepadEnabled(enabled);
        }
        return this.configureJoystick({ gamepadEnabled: enabled });
    }

    swapJoystickPorts() {
        this.assertUsable();
        if (this.input && typeof this.input.toggleSwapPorts === 'function') {
            return this.input.toggleSwapPorts();
        }
        return this.configureJoystick({ swapPorts: !Boolean(this.input && this.input.swapPorts) });
    }

    attachInputTarget(target) {
        this.assertUsable();
        return this.input.attach(target);
    }

    handlePaste(text, options = {}) {
        this.assertUsable();
        return this.input.handlePaste(text, options);
    }

    handleTouchControl(control, pressed = true, port = 2) {
        this.assertUsable();
        return this.input.handleTouchControl(control, pressed, port);
    }

    pollGamepads(gamepads) {
        this.assertUsable();
        if (this.input && typeof this.input.pollGamepads === 'function') {
            return this.input.pollGamepads(gamepads);
        }
        return [];
    }

    patchInputJoystickState(options = {}) {
        if (!this.input || typeof this.input !== 'object') {
            return;
        }
        if (options.gamepadPort !== undefined || options.port !== undefined) {
            this.input.gamepadPort = normalizeJoystickPort(options.gamepadPort ?? options.port, this.input.gamepadPort || 2);
        }
        if (options.gamepadPorts !== undefined) {
            this.input.gamepadPorts = normalizeGamepadPortRoutes(options.gamepadPorts);
        }
        if (options.keyboardJoystickProfile !== undefined || options.keyboardProfile !== undefined || options.keyboardJoystickEnabled !== undefined) {
            const fallback = options.keyboardJoystickEnabled === false ? 'none' : normalizeKeyboardJoystickProfile(this.input.keyboardJoystickProfile);
            this.input.keyboardJoystickProfile = normalizeKeyboardJoystickProfile(options.keyboardJoystickProfile ?? options.keyboardProfile, fallback);
        }
        if (options.keyboardJoystickPort !== undefined) {
            this.input.keyboardJoystickPort = normalizeJoystickPort(options.keyboardJoystickPort, this.input.keyboardJoystickPort || this.input.gamepadPort || 2);
        }
        if (options.swapPorts !== undefined) {
            this.input.swapPorts = Boolean(options.swapPorts);
        }
        if (options.gamepadEnabled !== undefined || options.enabled !== undefined) {
            this.input.gamepadEnabled = Boolean(options.gamepadEnabled ?? options.enabled);
        }
    }

    captureInputStatus() {
        if (!this.input) {
            return null;
        }
        if (typeof this.input.status === 'function') {
            const status = this.input.status();
            return Object.freeze({
                ...status,
                gamepadEnabled: status.gamepadEnabled !== undefined ? Boolean(status.gamepadEnabled) : this.input.gamepadEnabled !== false,
                keyboardJoystickEnabled: status.keyboardJoystickEnabled !== undefined ? Boolean(status.keyboardJoystickEnabled) : true,
                keyboardJoystickProfile: normalizeKeyboardJoystickProfile(status.keyboardJoystickProfile, status.keyboardJoystickEnabled === false ? 'none' : 'numpad'),
                keyboardJoystickPort: normalizeJoystickPort(status.keyboardJoystickPort, status.gamepadPort || this.input.keyboardJoystickPort || 2),
                gamepadPort: normalizeJoystickPort(status.gamepadPort, this.input.gamepadPort || 2),
                gamepadPorts: normalizeGamepadPortRoutes(status.gamepadPorts || this.input.gamepadPorts),
                swapPorts: Boolean(status.swapPorts)
            });
        }
        return Object.freeze({
            machine: this.machine,
            attached: Boolean(this.input.target),
            keymapEntries: this.input.keymap ? Object.keys(this.input.keymap).length : 0,
            events: Array.isArray(this.input.events) ? this.input.events.length : 0,
            gamepads: this.input.gamepads && typeof this.input.gamepads.values === 'function' ? Array.from(this.input.gamepads.values()) : [],
            gamepadEnabled: this.input.gamepadEnabled !== false,
            keyboardJoystickEnabled: normalizeKeyboardJoystickProfile(this.input.keyboardJoystickProfile) !== 'none',
            keyboardJoystickProfile: normalizeKeyboardJoystickProfile(this.input.keyboardJoystickProfile),
            keyboardJoystickPort: normalizeJoystickPort(this.input.keyboardJoystickPort, this.input.gamepadPort || 2),
            gamepadPort: normalizeJoystickPort(this.input.gamepadPort, 2),
            gamepadPorts: normalizeGamepadPortRoutes(this.input.gamepadPorts),
            swapPorts: Boolean(this.input.swapPorts),
            touchControls: this.input.touchState && typeof this.input.touchState.keys === 'function' ? Array.from(this.input.touchState.keys()) : []
        });
    }

    captureFrameStatus() {
        const rendererStatus = this.video && typeof this.video.status === 'function' ? this.video.status() : {};
        const status = maybeCall(this.module, ['vice_web_frame_status'], []);
        this.frameStatus = { ...this.frameStatus, ...rendererStatus };
        if (status && typeof status === 'object') {
            this.frameStatus = { ...this.frameStatus, ...status };
        } else {
            const ready = maybeNumber(this.module, ['_vice_web_frame_ready', 'vice_web_frame_ready'], [], 0);
            const width = maybeNumber(this.module, ['_vice_web_frame_width', 'vice_web_frame_width'], [], 0);
            const height = maybeNumber(this.module, ['_vice_web_frame_height', 'vice_web_frame_height'], [], 0);
            const frameNumber = maybeNumber(this.module, ['_vice_web_frame_number', 'vice_web_frame_number'], [], 0);
            const refreshCount = maybeNumber(this.module, ['_vice_web_frame_refresh_count', 'vice_web_frame_refresh_count'], [], 0);
            const sourceNonzero = maybeNumber(this.module, ['_vice_web_frame_source_nonzero', 'vice_web_frame_source_nonzero'], [], 0);
            const renderNonblack = maybeNumber(this.module, ['_vice_web_frame_render_nonblack', 'vice_web_frame_render_nonblack'], [], 0);
            const renderMode = maybeNumber(this.module, ['_vice_web_frame_rendermode', 'vice_web_frame_rendermode'], [], 0);
            const paletteEntries = maybeNumber(this.module, ['_vice_web_frame_palette_entries', 'vice_web_frame_palette_entries'], [], 0);
            const emulatedFps = maybeNumber(this.module, ['_vice_web_emulated_fps', 'vice_web_emulated_fps'], [], 0);
            const cpuPercent = maybeNumber(this.module, ['_vice_web_cpu_percent', 'vice_web_cpu_percent'], [], 0);
            const warpEnabled = maybeNumber(this.module, ['_vice_web_warp_enabled', 'vice_web_warp_enabled'], [], 0);
            if (ready || width || height || frameNumber || refreshCount) {
                this.frameStatus = {
                    ...this.frameStatus,
                    ready: Boolean(ready) || this.frameStatus.ready,
                    width: width || this.frameStatus.width,
                    height: height || this.frameStatus.height,
                    frameNumber: Math.max(this.frameStatus.frameNumber || 0, frameNumber || 0),
                    refreshCount,
                    sourceNonzero,
                    renderNonblack,
                    renderMode,
                    paletteEntries,
                    emulatedFps,
                    cpuPercent,
                    warpEnabled: Boolean(warpEnabled)
                };
            }
        }
        return Object.freeze({ ...this.frameStatus });
    }

    captureAudioStatus() {
        const pipelineStatus = this.audio && typeof this.audio.status === 'function' ? this.audio.status() : {};
        const status = maybeCall(this.module, ['vice_web_audio_status'], []);
        this.audioStatus = { ...this.audioStatus, ...pipelineStatus };
        const nativeQueuedSamples = maybeNumber(this.module, ['_vice_web_audio_queued_samples', 'vice_web_audio_queued_samples'], [], 0);
        const nativeSampleRate = maybeNumber(this.module, ['_vice_web_audio_sample_rate', 'vice_web_audio_sample_rate'], [], 0);
        const nativeChannels = maybeNumber(this.module, ['_vice_web_audio_channels', 'vice_web_audio_channels'], [], 0);
        const nativeOverruns = maybeNumber(this.module, ['_vice_web_audio_overrun_count', 'vice_web_audio_overrun_count'], [], 0);
        if (nativeQueuedSamples || nativeSampleRate || nativeChannels || nativeOverruns) {
            this.audioStatus = {
                ...this.audioStatus,
                nativeQueuedSamples,
                nativeSampleRate: nativeSampleRate || this.audioStatus.sampleRate,
                nativeChannels: nativeChannels || this.audioStatus.channels,
                nativeOverruns
            };
        }
        if (status && typeof status === 'object') {
            this.audioStatus = { ...this.audioStatus, ...status };
        }
        return Object.freeze({ ...this.audioStatus });
    }

    captureDriveStatus() {
        const attachments = this.mediaAttachments.filter((item) => item && item.kind === 'disk');
        return Object.freeze([8, 9, 10, 11].map((unit) => {
            const attachment = attachments.find((item) => Number(item.unit) === unit) || null;
            const led = maybeNumber(this.module, ['_vice_web_drive_led', 'vice_web_drive_led'], [unit], 0);
            const led2 = maybeNumber(this.module, ['_vice_web_drive_led2', 'vice_web_drive_led2'], [unit], 0);
            const active = Boolean(led || led2);
            const attachedFlag = maybeNumber(this.module, ['_vice_web_drive_image_attached', 'vice_web_drive_image_attached'], [unit], attachment ? 1 : 0);
            const track = nullablePositiveInt(maybeNumber(this.module, ['_vice_web_drive_track', 'vice_web_drive_track'], [unit], 0));
            const halfTrack = nullablePositiveInt(maybeNumber(this.module, ['_vice_web_drive_half_track', 'vice_web_drive_half_track'], [unit], 0));
            const sector = nullableNonNegativeInt(maybeNumber(this.module, ['_vice_web_drive_sector', 'vice_web_drive_sector'], [unit], -1));
            const side = maybeNumber(this.module, ['_vice_web_drive_side', 'vice_web_drive_side'], [unit], 0);
            return Object.freeze({
                unit,
                led,
                led2,
                active,
                attached: Boolean(attachedFlag || attachment),
                track,
                halfTrack,
                sector,
                side,
                name: attachment ? attachment.name || basename(attachment.path) : null,
                path: attachment ? attachment.path : null
            });
        }));
    }

    async saveSnapshot(name = 'snapshot.vsf') {
        this.assertUsable();
        const path = `/vice/state/${String(name)}`;
        mkdirTree(this.module, dirname(path));
        const result = await waitForSnapshotBridge(
            this.module,
            await callBridge(this.module, 'vice_web_save_snapshot', 'number', ['string'], [path], ['_vice_web_save_snapshot', 'vice_web_save_snapshot'])
        );
        if (Number(result) < 0) {
            throw new Error(`failed to save snapshot ${path}`);
        }
        const bytes = readModuleFile(this.module, path)
            || (this.platform && typeof this.platform.readFile === 'function' ? this.platform.readFile(path) : null)
            || new Uint8Array();
        return Object.freeze({ name: String(name), path, bytes: copyBytes(bytes) });
    }

    async loadSnapshot(snapshot) {
        this.assertUsable();
        const transition = this.beginSnapshotMediaTransition();
        const name = typeof snapshot === 'string' ? snapshot : snapshot?.name || 'snapshot.vsf';
        const bytes = typeof snapshot === 'object' && snapshot?.bytes ? copyBytes(snapshot.bytes) : null;
        const path = `/vice/state/${String(name)}`;
        try {
            if (bytes && !writeModuleFile(this.module, path, bytes) && this.platform && typeof this.platform.writeFile === 'function') {
                this.platform.writeFile(path, bytes);
            }
            const result = await waitForSnapshotBridge(
                this.module,
                await callBridge(this.module, 'vice_web_load_snapshot', 'number', ['string'], [path], ['_vice_web_load_snapshot', 'vice_web_load_snapshot'])
            );
            if (Number(result) < 0) {
                throw new Error(`failed to load snapshot ${path}`);
            }
        } finally {
            this.finishSnapshotMediaTransition(transition);
        }
        return this.readState();
    }

    addMonitorBreakpoint(address, options) {
        this.assertUsable();
        return this.monitor.addBreakpoint(address, options);
    }

    removeMonitorBreakpoint(address) {
        this.assertUsable();
        return this.monitor.removeBreakpoint(address);
    }

    listMonitorBreakpoints() {
        this.assertUsable();
        return this.monitor.listBreakpoints();
    }

    readMonitorBreakpointHit() {
        this.assertUsable();
        const pending = Number(maybeCall(this.module, ['_vice_web_monitor_breakpoint_hit_pending', 'vice_web_monitor_breakpoint_hit_pending'], [])) || 0;
        const address = Number(maybeCall(this.module, ['_vice_web_monitor_breakpoint_hit_address', 'vice_web_monitor_breakpoint_hit_address'], [])) || 0;
        const version = this.readDebuggerCapabilities().version;
        const ownerCount = version >= 4 ? Number(maybeCall(this.module, ['_vice_web_monitor_owner_match_count'], [])) || 0 : 0;
        const ownerIds = Array.from({ length: Math.min(128, Math.max(0, ownerCount)) }, (_, index) =>
            Number(maybeCall(this.module, ['_vice_web_monitor_owner_match_id'], [index])));
        return Object.freeze({ pending: pending !== 0, address: address & 0xffff,
            memspace: version >= 1 ? Number(maybeCall(this.module, ['_vice_web_monitor_breakpoint_hit_memspace'], [])) : null,
            mapping: version >= 1 ? Number(maybeCall(this.module, ['_vice_web_monitor_breakpoint_hit_mapping'], [])) : null,
            kind: version >= 1 ? Number(maybeCall(this.module, ['_vice_web_monitor_breakpoint_hit_kind'], [])) : null,
            checkpointId: version >= 2 ? Number(maybeCall(this.module, ['_vice_web_monitor_breakpoint_hit_checkpoint_id'], [])) : null,
            guardId: version >= 2 ? Number(maybeCall(this.module, ['_vice_web_monitor_breakpoint_hit_guard_id'], [])) : null,
            ownerIds: Object.freeze(ownerIds) });
    }

    readDebuggerCapabilities() {
        this.assertUsable();
        const version = Number(maybeCall(this.module, ['_vice_web_monitor_debugger_version', 'vice_web_monitor_debugger_version'], [])) || 0;
        if (version >= 2 && [
            '_vice_web_monitor_breakpoint_hit_checkpoint_id',
            '_vice_web_monitor_breakpoint_hit_guard_id',
            '_vice_web_monitor_breakpoint_guard_set',
            '_vice_web_monitor_breakpoint_guard_clear',
            '_vice_web_monitor_breakpoint_step_past'
        ].some(name => typeof this.module[name] !== 'function')) {
            throw new Error('Incompatible emulator debugger ABI: checkpoint ownership exports are missing');
        }
        if (version >= 3 && typeof this.module._vice_web_monitor_step_instruction !== 'function') {
            throw new Error('Incompatible emulator debugger ABI: native instruction step export is missing');
        }
        if (version >= 4 && [
            '_vice_web_monitor_owner_set', '_vice_web_monitor_owner_clear',
            '_vice_web_monitor_owner_match_count', '_vice_web_monitor_owner_match_id',
            '_vice_web_monitor_owner_unavailable_count'
        ].some(name => typeof this.module[name] !== 'function')) {
            throw new Error('Incompatible emulator debugger ABI: conditional owner exports are missing');
        }
        if (version >= 5 && [
            '_vice_web_monitor_mutation_generation', '_vice_web_monitor_ram_visible',
            '_vice_web_monitor_mutate_memory', '_vice_web_monitor_mutate_register'
        ].some(name => typeof this.module[name] !== 'function')) {
            throw new Error('Incompatible emulator debugger ABI: stopped mutation exports are missing');
        }
        const frameStepVersion = Number(maybeCall(this.module, ['_vice_web_frame_step_version'], [])) || 0;
        const nativeFrameStep = frameStepVersion >= 1 && [
            '_vice_web_frame_step_epoch', '_vice_web_frame_step_arm', '_vice_web_frame_step_status',
            '_vice_web_frame_step_stop_epoch', '_vice_web_frame_step_stop_pc',
            '_vice_web_frame_step_stop_mapping', '_vice_web_frame_step_stop_line',
            '_vice_web_frame_step_stop_cycle', '_vice_web_frame_step_stop_clock_lo',
            '_vice_web_frame_step_stop_clock_hi'
        ].every(name => typeof this.module[name] === 'function');
        return Object.freeze({ version, sideEffectFreeMemory: version >= 1,
            cpuMappingIdentity: version >= 1, cartridgeBankIdentity: false, driveCpuInspection: false,
            checkpointOwnership: version >= 2, checkpointHitIdentity: version >= 2,
            contextAwareCheckpoints: version >= 1, nativeStepPast: version >= 1,
            nativeInstructionStep: version >= 3, nativeConditionalOwners: version >= 4,
            stoppedMutation: version >= 5, nativeFrameStep });
    }

    invalidateDebuggerStop() {
        this.debugStopEpoch += 1;
        this.debugStopToken = null;
    }

    assertDebuggerStopToken(token) {
        const current = this.debugStopToken;
        if (!token || !current || token.runtimeId !== this.debugRuntimeIdentity
            || token.runtimeId !== current.runtimeId || token.serial !== current.serial ||
            token.epoch !== this.debugStopEpoch || this.state !== STATE_PAUSED) {
            throw new Error('Debugger stop is no longer current');
        }
        const nativePause = maybeCall(this.module, ['_vice_web_pause_status', 'vice_web_pause_status'], []);
        if (nativePause !== undefined && Number(nativePause) !== 1) {
            throw new Error('Native debugger pause has ended');
        }
        const mapping = Number(maybeCall(this.module, ['_vice_web_monitor_cpu_mapping'], []));
        if (mapping !== token.mapping) throw new Error('Debugger memory mapping changed after the stop');
        if (this.readDebuggerCapabilities().stoppedMutation) {
            const generation = Number(maybeCall(this.module, ['_vice_web_monitor_mutation_generation'], [])) >>> 0;
            if (generation !== token.mutationGeneration) throw new Error('Debugger stop predates a runtime mutation');
        }
    }

    captureDebuggerStop(length = 16) {
        this.assertUsable();
        if (this.state !== STATE_PAUSED) throw new Error('Pause the runtime before capturing a debugger stop');
        const capabilities = this.readDebuggerCapabilities();
        if (!capabilities.sideEffectFreeMemory) throw new Error('This emulator build does not support safe debugger inspection');
        const hit = this.readMonitorBreakpointHit();
        if (hit.pending && hit.memspace !== null && hit.memspace !== 1) {
            throw new Error('This emulator build cannot inspect a drive CPU stop');
        }
        const registers = this.monitor.readRegisters();
        const mapping = Number(maybeCall(this.module, ['_vice_web_monitor_cpu_mapping'], []));
        if (!Number.isInteger(mapping) || mapping < 0) throw new Error('Debugger memory mapping is unavailable');
        const memory = this.monitor.inspectMemory(registers.pc,
            Math.min(length, 0x10000 - registers.pc));
        const mutationGeneration = capabilities.stoppedMutation
            ? Number(maybeCall(this.module, ['_vice_web_monitor_mutation_generation'], [])) >>> 0 : null;
        const previous = this.debugStopToken;
        const sameStop = previous?.runtimeId === this.debugRuntimeIdentity
            && previous.epoch === this.debugStopEpoch
            && previous.mapping === mapping
            && previous.mutationGeneration === mutationGeneration;
        /* A read-only refresh is another observation of the same pause, not a
         * new stop. Drafts remain valid until execution or mutation changes
         * the native state. */
        const stopToken = sameStop ? previous : Object.freeze({ runtimeId: this.debugRuntimeIdentity,
            epoch: this.debugStopEpoch, serial: ++this.debugStopSerial,
            mapping, mutationGeneration });
        this.debugStopToken = stopToken;
        return Object.freeze({ registers, mapping, memory, hit, capabilities, stopToken });
    }

    inspectAtStop(stopToken, ranges = []) {
        this.assertUsable();
        this.assertDebuggerStopToken(stopToken);
        if (!Array.isArray(ranges) || ranges.length > 64) throw new RangeError('Debugger inspection accepts at most 64 ranges');
        let total = 0;
        const requests = ranges.map((range) => {
            if (range?.space !== undefined && range.space !== 'cpu') {
                throw new Error('Only C64 CPU-visible debugger memory is supported');
            }
            const address = range?.address, length = range?.length;
            if (!Number.isInteger(address) || !Number.isInteger(length) || address < 0 ||
                address > 0xffff || length < 1 || address + length > 0x10000) {
                throw new RangeError('Debugger memory range must stay within $0000–$FFFF');
            }
            total += length;
            if (total > 4096) throw new RangeError('Debugger stop inspection is limited to 4096 bytes');
            return { address, length };
        });
        const observed = requests.map(({ address, length }) => {
            this.assertDebuggerStopToken(stopToken);
            const memory = this.monitor.inspectMemory(address, length);
            this.assertDebuggerStopToken(stopToken);
            return Object.freeze({ space: 'cpu', mapping: stopToken.mapping,
                address, length, bytes: new Uint8Array(memory.bytes) });
        });
        this.assertDebuggerStopToken(stopToken);
        return Object.freeze({ stopToken, mapping: stopToken.mapping, ranges: Object.freeze(observed) });
    }

    canEditDebuggerRam(stopToken, address, length = 1) {
        this.assertDebuggerStopToken(stopToken);
        if (!this.readDebuggerCapabilities().stoppedMutation) return false;
        if (!Number.isInteger(address) || !Number.isInteger(length) || address < 0
            || length < 1 || length > 4 || address + length > 0x10000) return false;
        return Number(maybeCall(this.module, ['_vice_web_monitor_ram_visible'], [address, length])) === 1;
    }

    /* Sole authority for debugger value edits. Loader writes have their own
     * lifecycle and invalidate this stop through writeMemory(). */
    commitDebuggerMutation(stopToken, edit) {
        this.assertUsable();
        this.assertDebuggerStopToken(stopToken);
        if (!this.readDebuggerCapabilities().stoppedMutation) {
            throw new Error('This emulator build does not support stopped debugger editing');
        }
        const registerIds = { pc: 0, a: 1, x: 2, y: 3, sp: 4, flags: 5 };
        const commitError = (cause, uncertain = false) => {
            const error = cause instanceof Error ? cause : new Error(String(cause));
            error.debuggerStopInvalidated = true;
            if (uncertain) error.mutationUncertain = true;
            return error;
        };
        const invokeNative = (name, args) => {
            try {
                return Number(maybeCall(this.module, [name], args));
            } catch (error) {
                throw commitError(error, true);
            } finally {
                /* A native exception can follow a mutation. Never leave the
                 * old stop token usable after entering the commit boundary. */
                this.invalidateDebuggerStop();
                this.profiler?.invalidate();
            }
        };
        let result;
        let address = null;
        let written = null;
        if (edit?.kind === 'register') {
            const id = registerIds[edit.register];
            const max = edit.register === 'pc' ? 0xffff : 0xff;
            if (id === undefined || !Number.isInteger(edit.expected) || !Number.isInteger(edit.value)
                || edit.expected < 0 || edit.expected > max || edit.value < 0 || edit.value > max
                || edit.type?.width !== (edit.register === 'pc' ? 2 : 1)
                || edit.type?.signed !== false) {
                throw new RangeError('Register edit has an invalid location or value');
            }
            result = invokeNative('_vice_web_monitor_mutate_register',
                [id, edit.expected, edit.value, stopToken.mapping, stopToken.mutationGeneration]);
        } else if (edit?.kind === 'memory') {
            address = edit.address;
            const expected = edit.expected instanceof Uint8Array ? edit.expected : null;
            written = edit.value instanceof Uint8Array ? edit.value : null;
            if (!expected || !written || !Number.isInteger(address) || address < 0
                || expected.length < 1 || expected.length > 4 || written.length !== expected.length
                || address + expected.length > 0x10000 || edit.type?.width !== expected.length
                || typeof edit.type?.signed !== 'boolean') {
                throw new RangeError('Memory edit needs a concrete 1–4 byte location and expected value');
            }
            if (!this.canEditDebuggerRam(stopToken, address, written.length)) {
                throw new Error('This address is not proven CPU-visible ordinary RAM');
            }
            if (edit.indirection) {
                const cell = edit.indirection;
                if (!Number.isInteger(cell.address) || cell.address < 0 || cell.address > 0xfffe
                    || !(cell.expected instanceof Uint8Array) || cell.expected.length !== 2
                    || !this.canEditDebuggerRam(stopToken, cell.address, 2)) {
                    throw new Error('Pointer cell is not a proven stopped RAM location');
                }
                /* This inspection and the native compare/write below are one
                 * synchronous worker/runtime command, with no guest cycles or
                 * await between them. The native call rechecks pause and serial. */
                const actualCell = this.monitor.inspectMemory(cell.address, 2).bytes;
                if (actualCell[0] !== cell.expected[0] || actualCell[1] !== cell.expected[1]) {
                    throw new Error('Struct pointer changed since the edit was prepared');
                }
            }
            const module = this.module;
            if (typeof module._malloc !== 'function' || typeof module._free !== 'function'
                || !(module.HEAPU8 instanceof Uint8Array)) {
                throw new Error('Native debugger mutation buffer is unavailable');
            }
            const pointer = module._malloc(expected.length * 2);
            if (!Number.isInteger(pointer) || pointer <= 0) throw new Error('Native debugger mutation allocation failed');
            try {
                module.HEAPU8.set(expected, pointer);
                module.HEAPU8.set(written, pointer + expected.length);
                result = invokeNative('_vice_web_monitor_mutate_memory',
                    [address, pointer, pointer + expected.length, expected.length,
                        stopToken.mapping, stopToken.mutationGeneration]);
            } finally {
                try { module._free(pointer); }
                catch (error) { throw commitError(error, true); }
            }
        } else {
            throw new TypeError('Debugger edit must name a register or concrete RAM location');
        }
        if (result !== 0) throw commitError(`Native debugger mutation rejected (${result})`, result === -6);
        try {
            const stopped = this.captureDebuggerStop(256);
            const actual = address === null
                ? stopped.registers[edit.register]
                : this.inspectAtStop(stopped.stopToken,
                    [{ space: 'cpu', address, length: written.length }]).ranges[0].bytes;
            const matches = address === null ? actual === edit.value
                : written.every((byte, index) => actual[index] === byte);
            if (!matches) throw new Error('Debugger mutation readback differs from the requested value');
            return Object.freeze({ stopped, actual, address, mutationGeneration: stopped.stopToken.mutationGeneration });
        } catch (error) {
            this.invalidateDebuggerStop();
            throw commitError(error, true);
        }
    }

    addMonitorBreakpointGuard(address, mapping, bytes, memspace = 1) {
        this.assertUsable();
        if (!this.readDebuggerCapabilities().contextAwareCheckpoints) throw new Error('Context-aware checkpoints are unavailable');
        if (memspace !== 1) throw new Error('Drive CPU guarded checkpoints are unavailable');
        const data = bytes instanceof Uint8Array ? bytes : Uint8Array.from(bytes || []);
        if (data.length < 1 || data.length > 8) throw new RangeError('Checkpoint guard needs 1–8 expected bytes');
        const module = this.module;
        if (typeof module._malloc !== 'function' || typeof module._free !== 'function' || !(module.HEAPU8 instanceof Uint8Array)) {
            throw new Error('Checkpoint guard transfer is unavailable');
        }
        const pointer = module._malloc(data.length);
        if (!pointer) throw new Error('Checkpoint guard allocation failed');
        try {
            module.HEAPU8.set(data, pointer);
            const guardId = Number(maybeCall(module, ['_vice_web_monitor_breakpoint_guard_set'],
                [Math.trunc(address), Math.trunc(memspace), Math.trunc(mapping), pointer, data.length]));
            if (!Number.isInteger(guardId) || guardId < 1) throw new Error('Checkpoint guard registration failed');
            return guardId;
        } finally {
            module._free(pointer);
        }
    }

    removeMonitorBreakpointGuard(guardId) {
        this.assertUsable();
        const result = maybeCall(this.module, ['_vice_web_monitor_breakpoint_guard_clear'], [Math.trunc(guardId)]);
        if (result !== 0) throw new Error('Checkpoint guard removal failed');
        return true;
    }

    addMonitorBreakpointOwner(address, mapping, bytes, program, memspace = 1) {
        this.assertUsable();
        if (!this.readDebuggerCapabilities().nativeConditionalOwners) throw new Error('Native conditional owners are unavailable');
        if (memspace !== 1) throw new Error('Drive CPU conditional checkpoints are unavailable');
        const data = bytes instanceof Uint8Array ? bytes : Uint8Array.from(bytes || []);
        const words = program instanceof Int32Array ? program : Int32Array.from(program || []);
        if (data.length > 8 || words.length % 2 || words.length > 512) throw new RangeError('Conditional owner exceeds native limits');
        const module = this.module;
        const bytesPointer = data.length ? module._malloc(data.length) : 0;
        const wordsPointer = words.length ? module._malloc(words.byteLength) : 0;
        if ((data.length && !bytesPointer) || (words.length && !wordsPointer)) {
            if (bytesPointer) module._free(bytesPointer);
            if (wordsPointer) module._free(wordsPointer);
            throw new Error('Conditional owner allocation failed');
        }
        try {
            if (bytesPointer) module.HEAPU8.set(data, bytesPointer);
            if (wordsPointer) module.HEAPU8.set(new Uint8Array(words.buffer, words.byteOffset, words.byteLength), wordsPointer);
            const id = Number(maybeCall(module, ['_vice_web_monitor_owner_set'],
                [Math.trunc(address), memspace, Math.trunc(mapping), bytesPointer, data.length,
                    wordsPointer, words.length / 2]));
            if (!Number.isInteger(id) || id < 1) throw new Error(`Conditional owner installation failed (${id})`);
            return id;
        } finally {
            if (bytesPointer) module._free(bytesPointer);
            if (wordsPointer) module._free(wordsPointer);
        }
    }

    removeMonitorBreakpointOwner(ownerId) {
        this.assertUsable();
        if (!this.readDebuggerCapabilities().nativeConditionalOwners) throw new Error('Native conditional owners are unavailable');
        const result = Number(maybeCall(this.module, ['_vice_web_monitor_owner_clear'], [Math.trunc(ownerId)]));
        if (result !== 0) throw new Error('Conditional owner removal failed');
        return true;
    }

    stepPastMonitorBreakpoint(address) {
        this.assertUsable();
        if (!this.readDebuggerCapabilities().nativeStepPast) throw new Error('Native checkpoint stepping is unavailable');
        const result = maybeCall(this.module, ['_vice_web_monitor_breakpoint_step_past'], [Math.trunc(address)]);
        if (result !== 1) throw new Error('Cannot step past this checkpoint at the current stop');
        this.invalidateDebuggerStop();
        if (this.video && typeof this.video.start === 'function') this.video.start();
        if (this.audio && typeof this.audio.resume === 'function') this.audio.resume();
        this.state = STATE_RUNNING;
        return this.readState();
    }

    stepMonitorInstruction() {
        this.assertUsable();
        if (!this.readDebuggerCapabilities().nativeInstructionStep) {
            throw new Error('Native instruction stepping is unavailable');
        }
        const result = maybeCall(this.module, ['_vice_web_monitor_step_instruction'], []);
        if (result !== 1) throw new Error('Cannot step the current paused instruction');
        this.invalidateDebuggerStop();
        if (this.video && typeof this.video.start === 'function') this.video.start();
        if (this.audio && typeof this.audio.resume === 'function') this.audio.resume();
        this.state = STATE_RUNNING;
        return this.readState();
    }

    stepMonitorFrame(stopToken) {
        this.assertUsable();
        this.assertDebuggerStopToken(stopToken);
        if (!this.readDebuggerCapabilities().nativeFrameStep) {
            throw new Error('Native VIC frame stepping is unavailable');
        }
        const pc = this.monitor.readRegisters().pc & 0xffff;
        const epoch = Number(maybeCall(this.module, ['_vice_web_frame_step_epoch'], [])) | 0;
        const result = maybeCall(this.module, ['_vice_web_frame_step_arm'], [pc, stopToken.mapping, epoch]);
        if (result !== 1) throw new Error('Cannot arm VIC frame step at this debugger stop');
        this.invalidateDebuggerStop();
        this.video?.start?.();
        this.audio?.resume?.();
        this.state = STATE_RUNNING;
        return this.readState();
    }

    readMonitorFrameStepStatus() {
        this.assertUsable();
        if (!this.readDebuggerCapabilities().nativeFrameStep) return Object.freeze({ state: 'unavailable' });
        const code = Number(maybeCall(this.module, ['_vice_web_frame_step_status'], [])) | 0;
        const names = ['idle', 'armed', 'vic-event-seen', 'stopped', 'cancelled'];
        if (code !== 3) return Object.freeze({ state: names[code] || 'unavailable' });
        const read = name => Number(maybeCall(this.module, [name], [])) | 0;
        const lo = read('_vice_web_frame_step_stop_clock_lo') >>> 0;
        const hi = read('_vice_web_frame_step_stop_clock_hi') >>> 0;
        return Object.freeze({ state: 'stopped', epoch: read('_vice_web_frame_step_stop_epoch') >>> 0,
            pc: read('_vice_web_frame_step_stop_pc') & 0xffff,
            mapping: read('_vice_web_frame_step_stop_mapping'),
            rasterLine: read('_vice_web_frame_step_stop_line'),
            rasterCycle: read('_vice_web_frame_step_stop_cycle'),
            cpuClock: hi * 0x100000000 + lo });
    }

    clearMonitorBreakpointHit() {
        this.assertUsable();
        maybeCall(this.module, ['_vice_web_monitor_breakpoint_hit_clear', 'vice_web_monitor_breakpoint_hit_clear'], []);
        return this.readMonitorBreakpointHit();
    }

    executeMonitorCommand(command) {
        this.assertUsable();
        this.invalidateDebuggerStop();
        // Arbitrary monitor commands may mutate registers, memory or mappings.
        this.profiler?.invalidate();
        return this.monitor.executeCommand(command);
    }

    inspectMemory(address, length) {
        this.assertUsable();
        return this.monitor.inspectMemory(address, length);
    }

    writeMemory(address, bytes, options = {}) {
        this.assertUsable();
        this.invalidateDebuggerStop();
        this.profiler?.invalidate();
        const written = this.monitor.writeMemory(address, bytes);
        if (options.profilerArtifact && this.profilerAnalysis) {
            // Source evidence comes from this actual successful write, not a
            // later whole-image comparison after the guest has modified data.
            const observed = Array.isArray(bytes) ? new Uint8Array(bytes) : copyBytes(bytes);
            return this.profilerAnalysis.programLoaded(written.address, observed, options.profilerArtifact)
                .then(profilerBinding => ({ ...written, profilerBinding }));
        }
        return written;
    }

    readProfilerStatus() {
        this.assertUsable();
        this.profiler ??= new ViceWebProfilerCapture(this.module);
        return this.profiler.readStatus();
    }

    async enableProfilerAnalysis(options) {
        this.assertUsable();
        if (!this.readProfilerStatus().supported) throw new Error('Restart explicitly in the profiling runtime first');
        if (!this.profilerAnalysis) {
            const { createProfilerAnalysis } = await import('./profiler-analysis.mjs');
            this.profilerAnalysis = createProfilerAnalysis(this, options);
        }
        return { enabled: true };
    }

    registerProfilerRange(options) { return this.requireProfilerAnalysis().registerRange(options); }
    registerProfilerBuild(options) { return this.requireProfilerAnalysis().registerBuild(options); }
    analyzeProfilerCapture(token) { return this.requireProfilerAnalysis().analyze(token); }
    importProfilerCapture(file) { return this.requireProfilerAnalysis().importFile(file); }
    queryProfilerAnalysis(options) { return this.requireProfilerAnalysis().query(options); }
    exportProfilerChunk(options) { return this.requireProfilerAnalysis().exportChunk(options); }
    clearProfilerAnalysis() { return this.requireProfilerAnalysis().clear(); }
    requireProfilerAnalysis() {
        this.assertUsable();
        if (!this.profilerAnalysis) throw new Error('Profiler analysis is not enabled');
        return this.profilerAnalysis;
    }

    startProfilerCapture(options) {
        this.assertUsable();
        this.profilerAnalysis?.assertCaptureReady();
        if (this.state !== STATE_RUNNING && this.state !== STATE_PAUSED) throw new Error('boot the runtime before profiling');
        this.profiler ??= new ViceWebProfilerCapture(this.module);
        return this.profiler.start(options);
    }

    stopProfilerCapture(token) {
        this.assertUsable();
        if (!this.profiler) throw new Error('no profiler capture');
        return this.profiler.stop(token);
    }

    clearProfilerCapture(token) {
        this.assertUsable();
        if (!this.profiler) throw new Error('no profiler capture');
        return this.profiler.clear(token);
    }

    captureProfilerSnapshot(token) {
        this.assertUsable();
        if (!this.profiler) throw new Error('no profiler capture');
        return this.profiler.snapshot(token);
    }

    releaseProfilerSnapshot(lease) {
        // A transferred snapshot may outlive reset/destroy. Releasing its
        // lease must not consult or touch the obsolete native memory.
        if (!this.profiler) throw new Error('no profiler snapshot');
        return this.profiler.release(lease);
    }

    readRegisters() {
        this.assertUsable();
        return this.monitor.readRegisters();
    }

    disassemble(address, count) {
        this.assertUsable();
        return this.monitor.disassemble(address, count);
    }

    createDiagnosticBundle() {
        this.assertUsable();
        return this.monitor.createDiagnosticBundle();
    }

    saveSession(name, options) {
        this.assertUsable();
        return this.sessions.saveState(name, options);
    }

    restoreSession(record) {
        this.assertUsable();
        return this.sessions.restoreState(record);
    }

    configureAutosave(options) {
        this.assertUsable();
        return this.sessions.configureAutosave(options);
    }

    exportReproBundle(options) {
        this.assertUsable();
        return this.sessions.exportReproBundle(options);
    }

    importReproBundle(bundle) {
        this.assertUsable();
        return this.sessions.importReproBundle(bundle);
    }

    importMediaFallback(media) {
        const unit = Number.isFinite(media.unit) ? Math.trunc(media.unit) : 8;
        const kind = String(media.kind || 'disk');
        const name = String(media.name || `unit-${unit}.bin`);
        const bytes = copyBytes(media.bytes || new Uint8Array());
        const path = this.platform && typeof this.platform.writeFile === 'function'
            ? this.platform.writeFile(`media/${name}`, bytes)
            : `/vice/user/media/${name}`;
        const key = `${kind}:${unit}:${name}`;
        return Object.freeze({ key, kind, unit, name, path, byteLength: bytes.byteLength });
    }

    emitInputToModule(event) {
        if (event && event.type === 'joystick') {
            callBridge(this.module, 'vice_web_write_input', 'number', ['string', 'string', 'number', 'number', 'string'], [
                event.type,
                event.code || '',
                event.pressed ? 1 : 0,
                event.port ?? -1,
                event.value === undefined || event.value === null ? '' : String(event.value)
            ], ['_vice_web_write_input', 'vice_web_write_input']);
            return;
        }
        if (event && event.type === 'key') {
            callBridge(this.module, 'vice_web_write_input', 'number', ['string', 'string', 'number', 'number', 'string'], [
                event.type,
                event.code || '',
                event.pressed ? 1 : 0,
                event.port ?? -1,
                event.value === undefined || event.value === null ? '' : String(event.value)
            ], ['_vice_web_write_input', 'vice_web_write_input']);
            return;
        }
        const payload = keyboardBufferPayload(event);
        if (payload === null) {
            return;
        }
        callBridge(this.module, 'vice_web_write_input', 'number', ['string', 'string', 'number', 'number', 'string'], [
            event.type,
            event.code || '',
            event.pressed ? 1 : 0,
            event.port ?? -1,
            payload
        ], ['_vice_web_write_input', 'vice_web_write_input']);
    }

    reportError(error, channel = 'runtime') {
        const event = Object.freeze({
            channel: String(channel),
            message: describeErrorValue(error),
            stack: error instanceof Error ? error.stack : undefined
        });
        this.errors.push(event);
        const diagnostic = this.platform && typeof this.platform.emitDiagnostic === 'function';
        if (diagnostic) {
            this.platform.emitDiagnostic('error', event.channel, event.message, { stack: event.stack });
        }
        return event;
    }

    assertName(value, label) {
        const name = String(value || '').trim();
        if (!name) {
            throw new TypeError(`${label} must be a non-empty string`);
        }
        return name;
    }

    normalizeDriveUnit(unit) {
        const number = Number(unit);
        if (!Number.isFinite(number) || number < 8 || number > 11) {
            throw new RangeError('drive unit must be between 8 and 11');
        }
        return Math.trunc(number);
    }

    assertUsable() {
        if (this.state === STATE_DESTROYED) {
            throw new Error('emulator instance has been destroyed');
        }
    }
}

export async function createViceEmulator(moduleOrFactory, options = {}) {
    const module = typeof moduleOrFactory === 'function'
        ? await moduleOrFactory({ noInitialRun: true, ...(options.moduleOptions || {}) })
        : moduleOrFactory;
    const runtime = new ViceEmulatorRuntime(module, options);
    if (options.autoBoot) {
        await runtime.boot(options.boot || {});
    }
    return runtime;
}

export const viceWebMachines = Object.freeze(Object.fromEntries(viceWebMachineProfiles.flatMap((profile) => [
    [profile.id, profile.id],
    [profile.executable, profile.id],
    [profile.family, profile.id],
    ...profile.aliases.map((alias) => [alias, profile.id])
])));
export const viceWebRuntimeStates = Object.freeze([STATE_CREATED, STATE_RUNNING, STATE_PAUSED, STATE_DESTROYED]);
export {
    createViceWebAttachmentPlan,
    createViceWebAudioPipeline,
    createViceWebInputController,
    createViceWebMediaManager,
    createViceWebMonitorDebugger,
    createViceWebSessionManager,
    createViceWebVideoRenderer,
    getViceWebMachineProfile,
    listViceWebMachineProfiles,
    validateViceWebMediaForMachine,
    viceWebMachineProfiles
};
