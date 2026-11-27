import assert from 'node:assert/strict';
import { createViceEmulator } from './runtime-api.mjs';
import { createViceWebAppShell } from './app-shell.mjs';

class FakeElement {
    constructor(tag = 'div') {
        this.tag = tag;
        this.innerHTML = '';
        this.textContent = '';
        this.value = '';
        this.title = '';
        this.dataset = {};
        this.disabled = false;
        this.checked = false;
        this.hidden = false;
        this.files = [];
        this.focusCount = 0;
        this.lastFocusOptions = null;
        this.listeners = new Map();
        this.children = new Map();
    }
    querySelector(selector) {
        if (!this.children.has(selector)) {
            this.children.set(selector, new FakeElement(selector));
        }
        return this.children.get(selector);
    }
    addEventListener(type, handler) {
        this.listeners.set(type, handler);
    }
    removeEventListener(type, handler) {
        if (this.listeners.get(type) === handler) {
            this.listeners.delete(type);
        }
    }
    setAttribute(name, value) {
        this[name] = String(value);
    }
    focus(options = null) {
        this.focusCount += 1;
        this.lastFocusOptions = options;
    }
}

function createDocumentStub() {
    const listeners = new Map();
    const wakeLocks = [];
    const location = { href: 'https://web64.test/' };
    const history = {
        state: null,
        replacements: [],
        replaceState(state, title, url) {
            this.state = state;
            this.replacements.push({ state, title, url: String(url) });
            location.href = new URL(String(url), location.href).href;
        }
    };
    const view = {
        URL,
        location,
        history,
        navigator: {
            wakeLock: {
                request: async (type) => {
                    const lock = {
                        type,
                        released: false,
                        listeners: new Map(),
                        addEventListener(event, handler) {
                            this.listeners.set(event, handler);
                        },
                        removeEventListener(event, handler) {
                            if (this.listeners.get(event) === handler) {
                                this.listeners.delete(event);
                            }
                        },
                        async release() {
                            this.released = true;
                            const handler = this.listeners.get('release');
                            if (handler) {
                                handler();
                            }
                        }
                    };
                    wakeLocks.push(lock);
                    return lock;
                }
            }
        },
        addEventListener: () => {},
        setTimeout: (callback) => {
            callback();
            return 1;
        },
        clearTimeout: () => {},
        requestAnimationFrame: () => 1,
        cancelAnimationFrame: () => {},
        setInterval: () => 1,
        clearInterval: () => {}
    };
    const doc = {
        defaultView: view,
        visibilityState: 'visible',
        fullscreenElement: null,
        listeners,
        addEventListener(type, handler) {
            listeners.set(type, handler);
        },
        async exitFullscreen() {
            this.fullscreenElement = null;
            const handler = listeners.get('fullscreenchange');
            if (handler) {
                handler();
            }
        }
    };
    return { doc, wakeLocks };
}

async function flushMicrotasks() {
    await Promise.resolve();
    await Promise.resolve();
}

function createStorage() {
    const values = new Map();
    return {
        getItem: (key) => values.has(String(key)) ? values.get(String(key)) : null,
        setItem: (key, value) => values.set(String(key), String(value)),
        removeItem: (key) => values.delete(String(key))
    };
}

const calls = [];
const fsFiles = new Map();
const runtime = await createViceEmulator({
    FS: {
        mkdirTree: () => {},
        writeFile: (path, bytes) => fsFiles.set(path, new Uint8Array(bytes)),
        readFile: (path) => fsFiles.get(path) || new Uint8Array()
    },
    _vice_web_select_machine: (machine) => calls.push(['machine', machine]),
    _vice_web_boot: () => calls.push(['boot']),
    _vice_web_reset: (mode) => calls.push(['reset', mode]),
    _vice_web_set_resource: (name, value) => calls.push(['resource', name, value]),
    _vice_web_attach_disk: (unit, path) => {
        calls.push(['attachDisk', unit, path]);
        return 0;
    },
    _vice_web_autostart_prg: (path, autorun) => {
        calls.push(['autostartPrg', path, autorun]);
        return 0;
    },
    _vice_web_attach_cartridge: (path) => {
        calls.push(['attachCartridge', path]);
        return 0;
    },
    _vice_web_detach_disk: (unit) => calls.push(['detachDisk', unit]),
    _vice_web_drive_led: (unit) => unit === 8 ? 700 : 0,
    _vice_web_drive_led2: () => 0,
    _vice_web_drive_track: (unit) => unit === 8 ? 18 : 0,
    _vice_web_drive_half_track: (unit) => unit === 8 ? 36 : 0,
    _vice_web_drive_sector: () => -1,
    _vice_web_drive_side: () => 0,
    _vice_web_drive_image_attached: (unit) => unit === 8 ? 1 : 0,
    _vice_web_save_snapshot: (path) => {
        calls.push(['saveSnapshot', path]);
        fsFiles.set(path, new Uint8Array([1, 2, 3]));
    },
    _vice_web_load_snapshot: (path) => calls.push(['loadSnapshot', path]),
    _vice_web_write_input: (type, code, pressed, port, value) => calls.push(['input', type, code, pressed, port, value]),
    _vice_web_set_warp_enabled: (enabled) => {
        calls.push(['warp', enabled]);
        return enabled;
    }
}, { machine: 'x64sc', persistMedia: false });
const root = new FakeElement();
const quickStateStorage = createStorage();
const shell = createViceWebAppShell({ runtime, quickStateStorage }).mount(root);
assert.equal(shell.lastState.machine, 'x64sc');
assert.ok(root.innerHTML.includes('vice-app-shell'));
assert.ok(root.innerHTML.includes('vice-titlebar'));
assert.ok(root.innerHTML.includes('vice-logo-link'));
assert.ok(root.innerHTML.includes('web64-logo.png'));
assert.ok(root.innerHTML.includes('The keyboard joystick can independently use the numeric keypad or arrow keys plus Ctrl'));
assert.ok(root.innerHTML.includes('vice-title-byline'));
assert.ok(root.innerHTML.includes('href="https://github.com/mmethodz"'));
assert.equal(root.innerHTML.includes('data-vice-boot'), false);
assert.equal(root.innerHTML.includes('data-vice-machine'), false);
assert.equal(root.innerHTML.includes('>Boot<'), false);
assert.ok(root.innerHTML.includes('class="vice-toolbar-icon" data-vice-reset'));
assert.ok(root.innerHTML.includes('class="vice-toolbar-icon" data-vice-pause'));
assert.ok(root.innerHTML.includes('aria-label="Snapshot" title="Snapshot"'));
assert.ok(root.innerHTML.includes('class="vice-help-button vice-toolbar-gap"'));
assert.ok(root.innerHTML.includes('data-vice-footer-status'));
assert.ok(root.innerHTML.includes('data-vice-screen-frame'));
assert.ok(root.innerHTML.includes('data-vice-fullscreen-exit'));
assert.ok(root.innerHTML.includes('data-vice-fullscreen-prompt'));
assert.ok(root.innerHTML.includes('data-vice-help'));
assert.ok(root.innerHTML.includes('data-vice-help-panel'));
assert.ok(root.innerHTML.includes('up to two browser controllers'));
assert.ok(root.innerHTML.includes('0 or 5 fires'));
assert.ok(root.innerHTML.includes('data-vice-keyboard-profile'));
assert.ok(root.innerHTML.includes('data-vice-keyboard-port'));
assert.ok(root.innerHTML.includes('data-vice-gamepad-port="0"'));
assert.ok(root.innerHTML.includes('data-vice-gamepad-port="1"'));
assert.ok(root.innerHTML.includes('data-vice-contact'));
assert.ok(root.innerHTML.includes('mailto:web64@siteledger.io'));
assert.ok(root.innerHTML.includes('data-vice-facebook'));
assert.ok(root.innerHTML.includes('https://www.facebook.com/groups/1724625075393927'));
assert.ok(root.innerHTML.includes('?file=https://example.com/game.prg'));
assert.ok(root.innerHTML.includes('&amp;autorun=true'));
assert.ok(root.innerHTML.includes('&amp;audio=on'));
assert.ok(root.innerHTML.includes('&amp;scanlines=false'));
assert.ok(root.innerHTML.includes('&amp;fullscreen=true'));
assert.ok(root.innerHTML.includes('&amp;joystick=2'));
assert.ok(root.innerHTML.includes('&amp;keyboard=arrows'));
assert.ok(root.innerHTML.includes('&amp;gamepad2=1'));
assert.ok(root.innerHTML.includes('accept <code>true</code>/<code>false</code> or <code>on</code>/<code>off</code>'));
assert.ok(root.innerHTML.includes('data-vice-drive-position="8"'));
assert.ok(root.innerHTML.includes('data-vice-empty-disk-download'));
assert.ok(root.innerHTML.includes('href="empty.d64"'));
assert.ok(root.innerHTML.includes('download="empty.d64"'));
assert.ok(root.innerHTML.includes('<details class="vice-panel-section vice-keyboard-panel"'));
assert.equal(root.innerHTML.includes('<details class="vice-panel-section vice-keyboard-panel" open'), false);
assert.ok(root.innerHTML.includes('data-vice-virtual-keyboard'));
assert.ok(root.innerHTML.includes('data-vice-virtual-key="RUNSTOP"'));
assert.ok(root.innerHTML.includes('data-vice-virtual-key="CBM"'));
assert.ok(root.innerHTML.includes('data-vice-virtual-key="CTRL"'));
assert.ok(root.innerHTML.includes('data-vice-virtual-combo="SHIFT_LEFT HOME"'));
assert.ok(root.innerHTML.includes('data-vice-virtual-key="CURSOR_LEFT"'));
assert.ok(root.innerHTML.includes('data-vice-virtual-shift-label="!"'));
assert.ok(root.innerHTML.includes('data-vice-virtual-key="["'));
assert.ok(root.innerHTML.includes('data-vice-virtual-key="{"'));
assert.ok(root.innerHTML.includes('data-vice-drive9-enable'));
assert.ok(root.innerHTML.includes('data-vice-program-run'));
assert.ok(root.innerHTML.includes('data-vice-program-load'));
assert.ok(root.innerHTML.includes('Run PRG'));
assert.ok(root.innerHTML.includes('Load PRG'));
assert.ok(root.innerHTML.includes('data-vice-scanlines-enable'));
assert.ok(root.innerHTML.includes('data-vice-fullscreen-wake-lock'));
assert.ok(root.innerHTML.includes('data-vice-auto-pause-hidden'));
assert.ok(root.innerHTML.includes('accept=".prg'));
assert.ok(root.innerHTML.includes('data-vice-save-state'));
assert.ok(root.innerHTML.includes('data-vice-restore-state'));
assert.ok(root.innerHTML.includes('data-vice-audio-enable'));
assert.ok(root.innerHTML.includes('data-vice-export-state'));
assert.ok(root.innerHTML.includes('data-vice-load-state-file'));
assert.equal(shell.elements.sidQuality.value, 'realtime');
assert.equal(shell.elements.scale.value, '2');
assert.equal(shell.elements.screenFrame.dataset.scaleMode, 'fixed');
assert.equal(shell.elements.helpPanel.hidden, true);
assert.equal(shell.toggleHelp(true), true);
assert.equal(shell.elements.helpPanel.hidden, false);
assert.equal(shell.elements.helpPanel.dataset.open, '1');
assert.equal(shell.toggleHelp(false), false);
assert.equal(shell.elements.helpPanel.hidden, true);
const fitShell = createViceWebAppShell({ runtime, quickStateStorage, defaultDisplayScale: 'fit' }).mount(new FakeElement());
assert.equal(fitShell.elements.scale.value, 'fit');
assert.equal(fitShell.elements.screenFrame.dataset.scaleMode, 'fit');
await shell.boot();
assert.equal(runtime.state, 'running');
assert.equal(root.listeners.has('keydown'), true);
await shell.boot();
assert.equal(calls.filter((call) => call[0] === 'boot').length, 1);
await shell.togglePause();
assert.equal(runtime.state, 'paused');
assert.equal(shell.elements.pause.dataset.paused, '1');
assert.equal(shell.elements.pause.title, 'Resume');
assert.ok(shell.elements.pause.innerHTML.includes('m8 5 11 7-11 7Z'));
await shell.togglePause();
assert.equal(runtime.state, 'running');
assert.equal(shell.elements.pause.dataset.paused, '0');
assert.equal(shell.elements.pause.title, 'Pause');
shell.sendVirtualKey('RUNSTOP', true);
shell.sendVirtualKey('RUNSTOP', false);
assert.deepEqual(calls.slice(-2), [
    ['input', 'key', 'RUNSTOP', 1, -1, ''],
    ['input', 'key', 'RUNSTOP', 0, -1, '']
]);
shell.tapVirtualCombo(['SHIFT_LEFT', 'HOME']);
assert.deepEqual(calls.slice(-4), [
    ['input', 'key', 'SHIFT_LEFT', 1, -1, ''],
    ['input', 'key', 'HOME', 1, -1, ''],
    ['input', 'key', 'HOME', 0, -1, ''],
    ['input', 'key', 'SHIFT_LEFT', 0, -1, '']
]);
const cbmButton = { dataset: { viceVirtualKey: 'CBM', viceVirtualModifier: '1' } };
shell.toggleVirtualModifier(cbmButton);
assert.equal(cbmButton.dataset.active, '1');
assert.deepEqual(calls.at(-1), ['input', 'key', 'CBM', 1, -1, '']);
shell.releaseVirtualModifiers();
assert.equal(cbmButton.dataset.active, '0');
assert.deepEqual(calls.at(-1), ['input', 'key', 'CBM', 0, -1, '']);
const numberButton = { dataset: { viceVirtualLabel: '1', viceVirtualShiftLabel: '!' }, textContent: '1' };
shell.elements.virtualKeys = [numberButton];
const shiftButton = { dataset: { viceVirtualKey: 'SHIFT_LEFT', viceVirtualModifier: '1' } };
shell.toggleVirtualModifier(shiftButton);
assert.equal(numberButton.textContent, '!');
shell.releaseVirtualModifiers();
assert.equal(numberButton.textContent, '1');
assert.equal(await shell.selectMachine('vic20'), null);
assert.equal(runtime.machine, 'x64sc');
assert.ok(shell.errors.at(-1).message.includes('not available'));
await shell.setGamepadEnabled(true);
await shell.configureJoystick({ gamepadPort: 1 });
assert.equal(runtime.readState().input.gamepadPort, 1);
assert.equal(shell.elements.gamepad0Port.value, '1');
await shell.configureGamepadRoute(0, 1);
await shell.configureGamepadRoute(1, 2);
await shell.configureJoystick({ keyboardJoystickProfile: 'arrows', keyboardJoystickPort: 1 });
assert.deepEqual(runtime.readState().input.gamepadPorts, { 0: 1, 1: 2 });
assert.equal(shell.elements.gamepad0Port.value, '1');
assert.equal(shell.elements.gamepad1Port.value, '2');
assert.equal(shell.elements.keyboardJoystickProfile.value, 'arrows');
assert.equal(shell.elements.keyboardJoystickPort.value, '1');
root.listeners.get('keydown')({ code: 'Numpad6', key: '6', target: { tagName: 'CANVAS' }, preventDefault: () => {} });
root.listeners.get('keyup')({ code: 'Numpad6', key: '6', target: { tagName: 'CANVAS' }, preventDefault: () => {} });
assert.equal(calls.slice(-2).some((call) => call[0] === 'input' && call[1] === 'joystick'), false);
root.listeners.get('keydown')({ code: 'ArrowRight', key: 'ArrowRight', target: { tagName: 'CANVAS' }, preventDefault: () => {} });
root.listeners.get('keyup')({ code: 'ArrowRight', key: 'ArrowRight', target: { tagName: 'CANVAS' }, preventDefault: () => {} });
assert.deepEqual(calls.slice(-2), [
    ['input', 'joystick', 'right', 1, 1, '1'],
    ['input', 'joystick', 'right', 0, 1, '0']
]);
await shell.swapJoystickPorts();
assert.equal(runtime.readState().input.swapPorts, false);
assert.deepEqual(runtime.readState().input.gamepadPorts, { 0: 2, 1: 1 });
assert.equal(runtime.readState().input.keyboardJoystickPort, 2);
assert.equal(shell.elements.gamepad0Port.value, '2');
await shell.applySidQuality('fastsid');
assert.equal(runtime.getResource('SidEngine'), '0');
assert.equal(runtime.getResource('SidResidSampling'), '3');
await shell.applySidQuality('balanced');
assert.equal(runtime.getResource('SidEngine'), '1');
assert.equal(runtime.getResource('SidResidSampling'), '3');
await shell.applySidQuality('accurate');
assert.equal(runtime.getResource('SidEngine'), '1');
assert.equal(runtime.getResource('SidResidSampling'), '2');
shell.elements.resourceName.value = 'SidEngine';
shell.elements.resourceValue.value = 'resid';
await shell.applyResource();
assert.equal(runtime.getResource('SidEngine'), 'resid');
await shell.setDrive9Enabled(false);
assert.deepEqual(calls.findLast((call) => call[0] === 'resource'), ['resource', 'Drive9Type', '0']);
assert.equal(runtime.loadConfiguration().drive9Enabled, false);
await shell.setDrive9Enabled(true);
assert.deepEqual(calls.findLast((call) => call[0] === 'resource'), ['resource', 'Drive9Type', '1542']);
assert.equal(runtime.loadConfiguration().drive9Enabled, true);
shell.elements.programRun.files = [{ name: 'runner.prg', bytes: new Uint8Array([1, 8, 0, 0]) }];
let actionStart = calls.length;
await shell.elements.programRun.listeners.get('change')();
let autostartCall = calls.findLast((call) => call[0] === 'autostartPrg');
assert.ok(autostartCall[1].endsWith('runner.prg'));
assert.equal(autostartCall[2], 1);
let actionCalls = calls.slice(actionStart);
assert.deepEqual(actionCalls.filter((call) => call[0] === 'warp'), [['warp', 0]]);
assert.deepEqual(actionCalls.find((call) => call[0] === 'resource' && call[1] === 'AutostartWarp'), ['resource', 'AutostartWarp', '1']);
assert.ok(actionCalls.findIndex((call) => call[0] === 'warp' && call[1] === 0) < actionCalls.findIndex((call) => call[0] === 'autostartPrg'));
assert.ok(actionCalls.findIndex((call) => call[0] === 'resource' && call[1] === 'AutostartWarp') < actionCalls.findIndex((call) => call[0] === 'autostartPrg'));
shell.elements.programLoad.files = [{ name: 'loader.prg', bytes: new Uint8Array([1, 8, 0, 0]) }];
actionStart = calls.length;
await shell.elements.programLoad.listeners.get('change')();
autostartCall = calls.findLast((call) => call[0] === 'autostartPrg');
assert.ok(autostartCall[1].endsWith('loader.prg'));
assert.equal(autostartCall[2], 0);
actionCalls = calls.slice(actionStart);
assert.deepEqual(actionCalls.filter((call) => call[0] === 'warp'), [['warp', 0]]);
assert.deepEqual(actionCalls.find((call) => call[0] === 'resource' && call[1] === 'AutostartWarp'), ['resource', 'AutostartWarp', '1']);
const launchFetches = [];
const { doc: launchDoc } = createDocumentStub();
launchDoc.defaultView.location.href = 'https://web64.test/?file=https://example.com/games/intro.prg';
launchDoc.defaultView.fetch = async (url) => {
    launchFetches.push(url);
    return {
        ok: true,
        status: 200,
        url,
        headers: { get: () => '' },
        arrayBuffer: async () => new Uint8Array([1, 8, 0, 0]).buffer
    };
};
const launchShell = createViceWebAppShell({ runtime, quickStateStorage, document: launchDoc }).mount(new FakeElement());
actionStart = calls.length;
await launchShell.applyLaunchOptions({ file: 'https://example.com/games/intro.prg', autorun: 'false', audio: 'true', warp: 'true', joystick: '1' });
assert.deepEqual(launchFetches, ['https://example.com/games/intro.prg']);
actionCalls = calls.slice(actionStart);
assert.deepEqual(actionCalls.filter((call) => call[0] === 'warp'), [['warp', 0]]);
assert.deepEqual(actionCalls.find((call) => call[0] === 'resource' && call[1] === 'AutostartWarp'), ['resource', 'AutostartWarp', '1']);
autostartCall = calls.findLast((call) => call[0] === 'autostartPrg');
assert.ok(autostartCall[1].endsWith('intro.prg'));
assert.equal(autostartCall[2], 0);
assert.equal(runtime.captureAudioStatus().unlocked, true);
assert.equal(launchShell.elements.audioEnable.checked, true);
assert.equal(runtime.readState().input.gamepadEnabled, true);
assert.equal(runtime.readState().input.gamepadPort, 1);
await launchShell.applyLaunchOptions({ audio: 'false' });
assert.equal(runtime.captureAudioStatus().active, false);
assert.equal(launchShell.elements.audioEnable.checked, false);
let launchFullscreenBlocked = true;
let launchFullscreenRequests = 0;
launchShell.elements.screenFrame.requestFullscreen = async () => {
    launchFullscreenRequests += 1;
    if (launchFullscreenBlocked) {
        throw new Error('fullscreen requires activation');
    }
    launchDoc.fullscreenElement = launchShell.elements.screenFrame;
    const handler = launchDoc.listeners.get('fullscreenchange');
    if (handler) {
        handler();
    }
};
await launchShell.applyLaunchOptions({ scanlines: 'off', fullscreen: 'on' });
assert.equal(runtime.loadConfiguration().scanlinesEnabled, false);
assert.equal(launchShell.elements.scanlinesEnable.checked, false);
assert.equal(launchFullscreenRequests, 1);
assert.equal(launchShell.pendingFullscreenActivation, true);
assert.equal(launchShell.elements.screenFrame.dataset.fullscreenPending, '1');
launchFullscreenBlocked = false;
launchShell.elements.screenFrame.listeners.get('mousedown')({ type: 'mousedown' });
await flushMicrotasks();
assert.equal(launchFullscreenRequests, 2);
assert.equal(launchDoc.fullscreenElement, launchShell.elements.screenFrame);
assert.equal(launchShell.pendingFullscreenActivation, false);
assert.equal(launchShell.elements.screenFrame.dataset.fullscreenPending, '0');
assert.equal(launchShell.elements.screen.focusCount, 1);
assert.deepEqual(launchShell.elements.screen.lastFocusOptions, { preventScroll: true });
launchDoc.defaultView.fetch = async (url) => {
    launchFetches.push(url);
    return {
        ok: true,
        status: 200,
        url: 'https://cdn.example.com/download',
        headers: { get: () => '' },
        arrayBuffer: async () => new Uint8Array([1, 2, 3]).buffer
    };
};
launchDoc.defaultView.location.href = 'https://web64.test/?file=https://example.com/images/demo.d64&autorun=false&joystick=2';
await launchShell.applyLaunchOptions({ file: 'https://example.com/images/demo.d64', autorun: 'false' });
assert.deepEqual(calls.findLast((call) => call[0] === 'attachDisk'), ['attachDisk', 8, runtime.mediaAttachments.find((item) => item.name === 'demo.d64').path]);
assert.equal(runtime.mediaAttachments.find((item) => item.name === 'demo.d64').kind, 'disk');
actionStart = calls.length;
await launchShell.applyLaunchOptions({ file: 'https://example.com/images/autorun.d64', autorun: 'true' });
actionCalls = calls.slice(actionStart);
assert.ok(actionCalls.findIndex((call) => call[0] === 'attachDisk') < actionCalls.findIndex((call) => call[0] === 'input' && call[1] === 'paste'));
assert.deepEqual(actionCalls.find((call) => call[0] === 'input' && call[1] === 'paste'), ['input', 'paste', 'paste', 1, -1, 'load"*",8,1\nrun\n']);
await launchShell.importFiles([{ name: 'local.d64', bytes: new Uint8Array([4, 5, 6]) }], { kind: 'disk', unit: 8 });
let cleanedLaunchUrl = new URL(launchDoc.defaultView.location.href);
assert.equal(cleanedLaunchUrl.searchParams.has('file'), false);
assert.equal(cleanedLaunchUrl.searchParams.has('autorun'), false);
assert.equal(cleanedLaunchUrl.searchParams.get('joystick'), '2');
launchDoc.defaultView.fetch = async (url) => {
    launchFetches.push(url);
    return {
        ok: true,
        status: 200,
        url,
        headers: { get: () => '' },
        arrayBuffer: async () => new Uint8Array(174848).buffer
    };
};
launchDoc.defaultView.location.href = 'https://web64.test/?file=https://archive.org/download/C64RomCollectionByGhostware/Vengeance%20%28Europe%29.D64&autorun=false&warp=true#play';
await launchShell.applyLaunchOptions({ file: 'https://archive.org/download/C64RomCollectionByGhostware/Vengeance%20%28Europe%29.D64', autorun: 'false' });
assert.equal(launchFetches.at(-1), 'https://cors.archive.org/cors/C64RomCollectionByGhostware/Vengeance%20%28Europe%29.D64');
const archiveAttachment = runtime.mediaAttachments.find((item) => item.name === 'Vengeance (Europe).D64');
assert.equal(archiveAttachment.kind, 'disk');
assert.equal(archiveAttachment.unit, 8);
await launchShell.ejectDrive(8);
cleanedLaunchUrl = new URL(launchDoc.defaultView.location.href);
assert.equal(cleanedLaunchUrl.searchParams.has('file'), false);
assert.equal(cleanedLaunchUrl.searchParams.has('autorun'), false);
assert.equal(cleanedLaunchUrl.searchParams.get('warp'), 'true');
assert.equal(cleanedLaunchUrl.hash, '#play');
await shell.setScanlinesEnabled(false);
assert.deepEqual(calls.slice(-2), [
    ['resource', 'VICIIPALScanLineShade', '0'],
    ['resource', 'VICIIFilter', '0']
]);
assert.equal(runtime.loadConfiguration().scanlinesEnabled, false);
assert.equal(runtime.loadConfiguration().VICIIFilter, '0');
assert.equal(runtime.getResource('VICIIFilter'), '0');
shell.syncDisplayControls({ configuration: {}, resources: { VICIIPALScanLineShade: '0' } });
assert.equal(shell.elements.scanlinesEnable.checked, false);
shell.syncDisplayControls({ configuration: {}, resources: { VICIIFilter: '0' } });
assert.equal(shell.elements.scanlinesEnable.checked, false);
shell.syncDisplayControls({ configuration: { scanlinesEnabled: true }, resources: { VICIIPALScanLineShade: '0' } });
assert.equal(shell.elements.scanlinesEnable.checked, true);
await shell.setScanlinesEnabled(true);
assert.deepEqual(calls.slice(-2), [
    ['resource', 'VICIIPALScanLineShade', '750'],
    ['resource', 'VICIIFilter', '1']
]);
assert.equal(runtime.loadConfiguration().scanlinesEnabled, true);
assert.equal(runtime.loadConfiguration().VICIIFilter, '1');
assert.equal(runtime.getResource('VICIIFilter'), '1');
runtime.attachDiskImage(8, '/vice/user/media/demo.d64', 'demo.d64');
shell.refresh();
assert.equal(shell.elements.drive8Name.textContent, 'demo.d64');
assert.equal(shell.elements.drive8Led.dataset.active, '1');
assert.equal(shell.elements.drive8Led.textContent, 'READ');
assert.equal(shell.elements.drive8Position.textContent, 'T18 S--');
assert.ok(shell.elements.footerStatus.textContent.includes('D8 read T18 S--'));
await shell.ejectDrive(8);
assert.deepEqual(calls.findLast((call) => call[0] === 'detachDisk'), ['detachDisk', 8]);
await shell.setAudioEnabled(true);
assert.equal(runtime.captureAudioStatus().unlocked, true);
assert.equal(shell.elements.audioEnable.checked, true);
await shell.setAudioEnabled(false);
assert.equal(runtime.captureAudioStatus().active, false);
assert.equal(shell.elements.audioEnable.checked, false);
assert.equal(shell.elements.fullscreenWakeLockEnable.checked, true);
assert.equal(shell.elements.autoPauseHiddenEnable.checked, true);
const policyLaunchOrder = [];
const policyLaunchRuntime = {
    readState: () => ({ lifecycle: 'running', mediaAttachments: [] }),
    reportError: (error) => ({ message: String(error?.message || error) })
};
const policyLaunchShell = createViceWebAppShell({ runtime: policyLaunchRuntime, quickStateStorage: null });
policyLaunchShell.elements = {};
policyLaunchShell.refresh = () => {};
policyLaunchShell.loadMediaUrl = async (file) => {
    policyLaunchOrder.push(['file', file]);
    return { kind: 'disk', name: 'greedy-ghost.d64' };
};
policyLaunchShell.requestLaunchFullscreen = async () => {
    policyLaunchOrder.push(['fullscreen']);
    return false;
};
policyLaunchShell.setAudioEnabled = (enabled) => {
    policyLaunchOrder.push(['audio', enabled]);
    return new Promise(() => {});
};
const combinedLaunch = policyLaunchShell.applyLaunchOptions(new URLSearchParams(
    'file=https%3A%2F%2Fweb64.nofs.ai%2Fgreedy-ghost.d64&audio=on&fullscreen=on'
));
const combinedLaunchResult = await Promise.race([
    combinedLaunch.then(() => 'completed'),
    new Promise((resolve) => setTimeout(() => resolve('blocked'), 30))
]);
assert.equal(combinedLaunchResult, 'completed');
assert.deepEqual(policyLaunchOrder, [
    ['audio', true],
    ['fullscreen'],
    ['file', 'https://web64.nofs.ai/greedy-ghost.d64']
]);
await shell.saveQuickState();
assert.deepEqual(calls.findLast((call) => call[0] === 'saveSnapshot'), ['saveSnapshot', '/vice/state/quick.vsf']);
assert.ok(quickStateStorage.getItem('vice:web:quick-state').includes('quick.vsf'));
shell.quickStateRecord = null;
await shell.restoreQuickState();
assert.deepEqual(calls.findLast((call) => call[0] === 'loadSnapshot'), ['loadSnapshot', '/vice/state/quick.vsf']);
await shell.reset('power');
assert.deepEqual(calls.findLast((call) => call[0] === 'reset'), ['reset', 1]);

const { doc, wakeLocks } = createDocumentStub();
const mobileShell = createViceWebAppShell({ runtime, quickStateStorage, document: doc }).mount(new FakeElement());
mobileShell.elements.screenFrame.requestFullscreen = async () => {
    doc.fullscreenElement = mobileShell.elements.screenFrame;
    const handler = doc.listeners.get('fullscreenchange');
    if (handler) {
        handler();
    }
};
await mobileShell.toggleFullscreen();
await flushMicrotasks();
assert.equal(wakeLocks.length, 1);
assert.equal(wakeLocks[0].type, 'screen');
assert.equal(mobileShell.wakeLock, wakeLocks[0]);
await mobileShell.exitFullscreen();
await flushMicrotasks();
assert.equal(wakeLocks[0].released, true);
assert.equal(mobileShell.wakeLock, null);
await mobileShell.toggleFullscreen();
await flushMicrotasks();
assert.equal(wakeLocks.length, 2);
doc.visibilityState = 'hidden';
doc.listeners.get('visibilitychange')();
await flushMicrotasks();
assert.equal(wakeLocks[1].released, true);
assert.equal(runtime.state, 'paused');
assert.equal(mobileShell.autoPausedForVisibility, true);
doc.visibilityState = 'visible';
doc.listeners.get('visibilitychange')();
await flushMicrotasks();
assert.equal(wakeLocks.length, 3);
assert.equal(runtime.state, 'running');
assert.equal(mobileShell.autoPausedForVisibility, false);
await mobileShell.setFullscreenWakeLockEnabled(false);
assert.equal(runtime.loadConfiguration().fullscreenWakeLockEnabled, false);
assert.equal(mobileShell.elements.fullscreenWakeLockEnable.checked, false);
await mobileShell.setAutoPauseOnHiddenEnabled(false);
assert.equal(runtime.loadConfiguration().autoPauseOnHiddenEnabled, false);
assert.equal(mobileShell.elements.autoPauseHiddenEnable.checked, false);
console.log('app shell tests passed');
