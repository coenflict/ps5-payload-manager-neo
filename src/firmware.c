#include "firmware.h"

#include <ctype.h>
#include <stdio.h>
#include <string.h>
#include <strings.h>

const char *firmware_format(int value, char *out, size_t size) {
    if (!out || !size) return "";
    if (value <= 0) out[0] = 0;
    else snprintf(out, size, "%d.%02d", value / 100, value % 100);
    return out;
}

FirmwareMatch firmware_match(FirmwareRange range, int console) {
    if (console <= 0 || (!range.min && !range.max)) return FIRMWARE_UNKNOWN;
    int inside = (!range.min || console >= range.min) && (!range.max || console <= range.max);
    if (inside) return FIRMWARE_COMPATIBLE;
    return range.partial ? FIRMWARE_UNKNOWN : FIRMWARE_INCOMPATIBLE;
}

int firmware_sensitive(const char *id, const char *name, const char *filename) {
    static const char *markers[] = { "kstuff", "kernino", "etahen", "onionhen", "linux-loader", "linux_loader", "linuxloader" };
    /* Uses kstuff or toggles it, but patches nothing itself. */
    static const char *harmless[] = { "kstuff-toggle", "kstuff_toggle" };
    const char *texts[] = { id, name, filename };
    int found = 0;
    for (size_t t = 0; t < 3; t++) {
        for (const char *p = texts[t]; p && *p; p++) {
            for (size_t i = 0; i < sizeof(harmless) / sizeof(harmless[0]); i++)
                if (!strncasecmp(p, harmless[i], strlen(harmless[i]))) return 0;
            for (size_t i = 0; i < sizeof(markers) / sizeof(markers[0]); i++)
                if (!strncasecmp(p, markers[i], strlen(markers[i]))) found = 1;
        }
    }
    return found;
}

/* ── Statements in free text ──────────────────────────────── */

static int is_word(char c) { return isalnum((unsigned char)c) || c == '_'; }

/* Whole-word, case-insensitive match of word at p inside [line, end). */
static int word_at(const char *line, const char *p, const char *end, const char *word) {
    size_t n = strlen(word);
    return (size_t)(end - p) >= n && !strncasecmp(p, word, n) &&
           (p == line || !is_word(p[-1])) && (p + n == end || !is_word(p[n]));
}
static int has_word(const char *line, const char *end, const char *word) {
    for (const char *p = line; p < end; p++) if (word_at(line, p, end, word)) return 1;
    return 0;
}
static int has_text(const char *line, const char *end, const char *text) {
    size_t n = strlen(text);
    for (const char *p = line; (size_t)(end - p) >= n && p < end; p++) if (!strncasecmp(p, text, n)) return 1;
    return 0;
}

/* "14.23": one or two digits, a dot, exactly two digits, and not part of a
 * longer number or a payload version such as v1.05 or 1.16.2. */
static int version_at(const char *line, const char *p, const char *end, int *value) {
    if (p > line && (is_word(p[-1]) || p[-1] == '.')) return 0;
    const char *s = p;
    int major = 0, digits = 0;
    while (s < end && isdigit((unsigned char)*s) && digits < 3) { major = major * 10 + *s++ - '0'; digits++; }
    if (!digits || digits > 2 || end - s < 3 || *s != '.' ||
        !isdigit((unsigned char)s[1]) || !isdigit((unsigned char)s[2])) return 0;
    const char *after = s + 3;
    if (after < end && (is_word(*after) || (*after == '.' && after + 1 < end && isdigit((unsigned char)after[1])))) return 0;
    *value = major * 100 + (s[1] - '0') * 10 + (s[2] - '0');
    return major >= 1 ? (int)(after - p) : 0;
}

static const char *skip_space(const char *p, const char *end) {
    while (p < end && (*p == ' ' || *p == '\t' || *p == '*' || *p == '`')) p++;
    return p;
}

/* "-", en/em dash, "~", "to", "through", "up to". Returns the position after it. */
static const char *range_separator(const char *p, const char *end) {
    static const char *forms[] = { "-", "\xe2\x80\x93", "\xe2\x80\x94", "~", "up to ", "to ", "through " };
    p = skip_space(p, end);
    for (size_t i = 0; i < sizeof(forms) / sizeof(forms[0]); i++) {
        size_t n = strlen(forms[i]);
        if ((size_t)(end - p) >= n && !strncasecmp(p, forms[i], n)) {
            p = skip_space(p + n, end);
            for (const char *w = "fw"; ; w = "firmware") {
                if (word_at(p, p, end, w)) return skip_space(p + strlen(w), end);
                if (w[1] == 'i') break;
            }
            return p;
        }
    }
    return NULL;
}

static int preceded_by_up_to(const char *line, const char *p) {
    const char *forms[] = { "up to", "up to fw", "up to firmware", "up to ps5 fw", "up to ps5" };
    while (p > line && (p[-1] == ' ' || p[-1] == '*' || p[-1] == '`')) p--;
    for (size_t i = 0; i < sizeof(forms) / sizeof(forms[0]); i++) {
        size_t n = strlen(forms[i]);
        if ((size_t)(p - line) >= n && !strncasecmp(p - n, forms[i], n) &&
            (p - n == line || !is_word(p[-(long)n - 1]))) return 1;
    }
    return 0;
}

static void widen(FirmwareRange *r, int *have, int min, int max) {
    if (!*have) { r->min = min; r->max = max; *have = 1; return; }
    if (!min || (r->min && min < r->min)) r->min = min;
    if (!max || (r->max && max > r->max)) r->max = max;
}

int firmware_parse_text(const char *text, FirmwareRange *out) {
    static const char *negatives[] = { "not support", "n't support", "unsupported", "no longer", "removed", "remove ",
                                       "dropped", "except", "no support", "fix" };
    FirmwareRange full = {0}, partial = {0};
    int have_full = 0, have_partial = 0;
    memset(out, 0, sizeof(*out));
    for (const char *line = text; line && *line;) {
        const char *end = line + strcspn(line, "\r\n");
        const char *next = end + strspn(end, "\r\n");
        int about_firmware = has_word(line, end, "fw") || has_word(line, end, "firmware") || has_word(line, end, "firmwares");
        for (size_t i = 0; about_firmware && i < sizeof(negatives) / sizeof(negatives[0]); i++)
            if (has_text(line, end, negatives[i])) about_firmware = 0;
        if (!about_firmware) { line = next; continue; }

        const char *head = line;
        while (head < end && !isalnum((unsigned char)*head)) head++;
        int leads = word_at(head, head, end, "fw") || word_at(head, head, end, "firmware") ||
                    word_at(head, head, end, "firmwares") || word_at(head, head, end, "ps5");
        int parenthesised = has_text(line, end, "(fw") || has_text(line, end, "(firmware") || has_text(line, end, "(ps5 fw");
        int complete = leads || parenthesised || has_word(line, end, "supports") || has_word(line, end, "supported");
        int additive = !complete && has_word(line, end, "support");
        /* "Added support ... (FW a-b)" is still about what was added. */
        if (has_word(line, end, "add") || has_word(line, end, "added") || has_word(line, end, "adds")) { complete = 0; additive = 1; }
        int ps4 = 0;
        for (const char *p = line; p < end; ) {
            if (word_at(line, p, end, "ps4")) { ps4 = 1; p += 3; continue; }
            if (word_at(line, p, end, "ps5")) { ps4 = 0; p += 3; continue; }
            int low, high, n = version_at(line, p, end, &low);
            if (!n) { p++; continue; }
            const char *after = p + n, *second = range_separator(after, end);
            int m = second ? version_at(second, second, end, &high) : 0, up_to = 0;
            if (!m && preceded_by_up_to(line, p)) { up_to = 1; high = low; low = 0; }
            if ((m || up_to) && !ps4 && (complete || additive || up_to) && low <= high) {
                if (complete || up_to) widen(&full, &have_full, low, high);
                else widen(&partial, &have_partial, low, high);
            }
            p = m ? second + m : after;
        }
        line = next;
    }
    if (have_full) *out = full;
    else if (have_partial) { *out = partial; out->partial = 1; }
    return have_full || have_partial;
}
