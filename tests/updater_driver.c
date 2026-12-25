/* Drives the actual updater, upstream resolver, boot guard and release channel
 * against a local HTTP fixture. Only the network-presence probe is replaced. */
#include <stdarg.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
#include <unistd.h>
#include <fcntl.h>
#include <netdb.h>
#include <stdatomic.h>
#include "pldmgr.h"
#include "config.h"
#include "updater.h"
#include "upstream.h"
#include "boot_guard.h"
#include "channel.h"
#include "json_helpers.h"
#include "slot.h"
#include "sources.h"
#include "firmware.h"
#include "update_policy.h"

#define CHECK(x) do { if (!(x)) { fprintf(stderr, "FAIL %d: %s\n", __LINE__, #x); exit(1); } } while (0)

void pldmgr_log(const char *fmt, ...) {
    if (!getenv("UPDATER_VERBOSE")) return;
    va_list args; va_start(args, fmt); vfprintf(stderr, fmt, args); va_end(args);
}
void pldmgr_notify(const char *fmt, ...) { (void)fmt; }
int pldmgr_autoload_update_config_entry(const char *old_key, const char *new_key) {
    return config_update_list_entry(AUTOLOAD_CONFIG_PATH, old_key, new_key);
}
int updater_test_ip(char *buf, size_t size) {
    if (getenv("UPDATER_OFFLINE")) return -1;
    snprintf(buf, size, "192.0.2.10");
    return 0;
}

/* Boot time and DNS under test control: DNS is dead (or hangs) while the file named by
 * UPDATER_DNS_DEAD (UPDATER_DNS_HANG) exists. */
long boot_guard_boot_time(void) { return getenv("GUARD_BOOT") ? atol(getenv("GUARD_BOOT")) : 0; }
static atomic_int lookups;
int updater_test_getaddrinfo(const char *node, const char *service, const struct addrinfo *hints, struct addrinfo **out) {
    const char *dead = getenv("UPDATER_DNS_DEAD"), *hang = getenv("UPDATER_DNS_HANG");
    lookups++;
    if (hang && !access(hang, F_OK)) { sleep(4); return EAI_AGAIN; }
    if (dead && !access(dead, F_OK)) return EAI_FAIL;
    return getaddrinfo(node, service, hints, out);
}

static long long now_ms(void) {
    struct timespec t; clock_gettime(CLOCK_MONOTONIC, &t);
    return (long long)t.tv_sec * 1000 + t.tv_nsec / 1000000;
}
static int never_cancelled(void *context) { (void)context; return 0; }

static void print_status(void) {
    char *buf = malloc(1 << 20);
    CHECK(buf);
    CHECK(updater_status_json(buf, 1 << 20) > 0);
    printf("%s", buf);
    free(buf);
}

int firmware_console(void) { const char *fw = getenv("UPDATER_FW"); return fw ? atoi(fw) : 0; }

/* Stands in for src/unzip.c while that is a placeholder: stored members only. */
int updater_test_unzip(const char *zip_path, const char *member, const char *out_path, size_t limit,
                       char *name, size_t name_size, char *error, size_t error_size) {
    char *data = NULL; size_t size = 0;
    int found = 0;
    (void)limit;
    remove(out_path);
    CHECK(!read_file_text(zip_path, &data, &size));
    for (size_t at = 0; at + 30 < size && !memcmp(data + at, "PK\3\4", 4);) {
        const unsigned char *h = (const unsigned char *)data + at;
        size_t length = h[18] | h[19] << 8 | h[20] << 16, name_length = h[26] | h[27] << 8;
        char leaf[256];
        snprintf(leaf, sizeof(leaf), "%.*s", (int)name_length, data + at + 30);
        const char *ext = strrchr(leaf, '.');
        at += 30 + name_length + (h[28] | h[29] << 8);
        if (ext && !strcmp(ext, ".elf") && (!member[0] || upstream_glob_match(member, leaf)) && !found++) {
            snprintf(name, name_size, "%s", leaf);
            CHECK(!write_file_text(out_path, data + at, length));
        }
        at += length;
    }
    free(data);
    if (found == 1) return 0;
    remove(out_path);
    snprintf(error, error_size, "%s", found ? "several payloads inside" : "no payload inside");
    return -1;
}

static const char *gate_name(UpdateGate gate) {
    static const char *names[] = { "allow", "pinned", "off", "held", "incompatible" };
    return names[gate];
}

/* gate <slot> <version> <source> <fw_min> <fw_max> <description>: UI verdict, API verdict, API reason */
static void gate(char **argv) {
    SlotMeta *meta = calloc(1, sizeof(*meta));
    RepoPayload *entry = calloc(1, sizeof(*entry));
    char dir[640], reason[256];
    CHECK(meta && entry);
    snprintf(dir, sizeof(dir), "%s/%s", PAYLOADS_STORAGE_DIR, argv[0]);
    CHECK(argv[0][0] == '-' || !slot_read_meta(dir, meta));
    snprintf(entry->version, sizeof(entry->version), "%s", argv[1]);
    snprintf(entry->source, sizeof(entry->source), "%s", argv[2]);
    entry->fw_min = atoi(argv[3]); entry->fw_max = atoi(argv[4]);
    snprintf(entry->description, sizeof(entry->description), "%s", argv[5]);
    const SlotMeta *installed = argv[0][0] == '-' ? NULL : meta;
    UpdateGate ui = update_policy_gate(installed, entry, 0, NULL, 0);
    UpdateGate api = update_policy_gate(installed, entry, 1, reason, sizeof(reason));
    printf("%s|%s|%s\n", gate_name(ui), gate_name(api), reason);
    free(meta); free(entry);
}

/* pass [entry...]: boot pass; each entry is waited for like autoload would. */
static void pass(int argc, char **argv, int manual) {
    CHECK(manual ? updater_check_now() == 0 : updater_start(1) == 0);
    for (int i = 0; i < argc; i++) {
        char key[128];
        long long begin = now_ms();
        int rc = updater_wait_entry(argv[i], key, sizeof(key), never_cancelled, NULL);
        fprintf(stderr, "WAIT %s -> %s rc=%d ms=%lld\n", argv[i], key, rc, now_ms() - begin);
    }
    /* Join the pass so results and files are final. */
    char *buf = malloc(1 << 20);
    SlotMeta *slots = NULL; size_t count = 0;
    RepoPayload *entry = calloc(1, sizeof(*entry));
    CHECK(buf && entry && !slot_list_all(&slots, &count));
    snprintf(entry->version, sizeof(entry->version), "v99");
    long long end = now_ms() + 30000;
    for (;;) {
        /* Other threads ask the gate while the worker decides and installs. */
        char reason[256];
        for (size_t i = 0; i < count; i++) update_policy_gate(&slots[i], entry, 1, reason, sizeof(reason));
        CHECK(updater_status_json(buf, 1 << 20) > 0);
        if (strstr(buf, "\"running\":false")) break;
        CHECK(now_ms() < end);
        usleep(20000);
    }
    free(buf); free(entry);
    slot_free_all(slots);
    updater_stop();
    print_status();
}

static int pass_running(void) {
    char *buf = malloc(1 << 20);
    CHECK(buf && updater_status_json(buf, 1 << 20) > 0);
    int running = strstr(buf, "\"running\":true") != NULL;
    free(buf);
    return running;
}
static void tick_for(int ms, int autoload_active) {
    for (long long end = now_ms() + ms; now_ms() < end; usleep(5000)) updater_tick(autoload_active);
}
/* retry <entry> <dns-file> <recovers>: boot without DNS, sequence, then the main loop. */
static void retry(char **argv) {
    char key[128];
    long long begin = now_ms();
    CHECK(updater_start(1) == 0);
    int rc = updater_wait_entry(argv[0], key, sizeof(key), never_cancelled, NULL);
    printf("WAIT rc=%d ms=%lld\n", rc, now_ms() - begin);
    while (pass_running()) usleep(5000);
    int boot_lookups = lookups;
    tick_for(400, 1);
    CHECK(lookups == boot_lookups); /* never while the sequence runs */
    if (atoi(argv[2])) CHECK(!unlink(argv[1]));
    tick_for(2500, 0);              /* delays 25, 150 and 600 ms, then 3 s */
    while (pass_running()) usleep(5000);
    printf("LOOKUPS %d\n", lookups - boot_lookups);
    updater_stop();
    print_status();
}

int main(int argc, char **argv) {
    CHECK(argc >= 2);
    CHECK(!ensure_dir_recursive(BASE_DATA_DIR));
    const char *cmd = argv[1];
    if (!strcmp(cmd, "pass")) pass(argc - 2, argv + 2, 0);
    else if (!strcmp(cmd, "manual")) pass(argc - 2, argv + 2, 1);
    else if (!strcmp(cmd, "status")) print_status();
    else if (!strcmp(cmd, "settings")) printf("%d\n", updater_settings_json(argv[2]));
    else if (!strcmp(cmd, "apply") || !strcmp(cmd, "rollback")) {
        char out[1024];
        if (!strcmp(cmd, "apply")) pass(0, NULL, 1); /* candidates come from a pass */
        int rc = !strcmp(cmd, "apply") ? updater_apply(argv[2], argc > 3 && !strcmp(argv[3], "force"), out, sizeof(out)) : updater_rollback(argv[2], out, sizeof(out));
        printf("\nRESULT %d %s\n", rc, out);
    } else if (!strcmp(cmd, "gate")) { CHECK(argc == 8); gate(argv + 2);
    } else if (!strcmp(cmd, "settings-apply")) {
        /* An offer from before the settings changed. */
        char out[1024];
        pass(0, NULL, 1);
        CHECK(!updater_settings_json(argv[3]));
        printf("\nRESULT %d %s\n", updater_apply(argv[2], 1, out, sizeof(out)), out);
    } else if (!strcmp(cmd, "install")) { /* install <source> <id> [replaced slot]: a click in Get Payloads */
        char out[4096];
        int rc = sources_repo_install(argv[2], argv[3], argc > 4 ? "replace" : NULL, argc > 4 ? argv[4] : NULL, 0, out, sizeof(out));
        printf("RESULT %d %s\n", rc, out);
    } else if (!strcmp(cmd, "retry")) retry(argv + 2);
    else if (!strcmp(cmd, "guard-boot")) { /* a start that launches the slot; the console goes down right after */
        printf("%d\n", boot_guard_evaluate(atoi(argv[2])));
        boot_guard_launching(argv[3]);
    }
    else if (!strcmp(cmd, "handoff")) {
        char path[1024], version[64];
        int found = channel_select_handoff(path, sizeof(path), version, sizeof(version));
        printf("%d %s %s\n", found, found ? version : "-", found ? path : "-");
    } else if (!strcmp(cmd, "attempt")) channel_record_attempt(argv[2]);
    else if (!strcmp(cmd, "healthy")) channel_mark_healthy();
    else if (!strcmp(cmd, "channel-check")) {
        channel_check_update(0);
        ChannelStatus s; channel_status(&s);
        printf("%s|%s|%s|%s|%d\n", s.state, s.latest, s.pending, s.message, s.official);
    } else if (!strcmp(cmd, "fd-matches")) {
        int fd = open(argv[2], O_RDONLY);
        CHECK(fd >= 0);
        printf("%d\n", channel_fd_matches(fd));
        close(fd);
    } else if (!strcmp(cmd, "parse")) {
        UpstreamSpec spec = {0};
        int rc = upstream_parse_repo(argv[2], &spec);
        printf("%d %d %s %s %s\n", rc, spec.kind, spec.owner[0] ? spec.owner : "-", spec.repo[0] ? spec.repo : "-", spec.base[0] ? spec.base : "-");
    } else if (!strcmp(cmd, "derive")) {
        char out[256];
        int rc = upstream_derive_pattern(argv[2], argv[3], out, sizeof(out));
        printf("%d %s\n", rc, rc ? "-" : out);
    } else if (!strcmp(cmd, "glob")) printf("%d\n", upstream_glob_match(argv[2], argv[3]));
    else if (!strcmp(cmd, "major")) printf("%ld\n", upstream_major_version(argv[2]));
    else if (!strcmp(cmd, "prerelease")) printf("%d\n", upstream_version_is_prerelease(argv[2]));
    else if (!strcmp(cmd, "select")) {
        char *json = NULL; size_t size = 0;
        CHECK(!read_file_text(argv[2], &json, &size));
        UpstreamSpec spec = {0};
        snprintf(spec.pattern, sizeof(spec.pattern), "%s", argv[3]);
        if (argc > 4) snprintf(spec.require, sizeof(spec.require), "%s", argv[4]);
        UpstreamRelease release;
        int rc = upstream_select_release(json, size, &spec, argc > 5 && !strcmp(argv[5], "pre"), &release);
        printf("%d %s %s %s\n", rc, rc ? "-" : release.tag, rc ? "-" : release.asset_name, rc || !release.sha256[0] ? "-" : release.sha256);
        free(json);
    } else if (!strcmp(cmd, "inspect")) {
        UpstreamRelease *release = malloc(sizeof(*release));
        CHECK(release);
        char error[160] = "";
        int rc = upstream_inspect(argv[2], argc > 3 && !strcmp(argv[3], "pre"), release, error, sizeof(error));
        printf("%d|%s|%s|%s|%d|%d-%d", rc, error, release->tag, release->published, release->prerelease, release->fw.min, release->fw.max);
        for (int i = 0; i < release->asset_count; i++)
            printf("|%s,%lld,%s", release->assets[i].name, release->assets[i].size, release->assets[i].sha256[0] ? release->assets[i].sha256 : "-");
        printf("\n");
        free(release);
    } else if (!strcmp(cmd, "time")) printf("%d\n", upstream_time_compare(argv[2], argv[3]));
    else return 2;
    return 0;
}
