/* Runs the actual ZIP extractor on files, or on a deterministic stream of
 * mutated archives, and checks what it leaves on disk. */
#include <dirent.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include "unzip.h"

#define CHECK(x) do { if (!(x)) { fprintf(stderr, "FAIL %d: %s\n", __LINE__, #x); exit(1); } } while (0)

static uint64_t state;
static uint32_t rnd(uint32_t bound) {
    state ^= state << 13; state ^= state >> 7; state ^= state << 17;
    return (uint32_t)(state >> 32) % bound;
}
static unsigned char *slurp(const char *path, size_t *size) {
    FILE *f = fopen(path, "rb"); CHECK(f);
    fseek(f, 0, SEEK_END); *size = (size_t)ftell(f); rewind(f);
    unsigned char *data = malloc(*size + 1); CHECK(data);
    CHECK(fread(data, 1, *size, f) == *size); fclose(f);
    return data;
}
static int files_in(const char *dir) {
    DIR *d = opendir(dir); CHECK(d);
    int n = 0;
    for (struct dirent *e; (e = readdir(d));) n += e->d_name[0] != '.' || (strcmp(e->d_name, ".") && strcmp(e->d_name, ".."));
    closedir(d);
    return n;
}

static size_t mutate(unsigned char *data, size_t size, size_t capacity) {
    static const uint32_t values[] = { 0, 1, 0x7fffffff, 0x80000000u, 0xfffffffeu, 0xffffffffu, 0xffff, 0x10000, 22, 46 };
    int rounds = 1 + (int)rnd(5);
    while (rounds-- && size > 8) {
        /* Most edits go to the directory at the end, where the parser lives. */
        size_t window = rnd(3) && size > 160 ? 160 : size, at = size - window + rnd((uint32_t)window);
        switch (rnd(7)) {
        case 0: data[at] ^= (unsigned char)(1u << rnd(8)); break;
        case 1: data[at] = (unsigned char)rnd(256); break;
        case 2: { uint32_t v = values[rnd(10)]; if (at + 4 <= size) memcpy(data + at, &v, 4); break; }
        case 3: { uint32_t v = rnd((uint32_t)size + 64); if (at + 4 <= size) memcpy(data + at, &v, 4); break; }
        case 4: { uint16_t v = (uint16_t)values[rnd(10)]; if (at + 2 <= size) memcpy(data + at, &v, 2); break; }
        case 5: if (!rnd(4)) size = 1 + rnd((uint32_t)size); break;
        default: {
            size_t n = 1 + rnd(40);
            if (at + n > size || size + n > capacity) break;
            if (rnd(2)) { memmove(data + at + n, data + at, size - at); size += n; }
            else { memmove(data + at, data + at + n, size - at - n); size -= n; }
        } }
    }
    return size;
}

int main(int argc, char **argv) {
    char name[256], error[256];
    if (argc == 2 && !strcmp(argv[1], "extract")) {
        /* stdin: zip|member|out|limit per line */
        char line[4096], *field[4];
        while (fgets(line, sizeof(line), stdin)) {
            line[strcspn(line, "\n")] = 0;
            char *p = line;
            for (int i = 0; i < 4; i++) {
                field[i] = p;
                if (i < 3) { p = strchr(p, '|'); CHECK(p); *p++ = 0; }
            }
            int rc = unzip_payload(field[0], !strcmp(field[1], "NULL") ? NULL : field[1], field[2],
                                   strtoull(field[3], NULL, 10), name, sizeof(name), error, sizeof(error));
            CHECK(rc ? error[0] && !name[0] : !error[0]);
            printf("%d|%s|%s\n", rc, name, error);
        }
        return 0;
    }
    if (argc == 2 && !strcmp(argv[1], "arguments")) {
        char tiny[3];
        CHECK(unzip_payload(NULL, NULL, "x", 1, NULL, 0, NULL, 0) == -1);
        CHECK(unzip_payload("missing", NULL, "x", 1, name, sizeof(name), tiny, sizeof(tiny)) == -1);
        CHECK(strlen(tiny) == 2);
        return 0;
    }
    /* fuzz <first> <iterations> <empty work dir> <seed.zip>... */
    CHECK(argc > 5 && !strcmp(argv[1], "fuzz"));
    int first = atoi(argv[2]), iterations = atoi(argv[3]), accepted = 0, rejected = 0;
    char zip[1024], out[1024];
    snprintf(zip, sizeof(zip), "%s/in.zip", argv[4]); snprintf(out, sizeof(out), "%s/out", argv[4]);
    for (int i = first; i < first + iterations; i++) {
        state = 0x9e3779b97f4a7c15ull * (uint64_t)(i + 1);
        size_t size, capacity;
        unsigned char *seed = slurp(argv[5 + i % (argc - 5)], &size);
        capacity = size + 256;
        unsigned char *data = malloc(capacity); CHECK(data);
        memcpy(data, seed, size); free(seed);
        size = mutate(data, size, capacity);
        FILE *f = fopen(zip, "wb"); CHECK(f);
        CHECK(fwrite(data, 1, size, f) == size && !fclose(f)); free(data);
        static const char *members[] = { "", "tool.elf", "*.elf", "dir/tool.elf" };
        int rc = unzip_payload(zip, members[rnd(4)], out, 1 << 20, name, sizeof(name), error, sizeof(error));
        struct stat st;
        if (!rc) {
            CHECK(!stat(out, &st) && st.st_size > 0 && st.st_size <= 1 << 20);
            CHECK(name[0] && !strpbrk(name, "/\\") && name[0] != '.' && !error[0]);
            CHECK(!remove(out)); accepted++;
        } else { CHECK(rc == -1 && error[0] && !name[0]); rejected++; }
        CHECK(files_in(argv[4]) == 1); /* only in.zip */
    }
    printf("%d accepted, %d rejected\n", accepted, rejected);
    CHECK(accepted > iterations / 100 && rejected > iterations / 4);
    return 0;
}
