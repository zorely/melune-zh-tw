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
  bitDepth?: number | null;
  sampleRate?: number | null;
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
