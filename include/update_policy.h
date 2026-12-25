#ifndef UPDATE_POLICY_H
#define UPDATE_POLICY_H

#include "firmware.h"
#include "repository.h"
#include "slot.h"

/* One answer to "may this catalog build replace that installed payload?",
 * shared by every path that isn't the automatic updater: Get Payloads'
 * install/update button and the public payload API. Implemented in updater.c,
 * next to the settings it reads. */
typedef enum {
    UPDATE_GATE_ALLOW = 0,
    UPDATE_GATE_PINNED,        /* the slot follows another upstream repository */
    UPDATE_GATE_OFF,           /* updates are off for this payload */
    UPDATE_GATE_HELD,          /* policy wants the user to approve it */
    UPDATE_GATE_INCOMPATIBLE   /* declared firmware range excludes this console */
} UpdateGate;

/* unattended: nonzero for callers that are programs (the payload API), which
 * get the user's policy applied and nothing from a catalog for a pinned slot; zero for an explicit click in the UI, which
 * is only stopped by PINNED and INCOMPATIBLE. reason receives one sentence.
 * installed is NULL for a first install, which only INCOMPATIBLE can stop.
 * PINNED goes before INCOMPATIBLE: the user can force the latter. */
UpdateGate update_policy_gate(const SlotMeta *installed, const RepoPayload *entry,
                              int unattended, char *reason, size_t reason_size);

#endif
