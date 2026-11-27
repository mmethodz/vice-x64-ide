/* x64-owned lifecycle/ABI adapter, GPL-2.0-or-later, like VICE.
 * x64-native-audio-host-api.h is a byte-identical build-stage mirror of
 * native/audio/x64_audio_host.h, the authoritative private C ABI.
 * Only explicit -x64-audio-host absolute paths can load a playback module.
 */
#include "x64-native-audio-host.h"
#include "x64-native-audio-host-api.h"
#include <stdlib.h>
#include <string.h>
#ifdef WINDOWS_COMPILE
#include <windows.h>
#include <wchar.h>
#elif defined(LINUX_COMPILE)
#include <dlfcn.h>
#include <errno.h>
#include <limits.h>
#include <pthread.h>
#include <semaphore.h>
#include <unistd.h>
#endif
#if defined(WINDOWS_COMPILE) || defined(LINUX_COMPILE)
typedef char x64_audio_config_size[(sizeof(X64AudioHostConfig) == 64) ? 1 : -1];
typedef char x64_audio_input_size[(sizeof(X64AudioHostInput) == 64) ? 1 : -1];
typedef char x64_audio_control_size[(sizeof(X64AudioHostControl) == 32) ? 1 : -1];
typedef char x64_audio_status_size[(sizeof(X64AudioHostStatus) == 176) ? 1 : -1];
typedef char x64_audio_api_size[(sizeof(X64AudioHostApi) == 72) ? 1 : -1];
#ifdef WINDOWS_COMPILE
static HANDLE x64_play_thread, x64_play_stop;
static volatile LONG x64_play_state, x64_play_error, x64_play_calls;
static wchar_t x64_play_path[32768];
#define PLAY_READ(v) InterlockedCompareExchange(&(v), 0, 0)
#define PLAY_SET(v, n) InterlockedExchange(&(v), (n))
#define PLAY_ADD(v, n) InterlockedExchangeAdd(&(v), (n))
#else
static int x64_play_state, x64_play_error, x64_play_calls, x64_play_active;
static sem_t x64_play_stop;
static char x64_play_path[PATH_MAX];
#define PLAY_READ(v) __atomic_load_n(&(v), __ATOMIC_SEQ_CST)
#define PLAY_SET(v, n) __atomic_store_n(&(v), (n), __ATOMIC_SEQ_CST)
#define PLAY_ADD(v, n) __atomic_fetch_add(&(v), (n), __ATOMIC_SEQ_CST)
#endif
static X64AudioHostApi x64_play_api;
static X64AudioHost *x64_play_host;
static uint64_t x64_play_runtime, x64_play_epoch, x64_play_apply, x64_play_generation = 1;
static int x64_play_paused, x64_play_warp, x64_play_suspended, x64_play_running = 1, x64_play_synced;
static int x64_play_resources_ready;

static int x64_play_enter(void)
{
    PLAY_ADD(x64_play_calls, 1);
    if (PLAY_READ(x64_play_state) == 2) return 1;
    PLAY_ADD(x64_play_calls, -1);
    return 0;
}
static void x64_play_leave(void) { PLAY_ADD(x64_play_calls, -1); }
static int x64_play_call_control(uint32_t operation, uint32_t value, float volume)
{
    X64AudioHostControl control;
    int result;
    if (!x64_play_enter()) return X64_AUDIO_HOST_PENDING;
    memset(&control, 0, sizeof(control));
    control.abi_version = 1; control.struct_bytes = sizeof(control);
    control.operation = operation; control.value = value; control.volume = volume;
    result = x64_play_api.control(x64_play_host, &control);
    x64_play_leave();
    return result;
}
/* ST4p: the SID tracker's metronome click at core clock `clock` (flags bit0
 * the bar's first beat; 2 alone drops every click waiting), with the
 * machine's cycles a second for the host to place it in its samples. */
static int x64_play_call_click(uint32_t flags, float gain, uint64_t clock)
{
    X64AudioHostControl control;
    int result;
    if (!x64_play_enter()) return X64_AUDIO_HOST_PENDING;
    memset(&control, 0, sizeof(control));
    control.abi_version = 1; control.struct_bytes = sizeof(control);
    control.operation = X64_AUDIO_CONTROL_CLICK; control.value = flags; control.volume = gain;
    control.reserved[0] = (uint32_t)clock; control.reserved[1] = (uint32_t)(clock >> 32);
    control.reserved[2] = flags == 2 ? 0u : (uint32_t)machine_get_cycles_per_second();
    result = x64_play_api.control(x64_play_host, &control);
    x64_play_leave();
    return result;
}
static void x64_play_lifecycle_run(void)
{
#ifdef WINDOWS_COMPILE
    HMODULE module;
#else
    void *module;
#endif
    X64AudioHostConfig config;
    typedef int32_t (*get_api_fn)(uint32_t, uint32_t, X64AudioHostApi *);
    get_api_fn get_api;
    int result;
#ifdef WINDOWS_COMPILE
    module = LoadLibraryExW(x64_play_path, NULL,
        LOAD_LIBRARY_SEARCH_DLL_LOAD_DIR | LOAD_LIBRARY_SEARCH_SYSTEM32);
    if (!module) goto windows_failure;
    /* Windows FARPROC/function-pointer widths match this 64-bit C ABI. memcpy
     * avoids a cross-toolchain C function-pointer cast or allocator boundary. */
    {
        FARPROC address = GetProcAddress(module, "x64_audio_host_v1_get_api");
        if (!address) { PLAY_SET(x64_play_error, ERROR_PROC_NOT_FOUND); goto failure; }
        memcpy(&get_api, &address, sizeof(get_api));
    }
#else
    module = dlopen(x64_play_path, RTLD_NOW | RTLD_LOCAL);
    if (!module) { PLAY_SET(x64_play_error, -ENOENT); goto load_failure; }
    {
        void *address = dlsym(module, "x64_audio_host_v1_get_api");
        if (!address) { PLAY_SET(x64_play_error, -ENOSYS); goto failure; }
        memcpy(&get_api, &address, sizeof(get_api));
    }
#endif
    memset(&x64_play_api, 0, sizeof(x64_play_api));
    result = get_api(1, sizeof(x64_play_api), &x64_play_api);
    if (result || x64_play_api.abi_version != 1 || x64_play_api.struct_bytes != sizeof(x64_play_api) ||
        x64_play_api.reserved || !x64_play_api.max_submit_frames || x64_play_api.max_submit_frames > 8192 ||
        !x64_play_api.create || !x64_play_api.try_submit || !x64_play_api.control || !x64_play_api.status ||
        !x64_play_api.request_stop || !x64_play_api.join || !x64_play_api.destroy) {
        PLAY_SET(x64_play_error, result ? result : X64_AUDIO_HOST_ABI); goto failure;
    }
    memset(&config, 0, sizeof(config));
    config.abi_version = 1; config.struct_bytes = sizeof(config);
    config.latency_ms = 20; config.initial_input_rate = 48000;
    config.initial_input_channels = 2; config.initial_volume = 1.0f;
    result = x64_play_api.create(&config, &x64_play_host);
    if (result || !x64_play_host) {
        PLAY_SET(x64_play_error, result ? result : X64_AUDIO_HOST_ABI);
        if (x64_play_host) {
            /* A failed factory must normally return no handle. If it does
             * expose ownership, do not unload until that handle is quiescent. */
            x64_play_api.request_stop(x64_play_host);
            if (x64_play_api.join(x64_play_host, 1500) || x64_play_api.destroy(x64_play_host)) {
                PLAY_SET(x64_play_state, 3); return;
            }
            x64_play_host = NULL;
        }
        goto failure;
    }
    /* The entire immutable API/context publication precedes Ready. */
    PLAY_SET(x64_play_state, 2);
#ifdef WINDOWS_COMPILE
    WaitForSingleObject(x64_play_stop, INFINITE); /* Lifecycle worker ONLY. */
#else
    while (sem_wait(&x64_play_stop) < 0 && errno == EINTR) {}
#endif
    PLAY_SET(x64_play_state, 4);
    while (PLAY_READ(x64_play_calls)) {
#ifdef WINDOWS_COMPILE
        Sleep(1);
#else
        usleep(1000);
#endif
    }
    x64_play_api.request_stop(x64_play_host);
    result = x64_play_api.join(x64_play_host, 1500);
    if (!result) result = x64_play_api.destroy(x64_play_host);
    if (result) {
        /* Do NOT unload while any DLL/device thread may still execute. The
         * supervisor's process teardown is the final release for this failure. */
        PLAY_SET(x64_play_error, result);
        PLAY_SET(x64_play_state, 3);
        return;
    }
    x64_play_host = NULL;
#ifdef WINDOWS_COMPILE
    FreeLibrary(module);
#else
    dlclose(module);
#endif
    PLAY_SET(x64_play_state, 5);
    return;
#ifdef WINDOWS_COMPILE
windows_failure:
    PLAY_SET(x64_play_error, (LONG)GetLastError());
    PLAY_SET(x64_play_state, 3);
    return;
#endif
failure:
#ifdef WINDOWS_COMPILE
    FreeLibrary(module);
#else
    dlclose(module);
load_failure:
#endif
    PLAY_SET(x64_play_state, 3);
    return;
}
#ifdef LINUX_COMPILE
static void *x64_play_lifecycle(void *unused)
{
    (void)unused;
    x64_play_lifecycle_run();
    PLAY_SET(x64_play_active, 0);
    return NULL;
}
#else
static DWORD WINAPI x64_play_lifecycle(void *unused)
{
    (void)unused;
    x64_play_lifecycle_run();
    return 0;
}
static int x64_play_absolute(const wchar_t *path)
{
    return (path[0] && path[1] && path[2] &&
        ((path[0] >= L'a' && path[0] <= L'z') || (path[0] >= L'A' && path[0] <= L'Z')) &&
        path[1] == L':' && (path[2] == L'\\' || path[2] == L'/')) ||
        (path[0] == L'\\' && path[1] == L'\\' && path[2]);
}
static int x64_play_copy_path(wchar_t *destination, size_t capacity, const wchar_t *path)
{
    size_t i, length = wcslen(path);
    if (!x64_play_absolute(path) || length >= capacity) return 0;
    wcscpy(destination, path);
    /* DLL_LOAD_DIR dependency lookup requires native separators even though
     * the primary DLL itself can load with '/'. Do not rewrite the explicitly
     * verbatim/device namespaces: their spelling has different Win32 rules. */
    if (!(length >= 4 && path[0] == L'\\' && path[1] == L'\\' &&
        (path[2] == L'?' || path[2] == L'.') && path[3] == L'\\')) {
        for (i = 0; i < length; ++i) if (destination[i] == L'/') destination[i] = L'\\';
    }
    return 1;
}
#endif

#endif

void x64_native_audio_host_prepare(int *argc, char **argv, uint64_t runtime,
    uint64_t epoch, uint64_t generation, int paused)
{
    int input, output = 1, requested = 0, valid = 1;
#ifdef WINDOWS_COMPILE
    HMODULE shell = NULL;
    wchar_t **wide = NULL;
    int wide_count = 0;
    typedef wchar_t **(WINAPI *command_line_fn)(const wchar_t *, int *);
    command_line_fn parse = NULL;
    for (input = 1; input < *argc; ++input) {
        if (!strcmp(argv[input], "-x64-audio-host")) {
            FARPROC address;
            if (++requested > 1 || input + 1 >= *argc) { valid = 0; if (input + 1 < *argc) ++input; continue; }
            shell = LoadLibraryExW(L"shell32.dll", NULL, LOAD_LIBRARY_SEARCH_SYSTEM32);
            if (!shell) { valid = 0; ++input; continue; }
            address = GetProcAddress(shell, "CommandLineToArgvW");
            if (address) memcpy(&parse, &address, sizeof(parse));
            if (parse) wide = parse(GetCommandLineW(), &wide_count);
            if (!wide || wide_count != *argc || !x64_play_copy_path(x64_play_path,
                sizeof(x64_play_path) / sizeof(*x64_play_path), wide[input + 1])) valid = 0;
            if (wide) { LocalFree(wide); wide = NULL; }
            FreeLibrary(shell); shell = NULL;
            ++input;
        } else argv[output++] = argv[input];
    }
#elif defined(LINUX_COMPILE)
    for (input = 1; input < *argc; ++input) {
        if (!strcmp(argv[input], "-x64-audio-host")) {
            ++requested;
            if (++input >= *argc) { valid = 0; break; }
            if (requested != 1 || argv[input][0] != '/' || strlen(argv[input]) >= sizeof(x64_play_path)) valid = 0;
            else strcpy(x64_play_path, argv[input]);
        } else argv[output++] = argv[input];
    }
#else
    for (input = 1; input < *argc; ++input) {
        if (!strcmp(argv[input], "-x64-audio-host")) { ++requested; if (input + 1 < *argc) ++input; }
        else argv[output++] = argv[input];
    }
    (void)runtime; (void)epoch; (void)generation; (void)paused; (void)valid;
#endif
    argv[output] = NULL; *argc = output;
    if (!requested) return;
#ifdef WINDOWS_COMPILE
    if (!valid || !runtime) {
        PLAY_SET(x64_play_error, ERROR_INVALID_PARAMETER); PLAY_SET(x64_play_state, 3); return;
    }
    x64_play_runtime = runtime; x64_play_epoch = epoch; x64_play_apply = generation; x64_play_paused = !!paused;
    x64_play_stop = CreateEventW(NULL, TRUE, FALSE, NULL);
    if (!x64_play_stop) { PLAY_SET(x64_play_error, (LONG)GetLastError()); PLAY_SET(x64_play_state, 3); return; }
    PLAY_SET(x64_play_state, 1);
    x64_play_thread = CreateThread(NULL, 0, x64_play_lifecycle, NULL, 0, NULL);
    if (!x64_play_thread) { PLAY_SET(x64_play_error, (LONG)GetLastError()); PLAY_SET(x64_play_state, 3); }
#elif defined(LINUX_COMPILE)
    pthread_t thread;
    if (!valid || !runtime) { PLAY_SET(x64_play_error, -EINVAL); PLAY_SET(x64_play_state, 3); return; }
    x64_play_runtime = runtime; x64_play_epoch = epoch; x64_play_apply = generation; x64_play_paused = !!paused;
    PLAY_SET(x64_play_state, 1);
    if (sem_init(&x64_play_stop, 0, 0)) {
        PLAY_SET(x64_play_error, -errno); PLAY_SET(x64_play_state, 3); return;
    }
    PLAY_SET(x64_play_active, 1);
    int err = pthread_create(&thread, NULL, x64_play_lifecycle, NULL);
    if (err) { PLAY_SET(x64_play_error, -err); PLAY_SET(x64_play_state, 3); PLAY_SET(x64_play_active, 0); return; }
    pthread_detach(thread);
#endif
#if defined(WINDOWS_COMPILE) || defined(LINUX_COMPILE)
    atexit(x64_native_audio_host_request_stop);
#endif
}
int x64_native_audio_host_available(void)
{
#if defined(WINDOWS_COMPILE) || defined(LINUX_COMPILE)
    return PLAY_READ(x64_play_state) == 2;
#else
    return 0;
#endif
}
void x64_native_audio_host_context(uint64_t epoch, uint64_t generation, int paused, int invalidate)
{
#if defined(WINDOWS_COMPILE) || defined(LINUX_COMPILE)
    if (x64_play_epoch != epoch || x64_play_apply != generation || x64_play_paused != !!paused || invalidate) {
        x64_play_epoch = epoch; x64_play_apply = generation; x64_play_paused = !!paused;
        if (x64_play_generation == UINT64_MAX) { x64_native_audio_host_request_stop(); return; }
        ++x64_play_generation;
        x64_play_synced = 0;
        x64_native_audio_host_poll();
    }
#else
    (void)epoch; (void)generation; (void)paused; (void)invalidate;
#endif
}
void x64_native_audio_host_poll(void)
{
#if defined(WINDOWS_COMPILE) || defined(LINUX_COMPILE)
    int warp = x64_play_resources_ready ? !!vice_web_warp_enabled() : 0;
    if (x64_play_resources_ready && x64_play_warp != warp) {
        x64_play_warp = !!warp; x64_native_audio_host_reset();
    }
    if (x64_native_audio_host_available() && !x64_play_synced) {
        x64_play_call_control(X64_AUDIO_CONTROL_RUNNING, x64_play_running && !x64_play_paused, 0.0f);
        x64_play_call_control(X64_AUDIO_CONTROL_SUSPEND, x64_play_suspended || x64_play_warp, 0.0f);
        x64_play_call_control(X64_AUDIO_CONTROL_FLUSH, 0, 0.0f);
        x64_play_synced = 1;
    }
#endif
}
void x64_native_audio_host_safe_point(void)
{
#if defined(WINDOWS_COMPILE) || defined(LINUX_COMPILE)
    /* prepare() precedes core initialization; sound-enable reset there must
     * not observe retained core metrics until the first real safe point. */
    x64_play_resources_ready = 1;
#endif
    x64_native_audio_host_poll();
}
void x64_native_audio_host_reset(void)
{
#if defined(WINDOWS_COMPILE) || defined(LINUX_COMPILE)
    x64_native_audio_host_context(x64_play_epoch, x64_play_apply, x64_play_paused, 1);
    x64_native_audio_host_poll();
#endif
}
void x64_native_audio_host_submit(const int16_t *samples, size_t count, uint32_t rate, uint32_t channels)
{
#if defined(WINDOWS_COMPILE) || defined(LINUX_COMPILE)
    X64AudioHostInput input;
    size_t frames, offset = 0, held;
    x64_native_audio_host_safe_point();
    if (!samples || !count || !rate || channels < 1 || channels > 2 || count % channels ||
        x64_play_paused || x64_play_warp || x64_play_suspended || !x64_play_running || !x64_play_enter()) return;
    memset(&input, 0, sizeof(input)); input.abi_version = 1; input.struct_bytes = sizeof(input);
    input.runtime_id = x64_play_runtime; input.epoch = x64_play_epoch; input.application_generation = x64_play_apply;
    input.ring_generation = x64_play_generation; input.observed_core_clock = (uint64_t)maincpu_clk;
    input.sample_rate = rate; input.channels = channels;
    frames = count / channels;
    /* ST4p: the frames the sound buffer keeps after these (the incomplete
     * fragment): each packet's last frame ends that many, and the packets
     * after it, before maincpu_clk. */
    held = (size_t)sound_x64_buffered_frames();
    held = held > frames ? held - frames : 0;
    while (offset < frames) {
        size_t part = frames - offset;
        if (part > x64_play_api.max_submit_frames) part = x64_play_api.max_submit_frames;
        input.frame_count = (uint32_t)part;
        input.reserved = (uint32_t)(held + (frames - offset - part) > (1u << 20) ? (1u << 20) : held + (frames - offset - part));
        (void)x64_play_api.try_submit(x64_play_host, &input, samples + offset * channels);
        offset += part;
    }
    x64_play_leave();
#else
    (void)samples; (void)count; (void)rate; (void)channels;
#endif
}
int x64_native_audio_host_control(uint32_t operation, uint32_t value, uint32_t volume_q16, uint64_t clock)
{
#if defined(WINDOWS_COMPILE) || defined(LINUX_COMPILE)
    if (!x64_native_audio_host_available()) return X64_AUDIO_HOST_PENDING;
    if (operation >= 8 && operation <= 10) {
        /* ST4p: the SID tracker's metronome. */
        if (value || (operation == 10 ? (volume_q16 || clock) : (volume_q16 > 65536 || !clock))) return X64_AUDIO_HOST_INVALID;
        return x64_play_call_click(operation == 10 ? 2u : operation == 9 ? 1u : 0u, (float)volume_q16 / 65536.0f, clock);
    }
    if (clock || operation < 1 || operation > 7 || volume_q16 > 65536 ||
        (operation != 3 && volume_q16) ||
        ((operation == 1 || operation == 2 || operation == 6) && value > 1) ||
        ((operation == 3 || operation == 4 || operation == 5) && value) ||
        (operation == 7 && (value < 10 || value > 80 || value % 10))) return X64_AUDIO_HOST_INVALID;
    if (operation == 1) { x64_play_running = !!value; x64_play_synced = 0; }
    if (operation == 6) { x64_play_suspended = !!value; x64_play_synced = 0; }
    if (operation == 4) { x64_native_audio_host_reset(); return X64_AUDIO_HOST_OK; }
    if (operation == 1 || operation == 6) { x64_native_audio_host_reset(); return X64_AUDIO_HOST_OK; }
    return x64_play_call_control(operation, value, (float)volume_q16 / 65536.0f);
#else
    (void)operation; (void)value; (void)volume_q16; (void)clock;
    return X64_AUDIO_HOST_CLOSED;
#endif
}
void x64_native_audio_host_status(uint32_t *loader_state, int32_t *loader_error, unsigned char status[176])
{
    memset(status, 0, 176);
#if defined(WINDOWS_COMPILE) || defined(LINUX_COMPILE)
    X64AudioHostStatus snapshot;
    int result;
    *loader_state = (uint32_t)PLAY_READ(x64_play_state);
    *loader_error = (int32_t)PLAY_READ(x64_play_error);
    if (!x64_play_enter()) return;
    memset(&snapshot, 0, sizeof(snapshot)); snapshot.abi_version = 1; snapshot.struct_bytes = sizeof(snapshot);
    result = x64_play_api.status(x64_play_host, &snapshot);
    x64_play_leave();
    if (result || snapshot.abi_version != 1 || snapshot.struct_bytes != sizeof(snapshot)) { *loader_error = result ? result : X64_AUDIO_HOST_ABI; return; }
    /* Supported native targets are LE; fixed-width ABI is independently sizeof-checked.
     * No pointer, allocator state, padding or private object crosses this copy. */
    memcpy(status, &snapshot, 176);
#else
    *loader_state = 0; *loader_error = -4;
#endif
}
void x64_native_audio_host_request_stop(void)
{
#ifdef WINDOWS_COMPILE
    if (x64_play_stop) SetEvent(x64_play_stop);
#elif defined(LINUX_COMPILE)
    if (PLAY_READ(x64_play_active)) sem_post(&x64_play_stop);
#endif
}
int x64_native_audio_host_shutdown_complete(void)
{
#ifdef WINDOWS_COMPILE
    return !x64_play_thread || WaitForSingleObject(x64_play_thread, 0) == WAIT_OBJECT_0;
#elif defined(LINUX_COMPILE)
    return !PLAY_READ(x64_play_active);
#else
    return 1;
#endif
}
