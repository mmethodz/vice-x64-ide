/* x64-owned host control pages, GPL-2.0-or-later, like VICE.
 * The launch permit and the frame/audio delivery ring are pages the host
 * creates and the helper maps; they hold no project bytes and no host file.
 * Windows: a paging-file section named by an ASCII Local\X64... string.
 * Linux: a sealed memfd (size fixed by F_SEAL_SHRINK|F_SEAL_GROW) the host
 * leaves open at a fixed descriptor, named "fd:<n>"; no global name exists.
 * Words are aligned 64-bit sequentially consistent atomics on both.
 */
#ifndef X64_NATIVE_SHARED_H
#define X64_NATIVE_SHARED_H
#include <stddef.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>
#if defined(WINDOWS_COMPILE) || defined(LINUX_COMPILE)
#define X64_NATIVE_SHARED 1
#ifdef WINDOWS_COMPILE
#include <windows.h>
#else
#include <fcntl.h>
#include <sys/mman.h>
#include <sys/stat.h>
#include <unistd.h>
/* Linux ABI values; <fcntl.h> declares them only under _GNU_SOURCE, and this
 * translation unit includes it before any such definition. */
#ifndef F_GET_SEALS
#define F_GET_SEALS 1034
#endif
#ifndef F_SEAL_SHRINK
#define F_SEAL_SHRINK 0x0002
#endif
#ifndef F_SEAL_GROW
#define F_SEAL_GROW 0x0004
#endif
#endif

/* NULL when the variable is absent or malformed: never reinterpret it and
 * never fall back to an on-disk file. */
static unsigned char *x64_native_shared_open(const char *variable, size_t bytes)
{
    const char *name = getenv(variable);
    const unsigned char *p;
#ifdef WINDOWS_COMPILE
    HANDLE mapping;
    unsigned char *view;
    if (!name || !*name) return NULL;
    for (p = (const unsigned char *)name; *p; ++p) {
        if (*p < 32 || *p > 126) return NULL;
    }
    mapping = OpenFileMappingA(FILE_MAP_READ | FILE_MAP_WRITE, FALSE, name);
    if (!mapping) return NULL;
    view = (unsigned char *)MapViewOfFile(mapping, FILE_MAP_READ | FILE_MAP_WRITE, 0, 0, (SIZE_T)bytes);
    CloseHandle(mapping);
    return view;
#else
    long descriptor = 0;
    struct stat info;
    void *view;
    int seals;
    if (!name || strncmp(name, "fd:", 3) || !name[3] || (name[3] == '0' && name[4])) return NULL;
    for (p = (const unsigned char *)name + 3; *p; ++p) {
        if (*p < '0' || *p > '9' || descriptor > 9999) return NULL;
        descriptor = descriptor * 10 + (*p - '0');
    }
    if (descriptor < 3 || descriptor > 9999) return NULL;
    /* Only the host's sealed memfd of exactly this size: a shrinkable file
     * could fault a later access, a larger one is not the same-release page. */
    seals = fcntl((int)descriptor, F_GET_SEALS);
    if (seals < 0 || (seals & (F_SEAL_SHRINK | F_SEAL_GROW)) != (F_SEAL_SHRINK | F_SEAL_GROW) ||
        fstat((int)descriptor, &info) || !S_ISREG(info.st_mode) || (uint64_t)info.st_size != (uint64_t)bytes) {
        close((int)descriptor);
        return NULL;
    }
    view = mmap(NULL, bytes, PROT_READ | PROT_WRITE, MAP_SHARED, (int)descriptor, 0);
    close((int)descriptor); /* The mapping keeps the page; no descriptor stays inheritable. */
    return view == MAP_FAILED ? NULL : (unsigned char *)view;
#endif
}
static void x64_native_shared_close(unsigned char *view, size_t bytes)
{
#ifdef WINDOWS_COMPILE
    (void)bytes;
    UnmapViewOfFile(view);
#else
    munmap(view, bytes);
#endif
}
static uint64_t x64_native_shared_load(unsigned char *word)
{
#ifdef WINDOWS_COMPILE
    return (uint64_t)InterlockedCompareExchange64((volatile LONG64 *)word, 0, 0);
#else
    return __atomic_load_n((volatile uint64_t *)word, __ATOMIC_SEQ_CST);
#endif
}
static void x64_native_shared_store(unsigned char *word, uint64_t value)
{
#ifdef WINDOWS_COMPILE
    InterlockedExchange64((volatile LONG64 *)word, (LONG64)value);
#else
    __atomic_store_n((volatile uint64_t *)word, value, __ATOMIC_SEQ_CST);
#endif
}
/* The compare-and-swap is the linearization point shared with the host. */
static int x64_native_shared_cas(unsigned char *word, uint64_t expected, uint64_t value)
{
#ifdef WINDOWS_COMPILE
    return (uint64_t)InterlockedCompareExchange64((volatile LONG64 *)word,
        (LONG64)value, (LONG64)expected) == expected;
#else
    return __atomic_compare_exchange_n((volatile uint64_t *)word, &expected, value, 0,
        __ATOMIC_SEQ_CST, __ATOMIC_SEQ_CST);
#endif
}
#endif
#endif
