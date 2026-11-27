import assert from 'node:assert/strict';
import { createViceEmulator } from './runtime-api.mjs';
import { createViceWebMonitorDebugger } from './monitor-debugger.mjs';

const calls = [];
const runtime = await createViceEmulator({
    _vice_web_step: (cycles) => calls.push(['step', cycles]),
    _vice_web_monitor_breakpoint_set: (address, enabled) => calls.push(['break', address, enabled]),
    _vice_web_monitor_breakpoint_clear: (address) => calls.push(['clear', address]),
    vice_web_monitor_registers: () => ({ pc: 49152, a: 1, x: 2, y: 3, sp: 255, flags: 32 }),
    vice_web_monitor_memory: () => new Uint8Array([1, 2, 3, 4]),
    vice_web_monitor_disassemble: () => ['0xc000  lda #$01'],
    vice_web_frame_status: () => ({ width: 384, height: 272, frameNumber: 1, ready: true }),
    vice_web_audio_status: () => ({ sampleRate: 44100, queuedSamples: 0, underruns: 0, active: false })
});
const monitor = createViceWebMonitorDebugger({ runtime, clock: () => Date.UTC(2026, 5, 12, 9, 0, 0) });
assert.equal(monitor.setBuildMetadata({ artifactId: 'test-artifact' }).artifactId, 'test-artifact');
const bp = monitor.addBreakpoint('$c000');
assert.throws(() => monitor.addBreakpoint('$c001', { condition: 'cpu.A == 1' }), /structured native owner API/u);
assert.equal(bp.address, 49152);
assert.deepEqual(calls.at(-1), ['break', 49152, 1]);
assert.equal(monitor.listBreakpoints().length, 1);
assert.equal(monitor.readRegisters().pc, 49152);
assert.deepEqual(Array.from(monitor.inspectMemory(0xc000, 4).bytes), [1, 2, 3, 4]);
assert.deepEqual(monitor.writeMemory(0xc000, [9, 8]), { address: 49152, length: 2 });
assert.equal(monitor.disassemble(0xc000, 1)[0], '0xc000  lda #$01');
assert.equal(monitor.executeCommand('regs').a, 1);
assert.equal(monitor.executeCommand('delete $c000'), true);
assert.deepEqual(calls.at(-1), ['clear', 49152]);
await monitor.step(3);
assert.deepEqual(calls.findLast((call) => call[0] === 'step'), ['step', 3]);
const bundle = monitor.createDiagnosticBundle();
assert.equal(bundle.version, 1);
assert.equal(bundle.buildMetadata.artifactId, 'test-artifact');
assert.ok(bundle.telemetry.length >= 2);

const nativeMemory = new Uint8Array([0, 0, 7, 8, 9, 0]);
const nativeRuntime = await createViceEmulator({
    HEAPU8: nativeMemory,
    _vice_web_monitor_register_get: (id) => [0xc001, 1, 2, 3, 0xff, 0x20][id],
    _vice_web_monitor_memory_read: () => 2,
    _vice_web_monitor_memory_write: (address, pointer, length) => calls.push(['nativeWrite', address, pointer, length]),
    _malloc: () => 1,
    _free: (pointer) => calls.push(['free', pointer]),
    vice_web_frame_status: () => ({ width: 384, height: 272, frameNumber: 1, ready: true }),
    vice_web_audio_status: () => ({ sampleRate: 44100, queuedSamples: 0, underruns: 0, active: false })
});
const nativeMonitor = createViceWebMonitorDebugger({ runtime: nativeRuntime });
assert.deepEqual(nativeMonitor.readRegisters(), { pc: 0xc001, a: 1, x: 2, y: 3, sp: 0xff, flags: 0x20 });
assert.deepEqual(Array.from(nativeMonitor.inspectMemory(0xc000, 3).bytes), [7, 8, 9]);
nativeMonitor.writeMemory(0xc000, [5, 6]);
assert.deepEqual(calls.findLast((call) => call[0] === 'nativeWrite'), ['nativeWrite', 0xc000, 1, 2]);

const unavailableRuntime = await createViceEmulator({
    vice_web_frame_status: () => ({ width: 384, height: 272, frameNumber: 1, ready: true }),
    vice_web_audio_status: () => ({ sampleRate: 44100, queuedSamples: 0, underruns: 0, active: false })
});
assert.throws(() => unavailableRuntime.readRegisters(), /registers are unavailable/u);
assert.throws(() => unavailableRuntime.inspectMemory(0xdc0d, 1), /inspection is unavailable/u);
assert.deepEqual(unavailableRuntime.readDebuggerCapabilities(), {
    version: 0, sideEffectFreeMemory: false, cpuMappingIdentity: false, cartridgeBankIdentity: false,
    driveCpuInspection: false, checkpointOwnership: false, checkpointHitIdentity: false,
    contextAwareCheckpoints: false, nativeStepPast: false, nativeInstructionStep: false,
    nativeConditionalOwners: false, stoppedMutation: false
});
const incompatibleRuntime = await createViceEmulator({
    _vice_web_monitor_debugger_version: () => 2,
    vice_web_frame_status: () => ({ width: 384, height: 272, frameNumber: 1, ready: true }),
    vice_web_audio_status: () => ({ sampleRate: 44100, queuedSamples: 0, underruns: 0, active: false })
});
assert.throws(() => incompatibleRuntime.readDebuggerCapabilities(), /Incompatible emulator debugger ABI/u);

const guardMemory = new Uint8Array(32);
const guardRuntime = await createViceEmulator({
    HEAPU8: guardMemory,
    _vice_web_monitor_debugger_version: () => 1,
    _vice_web_monitor_cpu_mapping: () => 7,
    _vice_web_monitor_breakpoint_hit_pending: () => 1,
    _vice_web_monitor_breakpoint_hit_address: () => 0xc000,
    _vice_web_monitor_breakpoint_hit_memspace: () => 1,
    _vice_web_monitor_breakpoint_hit_mapping: () => 7,
    _vice_web_monitor_breakpoint_hit_kind: () => 1,
    _vice_web_monitor_breakpoint_guard_set: (address, memspace, mapping, pointer, length) => {
        calls.push(['guard', address, memspace, mapping, Array.from(guardMemory.slice(pointer, pointer + length))]);
        return 12;
    },
    _vice_web_monitor_breakpoint_guard_clear: (id) => { calls.push(['unguard', id]); return 0; },
    _vice_web_monitor_breakpoint_step_past: (address) => { calls.push(['stepPast', address]); return 1; },
    _malloc: () => 4,
    _free: () => {},
    vice_web_frame_status: () => ({ width: 384, height: 272, frameNumber: 1, ready: true }),
    vice_web_audio_status: () => ({ sampleRate: 44100, queuedSamples: 0, underruns: 0, active: false })
});
assert.equal(guardRuntime.addMonitorBreakpointGuard(0xc000, 7, [0x4c, 0x00, 0xc0]), 12);
assert.throws(() => guardRuntime.addMonitorBreakpointGuard(0xc000, 7, [0x4c], 2), /Drive CPU guarded checkpoints are unavailable/u);
assert.deepEqual(calls.at(-1), ['guard', 0xc000, 1, 7, [0x4c, 0x00, 0xc0]]);
assert.deepEqual(guardRuntime.readMonitorBreakpointHit(), {
    pending: true, address: 0xc000, memspace: 1, mapping: 7, kind: 1,
    checkpointId: null, guardId: null, ownerIds: []
});
assert.equal(guardRuntime.removeMonitorBreakpointGuard(12), true);
assert.deepEqual(calls.at(-1), ['unguard', 12]);
guardRuntime.stepPastMonitorBreakpoint(0xc000);
assert.deepEqual(calls.at(-1), ['stepPast', 0xc000]);
guardRuntime.module._vice_web_monitor_debugger_version = () => 2;
guardRuntime.module._vice_web_monitor_breakpoint_hit_checkpoint_id = () => 42;
guardRuntime.module._vice_web_monitor_breakpoint_hit_guard_id = () => 12;
assert.equal(guardRuntime.readDebuggerCapabilities().checkpointOwnership, true);
assert.deepEqual(guardRuntime.readMonitorBreakpointHit(), {
    pending: true, address: 0xc000, memspace: 1, mapping: 7, kind: 1,
    checkpointId: 42, guardId: 12, ownerIds: []
});

const ownerHeap = new Uint8Array(1024);
let ownerAllocation = 8;
const ownerRuntime = await createViceEmulator({
    HEAPU8: ownerHeap,
    _malloc: length => { ownerAllocation = (ownerAllocation + 3) & ~3;
        const pointer = ownerAllocation; ownerAllocation += length + 8; return pointer; },
    _free: () => {},
    _vice_web_monitor_debugger_version: () => 4,
    _vice_web_monitor_breakpoint_hit_checkpoint_id: () => 10,
    _vice_web_monitor_breakpoint_hit_guard_id: () => 0,
    _vice_web_monitor_breakpoint_guard_set: () => 1,
    _vice_web_monitor_breakpoint_guard_clear: () => 0,
    _vice_web_monitor_breakpoint_step_past: () => 1,
    _vice_web_monitor_step_instruction: () => 1,
    _vice_web_monitor_owner_set: (address, memspace, mapping, bytesPointer, byteLength, programPointer, operations) => {
        assert.deepEqual([address, memspace, mapping, byteLength, operations], [0xc000, 1, 7, 1, 3]);
        assert.equal(ownerHeap[bytesPointer], 0x4c);
        assert.deepEqual(Array.from(new Int32Array(ownerHeap.buffer, programPointer, 6)), [2, 2, 1, 3, 10, 0]);
        return 23;
    },
    _vice_web_monitor_owner_clear: id => { assert.equal(id, 23); return 0; },
    _vice_web_monitor_owner_match_count: () => 1,
    _vice_web_monitor_owner_match_id: () => 23,
    _vice_web_monitor_owner_unavailable_count: () => 0,
    vice_web_frame_status: () => ({ width: 384, height: 272, frameNumber: 1, ready: true }),
    vice_web_audio_status: () => ({ sampleRate: 44100, queuedSamples: 0, underruns: 0, active: false })
});
assert.equal(ownerRuntime.readDebuggerCapabilities().nativeConditionalOwners, true);
assert.equal(ownerRuntime.addMonitorBreakpointOwner(0xc000, 7, [0x4c], [2, 2, 1, 3, 10, 0]), 23);
assert.equal(ownerRuntime.removeMonitorBreakpointOwner(23), true);
assert.deepEqual(ownerRuntime.readMonitorBreakpointHit().ownerIds, [23]);

let mutationGeneration = 0;
const nativeRegisters = [0xc000, 0x42, 2, 3, 0xff, 0x20];
ownerHeap[5] = 0x42;
Object.assign(ownerRuntime.module, {
    _vice_web_monitor_debugger_version: () => 5,
    _vice_web_pause_status: () => 1,
    _vice_web_monitor_cpu_mapping: () => 7,
    _vice_web_monitor_register_get: id => nativeRegisters[id],
    _vice_web_monitor_memory_read: () => 5,
    _vice_web_monitor_mutation_generation: () => mutationGeneration,
    _vice_web_monitor_ram_visible: (address, length) => address === 0xc000 && length === 1 ? 1 : 0,
    _vice_web_monitor_mutate_memory: (address, expectedPointer, nextPointer, length, mapping, generation) => {
        if (address !== 0xc000 || length !== 1 || mapping !== 7 || generation !== mutationGeneration
            || ownerHeap[expectedPointer] !== ownerHeap[5]) return -5;
        ownerHeap[5] = ownerHeap[nextPointer];
        mutationGeneration += 1;
        return 0;
    },
    _vice_web_monitor_mutate_register: (id, expected, next, mapping, generation) => {
        if (mapping !== 7 || generation !== mutationGeneration || nativeRegisters[id] !== expected) return -5;
        nativeRegisters[id] = next;
        mutationGeneration += 1;
        return 0;
    }
});
ownerRuntime.state = 'paused';
const initialEditStop = ownerRuntime.captureDebuggerStop(1);
assert.equal(initialEditStop.capabilities.stoppedMutation, true);
const identicalEdit = ownerRuntime.commitDebuggerMutation(initialEditStop.stopToken,
    { kind: 'memory', address: 0xc000, expected: Uint8Array.of(0x42), value: Uint8Array.of(0x42),
        type: { width: 1, signed: false } });
assert.equal(identicalEdit.mutationGeneration, 1,
    'an identical-value write is still a debugger mutation');
assert.throws(() => ownerRuntime.inspectAtStop(initialEditStop.stopToken,
    [{ space: 'cpu', address: 0xc000, length: 1 }]), /no longer current/);
const changedRegister = ownerRuntime.commitDebuggerMutation(identicalEdit.stopped.stopToken,
    { kind: 'register', register: 'a', expected: 0x42, value: 0x43,
        type: { width: 1, signed: false } });
assert.equal(changedRegister.actual, 0x43);
assert.equal(changedRegister.mutationGeneration, 2);
assert.equal(ownerRuntime.canEditDebuggerRam(changedRegister.stopped.stopToken, 0xd020), false);
ownerRuntime.module._vice_web_monitor_mutate_register = () => {
    mutationGeneration += 1;
    throw new Error('native trap after mutation');
};
assert.throws(() => ownerRuntime.commitDebuggerMutation(changedRegister.stopped.stopToken,
    { kind: 'register', register: 'a', expected: 0x43, value: 0x44,
        type: { width: 1, signed: false } }), error => /native trap after mutation/u.test(error.message)
        && error.mutationUncertain === true && error.debuggerStopInvalidated === true);
assert.throws(() => ownerRuntime.inspectAtStop(changedRegister.stopped.stopToken,
    [{ space: 'cpu', address: 0xc000, length: 1 }]), /no longer current/u,
    'an uncertain native exception cannot preserve a stale stopped observation');
ownerHeap[10] = 0x00;
ownerHeap[11] = 0xc2;
ownerRuntime.module._vice_web_monitor_ram_visible = (address, length) =>
    address === 0xc000 && length === 1 || address === 0xc100 && length === 2 ? 1 : 0;
ownerRuntime.module._vice_web_monitor_memory_read = address => address === 0xc100 ? 10 : 5;
const pointerStop = ownerRuntime.captureDebuggerStop(1);
const replacementRuntime = await createViceEmulator(ownerRuntime.module);
replacementRuntime.state = 'paused';
const replacementStop = replacementRuntime.captureDebuggerStop(1);
assert.notEqual(replacementStop.stopToken.runtimeId, pointerStop.stopToken.runtimeId);
assert.throws(() => ownerRuntime.inspectAtStop({ ...pointerStop.stopToken,
    runtimeId: replacementStop.stopToken.runtimeId },
    [{ space: 'cpu', address: 0xc000, length: 1 }]), /no longer current/u,
    'a stopped token from a replacement runtime cannot be replayed');
ownerHeap[10] = 0x01;
assert.throws(() => ownerRuntime.commitDebuggerMutation(pointerStop.stopToken,
    { kind: 'memory', address: 0xc000, expected: Uint8Array.of(0x42),
        value: Uint8Array.of(0x55), type: { width: 1, signed: false },
        indirection: { address: 0xc100, expected: Uint8Array.of(0x00, 0xc2) } }),
    /Struct pointer changed/u);
assert.equal(ownerHeap[5], 0x42, 'changed pointer cannot write the stale destination');

const stopMemory = new Uint8Array(32);
stopMemory.set([0x4c, 0x00, 0xc0], 5);
const stopRuntime = await createViceEmulator({
    HEAPU8: stopMemory,
    _vice_web_pause: () => 1,
    _vice_web_pause_status: () => 1,
    _vice_web_monitor_debugger_version: () => 1,
    _vice_web_monitor_cpu_mapping: () => 7,
    _vice_web_monitor_register_get: (id) => [0xc000, 1, 2, 3, 0xff, 0x20][id],
    _vice_web_monitor_memory_read: () => 5,
    _vice_web_monitor_breakpoint_hit_pending: () => 1,
    _vice_web_monitor_breakpoint_hit_address: () => 0xc000,
    _vice_web_monitor_breakpoint_hit_memspace: () => 1,
    _vice_web_monitor_breakpoint_hit_mapping: () => 7,
    _vice_web_monitor_breakpoint_hit_kind: () => 1,
    vice_web_frame_status: () => ({ width: 384, height: 272, frameNumber: 1, ready: true }),
    vice_web_audio_status: () => ({ sampleRate: 44100, queuedSamples: 0, underruns: 0, active: false })
});
await stopRuntime.pause();
const stop = stopRuntime.captureDebuggerStop(3);
assert.deepEqual(Array.from(stop.memory.bytes), [0x4c, 0x00, 0xc0]);
assert.equal(stop.registers.pc, stop.hit.address);
assert.equal(stop.mapping, stop.hit.mapping);
assert.throws(() => stopRuntime.inspectMemory(0, 4097), /limited to 4096/u);
stopRuntime.module._vice_web_monitor_breakpoint_hit_memspace = () => 2;
assert.throws(() => stopRuntime.captureDebuggerStop(3), /cannot inspect a drive CPU stop/u);
console.log('monitor debugger tests passed');
