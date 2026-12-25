/* Actual boot guard and slot storage. Every process is one manager start; ending
 * it without "healthy" or "stop" is the console going down (or a kill). */
#include <stdarg.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>
#include <pthread.h>
#include "boot_guard.h"
#include "config.h"
#include "json_helpers.h"
#include "pldmgr.h"
#include "slot.h"
#include "updater.h"

#define CHECK(x) do { if (!(x)) { fprintf(stderr, "FAIL %d: %s\n", __LINE__, #x); exit(1); } } while (0)

static long boot;
long boot_guard_boot_time(void) { return boot; }
void pldmgr_log(const char *fmt, ...) { (void)fmt; }
void pldmgr_notify(const char *fmt, ...) { (void)fmt; }
int updater_skip_version(const char *slot, const char *version, const char *sha256) { (void)sha256; printf("skip:%s|%s ", slot, version); return 0; }
int pldmgr_autoload_update_config_entry(const char *a, const char *b) { (void)a; (void)b; return 0; }

/* install <slot> <version>: what every install path does. "plain" skips the guard. */
static void install(const char *slot, const char *version, int guarded) {
    SlotMeta *meta = calloc(1, sizeof(*meta));
    char source[600], key[128];
    CHECK(meta);
    snprintf(source, sizeof(source), "%s/incoming", BASE_DATA_DIR);
    CHECK(!write_file_text(source, version[0] ? version : "none", version[0] ? strlen(version) : 4));
    snprintf(meta->kind, sizeof(meta->kind), "local");
    snprintf(meta->filename, sizeof(meta->filename), "p.elf");
    snprintf(meta->version, sizeof(meta->version), "%s", version);
    CHECK(!slot_commit_file(slot, source, "replace", meta, 0, key, sizeof(key)) && !strcmp(key, slot));
    if (guarded) boot_guard_updated(slot, version);
    free(meta);
}

static void *launch(void *slot) { boot_guard_launching(slot); return NULL; }

/* <boot> <action> [argument...], left to right within one process. */
int main(int argc, char **argv) {
    CHECK(argc > 2 && !ensure_dir_recursive(PAYLOADS_STORAGE_DIR "/local"));
    boot = atol(argv[1]);
    for (int i = 2; i < argc; i++) {
        const char *action = argv[i];
        if (!strcmp(action, "start")) printf("rolled:%d ", boot_guard_evaluate(0));
        else if (!strcmp(action, "takeover")) printf("rolled:%d ", boot_guard_evaluate(1));
        else if (!strcmp(action, "install")) { install(argv[i + 1], argv[i + 2], 1); i += 2; }
        else if (!strcmp(action, "plain")) { install(argv[i + 1], argv[i + 2], 0); i += 2; }
        else if (!strcmp(action, "race")) { /* autoload reaches the slot between the commit and its guard record */
            pthread_t thread;
            CHECK(!slot_install_lock());
            install(argv[i + 1], argv[i + 2], 0);
            CHECK(!pthread_create(&thread, NULL, launch, argv[i + 1]));
            usleep(100000);
            boot_guard_updated(argv[i + 1], argv[i + 2]);
            slot_install_unlock();
            CHECK(!pthread_join(thread, NULL));
            i += 2;
        }
        else if (!strcmp(action, "rename")) { boot_guard_renamed(argv[i + 1], argv[i + 2], argv[i + 3]); i += 3; }
        else if (!strcmp(action, "restore")) CHECK(!slot_restore_previous(argv[++i], NULL));
        else if (!strcmp(action, "launch")) boot_guard_launching(argv[++i]);
        else if (!strcmp(action, "done")) boot_guard_sequence_done();
        else if (!strcmp(action, "healthy")) { boot_guard_sequence_done(); sleep(BOOT_GUARD_PROBATION_SECONDS + 1); boot_guard_tick(); }
        else if (!strcmp(action, "clock")) { boot = atol(argv[++i]); boot_guard_tick(); }
        else if (!strcmp(action, "stop")) boot_guard_stopping();
        else if (!strcmp(action, "ng-marker")) printf("ran:%d ", boot_guard_autoload_already_ran());
        else CHECK(!"known action");
    }
    return 0;
}
