#ifndef UNZIP_H
#define UNZIP_H

#include <stddef.h>

/* No member may expand beyond this, whatever limit the caller passes: the
 * payload is inflated in memory. */
#define UNZIP_MAX_PAYLOAD ((size_t)128 * 1024 * 1024)

/* Extract exactly one payload (.elf/.bin) from a ZIP release asset.
 *
 * member: case-insensitive full path, base name or '*' glob (matched against
 * the base name, or the full path when it contains a '/') of the wanted file.
 * NULL or "" accepts the archive's only .elf/.bin; when there are several, the
 * error names them. Directories are ignored and member paths are never used on
 * disk: the bytes go only to out_path, through a temporary sibling that is
 * renamed once the member's CRC-32 and size are verified. Stored and deflate
 * members only; encrypted, multi-disk, ZIP64, overlapping and oversized
 * (> limit) archives are rejected, as are absolute and ".." member paths.
 *
 * name receives the member's base name as stored in the archive. It has no '/',
 * '\\' or control characters but is otherwise untrusted.
 * Returns 0, or -1 with a short reason in error (out_path removed). */
int unzip_payload(const char *zip_path, const char *member, const char *out_path,
                  size_t limit, char *name, size_t name_size,
                  char *error, size_t error_size);

#endif
