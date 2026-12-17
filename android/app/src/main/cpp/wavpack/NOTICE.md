# Vendored WavPack decoder (decode-only subset)

- Upstream: https://github.com/dbry/WavPack (official WavPack library, David Bryant)
- Version: 5.9.0, tag `5.9.0`, commit `5803634a030e2a11dba602ba057b89cc34486c67`
- License: BSD-3-Clause (see `LICENSE`, upstream `COPYING` verbatim)
- Website: https://www.wavpack.com/

Only the files needed to *decode* are vendored, unmodified:

- `include/wavpack.h` (public API)
- `src/common_utils.c`, `src/decorr_utils.c`, `src/entropy_utils.c`,
  `src/extra1.c`, `src/extra2.c`, `src/open_raw.c`, `src/open_utils.c`,
  `src/read_words.c`, `src/tag_utils.c`, `src/tags.c`, `src/unpack.c`,
  `src/unpack_floats.c`, `src/unpack_utils.c`, `src/write_words.c`
  (the last three groups are link-time dependencies of the decoder:
  hybrid-mode word scanning and tag helpers referenced by
  `common_utils.c` / `open_utils.c`; no encoder entry point is exposed
  by our JNI layer)
- `src/wavpack_local.h`, `src/wavpack_version.h`, `src/decorr_tables.h`

Deliberately not vendored / not enabled:

- Encoder sources (`pack*.c`, `open_filename.c`, CLI programs, plugins)
- `ENABLE_LEGACY` (pre-4.0 WavPack files, `unpack3*.c`) — unsupported
- `ENABLE_DSD` (DSD-in-WavPack, `pack_dsd.c` / `unpack_dsd.c`) — unsupported
- `ENABLE_THREADS` — single-threaded decode
- Assembly optimizations — portable C only

`wavpack_jni.c` in this directory is original 迷音 code (not upstream):
it exposes one block-segment decode call over `WavpackOpenRawDecoder`.
