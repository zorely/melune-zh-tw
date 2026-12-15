import type { LocalAudioTrackInfo } from '@/native/echoSystem';
import { echoSystem } from '@/native/echoSystem';
import { kugouApi } from '@/services/kugou/kugouEngine';
import type { CloudSongItem } from '@/types/music';

const LOCAL_COVER_CACHE_KEY = 'desktop.local.coverCache.v1';
const CLOUD_COVER_CACHE_KEY = 'desktop.cloud.coverCache.v1';
const MAX_CACHE_ENTRIES = 800;

const GENERIC_ALBUM_SET = new Set([
  '',
  '本地音樂',
  '本地音乐',
  '本地音訊',
  '本地音频',
  'local',
  'unknown',
  'unknown album',
  '未知專輯',
  '未知专辑',
  '拖入播放',
  '我的雲端硬碟',
  '我的云盘',
]);

const GENERIC_ARTIST_SET = new Set([
  '',
  '本地藝術家',
  '本地艺术家',
  '未知歌手',
  'unknown',
  'unknown artist',
  '我的雲端硬碟',
  '我的云盘',
]);

const AUDIO_EXT_RE = /\.(flac|mp3|wav|m4a|aac|ogg|opus|alac|ape|wma)$/i;
const TRACK_NUM_PREFIX_RE = /^\s*\d{1,3}[\s._-]+/;
const QUALITY_BRACKET_RE =
  /[\[\(【（]\s*(?:flac|hq|sq|hr|hi-?res|320k|128k|mp3|wav|m4a|lossless|无损|無損|母带|母帶|高品|标准|標準|试听|試聽)\s*[\]\)】）]/gi;

export function cleanTrackSearchTitle(raw: string): string {
  return String(raw || '')
    .replace(AUDIO_EXT_RE, '')
    .replace(QUALITY_BRACKET_RE, ' ')
    .replace(TRACK_NUM_PREFIX_RE, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function normalizeAlbumBucket(album?: string): string {
  const clean = String(album || '').trim();
  return GENERIC_ALBUM_SET.has(clean.toLowerCase()) ? '' : clean;
}

export function normalizeArtistBucket(artist?: string): string {
  const clean = String(artist || '').trim();
  return GENERIC_ARTIST_SET.has(clean.toLowerCase()) ? '' : clean;
}

/**
 * Propagates embedded or matched cover art across tracks sharing the same real album
 * (purely offline & instant).
 */
export function propagateSharedAlbumCovers<
  T extends { id: string; album?: string; coverUrl?: string; coverDataUrl?: string },
>(items: readonly T[]): Record<string, string> {
  const albumMap = new Map<string, string>();
  for (const item of items) {
    const cover = (item.coverDataUrl || item.coverUrl || '').trim();
    const albumKey = normalizeAlbumBucket(item.album).toLowerCase();
    if (cover && albumKey && !albumMap.has(albumKey)) {
      albumMap.set(albumKey, cover);
    }
  }

  const patches: Record<string, string> = {};
  if (!albumMap.size) return patches;

  for (const item of items) {
    const existing = (item.coverDataUrl || item.coverUrl || '').trim();
    if (existing) continue;
    const albumKey = normalizeAlbumBucket(item.album).toLowerCase();
    const shared = albumKey ? albumMap.get(albumKey) : undefined;
    if (shared) {
      patches[item.id] = shared;
    }
  }
  return patches;
}

async function readCoverCache(key: string): Promise<Record<string, string>> {
  const saved = await echoSystem.kvGetJson<Record<string, string>>(key, {}).catch(() => ({}));
  return saved && typeof saved === 'object' ? { ...saved } : {};
}

async function writeCoverCache(key: string, cache: Record<string, string>): Promise<void> {
  const entries = Object.entries(cache).filter(([, v]) => Boolean(v && v.trim()));
  const trimmed = entries.length > MAX_CACHE_ENTRIES ? entries.slice(entries.length - MAX_CACHE_ENTRIES) : entries;
  await echoSystem.kvSetJson(key, Object.fromEntries(trimmed)).catch(() => {});
}

async function matchCoverOnlineByMetadata(title: string, artist: string, durationSec?: number): Promise<string> {
  const cleanTitle = cleanTrackSearchTitle(title);
  if (!cleanTitle || cleanTitle.length < 1) return '';
  const cleanArtist = normalizeArtistBucket(artist);
  const query = cleanArtist ? `${cleanTitle} ${cleanArtist}` : cleanTitle;
  try {
    const res = await kugouApi.searchSongs(query, 1, 6);
    const candidates = (res?.songs || []).filter((s) => Boolean(s.coverUrl));
    if (!candidates.length) return '';

    const dur = Number(durationSec || 0);
    let best = candidates[0];
    let bestScore = -1;
    const lowerTitle = cleanTitle.toLowerCase();
    const lowerArtist = cleanArtist.toLowerCase();

    for (const c of candidates) {
      let score = 0;
      const ct = c.title.toLowerCase();
      const ca = c.artist.toLowerCase();
      if (ct === lowerTitle) score += 50;
      else if (ct.includes(lowerTitle) || lowerTitle.includes(ct)) score += 28;
      if (lowerArtist && (ca.includes(lowerArtist) || lowerArtist.includes(ca))) score += 25;
      if (dur > 10 && c.duration > 10) {
        const diff = Math.abs(dur - c.duration);
        if (diff <= 3) score += 20;
        else if (diff <= 10) score += 10;
      }
      if (score > bestScore) {
        bestScore = score;
        best = c;
      }
    }
    return best?.coverUrl || '';
  } catch {
    return '';
  }
}

export interface CoverHydrationProgress {
  done: number;
  total: number;
  matched: number;
}

/**
 * 3-Layer Local Music Cover Hydration:
 * 1) Persisted cache + Large local file cover DataURL reliability pass
 * 2) Instant offline shared-album cover propagation
 * 3) Optional bounded-concurrency (3) online cover match for remaining coverless tracks
 */
export async function hydrateLocalTrackCovers(
  tracks: readonly LocalAudioTrackInfo[],
  onPatch: (id: string, coverUrl: string) => void,
  options?: {
    allowOnline?: boolean;
    maxOnlineLookups?: number;
    onProgress?: (p: CoverHydrationProgress) => void;
    signal?: { aborted: boolean };
  },
): Promise<{ matched: number }> {
  const cache = await readCoverCache(LOCAL_COVER_CACHE_KEY);
  let dirty = false;
  let matched = 0;

  // Pass 1: apply cached covers & read large on-disk extracted covers via Rust DataURL fallback
  const working = tracks.map((t) => ({ ...t }));
  for (const tr of working) {
    if (options?.signal?.aborted) return { matched };
    if (tr.coverDataUrl) continue;
    if (
      tr.coverFilePath &&
      (!tr.coverUrl ||
        tr.coverUrl.startsWith('http://asset.localhost/') ||
        tr.coverUrl.startsWith('asset://localhost/'))
    ) {
      const dataUrl = await echoSystem.readLocalCoverDataUrl(tr.coverFilePath).catch(() => null);
      if (dataUrl) {
        tr.coverDataUrl = dataUrl;
        tr.coverUrl = dataUrl;
        onPatch(tr.id, dataUrl);
        matched += 1;
        continue;
      }
    }
    if (!tr.coverUrl && cache[tr.id]) {
      tr.coverUrl = cache[tr.id];
      onPatch(tr.id, cache[tr.id]);
      matched += 1;
    }
  }

  // Pass 2: offline album cover propagation
  const sharedPatches = propagateSharedAlbumCovers(working);
  for (const [id, url] of Object.entries(sharedPatches)) {
    const target = working.find((x) => x.id === id);
    if (target) {
      target.coverUrl = url;
      onPatch(id, url);
      matched += 1;
    }
  }

  if (!options?.allowOnline) {
    return { matched };
  }

  // Pass 3: online silent cover match for tracks that still have zero cover art
  const maxLookups = options.maxOnlineLookups ?? 60;
  const pending = working.filter((tr) => !(tr.coverDataUrl || tr.coverUrl)).slice(0, maxLookups);
  if (!pending.length) {
    options.onProgress?.({ done: 0, total: 0, matched });
    return { matched };
  }

  let cursor = 0;
  let done = 0;
  const total = pending.length;
  options.onProgress?.({ done: 0, total, matched });

  const worker = async () => {
    while (cursor < pending.length) {
      if (options?.signal?.aborted) return;
      const tr = pending[cursor++];
      const url = await matchCoverOnlineByMetadata(tr.title || tr.fileName, tr.artist, tr.duration);
      done += 1;
      if (url && !options?.signal?.aborted) {
        tr.coverUrl = url;
        cache[tr.id] = url;
        dirty = true;
        matched += 1;
        onPatch(tr.id, url);
      }
      options.onProgress?.({ done, total, matched });
    }
  };

  await Promise.all([worker(), worker(), worker()]);

  // Propagate newly matched album covers to sibling tracks from the same album
  const postPatches = propagateSharedAlbumCovers(working);
  for (const [id, url] of Object.entries(postPatches)) {
    cache[id] = url;
    dirty = true;
    matched += 1;
    onPatch(id, url);
  }

  if (dirty) {
    await writeCoverCache(LOCAL_COVER_CACHE_KEY, cache);
  }
  return { matched };
}

/**
 * Hydrates Cloud Disk track covers via:
 * 1) Persisted local cache (`desktop.cloud.coverCache.v1`)
 * 2) KuGou `/images/audio` batch hash lookup (20 per request)
 * 3) Gentle fallback search by title/artist for user-uploaded private tracks
 */
export async function hydrateCloudSongCovers(
  songs: readonly CloudSongItem[],
  onPatch: (songKey: string, coverUrl: string) => void,
  signal?: { aborted: boolean },
): Promise<number> {
  if (!songs.length) return 0;
  const cache = await readCoverCache(CLOUD_COVER_CACHE_KEY);
  let dirty = false;
  let hydratedCount = 0;

  const keyFor = (s: CloudSongItem) => (s.hash || s.kvId || s.id).toLowerCase();
  const missing: CloudSongItem[] = [];

  for (const song of songs) {
    if (song.coverUrl) continue;
    const k = keyFor(song);
    if (cache[k]) {
      onPatch(k, cache[k]);
      hydratedCount += 1;
    } else {
      missing.push(song);
    }
  }

  if (!missing.length || signal?.aborted) return hydratedCount;

  // Step 1: batch KuGou /images/audio hash lookup
  const withHash = missing.filter((s) => Boolean(s.hash));
  const resolvedByHash = withHash.length
    ? await kugouApi.batchFetchAudioCovers(
        withHash.map((s) => ({
          hash: s.hash,
          albumAudioId: s.mixSongId,
          filename: s.artist && s.artist !== '我的雲端硬碟' ? `${s.artist} - ${s.title}` : s.title,
        })),
      )
    : {};

  const stillMissing: CloudSongItem[] = [];
  for (const song of missing) {
    if (signal?.aborted) break;
    const k = keyFor(song);
    const byHash = song.hash ? resolvedByHash[song.hash.toLowerCase()] : '';
    if (byHash) {
      cache[k] = byHash;
      dirty = true;
      hydratedCount += 1;
      onPatch(k, byHash);
    } else {
      stillMissing.push(song);
    }
  }

  // Step 2: gentle search fallback for user-uploaded tracks without hash art (capped to 30 per pass)
  const fallbackTargets = stillMissing.slice(0, 30);
  let cursor = 0;
  const worker = async () => {
    while (cursor < fallbackTargets.length) {
      if (signal?.aborted) return;
      const song = fallbackTargets[cursor++];
      const k = keyFor(song);
      const url = await matchCoverOnlineByMetadata(song.title, song.artist, song.duration);
      if (url && !signal?.aborted) {
        cache[k] = url;
        dirty = true;
        hydratedCount += 1;
        onPatch(k, url);
      }
    }
  };
  await Promise.all([worker(), worker(), worker()]);

  if (dirty) {
    await writeCoverCache(CLOUD_COVER_CACHE_KEY, cache);
  }
  return hydratedCount;
}
