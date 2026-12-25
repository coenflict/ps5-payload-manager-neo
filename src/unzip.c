#include "unzip.h"

#include <stdio.h>

/* Placeholder until the extractor lands; every archive is rejected. */
int unzip_payload(const char *zip_path, const char *member, const char *out_path,
                  size_t limit, char *name, size_t name_size,
                  char *error, size_t error_size) {
    (void)zip_path; (void)member; (void)limit;
    if (name && name_size) name[0] = 0;
    if (error && error_size) snprintf(error, error_size, "Archives are not supported");
    if (out_path) remove(out_path);
    return -1;
}
