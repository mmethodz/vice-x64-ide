import { inferMediaKind } from './media-persistence.mjs';

const WEB64_LOGO_URL = new URL('web64-logo.png', globalThis.location?.href || 'http://localhost/').href;
const TOOLBAR_ICONS = Object.freeze({
    reset: '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M3 12a9 9 0 1 0 2.64-6.36L3 8"></path><path d="M3 3v5h5"></path></svg>',
    pause: '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><rect x="6" y="4" width="4" height="16" rx="1"></rect><rect x="14" y="4" width="4" height="16" rx="1"></rect></svg>',
    play: '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="m8 5 11 7-11 7Z"></path></svg>',
    snapshot: '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M20 7h-5l-2-3H9L7 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2Z"></path><circle cx="12" cy="13" r="3"></circle></svg>',
    save: '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2Z"></path><path d="M17 21v-8H7v8"></path><path d="M7 3v5h8"></path></svg>',
    load: '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path><path d="m7 10 5 5 5-5"></path><path d="M12 15V3"></path></svg>',
    settings: '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><line x1="21" x2="14" y1="4" y2="4"></line><line x1="10" x2="3" y1="4" y2="4"></line><line x1="21" x2="12" y1="12" y2="12"></line><line x1="8" x2="3" y1="12" y2="12"></line><line x1="21" x2="16" y1="20" y2="20"></line><line x1="12" x2="3" y1="20" y2="20"></line><line x1="14" x2="14" y1="2" y2="6"></line><line x1="8" x2="8" y1="10" y2="14"></line><line x1="16" x2="16" y1="18" y2="22"></line></svg>',
    fullscreen: '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M8 3H5a2 2 0 0 0-2 2v3"></path><path d="M21 8V5a2 2 0 0 0-2-2h-3"></path><path d="M3 16v3a2 2 0 0 0 2 2h3"></path><path d="M16 21h3a2 2 0 0 0 2-2v-3"></path></svg>',
    help: '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><circle cx="12" cy="12" r="10"></circle><path d="M9.09 9a3 3 0 1 1 5.82 1c0 2-3 2-3 4"></path><path d="M12 17h.01"></path></svg>',
    mail: '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><rect x="3" y="5" width="18" height="14" rx="2"></rect><path d="m3 7 9 6 9-6"></path></svg>'
});

function toolbarIcon(name) {
    return TOOLBAR_ICONS[name] || '';
}

export class ViceWebAppShell {
    constructor(options = {}) {
        if (!options.runtime) {
            throw new TypeError('app shell requires a runtime');
        }
        this.runtime = options.runtime;
        this.document = options.document || (typeof document !== 'undefined' ? document : null);
        this.root = options.root || null;
        this.elements = {};
        this.status = 'created';
        this.actionErrorMessage = '';
        this.lastState = null;
        this.errors = [];
        this.frameLoopHandle = null;
        this.audioLoopHandle = null;
        this.gamepadEnabled = false;
        this.quickStateRecord = null;
        this.quickStateStorageKey = options.quickStateStorageKey || 'vice:web:quick-state';
        this.quickStateStorage = options.quickStateStorage === undefined ? this.browserStorage() : options.quickStateStorage;
        this.defaultDisplayScale = options.defaultDisplayScale === undefined ? '2' : String(options.defaultDisplayScale);
        this.fullscreenHideTimer = null;
        this.preFullscreenScale = null;
        this.wakeLock = null;
        this.wakeLockReleaseHandler = null;
        this.pendingFullscreenActivation = false;
        this.pendingFullscreenListeners = [];
        this.fullscreenRequestInFlight = false;
        this.launchAudioPreference = null;
        this.pendingAudioActivation = false;
        this.pendingAudioListeners = [];
        this.launchAudioRequestInFlight = false;
        this.fullscreenWakeLockEnabled = options.fullscreenWakeLockEnabled !== false;
        this.autoPauseOnHiddenEnabled = options.autoPauseOnHiddenEnabled !== false;
        this.autoPausedForVisibility = false;
        this.launchMediaAttachment = null;
        this.virtualModifiers = new Map();
        this.activeVirtualPointers = new Map();
        this.shiftedNumberLabels = Object.freeze({
            '1': '!',
            '2': '"',
            '3': '#',
            '4': '$',
            '5': '%',
            '6': '&',
            '7': "'",
            '8': '(',
            '9': ')'
        });
    }

    browserStorage() {
        const view = this.document && this.document.defaultView ? this.document.defaultView : globalThis;
        try {
            return view && view.localStorage ? view.localStorage : null;
        } catch {
            return null;
        }
    }

    mount(root = this.root) {
        if (!root) {
            throw new TypeError('app shell requires a root element');
        }
        this.root = root;
        root.innerHTML = this.renderMarkup();
        const queryAll = (selector) => typeof root.querySelectorAll === 'function'
            ? Array.from(root.querySelectorAll(selector))
            : [root.querySelector(selector)].filter(Boolean);
        this.elements = {
            machine: root.querySelector('[data-vice-machine]'),
            boot: root.querySelector('[data-vice-boot]'),
            reset: root.querySelector('[data-vice-reset]'),
            pause: root.querySelector('[data-vice-pause]'),
            saveState: queryAll('[data-vice-save-state]'),
            restoreState: queryAll('[data-vice-restore-state]'),
            settings: root.querySelector('[data-vice-settings]'),
            fullscreen: root.querySelector('[data-vice-fullscreen]'),
            fullscreenPrompt: root.querySelector('[data-vice-fullscreen-prompt]'),
            help: root.querySelector('[data-vice-help]'),
            helpPanel: root.querySelector('[data-vice-help-panel]'),
            helpClose: root.querySelector('[data-vice-help-close]'),
            media: root.querySelector('[data-vice-media]'),
            drive8: root.querySelector('[data-vice-drive-media="8"]'),
            drive9: root.querySelector('[data-vice-drive-media="9"]'),
            drive8Name: root.querySelector('[data-vice-drive-name="8"]'),
            drive9Name: root.querySelector('[data-vice-drive-name="9"]'),
            drive8Led: root.querySelector('[data-vice-drive-led="8"]'),
            drive9Led: root.querySelector('[data-vice-drive-led="9"]'),
            drive8Position: root.querySelector('[data-vice-drive-position="8"]'),
            drive9Position: root.querySelector('[data-vice-drive-position="9"]'),
            drive8Eject: root.querySelector('[data-vice-drive-eject="8"]'),
            drive9Eject: root.querySelector('[data-vice-drive-eject="9"]'),
            drive9Enable: root.querySelector('[data-vice-drive9-enable]'),
            driveSwap: root.querySelector('[data-vice-drive-swap]'),
            emptyDiskDownload: root.querySelector('[data-vice-empty-disk-download]'),
            programRun: root.querySelector('[data-vice-program-run]'),
            programLoad: root.querySelector('[data-vice-program-load]'),
            cartridgeRow: root.querySelector('[data-vice-cartridge-row]'),
            cartridgeName: root.querySelector('[data-vice-cartridge-name]'),
            cartridgeEject: root.querySelector('[data-vice-cartridge-eject]'),
            warpEnable: root.querySelector('[data-vice-warp-enable]'),
            virtualKeys: queryAll('[data-vice-virtual-key], [data-vice-virtual-combo]'),
            scale: root.querySelector('[data-vice-scale]'),
            audioEnable: root.querySelector('[data-vice-audio-enable]'),
            audioMute: root.querySelector('[data-vice-audio-mute]'),
            audioVolume: root.querySelector('[data-vice-audio-volume]'),
            sidQuality: root.querySelector('[data-vice-sid-quality]'),
            scanlinesEnable: root.querySelector('[data-vice-scanlines-enable]'),
            fullscreenWakeLockEnable: root.querySelector('[data-vice-fullscreen-wake-lock]'),
            autoPauseHiddenEnable: root.querySelector('[data-vice-auto-pause-hidden]'),
            gamepadEnable: root.querySelector('[data-vice-gamepad-enable]'),
            joystickPort: root.querySelector('[data-vice-joystick-port]'),
            gamepad0Port: root.querySelector('[data-vice-gamepad-port="0"]'),
            gamepad1Port: root.querySelector('[data-vice-gamepad-port="1"]'),
            keyboardJoystickProfile: root.querySelector('[data-vice-keyboard-profile]'),
            keyboardJoystickPort: root.querySelector('[data-vice-keyboard-port]'),
            swapPorts: root.querySelector('[data-vice-swap-ports]'),
            exportState: root.querySelector('[data-vice-export-state]'),
            loadStateFile: root.querySelector('[data-vice-load-state-file]'),
            resourceName: root.querySelector('[data-vice-resource-name]'),
            resourceValue: root.querySelector('[data-vice-resource-value]'),
            resourceApply: root.querySelector('[data-vice-resource-apply]'),
            diagnostics: root.querySelector('[data-vice-diagnostics]'),
            status: root.querySelector('[data-vice-status]'),
            footerStatus: root.querySelector('[data-vice-footer-status]'),
            screen: root.querySelector('[data-vice-screen]'),
            screenFrame: root.querySelector('[data-vice-screen-frame]'),
            fullscreenExit: root.querySelector('[data-vice-fullscreen-exit]'),
            drawer: root.querySelector('[data-vice-media-drawer]')
        };
        this.bindEvents();
        this.refresh();
        return this;
    }

    renderVirtualKeyboardMarkup() {
        const row = (keys, columns = keys.length) => `
        <div class="vice-key-row" style="--vice-key-columns: ${columns}">
          ${keys.map((key) => this.renderVirtualKey(key)).join('')}
        </div>`;
        return `
      <details class="vice-panel-section vice-keyboard-panel" aria-label="On-screen keyboard">
        <summary class="vice-section-heading">Keyboard</summary>
        <div class="vice-keyboard" data-vice-virtual-keyboard>
          ${row([
            { label: 'RUN/STOP', code: 'RUNSTOP' },
            { label: 'C=', code: 'CBM', modifier: true },
            { label: 'CTRL', code: 'CTRL', modifier: true },
            { label: 'SHIFT', code: 'SHIFT_LEFT', modifier: true }
          ], 4)}
          ${row([
            { label: 'CLR', combo: ['SHIFT_LEFT', 'HOME'] },
            { label: 'HOME', code: 'HOME' },
            { label: 'DEL', code: 'DEL' },
            { label: 'RETURN', code: 'RETURN' }
          ], 4)}
          ${row('1234567890'.split('').map((value) => ({ label: value, code: value, shiftLabel: this.shiftedNumberLabels[value] })), 10)}
          ${row(['"', '$', ':', ';', ',', '.', '/', '?', '*', '=', '+', '-', '[', ']', '{', '}'].map((value) => ({ label: value, code: value, value })), 16)}
          ${row('QWERTYUIOP'.split('').map((value) => ({ label: value, code: value })), 10)}
          ${row('ASDFGHJKL'.split('').map((value) => ({ label: value, code: value })), 9)}
          ${row('ZXCVBNM'.split('').map((value) => ({ label: value, code: value })), 7)}
          ${row([
            { label: 'SPACE', code: 'SPACE', value: ' ' }
          ], 1)}
          ${row([
            { label: 'LEFT', code: 'CURSOR_LEFT' },
            { label: 'RIGHT', code: 'CURSOR_RIGHT' },
            { label: 'UP', code: 'CURSOR_UP' },
            { label: 'DOWN', code: 'CURSOR_DOWN' }
          ], 4)}
          ${row(['F1', 'F3', 'F5', 'F7'].map((value) => ({ label: value, code: value })), 4)}
        </div>
      </details>`;
    }

    renderVirtualKey(key) {
        const classes = ['vice-key', key.className].filter(Boolean).join(' ');
        const labelAttribute = ` data-vice-virtual-label="${escapeHtml(key.label)}"`;
        const shiftLabelAttribute = key.shiftLabel === undefined ? '' : ` data-vice-virtual-shift-label="${escapeHtml(key.shiftLabel)}"`;
        const valueAttribute = key.value === undefined ? '' : ` data-vice-virtual-value="${escapeHtml(key.value)}"`;
        const modifierAttribute = key.modifier ? ' data-vice-virtual-modifier="1"' : '';
        const comboAttribute = Array.isArray(key.combo) && key.combo.length
            ? ` data-vice-virtual-combo="${escapeHtml(key.combo.join(' '))}"`
            : ` data-vice-virtual-key="${escapeHtml(key.code)}"`;
        return `<button type="button" class="${classes}"${comboAttribute}${labelAttribute}${shiftLabelAttribute}${valueAttribute}${modifierAttribute}>${escapeHtml(key.label)}</button>`;
    }

    renderMarkup() {
        const scaleOptions = [
            ['fit', 'Fit'],
            ['1', '1x'],
            ['2', '2x'],
            ['3', '3x']
        ].map(([value, label]) => `<option value="${value}"${String(this.defaultDisplayScale) === value ? ' selected' : ''}>${label}</option>`).join('');
        return `
<section class="vice-app-shell" data-vice-shell>
  <header class="vice-titlebar">
    <div class="vice-title"><a class="vice-logo-link" href="./" aria-label="Web64"><img src="${escapeHtml(WEB64_LOGO_URL)}" alt="Web64"></a><span class="vice-title-byline">by <a href="https://github.com/mmethodz" target="_blank" rel="noopener noreferrer">Mika Jussila</a></span></div>
    <a class="vice-ide-link" href="./ide/" aria-label="Open Web64 IDE" title="C compiler, assembler and build system">
      <span class="vice-ide-link-label">Open Web64 IDE <span aria-hidden="true">&rarr;</span></span>
      <span class="vice-ide-link-description">C compiler, assembler &amp; build system</span>
    </a>
    <div class="vice-run-status" data-vice-status>Created</div>
  </header>
  <nav class="vice-toolbar" aria-label="Emulator controls">
    <button type="button" class="vice-toolbar-icon" data-vice-reset aria-label="Reset" title="Reset">${toolbarIcon('reset')}</button>
    <button type="button" class="vice-toolbar-icon" data-vice-pause aria-label="Pause" title="Pause">${toolbarIcon('pause')}</button>
    <details class="vice-menu">
      <summary class="vice-toolbar-icon" aria-label="Snapshot" title="Snapshot">${toolbarIcon('snapshot')}</summary>
      <button type="button" class="vice-toolbar-icon vice-menu-icon" data-vice-save-state aria-label="Quick Save" title="Quick Save">${toolbarIcon('save')}</button>
      <button type="button" class="vice-toolbar-icon vice-menu-icon" data-vice-restore-state aria-label="Quick Load" title="Quick Load">${toolbarIcon('load')}</button>
    </details>
    <button type="button" class="vice-toolbar-icon" data-vice-settings aria-label="Settings" title="Settings">${toolbarIcon('settings')}</button>
    <button type="button" class="vice-toolbar-icon" data-vice-fullscreen aria-label="Fullscreen" title="Fullscreen">${toolbarIcon('fullscreen')}</button>
    <button type="button" class="vice-help-button vice-toolbar-gap" data-vice-help aria-label="Help" title="Help and URL options">${toolbarIcon('help')}</button>
    <a class="vice-contact-button" href="mailto:web64@siteledger.io" data-vice-contact aria-label="Email Web64" title="Email Web64">${toolbarIcon('mail')}</a>
    <a class="vice-social-button vice-facebook-button" href="https://www.facebook.com/groups/1724625075393927" data-vice-facebook aria-label="Web64 Facebook group" title="Web64 Facebook group" target="_blank" rel="noopener noreferrer"><span aria-hidden="true">f</span></a>
  </nav>
  <main class="vice-workspace">
    <div class="vice-screen-frame" data-vice-screen-frame>
      <canvas width="384" height="272" tabindex="0" data-vice-screen aria-label="VICE display"></canvas>
      <button type="button" class="vice-fullscreen-prompt" data-vice-fullscreen-prompt>Enter fullscreen</button>
      <button type="button" class="vice-fullscreen-exit" data-vice-fullscreen-exit aria-label="Exit fullscreen">X</button>
    </div>
    <aside class="vice-panel">
      ${this.renderVirtualKeyboardMarkup()}
      <section class="vice-panel-section vice-drive-grid" aria-label="Drives">
        <div class="vice-drive-card">
          <div class="vice-section-heading">Drive 8 <span class="vice-led" data-vice-drive-led="8">LED</span></div>
          <div class="vice-drive-name" data-vice-drive-name="8">Empty</div>
          <div class="vice-drive-position" data-vice-drive-position="8">T-- S--</div>
          <div class="vice-drive-actions">
            <button type="button" data-vice-drive-eject="8">Eject</button>
            <button type="button" data-vice-drive-swap>Swap</button>
            <label class="vice-file-control">Attach <input type="file" accept=".d64,.d71,.d81,.g64" data-vice-drive-media="8" aria-label="Drive 8 disk image"></label>
          </div>
        </div>
        <div class="vice-drive-card">
          <div class="vice-section-heading">Drive 9 <span class="vice-led" data-vice-drive-led="9">LED</span></div>
          <div class="vice-drive-name" data-vice-drive-name="9">Empty</div>
          <div class="vice-drive-position" data-vice-drive-position="9">T-- S--</div>
          <div class="vice-drive-actions">
            <label class="vice-drive-toggle"><input type="checkbox" data-vice-drive9-enable> On</label>
            <button type="button" data-vice-drive-eject="9">Eject</button>
            <label class="vice-file-control">Attach <input type="file" accept=".d64,.d71,.d81,.g64" data-vice-drive-media="9" aria-label="Drive 9 disk image"></label>
          </div>
        </div>
        <div class="vice-drive-tools">
          <a class="vice-download-control" href="empty.d64" download="empty.d64" data-vice-empty-disk-download aria-label="Download an empty formatted D64 disk image">Download Empty D64</a>
        </div>
      </section>
      <section class="vice-panel-section">
        <div class="vice-section-heading">Program</div>
        <div class="vice-state-row">
          <label class="vice-file-control">Run PRG <input type="file" accept=".prg,.p00,.s00,.u00" data-vice-program-run aria-label="Run PRG program"></label>
          <label class="vice-file-control">Load PRG <input type="file" accept=".prg,.p00,.s00,.u00" data-vice-program-load aria-label="Load PRG program"></label>
        </div>
        <div class="vice-state-row" data-vice-cartridge-row hidden>
          <span data-vice-cartridge-name>No cartridge</span>
          <button type="button" data-vice-cartridge-eject disabled>Eject cartridge</button>
        </div>
        <label class="vice-program-toggle" title="Run emulation without realtime speed limiting"><input type="checkbox" role="switch" data-vice-warp-enable aria-label="Warp mode"> Warp mode</label>
      </section>
      <section class="vice-panel-section">
        <div class="vice-section-heading">SID</div>
        <select data-vice-sid-quality aria-label="SID quality">
          <option value="fastsid">FastSID</option>
          <option value="realtime">reSID realtime</option>
          <option value="balanced">reSID balanced</option>
          <option value="accurate">reSID accurate</option>
        </select>
        <div class="vice-inline-row">
          <label class="vice-audio-toggle"><input type="checkbox" data-vice-audio-enable> Audio</label>
          <label class="vice-audio-toggle"><input type="checkbox" data-vice-audio-mute> Mute</label>
        </div>
        <input type="range" min="0" max="1" step="0.05" value="1" data-vice-audio-volume aria-label="Volume">
      </section>
      <section class="vice-panel-section">
        <div class="vice-section-heading">Input</div>
        <div class="vice-inline-row">
          <label class="vice-gamepad-toggle" title="Enable browser gamepad input. Keyboard joystick input is configured independently."><input type="checkbox" data-vice-gamepad-enable> Gamepads</label>
        </div>
        <div class="vice-input-config-grid">
          <label>Keyboard
            <select data-vice-keyboard-profile aria-label="Keyboard joystick profile">
              <option value="numpad">Numpad</option>
              <option value="arrows">Arrows + Ctrl</option>
              <option value="none">Off</option>
            </select>
          </label>
          <label>Keyboard port
            <select data-vice-keyboard-port aria-label="Keyboard joystick port">
              <option value="2">Port 2</option>
              <option value="1">Port 1</option>
            </select>
          </label>
          <label>Gamepad 1
            <select data-vice-gamepad-port="0" data-vice-joystick-port aria-label="Gamepad one port">
              <option value="2">Port 2</option>
              <option value="1">Port 1</option>
              <option value="0">Off</option>
            </select>
          </label>
          <label>Gamepad 2
            <select data-vice-gamepad-port="1" aria-label="Gamepad two port">
              <option value="0">Off</option>
              <option value="2">Port 2</option>
              <option value="1">Port 1</option>
            </select>
          </label>
        </div>
        <div class="vice-inline-row vice-input-row">
          <button type="button" data-vice-swap-ports>Swap Ports</button>
        </div>
      </section>
      <section class="vice-panel-section">
        <div class="vice-section-heading">Save States</div>
        <div class="vice-state-row">
          <button type="button" data-vice-save-state>Quick Save</button>
          <button type="button" data-vice-restore-state>Quick Load</button>
        </div>
        <div class="vice-state-row">
          <button type="button" data-vice-export-state>Save...</button>
          <label class="vice-file-control">Load... <input type="file" accept=".vsf" data-vice-load-state-file aria-label="Load save state file"></label>
        </div>
      </section>
      <details class="vice-panel-section vice-settings-panel">
        <summary>Advanced</summary>
        <select data-vice-scale aria-label="Display scale">
          ${scaleOptions}
        </select>
        <label class="vice-display-toggle"><input type="checkbox" data-vice-scanlines-enable> Scanlines</label>
        <label class="vice-display-toggle"><input type="checkbox" data-vice-fullscreen-wake-lock> Keep screen awake in fullscreen</label>
        <label class="vice-display-toggle"><input type="checkbox" data-vice-auto-pause-hidden> Pause when app hidden</label>
        <input type="file" multiple accept=".prg,.p00,.s00,.u00,.d64,.d71,.d80,.d81,.d82,.g64,.crt,.bin,.rom,.tap,.t64,.sid,.mus,.str,.vsf,.reu" data-vice-media aria-label="Media files">
        <div class="vice-resource-row">
          <input data-vice-resource-name placeholder="Resource" aria-label="Resource name">
          <input data-vice-resource-value placeholder="Value" aria-label="Resource value">
          <button type="button" data-vice-resource-apply>Apply</button>
        </div>
        <div data-vice-media-drawer></div>
        <pre data-vice-diagnostics></pre>
      </details>
    </aside>
  </main>
  ${this.renderHelpMarkup()}
  <footer class="vice-statusbar" data-vice-footer-status>FPS -- | Audio -- | Warp -- | CPU -- | D8 -- | D9 -- | SID -- | VIC-II --</footer>
</section>`;
    }

    renderHelpMarkup() {
        return `
  <section class="vice-help-panel" data-vice-help-panel hidden aria-label="Web64 help">
    <div class="vice-help-window" role="dialog" aria-modal="true" aria-labelledby="vice-help-title">
      <div class="vice-help-header">
        <div class="vice-section-heading" id="vice-help-title">Help</div>
        <button type="button" data-vice-help-close>Close</button>
      </div>
      <div class="vice-help-grid">
        <section class="vice-help-section">
          <h3>Emulator</h3>
          <p>Web64 starts the C64 runtime automatically. Reset restarts it, Pause freezes or resumes emulation, and Fullscreen expands the display.</p>
          <p>Snapshot quick-save and quick-load keep one browser-local state. Save... and Load... export or import VSF snapshot files.</p>
        </section>
        <section class="vice-help-section">
          <h3>Media</h3>
          <p>Drive 8 and Drive 9 attach D64, D71, D81, or G64 disk images. Eject removes a mounted disk, Swap exchanges drives 8 and 9, and the Drive 9 On checkbox disconnects drive 9 for software that requires only one drive.</p>
          <p>Download Empty D64 saves the bundled formatted blank disk image. Run PRG autostarts a PRG file, while Load PRG loads it without RUN. Warp mode runs emulation without realtime speed limiting until switched off.</p>
        </section>
        <section class="vice-help-section">
          <h3>Input</h3>
          <p>The keyboard panel provides C64 keys for touch users, including RUN/STOP, C=, CTRL, CLR/HOME, cursor keys, symbols, brackets, and function keys.</p>
          <p>Gamepads enables up to two browser controllers, each independently routed to port 1, port 2, or off. The keyboard joystick can independently use the numeric keypad or arrow keys plus Ctrl for fire. Numpad 7-9, 4/6, and 1-3 provide eight directions, while 0 or 5 fires. Swap Ports flips every active route.</p>
        </section>
        <section class="vice-help-section">
          <h3>Display And Audio</h3>
          <p>SID selects sound quality. Audio starts browser audio, Mute silences it, and the volume slider sets playback level.</p>
          <p>Advanced contains display scale, scanlines, fullscreen wake lock, pause-when-hidden, generic media import, raw VICE resource writes, and diagnostics.</p>
        </section>
        <section class="vice-help-section vice-help-section-wide">
          <h3>URL Launch</h3>
          <p>Open a media URL with <code>?file=https://example.com/game.prg</code>. Extensions choose the loader: <code>.prg</code> runs or loads a program, <code>.d64</code> and <code>.g64</code> attach drive 8, and <code>.crt</code> attaches a cartridge. <code>.tap</code>, <code>.t64</code>, and <code>.reu</code> are reserved for future tape and REU support.</p>
          <p>Optional flags are <code>&amp;autorun=true</code>, <code>&amp;audio=on</code>, <code>&amp;scanlines=false</code>, <code>&amp;warp=true</code>, <code>&amp;fullscreen=true</code>, <code>&amp;keyboard=arrows</code>, <code>&amp;keyboardport=2</code>, <code>&amp;gamepads=on</code>, <code>&amp;gamepad1=2</code>, and <code>&amp;gamepad2=1</code>. Use <code>off</code> for an unused keyboard or gamepad route. The legacy <code>&amp;joystick=2</code> shorthand routes keyboard and gamepad 1 together. Boolean flags accept <code>true</code>/<code>false</code> or <code>on</code>/<code>off</code>. D64 autorun performs <code>LOAD"*",8,1</code> followed by <code>RUN</code>. Audio and fullscreen are requested immediately and retried on the first interaction when browser permission policy requires a user gesture. Archive.org download links are routed through <code>cors.archive.org</code> when needed.</p>
        </section>
      </div>
    </div>
  </section>`;
    }

    bindEvents() {
        // Header links own native Tab/Enter navigation, not the C64 keyboard.
        const titlebar = this.root.querySelector('.vice-titlebar');
        for (const type of ['keydown', 'keyup']) {
            titlebar?.addEventListener(type, (event) => {
                if (event.target?.closest?.('a[href]')) event.stopPropagation();
            });
        }
        const { machine, boot, reset, pause, saveState, restoreState, settings, fullscreen, fullscreenPrompt, help, helpPanel, helpClose, media, drive8, drive9, drive8Eject, drive9Eject, drive9Enable, driveSwap, programRun, programLoad, cartridgeEject, warpEnable, virtualKeys, scale, audioEnable, audioMute, audioVolume, sidQuality, scanlinesEnable, fullscreenWakeLockEnable, autoPauseHiddenEnable, gamepadEnable, gamepad0Port, gamepad1Port, keyboardJoystickProfile, keyboardJoystickPort, swapPorts, exportState, loadStateFile, resourceApply, screen, screenFrame, fullscreenExit } = this.elements;
        const state = this.runtime.readState();
        const inputStatus = state.input || {};
        this.syncSessionControls(state.configuration || {});
        this.gamepadEnabled = Boolean(inputStatus.gamepadEnabled);
        if (machine) {
            machine.value = this.runtime.machine;
            machine.addEventListener('change', () => this.selectMachine(machine.value));
        }
        this.syncAudioControls(state.audio || {});
        this.syncInputControls(inputStatus);
        this.syncDriveControls(state);
        this.syncDisplayControls(state);
        this.syncWarpControl(state);
        this.syncVirtualKeyboardLabels();
        if (boot) {
            boot.addEventListener('click', () => this.boot());
        }
        if (reset) {
            reset.addEventListener('click', () => this.reset());
        }
        if (pause) {
            pause.addEventListener('click', () => this.togglePause());
        }
        for (const element of saveState || []) {
            element.addEventListener('click', () => this.saveQuickState());
        }
        for (const element of restoreState || []) {
            element.addEventListener('click', () => this.restoreQuickState());
        }
        if (settings) {
            settings.addEventListener('click', () => this.focusSettings());
        }
        if (fullscreen) {
            fullscreen.addEventListener('click', () => this.toggleFullscreen());
        }
        if (fullscreenPrompt) {
            fullscreenPrompt.addEventListener('click', (event) => {
                if (event && typeof event.preventDefault === 'function') {
                    event.preventDefault();
                }
                this.requestLaunchFullscreen().catch((error) => this.reportBackgroundError(error, 'fullscreen'));
            });
        }
        if (help) {
            help.addEventListener('click', () => this.toggleHelp(true));
        }
        if (helpPanel) {
            helpPanel.hidden = true;
            helpPanel.addEventListener('click', (event) => {
                if (event && event.target === helpPanel) {
                    this.toggleHelp(false);
                }
            });
        }
        if (helpClose) {
            helpClose.addEventListener('click', () => this.toggleHelp(false));
        }
        if (fullscreenExit) {
            fullscreenExit.addEventListener('click', () => this.exitFullscreen());
        }
        if (screenFrame) {
            screenFrame.addEventListener('mousemove', () => this.showFullscreenControls());
            screenFrame.addEventListener('dblclick', () => this.exitFullscreen());
        }
        if (media) {
            media.addEventListener('change', () => this.importFiles(media.files || []));
        }
        if (drive8) {
            drive8.addEventListener('change', () => this.importFiles(drive8.files || [], { kind: 'disk', unit: 8 }));
        }
        if (drive9) {
            drive9.addEventListener('change', () => this.importFiles(drive9.files || [], { kind: 'disk', unit: 9 }));
        }
        if (drive8Eject) {
            drive8Eject.addEventListener('click', () => this.ejectDrive(8));
        }
        if (drive9Eject) {
            drive9Eject.addEventListener('click', () => this.ejectDrive(9));
        }
        if (driveSwap) {
            driveSwap.addEventListener('click', () => this.swapDriveUnits());
        }
        if (drive9Enable) {
            drive9Enable.addEventListener('change', () => this.setDrive9Enabled(drive9Enable.checked));
        }
        if (programRun) {
            programRun.addEventListener('change', () => this.importFiles(programRun.files || [], { kind: 'program', autorun: true }));
        }
        if (programLoad) {
            programLoad.addEventListener('change', () => this.importFiles(programLoad.files || [], { kind: 'program', autorun: false }));
        }
        if (cartridgeEject) {
            cartridgeEject.addEventListener('click', () => this.ejectCartridge());
        }
        if (warpEnable) {
            warpEnable.disabled = typeof this.runtime.setWarpEnabled !== 'function';
            warpEnable.addEventListener('change', () => this.setWarpEnabled(warpEnable.checked));
        }
        for (const button of virtualKeys || []) {
            button.addEventListener('pointerdown', (event) => this.handleVirtualKeyPointerDown(event, button));
            button.addEventListener('pointerup', (event) => this.handleVirtualKeyPointerUp(event, button));
            button.addEventListener('pointercancel', (event) => this.handleVirtualKeyPointerUp(event, button));
            button.addEventListener('lostpointercapture', (event) => this.handleVirtualKeyPointerUp(event, button));
            button.addEventListener('click', (event) => event.preventDefault());
        }
        if (scale) {
            scale.value = String(state.configuration.displayScale || this.defaultDisplayScale);
            this.syncScaleMode(scale.value);
            scale.addEventListener('change', () => this.setScale(scale.value));
        }
        if (audioEnable) {
            audioEnable.addEventListener('change', () => {
                this.launchAudioPreference = Boolean(audioEnable.checked);
                if (!this.launchAudioPreference) {
                    this.disarmAudioActivation();
                }
                this.setAudioEnabled(audioEnable.checked);
            });
        }
        if (audioMute) {
            audioMute.addEventListener('change', () => this.setAudioMuted(audioMute.checked));
        }
        if (audioVolume) {
            audioVolume.addEventListener('input', () => this.setAudioVolume(Number(audioVolume.value)));
        }
        if (sidQuality) {
            sidQuality.value = state.configuration.sidQuality || this.sidQualityFromResources(state.resources);
            sidQuality.addEventListener('change', () => this.applySidQuality(sidQuality.value));
        }
        if (scanlinesEnable) {
            scanlinesEnable.addEventListener('change', () => this.setScanlinesEnabled(scanlinesEnable.checked));
        }
        if (fullscreenWakeLockEnable) {
            fullscreenWakeLockEnable.addEventListener('change', () => this.setFullscreenWakeLockEnabled(fullscreenWakeLockEnable.checked));
        }
        if (autoPauseHiddenEnable) {
            autoPauseHiddenEnable.addEventListener('change', () => this.setAutoPauseOnHiddenEnabled(autoPauseHiddenEnable.checked));
        }
        if (gamepadEnable) {
            gamepadEnable.addEventListener('change', () => this.setGamepadEnabled(gamepadEnable.checked));
        }
        if (gamepad0Port) {
            gamepad0Port.addEventListener('change', () => this.configureGamepadRoute(0, Number(gamepad0Port.value)));
        }
        if (gamepad1Port) {
            gamepad1Port.addEventListener('change', () => this.configureGamepadRoute(1, Number(gamepad1Port.value)));
        }
        if (keyboardJoystickProfile) {
            keyboardJoystickProfile.addEventListener('change', () => this.configureJoystick({ keyboardJoystickProfile: keyboardJoystickProfile.value, swapPorts: false }));
        }
        if (keyboardJoystickPort) {
            keyboardJoystickPort.addEventListener('change', () => this.configureJoystick({ keyboardJoystickPort: Number(keyboardJoystickPort.value), swapPorts: false }));
        }
        if (swapPorts) {
            swapPorts.addEventListener('click', () => this.swapJoystickPorts());
        }
        if (exportState) {
            exportState.addEventListener('click', () => this.exportSnapshotFile());
        }
        if (loadStateFile) {
            loadStateFile.addEventListener('change', () => this.importSnapshotFile(loadStateFile.files || []));
        }
        if (resourceApply) {
            resourceApply.addEventListener('click', () => this.applyResource());
        }
        if (screen) {
            screen.addEventListener('click', () => this.focusScreen());
        }
        if (this.root) {
            this.root.addEventListener('dragover', (event) => event.preventDefault());
            this.root.addEventListener('drop', (event) => {
                event.preventDefault();
                this.importFiles(event.dataTransfer ? event.dataTransfer.files : []);
            });
        }
        const view = this.document && this.document.defaultView ? this.document.defaultView : globalThis;
        if (view && typeof view.addEventListener === 'function') {
            this.resizeHandler = () => {
                if (this.elements.scale && this.elements.scale.value === 'fit') {
                    this.setScale('fit');
                }
            };
            view.addEventListener('resize', this.resizeHandler);
        }
        if (this.document && typeof this.document.addEventListener === 'function') {
            this.fullscreenChangeHandler = () => this.syncFullscreenState();
            this.visibilityChangeHandler = () => {
                this.handleVisibilityChange().catch((error) => this.reportBackgroundError(error, 'visibility'));
            };
            this.document.addEventListener('fullscreenchange', this.fullscreenChangeHandler);
            this.document.addEventListener('webkitfullscreenchange', this.fullscreenChangeHandler);
            this.document.addEventListener('visibilitychange', this.visibilityChangeHandler);
        }
    }

    async boot() {
        return this.runAction('boot', async () => {
            this.prepareScreen();
            if (this.runtime.state === 'running') {
                this.startFrameLoop();
                this.startAudioLoop();
                return this.runtime.readState();
            }
            if (this.runtime.state === 'paused') {
                this.runtime.resume();
                this.startFrameLoop();
                this.startAudioLoop();
                return this.runtime.readState();
            }
            const configuration = this.runtime.loadConfiguration ? this.runtime.loadConfiguration() : {};
            const resources = {
                ...(this.elements.sidQuality ? this.sidQualityResources(this.elements.sidQuality.value) : {}),
                ...this.startupResourceOverrides(configuration)
            };
            await this.runtime.boot({ machine: this.elements.machine && this.elements.machine.value, resources });
            if (this.elements.sidQuality) {
                await this.setSidQualityResources(this.elements.sidQuality.value, { persist: false });
            }
            this.startFrameLoop();
            this.startAudioLoop();
        });
    }

    prepareScreen() {
        if (!this.elements.screen) {
            return;
        }
        this.runtime.bindVideoTarget(this.elements.screen, { width: 384, height: 272, scale: this.parseScale(this.elements.scale && this.elements.scale.value) });
        this.runtime.attachInputTarget(this.root || this.elements.screen);
        if (typeof this.elements.screen.focus === 'function') {
            this.elements.screen.focus();
        }
    }

    async reset(mode = 'soft') {
        return this.runAction('reset', async () => {
            const state = await this.runtime.reset(mode);
            if (this.runtime.state === 'running') {
                this.startFrameLoop();
                this.startAudioLoop();
            }
            return state;
        });
    }

    async togglePause() {
        return this.runAction('pause', () => {
            if (this.runtime.state === 'paused') {
                this.runtime.resume();
                this.startFrameLoop();
                this.startAudioLoop();
            } else {
                this.runtime.pause();
                this.stopFrameLoop();
                this.stopAudioLoop();
            }
        });
    }

    async selectMachine(machine) {
        return this.runAction('machine', async () => {
            const profile = this.runtime.getMachineProfile(machine);
            if (typeof this.runtime.isMachineAvailable === 'function' && !this.runtime.isMachineAvailable(profile.id)) {
                throw new Error(`${profile.label} is not available in this loaded web build`);
            }
            this.runtime.machine = profile.id;
            this.runtime.machineProfile = profile;
            this.runtime.saveConfiguration({ machine: this.runtime.machine });
        });
    }

    async importFiles(files, options = {}) {
        return this.runAction('media', async () => {
            const selectedFiles = Array.from(files || []);
            if (this.shouldPrepareProgramAutostartWarp(selectedFiles, options)) {
                await this.prepareProgramAutostartWarp();
            }
            const records = await this.runtime.importMediaFiles(selectedFiles, options);
            if (records && records.length) {
                this.clearUrlLaunchFile();
            }
            if (records && records.length && this.launchAudioPreference === true) {
                this.requestLaunchAudio();
            }
            return records;
        });
    }

    async applyLaunchOptions(options = {}) {
        return this.runAction('launch', async () => {
            const launch = this.normalizeLaunchOptions(options);
            if (launch.audio !== null) {
                this.launchAudioPreference = launch.audio;
                if (launch.audio) {
                    this.armAudioActivation();
                    this.requestLaunchAudio();
                } else {
                    this.disarmAudioActivation();
                }
            }
            if (launch.fullscreen) {
                this.armFullscreenActivation();
                this.requestLaunchFullscreen().catch((error) => this.reportBackgroundError(error, 'fullscreen'));
            }
            const joystickOptions = this.joystickOptionsForLaunch(launch);
            if (Object.keys(joystickOptions).length) {
                this.gamepadEnabled = joystickOptions.gamepadEnabled === undefined
                    ? this.gamepadEnabled
                    : Boolean(joystickOptions.gamepadEnabled);
                if (typeof this.runtime.configureJoystick === 'function') {
                    await this.runtime.configureJoystick(joystickOptions);
                } else if (joystickOptions.gamepadEnabled !== undefined && typeof this.runtime.setGamepadEnabled === 'function') {
                    await this.runtime.setGamepadEnabled(joystickOptions.gamepadEnabled);
                }
            }
            if (!launch.file && launch.warp !== null && typeof this.runtime.setWarpEnabled === 'function') {
                await this.runtime.setWarpEnabled(launch.warp);
            }
            if (launch.scanlines !== null) {
                await this.setScanlinesEnabled(launch.scanlines);
            }
            let record = null;
            if (launch.file) {
                record = await this.loadMediaUrl(launch.file, { autorun: launch.autorun, warp: launch.warp });
                this.refresh();
            }
            if (launch.audio !== null) {
                if (launch.audio) {
                    this.requestLaunchAudio();
                } else {
                    await this.setAudioEnabled(false);
                }
            }
            return record || this.runtime.readState();
        });
    }

    normalizeLaunchOptions(options = {}) {
        const file = this.launchOption(options, 'file');
        const autorun = this.launchOption(options, 'autorun');
        const audio = this.launchOption(options, 'audio');
        const scanlines = this.launchOption(options, 'scanlines');
        const warp = this.launchOption(options, 'warp');
        const fullscreen = this.launchOption(options, 'fullscreen');
        const joystickValue = Number(this.launchOption(options, 'joystick'));
        const keyboard = this.normalizeKeyboardLaunchOption(this.launchOption(options, 'keyboard'));
        const keyboardPort = this.normalizeJoystickPortOption(this.launchOption(options, 'keyboardport'));
        const gamepadsValue = this.launchOption(options, 'gamepads');
        const gamepad1 = this.normalizeJoystickPortOption(this.launchOption(options, 'gamepad1'), true);
        const gamepad2 = this.normalizeJoystickPortOption(this.launchOption(options, 'gamepad2'), true);
        return Object.freeze({
            file: file === undefined || file === null ? '' : String(file).trim(),
            autorun: this.parseBooleanOption(autorun, true),
            audio: audio === undefined || audio === null ? null : this.parseBooleanOption(audio, false),
            scanlines: scanlines === undefined || scanlines === null ? null : this.parseBooleanOption(scanlines, false),
            warp: warp === undefined || warp === null ? null : this.parseBooleanOption(warp, false),
            fullscreen: this.parseBooleanOption(fullscreen, false),
            joystick: joystickValue === 1 || joystickValue === 2 ? joystickValue : null,
            keyboard,
            keyboardPort,
            gamepads: gamepadsValue === undefined || gamepadsValue === null ? null : this.parseBooleanOption(gamepadsValue, true),
            gamepad1,
            gamepad2
        });
    }

    normalizeKeyboardLaunchOption(value) {
        if (value === undefined || value === null || value === '') {
            return null;
        }
        const profile = String(value).trim().toLowerCase();
        if (['numpad', 'arrows', 'none'].includes(profile)) {
            return profile;
        }
        return ['off', 'false', '0'].includes(profile) ? 'none' : null;
    }

    normalizeJoystickPortOption(value, allowOff = false) {
        if (value === undefined || value === null || value === '') {
            return null;
        }
        const text = String(value).trim().toLowerCase();
        if (allowOff && ['off', 'none', 'false', '0'].includes(text)) {
            return 0;
        }
        const port = Number(text);
        return port === 1 || port === 2 ? port : null;
    }

    joystickOptionsForLaunch(launch = {}) {
        const options = {};
        const legacyPort = launch.joystick === 1 || launch.joystick === 2 ? launch.joystick : null;
        const gamepad1 = launch.gamepad1 === null || launch.gamepad1 === undefined ? legacyPort : launch.gamepad1;
        if (launch.gamepads !== null && launch.gamepads !== undefined) {
            options.gamepadEnabled = Boolean(launch.gamepads);
        } else if (legacyPort !== null || launch.gamepad1 !== null || launch.gamepad2 !== null) {
            options.gamepadEnabled = true;
        }
        if (gamepad1 !== null || launch.gamepad2 !== null) {
            const current = this.runtime.readState().input?.gamepadPorts || {};
            options.gamepadPorts = {
                0: gamepad1 === null ? Number(current[0] ?? current['0'] ?? 2) : gamepad1,
                1: launch.gamepad2 === null ? Number(current[1] ?? current['1'] ?? 0) : launch.gamepad2
            };
            options.gamepadPort = options.gamepadPorts[0] || legacyPort || 2;
        }
        if (launch.keyboard !== null) {
            options.keyboardJoystickProfile = launch.keyboard;
        } else if (legacyPort !== null) {
            options.keyboardJoystickProfile = 'numpad';
        }
        if (launch.keyboardPort !== null) {
            options.keyboardJoystickPort = launch.keyboardPort;
        } else if (legacyPort !== null) {
            options.keyboardJoystickPort = legacyPort;
        }
        if (Object.keys(options).length) {
            options.swapPorts = false;
        }
        return options;
    }

    launchOption(options, name) {
        if (options && typeof options.has === 'function' && typeof options.get === 'function') {
            return options.has(name) ? options.get(name) : undefined;
        }
        return options && Object.prototype.hasOwnProperty.call(options, name) ? options[name] : undefined;
    }

    parseBooleanOption(value, fallback = false) {
        if (value === undefined || value === null || value === '') {
            return fallback;
        }
        if (typeof value === 'boolean') {
            return value;
        }
        const text = String(value).trim().toLowerCase();
        if (['1', 'true', 'yes', 'on'].includes(text)) {
            return true;
        }
        if (['0', 'false', 'no', 'off'].includes(text)) {
            return false;
        }
        return Boolean(value);
    }

    async loadMediaUrl(fileUrl, options = {}) {
        const source = String(fileUrl || '').trim();
        if (!source) {
            throw new TypeError('file launch parameter is empty');
        }
        const view = this.document && this.document.defaultView ? this.document.defaultView : globalThis;
        const URLCtor = view && typeof view.URL === 'function' ? view.URL : URL;
        const base = view && view.location && view.location.href ? view.location.href : 'https://web64.local/';
        const requestUrl = new URLCtor(source, base);
        const fetcher = view && typeof view.fetch === 'function'
            ? view.fetch.bind(view)
            : typeof fetch === 'function'
                ? fetch.bind(globalThis)
                : null;
        if (!fetcher) {
            throw new Error('fetch is unavailable for URL media loading');
        }
        const fetchUrl = this.browserFetchUrlForLaunch(requestUrl);
        const response = await fetcher(fetchUrl.href, { cache: 'no-store' });
        if (!response || !response.ok) {
            const status = response && response.status ? `HTTP ${response.status}` : 'request failed';
            throw new Error(`failed to fetch media URL ${fetchUrl.href}: ${status}`);
        }
        const responseUrl = response.url ? new URLCtor(response.url, fetchUrl.href) : fetchUrl;
        const name = this.mediaNameForLaunch(response, requestUrl, responseUrl);
        const kind = inferMediaKind(name);
        const media = {
            kind,
            name,
            bytes: new Uint8Array(await response.arrayBuffer()),
            autorun: options.autorun !== false
        };
        if (kind === 'disk') {
            media.unit = 8;
        }
        if (kind !== 'program' && options.warp !== null && options.warp !== undefined && typeof this.runtime.setWarpEnabled === 'function') {
            await this.runtime.setWarpEnabled(Boolean(options.warp));
        }
        if (kind === 'program' && options.temporaryWarp !== false) {
            await this.prepareProgramAutostartWarp();
        }
        const record = await this.runtime.loadMedia(media);
        this.rememberLaunchMediaAttachment(record);
        if (kind === 'disk' && media.autorun) {
            await this.autostartDisk(media.unit);
        }
        if (this.launchAudioPreference === true) {
            this.requestLaunchAudio();
        }
        return record;
    }

    async autostartDisk(unit = 8) {
        const drive = Number(unit) === 9 ? 9 : 8;
        // kbdbuf_feed_string converts host text to PETSCII. Lowercase host
        // letters produce the ordinary unshifted C64 uppercase command bytes.
        const command = `load"*",${drive},1\nrun\n`;
        if (typeof this.runtime.handlePaste === 'function') {
            return this.runtime.handlePaste(command);
        }
        if (typeof this.runtime.writeInput === 'function') {
            return this.runtime.writeInput({ type: 'paste', text: command });
        }
        throw new Error('disk autorun requires paste input support');
    }

    shouldPrepareProgramAutostartWarp(files, options = {}) {
        if (options.temporaryWarp === false) {
            return false;
        }
        const fileList = Array.from(files || []);
        if (!fileList.length) {
            return false;
        }
        if (String(options.kind || '').toLowerCase() === 'program') {
            return true;
        }
        return fileList.some((file) => inferMediaKind(file && file.name ? file.name : '') === 'program');
    }

    async prepareProgramAutostartWarp() {
        if (typeof this.runtime.setWarpEnabled === 'function') {
            await this.runtime.setWarpEnabled(false);
        }
        if (typeof this.runtime.setResource === 'function') {
            await this.runtime.setResource('AutostartWarp', '1');
        }
        return true;
    }

    browserFetchUrlForLaunch(url) {
        return this.archiveCorsUrlForLaunch(url) || this.developmentMediaUrlForLaunch(url) || url;
    }

    developmentMediaUrlForLaunch(url) {
        const view = this.document && this.document.defaultView ? this.document.defaultView : globalThis;
        const location = view && view.location ? view.location : null;
        const hostname = String(location && location.hostname || '').toLowerCase();
        if (!url || !location || !['localhost', '127.0.0.1', '::1'].includes(hostname)) {
            return null;
        }
        if (!['web64.nofs.ai', 'www.web64.nofs.ai'].includes(String(url.hostname || '').toLowerCase())) {
            return null;
        }
        const bridge = new URL('/__web64_dev_media', location.origin || location.href);
        bridge.searchParams.set('url', url.href);
        return bridge;
    }

    archiveCorsUrlForLaunch(url) {
        if (!url || !url.hostname) {
            return null;
        }
        const host = String(url.hostname).toLowerCase();
        const path = String(url.pathname || '');
        if (host === 'cors.archive.org') {
            return url;
        }
        let match = null;
        if (host === 'archive.org' || host === 'www.archive.org') {
            match = /^\/download\/([^/]+)\/(.+)$/i.exec(path);
        } else if (/^ia\d+\.us\.archive\.org$/i.test(host)) {
            match = /^\/\d+\/items\/([^/]+)\/(.+)$/i.exec(path);
        }
        if (!match) {
            return null;
        }
        return new URL(`https://cors.archive.org/cors/${match[1]}/${match[2]}${url.search || ''}`);
    }

    mediaNameForLaunch(response, requestUrl, responseUrl = requestUrl) {
        const headerName = this.contentDispositionFileName(response && response.headers);
        const requestName = this.fileName(this.decodeUrlPath(requestUrl && requestUrl.pathname));
        const responseName = this.fileName(this.decodeUrlPath(responseUrl && responseUrl.pathname));
        const candidates = [headerName, requestName, responseName].filter(Boolean);
        return candidates.find((name) => inferMediaKind(name) !== 'file') || candidates[0] || 'media.bin';
    }

    rememberLaunchMediaAttachment(record) {
        if (!record) {
            this.launchMediaAttachment = null;
            return null;
        }
        const state = typeof this.runtime.readState === 'function' ? this.runtime.readState() : {};
        const attachments = state && Array.isArray(state.mediaAttachments) ? state.mediaAttachments : [];
        const attachment = [...attachments].reverse().find((item) => this.mediaRecordsMatch(item, record)) || record;
        this.launchMediaAttachment = {
            kind: attachment.kind || record.kind || '',
            unit: attachment.unit === undefined ? record.unit : attachment.unit,
            path: attachment.path || record.path || '',
            name: attachment.name || record.name || ''
        };
        return this.launchMediaAttachment;
    }

    mediaRecordsMatch(left, right) {
        if (!left || !right) {
            return false;
        }
        const leftPath = left.path ? String(left.path) : '';
        const rightPath = right.path ? String(right.path) : '';
        if (leftPath && rightPath && leftPath === rightPath) {
            return true;
        }
        const leftName = left.name ? String(left.name) : '';
        const rightName = right.name ? String(right.name) : '';
        const leftKind = left.kind ? String(left.kind) : '';
        const rightKind = right.kind ? String(right.kind) : '';
        const leftUnit = left.unit === undefined || left.unit === null ? '' : String(left.unit);
        const rightUnit = right.unit === undefined || right.unit === null ? '' : String(right.unit);
        return Boolean(leftName && rightName && leftName === rightName && leftKind === rightKind && leftUnit === rightUnit);
    }

    clearUrlLaunchFile() {
        this.launchMediaAttachment = null;
        const view = this.document && this.document.defaultView ? this.document.defaultView : globalThis;
        if (!view || !view.location || !view.location.href || !view.history || typeof view.history.replaceState !== 'function') {
            return false;
        }
        let url;
        try {
            url = new URL(view.location.href);
        } catch {
            return false;
        }
        let changed = false;
        for (const name of ['file', 'autorun']) {
            if (url.searchParams.has(name)) {
                url.searchParams.delete(name);
                changed = true;
            }
        }
        if (!changed) {
            return false;
        }
        view.history.replaceState(view.history.state || null, '', `${url.pathname}${url.search}${url.hash}`);
        return true;
    }

    isLaunchMediaAttachment(attachment) {
        return Boolean(this.launchMediaAttachment && this.mediaRecordsMatch(attachment, this.launchMediaAttachment));
    }

    contentDispositionFileName(headers) {
        const value = headers && typeof headers.get === 'function'
            ? headers.get('content-disposition')
            : '';
        if (!value) {
            return '';
        }
        const encoded = /filename\*=UTF-8''([^;]+)/i.exec(value);
        if (encoded && encoded[1]) {
            try {
                return decodeURIComponent(encoded[1].replace(/^"|"$/g, ''));
            } catch {
                return encoded[1].replace(/^"|"$/g, '');
            }
        }
        const plain = /filename="?([^";]+)"?/i.exec(value);
        return plain && plain[1] ? plain[1].trim() : '';
    }

    async ejectDrive(unit) {
        return this.runAction(`drive-${unit}`, async () => {
            if (typeof this.runtime.detachDisk !== 'function') {
                throw new Error('drive eject is unavailable');
            }
            const attachment = this.driveAttachment(this.runtime.readState(), unit);
            const state = this.runtime.detachDisk(unit);
            if (this.isLaunchMediaAttachment(attachment)) {
                this.clearUrlLaunchFile();
            }
            return state;
        });
    }

    async ejectCartridge() {
        return this.runAction('cartridge', async () => {
            if (typeof this.runtime.detachCartridge !== 'function') {
                throw new Error('cartridge eject is unavailable');
            }
            const attachment = this.runtime.readState().mediaAttachments?.find((item) => item.kind === 'cartridge');
            const state = await this.runtime.detachCartridge();
            if (this.isLaunchMediaAttachment(attachment)) this.clearUrlLaunchFile();
            return state;
        });
    }

    async swapDriveUnits() {
        return this.runAction('drive-swap', async () => {
            if (typeof this.runtime.detachDisk !== 'function' || typeof this.runtime.attachDiskImage !== 'function') {
                throw new Error('drive swap is unavailable');
            }
            const state = this.runtime.readState();
            const drive8 = this.driveAttachment(state, 8);
            const drive9 = this.driveAttachment(state, 9);
            if (!drive8 && !drive9) {
                return state;
            }
            const launchDrive8 = this.isLaunchMediaAttachment(drive8);
            const launchDrive9 = this.isLaunchMediaAttachment(drive9);
            await this.runtime.detachDisk(8);
            await this.runtime.detachDisk(9);
            if (drive8 && drive8.path) {
                await this.runtime.attachDiskImage(9, drive8.path, drive8.name || this.fileName(drive8.path));
            }
            if (drive9 && drive9.path) {
                await this.runtime.attachDiskImage(8, drive9.path, drive9.name || this.fileName(drive9.path));
            }
            if (launchDrive8 && this.launchMediaAttachment) {
                this.launchMediaAttachment = { ...this.launchMediaAttachment, unit: 9 };
            } else if (launchDrive9 && this.launchMediaAttachment) {
                this.launchMediaAttachment = { ...this.launchMediaAttachment, unit: 8 };
            }
            return this.runtime.readState();
        });
    }

    async setDrive9Enabled(enabled) {
        return this.runAction('drive-9-enable', async () => {
            const active = Boolean(enabled);
            const drive9 = !active ? this.driveAttachment(this.runtime.readState(), 9) : null;
            if (!active && typeof this.runtime.detachDisk === 'function') {
                await this.runtime.detachDisk(9);
            }
            if (!active && this.isLaunchMediaAttachment(drive9)) {
                this.clearUrlLaunchFile();
            }
            await this.runtime.setResource('Drive9Type', active ? '1542' : '0');
            if (typeof this.runtime.saveConfiguration === 'function') {
                this.runtime.saveConfiguration({ drive9Enabled: active, Drive9Type: active ? '1542' : '0' });
            }
            return this.runtime.readState();
        });
    }

    async setWarpEnabled(enabled) {
        const active = Boolean(enabled);
        const result = await this.runAction('warp', async () => {
            if (typeof this.runtime.setWarpEnabled !== 'function') {
                throw new Error('warp mode is unavailable');
            }
            return this.runtime.setWarpEnabled(active);
        });
        if (result !== null && this.elements.warpEnable) {
            this.elements.warpEnable.checked = result && result.warpEnabled !== undefined
                ? Boolean(result.warpEnabled)
                : active;
        }
        return result;
    }

    handleVirtualKeyPointerDown(event, button) {
        if (!button || !button.dataset) {
            return null;
        }
        if (event && typeof event.preventDefault === 'function') {
            event.preventDefault();
        }
        if (event && typeof button.setPointerCapture === 'function' && event.pointerId !== undefined) {
            try {
                button.setPointerCapture(event.pointerId);
            } catch {
                // Capturing is best effort; release still works through pointerup/cancel.
            }
        }
        if (button.dataset.viceVirtualCombo) {
            return this.tapVirtualCombo(button.dataset.viceVirtualCombo.split(/\s+/).filter(Boolean), button);
        }
        if (button.dataset.viceVirtualModifier === '1') {
            return this.toggleVirtualModifier(button);
        }
        const pointerId = this.virtualPointerId(event);
        this.activeVirtualPointers.set(pointerId, button);
        button.dataset.active = '1';
        return this.sendVirtualButton(button, true);
    }

    handleVirtualKeyPointerUp(event, button) {
        if (!button || !button.dataset || button.dataset.viceVirtualModifier === '1' || button.dataset.viceVirtualCombo) {
            return null;
        }
        if (event && typeof event.preventDefault === 'function') {
            event.preventDefault();
        }
        const pointerId = this.virtualPointerId(event);
        const activeButton = this.activeVirtualPointers.get(pointerId);
        if (activeButton && activeButton !== button) {
            return null;
        }
        this.activeVirtualPointers.delete(pointerId);
        button.dataset.active = '0';
        const result = this.sendVirtualButton(button, false);
        this.releaseVirtualModifiers();
        return result;
    }

    virtualPointerId(event) {
        return event && event.pointerId !== undefined ? String(event.pointerId) : 'mouse';
    }

    toggleVirtualModifier(button) {
        const code = button && button.dataset ? button.dataset.viceVirtualKey : '';
        if (!code) {
            return null;
        }
        const active = this.virtualModifiers.has(code);
        if (active) {
            this.virtualModifiers.delete(code);
            button.dataset.active = '0';
            const result = this.sendVirtualButton(button, false);
            this.syncVirtualKeyboardLabels();
            return result;
        }
        this.virtualModifiers.set(code, button);
        button.dataset.active = '1';
        const result = this.sendVirtualButton(button, true);
        this.syncVirtualKeyboardLabels();
        return result;
    }

    releaseVirtualModifiers() {
        const modifiers = Array.from(this.virtualModifiers.entries()).reverse();
        this.virtualModifiers.clear();
        for (const [, button] of modifiers) {
            if (button && button.dataset) {
                button.dataset.active = '0';
                this.sendVirtualButton(button, false);
            }
        }
        this.syncVirtualKeyboardLabels();
    }

    syncVirtualKeyboardLabels() {
        const shifted = this.virtualModifiers.has('SHIFT_LEFT') || this.virtualModifiers.has('SHIFT_RIGHT');
        const keys = this.root && typeof this.root.querySelectorAll === 'function'
            ? Array.from(this.root.querySelectorAll('[data-vice-virtual-shift-label]'))
            : (this.elements.virtualKeys || []).filter((button) => button && button.dataset && button.dataset.viceVirtualShiftLabel);
        for (const button of keys) {
            const dataset = button.dataset || {};
            button.textContent = shifted
                ? dataset.viceVirtualShiftLabel || dataset.viceVirtualLabel || button.textContent
                : dataset.viceVirtualLabel || button.textContent;
        }
    }

    tapVirtualCombo(codes, button = null) {
        const sequence = Array.from(codes || []).filter(Boolean);
        if (!sequence.length) {
            return null;
        }
        if (button && button.dataset) {
            button.dataset.active = '1';
        }
        for (const code of sequence) {
            this.sendVirtualKey(code, true, '');
        }
        for (const code of sequence.slice().reverse()) {
            this.sendVirtualKey(code, false, '');
        }
        if (button && button.dataset) {
            button.dataset.active = '0';
        }
        this.releaseVirtualModifiers();
        return sequence;
    }

    sendVirtualButton(button, pressed) {
        const dataset = button && button.dataset ? button.dataset : {};
        return this.sendVirtualKey(dataset.viceVirtualKey, pressed, dataset.viceVirtualValue || '');
    }

    sendVirtualKey(code, pressed, value = '') {
        if (!code || typeof this.runtime.writeInput !== 'function') {
            return null;
        }
        try {
            return this.runtime.writeInput({
                type: 'key',
                code,
                pressed: Boolean(pressed),
                value,
                source: 'virtual-keyboard'
            });
        } catch (error) {
            const event = this.runtime.reportError(error, 'input');
            this.errors.push(event);
            this.refresh();
            return null;
        }
    }

    focusSettings() {
        const panel = this.root && this.root.querySelector ? this.root.querySelector('.vice-settings-panel') : null;
        if (panel) {
            panel.open = true;
        }
        if (this.elements.resourceName && typeof this.elements.resourceName.focus === 'function') {
            this.elements.resourceName.focus();
        }
    }

    focusScreen() {
        const target = this.elements.screen;
        if (target && typeof target.focus === 'function') {
            target.focus({ preventScroll: true });
            return true;
        }
        return false;
    }

    toggleHelp(open = true) {
        const panel = this.elements.helpPanel;
        if (!panel) {
            return false;
        }
        panel.hidden = !open;
        if (panel.dataset) {
            panel.dataset.open = open ? '1' : '0';
        }
        const target = open ? this.elements.helpClose : this.elements.help;
        if (target && typeof target.focus === 'function') {
            target.focus();
        }
        return open;
    }

    fullscreenElement() {
        const doc = this.document || (typeof document !== 'undefined' ? document : null);
        return doc
            ? doc.fullscreenElement || doc.webkitFullscreenElement || doc.mozFullScreenElement || doc.msFullscreenElement || null
            : null;
    }

    isFullscreenActive() {
        const frame = this.elements.screenFrame || this.elements.screen;
        return Boolean(frame && this.fullscreenElement() === frame);
    }

    enterFullscreen() {
        const doc = this.document || (typeof document !== 'undefined' ? document : null);
        const target = this.elements.screenFrame || this.elements.screen;
        if (!doc || !target || this.fullscreenElement()) {
            return null;
        }
        if (typeof target.requestFullscreen === 'function') {
            return target.requestFullscreen();
        }
        if (typeof target.webkitRequestFullscreen === 'function') {
            return target.webkitRequestFullscreen();
        }
        if (typeof target.mozRequestFullScreen === 'function') {
            return target.mozRequestFullScreen();
        }
        if (typeof target.msRequestFullscreen === 'function') {
            return target.msRequestFullscreen();
        }
        return null;
    }

    toggleFullscreen() {
        if (this.fullscreenElement()) {
            return this.exitFullscreen();
        }
        return this.enterFullscreen();
    }

    async requestLaunchFullscreen() {
        if (this.isFullscreenActive()) {
            this.disarmFullscreenActivation();
            return true;
        }
        if (this.fullscreenRequestInFlight) {
            return false;
        }
        this.fullscreenRequestInFlight = true;
        try {
            const result = this.enterFullscreen();
            if (result && typeof result.then === 'function') {
                await result;
            }
            if (this.isFullscreenActive()) {
                this.disarmFullscreenActivation();
                return true;
            }
        } catch (error) {
            this.reportBackgroundError(error, 'fullscreen');
        } finally {
            this.fullscreenRequestInFlight = false;
        }
        this.armFullscreenActivation();
        return false;
    }

    armFullscreenActivation() {
        if (this.pendingFullscreenActivation || this.isFullscreenActive()) {
            return false;
        }
        const targets = [this.root, this.elements.screenFrame, this.elements.screen].filter(Boolean);
        if (!targets.length) {
            return false;
        }
        this.pendingFullscreenActivation = true;
        if (this.elements.screenFrame && this.elements.screenFrame.dataset) {
            this.elements.screenFrame.dataset.fullscreenPending = '1';
        }
        const handler = (event) => {
            if (event && event.type === 'keydown' && event.key === 'Escape') {
                return;
            }
            this.disarmFullscreenActivation();
            this.requestLaunchFullscreen().catch((error) => this.reportBackgroundError(error, 'fullscreen'));
        };
        const listeners = [];
        for (const target of targets) {
            // Cover mouse, touch/pen, keyboard, and controls that suppress their
            // synthesized click. pointerdown can precede transient activation.
            for (const type of ['mousedown', 'pointerup', 'touchend', 'click', 'keydown']) {
                if (typeof target.addEventListener === 'function') {
                    target.addEventListener(type, handler, { capture: true, once: true });
                    listeners.push([target, type, handler]);
                }
            }
        }
        this.pendingFullscreenListeners = listeners;
        return true;
    }

    disarmFullscreenActivation() {
        const listeners = this.pendingFullscreenListeners || [];
        for (const [target, type, handler] of listeners) {
            if (target && typeof target.removeEventListener === 'function') {
                target.removeEventListener(type, handler, { capture: true });
            }
        }
        this.pendingFullscreenListeners = [];
        this.pendingFullscreenActivation = false;
        if (this.elements.screenFrame && this.elements.screenFrame.dataset) {
            this.elements.screenFrame.dataset.fullscreenPending = '0';
        }
        return true;
    }

    exitFullscreen() {
        const doc = this.document || (typeof document !== 'undefined' ? document : null);
        if (!doc) {
            return null;
        }
        if (typeof doc.exitFullscreen === 'function' && this.fullscreenElement()) {
            return doc.exitFullscreen();
        }
        if (typeof doc.webkitExitFullscreen === 'function' && doc.webkitFullscreenElement) {
            return doc.webkitExitFullscreen();
        }
        if (typeof doc.mozCancelFullScreen === 'function' && doc.mozFullScreenElement) {
            return doc.mozCancelFullScreen();
        }
        if (typeof doc.msExitFullscreen === 'function' && doc.msFullscreenElement) {
            return doc.msExitFullscreen();
        }
        return null;
    }

    syncFullscreenState() {
        const doc = this.document || (typeof document !== 'undefined' ? document : null);
        const frame = this.elements.screenFrame || this.elements.screen;
        const activeElement = doc && this.fullscreenElement();
        const active = Boolean(frame && activeElement === frame);
        if (frame && frame.dataset) {
            frame.dataset.fullscreen = active ? '1' : '0';
        }
        if (active) {
            this.disarmFullscreenActivation();
            this.focusScreen();
            if (this.fullscreenWakeLockEnabled) {
                this.requestWakeLock().catch((error) => this.reportBackgroundError(error, 'wake-lock'));
            }
            this.preFullscreenScale = this.preFullscreenScale === null && this.elements.scale ? this.elements.scale.value : this.preFullscreenScale;
            if (this.elements.scale) {
                this.elements.scale.value = 'fit';
            }
            this.resizeScreen('fit', { persist: false });
            this.showFullscreenControls();
            return;
        }
        this.releaseWakeLock().catch((error) => this.reportBackgroundError(error, 'wake-lock'));
        this.disarmFullscreenActivation();
        this.hideFullscreenControls();
        if (this.preFullscreenScale !== null) {
            const previousScale = this.preFullscreenScale;
            this.preFullscreenScale = null;
            if (this.elements.scale) {
                this.elements.scale.value = previousScale;
            }
            this.resizeScreen(previousScale, { persist: false });
        }
    }

    navigatorObject() {
        const view = this.document && this.document.defaultView ? this.document.defaultView : globalThis;
        return view && view.navigator ? view.navigator : (typeof navigator !== 'undefined' ? navigator : null);
    }

    async requestWakeLock() {
        if (!this.fullscreenWakeLockEnabled || !this.isFullscreenActive() || this.wakeLock) {
            return this.wakeLock;
        }
        const nav = this.navigatorObject();
        if (!nav || !nav.wakeLock || typeof nav.wakeLock.request !== 'function') {
            return null;
        }
        const lock = await nav.wakeLock.request('screen');
        this.wakeLock = lock || null;
        if (this.wakeLock && typeof this.wakeLock.addEventListener === 'function') {
            this.wakeLockReleaseHandler = () => {
                if (this.wakeLock === lock) {
                    this.wakeLock = null;
                    this.wakeLockReleaseHandler = null;
                }
            };
            this.wakeLock.addEventListener('release', this.wakeLockReleaseHandler);
        }
        return this.wakeLock;
    }

    async releaseWakeLock() {
        const lock = this.wakeLock;
        if (!lock) {
            return null;
        }
        this.wakeLock = null;
        if (this.wakeLockReleaseHandler && typeof lock.removeEventListener === 'function') {
            lock.removeEventListener('release', this.wakeLockReleaseHandler);
        }
        this.wakeLockReleaseHandler = null;
        if (typeof lock.release === 'function') {
            await lock.release();
        }
        return null;
    }

    async setFullscreenWakeLockEnabled(enabled) {
        const active = Boolean(enabled);
        this.fullscreenWakeLockEnabled = active;
        if (this.elements.fullscreenWakeLockEnable) {
            this.elements.fullscreenWakeLockEnable.checked = active;
        }
        if (typeof this.runtime.saveConfiguration === 'function') {
            this.runtime.saveConfiguration({ fullscreenWakeLockEnabled: active });
        }
        if (active && this.isFullscreenActive()) {
            await this.requestWakeLock();
        } else if (!active) {
            await this.releaseWakeLock();
        }
        return active;
    }

    async setAutoPauseOnHiddenEnabled(enabled) {
        const active = Boolean(enabled);
        const resumeAutoPaused = !active && this.autoPausedForVisibility && this.documentVisibilityState() === 'visible';
        this.autoPauseOnHiddenEnabled = active;
        if (this.elements.autoPauseHiddenEnable) {
            this.elements.autoPauseHiddenEnable.checked = active;
        }
        if (typeof this.runtime.saveConfiguration === 'function') {
            this.runtime.saveConfiguration({ autoPauseOnHiddenEnabled: active });
        }
        if (resumeAutoPaused) {
            await this.resumeFromVisibilityPause();
        } else if (!active) {
            this.autoPausedForVisibility = false;
        }
        return active;
    }

    documentVisibilityState() {
        const doc = this.document || (typeof document !== 'undefined' ? document : null);
        return doc && doc.visibilityState ? doc.visibilityState : 'visible';
    }

    async handleVisibilityChange() {
        const visible = this.documentVisibilityState() !== 'hidden';
        if (!visible) {
            await this.releaseWakeLock();
            if (this.autoPauseOnHiddenEnabled && this.runtime.state === 'running') {
                this.autoPausedForVisibility = true;
                await this.runtime.pause();
                this.stopFrameLoop();
                this.stopAudioLoop();
                this.refresh();
            }
            return;
        }
        if (this.fullscreenWakeLockEnabled && this.isFullscreenActive()) {
            await this.requestWakeLock();
        }
        if (this.autoPausedForVisibility && this.autoPauseOnHiddenEnabled && this.runtime.state === 'paused') {
            await this.resumeFromVisibilityPause();
        } else if (this.runtime.state !== 'paused') {
            this.autoPausedForVisibility = false;
        }
    }

    async resumeFromVisibilityPause() {
        this.autoPausedForVisibility = false;
        if (this.runtime.state === 'paused') {
            await this.runtime.resume();
            this.startFrameLoop();
            this.startAudioLoop();
            this.refresh();
        }
    }

    reportBackgroundError(error, channel = 'ui') {
        const event = typeof this.runtime.reportError === 'function'
            ? this.runtime.reportError(error, channel)
            : { channel, message: error && error.message ? error.message : String(error) };
        this.errors.push(event);
        this.refresh();
        return event;
    }

    showFullscreenControls() {
        const frame = this.elements.screenFrame;
        const view = this.document && this.document.defaultView ? this.document.defaultView : globalThis;
        if (!frame || frame.dataset.fullscreen !== '1') {
            return;
        }
        frame.dataset.controlsVisible = '1';
        if (this.fullscreenHideTimer !== null && typeof view.clearTimeout === 'function') {
            view.clearTimeout(this.fullscreenHideTimer);
        }
        this.fullscreenHideTimer = typeof view.setTimeout === 'function'
            ? view.setTimeout(() => this.hideFullscreenControls(), 1600)
            : null;
    }

    hideFullscreenControls() {
        const frame = this.elements.screenFrame;
        const view = this.document && this.document.defaultView ? this.document.defaultView : globalThis;
        if (this.fullscreenHideTimer !== null && typeof view.clearTimeout === 'function') {
            view.clearTimeout(this.fullscreenHideTimer);
        }
        this.fullscreenHideTimer = null;
        if (frame && frame.dataset) {
            frame.dataset.controlsVisible = '0';
        }
    }

    async saveQuickState(name = 'quick.vsf') {
        return this.runAction('save-state', async () => {
            if (typeof this.runtime.saveSession === 'function') {
                this.quickStateRecord = await this.runtime.saveSession(name, { persist: true });
                this.persistQuickState(this.quickStateRecord);
                return this.quickStateRecord;
            }
            if (typeof this.runtime.saveSnapshot === 'function') {
                this.quickStateRecord = await this.runtime.saveSnapshot(name);
                this.persistQuickState(this.quickStateRecord);
                return this.quickStateRecord;
            }
            throw new Error('save state is unavailable');
        });
    }

    async restoreQuickState() {
        return this.runAction('restore-state', async () => {
            let state = null;
            const record = this.quickStateRecord || this.loadPersistedQuickState();
            if (this.runtime.state === 'running') {
                this.stopFrameLoop();
                this.stopAudioLoop();
            }
            try {
                if (typeof this.runtime.restoreSession === 'function') {
                    state = await this.runtime.restoreSession(record || undefined);
                } else if (record && typeof this.runtime.loadSnapshot === 'function') {
                    state = await this.runtime.loadSnapshot(record);
                } else {
                    throw new Error('restore state is unavailable');
                }
                if (!state) {
                    throw new Error('no saved state');
                }
                return state;
            } finally {
                if (this.runtime.state === 'running') {
                    this.startFrameLoop();
                    this.startAudioLoop();
                }
            }
        });
    }

    persistQuickState(record) {
        if (!record || !record.snapshot || !record.snapshot.bytesBase64 || !this.quickStateStorage || typeof this.quickStateStorage.setItem !== 'function') {
            return false;
        }
        try {
            this.quickStateStorage.setItem(this.quickStateStorageKey, JSON.stringify(record));
            return true;
        } catch (error) {
            if (this.runtime && typeof this.runtime.reportError === 'function') {
                this.runtime.reportError(error, 'state-storage');
            }
            return false;
        }
    }

    loadPersistedQuickState() {
        if (!this.quickStateStorage || typeof this.quickStateStorage.getItem !== 'function') {
            return null;
        }
        try {
            const raw = this.quickStateStorage.getItem(this.quickStateStorageKey);
            const record = raw ? JSON.parse(raw) : null;
            if (record && record.snapshot && record.snapshot.bytesBase64) {
                this.quickStateRecord = record;
                return record;
            }
        } catch (error) {
            if (this.runtime && typeof this.runtime.reportError === 'function') {
                this.runtime.reportError(error, 'state-storage');
            }
        }
        return null;
    }

    async exportSnapshotFile(name = 'vice-web-state.vsf') {
        return this.runAction('save-state-file', async () => {
            if (typeof this.runtime.saveSnapshot !== 'function') {
                throw new Error('snapshot export is unavailable');
            }
            const snapshot = await this.runtime.saveSnapshot(name);
            this.downloadBytes(snapshot.name || name, snapshot.bytes || new Uint8Array());
            return snapshot;
        });
    }

    async importSnapshotFile(files) {
        const file = Array.from(files || [])[0];
        if (!file) {
            return null;
        }
        try {
            const bytes = new Uint8Array(await file.arrayBuffer());
            return await this.runAction('load-state-file', async () => {
                if (typeof this.runtime.loadSnapshot !== 'function') {
                    throw new Error('snapshot import is unavailable');
                }
                if (this.runtime.state === 'running') {
                    this.stopFrameLoop();
                    this.stopAudioLoop();
                }
                try {
                    return await this.runtime.loadSnapshot({ name: file.name || 'loaded.vsf', bytes });
                } finally {
                    if (this.runtime.state === 'running') {
                        this.startFrameLoop();
                        this.startAudioLoop();
                    }
                }
            });
        } finally {
            if (this.elements.loadStateFile) {
                this.elements.loadStateFile.value = '';
            }
        }
    }

    downloadBytes(name, bytes) {
        const doc = this.document || (typeof document !== 'undefined' ? document : null);
        const view = doc && doc.defaultView ? doc.defaultView : globalThis;
        const BlobCtor = view && view.Blob ? view.Blob : (typeof Blob !== 'undefined' ? Blob : null);
        const URLApi = view && view.URL ? view.URL : (typeof URL !== 'undefined' ? URL : null);
        if (!doc || typeof doc.createElement !== 'function' || !BlobCtor || !URLApi || typeof URLApi.createObjectURL !== 'function') {
            return false;
        }
        const blob = new BlobCtor([copyBytes(bytes)], { type: 'application/octet-stream' });
        const url = URLApi.createObjectURL(blob);
        const anchor = doc.createElement('a');
        anchor.href = url;
        anchor.download = name || 'vice-web-state.vsf';
        anchor.style.display = 'none';
        const parent = doc.body || doc.documentElement;
        if (parent && typeof parent.appendChild === 'function') {
            parent.appendChild(anchor);
        }
        if (typeof anchor.click === 'function') {
            anchor.click();
        }
        if (typeof anchor.remove === 'function') {
            anchor.remove();
        }
        const revoke = () => URLApi.revokeObjectURL(url);
        if (view && typeof view.setTimeout === 'function') {
            view.setTimeout(revoke, 0);
        } else {
            revoke();
        }
        return true;
    }

    requestLaunchAudio({ force = false } = {}) {
        if (this.launchAudioPreference !== true) {
            return false;
        }
        const current = this.runtime.readState().audio || {};
        if (this.isAudioActive(current)) {
            this.disarmAudioActivation();
            return true;
        }
        this.armAudioActivation();
        if (this.launchAudioRequestInFlight && !force) {
            return false;
        }
        this.launchAudioRequestInFlight = true;
        Promise.resolve(this.setAudioEnabled(true))
            .then(() => {
                const status = this.runtime.readState().audio || {};
                if (this.isAudioActive(status)) {
                    this.disarmAudioActivation();
                } else {
                    this.armAudioActivation();
                }
            })
            .catch((error) => this.reportBackgroundError(error, 'audio'))
            .finally(() => {
                this.launchAudioRequestInFlight = false;
            });
        return false;
    }

    isAudioActive(status = {}) {
        return Boolean(status.unlocked && !status.muted && status.active !== false);
    }

    armAudioActivation() {
        if (this.pendingAudioActivation || this.launchAudioPreference !== true) {
            return false;
        }
        const targets = [this.root, this.elements.screenFrame, this.elements.screen].filter(Boolean);
        if (!targets.length) {
            return false;
        }
        this.pendingAudioActivation = true;
        if (this.root && this.root.dataset) {
            this.root.dataset.audioPending = '1';
        }
        const handler = (event) => {
            if (event && event.type === 'keydown' && event.key === 'Escape') {
                return;
            }
            this.disarmAudioActivation();
            this.requestLaunchAudio({ force: true });
        };
        const listeners = [];
        for (const target of targets) {
            // Cover mouse, touch/pen, keyboard, and the emulator canvas, which may
            // suppress its synthesized click after consuming pointer input.
            for (const type of ['mousedown', 'pointerup', 'touchend', 'click', 'keydown']) {
                if (typeof target.addEventListener === 'function') {
                    target.addEventListener(type, handler, { capture: true, once: true });
                    listeners.push([target, type, handler]);
                }
            }
        }
        this.pendingAudioListeners = listeners;
        return true;
    }

    disarmAudioActivation() {
        for (const [target, type, handler] of this.pendingAudioListeners || []) {
            if (target && typeof target.removeEventListener === 'function') {
                target.removeEventListener(type, handler, { capture: true });
            }
        }
        this.pendingAudioListeners = [];
        this.pendingAudioActivation = false;
        if (this.root && this.root.dataset) {
            this.root.dataset.audioPending = '0';
        }
        return true;
    }

    async setAudioEnabled(enabled) {
        return this.runAction('audio', async () => {
            if (enabled) {
                let status = await this.runtime.unlockAudio();
                if (this.elements.audioMute && this.elements.audioMute.checked && typeof this.runtime.setAudioMuted === 'function') {
                    status = this.runtime.setAudioMuted(false);
                    this.elements.audioMute.checked = false;
                }
                if (typeof this.runtime.pollAudioSamples === 'function') {
                    this.runtime.pollAudioSamples();
                }
                this.startAudioLoop();
                return status;
            }
            let status = null;
            if (typeof this.runtime.setAudioEnabled === 'function') {
                status = await this.runtime.setAudioEnabled(false);
            } else if (typeof this.runtime.setAudioMuted === 'function') {
                status = this.runtime.setAudioMuted(true);
            } else {
                throw new Error('audio control is unavailable');
            }
            this.stopAudioLoop();
            return status;
        });
    }

    async unlockAudio() {
        return this.runAction('audio', async () => {
            const status = await this.runtime.unlockAudio();
            if (typeof this.runtime.pollAudioSamples === 'function') {
                this.runtime.pollAudioSamples();
            }
            this.startAudioLoop();
            return status;
        });
    }

    setAudioMuted(muted) {
        return this.runAction('audio', () => this.runtime.setAudioMuted(muted));
    }

    setAudioVolume(volume) {
        return this.runAction('audio', () => this.runtime.setAudioVolume(volume));
    }

    async applySidQuality(value) {
        return this.runAction('sid', () => this.setSidQualityResources(value));
    }

    async setSidQualityResources(value, options = {}) {
        const quality = this.normalizeSidQuality(value);
        const resources = this.sidQualityResources(quality);
        for (const [name, resourceValue] of Object.entries(resources)) {
            await this.runtime.setResource(name, resourceValue);
        }
        if (options.persist !== false && typeof this.runtime.saveConfiguration === 'function') {
            this.runtime.saveConfiguration({ sidQuality: quality, ...resources });
        }
        return resources;
    }

    normalizeSidQuality(value) {
        if (value === 'accurate' || value === 'balanced' || value === 'fastsid') {
            return value;
        }
        if (value === 'fast') {
            return 'fastsid';
        }
        return 'realtime';
    }

    sidQualityResources(value) {
        switch (this.normalizeSidQuality(value)) {
            case 'accurate':
                return { SidEngine: '1', SidResidSampling: '2' };
            case 'balanced':
                return { SidEngine: '1', SidResidSampling: '3' };
            case 'fastsid':
                return { SidEngine: '0', SidResidSampling: '3' };
            default:
                return { SidEngine: '1', SidResidSampling: '0' };
        }
    }

    sidQualityFromResources(resources = {}) {
        if (String(resources.SidEngine) === '0') {
            return 'fastsid';
        }
        if (String(resources.SidResidSampling) === '2') {
            return 'accurate';
        }
        if (String(resources.SidResidSampling) === '3') {
            return 'balanced';
        }
        return 'realtime';
    }

    setGamepadEnabled(enabled) {
        this.gamepadEnabled = Boolean(enabled);
        return this.runAction('input', () => this.runtime.setGamepadEnabled(enabled));
    }

    configureJoystick(options) {
        const nextOptions = { ...(options || {}) };
        if (nextOptions.gamepadPort !== undefined || nextOptions.port !== undefined) {
            nextOptions.swapPorts = false;
        }
        return this.runAction('input', () => this.runtime.configureJoystick(nextOptions));
    }

    configureGamepadRoute(index, port) {
        const slot = Number(index) === 1 ? 1 : 0;
        const value = Number(port);
        const route = value === 1 || value === 2 ? value : 0;
        const status = this.runtime.readState().input || {};
        const routes = {
            0: Number(status.gamepadPorts?.[0] ?? status.gamepadPorts?.['0'] ?? status.gamepadPort ?? 2),
            1: Number(status.gamepadPorts?.[1] ?? status.gamepadPorts?.['1'] ?? 0),
            [slot]: route
        };
        return this.configureJoystick({
            gamepadPort: routes[0] || 2,
            gamepadPorts: routes,
            swapPorts: false
        });
    }

    swapJoystickPorts() {
        const status = this.runtime.readState().input || {};
        const swap = (value) => Number(value) === 1 ? 2 : Number(value) === 2 ? 1 : 0;
        const routes = {
            0: swap(status.gamepadPorts?.[0] ?? status.gamepadPorts?.['0'] ?? status.gamepadPort ?? 2),
            1: swap(status.gamepadPorts?.[1] ?? status.gamepadPorts?.['1'] ?? 0)
        };
        return this.configureJoystick({
            gamepadPort: routes[0] || swap(status.gamepadPort) || 2,
            gamepadPorts: routes,
            keyboardJoystickPort: swap(status.keyboardJoystickPort) || 2,
            swapPorts: false
        });
    }

    async setScanlinesEnabled(enabled) {
        return this.runAction('scanlines', async () => {
            const active = Boolean(enabled);
            const resources = this.scanlineResourceValues(active);
            for (const [name, value] of Object.entries(resources)) {
                await this.runtime.setResource(name, value);
            }
            if (typeof this.runtime.saveConfiguration === 'function') {
                this.runtime.saveConfiguration({ scanlinesEnabled: active, ...resources });
            }
            return resources;
        });
    }

    scanlineResourceNames() {
        const family = this.runtime && this.runtime.machineProfile ? this.runtime.machineProfile.family : '';
        switch (family) {
            case 'vic20':
                return ['VICPALScanLineShade'];
            case 'plus4':
                return ['TEDPALScanLineShade'];
            case 'pet':
            case 'cbm2':
                return ['CrtcPALScanLineShade'];
            case 'c128':
                return ['VICIIPALScanLineShade', 'VDCPALScanLineShade'];
            default:
                return ['VICIIPALScanLineShade'];
        }
    }

    scanlineFilterResourceNames() {
        const family = this.runtime && this.runtime.machineProfile ? this.runtime.machineProfile.family : '';
        switch (family) {
            case 'vic20':
                return ['VICFilter'];
            case 'plus4':
                return ['TEDFilter'];
            case 'pet':
            case 'cbm2':
                return ['CrtcFilter'];
            case 'c128':
                return ['VICIIFilter', 'VDCFilter'];
            default:
                return ['VICIIFilter'];
        }
    }

    scanlineControlResourceNames() {
        return [...this.scanlineResourceNames(), ...this.scanlineFilterResourceNames()];
    }

    scanlineResourceValues(enabled) {
        return Object.fromEntries([
            ...this.scanlineResourceNames().map((name) => [name, enabled ? '750' : '0']),
            ...this.scanlineFilterResourceNames().map((name) => [name, enabled ? '1' : '0'])
        ]);
    }

    startupResourceOverrides(configuration = {}) {
        const resources = {};
        if (configuration.drive9Enabled !== undefined || configuration.Drive9Type !== undefined) {
            resources.Drive9Type = this.drive9EnabledFromConfiguration(configuration) ? '1542' : '0';
        }
        if (configuration.scanlinesEnabled !== undefined || this.scanlineControlResourceNames().some((name) => configuration[name] !== undefined)) {
            Object.assign(resources, this.scanlineResourceValues(this.scanlinesEnabledFromConfiguration(configuration)));
        }
        return resources;
    }

    setScale(value) {
        return this.runAction('scale', () => {
            const status = this.resizeScreen(value);
            if (typeof this.runtime.saveConfiguration === 'function') {
                this.runtime.saveConfiguration({ displayScale: String(value) });
            }
            return status;
        });
    }

    resizeScreen(value, options = {}) {
        const frame = this.runtime.captureFrameStatus();
        const status = this.runtime.resizeVideo(frame.width || 384, frame.height || 272, this.parseScale(value));
        this.syncScaleMode(value);
        if (options.persist && typeof this.runtime.saveConfiguration === 'function') {
            this.runtime.saveConfiguration({ displayScale: String(value) });
        }
        return status;
    }

    syncScaleMode(value) {
        const fixed = String(value) !== 'fit';
        if (this.elements.screenFrame && this.elements.screenFrame.dataset) {
            this.elements.screenFrame.dataset.scaleMode = fixed ? 'fixed' : 'fit';
        }
        return fixed ? 'fixed' : 'fit';
    }

    parseScale(value) {
        if (value === 'fit') {
            return 'fit';
        }
        const number = Number(value);
        return Number.isFinite(number) && number > 0 ? number : 'fit';
    }

    async applyResource() {
        const name = this.elements.resourceName ? this.elements.resourceName.value : '';
        const value = this.elements.resourceValue ? this.elements.resourceValue.value : '';
        return this.runAction('resource', () => this.runtime.setResource(name, value));
    }

    async runAction(label, action) {
        try {
            this.status = label;
            this.actionErrorMessage = '';
            const result = await action();
            this.refresh();
            return result;
        } catch (error) {
            const event = this.runtime.reportError(error, 'ui');
            this.errors.push(event);
            this.actionErrorMessage = `Error: ${event.message}`;
            this.refresh();
            if (this.elements.status) {
                this.elements.status.textContent = this.actionErrorMessage;
            }
            return null;
        }
    }

    refresh() {
        this.lastState = this.runtime.readState();
        const state = this.lastState;
        const frame = state.frame || {};
        const audioStatus = state.audio || {};
        const sidMode = this.sidQualityFromResources(state.resources);
        const fpsValue = Number.isFinite(frame.emulatedFps) && frame.emulatedFps > 0 ? frame.emulatedFps : frame.frameRate;
        const fps = Number.isFinite(fpsValue) && fpsValue > 0 ? fpsValue.toFixed(1) : '--';
        const cpu = Number.isFinite(frame.cpuPercent) ? `${Math.round(frame.cpuPercent)}%` : '--';
        const palStatus = this.videoStandard(state);
        if (this.elements.status) {
            const hz = fps !== '--' ? `${fps} Hz` : '-- Hz';
            this.elements.status.textContent = this.actionErrorMessage || `${this.lifecycleLabel(state.lifecycle)} (${palStatus} ${hz})`;
        }
        if (this.elements.footerStatus) {
            const audio = this.audioFooterLabel(audioStatus);
            const warp = frame.warpEnabled ? 'On' : 'Off';
            const drive8 = this.driveFooterLabel(state, 8);
            const drive9 = this.driveFooterLabel(state, 9);
            this.elements.footerStatus.textContent = `FPS ${fps} | Audio ${audio} | Warp ${warp} | CPU ${cpu} | ${drive8} | ${drive9} | SID ${this.sidFooterLabel(sidMode)} | VIC-II ${palStatus}`;
        }
        this.updateDrivePanel(state, 8);
        this.updateDrivePanel(state, 9);
        const cartridge = state.mediaAttachments?.find((item) => item.kind === 'cartridge');
        if (this.elements.cartridgeRow) this.elements.cartridgeRow.hidden = !cartridge;
        if (this.elements.cartridgeName) this.elements.cartridgeName.textContent = cartridge?.name || 'No cartridge';
        if (this.elements.cartridgeEject) this.elements.cartridgeEject.disabled = !cartridge;
        this.syncPauseControl(state);
        this.syncAudioControls(audioStatus);
        this.syncInputControls(state.input || {});
        this.syncDriveControls(state);
        this.syncDisplayControls(state);
        this.syncWarpControl(state);
        this.syncSessionControls(state.configuration || {});
        if (this.elements.drawer) {
            const media = this.lastState.media.map((item) => `${item.kind}:${item.unit}:${item.name}`).join('\n');
            const attachments = this.lastState.mediaAttachments.map((item) => `${item.peripheral}:${item.name || item.path}`).join('\n');
            this.elements.drawer.textContent = [attachments, media].filter(Boolean).join('\n');
        }
        if (this.elements.diagnostics) {
            this.elements.diagnostics.textContent = this.lastState.errors.map((item) => `[${formatDiagnosticValue(item.channel)}] ${formatDiagnosticValue(item.message)}`).join('\n');
        }
        return this.lastState;
    }

    syncAudioControls(status = {}) {
        if (this.elements.audioEnable) {
            this.elements.audioEnable.checked = Boolean(status.unlocked && !status.muted && status.active !== false);
        }
        if (this.elements.audioMute) {
            this.elements.audioMute.checked = Boolean(status.muted);
        }
        if (this.elements.audioVolume && Number.isFinite(Number(status.volume))) {
            this.elements.audioVolume.value = String(status.volume);
        }
    }

    syncPauseControl(state = {}) {
        if (!this.elements.pause) {
            return;
        }
        const paused = state.lifecycle === 'paused' || this.runtime.state === 'paused';
        this.elements.pause.innerHTML = toolbarIcon(paused ? 'play' : 'pause');
        if (typeof this.elements.pause.setAttribute === 'function') {
            this.elements.pause.setAttribute('aria-label', paused ? 'Resume' : 'Pause');
        }
        this.elements.pause.title = paused ? 'Resume' : 'Pause';
        if (this.elements.pause.dataset) {
            this.elements.pause.dataset.paused = paused ? '1' : '0';
        }
    }

    syncInputControls(status = {}) {
        if (this.elements.gamepadEnable) {
            this.elements.gamepadEnable.checked = Boolean(status.gamepadEnabled);
        }
        const routes = status.gamepadPorts || {};
        const gamepad0Port = Number(routes[0] ?? routes['0'] ?? status.gamepadPort ?? 2);
        const gamepad1Port = Number(routes[1] ?? routes['1'] ?? 0);
        if (this.elements.gamepad0Port) {
            this.elements.gamepad0Port.value = String([0, 1, 2].includes(gamepad0Port) ? gamepad0Port : 2);
            this.elements.gamepad0Port.disabled = !status.gamepadEnabled;
        }
        if (this.elements.gamepad1Port) {
            this.elements.gamepad1Port.value = String([0, 1, 2].includes(gamepad1Port) ? gamepad1Port : 0);
            this.elements.gamepad1Port.disabled = !status.gamepadEnabled;
        }
        const profile = ['none', 'numpad', 'arrows'].includes(status.keyboardJoystickProfile)
            ? status.keyboardJoystickProfile
            : status.keyboardJoystickEnabled === false ? 'none' : 'numpad';
        if (this.elements.keyboardJoystickProfile) {
            this.elements.keyboardJoystickProfile.value = profile;
        }
        if (this.elements.keyboardJoystickPort) {
            this.elements.keyboardJoystickPort.value = String(Number(status.keyboardJoystickPort) === 1 ? 1 : 2);
            this.elements.keyboardJoystickPort.disabled = profile === 'none';
        }
    }

    syncDriveControls(state = this.lastState || {}) {
        const drive9Enabled = this.drive9EnabledFromState(state);
        if (this.elements.drive9Enable) {
            this.elements.drive9Enable.checked = drive9Enabled;
        }
        if (this.elements.drive9) {
            this.elements.drive9.disabled = !drive9Enabled;
        }
    }

    syncDisplayControls(state = {}) {
        if (this.elements.scanlinesEnable) {
            this.elements.scanlinesEnable.checked = this.scanlinesEnabledFromState(state);
        }
    }

    syncWarpControl(state = {}) {
        const frame = state.frame || {};
        if (this.elements.warpEnable && frame.warpEnabled !== undefined) {
            this.elements.warpEnable.checked = Boolean(frame.warpEnabled);
        }
    }

    syncSessionControls(configuration = {}) {
        this.fullscreenWakeLockEnabled = configuration.fullscreenWakeLockEnabled === undefined
            ? this.fullscreenWakeLockEnabled
            : Boolean(configuration.fullscreenWakeLockEnabled);
        this.autoPauseOnHiddenEnabled = configuration.autoPauseOnHiddenEnabled === undefined
            ? this.autoPauseOnHiddenEnabled
            : Boolean(configuration.autoPauseOnHiddenEnabled);
        if (this.elements.fullscreenWakeLockEnable) {
            this.elements.fullscreenWakeLockEnable.checked = this.fullscreenWakeLockEnabled;
        }
        if (this.elements.autoPauseHiddenEnable) {
            this.elements.autoPauseHiddenEnable.checked = this.autoPauseOnHiddenEnabled;
        }
    }

    scanlinesEnabledFromState(state = {}) {
        const configuration = state.configuration || state;
        if (configuration.scanlinesEnabled !== undefined || this.scanlineControlResourceNames().some((name) => configuration[name] !== undefined)) {
            return this.scanlinesEnabledFromConfiguration(configuration);
        }
        const resources = state.resources || {};
        for (const name of this.scanlineControlResourceNames()) {
            if (resources[name] !== undefined) {
                return this.scanlinesEnabledFromConfiguration(resources);
            }
        }
        return true;
    }

    drive9EnabledFromState(state = {}) {
        const configuration = state.configuration || {};
        if (configuration.drive9Enabled !== undefined || configuration.Drive9Type !== undefined) {
            return this.drive9EnabledFromConfiguration(configuration);
        }
        const resourceValue = state.resources && state.resources.Drive9Type;
        if (resourceValue !== undefined) {
            return String(resourceValue) !== '0';
        }
        return true;
    }

    drive9EnabledFromConfiguration(configuration = {}) {
        if (configuration.drive9Enabled !== undefined) {
            return Boolean(configuration.drive9Enabled);
        }
        if (configuration.Drive9Type !== undefined) {
            return String(configuration.Drive9Type) !== '0';
        }
        return true;
    }

    scanlinesEnabledFromConfiguration(configuration = {}) {
        if (configuration.scanlinesEnabled !== undefined) {
            return Boolean(configuration.scanlinesEnabled);
        }
        for (const name of this.scanlineControlResourceNames()) {
            if (configuration[name] !== undefined) {
                if (String(configuration[name]) === '0') {
                    return false;
                }
            }
        }
        for (const name of this.scanlineControlResourceNames()) {
            if (configuration[name] !== undefined) {
                return true;
            }
        }
        return true;
    }

    effectiveGamepadPort(status = {}) {
        const port = Number(status.gamepadPort) === 1 ? 1 : 2;
        return status.swapPorts ? (port === 1 ? 2 : 1) : port;
    }

    updateDrivePanel(state, unit) {
        const attachment = this.driveAttachment(state, unit);
        const status = this.driveStatus(state, unit);
        const name = attachment ? attachment.name || this.fileName(attachment.path) || 'Attached disk' : 'Empty';
        const nameElement = this.elements[`drive${unit}Name`];
        const ledElement = this.elements[`drive${unit}Led`];
        const positionElement = this.elements[`drive${unit}Position`];
        const ejectElement = this.elements[`drive${unit}Eject`];
        const driveEnabled = unit !== 9 || this.drive9EnabledFromState(state);
        if (nameElement) {
            nameElement.textContent = name;
            nameElement.title = attachment && attachment.path ? attachment.path : name;
        }
        if (ledElement) {
            const active = Boolean(status && status.active);
            ledElement.dataset.active = active ? '1' : '0';
            ledElement.dataset.mounted = attachment || (status && status.attached) ? '1' : '0';
            ledElement.textContent = active ? 'READ' : 'LED';
            ledElement.title = this.drivePositionLabel(status);
        }
        if (positionElement) {
            positionElement.textContent = this.drivePositionLabel(status);
        }
        if (ejectElement) {
            ejectElement.disabled = !attachment || !driveEnabled;
        }
    }

    driveStatus(state, unit) {
        const drives = state && Array.isArray(state.drives) ? state.drives : [];
        return drives.find((item) => item && Number(item.unit) === unit) || null;
    }

    driveFooterLabel(state, unit) {
        const status = this.driveStatus(state, unit);
        const led = status && status.active ? 'read' : status && status.attached ? 'idle' : 'off';
        return `D${unit} ${led} ${this.drivePositionLabel(status)}`;
    }

    drivePositionLabel(status) {
        const track = status && Number.isFinite(Number(status.track)) && Number(status.track) > 0
            ? String(Math.trunc(Number(status.track))).padStart(2, '0')
            : '--';
        const sector = status && Number.isFinite(Number(status.sector)) && Number(status.sector) >= 0
            && status.sector !== null && status.sector !== undefined
            ? String(Math.trunc(Number(status.sector))).padStart(2, '0')
            : '--';
        return `T${track} S${sector}`;
    }

    driveAttachment(state, unit) {
        const attachments = state && Array.isArray(state.mediaAttachments) ? state.mediaAttachments : [];
        for (let index = attachments.length - 1; index >= 0; index -= 1) {
            const item = attachments[index];
            if (item && item.kind === 'disk' && Number(item.unit) === unit) {
                return item;
            }
        }
        return null;
    }

    fileName(path) {
        const text = String(path || '').replace(/\\/g, '/');
        const index = text.lastIndexOf('/');
        return index >= 0 ? text.slice(index + 1) : text;
    }

    decodeUrlPath(pathname) {
        try {
            return decodeURIComponent(String(pathname || ''));
        } catch {
            return String(pathname || '');
        }
    }

    lifecycleLabel(value) {
        const text = String(value || 'created');
        return text ? text[0].toUpperCase() + text.slice(1) : 'Created';
    }

    videoStandard(state) {
        const value = state && state.resources ? state.resources.MachineVideoStandard : null;
        return value ? String(value).toUpperCase() : 'PAL';
    }

    sidFooterLabel(value) {
        switch (this.normalizeSidQuality(value)) {
            case 'fastsid':
                return 'FastSID';
            case 'balanced':
                return 'reSID balanced';
            case 'accurate':
                return 'reSID accurate';
            default:
                return 'reSID';
        }
    }

    audioFooterLabel(status = {}) {
        if (!status.unlocked) {
            return 'Off';
        }
        if (status.muted) {
            return 'Muted';
        }
        return status.active ? 'OK' : 'Ready';
    }

    startFrameLoop() {
        const raf = this.animationApi();
        if (!raf.request || this.frameLoopHandle !== null) {
            return;
        }
        const tick = () => {
            this.frameLoopHandle = null;
            if (this.runtime.state !== 'running') {
                return;
            }
            if (typeof this.runtime.pollVideoFrame === 'function') {
                this.runtime.pollVideoFrame();
                if (typeof this.runtime.pollAudioSamples === 'function') {
                    this.runtime.pollAudioSamples();
                }
                if (this.gamepadEnabled && typeof this.runtime.pollGamepads === 'function') {
                    this.runtime.pollGamepads();
                }
                this.refresh();
            }
            this.frameLoopHandle = raf.request(tick);
        };
        this.frameLoopHandle = raf.request(tick);
    }

    startAudioLoop() {
        if (this.audioLoopHandle !== null || !this.runtime || typeof this.runtime.pollAudioSamples !== 'function') {
            return;
        }
        const state = typeof this.runtime.readState === 'function' ? this.runtime.readState() : {};
        if (!state.audio || !state.audio.unlocked || state.audio.active === false || state.audio.muted) {
            return;
        }
        const view = this.document && this.document.defaultView ? this.document.defaultView : globalThis;
        const set = typeof view.setInterval === 'function' ? (callback, ms) => view.setInterval(callback, ms) : null;
        if (!set) {
            return;
        }
        this.audioLoopHandle = set(() => {
            if (this.runtime.state !== 'running') {
                return;
            }
            this.runtime.pollAudioSamples();
        }, 8);
    }

    stopAudioLoop() {
        if (this.audioLoopHandle === null) {
            return;
        }
        const view = this.document && this.document.defaultView ? this.document.defaultView : globalThis;
        const clear = typeof view.clearInterval === 'function' ? (handle) => view.clearInterval(handle) : null;
        if (clear) {
            clear(this.audioLoopHandle);
        }
        this.audioLoopHandle = null;
    }

    stopFrameLoop() {
        const raf = this.animationApi();
        if (this.frameLoopHandle !== null && raf.cancel) {
            raf.cancel(this.frameLoopHandle);
        }
        this.frameLoopHandle = null;
    }

    animationApi() {
        const view = this.document && this.document.defaultView ? this.document.defaultView : globalThis;
        const request = typeof view.requestAnimationFrame === 'function'
            ? (callback) => view.requestAnimationFrame(callback)
            : null;
        const cancel = typeof view.cancelAnimationFrame === 'function'
            ? (handle) => view.cancelAnimationFrame(handle)
            : null;
        return { request, cancel };
    }
}

function escapeHtml(value) {
    return String(value).replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
}

function formatDiagnosticValue(value) {
    if (typeof value === 'string') {
        return value;
    }
    if (value && typeof value === 'object') {
        try {
            const json = JSON.stringify(value);
            if (json && json !== '{}') {
                return json;
            }
        } catch {
            // Fall through to String(value).
        }
    }
    return String(value);
}

function copyBytes(value) {
    if (value instanceof Uint8Array) {
        return new Uint8Array(value);
    }
    if (ArrayBuffer.isView(value)) {
        return new Uint8Array(value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength));
    }
    if (value instanceof ArrayBuffer) {
        return new Uint8Array(value.slice(0));
    }
    return new Uint8Array();
}

export function createViceWebAppShell(options = {}) {
    return new ViceWebAppShell(options);
}
