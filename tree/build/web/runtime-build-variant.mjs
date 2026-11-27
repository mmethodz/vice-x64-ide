// Build-time only. Never loaded by the emulator or IDE. Keep variant identity
// outside generated Makefiles and refuse cross-variant object-cache reuse.
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { resolve, join, parse } from 'node:path';
import { pathToFileURL } from 'node:url';

const SCHEMA = 'web64-native-build-variant-v1';
export function runtimeBuildVariant(value = '0') {
    if (value !== '0' && value !== '1') throw new Error('VICE_WEB_ENABLE_PROFILER must be 0 or 1');
    return Object.freeze({ schema: SCHEMA, variant: value === '1' ? 'profiler' : 'normal', enableProfiler: Number(value) });
}
export function defaultRuntimeOutput(root, value = '0') {
    return resolve(root, 'build/web', runtimeBuildVariant(value).enableProfiler ? 'out-profiler' : 'out');
}
async function optionalRead(path) {
    try { return await readFile(path, 'utf8'); } catch (error) { if (error.code === 'ENOENT') return null; throw error; }
}
async function checkMakefiles(output, expected, requireConfigured) {
    for (const dir of ['src', 'src/c64', 'src/viciisc']) {
        const path = join(output, 'build', dir, 'Makefile'), contents = await optionalRead(path);
        if (contents === null) {
            if (requireConfigured) throw new Error('Unconfigured native variant: ' + path);
            continue;
        }
        for (const variable of ['CFLAGS', 'CXXFLAGS']) {
            const flags = new RegExp('^' + variable + ' = (.*)$', 'm').exec(contents)?.[1] || '';
            const settings = [...flags.matchAll(/(?:^|\s)-DENABLE_PROFILER(?:=(\S+))?(?=\s|$)/gu)];
            if (settings.length !== 1 || settings[0][1] !== String(expected.enableProfiler) || /(?:^|\s)-UENABLE_PROFILER(?:\s|$)/u.test(flags)) {
                throw new Error(`Native variant ${expected.variant} disagrees with ${variable} in ${path}; use a fresh VICE_WEB_OUT_DIR`);
            }
        }
    }
}
export async function prepareRuntimeBuildVariant(directory, value = '0', { verifyOnly = false } = {}) {
    const expected = runtimeBuildVariant(value), output = resolve(directory);
    if (output === parse(output).root) throw new Error('A filesystem root cannot be a native build directory');
    const marker = join(output, 'web64-native-variant.json');
    const previous = await optionalRead(marker);
    if (previous !== null) {
        const parsed = JSON.parse(previous);
        if (parsed.schema !== expected.schema || parsed.variant !== expected.variant || parsed.enableProfiler !== expected.enableProfiler) {
            throw new Error('Native build variant mismatch: never mix normal/profiler objects; use a separate VICE_WEB_OUT_DIR');
        }
    } else {
        if (verifyOnly) throw new Error('Missing native build variant marker; configure a fresh VICE_WEB_OUT_DIR');
        let entries;
        try { entries = await readdir(join(output, 'build')); } catch (error) { if (error.code !== 'ENOENT') throw error; entries = []; }
        if (entries.length) throw new Error('Unlabelled existing native build: do not relabel cached objects; use a fresh VICE_WEB_OUT_DIR');
        await mkdir(output, { recursive: true });
        // Exclusive creation also refuses two different variants racing to own
        // a previously empty output. It never rewrites another build's marker.
        await writeFile(marker, JSON.stringify(expected, null, 2) + '\n', { flag: 'wx' });
    }
    await checkMakefiles(output, expected, verifyOnly);
    return Object.freeze({ ...expected, output });
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
    const [action, output, value] = process.argv.slice(2);
    if (!['output', 'prepare', 'verify'].includes(action) || !output || value === undefined) {
        throw new Error('Usage: runtime-build-variant.mjs output|prepare|verify OUTPUT 0|1');
    }
    if (action === 'output') {
        runtimeBuildVariant(value);
        // POSIX make/sh also accepts C:/... on Windows; keep a custom relative
        // output stable after the canonical lane changes to its build directory.
        console.log(resolve(output).replaceAll('\\', '/'));
    } else {
        const variant = await prepareRuntimeBuildVariant(output, value, { verifyOnly: action === 'verify' });
        console.log(`Native runtime variant: ${variant.variant} (ENABLE_PROFILER=${variant.enableProfiler}), ${variant.output}`);
    }
}
