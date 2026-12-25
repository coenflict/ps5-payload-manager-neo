#include <ctype.h>
#include <errno.h>
#include <fcntl.h>
#include <limits.h>
#include <netdb.h>
#include <poll.h>
#include <pthread.h>
#include <stdarg.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <strings.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <time.h>
#include <unistd.h>

#include "updater.h"
#include "update_policy.h"
#include "upstream.h"
#include "boot_guard.h"
#include "channel.h"
#include "config.h"
#include "firmware.h"
#include "json_helpers.h"
#include "pldmgr.h"
#include "repository.h"
#include "sha256.h"
#include "slot.h"
#include "sources.h"
#include "unzip.h"

#ifndef PLDMGR_NETWORK_WAIT_MS
#define PLDMGR_NETWORK_WAIT_MS 5000
#endif
#ifndef PLDMGR_PROBE_MS
#define PLDMGR_PROBE_MS 1500        /* lookup + connect before a startup pass counts as offline */
#endif
#ifndef PLDMGR_PATIENT_PROBE_MS
#define PLDMGR_PATIENT_PROBE_MS 8000 /* later passes: nothing waits for them */
#endif
#ifndef PLDMGR_RETRY_UNIT_MS
#define PLDMGR_RETRY_UNIT_MS 1000
#endif
#define SETTINGS_VERSION 2 /* of updates.json; Neo 0.7 wrote none */
#define DEFAULT_BUDGET 20
#define MAX_BUDGET 300
#define MAX_PREFS 512
#define MAX_ITEMS 512
#define BOOT_RECHECK_SECONDS 600L         /* autoload payloads, at most every 10 minutes */
#define BACKGROUND_RECHECK_SECONDS 43200L /* other installed payloads, twice a day */

/* ── Settings (updates.json) ──────────────────────────────── */

typedef struct {
    char slot[128];
    char policy[8];   /* auto | safe | notify | off; empty: the default for this payload */
    int prerelease, unverified;
    char repo[256], asset[128], skip[64];
    char skip_sha256[65]; /* the skipped file, which sources may give another version */
} Prefs;

typedef struct {
    int enabled, budget, self_update;
    Prefs *prefs;
    size_t count;
} Settings;

static pthread_mutex_t settings_mutex = PTHREAD_MUTEX_INITIALIZER;

static int policy_valid(const char *p) {
    return !strcmp(p, "auto") || !strcmp(p, "safe") || !strcmp(p, "notify") || !strcmp(p, "off");
}
static int slot_key_valid(const char *key) {
    return key && (!strncmp(key, "repo/", 5) || !strncmp(key, "local/", 6)) && strlen(key) < 128 &&
           !strstr(key, "..") && !strpbrk(key, "\r\n,\\") && key[strlen(key) - 1] != '/';
}
static int text_valid(const char *s) {
    for (; *s; s++) if ((unsigned char)*s < 32 || *s == 127) return 0;
    return 1;
}
static void default_prefs(Prefs *p, const char *slot) {
    memset(p, 0, sizeof(*p));
    snprintf(p->slot, sizeof(p->slot), "%s", slot ? slot : "");
}
/* Kernel payloads can panic the console on the wrong firmware, so without an
 * explicit choice their updates are only announced. A slot may have a neutral
 * name while the repository it follows doesn't. */
static int prefs_sensitive(const Prefs *p, const char *id, const char *name, const char *filename) {
    return firmware_sensitive(id, name, filename) || (p->repo[0] && firmware_sensitive(p->repo, NULL, NULL));
}
static int slot_sensitive(const Prefs *p, const SlotMeta *meta) {
    const char *leaf = strchr(meta->slot_key, '/');
    return prefs_sensitive(p, meta->id[0] ? meta->id : leaf ? leaf + 1 : "", meta->name, meta->filename);
}
static const char *default_policy(int sensitive) { return sensitive ? "notify" : "safe"; }
static const char *effective_policy(const Prefs *p, int sensitive) { return p->policy[0] ? p->policy : default_policy(sensitive); }
static Prefs *find_prefs(Settings *s, const char *slot) {
    for (size_t i = 0; i < s->count; i++) if (!strcmp(s->prefs[i].slot, slot)) return &s->prefs[i];
    return NULL;
}
static Prefs *add_prefs(Settings *s, const char *slot) {
    Prefs *p = find_prefs(s, slot);
    if (p) return p;
    if (s->count >= MAX_PREFS) return NULL;
    Prefs *grown = realloc(s->prefs, (s->count + 1) * sizeof(Prefs));
    if (!grown) return NULL;
    s->prefs = grown;
    p = &s->prefs[s->count++];
    default_prefs(p, slot);
    return p;
}
static void free_settings(Settings *s) { free(s->prefs); s->prefs = NULL; s->count = 0; }

static int parse_bool(const char *start, const char *end, int *out) {
    if (end - start == 4 && !memcmp(start, "true", 4)) { *out = 1; return 0; }
    if (end - start == 5 && !memcmp(start, "false", 5)) { *out = 0; return 0; }
    return -1;
}
static int parse_string(const char *start, const char *end, char *out, size_t size) {
    return json_decode_string(start, end, out, size) || !text_valid(out) ? -1 : 0;
}

typedef struct { Settings *settings; long version; } ParseContext;

static int prefs_member(const char *key, const char *start, const char *end, void *context) {
    Prefs *p = context;
    char value[256];
    if (!strcmp(key, "policy")) {
        if (parse_string(start, end, value, sizeof(value)) || (value[0] && !policy_valid(value))) return -1;
        strcpy(p->policy, value);
    } else if (!strcmp(key, "prerelease")) return parse_bool(start, end, &p->prerelease);
    else if (!strcmp(key, "unverified")) return parse_bool(start, end, &p->unverified);
    else if (!strcmp(key, "repo")) {
        if (parse_string(start, end, value, sizeof(value))) return -1;
        UpstreamSpec spec = {0};
        if (value[0] && upstream_parse_repo(value, &spec)) return -1;
        strcpy(p->repo, value);
    } else if (!strcmp(key, "asset")) {
        if (parse_string(start, end, value, sizeof(p->asset)) || strchr(value, '/')) return -1;
        strcpy(p->asset, value);
    } else if (!strcmp(key, "skip")) {
        if (parse_string(start, end, value, sizeof(p->skip)) || strchr(value, ',')) return -1;
        strcpy(p->skip, value);
        p->skip_sha256[0] = 0;
    } else if (!strcmp(key, "skip_sha256")) {
        if (parse_string(start, end, value, sizeof(value)) || (value[0] && !repository_checksum_valid(value))) return -1;
        snprintf(p->skip_sha256, sizeof(p->skip_sha256), "%s", value);
    }
    return 0;
}

static int payloads_member(const char *key, const char *start, const char *end, void *context) {
    ParseContext *ctx = context;
    if (!slot_key_valid(key)) return -1;
    if (end - start == 4 && !memcmp(start, "null", 4)) {
        Prefs *p = find_prefs(ctx->settings, key);
        if (p) { *p = ctx->settings->prefs[--ctx->settings->count]; }
        return 0;
    }
    if (*start != '{') return -1;
    Prefs *p = add_prefs(ctx->settings, key);
    return p ? json_visit_object(start, end, prefs_member, p) : -1;
}

static int settings_member(const char *key, const char *start, const char *end, void *context) {
    ParseContext *ctx = context;
    Settings *s = ctx->settings;
    if (!strcmp(key, "version")) { ctx->version = strtol(start, NULL, 10); return 0; }
    if (!strcmp(key, "enabled")) return parse_bool(start, end, &s->enabled);
    if (!strcmp(key, "self_update")) return parse_bool(start, end, &s->self_update);
    if (!strcmp(key, "budget")) {
        long value = 0;
        if (start == end || end - start > 4) return -1;
        for (const char *p = start; p < end; p++) { if (!isdigit((unsigned char)*p)) return -1; value = value * 10 + *p - '0'; }
        if (value > MAX_BUDGET) return -1;
        s->budget = (int)value;
        return 0;
    }
    if (!strcmp(key, "payloads")) return *start == '{' ? json_visit_object(start, end, payloads_member, ctx) : -1;
    return 0;
}

/* version: the file's format version, 0 without one. */
static int apply_settings_json(Settings *s, const char *json, size_t size, long *version) {
    ParseContext ctx = { s, 0 };
    int rc = json_visit_object(json, json + size, settings_member, &ctx);
    if (version) *version = ctx.version;
    return rc;
}

static void load_settings_unlocked(Settings *s) {
    memset(s, 0, sizeof(*s));
    s->enabled = 1; s->budget = DEFAULT_BUDGET; s->self_update = 1;
    char *json = NULL; size_t size = 0;
    if (read_file_text(UPDATES_CONFIG_PATH, &json, &size)) return;
    Settings parsed = *s;
    long version;
    if (apply_settings_json(&parsed, json, size, &version)) {
        pldmgr_log("[Updater] Ignoring unreadable %s; using defaults.\n", UPDATES_CONFIG_PATH);
        free_settings(&parsed);
    } else *s = parsed;
    /* Neo 0.7 wrote its default "safe" for every slot with any other setting, so
     * there it says nothing about a choice. For most payloads it still is the
     * default; kernel payloads now get "notify". */
    for (size_t i = 0; version < SETTINGS_VERSION && i < s->count; i++)
        if (!strcmp(s->prefs[i].policy, "safe")) s->prefs[i].policy[0] = 0;
    free(json);
}

static int save_settings_unlocked(const Settings *s) {
    size_t capacity = 512 + s->count * (6 * (128 + 256 + 128 + 64) + 384);
    char *buf = malloc(capacity);
    if (!buf) return -1;
    JsonListBuilder jb = { buf, capacity, 0, 1, 0 };
    json_append(&jb, "{\n  \"version\": %d,\n  \"enabled\": %s,\n  \"budget\": %d,\n  \"self_update\": %s,\n  \"payloads\": {",
                SETTINGS_VERSION, s->enabled ? "true" : "false", s->budget, s->self_update ? "true" : "false");
    for (size_t i = 0; i < s->count; i++) {
        const Prefs *p = &s->prefs[i];
        char slot[6 * 128], repo[6 * 256], asset[6 * 128], skip[6 * 64];
        json_escape_checked(&jb, p->slot, slot, sizeof(slot));
        json_escape_checked(&jb, p->repo, repo, sizeof(repo));
        json_escape_checked(&jb, p->asset, asset, sizeof(asset));
        json_escape_checked(&jb, p->skip, skip, sizeof(skip));
        /* The default isn't written: older builds reject an empty policy, and a
         * later default should apply to whoever never chose one. */
        char policy[32] = "", skip_sha[96] = "";
        if (p->skip_sha256[0]) snprintf(skip_sha, sizeof(skip_sha), ", \"skip_sha256\": \"%s\"", p->skip_sha256);
        if (p->policy[0]) snprintf(policy, sizeof(policy), "\"policy\": \"%s\", ", p->policy);
        json_append(&jb, "%s\n    \"%s\": {%s\"prerelease\": %s, \"unverified\": %s, "
                         "\"repo\": \"%s\", \"asset\": \"%s\", \"skip\": \"%s\"%s}",
                    i ? "," : "", slot, policy, p->prerelease ? "true" : "false",
                    p->unverified ? "true" : "false", repo, asset, skip, skip_sha);
    }
    json_append(&jb, "\n  }\n}\n");
    int rc = jb.error || ensure_dir_recursive(BASE_DATA_DIR) ? -1 : write_file_text(UPDATES_CONFIG_PATH, buf, jb.pos);
    free(buf);
    return rc;
}

static void load_settings(Settings *s) {
    pthread_mutex_lock(&settings_mutex);
    load_settings_unlocked(s);
    pthread_mutex_unlock(&settings_mutex);
}

static Prefs prefs_for(const Settings *s, const char *slot) {
    Prefs p;
    for (size_t i = 0; i < s->count; i++) if (!strcmp(s->prefs[i].slot, slot)) return s->prefs[i];
    default_prefs(&p, slot);
    return p;
}

int updater_skip_version(const char *slot_key, const char *version, const char *sha256) {
    if (!slot_key_valid(slot_key) || !version || strlen(version) >= 64) return -1;
    pthread_mutex_lock(&settings_mutex);
    Settings s;
    load_settings_unlocked(&s);
    Prefs *p = add_prefs(&s, slot_key);
    int rc = -1;
    if (p) {
        snprintf(p->skip, sizeof(p->skip), "%s", version);
        /* Neo 0.7 rejects the whole file over a comma. As a dot it compares equal. */
        for (char *c = p->skip; *c; c++) if ((unsigned char)*c < 32 || *c == 127 || *c == ',') *c = '.';
        snprintf(p->skip_sha256, sizeof(p->skip_sha256), "%s", sha256 && repository_checksum_valid(sha256) ? sha256 : "");
        rc = save_settings_unlocked(&s);
    }
    free_settings(&s);
    pthread_mutex_unlock(&settings_mutex);
    return rc;
}

/* Sources spell one version differently ("v1.7", "1.7"), or name one file differently. */
static int is_skipped(const Prefs *p, const char *version, const char *sha256) {
    return p->skip[0] && (!slot_version_compare(version, p->skip) || (sha256[0] && !strcasecmp(sha256, p->skip_sha256)));
}

int updater_move_settings(const char *old_slot, const char *new_slot) {
    if (!slot_key_valid(old_slot) || !slot_key_valid(new_slot)) return -1;
    pthread_mutex_lock(&settings_mutex);
    Settings s;
    load_settings_unlocked(&s);
    Prefs *old = find_prefs(&s, old_slot), *stale = find_prefs(&s, new_slot);
    int rc = 0;
    if ((old || stale) && old != stale) {
        if (old) snprintf(old->slot, sizeof(old->slot), "%s", new_slot);
        if (stale) *stale = s.prefs[--s.count];
        rc = save_settings_unlocked(&s);
    }
    free_settings(&s);
    pthread_mutex_unlock(&settings_mutex);
    return rc;
}

int updater_pinned_slots(const char *repo, UpdaterPin **out, size_t *count) {
    UpstreamSpec want = {0};
    *out = NULL; *count = 0;
    if (upstream_parse_repo(repo, &want)) return -1;
    Settings s;
    load_settings(&s);
    UpdaterPin *pins = calloc(s.count ? s.count : 1, sizeof(*pins));
    for (size_t i = 0; pins && i < s.count; i++) {
        const Prefs *p = &s.prefs[i];
        UpstreamSpec spec = {0};
        if (!p->repo[0] || upstream_parse_repo(p->repo, &spec) || spec.kind != want.kind || strcasecmp(spec.base, want.base) ||
            strcasecmp(spec.owner, want.owner) || strcasecmp(spec.repo, want.repo)) continue;
        snprintf(pins[*count].slot, sizeof(pins->slot), "%s", p->slot);
        snprintf(pins[(*count)++].asset, sizeof(pins->asset), "%s", p->asset);
    }
    free_settings(&s);
    *out = pins;
    return pins ? 0 : -1;
}

/* ── Pass state ───────────────────────────────────────────── */

typedef struct {
    char version[64], url[1024], sha256[65], filename[256], source[12];
    char published[32];   /* date shown with the version; the catalog's own text for catalog builds */
    char released[32];    /* publish time, only when it decides which build is newer */
    char installed[64];   /* version this offer was compared with */
    char repo[256];       /* the slot's repository pin when the offer was made */
    char member[256];     /* wanted file inside an archive, empty for the only payload */
    int archive;          /* url is a .zip */
    int switching;        /* replaces a build that came from another source */
    int foreign;          /* pinned to a repository the catalog entry doesn't describe */
    int guessed;          /* no file of the pinned repository has the name this payload is known by */
    FirmwareRange fw;
} Candidate;

typedef struct {
    char slot[128], name[128], installed[64], latest[64], source[12];
    char upstream[256], pattern[256], state[16], message[256];
    FirmwareRange fw;  /* of the installed build */
    char entry[512]; /* autoload entry resolved to this slot when the pass began */
    int autoload, done, has_candidate;
    Candidate candidate;
} Item;

static pthread_mutex_t state_mutex = PTHREAD_MUTEX_INITIALIZER;
static pthread_cond_t state_cond = PTHREAD_COND_INITIALIZER;
static pthread_mutex_t lifecycle_mutex = PTHREAD_MUTEX_INITIALIZER;
static pthread_t worker_thread;
static int worker_owned, running, cancel_requested, boot_gate, waiters;
static long long gate_deadline;
static long last_run;
static char network_state[16] = "unknown";
static Item *items;
static size_t item_count;

static long long now_ms(void) {
    struct timespec t; clock_gettime(CLOCK_MONOTONIC, &t);
    return (long long)t.tv_sec * 1000 + t.tv_nsec / 1000000;
}
static int is_cancelled(void) {
    pthread_mutex_lock(&state_mutex);
    int c = cancel_requested;
    pthread_mutex_unlock(&state_mutex);
    return c;
}
static Item *find_item_locked(const char *slot) {
    for (size_t i = 0; i < item_count; i++) if (!strcmp(items[i].slot, slot)) return &items[i];
    return NULL;
}
static void set_item(const char *slot, const char *state, const char *fmt, ...) __attribute__((format(printf, 3, 4)));
static void set_item(const char *slot, const char *state, const char *fmt, ...) {
    pthread_mutex_lock(&state_mutex);
    Item *item = find_item_locked(slot);
    if (item) {
        if (state) snprintf(item->state, sizeof(item->state), "%s", state);
        if (fmt) {
            va_list args; va_start(args, fmt);
            vsnprintf(item->message, sizeof(item->message), fmt, args);
            va_end(args);
        }
    }
    pthread_mutex_unlock(&state_mutex);
}
static void finish_item(const char *slot) {
    pthread_mutex_lock(&state_mutex);
    Item *item = find_item_locked(slot);
    if (item) item->done = 1;
    pthread_cond_broadcast(&state_cond);
    pthread_mutex_unlock(&state_mutex);
}

static void installed_item(const char *slot, const Candidate *c, const char *message) {
    set_item(slot, "updated", "%s", message);
    pthread_mutex_lock(&state_mutex);
    Item *item = find_item_locked(slot);
    if (item) {
        item->has_candidate = 0;
        item->fw = c->fw;
        snprintf(item->installed, sizeof(item->installed), "%s", c->version);
    }
    pthread_mutex_unlock(&state_mutex);
}

/* An offer made under other source settings must not be installable any more. */
static void drop_offer(const char *slot) {
    pthread_mutex_lock(&state_mutex);
    Item *item = find_item_locked(slot);
    if (item && item->done) {
        item->has_candidate = 0;
        snprintf(item->state, sizeof(item->state), "idle");
        snprintf(item->message, sizeof(item->message), "Update source changed; it is used from the next check on");
    }
    pthread_mutex_unlock(&state_mutex);
}

static int same_tracking(const Prefs *a, const Prefs *b) {
    return !strcmp(a->repo, b->repo) && !strcmp(a->asset, b->asset) && a->prerelease == b->prerelease && a->unverified == b->unverified;
}

int updater_settings_json(const char *json) {
    if (!json || !json[0]) return CONFIG_INVALID;
    pthread_mutex_lock(&settings_mutex);
    Settings old, s;
    load_settings_unlocked(&old);
    load_settings_unlocked(&s);
    int rc = apply_settings_json(&s, json, strlen(json), NULL) ? CONFIG_INVALID : save_settings_unlocked(&s);
    pthread_mutex_unlock(&settings_mutex);
    for (int pass = 0; !rc && pass < 2; pass++) {
        const Settings *from = pass ? &old : &s, *to = pass ? &s : &old;
        for (size_t i = 0; i < from->count; i++) {
            Prefs other = prefs_for(to, from->prefs[i].slot);
            if (same_tracking(&from->prefs[i], &other)) continue;
            drop_offer(from->prefs[i].slot);
            UpstreamSpec spec = {0};
            if (!pass && strcmp(from->prefs[i].repo, other.repo) && from->prefs[i].repo[0] && !upstream_parse_repo(from->prefs[i].repo, &spec))
                upstream_expire(&spec, UPSTREAM_CACHE_DIR);
        }
    }
    free_settings(&old); free_settings(&s);
    return rc;
}

/* ── Autoload entries → slots ─────────────────────────────── */

static int entry_slot_key(const char *entry, const SlotMeta *slots, size_t count, char *out, size_t size) {
    out[0] = 0;
    if (!entry || !entry[0] || entry[0] == '!' || entry[0] == '#') return -1;
    if (!strncmp(entry, "repo/", 5) || !strncmp(entry, "local/", 6)) {
        if (!slot_key_valid(entry)) return -1;
        snprintf(out, size, "%s", entry);
        return 0;
    }
    for (size_t i = 0; i < count; i++) {
        if ((entry[0] == '/' && !strcmp(slots[i].payload_path, entry)) ||
            (entry[0] != '/' && !strcmp(slots[i].filename, entry))) {
            snprintf(out, size, "%s", slots[i].slot_key);
            return 0;
        }
    }
    return -1;
}

typedef struct { char (*keys)[512]; size_t count; } EntryList;

static void read_autoload_entries(EntryList *list) {
    list->keys = NULL; list->count = 0;
    char *text = NULL; size_t size = 0;
    if (read_file_text(AUTOLOAD_CONFIG_PATH, &text, &size) || size > 4095) { free(text); return; }
    size_t lines = 1;
    for (size_t i = 0; i < size; i++) lines += text[i] == '\n';
    list->keys = calloc(lines, sizeof(*list->keys));
    if (!list->keys) { free(text); return; }
    char *save = NULL;
    for (char *line = strtok_r(text, "\r\n", &save); line; line = strtok_r(NULL, "\r\n", &save)) {
        while (isspace((unsigned char)*line)) line++;
        char *end = line + strlen(line);
        while (end > line && isspace((unsigned char)end[-1])) *--end = 0;
        if (*line && *line != '!' && strlen(line) < 512) strcpy(list->keys[list->count++], line);
    }
    free(text);
}

/* ── Verification and installation ────────────────────────── */

/* PS5 payloads are x86-64 little-endian ELF64 files; .bin payloads may be raw
 * images, but are never accepted as an HTML or JSON error document. */
int payload_file_sane(const char *path, const char *filename) {
    unsigned char header[64] = {0};
    FILE *f = fopen(path, "rb");
    if (!f) return 0;
    size_t n = fread(header, 1, sizeof(header), f);
    fclose(f);
    if (!n) return 0;
    const char *ext = strrchr(filename, '.');
    int elf_name = ext && !strcasecmp(ext, ".elf");
    if (n >= 20 && !memcmp(header, "\177ELF", 4))
        return header[4] == 2 && header[5] == 1 && (header[18] | header[19] << 8) == 62;
    if (elf_name) return 0;
    return header[0] != '<' && header[0] != '{' && header[0] != '[';
}

static void safe_component(const char *in, char *out, size_t size) {
    size_t pos = 0;
    for (; *in && pos + 1 < size; in++) {
        unsigned char c = (unsigned char)*in;
        out[pos++] = (isalnum(c) || c == '-' || c == '.') ? (char)c : '_';
    }
    out[pos] = 0;
    while (pos && (out[pos - 1] == '.' || out[pos - 1] == '_')) out[--pos] = 0;
}

static int filename_valid(const char *name) {
    const char *ext = strrchr(name, '.');
    return name[0] && name[0] != '.' && !strchr(name, '/') && !strstr(name, "..") && strlen(name) < 200 &&
           ext && (!strcasecmp(ext, ".elf") || !strcasecmp(ext, ".bin")) && !is_pldmgr_name(name);
}

/* Mirror-style "<name>_<version><ext>" keeps installed files recognisable. */
static void upstream_filename(const char *base, const UpstreamRelease *release, char *out, size_t size) {
    char name[96], version[64];
    int archive = upstream_archive_name(release->asset_name); /* the real extension follows after extraction */
    const char *ext = archive ? ".elf" : strrchr(release->asset_name, '.');
    safe_component(base, name, sizeof(name));
    safe_component(release->tag, version, sizeof(version));
    snprintf(out, size, "%s_%s%s", name[0] ? name : "payload", version, ext ? ext : ".elf");
    if (!filename_valid(out) && !archive) snprintf(out, size, "%s", release->asset_name);
}

static int temporary_file(char *path, size_t size) {
    snprintf(path, size, "%s/.download-XXXXXX", PAYLOADS_STORAGE_DIR);
    int fd = mkstemp(path);
    if (fd < 0) { path[0] = 0; return -1; }
    if (close(fd)) { remove(path); path[0] = 0; return -1; }
    return 0;
}

/* Replace the verified archive at part by the payload inside it. */
static int unpack_candidate(const Candidate *c, char *part, size_t part_size, char *filename, size_t filename_size,
                            char *message, size_t message_size) {
    char unpacked[640], name[256] = "", error[128] = "";
    if (temporary_file(unpacked, sizeof(unpacked))) { snprintf(message, message_size, "Storage unavailable"); return -1; }
    int rc = unzip_payload(part, c->member, unpacked, PLDMGR_PAYLOAD_DOWNLOAD_LIMIT, name, sizeof(name), error, sizeof(error));
    /* The catalog's file name may carry a version; an only payload is no guess. */
    if (rc && c->member[0]) rc = unzip_payload(part, "", unpacked, PLDMGR_PAYLOAD_DOWNLOAD_LIMIT, name, sizeof(name), error, sizeof(error));
    if (rc) {
        remove(unpacked);
        snprintf(message, message_size, "Archive not usable: %s", error[0] ? error : "no payload inside");
        return -1;
    }
    remove(part);
    snprintf(part, part_size, "%s", unpacked);
    const char *ext = strrchr(name, '.');
    char *dot = strrchr(filename, '.');
    if (ext && !strcasecmp(ext, ".bin") && dot) snprintf(dot, filename_size - (size_t)(dot - filename), ".bin");
    return 0;
}

static Prefs load_prefs(const char *slot) {
    Settings settings;
    load_settings(&settings);
    Prefs p = prefs_for(&settings, slot);
    free_settings(&settings);
    return p;
}

/* Whether the slot still holds the build described by before. */
static int slot_unchanged(const SlotMeta *before) {
    char dir[640];
    SlotMeta *now = malloc(sizeof(*now));
    snprintf(dir, sizeof(dir), "%s/%s", PAYLOADS_STORAGE_DIR, before->slot_key);
    int same = now && !slot_read_meta(dir, now) && !strcmp(now->filename, before->filename) &&
               !strcmp(now->version, before->version) && !strcmp(now->installed_at, before->installed_at);
    free(now);
    return same;
}

typedef struct { int ok; char message[256]; } InstallResult;

static InstallResult install_candidate(const SlotMeta *current, const Candidate *c, const RepoPayload *catalog) {
    InstallResult result = {0};
    char filename[256];
    snprintf(filename, sizeof(filename), "%s", c->filename);
    if (!filename_valid(filename)) { snprintf(result.message, sizeof(result.message), "Invalid payload file name"); return result; }
    char part[640];
    if (ensure_dir_recursive(PAYLOADS_STORAGE_DIR)) { snprintf(result.message, sizeof(result.message), "Storage unavailable"); return result; }
    if (temporary_file(part, sizeof(part))) { snprintf(result.message, sizeof(result.message), "Storage unavailable"); return result; }
    char hash[65] = "";
    SlotMeta *meta = NULL;
    if (download_to_file(c->url, part)) { snprintf(result.message, sizeof(result.message), "Download failed"); goto done; }
    if (compute_sha256_file(part, hash) || (c->sha256[0] && strcasecmp(hash, c->sha256))) {
        snprintf(result.message, sizeof(result.message), "Checksum mismatch; download discarded"); goto done;
    }
    if (c->archive && unpack_candidate(c, part, sizeof(part), filename, sizeof(filename), result.message, sizeof(result.message))) goto done;
    if (c->archive && compute_sha256_file(part, hash)) { snprintf(result.message, sizeof(result.message), "Storage unavailable"); goto done; }
    if (!payload_file_sane(part, filename)) {
        snprintf(result.message, sizeof(result.message), "Downloaded file is not a PS5 payload"); goto done;
    }
    meta = malloc(sizeof(*meta));
    if (!meta) { snprintf(result.message, sizeof(result.message), "Out of memory"); goto done; }
    *meta = *current;
    snprintf(meta->filename, sizeof(meta->filename), "%s", filename);
    snprintf(meta->version, sizeof(meta->version), "%s", c->version);
    snprintf(meta->checksum, sizeof(meta->checksum), "%s", hash);
    snprintf(meta->url, sizeof(meta->url), "%s", c->url);
    if (c->published[0]) snprintf(meta->last_update, sizeof(meta->last_update), "%s", c->published);
    if (catalog && !c->foreign && !strcmp(c->source, "catalog")) {
        snprintf(meta->name, sizeof(meta->name), "%s", catalog->name);
        snprintf(meta->last_update, sizeof(meta->last_update), "%s", catalog->last_update);
        snprintf(meta->source, sizeof(meta->source), "%s", catalog->source);
        snprintf(meta->source_direct, sizeof(meta->source_direct), "%s", catalog->source_direct);
        snprintf(meta->category, sizeof(meta->category), "%s", catalog->category);
        snprintf(meta->description, sizeof(meta->description), "%s", catalog->description);
        snprintf(meta->author, sizeof(meta->author), "%s", catalog->author);
        snprintf(meta->details_url, sizeof(meta->details_url), "%s", catalog->details_url);
    } else if (!strcmp(c->source, "upstream")) {
        snprintf(meta->source_direct, sizeof(meta->source_direct), "%s", c->url);
        UpstreamSpec pin = {0};
        if (c->repo[0] && !upstream_parse_repo(c->repo, &pin)) upstream_releases_url(&pin, meta->source, sizeof(meta->source));
        /* The catalog's text (supported firmware, author) is about another build. */
        if (c->foreign) meta->description[0] = meta->author[0] = meta->details_url[0] = 0;
    }
    if (!strcmp(meta->kind, SLOT_KIND_LOCAL)) {
        snprintf(meta->origin, sizeof(meta->origin), "upstream");
        snprintf(meta->origin_detail, sizeof(meta->origin_detail), "%s", c->url);
    }
    time_t now = time(NULL); struct tm tmv;
    localtime_r(&now, &tmv);
    strftime(meta->installed_at, sizeof(meta->installed_at), "%Y-%m-%dT%H:%M:%S%z", &tmv);
    char key[128];
    int replaced = 0;
    if (slot_install_lock()) { snprintf(result.message, sizeof(result.message), "Storage unavailable"); goto done; }
    /* The user may have pinned, unpinned or replaced the payload during the download. */
    const char *refused = strcmp(load_prefs(current->slot_key).repo, c->repo) ? "Update source changed meanwhile"
                        : !slot_unchanged(current) ? "The payload was changed meanwhile"
                        : slot_commit_update(current->slot_key, part, meta, &replaced, key, sizeof(key)) ? "Could not store the update" : NULL;
    /* A re-release of the running bytes has nothing new to prove. */
    if (!refused && replaced) boot_guard_updated(current->slot_key, c->version);
    else if (!refused) boot_guard_renamed(current->slot_key, current->version, c->version);
    slot_install_unlock();
    if (refused) { snprintf(result.message, sizeof(result.message), "%s", refused); goto done; }
    result.ok = 1;
    snprintf(result.message, sizeof(result.message), "Updated %s → %s (%s)",
             current->version[0] ? current->version : "unknown", c->version,
             !strcmp(c->source, "upstream") ? "upstream release" : "catalog");
done:
    free(meta);
    remove(part);
    return result;
}

/* ── Per-payload decision ─────────────────────────────────── */

typedef struct {
    int found;
    Candidate best, alternate;
    int has_alternate, adopted;
    char note[256];
    char upstream[256], pattern[256];
    char released[32];  /* publish time of the installed build, when it counts */
    FirmwareRange fw;   /* of the installed build */
} Decision;

static int entry_repo(const RepoPayload *entry, UpstreamSpec *spec) {
    return entry->source_direct[0] && !upstream_parse_repo(entry->source_direct, spec) ? 0
         : entry->source[0] && !upstream_parse_repo(entry->source, spec) ? 0 : -1;
}
static int entry_in_repo(const RepoPayload *entry, const UpstreamSpec *repo) {
    UpstreamSpec a = {0}, b = {0};
    return (entry->source_direct[0] && !upstream_parse_repo(entry->source_direct, &a) && upstream_same_repo(&a, repo)) ||
           (entry->source[0] && !upstream_parse_repo(entry->source, &b) && upstream_same_repo(&b, repo));
}

/* Whether the installed file came from this repository, as recorded when it was
 * installed. The original asset's link is decisive: "url" may be a mirror, and
 * "source" what a catalog said about an earlier build in the same slot. */
static int slot_from_repo(const SlotMeta *meta, const UpstreamSpec *repo) {
    if (upstream_url_in_repo(repo, meta->source_direct)) return 1;
    if (strstr(meta->source_direct, "/releases/download/")) return 0;
    return upstream_url_in_repo(repo, meta->url) || upstream_url_in_repo(repo, meta->origin_detail) ||
           upstream_url_in_repo(repo, meta->source);
}

/* The release's own notes, then the catalog's numbers, then its description.
 * Notes that only mention added support say nothing about other firmwares, so
 * they don't outrank a catalog that does. */
static FirmwareRange declared_firmware(FirmwareRange notes, const RepoPayload *entry, int console) {
    if ((notes.min || notes.max) && (!notes.partial || firmware_match(notes, console) != FIRMWARE_UNKNOWN)) return notes;
    FirmwareRange range = {0};
    if (entry && (entry->fw_min > 0 || entry->fw_max > 0)) {
        range.min = entry->fw_min; range.max = entry->fw_max;
        return range;
    }
    if (entry && firmware_parse_text(entry->description, &range)) return range;
    return notes;
}

/* What is known about the exact build a catalog entry offers. */
static FirmwareRange entry_firmware(const RepoPayload *entry, UpstreamRelease *scratch) {
    UpstreamSpec spec = {0};
    FirmwareRange notes = {0};
    if (scratch && entry->version[0] && !entry_repo(entry, &spec) &&
        !upstream_lookup(&spec, UPSTREAM_CACHE_DIR, entry->version, NULL, NULL, scratch)) notes = scratch->fw;
    return declared_firmware(notes, entry, firmware_console());
}

static const char *match_name(FirmwareMatch match) {
    return match == FIRMWARE_COMPATIBLE ? "ok" : match == FIRMWARE_INCOMPATIBLE ? "incompatible" : "unknown";
}

static const char *range_text(FirmwareRange r, char *out, size_t size) {
    char low[12], high[12];
    firmware_format(r.min, low, sizeof(low)); firmware_format(r.max, high, sizeof(high));
    if (r.min && r.max) snprintf(out, size, "%s-%s", low, high);
    else if (r.max) snprintf(out, size, "up to %s", high);
    else snprintf(out, size, "%s and later", low);
    return out;
}

static void incompatible_text(const char *version, FirmwareRange range, char *out, size_t size) {
    char supported[32], console[12];
    snprintf(out, size, "%s supports firmware %s; this console runs %s", version[0] ? version : "This version",
             range_text(range, supported, sizeof(supported)), firmware_format(firmware_console(), console, sizeof(console)));
}

static const char *repo_label(const char *repo, char *out, size_t size) {
    UpstreamSpec spec = {0};
    if (upstream_parse_repo(repo, &spec)) snprintf(out, size, "another repository");
    else snprintf(out, size, "%s/%s", spec.owner, spec.repo);
    return out;
}

/* The offered file's name when it is only a guess, else NULL. */
static const char *guessed_file(const Candidate *c) {
    const char *slash = c->guessed ? strrchr(c->url, '/') : NULL;
    return slash ? slash + 1 : c->guessed ? c->url : NULL;
}

/* Why a build must not be installed without the user: the state to show, with
 * its message, or NULL when the policy lets it through. */
static const char *hold_reason(const char *version, FirmwareRange fw, int switching, const char *guessed_file, const char *installed,
                               const Prefs *p, int sensitive, char *why, size_t size) {
    int console = firmware_console();
    FirmwareMatch match = firmware_match(fw, console);
    const char *policy = effective_policy(p, sensitive);
    if (match == FIRMWARE_INCOMPATIBLE) { incompatible_text(version, fw, why, size); return "incompatible"; }
    if (switching) {
        char label[204];
        snprintf(why, size, "%s from %s is available; the installed version came from another source", version,
                 repo_label(p->repo, label, sizeof(label)));
        return "switch";
    }
    if (guessed_file) {
        snprintf(why, size, "%s has no file with this payload's name; approve to install %s", version, guessed_file);
        return "approval";
    }
    if (!strcmp(policy, "notify")) { snprintf(why, size, "%s available", version); return "available"; }
    if (sensitive && match == FIRMWARE_UNKNOWN && (strcmp(p->policy, "auto") || !p->repo[0])) {
        char running[12];
        if (console) snprintf(why, size, "%s doesn't say whether it supports firmware %s; approve to install", version,
                              firmware_format(console, running, sizeof(running)));
        else snprintf(why, size, "This console's firmware is unknown; approve to install %s", version);
        return "approval";
    }
    long from = upstream_major_version(installed), to = upstream_major_version(version);
    if (!strcmp(policy, "safe") && from >= 0 && to >= 0 && from != to) {
        snprintf(why, size, "Major version change to %s; approve to install", version);
        return "approval";
    }
    return NULL;
}

/* With publish times known for both builds those decide, else the version. */
static int compare_builds(const char *version, const char *released, const char *other, const char *other_released) {
    int order = released[0] && other_released[0] ? upstream_time_compare(released, other_released) : 0;
    return order ? order : slot_version_compare(version, other);
}

static int newer_than_installed(const Candidate *c, const SlotMeta *meta, const char *released) {
    if (meta->version[0]) return strcmp(c->version, meta->version) && compare_builds(c->version, c->released, meta->version, released) > 0;
    /* Unversioned (uploaded) payloads: replace only when the bytes differ. */
    char hash[65];
    if (!c->sha256[0] || compute_sha256_file(meta->payload_path, hash)) return 1;
    return strcasecmp(hash, c->sha256) != 0;
}

typedef struct { char pattern[256], require[128]; } AssetRule;
#define ANY_ASSET "*" /* a guess: tried last, and only installed with approval */

/* How to recognise this payload among a release's assets, best guess first. */
static size_t asset_rules(const SlotMeta *meta, const Prefs *p, const RepoPayload *catalog, int from_repo, AssetRule rules[4]) {
    size_t n = 0;
    memset(rules, 0, 4 * sizeof(*rules));
    if (p->asset[0]) { snprintf(rules[0].pattern, sizeof(rules[0].pattern), "%s", p->asset); return 1; }
    const char *installed = meta->source_direct[0] ? meta->source_direct : meta->origin_detail;
    if (p->repo[0] && from_repo && (!upstream_derive_pattern(installed, meta->version, rules[n].pattern, sizeof(rules[n].pattern)) ||
        !upstream_derive_archive_pattern(installed, meta->version, rules[n].pattern, sizeof(rules[n].pattern)))) n++;
    if (catalog && !(catalog->extract_file[0] ? upstream_derive_archive_pattern : upstream_derive_pattern)
            (catalog->source_direct, catalog->version, rules[n].pattern, sizeof(rules[n].pattern))) {
        snprintf(rules[n].require, sizeof(rules[n].require), "%s", catalog->asset_pattern);
        n++;
    }
    if (p->repo[0]) strcpy(rules[n++].pattern, ANY_ASSET);
    /* An archive the catalog can't be matched with (e.g. .7z): catalog only. */
    else if (!n && !(catalog && catalog->extract_file[0]) &&
             !upstream_derive_pattern(meta->source_direct, meta->version, rules[n].pattern, sizeof(rules[n].pattern))) n++;
    return n;
}

/* Newest acceptable release. A pinned repository names its files as it likes:
 * whichever rule finds the most recently published release wins. When none finds
 * any, its newest payload may be this one renamed, or an entirely different one. */
static int find_release(UpstreamSpec *spec, int pinned, const AssetRule *rules, size_t count, int prerelease, long max_age,
                        UpstreamRelease *best, char *pattern, size_t pattern_size, char *error, size_t error_size) {
    UpstreamRelease *other = malloc(sizeof(*other));
    int result = UPSTREAM_NO_RELEASE;
    if (!other) { snprintf(error, error_size, "Out of memory"); return UPSTREAM_ERROR; }
    for (size_t i = 0; i < count; i++) {
        if (result == UPSTREAM_OK && !strcmp(rules[i].pattern, ANY_ASSET)) break;
        memcpy(spec->pattern, rules[i].pattern, sizeof(spec->pattern));
        memcpy(spec->require, rules[i].require, sizeof(spec->require));
        /* One request per pass: further rules look at the same answer. */
        int rc = upstream_check(spec, prerelease, i ? LONG_MAX : max_age, UPSTREAM_CACHE_DIR, other, NULL, error, error_size);
        if (rc < 0) { if (result != UPSTREAM_OK) result = rc; break; }
        if (rc != UPSTREAM_OK || (result == UPSTREAM_OK && upstream_time_compare(other->published, best->published) <= 0)) continue;
        *best = *other;
        snprintf(pattern, pattern_size, "%s", rules[i].pattern);
        result = UPSTREAM_OK;
        if (!pinned) break;
    }
    if (result == UPSTREAM_NO_RELEASE) {
        int only_prereleases = !prerelease && count && upstream_check(spec, 1, LONG_MAX, UPSTREAM_CACHE_DIR, other, NULL, NULL, 0) == UPSTREAM_OK;
        snprintf(error, error_size, "%s", only_prereleases ? "Only prereleases are available; allow them to follow this repository"
                                                           : "No matching upstream release asset");
    }
    free(other);
    return result;
}

/* A pinned build that byte for byte is one of the repository's own releases is
 * that release, however it got here. */
static void recognise_installed(SlotMeta *meta, const UpstreamSpec *spec, UpstreamRelease *found, Decision *d, int *from_repo) {
    char hash[65] = "", page[640];
    if (compute_sha256_file(meta->payload_path, hash)) hash[0] = 0;
    if (upstream_lookup(spec, UPSTREAM_CACHE_DIR, NULL, hash, meta->source_direct[0] ? meta->source_direct : meta->origin_detail, found)) return;
    *from_repo = 1;
    if (strcasecmp(hash, found->sha256) || (!strcmp(meta->version, found->tag) && !strcmp(meta->url, found->asset_url))) return;
    snprintf(meta->version, sizeof(meta->version), "%s", found->tag);
    snprintf(meta->checksum, sizeof(meta->checksum), "%s", hash);
    snprintf(meta->url, sizeof(meta->url), "%s", found->asset_url);
    snprintf(meta->source_direct, sizeof(meta->source_direct), "%s", found->asset_url);
    if (!upstream_releases_url(spec, page, sizeof(page))) snprintf(meta->source, sizeof(meta->source), "%s", page);
    if (found->published[0]) snprintf(meta->last_update, sizeof(meta->last_update), "%.10s", found->published);
    if (!strcmp(meta->kind, SLOT_KIND_LOCAL)) {
        snprintf(meta->origin, sizeof(meta->origin), "upstream");
        snprintf(meta->origin_detail, sizeof(meta->origin_detail), "%s", found->asset_url);
    }
    d->adopted = 1;
}

/* meta is updated when the installed build turns out to be a known release. */
static void decide(SlotMeta *meta, const Prefs *p, const RepoPayload *catalog, long max_age, Decision *d, UpstreamRelease *release) {
    memset(d, 0, sizeof(*d));
    UpstreamSpec spec = {0}, own = {0};
    int pinned = p->repo[0] != 0, console = firmware_console();
    /* A pin names the only source there is. Without one the catalog's upstream
     * and the catalog itself compete. */
    int have_repo = pinned ? !upstream_parse_repo(p->repo, &spec)
                  : (catalog && !entry_repo(catalog, &spec)) ||
                    (meta->source_direct[0] && !upstream_parse_repo(meta->source_direct, &spec)) ||
                    (meta->source[0] && !upstream_parse_repo(meta->source, &spec));
    int catalog_own = catalog && have_repo && entry_in_repo(catalog, &spec);
    int from_repo = have_repo && (!pinned || slot_from_repo(meta, &spec));
    /* Someone already running a prerelease of this source follows newer ones. */
    int prerelease = p->prerelease || ((from_repo || !pinned) && upstream_version_is_prerelease(meta->version));
    AssetRule rules[4];
    size_t rule_count = have_repo ? asset_rules(meta, p, catalog, from_repo, rules) : 0;
    if (have_repo) snprintf(d->upstream, sizeof(d->upstream), "%s/%s", spec.owner, spec.repo);
    if (rule_count) snprintf(d->pattern, sizeof(d->pattern), "%s", rules[0].pattern);
    spec.by_date = pinned || prerelease;

    Candidate *up = &d->best, *cat = &d->alternate;
    int have_up = 0, have_cat = 0;
    if (rule_count) {
        char error[224] = "";
        int rc = find_release(&spec, pinned, rules, rule_count, prerelease, max_age, release, d->pattern, sizeof(d->pattern), error, sizeof(error));
        if (rc != UPSTREAM_OK) snprintf(d->note, sizeof(d->note), "%s%s", error[0] ? error : "Upstream unavailable",
                                        rc == UPSTREAM_NO_RELEASE ? "" : "; keeping the installed version");
        else if (!release->sha256[0] && !p->unverified) snprintf(d->note, sizeof(d->note), "Upstream %s publishes no checksum", release->tag);
        else if (is_skipped(p, release->tag, release->sha256)) snprintf(d->note, sizeof(d->note), "%s is skipped", release->tag);
        else {
            have_up = 1;
            snprintf(up->version, sizeof(up->version), "%s", release->tag);
            snprintf(up->url, sizeof(up->url), "%s", release->asset_url);
            snprintf(up->sha256, sizeof(up->sha256), "%s", release->sha256);
            snprintf(up->published, sizeof(up->published), "%.10s", release->published);
            if (spec.by_date) snprintf(up->released, sizeof(up->released), "%s", release->published);
            snprintf(up->source, sizeof(up->source), "upstream");
            upstream_filename(catalog ? catalog->name : meta->name[0] ? meta->name : meta->slot_key + (meta->slot_key[0] == 'r' ? 5 : 6),
                              release, up->filename, sizeof(up->filename));
            up->archive = upstream_archive_name(release->asset_name);
            up->foreign = pinned && !catalog_own;
            up->guessed = !p->asset[0] && !strcmp(d->pattern, ANY_ASSET);
            if (up->archive && catalog) {
                const char *leaf = strrchr(catalog->extract_file, '/');
                snprintf(up->member, sizeof(up->member), "%s", leaf ? leaf + 1 : catalog->extract_file);
            }
            up->fw = declared_firmware(release->fw, catalog_own ? catalog : NULL, console);
        }
    } else if (catalog && catalog->extract_file[0]) {
        snprintf(d->note, sizeof(d->note), "Upstream ships an archive; using catalog");
    }
    if (pinned && have_repo && !from_repo) recognise_installed(meta, &spec, release, d, &from_repo);
    if (!pinned && catalog && catalog->version[0] && repository_entry_valid(catalog) &&
        (catalog->checksum[0] || p->unverified) && !is_skipped(p, catalog->version, catalog->checksum)) {
        have_cat = 1;
        snprintf(cat->version, sizeof(cat->version), "%s", catalog->version);
        snprintf(cat->url, sizeof(cat->url), "%s", catalog->url);
        snprintf(cat->sha256, sizeof(cat->sha256), "%s", catalog->checksum);
        snprintf(cat->filename, sizeof(cat->filename), "%s", catalog->filename);
        snprintf(cat->published, sizeof(cat->published), "%.31s", catalog->last_update);
        snprintf(cat->source, sizeof(cat->source), "catalog");
        cat->fw = entry_firmware(catalog, release);
        if (spec.by_date && !upstream_lookup(&spec, UPSTREAM_CACHE_DIR, catalog->version, NULL, NULL, release))
            snprintf(cat->released, sizeof(cat->released), "%s", release->published);
    }

    /* What is installed: its release when known, else what the catalog says. */
    int known = 0;
    if (have_repo && from_repo && meta->version[0] &&
        !upstream_lookup(&spec, UPSTREAM_CACHE_DIR, meta->version, NULL, NULL, release)) {
        known = 1;
        if (spec.by_date) snprintf(d->released, sizeof(d->released), "%s", release->published);
    }
    if (from_repo) d->fw = declared_firmware(known ? release->fw : (FirmwareRange){0}, catalog_own ? catalog : NULL, console);
    else if (catalog && !entry_repo(catalog, &own) && slot_from_repo(meta, &own)) d->fw = entry_firmware(catalog, release);

    if (have_up && have_cat) {
        /* At the same version a bare, checked file beats unpacking an archive. */
        int cmp = compare_builds(up->version, up->released, cat->version, cat->released);
        if (cmp < 0 || (cmp == 0 && (!up->sha256[0] || up->archive))) {
            Candidate swap = *up; *up = *cat; *cat = swap;
        }
        d->has_alternate = 1;
    } else if (have_cat) d->best = *cat;
    d->found = have_up || have_cat;
    Candidate *both[] = { &d->best, &d->alternate };
    for (int i = 0; i < 2; i++) {
        snprintf(both[i]->installed, sizeof(both[i]->installed), "%s", meta->version);
        snprintf(both[i]->repo, sizeof(both[i]->repo), "%s", p->repo);
        both[i]->switching = pinned && !from_repo;
    }
}

/* Record a recognised release, unless the slot was replaced in the meantime. */
static void save_recognised(const char *dir, const SlotMeta *before, const SlotMeta *meta) {
    if (slot_install_lock()) return;
    int saved = slot_unchanged(before) && !slot_write_meta(dir, meta);
    if (saved) boot_guard_renamed(meta->slot_key, before->version, meta->version);
    slot_install_unlock();
    pldmgr_log(saved ? "[Updater] %s: installed file is release %s\n" : "[Updater] %s: could not record %s\n", meta->slot_key, meta->version);
}

/* The catalog entry this payload is updated from, 0 or -1. A source the user
 * removed is no longer used, whatever is still cached of it. */
static int slot_catalog_entry(const SlotMeta *meta, RepoPayload *out) {
    char url[1024], name[256];
    return strcmp(meta->kind, SLOT_KIND_REPO) || sources_find_configured(meta->source_url, url, sizeof(url), name, sizeof(name)) ||
           sources_cached_entry(url, meta->id, out) ? -1 : 0;
}

static void process_slot(const char *slot_key, long max_age) {
    char dir[640], why[256];
    snprintf(dir, sizeof(dir), "%s/%s", PAYLOADS_STORAGE_DIR, slot_key);
    SlotMeta *meta = malloc(sizeof(*meta)), *before = malloc(sizeof(*before));
    RepoPayload *catalog = malloc(sizeof(*catalog));
    Decision *d = malloc(sizeof(*d));
    UpstreamRelease *release = malloc(sizeof(*release));
    if (!meta || !before || !catalog || !d || !release) { set_item(slot_key, "failed", "Out of memory"); goto done; }
    if (slot_read_meta(dir, meta) || !meta->payload_path[0]) { set_item(slot_key, "failed", "Payload not found"); goto done; }
    /* After the metadata: a restore changes both, and its skip must be seen. */
    Prefs prefs = load_prefs(slot_key);
    int sensitive = slot_sensitive(&prefs, meta);
    if (!strcmp(prefs.policy, "off")) { set_item(slot_key, "disabled", "Automatic updates are off"); goto done; }
    set_item(slot_key, "checking", "%s", "");
    int have_catalog = !slot_catalog_entry(meta, catalog);
    *before = *meta;
    decide(meta, &prefs, have_catalog ? catalog : NULL, max_age, d, release);
    if (d->adopted) save_recognised(dir, before, meta);
    int offered = d->found && (d->best.switching || newer_than_installed(&d->best, meta, d->released));
    pthread_mutex_lock(&state_mutex);
    Item *item = find_item_locked(slot_key);
    if (item) {
        snprintf(item->installed, sizeof(item->installed), "%s", meta->version);
        snprintf(item->upstream, sizeof(item->upstream), "%s", d->upstream);
        snprintf(item->pattern, sizeof(item->pattern), "%s", d->pattern);
        item->fw = d->fw;
        item->has_candidate = offered;
        if (d->found) {
            item->candidate = d->best;
            snprintf(item->latest, sizeof(item->latest), "%s", d->best.version);
            snprintf(item->source, sizeof(item->source), "%s", d->best.source);
        }
    }
    pthread_mutex_unlock(&state_mutex);
    if (!d->found && !d->upstream[0] && !have_catalog) {
        set_item(slot_key, "untracked", "No update source; set an upstream repository to track it");
        goto done;
    }
    if (!offered) { set_item(slot_key, "current", "%s", d->note); goto done; }
    const char *held = hold_reason(d->best.version, d->best.fw, d->best.switching, guessed_file(&d->best), meta->version, &prefs, sensitive, why, sizeof(why));
    if (held) { set_item(slot_key, held, "%s", why); goto done; }
    set_item(slot_key, "downloading", "Installing %s", d->best.version);
    InstallResult result = install_candidate(meta, &d->best, have_catalog ? catalog : NULL);
    if (!result.ok && d->has_alternate && newer_than_installed(&d->alternate, meta, d->released) &&
        !hold_reason(d->alternate.version, d->alternate.fw, 0, guessed_file(&d->alternate), meta->version, &prefs, sensitive, why, sizeof(why))) {
        pldmgr_log("[Updater] %s: %s; trying %s %s\n", slot_key, result.message, d->alternate.source, d->alternate.version);
        result = install_candidate(meta, &d->alternate, have_catalog ? catalog : NULL);
        if (result.ok) d->best = d->alternate;
    }
    if (result.ok) {
        pldmgr_log("[Updater] %s: %s\n", slot_key, result.message);
        installed_item(slot_key, &d->best, result.message);
    } else {
        pldmgr_log("[Updater] %s: %s; keeping %s\n", slot_key, result.message, meta->version[0] ? meta->version : "installed version");
        set_item(slot_key, "failed", "%s; keeping installed version", result.message);
    }
done:
    finish_item(slot_key);
    free(meta); free(before); free(catalog); free(d); free(release);
}

/* ── Gate for the other install paths ─────────────────────── */

/* Holds no lock while deciding: settings are read under their own mutex and
 * everything else comes from files, so any thread may ask, the worker included. */
UpdateGate update_policy_gate(const SlotMeta *installed, const RepoPayload *entry,
                              int unattended, char *reason, size_t reason_size) {
    char unused[2], why[256];
    if (!reason || !reason_size) { reason = unused; reason_size = sizeof(unused); }
    reason[0] = 0;
    if (!entry) return UPDATE_GATE_ALLOW;
    Prefs p;
    if (installed) p = load_prefs(installed->slot_key); else default_prefs(&p, "");
    UpstreamSpec pin = {0};
    if (p.repo[0]) {
        /* An unreadable pin still means "not the catalog". */
        if (upstream_parse_repo(p.repo, &pin) || !entry_in_repo(entry, &pin)) {
            char label[204];
            snprintf(reason, reason_size, "This payload follows %s; clear its update repository to use the catalog version",
                     repo_label(p.repo, label, sizeof(label)));
            return UPDATE_GATE_PINNED;
        }
        /* The catalog's copy goes by version number, a pin by publish date. */
        if (unattended) {
            snprintf(reason, reason_size, "This payload follows its own repository; only Payload Manager updates it");
            return UPDATE_GATE_PINNED;
        }
    }
    if (unattended && !strcmp(p.policy, "off")) {
        snprintf(reason, reason_size, "Updates are turned off for this payload");
        return UPDATE_GATE_OFF;
    }
    if (unattended && entry->version[0] && is_skipped(&p, entry->version, entry->checksum)) {
        snprintf(reason, reason_size, "%s is skipped for this payload", entry->version);
        return UPDATE_GATE_OFF;
    }
    UpstreamRelease *scratch = malloc(sizeof(*scratch));
    FirmwareRange fw = entry_firmware(entry, scratch);
    free(scratch);
    if (firmware_match(fw, firmware_console()) == FIRMWARE_INCOMPATIBLE) {
        incompatible_text(entry->version, fw, reason, reason_size);
        return UPDATE_GATE_INCOMPATIBLE;
    }
    if (!unattended || !installed) return UPDATE_GATE_ALLOW;
    int sensitive = slot_sensitive(&p, installed) || firmware_sensitive(entry->id, entry->name, entry->filename);
    const char *held = hold_reason(entry->version[0] ? entry->version : "The new version", fw, 0, NULL, installed->version, &p, sensitive, why, sizeof(why));
    if (!held) return UPDATE_GATE_ALLOW;
    if (!strcmp(held, "available")) snprintf(reason, reason_size, "Updates of this payload wait for your approval in Payload Manager");
    else snprintf(reason, reason_size, "%s", why);
    return UPDATE_GATE_HELD;
}

/* ── Worker ───────────────────────────────────────────────── */

static int wait_for_network(void) {
    long long end = now_ms() + PLDMGR_NETWORK_WAIT_MS;
    char ip[64];
    while (pldmgr_get_local_ip(ip, sizeof(ip))) {
        if (now_ms() >= end || is_cancelled()) return -1;
        usleep(250000);
    }
    return 0;
}

/* An address says nothing about DNS: with the console's DNS pointed at a
 * payload from the autoload list (nanodns), every lookup fails until autoload
 * launched it. One bounded lookup and connect decides whether this pass is
 * worth holding the sequence for. The lookup runs in its own thread because
 * getaddrinfo cannot be interrupted; an abandoned one frees the probe itself. */
typedef struct {
    pthread_mutex_t mutex;
    pthread_cond_t cond;
    long long deadline;
    int users, finished, reachable;
} Probe;

static int probe_host(const char *url, long long deadline) {
    const char *host = strstr(url, "://");
    char name[256], port[8];
    if (!host) return 0;
    host += 3;
    size_t n = strcspn(host, ":/");
    if (!n || n >= sizeof(name)) return 0;
    memcpy(name, host, n); name[n] = 0;
    if (host[n] == ':') snprintf(port, sizeof(port), "%.*s", (int)strspn(host + n + 1, "0123456789"), host + n + 1);
    else snprintf(port, sizeof(port), "%s", strncasecmp(url, "https", 5) ? "80" : "443");
    struct addrinfo hints = { .ai_family = AF_INET, .ai_socktype = SOCK_STREAM }, *found = NULL;
    if (getaddrinfo(name, port, &hints, &found) || !found) return 0;
    int connected = 0;
    int fd = socket(found->ai_family, found->ai_socktype, found->ai_protocol);
    long long left = deadline - now_ms();
    if (fd >= 0 && left > 0 && !fcntl(fd, F_SETFL, fcntl(fd, F_GETFL, 0) | O_NONBLOCK)) {
        connected = !connect(fd, found->ai_addr, found->ai_addrlen);
        struct pollfd ready = { .fd = fd, .events = POLLOUT };
        int error = 0; socklen_t size = sizeof(error);
        if (!connected && errno == EINPROGRESS && poll(&ready, 1, (int)left) == 1)
            connected = !getsockopt(fd, SOL_SOCKET, SO_ERROR, &error, &size) && !error;
    }
    if (fd >= 0) close(fd);
    freeaddrinfo(found);
    return connected;
}

static void probe_release(Probe *probe) { /* mutex held */
    int last = --probe->users == 0;
    pthread_mutex_unlock(&probe->mutex);
    if (!last) return;
    pthread_cond_destroy(&probe->cond);
    pthread_mutex_destroy(&probe->mutex);
    free(probe);
}

static void *probe_worker(void *argument) {
    Probe *probe = argument;
    /* Either host will do: one site being down is not a dead connection. */
    int reachable = probe_host(REPOSITORY_SOURCE_URL, probe->deadline) ||
                    (now_ms() < probe->deadline && probe_host(PLDMGR_GITHUB_API, probe->deadline));
    pthread_mutex_lock(&probe->mutex);
    probe->finished = 1; probe->reachable = reachable;
    pthread_cond_signal(&probe->cond);
    probe_release(probe);
    return NULL;
}

static int internet_reachable(int timeout_ms) {
    Probe *probe = calloc(1, sizeof(*probe));
    if (!probe) return 0;
    pthread_mutex_init(&probe->mutex, NULL);
    pthread_cond_init(&probe->cond, NULL);
    probe->deadline = now_ms() + timeout_ms;
    probe->users = 2;
    long long deadline = probe->deadline;
    pthread_t thread;
    pthread_attr_t attr;
    pthread_attr_init(&attr);
    pthread_attr_setstacksize(&attr, 512 * 1024);
    pthread_attr_setdetachstate(&attr, PTHREAD_CREATE_DETACHED);
    int rc = pthread_create(&thread, &attr, probe_worker, probe);
    pthread_attr_destroy(&attr);
    pthread_mutex_lock(&probe->mutex);
    if (rc) probe->users--;
    while (!rc && !probe->finished && now_ms() < deadline && !is_cancelled()) {
        struct timespec wake;
        clock_gettime(CLOCK_REALTIME, &wake);
        wake.tv_nsec += 50000000;
        if (wake.tv_nsec >= 1000000000) { wake.tv_sec++; wake.tv_nsec -= 1000000000; }
        pthread_cond_timedwait(&probe->cond, &probe->mutex, &wake);
    }
    int reachable = probe->finished && probe->reachable;
    probe_release(probe);
    return reachable;
}

/* A pass that found no working connection is repeated once autoload is over
 * (by then a DNS payload may be up), then a few times with growing pauses.
 * Whatever such a pass installs is used at the next launch. */
static const int retry_delays[] = { 5, 30, 120, 600 };
static int retry_armed, retry_count; /* state_mutex */
static long long retry_at;           /* 0: starts counting when autoload is over */

static void retry_after_pass(int offline, int manual) {
    pthread_mutex_lock(&state_mutex);
    if (!offline) retry_armed = retry_count = 0;
    else if (!manual) { retry_armed = retry_count < (int)(sizeof(retry_delays) / sizeof(retry_delays[0])); retry_at = 0; }
    pthread_mutex_unlock(&state_mutex);
}

static int start_pass(int boot, int manual);
void updater_tick(int autoload_active) {
    long long now = now_ms();
    pthread_mutex_lock(&state_mutex);
    int due = 0;
    if (retry_armed && !running && !autoload_active && !cancel_requested) {
        if (!retry_at) retry_at = now + (long long)retry_delays[retry_count] * PLDMGR_RETRY_UNIT_MS;
        due = now >= retry_at;
        if (due) { retry_armed = 0; retry_count++; }
    }
    pthread_mutex_unlock(&state_mutex);
    if (!due) return;
    pldmgr_log("[Updater] Checking for updates again.\n");
    if (start_pass(0, 0) < 0) retry_after_pass(1, 0);
}

static void build_items(int boot) {
    SlotMeta *slots = NULL; size_t count = 0;
    EntryList entries;
    if (slot_list_all(&slots, &count)) { slots = NULL; count = 0; }
    read_autoload_entries(&entries);
    Item *list = calloc(count ? count : 1, sizeof(Item));
    size_t n = 0;
    if (list) {
        /* Autoload order first: the sequence launches them in this order. */
        for (size_t e = 0; e < entries.count && n < MAX_ITEMS; e++) {
            char key[128];
            if (entry_slot_key(entries.keys[e], slots, count, key, sizeof(key))) continue;
            int seen = 0;
            for (size_t i = 0; i < n; i++) if (!strcmp(list[i].slot, key)) seen = 1;
            int exists = 0;
            for (size_t i = 0; i < count; i++) if (!strcmp(slots[i].slot_key, key)) exists = 1;
            if (seen || !exists) continue;
            snprintf(list[n].slot, sizeof(list[n].slot), "%s", key);
            snprintf(list[n].entry, sizeof(list[n].entry), "%s", entries.keys[e]);
            list[n].autoload = 1;
            strcpy(list[n].state, "pending");
            n++;
        }
        for (size_t i = 0; i < count && n < MAX_ITEMS; i++) {
            int seen = 0;
            for (size_t k = 0; k < n; k++) if (!strcmp(list[k].slot, slots[i].slot_key)) seen = 1;
            if (seen) continue;
            snprintf(list[n].slot, sizeof(list[n].slot), "%s", slots[i].slot_key);
            strcpy(list[n].state, "pending");
            n++;
        }
        for (size_t k = 0; k < n; k++)
            for (size_t i = 0; i < count; i++)
                if (!strcmp(list[k].slot, slots[i].slot_key))
                    snprintf(list[k].name, sizeof(list[k].name), "%s", slots[i].name[0] ? slots[i].name : slots[i].filename);
    }
    (void)boot;
    pthread_mutex_lock(&state_mutex);
    free(items);
    items = list; item_count = list ? n : 0;
    pthread_cond_broadcast(&state_cond);
    pthread_mutex_unlock(&state_mutex);
    free(entries.keys);
    slot_free_all(slots);
}

/* -1 when a catalog could not be refreshed and the connection turned out dead. */
static int refresh_catalogs(int probe_ms) {
    SlotMeta *slots = NULL; size_t count = 0;
    int dead = repository_ensure_fresh(0) && !internet_reachable(probe_ms);
    if (dead || slot_list_all(&slots, &count)) return dead ? -1 : 0;
    for (size_t i = 0; i < count && !dead && !is_cancelled(); i++) {
        char url[1024], name[256];
        if (strcmp(slots[i].kind, SLOT_KIND_REPO) || sources_find_configured(slots[i].source_url, url, sizeof(url), name, sizeof(name)) ||
            is_pldmgr_official_source(url)) continue;
        int seen = 0;
        for (size_t k = 0; k < i; k++) if (!strcmp(slots[k].source_url, slots[i].source_url)) seen = 1;
        if (!seen) dead = sources_ensure_fresh(url, 0) && !internet_reachable(probe_ms);
    }
    slot_free_all(slots);
    return dead ? -1 : 0;
}

static void mark_remaining(const char *state, const char *message) {
    pthread_mutex_lock(&state_mutex);
    for (size_t i = 0; i < item_count; i++) {
        if (items[i].done) continue;
        snprintf(items[i].state, sizeof(items[i].state), "%s", state);
        snprintf(items[i].message, sizeof(items[i].message), "%s", message);
        items[i].done = 1;
    }
    pthread_cond_broadcast(&state_cond);
    pthread_mutex_unlock(&state_mutex);
}

static void set_network(const char *state) {
    pthread_mutex_lock(&state_mutex);
    snprintf(network_state, sizeof(network_state), "%s", state);
    pthread_mutex_unlock(&state_mutex);
}

typedef struct { int boot, manual; } PassOptions;

static void *worker(void *argument) {
    PassOptions options = *(PassOptions *)argument;
    free(argument);
    Settings settings;
    load_settings(&settings);
    int enabled = settings.enabled || options.manual;
    int self_update = settings.self_update;
    int probe_ms = options.boot ? PLDMGR_PROBE_MS : PLDMGR_PATIENT_PROBE_MS, offline = 0;
    free_settings(&settings);
    if (!enabled) {
        mark_remaining("disabled", "Automatic updates are disabled");
        pthread_mutex_lock(&state_mutex); boot_gate = 0; pthread_cond_broadcast(&state_cond); pthread_mutex_unlock(&state_mutex);
    }
    /* Offline releases the autoload gate at once: every item is marked done. */
    const char *reason = wait_for_network() ? "No network" :
                         !internet_reachable(probe_ms) || refresh_catalogs(probe_ms) ? "No internet or DNS" : NULL;
    if (reason && !is_cancelled()) {
        offline = 1;
        set_network("offline");
        pldmgr_log("[Updater] %s; launching installed payloads.\n", reason);
        char message[96];
        snprintf(message, sizeof(message), "%s; installed version used", reason);
        mark_remaining("offline", message);
        goto finished;
    }
    set_network("online");
    if (!enabled) goto finished;
    for (size_t i = 0;; i++) {
        char slot[128]; int autoload;
        pthread_mutex_lock(&state_mutex);
        int more = i < item_count && !cancel_requested;
        if (more) { snprintf(slot, sizeof(slot), "%s", items[i].slot); autoload = items[i].autoload; }
        pthread_mutex_unlock(&state_mutex);
        if (!more) break;
        process_slot(slot, options.manual ? 0 : autoload ? BOOT_RECHECK_SECONDS : BACKGROUND_RECHECK_SECONDS);
    }
    mark_remaining("skipped", "Update check cancelled");
    if (self_update && !is_cancelled()) channel_check_update(options.manual ? 0 : BOOT_RECHECK_SECONDS);
finished:
    retry_after_pass(offline, options.manual);
    pthread_mutex_lock(&state_mutex);
    running = 0; boot_gate = 0; last_run = (long)time(NULL);
    pthread_cond_broadcast(&state_cond);
    pthread_mutex_unlock(&state_mutex);
    pldmgr_log("[Updater] Update pass finished.\n");
    return NULL;
}

static int start_pass(int boot, int manual) {
    pthread_mutex_lock(&lifecycle_mutex);
    pthread_mutex_lock(&state_mutex);
    int busy = running;
    pthread_mutex_unlock(&state_mutex);
    if (busy) { pthread_mutex_unlock(&lifecycle_mutex); return 1; }
    if (worker_owned) { pthread_join(worker_thread, NULL); worker_owned = 0; }
    PassOptions *options = malloc(sizeof(*options));
    if (!options) { pthread_mutex_unlock(&lifecycle_mutex); return -1; }
    options->boot = boot; options->manual = manual;
    Settings settings;
    load_settings(&settings);
    /* Items exist before autoload can ask for one: an unknown entry never waits. */
    build_items(boot);
    pthread_mutex_lock(&state_mutex);
    running = 1; cancel_requested = 0;
    boot_gate = boot && settings.enabled && settings.budget > 0;
    gate_deadline = now_ms() + (long long)settings.budget * 1000;
    pthread_mutex_unlock(&state_mutex);
    free_settings(&settings);
    pthread_attr_t attr;
    pthread_attr_init(&attr);
    pthread_attr_setstacksize(&attr, 512 * 1024);
    int rc = pthread_create(&worker_thread, &attr, worker, options);
    pthread_attr_destroy(&attr);
    if (rc) {
        free(options);
        pthread_mutex_lock(&state_mutex); running = 0; boot_gate = 0; pthread_cond_broadcast(&state_cond); pthread_mutex_unlock(&state_mutex);
        pldmgr_log("[Updater] Could not start update worker: %s\n", strerror(rc));
    } else worker_owned = 1;
    pthread_mutex_unlock(&lifecycle_mutex);
    return rc ? -1 : 0;
}

int updater_start(int boot) { return start_pass(boot, 0); }

void updater_cancel(void) {
    pthread_mutex_lock(&state_mutex);
    cancel_requested = 1; boot_gate = 0;
    pthread_cond_broadcast(&state_cond);
    pthread_mutex_unlock(&state_mutex);
}

void updater_stop(void) {
    pthread_mutex_lock(&lifecycle_mutex);
    pthread_mutex_lock(&state_mutex);
    cancel_requested = 1; boot_gate = 0;
    pthread_cond_broadcast(&state_cond);
    pthread_mutex_unlock(&state_mutex);
    if (worker_owned) { pthread_join(worker_thread, NULL); worker_owned = 0; }
    pthread_mutex_unlock(&lifecycle_mutex);
}

int updater_wait_entry(const char *entry, char *slot_key, size_t size, UpdaterCancelled cancelled, void *context) {
    if (!slot_key || size < 128) return 0;
    slot_key[0] = 0;
    if (!entry || entry[0] == '!') return 0;
    /* An update may already have renamed the file a bare entry refers to. */
    pthread_mutex_lock(&state_mutex);
    for (size_t i = 0; i < item_count && !slot_key[0]; i++)
        if (items[i].autoload && !strcmp(items[i].entry, entry)) snprintf(slot_key, size, "%s", items[i].slot);
    pthread_mutex_unlock(&state_mutex);
    SlotMeta *slots = NULL; size_t count = 0;
    if (!slot_key[0] && !slot_list_all(&slots, &count)) {
        entry_slot_key(entry, slots, count, slot_key, size);
        slot_free_all(slots);
    }
    if (!slot_key[0]) return 0;
    int result = 0, announced = 0;
    pthread_mutex_lock(&state_mutex);
    waiters++;
    for (;;) {
        Item *item = find_item_locked(slot_key);
        if (!boot_gate || !item || item->done) break;
        if (now_ms() >= gate_deadline) { result = 1; break; }
        if (!announced) { pldmgr_log("[Autoload] Waiting for update check: %s\n", slot_key); announced = 1; }
        pthread_mutex_unlock(&state_mutex);
        int stop = cancelled && cancelled(context);
        pthread_mutex_lock(&state_mutex);
        if (stop) { result = -1; break; }
        struct timespec wake;
        clock_gettime(CLOCK_REALTIME, &wake);
        wake.tv_nsec += 100000000;
        if (wake.tv_nsec >= 1000000000) { wake.tv_sec++; wake.tv_nsec -= 1000000000; }
        pthread_cond_timedwait(&state_cond, &state_mutex, &wake);
    }
    waiters--;
    pthread_mutex_unlock(&state_mutex);
    if (result == 1) pldmgr_log("[Autoload] Update budget expired; launching installed %s\n", slot_key);
    return result;
}

int updater_boot_waiting(void) {
    pthread_mutex_lock(&state_mutex);
    int w = waiters > 0;
    pthread_mutex_unlock(&state_mutex);
    return w;
}

/* ── API ──────────────────────────────────────────────────── */

size_t updater_status_json(char *buf, size_t size) {
    if (!buf || !size) return 0;
    buf[0] = 0;
    SlotMeta *slots = NULL; size_t count = 0;
    if (slot_list_all(&slots, &count)) return 0;
    Settings settings;
    load_settings(&settings);
    EntryList entries;
    read_autoload_entries(&entries);
    JsonListBuilder jb = { buf, size, 0, 1, 0 };
    ChannelStatus channel;
    channel_status(&channel);
    char repo_e[6 * 128], pending_e[6 * 64], latest_e[6 * 64], cstate_e[6 * 16], cmsg_e[6 * 160];
    json_escape_checked(&jb, channel.repo, repo_e, sizeof(repo_e));
    json_escape_checked(&jb, channel.pending, pending_e, sizeof(pending_e));
    json_escape_checked(&jb, channel.latest, latest_e, sizeof(latest_e));
    json_escape_checked(&jb, channel.state, cstate_e, sizeof(cstate_e));
    json_escape_checked(&jb, channel.message, cmsg_e, sizeof(cmsg_e));
    int console = firmware_console();
    char console_text[12];
    firmware_format(console, console_text, sizeof(console_text));
    pthread_mutex_lock(&state_mutex);
    json_append(&jb, "{\"enabled\":%s,\"budget\":%d,\"self_update\":%s,\"running\":%s,\"last_run\":%ld,\"network\":\"%s\",\"firmware\":\"%s\","
                     "\"channel\":{\"repo\":\"%s\",\"official\":%s,\"running\":\"%s\",\"pending\":\"%s\",\"latest\":\"%s\",\"state\":\"%s\",\"message\":\"%s\"},"
                     "\"items\":[",
                settings.enabled ? "true" : "false", settings.budget, settings.self_update ? "true" : "false",
                running ? "true" : "false", last_run, network_state, console_text,
                repo_e, channel.official ? "true" : "false", MENU_VERSION, pending_e, latest_e, cstate_e, cmsg_e);
    for (size_t i = 0; i < count; i++) {
        const SlotMeta *s = &slots[i];
        Item *item = find_item_locked(s->slot_key);
        Prefs p = prefs_for(&settings, s->slot_key);
        int autoload = 0, sensitive = slot_sensitive(&p, s);
        /* A range that only names added firmwares isn't a limit to show. */
        FirmwareRange fw = item ? item->has_candidate ? item->candidate.fw : item->fw : (FirmwareRange){0};
        FirmwareMatch match = firmware_match(fw, console);
        if (fw.partial && match == FIRMWARE_UNKNOWN) memset(&fw, 0, sizeof(fw));
        char key[128];
        for (size_t e = 0; e < entries.count && !autoload; e++)
            autoload = !entry_slot_key(entries.keys[e], slots, count, key, sizeof(key)) && !strcmp(key, s->slot_key);
        SlotMeta previous;
        int has_previous = !slot_previous_version(s->slot_key, &previous);
        char slot_e[6 * 128], name_e[6 * 256], inst_e[6 * 64], latest[6 * 64], src_e[6 * 16], up_e[6 * 256];
        char pat_e[6 * 256], state_e[6 * 16], msg_e[6 * 256], repo2_e[6 * 256], asset_e[6 * 128], skip_e[6 * 64], prev_e[6 * 64];
        json_escape_checked(&jb, s->slot_key, slot_e, sizeof(slot_e));
        json_escape_checked(&jb, s->name[0] ? s->name : s->filename, name_e, sizeof(name_e));
        json_escape_checked(&jb, s->version, inst_e, sizeof(inst_e));
        json_escape_checked(&jb, item && item->has_candidate ? item->latest : "", latest, sizeof(latest));
        json_escape_checked(&jb, item && item->has_candidate ? item->source : "", src_e, sizeof(src_e));
        json_escape_checked(&jb, item ? item->upstream : "", up_e, sizeof(up_e));
        json_escape_checked(&jb, item ? item->pattern : "", pat_e, sizeof(pat_e));
        json_escape_checked(&jb, item ? item->state : "idle", state_e, sizeof(state_e));
        json_escape_checked(&jb, item ? item->message : "", msg_e, sizeof(msg_e));
        json_escape_checked(&jb, p.repo, repo2_e, sizeof(repo2_e));
        json_escape_checked(&jb, p.asset, asset_e, sizeof(asset_e));
        json_escape_checked(&jb, p.skip, skip_e, sizeof(skip_e));
        json_escape_checked(&jb, has_previous ? previous.version : "", prev_e, sizeof(prev_e));
        json_append(&jb, "%s{\"slot\":\"%s\",\"name\":\"%s\",\"kind\":\"%s\",\"installed\":\"%s\",\"latest\":\"%s\",\"source\":\"%s\","
                         "\"upstream\":\"%s\",\"pattern\":\"%s\",\"state\":\"%s\",\"message\":\"%s\",\"autoload\":%s,"
                         "\"policy\":\"%s\",\"prerelease\":%s,\"unverified\":%s,\"repo\":\"%s\",\"asset\":\"%s\",\"skip\":\"%s\","
                         "\"has_previous\":%s,\"previous\":\"%s\",\"sensitive\":%s,\"policy_default\":\"%s\",\"policy_explicit\":%s,"
                         "\"pinned\":%s,\"fw_min\":%d,\"fw_max\":%d,\"fw\":\"%s\"}",
                    i ? "," : "", slot_e, name_e, !strcmp(s->kind, SLOT_KIND_REPO) ? "repo" : "local", inst_e, latest, src_e,
                    up_e, pat_e, state_e, msg_e, autoload ? "true" : "false",
                    effective_policy(&p, sensitive), p.prerelease ? "true" : "false", p.unverified ? "true" : "false", repo2_e, asset_e, skip_e,
                    has_previous ? "true" : "false", prev_e, sensitive ? "true" : "false", default_policy(sensitive),
                    p.policy[0] ? "true" : "false", p.repo[0] ? "true" : "false", fw.min, fw.max, match_name(match));
    }
    pthread_mutex_unlock(&state_mutex);
    json_append(&jb, "]}\n");
    free(entries.keys);
    free_settings(&settings);
    slot_free_all(slots);
    return jb.error ? 0 : jb.pos;
}

int updater_pin_slot(const char *slot_key, const char *repo, const char *asset, bool prerelease, bool new_slot) {
    UpstreamSpec spec = {0};
    if (!slot_key_valid(slot_key) || !repo || strlen(repo) >= sizeof(((Prefs *)0)->repo) || upstream_parse_repo(repo, &spec) ||
        !asset || strlen(asset) >= sizeof(((Prefs *)0)->asset) || strchr(asset, '/') || !text_valid(asset)) return -1;
    pthread_mutex_lock(&settings_mutex);
    Settings s;
    load_settings_unlocked(&s);
    Prefs *p = add_prefs(&s, slot_key);
    int rc = -1;
    if (p) {
        if (new_slot) default_prefs(p, slot_key);
        snprintf(p->repo, sizeof(p->repo), "%s", repo);
        snprintf(p->asset, sizeof(p->asset), "%s", asset);
        p->prerelease = prerelease; p->skip[0] = p->skip_sha256[0] = 0;
        rc = save_settings_unlocked(&s);
    }
    free_settings(&s);
    pthread_mutex_unlock(&settings_mutex);
    /* What the last pass found is about the build and source from before. */
    pthread_mutex_lock(&state_mutex);
    Item *item = rc ? NULL : find_item_locked(slot_key);
    if (item) {
        item->has_candidate = 0;
        snprintf(item->state, sizeof(item->state), "current");
        item->message[0] = 0;
    }
    pthread_mutex_unlock(&state_mutex);
    return rc;
}

int updater_check_now(void) { return start_pass(0, 1); }

static int respond(char *out, size_t size, int ok, const char *message) {
    char escaped[6 * 256];
    pldmgr_json_escape(message ? message : "", escaped, sizeof(escaped));
    json_format(out, size, "{\"ok\":%s,\"message\":\"%s\"}", ok ? "true" : "false", escaped);
    return ok ? 0 : -1;
}

int updater_apply(const char *slot_key, int force, char *out, size_t size) {
    if (!slot_key_valid(slot_key)) return respond(out, size, 0, "Invalid payload");
    Candidate candidate;
    pthread_mutex_lock(&state_mutex);
    Item *item = find_item_locked(slot_key);
    int have = item && item->has_candidate;
    if (have) candidate = item->candidate;
    pthread_mutex_unlock(&state_mutex);
    if (!have) return respond(out, size, 0, "No update available; check for updates first");
    if (strcmp(load_prefs(slot_key).repo, candidate.repo))
        return respond(out, size, 0, "The update source changed; check for updates again");
    if (!force && firmware_match(candidate.fw, firmware_console()) == FIRMWARE_INCOMPATIBLE) {
        char why[256], escaped[6 * 256];
        incompatible_text(candidate.version, candidate.fw, why, sizeof(why));
        pldmgr_json_escape(why, escaped, sizeof(escaped));
        json_format(out, size, "{\"ok\":false,\"message\":\"%s\",\"incompatible\":true}", escaped);
        return -1;
    }
    char dir[640];
    snprintf(dir, sizeof(dir), "%s/%s", PAYLOADS_STORAGE_DIR, slot_key);
    SlotMeta *meta = malloc(sizeof(*meta));
    RepoPayload *catalog = malloc(sizeof(*catalog));
    int rc = -1;
    if (!meta || !catalog || slot_read_meta(dir, meta) || !meta->payload_path[0]) {
        respond(out, size, 0, "Payload not found");
        goto done;
    }
    /* The offer was judged against the build installed at that time. */
    if (strcmp(meta->version, candidate.installed)) {
        respond(out, size, 0, !strcmp(meta->version, candidate.version) ? "Already up to date"
                                                                       : "The installed version changed; check for updates again");
        goto done;
    }
    int have_catalog = !slot_catalog_entry(meta, catalog);
    InstallResult result = install_candidate(meta, &candidate, have_catalog ? catalog : NULL);
    if (result.ok) {
        installed_item(slot_key, &candidate, result.message);
        pldmgr_log("[Updater] %s: %s (approved)\n", slot_key, result.message);
    } else set_item(slot_key, "failed", "%s", result.message);
    rc = respond(out, size, result.ok, result.message);
done:
    free(meta); free(catalog);
    return rc;
}

int updater_rollback(const char *slot_key, char *out, size_t size) {
    if (!slot_key_valid(slot_key)) return respond(out, size, 0, "Invalid payload");
    char dir[640];
    snprintf(dir, sizeof(dir), "%s/%s", PAYLOADS_STORAGE_DIR, slot_key);
    SlotMeta *current = malloc(sizeof(*current)), *restored = malloc(sizeof(*restored));
    int rc = -1;
    if (!current || !restored || slot_install_lock()) { respond(out, size, 0, "Storage unavailable"); goto done; }
    const char *failure = slot_read_meta(dir, current) ? "Payload not found"
                        : slot_restore_previous(slot_key, restored) ? "No previous version to restore" : NULL;
    if (!failure && current->version[0]) updater_skip_version(slot_key, current->version, current->checksum);
    slot_install_unlock();
    if (failure) { respond(out, size, 0, failure); goto done; }
    char message[256];
    snprintf(message, sizeof(message), "Restored %s; %s will not be installed automatically",
             restored->version[0] ? restored->version : "previous version", current->version[0] ? current->version : "the replaced file");
    set_item(slot_key, "current", "%s", message);
    pthread_mutex_lock(&state_mutex);
    Item *item = find_item_locked(slot_key);
    if (item) { /* judged for the build that was just replaced */
        item->has_candidate = 0;
        memset(&item->fw, 0, sizeof(item->fw));
        snprintf(item->installed, sizeof(item->installed), "%s", restored->version);
    }
    pthread_mutex_unlock(&state_mutex);
    pldmgr_log("[Updater] %s: %s\n", slot_key, message);
    rc = respond(out, size, 1, message);
done:
    free(current); free(restored);
    return rc;
}
