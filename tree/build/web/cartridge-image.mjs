// Bounds-checked C64 CRT preflight for the profiles Web64 currently promises.
// VICE's generic cartridge attach can detach the old cart before a malformed
// CHIP fails, so this validator runs before the native bridge is called.
const SIGNATURE = 'C64 CARTRIDGE   ';
const CHIP = 'CHIP';
const CBM80 = [0xc3, 0xc2, 0xcd, 0x38, 0x30];
const MAX_CRT_BYTES = 0x40 + 128 * (0x10 + 0x2000);

function bytesOf(value) {
    if (value instanceof Uint8Array) return value;
    if (ArrayBuffer.isView(value)) return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
    if (value instanceof ArrayBuffer) return new Uint8Array(value);
    throw new TypeError('Cartridge image must be byte data.');
}
function read16(bytes, offset) { return (bytes[offset] << 8) | bytes[offset + 1]; }
function read16le(bytes, offset) { return bytes[offset] | (bytes[offset + 1] << 8); }
function read32(bytes, offset) { return ((bytes[offset] * 0x1000000) + (bytes[offset + 1] << 16) + (bytes[offset + 2] << 8) + bytes[offset + 3]) >>> 0; }
function ascii(bytes, offset, length) { return String.fromCharCode(...bytes.subarray(offset, offset + length)); }
function fail(message) { throw new RangeError(`CRT: ${message}`); }
function autostart(bytes) {
    return bytes.length >= 9 && CBM80.every((byte, i) => bytes[4 + i] === byte)
        && read16le(bytes, 0) >= 0x8000 && read16le(bytes, 0) <= 0x9fff
        && read16le(bytes, 2) >= 0x8000 && read16le(bytes, 2) <= 0x9fff;
}

export function inspectWeb64CartridgeImage(value, options = {}) {
    const bytes = bytesOf(value);
    if (bytes.length < 0x40 || bytes.length > MAX_CRT_BYTES) fail('header is missing or image exceeds the 1 MiB supported limit.');
    if (ascii(bytes, 0, 16) !== SIGNATURE) fail('invalid C64 header signature.');
    if (read32(bytes, 0x10) !== 0x40) fail('header length must be $40.');
    if (![0x0100, 0x0101, 0x0200].includes(read16(bytes, 0x14))) fail('unsupported CRT format version.');
    const type = read16(bytes, 0x16), exrom = bytes[0x18], game = bytes[0x19];
    if (exrom > 1 || game > 1) fail('EXROM/GAME lines must be 0 or 1.');
    let profile;
    if (type === 0 && exrom === 0 && game === 1) profile = 'standard-8k';
    else if (type === 0 && exrom === 0 && game === 0) profile = 'standard-16k';
    else if (type === 19 && exrom === 0 && game === 1) profile = 'magic-desk';
    else if (type === 32 && exrom === 1 && game === 0) profile = 'easyflash';
    else fail(`unsupported hardware type ${type} or startup mode ${exrom}/${game}.`);
    const chips = [], seen = new Set();
    let offset = 0x40;
    while (offset < bytes.length) {
        if (offset + 0x10 > bytes.length || ascii(bytes, offset, 4) !== CHIP) fail(`invalid or truncated CHIP header at ${offset}.`);
        const length = read32(bytes, offset + 4), size = read16(bytes, offset + 14);
        if (length !== size + 0x10 || offset + length > bytes.length || size === 0) fail(`invalid CHIP length at ${offset}.`);
        const chipType = read16(bytes, offset + 8), bank = read16(bytes, offset + 10), address = read16(bytes, offset + 12);
        let window;
        if (profile === 'standard-8k') {
            if (chips.length || chipType !== 0 || bank !== 0 || address !== 0x8000 || size !== 0x2000) fail('Standard 8K requires one 8 KiB ROML CHIP.');
            window = 'roml';
        } else if (profile === 'standard-16k') {
            // The current VICE generic loader accepts the single-CHIP form.
            if (chips.length || chipType !== 0 || bank !== 0 || address !== 0x8000 || size !== 0x4000) fail('Standard 16K requires one 16 KiB CHIP at $8000.');
            window = 'roml+romh';
        } else if (profile === 'magic-desk') {
            if (chipType !== 0 || bank >= 64 || address !== 0x8000 || size !== 0x2000) fail('Magic Desk requires 8 KiB ROML CHIP packets in banks 0–63.');
            window = 'roml';
        } else {
            if (chipType !== 2 || bank >= 64 || size !== 0x2000 || ![0x8000, 0xa000, 0xe000].includes(address)) fail('EasyFlash requires 8 KiB flash CHIP packets in banks 0–63.');
            window = address === 0x8000 ? 'roml' : 'romh';
        }
        const key = `${bank}:${window}`;
        if (seen.has(key)) fail(`duplicate bank/window ${key}.`);
        seen.add(key);
        chips.push(Object.freeze({ type: chipType, bank, address, window, size,
            bytes: bytes.subarray(offset + 0x10, offset + length) }));
        offset += length;
    }
    if (!chips.length) fail('no CHIP packets.');
    if (options.requireBoot !== false) {
        if (profile === 'easyflash') {
            const boot = chips.find(chip => chip.bank === 0 && chip.window === 'romh');
            if (!boot) fail('EasyFlash bank 0 ROMH reset CHIP is missing.');
            const reset = boot.bytes[0x1ffc] | (boot.bytes[0x1ffd] << 8);
            if (reset < 0xe000 || reset > 0xffff || boot.bytes[reset - 0xe000] === 0xff) {
                fail('EasyFlash bank 0 reset vector must point to initialized code in Ultimax ROMH $e000–$ffff.');
            }
        } else if (!autostart(chips.find(chip => chip.bank === 0)?.bytes || new Uint8Array())
            || !chips.some(chip => chip.bank === 0 && chip.window === (profile === 'standard-16k' ? 'roml+romh' : 'roml'))) {
            fail(`${profile} bank 0 requires valid CBM80 start/warm vectors.`);
        }
    }
    return Object.freeze({ profile, hardwareType: type, exrom, game,
        name: ascii(bytes, 0x20, 32).replace(/\0.*$/u, '').trim(),
        byteLength: bytes.length, chips: Object.freeze(chips) });
}
