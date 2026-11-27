/* The SID tracker's loop (x64 ST3, X11): one checkpoint of the helper's
 * musical state, in memory. GPL-2.0-or-later, like VICE. Included once by
 * x64-native-host-impl.h.
 *
 * Armed by the host (op 64), the guest asks at the SID's unused register
 * $1E: 1 takes the checkpoint, 2 puts it back. Both happen inside that
 * write, the chip brought up to its cycle: no pause, file, helper restart,
 * reset or compilation, and no gap in the emulation or its sound.
 *
 * Taken: all 64K of RAM and the chip's complete core (reSID's voices with
 * their oscillator, noise and envelope state and pipelines, the filter with
 * its integrators and noise, the bus and the write pipeline). Put back: the
 * RAM but its kept ranges ($0000-$0001, the stack page and those the host
 * names, such as its driver's controls) and the core, into the chip it came
 * from as it was set. The CPU, the CIAs, the VIC-II, the clock and the
 * chip's output history (its external filter and resampler) go on: the
 * loop's time runs on and its sound has no gap. One checkpoint of a fixed
 * size: bounded. A new program drops it. Unarmed, $1E is the chip's.
 */
#include "mem.h"
#include "sound.h"
#include "sid/sid.h"
#include "sid/resid.h"
#include "arch/shared/archdep_tick.h"

/* The seek's ask (x64-native-seek-impl.h, included after this). */
static int x64_seek_put(sound_t *psid);

#define X64_CHECKPOINT_KEEPS 8
#define X64_CHECKPOINT_KEPT_BYTES 4096
#define X64_CHECKPOINT_PROBE 96

static struct {
    int armed, valid;
    unsigned int keeps;
    uint16_t keep_from[X64_CHECKPOINT_KEEPS], keep_to[X64_CHECKPOINT_KEEPS];
    void *core;
    unsigned long serial;
    uint64_t captures, restores, refused, last_ns, max_ns;
    uint8_t ram[0x10000];
    uint8_t kept[X64_CHECKPOINT_KEPT_BYTES];
} x64_checkpoint;

/* `count` host ranges as LE u32 pairs (from, to: inclusive), validated by
 * the caller; the CPU port and the stack page are always kept. */
static void x64_checkpoint_arm(uint32_t count, const unsigned char *ranges)
{
    uint32_t i;
    x64_checkpoint.keep_from[0] = 0x0000; x64_checkpoint.keep_to[0] = 0x0001;
    x64_checkpoint.keep_from[1] = 0x0100; x64_checkpoint.keep_to[1] = 0x01ff;
    for (i = 0; i < count; i++) {
        const unsigned char *r = ranges + i * 8;
        x64_checkpoint.keep_from[i + 2] = (uint16_t)(r[0] | (r[1] << 8));
        x64_checkpoint.keep_to[i + 2] = (uint16_t)(r[4] | (r[5] << 8));
    }
    x64_checkpoint.keeps = count + 2;
    x64_checkpoint.valid = 0;
    x64_checkpoint.armed = 1;
}

static void x64_checkpoint_disarm(void)
{
    x64_checkpoint.armed = 0;
    x64_checkpoint.valid = 0;
    if (x64_checkpoint.core) {
        resid_x64_core_free(x64_checkpoint.core);
        x64_checkpoint.core = NULL;
    }
}

/* A new program: what was taken belongs to the one before. */
static void x64_checkpoint_dropped(void)
{
    x64_checkpoint.valid = 0;
}

static size_t x64_checkpoint_bytes(void)
{
    return sizeof(x64_checkpoint.ram) + sizeof(x64_checkpoint.kept) + resid_x64_core_bytes();
}

/* From sound_store: the chip's register $1E written with `command`. True
 * when the loop took it (1 and 2) or the seek (3: its prepared core put
 * into the chip, armed or not). */
int x64_checkpoint_store(sound_t *psid, uint8_t command);
int x64_checkpoint_store(sound_t *psid, uint8_t command)
{
    tick_t start;
    uint64_t ns;
    unsigned int i;
    size_t at;
    if (command == 3) {
        return x64_seek_put(psid);
    }
    if (!x64_checkpoint.armed || (command != 1 && command != 2)) {
        return 0;
    }
    start = tick_now();
    if (!psid || !sid_x64_engine_is_resid()) {
        x64_checkpoint.refused++;
        return 1;
    }
    if (command == 1) {
        void *core = resid_x64_core_take(psid, x64_checkpoint.core);
        if (!core) {
            x64_checkpoint.valid = 0;
            x64_checkpoint.refused++;
            return 1;
        }
        x64_checkpoint.core = core;
        memcpy(x64_checkpoint.ram, mem_ram, sizeof(x64_checkpoint.ram));
        x64_checkpoint.serial = resid_x64_serial(psid);
        x64_checkpoint.valid = 1;
        x64_checkpoint.captures++;
    } else {
        if (!x64_checkpoint.valid || resid_x64_serial(psid) != x64_checkpoint.serial) {
            x64_checkpoint.refused++;
            return 1;
        }
        for (i = 0, at = 0; i < x64_checkpoint.keeps; i++) {
            size_t length = (size_t)x64_checkpoint.keep_to[i] - x64_checkpoint.keep_from[i] + 1;
            memcpy(x64_checkpoint.kept + at, mem_ram + x64_checkpoint.keep_from[i], length);
            at += length;
        }
        memcpy(mem_ram, x64_checkpoint.ram, sizeof(x64_checkpoint.ram));
        for (i = 0, at = 0; i < x64_checkpoint.keeps; i++) {
            size_t length = (size_t)x64_checkpoint.keep_to[i] - x64_checkpoint.keep_from[i] + 1;
            memcpy(mem_ram + x64_checkpoint.keep_from[i], x64_checkpoint.kept + at, length);
            at += length;
        }
        resid_x64_core_put(psid, x64_checkpoint.core);
        x64_checkpoint.restores++;
    }
    ns = (uint64_t)(tick_t)(tick_now() - start) * UINT64_C(1000000000) / (uint64_t)tick_per_second();
    x64_checkpoint.last_ns = ns;
    if (ns > x64_checkpoint.max_ns) {
        x64_checkpoint.max_ns = ns;
    }
    return 1;
}
