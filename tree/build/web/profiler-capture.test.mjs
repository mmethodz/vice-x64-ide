import assert from 'node:assert/strict';
import test from 'node:test';
import { ViceWebProfilerCapture, profilerSnapshotTransferList } from './profiler-capture.mjs';
import { ViceEmulatorRuntime } from './runtime-api.mjs';
import { createMagicDeskCrt } from './web64-ide/magic-desk-crt.mjs';

function fixture(abi = 1) {
    const module = { HEAPU8: new Uint8Array(2 * 1024 * 1024) };
    const w = new Uint32Array(44), calls = [];
    let reads = 0;
    const base = () => {
        w.fill(0);
        Object.assign(w, { 0: 0x31525057, 1: 1, 2: 1, 3: 0x3f, 6: 1,
            9: 312, 10: 63, 12: 48, 15: 48, 18: 32, 21: 32, 35: 1, 37: 312, 38: 63 });
        if (abi === 2) { w[1] = 2; w[3] = 0x7f; w[35] = 2; }
    };
    base();
    module._vice_web_profiler_info = () => {
        reads++;
        const view = new DataView(module.HEAPU8.buffer);
        for (let i = 0; i < 44; i++) view.setUint32(260 + i * 4, w[i], true);
        return 260; // Only 4-byte alignment is guaranteed for this u32 header.
    };
    module._vice_web_profiler_control = (command, frames, capacity, epoch) => {
        calls.push([command, frames, capacity, epoch]);
        if (epoch !== w[6]) return -1;
        if (command === 0) { if (w[4] === 1 || w[4] === 2) { w[4] = 4; w[5] = 4; } }
        else if (command === 3 || command === 4) {
            const ticket = w[7], nextEpoch = w[6] + (command === 4 ? 1 : 0);
            base(); w[7] = ticket; w[6] = nextEpoch;
        } else {
            if (w[4]) return -2;
            w[4] = 1; w[7]++; w[8] = frames; w[16] = 4096; w[17] = 8192; w[19] = 12288;
            w[20] = frames * w[9]; w[22] = 1024 * 1024;
            w[23] = command === 2 ? capacity || 4 : 0;
            w[13] = command === 2 ? 131072 : 0;
            // Beyond JS's exact Number range. Keep native clock words intact.
            w[24] = 3; w[25] = 0x200000;
            w[26] = 3 + frames * w[9] * w[10]; w[27] = w[25];
            w[28] = w[24]; w[29] = w[25]; w[34] = w[6]; w[36] = command;
            if (abi === 2) { w[40] = 262148; w[41] = 65536; w[42] = w[24] - 1; w[43] = w[25]; }
        }
        return 1;
    };
    const profiler = new ViceWebProfilerCapture(module);
    const start = mode => profiler.start({ epoch: w[6], frames: 1, mode: mode || 'detail' });
    const finish = () => {
        w[4] = 3; w[33] = 1; w[28] = w[26]; w[29] = w[27]; w[14] = 1;
        if (w[36] === 2) { w[11] = 1; module.HEAPU8[w[13]] = 73; }
        module.HEAPU8[w[16]] = 17; module.HEAPU8[w[17]] = 29; module.HEAPU8[w[19]] = 31;
        return { epoch: w[6], captureId: w[7] };
    };
    return { module, w, calls, profiler, start, finish, reads: () => reads };
}

test('missing and obsolete experimental Wasm are explicitly unsupported', () => {
    const profiler = new ViceWebProfilerCapture({});
    assert.equal(profiler.readStatus().supported, false);
    assert.equal(profiler.invalidate().supported, false);
    assert.throws(() => profiler.start({ epoch: 1, mode: 'detail', frames: 1 }), /no bounded profiler/);
    for (const [index, value] of [[0, 0x30525057], [1, 2], [2, 2], [3, 0], [12, 32]]) {
        const f = fixture(); f.w[index] = value;
        assert.equal(f.profiler.readStatus().supported, false);
        assert.equal(f.calls.length, 0);
    }
});

test('raw capture transport preserves exact clocks and owns only one transfer', () => {
    const f = fixture();
    assert.equal(f.start().state, 'armed');
    const token = f.finish(), result = f.profiler.snapshot(token);
    assert.deepEqual(result.status.start, { lo: 3, hi: 0x200000 });
    assert.equal(result.status.mapping, 'raw-pla-unattributed');
    assert.equal(result.records.byteLength, 48);
    assert.equal(new Uint8Array(result.records)[0], 73);
    for (const [name, value] of [['pcs', 17], ['frames', 29], ['lines', 31]]) {
        assert.equal(new Uint8Array(result.summary)[result.layout[name].offset], value);
    }
    assert.throws(() => f.profiler.snapshot(token), /outstanding/);
    f.profiler.clear(token);
    assert.throws(() => f.start(), /release the previous/);
    // Real structured-clone transfer detaches the worker's payload buffers.
    const received = structuredClone(result, { transfer: profilerSnapshotTransferList(result) });
    assert.equal(result.records.byteLength, 0);
    assert.equal(result.summary.byteLength, 0);
    assert.equal(new Uint8Array(received.records)[0], 73);
    assert.equal(f.profiler.release(received.lease), true);
    assert.throws(() => f.profiler.release(received.lease), /stale/);
    assert.equal(f.start('aggregate').state, 'armed');
});

test('ABI2 carries immutable arm-time RAM evidence without reinterpreting ABI1', () => {
    const f = fixture(2);
    assert.equal(f.start().abi, 2);
    const token = f.finish();
    f.module.HEAPU8[f.w[40] + 0x2000] = 0xea;
    const capture = f.profiler.snapshot(token);
    assert.equal(capture.status.mapping, 'observed-space-generation');
    assert.deepEqual(capture.status.armClock, { lo: 2, hi: 0x200000 });
    assert.equal(capture.layout.baseline.byteLength, 65536);
    assert.equal(capture.layout.baseline.stride, 1);
    f.module.HEAPU8[f.w[40] + 0x2000] = 0x60;
    assert.equal(new Uint8Array(capture.summary)[capture.layout.baseline.offset + 0x2000], 0xea);
    f.profiler.clear(token);
    assert.equal(f.profiler.release(capture.lease), true);
    assert.equal(f.profiler.readStatus().abi, 2);
    const old = fixture(); old.start();
    assert.equal(old.profiler.snapshot(old.finish()).layout.baseline, undefined);
});

test('ABI2 rejects truncated/overlapping RAM proof or a later-than-capture arm clock', () => {
    for (const change of [f => f.w[41]--, f => f.w[40] = f.w[16],
        f => f.w[40] = f.module.HEAPU8.length - 16, f => f.w[42] = f.w[26] + 1]) {
        const f = fixture(2); f.start(); const token = f.finish(); change(f);
        assert.throws(() => f.profiler.snapshot(token));
        assert.equal(f.profiler.lease, null);
    }
});

test('cancellation is explicit, active capture cannot be copied, aggregate has no detail', () => {
    const f = fixture(), token = f.start('aggregate');
    assert.throws(() => f.profiler.snapshot(token), /stop or finish/);
    const status = f.profiler.stop(token);
    assert.equal(status.state, 'incomplete');
    assert.equal(status.reason, 'cancelled');
    const result = f.profiler.snapshot(token);
    assert.equal(result.records.byteLength, 0);
    assert.equal(result.status.started, false);
});

test('stale epochs AND capture IDs cannot stop, clear or copy a newer capture', () => {
    const f = fixture(), old = f.start();
    f.profiler.clear(old);
    const current = f.start();
    assert.equal(current.epoch, old.epoch);
    assert.notEqual(current.captureId, old.captureId);
    for (const method of ['stop', 'clear', 'snapshot']) assert.throws(() => f.profiler[method](old), /stale/);
    f.profiler.invalidate();
    assert.throws(() => f.profiler.start({ epoch: old.epoch, frames: 1, mode: 'detail' }), /stale/);
});

test('a reset cannot publish an older completed capture as current', () => {
    const f = fixture(); f.start(); const token = f.finish(); f.w[6]++;
    assert.throws(() => f.profiler.snapshot(token), /stale/);
    assert.throws(() => f.profiler.snapshot({ ...token, epoch: f.w[6] }), /obsolete/);
});

test('heap growth between calls does not reuse detached views', () => {
    const f = fixture(); f.start(); const token = f.finish();
    const oldHeap = f.module.HEAPU8;
    f.module.HEAPU8 = new Uint8Array(4 * 1024 * 1024);
    f.module.HEAPU8.set(oldHeap);
    structuredClone(oldHeap.buffer, { transfer: [oldHeap.buffer] });
    const result = f.profiler.snapshot(token);
    assert.equal(new Uint8Array(result.records)[0], 73);
    f.module.HEAPU8.fill(0);
    assert.equal(new Uint8Array(result.records)[0], 73);
});

test('malformed native bounds, overlaps and budgets are rejected before copying', () => {
    const cases = [[4, 5], [5, 99], [8, 17], [9, 513], [10, 129], [11, 5], [14, 16385],
        [13, 131073], [13, 0xfffffff8], [13, 8192], [16, 8192], [19, 0],
        [20, 999], [22, 17 * 1024 * 1024], [22, 1], [23, 999999], [27, 0], [29, 0], [36, 3]];
    for (const [index, value] of cases) {
        const f = fixture(); f.start(); const token = f.finish(); f.w[index] = value;
        let copies = 0;
        f.module.HEAPU8.slice = () => { copies++; throw new Error('must not copy'); };
        assert.throws(() => f.profiler.snapshot(token), RangeError, `header ${index}`);
        assert.equal(copies, 0);
        assert.equal(f.profiler.lease, null);
    }
});

test('start rejects invalid sizes and native failures without taking a lease', () => {
    for (const change of [{ frames: 0 }, { frames: 17 }, { frames: NaN }, { frames: 1.5 },
        { recordCapacity: -1 }, { recordCapacity: 174763 }, { mode: 'trace-everything' }, { epoch: null }]) {
        const f = fixture();
        assert.throws(() => f.profiler.start({ epoch: 1, frames: 1, mode: 'detail', ...change }));
        assert.equal(f.calls.length, 0);
    }
    const f = fixture(); f.module._vice_web_profiler_control = () => -4;
    assert.throws(() => f.start(), /rejected \(-4\)/);
    assert.equal(f.profiler.lease, null);
});

test('ordinary runtime status never polls the profiler; activation remains opt-in', async () => {
    const f = fixture();
    const runtime = new ViceEmulatorRuntime(f.module, { persistMedia: false });
    for (let i = 0; i < 100; i++) assert.equal(runtime.readState().profiler, null);
    assert.equal(f.reads(), 0);
    assert.equal(runtime.readProfilerStatus().state, 'idle');
    const reads = f.reads();
    for (let i = 0; i < 100; i++) runtime.readState();
    assert.equal(f.reads(), reads);
    assert.throws(() => runtime.startProfilerCapture({ epoch: 1, mode: 'detail', frames: 1 }), /boot/);
    runtime.state = 'running';
    const capture = runtime.startProfilerCapture({ epoch: 1, mode: 'detail', frames: 1 });
    await runtime.reset();
    assert.equal(runtime.readProfilerStatus().state, 'idle');
    assert.throws(() => runtime.stopProfilerCapture(capture), /stale/);
    await runtime.destroy();
});

test('bounded repeated lifecycle does not retain snapshot payloads', () => {
    const f = fixture();
    for (let i = 0; i < 100; i++) {
        f.start(); const token = f.finish(), snapshot = f.profiler.snapshot(token);
        f.profiler.invalidate();
        assert.ok(f.profiler.lease);
        f.profiler.release(snapshot.lease);
        assert.equal(Object.values(f.profiler).some(value => value instanceof ArrayBuffer), false);
        assert.equal(f.profiler.readStatus().nativeOwnedBytes, 0);
    }
});

test('runtime mutation boundaries invalidate collection before touching guest state', async () => {
    for (const operation of ['program', 'autostart', 'cartridge', 'snapshot', 'model', 'expansion', 'memory', 'monitor']) {
        const f = fixture(), runtime = new ViceEmulatorRuntime(f.module, { persistMedia: false });
        runtime.state = 'running';
        const token = runtime.startProfilerCapture({ epoch: 1, mode: 'detail', frames: 1 });
        let mutations = 0;
        const mutate = () => {
            mutations++;
            assert.equal(f.w[4], 0, operation + ' must discard native capture before mutation');
            assert.ok(f.w[6] > token.epoch);
            return 0;
        };
        if (operation === 'program') {
            f.module._malloc = () => 0x90000; f.module._free = () => {};
            f.module._vice_web_run_program = mutate;
            await runtime.startProgram(0x2000, new Uint8Array([0xea]));
        } else if (operation === 'autostart') {
            f.module._vice_web_autostart_prg = mutate; runtime.autostartProgram('/program.prg');
        } else if (operation === 'cartridge') {
            const bank = new Uint8Array(8192);
            bank.set([9, 128, 9, 128, 0xc3, 0xc2, 0xcd, 0x38, 0x30]);
            f.module._vice_web_attach_cartridge = mutate;
            f.module._vice_web_detach_cartridge = () => 0;
            f.module._vice_web_cartridge_id = () => -1;
            f.module._vice_web_reset = () => 0;
            runtime.attachCartridgeImage('/cartridge.crt', 'cartridge.crt', createMagicDeskCrt({ banks: [bank] }).bytes);
        } else if (operation === 'snapshot') {
            f.module._vice_web_load_snapshot = mutate; await runtime.loadSnapshot('state.vsf');
        } else if (operation === 'model') {
            f.module._vice_web_set_resource = mutate; await runtime.setResource('VICIIModel', 3);
        } else if (operation === 'expansion') {
            f.module._vice_web_set_resource = mutate; await runtime.setResource('PLUS60K', 1);
        } else if (operation === 'memory') {
            runtime.monitor.writeMemory = mutate; runtime.writeMemory(0x2000, new Uint8Array([0xea]));
        } else {
            runtime.monitor.executeCommand = mutate; runtime.executeMonitorCommand('r pc = 2000');
        }
        assert.equal(mutations, 1, operation);
        assert.throws(() => runtime.stopProfilerCapture(token), /stale/);
        await runtime.destroy();
    }
});

test('ordinary disk swapping and audio preferences do not cancel bounded collection', async () => {
    const f = fixture(), runtime = new ViceEmulatorRuntime(f.module, { persistMedia: false });
    runtime.state = 'running';
    f.module._vice_web_attach_disk = () => 0; f.module._vice_web_detach_disk = () => 0;
    f.module._vice_web_set_resource = () => 0;
    const token = runtime.startProfilerCapture({ epoch: 1, mode: 'aggregate', frames: 1 });
    runtime.attachDiskImage(8, '/disk.d64'); runtime.detachDisk(8);
    await runtime.setResource('SidModel', 1);
    assert.equal(runtime.readProfilerStatus().epoch, token.epoch);
    assert.equal(runtime.readProfilerStatus().state, 'armed');
    await runtime.destroy();
});
