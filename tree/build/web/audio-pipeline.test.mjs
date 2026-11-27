import assert from 'node:assert/strict';
import { createViceWebAudioPipeline } from './audio-pipeline.mjs';

const calls = [];
const audio = createViceWebAudioPipeline({
    sampleRate: 44100,
    channels: 2,
    bufferLimit: 6,
    context: { resume: () => calls.push('resume'), suspend: () => calls.push('suspend') }
});

assert.equal((await audio.unlock()).active, true);
assert.deepEqual(calls[0], 'resume');
assert.equal(audio.enqueue([0, 0.25, -0.25, 0.5]).queuedSamples, 4);
assert.equal(audio.enqueue([1, 1, 1, 1]).queuedSamples, 6);
assert.equal(audio.status().overruns, 1);
assert.equal(audio.status().droppedSamples, 2);
assert.deepEqual(Array.from(audio.consume(2)), [-0.25, 0.5]);
assert.equal(audio.consume(8).length, 8);
assert.equal(audio.status().underruns, 1);
assert.equal(audio.setMuted(true).active, false);
assert.equal(audio.setVolume(0.4).volume, 0.4);
assert.equal(audio.pause().active, false);
assert.equal(calls.includes('suspend'), true);
assert.equal(audio.reset().queuedSamples, 0);
assert.equal(audio.status().overruns, 0);

const workletMessages = [];
let workletDisconnected = false;
let workletPortClosed = false;
const fakePort = {
    postMessage: (message) => workletMessages.push(message),
    close: () => { workletPortClosed = true; }
};
const workletAudio = createViceWebAudioPipeline({
    sampleRate: 48000,
    channels: 1,
    bufferLimit: 8,
    context: { resume: () => {} },
    workletNode: { port: fakePort, disconnect: () => { workletDisconnected = true; } }
});
assert.equal((await workletAudio.unlock()).outputMode, 'worklet');
assert.equal(workletAudio.enqueue([0.1, 0.2, 0.3, 0.4]).queuedSamples, 4);
assert.equal(workletMessages.some((message) => message.type === 'config'), true);
assert.equal(workletMessages.some((message) => message.type === 'samples'), true);
assert.equal(workletMessages.some((message) => message.type === 'attach-source-port'), true);
const workerAudioPort = workletAudio.takeWorkerAudioPort();
assert.equal(typeof workerAudioPort?.postMessage, 'function');
assert.equal(workletAudio.status().directWorkerAudio, true);
workerAudioPort?.close?.();
fakePort.onmessage({ data: { type: 'status', queuedSamples: 2, underruns: 3, droppedSamples: 4 } });
assert.equal(workletAudio.status().queuedSamples, 2);
assert.equal(workletAudio.status().underruns, 3);
assert.equal(workletAudio.status().droppedSamples, 4);
assert.equal(workletAudio.status().targetQueueMs, 240);
assert.equal(workletAudio.release().outputMode, 'none');
assert.equal(workletMessages.some((message) => message.type === 'destroy'), true);
assert.equal(workletDisconnected, true);
assert.equal(workletPortClosed, true);
assert.equal(fakePort.onmessage, null);

const sharedMessages = [];
const sharedAudio = createViceWebAudioPipeline({
    sampleRate: 48000,
    channels: 1,
    preferSharedAudioRing: true,
    context: { resume: () => {} },
    workletNode: { port: { postMessage: (message) => sharedMessages.push(message) } }
});
assert.equal((await sharedAudio.unlock()).outputMode, 'shared-worklet');
assert.equal(sharedAudio.status().sharedAudioRing, true);
assert.equal(sharedAudio.enqueue([0.1, 0.2, 0.3]).queuedSamples, 3);
assert.equal(sharedMessages.some((message) => message.type === 'samples'), false);
assert.equal(sharedMessages.some((message) => message.sharedAudioRing), true);

const clipped = createViceWebAudioPipeline({ sampleRate: 48000, channels: 1, bufferLimit: 4 });
assert.equal(clipped.enqueue([0, 1, 2, 3, 4, 5, 6]).queuedSamples, 4);
assert.deepEqual(Array.from(clipped.consume(4)), [3, 4, 5, 6]);
assert.equal(clipped.status().overruns, 1);

let refillArgs = null;
let refillAudio = null;
refillAudio = createViceWebAudioPipeline({
    sampleRate: 48000,
    channels: 1,
    refillCallback: (status) => {
        refillArgs = status;
        refillAudio.enqueue([0.1, 0.2, 0.3, 0.4], { sampleRate: status.sampleRate, channels: status.channels });
    }
});
await refillAudio.unlock({ resume: () => {} });
assert.equal(refillAudio.refill(2).queuedSamples, 4);
assert.equal(refillArgs.minimumSamples, 2);

console.log('audio pipeline tests passed');
