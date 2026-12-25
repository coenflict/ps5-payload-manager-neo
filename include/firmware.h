#ifndef FIRMWARE_H
#define FIRMWARE_H

#include <stddef.h>

/* Console firmware and declared payload firmware ranges.
 *
 * Firmware numbers are major*100+minor ("14.23" -> 1423, "9.00" -> 900);
 * 0 always means "unknown". Ranges are only ever used to hold an update back
 * or to inform: a matching range never bypasses a policy, a checksum or a pin. */

typedef struct FirmwareRange {
    int min, max;   /* 0 = open end */
    int partial;    /* "added support for a-b": says nothing about other firmwares */
} FirmwareRange;

typedef enum {
    FIRMWARE_UNKNOWN = 0,      /* no declared range, or console unknown */
    FIRMWARE_COMPATIBLE = 1,
    FIRMWARE_INCOMPATIBLE = 2
} FirmwareMatch;

/* The running console's system firmware, 0 when it can't be read. */
int firmware_console(void);

/* "14.23" / "9.00"; empty string for 0. Returns out. */
const char *firmware_format(int value, char *out, size_t size);

/* Find a supported-firmware statement in catalog descriptions or release
 * notes, e.g. "Supports Firmware 1.00-13.60", "(FW 7.00-13.60)",
 * "Support PS5 FW 14.00-14.42, PS4 - 14.04", "Support up to FW 14.42".
 * Conservative: returns 1 and fills out only for an unambiguous PS5 statement,
 * otherwise 0 with out zeroed. Several PS5 ranges are merged to their hull. */
int firmware_parse_text(const char *text, FirmwareRange *out);

/* Outside a partial range is unknown, not incompatible. */
FirmwareMatch firmware_match(FirmwareRange range, int console);

/* Payloads that patch the kernel or hypervisor for specific firmwares, where a
 * wrong build can panic the console: kstuff and its forks, etaHEN, onionHEN,
 * Linux loaders. Any argument may be NULL. */
int firmware_sensitive(const char *id, const char *name, const char *filename);

#endif
