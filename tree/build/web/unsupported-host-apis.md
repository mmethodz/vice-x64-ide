# Unsupported Host API Inventory

This inventory tracks native host assumptions that must be replaced or explicitly disabled for the browser build lane. Ownership is by future plan slice, not by individual maintainer.

| Area | Evidence | Browser status | Replacement strategy | Owner slice |
| --- | --- | --- | --- | --- |
| Native UI backends | `configure.ac` exposes GTK3, SDL1, SDL2, and headless UI switches. | Disable for baseline except `--enable-headlessui`. | Add browser application shell around runtime API instead of native UI. | DW-09 |
| Real peripheral devices | `configure.ac` exposes `--disable-realdevice`; source tree includes OpenCBM and parallel device surfaces. | Unsupported. | Disable in web lane; replace with virtual media/import workflows. | DW-07, DW-08 |
| RS232 and sockets | `configure.ac` exposes `--disable-rs232`, `--disable-ethernet`, and IPv6 checks; source tree includes `socket.c`, `network.c`, `rawnet.c`, and `rs232drv/`. | Unsupported as direct host APIs. | Disable baseline; later map supported flows to browser-safe transports only where product scope requires it. | DW-02, DW-08 |
| Native sound devices | `configure.ac` exposes ALSA, PulseAudio, OSS, Sun/NetBSD, SDL sound, and PortAudio options. | Unsupported. | Disable native sound drivers; bridge emulator audio buffers to Web Audio/AudioWorklet. | DW-05 |
| MIDI and hardware SID devices | `configure.ac` exposes MIDI, CatWeasel, HardSID, ParSID, and related hardware options. | Unsupported. | Disable in web lane; document unsupported hardware or emulate through browser-safe abstractions later. | DW-05, DW-08 |
| Host filesystem paths | Source tree includes `sysfile.c`, `findpath.c`, `rawfile.c`, `zfile.c`, `fileio/`, and ROM/data asset lookups. | Requires virtual filesystem and packaged assets. | Use the Slice 02 browser platform path/resource/file seam for initial routing; move durable persistence and asset manifests into later slices. | DW-02, DW-07, DW-13 |
| Timers and sleep scheduling | `src/arch/shared/archdep_tick.c` and `archdep_usleep.c` use native monotonic clock and sleep APIs. | Browser main thread cannot block on native sleep semantics. | Route browser builds through the Slice 02 monotonic-time and async sleep callbacks before runtime loop integration. | DW-02, DW-03 |
| Logging and diagnostics | `log.h` exposes channel-style logging and diagnostic levels are needed by audio/video/input slices. | Browser logs must be capturable by the JS runtime and UI, not only printed to stdio. | Route platform diagnostics through a structured event sink that preserves level, channel, timestamp, and detail payload. | DW-02, DW-05, DW-10 |
| Lifecycle control | Native entry points assume process startup/shutdown ownership. | Browser modules need explicit install, pause/resume, and teardown ownership. | Use the Slice 02 lifecycle callback as the first install/shutdown boundary; expand into runtime API lifecycle calls in Slice 03. | DW-02, DW-03 |
| Process and install layout | Autotools configure/install assumes a host prefix and native toolchain layout. | Browser artifacts need static packaging. | Keep web output under `build/web/out`; add PWA/static packaging after runtime API and assets stabilize. | DW-13 |

The first web build profile disables direct host integrations and targets a headless `x64sc` module. APIs listed here are not removed from native builds.
