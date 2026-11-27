# VICE Web Build Baseline

This directory contains the first deterministic browser build lane for the VICE web app conversion. It is intentionally isolated from the native autotools recursion so the desktop build remains available while the WebAssembly lane is brought up.

## Prerequisites

- Emscripten SDK with `emcc`, `emconfigure`, and `emmake` on `PATH`.
- A POSIX shell for `build-web.sh`.
- POSIX build tools required by VICE configure: `make`, `flex` or `lex`, and `byacc`, `yacc`, or `bison`.
- `xa` or `xa65` for VICE data assembly.
- Node.js 18 or newer for the smoke test.
- The checked-out VICE source tree with generated autotools files present.

## Build Command

From the repository root on a POSIX shell:

```sh
./build/web/build-web.sh
```

On Windows, activate emsdk before running the lane. The PowerShell wrapper also prepends common POSIX tool locations, preferring `C:\msys64\usr\bin` over Git's partial shell environment when MSYS2 is installed. Set `VICE_WEB_POSIX_BIN` to override that discovery.

```cmd
call "..\emsdk\emsdk_env.bat"
powershell -NoProfile -ExecutionPolicy Bypass -File build\web\build-web.ps1
```

The PowerShell preflight wrapper can also be used from an already activated environment:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File build/web/build-web.ps1
```

Serve the browser app with the project-local server so `.mjs` and `.wasm` are sent with browser-compatible MIME types:

```powershell
& "C:\Program Files\Python314\python.exe" build\web\serve-web.py --port 8090
```

Then open `http://127.0.0.1:8090/smoke-test.html`.

## React Static App

The deployable React wrapper lives in `build/web/react/` and is branded as `Web64 (VICE 3.10 Port)`. Build the WebAssembly artifacts first, then build the static React app:

```powershell
call "..\emsdk\emsdk_env.bat"
powershell -NoProfile -ExecutionPolicy Bypass -File build\web\build-web.ps1
cd build\web\react
npm install
npm run build
```

For Hostinger, use `build/web/react` as the app root with install command `npm install`, build command `npm run build`, and output directory `dist`, or upload the locally built `build/web/react/dist/` directory. For Vercel, use `build/web/react` as the project root with build command `npm run build` and output directory `dist`. The React package includes Hostinger `.htaccess` and Vercel header config for the COOP/COEP headers needed by the SharedArrayBuffer audio path. The generated `build/web/out/` artifacts must be included in repo/zip deployments because the host build should only run the React packaging step, not the Emscripten build lane.

The script writes all generated files under `build/web/out/` and does not mutate the native build directory. It configures a headless C64SC-oriented build with browser-hostile peripherals disabled, uses the virtual prefix `/vice`, enables Emscripten zlib with `-sUSE_ZLIB=1`, links with Asyncify for browser event-loop yields, exports the Emscripten `FS`, `callMain`, `HEAPU8`, boot, reset, and frame-buffer methods, preloads the source `data/` tree into `/vice/share/vice`, normalizes generated Emscripten tool paths that contain Windows spaces, builds the missing `linenoise-ng` archive used by the `x64sc` link, then invokes the existing `x64sc` target through `emmake`. The Emscripten launcher is copied from the extensionless autotools output to `build/web/out/build/src/x64sc.js`, with `x64sc.wasm` and `x64sc.data` beside it and a local `package.json` marker for Node ESM smoke tests.

The default configure arguments are:

```sh
--host=wasm32-unknown-emscripten
--enable-headlessui
--disable-realdevice
--disable-rs232
--disable-ethernet
--disable-midi
--without-alsa
--without-pulse
--without-oss
--without-sun
--without-portaudio
--without-libcurl
--without-png
--disable-html-docs
--disable-pdf-docs
ar_check=no
```

Extra configure arguments may be appended with `VICE_WEB_CONFIGURE_FLAGS`:

```sh
VICE_WEB_CONFIGURE_FLAGS="--disable-openmp" ./build/web/build-web.sh
```

## Smoke Test

After a successful build, run:

```sh
node build/web/smoke-test.mjs build/web/out/build/src/x64sc.js
```

The smoke test imports the generated Emscripten module factory and verifies that an instance can be created without starting the emulator main loop, with packaged C64 ROM data plus the boot and frame-buffer exports visible. The browser equivalent is `build/web/smoke-test.html`.

## Browser Platform Abstraction

Slice 02 adds a browser platform contract under `src/arch/web/` and a JavaScript reference adapter under `build/web/platform-abstraction.mjs`. The adapter covers the first web seams for lifecycle state, diagnostics, monotonic time, sleep scheduling, path normalization, packaged resources, and virtual user files.

Run the harness without Emscripten:

```sh
node --check build/web/platform-abstraction.mjs
node --check build/web/platform-abstraction.test.mjs
node build/web/platform-abstraction.test.mjs
```

The C-facing `web_platform` contract is not yet wired into the native or web build targets. It is intentionally isolated until the Emscripten build lane is available and the runtime API slice can bind callbacks from the generated module.

## Emulator Runtime API

Slice 03 adds the browser-facing runtime facade under `build/web/runtime-api.mjs` with its public TypeScript contract in `build/web/runtime-api.d.ts`. The facade wraps an Emscripten module instance or module factory and exposes lifecycle, machine selection, reset, pause/resume, step, media loading, resource set/read, input events, frame/audio status, snapshots, and error reporting.

Run the harness without Emscripten:

```sh
node --check build/web/runtime-api.mjs
node --check build/web/runtime-api.test.mjs
node build/web/runtime-api.test.mjs
```

The facade uses the generated `vice_web_boot` and frame-buffer exports when present, and still probes for future C/Wasm exports such as `vice_web_set_resource`, `vice_web_load_media`, and `vice_web_save_snapshot` while retaining deterministic in-memory state for tests.

## Video, Audio, and Input Slices

Slices 04 through 06 add browser subsystem adapters around the runtime facade:

- `video-renderer.mjs` binds Canvas or OffscreenCanvas-compatible targets, tracks frame pacing, resize/scaling, screenshots, dropped-frame counters, and frame status.
- `audio-pipeline.mjs` models the Web Audio unlock boundary, queueing, AudioWorklet message delivery, mute/volume controls, sample counters, and underrun diagnostics.
- `input-controls.mjs` normalizes keyboard, joystick, paste, pointer, gamepad, and touch control events with a persisted configurable keymap.

DOM clipboard paste is literal text. Runtime clients can request the same
behavior with `runtime.handlePaste(text, { literal: true })`: backslashes remain
text and CRLF/lone CR become one C64 Return. Calls without the option retain the
legacy VICE escaped keyboard-buffer syntax, including `\xNN` for exact PETSCII
command bytes. Recording/replay and worker transport preserve the raw value and
literal flag; quoting occurs once at the native boundary. This does not expand
the native character repertoire or bypass the receiving program's input limits.

Run the harnesses without Emscripten:

```sh
node --check build/web/video-renderer.mjs
node --check build/web/audio-pipeline.mjs
node --check build/web/input-controls.mjs
node --check build/web/runtime-api.mjs
node --check build/web/video-renderer.test.mjs
node --check build/web/audio-pipeline.test.mjs
node --check build/web/input-controls.test.mjs
node --check build/web/runtime-api.test.mjs
node build/web/video-renderer.test.mjs
node build/web/audio-pipeline.test.mjs
node build/web/input-controls.test.mjs
node build/web/runtime-api.test.mjs
```

The browser smoke page now creates a runtime wrapper after module instantiation, auto-starts the web boot export, and polls the headless frame buffer into a canvas. Web Audio output from SID/PSID, real input delivery to the C core, and real media attachment still require additional C/Wasm exports.

## Media, Filesystem, and Persistence

Slice 07 adds `media-persistence.mjs`, a browser-side virtual media manager used by the runtime facade. It classifies disk, tape, cartridge, PRG, PSID, snapshot, and screenshot extensions; writes imported bytes into the platform virtual filesystem; stores persistent state in a `localStorage`-compatible browser storage adapter; and exports/imports a versioned JSON persistence bundle for reload and manual backup workflows.

The runtime facade now exposes `importMediaFiles`, `listMedia`, `readMedia`, `exportPersistentState`, `importPersistentState`, `saveConfiguration`, and `loadConfiguration` alongside the existing `loadMedia` API. The smoke page accepts media through both a file picker and drag/drop, then persists the import manifest for reload.

Run the harnesses without Emscripten:

```sh
node --check build/web/media-persistence.mjs
node --check build/web/media-persistence.test.mjs
node --check build/web/runtime-api.mjs
node --check build/web/runtime-api.test.mjs
node build/web/media-persistence.test.mjs
node build/web/runtime-api.test.mjs
```

Real disk/tape/cartridge attachment still depends on future generated C/Wasm exports behind `vice_web_load_media`; until then this slice verifies the browser import, virtual filesystem, persistence, and runtime API contract around that attachment point.

## Machines, Drives, and Peripheral Coverage

Slice 08 adds `machine-catalog.mjs`, a browser-side machine and peripheral catalog for C64/C64SC, C128, VIC-20, Plus/4, PET, CBM-II, C64DTV, SCPU64, and VSID profiles. The catalog records browser-facing executable ids, aliases, supported media kinds, default drive units, default resources, and feasible peripheral categories.

The runtime facade now exposes `listMachineProfiles`, `getMachineProfile`, `validateMediaAttachment`, and `attachMedia`. Media imports are validated against the active machine before dispatching the future `vice_web_load_media` export, and runtime state includes the active machine profile plus attachment plans for drive, datasette, cartridge, PSID/audio, and snapshot/runtime paths.

Run the harnesses without Emscripten:

```sh
node --check build/web/machine-catalog.mjs
node --check build/web/machine-catalog.test.mjs
node --check build/web/runtime-api.mjs
node --check build/web/runtime-api.test.mjs
node build/web/machine-catalog.test.mjs
node build/web/runtime-api.test.mjs
```

Real per-machine boot and peripheral fidelity remain blocked until the web build can produce generated machine modules and exports. The catalog and attachment plan provide the browser contract that later C/Wasm bindings and UI controls can consume.

## Native Build Boundary

This baseline does not add `build/web` to `build/Makefile.am` or `SUBDIRS`. Native desktop build behavior therefore remains governed by the existing root and `src` autotools files until the web lane has a passing compiler baseline.

## App Shell, Monitor, and Sessions

Slices 09 through 11 add the first usable browser application layer around the runtime facade:

- `app-shell.mjs` mounts the emulator-first browser UI: machine selector, boot/reset/pause controls, media import, display canvas, resource setting controls, media drawer, and diagnostics panel.
- `monitor-debugger.mjs` exposes browser monitor/debugger workflows for breakpoints, registers, memory inspection, disassembly, command execution, telemetry, and diagnostic bundles.
- `session-manager.mjs` implements browser save sessions, explicit restore, autosave policy, and versioned `vice-web-repro` bundles with optional embedded media and snapshot bytes.

Run the harnesses without Emscripten:

```sh
node --check build/web/app-shell.mjs
node --check build/web/monitor-debugger.mjs
node --check build/web/session-manager.mjs
node --check build/web/runtime-api.mjs
node --check build/web/app-shell.test.mjs
node --check build/web/monitor-debugger.test.mjs
node --check build/web/session-manager.test.mjs
node --check build/web/runtime-api.test.mjs
node build/web/app-shell.test.mjs
node build/web/monitor-debugger.test.mjs
node build/web/session-manager.test.mjs
node build/web/runtime-api.test.mjs
```

`smoke-test.html` now opens into the usable app shell. If `build/web/out/build/src/x64sc.js` is unavailable, it uses a browser-shell fallback so UI, storage, monitor, and session workflows can still be exercised while the WebAssembly build lane is being repaired.


## Web64 IDE

### Native debugger ABI and release pairing

The IDE debugger requires the native Web64 debugger capability ABI in both the
ordinary and profiler WASM variants. Version 3 provides side-effect-free
CPU-visible memory inspection, CPU mapping identity, guarded checkpoints with
hit/owner identity, native checkpoint step-past, and an exact one-instruction
step that reports completion even when the PC does not change. The runtime API
throws when a required export is absent; the IDE must not substitute zero-filled
registers or memory for a missing native facility. Drive CPU inspection and
cartridge bank identity are not advertised as supported capabilities.

Version 4 adds bounded, context-aware conditional checkpoint owners. Version 5
adds stop-bound mutation of the C64 main CPU's registers and currently visible
ordinary RAM. Each accepted mutation, including an identical-value write,
advances a native generation; the host also checks a per-runtime stop identity,
CPU mapping, expected value and readback. The Web monitor enters its pause loop
at the reached instruction boundary, so an instruction does not run between
the checkpoint event and the debugger's stopped state. Unsupported hardware,
ROM, cartridge and drive locations remain read-only. Typed C names are resolved
by pinned compiler/runtime metadata in the IDE and still commit through this
same concrete native edit path.

Build the two variants from the same source revision, then run
`build/web/react/scripts/copy-web-runtime.mjs public` with `WEB64_NORMAL_OUT`
and `WEB64_PROFILER_OUT` pointing to their output directories. Do not publish a
frontend with mixed debugger ABI variants. The real-WASM checkpoint probe is
`build/web/react/scripts/probe-debugger-checkpoints.mjs`; it covers mapping
identity, a guarded hit, native step-past, and exact stepping of a self-jump.
`build/web/react/scripts/probe-debugger-v3-native.mjs` additionally checks
register/PC next-instruction effects, RAM mapping/readback, stale generations
and identical-value commits on the real core. Its consecutive-instruction
fixtures include both three-byte instructions and `INY; INX; CPX` so an
accidental multi-instruction Step is observable.
The browser Run Disk fixture and PAL Elite project probe live alongside it.

The running debug registry is pinned to the built dependency closure at launch;
source breakpoints bind to those target/contribution/content identities and use
native byte/mapping guards. A compiled Generated ASM view is distinct from live
Execution bytes. Unknown or ambiguous code remains visible as live disassembly
without claiming a source location. See
`build/web/react/docs/debugger-overhaul-plan.md` and the IDE user manual for the
complete workflow and supported scope.

The browser-local Web64 IDE integration lives under `build/web/web64-ide/` with React route support at `/ide/`. It is a developer shell, not part of the default emulator workflow.

Supported in this slice set:

- `compileWeb64IdeProject()` produces PRG bytes plus symbols, line map, memory ranges, diagnostics, and project JSON.
- The browser assembler supports the complete documented NMOS 6502 instruction matrix (151 opcode/addressing-mode combinations), standard C64 undocumented mnemonics, relative branches, accumulator/immediate/zero-page/absolute/indexed/indirect modes, and automatic zero-page selection.
- Symbols are case-insensitive and may be labels with or without a colon, `name = expression`, or `name .equ expression`. Expressions support decimal/hex/binary/character literals, arithmetic, bitwise operators, shifts, parentheses, current address `*`, and low/high-byte unary operators `<` and `>`.
- Simple parameterized macros use `.macro name parameters` through `.endmacro`. Parameters may be referenced directly, as `\name`, or as `{name}`; `%%label` creates an expansion-local label.
- Data directives include `.byte`, `.word`, `.text`/`.ascii`, `.fill`, and `.org`/`* =`.
- `loadPRG()` and `injectAndRunPRG()` pass generated PRG bytes to `runtime.loadMedia({ kind: 'program', bytes, autorun })` without host files or native launch.
- `createWeb64IdeDebugState()` maps labels/source lines/PC values to runtime debugger state.
- `monitor-debugger.mjs` can bind build metadata and prefers native monitor exports for registers and memory where available.
- `/ide/` provides a separate source editor, diagnostics, symbol list, line map, project/build tree, direct browser file-handle save, generated PRG save, and embedded emulator controls.
- Compiled PRG bytes remain in browser memory until saved or started. Start injects the payload at its compiled load address and sets the CPU program counter to `start`, `entry`, or `_start` when one of those symbols exists; otherwise it starts at the compiled load address. Older runtimes fall back to loading the PRG and entering `SYS <decimal start address>`.
- The IDE center workbench includes a resizable source/editor pane above a bound Web64 emulator canvas. Start boots the emulator lazily, Pause/Resume suspends and continues the native emulation core, and Stop power-resets the C64 to BASIC.
- Virtual `.c` files support inline assembly statements through `asm("...")`, `asm volatile("...")`, `__asm__("...")`, and adjacent C string fragments. The decoded assembly is emitted into the generated Web64 assembly module, so labels and branches share the final assembler symbol namespace.

Deferred browser parity remains explicit: D64 creation requires browser-owned disk image bytes or a browser-safe builder, and Exomizer execution requires a browser/Wasm/static compressor. The browser path must not call Tauri, Electron, c1541, Exomizer executables, local VICE launch, or an external debugger.

Run the harnesses without Emscripten:

```sh
node --check build/web/web64-ide/runtime-handoff.mjs
node --check build/web/web64-ide/assembler-6502.mjs
node --check build/web/web64-ide/debug-state.mjs
node --check build/web/web64-ide/browser-boundaries.mjs
node build/web/web64-ide/runtime-handoff.test.mjs
node build/web/web64-ide/compiler.test.mjs
node build/web/web64-ide/debug-state.test.mjs
node build/web/monitor-debugger.test.mjs
```
