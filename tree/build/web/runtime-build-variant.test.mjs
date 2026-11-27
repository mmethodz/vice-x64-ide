import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import { join, resolve, dirname, parse, sep } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { runtimeBuildVariant, defaultRuntimeOutput, prepareRuntimeBuildVariant } from './runtime-build-variant.mjs';

const root = dirname(fileURLToPath(import.meta.url));
async function fixture(action) {
    const dir = await mkdtemp(join(tmpdir(), 'web64 variant '));
    try { await action(dir); } finally {
        const target = resolve(dir), allowed = resolve(tmpdir()) + sep;
        assert.ok(target.startsWith(allowed) && target !== parse(target).root);
        await rm(target, { recursive: true, force: true });
    }
}
async function configured(output, flag) {
    for (const dir of ['src', 'src/c64', 'src/viciisc']) {
        const path = join(output, 'build', dir); await mkdir(path, { recursive: true });
        await writeFile(join(path, 'Makefile'), `CFLAGS = -O3 -DVICE_WEB=1 -DENABLE_PROFILER=${flag}\nCXXFLAGS = -O3 -DVICE_WEB=1 -DENABLE_PROFILER=${flag}\n`);
    }
}
test('profiling is explicit and defaults to an isolated ordinary build', () => {
    assert.equal(runtimeBuildVariant().variant, 'normal');
    assert.equal(runtimeBuildVariant('0').enableProfiler, 0);
    assert.equal(runtimeBuildVariant('1').variant, 'profiler');
    for (const value of ['true', '2', '', 1, null]) assert.throws(() => runtimeBuildVariant(value), /0 or 1/);
    assert.equal(defaultRuntimeOutput(root), resolve(root, 'build/web/out'));
    assert.equal(defaultRuntimeOutput(root, '1'), resolve(root, 'build/web/out-profiler'));
});
test('fresh variants get separate immutable markers and matching configured flags', async () => fixture(async dir => {
    for (const flag of ['0', '1']) {
        const output = join(dir, flag), first = await prepareRuntimeBuildVariant(output, flag);
        assert.equal(first.enableProfiler, Number(flag));
        await assert.rejects(prepareRuntimeBuildVariant(output, flag, { verifyOnly: true }), /Unconfigured/);
        await configured(output, flag);
        assert.deepEqual(await prepareRuntimeBuildVariant(output, flag, { verifyOnly: true }), first);
        assert.deepEqual(await prepareRuntimeBuildVariant(output, flag), first);
    }
}));
test('cross-variant reuse fails without overwriting the marker or cached objects', async () => fixture(async dir => {
    await prepareRuntimeBuildVariant(dir, '1'); await configured(dir, '1');
    const marker = join(dir, 'web64-native-variant.json'), before = await readFile(marker, 'utf8');
    await assert.rejects(prepareRuntimeBuildVariant(dir, '0'), /variant mismatch/);
    assert.equal(await readFile(marker, 'utf8'), before);
    assert.match(await readFile(join(dir, 'build/src/Makefile'), 'utf8'), /ENABLE_PROFILER=1/);
}));
test('legacy unlabelled build caches are not silently relabelled as production', async () => fixture(async dir => {
    const build = join(dir, 'build'); await mkdir(build); await writeFile(join(build, 'cached.o'), 'old object');
    await assert.rejects(prepareRuntimeBuildVariant(dir, '0'), /Unlabelled/);
    await assert.rejects(readFile(join(dir, 'web64-native-variant.json')), { code: 'ENOENT' });
    assert.equal(await readFile(join(build, 'cached.o'), 'utf8'), 'old object');
}));
test('missing, malformed and contradictory variant configuration fails closed', async () => fixture(async dir => {
    await assert.rejects(prepareRuntimeBuildVariant(dir, '0', { verifyOnly: true }), /Missing/);
    await prepareRuntimeBuildVariant(dir, '0'); await configured(dir, '0');
    const path = join(dir, 'build/src/c64/Makefile');
    const source = await readFile(path, 'utf8');
    for (const changed of [source.replaceAll('=0', '=1'), source.replaceAll(' -DENABLE_PROFILER=0', ''),
        source.replaceAll('-DENABLE_PROFILER=0', '-DENABLE_PROFILER=1 -DENABLE_PROFILER=0'),
        source.replaceAll('-DENABLE_PROFILER=0', '-DENABLE_PROFILER=0 -UENABLE_PROFILER')]) {
        await writeFile(path, changed);
        await assert.rejects(prepareRuntimeBuildVariant(dir, '0', { verifyOnly: true }), /disagrees/);
    }
    await writeFile(join(dir, 'web64-native-variant.json'), '{}');
    await assert.rejects(prepareRuntimeBuildVariant(dir, '0'), /mismatch/);
}));
test('canonical lane locks the variant before configuration or deletion and passes it to both compilers', async () => {
    const source = await readFile(join(root, 'build-web.sh'), 'utf8');
    const guard = source.indexOf('runtime-build-variant.mjs" prepare');
    assert.ok(guard > 0 && guard < source.indexOf('emconfigure sh') && guard < source.indexOf('rm -f'));
    assert.ok(source.indexOf('runtime-build-variant.mjs" verify') > source.indexOf('emconfigure sh'));
    assert.match(source, /VICE_WEB_ENABLE_PROFILER=\$\{VICE_WEB_ENABLE_PROFILER:-0\}/);
    assert.match(source, /1\) DEFAULT_OUT_DIR="\$ROOT_DIR\/build\/web\/out-profiler"/);
    assert.match(source, /VICE_WEB_COMPILE_FLAGS="-DVICE_WEB=1 -DENABLE_PROFILER=\$VICE_WEB_ENABLE_PROFILER"/);
    for (const name of ['CFLAGS', 'CXXFLAGS']) assert.ok(source.includes(name + '="${' + name + ':-$VICE_WEB_OPT_FLAGS} $VICE_WEB_COMPILE_FLAGS"'));
    assert.ok(source.indexOf('runtime-build-variant.mjs" output') < source.indexOf('BUILD_DIR="$OUT_DIR/build"'));
});
test('relative custom outputs are normalized before the shell changes working directory', async () => fixture(async dir => {
    const result = spawnSync(process.execPath, [join(root, 'runtime-build-variant.mjs'), 'output', 'custom cache', '1'],
        { cwd: dir, encoding: 'utf8', windowsHide: true });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout.trim(), resolve(dir, 'custom cache').replaceAll('\\', '/'));
    await assert.rejects(readFile(join(dir, 'custom cache/web64-native-variant.json')), { code: 'ENOENT' });
}));
