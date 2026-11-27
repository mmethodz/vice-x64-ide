import assert from 'node:assert/strict';
import { createViceWebInputController } from './input-controls.mjs';

const stored = new Map();
const storage = {
    getItem: (key) => stored.get(key) || null,
    setItem: (key, value) => stored.set(key, value)
};
const written = [];
const input = createViceWebInputController({ machine: 'x64sc', storage, writer: (event) => written.push(event) });

const keymap = input.configureKeymap({ KeyZ: { type: 'joystick', code: 'fire', port: 2, value: 1 } });
assert.equal(keymap.KeyZ.code, 'fire');
assert.ok(stored.get('vice-web:keymap:x64sc').includes('KeyZ'));

let prevented = false;
const fire = input.handleKeyboardEvent({ code: 'KeyZ', preventDefault: () => { prevented = true; } }, true);
assert.equal(fire.type, 'joystick');
assert.equal(fire.code, 'fire');
assert.equal(prevented, true);
assert.equal(written.length, 1);

const typed = input.handleKeyboardEvent({ code: 'KeyA', key: 'a', preventDefault: () => {} }, true);
assert.equal(typed.type, 'key');
assert.equal(typed.code, 'KeyA');
assert.equal(typed.value, 'a');
const shiftedSymbol = input.handleKeyboardEvent({ code: 'Digit8', key: '*', preventDefault: () => {} }, true);
assert.equal(shiftedSymbol.code, 'Digit8');
assert.equal(shiftedSymbol.value, '*');
const beforeRepeatWrites = written.length;
const shiftedSymbolRepeat = input.handleKeyboardEvent({ code: 'Digit8', key: '*', preventDefault: () => {} }, true);
assert.equal(shiftedSymbolRepeat, null);
assert.equal(written.length, beforeRepeatWrites);
const shiftedSymbolRelease = input.handleKeyboardEvent({ code: 'Digit8', key: '8', preventDefault: () => {} }, false);
assert.equal(shiftedSymbolRelease.code, 'Digit8');
assert.equal(shiftedSymbolRelease.value, '*');
const usQuote = input.handleKeyboardEvent({ code: 'Digit2', key: '@', shiftKey: true, preventDefault: () => {} }, true);
assert.equal(usQuote.code, '"');
assert.equal(usQuote.value, '"');
const usQuoteRelease = input.handleKeyboardEvent({ code: 'Digit2', key: '2', shiftKey: false, preventDefault: () => {} }, false);
assert.equal(usQuoteRelease.code, '"');
assert.equal(usQuoteRelease.value, '"');
let quotePrevented = false;
const ukQuote = input.handleKeyboardEvent({ code: 'Digit2', key: '"', preventDefault: () => { quotePrevented = true; } }, true);
assert.equal(ukQuote.code, '"');
assert.equal(ukQuote.value, '"');
assert.equal(quotePrevented, true);
const ukQuoteRelease = input.handleKeyboardEvent({ code: 'Digit2', key: '2', preventDefault: () => {} }, false);
assert.equal(ukQuoteRelease.code, '"');
assert.equal(ukQuoteRelease.value, '"');
const ukAt = input.handleKeyboardEvent({ code: 'Quote', key: '@', preventDefault: () => {} }, true);
assert.equal(ukAt.code, '@');
assert.equal(ukAt.value, '@');
const ukAtRelease = input.handleKeyboardEvent({ code: 'Quote', key: "'", preventDefault: () => {} }, false);
assert.equal(ukAtRelease.code, '@');
assert.equal(ukAtRelease.value, '@');

const paste = input.handlePaste('10 PRINT "VICE"');
assert.equal(paste.type, 'paste');
const pointer = input.handlePointer('down', { clientX: 12, clientY: 34, pointerId: 5 });
assert.equal(pointer.value.x, 12);
const touch = input.handleTouchControl('up', true, 2);
assert.equal(touch.source, 'touch');
const space = input.handleKeyboardEvent({ code: 'Space', preventDefault: () => {} }, true);
assert.equal(space.type, 'key');
assert.equal(space.code, 'SPACE');
const cursor = input.handleKeyboardEvent({ code: 'ArrowLeft', key: 'ArrowLeft', preventDefault: () => {} }, true);
assert.equal(cursor.type, 'key');
assert.equal(cursor.code, 'CURSOR_LEFT');
const ignored = input.handleKeyboardEvent({ code: 'Space', target: { tagName: 'input', type: 'text' } }, true);
assert.equal(ignored, null);

const keyboardJoystickEvents = [];
const keyboardJoystick = createViceWebInputController({
    machine: 'x64sc',
    gamepadEnabled: false,
    gamepadPort: 1,
    writer: (event) => keyboardJoystickEvents.push(event)
});
assert.equal(keyboardJoystick.status().keyboardJoystickEnabled, true);
let numpadPrevented = false;
const diagonal = keyboardJoystick.handleKeyboardEvent({ code: 'Numpad7', key: '7', preventDefault: () => { numpadPrevented = true; } }, true);
assert.equal(diagonal.code, 'up');
assert.equal(numpadPrevented, true);
assert.deepEqual(keyboardJoystickEvents.map((event) => [event.code, event.pressed, event.port]), [
    ['up', true, 1],
    ['left', true, 1]
]);
keyboardJoystick.handleKeyboardEvent({ code: 'Numpad8', key: '8', preventDefault: () => {} }, true);
assert.equal(keyboardJoystickEvents.length, 2, 'overlapping up direction is not pressed twice');
keyboardJoystick.handleKeyboardEvent({ code: 'Numpad7', key: '7', preventDefault: () => {} }, false);
assert.deepEqual(keyboardJoystickEvents.at(-1), {
    type: 'joystick',
    code: 'left',
    pressed: false,
    port: 1,
    value: 0,
    source: 'keyboard'
});
keyboardJoystick.handleKeyboardEvent({ code: 'Numpad8', key: '8', preventDefault: () => {} }, false);
assert.equal(keyboardJoystickEvents.at(-1).code, 'up');
assert.equal(keyboardJoystickEvents.at(-1).pressed, false);
keyboardJoystick.handleKeyboardEvent({ code: 'Numpad0', key: '0', preventDefault: () => {} }, true);
assert.equal(keyboardJoystickEvents.at(-1).code, 'fire');
keyboardJoystick.handleKeyboardEvent({ code: 'Numpad0', key: '0', preventDefault: () => {} }, false);
const ignoredNumpad = keyboardJoystick.handleKeyboardEvent({ code: 'Numpad6', key: '6', target: { tagName: 'textarea' } }, true);
assert.equal(ignoredNumpad, null);
keyboardJoystick.setGamepadEnabled(true);
assert.equal(keyboardJoystick.status().keyboardJoystickEnabled, true);
const numpadWithGamepad = keyboardJoystick.handleKeyboardEvent({ code: 'Numpad8', key: '8', preventDefault: () => {} }, true);
assert.equal(numpadWithGamepad.type, 'joystick');
assert.equal(numpadWithGamepad.code, 'up');
keyboardJoystick.handleKeyboardEvent({ code: 'Numpad8', key: '8', preventDefault: () => {} }, false);

const customizedNumpad = createViceWebInputController({ gamepadEnabled: false });
customizedNumpad.configureKeymap({ Numpad8: { type: 'key', code: 'F1', value: '' } }, { persist: false });
const customizedNumpadEvent = customizedNumpad.handleKeyboardEvent({ code: 'Numpad8', key: '8', preventDefault: () => {} }, true);
assert.equal(customizedNumpadEvent.type, 'key', 'explicit user keymap entries retain precedence over the default numpad joystick');
assert.equal(customizedNumpadEvent.code, 'F1');
customizedNumpad.handleKeyboardEvent({ code: 'Numpad8', key: '8', preventDefault: () => {} }, false);

const focusListeners = new Map();
const focusTarget = {
    addEventListener: (type, listener) => focusListeners.set(type, listener),
    removeEventListener: (type, listener) => {
        if (focusListeners.get(type) === listener) focusListeners.delete(type);
    }
};
keyboardJoystick.setGamepadEnabled(false);
keyboardJoystick.attach(focusTarget);
focusListeners.get('keydown')({ code: 'Numpad9', key: '9', preventDefault: () => {} });
assert.deepEqual(keyboardJoystickEvents.slice(-2).map((event) => [event.code, event.pressed]), [['up', true], ['right', true]]);
focusListeners.get('blur')();
assert.deepEqual(keyboardJoystickEvents.slice(-2).map((event) => [event.code, event.pressed]), [['up', false], ['right', false]]);
keyboardJoystick.detach();

const gamepad = input.pollGamepads([{ index: 0, id: 'pad', connected: true, buttons: [{ pressed: true, value: 1 }], axes: [0, -0.8] }]);
assert.equal(gamepad.length, 2);
assert.deepEqual(gamepad.map((event) => event.code).sort(), ['fire', 'up']);
assert.equal(input.pollGamepads([{ index: 0, id: 'pad', connected: true, buttons: [{ pressed: true, value: 1 }], axes: [0, -0.8] }]).length, 0);
assert.equal(input.status().gamepads[0].id, 'pad');
const beforeGamepadDisable = written.length;
assert.equal(input.setGamepadEnabled(false).keyboardJoystickEnabled, true);
assert.deepEqual(written.slice(beforeGamepadDisable).map((event) => [event.code, event.pressed, event.source]).sort(), [
    ['fire', false, 'gamepad'],
    ['up', false, 'gamepad']
]);
input.setGamepadEnabled(true);
assert.equal(input.setGamepadPort(1).gamepadPort, 1);
assert.equal(input.toggleSwapPorts().swapPorts, true);
const swapped = input.handleTouchControl('fire', true, 1);
assert.equal(swapped.port, 2);
assert.ok(input.resetKeymap().Space);

console.log('input controls tests passed');
