/**
 * 曲庫管理純工具：M3U/M3U8 匯入匯出、隱藏曲目判定、短曲目過濾。
 *
 * 不依賴 store / UI / 原生層；輸入採最小結構介面，與 `Song`
 * （src/types/music.ts）結構相容，呼叫端可直接傳 Song[]。
 */

/** 與 Song 結構相容的最小曲目介面；多餘欄位一律忽略。 */
export interface LibraryTrackLike {
  id?: string;
  hash?: string;
  title?: string;
  artist?: string;
  album?: string;
  /** 秒；0 / 負數 / 未提供視為未知時長。 */
  duration?: number | null;
  localFilePath?: string;
  localFileName?: string;
  resolvedUrl?: string;
  /** 通用路徑欄位（匯入條目或自訂來源）。 */
  path?: string;
  uri?: string;
  url?: string;
}

export type M3uLocationKind =
  | 'relative-path'
  | 'absolute-path'
  | 'file-uri'
  | 'content-uri'
  | 'http-url'
  | 'https-url'
  | 'other-uri';

export interface M3uEntry {
  /** 播放清單中原樣記載的位置（僅去除前後空白，不改寫）。 */
  path: string;
  kind: M3uLocationKind;
  /** #EXTINF 標籤拆出的歌手；無標籤或標籤無「歌手 - 歌名」分隔時為 undefined。 */
  artist?: string;
  /** #EXTINF 標籤拆出的歌名；無標籤時為 undefined。 */
  title?: string;
  /** #EXTINF 秒數；-1 或缺漏視為未知（null）。 */
  durationSec: number | null;
  /** 有傳入 basePath 且為相對路徑時，解析後的完整路徑。 */
  resolvedPath?: string;
}

export interface ParseM3uOptions {
  /**
   * 播放清單檔所在資料夾。提供時，相對路徑條目會多帶 resolvedPath；
   * 絕對路徑與各式 URI 不受影響，path 本身永遠保留原樣。
   */
  basePath?: string;
}

export interface SerializeM3uOptions {
  /** 是否輸出 #EXTINF 行，預設 true。 */
  includeExtinf?: boolean;
  /** 換行字元，預設 '\n'；部分舊播放器偏好 '\r\n'。 */
  lineEnding?: '\n' | '\r\n';
  /** 是否在檔首加上 UTF-8 BOM（M3U8 常見），預設 false。 */
  bom?: boolean;
  /**
   * 提供時，位於此資料夾底下的絕對路徑改寫成相對路徑輸出，
   * 方便整個資料夾搬移；不在其下的路徑維持原樣。
   */
  basePath?: string;
  /** 無可用路徑的曲目如何處理：'skip'（預設）略過、'throw' 拋錯。 */
  onMissingPath?: 'skip' | 'throw';
}

/**
 * 匯出 / 判定時取曲目位置的優先序：
 * localFilePath > path > uri > resolvedUrl > url > localFileName。
 * 本機檔案路徑優先於遠端 resolvedUrl，避免本機曲庫匯出成串流網址；
 * localFileName 只有檔名、資訊最少，故排最後。
 */
export function trackPathOf(track: LibraryTrackLike): string {
  const candidates = [
    track.localFilePath,
    track.path,
    track.uri,
    track.resolvedUrl,
    track.url,
    track.localFileName,
  ];
  for (const candidate of candidates) {
    const clean = String(candidate ?? '').trim();
    if (clean) return clean;
  }
  return '';
}

export function classifyM3uLocation(location: string): M3uLocationKind {
  const clean = String(location ?? '').trim();
  if (/^file:/i.test(clean)) return 'file-uri';
  if (/^content:/i.test(clean)) return 'content-uri';
  if (/^https:\/\//i.test(clean)) return 'https-url';
  if (/^http:\/\//i.test(clean)) return 'http-url';
  // Windows 磁碟（C:\ 或 C:/）、UNC（\\share）、POSIX 絕對路徑
  if (/^[a-zA-Z]:[\\/]/.test(clean) || /^\\\\/.test(clean) || clean.startsWith('/')) {
    return 'absolute-path';
  }
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(clean)) return 'other-uri';
  return 'relative-path';
}

/** file:// URI 轉本機路徑（百分號解碼）；非 file URI 原樣回傳。 */
export function fileUriToPath(uri: string): string {
  const clean = String(uri ?? '').trim();
  if (!/^file:/i.test(clean)) return clean;
  let rest = clean.replace(/^file:\/\//i, '');
  // file://host/path：localhost 與空 host 視為本機，其餘保留為 UNC 形式
  const hostMatch = rest.match(/^([^/]*)\/(.*)$/);
  if (hostMatch && hostMatch[1] && hostMatch[1].toLowerCase() !== 'localhost') {
    rest = `//${hostMatch[1]}/${hostMatch[2]}`;
  } else if (hostMatch) {
    rest = `/${hostMatch[2]}`;
  }
  try {
    rest = decodeURIComponent(rest);
  } catch {
    // 百分號編碼損壞時保留原樣，不讓匯入整批失敗
  }
  // /C:/Music → C:/Music
  if (/^\/[a-zA-Z]:\//.test(rest)) rest = rest.slice(1);
  return rest;
}

/**
 * 路徑正規化（供比對用，不改寫顯示值）：
 * - file:// 先轉本機路徑並解碼
 * - 反斜線轉斜線、合併重複斜線、解析 . / .. 片段（URI 除外）
 * - 去除結尾斜線（根目錄除外）
 * - content:// 與 http(s):// 保留原樣結構（%2F 等編碼不解，避免破壞 URI 語意）
 * 大小寫保留；比對時是否忽略大小寫由 hidden 工具的 options 決定。
 */
export function normalizeLibraryPath(raw: string): string {
  let clean = String(raw ?? '').trim();
  if (!clean) return '';
  const kind = classifyM3uLocation(clean);
  if (kind === 'file-uri') clean = fileUriToPath(clean);
  if (kind === 'content-uri' || kind === 'http-url' || kind === 'https-url' || kind === 'other-uri') {
    return clean.replace(/\/+$/, '') || clean;
  }

  const isUnc = /^\\\\/.test(clean);
  clean = clean.replace(/\\/g, '/');
  const driveMatch = clean.match(/^[a-zA-Z]:/);
  const isAbsolute = clean.startsWith('/') || Boolean(driveMatch) || isUnc;
  const prefix = isUnc ? '//' : driveMatch ? `${driveMatch[0]}/` : clean.startsWith('/') ? '/' : '';
  const body = clean.slice(driveMatch ? 2 : 0).replace(/^\/+/, '');

  const segments: string[] = [];
  for (const segment of body.split('/')) {
    if (!segment || segment === '.') continue;
    if (segment === '..') {
      if (segments.length > 0 && segments[segments.length - 1] !== '..') {
        segments.pop();
      } else if (!isAbsolute) {
        segments.push('..');
      }
      continue;
    }
    segments.push(segment);
  }
  const joined = segments.join('/');
  if (!joined) return prefix || '';
  return prefix + joined;
}

/** 路徑所在資料夾（正規化後）；無資料夾成分回 ''，根目錄回 '/'。 */
export function folderOfPath(raw: string): string {
  const normalized = normalizeLibraryPath(raw);
  if (!normalized) return '';
  const idx = normalized.lastIndexOf('/');
  if (idx < 0) return '';
  if (idx === 0) return '/';
  // C:/a.mp3 → C:/ ；//share/a.mp3 → //share
  const folder = normalized.slice(0, idx);
  return /^[a-zA-Z]:$/.test(folder) ? `${folder}/` : folder;
}

function resolveRelativePath(basePath: string, relativePath: string): string {
  const base = normalizeLibraryPath(basePath);
  if (!base) return normalizeLibraryPath(relativePath);
  return normalizeLibraryPath(`${base}/${relativePath.replace(/\\/g, '/')}`);
}

function toRelativePath(basePath: string, absolutePath: string): string | null {
  const base = normalizeLibraryPath(basePath);
  const target = normalizeLibraryPath(absolutePath);
  if (!base || !target) return null;
  const baseLower = base.toLowerCase();
  const targetLower = target.toLowerCase();
  if (targetLower === baseLower) return null;
  const prefix = base.endsWith('/') ? baseLower : `${baseLower}/`;
  if (!targetLower.startsWith(prefix)) return null;
  return target.slice(prefix.length);
}

/** 拆 #EXTINF 標籤：「歌手 - 歌名」以第一個分隔符為準。 */
function splitExtinfLabel(label: string): { artist?: string; title?: string } {
  const clean = label.trim();
  if (!clean) return {};
  const match = clean.match(/^(.+?)\s+[-–—]\s+(.+)$/);
  if (match) {
    return { artist: match[1].trim(), title: match[2].trim() };
  }
  return { title: clean };
}

/**
 * 解析 #EXTINF 行。支援常見變體：
 *   #EXTINF:213,歌手 - 歌名
 *   #EXTINF:-1 tvg-id="x" group-title="a,b",標籤（屬性值內的逗號不算分隔）
 *   #EXTINF:213 （無標籤）
 * 無法辨識回 null。
 */
function parseExtinfLine(
  line: string,
): { durationSec: number | null; artist?: string; title?: string } | null {
  const match = line.match(/^#EXTINF:\s*(-?\d+(?:\.\d+)?)?\s*(.*)$/i);
  if (!match) return null;
  const rawDuration = match[1] !== undefined ? Number(match[1]) : NaN;
  const durationSec = Number.isFinite(rawDuration) && rawDuration >= 0 ? rawDuration : null;

  let rest = match[2] ?? '';
  if (rest.startsWith(',')) {
    rest = rest.slice(1);
  } else if (rest) {
    // 屬性區段：找引號外的第一個逗號，之後才是標籤
    let inQuotes = false;
    let labelStart = -1;
    for (let i = 0; i < rest.length; i += 1) {
      const ch = rest[i];
      if (ch === '"') inQuotes = !inQuotes;
      else if (ch === ',' && !inQuotes) {
        labelStart = i + 1;
        break;
      }
    }
    rest = labelStart >= 0 ? rest.slice(labelStart) : '';
  }
  return { durationSec, ...splitExtinfLabel(rest) };
}

/**
 * 解析 M3U/M3U8 文字。
 * - 容忍 BOM、CRLF/CR、空行、# 開頭註解與未知指令（如 #EXTGRP、#EXTVLCOPT）
 * - #EXTM3U 檔頭可有可無；無檔頭的純路徑清單也接受
 * - #EXTINF 套用到下一個非註解行；連續多個 EXTINF 以最後一個為準；
 *   檔尾懸空的 EXTINF 直接丟棄
 * - 路徑原樣保留（相對/絕對/file:///content:///http(s) 皆可）
 */
export function parseM3u(text: string, options: ParseM3uOptions = {}): M3uEntry[] {
  const clean = String(text ?? '').replace(/^\uFEFF/, '');
  const entries: M3uEntry[] = [];
  let pending: { durationSec: number | null; artist?: string; title?: string } | null = null;

  for (const rawLine of clean.split(/\r\n|\r|\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    if (line.startsWith('#')) {
      if (/^#EXTINF:/i.test(line)) {
        pending = parseExtinfLine(line);
      }
      // 其餘註解/指令不清除 pending，EXTINF 後夾註解仍套用到下一首
      continue;
    }
    const kind = classifyM3uLocation(line);
    const entry: M3uEntry = {
      path: line,
      kind,
      durationSec: pending?.durationSec ?? null,
    };
    if (pending?.artist) entry.artist = pending.artist;
    if (pending?.title) entry.title = pending.title;
    if (options.basePath && kind === 'relative-path') {
      entry.resolvedPath = resolveRelativePath(options.basePath, line);
    }
    entries.push(entry);
    pending = null;
  }
  return entries;
}

function fileStemOf(location: string): string {
  const normalized = normalizeLibraryPath(location);
  const base = normalized.split('/').pop() ?? '';
  const dot = base.lastIndexOf('.');
  const stem = dot > 0 ? base.slice(0, dot) : base;
  try {
    return decodeURIComponent(stem);
  } catch {
    return stem;
  }
}

function sanitizeExtinfText(value: string): string {
  return value.replace(/[\r\n]+/g, ' ').trim();
}

/** 產生 #EXTINF 行：秒數四捨五入、未知為 -1，標籤為「歌手 - 歌名」。 */
export function buildExtinfLine(track: LibraryTrackLike, location: string): string {
  const duration = Number(track.duration);
  const seconds = Number.isFinite(duration) && duration > 0 ? Math.round(duration) : -1;
  const artist = sanitizeExtinfText(String(track.artist ?? ''));
  const title = sanitizeExtinfText(String(track.title ?? ''));
  let label: string;
  if (artist && title) label = `${artist} - ${title}`;
  else if (title) label = title;
  else if (artist) label = artist;
  else label = sanitizeExtinfText(fileStemOf(location)) || '未知曲目';
  return `#EXTINF:${seconds},${label}`;
}

/**
 * 序列化為 M3U8 文字（#EXTM3U 檔頭 + 每首 EXTINF + 路徑）。
 * 路徑優先序見 trackPathOf；M3uEntry 可直接傳入（durationSec 會被採用）。
 */
export function serializeM3u(
  tracks: readonly (LibraryTrackLike & { durationSec?: number | null })[],
  options: SerializeM3uOptions = {},
): string {
  const lineEnding = options.lineEnding ?? '\n';
  const includeExtinf = options.includeExtinf ?? true;
  const lines: string[] = ['#EXTM3U'];

  for (const track of tracks) {
    let location = trackPathOf(track);
    if (!location) {
      if (options.onMissingPath === 'throw') {
        throw new Error(`曲目缺少可用路徑，無法匯出：${track.title ?? track.id ?? '(未知曲目)'}`);
      }
      continue;
    }
    if (options.basePath && classifyM3uLocation(location) === 'absolute-path') {
      location = toRelativePath(options.basePath, location) ?? location;
    }
    if (includeExtinf) {
      const withDuration: LibraryTrackLike = {
        ...track,
        duration: track.duration ?? track.durationSec ?? undefined,
      };
      lines.push(buildExtinfLine(withDuration, location));
    }
    lines.push(location);
  }
  return `${options.bom ? '\uFEFF' : ''}${lines.join(lineEnding)}${lineEnding}`;
}

// ---------------------------------------------------------------------------
// 隱藏曲目判定
// ---------------------------------------------------------------------------

export interface HiddenTrackCriteria {
  /** 曲目鍵集合（hash / id / 路徑，見 songKeyOf）。 */
  songKeys?: Iterable<string>;
  /** 隱藏的個別檔案路徑（file:// 與一般路徑可混用）。 */
  paths?: Iterable<string>;
  /** 隱藏的資料夾；其下所有子路徑（含子資料夾）一併隱藏。 */
  folders?: Iterable<string>;
}

export interface HiddenTrackOptions {
  /**
   * 比對是否區分大小寫，預設 false（Windows/macOS 檔案系統不分大小寫，
   * 且 hash 鍵本來就以小寫儲存）。Android 區分大小寫的同名檔案極罕見，
   * 需要嚴格比對時傳 true。
   */
  caseSensitive?: boolean;
}

export interface HiddenTrackIndex {
  songKeys: ReadonlySet<string>;
  paths: ReadonlySet<string>;
  folders: readonly string[];
  caseSensitive: boolean;
}

/**
 * 曲目的穩定鍵：hash（小寫，與 stats store 一致）> id > 正規化路徑。
 * 全缺時回 ''。
 */
export function songKeyOf(track: LibraryTrackLike): string {
  const hash = String(track.hash ?? '').trim();
  if (hash) return hash.toLowerCase();
  const id = String(track.id ?? '').trim();
  if (id) return id;
  const path = trackPathOf(track);
  return path ? normalizeLibraryPath(path) : '';
}

/** 單一鍵值正規化：去空白；路徑型鍵做路徑正規化，其餘原樣（大小寫由比對端處理）。 */
export function normalizeTrackKey(key: string): string {
  const clean = String(key ?? '').trim();
  if (!clean) return '';
  if (clean.includes('/') || clean.includes('\\') || /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(clean)) {
    return normalizeLibraryPath(clean);
  }
  return clean;
}

function fold(value: string, caseSensitive: boolean): string {
  return caseSensitive ? value : value.toLowerCase();
}

export function createHiddenTrackIndex(
  criteria: HiddenTrackCriteria = {},
  options: HiddenTrackOptions = {},
): HiddenTrackIndex {
  const caseSensitive = options.caseSensitive ?? false;
  const songKeys = new Set<string>();
  for (const key of criteria.songKeys ?? []) {
    const normalized = normalizeTrackKey(key);
    if (normalized) songKeys.add(fold(normalized, caseSensitive));
  }
  const paths = new Set<string>();
  for (const path of criteria.paths ?? []) {
    const normalized = normalizeLibraryPath(path);
    if (normalized) paths.add(fold(normalized, caseSensitive));
  }
  const folders: string[] = [];
  for (const folder of criteria.folders ?? []) {
    const normalized = normalizeLibraryPath(folder);
    if (normalized) folders.push(fold(normalized, caseSensitive));
  }
  return { songKeys, paths, folders, caseSensitive };
}

function isIndex(value: HiddenTrackCriteria | HiddenTrackIndex): value is HiddenTrackIndex {
  return (value as HiddenTrackIndex).songKeys instanceof Set;
}

/**
 * 曲目是否被隱藏：鍵命中、路徑命中、或位於任一隱藏資料夾之下。
 * 資料夾比對以路徑片段邊界為準（/Music/Rock 不會誤傷 /Music/Rockabilly）。
 * 大批判定請先 createHiddenTrackIndex 再傳入，避免重複正規化。
 */
export function isHiddenTrack(
  track: LibraryTrackLike,
  hidden: HiddenTrackCriteria | HiddenTrackIndex,
  options: HiddenTrackOptions = {},
): boolean {
  const index = isIndex(hidden) ? hidden : createHiddenTrackIndex(hidden, options);
  if (index.songKeys.size === 0 && index.paths.size === 0 && index.folders.length === 0) {
    return false;
  }
  const { caseSensitive } = index;

  const key = songKeyOf(track);
  if (key && index.songKeys.has(fold(normalizeTrackKey(key), caseSensitive))) return true;
  // hash 與 id 互為備援：以 id 隱藏時，帶 hash 的同一首也要命中，反之亦然
  const id = String(track.id ?? '').trim();
  if (id && index.songKeys.has(fold(id, caseSensitive))) return true;
  const hash = String(track.hash ?? '').trim().toLowerCase();
  if (hash && index.songKeys.has(fold(hash, caseSensitive))) return true;

  const rawPath = trackPathOf(track);
  if (!rawPath) return false;
  const path = fold(normalizeLibraryPath(rawPath), caseSensitive);
  if (index.paths.has(path)) return true;
  // 鍵集合裡也可能直接存了路徑
  if (index.songKeys.has(path)) return true;
  for (const folder of index.folders) {
    const prefix = folder.endsWith('/') ? folder : `${folder}/`;
    if (path === folder || path.startsWith(prefix)) return true;
  }
  return false;
}

export function filterVisibleTracks<T extends LibraryTrackLike>(
  tracks: readonly T[],
  hidden: HiddenTrackCriteria | HiddenTrackIndex,
  options: HiddenTrackOptions = {},
): T[] {
  const index = isIndex(hidden) ? hidden : createHiddenTrackIndex(hidden, options);
  return tracks.filter((track) => !isHiddenTrack(track, index));
}

// ---------------------------------------------------------------------------
// 短曲目（60 秒以下）過濾
// ---------------------------------------------------------------------------

export interface ShortTrackOptions {
  /** 門檻秒數，預設 60；時長「小於」門檻才算短，恰好等於門檻保留。 */
  minDurationSec?: number;
  /**
   * 未知時長（未提供 / 0 / 負數 / NaN）是否保留，預設 true：
   * 掃描未探測到時長的正常歌曲不該被誤殺。
   */
  keepUnknownDuration?: boolean;
}

export function isShortTrack(
  trackOrDuration: LibraryTrackLike | number | null | undefined,
  options: ShortTrackOptions = {},
): boolean {
  const minDurationSec = options.minDurationSec ?? 60;
  const keepUnknown = options.keepUnknownDuration ?? true;
  const duration =
    typeof trackOrDuration === 'number' || trackOrDuration == null
      ? trackOrDuration
      : trackOrDuration.duration;
  const value = Number(duration);
  if (!Number.isFinite(value) || value <= 0) return !keepUnknown;
  return value < minDurationSec;
}

export function filterShortTracks<T extends LibraryTrackLike>(
  tracks: readonly T[],
  options: ShortTrackOptions & { enabled?: boolean } = {},
): T[] {
  if (options.enabled === false) return [...tracks];
  return tracks.filter((track) => !isShortTrack(track, options));
}

// ---------------------------------------------------------------------------
// 組合過濾（隱藏 + 短曲目），供曲庫清單一次套用
// ---------------------------------------------------------------------------

export interface LibraryFilterOptions extends HiddenTrackOptions, ShortTrackOptions {
  hidden?: HiddenTrackCriteria | HiddenTrackIndex;
  /** 是否啟用短曲目過濾，預設 false（由設定開關決定）。 */
  hideShortTracks?: boolean;
}

export function filterLibraryTracks<T extends LibraryTrackLike>(
  tracks: readonly T[],
  options: LibraryFilterOptions = {},
): T[] {
  let result = [...tracks];
  if (options.hidden) {
    result = filterVisibleTracks(result, options.hidden, options);
  }
  if (options.hideShortTracks) {
    result = filterShortTracks(result, options);
  }
  return result;
}
