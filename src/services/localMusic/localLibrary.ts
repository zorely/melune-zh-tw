// 本地音樂內建曲庫頁的共用邏輯（1.0.0 正式版）。
// 內建曲庫頁是 App 固定入口；原「本地音樂」擴充套件仍保留在商店，
// 可正常取得／開啟，兩者並存。掃描快取與 SAF 資料夾沿用原套件的
// 儲存鍵，兩邊讀寫同一份資料，不重複、不衝突。
import type { LocalAudioFolderInfo, LocalAudioTrackInfo } from '@/native/echoSystem';

export const LOCAL_MUSIC_PLUGIN_ID = 'melune-local-music';
export const LOCAL_MUSIC_ROUTE = '/local-music';
// 與原套件 ctx.storage 相同的鍵（ext.data.<id>:<key>）。
export const LOCAL_SCAN_CACHE_KEY = `ext.data.${LOCAL_MUSIC_PLUGIN_ID}:lastScan.v1`;
export const LOCAL_PREFS_KEY = `ext.data.${LOCAL_MUSIC_PLUGIN_ID}:prefs.v1`;

export interface LocalSafFolder {
  treeUri: string;
  path: string;
  label: string;
}

export interface LocalScanCache {
  tracks: LocalAudioTrackInfo[];
  folders: LocalAudioFolderInfo[];
  scannedAt: string;
}

export function normalizeSafFolders(input: unknown): LocalSafFolder[] {
  if (!Array.isArray(input)) return [];
  const seen = new Set<string>();
  const out: LocalSafFolder[] = [];
  for (const item of input) {
    const treeUri = String((item as LocalSafFolder)?.treeUri || '').trim();
    if (!treeUri || seen.has(treeUri)) continue;
    seen.add(treeUri);
    const path = String((item as LocalSafFolder)?.path || '').trim() || treeUri;
    const label = String((item as LocalSafFolder)?.label || path).trim() || '本機資料夾';
    out.push({ treeUri, path, label });
  }
  return out;
}

export function parseScanCache(raw: unknown): LocalScanCache {
  const obj = (raw && typeof raw === 'object' ? raw : {}) as Partial<LocalScanCache>;
  return {
    tracks: dedupeTracks(Array.isArray(obj.tracks) ? obj.tracks : []),
    folders: Array.isArray(obj.folders) ? obj.folders : [],
    scannedAt: typeof obj.scannedAt === 'string' ? obj.scannedAt : '',
  };
}

/** MediaStore 與 SAF 混合掃描去重：同一檔案只留一筆。 */
export function dedupeTracks(tracks: LocalAudioTrackInfo[]): LocalAudioTrackInfo[] {
  const seen = new Set<string>();
  const out: LocalAudioTrackInfo[] = [];
  for (const t of tracks) {
    if (!t || typeof t !== 'object') continue;
    const key = String(t.contentUri || t.id || '').trim();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(t);
  }
  return out;
}

function cleanMeta(value: string | undefined, fallback: string): string {
  const v = String(value || '').trim();
  if (!v || /^<unknown>$/i.test(v) || v === '未知歌手' || v === '未知专辑') return fallback;
  return v;
}

export function trackTitle(t: LocalAudioTrackInfo): string {
  const title = String(t.title || '').trim();
  if (title) return title;
  return String(t.fileName || '').replace(/\.[^.]+$/, '').trim() || '本地音訊';
}
export function trackArtist(t: LocalAudioTrackInfo): string {
  return cleanMeta(t.artist, '未知歌手');
}
export function trackAlbum(t: LocalAudioTrackInfo): string {
  return cleanMeta(t.album, '') || String(t.folder || '').trim() || '未知專輯';
}
export function trackFolder(t: LocalAudioTrackInfo): string {
  return String(t.folder || t.relativePath || '').trim() || '根目錄';
}

export interface LocalGroup {
  key: string;
  title: string;
  subtitle: string;
  coverUrl: string;
  tracks: LocalAudioTrackInfo[];
}

function groupBy(
  tracks: LocalAudioTrackInfo[],
  keyOf: (t: LocalAudioTrackInfo) => string,
  titleOf: (t: LocalAudioTrackInfo) => string,
  subtitleOf: (tracks: LocalAudioTrackInfo[]) => string,
): LocalGroup[] {
  const map = new Map<string, LocalGroup>();
  for (const t of tracks) {
    const key = keyOf(t);
    let g = map.get(key);
    if (!g) {
      g = { key, title: titleOf(t), subtitle: '', coverUrl: '', tracks: [] };
      map.set(key, g);
    }
    g.tracks.push(t);
    if (!g.coverUrl) g.coverUrl = t.coverThumbUrl || t.coverUrl || '';
  }
  const groups = [...map.values()];
  for (const g of groups) g.subtitle = subtitleOf(g.tracks);
  groups.sort((a, b) => a.title.localeCompare(b.title, 'zh-Hant'));
  return groups;
}

export function groupByAlbum(tracks: LocalAudioTrackInfo[]): LocalGroup[] {
  return groupBy(
    tracks,
    (t) => `${trackAlbum(t)}::${trackArtist(t)}`,
    (t) => trackAlbum(t),
    (ts) => `${trackArtist(ts[0])} · ${ts.length} 首`,
  );
}

export function groupByArtist(tracks: LocalAudioTrackInfo[]): LocalGroup[] {
  return groupBy(
    tracks,
    (t) => trackArtist(t),
    (t) => trackArtist(t),
    (ts) => `${ts.length} 首`,
  );
}

export function groupByFolder(tracks: LocalAudioTrackInfo[]): LocalGroup[] {
  return groupBy(
    tracks,
    (t) => trackFolder(t),
    (t) => trackFolder(t),
    (ts) => `${ts.length} 首`,
  );
}

export function filterTracks(
  tracks: LocalAudioTrackInfo[],
  keyword: string,
): LocalAudioTrackInfo[] {
  const kw = keyword.trim().toLowerCase();
  if (!kw) return tracks;
  return tracks.filter((t) =>
    [trackTitle(t), trackArtist(t), trackAlbum(t), t.fileName]
      .join(' ')
      .toLowerCase()
      .includes(kw),
  );
}
