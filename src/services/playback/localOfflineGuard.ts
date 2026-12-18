import type { Song } from '@/types/music';
import { pickCoverUrl } from '@/utils/coverImage';

/**
 * Local-file offline guard (hard rule, 2026-12-15):
 * A local file must be played from the file itself and must never trigger
 * online matching / enrichment during playback or library browsing.
 * Online metadata completion is only allowed when the user explicitly
 * turns off local offline mode or explicitly invokes an online action,
 * and even then it may only fill cover/lyrics metadata — never replace
 * the playback source with a matched stream.
 */

export function isLocalAudioUri(url?: string | null): boolean {
  const clean = String(url || '').trim();
  if (!clean) return false;
  if (/^(?:content|file|blob|asset):/i.test(clean)) return true;
  // Tauri asset protocol + Capacitor file bridge serve on-device files over
  // a loopback-looking URL; they are local files, not online streams.
  if (/^https?:\/\/asset\.localhost\//i.test(clean)) return true;
  if (/^https?:\/\/localhost\/_capacitor_file_\//i.test(clean)) return true;
  // Bare filesystem paths handed over by local-music plugins / scanners.
  if (/^\/(?:storage|sdcard|mnt|data|Users|home|private|var|Volumes|tmp)\//i.test(clean)) return true;
  if (/^[a-zA-Z]:[\\/]/.test(clean)) return true;
  if (/^\\\\[^\\]+\\/.test(clean)) return true; // UNC path
  return false;
}

export function isLanNasAudioUri(url?: string | null): boolean {
  const clean = String(url || '').trim();
  if (!/^http:\/\//i.test(clean)) return false;
  return /^http:\/\/(?:127\.0\.0\.1|192\.168\.\d{1,3}\.\d{1,3}|10\.\d{1,3}\.\d{1,3}\.\d{1,3}|169\.254\.\d{1,3}\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3}):\d+\/api\/v1\/stream\/local(?:[?#]|$)/i.test(
    clean,
  );
}

export function isRemoteStreamUri(url?: string | null): boolean {
  const clean = String(url || '').trim();
  return /^https?:\/\//i.test(clean) && !isLocalAudioUri(clean) && !isLanNasAudioUri(clean);
}

const LOCAL_SOURCE_TAG_RE =
  /本地|local\s*(?:audio|music|file|flac)|無線傳歌|无线传歌|lan_recv/i;

/**
 * True when a song originates from the on-device library, regardless of
 * whether its playable URI survived queue assembly. Such songs must never
 * be re-matched to an online stream as a playback source.
 */
export function isLocalSong(song?: Partial<Song> | null): boolean {
  if (!song) return false;
  if (isLocalAudioUri(song.resolvedUrl)) return true;
  if (song.localFilePath && String(song.localFilePath).trim()) return true;
  const rawHash = String(song.hash || '').trim().toLowerCase();
  const rawId = String(song.id || '').trim().toLowerCase();
  if (
    rawHash.startsWith('local_') ||
    rawHash.startsWith('local:') ||
    rawId.startsWith('local_') ||
    rawId.startsWith('local:') ||
    rawId.startsWith('lan_recv')
  ) {
    return true;
  }
  if (song.sourceTag && LOCAL_SOURCE_TAG_RE.test(song.sourceTag) && !isRemoteStreamUri(song.resolvedUrl)) {
    return true;
  }
  return false;
}

/** The on-device file URI for a local song, or '' when none is available. */
export function getLocalFileUri(song?: Partial<Song> | null): string {
  if (!song) return '';
  const resolved = String(song.resolvedUrl || '').trim();
  if (isLocalAudioUri(resolved)) return resolved;
  const path = String(song.localFilePath || '').trim();
  if (path) return isLocalAudioUri(path) ? path : path;
  return '';
}

export function logLocalOfflineBlock(action: string, song?: Partial<Song> | null): void {
  // Debug-only trace so blocked online work is visible in dev logs without
  // ever surfacing as a user-facing error or interrupting playback.
  console.debug(
    `[local-offline] blocked ${action} for local track "${String(song?.title || '')}"`,
  );
}

/**
 * Whether online enrichment (lyrics / cover / matching) may run for a song.
 * Local songs: only when local offline mode is explicitly turned off.
 * Online songs: always allowed.
 */
export function mayEnrichOnline(
  song: Partial<Song> | null | undefined,
  localOfflineModeEnabled: boolean,
): boolean {
  if (!isLocalSong(song)) return true;
  return !localOfflineModeEnabled;
}

/**
 * Airplane-mode acceptance (v2.2): while a local track is playing with
 * local offline mode on, upcoming-track prefetch must not issue network
 * requests either — only local upcoming tracks may be prepared ahead.
 * Online upcoming tracks resolve when playback actually reaches them.
 */
export function shouldPrefetchUpcoming(
  current: Partial<Song> | null | undefined,
  next: Partial<Song> | null | undefined,
  localOfflineModeEnabled: boolean,
): boolean {
  if (!next) return false;
  if (localOfflineModeEnabled && isLocalSong(current) && !isLocalSong(next)) return false;
  return true;
}

/**
 * Cover URL safe to render for a song: in local offline mode a local
 * track's remote coverUrl must never be loaded by any UI surface
 * (mini player, queue rows, lists) — only embedded/local artwork shows.
 */
export function visibleCoverUrlFor(
  song: Partial<Song> | null | undefined,
  localOfflineModeEnabled: boolean,
  displayCssPx = 56,
): string {
  if (!song) return '';
  // 靜態封面第一優先（1.0.0 封面管線簡化）：本地離線擋遠端封面時，
  // 退回本地縮圖／內嵌圖，絕不整張消失只剩棕色空白。
  if (localOfflineModeEnabled && isLocalSong(song) && isRemoteStreamUri(song.coverUrl)) {
    const thumb = String(song.coverThumbUrl || '').trim();
    if (thumb && !isRemoteStreamUri(thumb)) return thumb;
    return '';
  }
  // Resolution tier for this surface (thumb for rows, large/upgraded
  // remote for player-sized art) — never an upscaled small image.
  const picked = pickCoverUrl(song, displayCssPx);
  if (picked) return picked;
  const thumb = String(song.coverThumbUrl || '').trim();
  if (thumb && !(localOfflineModeEnabled && isLocalSong(song) && isRemoteStreamUri(thumb))) {
    return thumb;
  }
  return '';
}

/** 靜態封面來源標籤（診斷用）：一截圖看出封面卡在哪一層。 */
export function staticCoverSourceLabel(
  song: Partial<Song> | null | undefined,
  localOfflineModeEnabled: boolean,
  extractedCoverUrl = '',
): string {
  if (!song) return '無歌曲';
  if (extractedCoverUrl) return '內嵌封面（即時提取）';
  const cover = String(song.coverUrl || '').trim();
  const thumb = String(song.coverThumbUrl || '').trim();
  if (cover.startsWith('data:')) return 'iTunes 補圖（已下載）';
  if (cover && !isRemoteStreamUri(cover)) return '本地封面檔';
  if (cover && isRemoteStreamUri(cover)) {
    if (localOfflineModeEnabled && isLocalSong(song)) {
      return thumb && !isRemoteStreamUri(thumb)
        ? '遠端封面被本地離線擋下，退回本地縮圖'
        : '遠端封面被本地離線擋下，無本地封面';
    }
    return '遠端封面';
  }
  if (thumb) return '本地縮圖';
  return '無封面來源（顯示佔位圖）';
}
