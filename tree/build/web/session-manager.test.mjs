import assert from 'node:assert/strict';
import { createMemoryStorage } from './media-persistence.mjs';
import { createViceWebPlatform } from './platform-abstraction.mjs';
import { createViceEmulator } from './runtime-api.mjs';
import { createViceWebSessionManager } from './session-manager.mjs';

let now = Date.UTC(2026, 5, 12, 10, 0, 0);
const platform = createViceWebPlatform({ clock: () => now });
platform.install({});
const calls = [];
const runtime = await createViceEmulator({
    viceWebPlatform: platform.exports(),
    _vice_web_boot: () => calls.push(['boot']),
    _vice_web_save_snapshot: (path) => {
        calls.push(['save', path]);
        platform.writeFile(path, new Uint8Array([7, 8, 9]));
    },
    _vice_web_load_snapshot: (path) => calls.push(['load', path]),
    _vice_web_set_resource: (name, value) => calls.push(['resource', name, value]),
    _vice_web_load_media: (kind, unit, path) => calls.push(['media', kind, unit, path])
}, { storage: createMemoryStorage(), persistenceOptions: { clock: () => now } });
await runtime.boot();
await runtime.loadMedia({ kind: 'disk', unit: 8, name: 'demo.d64', bytes: new Uint8Array([1, 2]) });
runtime.saveConfiguration({ MachineVideoStandard: 'PAL' });
const storage = createMemoryStorage();
const sessions = createViceWebSessionManager({ runtime, storage, clock: () => now });
const saved = await sessions.saveState('manual.vsf');
assert.equal(saved.version, 1);
assert.equal(saved.snapshot.bytesBase64, 'BwgJ');
assert.ok(storage.getItem('vice:web:session').includes('manual.vsf'));
const restored = await sessions.restoreState(saved);
assert.equal(restored.machine, 'x64sc');
assert.deepEqual(calls.findLast((call) => call[0] === 'load'), ['load', '/vice/state/manual.vsf']);
const policy = sessions.configureAutosave({ enabled: true, intervalMs: 1000 });
assert.equal(policy.enabled, true);
now += 2000;
assert.equal((await sessions.runAutosaveDue()).name, 'autosave.vsf');
const bundle = await sessions.exportReproBundle({ snapshotName: 'case.vsf' });
assert.equal(bundle.kind, 'vice-web-repro');
assert.equal(bundle.manifest.media[0].name, 'demo.d64');
const imported = await sessions.importReproBundle(bundle);
assert.equal(imported.media.length >= 1, true);
console.log('session manager tests passed');
