/**
 * Cover-art resolution selection (v2.8.1).
 *
 * Root causes of the blurry cover this fixes:
 * - Remote (KuGou) covers were normalised once at 400/480px and that same
 *   URL was stretched over the fullscreen player (390 CSS px × 3 DPR ≈
 *   1170 device px), so the player page upscaled a 480px image ~2.4×.
 * - The Android scanner already writes a tiered cache (full-size large
 *   tier + list thumb), but the thumb path never reached the frontend,
 *   so every list row decoded the full-size file; and the thumb itself
 *   was only 320px, short of 2× for album-grid cards.
 *
 * Selection rule: a surface declares its CSS display size; we need at
 * least 2× that in device pixels (DPR, capped at 3). The local thumb
 * tier (480px) serves small surfaces; larger surfaces use the large
 * tier, upgrading a remote URL's embedded size segment when the CDN
 * supports it. Local file/blob/data URLs are never rewritten — they
 * already point at the original-resolution cache file.
 */

/** Remote size buckets; bucketing keeps cache keys stable across DPRs. */
export const COVER_SIZE_BUCKETS = [480, 720, 1080, 1200] as const;

/** Pixel width of the Android list-thumb tier (EchoSystemPlugin). */
export const COVER_THUMB_PX = 480;

/** Device pixels a surface needs: CSS size × DPR, at least 2×, at most 3×. */
export function coverNeededPx(displayCssPx: number, dpr?: number): number {
  const css = Math.max(1, Number(displayCssPx) || 1);
  const rawDpr =
    dpr ??
    (typeof window !== 'undefined' && window.devicePixelRatio ? window.devicePixelRatio : 2);
  const scale = Math.min(3, Math.max(2, rawDpr || 2));
  return Math.ceil(css * scale);
}

/** Smallest bucket covering [neededPx], capped at the largest bucket. */
export function coverSizeBucket(neededPx: number): number {
  for (const bucket of COVER_SIZE_BUCKETS) {
    if (neededPx <= bucket) return bucket;
  }
  return COVER_SIZE_BUCKETS[COVER_SIZE_BUCKETS.length - 1];
}

function isLocalCoverUrl(url: string): boolean {
  return (
    /^(?:content|file|blob|data|asset):/i.test(url) ||
    /^https?:\/\/localhost\/_capacitor_file_\//i.test(url) ||
    /^https?:\/\/asset\.localhost\//i.test(url) ||
    url.startsWith('/')
  );
}

/**
 * Rewrites a remote cover URL to serve at least [neededPx] when the CDN
 * encodes the size in the URL (KuGou `stdmusic/{size}/…`, Apple mzstatic
 * `…/100x100bb.jpg`, or a literal `{size}` placeholder). Only ever
 * upgrades: a URL already at/above the bucket is returned untouched so
 * list surfaces keep their existing cache entries. Unknown URL shapes
 * and local URLs pass through unchanged.
 */
export function coverUrlAtSize(rawUrl: string, neededPx: number): string {
  const url = String(rawUrl || '').trim();
  if (!url || isLocalCoverUrl(url)) return url;
  const bucket = coverSizeBucket(neededPx);
  if (/\{size\}/i.test(url)) return url.replace(/\{size\}/gi, String(bucket));
  // KuGou: https://imge.kugou.com/stdmusic/480/20240101/….jpg
  const kugou = url.match(/(\/stdmusic\/)(\d{2,4})(\/)/i);
  if (kugou) {
    if (Number(kugou[2]) >= bucket) return url;
    return url.replace(/(\/stdmusic\/)\d{2,4}(\/)/i, `$1${bucket}$2`);
  }
  // Apple mzstatic: …/100x100bb.jpg (also 100x100-75.jpg style suffixes)
  const mzstatic = url.match(/\/(\d{2,4})x(\d{2,4})(bb|-\d+)?\.(jpg|jpeg|png|webp)(\?.*)?$/i);
  if (mzstatic) {
    if (Number(mzstatic[1]) >= bucket) return url;
    return url.replace(
      /\/\d{2,4}x\d{2,4}(bb|-\d+)?\.(jpg|jpeg|png|webp)(\?.*)?$/i,
      `/${bucket}x${bucket}${mzstatic[3] || 'bb'}.${mzstatic[4]}${mzstatic[5] || ''}`,
    );
  }
  return url;
}

export interface CoverArtSource {
  coverUrl?: string;
  /** 480px list-thumb tier (local scan); absent for remote covers. */
  coverThumbUrl?: string;
}

/**
 * Picks the cover URL for a surface of [displayCssPx] CSS px: the thumb
 * tier when it covers the needed device pixels (≥2×), otherwise the
 * large tier (remote URLs upgraded to the matching size bucket). The
 * thumb is never upscaled beyond its tier — that was the old blur.
 */
export function pickCoverUrl(
  source: CoverArtSource | null | undefined,
  displayCssPx: number,
  dpr?: number,
): string {
  if (!source) return '';
  const needed = coverNeededPx(displayCssPx, dpr);
  const thumb = String(source.coverThumbUrl || '').trim();
  if (thumb && needed <= COVER_THUMB_PX) return thumb;
  return coverUrlAtSize(String(source.coverUrl || ''), needed);
}
