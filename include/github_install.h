#ifndef GITHUB_INSTALL_H
#define GITHUB_INSTALL_H

#include <stddef.h>

/* Install a payload straight from a GitHub repository's newest release, and
 * keep following that repository: the result is a local slot pinned to it.
 * repo is "owner/repo" or a github.com URL to a repository or its releases.
 * Both write one JSON object and return 0 on success, -1 otherwise ("ok" is
 * false and "message" says why). They block for as long as the network does,
 * like sources_repo_install(). */

/* What that release offers: {"ok":true,"repo","version","published",
 * "prerelease","fw_min","fw_max","fw","assets":[{"name","size","verified"}]},
 * best guess for this console first. */
int github_inspect_json(const char *repo, int prerelease, char *out, size_t size);

/* request: {"repo","asset","prerelease":bool,"force":bool}. A release whose
 * notes exclude this console's firmware needs force and is otherwise reported
 * with "incompatible":true. Answers {"ok":true,"slot","version"}. */
int github_install_json(const char *request, char *out, size_t size);

#endif
