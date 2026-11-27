import test from 'node:test';
import assert from 'node:assert/strict';
import { createViceWorkerRuntimeClient } from './worker-runtime-client.mjs';

test('REU worker transport validates before copy and transfers only owned image bytes', async () => {
    const previousWorker = globalThis.Worker;
    const messages = [];
    class FakeWorker {
        postMessage(message, transfer = []) {
            messages.push({ message, transfer });
            if (message.type === 'init') queueMicrotask(() => this.onmessage({ data: {
                type: 'ready', state: { lifecycle: 'running', machine: 'x64sc', resources: {},
                    media: [], mediaAttachments: [], frame: {}, audio: {}, drives: [], errors: [] }
            } }));
            if (message.type === 'call') queueMicrotask(() => this.onmessage({ data: {
                type: 'response', id: message.id, result: message.method === 'exportReuImage'
                    ? { capacityKiB: 128, bytes: new Uint8Array(128 * 1024) }
                    : { supported: true, enabled: true, capacityKiB: 128 },
                state: { lifecycle: 'running', machine: 'x64sc', resources: {},
                    media: [], mediaAttachments: [], frame: {}, audio: {}, drives: [], errors: [] }
            } }));
        }
        terminate() {}
    }
    globalThis.Worker = FakeWorker;
    try {
        const worker = new FakeWorker();
        const client = await createViceWorkerRuntimeClient({ worker, moduleUrl: 'https://example.test/x64sc.js' });
        const image = new Uint8Array(128 * 1024);
        image[0x100] = 0x48;
        assert.throws(() => client.attachReuImage({ bytes: image, capacityKiB: 256 }), /size must match/);
        assert.equal(messages.filter(entry => entry.message.method === 'attachReuImage').length, 0);
        await client.attachReuImage({ bytes: image, capacityKiB: 128 });
        const call = messages.find(entry => entry.message.method === 'attachReuImage');
        assert.equal(call.message.args[0].bytes[0x100], 0x48);
        assert.notEqual(call.message.args[0].bytes.buffer, image.buffer);
        assert.deepEqual(call.transfer, [call.message.args[0].bytes.buffer]);
        assert.equal(image[0x100], 0x48);
        assert.equal((await client.exportReuImage()).bytes.length, image.length);
        await client.destroy();
    } finally {
        globalThis.Worker = previousWorker;
    }
});
