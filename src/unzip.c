#include "unzip.h"

#include <ctype.h>
#include <errno.h>
#include <fcntl.h>
#include <pthread.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <strings.h>
#include <sys/stat.h>
#include <unistd.h>

#include "third_party/puff/puff.h"

/* The archive is attacker-controlled. Everything is taken from the central
 * directory, every offset is checked against the file size before use, and the
 * whole directory must be consistent before one byte is extracted: a file that
 * two parsers could read differently is refused rather than interpreted. */

#define EOCD_SIZE 22
#define CENTRAL_SIZE 46
#define LOCAL_SIZE 30
#define MAX_COMMENT 65535
#define MAX_DIRECTORY ((size_t)4 * 1024 * 1024)
#define MAX_ENTRIES 16384
#define FLAG_ENCRYPTED 0x0001
#define FLAG_DESCRIPTOR 0x0008
#define FLAG_STRONG 0x2040 /* strong encryption, masked local headers */

typedef struct {
    const unsigned char *raw;  /* name inside the directory buffer */
    size_t raw_len;
    unsigned flags, method;
    uint32_t crc, packed, size, offset;
    uint64_t end;              /* first byte after the member's data */
    int payload;               /* regular .elf/.bin file */
} Entry;

static unsigned le16(const unsigned char *p) { return (unsigned)p[0] | (unsigned)p[1] << 8; }
static uint32_t le32(const unsigned char *p) { return (uint32_t)le16(p) | (uint32_t)le16(p + 2) << 16; }

static int read_at(int fd, void *buf, size_t size, uint64_t offset) {
    unsigned char *p = buf;
    while (size) {
        ssize_t n = pread(fd, p, size, (off_t)offset);
        if (n < 0 && errno == EINTR) continue;
        if (n <= 0) return -1;
        p += n; size -= (size_t)n; offset += (uint64_t)n;
    }
    return 0;
}

static uint32_t crc32_of(const unsigned char *p, size_t n) {
    static const uint32_t nibble[16] = {
        0x00000000, 0x1db71064, 0x3b6e20c8, 0x26d930ac, 0x76dc4190, 0x6b6b51f4, 0x4db26158, 0x5005713c,
        0xedb88320, 0xf00f9344, 0xd6d6a3e8, 0xcb61b38c, 0x9b64c2b0, 0x86d3d2d4, 0xa00ae278, 0xbdbdf21c };
    uint32_t crc = 0xffffffffu;
    while (n--) {
        crc ^= *p++;
        crc = crc >> 4 ^ nibble[crc & 15];
        crc = crc >> 4 ^ nibble[crc & 15];
    }
    return ~crc;
}

/* ── Member names ─────────────────────────────────────────── */

/* Old Windows tools store '\\' as the separator; both count. */
static int is_separator(unsigned char c) { return c == '/' || c == '\\'; }

static int name_safe(const unsigned char *s, size_t n) {
    if (!n || is_separator(s[0]) || (n >= 2 && isalpha(s[0]) && s[1] == ':')) return 0;
    for (size_t i = 0, start = 0; i <= n; i++) {
        if (i < n && (s[i] < 32 || s[i] == 127)) return 0;
        if (i < n && !is_separator(s[i])) continue;
        if (i - start == 2 && s[start] == '.' && s[start + 1] == '.') return 0;
        start = i + 1;
    }
    return 1;
}

static const unsigned char *base_of(const Entry *e, size_t *len) {
    size_t start = e->raw_len;
    while (start && !is_separator(e->raw[start - 1])) start--;
    *len = e->raw_len - start;
    return e->raw + start;
}

static int same_char(unsigned char a, unsigned char b) {
    return tolower(a) == tolower(b) || (is_separator(a) && is_separator(b));
}

static int name_equals(const char *want, const unsigned char *s, size_t n) {
    if (strlen(want) != n) return 0;
    for (size_t i = 0; i < n; i++) if (!same_char((unsigned char)want[i], s[i])) return 0;
    return 1;
}

static int name_glob(const char *pattern, const unsigned char *s, size_t n) {
    const char *star = NULL;
    size_t i = 0, resume = 0;
    while (i < n) {
        if (*pattern == '*') { star = pattern++; resume = i; continue; }
        if (*pattern && same_char((unsigned char)*pattern, s[i])) { pattern++; i++; continue; }
        if (!star) return 0;
        pattern = star + 1; i = ++resume;
    }
    while (*pattern == '*') pattern++;
    return *pattern == 0;
}

/* Hidden files are never payloads: this skips macOS "._name.elf" companions. */
static int payload_name(const Entry *e) {
    size_t n;
    const unsigned char *base = base_of(e, &n);
    return n > 4 && base[0] != '.' && (name_equals(".elf", base + n - 4, 4) || name_equals(".bin", base + n - 4, 4));
}

/* ── Directory ────────────────────────────────────────────── */

/* The end record is the one whose comment runs exactly to the end of the file. */
static int find_end_record(int fd, uint64_t file_size, unsigned char record[EOCD_SIZE], uint64_t *position) {
    size_t span = file_size < EOCD_SIZE + MAX_COMMENT ? (size_t)file_size : EOCD_SIZE + MAX_COMMENT;
    if (span < EOCD_SIZE) return -1;
    unsigned char *tail = malloc(span);
    if (!tail) return -1;
    int rc = -1;
    if (!read_at(fd, tail, span, file_size - span)) {
        for (size_t i = span - EOCD_SIZE + 1; i-- > 0;) {
            if (memcmp(tail + i, "PK\5\6", 4) || le16(tail + i + 20) != span - i - EOCD_SIZE) continue;
            memcpy(record, tail + i, EOCD_SIZE);
            *position = file_size - span + i;
            rc = 0;
            break;
        }
    }
    free(tail);
    return rc;
}

static int has_zip64_extra(const unsigned char *p, size_t n) {
    while (n >= 4) {
        size_t size = le16(p + 2);
        if (le16(p) == 0x0001) return 1;
        if (size > n - 4) return 0; /* padding, as zipalign writes it */
        p += 4 + size; n -= 4 + size;
    }
    return 0;
}

static int by_offset(const void *a, const void *b) {
    uint32_t x = ((const Entry *)a)->offset, y = ((const Entry *)b)->offset;
    return x < y ? -1 : x > y;
}

/* Parse all entries. Returns NULL or the reason the archive is refused. */
static const char *read_entries(int fd, const unsigned char *dir, size_t dir_size, uint64_t dir_offset,
                                Entry *entries, size_t count) {
    size_t at = 0;
    for (size_t i = 0; i < count; i++) {
        Entry *e = &entries[i];
        const unsigned char *h = dir + at;
        if (dir_size - at < CENTRAL_SIZE || memcmp(h, "PK\1\2", 4)) return "Damaged ZIP directory";
        size_t name_len = le16(h + 28), extra_len = le16(h + 30), comment_len = le16(h + 32);
        if (dir_size - at - CENTRAL_SIZE < name_len + extra_len + comment_len) return "Damaged ZIP directory";
        e->flags = le16(h + 8); e->method = le16(h + 10);
        e->crc = le32(h + 16); e->packed = le32(h + 20); e->size = le32(h + 24); e->offset = le32(h + 42);
        e->raw = h + CENTRAL_SIZE; e->raw_len = name_len;
        if (e->packed == 0xffffffffu || e->size == 0xffffffffu || e->offset == 0xffffffffu ||
            has_zip64_extra(e->raw + name_len, extra_len)) return "ZIP64 archives are not supported";
        if (le16(h + 34)) return "Multi-part ZIP archives are not supported";
        if (e->flags & (FLAG_ENCRYPTED | FLAG_STRONG)) return "Encrypted ZIP archives are not supported";
        if (!name_safe(e->raw, e->raw_len)) return "The archive contains an unsafe file path";
        /* Unix mode in the high half when made on Unix (3) or macOS (19). */
        unsigned type = (h[5] == 3 || h[5] == 19) ? le32(h + 38) >> 28 : 0;
        e->payload = (!type || type == 8) && payload_name(e);

        unsigned char local[LOCAL_SIZE];
        if ((uint64_t)e->offset + LOCAL_SIZE > dir_offset || read_at(fd, local, LOCAL_SIZE, e->offset) ||
            memcmp(local, "PK\3\4", 4)) return "The archive has an invalid file offset";
        e->end = (uint64_t)e->offset + LOCAL_SIZE + le16(local + 26) + le16(local + 28) + e->packed;
        if (e->end > dir_offset) return "The archive has an invalid file offset";
        at += CENTRAL_SIZE + name_len + extra_len + comment_len;
    }
    if (at != dir_size) return "Damaged ZIP directory";
    qsort(entries, count, sizeof(*entries), by_offset);
    for (size_t i = 1; i < count; i++)
        if (entries[i].offset < entries[i - 1].end) return "The archive has overlapping files";
    return NULL;
}

/* ── Selection ────────────────────────────────────────────── */

/* Append for display only: bytes outside printable ASCII become '?'. */
static void append_name(char *out, size_t size, const char *lead, const unsigned char *s, size_t n) {
    size_t pos = strlen(out);
    for (; *lead && pos + 1 < size; lead++) out[pos++] = *lead;
    for (size_t i = 0; i < n && pos + 1 < size; i++) out[pos++] = s[i] < 127 ? (char)s[i] : '?';
    out[pos] = 0;
}

static const Entry *select_member(const Entry *entries, size_t count, const char *member,
                                  char *error, size_t error_size) {
    int any = !member || !member[0], glob = !any && strchr(member, '*');
    int full = !any && strpbrk(member, "/\\");
    /* An exact path wins over the same base name elsewhere in the archive. */
    for (int exact = !any && !glob; exact >= 0; exact--) {
        const Entry *found = NULL;
        size_t matches = 0;
        char list[160] = "";
        for (size_t i = 0; i < count; i++) {
            const Entry *e = &entries[i];
            size_t n = e->raw_len;
            const unsigned char *s = exact || full ? e->raw : base_of(e, &n);
            if (!e->payload || (!any && !(glob ? name_glob(member, s, n) : name_equals(member, s, n)))) continue;
            append_name(list, sizeof(list), matches ? ", " : "", e->raw, e->raw_len);
            found = e; matches++;
        }
        if (matches == 1) return found;
        if (matches) {
            snprintf(error, error_size, "The archive has %zu matching payloads: %s", matches, list);
            return NULL;
        }
    }
    if (any) snprintf(error, error_size, "The archive contains no .elf or .bin payload");
    else snprintf(error, error_size, "The archive does not contain %.100s", member);
    return NULL;
}

/* ── Extraction ───────────────────────────────────────────── */

/* puff() builds its fixed tables on first use without synchronisation. */
static pthread_mutex_t puff_mutex = PTHREAD_MUTEX_INITIALIZER;

static const char *load_member(int fd, const Entry *e, unsigned char *out) {
    unsigned char local[LOCAL_SIZE];
    if (read_at(fd, local, LOCAL_SIZE, e->offset)) return "Could not read the archive";
    size_t name_len = le16(local + 26), extra_len = le16(local + 28);
    /* The local header must describe the same file as the directory did. */
    unsigned flags = le16(local + 6);
    uint32_t crc = le32(local + 14), packed = le32(local + 18), size = le32(local + 22);
    int deferred = (flags & FLAG_DESCRIPTOR) != 0;
    if (packed == 0xffffffffu || size == 0xffffffffu) return "ZIP64 archives are not supported";
    if ((flags & (FLAG_ENCRYPTED | FLAG_STRONG)) || le16(local + 8) != e->method || name_len != e->raw_len ||
        (crc != e->crc && !(deferred && !crc)) || (packed != e->packed && !(deferred && !packed)) ||
        (size != e->size && !(deferred && !size))) return "The archive's file headers disagree";
    unsigned char *stored_name = malloc(name_len);
    if (!stored_name) return "Out of memory";
    int differs = read_at(fd, stored_name, name_len, (uint64_t)e->offset + LOCAL_SIZE) || memcmp(stored_name, e->raw, name_len);
    free(stored_name);
    if (differs) return "The archive's file headers disagree";

    uint64_t data = (uint64_t)e->offset + LOCAL_SIZE + name_len + extra_len;
    if (e->method == 0) {
        if (read_at(fd, out, e->size, data)) return "Could not read the archive";
    } else {
        unsigned char *packed_data = malloc(e->packed);
        if (!packed_data) return "Out of memory";
        if (read_at(fd, packed_data, e->packed, data)) { free(packed_data); return "Could not read the archive"; }
        unsigned long out_len = e->size, in_len = e->packed;
        pthread_mutex_lock(&puff_mutex);
        int rc = puff(out, &out_len, packed_data, &in_len);
        pthread_mutex_unlock(&puff_mutex);
        free(packed_data);
        if (rc || out_len != e->size || in_len != e->packed) return "The archive is damaged (decompression failed)";
    }
    return crc32_of(out, e->size) == e->crc ? NULL : "The archive is damaged (checksum mismatch)";
}

static int write_output(const char *out_path, const unsigned char *data, size_t size) {
    /* Named like other staged downloads, so that startup removes it when the
     * console lost power here (slot_storage_recover). */
    char temp[1100];
    const char *slash = strrchr(out_path, '/');
    int n = snprintf(temp, sizeof(temp), "%.*s.download-XXXXXX", slash ? (int)(slash + 1 - out_path) : 0, out_path);
    if (n < 0 || (size_t)n >= sizeof(temp)) return -1;
    int fd = mkstemp(temp);
    if (fd < 0) return -1;
    int failed = 0;
    while (size && !failed) {
        ssize_t written = write(fd, data, size);
        if (written < 0 && errno == EINTR) continue;
        if (written <= 0) failed = 1;
        else { data += written; size -= (size_t)written; }
    }
    if (!failed && fsync(fd)) failed = 1;
    if (close(fd)) failed = 1;
    if (!failed && rename(temp, out_path)) failed = 1;
    if (failed) remove(temp);
    return failed ? -1 : 0;
}

int unzip_payload(const char *zip_path, const char *member, const char *out_path,
                  size_t limit, char *name, size_t name_size,
                  char *error, size_t error_size) {
    char unused[1];
    if (!error || !error_size) { error = unused; error_size = sizeof(unused); }
    error[0] = 0;
    if (name && name_size) name[0] = 0;
    if (!zip_path || !out_path) { snprintf(error, error_size, "Invalid archive request"); return -1; }
    if (limit > UNZIP_MAX_PAYLOAD) limit = UNZIP_MAX_PAYLOAD;

    const char *reason = NULL;
    unsigned char record[EOCD_SIZE], probe[4], *dir = NULL, *data = NULL;
    Entry *entries = NULL;
    int rc = -1;
    struct stat st;
    uint64_t end_position = 0;
    int fd = open(zip_path, O_RDONLY | O_NOFOLLOW | O_NONBLOCK);
    if (fd < 0 || fstat(fd, &st) || !S_ISREG(st.st_mode)) { reason = "Could not open the archive"; goto done; }
    if (find_end_record(fd, (uint64_t)st.st_size, record, &end_position)) { reason = "Not a ZIP archive"; goto done; }

    size_t count = le16(record + 10);
    uint32_t dir_size = le32(record + 12), dir_offset = le32(record + 16);
    if (count == 0xffff || dir_size == 0xffffffffu || dir_offset == 0xffffffffu ||
        (end_position >= 20 && !read_at(fd, probe, 4, end_position - 20) && !memcmp(probe, "PK\6\7", 4))) {
        reason = "ZIP64 archives are not supported"; goto done;
    }
    if (le16(record + 4) || le16(record + 6) || le16(record + 8) != count) {
        reason = "Multi-part ZIP archives are not supported"; goto done;
    }
    /* Also refuses data prepended to the archive or hidden behind the directory. */
    if ((uint64_t)dir_offset + dir_size != end_position) { reason = "Damaged ZIP directory"; goto done; }
    if (!count) { reason = "The archive is empty"; goto done; }
    if (count > MAX_ENTRIES || dir_size > MAX_DIRECTORY) { reason = "The archive has too many files"; goto done; }
    dir = malloc(dir_size ? dir_size : 1);
    entries = calloc(count, sizeof(*entries));
    if (!dir || !entries) { reason = "Out of memory"; goto done; }
    if (read_at(fd, dir, dir_size, dir_offset)) { reason = "Could not read the archive"; goto done; }
    if ((reason = read_entries(fd, dir, dir_size, dir_offset, entries, count))) goto done;

    const Entry *chosen = select_member(entries, count, member, error, error_size);
    if (!chosen) goto done;
    if (chosen->method != 0 && chosen->method != 8) { reason = "The archive uses an unsupported compression method"; goto done; }
    if (!chosen->size) { reason = "The payload in the archive is empty"; goto done; }
    if (chosen->size > limit) { reason = "The payload in the archive is too large"; goto done; }
    /* Even fixed Huffman codes grow literals by at most 1/8. */
    if (chosen->method ? !chosen->packed || chosen->packed > (uint64_t)chosen->size + chosen->size / 8 + 1024
                       : chosen->packed != chosen->size) {
        reason = "The archive's file sizes are inconsistent"; goto done;
    }
    size_t base_len;
    const unsigned char *base = base_of(chosen, &base_len);
    if (name && name_size && base_len >= name_size) { reason = "The payload's file name is too long"; goto done; }
    data = malloc(chosen->size);
    if (!data) { reason = "Out of memory"; goto done; }
    if ((reason = load_member(fd, chosen, data))) goto done;
    if (write_output(out_path, data, chosen->size)) { reason = "Could not store the extracted payload"; goto done; }
    if (name && name_size) { memcpy(name, base, base_len); name[base_len] = 0; }
    rc = 0;
done:
    if (reason) snprintf(error, error_size, "%s", reason);
    if (fd >= 0) close(fd);
    free(data); free(entries); free(dir);
    if (rc) remove(out_path);
    return rc;
}

/* Compiled into this unit so that everything linking unzip.c needs one file. */
#include "third_party/puff/puff.c"
