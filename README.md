# vice-x64-ide

The modified VICE emulator source used by **x64 IDE**, published for review
by the VICE developers. This repository contains the emulator and its native
integration changes; the x64 IDE application is a separate project.

## Reviewing the changes

- [`tree/src`](tree/src) contains the current modified emulator source.
- The `web64-baseline` tag identifies the frozen **Web64-modified** VICE source
  before the x64 native adaptations. It is not a pristine upstream VICE release.
- The subsequent commit contains the native changes, so they can be reviewed
  with `git diff web64-baseline..main -- tree/src`.
- [`patches`](patches) contains the twelve exact native patches, already
  applied to the current tree. Patch paths are relative to `tree/`.
- [`review/publication.json`](review/publication.json) lists each file the
  first publication (patches 0001–0004, 4 November 2026) changed, with its
  baseline and published SHA-256.

The inherited Web64 modifications include the profiler, debugger hooks and
memory/media injection mechanisms. The x64 work retains that modified C/C++
emulator rather than replacing it. Native adaptations include:

1. **Native headless host** — enables the retained hooks with
   `WEB64_HOST_NATIVE`, using a bounded binary process protocol rather than
   browser transport. Control, debugger and injection operations run at the
   emulator's safe points. Replies carry copied data rather than native pointers.
2. **Windows pacing** — a high-resolution waitable timer and more frequent
   host synchronization for the resident emulator.
3. **Profiler byte generations** — tracks individual written bytes so unrelated
   data writes on a code page do not invalidate that code's identity.
4. **Debugger bank/actions** — bank-aware inspection and breakpoint ownership,
   hit/action controls and the corresponding native protocol handling.
5. **SID tracker loop checkpoint** (0005) — one checkpoint of the emulated
   machine and the SID state that the tracker's loop returns to.
6. **SID tracker seek** (0006) — playing from a chosen point of a song.
7. **SID tracker live write** (0007) — small memory writes into the running
   song at the emulator's safe point.
8. **SID tracker metronome click** (0008) — a click mixed into the monitor
   output only, never into the emulated sound.
9. **Warp render rate** (0009) — warp draws at the machine's own frame rate.
10. **Linux host** (0010) — the native host on Linux: shared memory and the
    launch permit over POSIX, the log in the XDG state folder.
11. **Linux profile directories** (0011) — the XDG folders made on a first
    launch, safely when two helpers start together.
12. **Linux audio loader** (0012) — the optional audio host loaded as a
    shared library on Linux.

The source also contains the native frame/audio delivery and optional audio
host loading interfaces. The IDE's UI, Rust compiler and host-side clients
are not part of this repository.

## Source identity

The frozen Web64 VICE capture is
`sha256:97f804e16e8f6b2ab8961a8327267621b848cbf7fcffab4bd422d81432f883ab`,
original Git revision `d7543be1cd5452d38eeccf020345490a2b34a2e7`.
It contains 3,021 baseline `src/` files; the native tree contains 3,037.

[`manifest.json`](manifest.json) is the original, unmodified full-capture
inventory. [`prepared.json`](prepared.json) records the SHA-256 of every file
in [`tree`](tree) and of the twelve patches; the tree was checked against it,
and against the locked capture and the exact patch series, when it was
published. This repository has its own Git history. It does not contain the
x64 IDE repository's history.

## Which x64 IDE builds use it

The tag `x64-ide-1.0.4-linux` is the source of the two VICE helpers in x64
IDE 1.0.4 for Linux (the Flatpak `com.x64ide.X64IDE`,
`/app/x64-ide/runtime/vice/normal/x64sc` and `.../profiling/x64sc`). The ROM
and drive data they run with are VICE 3.10's own, unmodified, from the same
capture; they are installed with x64 IDE (`runtime/vice/data`) and are not
part of this repository.

## Building the helpers

[`tree`](tree) is a complete build tree: the patched `src/` and, unmodified
from the same capture, the Autotools support (`configure`, `Makefile.in`,
`m4/`), the dependency make fragment (`build/web/`), `doc/` and the `data/`
folders' Makefile templates (configure needs them; the build uses no data
file). [`review/build-native.sh`](review/build-native.sh) is
the exact recipe x64 IDE builds with: the headless UI, `VICE_WEB=1` and
`WEB64_HOST_NATIVE=1`, and a normal and a profiler-enabled variant. GTK, SDL
and Emscripten are not used.

On Linux (as x64 IDE's helpers are built, on Ubuntu 24.04 / Linux Mint 22:
GCC, G++, GNU make and zlib's headers, `sudo apt install build-essential
zlib1g-dev`), from this repository's root:

    sh review/build-native.sh tree ../vice-normal normal
    sh review/build-native.sh tree ../vice-profiling profiling

The helpers are `../vice-normal/src/x64sc` and `../vice-profiling/src/x64sc`.
Built this way on the same system, they are byte-identical to the ones x64
IDE 1.0.4 for Linux ships when the checkout and the build folders have the
paths x64 IDE's build used (this repository at
`/home/mmethodz/x64-build/vice-native-owned-linux-v1`, the builds in
`/home/mmethodz/x64-build/vice-native-normal-linux-v1` and
`.../vice-native-profiler-linux-v1`); elsewhere they differ only in the source
path compiled into four assert messages and the debug information. On Windows the same script runs in MSYS2 UCRT64.
x64 IDE runs a helper of your own instead of its bundled one with
`--normal-helper` and `--profiling-helper`, for example

    flatpak run com.x64ide.X64IDE --normal-helper $HOME/vice-normal/src/x64sc \
        --profiling-helper $HOME/vice-profiling/src/x64sc

## Licence and notices

VICE's existing **GPL-2.0-or-later** licence and individual source notices are
retained. See [`COPYING`](COPYING) and the captured upstream
[`README`](README), including its copyright and third-party notices.
Bundled components retain their respective notices in the source tree.

This publication supports review of the modifications and a separate request
for special distribution permission. It does not claim that any licence
exception has been granted or change the existing licence terms.
