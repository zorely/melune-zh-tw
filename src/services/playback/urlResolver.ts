import type { AudioQuality, Song } from '@/types/music';
import { echoPlayer } from '@/native/echoPlayer';
import { kugouApi } from '@/services/kugou/kugouEngine';
import { extractUrlsFromPayload, getTrackKey } from './trackUtils';
import { pluginRuntime } from '@/services/plugins/pluginRuntime';
import {
  getLocalFileUri,
  isLanNasAudioUri,
  isLocalAudioUri,
  isLocalSong,
  logLocalOfflineBlock,
} from './localOfflineGuard';

export { isLanNasAudioUri, isLocalAudioUri };

export interface ResolvedStream {
  url: string;
  quality: AudioQuality;
  sourceTag: string;
  isUnblocked: boolean;
  headers?: Record<string, string>;
  cacheKey?: string;
  availableQualities?: AudioQuality[];
  qualityCapReason?: string;
}

const ORDERED_QUALITIES: readonly AudioQuality[] = ['128', '320', 'flac', 'high'];

export function qualitiesUpTo(maxQuality: AudioQuality): AudioQuality[] {
  const idx = ORDERED_QUALITIES.indexOf(maxQuality);
  if (idx < 0) return ['128'];
  return ORDERED_QUALITIES.slice(0, idx + 1);
}

export function formatQualityShortName(q: AudioQuality): string {
  if (q === 'high') return '母帶 Hi-Res';
  if (q === 'flac') return '無損 FLAC';
  if (q === '320') return '高品 320k';
  return '標準 128k';
}

export interface ExtractedQualityHashes {
  high?: string;
  flac?: string;
  ogg320?: string;
  mp3320?: string;
  ogg128?: string;
  mp3128?: string;
}

interface CachedStreamEntry {
  stream: ResolvedStream;
  quality: AudioQuality;
  cachedAt: number;
}

export const PREFETCH_TTL_MS = 5 * 60 * 1000;
const resolvedCache = new Map<string, CachedStreamEntry>();

export function isDirectAudioUri(url?: string | null): boolean {
  return isLocalAudioUri(url) || isLanNasAudioUri(url);
}

export function classifyAudioSourceBucket(sourceTag?: string, isUnblocked?: boolean): string {
  const tag = String(sourceTag || '').trim();
  if (tag === '试听片段' || tag === '試聽片段' || /试听|試聽/i.test(tag)) return 'trial';
  if (tag === '音乐云盘' || tag === '音樂雲端硬碟') return 'cloud';
  if (/本地缓存|本地快取|本地音频|本地音訊|本地无损|本地無損|本地音乐|本地音樂|PC 无损 NAS|PC 無損 NAS|PC NAS/i.test(tag)) return 'local';
  if (/网易云|網易雲|netease|ncm/i.test(tag)) return 'netease';
  if (/qq\s*音乐|qq\s*音樂|qqmusic|qqm/i.test(tag)) return 'qqmusic';
  if (/汽水|qishui|soda/i.test(tag)) return 'qishui';
  if (/酷狗异版|酷狗異版|kugou-alt/i.test(tag)) return 'kugou-alt';
  if (/酷我|kuwo/i.test(tag)) return 'kuwo';
  if (/joox/i.test(tag)) return 'joox';
  if (/b站|bilibili/i.test(tag)) return 'bilibili';
  if (isUnblocked || /解灰/i.test(tag)) return 'unblock';
  return 'official';
}

/**
 * Generates a quality- and source-isolated SimpleCache key so switching quality (128/320/FLAC/Hi-Res)
 * or unblocked sources NEVER collides with previously cached byte spans or lengths.
 * Trial snippets intentionally return `undefined` so they are never persisted into audio cache.
 */
export function buildAudioCacheKey(
  song: Pick<Song, 'hash' | 'id' | 'title' | 'artist'>,
  quality: AudioQuality,
  sourceTag?: string,
  isUnblocked?: boolean,
): string | undefined {
  const bucket = classifyAudioSourceBucket(sourceTag, isUnblocked);
  if (bucket === 'trial' || bucket === 'local') return undefined;
  const baseKey = getTrackKey(song);
  if (!baseKey) return undefined;
  return `v2:${baseKey}:${quality}:${bucket}`;
}

export function getCachedResolvedStream(song: Song, quality: AudioQuality): ResolvedStream | null {
  const key = getTrackKey(song);
  const entry = resolvedCache.get(key);
  if (!entry) return null;
  if (entry.quality !== quality || Date.now() - entry.cachedAt > PREFETCH_TTL_MS) {
    resolvedCache.delete(key);
    return null;
  }
  return entry.stream;
}

export function setCachedResolvedStream(song: Song, quality: AudioQuality, stream: ResolvedStream): void {
  const key = getTrackKey(song);
  resolvedCache.set(key, { stream, quality, cachedAt: Date.now() });
  if (resolvedCache.size > 40) {
    const firstKey = resolvedCache.keys().next().value;
    if (firstKey) resolvedCache.delete(firstKey);
  }
}

export function clearCachedResolvedStream(song?: Song): void {
  if (!song) {
    resolvedCache.clear();
    return;
  }
  resolvedCache.delete(getTrackKey(song));
}

function cleanHash(val: unknown): string | undefined {
  const s = String(val || '').trim();
  return s.length >= 16 ? s : undefined;
}

export function extractAvailableQualities(hashes: ExtractedQualityHashes): AudioQuality[] {
  const list: AudioQuality[] = [];
  if (hashes.mp3128 || hashes.ogg128) list.push('128');
  if (hashes.mp3320 || hashes.ogg320) list.push('320');
  if (hashes.flac) list.push('flac');
  if (hashes.high) list.push('high');
  return list;
}

/**
 * Extracts independent per-tier hashes from KuGou `/privilege/lite` (`relate_goods`, `trans_param`,
 * and `quality_vip`) so Hi-Res / FLAC / OGG 320 / MP3 320 / 128 NEVER silently fall back to a
 * 128k hash while mislabeling itself as 320k/FLAC/Hi-Res!
 */
export function extractQualityHashesFromPrivilege(
  privBody: any,
  song?: Partial<Pick<Song, 'hash' | 'hash320' | 'hashFlac' | 'hashHigh'>>,
): ExtractedQualityHashes {
  const firstData = Array.isArray(privBody?.data) ? privBody.data[0] : privBody?.data;
  const goods = Array.isArray(firstData?.relate_goods) ? firstData.relate_goods : [];
  const qVipList = Array.isArray(privBody?.quality_vip?.[0]?.qualities) ? privBody.quality_vip[0].qualities : [];
  const hasAuthoritativeCatalog = goods.length > 0 || qVipList.length > 0;

  const out: ExtractedQualityHashes = hasAuthoritativeCatalog
    ? {
        mp3128: cleanHash(song?.hash),
      }
    : {
        high: cleanHash(song?.hashHigh),
        flac: cleanHash(song?.hashFlac),
        mp3320: cleanHash(song?.hash320),
        mp3128: cleanHash(song?.hash),
      };

  const transParam = firstData?.trans_param;
  if (transParam && typeof transParam === 'object') {
    const ogg320 = cleanHash(transParam.ogg_320_hash);
    const ogg128 = cleanHash(transParam.ogg_128_hash);
    if (ogg320) out.ogg320 = ogg320;
    if (ogg128) out.ogg128 = ogg128;
  }

  for (const g of goods) {
    const h = cleanHash(g?.hash);
    if (!h) continue;
    const size = Number(g?.info?.filesize ?? g?.filesize ?? 1);
    if (size === 0) continue;
    const lvl = Number(g?.level ?? 0);
    const q = String(g?.quality || '').toLowerCase();
    const ext = String(g?.info?.extname || '').toLowerCase();
    const br = Number(g?.info?.bitrate ?? 0);
    if (!out.high && (lvl === 6 || q === 'high') && ext !== 'mp3' && ext !== 'ogg') {
      out.high = h;
    } else if (!out.flac && (lvl === 5 || q === 'flac') && ext !== 'mp3' && ext !== 'ogg') {
      out.flac = h;
    } else if (!out.mp3320 && (lvl === 4 || q === '320') && (br === 0 || br >= 256)) {
      out.mp3320 = h;
    } else if (!out.ogg128 && lvl === 1 && q === '128') {
      out.ogg128 = h;
    } else if (!out.mp3128 && (lvl === 2 || q === '128')) {
      out.mp3128 = h;
    }
  }

  for (const item of qVipList) {
    const h = cleanHash(item?.hash);
    if (!h || item?.exists === false) continue;
    const q = String(item?.quality || '').toLowerCase();
    const ext = String(item?.extname || '').toLowerCase();
    if (q === 'high' && !out.high && ext !== 'mp3' && ext !== 'ogg') out.high = h;
    else if (q === 'flac' && !out.flac && ext !== 'mp3' && ext !== 'ogg') out.flac = h;
    else if (q === '320') {
      if (ext === 'ogg' && !out.ogg320) out.ogg320 = h;
      else if (!out.mp3320) out.mp3320 = h;
    } else if (q === '128') {
      if (ext === 'ogg' && !out.ogg128) out.ogg128 = h;
      else if (!out.mp3128) out.mp3128 = h;
    }
  }

  // Never allow duplicated lower-tier hashes to masquerade as higher tiers
  const low128 = out.mp3128?.toLowerCase();
  const mid320 = out.mp3320?.toLowerCase();
  const flacH = out.flac?.toLowerCase();
  if (out.mp3320 && low128 && out.mp3320.toLowerCase() === low128) out.mp3320 = undefined;
  if (out.flac && ((low128 && out.flac.toLowerCase() === low128) || (mid320 && out.flac.toLowerCase() === mid320))) {
    out.flac = undefined;
  }
  if (
    out.high &&
    ((low128 && out.high.toLowerCase() === low128) ||
      (mid320 && out.high.toLowerCase() === mid320) ||
      (flacH && out.high.toLowerCase() === flacH))
  ) {
    out.high = undefined;
  }

  return out;
}

/**
 * Computes the honest stream quality tier & display badge directly from upstream response metadata
 * (`bitRate`, `extName`, resolved URL extension, and `fileSize / duration` bitrate inference)
 * instead of blindly trusting the requested quality.
 */
export function formatVerifiedQualityTag(
  body: any,
  fallbackQuality: AudioQuality,
  resolvedUrl = '',
  expectedDurationSec = 0,
): { quality: AudioQuality; sourceTag: string } {
  const firstItem = Array.isArray(body?.data) ? body.data[0] : null;
  const rawBitrate = Number(
    body?.bitRate ??
      body?.bitrate ??
      body?.data?.bitRate ??
      body?.data?.bitrate ??
      firstItem?.info?.bitrate ??
      0,
  );
  // Some KuGou responses report bps (e.g. 320000) instead of kbps (320)
  let bitRateKbps = rawBitrate > 10000 ? Math.round(rawBitrate / 1000) : Math.round(rawBitrate);

  let ext = String(
    body?.extName ??
      body?.extname ??
      body?.data?.extName ??
      body?.data?.extname ??
      firstItem?.info?.extname ??
      '',
  )
    .trim()
    .toLowerCase();

  let urlExt = '';
  if (resolvedUrl) {
    const m = /\.(flac|ogg|mp3|m4a|wav|aac|alac|dsf|dff)(?:\?|#|$)/i.exec(resolvedUrl);
    if (m) urlExt = m[1].toLowerCase();
  }

  // CRITICAL (Issue #22): `/v6/priv_url` returns an indexed `url[]` array where selecting
  // the FLAC/Hi-Res slot can yield a `.flac` URL even though the top-level `body.extName`
  // or `body.bitRate` still reflects the input 128k catalog hash (`mp3` / `128`).
  // Always prioritize an explicit lossless URL extension over conflicting lossy body metadata,
  // and conversely trust an explicit lossy URL extension when body metadata is empty/lossless.
  const isUrlLossless = urlExt === 'flac' || urlExt === 'wav' || urlExt === 'alac' || urlExt === 'dsf' || urlExt === 'dff';
  const isUrlLossy = urlExt === 'mp3' || urlExt === 'ogg' || urlExt === 'aac' || urlExt === 'm4a';
  const bodyWasLossy = ext === 'mp3' || ext === 'ogg' || ext === 'aac' || ext === 'm4a';
  if (isUrlLossless) {
    ext = urlExt;
    if (bodyWasLossy && bitRateKbps > 0 && bitRateKbps < 400) {
      // Discard stale lossy bitrate belonging to the input hash rather than the selected lossless URL
      bitRateKbps = 0;
    }
  } else if (isUrlLossy && (!ext || ext === 'flac' || ext === 'wav')) {
    ext = urlExt;
  } else if (!ext && urlExt) {
    ext = urlExt;
  }

  // Infer honest bitrate from fileSize / duration when upstream omits bitRate
  if (bitRateKbps <= 0 && !(isUrlLossless && bodyWasLossy)) {
    const fileSize = Number(
      body?.fileSize ??
        body?.filesize ??
        body?.data?.fileSize ??
        body?.data?.filesize ??
        firstItem?.info?.filesize ??
        0,
    );
    const rawTimeLen = Number(
      body?.timeLength ??
        body?.timelength ??
        body?.data?.timeLength ??
        body?.data?.timelength ??
        firstItem?.info?.duration ??
        0,
    );
    const durSec = rawTimeLen > 1000 ? rawTimeLen / 1000 : rawTimeLen > 0 ? rawTimeLen : expectedDurationSec;
    if (fileSize > 64_000 && durSec >= 15) {
      bitRateKbps = Math.round((fileSize * 8) / (durSec * 1000));
    }
  }

  const isLossyExt = ext === 'mp3' || ext === 'ogg' || ext === 'aac' || ext === 'm4a';
  if (isLossyExt) {
    if (bitRateKbps >= 256 || (bitRateKbps === 0 && fallbackQuality === '320')) {
      return { quality: '320', sourceTag: ext === 'ogg' ? 'OGG 320k' : '高品 320k' };
    }
    return { quality: '128', sourceTag: ext === 'ogg' ? 'OGG 128k' : '標準 128k' };
  }

  if (ext === 'flac' || ext === 'wav' || ext === 'alac' || ext === 'dsf' || ext === 'dff') {
    if (bitRateKbps >= 1100 || (bitRateKbps === 0 && fallbackQuality === 'high')) {
      return { quality: 'high', sourceTag: 'Hi-Res' };
    }
    return { quality: 'flac', sourceTag: '無損 FLAC' };
  }

  if (bitRateKbps >= 1100) {
    return { quality: 'high', sourceTag: 'Hi-Res' };
  }
  if (bitRateKbps >= 500) {
    return { quality: 'flac', sourceTag: '無損 FLAC' };
  }
  if (bitRateKbps >= 256) {
    return { quality: '320', sourceTag: '高品 320k' };
  }
  if (bitRateKbps > 0) {
    return { quality: '128', sourceTag: '標準 128k' };
  }

  switch (fallbackQuality) {
    case 'high':
      return { quality: 'high', sourceTag: 'Hi-Res' };
    case 'flac':
      return { quality: 'flac', sourceTag: '無損 FLAC' };
    case '320':
      return { quality: '320', sourceTag: '高品 320k' };
    default:
      return { quality: '128', sourceTag: '標準 128k' };
  }
}

const PRIV_URL_QUALITIES: readonly string[] = [
  '128',
  '320',
  'flac',
  'high',
  'multitrack',
  'viper_atmos',
  'viper_tape',
  'viper_clear',
  'super',
];

const QUALITY_TIER_RANK: Record<AudioQuality, number> = {
  '128': 1,
  '320': 2,
  flac: 3,
  high: 4,
};

/**
 * Picks the exact URL matching `desiredQuality` from KuGou `/v6/priv_url` (`/song/url/new`)
 * where `url[]` aligns index-by-index with `PRIV_URL_QUALITIES` (derived from `md3Music` `apply_quality`).
 * Never blindly grabs `urls[0]` (which is 128k MP3!) when FLAC / Hi-Res is requested.
 */
export function pickPrivUrlForQuality(body: any, desiredQuality: AudioQuality): string {
  const firstItem = Array.isArray(body?.data) ? body.data[0] : body?.data;
  const rawUrlField = firstItem?.url ?? body?.url;
  if (typeof rawUrlField === 'string') {
    const clean = rawUrlField.trim();
    return /^https?:\/\//i.test(clean) ? clean : '';
  }
  if (Array.isArray(rawUrlField) && rawUrlField.length > 0) {
    const list = rawUrlField.map((v: unknown) => (typeof v === 'string' ? v.trim() : ''));
    const valid = (u: string) => /^https?:\/\//i.test(u);
    if (list.length === 1) {
      return valid(list[0]) ? list[0] : '';
    }
    const desiredIdx = PRIV_URL_QUALITIES.indexOf(desiredQuality);
    if (desiredIdx >= 0) {
      let idx = Math.min(desiredIdx, list.length - 1);
      while (idx >= 0) {
        if (valid(list[idx])) return list[idx];
        idx -= 1;
      }
    }
    // Fallback: pick highest valid index within standard 128..high range or any valid URL
    for (let i = Math.min(3, list.length - 1); i >= 0; i -= 1) {
      if (valid(list[i])) return list[i];
    }
    return list.find(valid) || '';
  }
  const fallback = extractUrlsFromPayload(body);
  return fallback[0] || '';
}

/**
 * Intercepts KuGou `fail_process: ['buy']` responses (which return a 30s VIP preview URL
 * for paid tiers) so higher-tier probes cleanly fall through instead of short-circuiting.
 */
export function hasBuyFailProcess(body: any): boolean {
  const firstItem = Array.isArray(body?.data) ? body.data[0] : body?.data;
  const fp = body?.fail_process ?? firstItem?.fail_process;
  return Array.isArray(fp) && fp.some((x) => String(x || '').toLowerCase() === 'buy');
}

export function isTrialSnippet(
  body: any,
  expectedDurationSec: number,
  quality: AudioQuality = '128',
  resolvedUrl = '',
): boolean {
  if (
    body?.is_try_listen === 1 ||
    body?.free_part === 1 ||
    body?.data?.is_try_listen === 1 ||
    body?.data?.free_part === 1 ||
    body?.data?.is_free_part === 1 ||
    body?.trans_param?.is_free_part === 1
  ) {
    return true;
  }

  const firstItem = Array.isArray(body?.data) ? body.data[0] : null;
  const rawTimeLen = Number(
    body?.timeLength ??
      body?.timelength ??
      body?.data?.timeLength ??
      body?.data?.timelength ??
      firstItem?.info?.duration ??
      firstItem?.timelength ??
      firstItem?.timeLength ??
      0,
  );
  const actualSec = rawTimeLen > 1000 ? rawTimeLen / 1000 : rawTimeLen;
  if (expectedDurationSec >= 90 && actualSec > 0 && actualSec <= 75 && expectedDurationSec - actualSec >= 30) {
    return true;
  }
  // If upstream explicitly reports a full-length track (>75s), trust it instead of rough byte heuristics
  if (actualSec > 75) {
    return false;
  }

  // Secondary check via byte size + bitrate ONLY when we know the real bitrate (or conservative lossy bitrate)
  const fileSize = Number(
    body?.fileSize ??
      body?.filesize ??
      body?.data?.fileSize ??
      body?.data?.filesize ??
      firstItem?.info?.filesize ??
      0,
  );
  const rawBitrate = Number(
    body?.bitRate ?? body?.bitrate ?? body?.data?.bitRate ?? body?.data?.bitrate ?? firstItem?.info?.bitrate ?? 0,
  );
  const normalizedBr = rawBitrate > 10000 ? rawBitrate / 1000 : rawBitrate;
  let ext = String(body?.extName ?? body?.extname ?? firstItem?.info?.extname ?? '')
    .trim()
    .toLowerCase();
  if (!ext && resolvedUrl) {
    const m = /\.(flac|ogg|mp3|m4a|wav|aac)(?:\?|#|$)/i.exec(resolvedUrl);
    if (m) ext = m[1].toLowerCase();
  }
  const bitrateKbps =
    normalizedBr >= 64 && normalizedBr <= 6400
      ? normalizedBr
      : ext === 'mp3' || ext === 'ogg' || ext === 'aac' || ext === 'm4a'
        ? 128
        : ext === 'flac'
          ? 700
          : quality === 'high'
            ? 1100
            : quality === 'flac'
              ? 700
              : quality === '320'
                ? 320
                : 128;
  if (expectedDurationSec >= 90 && fileSize > 0 && bitrateKbps > 0) {
    const estSec = (fileSize * 8) / (bitrateKbps * 1000);
    if (estSec <= 72 && estSec < expectedDurationSec * 0.62) {
      return true;
    }
  }

  return false;
}

async function tryResolveLocalCachedStream(
  song: Song,
  preferredQuality: AudioQuality,
): Promise<ResolvedStream | null> {
  const baseKey = getTrackKey(song);
  if (!baseKey) return null;

  const qualityOrder: AudioQuality[] = Array.from(
    new Set<AudioQuality>([preferredQuality, 'high', 'flac', '320', '128']),
  );
  const bucketOrder = ['official', 'kugou-alt', 'kuwo', 'joox', 'bilibili', 'unblock'];

  for (const q of qualityOrder) {
    for (const bucket of bucketOrder) {
      const candidateKey = `v2:${baseKey}:${q}:${bucket}`;
      const cached = await echoPlayer.isTrackCached(candidateKey).catch(() => false);
      if (cached) {
        return {
          url: `https://melune.local.cache/${encodeURIComponent(candidateKey)}`,
          quality: q,
          sourceTag: '本地快取',
          isUnblocked: bucket !== 'official',
          cacheKey: candidateKey,
        };
      }
    }
  }
  return null;
}

export async function resolvePlayableStream(
  song: Song,
  preferredQuality: AudioQuality = '320',
  options: {
    enableUnblock?: boolean;
    bypassCache?: boolean;
    forceUnblock?: boolean;
    sourcePriority?: string[];
    /**
     * Explicit non-playback callers only (e.g. a user-invoked download).
     * Playback paths must never set this: a local file is played from the
     * file itself, never replaced by an online matched stream.
     */
    allowOnlineForLocal?: boolean;
  } = {},
): Promise<ResolvedStream> {
  // 0. Local device audio or PC LAN Lossless NAS stream fast-path (0ms direct stream, zero disk duplication!)
  // A local-library song whose playable URI was lost in queue assembly must
  // fall back to its on-device file path — never to online matching.
  const localFileUri = isLocalSong(song) ? getLocalFileUri(song) : '';
  if (localFileUri && !isLanNasAudioUri(song.resolvedUrl)) {
    song = { ...song, resolvedUrl: localFileUri };
  }
  if (isLocalAudioUri(song.resolvedUrl) || isLanNasAudioUri(song.resolvedUrl)) {
    const isNas = isLanNasAudioUri(song.resolvedUrl);
    const rawTag = String(song.sourceTag || '').trim();
    const isLossless =
      song.resolvedQuality === 'flac' ||
      song.resolvedQuality === 'high' ||
      /flac|wav|ape|alac|dsd|dsf|dff|hi-res|无损|無損/i.test(rawTag) ||
      /\.(flac|wav|ape|alac|dsf|dff|dsd)(?:$|\?)/i.test(song.resolvedUrl || '');
    const resolvedLocalQuality: AudioQuality = song.resolvedQuality || (isLossless ? 'flac' : '320');
    return {
      url: song.resolvedUrl!,
      quality: resolvedLocalQuality,
      sourceTag: rawTag || (isNas ? (isLossless ? 'PC 無損 NAS' : 'PC 曲庫 NAS') : isLossless ? '本地無損 FLAC' : '本地音訊'),
      isUnblocked: false,
      cacheKey: undefined,
      availableQualities: [resolvedLocalQuality],
      qualityCapReason: isNas ? 'PC 區域網無損直傳（原始音質）' : '本地音訊檔案（原始音質）',
    };
  }

  if (isLocalSong(song) && !options.allowOnlineForLocal) {
    // Local track without a usable file URI: refuse online source matching
    // (pinned/pre-Kugou/origin plugins, KuGou catalog, unblock) so playback
    // can never silently turn into a stream. Caller stops on the same track.
    logLocalOfflineBlock('online source matching in resolvePlayableStream', song);
    throw new Error('本地檔案不可用：找不到本地檔案路徑，已停在原曲（不以線上音源替代）');
  }

  const hasPluginResolver = pluginRuntime.hasAudioResolvers();
  const enablePluginFallback = options.enableUnblock !== false && hasPluginResolver;
  const forcePluginFallback = Boolean(options.forceUnblock) && hasPluginResolver;
  const bypassCache = Boolean(options.bypassCache || forcePluginFallback);

  // 0a. Fast return from in-memory prefetch cache (instant track switch!)
  if (!bypassCache) {
    const cached = getCachedResolvedStream(song, preferredQuality);
    if (cached) return cached;
  }

  // 0a-offline. When device is strictly offline, immediately serve local Media3 SimpleCache audio!
  if (!forcePluginFallback && typeof navigator !== 'undefined' && navigator.onLine === false) {
    const offlineLocal = await tryResolveLocalCachedStream(song, preferredQuality);
    if (offlineLocal) return offlineLocal;
  }

  // 0a-cloud. KuGou Personal Cloud Disk priority path (fixes auto-next failing on private/unmatched cloud tracks!)
  const isCloudTrack = Boolean(song.isCloudTrack || song.sourceTag === '音乐云盘' || song.sourceTag === '音樂雲端硬碟');
  const cloudTargetHash = (song.cloudHash || song.hash || '').trim();
  if (isCloudTrack && cloudTargetHash && !forcePluginFallback) {
    try {
      const cloudUrl = await kugouApi.getCloudSongUrl(cloudTargetHash, {
        albumAudioId: song.mixSongId,
        audioId: song.fileId,
        name: song.title,
      });
      if (cloudUrl) {
        const verified = formatVerifiedQualityTag({}, preferredQuality, cloudUrl, song.duration);
        const cloudRes: ResolvedStream = {
          url: cloudUrl,
          quality: verified.quality,
          sourceTag: '音樂雲端硬碟',
          isUnblocked: false,
          cacheKey: buildAudioCacheKey(song, verified.quality, '音樂雲端硬碟', false),
          availableQualities: [verified.quality],
          qualityCapReason: `音樂雲端硬碟原始檔案（${formatQualityShortName(verified.quality)}）`,
        };
        setCachedResolvedStream(song, preferredQuality, cloudRes);
        return cloudRes;
      }
    } catch {
      // fall through gracefully to standard catalog / unblock fallback
    }
  }

  // 0b. User-pinned extension audio source takes priority when an audio.resolver plugin is installed
  if (enablePluginFallback && !forcePluginFallback) {
    const pinned = await pluginRuntime.getPinnedAudio(song);
    if (pinned) {
      const resolvedExt = await pluginRuntime.resolveFallbackAudio(song, preferredQuality);
      if (resolvedExt) {
        const res: ResolvedStream = {
          ...resolvedExt,
          isUnblocked: true,
          cacheKey: buildAudioCacheKey(song, resolvedExt.quality, resolvedExt.sourceTag, true),
          availableQualities: qualitiesUpTo(resolvedExt.quality),
          qualityCapReason: `目前為鎖定音源「${resolvedExt.sourceTag || '擴充套件音源'}」 · 最高支援 ${formatQualityShortName(resolvedExt.quality)}`,
        };
        setCachedResolvedStream(song, preferredQuality, res);
        return res;
      }
    }
  }

  // Parse user-configured global source priority (`['kugou', ...plugins]` by default)
  const rawPriority = Array.isArray(options.sourcePriority) ? options.sourcePriority : ['kugou'];
  const kugouPriorityIdx = rawPriority.indexOf('kugou');
  const preKugouPlugins =
    kugouPriorityIdx > 0
      ? rawPriority.slice(0, kugouPriorityIdx).filter((pid) => pid && pid !== 'kugou')
      : [];
  const postKugouPlugins = rawPriority.filter((pid) => pid && pid !== 'kugou');

  // 0c. Origin-First: tracks played directly from a music-source search tab or plugin page
  // try their originating plugin's direct stream resolver FIRST before falling back globally.
  const originPluginId = String(song.sourcePluginId || '').trim();
  if (!forcePluginFallback && originPluginId && pluginRuntime.hasAudioResolver(originPluginId)) {
    const originResolved = await pluginRuntime.resolveFallbackAudio(song, preferredQuality, {
      onlyPluginId: originPluginId,
    });
    if (originResolved) {
      const res: ResolvedStream = {
        ...originResolved,
        isUnblocked: true,
        cacheKey: buildAudioCacheKey(song, originResolved.quality, originResolved.sourceTag, true),
        availableQualities: qualitiesUpTo(originResolved.quality),
        qualityCapReason: `目前為「${originResolved.sourceTag || '擴充套件音源'}」 · 最高支援 ${formatQualityShortName(originResolved.quality)}`,
      };
      setCachedResolvedStream(song, preferredQuality, res);
      return res;
    }
  }

  // 0d. Free-Order Priority: if user explicitly moved external music source(s) ABOVE KuGou,
  // try those promoted source plugins in exact user order BEFORE KuGou catalog.
  if (!forcePluginFallback && enablePluginFallback && preKugouPlugins.length > 0) {
    for (const pid of preKugouPlugins) {
      if (pid === originPluginId || !pluginRuntime.hasAudioResolver(pid)) continue;
      const preResolved = await pluginRuntime.resolveFallbackAudio(song, preferredQuality, {
        onlyPluginId: pid,
      });
      if (preResolved) {
        const res: ResolvedStream = {
          ...preResolved,
          isUnblocked: true,
          cacheKey: buildAudioCacheKey(song, preResolved.quality, preResolved.sourceTag, true),
          availableQualities: qualitiesUpTo(preResolved.quality),
          qualityCapReason: `目前為「${preResolved.sourceTag || '擴充套件音源'}」 · 最高支援 ${formatQualityShortName(preResolved.quality)}`,
        };
        setCachedResolvedStream(song, preferredQuality, res);
        return res;
      }
    }
  }

  // 1. Official KuGou catalog resolution
  // Never blindly skip official probes on `song.isGray` — KuGou Concept Edition allows
  // favorited no-copyright tracks to unlock natively via `ppage_id=356753938`!
  let fallbackTrial: ResolvedStream | null = null;
  const skipOfficialRetries = forcePluginFallback;

  if (song.hash && !skipOfficialRetries) {
    let hashes: ExtractedQualityHashes = {
      high: cleanHash(song.hashHigh),
      flac: cleanHash(song.hashFlac),
      mp3320: cleanHash(song.hash320),
      mp3128: cleanHash(song.hash),
    };

    let privResolved = false;
    let catalogHash = song.hash;
    try {
      const priv = await kugouApi.getSongPrivilegeLite(catalogHash, song.albumId);
      if (priv?.body) {
        const firstRec = Array.isArray(priv.body?.data) ? priv.body.data[0] : priv.body?.data;
        const goods = Array.isArray(firstRec?.relate_goods) ? firstRec.relate_goods : [];
        // EchoMusic mediastore _errno=6 re-discovery: probe tracker once with album_audio_id to recover moved hash
        if (Number(firstRec?._errno) === 6 && goods.length === 0) {
          try {
            const probeRes = await kugouApi.getSongUrl(catalogHash, '', {
              albumId: song.albumId,
              albumAudioId: song.mixSongId,
            });
            const probeUrls = extractUrlsFromPayload(probeRes?.body);
            const recoveredHash = cleanHash(probeRes?.body?.hash ?? probeRes?.body?.data?.hash);
            if (recoveredHash && recoveredHash.toLowerCase() !== catalogHash.toLowerCase()) {
              catalogHash = recoveredHash;
              const refreshedPriv = await kugouApi.getSongPrivilegeLite(catalogHash, song.albumId);
              if (refreshedPriv?.body) {
                hashes = extractQualityHashesFromPrivilege(refreshedPriv.body, { ...song, hash: catalogHash });
                privResolved = true;
              }
            } else if (
              preferredQuality === '128' &&
              probeUrls.length > 0 &&
              !isTrialSnippet(probeRes?.body, song.duration, '128', probeUrls[0])
            ) {
              const verified = formatVerifiedQualityTag(probeRes?.body, '128', probeUrls[0], song.duration);
              const recoveredStream: ResolvedStream = {
                url: probeUrls[0],
                quality: verified.quality,
                sourceTag: verified.sourceTag,
                isUnblocked: false,
                cacheKey: buildAudioCacheKey(song, verified.quality, verified.sourceTag, false),
                availableQualities: [verified.quality],
              };
              setCachedResolvedStream(song, preferredQuality, recoveredStream);
              return recoveredStream;
            }
          } catch {
            // fall through to normal resolution
          }
        }
        if (!privResolved) {
          hashes = extractQualityHashesFromPrivilege(priv.body, { ...song, hash: catalogHash });
          privResolved = true;
        }
      }
    } catch {
      // non-fatal
    }
    const availableQualities = privResolved ? extractAvailableQualities(hashes) : undefined;

    const attempts: Array<{ hash: string; quality: string; useNew?: boolean; label: AudioQuality }> = [];
    const seen = new Set<string>();
    const pushAttempt = (hash: string | undefined, quality: string, label: AudioQuality, useNew = false) => {
      if (!hash) return;
      const key = `${hash.toLowerCase()}|${quality}|${useNew ? 'new' : 'v5'}`;
      if (seen.has(key)) return;
      seen.add(key);
      attempts.push({ hash, quality, label, useNew });
    };

    // High-tier lossless priority (aligned with md3Music):
    // Try BOTH `/v6/priv_url` (which honors `vip_token` & returns indexed qualities array) AND `/v5/url`
    // for Hi-Res / FLAC BEFORE falling back to 320k / 128k so downloads & VIP playback never prematurely downgrade!
    if (preferredQuality === 'high') {
      pushAttempt(hashes.high || catalogHash, 'high', 'high', true);
      pushAttempt(hashes.high, 'high', 'high', false);
      pushAttempt(hashes.flac || catalogHash, 'flac', 'flac', true);
      pushAttempt(hashes.flac, 'flac', 'flac', false);
      pushAttempt(hashes.ogg320, '320', '320', false);
      pushAttempt(hashes.mp3320, '320', '320', false);
      pushAttempt(hashes.mp3320 || catalogHash, '320', '320', true);
    } else if (preferredQuality === 'flac') {
      pushAttempt(hashes.flac || catalogHash, 'flac', 'flac', true);
      pushAttempt(hashes.flac, 'flac', 'flac', false);
      pushAttempt(hashes.ogg320, '320', '320', false);
      pushAttempt(hashes.mp3320, '320', '320', false);
      pushAttempt(hashes.mp3320 || catalogHash, '320', '320', true);
    } else if (preferredQuality === '320') {
      pushAttempt(hashes.ogg320, '320', '320', false);
      pushAttempt(hashes.mp3320, '320', '320', false);
      pushAttempt(hashes.mp3320 || catalogHash, '320', '320', true);
    }

    pushAttempt(hashes.ogg128, '128', '128', false);
    pushAttempt(hashes.mp3128 || catalogHash, '128', '128', false);
    pushAttempt(catalogHash, '', '128', false);
    pushAttempt(catalogHash, '128', '128', true);

    const urlMetaOpts = { albumId: song.albumId, albumAudioId: song.mixSongId };
    const desiredRank = QUALITY_TIER_RANK[preferredQuality] || 1;
    let bestOfficial: ResolvedStream | null = null;
    const probedTiers = new Set<AudioQuality>();
    let sawBuyReject = false;

    const finalizeOfficialQualities = (winner: ResolvedStream): ResolvedStream => {
      const winRank = QUALITY_TIER_RANK[winner.quality] || 1;
      const baseList = availableQualities?.length
        ? Array.from(new Set<AudioQuality>([...availableQualities, winner.quality]))
        : qualitiesUpTo(winner.quality);
      // Prune higher tiers that were actually probed and rejected/unavailable for this account+track
      const honestAvail = baseList.filter((q) => {
        const r = QUALITY_TIER_RANK[q] || 1;
        if (r <= winRank) return true;
        return !probedTiers.has(q);
      });
      let capReason: string | undefined;
      if (winRank < desiredRank) {
        capReason = sawBuyReject
          ? `該曲高音質需 VIP / 單曲權限 · 目前帳號最高可播 ${formatQualityShortName(winner.quality)}`
          : `目前曲目實測最高下發 ${formatQualityShortName(winner.quality)}`;
      }
      return {
        ...winner,
        availableQualities: honestAvail.length ? honestAvail : [winner.quality],
        qualityCapReason: capReason,
      };
    };

    for (const attempt of attempts) {
      probedTiers.add(attempt.label);
      try {
        const res = attempt.useNew
          ? await kugouApi.getSongUrlNew(attempt.hash, attempt.quality, { albumAudioId: song.mixSongId })
          : await kugouApi.getSongUrl(attempt.hash, attempt.quality, urlMetaOpts);
        const chosenUrl = attempt.useNew
          ? pickPrivUrlForQuality(res?.body, attempt.label)
          : extractUrlsFromPayload(res?.body)[0] || '';
        if (!chosenUrl) continue;

        // Intercept KuGou `fail_process: ['buy']` on higher-tier probes (returns 30s preview URL)
        if (hasBuyFailProcess(res?.body) && attempt.label !== '128') {
          sawBuyReject = true;
          continue;
        }

        const verified = formatVerifiedQualityTag(res?.body, attempt.label, chosenUrl, song.duration);
        const trial = isTrialSnippet(res?.body, song.duration, verified.quality, chosenUrl);
        const effectiveAvail = availableQualities?.length
          ? Array.from(new Set<AudioQuality>([...availableQualities, verified.quality]))
          : undefined;
        const candidate: ResolvedStream = {
          url: chosenUrl,
          quality: verified.quality,
          sourceTag: verified.sourceTag,
          isUnblocked: false,
          cacheKey: trial ? undefined : buildAudioCacheKey(song, verified.quality, verified.sourceTag, false),
          availableQualities: effectiveAvail,
        };
        if (trial) {
          sawBuyReject = true;
          if (!fallbackTrial) fallbackTrial = candidate;
          continue;
        }
        const candRank = QUALITY_TIER_RANK[candidate.quality] || 1;
        if (!bestOfficial || candRank > (QUALITY_TIER_RANK[bestOfficial.quality] || 0)) {
          bestOfficial = candidate;
        }
        // Satisfied requested quality (or attempt already stepped down to <= candidate quality) -> return immediately!
        if (candRank >= desiredRank || candRank >= (QUALITY_TIER_RANK[attempt.label] || 1)) {
          // Only keep hunting if we haven't met desiredRank AND there are still higher-tier attempts left ahead
          const remainingBetter =
            candRank < desiredRank &&
            attempts
              .slice(attempts.indexOf(attempt) + 1)
              .some((rem) => (QUALITY_TIER_RANK[rem.label] || 1) > candRank);
          if (!remainingBetter) {
            const finalized = finalizeOfficialQualities(bestOfficial);
            setCachedResolvedStream(song, preferredQuality, finalized);
            return finalized;
          }
        }
      } catch {
        // continue
      }
    }

    if (bestOfficial) {
      const finalized = finalizeOfficialQualities(bestOfficial);
      setCachedResolvedStream(song, preferredQuality, finalized);
      return finalized;
    }

    // 1b. KuGou Concept Edition Official Favorite-Page Unlock (`ppage_id=356753938`, md3Music / EchoMusic parity):
    // Tracks favorited in the user's KuGou account can unlock full official playback even when marked no-copyright/gray!
    // Must execute BEFORE external unblock plugins and BEFORE 30s trial snippets.
    try {
      const favUnlockRes = await kugouApi.getSongUrl(catalogHash, '', {
        albumId: song.albumId,
        albumAudioId: song.mixSongId,
        ppageId: '356753938',
      });
      const favUrl = extractUrlsFromPayload(favUnlockRes?.body)[0] || '';
      if (favUrl && !isTrialSnippet(favUnlockRes?.body, song.duration, '128', favUrl)) {
        const verified = formatVerifiedQualityTag(favUnlockRes?.body, '128', favUrl, song.duration);
        const tag = song.isGray ? `官方收藏解鎖 · ${verified.sourceTag}` : verified.sourceTag;
        const unlocked: ResolvedStream = {
          url: favUrl,
          quality: verified.quality,
          sourceTag: tag,
          isUnblocked: false,
          cacheKey: buildAudioCacheKey(song, verified.quality, tag, false),
          availableQualities: qualitiesUpTo(verified.quality),
          qualityCapReason: song.isGray
            ? `官方收藏解鎖通道 · 目前最高 ${formatQualityShortName(verified.quality)}`
            : undefined,
        };
        setCachedResolvedStream(song, preferredQuality, unlocked);
        return unlocked;
      }
    } catch {
      // fall through cleanly to external audio.resolver plugins
    }
  }

  // 2. Pluggable external audio.resolver extension hook (follows user's priority order!)
  const isExternalPluginTrack =
    !song.hash && (Boolean(originPluginId) || /^(?:ncm|qqm|qishui)_/i.test(String(song.id || '')));
  if (enablePluginFallback || forcePluginFallback || (isExternalPluginTrack && hasPluginResolver)) {
    const resolvedExt = await pluginRuntime.resolveFallbackAudio(song, preferredQuality, {
      priorityOrder: postKugouPlugins.length ? postKugouPlugins : undefined,
    });
    if (resolvedExt) {
      const res: ResolvedStream = {
        ...resolvedExt,
        isUnblocked: true,
        cacheKey: buildAudioCacheKey(song, resolvedExt.quality, resolvedExt.sourceTag, true),
        availableQualities: qualitiesUpTo(resolvedExt.quality),
        qualityCapReason: `目前為解灰/外部音源「${resolvedExt.sourceTag || '擴充套件音源'}」 · 最高支援 ${formatQualityShortName(resolvedExt.quality)}`,
      };
      setCachedResolvedStream(song, preferredQuality, res);
      return res;
    }
  }

  // 3. Offline / weak-network local cache fallback (Media3 SimpleCache up to 2GB+!)
  if (!forcePluginFallback) {
    const offlineFallback = await tryResolveLocalCachedStream(song, preferredQuality);
    if (offlineFallback) {
      return {
        ...offlineFallback,
        availableQualities: [offlineFallback.quality],
        qualityCapReason: `目前為離線快取（${formatQualityShortName(offlineFallback.quality)}）`,
      };
    }
  }

  if (fallbackTrial) {
    return {
      ...fallbackTrial,
      sourceTag: '試聽片段',
      cacheKey: undefined,
      availableQualities: ['128'],
      qualityCapReason: '當前僅可試聽 30 秒片段，可開啟解灰或切換其他音源',
    };
  }

  throw new Error(
    hasPluginResolver ? '暫無可用音源，點擊「換源」試試其他擴充套件音源' : '暫無可用官方音源，可在「擴充套件外掛」中安裝音源擴充套件',
  );
}
