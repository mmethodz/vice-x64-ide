import { dirname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const modulePath = process.argv[2];
const timeoutMs = Number(process.argv.find((arg) => arg.startsWith('--timeout-ms='))?.slice('--timeout-ms='.length) || 12000);

if (!modulePath) {
    console.error('usage: node build/web/vsid-preview-smoke.mjs <path-to-vsid.js>');
    process.exit(2);
}

function wait(ms) {
    return new Promise((resolveWait) => setTimeout(resolveWait, ms));
}

function makeAudibleSidBytes({ rsid = false } = {}) {
    const code = [];
    const emit = (...values) => {
        for (const value of values) code.push(value & 0xff);
    };
    emit(
        0xa2, 0x18,             // ldx #$18
        0xa9, 0x00,             // lda #$00
        0x9d, 0x00, 0xd4,       // clear: sta $d400,x
        0xca,                   // dex
        0x10, 0xfa,             // bpl clear
        0xa9, 0x7e, 0x8d, 0xff, 0x02, // marker: sta $02ff
        0xa9, 0x0f, 0x8d, 0x18, 0xd4, // volume
        0xa9, 0x11, 0x8d, 0x05, 0xd4, // attack/decay
        0xa9, 0xf8, 0x8d, 0x06, 0xd4, // sustain/release
        0xa9, 0x25, 0x8d, 0x00, 0xd4, // frequency lo
        0xa9, 0x09, 0x8d, 0x01, 0xd4, // frequency hi
        0xa9, 0x21, 0x8d, 0x04, 0xd4, // saw + gate
        0x60                    // rts
    );
    while (code.length < 0x20) emit(0xea);
    emit(0x60);                 // play: rts

    const bytes = new Uint8Array(0x7c + code.length + (rsid ? 2 : 0));
    bytes.set(rsid ? [0x52, 0x53, 0x49, 0x44] : [0x50, 0x53, 0x49, 0x44], 0);
    bytes[4] = 0x00;
    bytes[5] = 0x02;
    bytes[6] = 0x00;
    bytes[7] = 0x7c;
    if (rsid) {
        bytes[0x7c] = 0x00;
        bytes[0x7d] = 0x10;
        bytes.set(code, 0x7e);
    } else {
        bytes[8] = 0x10;
        bytes[9] = 0x00;
        bytes.set(code, 0x7c);
    }
    bytes[10] = 0x10;
    bytes[11] = 0x00;
    bytes[12] = rsid ? 0x00 : 0x10;
    bytes[13] = rsid ? 0x00 : 0x20;
    bytes[14] = 0x00;
    bytes[15] = 0x01;
    bytes[16] = 0x00;
    bytes[17] = 0x01;
    return bytes;
}

function writeModuleFile(instance, path, bytes) {
    const parts = path.split('/').filter(Boolean);
    let current = '';
    for (let index = 0; index < parts.length - 1; index += 1) {
        current += `/${parts[index]}`;
        if (!instance.FS.analyzePath(current).exists) {
            instance.FS.mkdir(current);
        }
    }
    instance.FS.writeFile(path, bytes);
}

function describeError(error) {
    if (error instanceof Error) {
        return error.stack || error.message;
    }
    if (error && typeof error === 'object') {
        try {
            return JSON.stringify(error);
        } catch {
            return Object.prototype.toString.call(error);
        }
    }
    return String(error);
}

function countNonzeroSamples(instance) {
    const queued = instance._vice_web_audio_queued_samples();
    const count = instance._vice_web_audio_sample_count();
    const pointer = instance._vice_web_audio_samples();
    let nonzero = 0;
    if (pointer > 0 && count > 0) {
        const bytes = instance.HEAPU8.subarray(pointer, pointer + count * 2);
        for (let index = 0; index + 1 < bytes.byteLength; index += 2) {
            if ((bytes[index] | bytes[index + 1]) !== 0) nonzero++;
        }
    }
    return { queued, count, nonzero };
}

async function boot(instance) {
    instance.ccall('vice_web_set_resource', 'number', ['string', 'string'], ['SidEngine', '1']);
    instance.ccall('vice_web_set_resource', 'number', ['string', 'string'], ['SidResidSampling', '0']);
    instance._vice_web_audio_set_enabled(1);
    instance._vice_web_boot();
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        if (instance._vice_web_boot_status() !== 0) {
            await wait(250);
            return;
        }
        await wait(50);
    }
    throw new Error('VSID boot timed out');
}

async function assertNativePreview(instance, label, bytes) {
    const path = `/vice/user/media/${label}.sid`;
    instance._vice_web_audio_set_enabled(0);
    instance._vice_web_audio_reset();
    writeModuleFile(instance, path, bytes);
    const result = instance.ccall('vice_web_load_psid', 'number', ['string', 'number'], [path, 0]);
    if (Number(result) < 0) {
        throw new Error(`${label} native load failed: ${result}`);
    }
    instance._vice_web_audio_set_enabled(1);
    await wait(1800);
    const audio = countNonzeroSamples(instance);
    if (audio.queued <= 0 || audio.count <= 0 || audio.nonzero <= 0) {
        throw new Error(`${label} native preview produced no nonzero audio samples: ${JSON.stringify(audio)}`);
    }
    instance._vice_web_audio_reset();
    return audio;
}

try {
    const resolvedModulePath = resolve(modulePath);
    const moduleDir = dirname(resolvedModulePath);
    const imported = await import(pathToFileURL(resolvedModulePath).href);
    const createModule = imported.default || imported;
    const instance = await createModule({
        noInitialRun: true,
        locateFile: (name) => resolve(moduleDir, name),
        print: () => {},
        printErr: () => {}
    });
    await boot(instance);
    const psid = await assertNativePreview(instance, 'psid', makeAudibleSidBytes());
    const rsid = await assertNativePreview(instance, 'rsid', makeAudibleSidBytes({ rsid: true }));
    console.log(`vsid preview smoke: psid=${psid.nonzero}/${psid.count} rsid=${rsid.nonzero}/${rsid.count}`);
    process.exit(0);
} catch (error) {
    console.error(describeError(error));
    process.exit(1);
}
