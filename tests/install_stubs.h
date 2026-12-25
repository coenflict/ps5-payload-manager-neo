#ifndef INSTALL_STUBS_H
#define INSTALL_STUBS_H
/* What the install pipeline asks other modules, under control of a host test:
 * the console firmware, the update policy and settings, and the crash guard. Include once,
 * in the driver. */
#include <stdio.h>
#include <string.h>
#include "boot_guard.h"
#include "firmware.h"
#include "update_policy.h"
#include "updater.h"

static int stub_console = 1423;
int firmware_console(void) { return stub_console; }

/* Default: no policy of the user, only the firmware rule. */
static UpdateGate stub_gate = UPDATE_GATE_ALLOW;
static char stub_gate_slot[128];   /* nonempty: stub_gate is only for this slot */
static int gate_calls, gate_unattended, gate_first_install;
UpdateGate update_policy_gate(const SlotMeta *installed, const RepoPayload *entry,
                              int unattended, char *reason, size_t reason_size) {
    gate_calls++; gate_unattended = unattended; gate_first_install = !installed;
    if (stub_gate != UPDATE_GATE_ALLOW && installed && (!stub_gate_slot[0] || !strcmp(stub_gate_slot, installed->slot_key))) {
        snprintf(reason, reason_size, "Stopped by \"gate\" %d", (int)stub_gate);
        return stub_gate;
    }
    if (firmware_match(repository_firmware(entry), stub_console) != FIRMWARE_INCOMPATIBLE) return UPDATE_GATE_ALLOW;
    snprintf(reason, reason_size, "Not for this firmware");
    return UPDATE_GATE_INCOMPATIBLE;
}

/* The fixtures' payloads are plain text, so the real check is off by default. */
static int stub_sane = 1;
int payload_file_sane(const char *path, const char *filename) { (void)path; (void)filename; return stub_sane; }
static char moved_settings[260];
int updater_move_settings(const char *old_slot, const char *new_slot) {
    snprintf(moved_settings, sizeof(moved_settings), "%s>%s", old_slot, new_slot);
    return 0;
}

static int guard_calls;
static char guard_slot[128], guard_version[64];
void boot_guard_updated(const char *slot, const char *version) {
    guard_calls++;
    snprintf(guard_slot, sizeof(guard_slot), "%s", slot);
    snprintf(guard_version, sizeof(guard_version), "%s", version);
}
#endif
