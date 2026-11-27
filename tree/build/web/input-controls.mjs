const DEFAULT_KEYMAP = Object.freeze({
    ArrowUp: { type: 'key', code: 'CURSOR_UP', value: '' },
    ArrowDown: { type: 'key', code: 'CURSOR_DOWN', value: '' },
    ArrowLeft: { type: 'key', code: 'CURSOR_LEFT', value: '' },
    ArrowRight: { type: 'key', code: 'CURSOR_RIGHT', value: '' },
    ShiftLeft: { type: 'key', code: 'SHIFT_LEFT', value: '' },
    ShiftRight: { type: 'key', code: 'SHIFT_RIGHT', value: '' },
    Space: { type: 'key', code: 'SPACE', value: ' ' },
    Escape: { type: 'key', code: 'RUNSTOP', value: '' },
    Enter: { type: 'key', code: 'RETURN', value: '\n' },
    Backspace: { type: 'key', code: 'DEL', value: '\u0014' },
    Delete: { type: 'key', code: 'DEL', value: '\u0014' },
    Home: { type: 'key', code: 'HOME', value: '' },
    F1: { type: 'key', code: 'F1', value: '' },
    F2: { type: 'key', code: 'F2', value: '' },
    F3: { type: 'key', code: 'F3', value: '' },
    F4: { type: 'key', code: 'F4', value: '' },
    F5: { type: 'key', code: 'F5', value: '' },
    F6: { type: 'key', code: 'F6', value: '' },
    F7: { type: 'key', code: 'F7', value: '' },
    F8: { type: 'key', code: 'F8', value: '' }
});
const LAYOUT_LITERAL_KEYMAP = Object.freeze({
    '"': { type: 'key', code: '"', value: '"' },
    '@': { type: 'key', code: '@', value: '@' }
});
const JOYSTICK_BITS = Object.freeze({
    up: 1,
    down: 2,
    left: 4,
    right: 8,
    fire: 16
});
const NUMPAD_JOYSTICK_CONTROLS = Object.freeze({
    Numpad7: Object.freeze(['up', 'left']),
    Numpad8: Object.freeze(['up']),
    Numpad9: Object.freeze(['up', 'right']),
    Numpad4: Object.freeze(['left']),
    Numpad5: Object.freeze(['fire']),
    Numpad6: Object.freeze(['right']),
    Numpad1: Object.freeze(['down', 'left']),
    Numpad2: Object.freeze(['down']),
    Numpad3: Object.freeze(['down', 'right']),
    Numpad0: Object.freeze(['fire'])
});
const ARROW_JOYSTICK_CONTROLS = Object.freeze({
    ArrowUp: Object.freeze(['up']),
    ArrowDown: Object.freeze(['down']),
    ArrowLeft: Object.freeze(['left']),
    ArrowRight: Object.freeze(['right']),
    ControlLeft: Object.freeze(['fire']),
    ControlRight: Object.freeze(['fire'])
});
const GAMEPAD_AXIS_THRESHOLD = 0.5;

function cloneKeymap(keymap) {
    return Object.fromEntries(Object.entries(keymap || {}).map(([key, value]) => [key, { ...value }]));
}

function safeStorage(storage) {
    return storage && typeof storage.getItem === 'function' && typeof storage.setItem === 'function'
        ? storage
        : null;
}

function defaultStorage() {
    if (typeof process !== 'undefined' && process.versions && process.versions.node) {
        return null;
    }
    try {
        const windowObject = globalThis.window;
        return safeStorage(windowObject && windowObject.localStorage);
    } catch {
        return null;
    }
}

export class ViceWebInputController {
    constructor(options = {}) {
        this.machine = options.machine || 'x64sc';
        this.storageKey = options.storageKey || `vice-web:keymap:${this.machine}`;
        this.storage = safeStorage(options.storage || defaultStorage());
        this.keymap = cloneKeymap(DEFAULT_KEYMAP);
        this.events = [];
        this.gamepads = new Map();
        this.gamepadStates = new Map();
        this.gamepadEnabled = options.gamepadEnabled !== false;
        this.gamepadPort = normalizeJoystickPort(options.gamepadPort, 2);
        this.gamepadPorts = normalizeGamepadPortRoutes(options.gamepadPorts);
        this.keyboardJoystickProfile = normalizeKeyboardJoystickProfile(
            options.keyboardJoystickProfile ?? options.keyboardProfile,
            options.keyboardJoystickEnabled === false ? 'none' : 'numpad'
        );
        this.keyboardJoystickPort = normalizeJoystickPort(options.keyboardJoystickPort, this.gamepadPort);
        this.keyboardJoystickPortFollowsGamepad = options.keyboardJoystickPort === undefined;
        this.swapPorts = Boolean(options.swapPorts);
        this.touchState = new Map();
        this.activeKeyboardMappings = new Map();
        this.keyboardJoystickMasks = new Map();
        this.target = null;
        this.writer = typeof options.writer === 'function' ? options.writer : null;
        this.loadKeymap();
    }

    setWriter(writer) {
        this.writer = typeof writer === 'function' ? writer : null;
    }

    configureKeymap(entries = {}, { persist = true } = {}) {
        this.keymap = { ...this.keymap, ...cloneKeymap(entries) };
        if (persist) {
            this.persistKeymap();
        }
        return this.getKeymap();
    }

    resetKeymap({ persist = true } = {}) {
        this.keymap = cloneKeymap(DEFAULT_KEYMAP);
        if (persist) {
            this.persistKeymap();
        }
        return this.getKeymap();
    }

    configureJoystick(options = {}) {
        const nextGamepadPort = options.gamepadPort !== undefined || options.port !== undefined
            ? normalizeJoystickPort(options.gamepadPort ?? options.port, this.gamepadPort)
            : this.gamepadPort;
        const nextGamepadPorts = options.gamepadPorts !== undefined
            ? normalizeGamepadPortRoutes(options.gamepadPorts)
            : this.gamepadPorts;
        const nextKeyboardJoystickProfile = options.keyboardJoystickProfile !== undefined || options.keyboardProfile !== undefined
            ? normalizeKeyboardJoystickProfile(options.keyboardJoystickProfile ?? options.keyboardProfile, this.keyboardJoystickProfile)
            : options.keyboardJoystickEnabled !== undefined
                ? (options.keyboardJoystickEnabled ? (this.keyboardJoystickProfile === 'none' ? 'numpad' : this.keyboardJoystickProfile) : 'none')
                : this.keyboardJoystickProfile;
        const nextKeyboardJoystickPort = options.keyboardJoystickPort !== undefined
            ? normalizeJoystickPort(options.keyboardJoystickPort, this.keyboardJoystickPort)
            : this.keyboardJoystickPortFollowsGamepad && nextGamepadPort !== this.gamepadPort
                ? nextGamepadPort
                : this.keyboardJoystickPort;
        const nextSwapPorts = options.swapPorts !== undefined ? Boolean(options.swapPorts) : this.swapPorts;
        const nextGamepadEnabled = options.gamepadEnabled !== undefined || options.enabled !== undefined
            ? Boolean(options.gamepadEnabled ?? options.enabled)
            : this.gamepadEnabled;
        if (this.gamepadEnabled && (!nextGamepadEnabled || nextGamepadPort !== this.gamepadPort || nextSwapPorts !== this.swapPorts || !sameGamepadPortRoutes(nextGamepadPorts, this.gamepadPorts))) {
            this.releaseGamepadState();
        }
        if (nextKeyboardJoystickProfile !== this.keyboardJoystickProfile || nextKeyboardJoystickPort !== this.keyboardJoystickPort || nextSwapPorts !== this.swapPorts) {
            this.releaseActiveKeyboardMappings();
        }
        if (options.gamepadPort !== undefined || options.port !== undefined) {
            this.gamepadPort = nextGamepadPort;
        }
        if (options.gamepadPorts !== undefined) {
            this.gamepadPorts = nextGamepadPorts;
        }
        if (options.keyboardJoystickProfile !== undefined || options.keyboardProfile !== undefined || options.keyboardJoystickEnabled !== undefined) {
            this.keyboardJoystickProfile = nextKeyboardJoystickProfile;
        }
        if (options.keyboardJoystickPort !== undefined) {
            this.keyboardJoystickPort = nextKeyboardJoystickPort;
            this.keyboardJoystickPortFollowsGamepad = false;
        } else if (this.keyboardJoystickPortFollowsGamepad) {
            this.keyboardJoystickPort = nextKeyboardJoystickPort;
        }
        if (options.swapPorts !== undefined) {
            this.swapPorts = nextSwapPorts;
        }
        if (options.gamepadEnabled !== undefined || options.enabled !== undefined) {
            this.gamepadEnabled = nextGamepadEnabled;
        }
        return this.status();
    }

    setGamepadEnabled(enabled) {
        return this.configureJoystick({ gamepadEnabled: enabled });
    }

    setGamepadPort(port) {
        return this.configureJoystick({ gamepadPort: port });
    }

    toggleSwapPorts() {
        return this.configureJoystick({ swapPorts: !this.swapPorts });
    }

    getKeymap() {
        return Object.freeze(cloneKeymap(this.keymap));
    }

    loadKeymap() {
        if (!this.storage) {
            return this.getKeymap();
        }
        const raw = this.storage.getItem(this.storageKey);
        if (!raw) {
            return this.getKeymap();
        }
        try {
            this.keymap = { ...this.keymap, ...cloneKeymap(JSON.parse(raw)) };
        } catch {
            this.storage.setItem(this.storageKey, JSON.stringify(this.keymap));
        }
        return this.getKeymap();
    }

    persistKeymap() {
        if (this.storage) {
            this.storage.setItem(this.storageKey, JSON.stringify(this.keymap));
        }
    }

    attach(target) {
        this.detach();
        if (!target || typeof target.addEventListener !== 'function') {
            throw new TypeError('input target must support addEventListener');
        }
        this.target = target;
        this.keydownHandler = (event) => this.handleKeyboardEvent(event, true);
        this.keyupHandler = (event) => this.handleKeyboardEvent(event, false);
        this.blurHandler = () => this.releaseActiveKeyboardMappings();
        this.pasteHandler = (event) => {
            if (isEditableEventTarget(event?.target)) {
                return;
            }
            const text = event?.clipboardData && typeof event.clipboardData.getData === 'function'
                ? event.clipboardData.getData('text')
                : '';
            if (text) {
                if (typeof event.preventDefault === 'function') {
                    event.preventDefault();
                }
                this.handlePaste(text, { literal: true });
            }
        };
        target.addEventListener('keydown', this.keydownHandler);
        target.addEventListener('keyup', this.keyupHandler);
        target.addEventListener('blur', this.blurHandler, true);
        target.addEventListener('paste', this.pasteHandler);
        return this.status();
    }

    detach() {
        this.releaseActiveKeyboardMappings();
        if (this.target && typeof this.target.removeEventListener === 'function') {
            this.target.removeEventListener('keydown', this.keydownHandler);
            this.target.removeEventListener('keyup', this.keyupHandler);
            this.target.removeEventListener('blur', this.blurHandler, true);
            this.target.removeEventListener('paste', this.pasteHandler);
        }
        this.target = null;
        this.keydownHandler = null;
        this.keyupHandler = null;
        this.blurHandler = null;
        this.pasteHandler = null;
        return this.status();
    }

    handleKeyboardEvent(event, pressed = event?.type === 'keydown') {
        if (isEditableEventTarget(event?.target)) {
            return null;
        }
        const key = event?.code || event?.key;
        const identity = keyboardEventIdentity(event);
        let mapped = null;
        if (pressed && identity && this.activeKeyboardMappings.has(identity)) {
            mapped = this.activeKeyboardMappings.get(identity);
            if (event && typeof event.preventDefault === 'function' && (mapped.type === 'joystick' || mapped.type === 'text' || mapped.type === 'key')) {
                event.preventDefault();
            }
            return null;
        }
        if (!pressed && identity) {
            mapped = this.activeKeyboardMappings.get(identity) || null;
            this.activeKeyboardMappings.delete(identity);
        }
        if (!mapped) {
            mapped = this.positionalOverrideMapping(event) || this.layoutLiteralMapping(event) || this.keyboardJoystickMapping(event) || this.keymap[key] || this.eventTextMapping(event);
        }
        if (pressed && identity) {
            this.activeKeyboardMappings.set(identity, mapped);
        }
        if (event && typeof event.preventDefault === 'function' && (mapped.type === 'joystick' || mapped.type === 'text' || mapped.type === 'key')) {
            event.preventDefault();
        }
        if (mapped.type === 'joystick') {
            const events = this.syncKeyboardJoystickState();
            return events[0] || null;
        }
        return this.record({ ...mapped, pressed, source: 'keyboard' });
    }

    keyboardJoystickMapping(event) {
        const controls = this.keyboardJoystickProfile === 'numpad'
            ? NUMPAD_JOYSTICK_CONTROLS[event?.code]
            : this.keyboardJoystickProfile === 'arrows'
                ? ARROW_JOYSTICK_CONTROLS[event?.code]
                : null;
        if (!controls) {
            return null;
        }
        return {
            type: 'joystick',
            code: controls[0],
            controls,
            port: this.keyboardJoystickPort,
            value: 1,
            keyboardJoystick: true
        };
    }

    syncKeyboardJoystickState() {
        const nextMasks = new Map();
        for (const mapped of this.activeKeyboardMappings.values()) {
            if (!mapped || mapped.type !== 'joystick') {
                continue;
            }
            const port = normalizeJoystickPort(mapped.port, this.keyboardJoystickPort);
            const controls = Array.isArray(mapped.controls) ? mapped.controls : [mapped.code];
            let mask = nextMasks.get(port) || 0;
            for (const control of controls) {
                mask |= JOYSTICK_BITS[control] || 0;
            }
            nextMasks.set(port, mask);
        }
        const events = [];
        const ports = new Set([...this.keyboardJoystickMasks.keys(), ...nextMasks.keys()]);
        for (const port of ports) {
            const previousMask = this.keyboardJoystickMasks.get(port) || 0;
            const nextMask = nextMasks.get(port) || 0;
            if (previousMask !== nextMask) {
                events.push(...this.recordJoystickMaskChange(previousMask, nextMask, port, 'keyboard'));
            }
        }
        this.keyboardJoystickMasks = nextMasks;
        return events;
    }

    releaseActiveKeyboardMappings() {
        if (!this.activeKeyboardMappings.size) {
            return [];
        }
        const mappings = Array.from(this.activeKeyboardMappings.values());
        this.activeKeyboardMappings.clear();
        const events = this.syncKeyboardJoystickState();
        for (const mapped of mappings) {
            if (mapped && mapped.type !== 'joystick') {
                events.push(this.record({ ...mapped, pressed: false, source: 'keyboard' }));
            }
        }
        return events;
    }

    eventTextMapping(event) {
        const value = event && typeof event.key === 'string' && event.key.length === 1 ? event.key : '';
        if (value) {
            return { type: 'key', code: event?.code || normalizePrintableKey(value), value };
        }
        return { type: 'key', code: event?.code || event?.key || '', value: '' };
    }

    layoutLiteralMapping(event) {
        const value = event && typeof event.key === 'string' && event.key.length === 1 ? event.key : '';
        return value && LAYOUT_LITERAL_KEYMAP[value] ? { ...LAYOUT_LITERAL_KEYMAP[value] } : null;
    }

    positionalOverrideMapping(event) {
        if (event?.code === 'Digit2' && event?.key === '@' && event?.shiftKey) {
            return { type: 'key', code: '"', value: '"' };
        }
        return null;
    }

    handlePaste(text, options = {}) {
        // Existing API-generated disk/SYS commands retain VICE escape support;
        // DOM clipboard input opts into literal text explicitly above.
        return this.record({ type: 'paste', code: 'paste', pressed: true, value: String(text ?? ''), source: 'paste',
            ...(options.literal === true ? { literal: true } : {}) });
    }

    handlePointer(action, pointer = {}) {
        return this.record({
            type: 'pointer',
            code: String(action || pointer.type || 'pointer'),
            pressed: action !== 'up',
            value: { x: Number(pointer.x ?? pointer.clientX ?? 0), y: Number(pointer.y ?? pointer.clientY ?? 0), id: pointer.id ?? pointer.pointerId ?? null },
            source: 'pointer'
        });
    }

    handleTouchControl(control, pressed = true, port = 2) {
        const event = this.record({ type: 'joystick', code: String(control), pressed, port, value: pressed ? 1 : 0, source: 'touch' });
        this.touchState.set(String(control), event);
        return event;
    }

    pollGamepads(gamepads = null) {
        if (!this.gamepadEnabled) {
            return [];
        }
        const pads = gamepads || (typeof navigator !== 'undefined' && typeof navigator.getGamepads === 'function' ? navigator.getGamepads() : []);
        const previousMasks = this.aggregateGamepadMasks();
        const observed = new Set();
        for (const pad of Array.from(pads || [])) {
            if (!pad) {
                continue;
            }
            const index = Number.isFinite(pad.index) ? pad.index : 0;
            observed.add(index);
            const connected = pad.connected !== false;
            const mask = connected ? this.gamepadJoystickMask(pad) : 0;
            const port = this.gamepadPortForIndex(index);
            this.gamepads.set(index, {
                id: pad.id,
                connected,
                buttons: pad.buttons?.length || 0,
                axes: pad.axes?.length || 0,
                port: port ? this.effectiveJoystickPort(port) : 0,
                mask
            });
            this.gamepadStates.set(index, { mask, port });
        }
        for (const [index, state] of this.gamepadStates.entries()) {
            if (!observed.has(index) && state.mask) {
                this.gamepadStates.set(index, { ...state, mask: 0 });
                const gamepad = this.gamepads.get(index);
                if (gamepad) this.gamepads.set(index, { ...gamepad, connected: false, mask: 0 });
            }
        }
        const nextMasks = this.aggregateGamepadMasks();
        const events = [];
        const ports = new Set([...previousMasks.keys(), ...nextMasks.keys()]);
        for (const port of ports) {
            const previousMask = previousMasks.get(port) || 0;
            const nextMask = nextMasks.get(port) || 0;
            if (previousMask !== nextMask) {
                events.push(...this.recordJoystickMaskChange(previousMask, nextMask, port, 'gamepad'));
            }
        }
        return events;
    }

    releaseGamepadState() {
        const previousMasks = this.aggregateGamepadMasks();
        const events = [];
        for (const [index, state] of this.gamepadStates.entries()) {
            this.gamepadStates.set(index, { ...state, mask: 0 });
            const gamepad = this.gamepads.get(index);
            if (gamepad) {
                this.gamepads.set(index, { ...gamepad, mask: 0 });
            }
        }
        for (const [port, mask] of previousMasks.entries()) {
            if (mask) events.push(...this.recordJoystickMaskChange(mask, 0, port, 'gamepad'));
        }
        return events;
    }

    gamepadPortForIndex(index) {
        const key = String(Math.max(0, Math.trunc(Number(index) || 0)));
        return Object.prototype.hasOwnProperty.call(this.gamepadPorts, key) ? this.gamepadPorts[key] : this.gamepadPort;
    }

    aggregateGamepadMasks() {
        const masks = new Map();
        for (const state of this.gamepadStates.values()) {
            const port = normalizeOptionalJoystickPort(state?.port);
            if (!port) continue;
            masks.set(port, (masks.get(port) || 0) | (state?.mask || 0));
        }
        return masks;
    }

    gamepadJoystickMask(pad) {
        const axes = pad.axes || [];
        const buttons = pad.buttons || [];
        let mask = 0;
        if ((axes[0] || 0) < -GAMEPAD_AXIS_THRESHOLD || buttons[14]?.pressed) {
            mask |= JOYSTICK_BITS.left;
        }
        if ((axes[0] || 0) > GAMEPAD_AXIS_THRESHOLD || buttons[15]?.pressed) {
            mask |= JOYSTICK_BITS.right;
        }
        if ((axes[1] || 0) < -GAMEPAD_AXIS_THRESHOLD || buttons[12]?.pressed) {
            mask |= JOYSTICK_BITS.up;
        }
        if ((axes[1] || 0) > GAMEPAD_AXIS_THRESHOLD || buttons[13]?.pressed) {
            mask |= JOYSTICK_BITS.down;
        }
        if (buttons[0]?.pressed || buttons[1]?.pressed) {
            mask |= JOYSTICK_BITS.fire;
        }
        return mask;
    }

    recordJoystickMaskChange(previousMask, nextMask, port, source) {
        const events = [];
        for (const [code, bit] of Object.entries(JOYSTICK_BITS)) {
            const wasPressed = Boolean(previousMask & bit);
            const isPressed = Boolean(nextMask & bit);
            if (wasPressed !== isPressed) {
                events.push(this.record({ type: 'joystick', code, pressed: isPressed, port, value: isPressed ? 1 : 0, source }));
            }
        }
        return events;
    }

    effectiveJoystickPort(port) {
        const normalized = normalizeJoystickPort(port, this.gamepadPort);
        if (!this.swapPorts) {
            return normalized;
        }
        if (normalized === 1) {
            return 2;
        }
        if (normalized === 2) {
            return 1;
        }
        return normalized;
    }

    record(input) {
        const event = Object.freeze({
            type: String(input.type || 'key'),
            code: input.code === undefined ? null : String(input.code),
            pressed: Boolean(input.pressed),
            port: input.type === 'joystick'
                ? this.effectiveJoystickPort(input.port)
                : (input.port === undefined ? null : Math.trunc(input.port)),
            value: input.value === undefined ? null : input.value,
            source: input.source || 'api',
            ...(input.literal === true ? { literal: true } : {})
        });
        this.events.push(event);
        if (this.writer) {
            this.writer(event);
        }
        return event;
    }

    status() {
        return Object.freeze({
            machine: this.machine,
            attached: Boolean(this.target),
            keymapEntries: Object.keys(this.keymap).length,
            events: this.events.length,
            gamepads: Array.from(this.gamepads.values()),
            gamepadEnabled: this.gamepadEnabled,
            keyboardJoystickEnabled: this.keyboardJoystickProfile !== 'none',
            keyboardJoystickProfile: this.keyboardJoystickProfile,
            keyboardJoystickPort: this.keyboardJoystickPort,
            gamepadPort: this.gamepadPort,
            gamepadPorts: Object.freeze({ ...this.gamepadPorts }),
            swapPorts: this.swapPorts,
            touchControls: Array.from(this.touchState.keys())
        });
    }
}

function normalizeJoystickPort(value, fallback = 2) {
    const port = Number(value);
    return port === 1 || port === 2 ? port : fallback;
}

function normalizeOptionalJoystickPort(value) {
    const port = Number(value);
    return port === 1 || port === 2 ? port : 0;
}

function normalizeKeyboardJoystickProfile(value, fallback = 'numpad') {
    const profile = String(value || '').trim().toLowerCase();
    return profile === 'none' || profile === 'numpad' || profile === 'arrows' ? profile : fallback;
}

function normalizeGamepadPortRoutes(value) {
    const routes = {};
    const entries = Array.isArray(value) ? value.entries() : Object.entries(value || {});
    for (const [rawIndex, rawPort] of entries) {
        const index = Math.trunc(Number(rawIndex));
        if (index < 0 || !Number.isFinite(index)) continue;
        routes[index] = normalizeOptionalJoystickPort(rawPort);
    }
    return routes;
}

function sameGamepadPortRoutes(left, right) {
    const leftEntries = Object.entries(left || {});
    const rightEntries = Object.entries(right || {});
    if (leftEntries.length !== rightEntries.length) return false;
    return leftEntries.every(([index, port]) => normalizeOptionalJoystickPort(port) === normalizeOptionalJoystickPort(right?.[index]));
}

function normalizePrintableKey(value) {
    if (typeof value !== 'string' || value.length !== 1) {
        return '';
    }
    return /^[a-z]$/i.test(value) ? value.toUpperCase() : value;
}

function keyboardEventIdentity(event) {
    if (!event) {
        return '';
    }
    return String(event.code || event.key || '');
}

function isEditableEventTarget(target) {
    if (!target || typeof target !== 'object') {
        return false;
    }
    if (target.isContentEditable) {
        return true;
    }
    const tag = String(target.tagName || target.tag || '').toLowerCase();
    if (tag === 'textarea' || tag === 'select') {
        return true;
    }
    if (tag === 'input') {
        const type = String(target.type || (typeof target.getAttribute === 'function' ? target.getAttribute('type') : '') || 'text').toLowerCase();
        return type !== 'checkbox' && type !== 'button' && type !== 'submit' && type !== 'reset';
    }
    return false;
}

export function createViceWebInputController(options = {}) {
    return new ViceWebInputController(options);
}
