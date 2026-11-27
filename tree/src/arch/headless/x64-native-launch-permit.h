/* x64-owned native launch authorization. GPL-2.0-or-later, like VICE.
 * This host page (x64-native-shared.h) contains no project bytes and creates
 * no host file.
 * The core thread claims a ticket exactly once, immediately before injection.
 * Revocation after that claim cannot interrupt or partially apply the program.
 */
#ifndef X64_NATIVE_LAUNCH_PERMIT_H
#define X64_NATIVE_LAUNCH_PERMIT_H
#include <stdint.h>
#include <stdlib.h>
#include <string.h>
#include "x64-native-shared.h"
#ifdef X64_NATIVE_SHARED
static unsigned char *x64_native_launch_permit_view;

static int x64_native_launch_permit_metadata(void)
{
    static const unsigned char prefix[24] = {
        'X','6','4','L','C','H','0','1', 1,0,0,0, 32,0,0,0,
        0,0,0,0,0,0,0,0
    };
    return x64_native_launch_permit_view &&
        !memcmp(x64_native_launch_permit_view, prefix, sizeof(prefix));
}
#endif

static void x64_native_launch_permit_prepare(void)
{
#ifdef X64_NATIVE_SHARED
    /* The same-release host names an ASCII Local\\X64Launch-... section on
     * Windows and its sealed memfd as fd:<n> on Linux. */
    x64_native_launch_permit_view = x64_native_shared_open("X64_NATIVE_LAUNCH_PERMIT", 32);
    if (!x64_native_launch_permit_metadata()) {
        if (x64_native_launch_permit_view) x64_native_shared_close(x64_native_launch_permit_view, 32);
        x64_native_launch_permit_view = NULL;
    }
#endif
}

static int x64_native_launch_permit_available(void)
{
#ifdef X64_NATIVE_SHARED
    return x64_native_launch_permit_metadata();
#else
    return 0;
#endif
}

static int x64_native_launch_permit_armed(uint64_t serial)
{
#ifdef X64_NATIVE_SHARED
    if (!serial || serial > (UINT64_MAX >> 2) ||
        !x64_native_launch_permit_available()) return 0;
    /* Admission can avoid known-stale dispatch side effects, but it does NOT
     * authorize application: the trap must still win the separate claim. */
    return x64_native_shared_load(x64_native_launch_permit_view + 24) == ((serial << 2) | 1);
#else
    (void)serial;
    return 0;
#endif
}

static int x64_native_launch_permit_claim(uint64_t serial)
{
#ifdef X64_NATIVE_SHARED
    uint64_t armed, claimed;
    if (!serial || serial > (UINT64_MAX >> 2) ||
        !x64_native_launch_permit_available()) return 0;
    armed = (serial << 2) | 1; claimed = (serial << 2) | 2;
    /* Mappings are page aligned, so the offset-24 atomic is aligned. The CAS
     * is the linearization point shared with host revocation. */
    return x64_native_shared_cas(x64_native_launch_permit_view + 24, armed, claimed);
#else
    (void)serial;
    return 0; /* Guarded launch is not qualified on this platform. */
#endif
}
#endif
