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

/** "Dolby Atmos" only with JOC evidence; otherwise null (never upgrade plain E-AC-3). */
export function atmosBadgeLabel(song?: AtmosEvidenceLike | null): string | null {
  return song?.isDolbyAtmos ? 'Dolby Atmos' : null;
}

/**
 * Honest surround spec text: Atmos tracks show their detected spec;
 * plain E-AC-3/AC-3 shows only the codec spec, without an Atmos claim.
 */
export function surroundSpecLabel(
  song?: AtmosEvidenceLike | null,
  spec?: AudioSpecLike | null,
): string {
  const detected = String(song?.dolbyAtmosSpec || '').trim();
  if (detected) return detected;
  const codec = String(spec?.codec || '').trim().toUpperCase();
  if (codec === 'E-AC-3' || codec === 'EC-3' || codec === 'EAC3') return 'E-AC-3';
  if (codec === 'AC-3' || codec === 'AC3') return 'AC-3';
  return '';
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
  const bitDepth = fileBits > 0 ? fileBits : options?.isLocal ? 0 : decodedBits;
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
  // Output container: shown when it carries information the file spec does
  // not — float output (24-bit values preserved exactly) or truncation
  // (output depth below file depth). Plain 16-bit in / 16-bit out is
  // already implied and stays off the pill.
  const outputLabel = formatOutputSpecLabel(spec, effectiveLocale);
  const outputBits = Number(spec.outputBitDepth || 0);
  if (
    options?.includeOutput !== false &&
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
  return /^(?:Hi-Res|本地(?:無損|无损|音訊|音频|音樂|音乐)?\s*[A-Za-z0-9-]*|(?:無損|无损)\s*(?:FLAC|WAV|ALAC|PCM|AIFF|APE|DSD\d*)|高品\s*320k|標準\s*128k|标准\s*128k|(?:OGG|OPUS|AAC|MP3)\s*(?:128|320)k|(?:FLAC|ALAC|WAV|AAC|MP3|OGG|OPUS)(?:\s+\d+(?:位元|位|-bit)(?:\/[\d.]+kHz)?|\s+[\d.]+kHz(?:\s*·\s*\d+kbps)?)?(?:\s*·\s*(?:輸出|输出|out)\s*(?:float32|\d+(?:位元|位|-bit)))?)$/i.test(
    clean,
  );
}
