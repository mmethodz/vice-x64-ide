/* The SID tracker's seek (x64 ST3): playing from anywhere in a song with
 * the state the song has there. GPL-2.0-or-later, like VICE. Included once
 * by x64-native-host-impl.h, before the loop checkpoint.
 *
 * The player's memory there is the host's: it runs the player and the
 * driver's copy to the SID on its own 6502 and injects the program as it
 * stands at the seek's call. The chip's state is replayed here (op 65): the
 * song's SID writes from its start, each after its cycles, into a scratch
 * chip set as the live one, cycle by cycle as the live chip's resampling
 * clocks it, never heard; begun from the chip reset or from a core kept
 * before, appended in pieces (the host stops between them when a stop
 * overtakes the seek), ended where the guest will ask. On the way the cores
 * at the host's marks are kept under its keys (each names the writes before
 * it) in a bounded cache, so a later seek begins from the last mark whose
 * writes are still the song's. The program's first call asks at the SID's
 * unused register $1E with 3, and the prepared core is put into the live
 * chip inside that write, the chip brought up to its cycle: from there the
 * song's writes are timed by the live chip as ever. One prepared core, used
 * once; a live chip set otherwise (another model or setting) drops all of
 * it, one set again alike (as each program applied sets it) keeps it.
 */
#include "sound.h"
#include "sid/sid.h"
#include "sid/resid.h"
#include "arch/shared/archdep_tick.h"

#define X64_SEEK_CACHE 1024 /* about 17 minutes of song, a core a second: 4.9 MB */
#define X64_SEEK_NONE UINT32_C(0xffffffff)

static struct {
    sound_t *scratch;
    unsigned long long scratch_of; /* the live chip's settings the scratch is set as */
    int replaying;
    uint64_t cycles, ns; /* this replay's */
    void *ready;
    unsigned long long ready_settings;
    int ready_valid;
    struct {
        uint64_t key, used;
        void *core;
    } cache[X64_SEEK_CACHE];
    unsigned int cached;
    uint64_t clock, prepared, puts, refused, kept, last_ns, last_cycles;
} x64_seek;

static sound_t *x64_seek_live(void)
{
    return sid_x64_engine_is_resid() ? sound_get_psid(0) : NULL;
}

static void x64_seek_forget(void)
{
    unsigned int i;
    for (i = 0; i < x64_seek.cached; i++) {
        resid_x64_core_free(x64_seek.cache[i].core);
    }
    x64_seek.cached = 0;
    x64_seek.replaying = 0;
    x64_seek.ready_valid = 0;
}

/* The scratch chip set as the live one: made again, and what was kept
   dropped, when the live chip is another. */
static int x64_seek_scratch(sound_t *live)
{
    if (!live) {
        return 0;
    }
    /* As the live chip is set, or will be once a setting changed meanwhile
       is applied (a program's model, at its next frame). */
    const unsigned long long want = resid_x64_settings_now(live);
    if (!want) {
        return 0;
    }
    if (x64_seek.scratch && x64_seek.scratch_of == want) {
        return 1;
    }
    x64_seek_forget();
    if (x64_seek.scratch) {
        resid_x64_scratch_close(x64_seek.scratch);
    }
    x64_seek.scratch = resid_x64_scratch_open(live);
    x64_seek.scratch_of = x64_seek.scratch ? resid_x64_settings(x64_seek.scratch) : 0;
    return x64_seek.scratch_of != 0 && x64_seek.scratch_of == want;
}

static int x64_seek_find(uint64_t key)
{
    unsigned int i;
    for (i = 0; i < x64_seek.cached; i++) {
        if (x64_seek.cache[i].key == key) {
            return (int)i;
        }
    }
    return -1;
}

/* The scratch chip's core kept under `key`: the least recently used given
   up when the cache is full. */
static void x64_seek_keep(uint64_t key)
{
    int at = x64_seek_find(key);
    unsigned int i;
    void *core;
    if (at < 0) {
        if (x64_seek.cached < X64_SEEK_CACHE) {
            at = (int)x64_seek.cached;
            x64_seek.cache[at].core = NULL;
        } else {
            at = 0;
            for (i = 1; i < x64_seek.cached; i++) {
                if (x64_seek.cache[i].used < x64_seek.cache[at].used) {
                    at = (int)i;
                }
            }
        }
    }
    core = resid_x64_core_take(x64_seek.scratch, x64_seek.cache[at].core);
    if (!core) {
        return;
    }
    x64_seek.cache[at].core = core;
    x64_seek.cache[at].key = key;
    x64_seek.cache[at].used = ++x64_seek.clock;
    if ((unsigned int)at == x64_seek.cached) {
        x64_seek.cached++;
    }
    x64_seek.kept++;
}

static uint64_t x64_seek_ns(tick_t start)
{
    return (uint64_t)(tick_t)(tick_now() - start) * UINT64_C(1000000000) / (uint64_t)tick_per_second();
}

/* Begun from the chip reset (key 0) or the core kept under `key`; -1 when
   it is not kept, -2 when no scratch chip can be set as the live one. */
static int x64_seek_begin(uint64_t key)
{
    int at;
    if (!x64_seek_scratch(x64_seek_live())) {
        return -2;
    }
    x64_seek.ready_valid = 0;
    x64_seek.replaying = 0;
    if (key) {
        at = x64_seek_find(key);
        if (at < 0) {
            return -1;
        }
        resid_x64_core_put(x64_seek.scratch, x64_seek.cache[at].core);
        x64_seek.cache[at].used = ++x64_seek.clock;
    } else {
        resid_x64_scratch_reset(x64_seek.scratch);
    }
    x64_seek.replaying = 1;
    x64_seek.cycles = 0;
    x64_seek.ns = 0;
    return 0;
}

/* `count` writes (4 bytes each) and `marks` (12 bytes each: LE u32 the
   write it comes before, LE u64 key; in order), replayed. */
static int x64_seek_append(const unsigned char *writes, uint32_t count, const unsigned char *marks, uint32_t mark_count)
{
    tick_t start = tick_now();
    uint32_t at = 0, i, before;
    if (!x64_seek.replaying || !x64_seek.scratch) {
        return -1;
    }
    for (i = 0; i < count; i++) {
        x64_seek.cycles += (uint64_t)(writes[i * 4] | (writes[i * 4 + 1] << 8));
    }
    for (i = 0; i < mark_count; i++) {
        before = x64_get32(marks + i * 12);
        if (before < at || before > count) {
            return -3;
        }
        resid_x64_scratch_replay(x64_seek.scratch, writes + at * 4, before - at);
        at = before;
        x64_seek_keep(x64_get64(marks + i * 12 + 4));
    }
    resid_x64_scratch_replay(x64_seek.scratch, writes + at * 4, count - at);
    x64_seek.ns += x64_seek_ns(start);
    return 0;
}

/* Clocked `cycles` on to where the guest asks; the core prepared for it. */
static int x64_seek_end(uint32_t cycles)
{
    tick_t start = tick_now();
    void *core;
    if (!x64_seek.replaying || !x64_seek.scratch) {
        return -1;
    }
    resid_x64_scratch_clock(x64_seek.scratch, cycles);
    core = resid_x64_core_take(x64_seek.scratch, x64_seek.ready);
    x64_seek.replaying = 0;
    if (!core) {
        return -2;
    }
    x64_seek.ready = core;
    x64_seek.ready_settings = x64_seek.scratch_of;
    x64_seek.ready_valid = 1;
    x64_seek.cycles += cycles;
    x64_seek.ns += x64_seek_ns(start);
    x64_seek.last_ns = x64_seek.ns;
    x64_seek.last_cycles = x64_seek.cycles;
    x64_seek.prepared++;
    return 0;
}

/* The last of `count` keys (LE u64 each) kept, X64_SEEK_NONE when none. */
static uint32_t x64_seek_query(const unsigned char *keys, uint32_t count)
{
    uint32_t i;
    if (!x64_seek_scratch(x64_seek_live())) {
        return X64_SEEK_NONE;
    }
    for (i = count; i > 0; i--) {
        if (x64_seek_find(x64_get64(keys + (i - 1) * 8)) >= 0) {
            return i - 1;
        }
    }
    return X64_SEEK_NONE;
}

static void x64_seek_drop(void)
{
    x64_seek.replaying = 0;
    x64_seek.ready_valid = 0;
}

/* From the loop's $1E handler: the guest asked with 3. The prepared core
   into the live chip, once; refused when there is none for this chip. */
static int x64_seek_put(sound_t *psid)
{
    if (!x64_seek.ready_valid || !psid || !sid_x64_engine_is_resid() || resid_x64_settings(psid) != x64_seek.ready_settings) {
        x64_seek.refused++;
        return 1;
    }
    resid_x64_core_put(psid, x64_seek.ready);
    x64_seek.ready_valid = 0;
    x64_seek.puts++;
    return 1;
}

#define X64_SEEK_STATUS 88

static void x64_seek_status(unsigned char *out, uint32_t found)
{
    memset(out, 0, X64_SEEK_STATUS);
    x64_put32(out, 1);
    x64_put32(out + 4, X64_SEEK_STATUS);
    x64_put32(out + 8, (uint32_t)x64_seek.ready_valid);
    x64_put32(out + 12, (uint32_t)x64_seek.replaying);
    x64_put32(out + 16, x64_seek.cached);
    x64_put32(out + 20, found);
    x64_put64(out + 24, x64_seek.prepared);
    x64_put64(out + 32, x64_seek.puts);
    x64_put64(out + 40, x64_seek.refused);
    x64_put64(out + 48, x64_seek.last_ns);
    x64_put64(out + 56, x64_seek.last_cycles);
    x64_put64(out + 64, x64_seek.kept);
    x64_put64(out + 72, (uint64_t)resid_x64_core_bytes());
    x64_put64(out + 80, x64_seek.replaying ? x64_seek.cycles : 0);
}
