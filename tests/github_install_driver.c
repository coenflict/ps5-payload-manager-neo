/* Runs the actual GitHub installer with the real release lookup, extractor,
 * slot storage and update settings against a local HTTP fixture. */
#include <stdarg.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>
#include "boot_guard.h"
#include "config.h"
#include "firmware.h"
#include "github_install.h"
#include "json_helpers.h"
#include "pldmgr.h"
#include "slot.h"
#include "updater.h"

#define CHECK(x) do { if (!(x)) { fprintf(stderr, "FAIL %d: %s\n", __LINE__, #x); exit(1); } } while (0)

void pldmgr_log(const char *fmt, ...) { va_list args; va_start(args, fmt); vfprintf(stderr, fmt, args); va_end(args); }
void pldmgr_notify(const char *fmt, ...) { (void)fmt; }
int pldmgr_autoload_update_config_entry(const char *old_key, const char *new_key) {
    return config_update_list_entry(AUTOLOAD_CONFIG_PATH, old_key, new_key);
}
int github_test_ip(char *buf, size_t size) { snprintf(buf, size, "192.0.2.10"); return 0; }
/* Supplied by main.c on the console. */
long boot_guard_boot_time(void);
long boot_guard_boot_time(void) { return 0; }
int firmware_console(void) { return atoi(getenv("TEST_FIRMWARE") ? getenv("TEST_FIRMWARE") : "1423"); }

/* A complete manual update pass over the installed slots. */
static void update_pass(char *out, size_t size) {
    CHECK(!updater_check_now());
    for (int i = 0; i < 1500; i++) {
        CHECK(updater_status_json(out, size));
        if (strstr(out, "\"running\":false")) break;
        usleep(20000);
    }
    updater_stop();
    CHECK(updater_status_json(out, size) && strstr(out, "\"running\":false"));
}

/* Each argument pair is one command, all answered on their own line. */
int main(int argc, char **argv) {
    CHECK(!ensure_dir_recursive(BASE_DATA_DIR));
    for (int i = 1; i + 1 < argc; i += 2) {
        static char out[65536];
        const char *cmd = argv[i], *arg = argv[i + 1];
        int rc = 0;
        out[0] = 0;
        if (!strcmp(cmd, "inspect")) rc = github_inspect_json(arg, 0, out, sizeof(out));
        else if (!strcmp(cmd, "inspect-pre")) rc = github_inspect_json(arg, 1, out, sizeof(out));
        else if (!strcmp(cmd, "install")) rc = github_install_json(arg, out, sizeof(out));
        else if (!strcmp(cmd, "settings")) rc = updater_settings_json(arg);
        else if (!strcmp(cmd, "check")) update_pass(out, sizeof(out));
        else if (!strcmp(cmd, "launch")) boot_guard_launching(arg);
        else if (!strcmp(cmd, "delete")) rc = slot_delete(arg);
        else if (!strcmp(cmd, "status")) CHECK(updater_status_json(out, sizeof(out)));
        else if (!strcmp(cmd, "rollback")) rc = updater_rollback(arg, out, sizeof(out));
        else return 2;
        for (char *p = out; *p; p++) if (*p == '\n') *p = ' ';
        printf("%d|%s\n", rc, out);
    }
    char small[8];
    CHECK(github_inspect_json("bad", 0, small, sizeof(small)) == -1 && !small[0]);
    CHECK(github_install_json(NULL, small, sizeof(small)) == -1 && !small[0]);
    return 0;
}
