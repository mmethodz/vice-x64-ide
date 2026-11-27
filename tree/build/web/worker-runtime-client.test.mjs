import assert from 'node:assert/strict';
import { createViceWorkerRuntimeClient } from './worker-runtime-client.mjs';

const workerMessages = [];
const readyState = {
    lifecycle: 'created',
    machine: 'x64sc',
    machineProfile: { id: 'x64sc', label: 'C64', family: 'c64' },
    resources: {},
    media: [],
    mediaAttachments: [],
    configuration: {},
    frame: { width: 384, height: 272, frameNumber: 0, ready: false },
    audio: { sampleRate: 48000, queuedSamples: 0, underruns: 0, active: false, unlocked: false },
    input: null,
    monitor: null,
    session: null,
    errors: []
};

class FakeWorker {
    constructor(url, options) {
        this.url = url;
        this.options = options;
        this.onmessage = null;
        this.onerror = null;
        this.terminated = false;
    }

    postMessage(message) {
        workerMessages.push(message);
        if (message.type === 'init') {
            queueMicrotask(() => this.onmessage({ data: { type: 'ready', state: readyState } }));
        }
        if (message.type === 'call') {
            const lifecycle = message.method === 'boot' ? 'running' : message.method === 'destroy' ? 'destroyed' : readyState.lifecycle;
            queueMicrotask(() => this.onmessage({
                data: {
                    type: 'response',
                    id: message.id,
                    result: { ...readyState, lifecycle },
                    state: { ...readyState, lifecycle }
                }
            }));
        }
    }

    terminate() {
        this.terminated = true;
    }
}

const previousWorker = globalThis.Worker;
const previousRequestAnimationFrame = globalThis.requestAnimationFrame;
const frameCallbacks = [];
globalThis.Worker = FakeWorker;
globalThis.requestAnimationFrame = (callback) => {
    frameCallbacks.push(callback);
    return frameCallbacks.length;
};

const client = await createViceWorkerRuntimeClient({
    moduleUrl: 'http://127.0.0.1:8090/out/build/src/x64sc.js',
    wasmBaseUrl: 'http://127.0.0.1:8090/out/build/src/',
    stamp: 'test',
    machine: 'c64sc'
});

assert.equal(workerMessages[0].type, 'init');
assert.equal(client.state, 'created');
assert.equal((await client.boot()).lifecycle, 'running');
assert.equal(workerMessages.find((message) => message.method === 'boot').type, 'call');
const failedMutation = client.call('commitDebuggerMutation', []);
client.handleWorkerMessage({ type: 'response', id: workerMessages.at(-1).id,
    error: { message: 'native readback failed', debuggerStopInvalidated: true,
        mutationUncertain: true } });
await assert.rejects(failedMutation, error => error.debuggerStopInvalidated === true
    && error.mutationUncertain === true && /readback failed/u.test(error.message));

const canvas = {
    width: 0,
    height: 0,
    style: {},
    getContext: () => ({ putImageData: () => {} })
};
assert.equal(client.bindVideoTarget(canvas, { width: 320, height: 200 }).width, 320);
client.handleWorkerMessage({
    type: 'frame',
    frame: {
        width: 320,
        height: 200,
        frameNumber: 7,
        pixels: new Uint8ClampedArray(320 * 200 * 4)
    }
});
assert.notDeepEqual(workerMessages.at(-1), { type: 'frameAck', frameNumber: 7 });
assert.equal(frameCallbacks.length, 1);
frameCallbacks.shift()();
assert.deepEqual(workerMessages.at(-1), { type: 'frameAck', frameNumber: 7 });

client.handleWorkerMessage({
    type: 'audioSamples',
    samples: new Float32Array([0, 0.5, -0.5]),
    sampleRate: 48000,
    channels: 1
});
assert.equal(client.captureAudioStatus().totalSamples, 3);
await client.loadSnapshot({ name: 'state.vsf', bytes: new Uint8Array([1, 2, 3]) });
assert.equal(workerMessages.some((message) => message.method === 'loadSnapshot'), true);
assert.equal(client.captureAudioStatus().totalSamples, 0);
assert.equal(client.captureFrameStatus().frameNumber, 0);
await client.setAudioEnabled(false);
assert.equal(workerMessages.some((message) => message.method === 'setAudioEnabled'), true);
const directAudioPort = { postMessage: () => {} };
client.audio.takeWorkerAudioPort = () => directAudioPort;
await client.unlockAudio({ resume: () => {} });
assert.equal(workerMessages.some((message) => message.type === 'attachAudioPort' && message.port === directAudioPort), true);
await client.loadMedia({ name: 'loader.prg', kind: 'program', autorun: false, bytes: new Uint8Array([1, 8, 0, 0]) });
const loadMediaMessage = workerMessages.find((message) => message.method === 'loadMedia');
assert.equal(loadMediaMessage.args[0].autorun, false);
assert.equal(loadMediaMessage.args[0].kind, 'program');
await client.loadMedia({ name: 'music.sid', kind: 'psid', tune: 3, bytes: new Uint8Array([1, 2]) });
const tunedLoadMediaMessage = workerMessages.filter((message) => message.method === 'loadMedia').at(-1);
assert.equal(tunedLoadMediaMessage.args[0].kind, 'psid');
assert.equal(tunedLoadMediaMessage.args[0].tune, 3);
await client.stageDiskSet({ id: 'campaign', unit: 8, disks: [{ id: 'side-a', bytes: new Uint8Array([1, 2, 3]) }] });
const stageDiskMessage = workerMessages.find((message) => message.method === 'stageDiskSet');
assert.equal(stageDiskMessage.args[0].disks[0].id, 'side-a');
await client.mountStagedDisk('side-a', 8);
assert.equal(workerMessages.some((message) => message.method === 'mountStagedDisk'), true);
await client.captureDisk(8);
assert.equal(workerMessages.some((message) => message.method === 'captureDisk'), true);
await client.startProgram(0xc000, new Uint8Array([0x78, 0x60]), { startAddress: 0xc001 });
const startProgramMessage = workerMessages.find((message) => message.method === 'startProgram');
assert.equal(startProgramMessage.args[0], 0xc000);
assert.deepEqual([...startProgramMessage.args[1]], [0x78, 0x60]);
assert.equal(startProgramMessage.args[2].startAddress, 0xc001);
await client.writeMemory(0xc000, new Uint8Array([0xa9, 0x01]));
const writeMemoryMessage = workerMessages.find((message) => message.method === 'writeMemory');
assert.equal(writeMemoryMessage.args[0], 0xc000);
assert.deepEqual([...writeMemoryMessage.args[1]], [0xa9, 0x01]);
await client.writeMemory(0xc000, [0xea], {profilerArtifact:'a'.repeat(64)});
assert.equal(workerMessages.findLast(message=>message.method==='writeMemory').args[2].profilerArtifact,'a'.repeat(64));
await client.startProgram(0xc000,new Uint8Array([0xea]),{profilerArtifact:'a'.repeat(64)});
assert.equal(workerMessages.findLast(message=>message.method==='startProgram').args[2].profilerArtifact,'a'.repeat(64));

const watchedMemory = [];
const unsubscribeMemory = client.subscribeMemory(0xc100, 13, (update) => watchedMemory.push(update));
assert.deepEqual(workerMessages.at(-1), { type: 'watchMemory', address: 0xc100, length: 13 });
client.handleWorkerMessage({
    type: 'memoryWatch',
    address: 0xc100,
    length: 13,
    bytes: new Uint8Array([1, 0, 2, 6, 0, 0, 0, 0, 0, 0, 4, 4, 4])
});
assert.equal(watchedMemory.length, 1);
assert.equal(watchedMemory[0].bytes[10], 4);
unsubscribeMemory();
assert.deepEqual(workerMessages.at(-1), { type: 'watchMemory', length: 0 });
client.handleWorkerMessage({
    type: 'memoryWatch',
    address: 0xc100,
    length: 13,
    bytes: new Uint8Array(13)
});
assert.equal(watchedMemory.length, 1);

client.saveConfiguration({ scanlinesEnabled: false, VICIIPALScanLineShade: '0' });
client.handleWorkerMessage({
    type: 'state',
    state: { ...readyState, configuration: {}, resources: { VICIIPALScanLineShade: '750' } }
});
assert.equal(client.loadConfiguration().scanlinesEnabled, false);
assert.equal(client.readState().configuration.VICIIPALScanLineShade, '0');
client.updateState({ configuration: { displayScale: '2', scanlinesEnabled: true } });
assert.equal(client.loadConfiguration().displayScale, '2');
assert.equal(client.loadConfiguration().scanlinesEnabled, false);

client.writeInput({ type: 'joystick', code: 'fire', pressed: true, port: 2, value: 1 });
assert.equal(workerMessages.some((message) => message.method === 'writeInput'), true);

await client.attachDiskImage(8, '/vice/user/media/demo.d64', 'demo.d64');
assert.equal(workerMessages.some((message) => message.method === 'attachDiskImage'), true);
await client.autostartProgram('/vice/user/media/intro.prg', { autorun: false });
assert.equal(workerMessages.some((message) => message.method === 'autostartProgram'), true);
await client.attachCartridgeImage('/vice/user/media/cart.crt', 'cart.crt');
assert.equal(workerMessages.some((message) => message.method === 'attachCartridgeImage'), true);
await client.cartridgeCapabilities();
assert.equal(workerMessages.some((message) => message.method === 'cartridgeCapabilities'), true);
await client.detachCartridge();
assert.equal(workerMessages.some((message) => message.method === 'detachCartridge'), true);
await client.setWarpEnabled(true);
assert.equal(workerMessages.some((message) => message.method === 'setWarpEnabled'), true);
await client.detachDisk(8);
assert.equal(workerMessages.some((message) => message.method === 'detachDisk'), true);

await client.saveSession('quick.vsf', { persist: true });
assert.equal(workerMessages.some((message) => message.method === 'saveSession'), true);
await client.restoreSession();
assert.equal(workerMessages.some((message) => message.method === 'restoreSession'), true);

const worker = client.worker;
for (const [method, argument] of [
    ['readProfilerStatus', undefined],
    ['startProfilerCapture', { epoch: 7, mode: 'detail', frames: 1 }],
    ['stopProfilerCapture', { epoch: 7, captureId: 9 }],
    ['clearProfilerCapture', { epoch: 7, captureId: 9 }],
    ['captureProfilerSnapshot', { epoch: 7, captureId: 9 }],
    ['releaseProfilerSnapshot', { epoch: 7, captureId: 9, leaseId: 1 }]
]) {
    await client[method](argument);
    const message = workerMessages.at(-1);
    assert.equal(message.method, method);
    assert.deepEqual(message.args, argument === undefined ? [] : [argument]);
}
for (const [method, args] of [
    ['readDebuggerCapabilities', []],
    ['captureDebuggerStop', [24]],
    ['addMonitorBreakpointGuard', [0xc000, 7, Uint8Array.of(0x4c, 0x00, 0xc0), 1]],
    ['removeMonitorBreakpointGuard', [12]],
    ['addMonitorBreakpointOwner', [0xc000, 7, Uint8Array.of(0x4c), Int32Array.of(2, 2, 1, 3, 10, 0), 1]],
    ['removeMonitorBreakpointOwner', [23]],
    ['stepPastMonitorBreakpoint', [0xc000]],
    ['stepMonitorInstruction', []],
    ['stepMonitorFrame', [{ runtimeId: 'probe', epoch: 1, serial: 2, mapping: 7 }]],
    ['readMonitorFrameStepStatus', []],
    ['readMonitorBreakpointHit', []],
    ['clearMonitorBreakpointHit', []]
]) {
    await client[method](...args);
    const message = workerMessages.at(-1);
    assert.equal(message.method, method);
    assert.deepEqual(message.args, args);
}
await client.destroy();
assert.equal(worker.terminated, true);
assert.equal(client.worker, null);
assert.equal(client.state, 'destroyed');

globalThis.Worker = previousWorker;
globalThis.requestAnimationFrame = previousRequestAnimationFrame;

console.log('worker runtime client tests passed');
