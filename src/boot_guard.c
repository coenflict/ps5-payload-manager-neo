#include <pthread.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
#include <unistd.h>

#include "boot_guard.h"
#include "json_helpers.h"
#include "pldmgr.h"
#include "slot.h"
#include "updater.h"

#define MAX_TRACKED 64
#define GUARD_FILE_LIMIT (64 * 1024)
/* kern.boottime moves along when the clock is corrected. Neo starts well over
 * this long after power-on, so two boots are never this close together. */
#define BOOT_TOLERANCE_SECONDS 10
/* PM NG's "restart into the update" leaves "<boot>\t<now>\t<version>" here:
 * it already ran the autoload list in this boot. Same path and age limit as NG. */
#define NG_RESTART_MARKER BASE_DATA_DIR "/self_update_restart.txt"
#define NG_RESTART_MAX_AGE 120

typedef struct { char slot[128]; char version[64]; } Tracked;
typedef struct { Tracked items[MAX_TRACKED]; int count; } TrackedList;

static pthread_mutex_t guard_mutex = PTHREAD_MUTEX_INITIALIZER;
/* unproven: installed updates that have not survived a healthy run yet; kept in
 * the guard file across restarts. launched: the unproven ones started since the
 * last healthy mark; these are undone if the console goes down. */
static TrackedList unproven, launched;
static int loaded, probation;
static const char *state = "clean";
static long recorded_boot;
static long long probation_end, last_boot_check;

static long long monotonic_seconds(void) {
    struct timespec t; clock_gettime(CLOCK_MONOTONIC, &t);
    return t.tv_sec;
}

static int same_boot(long a, long b) { return (a > b ? a - b : b - a) <= BOOT_TOLERANCE_SECONDS; }

/* A version as it is stored in the guard file: the characters that separate
 * pairs and lines are replaced. Versions are compared in this form. */
static const char *guard_version(const char *version, char out[64]) {
    snprintf(out, 64, "%s", version ? version : "");
    for (char *p = out; *p; p++)
        if ((unsigned char)*p < 32 || *p == 127 || *p == ',' || *p == '|') *p = '_';
    return out;
}

/* An empty version is fine: hand-uploaded payloads often have none. */
static int pair_valid(const char *slot, const char *version) {
    if (!slot || !version || strlen(slot) >= 128 || strlen(version) >= 64 ||
        (strncmp(slot, "repo/", 5) && strncmp(slot, "local/", 6)) || strstr(slot, "..")) return 0;
    const char *text[] = { slot, version };
    for (int i = 0; i < 2; i++)
        for (const unsigned char *p = (const unsigned char *)text[i]; *p; p++)
            if (*p < 32 || *p == 127 || *p == ',' || *p == '|') return 0;
    return 1;
}

static int list_find(const TrackedList *list, const char *slot) {
    for (int i = 0; i < list->count; i++) if (!strcmp(list->items[i].slot, slot)) return i;
    return -1;
}
static void list_drop(TrackedList *list, int i) {
    if (i < 0) return;
    list->count--;
    memmove(&list->items[i], &list->items[i + 1], (size_t)(list->count - i) * sizeof(list->items[0]));
}
static void list_put(TrackedList *list, const char *slot, const char *version) {
    int i = list_find(list, slot);
    if (i < 0) {
        if (list->count == MAX_TRACKED) list_drop(list, 0); /* bounded: the oldest goes first */
        i = list->count++;
        snprintf(list->items[i].slot, sizeof(list->items[i].slot), "%s", slot);
    }
    snprintf(list->items[i].version, sizeof(list->items[i].version), "%s", version);
}
static void list_parse(TrackedList *list, char *text) {
    char *save = NULL;
    for (char *item = strtok_r(text, ",", &save); item; item = strtok_r(NULL, ",", &save)) {
        char *bar = strchr(item, '|');
        if (!bar) continue;
        *bar = 0;
        if (pair_valid(item, bar + 1)) list_put(list, item, bar + 1);
    }
}
static size_t list_format(const TrackedList *list, const char *name, char *out, size_t size) {
    size_t pos = (size_t)snprintf(out, size, "%s=", name);
    for (int i = 0; i < list->count && pos < size; i++)
        pos += (size_t)snprintf(out + pos, size - pos, "%s%s|%s", i ? "," : "", list->items[i].slot, list->items[i].version);
    if (pos < size) pos += (size_t)snprintf(out + pos, size - pos, "\n");
    return pos;
}

/* write_file_text syncs the file and its directory before returning: a kernel
 * panic right after the launch must not lose this record. */
static void write_guard(const char *new_state) {
    static char text[2 * MAX_TRACKED * 200 + 128];
    state = new_state;
    recorded_boot = boot_guard_boot_time();
    size_t pos = (size_t)snprintf(text, sizeof(text), "state=%s\nboot=%ld\n", state, recorded_boot);
    pos += list_format(&launched, "launched", text + pos, sizeof(text) - pos);
    if (pos < sizeof(text)) pos += list_format(&unproven, "unproven", text + pos, sizeof(text) - pos);
    if (pos >= sizeof(text) || write_file_text(BOOT_GUARD_PATH, text, pos))
        pldmgr_log("[BootGuard] Could not record launch state.\n");
}

/* Loads the unproven list once. The rest describes the previous run and is only
 * wanted by boot_guard_evaluate. Unknown lines and malformed pairs are ignored,
 * so older, newer and damaged files all read as "whatever is still usable". */
static void load_guard(TrackedList *previous, int *active, long *boot) {
    char *text = NULL; size_t size = 0;
    if (loaded && !previous) return;
    loaded = 1;
    if (read_file_text(BOOT_GUARD_PATH, &text, &size)) return;
    char *save = NULL;
    for (char *line = size <= GUARD_FILE_LIMIT ? strtok_r(text, "\n", &save) : NULL; line; line = strtok_r(NULL, "\n", &save)) {
        if (!strncmp(line, "unproven=", 9)) list_parse(&unproven, line + 9);
        else if (!previous) continue;
        else if (!strcmp(line, "state=launching") || !strcmp(line, "state=probation")) *active = 1;
        else if (!strncmp(line, "launched=", 9)) list_parse(previous, line + 9);
        else if (!strncmp(line, "boot=", 5)) *boot = strtol(line + 5, NULL, 10);
    }
    free(text);
}

/* What is installed in the slot if it still is this version, else NULL. */
static SlotMeta *installed_build(const char *slot, const char *version) {
    char dir[640], installed[64];
    SlotMeta *meta = malloc(sizeof(*meta));
    snprintf(dir, sizeof(dir), "%s/%s", PAYLOADS_STORAGE_DIR, slot);
    if (meta && !slot_read_meta(dir, meta) && !strcmp(guard_version(meta->version, installed), version)) return meta;
    free(meta);
    return NULL;
}
static int installed_version_is(const char *slot, const char *version) {
    SlotMeta *meta = installed_build(slot, version);
    int same = meta != NULL;
    free(meta);
    return same;
}

static int restore(const char *slot, const char *bad_version) {
    SlotMeta *restored = malloc(sizeof(*restored)), *bad = installed_build(slot, bad_version);
    int rc = -1;
    /* Only undo the exact version that was launched; a manual change wins. */
    if (restored && bad && !slot_restore_previous(slot, restored)) {
        if (bad->version[0]) updater_skip_version(slot, bad->version, bad->checksum);
        pldmgr_log("[BootGuard] Previous boot stopped after launching %s %s; restored %s.\n", slot,
                   bad_version[0] ? bad_version : "(no version)", restored->version[0] ? restored->version : "previous version");
        pldmgr_notify("Payload Manager\nRestored %s %s after an interrupted boot",
                      restored->name[0] ? restored->name : slot, restored->version);
        rc = 0;
    }
    free(restored); free(bad);
    return rc;
}

int boot_guard_evaluate(int replaced_running_instance) {
    static TrackedList previous;
    int rolled_back = 0, active = 0;
    long before = 0, now = boot_guard_boot_time();
    if (slot_install_lock()) return 0; /* always before guard_mutex */
    pthread_mutex_lock(&guard_mutex);
    unproven.count = previous.count = 0;
    load_guard(&previous, &active, &before);
    /* Different boot: the console went down before the run was marked healthy,
     * even if another manager started first and handed over to this one. Same
     * boot: only the manager was restarted. Without a boot time on either side
     * a replaced instance is the only hint. */
    int crashed = active && (before > 0 && now > 0 ? !same_boot(before, now) : !replaced_running_instance);
    /* With several unproven payloads launched there is no telling which one took
     * the console down (a late crash need not come from the last one started), so
     * all of them go back; proven payloads and those not reached stay. */
    for (int i = 0; crashed && i < previous.count; i++) {
        const Tracked *item = &previous.items[i];
        if (!restore(item->slot, item->version)) rolled_back++;
        else if (installed_version_is(item->slot, item->version)) continue; /* could not be undone: keep watching it */
        int known = list_find(&unproven, item->slot);
        if (known >= 0 && !strcmp(unproven.items[known].version, item->version)) list_drop(&unproven, known);
    }
    /* Interrupted by a mere manager restart, they still have to prove themselves. */
    for (int i = 0; active && !crashed && i < previous.count; i++)
        if (list_find(&unproven, previous.items[i].slot) < 0)
            list_put(&unproven, previous.items[i].slot, previous.items[i].version);
    launched.count = 0; probation = 0;
    if (active || access(BOOT_GUARD_PATH, F_OK) == 0) write_guard("clean");
    pthread_mutex_unlock(&guard_mutex);
    slot_install_unlock();
    return rolled_back;
}

void boot_guard_updated(const char *slot, const char *version) {
    char stored[64];
    if (!pair_valid(slot, version = guard_version(version, stored))) return;
    pthread_mutex_lock(&guard_mutex);
    load_guard(NULL, NULL, NULL);
    list_put(&unproven, slot, version);
    write_guard(state);
    pthread_mutex_unlock(&guard_mutex);
}

void boot_guard_renamed(const char *slot, const char *old_version, const char *new_version) {
    TrackedList *lists[] = { &unproven, &launched };
    char from[64], to[64];
    int changed = 0;
    if (!slot || !strcmp(guard_version(old_version, from), guard_version(new_version, to))) return;
    pthread_mutex_lock(&guard_mutex);
    load_guard(NULL, NULL, NULL);
    for (int k = 0; k < 2; k++) {
        int i = list_find(lists[k], slot);
        if (i < 0 || strcmp(lists[k]->items[i].version, from)) continue;
        list_put(lists[k], slot, to);
        changed = 1;
    }
    if (changed) write_guard(state);
    pthread_mutex_unlock(&guard_mutex);
}

void boot_guard_launching(const char *slot) {
    if (!slot || slot_install_lock()) return;
    pthread_mutex_lock(&guard_mutex);
    load_guard(NULL, NULL, NULL);
    int i = list_find(&unproven, slot);
    if (i >= 0 && !installed_version_is(slot, unproven.items[i].version)) {
        /* Restored or replaced by hand since: nothing left to prove. */
        list_drop(&unproven, i);
        write_guard(state);
    } else if (i >= 0 && list_find(&launched, slot) < 0) {
        /* Persist before the launch: a crash during it must be attributable. */
        list_put(&launched, slot, unproven.items[i].version);
        probation = 0;
        write_guard("launching");
    }
    pthread_mutex_unlock(&guard_mutex);
    slot_install_unlock();
}

void boot_guard_sequence_done(void) {
    pthread_mutex_lock(&guard_mutex);
    if (launched.count) {
        probation = 1;
        probation_end = monotonic_seconds() + BOOT_GUARD_PROBATION_SECONDS;
        write_guard("probation");
    }
    pthread_mutex_unlock(&guard_mutex);
}

void boot_guard_tick(void) {
    pthread_mutex_lock(&guard_mutex);
    long long now = monotonic_seconds();
    if (probation && now >= probation_end) {
        /* Only the version that ran is proven, not one installed meanwhile. */
        for (int i = 0; i < launched.count; i++) {
            int k = list_find(&unproven, launched.items[i].slot);
            if (k >= 0 && !strcmp(unproven.items[k].version, launched.items[i].version)) list_drop(&unproven, k);
        }
        probation = 0;
        launched.count = 0;
        write_guard("clean");
        pldmgr_log("[BootGuard] Updated payloads stayed up; boot marked healthy.\n");
    } else if (launched.count && now != last_boot_check) {
        /* The clock was set while an update is on trial: follow the boot time, or
         * a manager restart would look like another boot. */
        last_boot_check = now;
        long boot = boot_guard_boot_time();
        if (boot > 0 && recorded_boot > 0 && (boot > recorded_boot ? boot - recorded_boot : recorded_boot - boot) > 2) write_guard(state);
    }
    pthread_mutex_unlock(&guard_mutex);
}

void boot_guard_stopping(void) {
    pthread_mutex_lock(&guard_mutex);
    if (launched.count) { launched.count = probation = 0; write_guard("clean"); }
    pthread_mutex_unlock(&guard_mutex);
}

int boot_guard_autoload_already_ran(void) {
    FILE *f = fopen(NG_RESTART_MARKER, "r");
    if (!f) return 0;
    long boot = 0, written = 0, now = (long)time(NULL), current = boot_guard_boot_time();
    int fields = fscanf(f, "%ld\t%ld", &boot, &written);
    fclose(f);
    remove(NG_RESTART_MARKER);
    return fields == 2 && boot > 0 && current > 0 && same_boot(boot, current) &&
           now >= written && now - written <= NG_RESTART_MAX_AGE;
}
