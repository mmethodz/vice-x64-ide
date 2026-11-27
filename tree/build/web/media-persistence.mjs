const DISK_EXTENSIONS = new Set(['d64', 'd71', 'd80', 'd81', 'd82', 'g64', 'd1m', 'd2m', 'd4m']);
const TAPE_EXTENSIONS = new Set(['tap', 't64']);
const CARTRIDGE_EXTENSIONS = new Set(['crt', 'bin', 'rom']);
const PROGRAM_EXTENSIONS = new Set(['prg', 'p00', 's00', 'u00']);
const PSID_EXTENSIONS = new Set(['sid', 'mus', 'str']);
const SNAPSHOT_EXTENSIONS = new Set(['vsf']);
const SCREENSHOT_EXTENSIONS = new Set(['png', 'jpg', 'jpeg', 'webp']);
const REU_EXTENSIONS = new Set(['reu']);

const DEFAULT_PREFIX = 'vice:web:';

function copyBytes(value) {
    if (value instanceof Uint8Array) {
        return new Uint8Array(value);
    }
    if (ArrayBuffer.isView(value)) {
        return new Uint8Array(value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength));
    }
    if (value instanceof ArrayBuffer) {
        return new Uint8Array(value.slice(0));
    }
    if (typeof value === 'string') {
        return new TextEncoder().encode(value);
    }
    throw new TypeError('expected bytes, ArrayBuffer, ArrayBufferView, or string');
}

function extensionFor(name) {
    const text = String(name || '').trim().toLowerCase();
    const index = text.lastIndexOf('.');
    return index >= 0 ? text.slice(index + 1) : '';
}

function sanitizeName(name, fallback = 'media.bin') {
    const text = String(name || fallback).trim() || fallback;
    return text.replace(/[\\/:*?"<>|\x00-\x1f]/g, '_');
}

function inferMediaKind(name, requestedKind) {
    if (requestedKind) {
        return String(requestedKind);
    }
    const ext = extensionFor(name);
    if (DISK_EXTENSIONS.has(ext)) {
        return 'disk';
    }
    if (TAPE_EXTENSIONS.has(ext)) {
        return 'tape';
    }
    if (CARTRIDGE_EXTENSIONS.has(ext)) {
        return 'cartridge';
    }
    if (PROGRAM_EXTENSIONS.has(ext)) {
        return 'program';
    }
    if (PSID_EXTENSIONS.has(ext)) {
        return 'psid';
    }
    if (SNAPSHOT_EXTENSIONS.has(ext)) {
        return 'snapshot';
    }
    if (SCREENSHOT_EXTENSIONS.has(ext)) {
        return 'screenshot';
    }
    if (REU_EXTENSIONS.has(ext)) {
        return 'reu';
    }
    return 'file';
}

function defaultUnitFor(kind, unit) {
    if (Number.isFinite(unit)) {
        return Math.trunc(unit);
    }
    if (kind === 'disk') {
        return 8;
    }
    if (kind === 'tape') {
        return 1;
    }
    return 0;
}

function bytesToBase64(bytes) {
    const chunkSize = 0x8000;
    let binary = '';
    for (let index = 0; index < bytes.length; index += chunkSize) {
        binary += String.fromCharCode(...bytes.subarray(index, index + chunkSize));
    }
    if (typeof btoa === 'function') {
        return btoa(binary);
    }
    if (typeof Buffer !== 'undefined') {
        return Buffer.from(bytes).toString('base64');
    }
    throw new Error('base64 encoder is unavailable');
}

function base64ToBytes(text) {
    if (typeof atob === 'function') {
        const binary = atob(text);
        const bytes = new Uint8Array(binary.length);
        for (let index = 0; index < binary.length; index += 1) {
            bytes[index] = binary.charCodeAt(index);
        }
        return bytes;
    }
    if (typeof Buffer !== 'undefined') {
        return new Uint8Array(Buffer.from(text, 'base64'));
    }
    throw new Error('base64 decoder is unavailable');
}

function createMemoryStorage() {
    const values = new Map();
    return {
        getItem: (key) => values.has(key) ? values.get(key) : null,
        setItem: (key, value) => values.set(String(key), String(value)),
        removeItem: (key) => values.delete(String(key)),
        key: (index) => Array.from(values.keys())[index] || null,
        get length() { return values.size; }
    };
}

function defaultStorage() {
    if (typeof process !== 'undefined' && process.versions && process.versions.node) {
        return createMemoryStorage();
    }
    try {
        return typeof localStorage !== 'undefined' ? localStorage : createMemoryStorage();
    } catch {
        return createMemoryStorage();
    }
}

function recordSummary(entry) {
    const { bytes, ...summary } = entry;
    return Object.freeze({ ...summary });
}

function nowIso(clock) {
    const value = clock ? clock() : Date.now();
    return new Date(Number.isFinite(value) ? value : Date.now()).toISOString();
}

function storageNameFor(name, importedAt, sequence) {
    const stamp = String(importedAt || '').replace(/[^0-9A-Za-z]/g, '').slice(0, 20) || 'media';
    const suffix = String(sequence || 0).padStart(4, '0');
    return `${stamp}-${suffix}-${name}`;
}

function directoryForKind(kind) {
    return kind === 'snapshot' ? 'snapshots' : kind === 'screenshot' ? 'screenshots' : 'media';
}

export class ViceWebMediaManager {
    constructor(options = {}) {
        this.platform = options.platform || null;
        this.storage = options.storage || defaultStorage();
        this.prefix = String(options.prefix || DEFAULT_PREFIX);
        this.persist = options.persist !== false;
        this.clock = options.clock || (() => Date.now());
        this.media = new Map();
        this.configuration = {};
        this.importSequence = 0;
        this.restorePersistentState();
    }

    async importFile(file, options = {}) {
        if (!file || typeof file !== 'object') {
            throw new TypeError('file must be an object');
        }
        const name = file.name || options.name || 'media.bin';
        const bytes = typeof file.arrayBuffer === 'function'
            ? new Uint8Array(await file.arrayBuffer())
            : copyBytes(file.bytes || file.data || file.content || new Uint8Array());
        return this.importMedia({ ...options, name, bytes, lastModified: file.lastModified });
    }

    async importFiles(files, options = {}) {
        const values = Array.from(files || []);
        const records = [];
        for (const file of values) {
            records.push(await this.importFile(file, options));
        }
        return records;
    }

    importMedia(media = {}) {
        const name = sanitizeName(media.name, 'media.bin');
        const kind = inferMediaKind(name, media.kind);
        const unit = defaultUnitFor(kind, media.unit);
        const bytes = copyBytes(media.bytes || new Uint8Array());
        const importedAt = nowIso(this.clock);
        const storageName = storageNameFor(name, importedAt, ++this.importSequence);
        const key = `${kind}:${unit}:${storageName}`;
        const directory = directoryForKind(kind);
        const path = this.platform && typeof this.platform.writeFile === 'function'
            ? this.platform.writeFile(`${directory}/${storageName}`, bytes)
            : `/vice/user/${directory}/${storageName}`;
        const entry = Object.freeze({
            key,
            kind,
            unit,
            name,
            storageName,
            path,
            byteLength: bytes.byteLength,
            lastModified: Number.isFinite(media.lastModified) ? Math.trunc(media.lastModified) : null,
            importedAt,
            bytes
        });
        this.media.set(key, entry);
        this.savePersistentState();
        return recordSummary(entry);
    }

    listMedia(kind) {
        const filter = kind === undefined ? null : String(kind);
        return Array.from(this.media.values())
            .filter((entry) => !filter || entry.kind === filter)
            .map(recordSummary);
    }

    readMedia(key) {
        const entry = this.media.get(String(key));
        return entry ? new Uint8Array(entry.bytes) : null;
    }

    removeMedia(key) {
        const removed = this.media.delete(String(key));
        if (removed) {
            this.savePersistentState();
        }
        return removed;
    }

    saveConfiguration(configuration = {}) {
        this.configuration = { ...this.configuration, ...configuration };
        this.savePersistentState();
        return Object.freeze({ ...this.configuration });
    }

    loadConfiguration() {
        return Object.freeze({ ...this.configuration });
    }

    exportPersistentState() {
        return Object.freeze({
            version: 1,
            exportedAt: nowIso(this.clock),
            configuration: { ...this.configuration },
            media: Array.from(this.media.values(), (entry) => ({
                ...recordSummary(entry),
                bytesBase64: bytesToBase64(entry.bytes)
            }))
        });
    }

    importPersistentState(state = {}) {
        if (!state || typeof state !== 'object') {
            throw new TypeError('persistent state must be an object');
        }
        this.configuration = { ...(state.configuration || {}) };
        this.media.clear();
        this.importSequence = 0;
        for (const item of state.media || []) {
            const bytes = item.bytes ? copyBytes(item.bytes) : base64ToBytes(String(item.bytesBase64 || ''));
            const name = sanitizeName(item.name, 'media.bin');
            const kind = inferMediaKind(name, item.kind);
            const unit = defaultUnitFor(kind, item.unit);
            const importedAt = item.importedAt || nowIso(this.clock);
            const sequence = ++this.importSequence;
            const storageName = item.storageName || storageNameFor(name, importedAt, sequence);
            const key = item.key || `${kind}:${unit}:${storageName}`;
            const directory = directoryForKind(kind);
            const path = this.platform && typeof this.platform.writeFile === 'function'
                ? this.platform.writeFile(`${directory}/${storageName}`, bytes)
                : item.path || `/vice/user/${directory}/${storageName}`;
            const entry = Object.freeze({
                ...item,
                key,
                kind,
                unit,
                name,
                storageName,
                path,
                byteLength: bytes.byteLength,
                importedAt,
                bytes
            });
            this.media.set(key, entry);
        }
        this.savePersistentState();
        return this.exportPersistentState();
    }

    restorePersistentState() {
        if (!this.persist || !this.storage || typeof this.storage.getItem !== 'function') {
            return null;
        }
        const raw = this.storage.getItem(`${this.prefix}state`);
        if (!raw) {
            return null;
        }
        try {
            const state = JSON.parse(raw);
            this.configuration = { ...(state.configuration || {}) };
            this.media.clear();
            this.importSequence = 0;
            for (const item of state.media || []) {
                const bytes = base64ToBytes(String(item.bytesBase64 || ''));
                const entry = Object.freeze({ ...item, bytes });
                this.media.set(entry.key, entry);
                this.importSequence += 1;
                if (this.platform && typeof this.platform.writeFile === 'function') {
                    const restorePath = entry.storageName
                        ? `${directoryForKind(entry.kind)}/${entry.storageName}`
                        : entry.path || `media/${entry.name}`;
                    this.platform.writeFile(restorePath, bytes);
                }
            }
            return this.exportPersistentState();
        } catch (error) {
            if (this.platform && typeof this.platform.emitDiagnostic === 'function') {
                this.platform.emitDiagnostic('error', 'persistence', 'failed to restore media state', { message: error.message });
            }
            return null;
        }
    }

    savePersistentState() {
        if (!this.persist || !this.storage || typeof this.storage.setItem !== 'function') {
            return null;
        }
        const state = this.exportPersistentState();
        this.storage.setItem(`${this.prefix}state`, JSON.stringify(state));
        return state;
    }

    clearPersistentState() {
        this.media.clear();
        this.configuration = {};
        this.importSequence = 0;
        if (this.storage && typeof this.storage.removeItem === 'function') {
            this.storage.removeItem(`${this.prefix}state`);
        }
    }
}

export function createViceWebMediaManager(options) {
    return new ViceWebMediaManager(options);
}

export const viceWebMediaExtensions = Object.freeze({
    disk: Array.from(DISK_EXTENSIONS),
    tape: Array.from(TAPE_EXTENSIONS),
    cartridge: Array.from(CARTRIDGE_EXTENSIONS),
    program: Array.from(PROGRAM_EXTENSIONS),
    psid: Array.from(PSID_EXTENSIONS),
    snapshot: Array.from(SNAPSHOT_EXTENSIONS),
    screenshot: Array.from(SCREENSHOT_EXTENSIONS),
    reu: Array.from(REU_EXTENSIONS)
});

export { createMemoryStorage, inferMediaKind };
