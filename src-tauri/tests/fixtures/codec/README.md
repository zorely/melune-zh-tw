# Codec decode test fixtures

0.5 s stereo 440 Hz sine files with embedded cover art + ©lyr lyrics
(`第一行歌詞測試 / 第二行 lyric line`), generated with ffmpeg:

```sh
DURATION=0.5 scripts/generate-codec-test-fixtures.sh src-tauri/tests/fixtures/codec
python3 scripts/inject-itunes-purchase-atoms.py \
  src-tauri/tests/fixtures/codec/aac-lc-44100-256k.m4a \
  src-tauri/tests/fixtures/codec/aac-itunes-purchase.m4a
```

The default (2 s) script output is for manual / Android device playback
checks and is not committed. HE-AAC is skipped unless the local ffmpeg has
libfdk_aac (the native AAC encoder is LC-only) — HE-AAC is untested.

| File | Codec | Spec | Notes |
| --- | --- | --- | --- |
| alac-44100-16.m4a | ALAC | 44.1 kHz / 16-bit | lossless, no Hi-Res badge |
| alac-48000-24.m4a | ALAC | 48 kHz / 24-bit | Hi-Res badge expected |
| alac-96000-24.m4a | ALAC | 96 kHz / 24-bit | Hi-Res badge expected; stsd rate field truncates, cookie rate is authoritative |
| aac-lc-44100-256k.m4a | AAC-LC | 44.1 kHz / 256 kbps | lossy, never Hi-Res |
| aac-lc-48000-256k.m4a | AAC-LC | 48 kHz / 256 kbps | lossy, never Hi-Res |
| aac-itunes-purchase.m4a | AAC-LC | 44.1 kHz / 256 kbps | synthetic cnID/atID/plID/sfID/apID/purd atoms (dummy values); purchase evidence only, NOT Apple Digital Master |
| eac3-51.m4a | E-AC-3 | 48 kHz / 5.1 / 448 kbps | plain surround, dec3 without JOC — NOT Dolby Atmos |

Boundaries:

- iTunes purchase atoms prove store origin only. `isMasteredForItunes`
  (Apple Digital Master) is an Apple Music Catalog API field; no ADM file
  atom is publicly documented, so ADM is claimed only on an explicit
  in-file marker name, never from AAC + purchase atoms.
- Dolby Atmos is claimed only with ETSI TS 103 420 JOC evidence in the
  `dec3` box (flag + complexity index 1–16). No real Atmos file was
  available; the JOC case is covered by constructed-dec3 unit tests.
- Online Apple Music FairPlay streams cannot be played; only local files
  the user already has are supported.
