/**
 * iTunes 補齊資料的曲庫覆寫紀錄（v2.8.1）。
 *
 * 現有標籤寫入僅支援下載時寫入 MP3 / FLAC（AudioTagWriter），
 * 沒有原地改寫既有本地檔的 API；因此補齊結果與高解析封面存入
 * 曲庫覆寫快取（echoSystem kv，與設定 / 播放佇列同一持久化方式），
 * 顯示層（SongRow / 專輯頁 / localTrackToSong）讀取套用。
 * 本地播放零聯網不受影響：封面存的是已下載的 data URL，
 * 播放時不連 iTunes。
 *
 * 播放頁整合介面（另一組使用）：
 * - 歌手名：formatArtistDisplayName(song.artist, song.artistEnglishName)
 *   或 resolveArtistDisplayName(song)（含覆寫紀錄查詢）
 * - 封面：resolveSongCoverUrl(song)（覆寫封面優先）
 * - 發行日：song.releaseDate（YYYY-MM-DD）或 resolveSongReleaseDate(song)
 */
import { ref } from 'vue';
import type { Song } from '@/types/music';
import { echoSystem } from '@/native/echoSystem';
import { normalizeLibraryPath, songKeyOf } from '@/utils/libraryManagement';
import { isLocalAudioUri } from '@/services/playback/localOfflineGuard';
import {
  deriveArtistEnglishName,
  formatArtistDisplayName,
  type ItunesTrack,
} from './itunesClient';

export interface ItunesMetaOverride {
  /** 主鍵（songKeyOf）。 */
  key: string;
  /** 其他可對應到同一首歌的鍵（id / hash / 本地路徑）。 */
  aliases: string[];
  title?: string;
  artist?: string;
  album?: string;
  artistEnglishName?: string;
  /** YYYY-MM-DD */
  releaseDate?: string;
  genre?: string;
  trackNumber?: number;
  discNumber?: number;
  /** 已下載的高解析封面 data URL（曲庫封面快取）。 */
  coverDataUrl?: string;
  /** 封面來源網址（iTunes 高解析圖床），僅供追溯，不直接載入。 */
  coverSourceUrl?: string;
  itunesTrackId?: number;
  itunesCollectionId?: number;
  itunesArtistId?: number;
  updatedAt: number;
}

const STORAGE_KEY = 'itunes.meta-overrides.v1';

/** 覆寫紀錄版本號：顯示層 computed 讀它即可在補齊後自動更新。 */
export const itunesMetaVersion = ref(0);

let records: ItunesMetaOverride[] = [];
let loaded = false;
let loadPromise: Promise<void> | null = null;

function sanitizeRecord(raw: any): ItunesMetaOverride | null {
  if (!raw || typeof raw !== 'object') return null;
  const key = String(raw.key || '').trim();
  if (!key) return null;
  const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : undefined);
  const num = (v: unknown) => {
    const n = Number(v);
    return Number.isFinite(n) && n > 0 ? n : undefined;
  };
  return {
    key,
    aliases: Array.isArray(raw.aliases)
      ? raw.aliases.map((a: unknown) => String(a || '').trim()).filter(Boolean)
      : [],
    title: str(raw.title),
    artist: str(raw.artist),
    album: str(raw.album),
    artistEnglishName: str(raw.artistEnglishName),
    releaseDate: str(raw.releaseDate),
    genre: str(raw.genre),
    trackNumber: num(raw.trackNumber),
    discNumber: num(raw.discNumber),
    coverDataUrl:
      typeof raw.coverDataUrl === 'string' && raw.coverDataUrl.startsWith('data:image/')
        ? raw.coverDataUrl
        : undefined,
    coverSourceUrl: str(raw.coverSourceUrl),
    itunesTrackId: num(raw.itunesTrackId),
    itunesCollectionId: num(raw.itunesCollectionId),
    itunesArtistId: num(raw.itunesArtistId),
    updatedAt: Number(raw.updatedAt) || 0,
  };
}

/** 載入覆寫紀錄（只載一次；migration 安全：未知欄位忽略、壞資料丟棄）。 */
export function ensureItunesMetaLoaded(): Promise<void> {
  if (loaded) return Promise.resolve();
  if (!loadPromise) {
    loadPromise = echoSystem
      .kvGetJson<unknown[]>(STORAGE_KEY, [])
      .then((raw) => {
        records = (Array.isArray(raw) ? raw : [])
          .map(sanitizeRecord)
          .filter((r): r is ItunesMetaOverride => Boolean(r));
        loaded = true;
        itunesMetaVersion.value += 1;
      })
      .catch(() => {
        records = [];
        loaded = true;
      });
  }
  return loadPromise;
}

/** 一首歌所有可對應的鍵（主鍵優先）。 */
export function itunesMetaKeysOf(song: Partial<Song> | null | undefined): string[] {
  if (!song) return [];
  const keys: string[] = [];
  const push = (v: unknown) => {
    const clean = String(v ?? '').trim();
    if (clean && !keys.includes(clean)) keys.push(clean);
  };
  push(songKeyOf(song));
  if (song.hash) push(String(song.hash).toLowerCase());
  push(song.id);
  if (song.localFilePath) push(normalizeLibraryPath(song.localFilePath));
  if (song.resolvedUrl && isLocalAudioUri(song.resolvedUrl)) {
    push(normalizeLibraryPath(song.resolvedUrl));
  }
  return keys;
}

export function getItunesMetaOverride(
  song: Partial<Song> | null | undefined,
): ItunesMetaOverride | null {
  void itunesMetaVersion.value;
  const keys = itunesMetaKeysOf(song);
  if (!keys.length) return null;
  for (const record of records) {
    if (keys.includes(record.key)) return record;
    if (record.aliases.some((a) => keys.includes(a))) return record;
  }
  return null;
}

async function persist(): Promise<void> {
  await echoSystem.kvSetJson(STORAGE_KEY, records);
}

/**
 * 儲存 / 合併一首歌的補齊紀錄。patch 中 undefined 的欄位保留舊值，
 * 不會把先前補好的資料清掉。
 */
export async function saveItunesMetaOverride(
  song: Song,
  patch: Partial<Omit<ItunesMetaOverride, 'key' | 'aliases' | 'updatedAt'>>,
): Promise<ItunesMetaOverride> {
  await ensureItunesMetaLoaded();
  const keys = itunesMetaKeysOf(song);
  const key = keys[0] || song.id || song.title;
  const existing = getItunesMetaOverride(song);
  const merged: ItunesMetaOverride = {
    ...(existing ?? { key, aliases: keys, updatedAt: 0 }),
    key: existing?.key ?? key,
    aliases: Array.from(new Set([...(existing?.aliases ?? []), ...keys])),
    updatedAt: Date.now(),
  };
  for (const [field, value] of Object.entries(patch)) {
    if (value !== undefined) {
      (merged as unknown as Record<string, unknown>)[field] = value;
    }
  }
  records = existing
    ? records.map((r) => (r === existing ? merged : r))
    : [...records, merged];
  await persist();
  itunesMetaVersion.value += 1;
  return merged;
}

/** 測試 / 診斷用：目前紀錄筆數。 */
export function itunesMetaRecordCount(): number {
  return records.length;
}

// ---------------------------------------------------------------------------
// 套用邏輯（純函式，可測）
// ---------------------------------------------------------------------------

export interface ItunesMetaPatch {
  title?: string;
  artist?: string;
  album?: string;
  artistEnglishName?: string;
  releaseDate?: string;
  genre?: string;
  trackNumber?: number;
  discNumber?: number;
  itunesTrackId?: number;
  itunesCollectionId?: number;
  itunesArtistId?: number;
}

/**
 * 由 iTunes 候選組出補齊 patch。預設只補空缺：本地已有值（使用者
 * 可能改過）的欄位不覆蓋；overwrite=true 時才以 iTunes 值取代
 * title / artist / album。英文名 / 發行日 / 曲風 / 曲號屬新增欄位，
 * 有值就補（本地已有英文名時不覆蓋，除非 overwrite）。
 */
export function buildItunesMetaPatch(
  song: Partial<Song>,
  candidate: ItunesTrack,
  opts: { overwrite?: boolean; artistEnglishName?: string } = {},
): ItunesMetaPatch {
  const overwrite = Boolean(opts.overwrite);
  const patch: ItunesMetaPatch = {
    itunesTrackId: candidate.trackId || undefined,
    itunesCollectionId: candidate.collectionId || undefined,
    itunesArtistId: candidate.artistId || undefined,
  };
  const isPlaceholder = (v: unknown) => {
    const clean = String(v ?? '').trim();
    return !clean || clean === '本地藝術家' || clean === '本地音樂' || clean === '未知歌手' || clean === '未知專輯';
  };
  if (candidate.trackName && (overwrite || isPlaceholder(song.title))) {
    patch.title = candidate.trackName;
  }
  if (candidate.artistName && (overwrite || isPlaceholder(song.artist))) {
    patch.artist = candidate.artistName;
  }
  if (candidate.collectionName && (overwrite || isPlaceholder(song.album))) {
    patch.album = candidate.collectionName;
  }
  const english =
    opts.artistEnglishName ||
    deriveArtistEnglishName(String(song.artist || ''), candidate.artistName);
  if (english && (overwrite || !song.artistEnglishName)) {
    patch.artistEnglishName = english;
  }
  if (candidate.releaseDate && (overwrite || !song.releaseDate)) {
    patch.releaseDate = candidate.releaseDate;
  }
  if (candidate.genre && (overwrite || !song.genre)) {
    patch.genre = candidate.genre;
  }
  if (candidate.trackNumber && (overwrite || !song.trackNumber)) {
    patch.trackNumber = candidate.trackNumber;
  }
  if (candidate.discNumber && (overwrite || !song.discNumber)) {
    patch.discNumber = candidate.discNumber;
  }
  return patch;
}

/** 把覆寫紀錄套到 Song 物件（就地修改，回傳同一物件方便串接）。 */
export function applyItunesMetaToSong<T extends Song>(
  song: T,
  record: ItunesMetaOverride | ItunesMetaPatch | null | undefined,
): T {
  if (!record) return song;
  if (record.title) song.title = record.title;
  if (record.artist) song.artist = record.artist;
  if (record.album) song.album = record.album;
  if (record.artistEnglishName) song.artistEnglishName = record.artistEnglishName;
  if (record.releaseDate) song.releaseDate = record.releaseDate;
  if (record.genre) song.genre = record.genre;
  if (record.trackNumber) song.trackNumber = record.trackNumber;
  if (record.discNumber) song.discNumber = record.discNumber;
  if (record.itunesTrackId) song.itunesTrackId = record.itunesTrackId;
  if (record.itunesCollectionId) song.itunesCollectionId = record.itunesCollectionId;
  if (record.itunesArtistId) song.itunesArtistId = record.itunesArtistId;
  const cover = (record as ItunesMetaOverride).coverDataUrl;
  if (cover) song.coverUrl = cover;
  return song;
}

/** 若已有覆寫紀錄就套用（localTrackToSong / 列表組裝時用，同步）。 */
export function applyItunesMetaOverrideSync<T extends Song>(song: T): T {
  void ensureItunesMetaLoaded();
  const record = getItunesMetaOverride(song);
  return record ? applyItunesMetaToSong(song, record) : song;
}

/** 顯示封面：覆寫封面（已下載 data URL）優先，其次歌曲原封面。 */
export function resolveSongCoverUrl(song: Partial<Song> | null | undefined): string {
  if (!song) return '';
  const record = getItunesMetaOverride(song);
  if (record?.coverDataUrl) return record.coverDataUrl;
  return song.coverUrl || '';
}

/** 顯示歌手名（含英文名組合），播放頁可直接用。 */
export function resolveArtistDisplayName(song: Partial<Song> | null | undefined): string {
  if (!song) return '';
  const record = getItunesMetaOverride(song);
  return formatArtistDisplayName(
    String(song.artist || record?.artist || ''),
    song.artistEnglishName || record?.artistEnglishName,
  );
}

/** 發行日期 YYYY-MM-DD（歌曲欄位優先，其次覆寫紀錄）。 */
export function resolveSongReleaseDate(song: Partial<Song> | null | undefined): string {
  if (!song) return '';
  return song.releaseDate || getItunesMetaOverride(song)?.releaseDate || '';
}

/**
 * 下載 iTunes 高解析封面為 data URL（使用者按下套用時才連線）。
 * 失敗拋錯，由 UI 顯示繁體提示；不回傳遠端網址冒充已套用，
 * 避免本地離線模式把遠端封面擋掉。
 */
export async function downloadArtworkDataUrl(
  url: string,
  fetchImpl?: (url: string) => Promise<Response>,
): Promise<string> {
  const doFetch = fetchImpl ?? (typeof fetch !== 'undefined' ? fetch : null);
  if (!doFetch || !url) throw new Error('artwork-unavailable');
  const res = await doFetch(url);
  if (!res.ok) throw new Error('artwork-http');
  const blob = await res.blob();
  if (!blob.size) throw new Error('artwork-empty');
  const mime = blob.type && blob.type.startsWith('image/') ? blob.type : 'image/jpeg';
  const buf = new Uint8Array(await blob.arrayBuffer());
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < buf.length; i += chunk) {
    binary += String.fromCharCode(...buf.subarray(i, i + chunk));
  }
  return `data:${mime};base64,${btoa(binary)}`;
}
