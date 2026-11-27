import assert from 'node:assert/strict';
import {
    createMemoryStorage,
    createViceWebMediaManager,
    inferMediaKind,
    viceWebMediaExtensions
} from './media-persistence.mjs';

let now = Date.UTC(2026, 5, 12, 8, 0, 0);
const writes = [];
const diagnostics = [];
const storage = createMemoryStorage();
const platform = {
    writeFile(path, bytes) {
        writes.push([path, Array.from(bytes)]);
        return `/vice/user/${path}`;
    },
    emitDiagnostic(level, channel, message, detail) {
        diagnostics.push({ level, channel, message, detail });
    }
};

const manager = createViceWebMediaManager({
    platform,
    storage,
    clock: () => now
});

assert.equal(inferMediaKind('demo.d64'), 'disk');
assert.equal(inferMediaKind('tape.tap'), 'tape');
assert.equal(inferMediaKind('cart.crt'), 'cartridge');
assert.equal(inferMediaKind('game.prg'), 'program');
assert.equal(inferMediaKind('song.sid'), 'psid');
assert.equal(inferMediaKind('expansion.reu'), 'reu');
assert.ok(viceWebMediaExtensions.disk.includes('d64'));
assert.ok(viceWebMediaExtensions.reu.includes('reu'));

const disk = manager.importMedia({ name: 'demo.d64', bytes: new Uint8Array([1, 2, 3]) });
assert.equal(disk.key, 'disk:8:20260612T080000000Z-0001-demo.d64');
assert.equal(disk.kind, 'disk');
assert.equal(disk.name, 'demo.d64');
assert.equal(disk.storageName, '20260612T080000000Z-0001-demo.d64');
assert.equal(disk.path, '/vice/user/media/20260612T080000000Z-0001-demo.d64');
assert.equal(disk.byteLength, 3);
assert.deepEqual(writes.at(-1), ['media/20260612T080000000Z-0001-demo.d64', [1, 2, 3]]);
assert.deepEqual(Array.from(manager.readMedia(disk.key)), [1, 2, 3]);

now += 1000;
const tape = await manager.importFile({
    name: 'loader.tap',
    lastModified: 42,
    arrayBuffer: async () => new Uint8Array([4, 5]).buffer
});
assert.equal(tape.key, 'tape:1:20260612T080001000Z-0002-loader.tap');
assert.equal(tape.lastModified, 42);

const sideA = manager.importMedia({ name: 'side.d64', bytes: new Uint8Array([10]) });
const sideB = manager.importMedia({ name: 'side.d64', bytes: new Uint8Array([11]) });
assert.notEqual(sideA.path, sideB.path);
assert.equal(sideA.name, sideB.name);

const files = await manager.importFiles([
    { name: 'cart.crt', bytes: new Uint8Array([6]) },
    { name: 'music.sid', bytes: new Uint8Array([7, 8]) }
]);
assert.deepEqual(files.map((item) => item.kind), ['cartridge', 'psid']);
assert.equal(manager.listMedia().length, 6);
assert.equal(manager.listMedia('disk').length, 3);

const config = manager.saveConfiguration({ machine: 'x64sc', SidEngine: 'resid' });
assert.equal(config.machine, 'x64sc');
assert.equal(manager.loadConfiguration().SidEngine, 'resid');

const exported = manager.exportPersistentState();
assert.equal(exported.version, 1);
assert.equal(exported.media.length, 6);
assert.ok(exported.media[0].bytesBase64);
assert.ok(storage.getItem('vice:web:state').includes('demo.d64'));

const restored = createViceWebMediaManager({ platform, storage, clock: () => now + 1000 });
assert.equal(restored.listMedia().length, 6);
assert.deepEqual(Array.from(restored.readMedia(disk.key)), [1, 2, 3]);
assert.equal(restored.loadConfiguration().machine, 'x64sc');

const imported = createViceWebMediaManager({ platform, storage: createMemoryStorage(), clock: () => now + 2000 });
imported.importPersistentState(exported);
assert.equal(imported.listMedia().length, 6);
assert.equal(imported.loadConfiguration().SidEngine, 'resid');
assert.equal(imported.removeMedia(disk.key), true);
assert.equal(imported.listMedia().length, 5);
imported.clearPersistentState();
assert.equal(imported.listMedia().length, 0);

storage.setItem('broken:state', '{');
const broken = createViceWebMediaManager({ platform, storage, prefix: 'broken:' });
assert.equal(broken.listMedia().length, 0);
assert.equal(diagnostics.at(-1).channel, 'persistence');

console.log('media persistence tests passed');
