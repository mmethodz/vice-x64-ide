const SESSION_VERSION = 1;
const DEFAULT_KEY = 'vice:web:session';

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
    return new Uint8Array();
}

function bytesToBase64(bytes) {
    if (typeof Buffer !== 'undefined') {
        return Buffer.from(bytes).toString('base64');
    }
    let binary = '';
    for (const byte of bytes) {
        binary += String.fromCharCode(byte);
    }
    return btoa(binary);
}

function base64ToBytes(text) {
    if (typeof Buffer !== 'undefined') {
        return new Uint8Array(Buffer.from(String(text || ''), 'base64'));
    }
    const binary = atob(String(text || ''));
    return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}

function memoryStorage() {
    const values = new Map();
    return {
        getItem: (key) => values.has(key) ? values.get(key) : null,
        setItem: (key, value) => values.set(String(key), String(value)),
        removeItem: (key) => values.delete(String(key))
    };
}

export class ViceWebSessionManager {
    constructor(options = {}) {
        if (!options.runtime) {
            throw new TypeError('session manager requires a runtime');
        }
        this.runtime = options.runtime;
        this.storage = options.storage || memoryStorage();
        this.key = options.key || DEFAULT_KEY;
        this.clock = options.clock || (() => Date.now());
        this.autosave = { enabled: false, intervalMs: 30000, lastSavedAt: null };
    }

    async saveState(name = 'autosave.vsf', options = {}) {
        const snapshot = await this.runtime.saveSnapshot(name);
        const state = this.runtime.readState();
        const record = Object.freeze({
            version: SESSION_VERSION,
            name: snapshot.name,
            savedAt: new Date(this.clock()).toISOString(),
            machine: state.machine,
            lifecycle: state.lifecycle,
            resources: state.resources,
            configuration: state.configuration,
            media: state.media,
            mediaAttachments: state.mediaAttachments,
            snapshot: {
                path: snapshot.path,
                bytesBase64: bytesToBase64(copyBytes(snapshot.bytes))
            }
        });
        if (options.persist !== false) {
            this.storage.setItem(this.key, JSON.stringify(record));
        }
        this.autosave = { ...this.autosave, lastSavedAt: record.savedAt };
        return record;
    }

    async restoreState(record = this.loadSavedState()) {
        if (!record) {
            return null;
        }
        if (record.configuration) {
            this.runtime.saveConfiguration(record.configuration);
        }
        if (record.resources) {
            for (const [name, value] of Object.entries(record.resources)) {
                await this.runtime.setResource(name, value);
            }
        }
        if (record.snapshot && record.snapshot.bytesBase64) {
            await this.runtime.loadSnapshot({ name: record.name || 'restored.vsf', bytes: base64ToBytes(record.snapshot.bytesBase64) });
        }
        return this.runtime.readState();
    }

    loadSavedState() {
        const raw = this.storage && typeof this.storage.getItem === 'function' ? this.storage.getItem(this.key) : null;
        return raw ? JSON.parse(raw) : null;
    }

    clearSavedState() {
        if (this.storage && typeof this.storage.removeItem === 'function') {
            this.storage.removeItem(this.key);
        }
    }

    configureAutosave(options = {}) {
        this.autosave = Object.freeze({
            enabled: options.enabled !== false,
            intervalMs: Number.isFinite(options.intervalMs) ? Math.max(1000, Math.trunc(options.intervalMs)) : this.autosave.intervalMs,
            lastSavedAt: this.autosave.lastSavedAt
        });
        return this.autosave;
    }

    async runAutosaveDue(now = this.clock()) {
        if (!this.autosave.enabled) {
            return null;
        }
        const last = this.autosave.lastSavedAt ? Date.parse(this.autosave.lastSavedAt) : 0;
        if (last && now - last < this.autosave.intervalMs) {
            return null;
        }
        return this.saveState('autosave.vsf');
    }

    async exportReproBundle(options = {}) {
        const snapshot = options.includeSnapshot === false ? null : await this.runtime.saveSnapshot(options.snapshotName || 'repro.vsf');
        const persistent = this.runtime.exportPersistentState();
        return Object.freeze({
            version: SESSION_VERSION,
            kind: 'vice-web-repro',
            createdAt: new Date(this.clock()).toISOString(),
            manifest: {
                machine: this.runtime.machine,
                resources: Object.fromEntries(this.runtime.resources),
                configuration: this.runtime.loadConfiguration(),
                media: persistent.media.map((item) => ({ ...item, embedded: options.embedMedia !== false })),
                snapshot: snapshot ? { name: snapshot.name, bytesBase64: bytesToBase64(snapshot.bytes) } : null
            }
        });
    }

    async importReproBundle(bundle) {
        if (!bundle || bundle.kind !== 'vice-web-repro') {
            throw new TypeError('expected a vice-web-repro bundle');
        }
        const manifest = bundle.manifest || {};
        if (manifest.configuration) {
            this.runtime.saveConfiguration(manifest.configuration);
        }
        for (const [name, value] of Object.entries(manifest.resources || {})) {
            await this.runtime.setResource(name, value);
        }
        for (const item of manifest.media || []) {
            if (item.bytesBase64) {
                await this.runtime.loadMedia({ kind: item.kind, unit: item.unit, name: item.name, bytes: base64ToBytes(item.bytesBase64) });
            }
        }
        if (manifest.snapshot && manifest.snapshot.bytesBase64) {
            await this.runtime.loadSnapshot({ name: manifest.snapshot.name || 'repro.vsf', bytes: base64ToBytes(manifest.snapshot.bytesBase64) });
        }
        return this.runtime.readState();
    }
}

export function createViceWebSessionManager(options = {}) {
    return new ViceWebSessionManager(options);
}
