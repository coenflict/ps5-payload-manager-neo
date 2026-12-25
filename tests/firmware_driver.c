#include "firmware.h"
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

static int checks;
#define CHECK(c) do { checks++; if (!(c)) { fprintf(stderr, "FAIL line %d: %s\n", __LINE__, #c); exit(1); } } while (0)

static void range(const char *text, int found, int min, int max, int partial) {
    FirmwareRange r = {7, 7, 7};
    int rc = firmware_parse_text(text, &r);
    checks++;
    if (rc != found || r.min != min || r.max != max || r.partial != partial) {
        fprintf(stderr, "FAIL \"%s\": got %d %d-%d partial=%d\n", text, rc, r.min, r.max, r.partial);
        exit(1);
    }
}

int main(void) {
    /* Real statements (December 2026). */
    range("Next-generation kstuff with FPKG support (FW 1.00-13.60)", 1, 100, 1360, 0);
    range("Installs WebKit Autoloader on homescreen (FW 7.00-13.60)", 1, 700, 1360, 0);
    range("**Supports Firmware 1.00-13.60**\n\n- verified on FW 4.03 and 13.60", 1, 100, 1360, 0);
    range("Support PS5 FW 14.00-14.42, PS4 - 14.04\n", 1, 1400, 1442, 1);
    range("FW PS5 1.00-14.42, PS4 1.00-14.04", 1, 100, 1442, 0);
    range("PS5 up to 13.20 FW\r\nPS4 up to 13.50 FW", 1, 0, 1320, 0);
    range("* Support up to FW 14.42\n* Add 14.10 TestKit ShellCore offsets", 1, 0, 1442, 0);
    range("* Support FW 14.00-14.23", 1, 1400, 1423, 1);
    range("Homebrew loader for firmware 3.00 to 4.51, supports firmware 3.00 to 4.51", 1, 300, 451, 0);
    range("Supported firmware: 3.00\xe2\x80\x93" "10.01", 1, 300, 1001, 0);
    /* Hull of complete statements; a complete one beats an additive one. */
    range("FW 3.00-4.51\nFW 9.00-13.60", 1, 300, 1360, 0);
    range("Added support for FW 14.00-14.23\nSupports firmware 1.00-14.23", 1, 100, 1423, 0);
    range("Added support for new kernels (FW 14.00-14.23)", 1, 1400, 1423, 1);
    /* Not a statement about supported firmware. */
    range("", 0, 0, 0, 0);
    range("Kstuff-NG v1.05 improves speed", 0, 0, 0, 0);
    range("PS5 14.23 no-TF KELF/UELF, FPKG P2 and FSELF P3 hooks.", 0, 0, 0, 0);
    range("Fixed a crash on FW 12.00-12.70", 0, 0, 0, 0);
    range("No longer supports FW 1.00-2.50", 0, 0, 0, 0);
    range("PS4 FW 9.00-13.50", 0, 0, 0, 0);
    range("Update SDK 1.00-13.60", 0, 0, 0, 0);
    range("Supports firmware 13.60-1.00", 0, 0, 0, 0);
    range("Supports fw v1.05-1.16.2", 0, 0, 0, 0);
    FirmwareRange none; CHECK(!firmware_parse_text(NULL, &none) && !none.min && !none.max);

    FirmwareRange official = {100, 1360, 0}, added = {1400, 1442, 1}, open = {0, 1442, 0}, empty = {0, 0, 0};
    CHECK(firmware_match(official, 1423) == FIRMWARE_INCOMPATIBLE);
    CHECK(firmware_match(official, 1360) == FIRMWARE_COMPATIBLE);
    CHECK(firmware_match(official, 0) == FIRMWARE_UNKNOWN);
    CHECK(firmware_match(added, 1423) == FIRMWARE_COMPATIBLE);
    CHECK(firmware_match(added, 1360) == FIRMWARE_UNKNOWN);
    CHECK(firmware_match(open, 1423) == FIRMWARE_COMPATIBLE);
    CHECK(firmware_match(empty, 1423) == FIRMWARE_UNKNOWN);

    CHECK(firmware_sensitive("kstuff-ng", NULL, NULL) && firmware_sensitive(NULL, "ElKerninoStuff", NULL));
    CHECK(firmware_sensitive(NULL, NULL, "KSTUFF.elf") && firmware_sensitive("ps5-linux-loader", "x", "y"));
    CHECK(firmware_sensitive("etahen", "", "") && firmware_sensitive("onionhen", "", ""));
    CHECK(!firmware_sensitive("kstuff-toggle", "kstuff-toggle", "kstuff-toggle.elf"));
    CHECK(!firmware_sensitive("ftpsrv", "ftpsrv", "ftpsrv.elf") && !firmware_sensitive(NULL, NULL, NULL));

    char text[8];
    CHECK(!strcmp(firmware_format(1423, text, sizeof(text)), "14.23"));
    CHECK(!strcmp(firmware_format(900, text, sizeof(text)), "9.00"));
    CHECK(!strcmp(firmware_format(0, text, sizeof(text)), ""));
    printf("Firmware ranges: %d checks passed\n", checks);
    return 0;
}
