import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, mkdir, readFile, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const root = dirname(fileURLToPath(import.meta.url));
const helper = join(root, 'runtime-dependencies.mk');
const make = process.env.MAKE || (process.platform === 'win32' && existsSync('C:/msys64/usr/bin/make.exe')
    ? 'C:/msys64/usr/bin/make.exe' : 'make');
const makeAvailable = spawnSync(make, ['--version'], { windowsHide: true }).status === 0;
const options = { skip: makeAvailable ? false : 'GNU make is required for the native dependency gate' };
const quoted = path => `"${path.replaceAll('\\', '/')}"`;

test('production lane refreshes configured dependencies before the unchanged two-program link', async () => {
    const source = await readFile(join(root, 'build-web.sh'), 'utf8');
    const refresh = source.indexOf('emmake make -C src -f Makefile -f "$ROOT_DIR/build/web/runtime-dependencies.mk" web64-runtime-dependencies');
    const link = source.indexOf('emmake make -C src -f Makefile -f "$ROOT_DIR/build/web/runtime-dependencies.mk" x64sc vsid');
    assert.ok(refresh >= 0 && link > refresh);
    assert.ok(source.slice(refresh, link).includes('WEB64_RUNTIME_DEPENDENCY_RULES="$ROOT_DIR/build/web/runtime-dependencies.mk"'));
    const setting = 'LDFLAGS="${LDFLAGS:-} $VICE_WEB_OPT_FLAGS $VICE_WEB_EMCC_LINK_SETTINGS $VICE_WEB_EMCC_MODULE_SETTINGS $VICE_WEB_EMCC_DATA_SETTINGS"';
    assert.equal(source.slice(refresh, link).includes(setting), true);
    assert.equal(source.slice(link).includes(setting), true);
    for (const [directory, object] of [['c64', 'c64cpusc'], ['viciisc', 'vicii-cycle']]) {
        assert.match(source.slice(refresh, link), new RegExp(`web64_runtime_archive_dir=${directory} --question ${object}\\.o`));
    }
});

test('clean out-of-tree info object uses the real source after generated contributor headers', options, async () => {
    const directory = await mkdtemp(join(tmpdir(), 'web64 info source '));
    try {
        const source = join(directory, 'source'), build = join(directory, 'build');
        await mkdir(source); await mkdir(build);
        await writeFile(join(source, 'info.c'), 'authoritative source');
        await writeFile(join(build, 'infocontrib.h'), 'newly generated header');
        await writeFile(join(build, 'Makefile'), 'srcdir = ../source\nOBJEXT = o\nVPATH = $(srcdir)\nCOMPILE = ' + quoted(process.execPath) + ' -e "process.exit(process.argv.at(-1) === \'../source/info.c\' ? 0 : 7)" --\ninfo.c: infocontrib.h\n');
        const result = spawnSync(make, ['-f', 'Makefile', '-f', helper, 'info.o'], { cwd: build, encoding: 'utf8', windowsHide: true });
        assert.equal(result.status, 0, result.stderr);
        assert.equal(existsSync(join(build, 'info.c')), false, 'never create a second source authority');
    } finally {
        assert.ok(resolve(directory).startsWith(resolve(tmpdir()) + sep));
        await rm(directory, { recursive: true, force: true });
    }
});

async function fixture(action) {
    const directory = await mkdtemp(join(tmpdir(), 'web64 archive refresh '));
    const buildScript = join(directory, 'build.mjs');
    await writeFile(buildScript, `import { readFileSync, writeFileSync, appendFileSync } from 'node:fs';
const [output, ...inputs] = process.argv.slice(2);
writeFileSync(output, inputs.map(path => readFileSync(path, 'utf8')).join('|'));
appendFileSync('built.txt', output + '\\n');
`);
    const command = `${quoted(process.execPath)} ${quoted(buildScript)}`;
    for (const name of ['alpha', 'beta', 'shared', 'unused']) {
        await mkdir(join(directory, name));
        await writeFile(join(directory, name, 'source.txt'), `${name}-v1`);
        await writeFile(join(directory, name, 'Makefile'), `all: lib${name}.a
lib${name}.a: source.txt
\t${command} $@ $<
`);
    }
    await writeFile(join(directory, 'note.txt'), 'not-an-archive');
    await writeFile(join(directory, 'Makefile'), `x64sc_DEPENDENCIES = alpha/libalpha.a shared/libshared.a note.txt
vsid_DEPENDENCIES = beta/libbeta.a shared/libshared.a
x64sc: $(x64sc_DEPENDENCIES)
\t${command} $@ $(x64sc_DEPENDENCIES)
vsid: $(vsid_DEPENDENCIES)
\t${command} $@ $(vsid_DEPENDENCIES)
all:
\t${quoted(process.execPath)} -e "process.exit(99)"
`);
    const run = (...goals) => spawnSync(make, ['--no-print-directory', '-f', 'Makefile', '-f', helper,
        `WEB64_RUNTIME_DEPENDENCY_RULES=${helper}`, ...goals],
        { cwd: directory, encoding: 'utf8', windowsHide: true, timeout: 20000 });
    const succeed = (...goals) => {
        const result = run(...goals);
        assert.equal(result.status, 0, result.stderr || result.error?.message);
        return result;
    };
    try { await action({ directory, command, run, succeed }); }
    finally {
        // This is only the freshly created disposable fixture, never a repo.
        assert.ok(resolve(directory).startsWith(resolve(tmpdir()) + sep));
        await rm(directory, { recursive: true, force: true });
    }
}

test('configured runtime archive closure visits shared directories once and excludes unrelated programs', options, async () => {
    await fixture(async ({ directory, succeed }) => {
        succeed('web64-runtime-dependencies', 'x64sc', 'vsid');
        for (const name of ['alpha', 'beta', 'shared']) {
            assert.equal(await readFile(join(directory, name, 'built.txt'), 'utf8'), `lib${name}.a\n`);
        }
        assert.equal(existsSync(join(directory, 'unused', 'built.txt')), false);
        assert.equal(await readFile(join(directory, 'x64sc'), 'utf8'), 'alpha-v1|shared-v1|not-an-archive');
        assert.equal(await readFile(join(directory, 'vsid'), 'utf8'), 'beta-v1|shared-v1');
    });
});

test('changed archive source rebuilds before linking while unchanged libraries remain untouched', options, async () => {
    await fixture(async ({ directory, succeed }) => {
        succeed('web64-runtime-dependencies', 'x64sc', 'vsid');
        const archive = join(directory, 'alpha/libalpha.a');
        const unchangedTime = (await stat(join(directory, 'beta/libbeta.a'))).mtimeMs;
        await writeFile(join(directory, 'alpha/source.txt'), 'alpha-v2');
        const older = new Date(Date.now() - 10000);
        await utimes(archive, older, older);
        succeed('x64sc');
        assert.equal(await readFile(join(directory, 'alpha/libalpha.a'), 'utf8'), 'alpha-v1',
            'the old direct-program target does not discover changed archive sources');
        succeed('web64-runtime-dependencies', 'x64sc', 'vsid');
        assert.equal(await readFile(archive, 'utf8'), 'alpha-v2');
        assert.equal(await readFile(join(directory, 'x64sc'), 'utf8'), 'alpha-v2|shared-v1|not-an-archive');
        assert.equal((await stat(join(directory, 'beta/libbeta.a'))).mtimeMs, unchangedTime);
        assert.equal(await readFile(join(directory, 'alpha/built.txt'), 'utf8'), 'libalpha.a\nlibalpha.a\n');
        succeed('web64-runtime-dependencies');
        assert.equal(await readFile(join(directory, 'alpha/built.txt'), 'utf8'), 'libalpha.a\nlibalpha.a\n');
    });
});

test('failed archive refresh aborts the dependency gate before later libraries or program linking', options, async () => {
    await fixture(async ({ directory, run }) => {
        await writeFile(join(directory, 'alpha/Makefile'), `all:\n\t${quoted(process.execPath)} -e "process.exit(7)"\n`);
        const result = run('web64-runtime-dependencies', 'x64sc');
        assert.notEqual(result.status, 0);
        assert.equal(existsSync(join(directory, 'beta/built.txt')), false);
        assert.equal(existsSync(join(directory, 'x64sc')), false);
    });
});

test('empty configured archive closure fails explicitly', options, async () => {
    await fixture(async ({ directory, run }) => {
        await writeFile(join(directory, 'Makefile'), 'x64sc_DEPENDENCIES =\nvsid_DEPENDENCIES =\n');
        const result = run('web64-runtime-dependencies');
        assert.notEqual(result.status, 0);
        assert.match(result.stderr, /configured Web64 runtime archive closure is empty/);
    });
});

for (const recursive of [false, true]) test(`included CPU/ledger/VIC edits survive ${recursive ? 'Autotools all -> all-recursive -> all-am' : 'direct all'} with depmode=none`, options, async () => {
    await fixture(async ({ directory, command, succeed }) => {
        for (const name of ['c64', 'viciisc']) {
            await mkdir(join(directory, name));
            await mkdir(join(directory, 'sources', name), { recursive: true });
        }
        const inputs = ['c64/c64cpusc.c', 'mainc64cpu.c', '6510dtvcore.c',
            'c64/web64-profiler-native.h', 'c64/web64-profiler-ledger.h',
            'c64/c64memsc.c', 'c64/web64-profiler-memory.h', 'c64/web64-profiler-memory-impl.h',
            'viciisc/vicii-cycle.c', 'viciisc/vicii-cycle.h'];
        for (const input of inputs) await writeFile(join(directory, 'sources', input), input + '-v1');
        for (const [name, object, library] of [['c64', 'c64cpusc', 'libc64sc'], ['viciisc', 'vicii-cycle', 'libviciisc']]) {
            await writeFile(join(directory, name, 'Makefile'), `OBJEXT = o
srcdir = ../sources/${name}
${recursive ? `.PHONY: all all-recursive all-am
all:
\t$(MAKE) all-recursive
all-recursive:
\t$(MAKE) all-am
all-am: ${library}.a` : `all: ${library}.a`}
${library}.a: ${object}.o${name === 'c64' ? ' c64memsc.o' : ''}
\t${command} $@ $^
${object}.o: $(srcdir)/${object}.c
\t${command} $@ $^
${name === 'c64' ? `c64memsc.o: $(srcdir)/c64memsc.c
\t${command} $@ $^` : ''}
`);
        }
        const top = join(directory, 'Makefile');
        await writeFile(top, (await readFile(top, 'utf8')).replace('alpha/libalpha.a shared/libshared.a note.txt',
            'alpha/libalpha.a shared/libshared.a note.txt ./c64/libc64sc.a ./viciisc/libviciisc.a'));
        succeed('web64-runtime-dependencies', 'x64sc');
        // Actual VICE uses $(top_builddir)/src/c64/, which expands to
        // ../src/c64/. Directory spelling must not disable include freshness.
        const olderAlias = new Date(Date.now() - 10000);
        await utimes(join(directory, 'c64/c64cpusc.o'), olderAlias, olderAlias);
        const alias = spawnSync(make, ['--no-print-directory', '-C', 'c64', '-f', 'Makefile', '-f', helper,
            'web64_runtime_archive_dir=../src/c64/', 'all'],
        { cwd: directory, encoding: 'utf8', windowsHide: true, timeout: 20000 });
        assert.equal(alias.status, 0, alias.stderr || alias.error?.message);
        assert.match(await readFile(join(directory, 'c64/c64cpusc.o'), 'utf8'), /web64-profiler-ledger\.h-v1/);
        for (const changed of inputs.filter(name => !name.endsWith('.c') || !name.includes('/'))) {
            // Put the old objects safely in the past: no sleeps or timestamp races.
            const older = new Date(Date.now() - 10000);
            const object = changed.includes('memory-impl') ? 'c64memsc.o' : 'c64cpusc.o';
            await utimes(join(directory, 'c64', object), older, older);
            await writeFile(join(directory, 'sources', changed), changed + '-v2');
            const question = spawnSync(make, ['--no-print-directory', '-C', 'c64', '-f', 'Makefile', '-f', helper,
                'web64_runtime_archive_dir=c64', '--question', object],
            { cwd: directory, encoding: 'utf8', windowsHide: true, timeout: 20000 });
            assert.equal(question.status, 1, 'pre-link question guard rejects an out-of-date included source');
            succeed('web64-runtime-dependencies', 'x64sc');
            assert.match(await readFile(join(directory, 'c64', object), 'utf8'), new RegExp(changed.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '-v2'));
        }
        assert.match(await readFile(join(directory, 'viciisc/vicii-cycle.o'), 'utf8'), /vicii-cycle\.h-v2/);
        const before = await readFile(join(directory, 'c64/built.txt'), 'utf8');
        succeed('web64-runtime-dependencies');
        assert.equal(await readFile(join(directory, 'c64/built.txt'), 'utf8'), before, 'current include dependencies do not force recompilation');
        const current = spawnSync(make, ['--no-print-directory', '-C', 'c64', '-f', 'Makefile', '-f', helper,
            'web64_runtime_archive_dir=c64', '--question', 'c64cpusc.o'],
        { cwd: directory, encoding: 'utf8', windowsHide: true, timeout: 20000 });
        assert.equal(current.status, 0, current.stderr || current.error?.message);
    });
});
