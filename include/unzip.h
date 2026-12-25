#ifndef UNZIP_H
#define UNZIP_H

#include <stddef.h>

/* Extract exactly one payload from a ZIP release asset.
 *
 * member: case-insensitive base name or '*' glob of the wanted file, or ""
 * to accept the archive's only .elf/.bin. Directories are ignored and member
 * paths are never used on disk: the bytes go only to out_path. The member's
 * CRC-32 and size are verified. Stored and deflate members only; encrypted,
 * multi-disk, ZIP64 and oversized (> limit) members are rejected.
 * Returns 0, or -1 with a short reason in error (out_path removed). */
int unzip_payload(const char *zip_path, const char *member, const char *out_path,
                  size_t limit, char *name, size_t name_size,
                  char *error, size_t error_size);

#endif
