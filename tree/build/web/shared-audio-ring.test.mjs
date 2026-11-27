import assert from 'node:assert/strict';
import {
    AUDIO_RING_CONTROL,
    createSharedAudioRing,
    sharedAudioRingStatus,
    writeSharedAudioSamples
} from './shared-audio-ring.mjs';

const ring = createSharedAudioRing({ sampleRate: 48000, channels: 1, capacitySamples: 8 });
assert.ok(ring);
assert.equal(sharedAudioRingStatus(ring).bufferLimit >= 8, true);

let status = writeSharedAudioSamples(ring, new Float32Array([0, 1, 2, 3]), { sampleRate: 44100, channels: 1 });
assert.equal(status.sampleRate, 44100);
assert.equal(status.queuedSamples, 4);
assert.equal(status.totalSamples, 4);

const control = new Int32Array(ring.controlBuffer);
const samples = new Float32Array(ring.sampleBuffer);
let readIndex = Atomics.load(control, AUDIO_RING_CONTROL.readIndex);
assert.deepEqual(Array.from(samples.subarray(readIndex, readIndex + 4)), [0, 1, 2, 3]);
Atomics.store(control, AUDIO_RING_CONTROL.readIndex, (readIndex + 2) % Atomics.load(control, AUDIO_RING_CONTROL.capacity));
status = sharedAudioRingStatus(ring);
assert.equal(status.queuedSamples, 2);

status = writeSharedAudioSamples(ring, new Float32Array(256).fill(1), { channels: 1 });
assert.equal(status.queuedSamples <= status.bufferLimit, true);
assert.equal(status.droppedSamples > 0, true);

console.log('shared audio ring tests passed');
