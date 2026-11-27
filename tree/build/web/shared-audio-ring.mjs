export const AUDIO_RING_CONTROL = Object.freeze({
    readIndex: 0,
    writeIndex: 1,
    queuedSamples: 2,
    capacity: 3,
    channels: 4,
    sampleRate: 5,
    underruns: 6,
    droppedSamples: 7,
    totalWritten: 8,
    totalRead: 9,
    resets: 10
});

export const AUDIO_RING_CONTROL_LENGTH = 16;
const DEFAULT_SAMPLE_RATE = 48000;
const DEFAULT_CHANNELS = 2;
const DEFAULT_SECONDS = 1;

export function canUseSharedAudioRing() {
    return typeof SharedArrayBuffer === 'function' && typeof Atomics === 'object';
}

export function createSharedAudioRing(options = {}) {
    if (!canUseSharedAudioRing()) {
        return null;
    }
    const sampleRate = positiveInt(options.sampleRate, DEFAULT_SAMPLE_RATE);
    const channels = positiveInt(options.channels, DEFAULT_CHANNELS);
    const seconds = positiveNumber(options.seconds, DEFAULT_SECONDS);
    const requestedCapacity = positiveInt(options.capacitySamples, Math.round(sampleRate * channels * seconds));
    const capacitySamples = Math.max(128, requestedCapacity + 1);
    const controlBuffer = new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT * AUDIO_RING_CONTROL_LENGTH);
    const sampleBuffer = new SharedArrayBuffer(Float32Array.BYTES_PER_ELEMENT * capacitySamples);
    const control = new Int32Array(controlBuffer);
    Atomics.store(control, AUDIO_RING_CONTROL.capacity, capacitySamples);
    Atomics.store(control, AUDIO_RING_CONTROL.channels, channels);
    Atomics.store(control, AUDIO_RING_CONTROL.sampleRate, sampleRate);
    return Object.freeze({
        controlBuffer,
        sampleBuffer,
        capacitySamples
    });
}

export function isSharedAudioRing(ring) {
    return Boolean(typeof SharedArrayBuffer === 'function'
        && ring
        && ring.controlBuffer instanceof SharedArrayBuffer
        && ring.sampleBuffer instanceof SharedArrayBuffer);
}

export function resetSharedAudioRing(ring) {
    if (!isSharedAudioRing(ring)) {
        return sharedAudioRingStatus(ring);
    }
    const control = controlView(ring);
    Atomics.store(control, AUDIO_RING_CONTROL.readIndex, 0);
    Atomics.store(control, AUDIO_RING_CONTROL.writeIndex, 0);
    Atomics.store(control, AUDIO_RING_CONTROL.queuedSamples, 0);
    Atomics.store(control, AUDIO_RING_CONTROL.underruns, 0);
    Atomics.store(control, AUDIO_RING_CONTROL.droppedSamples, 0);
    Atomics.store(control, AUDIO_RING_CONTROL.totalWritten, 0);
    Atomics.store(control, AUDIO_RING_CONTROL.totalRead, 0);
    Atomics.add(control, AUDIO_RING_CONTROL.resets, 1);
    return sharedAudioRingStatus(ring);
}

export function writeSharedAudioSamples(ring, samples, options = {}) {
    if (!isSharedAudioRing(ring)) {
        return sharedAudioRingStatus(ring);
    }
    let data = samples instanceof Float32Array ? samples : new Float32Array(samples || 0);
    const control = controlView(ring);
    const sampleData = sampleView(ring);
    const capacity = Atomics.load(control, AUDIO_RING_CONTROL.capacity) || sampleData.length;
    const sampleRate = positiveInt(options.sampleRate, Atomics.load(control, AUDIO_RING_CONTROL.sampleRate) || DEFAULT_SAMPLE_RATE);
    const channels = positiveInt(options.channels, Atomics.load(control, AUDIO_RING_CONTROL.channels) || DEFAULT_CHANNELS);
    Atomics.store(control, AUDIO_RING_CONTROL.sampleRate, sampleRate);
    Atomics.store(control, AUDIO_RING_CONTROL.channels, channels);
    if (!data.length || capacity <= 1) {
        return sharedAudioRingStatus(ring);
    }
    if (data.length >= capacity) {
        const dropped = data.length - (capacity - 1);
        data = data.subarray(dropped);
        Atomics.add(control, AUDIO_RING_CONTROL.droppedSamples, dropped);
    }
    const readIndex = Atomics.load(control, AUDIO_RING_CONTROL.readIndex);
    let writeIndex = Atomics.load(control, AUDIO_RING_CONTROL.writeIndex);
    const queued = queuedFromIndexes(readIndex, writeIndex, capacity);
    const free = Math.max(0, capacity - queued - 1);
    if (data.length > free) {
        const accepted = free > 0 ? data.subarray(0, free) : new Float32Array();
        Atomics.add(control, AUDIO_RING_CONTROL.droppedSamples, data.length - accepted.length);
        data = accepted;
    }
    if (!data.length) {
        Atomics.store(control, AUDIO_RING_CONTROL.queuedSamples, queued);
        return sharedAudioRingStatus(ring);
    }
    let remaining = data.length;
    let offset = 0;
    while (remaining > 0) {
        const take = Math.min(remaining, capacity - writeIndex);
        sampleData.set(data.subarray(offset, offset + take), writeIndex);
        writeIndex = (writeIndex + take) % capacity;
        offset += take;
        remaining -= take;
    }
    Atomics.store(control, AUDIO_RING_CONTROL.writeIndex, writeIndex);
    Atomics.store(control, AUDIO_RING_CONTROL.queuedSamples, queued + data.length);
    Atomics.add(control, AUDIO_RING_CONTROL.totalWritten, data.length);
    return sharedAudioRingStatus(ring);
}

export function sharedAudioRingStatus(ring) {
    if (!isSharedAudioRing(ring)) {
        return Object.freeze({
            available: false,
            sampleRate: DEFAULT_SAMPLE_RATE,
            channels: DEFAULT_CHANNELS,
            queuedSamples: 0,
            bufferLimit: 0,
            underruns: 0,
            droppedSamples: 0,
            totalSamples: 0
        });
    }
    const control = controlView(ring);
    const capacity = Atomics.load(control, AUDIO_RING_CONTROL.capacity);
    const readIndex = Atomics.load(control, AUDIO_RING_CONTROL.readIndex);
    const writeIndex = Atomics.load(control, AUDIO_RING_CONTROL.writeIndex);
    const queuedSamples = queuedFromIndexes(readIndex, writeIndex, capacity);
    Atomics.store(control, AUDIO_RING_CONTROL.queuedSamples, queuedSamples);
    return Object.freeze({
        available: true,
        sampleRate: Atomics.load(control, AUDIO_RING_CONTROL.sampleRate),
        channels: Atomics.load(control, AUDIO_RING_CONTROL.channels),
        queuedSamples,
        bufferLimit: Math.max(0, capacity - 1),
        underruns: Atomics.load(control, AUDIO_RING_CONTROL.underruns),
        droppedSamples: Atomics.load(control, AUDIO_RING_CONTROL.droppedSamples),
        totalSamples: Atomics.load(control, AUDIO_RING_CONTROL.totalWritten),
        totalRead: Atomics.load(control, AUDIO_RING_CONTROL.totalRead),
        resets: Atomics.load(control, AUDIO_RING_CONTROL.resets)
    });
}

export function queuedFromIndexes(readIndex, writeIndex, capacity) {
    if (!Number.isFinite(capacity) || capacity <= 0) {
        return 0;
    }
    return writeIndex >= readIndex
        ? writeIndex - readIndex
        : capacity - readIndex + writeIndex;
}

function controlView(ring) {
    return new Int32Array(ring.controlBuffer);
}

function sampleView(ring) {
    return new Float32Array(ring.sampleBuffer);
}

function positiveInt(value, fallback) {
    const number = Number(value);
    return Number.isFinite(number) && number > 0 ? Math.trunc(number) : fallback;
}

function positiveNumber(value, fallback) {
    const number = Number(value);
    return Number.isFinite(number) && number > 0 ? number : fallback;
}
