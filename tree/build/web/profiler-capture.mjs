// Bounded x64sc native transport. This is NOT the portable .w64p file format
// or a source-attribution model. No timers, per-instruction messages or guest
// memory reads: callers explicitly request status and one completed snapshot.
const DETAIL_BYTES = 8 * 1024 * 1024;
const SUMMARY_TRANSFER_BYTES = 3 * 1024 * 1024; // old 2 MiB + at most 1 MiB cartridge baseline
const NATIVE_BYTES = 16 * 1024 * 1024;
const MAX_RECORDS = Math.floor(DETAIL_BYTES / 48);
const STATES = ['idle', 'armed', 'capturing', 'complete', 'incomplete'];
const REASONS = [null, 'overflow', 'clock-discontinuity', 'accounting', 'cancelled',
    'allocation', 'dictionary-full', 'reset', 'model-change', 'cpu-jam'];
const unsupported = reason => Object.freeze({ supported: false, reason });
const u64 = (words, offset) => Object.freeze({ lo: words[offset], hi: words[offset + 1] });
const big = pair => BigInt(pair.hi) * 0x100000000n + BigInt(pair.lo);
const callable = (module, name) => module[`_${name}`] || module[name];

function uint(value, name, maximum = 0xffffffff) {
    if (!Number.isInteger(value) || value < 0 || value > maximum) {
        throw new RangeError(`profiler ${name} is outside its supported range`);
    }
    return value;
}

function range(heap, pointer, length, label, alignment = 8) {
    uint(pointer, `${label} pointer`);
    uint(length, `${label} length`);
    if ((pointer % alignment) || (length && !pointer) || pointer > heap.byteLength - length) {
        throw new RangeError(`profiler ${label} is outside aligned Wasm memory`);
    }
    return { pointer, length };
}

function inspect(module) {
    const info = callable(module, 'vice_web_profiler_info');
    const control = callable(module, 'vice_web_profiler_control');
    if (typeof info !== 'function' || typeof control !== 'function') {
        return { status: unsupported('This runtime has no bounded profiler bridge.') };
    }
    const pointer = info.call(module);
    // Reacquire after the native call: Wasm growth detaches old heap views.
    const heap = module.HEAPU8;
    if (!(heap instanceof Uint8Array)) throw new TypeError('profiler Wasm heap is unavailable');
    range(heap, pointer, 160, 'header', 4);
    const view = new DataView(heap.buffer, heap.byteOffset + pointer, 160);
    const w = Array.from({ length: 40 }, (_, i) => view.getUint32(i * 4, true));
    const cartridgeEvidence = w[1] === 3 && w[3] === 0xff && w[35] === 3;
    const ramEvidence = cartridgeEvidence || (w[1] === 2 && w[3] === 0x7f && w[35] === 2);
    if (w[0] !== 0x31525057 || !(ramEvidence || (w[1] === 1 && w[3] === 0x3f && w[35] === 1)) || w[2] !== 1 ||
        w[12] !== 48 || w[15] !== 48 || w[18] !== 32 || w[21] !== 32 || w[39] > 1) {
        return { status: unsupported('This runtime has an unsupported profiler ABI or core.') };
    }
    const headerBytes = cartridgeEvidence ? 184 : ramEvidence ? 176 : 160;
    if (ramEvidence) {
        range(heap, pointer, headerBytes, 'header', 4);
        const extra = new DataView(heap.buffer, heap.byteOffset + pointer + 160, headerBytes - 160);
        for (let i = 0; i < extra.byteLength / 4; i++) w.push(extra.getUint32(i * 4, true));
    }
    if (!w[6] || w[4] > 4 || w[5] >= REASONS.length || w[33] > 1 || w[22] > NATIVE_BYTES) {
        throw new RangeError('invalid profiler state header');
    }
    const status = Object.freeze({
        supported: true, abi: w[1], core: 'x64sc', state: STATES[w[4]], reason: REASONS[w[5]],
        epoch: w[6], captureId: w[7], captureEpoch: w[34], mode: w[36] === 2 ? 'detail' : 'aggregate',
        frames: w[8], lines: w[9], cyclesPerLine: w[10], recordCount: w[11], pcCount: w[14],
        nativeOwnedBytes: w[22], recordCapacity: w[23], started: Boolean(w[33]),
        start: u64(w, 24), limit: u64(w, 26), committedUntil: u64(w, 28), clock: u64(w, 30),
        mapping: cartridgeEvidence ? 'observed-space-bank-generation' : ramEvidence ? 'observed-space-generation' : 'raw-pla-unattributed',
        armClock: ramEvidence ? u64(w, 42) : null,
        currentLines: w[37], currentCyclesPerLine: w[38], colorLatency: w[39]
    });
    if (!w[4]) return { status, control };
    if (!w[7] || !w[34] || w[34] > w[6] || w[8] < 1 || w[8] > 16 ||
        w[9] < 1 || w[9] > 512 || w[10] < 1 || w[10] > 128 ||
        w[36] < 1 || w[36] > 2 || w[11] > w[23] || w[23] > MAX_RECORDS || w[14] > 16384 ||
        w[20] !== w[8] * w[9] || (w[36] === 1 && (w[11] || w[23] || w[13])) ||
        (w[4] === 4 ? !w[5] : w[5] !== 0) ||
        big(status.limit) - big(status.start) !== BigInt(w[8] * w[9] * w[10]) ||
        big(status.committedUntil) < big(status.start) || big(status.committedUntil) > big(status.limit) ||
        (w[4] === 3 && big(status.committedUntil) !== big(status.limit))) {
        throw new RangeError('invalid profiler capture bounds');
    }
    const tables = {
        records: range(heap, w[13], w[11] * 48, 'records'),
        pcs: range(heap, w[16], w[14] * 48, 'PC observations'),
        frames: range(heap, w[17], w[8] * 32, 'frames'),
        lines: range(heap, w[19], w[20] * 32, 'lines')
    };
    if (ramEvidence) {
        if (w[41] !== 65536 || (status.started && big(status.armClock) > big(status.start))) {
            throw new RangeError('invalid profiler arm-time RAM evidence');
        }
        tables.baseline = range(heap, w[40], 65536, 'RAM baseline', 1);
    }
    if (cartridgeEvidence) {
        if (![0, 16384, 1048576].includes(w[45])) throw new RangeError('invalid profiler cartridge baseline');
        tables.cartridge = range(heap, w[44], w[45], 'cartridge baseline', 1);
    }
    const regions = [...Object.values(tables), { pointer, length: headerBytes }]
        .filter(item => item.length).sort((a, b) => a.pointer - b.pointer);
    for (let i = 1; i < regions.length; i++) {
        if (regions[i - 1].pointer + regions[i - 1].length > regions[i].pointer) {
            throw new RangeError('overlapping profiler native tables');
        }
    }
    const summaryBytes = tables.pcs.length + tables.frames.length + tables.lines.length + (tables.baseline?.length || 0) + (tables.cartridge?.length || 0);
    if (summaryBytes > SUMMARY_TRANSFER_BYTES || summaryBytes + w[23] * 48 > w[22]) {
        throw new RangeError('profiler ownership budget exceeded');
    }
    return { status, control, heap, tables, summaryBytes };
}

export class ViceWebProfilerCapture {
    constructor(module) {
        this.module = module;
        this.cachedStatus = null;
        this.lease = null;
        this.nextLease = 0;
    }

    inspect() {
        const result = inspect(this.module);
        this.cachedStatus = result.status;
        return result;
    }

    readStatus() { return this.inspect().status; }

    requireToken(token, capture = true) {
        const result = this.inspect();
        if (!result.status.supported) throw new Error(result.status.reason);
        if (uint(token?.epoch, 'epoch') !== result.status.epoch ||
            (capture && uint(token?.captureId, 'capture id') !== result.status.captureId)) {
            throw new Error('stale profiler command');
        }
        return result;
    }

    command(result, command, frames = 0, capacity = 0) {
        const code = result.control.call(this.module, command, frames, capacity, result.status.epoch);
        if (code !== 1) throw new Error(`native profiler command rejected (${code})`);
        return this.readStatus();
    }

    start(options) {
        if (this.lease) throw new Error('release the previous profiler snapshot before capturing again');
        const result = this.requireToken(options, false);
        if (result.status.state !== 'idle') throw new Error('clear the previous profiler capture first');
        if (!['aggregate', 'detail'].includes(options?.mode)) throw new RangeError('invalid profiler mode');
        const frames = uint(options.frames, 'frame count', 16);
        const capacity = uint(options.recordCapacity ?? 0, 'record capacity', MAX_RECORDS);
        if (!frames) throw new RangeError('profiler frame count must be positive');
        return this.command(result, options.mode === 'detail' ? 2 : 1, frames, capacity);
    }

    stop(token) { return this.command(this.requireToken(token), 0); }
    clear(token) { return this.command(this.requireToken(token), 3); }

    invalidate() {
        const result = this.inspect();
        if (result.status.supported) return this.command(result, 4);
        return result.status;
    }

    snapshot(token) {
        if (this.lease) throw new Error('a profiler snapshot transfer is already outstanding');
        const { status, heap, tables, summaryBytes } = this.requireToken(token);
        if (status.captureEpoch !== status.epoch) throw new Error('profiler capture belongs to an obsolete runtime epoch');
        if (!['complete', 'incomplete'].includes(status.state)) throw new Error('stop or finish the profiler capture before taking a snapshot');
        if (this.nextLease >= Number.MAX_SAFE_INTEGER) throw new Error('profiler snapshot lease exhausted');
        // Validate every native range and count BEFORE any payload allocation.
        // No references to Wasm memory escape; growth cannot corrupt a snapshot.
        const records = heap.slice(tables.records.pointer, tables.records.pointer + tables.records.length).buffer;
        const summary = new ArrayBuffer(summaryBytes);
        const output = new Uint8Array(summary);
        const layout = {};
        let offset = 0;
        for (const name of ['pcs', 'frames', 'lines', ...(tables.baseline ? ['baseline'] : []), ...(tables.cartridge ? ['cartridge'] : [])]) {
            const table = tables[name];
            output.set(heap.subarray(table.pointer, table.pointer + table.length), offset);
            layout[name] = Object.freeze({ offset, byteLength: table.length, stride: name === 'pcs' ? 48 : ['baseline', 'cartridge'].includes(name) ? 1 : 32 });
            offset += table.length;
        }
        const lease = Object.freeze({ epoch: status.epoch, captureId: status.captureId, leaseId: ++this.nextLease });
        this.lease = lease; // Token only. Buffers belong to the sole consumer.
        return Object.freeze({ format: 'WPR1', status, lease, records, summary, layout: Object.freeze(layout) });
    }

    release(token) {
        if (!this.lease || ['epoch', 'captureId', 'leaseId'].some(key => token?.[key] !== this.lease[key])) {
            throw new Error('stale profiler snapshot release');
        }
        this.lease = null;
        return true;
    }
}

export function profilerSnapshotTransferList(snapshot) {
    if (snapshot?.format !== 'WPR1' || !(snapshot.records instanceof ArrayBuffer) ||
        !(snapshot.summary instanceof ArrayBuffer) || snapshot.records === snapshot.summary ||
        snapshot.records.byteLength > DETAIL_BYTES || snapshot.summary.byteLength > SUMMARY_TRANSFER_BYTES) {
        throw new TypeError('invalid profiler snapshot transfer');
    }
    return [snapshot.records, snapshot.summary];
}
