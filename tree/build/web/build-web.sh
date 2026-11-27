#!/bin/sh
set -eu

ROOT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")/../.." && pwd)
VICE_WEB_ENABLE_PROFILER=${VICE_WEB_ENABLE_PROFILER:-0}
case "$VICE_WEB_ENABLE_PROFILER" in
    0) DEFAULT_OUT_DIR="$ROOT_DIR/build/web/out" ;;
    1) DEFAULT_OUT_DIR="$ROOT_DIR/build/web/out-profiler" ;;
    *) echo "error: VICE_WEB_ENABLE_PROFILER must be 0 or 1" >&2; exit 2 ;;
esac
OUT_DIR=${VICE_WEB_OUT_DIR:-"$DEFAULT_OUT_DIR"}
VICE_WEB_VIRTUAL_PREFIX=${VICE_WEB_VIRTUAL_PREFIX:-/vice}

require_tool() {
    if ! command -v "$1" >/dev/null 2>&1; then
        echo "error: required tool '$1' was not found on PATH" >&2
        echo "hint: install and activate the Emscripten SDK and VICE autotools dependencies before running this lane" >&2
        exit 127
    fi
}

require_any_tool() {
    for name in "$@"; do
        if command -v "$name" >/dev/null 2>&1; then
            return 0
        fi
    done
    echo "error: required tool group was not found on PATH: $*" >&2
    echo "hint: install VICE autotools dependencies before running this lane" >&2
    exit 127
}

require_tool emcc
require_tool emconfigure
require_tool emmake
require_tool node
require_tool make
require_any_tool flex lex
require_any_tool byacc yacc bison
require_any_tool xa xa65

# This runs before configure or any destructive/rebuilding step. Existing
# unlabelled/mismatched caches must use a fresh output, never be relabelled.
OUT_DIR=$(node "$ROOT_DIR/build/web/runtime-build-variant.mjs" output "$OUT_DIR" "$VICE_WEB_ENABLE_PROFILER")
# Node returns a Windows absolute path on MSYS. Use one path dialect for
# realpath/configure: Autoconf cannot discover auxiliaries in a spaced C:/ path.
if command -v cygpath >/dev/null 2>&1; then
    OUT_DIR=$(cygpath -u "$OUT_DIR")
fi
BUILD_DIR="$OUT_DIR/build"
HOST_PREFIX_DIR="$OUT_DIR/prefix"
node "$ROOT_DIR/build/web/runtime-build-variant.mjs" prepare "$OUT_DIR" "$VICE_WEB_ENABLE_PROFILER"
mkdir -p "$BUILD_DIR" "$HOST_PREFIX_DIR"
cd "$BUILD_DIR"

set -- \
    --host=wasm32-unknown-emscripten \
    "--prefix=$VICE_WEB_VIRTUAL_PREFIX" \
    --enable-headlessui \
    --with-fastsid \
    --disable-realdevice \
    --disable-rs232 \
    --disable-ethernet \
    --disable-midi \
    --without-alsa \
    --without-pulse \
    --without-oss \
    --without-sun \
    --without-portaudio \
    --without-libcurl \
    --without-png \
    --disable-html-docs \
    --disable-pdf-docs \
    ar_check=no

if [ -n "${VICE_WEB_CONFIGURE_FLAGS:-}" ]; then
    # Intentional word splitting keeps this escape hatch compatible with configure flags.
    set -- "$@" $VICE_WEB_CONFIGURE_FLAGS
fi

CONFIGURE_SCRIPT=$(realpath --relative-to="$BUILD_DIR" "$ROOT_DIR/configure" 2>/dev/null || printf '%s\n' "$ROOT_DIR/configure")

# Keep the first web lane deterministic and separate from native build products.
# Windows/MSYS cannot execute the POSIX configure script directly via emconfigure.
# Keep compiler names path-relative so autoconf does not split absolute paths with spaces.
# VICE requires zlib; Emscripten exposes it through the built-in zlib port.
# Keep Emscripten -s settings out of CFLAGS/CXXFLAGS because most of them are
# linker-only and otherwise produce noisy compile warnings for every object.
VICE_WEB_EMCC_LINK_SETTINGS="-sUSE_ZLIB=1"
VICE_WEB_OPT_FLAGS=${VICE_WEB_OPT_FLAGS:-"-O3"}
VICE_WEB_COMPILE_FLAGS="-DVICE_WEB=1 -DENABLE_PROFILER=$VICE_WEB_ENABLE_PROFILER"
VICE_WEB_ASYNCIFY_SETTINGS=${VICE_WEB_ASYNCIFY_SETTINGS:-"-sASYNCIFY=1"}
VICE_WEB_EMCC_MODULE_SETTINGS="-sMODULARIZE=1 -sEXPORT_ES6=1 -sENVIRONMENT=web,worker,node -sALLOW_MEMORY_GROWTH=1 -sFORCE_FILESYSTEM=1 $VICE_WEB_ASYNCIFY_SETTINGS -sASSERTIONS=0 -sEXPORTED_FUNCTIONS=_main,_malloc,_free,_vice_web_boot,_vice_web_reset,_vice_web_pause,_vice_web_resume,_vice_web_pause_status,_vice_web_boot_status,_vice_web_set_resource,_vice_web_get_resource,_vice_web_reu_export,_vice_web_attach_disk,_vice_web_detach_disk,_vice_web_attach_cartridge,_vice_web_detach_cartridge,_vice_web_cartridge_id,_vice_web_load_psid,_vice_web_disk_name,_vice_web_drive_led,_vice_web_drive_led2,_vice_web_drive_track,_vice_web_drive_half_track,_vice_web_drive_sector,_vice_web_drive_side,_vice_web_drive_image_attached,_vice_web_save_snapshot,_vice_web_load_snapshot,_vice_web_snapshot_pending,_vice_web_snapshot_result,_vice_web_paste_text,_vice_web_write_input,_vice_web_joystick_value,_vice_web_keyboard_row,_vice_web_emulated_fps,_vice_web_cpu_percent,_vice_web_warp_enabled,_vice_web_monitor_register_get,_vice_web_monitor_register_set,_vice_web_monitor_memory_read,_vice_web_monitor_debugger_version,_vice_web_monitor_cpu_mapping,_vice_web_monitor_memory_write,_vice_web_monitor_mutation_generation,_vice_web_monitor_ram_visible,_vice_web_monitor_mutate_memory,_vice_web_monitor_mutate_register,_vice_web_monitor_breakpoint_guard_set,_vice_web_monitor_breakpoint_guard_clear,_vice_web_monitor_owner_set,_vice_web_monitor_owner_clear,_vice_web_monitor_owner_match_count,_vice_web_monitor_owner_match_id,_vice_web_monitor_owner_unavailable_count,_vice_web_monitor_breakpoint_step_past,_vice_web_monitor_step_instruction,_vice_web_frame_step_version,_vice_web_frame_step_epoch,_vice_web_frame_step_arm,_vice_web_frame_step_status,_vice_web_frame_step_stop_epoch,_vice_web_frame_step_stop_pc,_vice_web_frame_step_stop_mapping,_vice_web_frame_step_stop_line,_vice_web_frame_step_stop_cycle,_vice_web_frame_step_stop_clock_lo,_vice_web_frame_step_stop_clock_hi,_vice_web_monitor_breakpoint_hit_memspace,_vice_web_monitor_breakpoint_hit_mapping,_vice_web_monitor_breakpoint_hit_kind,_vice_web_monitor_breakpoint_hit_checkpoint_id,_vice_web_monitor_breakpoint_hit_guard_id,_vice_web_monitor_breakpoint_set,_vice_web_monitor_breakpoint_clear,_vice_web_monitor_breakpoint_hit_pending,_vice_web_monitor_breakpoint_hit_address,_vice_web_monitor_breakpoint_hit_clear,_vice_web_monitor_disassemble,_vice_web_run_program,_vice_web_run_program_pending,_vice_web_run_program_result,_vice_web_frame_pixels,_vice_web_frame_width,_vice_web_frame_height,_vice_web_frame_number,_vice_web_frame_refresh_count,_vice_web_frame_source_nonzero,_vice_web_frame_render_nonblack,_vice_web_frame_rendermode,_vice_web_frame_palette_entries,_vice_web_frame_ready,_vice_web_audio_samples,_vice_web_audio_sample_count,_vice_web_audio_consume,_vice_web_audio_reset,_vice_web_audio_set_enabled,_vice_web_audio_queued_samples,_vice_web_audio_sample_rate,_vice_web_audio_channels,_vice_web_audio_overrun_count -sEXPORTED_RUNTIME_METHODS=FS,callMain,ccall,HEAPU8,UTF8ToString"
VICE_WEB_RUNTIME_DATA_STAGE="$BUILD_DIR/runtime-data/c64-shared"
VICE_WEB_RUNTIME_DATA_MANIFEST="$OUT_DIR/c64-shared-data-manifest.json"
node "$ROOT_DIR/build/web/prepare-runtime-data.mjs" \
    --manifest "$ROOT_DIR/build/web/runtime-data/c64-shared.json" \
    --source-root "$ROOT_DIR/data" \
    --stage-dir "$VICE_WEB_RUNTIME_DATA_STAGE" \
    --output-manifest "$VICE_WEB_RUNTIME_DATA_MANIFEST"
VICE_WEB_EMCC_DATA_SETTINGS="--preload-file=../runtime-data/c64-shared@$VICE_WEB_VIRTUAL_PREFIX/share/vice"

# Keep MSYS path conversion away from virtual Emscripten paths such as /vice.
case "${MSYS2_ARG_CONV_EXCL:-}" in
    *"--prefix=*"*) ;;
    "") export MSYS2_ARG_CONV_EXCL="--prefix=*;--preload-file=*" ;;
    *) export MSYS2_ARG_CONV_EXCL="$MSYS2_ARG_CONV_EXCL;--prefix=*;--preload-file=*" ;;
esac

emconfigure sh "$CONFIGURE_SCRIPT" "$@" CC=emcc CXX=em++ AR=emar RANLIB=emranlib NM=emnm \
    CFLAGS="${CFLAGS:-$VICE_WEB_OPT_FLAGS} $VICE_WEB_COMPILE_FLAGS" \
    CXXFLAGS="${CXXFLAGS:-$VICE_WEB_OPT_FLAGS} $VICE_WEB_COMPILE_FLAGS" \
    LDFLAGS="${LDFLAGS:-} $VICE_WEB_OPT_FLAGS $VICE_WEB_EMCC_LINK_SETTINGS"

node "$ROOT_DIR/build/web/runtime-build-variant.mjs" verify "$OUT_DIR" "$VICE_WEB_ENABLE_PROFILER"

# emconfigure may expand Emscripten tool names to Windows paths containing spaces.
# Generated Makefiles execute those unquoted paths through POSIX make, so normalize them back to PATH-resolved names.
find . -name Makefile -type f -exec sed -i \
    -e 's|^AR = .*emar\.exe$|AR = emar|' \
    -e 's|^RANLIB = .*emranlib\.exe$|RANLIB = emranlib|' \
    -e 's|^NM = .*emnm\.bat$|NM = emnm|' \
    -e 's|^NM = .*emnm\.exe$|NM = emnm|' \
    -e "s|^prefix = .*|prefix = $VICE_WEB_VIRTUAL_PREFIX|" \
    -e "s|-DVICE_DATADIR='\".*\"'|-DVICE_DATADIR='\"$VICE_WEB_VIRTUAL_PREFIX/share/vice\"'|" \
    -e 's|^\(VICE_CFLAGS = \)-g |\1|' \
    -e 's|^\(VICE_CXXFLAGS = \)-g |\1|' \
    -e 's|^\(VICE_OBJCFLAGS = \)-g |\1|' \
    -e 's|^\(AM_CFLAGS = \)-g |\1|' \
    -e 's|^\(AM_CXXFLAGS = \)-g |\1|' \
    -e 's|^\(AM_OBJCFLAGS = \)-g |\1|' \
    -e 's|^\(CFLAGS = \)-g |\1|' \
    -e 's|^\(CXXFLAGS = \)-g |\1|' \
    -e 's|^\(OBJCFLAGS = \)-g |\1|' \
    -e 's|^\(LINK = \$(CXX) \)-g |\1|' \
    {} +
sed -i \
    -e 's|^SUBDIRS = hwsiddrv mididrv socketdrv sounddrv|SUBDIRS = hwsiddrv mididrv sounddrv|' \
    -e 's|^DIST_SUBDIRS = hwsiddrv mididrv socketdrv sounddrv hotkeys|DIST_SUBDIRS = hwsiddrv mididrv sounddrv hotkeys|' \
    src/arch/shared/Makefile
sed -i \
    -e 's|/\* #undef HAVE_INTTYPES_H \*/|#define HAVE_INTTYPES_H 1|' \
    -e 's|/\* #undef HAVE_STDINT_H \*/|#define HAVE_STDINT_H 1|' \
    -e 's|/\* #undef HAVE_SYS_TIME_H \*/|#define HAVE_SYS_TIME_H 1|' \
    -e "s|^#define PREFIX .*|#define PREFIX \"$VICE_WEB_VIRTUAL_PREFIX\"|" \
    src/config.h

# The upstream infocontrib Makefile recipe leaves its source paths unquoted.
# On a Windows checkout with spaces, its year lookup splits the path
# and can feed a malformed expression to sed. Generate this unchanged VICE
# header with quoted paths before make sees the target.
if [ ! -s "$BUILD_DIR/src/infocontrib.h" ]; then
    contrib_year=$(sed -n 's/^#define VICEDATE_YEAR[[:space:]]*//p' "$ROOT_DIR/src/vicedate.h" | head -n 1)
    case "$contrib_year" in
        ''|*[!0-9]*) echo "error: VICE contributor year is unavailable" >&2; exit 1 ;;
    esac
    (
        cd "$BUILD_DIR/src"
        sh "$ROOT_DIR/src/buildtools/geninfocontrib_h.sh" infocontrib.h "$contrib_year" \
            < "$ROOT_DIR/doc/vice.texi" | LC_ALL=C sed -f "$ROOT_DIR/src/buildtools/infocontrib.sed" \
            > infocontrib.h.iso
        test -s infocontrib.h.iso
        iconv -f ISO-8859-15 -t UTF-8 infocontrib.h.iso > infocontrib.h
        test -s infocontrib.h
        rm -f infocontrib.h.iso team.tmp
    )
fi
emmake make -C src/lib/linenoise-ng
rm -f \
    "$BUILD_DIR/src/lib/md5/md5.o" \
    "$BUILD_DIR/src/lib/md5/libmd5.a"
emmake make -C src/lib/md5
rm -f \
    "$BUILD_DIR/src/arch/headless/libarch.a" \
    "$BUILD_DIR/src/arch/headless/main.o" \
    "$BUILD_DIR/src/arch/headless/video.o" \
    "$BUILD_DIR/src/arch/headless/vsyncarch.o" \
    "$BUILD_DIR/src/arch/shared/archdep_get_vice_datadir.o" \
    "$BUILD_DIR/src/arch/shared/libarchdep.a" \
    "$BUILD_DIR/src/sid"/*.o \
    "$BUILD_DIR/src/sid/libsid.a" \
    "$BUILD_DIR/src/viciisc/vicii-resources.o" \
    "$BUILD_DIR/src/viciisc/libviciisc.a" \
    "$BUILD_DIR/src/vsid" \
    "$BUILD_DIR/src/vsid.js" \
    "$BUILD_DIR/src/vsid.wasm" \
    "$BUILD_DIR/src/vsid.data" \
    "$BUILD_DIR/src/x64sc" \
    "$BUILD_DIR/src/x64sc.js" \
    "$BUILD_DIR/src/x64sc.wasm" \
    "$BUILD_DIR/src/x64sc.data"
# Refresh the configured native archive closure. Merely requesting x64sc/vsid
# can successfully relink stale .a files without ever visiting changed sources.
emmake make -C src -f Makefile -f "$ROOT_DIR/build/web/runtime-dependencies.mk" web64-runtime-dependencies \
    WEB64_RUNTIME_DEPENDENCY_RULES="$ROOT_DIR/build/web/runtime-dependencies.mk" \
    LDFLAGS="${LDFLAGS:-} $VICE_WEB_OPT_FLAGS $VICE_WEB_EMCC_LINK_SETTINGS $VICE_WEB_EMCC_MODULE_SETTINGS $VICE_WEB_EMCC_DATA_SETTINGS"
# Fail BEFORE the expensive Wasm link if an Autotools recursion ever drops an
# included-source dependency again. Question mode is read-only and does not
# restart configuration or rebuild an already-current object.
emmake make -C src/c64 -f Makefile -f "$ROOT_DIR/build/web/runtime-dependencies.mk" \
    web64_runtime_archive_dir=c64 --question c64cpusc.o c64memsc.o
emmake make -C src/viciisc -f Makefile -f "$ROOT_DIR/build/web/runtime-dependencies.mk" \
    web64_runtime_archive_dir=viciisc --question vicii-cycle.o
emmake make -C src -f Makefile -f "$ROOT_DIR/build/web/runtime-dependencies.mk" x64sc vsid \
    LDFLAGS="${LDFLAGS:-} $VICE_WEB_OPT_FLAGS $VICE_WEB_EMCC_LINK_SETTINGS $VICE_WEB_EMCC_MODULE_SETTINGS $VICE_WEB_EMCC_DATA_SETTINGS"

for emulator in x64sc vsid; do
    if [ -f "$BUILD_DIR/src/$emulator" ]; then
        cp "$BUILD_DIR/src/$emulator" "$BUILD_DIR/src/$emulator.js"
    fi
done
printf '%s\n' '{"type":"module"}' > "$BUILD_DIR/src/package.json"
node "$ROOT_DIR/build/web/verify-runtime-data-package.mjs" \
    --artifacts-dir "$BUILD_DIR/src" \
    --manifest "$VICE_WEB_RUNTIME_DATA_MANIFEST"

cat > "$OUT_DIR/README.txt" <<EOF
VICE web output (ENABLE_PROFILER=$VICE_WEB_ENABLE_PROFILER)

Build directory: $BUILD_DIR
Host prefix scratch directory: $HOST_PREFIX_DIR
Virtual prefix: $VICE_WEB_VIRTUAL_PREFIX
Packaged VICE data: $VICE_WEB_VIRTUAL_PREFIX/share/vice
Packaged data manifest: $VICE_WEB_RUNTIME_DATA_MANIFEST
Smoke test: node build/web/smoke-test.mjs $OUT_DIR/build/src/x64sc.js
Emulator SID smoke test: node build/web/sid-preview-smoke.mjs $OUT_DIR/build/src/x64sc.js
VSID smoke test: node build/web/vsid-preview-smoke.mjs $OUT_DIR/build/src/vsid.js
EOF
