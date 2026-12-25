#ifndef BOOT_GUARD_H
#define BOOT_GUARD_H

/* Crash guard for freshly updated payloads.
 *
 * A kernel-level payload that breaks after an update usually takes the whole
 * console down, so the evidence is the next boot: the guard file still says an
 * unproven payload was being launched (or the sequence was still in its
 * probation window) in a boot that is no longer the current one. Startup then
 * restores the previous version of each unproven payload launched in that boot
 * and skips the version that failed. An update stays unproven, across restarts,
 * until it survived one healthy run. Payloads that were not updated are never
 * touched. */

#ifndef BOOT_GUARD_PROBATION_SECONDS
#define BOOT_GUARD_PROBATION_SECONDS 90
#endif

/* When the console booted (seconds since the epoch), 0 when unknown. Read live:
 * it shifts when the clock is set. Defined in main.c; host tests bring their own. */
long boot_guard_boot_time(void);

/* Startup, before autoload. The recorded boot decides whether the console went
 * down. Pass 1 when a running manager instance was just replaced: only used
 * when no boot time is available. Returns the number of payloads rolled back. */
int boot_guard_evaluate(int replaced_running_instance);
/* Call after every install that replaced a build, by whatever route. The pair
 * stays on record across restarts until that version survived a healthy run. */
void boot_guard_updated(const char *slot, const char *version);
/* The same bytes are known by another version from now on. */
void boot_guard_renamed(const char *slot, const char *old_version, const char *new_version);
void boot_guard_launching(const char *slot_key);
void boot_guard_sequence_done(void);
void boot_guard_tick(void); /* main loop: ends the probation window */
/* Orderly exit: nobody watches the console from here on, so its next reboot is
 * not a crash. The updates stay unproven. */
void boot_guard_stopping(void);
/* 1 when PM NG restarted into this build after running the autoload list in this
 * same boot. Consumes NG's marker; call once, right before starting autoload. */
int boot_guard_autoload_already_ran(void);

#endif
