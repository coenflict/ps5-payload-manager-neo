#include "firmware.h"

#include <ps5/kernel.h>

/* The SDK reports the version BCD-coded in the two top bytes: 0x14230000. */
int firmware_console(void) {
    unsigned int v = kernel_get_fw_version();
    int digits[4] = { (int)(v >> 28 & 15), (int)(v >> 24 & 15), (int)(v >> 20 & 15), (int)(v >> 16 & 15) };
    int value = 0;
    for (int i = 0; i < 4; i++) {
        if (digits[i] > 9) return 0;
        value = value * 10 + digits[i];
    }
    return value;
}
