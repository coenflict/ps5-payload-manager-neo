#ifndef UPSTREAM_H
#define UPSTREAM_H

#include <stdbool.h>
#include <stddef.h>

#include "firmware.h"

/* Release lookup directly from a payload maintainer's forge, used ahead of
 * (and cross-checked against) curated catalogs. GitHub and Gitea/Forgejo
 * release APIs share the fields used here. */

enum { UPSTREAM_NONE = 0, UPSTREAM_GITHUB = 1, UPSTREAM_GITEA = 2 };

typedef struct UpstreamSpec {
    int kind;
    char base[256];      /* Gitea: scheme://host[:port]; unused for GitHub */
    char owner[100];
    char repo[100];
    char pattern[256];   /* case-insensitive asset glob; '*' is the only wildcard */
    char require[128];   /* optional case-insensitive substring of the asset name */
    int by_date;         /* newest = latest publish time instead of highest version */
} UpstreamSpec;

typedef struct UpstreamAsset {
    char name[256];
    char url[1024];
    char sha256[65];     /* published digest, lower-case hex; empty when absent */
    long long size;      /* 0 when not published */
} UpstreamAsset;

#define UPSTREAM_MAX_ASSETS 32

/* About 45 KB because of the asset list: prefer the heap on small stacks. */
typedef struct UpstreamRelease {
    char tag[64];
    char published[32];  /* full published_at timestamp; its first 10 characters are the date */
    int prerelease;      /* flagged by the maintainer or recognisable from the tag */
    FirmwareRange fw;    /* stated by this release's own title and notes; 0/0 when they don't say */
    /* The asset matching the spec (upstream_check, upstream_select_release). */
    char asset_name[256];
    char asset_url[1024];
    char sha256[65];
    long long size;
    /* Every .elf, .bin and .zip asset (upstream_inspect only). */
    UpstreamAsset assets[UPSTREAM_MAX_ASSETS];
    int asset_count;
} UpstreamRelease;

#ifndef PLDMGR_GITHUB_API
#define PLDMGR_GITHUB_API "https://api.github.com"
#endif

/* Parse "owner/repo", "github.com/owner/repo" or a forge URL such as
 * https://host/owner/repo/releases[/download/...]. Returns 0 or -1. */
int upstream_parse_repo(const char *text, UpstreamSpec *spec);

/* Derive an asset glob from a known asset file name and the version it was
 * released as: the last occurrence of the version becomes '*'. Archives and
 * non-payload extensions return -1. */
int upstream_derive_pattern(const char *asset_url_or_name, const char *version,
                            char *out, size_t size);

/* The same for a catalog's upstream .zip asset (-1 for anything else). */
int upstream_derive_archive_pattern(const char *asset_url_or_name, const char *version,
                                    char *out, size_t size);
int upstream_archive_name(const char *name); /* nonzero for *.zip */

int upstream_glob_match(const char *pattern, const char *name);

int upstream_api_url(const UpstreamSpec *spec, char *out, size_t size);

int upstream_same_repo(const UpstreamSpec *a, const UpstreamSpec *b);
/* Release page of the repository, "https://github.com/owner/repo/releases". */
int upstream_releases_url(const UpstreamSpec *spec, char *out, size_t size);
/* Whether url is a page or download below this repository. */
int upstream_url_in_repo(const UpstreamSpec *spec, const char *url);

/* Compare two release timestamps (RFC 3339, offsets honoured): <0, 0 or >0.
 * A missing or unreadable one is older than any other. */
int upstream_time_compare(const char *a, const char *b);

/* Select the newest non-draft release (stable unless allowed) that carries
 * exactly one payload asset matching the spec. Newest is the highest version,
 * or the latest publish time with spec->by_date. A .zip asset only counts when
 * no .elf/.bin asset matches.
 * Returns 0 when found, 1 when none qualifies, -1 for malformed input. */
int upstream_select_release(const char *json, size_t size, const UpstreamSpec *spec,
                            int allow_prerelease, UpstreamRelease *out);

enum {
    UPSTREAM_OK = 0,          /* release selected */
    UPSTREAM_NO_RELEASE = 1,  /* response valid, nothing qualifies */
    UPSTREAM_ERROR = -1,      /* network/HTTP/parse failure */
    UPSTREAM_RATE_LIMITED = -2
};

/* Look up the newest qualifying release. Responses are cached under
 * cache_dir with their ETag: within max_age seconds the cache is used without
 * a request, afterwards a conditional request is made (a 304 does not count
 * against GitHub's rate limit). A stale cache is used when the network fails
 * and *from_cache is set. */
int upstream_check(const UpstreamSpec *spec, int allow_prerelease, long max_age,
                   const char *cache_dir, UpstreamRelease *out, int *from_cache,
                   char *error, size_t error_size);

/* Find a published release in the list the last upstream_check or
 * upstream_inspect of this repository cached (never uses the network): by tag,
 * or else by the SHA-256 or download URL of one of its payload assets, which
 * is then the selected asset in out. Any criterion may be NULL or empty.
 * Returns 0, or -1 when the list doesn't have it. */
int upstream_lookup(const UpstreamSpec *spec, const char *cache_dir, const char *tag,
                    const char *sha256, const char *url, UpstreamRelease *out);

/* Make the next upstream_check ask the server, whatever max_age says. */
void upstream_expire(const UpstreamSpec *spec, const char *cache_dir);

/* What a repository offers right now, for showing it to the user before a
 * payload is installed from it: its most recently published release (stable
 * unless prerelease is set) that has at least one payload asset, with all of
 * those assets. repo takes anything upstream_parse_repo accepts. Answers are
 * cached for a minute. Returns the codes above; error receives one readable
 * sentence whenever the result isn't UPSTREAM_OK. */
int upstream_inspect(const char *repo, bool prerelease, UpstreamRelease *out,
                     char *error, size_t error_size);

/* Tag names with alpha/beta/rc/pre/dev/test/... words are prereleases even
 * when the release is not flagged; "2.5B"-style suffixes are not. */
int upstream_version_is_prerelease(const char *version);

/* Major component used to gate potentially breaking updates; -1 when the
 * version has no leading number or looks like a build number/date. */
long upstream_major_version(const char *version);

#endif
