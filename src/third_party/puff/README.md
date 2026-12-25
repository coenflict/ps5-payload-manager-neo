# puff

Mark Adler's small inflate, unmodified, from
[madler/zlib](https://github.com/madler/zlib) tag `v1.3.1`, `contrib/puff`.
zlib licence; the full text is in `puff.h`.

    sha256  5b9d75aeb5baf3575415bc6ade3f2a02e50b6b971b3f8b4fda2b03543bc6e52f  puff.c
    sha256  969b7be2a930db0cdcb19b0e5b29ae6741f5a8f663b6dba6d647e12ec60cfa8e  puff.h

`src/unzip.c` includes `puff.c`, so it is not a separate entry in the Makefile
or in the test link lists.
