import assert from 'node:assert/strict';
import { createViceWebVideoRenderer } from './video-renderer.mjs';

let now = 1000;
const renderer = createViceWebVideoRenderer({ clock: () => now, width: 320, height: 200, frameRate: 50 });
const canvas = {
    width: 0,
    height: 0,
    style: {},
    parentElement: { clientWidth: 800, clientHeight: 300 },
    writes: [],
    getContext() {
        return { putImageData: (imageData, x, y) => this.writes.push({ imageData, x, y }) };
    },
    toDataURL: () => 'data:image/png;base64,frame'
};

assert.equal(renderer.bindCanvas(canvas).ready, true);
assert.equal(canvas.width, 320);
assert.equal(canvas.height, 200);
renderer.start();
now += 20;
const firstFrame = renderer.submitFrame({ width: 320, height: 200, pixels: new Uint8ClampedArray(320 * 200 * 4) });
assert.equal(firstFrame.frameNumber, 1);
assert.equal(canvas.writes.length, 1);
now += 80;
const lateFrame = renderer.submitFrame({ width: 320, height: 200 });
assert.equal(lateFrame.droppedFrames, 3);
assert.equal(renderer.resize(640, 400, 0.5).scale, 0.5);
assert.equal(canvas.style.width, '320px');
assert.equal(renderer.resize(640, 400, 'fit').scale, 'fit');
assert.equal(canvas.style.width, '480px');
assert.equal(canvas.style.height, '300px');
assert.equal(renderer.screenshot(), 'data:image/png;base64,frame');
assert.equal(renderer.resetFrameCounters().frameNumber, 0);

const glCalls = [];
const gl = {
    VERTEX_SHADER: 1,
    FRAGMENT_SHADER: 2,
    COMPILE_STATUS: 3,
    LINK_STATUS: 4,
    ARRAY_BUFFER: 5,
    STATIC_DRAW: 6,
    TEXTURE_2D: 7,
    UNPACK_ALIGNMENT: 8,
    TEXTURE_MIN_FILTER: 9,
    TEXTURE_MAG_FILTER: 10,
    NEAREST: 11,
    TEXTURE_WRAP_S: 12,
    TEXTURE_WRAP_T: 13,
    CLAMP_TO_EDGE: 14,
    FLOAT: 15,
    TEXTURE0: 16,
    RGBA: 17,
    UNSIGNED_BYTE: 18,
    TRIANGLE_STRIP: 19,
    createShader: (type) => ({ type }),
    shaderSource: () => {},
    compileShader: () => {},
    getShaderParameter: () => true,
    getShaderInfoLog: () => '',
    deleteShader: () => {},
    createProgram: () => ({}),
    attachShader: () => {},
    linkProgram: () => {},
    getProgramParameter: () => true,
    getProgramInfoLog: () => '',
    deleteProgram: () => {},
    getAttribLocation: (_program, name) => name === 'a_position' ? 0 : 1,
    getUniformLocation: (_program, name) => ({ name }),
    createBuffer: () => ({}),
    bindBuffer: () => {},
    bufferData: () => {},
    createTexture: () => ({}),
    bindTexture: () => {},
    pixelStorei: () => {},
    texParameteri: () => {},
    viewport: (x, y, width, height) => glCalls.push(['viewport', x, y, width, height]),
    useProgram: () => {},
    enableVertexAttribArray: () => {},
    vertexAttribPointer: () => {},
    activeTexture: () => {},
    texImage2D: (_target, _level, _internal, width, height) => glCalls.push(['texImage2D', width, height]),
    texSubImage2D: (_target, _level, _x, _y, width, height) => glCalls.push(['texSubImage2D', width, height]),
    uniform1i: () => {},
    uniform2f: (location, width, height) => glCalls.push(['uniform2f', location.name, width, height]),
    drawArrays: (_mode, first, count) => glCalls.push(['drawArrays', first, count])
};
const webglCanvas = {
    width: 0,
    height: 0,
    style: {},
    getContext(kind) {
        return kind === 'webgl2' ? gl : null;
    },
    toDataURL: () => 'data:image/png;base64,webgl'
};
const webglRenderer = createViceWebVideoRenderer({ clock: () => now, width: 4, height: 2 });
assert.equal(webglRenderer.bindCanvas(webglCanvas).renderer, 'webgl2');
const webglFrame = webglRenderer.submitFrame({ width: 4, height: 2, pixels: new Uint8Array(4 * 2 * 4) });
assert.equal(webglFrame.renderer, 'webgl2');
assert.deepEqual(glCalls.find((call) => call[0] === 'texImage2D'), ['texImage2D', 4, 2]);
assert.deepEqual(glCalls.find((call) => call[0] === 'uniform2f'), ['uniform2f', 'u_frame_size', 4, 2]);
assert.deepEqual(glCalls.at(-1), ['drawArrays', 0, 4]);
webglRenderer.submitFrame({ width: 4, height: 2, pixels: new Uint8Array(4 * 2 * 4) });
assert.deepEqual(glCalls.find((call) => call[0] === 'texSubImage2D'), ['texSubImage2D', 4, 2]);

const beforeCapture = glCalls.length;
assert.equal(webglRenderer.screenshot(), 'data:image/png;base64,webgl');
assert.deepEqual(glCalls.slice(beforeCapture), [['drawArrays', 0, 4]], 'capture redraws retained texture without reallocating or reuploading');
glCalls.length = 0;
webglRenderer.resize(4, 2, 2);
assert.equal(webglCanvas.width, 4);
assert.equal(webglCanvas.height, 2);
assert.equal(webglCanvas.style.width, '8px');
assert.equal(webglCanvas.style.height, '4px');
webglRenderer.submitFrame({ width: 4, height: 2, pixels: new Uint8Array(4 * 2 * 4) });
assert.deepEqual(glCalls.find((call) => call[0] === 'viewport'), ['viewport', 0, 0, 4, 2]);
assert.deepEqual(glCalls.find((call) => call[0] === 'texSubImage2D'), ['texSubImage2D', 4, 2]);

Object.defineProperty(globalThis, 'devicePixelRatio', { value: 1.25, configurable: true });
webglRenderer.resize(4, 2, 2);
assert.equal(webglCanvas.style.width, '6.4px');
assert.equal(webglCanvas.style.height, '3.2px');
webglRenderer.resize(4, 2, 1);
assert.equal(webglCanvas.style.width, '3.2px');
assert.equal(webglCanvas.style.height, '1.6px');

console.log('video renderer tests passed');
