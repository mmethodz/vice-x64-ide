import assert from 'node:assert/strict';

let Processor = null;
const mainPortMessages = [];

globalThis.AudioWorkletProcessor = class {
    constructor() {
        this.port = {
            onmessage: null,
            postMessage: (message) => mainPortMessages.push(message)
        };
    }
};
globalThis.registerProcessor = (name, implementation) => {
    assert.equal(name, 'vice-web-audio-processor');
    Processor = implementation;
};

await import(`./audio-worklet-processor.mjs?test=${Date.now()}`);
assert.equal(typeof Processor, 'function');

const processor = new Processor({
    processorOptions: {
        sampleRate: 48000,
        channels: 1,
        bufferLimit: 128
    }
});
const channel = new MessageChannel();
const workerStatuses = [];
channel.port2.onmessage = (event) => workerStatuses.push(event.data);
channel.port2.start();
processor.port.onmessage({
    data: {
        type: 'attach-source-port',
        port: channel.port1
    }
});

const samples = new Float32Array([0.25, -0.5, 0.75, -1]);
channel.port2.postMessage({
    type: 'samples',
    samples,
    sampleRate: 48000,
    channels: 1
}, [samples.buffer]);
await new Promise((resolve) => setImmediate(resolve));

const output = new Float32Array(4);
const frameSamples = processor.frameSamples;
processor.process([], [[output]]);
assert.deepEqual(Array.from(output), [0.25, -0.5, 0.75, -1]);
assert.equal(processor.frameSamples, frameSamples);
assert.equal(mainPortMessages.some((message) => message.type === 'status'), true);
assert.equal(workerStatuses.some((message) => message.type === 'status'), true);

channel.port2.close();
processor.sourcePort.close();
delete globalThis.AudioWorkletProcessor;
delete globalThis.registerProcessor;

console.log('audio worklet processor tests passed');
