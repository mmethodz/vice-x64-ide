// Execute the real worker message handler in an isolated module context.
// Only its runtime/core factory is replaced; transfer/detachment uses the real
// structured-clone operation. Run with node --experimental-vm-modules --test.
import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';
import * as ring from './shared-audio-ring.mjs';
import { profilerSnapshotTransferList } from './profiler-capture.mjs';

async function workerFixture() {
    const messages = [], releases = [], transfers = [];
    let failSend = false, pendingResult = null, inputCount = 0;
    let snapshot = { format: 'WPR1', records: new ArrayBuffer(8 * 1024 * 1024), summary: new ArrayBuffer(1024),
        lease: { epoch: 1, captureId: 1, leaseId: 1 } };
    new Uint8Array(snapshot.records)[0] = 91;
    const runtime = {
        state: 'paused', readState: () => ({ lifecycle: 'paused', profiler: { state: 'complete' } }),
        captureProfilerSnapshot: () => pendingResult || snapshot,
        releaseProfilerSnapshot: lease => { releases.push(lease); return true; },
        writeInput: () => { inputCount++; return true; },
        inspectMemory: () => ({ bytes: new Uint8Array([1, 2]) })
    };
    const context = vm.createContext({ URL, ArrayBuffer, Uint8Array, Float32Array,
        self: { location: { href: 'https://worker.test/emulator-worker.mjs' } },
        setInterval: () => { throw new Error('paused profiler must not install polling loops'); },
        clearInterval: () => {},
        postMessage: (message, transfer = []) => {
            if (failSend && message.result?.format === 'WPR1') throw new Error('simulated transfer failure');
            transfers.push(transfer.length);
            messages.push(structuredClone(message, { transfer }));
        }
    });
    const synthetic = (bindings, identifier) => new vm.SyntheticModule(Object.keys(bindings), function () {
        for (const [name, value] of Object.entries(bindings)) this.setExport(name, value);
    }, { context, identifier });
    const factory = synthetic({ default: async () => ({}) }, 'fixture-core');
    await factory.link(() => {}); await factory.evaluate();
    const worker = new vm.SourceTextModule(await readFile(new URL('./emulator-worker.mjs', import.meta.url), 'utf8'), {
        context, identifier: 'worker', importModuleDynamically: async () => factory
    });
    await worker.link(specifier => {
        if (specifier === './runtime-api.mjs') return synthetic({ createViceEmulator: async () => runtime }, specifier);
        if (specifier === './shared-audio-ring.mjs') return synthetic(ring, specifier);
        if (specifier === './profiler-capture.mjs') return synthetic({ profilerSnapshotTransferList }, specifier);
        throw new Error('unexpected worker dependency: ' + specifier);
    });
    await worker.evaluate();
    const send = data => context.self.onmessage({ data });
    await send({ type: 'init', moduleUrl: 'https://worker.test/core.js' });
    assert.ok(messages.some(m => m.type === 'ready'));
    return { messages, releases, transfers, send, snapshot,
        fail: () => { failSend = true; },
        defer: promise => { pendingResult = promise; },
        inputs: () => inputCount };
}

test('worker transfers one bounded payload, detaches sender and keeps ordinary responses unchanged', async () => {
    const f = await workerFixture();
    await f.send({ type: 'call', id: 1, method: 'captureProfilerSnapshot', args: [{ epoch: 1, captureId: 1 }] });
    const result = f.messages.at(-1).result;
    assert.equal(f.transfers.at(-1), 2);
    assert.equal(new Uint8Array(result.records)[0], 91);
    assert.equal(f.snapshot.records.byteLength, 0); assert.equal(f.snapshot.summary.byteLength, 0);
    await f.send({ type: 'call', id: 2, method: 'inspectMemory', args: [] });
    assert.equal(f.transfers.at(-1), 0);
    assert.deepEqual(f.messages.at(-1).result.bytes, new Uint8Array([1, 2]));
    await f.send({ type: 'call', id: 3, method: 'releaseProfilerSnapshot', args: [result.lease] });
    assert.deepEqual(f.releases, [result.lease]);
});

test('failed transfer releases the lease and responds with an actionable error', async () => {
    const f = await workerFixture(); f.fail();
    await f.send({ type: 'call', id: 4, method: 'captureProfilerSnapshot', args: [] });
    assert.deepEqual(f.releases, [f.snapshot.lease]);
    assert.equal(f.messages.at(-1).id, 4);
    assert.match(f.messages.at(-1).error.message, /transfer failure/);
});

test('a pending capture response does not queue keyboard input behind it', async () => {
    const f = await workerFixture(); let finish;
    f.defer(new Promise(resolve => { finish = resolve; }));
    const capture = f.send({ type: 'call', id: 5, method: 'captureProfilerSnapshot', args: [] });
    await f.send({ type: 'call', id: 6, method: 'writeInput', args: [{ type: 'key', code: 'KeyA', pressed: true }] });
    assert.equal(f.inputs(), 1); assert.equal(f.messages.at(-1).id, 6);
    finish(f.snapshot); await capture;
    assert.equal(f.messages.at(-1).id, 5); assert.equal(f.transfers.at(-1), 2);
});
