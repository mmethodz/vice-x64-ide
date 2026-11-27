import assert from 'node:assert/strict';
import { ViceEmulatorRuntime } from './runtime-api.mjs';

let mapping = 7;
let nativePaused = true;
const reads = [];
const module = {
    _vice_web_monitor_debugger_version: () => 1,
    _vice_web_monitor_cpu_mapping: () => mapping,
    _vice_web_pause_status: () => nativePaused ? 1 : 0,
    _vice_web_monitor_breakpoint_hit_pending: () => 0,
    _vice_web_resume: () => { nativePaused = false; },
    _vice_web_reset: () => { mapping = 7; }
};
const runtime = new ViceEmulatorRuntime(module, {
    monitor: {
        readRegisters: () => ({ pc: 0xc000, a: 0, x: 0, y: 0, sp: 0xff, flags: 0x20 }),
        inspectMemory(address, length) {
            reads.push([address, length, mapping]);
            return { address, length, bytes: Uint8Array.from({ length }, (_, i) => (address + i) & 255) };
        }
    },
    video: { start() {}, stop() {}, status: () => ({ running: false }) },
    audio: { resume() {}, pause() {}, status: () => ({ active: false }) }
});
runtime.state = 'paused';
const stop = runtime.captureDebuggerStop(8);
assert.deepEqual(reads, [[0xc000, 8, 7]]);
const observed = runtime.inspectAtStop(stop.stopToken, [
    { space: 'cpu', address: 0x2000, length: 2 },
    { space: 'cpu', address: 0xd000, length: 1 }
]);
assert.deepEqual([...observed.ranges[0].bytes], [0, 1]);
assert.deepEqual([...observed.ranges[1].bytes], [0]);
assert.equal(observed.ranges[0].mapping, 7);
assert.throws(() => runtime.inspectAtStop(stop.stopToken,
    [{ address: 0xffff, length: 2 }]), /within/);
assert.throws(() => runtime.inspectAtStop(stop.stopToken,
    [{ space: 'ram', address: 0x2000, length: 1 }]), /CPU-visible/);
assert.throws(() => runtime.inspectAtStop(stop.stopToken,
    [{ address: 0, length: 4097 }]), /limited/);

mapping = 3;
assert.throws(() => runtime.inspectAtStop(stop.stopToken,
    [{ address: 0x2000, length: 1 }]), /mapping changed/);
const changedMapping = runtime.captureDebuggerStop(8);
assert.notEqual(changedMapping.stopToken.serial, stop.stopToken.serial);
mapping = 7;
const next = runtime.captureDebuggerStop(8);
assert.notEqual(next.stopToken.serial, stop.stopToken.serial);
assert.throws(() => runtime.inspectAtStop(stop.stopToken,
    [{ address: 0x2000, length: 1 }]), /no longer current/);
const refreshed = runtime.captureDebuggerStop(8);
assert.equal(refreshed.stopToken.serial, next.stopToken.serial,
    'read-only captures of one native pause preserve the stop identity');
assert.doesNotThrow(() => runtime.inspectAtStop(next.stopToken,
    [{ address: 0x2000, length: 1 }]));

nativePaused = false;
assert.throws(() => runtime.inspectAtStop(next.stopToken,
    [{ address: 0x2000, length: 1 }]), /pause has ended/);
nativePaused = true;
runtime.invalidateDebuggerStop();
assert.throws(() => runtime.inspectAtStop(next.stopToken,
    [{ address: 0x2000, length: 1 }]), /no longer current/);
console.log('debugger stop observation tests passed');
