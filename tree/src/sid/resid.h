/*
 * resid.h - reSID interface code.
 *
 * Written by
 *  Teemu Rantanen <tvr@cs.hut.fi>
 *
 * This file is part of VICE, the Versatile Commodore Emulator.
 * See README for copyright notice.
 *
 *  This program is free software; you can redistribute it and/or modify
 *  it under the terms of the GNU General Public License as published by
 *  the Free Software Foundation; either version 2 of the License, or
 *  (at your option) any later version.
 *
 *  This program is distributed in the hope that it will be useful,
 *  but WITHOUT ANY WARRANTY; without even the implied warranty of
 *  MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 *  GNU General Public License for more details.
 *
 *  You should have received a copy of the GNU General Public License
 *  along with this program; if not, write to the Free Software
 *  Foundation, Inc., 59 Temple Place, Suite 330, Boston, MA
 *  02111-1307  USA.
 *
 */

#ifndef VICE_RESID_H
#define VICE_RESID_H

#include <stddef.h>
#include "types.h"

extern sid_engine_t resid_hooks;

/* x64 (owned): the SID tracker's loop takes and puts back the chip's
   complete core (sid.h's X64Core) in memory; only into the chip of the same
   serial. The probe gives the core's values as integers, for proofs. */
void *resid_x64_core_take(struct sound_s *psid, void *core);
void resid_x64_core_put(struct sound_s *psid, const void *core);
void resid_x64_core_free(void *core);
size_t resid_x64_core_bytes(void);
unsigned long resid_x64_serial(struct sound_s *psid);
int resid_x64_probe(struct sound_s *psid, int *out, int capacity);

/* x64 (owned): the SID tracker's seek. A scratch chip set as the live one
   (NULL when it cannot be), never heard; reset; a song's SID writes (4
   bytes each: LE u16 cycles before it, register, value) replayed into it
   cycle by cycle; clocked on. Its cores go into the live chip through
   resid_x64_core_take and resid_x64_core_put. */
/* What its last init set, and what one at its rates would set now (a
   setting changed and not yet applied), as one value; 0: none. */
unsigned long long resid_x64_settings(struct sound_s *psid);
unsigned long long resid_x64_settings_now(struct sound_s *psid);
struct sound_s *resid_x64_scratch_open(struct sound_s *live);
void resid_x64_scratch_close(struct sound_s *scratch);
void resid_x64_scratch_reset(struct sound_s *scratch);
void resid_x64_scratch_replay(struct sound_s *scratch, const unsigned char *writes, uint32_t count);
void resid_x64_scratch_clock(struct sound_s *scratch, uint32_t cycles);

#endif
