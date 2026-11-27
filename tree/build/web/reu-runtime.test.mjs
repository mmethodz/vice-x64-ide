import test from 'node:test';
import assert from 'node:assert/strict';
import { ViceEmulatorRuntime } from './runtime-api.mjs';

function fixture() {
    const files = new Map();
    const calls = [];
    const resources = new Map([['REU', '0'], ['REUsize', '512'], ['REUfilename', ''], ['REUImageWrite', '0']]);
    let ram = null;
    let failExport = false;
    let corruptExport = false;
    const module = {
        FS: {
            mkdirTree: () => {},
            writeFile: (path, bytes) => files.set(path, new Uint8Array(bytes)),
            readFile: path => {
                if (!files.has(path)) throw new Error('missing file');
                return new Uint8Array(files.get(path));
            },
            unlink: path => files.delete(path),
        },
        _vice_web_set_resource: (name, value) => {
            calls.push([name, value]);
            if (name === 'REUsize' && ![128, 256, 512, 1024, 2048, 4096, 8192, 16384].includes(Number(value))) return -1;
            if (name === 'REU' && value === '1') {
                const path = resources.get('REUfilename');
                if (!files.has(path)) return -1;
                ram = new Uint8Array(files.get(path));
            }
            resources.set(name, value);
            return 0;
        },
        _vice_web_get_resource: name => resources.get(name) ?? '',
        _vice_web_reu_export: path => {
            if (failExport || !ram) return -1;
            const output = new Uint8Array(ram);
            if (corruptExport) output[0] ^= 1;
            files.set(path, output);
            return 0;
        },
    };
    const runtime = new ViceEmulatorRuntime(module, {
        machine: 'c64sc', audio: {}, video: {}, input: {}, monitor: {}, sessions: {},
        persistence: { listMedia: () => [] },
    });
    runtime.state = 'running';
    return { runtime, module, files, calls, resources, get ram() { return ram; },
        set failExport(value) { failExport = value; }, set corruptExport(value) { corruptExport = value; } };
}

test('typed REU lifecycle validates before mutation and exports without detaching', async () => {
    const lab = fixture();
    const image = new Uint8Array(128 * 1024);
    image[0x100] = 0x47;
    await assert.rejects(lab.runtime.attachReuImage({ bytes: image, capacityKiB: 129 }), /Unsupported REU capacity/);
    await assert.rejects(lab.runtime.attachReuImage({ bytes: image, capacityKiB: 256 }), /size must match/);
    assert.equal(lab.calls.length, 0);
    await lab.runtime.attachReuImage({ bytes: image, capacityKiB: 128 });
    assert.deepEqual(lab.runtime.getReuStatus(), { supported: true, enabled: true, capacityKiB: 128 });
    await assert.rejects(lab.runtime.attachReuImage({ bytes: image, capacityKiB: 128 }), /Detach and preserve/);
    lab.ram[0x100] = 0xa5;
    assert.equal((await lab.runtime.exportReuImage()).bytes[0x100], 0xa5);
    assert.equal(lab.runtime.getReuStatus().enabled, true);
    assert.equal([...lab.files.keys()].filter(path => path.endsWith('-export.reu')).length, 0);
    const detached = await lab.runtime.detachReuImage();
    assert.equal(detached.preserved.bytes[0x100], 0xa5);
    assert.equal(lab.runtime.getReuStatus().enabled, false);
    assert.equal(lab.files.size, 0);
});

test('failed live export preserves the attached REU and prevents implicit discard', async () => {
    const lab = fixture();
    await lab.runtime.attachReuImage({ bytes: new Uint8Array(128 * 1024), capacityKiB: 128 });
    lab.failExport = true;
    await assert.rejects(lab.runtime.detachReuImage(), /Native REU export failed/);
    assert.equal(lab.runtime.getReuStatus().enabled, true);
    assert.equal(lab.calls.filter(([name, value]) => name === 'REU' && value === '0').length, 0);
    const detached = await lab.runtime.detachReuImage({ discard: true });
    assert.equal(detached.preserved, null);
    assert.equal(lab.runtime.getReuStatus().enabled, false);
});

test('a silently corrupted native import is rejected and disabled before use', async () => {
    const lab = fixture();
    lab.corruptExport = true;
    await assert.rejects(lab.runtime.attachReuImage({ bytes: new Uint8Array(128 * 1024), capacityKiB: 128 }), /differs after import/);
    assert.equal(lab.runtime.getReuStatus().enabled, false);
    assert.equal(lab.files.size, 0);
});
