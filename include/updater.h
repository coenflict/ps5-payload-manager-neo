#ifndef UPDATER_H
#define UPDATER_H

#include <stdbool.h>
#include <stddef.h>

/* Automatic payload updates.
 *
 * At startup one background pass checks the payloads referenced by the
 * autoload list first (in sequence order), then the other installed payloads.
 * Each payload is compared against its maintainer's latest release and the
 * curated catalog; a verified newer version is installed into the same slot
 * (the replaced version is retained for rollback). Autoload waits for an
 * entry's own check before launching it, bounded by the boot budget, so
 * updates apply to the current boot while failures, timeouts and missing
 * network always fall back to the installed payload.
 *
 * Policies per payload: "auto" installs any newer verified release, "safe"
 * holds major-version changes for approval, "notify" only reports, "off" skips
 * the payload entirely. Without a saved choice kernel payloads get "notify"
 * and everything else "safe". Prereleases are opt-in per payload.
 *
 * A payload pinned to a repository follows only that repository, by publish
 * time. A build from elsewhere is replaced only when the user asks for it
 * (state "switch"), and a release that declares another firmware is never
 * installed without force (state "incompatible"). When no release has a file
 * with the payload's known name, another one is only offered (state "approval"). */

int updater_start(int boot);   /* 0 started, 1 already running, -1 failure */
void updater_stop(void);       /* cancel and join; never from the worker */
void updater_cancel(void);     /* cancel without waiting for a running download */
/* Main loop: repeats a startup pass that found no working network or DNS, once
 * autoload is over. It only installs for the next launch, never launches. */
void updater_tick(int autoload_active);
int updater_check_now(void);   /* manual pass: fresh conditional requests */

/* Map an autoload entry to its managed slot key (out empty when unmanaged)
 * and wait until that slot's update job finished, the boot budget expired or
 * cancelled() returns nonzero. Returns 0 ready/unmanaged, 1 timed out,
 * -1 cancelled. */
typedef int (*UpdaterCancelled)(void *context);
int updater_wait_entry(const char *entry, char *slot_key, size_t size,
                       UpdaterCancelled cancelled, void *context);
int updater_boot_waiting(void); /* autoload status: waiting on updates */

size_t updater_status_json(char *buf, size_t size);
/* Partial settings update. 0, CONFIG_INVALID or -1 (persistence failure). */
int updater_settings_json(const char *json);
/* Explicit approval: install the available version of one slot now. force is
 * needed for a release that declares another firmware. */
int updater_apply(const char *slot_key, int force, char *out_json, size_t size);
/* Restore the retained version and skip the version it replaced. */
int updater_rollback(const char *slot_key, char *out_json, size_t size);
/* Never install this version automatically again, however a source spells it,
 * nor the same file under another version (sha256 may be NULL or empty). */
int updater_skip_version(const char *slot_key, const char *version, const char *sha256);
/* The payload moved to another slot: its settings replace whatever is left of
 * an earlier payload there. 0 or -1. */
int updater_move_settings(const char *old_slot, const char *new_slot);
/* Make a slot follow only this GitHub repository ("owner/repo") and asset
 * pattern from now on, after the user installed a release from it. A saved
 * policy is kept; a skipped version is not. new_slot: anything saved under this
 * key belonged to a payload that was deleted, and is dropped. 0 or -1. */
int updater_pin_slot(const char *slot_key, const char *repo, const char *asset, bool prerelease, bool new_slot);
/* Slots whose settings pin them to this repository, installed or not. The
 * caller frees *out. 0 or -1. */
typedef struct UpdaterPin { char slot[128], asset[128]; } UpdaterPin;
int updater_pinned_slots(const char *repo, UpdaterPin **out, size_t *count);

/* Whether a file can be a PS5 payload: every download passes this before it is
 * stored. filename decides whether it must be an ELF. */
int payload_file_sane(const char *path, const char *filename);

#endif
