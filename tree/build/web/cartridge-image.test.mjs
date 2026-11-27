import assert from 'node:assert/strict';
import { test } from 'node:test';
import { inspectWeb64CartridgeImage } from './cartridge-image.mjs';
import { createMagicDeskCrt } from './web64-ide/magic-desk-crt.mjs';

function be16(bytes, at, n) { bytes[at] = n >>> 8; bytes[at + 1] = n & 255; }
function be32(bytes, at, n) { bytes[at] = n >>> 24; bytes[at + 1] = n >>> 16; bytes[at + 2] = n >>> 8; bytes[at + 3] = n & 255; }
function text(bytes, at, value) { for (let i = 0; i < value.length; i++) bytes[at + i] = value.charCodeAt(i); }
function packet(bank, address, rom, type = 0) {
    const bytes = new Uint8Array(16 + rom.length);
    text(bytes, 0, 'CHIP'); be32(bytes, 4, bytes.length); be16(bytes, 8, type);
    be16(bytes, 10, bank); be16(bytes, 12, address); be16(bytes, 14, rom.length);
    bytes.set(rom, 16); return bytes;
}
function crt(type, exrom, game, packets) {
    const bytes = new Uint8Array(64 + packets.reduce((n, packet) => n + packet.length, 0));
    text(bytes, 0, 'C64 CARTRIDGE   '); be32(bytes, 16, 64);
    be16(bytes, 20, 0x100); be16(bytes, 22, type); bytes[24] = exrom; bytes[25] = game;
    let at = 64; for (const item of packets) { bytes.set(item, at); at += item.length; }
    return bytes;
}
function bootRom() {
    const rom = new Uint8Array(8192).fill(255);
    rom.set([9, 128, 9, 128, 0xc3, 0xc2, 0xcd, 0x38, 0x30, 0x4c, 9, 128]);
    return rom;
}

test('preflight recognizes exact supported bootable CRT profiles', () => {
    const rom = bootRom();
    assert.equal(inspectWeb64CartridgeImage(crt(0, 0, 1, [packet(0, 0x8000, rom)])).profile, 'standard-8k');
    const rom16 = new Uint8Array(16384).fill(255); rom16.set(rom);
    assert.equal(inspectWeb64CartridgeImage(crt(0, 0, 0, [packet(0, 0x8000, rom16)])).profile, 'standard-16k');
    assert.equal(inspectWeb64CartridgeImage(createMagicDeskCrt({ banks: [rom] }).bytes).profile, 'magic-desk');
    const high = new Uint8Array(8192).fill(255);
    high[0] = 0x78;
    high[0x1ffc] = 0; high[0x1ffd] = 0xe0;
    assert.equal(inspectWeb64CartridgeImage(crt(32, 1, 0, [packet(0, 0xe000, high, 2)])).profile, 'easyflash');
});

test('preflight rejects unsupported and malformed cartridges before native attach', () => {
    const valid = crt(0, 0, 1, [packet(0, 0x8000, bootRom())]);
    for (const mutation of [
        bytes => { bytes[0] = 0; },
        bytes => { be32(bytes, 16, 0x20); },
        bytes => { be32(bytes, 68, 0x100000); },
        bytes => { be16(bytes, 76, 0x9000); },
        bytes => { be16(bytes, 22, 33); },
        bytes => { bytes[64 + 16 + 4] = 0; }
    ]) {
        const bytes = valid.slice(); mutation(bytes);
        assert.throws(() => inspectWeb64CartridgeImage(bytes), /CRT:/);
    }
    assert.throws(() => inspectWeb64CartridgeImage(valid.slice(0, -1)), /CRT: invalid CHIP length/);
    const two = crt(19, 0, 1, [packet(0, 0x8000, bootRom()), packet(0, 0x8000, bootRom())]);
    assert.throws(() => inspectWeb64CartridgeImage(two), /duplicate bank\/window/);
    const wrong16 = crt(0, 0, 0, [packet(0, 0x8000, bootRom()), packet(0, 0xa000, bootRom())]);
    assert.throws(() => inspectWeb64CartridgeImage(wrong16), /one 16 KiB CHIP/);
    const high = new Uint8Array(8192).fill(255);
    assert.throws(() => inspectWeb64CartridgeImage(crt(32, 1, 0, [packet(0, 0xe000, high, 2)])), /reset vector/);
});
