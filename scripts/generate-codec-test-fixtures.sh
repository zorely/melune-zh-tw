#!/usr/bin/env bash
# Generate the ALAC / AAC decode test matrix (440 Hz stereo sine, known duration,
# embedded cover art + ©lyr lyrics) with ffmpeg.
#
# Usage:
#   scripts/generate-codec-test-fixtures.sh [output-dir]
#   DURATION=0.5 scripts/generate-codec-test-fixtures.sh src-tauri/tests/fixtures/codec
#
# The committed fixtures under src-tauri/tests/fixtures/codec are the DURATION=0.5
# set (small enough for the repo; ffmpeg's ALAC encoder compresses 24-bit sine
# poorly, so 2 s hi-res files would be ~0.5 MB each). The default 2 s set is for
# manual / Android device playback checks and is not committed.
#
# HE-AAC needs libfdk_aac (ffmpeg's native AAC encoder is LC-only); when it is
# unavailable the script says so and skips that file instead of faking one.
set -euo pipefail

OUT_DIR="${1:-/tmp/miyin-codec-matrix}"
DURATION="${DURATION:-2}"
mkdir -p "$OUT_DIR"

command -v ffmpeg >/dev/null || { echo "ffmpeg not found in PATH" >&2; exit 1; }

COVER="$OUT_DIR/.cover.png"
ffmpeg -v error -y -f lavfi -i color=c=0x3366cc:s=64x64 -frames:v 1 "$COVER"

gen() {
  local name="$1" sample_rate="$2" codec="$3"; shift 3
  ffmpeg -v error -y \
    -f lavfi -i "sine=frequency=440:sample_rate=${sample_rate}:duration=${DURATION}" \
    -i "$COVER" \
    -map 0:a -map 1:v \
    -c:a "$codec" "$@" -ac 2 \
    -c:v png -disposition:v attached_pic \
    -metadata title="Miyin Codec Test ${name}" \
    -metadata artist="Miyin Test" \
    -metadata lyrics="第一行歌詞測試
第二行 lyric line" \
    "$OUT_DIR/${name}.m4a"
  echo "generated $OUT_DIR/${name}.m4a"
}

gen alac-44100-16    44100 alac -sample_fmt s16p
gen alac-48000-24    48000 alac -sample_fmt s32p -bits_per_raw_sample 24
gen alac-96000-24    96000 alac -sample_fmt s32p -bits_per_raw_sample 24
gen aac-lc-44100-256k 44100 aac -b:a 256k -profile:a aac_low
gen aac-lc-48000-256k 48000 aac -b:a 256k -profile:a aac_low

if ffmpeg -hide_banner -encoders 2>/dev/null | grep -q libfdk_aac; then
  gen he-aac-44100-64k 44100 libfdk_aac -b:a 64k -profile:a aac_he
else
  echo "SKIP he-aac: libfdk_aac not available in this ffmpeg (native aac is LC-only); HE-AAC untested"
fi

# E-AC-3 5.1 in MP4 (plain surround, no JOC/Atmos): the ipod muxer rejects
# eac3, so force the mp4 muxer. Also a raw .eac3 for extension-path checks.
ffmpeg -v error -y -f lavfi -i "sine=frequency=440:sample_rate=48000:duration=${DURATION}" \
  -filter_complex "[0:a]pan=5.1|c0=c0|c1=c0|c2=c0|c3=c0|c4=c0|c5=c0[a]" -map "[a]" \
  -c:a eac3 -b:a 448k -f mp4 "$OUT_DIR/eac3-51.m4a"
echo "generated $OUT_DIR/eac3-51.m4a"
ffmpeg -v error -y -f lavfi -i "sine=frequency=440:sample_rate=48000:duration=${DURATION}" \
  -filter_complex "[0:a]pan=5.1|c0=c0|c1=c0|c2=c0|c3=c0|c4=c0|c5=c0[a]" -map "[a]" \
  -c:a eac3 -b:a 448k "$OUT_DIR/eac3-51.eac3"
echo "generated $OUT_DIR/eac3-51.eac3"

rm -f "$COVER"
ls -l "$OUT_DIR"/*.m4a
