/**
 * Hi-Res / purchase badge policy (2026-12-15 user request).
 *
 * - Hi-Res badge: only when the ACTUAL decoded/file spec is lossless with
 *   bit depth >= 24. 16-bit never shows; lossy codecs (AAC/MP3/OGG/OPUS/
 *   AC3…) never show, even at 48 kHz. Sample rate / bitrate alone never
 *   qualifies (no 16-bit/96 kHz or high-bitrate false positives).
 * - Purchase badge: "Apple Digital Master" only with file-atom ADM
 *   evidence; otherwise "iTunes 購買" only with purchase-atom evidence.
 *   Detection lives in the codec layer; this module only labels.
 * Badges are self-drawn text (CSS), never official trademark artwork.
 */

export interface AudioSpecLike {
  codec?: string | null;
  /** E-AC-3 JOC evidence carried on the decoded-stream spec (v2.5). */
  isDolbyAtmos?: boolean | null;
  /** File bit depth. Hi-Res is judged on this only, never on output. */
  bitDepth?: number | null;
  sampleRate?: number | null;
  bitrateKbps?: number | null;
  /** Actual output container depth (float = 32, 16-bit = 16, 0 = unknown). */
  outputBitDepth?: number | null;
  outputIsFloat?: boolean | null;
}

const LOSSLESS_CODECS = new Set([
  'FLAC',
  'ALAC',
  'WAV',
  'PCM',
  'AIFF',
  'AIF',
  'APE',
  'WV',
  'WAVPACK',
  'TTA',
  'DSD',
  'DSF',
  'DFF',
]);

export function isLosslessCodec(codec?: string | null): boolean {
  const clean = String(codec || '').trim().toUpperCase();
  if (!clean) return false;
  if (clean.startsWith('DSD')) return true;
  // Container labels that may wrap ALAC are NOT proof of lossless audio.
  return LOSSLESS_CODECS.has(clean);
}

/** True only for lossless audio with actual bit depth >= 24. */
export function isHiResSpec(spec?: AudioSpecLike | null): boolean {
  if (!spec) return false;
  return isLosslessCodec(spec.codec) && Number(spec.bitDepth || 0) >= 24;
}

/**
 * HiFi badge (v2.6.2 user request): lossless audio at exactly 16-bit,
 * any sample rate (16/44.1, 16/48, 16/96 all qualify). Lossy codecs
 * never qualify even when they decode to 16-bit PCM, and an unknown
 * bit depth never qualifies — nothing is guessed.
 */
export function isHiFiSpec(spec?: AudioSpecLike | null): boolean {
  if (!spec) return false;
  return isLosslessCodec(spec.codec) && Number(spec.bitDepth || 0) === 16;
}

/** Title badge kind: HR (24-bit+ lossless) / HiFi (16-bit lossless) / none. */
export function qualityBadgeKind(spec?: AudioSpecLike | null): 'hr' | 'hifi' | null {
  if (isHiResSpec(spec)) return 'hr';
  if (isHiFiSpec(spec)) return 'hifi';
  return null;
}

/** True for AAC-family codec labels from the scanner / decoded stream. */
export function isAacCodec(codec?: string | null): boolean {
  const clean = String(codec || '').trim().toUpperCase();
  return clean === 'AAC' || clean === 'MP4A' || clean.startsWith('AAC-') || clean.startsWith('AAC ');
}

export type TitleBadgeKind = 'master' | 'adm' | 'hr' | 'hifi' | 'aac';

/**
 * 使用者命名標記（v2.8.1）：檔名/標籤含 [E] → Explicit、[C] → Clean、
 * [M] → Apple Master。只認大寫獨立標記 token；歌名文字本身不修改，
 * 標記只用來決定徽章顯示。
 */
export interface TitleMarkers {
  explicit: boolean;
  clean: boolean;
  appleMaster: boolean;
}

const TITLE_MARKER_RE = /(?:^|[\s._\-([\]])(\[E\]|\[C\]|\[M\])(?=$|[\s._\-)\[\]])/g;

export function parseTitleMarkers(
  ...texts: Array<string | null | undefined>
): TitleMarkers {
  const markers: TitleMarkers = { explicit: false, clean: false, appleMaster: false };
  for (const text of texts) {
    if (!text) continue;
    for (const match of String(text).matchAll(TITLE_MARKER_RE)) {
      if (match[1] === '[E]') markers.explicit = true;
      else if (match[1] === '[C]') markers.clean = true;
      else if (match[1] === '[M]') markers.appleMaster = true;
    }
  }
  return markers;
}

/** 標記來源：歌名標籤 + 本地檔名（檔名含標記、標籤沒寫也算）。 */
export function songTitleMarkers(
  song?: { title?: string | null; localFileName?: string | null } | null,
): TitleMarkers {
  return parseTitleMarkers(song?.title, song?.localFileName);
}

/**
 * Apple Digital Master evidence: only the explicit file-marker flag set
 * by the scanner (freeform ADM marker atom / explicit encoder text).
 * iTunes purchase atoms alone never count — a purchased AAC without an
 * ADM marker stays a plain AAC, never upgraded by guessing.
 */
export function hasAppleDigitalMasterEvidence(
  song?: PurchaseEvidenceLike | null,
): boolean {
  // 明確檔案標記，或使用者命名 [M] 標記（v2.8.1 第 18 條）。
  return Boolean(song?.isAppleDigitalMaster) || songTitleMarkers(song).appleMaster;
}

/**
 * Single title-slot badge after the song title (v2.8.1):
 * Apple Digital Master (explicit evidence) wins the slot, then HR,
 * then HiFi, then AAC for lossy AAC tracks (which never show HiFi).
 * Dolby Atmos sits beside this slot, decided separately.
 */
export function titleBadgeKind(
  spec?: AudioSpecLike | null,
  song?: PurchaseEvidenceLike | null,
): TitleBadgeKind | null {
  // [M] 命名標記以標記為準顯示 Apple Master，即使不是 AAC 也顯示。
  if (songTitleMarkers(song).appleMaster) return 'master';
  if (hasAppleDigitalMasterEvidence(song)) return 'adm';
  const quality = qualityBadgeKind(spec);
  if (quality) return quality;
  if (isAacCodec(spec?.codec)) return 'aac';
  return null;
}

function formatKhz(rate: number): string {
  const khz = rate / 1000;
  return `${Number.isInteger(khz) ? khz : khz.toFixed(1)} kHz`;
}

/**
 * Playback spec label, format first, shown exactly once per playback
 * screen (v2.8.1): "FLAC · 24-bit / 48 kHz" for bit-depth formats,
 * "AAC · 256 kbps / 44.1 kHz" for lossy. Only known fields render;
 * nothing is invented from the container or output depth.
 */
export function formatSpecLabel(spec?: AudioSpecLike | null): string {
  if (!spec) return '';
  const rawCodec = String(spec.codec || '').trim().toUpperCase();
  if (rawCodec.startsWith('DSD')) {
    const rate = Number(spec.sampleRate || 0);
    return rate > 0 ? `${rawCodec} · ${formatKhz(rate)}` : rawCodec;
  }
  const codec =
    rawCodec === 'EAC3-JOC' || rawCodec === 'E-AC-3-JOC' || rawCodec === 'EC-3-JOC'
      ? 'E-AC-3'
      : rawCodec === 'MP4A'
        ? 'AAC'
        : rawCodec;
  const bits = Number(spec.bitDepth || 0);
  const rate = Number(spec.sampleRate || 0);
  const kbps = Math.round(Number(spec.bitrateKbps || 0));
  const detail: string[] = [];
  if (bits > 0 && isLosslessCodec(codec)) {
    detail.push(`${bits}-bit`);
    if (rate > 0) detail.push(formatKhz(rate));
  } else {
    if (kbps > 0) detail.push(`${kbps} kbps`);
    if (rate > 0) detail.push(formatKhz(rate));
    if (!detail.length && bits > 0) detail.push(`${bits}-bit`);
  }
  const tail = detail.join(' / ');
  if (codec && tail) return `${codec} · ${tail}`;
  return codec || tail;
}

/** e.g. "24-bit / 96 kHz · ALAC"; empty when no real spec is known. */
export function formatAudioSpecLabel(spec?: AudioSpecLike | null): string {
  if (!spec) return '';
  const codec = String(spec.codec || '').trim().toUpperCase();
  if (codec.startsWith('DSD')) return codec;
  const bits = Number(spec.bitDepth || 0);
  const rate = Number(spec.sampleRate || 0);
  const parts: string[] = [];
  if (bits > 0) parts.push(`${bits}-bit`);
  if (rate > 0) {
    const khz = rate / 1000;
    parts.push(`${Number.isInteger(khz) ? khz : khz.toFixed(1)} kHz`);
  }
  const head = parts.join(' / ');
  if (head && codec) return `${head} · ${codec}`;
  return head || codec;
}

export interface PurchaseEvidenceLike {
  isAppleDigitalMaster?: boolean | null;
  isItunesPurchase?: boolean | null;
  title?: string | null;
  localFileName?: string | null;
}

/**
 * ADM wording requires ADM evidence; purchase evidence alone must never
 * be upgraded to an Apple Digital Master claim.
 */
export function purchaseBadgeLabel(song?: PurchaseEvidenceLike | null): string | null {
  if (!song) return null;
  if (song.isAppleDigitalMaster) return 'Apple Digital Master';
  if (song.isItunesPurchase) return 'iTunes 購買';
  return null;
}

export interface AtmosEvidenceLike {
  /** MP4 ec-3 + JOC evidence from the codec layer; plain E-AC-3 is NOT Atmos. */
  isDolbyAtmos?: boolean | null;
  /** Actual spec label from detection, e.g. "E-AC-3 · 5.1". */
  dolbyAtmosSpec?: string | null;
}

/**
 * JOC evidence can arrive on three carriers: the scanner flag on the song,
 * the detected spec text ("E-AC-3 JOC · 5.1"), or the decoded-stream codec
 * itself — Media3 reports an Atmos stream's mime as audio/eac3-joc, which
 * the native spec mapper surfaces as codec "EAC3-JOC" (v2.5 fix: the
 * playback page showed that label yet no Atmos badge, because the badge
 * only read the song flag, which the local-library plugin may drop when
 * it builds Song objects). Plain E-AC-3 / AC-3 carries none of these and
 * is never upgraded.
 */
export function hasAtmosEvidence(
  song?: AtmosEvidenceLike | null,
  spec?: AudioSpecLike | null,
): boolean {
  if (song?.isDolbyAtmos || spec?.isDolbyAtmos) return true;
  const codec = String(spec?.codec || '').trim().toUpperCase();
  if (codec === 'EAC3-JOC' || codec === 'E-AC-3-JOC' || codec === 'EC-3-JOC') return true;
  const detected = String(song?.dolbyAtmosSpec || '');
  return /\bJOC\b/i.test(detected);
}

/** "Dolby Atmos" only with JOC evidence; otherwise null (never upgrade plain E-AC-3). */
export function atmosBadgeLabel(
  song?: AtmosEvidenceLike | null,
  spec?: AudioSpecLike | null,
): string | null {
  return hasAtmosEvidence(song, spec) ? 'Dolby Atmos' : null;
}

/**
 * Honest surround spec text: Atmos tracks show their detected spec;
 * plain E-AC-3/AC-3 shows only the codec spec, without an Atmos claim.
 */
export function surroundSpecLabel(
  song?: AtmosEvidenceLike | null,
  spec?: AudioSpecLike | null,
): string {
  // v2.6.1: never surface the JOC suffix as display text — the Dolby
  // Atmos badge already says it; spec text keeps only the codec/params.
  const detected = String(song?.dolbyAtmosSpec || '')
    .trim()
    .replace(/\bJOC\b\s*/i, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
  if (detected) return detected;
  const codec = String(spec?.codec || '').trim().toUpperCase();
  if (codec === 'EAC3-JOC' || codec === 'E-AC-3-JOC' || codec === 'EC-3-JOC') return 'E-AC-3';
  if (codec === 'E-AC-3' || codec === 'EC-3' || codec === 'EAC3') return 'E-AC-3';
  if (codec === 'AC-3' || codec === 'AC3') return 'AC-3';
  return '';
}

/**
 * Single spec line for surfaces that show the spec exactly once
 * (landscape deck): "24-bit / 48 kHz · ALAC" for bit-depth formats,
 * "E-AC-3 · 48 kHz · 768 kbps" / "AAC · 48 kHz · 256 kbps" for lossy.
 * No output-container text, no JOC suffix, nothing invented.
 */
export function formatSpecLineLabel(spec?: AudioSpecLike | null): string {
  if (!spec) return '';
  const rawCodec = String(spec.codec || '').trim().toUpperCase();
  if (rawCodec.startsWith('DSD')) return rawCodec;
  const codec =
    rawCodec === 'EAC3-JOC' || rawCodec === 'E-AC-3-JOC' || rawCodec === 'EC-3-JOC'
      ? 'E-AC-3'
      : rawCodec;
  if (Number(spec.bitDepth || 0) > 0) {
    return formatAudioSpecLabel({ ...spec, codec });
  }
  const parts: string[] = [];
  if (codec) parts.push(codec);
  const rate = Number(spec.sampleRate || 0);
  if (rate > 0) {
    const khz = rate / 1000;
    parts.push(`${Number.isInteger(khz) ? khz : khz.toFixed(1)} kHz`);
  }
  const kbps = Math.round(Number(spec.bitrateKbps || 0));
  if (kbps > 0) parts.push(`${kbps} kbps`);
  return parts.join(' · ');
}

export interface AlbumFormatSongLike {
  codec?: string | null;
  isDolbyAtmos?: boolean | null;
}

/**
 * Album/playlist info-line format flags from actual track data:
 * Atmos only with JOC evidence on a track; Lossless only when a track's
 * actual codec is lossless (AAC never counts).
 */
export function albumFormatFlags(songs?: AlbumFormatSongLike[] | null): {
  atmos: boolean;
  lossless: boolean;
} {
  const list = songs || [];
  return {
    atmos: list.some((s) => Boolean(s?.isDolbyAtmos)),
    lossless: list.some((s) => isLosslessCodec(s?.codec)),
  };
}

/**
 * Merge the file-metadata spec (scanner/probe fields carried on the song)
 * with the live decoded-stream spec for display.
 *
 * File metadata wins field by field: the decoded output bit depth is the
 * decoder/DAC output depth (often 16-bit) and must never overwrite a
 * 24-bit file's real depth. For local files the decoded bit depth is not
 * trusted at all — when the file depth is unknown it stays unknown rather
 * than showing a possibly down-converted output depth. Sample rate and
 * bitrate fall back to the decoded stream (lossy codecs have no bit
 * depth; their honest spec is sample rate / bitrate).
 */
export function resolveDisplayAudioSpec(
  fileSpec?: AudioSpecLike | null,
  decodedSpec?: AudioSpecLike | null,
  options?: { isLocal?: boolean },
): AudioSpecLike | null {
  const codec = String(fileSpec?.codec || decodedSpec?.codec || '').trim().toUpperCase();
  const fileBits = Number(fileSpec?.bitDepth || 0);
  const decodedBits = Number(decodedSpec?.bitDepth || 0);
  // v2.5 HR fix: the native spec's bitDepth is the FILE depth (ALAC cookie
  // probe / FLAC streaminfo), not the output container — output depth is
  // reported separately. The old local-file distrust discarded it whenever
  // the Song object arrived without scanner bitDepth (the local-library
  // plugin drops fields), so 24-bit tracks never showed HR. Trust the
  // decoded depth for lossless codecs; lossy codecs have no meaningful
  // bit depth, so theirs stays unknown on local files.
  const bitDepth =
    fileBits > 0
      ? fileBits
      : options?.isLocal
        ? // Local: trust only a hi-res decoded depth (>16) from a lossless
          // codec — a 16-bit decoded value may be a down-converted output
          // container, so it stays unknown rather than mislabeling.
          isLosslessCodec(codec) && decodedBits > 16
          ? decodedBits
          : 0
        : decodedBits;
  const sampleRate = Number(fileSpec?.sampleRate || 0) || Number(decodedSpec?.sampleRate || 0);
  const bitrateKbps = Number(fileSpec?.bitrateKbps || 0) || Number(decodedSpec?.bitrateKbps || 0);
  // Output container comes only from the live decoded stream; file
  // metadata can never claim an output depth.
  const outputBitDepth = Number(decodedSpec?.outputBitDepth || 0);
  const outputIsFloat = Boolean(decodedSpec?.outputIsFloat);
  if (!codec && !bitDepth && !sampleRate && !bitrateKbps && !outputBitDepth) return null;
  return {
    codec: codec || undefined,
    bitDepth: bitDepth || undefined,
    sampleRate: sampleRate || undefined,
    bitrateKbps: bitrateKbps || undefined,
    outputBitDepth: outputBitDepth || undefined,
    outputIsFloat: outputIsFloat || undefined,
    isDolbyAtmos: hasAtmosEvidence(null, decodedSpec) || undefined,
  };
}

function formatSampleRateKhz(rate: number): string {
  const khz = rate / 1000;
  return `${Number.isInteger(khz) ? khz : khz.toFixed(1)}kHz`;
}

/**
 * Playback-page quality pill from the actual spec, e.g.
 * "ALAC 24位元/48kHz", "FLAC 16位元/44.1kHz", "AAC 48kHz · 256kbps".
 * Only fields that are actually known are shown — nothing is invented:
 * lossy codecs (no bit depth) show sample rate / bitrate instead.
 * Empty string when no real spec is known.
 */
export function formatQualityPillLabel(
  spec?: AudioSpecLike | null,
  effectiveLocale = 'zh-TW',
  options?: { includeOutput?: boolean },
): string {
  if (!spec) return '';
  const codec = String(spec.codec || '').trim().toUpperCase();
  if (codec.startsWith('DSD')) return codec;
  const bits = Number(spec.bitDepth || 0);
  const rate = Number(spec.sampleRate || 0);
  const kbps = Math.round(Number(spec.bitrateKbps || 0));
  const bitUnit = effectiveLocale === 'en' ? '-bit' : effectiveLocale === 'zh-CN' ? '位' : '位元';
  const specParts: string[] = [];
  if (bits > 0 && rate > 0) specParts.push(`${bits}${bitUnit}/${formatSampleRateKhz(rate)}`);
  else if (bits > 0) specParts.push(`${bits}${bitUnit}`);
  else if (rate > 0) specParts.push(formatSampleRateKhz(rate));
  // Bitrate is the meaningful figure for lossy codecs; for lossless the
  // bit depth / sample rate already say it, so don't clutter the pill.
  if (kbps > 0 && !isLosslessCodec(codec)) specParts.push(`${kbps}kbps`);
  // Output container (v2.6.1): playback surfaces never show it — the
  // user marked "輸出 float32" as clutter next to the file spec. It is
  // opt-in only (includeOutput: true) for diagnostic contexts; the
  // signal-path panel / audio sheet use formatOutputSpecLabel directly.
  const outputLabel = formatOutputSpecLabel(spec, effectiveLocale);
  const outputBits = Number(spec.outputBitDepth || 0);
  if (
    options?.includeOutput === true &&
    outputLabel &&
    (spec.outputIsFloat || (bits > 0 && outputBits > 0 && outputBits < bits))
  ) {
    specParts.push(outputLabel);
  }
  const head = [codec, specParts[0]].filter(Boolean).join(' ');
  return [head, ...specParts.slice(1)].filter(Boolean).join(' · ');
}

/**
 * Actual output container label, e.g. "輸出 float32" / "輸出 16位元".
 * Empty when the output depth is unknown — never guessed from the file.
 */
export function formatOutputSpecLabel(
  spec?: AudioSpecLike | null,
  effectiveLocale = 'zh-TW',
): string {
  if (!spec) return '';
  const outputBits = Number(spec.outputBitDepth || 0);
  if (outputBits <= 0) return '';
  const prefix =
    effectiveLocale === 'en' ? 'out ' : effectiveLocale === 'zh-CN' ? '输出 ' : '輸出 ';
  if (spec.outputIsFloat) return `${prefix}float32`;
  const bitUnit = effectiveLocale === 'en' ? '-bit' : effectiveLocale === 'zh-CN' ? '位' : '位元';
  return `${prefix}${outputBits}${bitUnit}`;
}

/**
 * True for generic quality tags that the actual-spec pill may replace
 * ("本地無損 ALAC", "無損 FLAC", "Hi-Res", "高品 320k", …). Special tags
 * (song effects, trial clips, unblock sources…) are never replaced.
 */
export function isGenericQualityTag(tag?: string | null): boolean {
  const clean = String(tag || '').trim();
  if (!clean) return true;
  // v2.6.2: the codec list must cover every label formatQualityPillLabel
  // can produce — E-AC-3 was missing, so an Atmos track's spec label
  // ("E-AC-3 48kHz · 768kbps") was misread as a special source tag and
  // the landscape spec pill survived the v2.6.1 de-duplication.
  return /^(?:Hi-Res|HIFI|本地(?:無損|无损|音訊|音频|音樂|音乐)?\s*[A-Za-z0-9-]*|(?:無損|无损)\s*(?:FLAC|WAV|ALAC|PCM|AIFF|AIF|APE|WV|WAVPACK|TTA|DSD\d*)|高品\s*320k|標準\s*128k|标准\s*128k|(?:OGG|OPUS|AAC|MP3)\s*(?:128|320)k|(?:FLAC|ALAC|WAV|PCM|AIFF|AIF|APE|WV|WAVPACK|TTA|MPC|AAC|MP3|OGG|OPUS|E-?AC-?3(?:-JOC)?|EC-?3(?:-JOC)?|AC-?3|DSD\d*)(?:\s+\d+(?:位元|位|-bit)(?:\/[\d.]+kHz)?|\s+[\d.]+kHz(?:\s*·\s*\d+kbps)?)?(?:\s*·\s*(?:輸出|输出|out)\s*(?:float32|\d+(?:位元|位|-bit)))?|\d+-bit\s*\/\s*[\d.]+\s*kHz\s*·\s*[A-Za-z0-9-]+|(?:E-?AC-?3|EC-?3|AC-?3|AAC|MP3|OGG|OPUS)\s*·\s*[\d.]+\s*kHz(?:\s*·\s*\d+\s*kbps)?)$/i.test(
    clean,
  );
}

export interface SongSpecBackfillTarget {
  codec?: string;
  bitDepth?: number;
  sampleRate?: number;
  bitrateKbps?: number;
  isDolbyAtmos?: boolean;
  dolbyAtmosSpec?: string;
}

/**
 * Backfill a Song's spec fields from the live decoded-stream spec (v2.5).
 * The local-library plugin builds Song objects from scanner tracks and may
 * drop codec/bitDepth/isDolbyAtmos, which starved the SongRow HR badge and
 * the playback Atmos badge. Once a track actually plays, the native spec
 * is ground truth for that file: fill only missing fields (scanner data
 * already on the song wins), never invent. Returns true when changed.
 * Lossy bit depth is not backfilled (meaningless); JOC evidence is.
 */
export function backfillSongSpecFromDecoded(
  song: SongSpecBackfillTarget | null | undefined,
  spec: AudioSpecLike | null | undefined,
): boolean {
  if (!song || !spec) return false;
  let changed = false;
  const codec = String(spec.codec || '').trim().toUpperCase();
  if (codec && !song.codec) {
    song.codec = codec === 'EAC3-JOC' ? 'E-AC-3' : codec;
    changed = true;
  }
  const bits = Number(spec.bitDepth || 0);
  if (bits > 0 && !song.bitDepth && isLosslessCodec(codec || song.codec)) {
    song.bitDepth = bits;
    changed = true;
  }
  const rate = Number(spec.sampleRate || 0);
  if (rate > 0 && !song.sampleRate) {
    song.sampleRate = rate;
    changed = true;
  }
  const kbps = Math.round(Number(spec.bitrateKbps || 0));
  if (kbps > 0 && !song.bitrateKbps) {
    song.bitrateKbps = kbps;
    changed = true;
  }
  if (hasAtmosEvidence(null, spec) && !song.isDolbyAtmos) {
    song.isDolbyAtmos = true;
    if (!song.dolbyAtmosSpec) song.dolbyAtmosSpec = 'E-AC-3 JOC';
    changed = true;
  }
  return changed;
}
