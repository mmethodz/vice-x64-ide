const DEFAULT_WIDTH = 384;
const DEFAULT_HEIGHT = 272;
const DEFAULT_FRAME_RATE = 50;

const VERTEX_SHADER_SOURCE = `
attribute vec2 a_position;
attribute vec2 a_texcoord;
varying vec2 v_texcoord;
void main() {
    gl_Position = vec4(a_position, 0.0, 1.0);
    v_texcoord = a_texcoord;
}
`;

const FRAGMENT_SHADER_SOURCE = `
precision mediump float;
uniform sampler2D u_frame;
uniform vec2 u_frame_size;
varying vec2 v_texcoord;
void main() {
    vec2 texel = min(floor(v_texcoord * u_frame_size), u_frame_size - vec2(1.0));
    gl_FragColor = texture2D(u_frame, (texel + vec2(0.5)) / u_frame_size);
}
`;

function fallbackClock() {
    return typeof performance !== 'undefined' && typeof performance.now === 'function'
        ? performance.now()
        : Date.now();
}

function clampDimension(value, fallback) {
    const number = Number(value);
    return Number.isFinite(number) && number > 0 ? Math.trunc(number) : fallback;
}

function normalizeScale(value, fallback = 1) {
    if (value === 'fit') {
        return 'fit';
    }
    const number = Number(value);
    return Number.isFinite(number) && number > 0 ? number : fallback;
}

function createImageDataLike(width, height, pixels) {
    if (typeof ImageData !== 'undefined' && pixels instanceof Uint8ClampedArray) {
        return new ImageData(pixels, width, height);
    }
    return { data: pixels, width, height };
}

function finitePositive(value) {
    const number = Number(value);
    return Number.isFinite(number) && number > 0 ? number : 0;
}

function devicePixelRatio() {
    return finitePositive(globalThis.devicePixelRatio) || 1;
}

function cssPixelSize(physicalPixels) {
    const value = Number(physicalPixels);
    if (!Number.isFinite(value) || value <= 0) {
        return '1px';
    }
    return `${Number(value.toFixed(6))}px`;
}

function fixedCanvasSize(width, height, scale) {
    const ratio = devicePixelRatio();
    return {
        width: width * scale / ratio,
        height: height * scale / ratio
    };
}

function compileShader(gl, type, source) {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (typeof gl.getShaderParameter === 'function' && !gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
        const message = typeof gl.getShaderInfoLog === 'function' ? gl.getShaderInfoLog(shader) : 'shader compile failed';
        gl.deleteShader(shader);
        throw new Error(message || 'shader compile failed');
    }
    return shader;
}

function createProgram(gl) {
    const vertexShader = compileShader(gl, gl.VERTEX_SHADER, VERTEX_SHADER_SOURCE);
    const fragmentShader = compileShader(gl, gl.FRAGMENT_SHADER, FRAGMENT_SHADER_SOURCE);
    const program = gl.createProgram();
    gl.attachShader(program, vertexShader);
    gl.attachShader(program, fragmentShader);
    gl.linkProgram(program);
    gl.deleteShader(vertexShader);
    gl.deleteShader(fragmentShader);
    if (typeof gl.getProgramParameter === 'function' && !gl.getProgramParameter(program, gl.LINK_STATUS)) {
        const message = typeof gl.getProgramInfoLog === 'function' ? gl.getProgramInfoLog(program) : 'program link failed';
        gl.deleteProgram(program);
        throw new Error(message || 'program link failed');
    }
    return program;
}

function isUsableWebGlContext(gl) {
    return gl
        && typeof gl.createShader === 'function'
        && typeof gl.createProgram === 'function'
        && typeof gl.createTexture === 'function'
        && typeof gl.texImage2D === 'function'
        && typeof gl.drawArrays === 'function';
}

function toTextureSource(pixels) {
    if (pixels instanceof Uint8Array || pixels instanceof Uint8ClampedArray) {
        return pixels;
    }
    if (ArrayBuffer.isView(pixels)) {
        return new Uint8Array(pixels.buffer, pixels.byteOffset, pixels.byteLength);
    }
    if (pixels instanceof ArrayBuffer) {
        return new Uint8Array(pixels);
    }
    return new Uint8Array();
}

export class ViceWebVideoRenderer {
    constructor(options = {}) {
        this.clock = typeof options.clock === 'function' ? options.clock : fallbackClock;
        this.frameRate = Number.isFinite(options.frameRate) && options.frameRate > 0 ? options.frameRate : DEFAULT_FRAME_RATE;
        this.width = clampDimension(options.width, DEFAULT_WIDTH);
        this.height = clampDimension(options.height, DEFAULT_HEIGHT);
        this.scale = normalizeScale(options.scale, 1);
        this.preferWebGl = options.preferWebGl !== false;
        this.canvas = null;
        this.context = null;
        this.webgl = null;
        this.webglKind = null;
        this.webglFrameSize = { width: 0, height: 0 };
        this.offscreen = null;
        this.frameNumber = 0;
        this.lastFrameTime = 0;
        this.droppedFrames = 0;
        this.running = false;
        this.ready = false;
        this.palette = options.palette || 'vice-default';
    }

    bindCanvas(canvas, options = {}) {
        if (!canvas || typeof canvas !== 'object') {
            throw new TypeError('canvas target must be an object');
        }
        this.canvas = canvas;
        this.width = clampDimension(options.width ?? canvas.width, this.width);
        this.height = clampDimension(options.height ?? canvas.height, this.height);
        this.scale = normalizeScale(options.scale, this.scale);
        canvas.width = this.width;
        canvas.height = this.height;
        this.applyCanvasScale();
        this.context = null;
        this.webgl = null;
        this.webglKind = null;
        this.webglFrameSize = { width: 0, height: 0 };
        if (typeof canvas.getContext === 'function') {
            if (this.preferWebGl) {
                this.initializeWebGl(canvas);
            }
            if (!this.webgl) {
                this.context = canvas.getContext('2d', { alpha: false, desynchronized: true }) || canvas.getContext('2d');
            }
        }
        this.syncCanvasBackingSize();
        this.resizeWebGlViewport();
        this.ready = true;
        return this.status();
    }

    bindOffscreenCanvas(canvas) {
        this.offscreen = canvas || null;
        return this.bindCanvas(canvas);
    }

    initializeWebGl(canvas) {
        for (const [kind, attributes] of [
            ['webgl2', { alpha: false, antialias: false, depth: false, stencil: false, preserveDrawingBuffer: false }],
            ['webgl', { alpha: false, antialias: false, depth: false, stencil: false, preserveDrawingBuffer: false }]
        ]) {
            let gl = null;
            try {
                gl = canvas.getContext(kind, attributes);
            } catch {
                gl = null;
            }
            if (!isUsableWebGlContext(gl)) {
                continue;
            }
            try {
                this.webgl = this.createWebGlState(gl);
                this.webglKind = kind;
                this.resizeWebGlViewport();
                return;
            } catch {
                this.webgl = null;
                this.webglKind = null;
            }
        }
    }

    createWebGlState(gl) {
        const program = createProgram(gl);
        const positionLocation = gl.getAttribLocation(program, 'a_position');
        const texcoordLocation = gl.getAttribLocation(program, 'a_texcoord');
        const samplerLocation = gl.getUniformLocation(program, 'u_frame');
        const frameSizeLocation = gl.getUniformLocation(program, 'u_frame_size');
        const vertexBuffer = gl.createBuffer();
        const vertexData = new Float32Array([
            -1, -1, 0, 1,
            1, -1, 1, 1,
            -1, 1, 0, 0,
            1, 1, 1, 0
        ]);
        gl.bindBuffer(gl.ARRAY_BUFFER, vertexBuffer);
        gl.bufferData(gl.ARRAY_BUFFER, vertexData, gl.STATIC_DRAW);

        const texture = gl.createTexture();
        gl.bindTexture(gl.TEXTURE_2D, texture);
        gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

        return Object.freeze({
            gl,
            program,
            positionLocation,
            texcoordLocation,
            samplerLocation,
            frameSizeLocation,
            vertexBuffer,
            texture
        });
    }

    start() {
        this.running = true;
        this.lastFrameTime = this.clock();
        return this.status();
    }

    stop() {
        this.running = false;
        return this.status();
    }

    resize(width, height, scale = this.scale) {
        this.width = clampDimension(width, this.width);
        this.height = clampDimension(height, this.height);
        this.scale = normalizeScale(scale, this.scale);
        if (this.canvas) {
            this.applyCanvasScale();
            this.syncCanvasBackingSize();
            this.resizeWebGlViewport();
        }
        return this.status();
    }

    resizeWebGlViewport() {
        if (!this.webgl) {
            return;
        }
        this.webgl.gl.viewport(0, 0, this.width, this.height);
    }

    applyCanvasScale() {
        if (!this.canvas || !this.canvas.style) {
            return;
        }
        if (this.canvas.dataset) {
            this.canvas.dataset.viceScale = String(this.scale);
        }
        if (this.scale === 'fit') {
            const size = this.fitCanvasSize();
            this.canvas.style.width = `${size.width}px`;
            this.canvas.style.height = `${size.height}px`;
            return;
        }
        const size = fixedCanvasSize(this.width, this.height, this.scale);
        this.canvas.style.width = cssPixelSize(size.width);
        this.canvas.style.height = cssPixelSize(size.height);
    }

    syncCanvasBackingSize() {
        if (!this.canvas) {
            return;
        }
        const size = { width: this.width, height: this.height };
        if (this.canvas.width !== size.width) {
            this.canvas.width = size.width;
        }
        if (this.canvas.height !== size.height) {
            this.canvas.height = size.height;
        }
    }

    fitCanvasSize() {
        const aspect = this.width / this.height;
        const parent = this.canvas && this.canvas.parentElement ? this.canvas.parentElement : null;
        const parentWidth = finitePositive(parent && parent.clientWidth);
        const parentHeight = finitePositive(parent && parent.clientHeight);
        const viewportHeight = finitePositive(globalThis.innerHeight);
        const maxWidth = parentWidth || this.width;
        const maxHeight = parentHeight || (viewportHeight ? Math.max(160, viewportHeight - 96) : this.height);
        let width = maxWidth;
        let height = width / aspect;
        if (height > maxHeight) {
            height = maxHeight;
            width = height * aspect;
        }
        return {
            width: Math.max(1, Math.floor(width)),
            height: Math.max(1, Math.floor(height))
        };
    }

    submitFrame(frame = {}) {
        const width = clampDimension(frame.width, this.width);
        const height = clampDimension(frame.height, this.height);
        const pixels = frame.pixels || frame.rgba || null;
        this.resize(width, height, frame.scale ?? this.scale);
        const now = this.clock();
        const expectedInterval = 1000 / this.frameRate;
        if (this.lastFrameTime && now - this.lastFrameTime > expectedInterval * 1.75) {
            this.droppedFrames += Math.max(1, Math.floor((now - this.lastFrameTime) / expectedInterval) - 1);
        }
        this.lastFrameTime = now;
        this.frameNumber = Number.isFinite(frame.frameNumber)
            ? Math.trunc(frame.frameNumber)
            : this.frameNumber + 1;
        this.ready = true;

        if (pixels) {
            if (this.webgl) {
                this.submitWebGlFrame(width, height, toTextureSource(pixels));
            } else if (this.context) {
                const source = pixels instanceof Uint8ClampedArray ? pixels : new Uint8ClampedArray(pixels);
                const imageData = createImageDataLike(width, height, source);
                if (typeof this.context.putImageData === 'function') {
                    this.context.putImageData(imageData, 0, 0);
                }
            }
        }
        return this.status();
    }

    submitWebGlFrame(width, height, source) {
        const { gl, program, positionLocation, texcoordLocation, samplerLocation, frameSizeLocation, vertexBuffer, texture } = this.webgl;
        gl.viewport(0, 0, width, height);
        gl.useProgram(program);
        gl.bindBuffer(gl.ARRAY_BUFFER, vertexBuffer);
        gl.enableVertexAttribArray(positionLocation);
        gl.vertexAttribPointer(positionLocation, 2, gl.FLOAT, false, 16, 0);
        gl.enableVertexAttribArray(texcoordLocation);
        gl.vertexAttribPointer(texcoordLocation, 2, gl.FLOAT, false, 16, 8);
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, texture);
        gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
        if (this.webglFrameSize.width === width && this.webglFrameSize.height === height) {
            gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, source);
        } else {
            gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, source);
            this.webglFrameSize = { width, height };
        }
        gl.uniform1i(samplerLocation, 0);
        if (frameSizeLocation && typeof gl.uniform2f === 'function') {
            gl.uniform2f(frameSizeLocation, width, height);
        }
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    }

    screenshot(type = 'image/png', quality) {
        if (this.canvas && typeof this.canvas.toDataURL === 'function') {
            // preserveDrawingBuffer is deliberately false for normal rendering.
            // Redraw the retained texture only on capture, in the same task as
            // encoding; the compositor may already have discarded the canvas.
            if (this.webgl && this.webglFrameSize.width && this.webglFrameSize.height) {
                const { gl } = this.webgl;
                gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
            }
            return this.canvas.toDataURL(type, quality);
        }
        return `data:${type};base64,`;
    }

    resetFrameCounters() {
        this.frameNumber = 0;
        this.droppedFrames = 0;
        this.lastFrameTime = 0;
        return this.status();
    }

    status() {
        return Object.freeze({
            width: this.width,
            height: this.height,
            frameNumber: this.frameNumber,
            ready: this.ready,
            running: this.running,
            scale: this.scale,
            frameRate: this.frameRate,
            droppedFrames: this.droppedFrames,
            lastFrameTime: this.lastFrameTime,
            renderer: this.webglKind || (this.offscreen ? 'offscreen-canvas-2d' : 'canvas-2d'),
            palette: this.palette
        });
    }
}

export function createViceWebVideoRenderer(options = {}) {
    return new ViceWebVideoRenderer(options);
}
