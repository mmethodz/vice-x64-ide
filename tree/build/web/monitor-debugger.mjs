function toHex(value, width = 4) {
    const number = Number(value) >>> 0;
    return `0x${number.toString(16).padStart(width, '0')}`;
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
    if (Array.isArray(value)) {
        return new Uint8Array(value);
    }
    return new Uint8Array();
}

export class ViceWebMonitorDebugger {
    constructor(options = {}) {
        if (!options.runtime) {
            throw new TypeError('monitor debugger requires a runtime');
        }
        this.runtime = options.runtime;
        this.clock = options.clock || (() => Date.now());
        this.breakpoints = new Map();
        this.commands = [];
        this.logs = [];
        this.telemetry = [];
        this.buildMetadata = null;
    }

    setBuildMetadata(metadata = {}) {
        this.buildMetadata = Object.freeze({ ...metadata });
        this.log('monitor', `build metadata ${metadata.artifactId || 'current'} bound`);
        return this.buildMetadata;
    }

    addBreakpoint(address, options = {}) {
        if (options.condition != null && options.condition !== '') {
            throw new Error('Conditional breakpoints require the structured native owner API');
        }
        const entry = Object.freeze({
            address: normalizeAddress(address),
            enabled: options.enabled !== false,
            condition: null,
            hitCount: 0,
            createdAt: new Date(this.clock()).toISOString()
        });
        this.breakpoints.set(entry.address, entry);
        callModule(this.runtime.module, ['_vice_web_monitor_breakpoint_set', 'vice_web_monitor_breakpoint_set'], [entry.address, entry.enabled ? 1 : 0]);
        this.log('monitor', `breakpoint ${toHex(entry.address)} set`);
        return entry;
    }

    removeBreakpoint(address) {
        const key = normalizeAddress(address);
        const removed = this.breakpoints.delete(key);
        callModule(this.runtime.module, ['_vice_web_monitor_breakpoint_clear', 'vice_web_monitor_breakpoint_clear'], [key]);
        if (removed) {
            this.log('monitor', `breakpoint ${toHex(key)} removed`);
        }
        return removed;
    }

    listBreakpoints() {
        return Array.from(this.breakpoints.values());
    }

    async step(cycles = 1) {
        const before = this.snapshotTelemetry('before-step');
        const state = await this.runtime.step(cycles);
        const after = this.snapshotTelemetry('after-step');
        return Object.freeze({ before, after, state });
    }

    readRegisters() {
        const objectResult = callModule(this.runtime.module, ['vice_web_monitor_registers'], []);
        if (objectResult && typeof objectResult === 'object') {
            return Object.freeze({ ...objectResult });
        }
        const readNative = (id) => callModule(this.runtime.module, ['_vice_web_monitor_register_get', 'vice_web_monitor_register_get'], [id]);
        const values = Array.from({ length: 6 }, (_, id) => readNative(id));
        if (values.some((value) => !Number.isInteger(value))) {
            throw new Error('Debugger registers are unavailable in this runtime');
        }
        return Object.freeze({
            pc: Number(values[0]) & 0xffff,
            a: Number(values[1]) & 0xff,
            x: Number(values[2]) & 0xff,
            y: Number(values[3]) & 0xff,
            sp: Number(values[4]) & 0xff,
            flags: Number(values[5]) & 0xff
        });
    }

    inspectMemory(address, length = 16) {
        const start = normalizeAddress(address);
        const size = Math.max(0, Math.trunc(length));
        if (!Number.isSafeInteger(size) || size > 4096) {
            throw new RangeError('Debugger inspection is limited to 4096 bytes per paused read');
        }
        const result = callModule(this.runtime.module, ['vice_web_monitor_memory'], [start, size]);
        if (result) {
            const bytes = copyBytes(result);
            return Object.freeze({ address: start, length: bytes.byteLength, bytes });
        }
        const pointer = callModule(this.runtime.module, ['_vice_web_monitor_memory_read', 'vice_web_monitor_memory_read'], [start, size]);
        const heap = this.runtime.module && this.runtime.module.HEAPU8;
        if (Number.isInteger(pointer) && pointer > 0 && heap instanceof Uint8Array && pointer + size <= heap.byteLength) {
            const bytes = new Uint8Array(heap.slice(pointer, pointer + size));
            return Object.freeze({ address: start, length: bytes.byteLength, bytes });
        }
        throw new Error('Side-effect-free debugger memory inspection is unavailable in this runtime');
    }

    writeMemory(address, bytes) {
        const start = normalizeAddress(address);
        const data = copyBytes(bytes);
        const module = this.runtime.module;
        let pointer = 0;
        if (module && typeof module._malloc === 'function' && typeof module._free === 'function' && module.HEAPU8 instanceof Uint8Array) {
            pointer = module._malloc(data.byteLength);
            module.HEAPU8.set(data, pointer);
            try {
                callModule(module, ['_vice_web_monitor_memory_write', 'vice_web_monitor_memory_write'], [start, pointer, data.byteLength]);
            } finally {
                module._free(pointer);
            }
        } else {
            callModule(module, ['vice_web_monitor_memory_write'], [start, data]);
        }
        return Object.freeze({ address: start, length: data.byteLength });
    }

    disassemble(address, count = 8) {
        const start = normalizeAddress(address);
        const lines = callModule(this.runtime.module, ['vice_web_monitor_disassemble', '_vice_web_monitor_disassemble'], [start, count]);
        if (Array.isArray(lines)) {
            return lines.slice();
        }
        if (typeof lines === 'string') {
            return lines.split(/\r?\n/u).filter(Boolean);
        }
        return Array.from({ length: Math.max(0, Math.trunc(count)) }, (_, index) => `${toHex(start + index)}  --`);
    }

    executeCommand(command) {
        const text = String(command || '').trim();
        if (!text) {
            throw new TypeError('monitor command must be non-empty');
        }
        this.commands.push(Object.freeze({ command: text, at: new Date(this.clock()).toISOString() }));
        const [verb, first, second] = text.split(/\s+/);
        if (verb === 'break' || verb === 'b') {
            return this.addBreakpoint(first);
        }
        if (verb === 'delete' || verb === 'del') {
            return this.removeBreakpoint(first);
        }
        if (verb === 'regs') {
            return this.readRegisters();
        }
        if (verb === 'mem') {
            return this.inspectMemory(first, Number(second || 16));
        }
        if (verb === 'dis') {
            return this.disassemble(first, Number(second || 8));
        }
        const result = callModule(this.runtime.module, ['vice_web_monitor_command'], [text]);
        this.log('monitor', result === undefined ? text : String(result));
        return result === undefined ? null : result;
    }

    createDiagnosticBundle() {
        return Object.freeze({
            version: 1,
            createdAt: new Date(this.clock()).toISOString(),
            state: this.runtime.readState(),
            breakpoints: this.listBreakpoints(),
            commands: this.commands.slice(),
            logs: this.logs.slice(),
            telemetry: this.telemetry.slice(),
            buildMetadata: this.buildMetadata
        });
    }

    snapshotTelemetry(label = 'sample') {
        const sample = Object.freeze({
            label,
            at: new Date(this.clock()).toISOString(),
            lifecycle: this.runtime.state,
            frame: this.runtime.captureFrameStatus(),
            audio: this.runtime.captureAudioStatus(),
            errors: this.runtime.errors.length
        });
        this.telemetry.push(sample);
        return sample;
    }

    log(channel, message) {
        const event = Object.freeze({ channel: String(channel), message: String(message), at: new Date(this.clock()).toISOString() });
        this.logs.push(event);
        return event;
    }
}

function normalizeAddress(address) {
    const text = String(address).trim().replace(/^\$/u, '0x');
    const value = Number(text);
    if (!Number.isFinite(value) || value < 0) {
        throw new RangeError('address must be a non-negative number');
    }
    return Math.trunc(value);
}

function callModule(module, names, args = []) {
    for (const name of names) {
        const fn = module && module[name];
        if (typeof fn === 'function') {
            return fn.apply(module, args);
        }
    }
    return undefined;
}

export function createViceWebMonitorDebugger(options = {}) {
    return new ViceWebMonitorDebugger(options);
}
