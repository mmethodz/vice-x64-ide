const DEFAULT_ROOTS = Object.freeze({
    resource: '/vice/resources',
    user: '/vice/user',
    cache: '/vice/cache',
    state: '/vice/state'
});

const LEVELS = Object.freeze(['debug', 'info', 'warning', 'error']);

function normalizePath(path) {
    if (typeof path !== 'string' || path.length === 0) {
        return '/';
    }

    const absolute = path.startsWith('/');
    const parts = [];

    for (const part of path.replace(/\\/g, '/').split('/')) {
        if (part === '' || part === '.') {
            continue;
        }
        if (part === '..') {
            parts.pop();
            continue;
        }
        parts.push(part);
    }

    return `${absolute ? '/' : ''}${parts.join('/')}` || (absolute ? '/' : '.');
}

function joinPath(base, path) {
    if (typeof path !== 'string' || path.length === 0) {
        return normalizePath(base || '/');
    }
    if (path.startsWith('/')) {
        return normalizePath(path);
    }
    return normalizePath(`${base || '/'}/${path}`);
}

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
    throw new TypeError('file contents must be bytes or a string');
}

export class ViceWebPlatform {
    constructor(options = {}) {
        this.roots = { ...DEFAULT_ROOTS, ...(options.roots || {}) };
        this.clock = options.clock || (() => Math.trunc(performance.now()));
        this.sleep = options.sleep || ((milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds)));
        this.logger = options.logger || null;
        this.resources = new Map();
        this.files = new Map();
        this.diagnostics = [];
        this.lifecycle = 'created';
    }

    install(module = {}) {
        this.lifecycle = 'installed';
        module.viceWebPlatform = this.exports();
        this.emitDiagnostic('info', 'platform', 'installed');
        return module.viceWebPlatform;
    }

    shutdown() {
        this.lifecycle = 'shutdown';
        this.emitDiagnostic('info', 'platform', 'shutdown');
    }

    exports() {
        return Object.freeze({
            nowMs: () => this.nowMs(),
            sleepMs: (milliseconds) => this.sleepMs(milliseconds),
            resolvePath: (base, path) => this.resolvePath(base, path),
            readResource: (path) => this.readResource(path),
            writeFile: (path, bytes) => this.writeFile(path, bytes),
            readFile: (path) => this.readFile(path),
            emitDiagnostic: (level, channel, message, detail) => this.emitDiagnostic(level, channel, message, detail),
            lifecycleState: () => this.lifecycle
        });
    }

    nowMs() {
        const value = Number(this.clock());
        if (!Number.isFinite(value) || value < 0) {
            throw new RangeError('clock must return a non-negative finite millisecond value');
        }
        return Math.trunc(value);
    }

    async sleepMs(milliseconds) {
        if (!Number.isFinite(milliseconds) || milliseconds < 0) {
            throw new RangeError('sleep duration must be a non-negative finite value');
        }
        return this.sleep(Math.trunc(milliseconds));
    }

    resolvePath(base, path) {
        return joinPath(base, path);
    }

    mountResource(path, bytes) {
        this.resources.set(joinPath(this.roots.resource, path), copyBytes(bytes));
    }

    readResource(path) {
        const key = path.startsWith('/') ? normalizePath(path) : joinPath(this.roots.resource, path);
        const bytes = this.resources.get(key);
        if (!bytes) {
            this.emitDiagnostic('error', 'resources', `missing resource: ${key}`);
            return null;
        }
        return new Uint8Array(bytes);
    }

    writeFile(path, bytes) {
        const key = path.startsWith('/') ? normalizePath(path) : joinPath(this.roots.user, path);
        this.files.set(key, copyBytes(bytes));
        this.emitDiagnostic('debug', 'filesystem', `write ${key}`);
        return key;
    }

    readFile(path) {
        const key = path.startsWith('/') ? normalizePath(path) : joinPath(this.roots.user, path);
        const bytes = this.files.get(key);
        if (!bytes) {
            this.emitDiagnostic('error', 'filesystem', `missing file: ${key}`);
            return null;
        }
        return new Uint8Array(bytes);
    }

    emitDiagnostic(level, channel, message, detail = undefined) {
        const normalizedLevel = LEVELS.includes(level) ? level : 'info';
        const event = Object.freeze({
            atMs: this.nowMs(),
            level: normalizedLevel,
            channel: String(channel || 'platform'),
            message: String(message || ''),
            detail
        });
        this.diagnostics.push(event);
        if (this.logger) {
            this.logger(event);
        }
        return event;
    }
}

export function createViceWebPlatform(options) {
    return new ViceWebPlatform(options);
}

export const viceWebPlatformDefaults = DEFAULT_ROOTS;
export const viceWebDiagnosticLevels = LEVELS;
export { normalizePath, joinPath };
