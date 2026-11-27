# Include after the configured src/Makefile. Direct x64sc/vsid targets link
# existing archives but do not revisit their source dependencies. Recurse through
# the selected programs' configured archive directories before linking; using the
# top-level all target would also build the other desktop emulators/tools.
ifneq ($(web64_runtime_archive_dir),)
web64_runtime_archive_leaf = $(notdir $(patsubst %/,%,$(web64_runtime_archive_dir)))
# Some configured Windows lanes use depmode=none. These translation-unit
# includes must invalidate their owning objects even without compiler .Po data.
# This fragment is read AFTER each archive's configured Makefile, so srcdir and
# OBJEXT retain their native meanings. No forced rebuild when inputs are current.
ifeq ($(web64_runtime_archive_leaf),c64)
# Autotools' all recipe invokes a new make for all-recursive/all-am. GNU make
# does not propagate -f fragments to that child. Finish these explicit include
# dependencies in THIS make before recursion relinks the normal archives.
all: c64cpusc.$(OBJEXT) c64memsc.$(OBJEXT)
c64cpusc.$(OBJEXT): $(srcdir)/../mainc64cpu.c $(srcdir)/../6510dtvcore.c \
    $(srcdir)/web64-profiler-native.h $(srcdir)/web64-profiler-ledger.h $(srcdir)/web64-profiler-memory.h \
    $(srcdir)/../viciisc/vicii-cycle.h
c64memsc.$(OBJEXT): $(srcdir)/web64-profiler-memory.h $(srcdir)/web64-profiler-memory-impl.h
endif
ifeq ($(web64_runtime_archive_leaf),viciisc)
all: vicii-cycle.$(OBJEXT)
vicii-cycle.$(OBJEXT): $(srcdir)/vicii-cycle.h
endif
else
# VICE declares info.c: infocontrib.h without generating info.c. On a fresh
# out-of-tree build GNU make discards its VPATH result after rebuilding the
# header, and the implicit recipe then tries a nonexistent local info.c.
# Own the object prerequisite instead; never copy or touch the source file.
ifneq ($(wildcard $(srcdir)/info.c),)
info.$(OBJEXT): $(srcdir)/info.c infocontrib.h
	$(COMPILE) -c -o $@ "$(srcdir)/info.c"
endif
web64_runtime_archive_dirs = $(sort $(dir $(filter %.a,$(x64sc_DEPENDENCIES) $(vsid_DEPENDENCIES))))

.PHONY: web64-runtime-dependencies
web64-runtime-dependencies:
	@test -n "$(web64_runtime_archive_dirs)" || { echo "error: configured Web64 runtime archive closure is empty" >&2; exit 1; }
	@test -f "$(WEB64_RUNTIME_DEPENDENCY_RULES)" || { echo "error: Web64 runtime dependency rules path is missing" >&2; exit 1; }
	@set -e; for directory in $(web64_runtime_archive_dirs); do \
		$(MAKE) -C "$$directory" -f Makefile -f "$(WEB64_RUNTIME_DEPENDENCY_RULES)" "web64_runtime_archive_dir=$$directory" all; \
	done
endif
