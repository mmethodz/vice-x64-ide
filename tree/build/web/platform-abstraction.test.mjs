import assert from 'node:assert/strict';
import {
    createViceWebPlatform,
    joinPath,
    normalizePath,
    viceWebDiagnosticLevels,
    viceWebPlatformDefaults
} from './platform-abstraction.mjs';

let now = 1000;
const events = [];
const platform = createViceWebPlatform({
    clock: () => now,
    sleep: async (milliseconds) => {
        now += milliseconds;
    },
    logger: (event) => events.push(event)
});

assert.equal(normalizePath('/vice//resources/../user/./disk.d64'), '/vice/user/disk.d64');
assert.equal(normalizePath('relative/../file.prg'), 'file.prg');
assert.equal(joinPath('/vice/resources', '../user/config.vrs'), '/vice/user/config.vrs');
assert.deepEqual(viceWebDiagnosticLevels, ['debug', 'info', 'warning', 'error']);
assert.equal(viceWebPlatformDefaults.resource, '/vice/resources');

const module = {};
const exported = platform.install(module);
assert.equal(module.viceWebPlatform, exported);
assert.equal(exported.lifecycleState(), 'installed');
assert.equal(exported.nowMs(), 1000);

await exported.sleepMs(16);
assert.equal(exported.nowMs(), 1016);

platform.mountResource('C64/kernal.rom', 'romdata');
assert.equal(new TextDecoder().decode(exported.readResource('C64/kernal.rom')), 'romdata');
assert.equal(exported.readResource('missing.rom'), null);

const writtenPath = exported.writeFile('saves/session.bin', new Uint8Array([1, 2, 3]));
assert.equal(writtenPath, '/vice/user/saves/session.bin');
assert.deepEqual(Array.from(exported.readFile('saves/session.bin')), [1, 2, 3]);
assert.equal(exported.readFile('saves/nope.bin'), null);

exported.emitDiagnostic('warning', 'audio', 'underrun risk', { queuedSamples: 0 });
assert.equal(events.at(-1).level, 'warning');
assert.equal(events.at(-1).channel, 'audio');
assert.equal(events.at(-1).message, 'underrun risk');
assert.equal(platform.diagnostics.filter((event) => event.level === 'error').length, 2);

platform.shutdown();
assert.equal(platform.lifecycle, 'shutdown');
assert.equal(events.at(-1).message, 'shutdown');

await assert.rejects(() => exported.sleepMs(-1), /non-negative/);

console.log('platform abstraction tests passed');
