#include <ctype.h>
#include <pthread.h>
#include <errno.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <strings.h>
#include <time.h>
#include <unistd.h>

#include "upstream.h"
#include "repository.h"
#include "json_helpers.h"
#include "sha256.h"
#include "slot.h"
#include "pldmgr.h"

#define RELEASES_LIMIT ((size_t)4 * 1024 * 1024)
#define INSPECT_CACHE_SECONDS 60L

static int name_part_valid(const char *s, size_t n) {
    if (!n || n >= 100 || (n == 1 && s[0] == '.') || (n == 2 && !strncmp(s, "..", 2))) return 0;
    for (size_t i = 0; i < n; i++)
        if (!isalnum((unsigned char)s[i]) && s[i] != '-' && s[i] != '_' && s[i] != '.') return 0;
    return 1;
}

/* Copy owner and repository from "owner/repo[/...]". */
static int take_owner_repo(const char *path, UpstreamSpec *spec) {
    while (*path == '/') path++;
    const char *slash = strchr(path, '/');
    if (!slash) return -1;
    const char *repo = slash + 1, *end = repo + strcspn(repo, "/?#");
    size_t owner_len = (size_t)(slash - path), repo_len = (size_t)(end - repo);
    if (repo_len > 4 && !strncasecmp(end - 4, ".git", 4)) repo_len -= 4;
    if (!name_part_valid(path, owner_len) || !name_part_valid(repo, repo_len)) return -1;
    memcpy(spec->owner, path, owner_len); spec->owner[owner_len] = 0;
    memcpy(spec->repo, repo, repo_len); spec->repo[repo_len] = 0;
    return 0;
}

int upstream_parse_repo(const char *text, UpstreamSpec *spec) {
    if (!text || !spec) return -1;
    UpstreamSpec parsed = {0};
    while (isspace((unsigned char)*text)) text++;
    char buffer[1024];
    size_t n = strlen(text);
    while (n && isspace((unsigned char)text[n - 1])) n--;
    if (!n || n >= sizeof(buffer)) return -1;
    memcpy(buffer, text, n); buffer[n] = 0;
    const char *rest = buffer;
    int https = !strncasecmp(rest, "https://", 8), http = !strncasecmp(rest, "http://", 7);
    if (https || http) {
        const char *host = rest + (https ? 8 : 7);
        size_t host_len = strcspn(host, "/?#");
        if (!host_len || host_len >= 200 || memchr(host, '@', host_len)) return -1;
        for (size_t i = 0; i < host_len; i++)
            if (!isalnum((unsigned char)host[i]) && !strchr(".-:[]", host[i])) return -1;
        if ((host_len == 10 && !strncasecmp(host, "github.com", 10)) ||
            (host_len == 14 && !strncasecmp(host, "www.github.com", 14))) {
            if (!https) return -1;
            parsed.kind = UPSTREAM_GITHUB;
        } else {
            parsed.kind = UPSTREAM_GITEA;
            snprintf(parsed.base, sizeof(parsed.base), "%.*s%.*s",
                     https ? 8 : 7, rest, (int)host_len, host);
        }
        rest = host + host_len;
    } else {
        if (!strncasecmp(rest, "github.com/", 11)) rest += 11;
        parsed.kind = UPSTREAM_GITHUB;
        /* A bare reference must be exactly owner/repo. */
        const char *slash = strchr(rest, '/');
        if (!slash || strchr(slash + 1, '/')) return -1;
    }
    if (take_owner_repo(rest, &parsed)) return -1;
    memcpy(parsed.pattern, spec->pattern, sizeof(parsed.pattern));
    memcpy(parsed.require, spec->require, sizeof(parsed.require));
    *spec = parsed;
    return 0;
}

static int payload_extension(const char *name) {
    const char *dot = strrchr(name, '.');
    return dot && (!strcasecmp(dot, ".elf") || !strcasecmp(dot, ".bin"));
}

int upstream_archive_name(const char *name) {
    const char *dot = strrchr(name, '.');
    return dot && !strcasecmp(dot, ".zip");
}

static const char *last_case_occurrence(const char *haystack, const char *needle) {
    size_t n = strlen(needle), h = strlen(haystack);
    if (!n || n > h) return NULL;
    for (size_t i = h - n + 1; i-- > 0;)
        if (!strncasecmp(haystack + i, needle, n)) return haystack + i;
    return NULL;
}

static int derive_pattern(const char *asset, const char *version, int archive, char *out, size_t size) {
    if (!asset || !out || !size) return -1;
    out[0] = 0;
    const char *slash = strrchr(asset, '/');
    const char *name = slash ? slash + 1 : asset;
    size_t length = strcspn(name, "?#");
    char file[256];
    if (!length || length >= sizeof(file)) return -1;
    memcpy(file, name, length); file[length] = 0;
    if (strchr(file, '*') || strchr(file, '%') ||
        !(archive ? upstream_archive_name(file) : payload_extension(file))) return -1;
    const char *at = NULL; size_t cut = 0;
    if (version && version[0]) {
        if ((at = last_case_occurrence(file, version))) cut = strlen(version);
        else if ((version[0] == 'v' || version[0] == 'V') && version[1] &&
                 (at = last_case_occurrence(file, version + 1))) cut = strlen(version + 1);
    }
    int written = at ? snprintf(out, size, "%.*s*%s", (int)(at - file), file, at + cut)
                     : snprintf(out, size, "%s", file);
    if (written < 0 || (size_t)written >= size) { out[0] = 0; return -1; }
    return 0;
}

int upstream_derive_pattern(const char *asset, const char *version, char *out, size_t size) {
    return derive_pattern(asset, version, 0, out, size);
}

int upstream_derive_archive_pattern(const char *asset, const char *version, char *out, size_t size) {
    return derive_pattern(asset, version, 1, out, size);
}

int upstream_glob_match(const char *pattern, const char *name) {
    const char *star = NULL, *resume = NULL;
    while (*name) {
        if (*pattern == '*') { star = pattern++; resume = name; continue; }
        if (*pattern && tolower((unsigned char)*pattern) == tolower((unsigned char)*name)) {
            pattern++; name++; continue;
        }
        if (!star) return 0;
        pattern = star + 1; name = ++resume;
    }
    while (*pattern == '*') pattern++;
    return *pattern == 0;
}

int upstream_api_url(const UpstreamSpec *spec, char *out, size_t size) {
    if (!spec || !out || !size || !spec->owner[0] || !spec->repo[0]) return -1;
    int n = -1;
    if (spec->kind == UPSTREAM_GITHUB)
        n = snprintf(out, size, "%s/repos/%s/%s/releases?per_page=20", PLDMGR_GITHUB_API, spec->owner, spec->repo);
    else if (spec->kind == UPSTREAM_GITEA && spec->base[0])
        n = snprintf(out, size, "%s/api/v1/repos/%s/%s/releases?limit=20", spec->base, spec->owner, spec->repo);
    if (n < 0 || (size_t)n >= size) { out[0] = 0; return -1; }
    return 0;
}

int upstream_same_repo(const UpstreamSpec *a, const UpstreamSpec *b) {
    return a->kind == b->kind && !strcasecmp(a->owner, b->owner) && !strcasecmp(a->repo, b->repo) &&
           (a->kind != UPSTREAM_GITEA || !strcasecmp(a->base, b->base));
}

int upstream_releases_url(const UpstreamSpec *spec, char *out, size_t size) {
    int n = snprintf(out, size, "%s/%s/%s/releases", spec->kind == UPSTREAM_GITHUB ? "https://github.com" : spec->base, spec->owner, spec->repo);
    if (n < 0 || (size_t)n >= size) { out[0] = 0; return -1; }
    return 0;
}

int upstream_url_in_repo(const UpstreamSpec *spec, const char *url) {
    UpstreamSpec other = {0};
    return url && !strncasecmp(url, "http", 4) && !upstream_parse_repo(url, &other) && upstream_same_repo(spec, &other);
}

int upstream_version_is_prerelease(const char *version) {
    static const char *words[] = { "alpha", "beta", "rc", "pre", "preview", "dev", "test", "nightly", "canary", "snapshot" };
    if (!version) return 0;
    for (const char *p = version; *p;) {
        if (!isalpha((unsigned char)*p)) { p++; continue; }
        const char *start = p;
        while (isalpha((unsigned char)*p)) p++;
        size_t n = (size_t)(p - start);
        for (size_t i = 0; i < sizeof(words) / sizeof(words[0]); i++)
            if (strlen(words[i]) == n && !strncasecmp(start, words[i], n)) return 1;
    }
    return 0;
}

long upstream_major_version(const char *version) {
    if (!version) return -1;
    while (isspace((unsigned char)*version)) version++;
    if (*version == 'v' || *version == 'V') version++;
    if (!isdigit((unsigned char)*version)) return -1;
    long major = 0;
    while (isdigit((unsigned char)*version)) {
        major = major * 10 + (*version++ - '0');
        if (major >= 1000) return -1; /* build numbers and dates are not semantic */
    }
    return major;
}

/* Seconds since the epoch for "2026-12-23T18:04:11Z" (fraction and numeric
 * offset allowed), -1 when it can't be read. */
static long long timestamp_seconds(const char *text) {
    int year, month, day, hour, minute, second, used = 0;
    if (!text || sscanf(text, "%4d-%2d-%2dT%2d:%2d:%2d%n", &year, &month, &day, &hour, &minute, &second, &used) != 6 || !used ||
        year < 1970 || month < 1 || month > 12 || day < 1 || day > 31 || hour < 0 || hour > 23 ||
        minute < 0 || minute > 59 || second < 0 || second > 60) return -1;
    /* Days from the civil calendar, years starting in March. */
    long long y = year - (month <= 2), era = y / 400, yoe = y - era * 400;
    long long doy = (153 * (month + (month > 2 ? -3 : 9)) + 2) / 5 + day - 1;
    long long days = era * 146097 + yoe * 365 + yoe / 4 - yoe / 100 + doy - 719468;
    long long seconds = days * 86400 + hour * 3600LL + minute * 60 + second;
    const char *zone = text + used;
    if (*zone == '.') { zone++; while (isdigit((unsigned char)*zone)) zone++; }
    int zone_hour, zone_minute;
    if ((*zone == '+' || *zone == '-') && sscanf(zone + 1, "%2d:%2d", &zone_hour, &zone_minute) == 2) {
        long long offset = zone_hour * 3600LL + zone_minute * 60;
        seconds += *zone == '+' ? -offset : offset;
    }
    return seconds;
}

int upstream_time_compare(const char *a, const char *b) {
    long long x = timestamp_seconds(a), y = timestamp_seconds(b);
    return (x > y) - (x < y);
}

/* ── Release JSON ─────────────────────────────────────────── */

#define MAX_MATCHES 8

typedef struct { UpstreamAsset assets[MAX_MATCHES]; int count, overflow; } AssetMatches;
typedef struct {
    const UpstreamSpec *spec;
    const char *tag;
    AssetMatches payloads, archives;
} AssetScan;

static int literal_true(const char *start, const char *end) {
    return end - start == 4 && !memcmp(start, "true", 4);
}

static int contains_case(const char *haystack, const char *needle) {
    size_t n = strlen(needle);
    for (; *haystack; haystack++) if (!strncasecmp(haystack, needle, n)) return 1;
    return !n;
}

static int asset_size_member(const char *key, const char *start, const char *end, void *context) {
    if (strcmp(key, "size")) return 0;
    long long *size = context, value = 0;
    for (const char *p = start; p < end; p++) {
        if (!isdigit((unsigned char)*p) || value > (long long)1 << 50) return 0;
        value = value * 10 + (*p - '0');
    }
    *size = value;
    return 0;
}

/* Whether the wildcard of a single-star pattern is exactly the release tag. */
static int exact_for_tag(const char *pattern, const char *tag, const char *name) {
    const char *star = strchr(pattern, '*');
    if (!star || strchr(star + 1, '*')) return 0;
    const char *forms[2] = { tag, (tag[0] == 'v' || tag[0] == 'V') ? tag + 1 : tag };
    for (int i = 0; i < 2; i++) {
        char expected[512];
        int n = snprintf(expected, sizeof(expected), "%.*s%s%s", (int)(star - pattern), pattern, forms[i], star + 1);
        if (n > 0 && (size_t)n < sizeof(expected) && !strcasecmp(expected, name)) return 1;
    }
    return 0;
}

/* 1 for a downloadable .elf/.bin, 2 for a .zip, 0 for anything else. */
static int read_asset(const char *start, const char *end, UpstreamAsset *asset) {
    char digest[96];
    memset(asset, 0, sizeof(*asset));
    if (*start != '{' || json_extract_string(start, end, "name", asset->name, sizeof(asset->name)) ||
        json_extract_string(start, end, "browser_download_url", asset->url, sizeof(asset->url)) ||
        (strncasecmp(asset->url, "https://", 8) && strncasecmp(asset->url, "http://", 7))) return 0;
    int kind = payload_extension(asset->name) ? 1 : upstream_archive_name(asset->name) ? 2 : 0;
    if (!kind) return 0;
    if (!json_extract_string(start, end, "digest", digest, sizeof(digest)) &&
        !strncasecmp(digest, "sha256:", 7) && strlen(digest + 7) == 64 && repository_checksum_valid(digest + 7)) {
        for (int i = 0; i < 64; i++) asset->sha256[i] = (char)tolower((unsigned char)digest[7 + i]);
    }
    json_visit_object(start, end, asset_size_member, &asset->size);
    return kind;
}

static int visit_asset(const char *start, const char *end, void *context) {
    AssetScan *scan = context;
    UpstreamAsset asset;
    int kind = read_asset(start, end, &asset);
    if (!kind || !upstream_glob_match(scan->spec->pattern, asset.name) ||
        !contains_case(asset.name, scan->spec->require)) return 0;
    AssetMatches *matches = kind == 1 ? &scan->payloads : &scan->archives;
    if (matches->count == MAX_MATCHES) { matches->overflow = 1; return 0; }
    matches->assets[matches->count++] = asset;
    return 0;
}

/* One match is used as is. Several are resolved only by an exact tag
 * substitution; anything else is ambiguous and never guessed. An archive is
 * only considered when the release has no matching bare payload. */
static const UpstreamAsset *chosen_asset(const AssetScan *scan) {
    const AssetMatches *matches = scan->payloads.count ? &scan->payloads : &scan->archives;
    if (matches->overflow || !matches->count) return NULL;
    if (matches->count == 1) return &matches->assets[0];
    const UpstreamAsset *exact = NULL;
    for (int i = 0; i < matches->count; i++) {
        if (!exact_for_tag(scan->spec->pattern, scan->tag, matches->assets[i].name)) continue;
        if (exact) return NULL;
        exact = &matches->assets[i];
    }
    return exact;
}

static int inspect_asset(const char *start, const char *end, void *context) {
    UpstreamRelease *release = context;
    if (release->asset_count < UPSTREAM_MAX_ASSETS && read_asset(start, end, &release->assets[release->asset_count]))
        release->asset_count++;
    return 0;
}

typedef struct {
    const UpstreamSpec *spec;  /* NULL: inspecting, any payload asset will do */
    int allow_prerelease, by_date, found;
    UpstreamRelease *best, *candidate;
    AssetScan *assets;
} ReleaseScan;

typedef struct { const char *assets_start, *assets_end; int draft, prerelease; } ReleaseFields;

static int release_member(const char *key, const char *start, const char *end, void *context) {
    ReleaseFields *fields = context;
    if (!strcmp(key, "assets") && *start == '[') { fields->assets_start = start; fields->assets_end = end; }
    else if (!strcmp(key, "draft")) fields->draft = literal_true(start, end);
    else if (!strcmp(key, "prerelease")) fields->prerelease = literal_true(start, end);
    return 0;
}

/* Firmware statement in the release's own title and notes. Unreadable notes
 * simply say nothing. */
static void release_firmware(const char *start, const char *end, FirmwareRange *out) {
    size_t size = (size_t)(end - start) + 2; /* decoding never grows the text */
    char *text = malloc(size);
    memset(out, 0, sizeof(*out));
    if (!text) return;
    if (json_extract_string(start, end, "name", text, size)) text[0] = 0;
    size_t used = strlen(text);
    text[used++] = '\n';
    if (json_extract_string(start, end, "body", text + used, size - used)) text[used] = 0;
    firmware_parse_text(text, out);
    free(text);
}

/* Tag, publish time and prerelease flag of a published release. 0, or 1 when
 * it is a draft or has no usable tag, -1 when it isn't a release object. */
static int read_release(const char *start, const char *end, ReleaseFields *fields, UpstreamRelease *out) {
    memset(fields, 0, sizeof(*fields));
    memset(out, 0, sizeof(*out));
    if (*start != '{' || json_visit_object(start, end, release_member, fields)) return -1;
    if (fields->draft || json_extract_string(start, end, "tag_name", out->tag, sizeof(out->tag)) ||
        !out->tag[0] || strpbrk(out->tag, "\r\n,")) return 1;
    json_extract_string(start, end, "published_at", out->published, sizeof(out->published));
    /* Many maintainers publish betas without the prerelease flag. */
    out->prerelease = fields->prerelease || upstream_version_is_prerelease(out->tag);
    return 0;
}

static int visit_release(const char *start, const char *end, void *context) {
    ReleaseScan *scan = context;
    ReleaseFields fields;
    UpstreamRelease *candidate = scan->candidate;
    int skip = read_release(start, end, &fields, candidate);
    if (skip) return skip < 0 ? -1 : 0;
    if ((candidate->prerelease && !scan->allow_prerelease) || !fields.assets_start) return 0;
    if (!scan->spec) {
        if (json_visit_array(fields.assets_start, fields.assets_end, inspect_asset, candidate) || !candidate->asset_count) return 0;
    } else {
        memset(scan->assets, 0, sizeof(*scan->assets));
        scan->assets->spec = scan->spec; scan->assets->tag = candidate->tag;
        const UpstreamAsset *asset = json_visit_array(fields.assets_start, fields.assets_end, visit_asset, scan->assets)
                                   ? NULL : chosen_asset(scan->assets);
        if (!asset) return 0;
        memcpy(candidate->asset_name, asset->name, sizeof(candidate->asset_name));
        memcpy(candidate->asset_url, asset->url, sizeof(candidate->asset_url));
        memcpy(candidate->sha256, asset->sha256, sizeof(candidate->sha256));
        candidate->size = asset->size;
    }
    int newer = scan->found && scan->by_date ? upstream_time_compare(candidate->published, scan->best->published) : 0;
    if (scan->found && !newer) newer = slot_version_compare(candidate->tag, scan->best->tag);
    if (!scan->found || newer > 0) {
        release_firmware(start, end, &candidate->fw);
        *scan->best = *candidate;
        scan->found = 1;
    }
    return 0;
}

static int scan_releases(const char *json, size_t size, JsonValueVisitor visit, void *context) {
    const char *start = json;
    while (start < json + size && isspace((unsigned char)*start)) start++;
    return start == json + size || *start != '[' || json_visit_array(start, json + size, visit, context) ? -1 : 0;
}

/* spec NULL inspects: by publish time, listing every asset. */
static int select_release(const char *json, size_t size, const UpstreamSpec *spec, int allow_prerelease, UpstreamRelease *out) {
    memset(out, 0, sizeof(*out));
    ReleaseScan scan = { .spec = spec, .allow_prerelease = allow_prerelease, .by_date = !spec || spec->by_date, .best = out,
                         .candidate = malloc(sizeof(*scan.candidate)), .assets = malloc(sizeof(*scan.assets)) };
    int rc = !scan.candidate || !scan.assets || scan_releases(json, size, visit_release, &scan) ? -1 : !scan.found;
    free(scan.candidate); free(scan.assets);
    if (rc) memset(out, 0, sizeof(*out));
    return rc;
}

int upstream_select_release(const char *json, size_t size, const UpstreamSpec *spec,
                            int allow_prerelease, UpstreamRelease *out) {
    if (!json || !spec || !out || !spec->pattern[0]) return -1;
    return select_release(json, size, spec, allow_prerelease, out);
}

typedef struct {
    const char *tag, *sha256, *url;
    UpstreamAsset asset;
    int exact, found;
    UpstreamRelease *candidate, *best;
} LookupScan;

static int lookup_asset(const char *start, const char *end, void *context) {
    LookupScan *scan = context;
    if (scan->asset.name[0]) return 0;
    if (!read_asset(start, end, &scan->asset) ||
        !((scan->sha256 && scan->sha256[0] && !strcasecmp(scan->asset.sha256, scan->sha256)) ||
          (scan->url && scan->url[0] && !strcasecmp(scan->asset.url, scan->url)))) memset(&scan->asset, 0, sizeof(scan->asset));
    return 0;
}

static int lookup_release(const char *start, const char *end, void *context) {
    LookupScan *scan = context;
    ReleaseFields fields;
    int skip = read_release(start, end, &fields, scan->candidate);
    if (skip || scan->exact) return skip < 0 ? -1 : 0;
    UpstreamRelease *release = scan->candidate;
    if (scan->tag && scan->tag[0]) {
        /* "1.7" in a catalog is the release tagged "v1.7", unless "1.7" exists too. */
        scan->exact = !strcmp(release->tag, scan->tag);
        if (!scan->exact && (scan->found || slot_version_compare(release->tag, scan->tag))) return 0;
    } else {
        memset(&scan->asset, 0, sizeof(scan->asset));
        if (scan->found || !fields.assets_start || json_visit_array(fields.assets_start, fields.assets_end, lookup_asset, scan) ||
            !scan->asset.name[0]) return 0;
        memcpy(release->asset_name, scan->asset.name, sizeof(release->asset_name));
        memcpy(release->asset_url, scan->asset.url, sizeof(release->asset_url));
        memcpy(release->sha256, scan->asset.sha256, sizeof(release->sha256));
        release->size = scan->asset.size;
    }
    release_firmware(start, end, &release->fw);
    *scan->best = *release;
    scan->found = 1;
    return 0;
}

/* ── Cached, conditional lookup ───────────────────────────── */

static void cache_paths(const char *dir, const char *url, char body[512], char meta[512]) {
    SHA256_CTX ctx; unsigned char hash[32]; char hex[17];
    sha256_init(&ctx); sha256_update(&ctx, (const unsigned char *)url, strlen(url)); sha256_final(&ctx, hash);
    for (int i = 0; i < 8; i++) snprintf(hex + 2 * i, 3, "%02x", hash[i]);
    snprintf(body, 512, "%s/upstream_%s.json", dir, hex);
    snprintf(meta, 512, "%s/upstream_%s.meta", dir, hex);
}

static void read_meta(const char *path, char *etag, size_t etag_size, long *checked) {
    char *text = NULL; size_t size = 0;
    etag[0] = 0; *checked = 0;
    if (read_file_text(path, &text, &size)) return;
    char *save = NULL;
    for (char *line = strtok_r(text, "\n", &save); line; line = strtok_r(NULL, "\n", &save)) {
        if (!strncmp(line, "etag=", 5) && strlen(line + 5) < etag_size) strcpy(etag, line + 5);
        else if (!strncmp(line, "checked=", 8)) *checked = strtol(line + 8, NULL, 10);
    }
    free(text);
}

static void write_meta(const char *path, const char *etag, long checked) {
    char text[384];
    int n = snprintf(text, sizeof(text), "etag=%s\nchecked=%ld\n", etag ? etag : "", checked);
    if (n > 0 && (size_t)n < sizeof(text)) write_file_text(path, text, (size_t)n);
}

static long read_rate_limit(const char *dir) {
    char path[512], *text = NULL; size_t size = 0;
    snprintf(path, sizeof(path), "%s/upstream_ratelimit", dir);
    if (read_file_text(path, &text, &size)) return 0;
    long reset = strtol(text, NULL, 10);
    free(text);
    return reset;
}

static void write_rate_limit(const char *dir, long reset) {
    char path[512], text[32];
    snprintf(path, sizeof(path), "%s/upstream_ratelimit", dir);
    int n = snprintf(text, sizeof(text), "%ld\n", reset);
    write_file_text(path, text, (size_t)n);
}

static int valid_release(const char *start, const char *end, void *context) {
    (void)end; (void)context;
    return *start == '{' ? 0 : -1;
}

/* A cached release list, NULL when absent or damaged. */
static char *read_cached(const char *path, size_t *size) {
    char *json = NULL;
    if (read_file_text(path, &json, size)) return NULL;
    if (scan_releases(json, *size, valid_release, NULL)) { free(json); return NULL; }
    return json;
}

/* After a transport failure (DNS, connect, timeout) GitHub is skipped briefly,
 * so one boot never stacks a connect timeout per payload. */
static pthread_mutex_t reachability_mutex = PTHREAD_MUTEX_INITIALIZER;
static long github_unreachable_until;

/* The repository's release list: UPSTREAM_OK with *json (caller frees), or
 * UPSTREAM_ERROR/UPSTREAM_RATE_LIMITED with a message. */
static int load_releases(const UpstreamSpec *spec, long max_age, const char *cache_dir, char **json, size_t *size,
                         int *from_cache, char *error, size_t error_size) {
    char url[640], body[512], meta[512], etag[256];
    *json = NULL; *size = 0;
    if (!spec || !cache_dir || upstream_api_url(spec, url, sizeof(url))) {
        snprintf(error, error_size, "No upstream repository");
        return UPSTREAM_ERROR;
    }
    const char *host = spec->kind == UPSTREAM_GITHUB ? "GitHub" : strstr(spec->base, "://") + 3;
    ensure_dir_recursive(cache_dir);
    cache_paths(cache_dir, url, body, meta);
    long checked = 0, now = (long)time(NULL);
    read_meta(meta, etag, sizeof(etag), &checked);
    int cached = access(body, F_OK) == 0;
    if (cached && max_age > 0 && now >= checked && now - checked < max_age) {
        if ((*json = read_cached(body, size))) { *from_cache = 1; return UPSTREAM_OK; }
        cached = 0;
    }
    if (spec->kind == UPSTREAM_GITHUB && read_rate_limit(cache_dir) > now) {
        if (cached && (*json = read_cached(body, size))) { *from_cache = 1; return UPSTREAM_OK; }
        snprintf(error, error_size, "GitHub rate limit reached; try again later");
        return UPSTREAM_RATE_LIMITED;
    }
    pthread_mutex_lock(&reachability_mutex);
    int unreachable = spec->kind == UPSTREAM_GITHUB && github_unreachable_until > now;
    pthread_mutex_unlock(&reachability_mutex);
    if (unreachable) {
        if (cached && (*json = read_cached(body, size))) { *from_cache = 1; return UPSTREAM_OK; }
        snprintf(error, error_size, "GitHub could not be reached");
        return UPSTREAM_ERROR;
    }
    char temp[544];
    snprintf(temp, sizeof(temp), "%s/.upstream-XXXXXX", cache_dir);
    int fd = mkstemp(temp);
    if (fd < 0 || close(fd)) {
        if (fd >= 0) remove(temp);
        snprintf(error, error_size, "Storage error");
        return UPSTREAM_ERROR;
    }
    HttpFetch request = { .url = url, .out_path = temp, .limit = RELEASES_LIMIT,
                          .if_none_match = cached ? etag : NULL, .api = spec->kind == UPSTREAM_GITHUB,
                          .connect_timeout = 4, .timeout = 10 };
    int fetched = http_fetch(&request);
    if (!fetched && request.status == 304 && cached) {
        if ((*json = read_cached(body, size))) { write_meta(meta, etag, now); return UPSTREAM_OK; }
        /* Damaged copy: without its ETag the next check downloads it again. */
        write_meta(meta, "", 0);
        snprintf(error, error_size, "Malformed release data");
        return UPSTREAM_ERROR;
    }
    if (!fetched && request.status == 200) {
        *json = read_cached(temp, size);
        if (*json && !rename(temp, body)) { write_meta(meta, request.etag, now); return UPSTREAM_OK; }
        free(*json); *json = NULL;
        remove(temp);
        snprintf(error, error_size, "%s sent malformed release data", host);
        return UPSTREAM_ERROR;
    }
    remove(temp);
    if (!request.status && spec->kind == UPSTREAM_GITHUB) {
        pthread_mutex_lock(&reachability_mutex);
        github_unreachable_until = now + 60;
        pthread_mutex_unlock(&reachability_mutex);
    }
    int limited = spec->kind == UPSTREAM_GITHUB &&
        ((request.status == 403 && request.ratelimit_remaining == 0) || request.status == 429 ||
         (request.status == 403 && request.retry_after > 0));
    if (limited) {
        long reset = request.ratelimit_reset > now ? request.ratelimit_reset
                   : now + (request.retry_after > 0 ? request.retry_after : 600);
        write_rate_limit(cache_dir, reset);
        pldmgr_log("[Updater] GitHub rate limit reached; upstream checks paused until %ld.\n", reset);
    }
    if (limited) snprintf(error, error_size, "GitHub rate limit reached; try again later");
    else if (request.status == 404) snprintf(error, error_size, "Repository %s/%s was not found", spec->owner, spec->repo);
    else if (request.status) snprintf(error, error_size, "%s answered with HTTP %ld", host, request.status);
    else snprintf(error, error_size, "%s could not be reached", host);
    if (cached && (*json = read_cached(body, size))) { *from_cache = 1; return UPSTREAM_OK; }
    return limited ? UPSTREAM_RATE_LIMITED : UPSTREAM_ERROR;
}

int upstream_check(const UpstreamSpec *spec, int allow_prerelease, long max_age,
                   const char *cache_dir, UpstreamRelease *out, int *from_cache,
                   char *error, size_t error_size) {
    int dummy = 0; char unused[2];
    if (!from_cache) from_cache = &dummy;
    if (!error || !error_size) { error = unused; error_size = sizeof(unused); }
    *from_cache = 0; error[0] = 0;
    if (out) memset(out, 0, sizeof(*out));
    char *json; size_t size;
    int rc = load_releases(out ? spec : NULL, max_age, cache_dir, &json, &size, from_cache, error, error_size);
    if (rc != UPSTREAM_OK) return rc;
    rc = upstream_select_release(json, size, spec, allow_prerelease, out);
    free(json);
    return rc < 0 ? UPSTREAM_ERROR : rc;
}

int upstream_lookup(const UpstreamSpec *spec, const char *cache_dir, const char *tag,
                    const char *sha256, const char *url, UpstreamRelease *out) {
    char api[640], body[512], meta[512];
    memset(out, 0, sizeof(*out));
    if (upstream_api_url(spec, api, sizeof(api))) return -1;
    cache_paths(cache_dir, api, body, meta);
    size_t size = 0;
    char *json = read_cached(body, &size);
    LookupScan *scan = calloc(1, sizeof(*scan));
    if (scan) { scan->tag = tag; scan->sha256 = sha256; scan->url = url; scan->best = out; scan->candidate = malloc(sizeof(*out)); }
    int rc = !json || !scan || !scan->candidate || scan_releases(json, size, lookup_release, scan) || !scan->found ? -1 : 0;
    if (rc) memset(out, 0, sizeof(*out));
    if (scan) free(scan->candidate);
    free(scan); free(json);
    return rc;
}

void upstream_expire(const UpstreamSpec *spec, const char *cache_dir) {
    char api[640], body[512], meta[512], etag[256];
    long checked = 0;
    if (upstream_api_url(spec, api, sizeof(api))) return;
    cache_paths(cache_dir, api, body, meta);
    read_meta(meta, etag, sizeof(etag), &checked);
    if (checked) write_meta(meta, etag, 0);
}

int upstream_inspect(const char *repo, bool prerelease, UpstreamRelease *out, char *error, size_t error_size) {
    char unused[2];
    if (!error || !error_size) { error = unused; error_size = sizeof(unused); }
    error[0] = 0;
    if (!out) return UPSTREAM_ERROR;
    memset(out, 0, sizeof(*out));
    UpstreamSpec spec = {0};
    if (upstream_parse_repo(repo, &spec)) {
        snprintf(error, error_size, "Enter a repository as owner/repo or as its release page URL");
        return UPSTREAM_ERROR;
    }
    char *json; size_t size; int from_cache = 0;
    int rc = load_releases(&spec, INSPECT_CACHE_SECONDS, UPSTREAM_CACHE_DIR, &json, &size, &from_cache, error, error_size);
    if (rc != UPSTREAM_OK) return rc;
    rc = select_release(json, size, NULL, prerelease, out);
    if (rc < 0) snprintf(error, error_size, "Malformed release data");
    else if (!rc) error[0] = 0; /* a stale answer is still an answer */
    else {
        int only_prereleases = !prerelease && !select_release(json, size, NULL, 1, out);
        memset(out, 0, sizeof(*out));
        snprintf(error, error_size, only_prereleases ? "%s/%s only has prereleases with a payload"
                                                     : "%s/%s has no release with an .elf, .bin or .zip file", spec.owner, spec.repo);
    }
    free(json);
    return rc < 0 ? UPSTREAM_ERROR : rc;
}
