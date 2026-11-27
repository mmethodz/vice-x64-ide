import assert from 'node:assert/strict';
import { createD64Image } from './web64-ide/d64-writer.mjs';
import { createMagicDeskCrt } from './web64-ide/magic-desk-crt.mjs';
import { createMemoryStorage } from './media-persistence.mjs';
import { createViceWebPlatform } from './platform-abstraction.mjs';
import {
    ViceEmulatorRuntime,
    createViceEmulator,
    createViceWebAudioPipeline,
    createViceWebInputController,
    createViceWebMediaManager,
    createViceWebMonitorDebugger,
    createViceWebSessionManager,
    createViceWebVideoRenderer,
    getViceWebMachineProfile,
    listViceWebMachineProfiles,
    validateViceWebMediaForMachine,
    viceWebMachineProfiles,
    viceWebMachines,
    viceWebRuntimeStates
} from './runtime-api.mjs';

let now = 2000;
const diagnostics = [];
const calls = [];
let nativeFrameNumber = 7;
const heapBuffer = new ArrayBuffer(65536);
let heapOffset = 4096;
const platform = createViceWebPlatform({
    clock: () => now,
    sleep: async (milliseconds) => {
        now += milliseconds;
    },
    logger: (event) => diagnostics.push(event)
});
platform.install({});

const module = {
    HEAPU8: new Uint8Array(heapBuffer),
    _malloc: (size) => {
        const pointer = heapOffset;
        heapOffset += Math.max(1, size);
        return pointer;
    },
    _free: (pointer) => calls.push(['free', pointer]),
    viceWebPlatform: platform.exports(),
    _vice_web_select_machine: (machine) => calls.push(['machine', machine]),
    _vice_web_boot: () => calls.push(['boot']),
    _vice_web_reset: (mode) => calls.push(['reset', mode]),
    _vice_web_pause: () => calls.push(['pause']),
    _vice_web_pause_status: () => 1,
    _vice_web_resume: () => calls.push(['resume']),
    _vice_web_step: (cycles) => calls.push(['step', cycles]),
    _vice_web_load_media: (kind, unit, path) => calls.push(['media', kind, unit, path]),
    _vice_web_load_psid: (path, tune) => {
        calls.push(['loadPsid', path, tune]);
        return 0;
    },
    _vice_web_attach_disk: (unit, path) => {
        calls.push(['attachDisk', unit, path]);
        return 0;
    },
    _vice_web_autostart_prg: (path, autorun) => {
        calls.push(['autostartPrg', path, autorun]);
        return 0;
    },
    _vice_web_attach_cartridge: (path) => {
        calls.push(['attachCartridge', path]);
        return 0;
    },
    _vice_web_detach_cartridge: () => { calls.push(['detachCartridge']); return 0; },
    _vice_web_cartridge_id: () => calls.some(call => call[0] === 'detachCartridge') ? -1 : 19,
    _vice_web_detach_disk: (unit) => calls.push(['detachDisk', unit]),
    _vice_web_drive_led: (unit) => unit === 8 ? 720 : 0,
    _vice_web_drive_led2: () => 0,
    _vice_web_drive_track: (unit) => unit === 8 ? 18 : 0,
    _vice_web_drive_half_track: (unit) => unit === 8 ? 36 : 0,
    _vice_web_drive_sector: () => -1,
    _vice_web_drive_side: () => 0,
    _vice_web_drive_image_attached: (unit) => unit === 8 ? 1 : 0,
    _vice_web_set_resource: (name, value) => calls.push(['resource', name, value]),
    _vice_web_set_warp_enabled: (enabled) => {
        calls.push(['warp', enabled]);
        return enabled;
    },
    _vice_web_write_input: (type, code, pressed, port, value) => calls.push(['input', type, code, pressed, port, value]),
    _vice_web_audio_set_enabled: (enabled) => calls.push(['audioEnabled', enabled]),
    _vice_web_audio_reset: () => calls.push(['audioReset']),
    _vice_web_frame_number: () => nativeFrameNumber,
    _vice_web_frame_presented: (frame, width, height) => calls.push(['frame', frame, width, height]),
    _vice_web_monitor_breakpoint_set: (address, enabled) => calls.push(['breakpoint', address, enabled]),
    _vice_web_monitor_breakpoint_clear: (address) => calls.push(['clearBreakpoint', address]),
    _vice_web_monitor_memory_write: (address, pointer, length) => calls.push(['writeMemory', address, [...module.HEAPU8.slice(pointer, pointer + length)]]),
    _vice_web_run_program: (loadAddress, startAddress, pointer, length) => {
        calls.push(['runProgram', loadAddress, startAddress, [...module.HEAPU8.slice(pointer, pointer + length)]]);
        return 0;
    },
    _vice_web_run_program_pending: () => 0,
    _vice_web_run_program_result: () => 0,
    _vice_web_save_snapshot: (path) => {
        calls.push(['save', path]);
        platform.writeFile(path, new Uint8Array([4, 5, 6]));
    },
    _vice_web_load_snapshot: (path) => calls.push(['loadSnapshot', path]),
    vice_web_monitor_registers: () => ({ pc: 49152, a: 1, x: 2, y: 3, sp: 255, flags: 32 }),
    vice_web_monitor_memory: () => new Uint8Array([12, 13]),
    vice_web_monitor_disassemble: () => ['0xc000  nop'],
    vice_web_frame_status: () => ({ width: 384, height: 272, frameNumber: 7, ready: true }),
    vice_web_audio_status: () => ({ sampleRate: 48000, queuedSamples: 512, underruns: 1, active: true })
};

assert.equal(viceWebMachines.c64sc, 'x64sc');
assert.deepEqual(viceWebRuntimeStates, ['created', 'running', 'paused', 'destroyed']);
assert.equal(typeof createViceWebVideoRenderer, 'function');
assert.equal(typeof createViceWebAudioPipeline, 'function');
assert.equal(typeof createViceWebInputController, 'function');
assert.equal(typeof createViceWebMediaManager, 'function');
assert.equal(typeof createViceWebMonitorDebugger, 'function');
assert.equal(typeof createViceWebSessionManager, 'function');
assert.equal(getViceWebMachineProfile('vic20').id, 'xvic');
assert.equal(validateViceWebMediaForMachine('xpet', { kind: 'cartridge' }).supported, false);
assert.ok(listViceWebMachineProfiles().length >= 10);
assert.ok(viceWebMachineProfiles.some((profile) => profile.id === 'vsid'));

const storage = createMemoryStorage();
const runtime = await createViceEmulator(module, {
    machine: 'c64sc',
    resources: { InitialWarpMode: 0 },
    storage,
    persistenceOptions: { clock: () => Date.UTC(2026, 5, 12, 8, 0, 0) }
});
assert.ok(runtime instanceof ViceEmulatorRuntime);
assert.equal(runtime.state, 'created');
assert.equal(runtime.getMachineProfile().family, 'c64');
assert.equal(runtime.listMachineProfiles().some((profile) => profile.id === 'x128'), true);
assert.deepEqual(runtime.listAvailableMachineProfiles().map((profile) => profile.id), ['x64sc']);
assert.equal(runtime.isMachineAvailable('vic20'), false);
assert.equal(runtime.validateMediaAttachment({ kind: 'disk' }).supported, true);

const bootState = await runtime.boot({ resources: { MachineVideoStandard: 'PAL' } });
assert.equal(bootState.lifecycle, 'running');
assert.equal(bootState.machine, 'x64sc');
assert.equal(bootState.machineProfile.id, 'x64sc');
assert.deepEqual(calls.slice(0, 5), [
    ['resource', 'SidEngine', '1'],
    ['resource', 'SidResidSampling', '0'],
    ['machine', 'x64sc'],
    ['boot'],
    ['resource', 'MachineVideoStandard', '1'],
]);

assert.equal(await runtime.setResource('SidEngine', 'resid'), 'resid');
assert.equal(runtime.getResource('SidEngine'), 'resid');
await runtime.setWarpEnabled(true);
assert.deepEqual(calls.findLast((call) => call[0] === 'warp'), ['warp', 1]);

await runtime.reset('power');
assert.deepEqual(calls.findLast((call) => call[0] === 'reset'), ['reset', 1]);

await runtime.pause();
assert.equal(runtime.state, 'paused');
runtime.resume();
assert.equal(runtime.state, 'running');
await runtime.step(32);
assert.deepEqual(calls.findLast((call) => call[0] === 'step'), ['step', 32]);

const startedProgram = await runtime.startProgram(0xc000, new Uint8Array([0x78, 0x60]), { startAddress: 0xc001 });
assert.equal(startedProgram.loadAddress, 0xc000);
assert.equal(startedProgram.startAddress, 0xc001);
assert.equal(startedProgram.byteLength, 2);
assert.deepEqual(calls.findLast((call) => call[0] === 'runProgram'), ['runProgram', 0xc000, 0xc001, [0x78, 0x60]]);
assert.equal(runtime.state, 'running');

const canvas = {
    width: 0,
    height: 0,
    style: {},
    frames: [],
    getContext() {
        return { putImageData: (imageData, x, y) => this.frames.push({ imageData, x, y }) };
    },
    toDataURL: () => 'data:image/png;base64,test'
};
assert.equal(runtime.bindVideoTarget(canvas, { width: 320, height: 200, scale: 2 }).width, 384);
const frameStatus = runtime.submitVideoFrame({ width: 320, height: 200, pixels: new Uint8ClampedArray(320 * 200 * 4) });
assert.equal(frameStatus.frameNumber, 7);
assert.deepEqual(calls.findLast((call) => call[0] === 'frame'), ['frame', 1, 320, 200]);
assert.equal(runtime.resizeVideo(640, 400, 1).height, 272);
assert.equal(runtime.captureScreenshot(), 'data:image/png;base64,test');

const audioStatus = await runtime.unlockAudio({ resume: () => calls.push(['audioResume']) });
assert.equal(audioStatus.active, true);
assert.deepEqual(calls.findLast((call) => call[0] === 'audioEnabled'), ['audioEnabled', 1]);
const queuedAudio = runtime.enqueueAudioSamples([0.1, -0.1, 0.2, -0.2]);
assert.equal(queuedAudio.queuedSamples, 512);
runtime.setAudioEnabled(false);
assert.deepEqual(calls.findLast((call) => call[0] === 'audioEnabled'), ['audioEnabled', 0]);
runtime.setAudioEnabled(true);
assert.deepEqual(calls.findLast((call) => call[0] === 'audioEnabled'), ['audioEnabled', 1]);
runtime.setAudioMuted(true);
assert.equal(runtime.setAudioVolume(0.25).volume, 0.25);

const keymap = runtime.configureInputKeymap({ KeyZ: { type: 'joystick', code: 'fire', port: 2, value: 1 } }, { persist: false });
assert.equal(keymap.KeyZ.code, 'fire');
const pasted = runtime.handlePaste('LOAD');
assert.equal(pasted.type, 'paste');
const touched = runtime.handleTouchControl('left', true, 2);
assert.equal(touched.source, 'touch');
const gamepadEvents = runtime.pollGamepads([{ index: 0, id: 'pad', connected: true, buttons: [{ pressed: true, value: 1 }], axes: [0.75] }]);
assert.equal(gamepadEvents.length, 2);
assert.ok(runtime.resetInputKeymap({ persist: false }).Space);

const media = await runtime.loadMedia({ kind: 'disk', unit: 8, name: 'demo.d64', bytes: new Uint8Array([1, 2, 3]) });
assert.equal(media.key, 'disk:8:20260612T080000000Z-0001-demo.d64');
assert.equal(media.name, 'demo.d64');
assert.equal(media.path, '/vice/user/media/20260612T080000000Z-0001-demo.d64');
assert.equal(media.byteLength, 3);
assert.deepEqual(calls.findLast((call) => call[0] === 'attachDisk'), ['attachDisk', 8, '/vice/user/media/20260612T080000000Z-0001-demo.d64']);
assert.deepEqual(runtime.mediaAttachments.at(-1), {
    machine: 'x64sc',
    family: 'c64',
    executable: 'x64sc',
    kind: 'disk',
    unit: 8,
    peripheral: 'drive8',
    path: '/vice/user/media/20260612T080000000Z-0001-demo.d64',
    name: 'demo.d64'
});
assert.deepEqual(Array.from(runtime.readMedia(media.key)), [1, 2, 3]);

const swappedMedia = await runtime.loadMedia({ kind: 'disk', unit: 8, name: 'demo-b.d64', bytes: new Uint8Array([4, 5, 6]) });
assert.equal(swappedMedia.path, '/vice/user/media/20260612T080000000Z-0002-demo-b.d64');
assert.deepEqual(calls.findLast((call) => call[0] === 'attachDisk'), ['attachDisk', 8, '/vice/user/media/20260612T080000000Z-0002-demo-b.d64']);
assert.deepEqual(Array.from(runtime.readMedia(swappedMedia.key)), [4, 5, 6]);
assert.equal(runtime.mediaAttachments.filter((item) => item.kind === 'disk' && item.unit === 8).length, 1);
assert.equal(runtime.mediaAttachments.find((item) => item.kind === 'disk' && item.unit === 8).name, 'demo-b.d64');

assert.equal(runtime.attachDiskImage(9, media.path, 'demo.d64').unit, 9);
assert.deepEqual(calls.findLast((call) => call[0] === 'attachDisk'), ['attachDisk', 9, media.path]);
assert.equal(runtime.readState().mediaAttachments.some((item) => item.kind === 'disk' && item.unit === 9), true);
runtime.detachDisk(9);
assert.deepEqual(calls.findLast((call) => call[0] === 'detachDisk'), ['detachDisk', 9]);
assert.equal(runtime.readState().mediaAttachments.some((item) => item.kind === 'disk' && item.unit === 9), false);

const generatedD64 = createD64Image({ files: [{ name: 'loader', type: 'prg', bytes: new Uint8Array([1, 8, 96]) }] });
assert.equal(generatedD64.ok, true);
const generatedMedia = await runtime.loadMedia({ kind: 'disk', unit: 8, name: 'generated.d64', bytes: generatedD64.bytes });
assert.equal(generatedMedia.byteLength, generatedD64.bytes.byteLength);
assert.deepEqual(calls.findLast((call) => call[0] === 'attachDisk'), ['attachDisk', 8, generatedMedia.path]);
assert.deepEqual(Array.from(runtime.readMedia(generatedMedia.key)), Array.from(generatedD64.bytes));

const stagedSet = await runtime.stageDiskSet({
    id: 'campaign',
    unit: 8,
    disks: [
        { id: 'side-a', name: 'side-a.d64', bytes: new Uint8Array([1, 2, 3]) },
        { id: 'side-b', name: 'side-b.d64', bytes: new Uint8Array([4, 5, 6]) }
    ]
});
assert.deepEqual(stagedSet.disks.map((disk) => disk.diskId), ['side-a', 'side-b']);
assert.equal(runtime.mountStagedDisk('side-b', 8).name, 'side-b.d64');
const stagedAttachment = runtime.mediaAttachments.find((item) => item.kind === 'disk' && item.unit === 8);
platform.writeFile(stagedAttachment.path, new Uint8Array([4, 9, 6]));
const capturedDisk = runtime.captureDisk(8, { keepAttached: true });
assert.deepEqual(Array.from(capturedDisk.bytes), [4, 9, 6]);
assert.equal(capturedDisk.dirty, true);
assert.equal(capturedDisk.attached, true);
assert.equal(runtime.getDiskDirtyState(8).dirty, true);

const importedMedia = await runtime.importMediaFiles([
    { name: 'loader.tap', bytes: new Uint8Array([9, 10]) },
    { name: 'music.sid', bytes: new Uint8Array([11]) }
]);
assert.deepEqual(importedMedia.map((entry) => entry.kind), ['tape', 'psid']);
assert.deepEqual(calls.findLast((call) => call[0] === 'loadPsid'), ['loadPsid', '/vice/user/media/20260612T080000000Z-0007-music.sid', 0]);
const tunedSid = await runtime.loadMedia({ kind: 'psid', name: 'subtune.sid', tune: 3, bytes: new Uint8Array([12]) });
assert.equal(tunedSid.kind, 'psid');
assert.deepEqual(calls.findLast((call) => call[0] === 'loadPsid'), ['loadPsid', '/vice/user/media/20260612T080000000Z-0008-subtune.sid', 3]);
assert.equal(runtime.listMedia().length, 8);
assert.equal(runtime.listMedia('disk').length, 5);
runtime.saveConfiguration({ machine: 'x64sc', SidEngine: 'resid' });
assert.equal(runtime.loadConfiguration().SidEngine, 'resid');
const persistentState = runtime.exportPersistentState();
assert.equal(persistentState.media.length, 8);
assert.ok(storage.getItem('vice:web:state').includes('loader.tap'));
const importedState = runtime.importPersistentState(persistentState);
assert.equal(importedState.configuration.machine, 'x64sc');
assert.equal(runtime.listMedia().length, 8);

const programMedia = await runtime.loadMedia({ name: 'intro.prg', bytes: new Uint8Array([1, 8, 0, 0]), autorun: false });
assert.equal(programMedia.kind, 'program');
assert.equal(calls.findLast((call) => call[0] === 'autostartPrg')[1], programMedia.path);
assert.deepEqual(calls.findLast((call) => call[0] === 'autostartPrg').slice(2), [0]);
assert.equal(runtime.mediaAttachments.at(-1).kind, 'program');
const cartridgeBank = new Uint8Array(8192);
cartridgeBank.set([9, 128, 9, 128, 0xc3, 0xc2, 0xcd, 0x38, 0x30]);
assert.equal(runtime.attachCartridgeImage('/vice/user/media/cart.crt', 'cart.crt',
    createMagicDeskCrt({ banks: [cartridgeBank] }).bytes).kind, 'cartridge');
assert.deepEqual(calls.findLast((call) => call[0] === 'attachCartridge'), ['attachCartridge', '/vice/user/media/cart.crt']);
assert.equal(runtime.cartridgeCapabilities().supported, true);
const nativeCartridgeId = module._vice_web_cartridge_id;
module._vice_web_cartridge_id = () => -3;
assert.equal(runtime.cartridgeCapabilities().attached, true, 'VICE generic 8K ID -3 is attached');
module._vice_web_cartridge_id = () => -2;
assert.equal(runtime.cartridgeCapabilities().attached, true, 'VICE generic 16K ID -2 is attached');
module._vice_web_cartridge_id = nativeCartridgeId;
await runtime.loadMedia({ kind: 'disk', unit: 9, name: 'cartridge-data.d64', bytes: new Uint8Array([1, 2]) });
assert.equal(runtime.mediaAttachments.some(item => item.kind === 'cartridge'), true,
    'attaching a data disk does not silently eject a cartridge');
const detachBridge = module._vice_web_detach_cartridge;
delete module._vice_web_detach_cartridge;
assert.equal(runtime.cartridgeCapabilities().supported, false);
assert.throws(() => runtime.attachCartridgeImage('/vice/user/media/stale.crt', 'stale.crt',
    createMagicDeskCrt({ banks: [cartridgeBank] }).bytes), /missing a native cartridge capability/);
module._vice_web_detach_cartridge = detachBridge;
const mediaCountBeforeBadCart = runtime.listMedia().length;
await assert.rejects(() => runtime.loadMedia({ name: 'bad.crt', bytes: new Uint8Array(4) }), /CRT:/);
assert.equal(runtime.listMedia().length, mediaCountBeforeBadCart, 'invalid CRT is not installed into the media library');
await assert.rejects(() => runtime.importMediaFiles([
    { name: 'other.d64', bytes: new Uint8Array([1]) },
    { name: 'bad.crt', bytes: new Uint8Array(4) }
]), /CRT:/);
assert.equal(runtime.listMedia().length, mediaCountBeforeBadCart,
    'invalid CRT rejects a file batch before any entry is persisted');
const attachCount = calls.filter(call => call[0] === 'attachCartridge').length;
assert.throws(() => runtime.attachCartridgeImage('/vice/user/media/malformed.crt', 'malformed.crt', new Uint8Array(4)), /CRT:/);
assert.equal(calls.filter(call => call[0] === 'attachCartridge').length, attachCount, 'invalid image never reaches VICE');
const originalAttach = module._vice_web_attach_cartridge;
module._vice_web_attach_cartridge = path => { calls.push(['attachCartridge', path]); return path.includes('bad-native') ? -1 : 0; };
assert.throws(() => runtime.attachCartridgeImage('/vice/user/media/bad-native.crt', 'bad-native.crt',
    createMagicDeskCrt({ banks: [cartridgeBank] }).bytes), /failed to attach cartridge/);
assert.deepEqual(calls.filter(call => call[0] === 'attachCartridge').slice(-2).map(call => call[1]),
    ['/vice/user/media/bad-native.crt', '/vice/user/media/cart.crt'], 'native failure restores previous cart');
assert.equal(runtime.mediaAttachments.filter(item => item.kind === 'cartridge').length, 1);
module._vice_web_attach_cartridge = originalAttach;

const beforeJoystickInputCalls = calls.filter((call) => call[0] === 'input').length;
const joystickInput = runtime.writeInput({ type: 'joystick', code: 'fire', pressed: true, port: 2, value: 1 });
assert.equal(joystickInput.type, 'joystick');
assert.equal(calls.filter((call) => call[0] === 'input').length, beforeJoystickInputCalls + 1);
assert.deepEqual(calls.findLast((call) => call[0] === 'input'), ['input', 'joystick', 'fire', 1, 2, '1']);
const typedInput = runtime.writeInput({ type: 'text', code: 'a', pressed: true, value: 'a' });
assert.equal(typedInput.type, 'text');
assert.deepEqual(calls.findLast((call) => call[0] === 'input'), ['input', 'text', 'a', 1, -1, 'a']);
const spaceInput = runtime.writeInput({ type: 'key', code: 'SPACE', pressed: false, value: ' ' });
assert.deepEqual(calls.findLast((call) => call[0] === 'input'), ['input', 'key', 'SPACE', 0, -1, ' ']);

assert.equal(runtime.captureFrameStatus().ready, true);
assert.equal(runtime.captureFrameStatus().width, 384);
assert.equal(runtime.captureAudioStatus().sampleRate, 48000);
assert.equal(runtime.captureAudioStatus().active, true);

const snapshot = await runtime.saveSnapshot('test.vsf');
assert.equal(snapshot.path, '/vice/state/test.vsf');
assert.deepEqual(Array.from(snapshot.bytes), [4, 5, 6]);
runtime.setAudioMuted(false);
runtime.enqueueAudioSamples([0.4, -0.4, 0.5, -0.5]);
const audioResetCallsBeforeSnapshotLoad = calls.filter((call) => call[0] === 'audioReset').length;
nativeFrameNumber = 42;
await runtime.loadSnapshot(snapshot);
assert.deepEqual(calls.findLast((call) => call[0] === 'loadSnapshot'), ['loadSnapshot', '/vice/state/test.vsf']);
assert.deepEqual(calls.filter((call) => call[0] === 'audioEnabled').slice(-2), [['audioEnabled', 0], ['audioEnabled', 1]]);
assert.equal(calls.filter((call) => call[0] === 'audioReset').length >= audioResetCallsBeforeSnapshotLoad + 2, true);
assert.equal(runtime.mediaTransitionActive, false);

const fsFiles = new Map();
const ccallRuntime = await createViceEmulator({
    FS: {
        mkdirTree: (path) => calls.push(['mkdirTree', path]),
        writeFile: (path, bytes) => fsFiles.set(path, new Uint8Array(bytes)),
        readFile: (path) => {
            if (!fsFiles.has(path)) {
                throw new Error(`missing ${path}`);
            }
            return fsFiles.get(path);
        }
    },
    ccall: (name, returnType, argTypes, args) => {
        calls.push(['ccall', name, returnType, argTypes, args]);
        if (name === 'vice_web_save_snapshot') {
            fsFiles.set(args[0], new Uint8Array([7, 8, 9]));
        }
        return 0;
    }
}, { persistMedia: false });
const ccallSnapshot = await ccallRuntime.saveSnapshot('ccall.vsf');
assert.deepEqual(Array.from(ccallSnapshot.bytes), [7, 8, 9]);
await ccallRuntime.loadSnapshot({ name: 'ccall.vsf', bytes: new Uint8Array([10, 11]) });
assert.deepEqual(Array.from(fsFiles.get('/vice/state/ccall.vsf')), [10, 11]);
assert.deepEqual(calls.findLast((call) => call[0] === 'ccall' && call[1] === 'vice_web_load_snapshot'), ['ccall', 'vice_web_load_snapshot', 'number', ['string'], ['/vice/state/ccall.vsf']]);

const breakpoint = runtime.addMonitorBreakpoint('$c000');
assert.equal(breakpoint.address, 49152);
assert.equal(runtime.listMonitorBreakpoints().length, 1);
assert.equal(runtime.readRegisters().pc, 49152);
assert.deepEqual(Array.from(runtime.inspectMemory(0xc000, 2).bytes), [12, 13]);
assert.deepEqual(runtime.writeMemory(0xc000, [1, 2, 3]), { address: 49152, length: 3 });
assert.deepEqual(calls.findLast((call) => call[0] === 'writeMemory'), ['writeMemory', 49152, [1, 2, 3]]);
let profiledLoad;
runtime.profilerAnalysis = { programLoaded: async (address, bytes, digest) => {
    assert.deepEqual(calls.findLast(call=>call[0]==='writeMemory'), ['writeMemory', 49152, [4, 5]], 'native RAM write precedes attribution');
    profiledLoad = {address,bytes:[...bytes],digest};return {sourceBound:true};
} };
assert.equal((await runtime.writeMemory(0xc000, [4, 5], {profilerArtifact:'a'.repeat(64)})).profilerBinding.sourceBound,true);
assert.deepEqual(profiledLoad,{address:49152,bytes:[4,5],digest:'a'.repeat(64)});
runtime.profilerAnalysis = null;
assert.equal(runtime.disassemble(0xc000, 1)[0], '0xc000  nop');
assert.equal(runtime.executeMonitorCommand('delete $c000'), true);
assert.equal(runtime.listMonitorBreakpoints().length, 0);
const diagnosticBundle = runtime.createDiagnosticBundle();
assert.equal(diagnosticBundle.version, 1);

const sessionRecord = await runtime.saveSession('manual.vsf');
assert.equal(sessionRecord.name, 'manual.vsf');
assert.equal(sessionRecord.snapshot.bytesBase64, 'BAUG');
await runtime.restoreSession(sessionRecord);
assert.equal(runtime.configureAutosave({ enabled: true, intervalMs: 1000 }).enabled, true);
const reproBundle = await runtime.exportReproBundle({ snapshotName: 'case.vsf' });
assert.equal(reproBundle.kind, 'vice-web-repro');
await runtime.importReproBundle(reproBundle);

const error = runtime.reportError(new Error('boom'), 'test');
assert.equal(error.message, 'boom');
assert.equal(diagnostics.at(-1).level, 'error');
assert.equal(diagnostics.at(-1).channel, 'test');

const state = runtime.readState();
assert.equal(state.machineProfile.id, 'x64sc');
assert.equal(state.resources.SidEngine, 'resid');
assert.equal(state.media.length >= 3, true);
assert.equal(state.mediaAttachments.length >= 3, true);
assert.equal(state.configuration.SidEngine, 'resid');
assert.equal(state.monitor.breakpoints.length, 0);
assert.equal(state.session.saved, true);
assert.equal(state.errors.length, 1);
assert.equal(state.frame.ready, true);
assert.equal(state.audio.active, true);
assert.equal(state.drives.find((drive) => drive.unit === 8).active, true);
assert.equal(state.drives.find((drive) => drive.unit === 8).track, 18);

await assert.rejects(() => runtime.step(0), /positive finite/);
await runtime.detachCartridge();
assert.equal(runtime.mediaAttachments.some(item => item.kind === 'cartridge'), false);
assert.equal(runtime.mediaAttachments.some(item => item.kind === 'disk'), true, 'eject preserves disk attachments');
runtime.attachCartridgeImage('/vice/user/media/cart.crt', 'cart.crt', createMagicDeskCrt({ banks: [cartridgeBank] }).bytes);
await runtime.loadMedia({ name: 'after-cart.prg', bytes: new Uint8Array([1, 8, 0, 0]) });
assert.equal(runtime.mediaAttachments.some(item => item.kind === 'cartridge'), false, 'PRG transition ejects cartridge');
assert.equal(runtime.mediaAttachments.some(item => item.kind === 'disk'), true, 'PRG transition retains data disks');
runtime.attachCartridgeImage('/vice/user/media/cart.crt', 'cart.crt', createMagicDeskCrt({ banks: [cartridgeBank] }).bytes);
await runtime.importMediaFiles([{ name: 'imported-after-cart.prg', bytes: new Uint8Array([1, 8, 0, 0]) }]);
assert.equal(runtime.mediaAttachments.some(item => item.kind === 'cartridge'), false,
    'file-import PRG transition also ejects cartridge');
// Frame stepping has its own negotiated native capability and a stop-bound arm.
module._vice_web_monitor_debugger_version = () => 1;
module._vice_web_monitor_cpu_mapping = () => 7;
module._vice_web_frame_step_version = () => 1;
module._vice_web_frame_step_epoch = () => 12;
module._vice_web_frame_step_arm = (pc, mapping, epoch) => {
    calls.push(['frameArm', pc, mapping, epoch]);
    return 1;
};
module._vice_web_frame_step_status = () => 3;
module._vice_web_frame_step_stop_epoch = () => 13;
module._vice_web_frame_step_stop_pc = () => 0xc000;
module._vice_web_frame_step_stop_mapping = () => 7;
module._vice_web_frame_step_stop_line = () => 0;
module._vice_web_frame_step_stop_cycle = () => 3;
module._vice_web_frame_step_stop_clock_lo = () => 19656;
module._vice_web_frame_step_stop_clock_hi = () => 0;
await runtime.pause();
assert.equal(runtime.readDebuggerCapabilities().nativeFrameStep, true);
const frameStopToken = Object.freeze({ runtimeId: runtime.debugRuntimeIdentity,
    epoch: runtime.debugStopEpoch, serial: ++runtime.debugStopSerial,
    mapping: 7, mutationGeneration: null });
runtime.debugStopToken = frameStopToken;
runtime.stepMonitorFrame(frameStopToken);
assert.deepEqual(calls.findLast(call => call[0] === 'frameArm'), ['frameArm', 0xc000, 7, 12]);
assert.equal(runtime.state, 'running');
assert.deepEqual(runtime.readMonitorFrameStepStatus(), { state: 'stopped', epoch: 13,
    pc: 0xc000, mapping: 7, rasterLine: 0, rasterCycle: 3, cpuClock: 19656 });
assert.throws(() => runtime.stepMonitorFrame(frameStopToken), /no longer current/);
await runtime.destroy();
assert.equal(runtime.state, 'destroyed');
await assert.rejects(() => runtime.reset(), /destroyed/);

let factoryOptions = null;
const factoryRuntime = await createViceEmulator((options) => {
    factoryOptions = options;
    return { viceWebPlatform: platform.exports() };
}, { moduleOptions: { locateFile: (name) => name } });
assert.equal(factoryOptions.noInitialRun, true);
assert.equal(typeof factoryOptions.locateFile, 'function');
assert.equal(factoryRuntime.machine, 'x64sc');

const cliOnlyRuntime = await createViceEmulator({
    viceWebPlatform: platform.exports(),
    _main: () => calls.push(['main'])
});
await assert.rejects(() => cliOnlyRuntime.boot(), /does not expose vice_web_boot/);
assert.equal(cliOnlyRuntime.state, 'created');

const packagedCliRuntime = await createViceEmulator({
    viceWebPlatform: platform.exports(),
    callMain: () => calls.push(['callMain']),
    FS: { analyzePath: () => ({ exists: true }) }
});
await assert.rejects(() => packagedCliRuntime.boot(), /packaged VICE data are present/);
assert.equal(packagedCliRuntime.state, 'created');

console.log('runtime API tests passed');
