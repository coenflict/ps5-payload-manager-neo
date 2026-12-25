#include "github_install.h"

#include <ctype.h>
#include <pthread.h>
#include <stdbool.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <strings.h>
#include <sys/stat.h>
#include <time.h>
#include <unistd.h>

#include "boot_guard.h"
#include "firmware.h"
#include "json_helpers.h"
#include "pldmgr.h"
#include "repository.h"
#include "sha256.h"
#include "slot.h"
#include "unzip.h"
#include "updater.h"
#include "upstream.h"

/* Release assets are only fetched from here, whatever the API answer says. */
#ifndef PLDMGR_GITHUB_DOWNLOAD
#define PLDMGR_GITHUB_DOWNLOAD "https://github.com/"
#endif
#define ASSET_NAME_SIZE 128 /* what the update settings can store as a pattern */

typedef struct { char repo[256], asset[ASSET_NAME_SIZE]; int prerelease, force; } InstallRequest;

static pthread_mutex_t install_mutex = PTHREAD_MUTEX_INITIALIZER;

static int fail(char *out, size_t size, const char *message, int incompatible) {
    char escaped[6 * 256], text[256];
    snprintf(text, sizeof(text), "%s", message);
    pldmgr_json_escape(text, escaped, sizeof(escaped));
    json_format(out, size, "{\"ok\":false,\"message\":\"%s\"%s}", escaped, incompatible ? ",\"incompatible\":true" : "");
    return -1;
}

/* ── Repository and assets ────────────────────────────────── */

/* Stricter than upstream_parse_repo(), which also takes other forges: GitHub
 * only, and an owner that can't be mistaken for a host name. */
static int parse_repo(const char *text, char *out, size_t size) {
    char url[600];
    UpstreamSpec spec = {0};
    if (!text) return -1;
    while (isspace((unsigned char)*text)) text++;
    int bare_url = !strncasecmp(text, "github.com/", 11) || !strncasecmp(text, "www.github.com/", 15);
    int n = snprintf(url, sizeof(url), "%s%s", bare_url ? "https://" : "", text);
    if (n < 0 || (size_t)n >= sizeof(url) || upstream_parse_repo(url, &spec) || spec.kind != UPSTREAM_GITHUB) return -1;
    size_t owner = strlen(spec.owner);
    if (owner > 39 || spec.owner[0] == '-') return -1;
    for (size_t i = 0; i < owner; i++)
        if (!isalnum((unsigned char)spec.owner[i]) && spec.owner[i] != '-' && spec.owner[i] != '_') return -1;
    n = snprintf(out, size, "%s/%s", spec.owner, spec.repo);
    return n < 0 || (size_t)n >= size ? -1 : 0;
}

static int contains(const char *text, const char *word) {
    size_t n = strlen(word);
    for (; *text; text++) if (!strncasecmp(text, word, n)) return 1;
    return 0;
}

static int has_extension(const char *name, const char *ext) {
    const char *dot = strrchr(name, '.');
    return dot && !strcasecmp(dot, ext);
}

static int payload_name_valid(const char *name) {
    for (const char *p = name; *p; p++) if ((unsigned char)*p < 32 || *p == 127) return 0;
    return name[0] && name[0] != '.' && !strpbrk(name, "/\\*") && !strstr(name, "..") && !is_pldmgr_name(name) &&
           (has_extension(name, ".elf") || has_extension(name, ".bin"));
}

static int asset_offered(const UpstreamAsset *asset) {
    char name[ASSET_NAME_SIZE];
    if (strlen(asset->name) >= sizeof(name)) return 0;
    snprintf(name, sizeof(name), "%s", asset->name);
    /* The same rules apply to an archive's own name. */
    if (has_extension(name, ".zip")) strcpy(strrchr(name, '.'), ".elf");
    return payload_name_valid(name) && !strncmp(asset->url, PLDMGR_GITHUB_DOWNLOAD, strlen(PLDMGR_GITHUB_DOWNLOAD));
}

/* PS5 builds first, PS4 builds last, bare payloads before archives. */
static int asset_rank(const UpstreamAsset *asset) {
    int console = contains(asset->name, "ps5") ? 0 : contains(asset->name, "ps4") ? 2 : 1;
    return console * 2 + has_extension(asset->name, ".zip");
}

/* The newest acceptable release with only installable assets, best first. */
static int load_release(const char *repo, int prerelease, UpstreamRelease *release, char *error, size_t error_size) {
    if (upstream_inspect(repo, prerelease != 0, release, error, error_size) != UPSTREAM_OK) {
        if (!error[0]) snprintf(error, error_size, "GitHub could not be read");
        return -1;
    }
    int kept = 0;
    for (int i = 0; i < release->asset_count; i++) {
        if (!asset_offered(&release->assets[i])) continue;
        UpstreamAsset asset = release->assets[i];
        int at = kept++;
        for (; at && asset_rank(&release->assets[at - 1]) > asset_rank(&asset); at--) release->assets[at] = release->assets[at - 1];
        release->assets[at] = asset;
    }
    release->asset_count = kept;
    if (kept) return 0;
    snprintf(error, error_size, "Release %s of %.100s has no file that can be installed", release->tag, repo);
    return -1;
}

static const char *firmware_word(FirmwareMatch match) {
    return match == FIRMWARE_COMPATIBLE ? "ok" : match == FIRMWARE_INCOMPATIBLE ? "incompatible" : "unknown";
}

int github_inspect_json(const char *repo_text, int prerelease, char *out, size_t size) {
    char repo[256], error[256] = "";
    if (!out || !size) return -1;
    if (parse_repo(repo_text, repo, sizeof(repo)))
        return fail(out, size, "Enter a GitHub repository as owner/repo or as its github.com URL", 0);
    UpstreamRelease *release = malloc(sizeof(*release));
    if (!release) return fail(out, size, "Out of memory", 0);
    if (load_release(repo, prerelease, release, error, sizeof(error))) { free(release); return fail(out, size, error, 0); }
    JsonListBuilder jb = { out, size, 0, 1, 0 };
    char tag[6 * 64], published[6 * 16], date[16];
    snprintf(date, sizeof(date), "%.10s", release->published);
    json_escape_checked(&jb, release->tag, tag, sizeof(tag));
    json_escape_checked(&jb, date, published, sizeof(published));
    json_append(&jb, "{\"ok\":true,\"repo\":\"%s\",\"version\":\"%s\",\"published\":\"%s\",\"prerelease\":%s,"
                     "\"fw_min\":%d,\"fw_max\":%d,\"fw\":\"%s\",\"assets\":[",
                repo, tag, published, release->prerelease ? "true" : "false", release->fw.min, release->fw.max,
                firmware_word(firmware_match(release->fw, firmware_console())));
    for (int i = 0; i < release->asset_count; i++) {
        char name[6 * ASSET_NAME_SIZE];
        json_escape_checked(&jb, release->assets[i].name, name, sizeof(name));
        json_append(&jb, "%s{\"name\":\"%s\",\"size\":%lld,\"verified\":%s}", i ? "," : "", name,
                    release->assets[i].size, release->assets[i].sha256[0] ? "true" : "false");
    }
    json_append(&jb, "]}");
    free(release);
    return jb.error ? -1 : 0;
}

/* ── Installation ─────────────────────────────────────────── */

static int read_bool(const char *start, const char *end, int *out) {
    if (end - start == 4 && !memcmp(start, "true", 4)) { *out = 1; return 0; }
    if (end - start == 5 && !memcmp(start, "false", 5)) { *out = 0; return 0; }
    return -1;
}
static int request_member(const char *key, const char *start, const char *end, void *context) {
    InstallRequest *request = context;
    if (!strcmp(key, "repo")) return json_decode_string(start, end, request->repo, sizeof(request->repo)) ? -1 : 0;
    if (!strcmp(key, "asset")) return json_decode_string(start, end, request->asset, sizeof(request->asset)) ? -1 : 0;
    if (!strcmp(key, "prerelease")) return read_bool(start, end, &request->prerelease);
    if (!strcmp(key, "force")) return read_bool(start, end, &request->force);
    return 0;
}

/* The asset's name with the version as a wildcard, so later releases match. */
static int derive_name(const char *asset, const char *version, char *out, size_t size) {
    char name[ASSET_NAME_SIZE];
    snprintf(name, sizeof(name), "%s", asset);
    int archive = has_extension(name, ".zip");
    if (archive) strcpy(strrchr(name, '.'), ".elf"); /* only payload names are accepted */
    if (upstream_derive_pattern(name, version, out, size)) return -1;
    if (archive) strcpy(out + strlen(out) - 4, ".zip");
    return 0;
}

/* Tag "1.05-r2" with "kstuff-1.05.elf": try ever shorter beginnings of the
 * tag's version. Only a number the tag shares is a version: any other may be a
 * firmware. It must be the whole number in the name, and the wildcard must not
 * cover another file of this release. */
static int shortened_pattern(const UpstreamRelease *release, const char *asset, char *out, size_t size) {
    char version[64];
    snprintf(version, sizeof(version), "%s", release->tag + strcspn(release->tag, "0123456789"));
    for (size_t n = strlen(version); strchr(version, '.'); ) {
        if (derive_name(asset, version, out, size)) return -1;
        const char *star = strchr(out, '*');
        if (star) {
            const char *before = star, *after = star + 1;
            if (before > out && before[-1] == '.') before--;
            if (*after == '.') after++;
            if ((before > out && isdigit((unsigned char)before[-1])) || isdigit((unsigned char)*after)) return -1;
            for (int i = 0; i < release->asset_count; i++)
                if (strcmp(release->assets[i].name, asset) && upstream_glob_match(out, release->assets[i].name)) return -1;
            return 0;
        }
        /* Drop the last number or word, and what separated it. */
        int digits = n && isdigit((unsigned char)version[n - 1]);
        while (n && isalnum((unsigned char)version[n - 1]) && !!isdigit((unsigned char)version[n - 1]) == digits) n--;
        while (n && !isalnum((unsigned char)version[n - 1])) n--;
        version[n] = 0;
    }
    return -1;
}

static int asset_pattern(const UpstreamRelease *release, const char *asset, char *out, size_t size) {
    if (derive_name(asset, release->tag, out, size)) return -1;
    if (strchr(out, '*') || !shortened_pattern(release, asset, out, size)) return 0;
    return derive_name(asset, NULL, out, size);
}

/* A slot already following this repository. One repository may ship several
 * payloads, so a slot tracking another file of this same release is left
 * alone; one whose file is gone from the release follows a rename. */
static int find_pinned_slot(const char *repo, const UpstreamRelease *release, const char *asset, SlotMeta *meta) {
    UpdaterPin *pins = NULL;
    size_t count = 0;
    if (updater_pinned_slots(repo, &pins, &count)) return 0;
    int best = 0;
    char key[128] = "";
    for (size_t i = 0; i < count; i++) {
        char dir[640];
        struct stat st;
        snprintf(dir, sizeof(dir), "%s/%s", PAYLOADS_STORAGE_DIR, pins[i].slot);
        /* Settings outlive a deleted slot. */
        if (slot_read_meta(dir, meta) || !meta->payload_path[0] || stat(meta->payload_path, &st) || !S_ISREG(st.st_mode)) continue;
        int score = !pins[i].asset[0] ? 2 : upstream_glob_match(pins[i].asset, asset) ? 3 : 1;
        for (int a = 0; score == 1 && a < release->asset_count; a++)
            if (upstream_glob_match(pins[i].asset, release->assets[a].name)) score = 0;
        if (score > best) { best = score; snprintf(key, sizeof(key), "%s", pins[i].slot); }
    }
    free(pins);
    if (!best) return 0;
    char dir[640];
    snprintf(dir, sizeof(dir), "%s/%s", PAYLOADS_STORAGE_DIR, key);
    return !slot_read_meta(dir, meta);
}

/* Name for a new slot, from the payload's file name. Files called payload.elf
 * say nothing, and the name of a kernel payload must stay recognisable to
 * firmware_sensitive(), so the repository's name is used where it is needed. */
static void slot_base_name(const char *repo, const char *payload, char *out, size_t size) {
    static const char *generic[] = { "payload", "main", "app", "release", "build", "output", "ps5", "ps5-payload" };
    char file_key[128], repo_key[128];
    slot_local_key(payload, file_key, sizeof(file_key));
    slot_slug(strchr(repo, '/') + 1, repo_key, sizeof(repo_key));
    int use_repo = 0;
    for (size_t i = 0; i < sizeof(generic) / sizeof(generic[0]); i++) use_repo |= !strcmp(file_key, generic[i]);
    if (use_repo) snprintf(out, size, "%.80s", repo_key);
    else if (firmware_sensitive(repo_key, NULL, NULL) && !firmware_sensitive(file_key, NULL, NULL))
        snprintf(out, size, "%.50s-%.40s", repo_key, file_key);
    else snprintf(out, size, "%.80s", file_key);
}

/* "<name>_<version><ext>", as automatic updates name their files. */
static void payload_file_name(const char *base, const char *tag, const char *payload, char *out, size_t size) {
    char version[64];
    size_t n = 0;
    for (const char *p = tag; *p && n + 1 < sizeof(version); p++, n++) {
        int dot = *p == '.' && n && version[n - 1] != '.';
        version[n] = isalnum((unsigned char)*p) || *p == '-' || dot ? *p : '_';
    }
    while (n && (version[n - 1] == '.' || version[n - 1] == '_')) n--;
    version[n] = 0;
    snprintf(out, size, "%s_%s%s", base, version, has_extension(payload, ".bin") ? ".bin" : ".elf");
}

static int stage_file(char *path, size_t size) {
    int n = snprintf(path, size, "%s/.download-XXXXXX", PAYLOADS_STORAGE_DIR);
    int fd = n < 0 || (size_t)n >= size ? -1 : mkstemp(path);
    if (fd < 0) { path[0] = 0; return -1; }
    return close(fd);
}

/* Download, verify and unpack into payload_path; name receives the payload's
 * own file name. Returns NULL or the reason it failed. */
static const char *fetch_payload(const UpstreamAsset *asset, const char *download, const char *unpacked,
                                 const char **payload_path, char *name, size_t name_size, char *error, size_t error_size) {
    char hash[65];
    struct stat st;
    if (asset->size > 0 && (unsigned long long)asset->size > PLDMGR_PAYLOAD_DOWNLOAD_LIMIT) return "The file is too large";
    if (download_to_file(asset->url, download)) return "Download failed";
    if (stat(download, &st) || (asset->size > 0 && (long long)st.st_size != asset->size)) return "The download is incomplete";
    if (compute_sha256_file(download, hash)) return "Could not read the download";
    if (asset->sha256[0] && strcasecmp(hash, asset->sha256)) return "Checksum mismatch; download discarded";
    if (has_extension(asset->name, ".zip")) {
        if (unzip_payload(download, NULL, unpacked, PLDMGR_PAYLOAD_DOWNLOAD_LIMIT, name, name_size, error, error_size))
            return error[0] ? error : "The archive could not be read";
        *payload_path = unpacked;
    } else {
        snprintf(name, name_size, "%s", asset->name);
        *payload_path = download;
    }
    if (is_pldmgr_name(name)) return "Payload Manager cannot be installed as a payload";
    if (!payload_name_valid(name)) return "The payload has an unusable file name";
    if (!payload_file_sane(*payload_path, name)) return "The file is not a PS5 payload";
    return NULL;
}

typedef struct {
    UpstreamRelease release;
    SlotMeta current, meta;
} InstallState;

static int install(const InstallRequest *request, const char *repo, InstallState *state, char *out, size_t size) {
    UpstreamRelease *release = &state->release;
    SlotMeta *meta = &state->meta;
    char error[256] = "", download[640] = "", unpacked[640] = "", pattern[ASSET_NAME_SIZE], name[256], hash[65];
    const char *payload = NULL, *reason = NULL;
    int rc = -1, locked = 0, replaced = 0;
    if (load_release(repo, request->prerelease, release, error, sizeof(error))) return fail(out, size, error, 0);
    const UpstreamAsset *asset = NULL;
    for (int i = 0; i < release->asset_count && !asset; i++)
        if (!strcmp(release->assets[i].name, request->asset)) asset = &release->assets[i];
    if (!asset) {
        snprintf(error, sizeof(error), "Release %s has no installable file named %.100s", release->tag, request->asset);
        return fail(out, size, error, 0);
    }
    int console = firmware_console();
    if (firmware_match(release->fw, console) == FIRMWARE_INCOMPATIBLE && !request->force) {
        char low[16], high[16], own[16];
        firmware_format(release->fw.min, low, sizeof(low)); firmware_format(release->fw.max, high, sizeof(high));
        snprintf(error, sizeof(error), "%s is for firmware %s%s%s; this console runs %s", release->tag,
                 low[0] ? low : "up to ", low[0] && high[0] ? "-" : "", high[0] ? high : " and later",
                 firmware_format(console, own, sizeof(own)));
        return fail(out, size, error, 1);
    }
    if (asset_pattern(release, asset->name, pattern, sizeof(pattern))) return fail(out, size, "The file name can't be tracked", 0);
    if (ensure_dir_recursive(PAYLOADS_STORAGE_DIR) || stage_file(download, sizeof(download)) || stage_file(unpacked, sizeof(unpacked))) {
        reason = "Storage unavailable"; goto done;
    }
    if ((reason = fetch_payload(asset, download, unpacked, &payload, name, sizeof(name), error, sizeof(error)))) goto done;
    if (compute_sha256_file(payload, hash)) { reason = "Could not read the download"; goto done; }

    /* Which slot follows the repository may have changed during the download. */
    if (slot_install_lock()) { reason = "Storage unavailable"; goto done; }
    locked = 1;
    int existing = find_pinned_slot(repo, release, asset->name, &state->current);
    char base[128], target[140], key[128];
    memset(meta, 0, sizeof(*meta));
    if (existing) {
        *meta = state->current;
        slot_slug(meta->name[0] ? meta->name : strchr(meta->slot_key, '/') + 1, base, sizeof(base));
        base[80] = 0;
    } else {
        meta->schema = PAYLOAD_SLOT_SCHEMA;
        strcpy(meta->kind, SLOT_KIND_LOCAL);
        slot_base_name(repo, name, base, sizeof(base));
    }
    if (is_pldmgr_name(base)) { reason = "Payload Manager cannot be installed as a payload"; goto done; }
    payload_file_name(base, release->tag, name, meta->filename, sizeof(meta->filename));
    snprintf(meta->version, sizeof(meta->version), "%s", release->tag);
    snprintf(meta->checksum, sizeof(meta->checksum), "%s", hash);
    snprintf(meta->url, sizeof(meta->url), "%s", asset->url);
    snprintf(meta->last_update, sizeof(meta->last_update), "%.10s", release->published);
    if (!strcmp(meta->kind, SLOT_KIND_LOCAL)) {
        snprintf(meta->origin, sizeof(meta->origin), "upstream");
        snprintf(meta->origin_detail, sizeof(meta->origin_detail), "%s", asset->url);
    } else snprintf(meta->source_direct, sizeof(meta->source_direct), "%s", asset->url);
    time_t now = time(NULL);
    struct tm tmv;
    localtime_r(&now, &tmv);
    strftime(meta->installed_at, sizeof(meta->installed_at), "%Y-%m-%dT%H:%M:%S%z", &tmv);

    snprintf(target, sizeof(target), "local/%s", base);
    if (existing ? slot_commit_update(state->current.slot_key, payload, meta, &replaced, key, sizeof(key))
                 : slot_commit_file(target, payload, "keep_both", meta, 0, key, sizeof(key))) {
        reason = "Could not store the payload"; goto done;
    }
    if (replaced) boot_guard_updated(key, release->tag);
    else if (existing) boot_guard_renamed(key, state->current.version, release->tag);
    slot_install_unlock(); /* pinning also takes the updater's state lock */
    locked = 0;
    if (updater_pin_slot(key, repo, pattern, request->prerelease != 0, !existing)) {
        pldmgr_log("[GitHub] Could not save update settings for %s\n", key);
        /* An unpinned copy would silently never be updated. A slot that was
         * found through its pin still has it. */
        if (!existing) { slot_delete(key); reason = "Could not save the update settings; nothing was installed"; goto done; }
    }
    pldmgr_log("[GitHub] Installed %s %s from %s as %s%s\n", asset->name, release->tag, repo, key,
               asset->sha256[0] ? "" : " (no published checksum)");
    char key_e[6 * 128], tag_e[6 * 64];
    pldmgr_json_escape(key, key_e, sizeof(key_e));
    pldmgr_json_escape(release->tag, tag_e, sizeof(tag_e));
    rc = json_format(out, size, "{\"ok\":true,\"slot\":\"%s\",\"version\":\"%s\"}", key_e, tag_e) ? 0 : -1;
done:
    if (locked) slot_install_unlock();
    if (download[0]) remove(download);
    if (unpacked[0]) remove(unpacked);
    if (reason) {
        pldmgr_log("[GitHub] %s from %s not installed: %s\n", request->asset, repo, reason);
        return fail(out, size, reason, 0);
    }
    return rc;
}

int github_install_json(const char *json, char *out, size_t size) {
    InstallRequest request = {0};
    char repo[256];
    if (!out || !size) return -1;
    if (!json || json_visit_object(json, json + strlen(json), request_member, &request))
        return fail(out, size, "Invalid request", 0);
    if (parse_repo(request.repo, repo, sizeof(repo)))
        return fail(out, size, "Enter a GitHub repository as owner/repo or as its github.com URL", 0);
    if (!request.asset[0]) return fail(out, size, "Choose a file to install", 0);
    InstallState *state = calloc(1, sizeof(*state));
    if (!state) return fail(out, size, "Out of memory", 0);
    /* One at a time: a double click must find the first one's slot. */
    pthread_mutex_lock(&install_mutex);
    int rc = install(&request, repo, state, out, size);
    pthread_mutex_unlock(&install_mutex);
    free(state);
    return rc;
}
