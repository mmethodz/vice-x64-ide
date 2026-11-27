import { dirname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const modulePath = process.argv[2];
const bootMsArg = process.argv.find((arg) => arg.startsWith('--boot-ms='));
const bootMs = bootMsArg ? Number(bootMsArg.slice('--boot-ms='.length)) : 0;
const perfMsArg = process.argv.find((arg) => arg.startsWith('--perf-ms='));
const perfMs = perfMsArg ? Number(perfMsArg.slice('--perf-ms='.length)) : 0;
const sidArg = process.argv.find((arg) => arg.startsWith('--sid='));
const sidMode = sidArg ? sidArg.slice('--sid='.length) : 'realtime';
const snapshotCheck = process.argv.includes('--snapshot');
const memoryWriteCheck = process.argv.includes('--memory-write');
const sidProfiles = {
    accurate: { SidEngine: '1', SidResidSampling: '2' },
    balanced: { SidEngine: '1', SidResidSampling: '3' },
    interpolate: { SidEngine: '1', SidResidSampling: '1' },
    'resid-fast': { SidEngine: '1', SidResidSampling: '0' },
    realtime: { SidEngine: '1', SidResidSampling: '0' },
    fast: { SidEngine: '0', SidResidSampling: '3' },
    fastsid: { SidEngine: '0', SidResidSampling: '3' }
};

if (!modulePath) {
    console.error('usage: node build/web/smoke-test.mjs <path-to-emscripten-module.js>');
    process.exit(2);
}

const resolvedModulePath = resolve(modulePath);
const moduleDir = dirname(resolvedModulePath);
const moduleUrl = pathToFileURL(resolvedModulePath).href;
const imported = await import(moduleUrl);
const createModule = imported.default || imported;

if (typeof createModule !== 'function') {
    throw new TypeError('expected the generated module to export an Emscripten factory function');
}

const instance = await createModule({
    noInitialRun: true,
    locateFile: (name) => resolve(moduleDir, name),
    print: (line) => console.log(line),
    printErr: (line) => console.error(line)
});

if (!instance || typeof instance !== 'object') {
    throw new TypeError('module factory did not return an instance object');
}

if (!instance.FS || typeof instance.FS.readFile !== 'function') {
    throw new TypeError('module did not expose Emscripten FS');
}
if (typeof instance.callMain !== 'function') {
    throw new TypeError('module did not expose Emscripten callMain');
}
if (typeof instance.ccall !== 'function') {
    throw new TypeError('module did not expose Emscripten ccall');
}
for (const name of [
    '_vice_web_boot',
    '_vice_web_reset',
    '_vice_web_set_resource',
    '_vice_web_get_resource',
    '_vice_web_attach_disk',
    '_vice_web_autostart_prg',
    '_vice_web_attach_cartridge',
    '_vice_web_detach_cartridge',
    '_vice_web_cartridge_id',
    '_vice_web_detach_disk',
    '_vice_web_load_psid',
    '_vice_web_disk_name',
    '_vice_web_drive_led',
    '_vice_web_drive_led2',
    '_vice_web_drive_track',
    '_vice_web_drive_half_track',
    '_vice_web_drive_sector',
    '_vice_web_drive_side',
    '_vice_web_drive_image_attached',
    '_vice_web_save_snapshot',
    '_vice_web_load_snapshot',
    '_vice_web_snapshot_pending',
    '_vice_web_snapshot_result',
    '_vice_web_paste_text',
    '_vice_web_write_input',
    '_vice_web_joystick_value',
    '_vice_web_keyboard_row',
    '_vice_web_emulated_fps',
    '_vice_web_cpu_percent',
    '_vice_web_warp_enabled',
    '_vice_web_set_warp_enabled',
    '_vice_web_monitor_register_get',
    '_vice_web_monitor_register_set',
    '_vice_web_monitor_memory_read',
    '_vice_web_monitor_memory_write',
    '_vice_web_monitor_breakpoint_set',
    '_vice_web_monitor_breakpoint_clear',
    '_vice_web_monitor_breakpoint_hit_pending',
    '_vice_web_monitor_breakpoint_hit_address',
    '_vice_web_monitor_breakpoint_hit_clear',
    '_vice_web_monitor_disassemble',
    '_vice_web_run_program',
    '_vice_web_run_program_pending',
    '_vice_web_run_program_result',
    '_vice_web_pause',
    '_vice_web_resume',
    '_vice_web_pause_status',
    '_vice_web_frame_pixels',
    '_vice_web_frame_width',
    '_vice_web_frame_height',
    '_vice_web_frame_number',
    '_vice_web_frame_refresh_count',
    '_vice_web_frame_source_nonzero',
    '_vice_web_frame_render_nonblack',
    '_vice_web_frame_rendermode',
    '_vice_web_frame_palette_entries',
    '_vice_web_frame_ready',
    '_vice_web_audio_samples',
    '_vice_web_audio_sample_count',
    '_vice_web_audio_consume',
    '_vice_web_audio_reset',
    '_vice_web_audio_set_enabled',
    '_vice_web_audio_queued_samples',
    '_vice_web_audio_sample_rate',
    '_vice_web_audio_channels',
    '_vice_web_audio_overrun_count'
]) {
    if (typeof instance[name] !== 'function') {
        throw new TypeError(`module did not expose ${name}`);
    }
}
if (!(instance.HEAPU8 instanceof Uint8Array)) {
    throw new TypeError('module did not expose Emscripten HEAPU8');
}

const basicRom = instance.FS.readFile('/vice/share/vice/C64/basic-901226-01.bin');
if (basicRom.byteLength !== 8192) {
    throw new Error(`unexpected C64 BASIC ROM size in virtual FS: ${basicRom.byteLength}`);
}

if (Number.isFinite(bootMs) && bootMs > 0) {
    try {
        const sidProfile = sidProfiles[sidMode] || sidProfiles.balanced;
        for (const [name, value] of Object.entries(sidProfile)) {
            instance.ccall('vice_web_set_resource', 'number', ['string', 'string'], [name, value]);
        }
        instance._vice_web_boot();
        const deadline = Date.now() + bootMs;
        let frameNumber = 0;
        let width = 0;
        let height = 0;
        let ready = 0;
        let pointer = 0;
        let nonBlackPixels = 0;
        while (Date.now() < deadline) {
            await new Promise((resolveDelay) => setTimeout(resolveDelay, 100));
            frameNumber = instance._vice_web_frame_number();
            width = instance._vice_web_frame_width();
            height = instance._vice_web_frame_height();
            ready = instance._vice_web_frame_ready();
            pointer = instance._vice_web_frame_pixels();
            nonBlackPixels = countNonBlackPixels(instance.HEAPU8, pointer, width, height);
            if (ready && frameNumber > 0 && width > 0 && height > 0 && nonBlackPixels > 0) {
                break;
            }
        }
        if (!ready || frameNumber <= 0 || width <= 0 || height <= 0) {
            throw new Error(`boot did not produce a frame within ${bootMs}ms: ready=${ready} frame=${frameNumber} size=${width}x${height}`);
        }
        if (nonBlackPixels <= 0) {
            const debug = {
                refreshCount: instance._vice_web_frame_refresh_count(),
                sourceNonzero: instance._vice_web_frame_source_nonzero(),
                renderNonblack: instance._vice_web_frame_render_nonblack(),
                renderMode: instance._vice_web_frame_rendermode(),
                paletteEntries: instance._vice_web_frame_palette_entries()
            };
            throw new Error(`boot frame stayed black within ${bootMs}ms: frame=${frameNumber} size=${width}x${height} ptr=${pointer} debug=${JSON.stringify(debug)}`);
        }
        let memory = '';
        if (memoryWriteCheck) {
            assertMemoryWriteBridge(instance);
            await assertRunProgramBridge(instance);
            memory = ' memory=ok run=ok';
        }
        instance._vice_web_audio_set_enabled(1);
        const audioDeadline = Date.now() + 1500;
        let audioQueued = 0;
        let audioChunk = 0;
        while (Date.now() < audioDeadline) {
            await new Promise((resolveDelay) => setTimeout(resolveDelay, 50));
            audioQueued = instance._vice_web_audio_queued_samples();
            audioChunk = instance._vice_web_audio_sample_count();
            if (audioQueued > 0 && audioChunk > 0) {
                break;
            }
        }
        const audioRate = instance._vice_web_audio_sample_rate();
        const audioChannels = instance._vice_web_audio_channels();
        if (audioRate < 8000 || audioChannels < 1) {
            throw new Error(`native audio bridge reported invalid format: rate=${audioRate} channels=${audioChannels}`);
        }
        if (audioQueued <= 0 || audioChunk <= 0) {
            throw new Error(`native audio bridge did not queue samples: queued=${audioQueued} chunk=${audioChunk}`);
        }
        let snapshot = '';
        if (snapshotCheck) {
            try {
                instance.FS.mkdir('/vice/state');
            } catch {
                // Directory may already exist from a previous smoke step in this module instance.
            }
            const snapshotPath = '/vice/state/smoke.vsf';
            const saveResult = await instance.ccall('vice_web_save_snapshot', 'number', ['string'], [snapshotPath]);
            await waitForSnapshotOperation(instance, saveResult, 'save');
            const snapshotBytes = instance.FS.readFile(snapshotPath);
            if (!snapshotBytes || snapshotBytes.byteLength < 1024) {
                throw new Error(`snapshot save produced too few bytes: ${snapshotBytes ? snapshotBytes.byteLength : 0}`);
            }
            await new Promise((resolveDelay) => setTimeout(resolveDelay, 250));
            const loadResult = await instance.ccall('vice_web_load_snapshot', 'number', ['string'], [snapshotPath]);
            await waitForSnapshotOperation(instance, loadResult, 'load');
            const restoreFrame = instance._vice_web_frame_number();
            const restoreDeadline = Date.now() + 2500;
            let restoredFrame = restoreFrame;
            let restoredNonBlack = 0;
            while (Date.now() < restoreDeadline) {
                await new Promise((resolveDelay) => setTimeout(resolveDelay, 50));
                restoredFrame = instance._vice_web_frame_number();
                restoredNonBlack = countNonBlackPixels(
                    instance.HEAPU8,
                    instance._vice_web_frame_pixels(),
                    instance._vice_web_frame_width(),
                    instance._vice_web_frame_height()
                );
                if (restoredFrame > restoreFrame && restoredNonBlack > 0) {
                    break;
                }
            }
            if (restoredFrame <= restoreFrame || restoredNonBlack <= 0) {
                throw new Error(`snapshot restore did not resume frames: before=${restoreFrame} after=${restoredFrame} nonblack=${restoredNonBlack}`);
            }
            snapshot = ` snapshot=${snapshotBytes.byteLength}/${restoredFrame}`;
        }
        instance.ccall('vice_web_write_input', 'number', ['string', 'string', 'number', 'number', 'string'], ['joystick', 'fire', 1, 2, '1']);
        await waitForJoystick(instance, 2, (value) => Boolean(value & 16), 'fire press');
        instance.ccall('vice_web_write_input', 'number', ['string', 'string', 'number', 'number', 'string'], ['joystick', 'fire', 0, 2, '0']);
        await waitForJoystick(instance, 2, (value) => !Boolean(value & 16), 'fire release');
        instance.ccall('vice_web_write_input', 'number', ['string', 'string', 'number', 'number', 'string'], ['key', 'SPACE', 1, -1, ' ']);
        await waitForKeyboardRow(instance, 7, (value) => Boolean(value & 16), 'space press');
        instance.ccall('vice_web_write_input', 'number', ['string', 'string', 'number', 'number', 'string'], ['key', 'SPACE', 0, -1, ' ']);
        await waitForKeyboardRow(instance, 7, (value) => !Boolean(value & 16), 'space release');
        instance.ccall('vice_web_write_input', 'number', ['string', 'string', 'number', 'number', 'string'], ['key', 'A', 1, -1, 'a']);
        await waitForKeyboardRow(instance, 1, (value) => Boolean(value & 4), 'A press');
        instance.ccall('vice_web_write_input', 'number', ['string', 'string', 'number', 'number', 'string'], ['key', 'A', 0, -1, 'a']);
        await waitForKeyboardRow(instance, 1, (value) => !Boolean(value & 4), 'A release');
        instance.ccall('vice_web_write_input', 'number', ['string', 'string', 'number', 'number', 'string'], ['key', 'Digit8', 1, -1, '*']);
        await waitForKeyboardRow(instance, 6, (value) => Boolean(value & 2), 'asterisk press');
        instance.ccall('vice_web_write_input', 'number', ['string', 'string', 'number', 'number', 'string'], ['key', 'Digit8', 0, -1, '*']);
        await waitForKeyboardRow(instance, 6, (value) => !Boolean(value & 2), 'asterisk release');
        instance.ccall('vice_web_write_input', 'number', ['string', 'string', 'number', 'number', 'string'], ['key', 'SHIFT_LEFT', 1, -1, '']);
        await waitForKeyboardRow(instance, 1, (value) => Boolean(value & 128), 'left shift press');
        instance.ccall('vice_web_write_input', 'number', ['string', 'string', 'number', 'number', 'string'], ['key', 'Digit8', 1, -1, '*']);
        await waitForKeyboardRow(instance, 6, (value) => Boolean(value & 2), 'shifted asterisk press');
        await waitForKeyboardRow(instance, 1, (value) => !Boolean(value & 128), 'shifted asterisk deshift');
        instance.ccall('vice_web_write_input', 'number', ['string', 'string', 'number', 'number', 'string'], ['key', 'Digit8', 0, -1, '*']);
        await waitForKeyboardRow(instance, 6, (value) => !Boolean(value & 2), 'shifted asterisk release');
        await waitForKeyboardRow(instance, 1, (value) => Boolean(value & 128), 'left shift restored');
        instance.ccall('vice_web_write_input', 'number', ['string', 'string', 'number', 'number', 'string'], ['key', 'SHIFT_LEFT', 0, -1, '']);
        await waitForKeyboardRow(instance, 1, (value) => !Boolean(value & 128), 'left shift release');
        instance.ccall('vice_web_write_input', 'number', ['string', 'string', 'number', 'number', 'string'], ['key', 'CURSOR_LEFT', 1, -1, '']);
        await waitForKeyboardRow(instance, 0, (value) => Boolean(value & 4), 'cursor left press');
        await waitForKeyboardRow(instance, 6, (value) => Boolean(value & 16), 'cursor left shift press');
        instance.ccall('vice_web_write_input', 'number', ['string', 'string', 'number', 'number', 'string'], ['key', 'CURSOR_LEFT', 0, -1, '']);
        await waitForKeyboardRow(instance, 0, (value) => !Boolean(value & 4), 'cursor left release');
        await waitForKeyboardRow(instance, 6, (value) => !Boolean(value & 16), 'cursor left shift release');
        let perf = '';
        if (Number.isFinite(perfMs) && perfMs > 0) {
            const perfStart = Date.now();
            const startRefresh = instance._vice_web_frame_refresh_count();
            const startAudioOverruns = instance._vice_web_audio_overrun_count();
            const perfDeadline = perfStart + perfMs;
            let consumedSamples = 0;
            while (Date.now() < perfDeadline) {
                await new Promise((resolveDelay) => setTimeout(resolveDelay, 20));
                const chunk = instance._vice_web_audio_sample_count();
                if (chunk > 0) {
                    instance._vice_web_audio_consume(chunk);
                    consumedSamples += chunk;
                }
            }
            const seconds = Math.max(0.001, (Date.now() - perfStart) / 1000);
            const refreshDelta = instance._vice_web_frame_refresh_count() - startRefresh;
            const overrunDelta = instance._vice_web_audio_overrun_count() - startAudioOverruns;
            perf = ` perf=${(refreshDelta / seconds).toFixed(1)}fps emu=${instance._vice_web_emulated_fps().toFixed(1)} cpu=${instance._vice_web_cpu_percent().toFixed(0)}% overrun=${overrunDelta} consumed=${consumedSamples}`;
        }
        console.log(`vice web smoke: sid=${sidProfiles[sidMode] ? sidMode : 'balanced'} boot frame ${frameNumber} ${width}x${height} nonblack=${nonBlackPixels} refresh=${instance._vice_web_frame_refresh_count()} audio=${audioQueued}/${audioChunk}@${audioRate}x${audioChannels}${snapshot}${memory}${perf} joy2=ok space=ok key=ok symbol=ok cursor=ok`);
        process.exit(0);
    } catch (error) {
        console.error(String(error && error.stack || error));
        process.exit(1);
    }
} else {
    console.log('vice web smoke: module instantiated');
}

async function waitForSnapshotOperation(instance, scheduledResult, label) {
    if (Number(scheduledResult) < 0) {
        throw new Error(`snapshot ${label} failed to schedule: ${scheduledResult}`);
    }
    if (typeof instance._vice_web_snapshot_pending !== 'function' || typeof instance._vice_web_snapshot_result !== 'function') {
        return scheduledResult;
    }
    const deadline = Date.now() + 30000;
    while (instance._vice_web_snapshot_pending()) {
        if (Date.now() > deadline) {
            throw new Error(`snapshot ${label} timed out`);
        }
        await new Promise((resolveDelay) => setTimeout(resolveDelay, 10));
    }
    const result = instance._vice_web_snapshot_result();
    if (Number(result) < 0) {
        throw new Error(`snapshot ${label} failed: ${result}`);
    }
    return result;
}

async function waitForJoystick(instance, port, predicate, label) {
    const deadline = Date.now() + 1000;
    let value = instance._vice_web_joystick_value(port);
    while (Date.now() < deadline) {
        if (predicate(value)) {
            return value;
        }
        await new Promise((resolveDelay) => setTimeout(resolveDelay, 20));
        value = instance._vice_web_joystick_value(port);
    }
    throw new Error(`joystick ${label} was not observed on port ${port}: value=${value}`);
}

async function waitForKeyboardRow(instance, row, predicate, label) {
    const deadline = Date.now() + 1000;
    let value = instance._vice_web_keyboard_row(row);
    while (Date.now() < deadline) {
        if (predicate(value)) {
            return value;
        }
        await new Promise((resolveDelay) => setTimeout(resolveDelay, 20));
        value = instance._vice_web_keyboard_row(row);
    }
    throw new Error(`keyboard ${label} was not observed on row ${row}: value=${value}`);
}

function countNonBlackPixels(heap, pointer, width, height) {
    const byteLength = width * height * 4;
    if (!(heap instanceof Uint8Array) || pointer <= 0 || width <= 0 || height <= 0 || pointer + byteLength > heap.byteLength) {
        return 0;
    }
    let nonBlack = 0;
    for (let index = pointer; index < pointer + byteLength; index += 4) {
        if (heap[index] || heap[index + 1] || heap[index + 2]) {
            nonBlack++;
        }
    }
    return nonBlack;
}

function assertMemoryWriteBridge(instance) {
    const address = 0xc000;
    const patch = new Uint8Array([0xa9, 0x06, 0x8d, 0x20, 0xd0, 0x60]);
    const original = readNativeMemory(instance, address, patch.byteLength);
    try {
        const written = writeNativeMemory(instance, address, patch);
        if (written !== patch.byteLength) {
            throw new Error(`monitor memory write returned ${written}, expected ${patch.byteLength}`);
        }
        const actual = readNativeMemory(instance, address, patch.byteLength);
        for (let index = 0; index < patch.byteLength; index++) {
            if (actual[index] !== patch[index]) {
                throw new Error(`monitor memory write mismatch at +${index}: got ${actual[index]}, expected ${patch[index]}`);
            }
        }
    } finally {
        writeNativeMemory(instance, address, original);
    }
}

function readNativeMemory(instance, address, length) {
    const pointer = instance._vice_web_monitor_memory_read(address, length);
    if (!pointer) {
        throw new Error(`monitor memory read returned null for ${address.toString(16)}`);
    }
    return new Uint8Array(instance.HEAPU8.slice(pointer, pointer + length));
}

function writeNativeMemory(instance, address, bytes) {
    const pointer = instance._malloc(bytes.byteLength);
    if (!pointer) {
        throw new Error(`malloc failed for monitor memory write length ${bytes.byteLength}`);
    }
    try {
        instance.HEAPU8.set(bytes, pointer);
        return instance._vice_web_monitor_memory_write(address, pointer, bytes.byteLength);
    } finally {
        instance._free(pointer);
    }
}

async function assertRunProgramBridge(instance) {
    const address = 0xc000;
    const markerAddress = 0x02fe;
    const originalMarker = readNativeMemory(instance, markerAddress, 1);
    const program = new Uint8Array([0x78, 0xee, 0xfe, 0x02, 0x4c, 0x01, 0xc0]);
    const pointer = instance._malloc(program.byteLength);
    if (!pointer) {
        throw new Error(`malloc failed for run-program smoke length ${program.byteLength}`);
    }
    try {
        writeNativeMemory(instance, markerAddress, new Uint8Array([0]));
        instance.HEAPU8.set(program, pointer);
        const runResult = instance._vice_web_run_program(address, address, pointer, program.byteLength);
        if (runResult < 0) {
            throw new Error(`run program failed for smoke: ${runResult}`);
        }
        const deadline = Date.now() + 2500;
        let marker = 0;
        while (Date.now() < deadline) {
            marker = readNativeMemory(instance, markerAddress, 1)[0] || 0;
            if (marker !== 0) {
                break;
            }
            await new Promise((resolveDelay) => setTimeout(resolveDelay, 20));
        }
        if (marker === 0) {
            const pc = instance._vice_web_monitor_register_get(0);
            const pending = instance._vice_web_run_program_pending();
            const result = instance._vice_web_run_program_result();
            const loaded = readNativeMemory(instance, address, program.byteLength);
            throw new Error(`run program marker was not updated: pc=0x${(pc & 0xffff).toString(16).padStart(4, '0')} pending=${pending} result=${result} program=${Array.from(loaded).map((byte) => byte.toString(16).padStart(2, '0')).join(' ')}`);
        }
    } finally {
        writeNativeMemory(instance, markerAddress, originalMarker);
        instance._free(pointer);
    }
}
