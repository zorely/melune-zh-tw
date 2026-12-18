/**
 * Apple Music 動態封面自動抓取（v2.8.1 第 19 條）。
 *
 * 資料來源：第三方公開服務 m8tec/apple-music-animated-artworks 的
 * 公開 API（只呼叫公開端點，不複製該專案程式碼）：
 *   GET https://artwork.m8tec.top/api/v1/artwork/search?artist={}&album={}
 * 實測回應（2026-12-18）：
 *   找到：{ "url": "<方形 HLS m3u8>", "url_tall": "<直式 HLS m3u8>",
 *           "artist": "...", "album": "...", "isCached": true }
 *   找不到：{ "message": "No animated artwork found." }
 * m3u8 指向 Apple 圖床（mvod.itunes.apple.com）。主清單含多個
 * 解析度變體（H.264 / HEVC）；變體清單是單一 fMP4 檔的
 * byte-range 分段（#EXT-X-MAP + #EXT-X-BYTERANGE 依序平鋪整檔），
 * 因此整檔下載即為可直接播放的 mp4，不需轉檔、不需 HLS 播放器。
 *
 * 本地零聯網原則不變：只有使用者主動按「抓動態封面」才連線；
 * 下載後的 mp4 存進 App 檔案目錄（原生 downloadArtwork），
 * 之後播放只讀本地檔，離線照樣動。歌手＋專輯名到檔案路徑的
 * 對應關係（mapping）以 echoSystem kv 持久化。
 *
 * 專輯資料夾裡已有本地動態影片時永遠優先用本地影片，
 * 抓取快取只是沒有本地影片時的補位。
 *
 * 地區：iTunes 搜尋／補齊預設台灣區（country=TW，設定可切換）。
 * 本服務的公開 API 不支援地區參數（2026-12-18 核實：專案 README
 * 只記載 artist／album 與 url 兩種查詢；實測帶 country=ZZ 也被
 * 忽略、回同一筆快取），因此動態封面以歌手＋專輯名查詢，
 * 名稱以本地標籤為準（經 iTunes 台灣區補齊的資料即台灣區名稱）。
 */
import { ref } from 'vue';
import { echoSystem, motionCoverNative } from '@/native/echoSystem';
import {
  convertToTraditionalChars,
  ensureZhConvertLoaded,
  zhConvertVersion,
} from '@/utils/zhConvert';

export const ANIMATED_ARTWORK_API_BASE = 'https://artwork.m8tec.top/api/v1/artwork';

export type AnimatedArtworkErrorCode =
  | 'empty-query'
  | 'not-found'
  | 'network'
  | 'http'
  | 'parse'
  | 'unsupported'
  | 'download';

export class AnimatedArtworkError extends Error {
  code: AnimatedArtworkErrorCode;
  status?: number;
  constructor(code: AnimatedArtworkErrorCode, status?: number) {
    super(`animated-artwork:${code}`);
    this.name = 'AnimatedArtworkError';
    this.code = code;
    this.status = status;
  }
}

export interface AnimatedArtworkSearchResult {
  /** 方形版 HLS m3u8（可能為空字串）。 */
  squareUrl: string;
  /** 直式 tall 版 HLS m3u8（可能為空字串）。 */
  tallUrl: string;
  artist: string;
  album: string;
}

export interface AnimatedArtworkRecord {
  /** 對應鍵（animatedArtworkCacheKey）。 */
  key: string;
  artist: string;
  album: string;
  /** 已下載的方形 mp4 本地路徑。 */
  squarePath?: string;
  /** 已下載的直式 mp4 本地路徑。 */
  tallPath?: string;
  /** 來源 m3u8（僅供追溯，播放不載入）。 */
  squareSourceUrl?: string;
  tallSourceUrl?: string;
  bytes: number;
  updatedAt: number;
}

// ---------------------------------------------------------------------------
// 純函式：查詢網址 / 回應解析（容錯多種欄位名）/ 快取鍵
// ---------------------------------------------------------------------------

export function buildArtworkSearchUrl(artist: string, album: string): string {
  const params = new URLSearchParams({
    artist: String(artist || '').trim(),
    album: String(album || '').trim(),
  });
  return `${ANIMATED_ARTWORK_API_BASE}/search?${params.toString()}`;
}

function httpsUrlOrEmpty(raw: unknown): string {
  const clean = typeof raw === 'string' ? raw.trim() : '';
  return /^https:\/\//i.test(clean) ? clean : '';
}

function pickField(obj: Record<string, unknown>, names: string[]): unknown {
  for (const name of names) {
    if (obj[name] !== undefined && obj[name] !== null && obj[name] !== '') return obj[name];
  }
  return undefined;
}

/**
 * 解析搜尋回應。容錯：外層可能包 data / result / artwork；
 * 方形欄位名 url / squareUrl / square_url / artworkUrl；
 * 直式欄位名 url_tall / urlTall / tallUrl / tall_url。
 * 找不到（只有 message）或兩種版本皆缺時回 null。
 */
export function parseArtworkSearchResponse(raw: unknown): AnimatedArtworkSearchResult | null {
  if (!raw || typeof raw !== 'object') return null;
  let obj = raw as Record<string, unknown>;
  for (const wrapper of ['data', 'result', 'artwork']) {
    const inner = obj[wrapper];
    if (inner && typeof inner === 'object' && !Array.isArray(inner)) {
      obj = inner as Record<string, unknown>;
      break;
    }
  }
  const squareUrl = httpsUrlOrEmpty(
    pickField(obj, ['url', 'squareUrl', 'square_url', 'artworkUrl', 'animatedArtworkUrl']),
  );
  const tallUrl = httpsUrlOrEmpty(
    pickField(obj, ['url_tall', 'urlTall', 'tallUrl', 'tall_url', 'tallArtworkUrl']),
  );
  if (!squareUrl && !tallUrl) return null;
  return {
    squareUrl,
    tallUrl,
    artist: typeof obj.artist === 'string' ? obj.artist.trim() : '',
    album: typeof obj.album === 'string' ? obj.album.trim() : '',
  };
}

/**
 * 快取鍵正規化（v2.8.2 強化）：NFKC、全形轉半形、簡體字形折疊成
 * 繁體（只做字形 s2t，不做詞彙轉換，歌手名不會被改壞）、小寫、
 * 標點轉空白、空白摺疊。抓取時存的歌手／專輯名與播放時歌曲標籤
 * 常差在簡繁、標點與大小寫（例如專輯頁用顯示名抓取、播放用原始
 * 標籤查詢），舊版只做 NFKC＋小寫，鍵一差就查不到快取，封面
 * 看起來就像沒抓過。字典未載入時先原樣比對，載入後
 * zhConvertVersion 遞增，讀取端 computed 會自動重查。
 */
export function normalizeArtworkName(raw: string): string {
  return convertToTraditionalChars(String(raw || '').normalize('NFKC'))
    .toLowerCase()
    .replace(/['’`]/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function animatedArtworkCacheKey(artist: string, album: string): string {
  return `${normalizeArtworkName(artist)}|${normalizeArtworkName(album)}`;
}

/**
 * 主歌手名：去掉 feat.／featuring 段與合唱分隔後的第一位。
 * 專輯歌手常寫全名、單曲標籤常帶 feat.，兩邊取主歌手才對得上。
 */
export function primaryArtworkArtist(raw: string): string {
  const clean = String(raw || '').normalize('NFKC');
  const withoutFeat = clean
    .replace(/[（(][^）)]*\b(?:feat\.?|featuring|ft\.)\b[^）)]*[）)]/gi, ' ')
    .split(/\b(?:feat\.?|featuring|ft\.)\b/i)[0];
  const first = withoutFeat.split(/[、&/／×]/)[0] || '';
  return normalizeArtworkName(first);
}

const ALBUM_EDITION_SUFFIX_RE =
  /\s*[-–—]\s*(?:single|ep|deluxe(?:\s+edition)?|remaster(?:ed)?(?:\s+\d{4})?|explicit|clean|bonus\s+track\s+version)\s*$/i;
const ALBUM_EDITION_PAREN_RE =
  /[（([][^）)\]]*(?:deluxe|remaster|explicit|豪華|豪华|精裝|精装|特別|特别|限定|紀念|纪念)[^）)\]]*[）)\]]/gi;

/**
 * 專輯名核心：去掉版次尾綴（- Single／- EP／(Deluxe Edition)／
 * （豪華版）等）。本地標籤與 Apple 發行名常差在版次標示，
 * 動態封面是同一張，不該因此查不到。
 */
export function artworkAlbumCore(raw: string): string {
  let clean = String(raw || '').normalize('NFKC').trim();
  clean = clean.replace(ALBUM_EDITION_PAREN_RE, ' ');
  let prev = '';
  while (prev !== clean) {
    prev = clean;
    clean = clean.replace(ALBUM_EDITION_SUFFIX_RE, '').trim();
  }
  return normalizeArtworkName(clean);
}

/**
 * 快取紀錄比對分數（0 = 不對應）。以紀錄存的原始歌手／專輯名
 * 重新正規化比對，不依賴存下來的 key 字串，因此正規化規則
 * 升級後舊紀錄照樣查得到：
 * 100 歌手＋專輯正規化後完全相同
 *  80 主歌手相同＋專輯核心相同（feat.／版次差異）
 *  60 專輯核心相同＋歌手名互含（例如副標題帶「歌手 · 12 首」）
 */
export function animatedArtworkMatchScore(
  record: Pick<AnimatedArtworkRecord, 'artist' | 'album'>,
  artist: string,
  album: string,
): number {
  const queryArtist = normalizeArtworkName(artist);
  const queryAlbum = normalizeArtworkName(album);
  if (!queryArtist || !queryAlbum) return 0;
  const recordArtist = normalizeArtworkName(record.artist);
  const recordAlbum = normalizeArtworkName(record.album);
  if (recordArtist === queryArtist && recordAlbum === queryAlbum) return 100;
  const queryCore = artworkAlbumCore(album);
  const recordCore = artworkAlbumCore(record.album);
  if (!queryCore || queryCore !== recordCore) return 0;
  const queryPrimary = primaryArtworkArtist(artist);
  const recordPrimary = primaryArtworkArtist(record.artist);
  if (queryPrimary && queryPrimary === recordPrimary) return 80;
  if (
    recordArtist &&
    (recordArtist.includes(queryArtist) || queryArtist.includes(recordArtist))
  ) {
    return 60;
  }
  return 0;
}

/** 在紀錄清單中找最對應的一筆（分數最高；同分取最新抓取）。 */
export function matchAnimatedArtworkRecord(
  list: readonly AnimatedArtworkRecord[],
  artist: string,
  album: string,
  minScore = 60,
): AnimatedArtworkRecord | null {
  let best: AnimatedArtworkRecord | null = null;
  let bestScore = 0;
  for (const record of list) {
    const score = animatedArtworkMatchScore(record, artist, album);
    if (score < minScore) continue;
    if (
      score > bestScore ||
      (score === bestScore && best !== null && record.updatedAt > best.updatedAt)
    ) {
      best = record;
      bestScore = score;
    }
  }
  return best;
}

/** 快取檔名：雙雜湊避免歌手／專輯名的特殊字元與碰撞。 */
export function animatedArtworkFileName(key: string, variant: 'square' | 'tall'): string {
  let djb2 = 5381;
  let fnv = 0x811c9dc5;
  for (let i = 0; i < key.length; i += 1) {
    const c = key.charCodeAt(i);
    djb2 = ((djb2 << 5) + djb2 + c) >>> 0;
    fnv = Math.imul(fnv ^ c, 0x01000193) >>> 0;
  }
  const hash = `${djb2.toString(16).padStart(8, '0')}${fnv.toString(16).padStart(8, '0')}`;
  return `aa-${hash}-${variant}.mp4`;
}

// ---------------------------------------------------------------------------
// 純函式：HLS 主清單變體選擇 / 媒體清單單檔判定
// ---------------------------------------------------------------------------

export interface HlsVariant {
  uri: string;
  width: number;
  height: number;
  bandwidth: number;
  codecs: string;
}

function parseHlsAttributes(line: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const body = line.slice(line.indexOf(':') + 1);
  const re = /([A-Z0-9_-]+)=("[^"]*"|[^,]*)/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(body)) !== null) {
    attrs[m[1].toUpperCase()] = m[2].replace(/^"|"$/g, '');
  }
  return attrs;
}

function resolveUri(uri: string, baseUrl: string): string {
  try {
    return new URL(uri, baseUrl).toString();
  } catch {
    return uri;
  }
}

/** 解析主清單的 #EXT-X-STREAM-INF 變體（略過 I-frame trick-play）。 */
export function parseHlsMasterPlaylist(text: string, baseUrl: string): HlsVariant[] {
  const lines = String(text || '').split(/\r?\n/);
  const variants: HlsVariant[] = [];
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i].trim();
    if (!line.startsWith('#EXT-X-STREAM-INF')) continue;
    const attrs = parseHlsAttributes(line);
    let uri = '';
    for (let j = i + 1; j < lines.length; j += 1) {
      const next = lines[j].trim();
      if (!next) continue;
      if (!next.startsWith('#')) uri = next;
      break;
    }
    if (!uri) continue;
    const res = /^(\d+)x(\d+)$/.exec(attrs.RESOLUTION || '');
    variants.push({
      uri: resolveUri(uri, baseUrl),
      width: res ? Number(res[1]) : 0,
      height: res ? Number(res[2]) : 0,
      bandwidth: Number(attrs.BANDWIDTH || attrs['AVERAGE-BANDWIDTH'] || 0) || 0,
      codecs: attrs.CODECS || '',
    });
  }
  return variants;
}

/**
 * 選變體：優先 H.264（avc1，相容性最佳；HEVC 原生也能播但
 * 桌面 WebView 不行），在長邊不超過上限（預設 1080）的變體中
 * 取面積最大者；全部超過上限時取面積最小者。無變體回 null。
 */
export function pickHlsVariant(
  variants: HlsVariant[],
  maxDimension = 1080,
): HlsVariant | null {
  const usable = variants.filter((v) => v.uri && v.width > 0 && v.height > 0);
  const pool = usable.length ? usable : variants.filter((v) => v.uri);
  if (!pool.length) return null;
  const h264 = pool.filter((v) => /(^|,)\s*avc1/i.test(v.codecs));
  const candidates = h264.length ? h264 : pool;
  const area = (v: HlsVariant) => v.width * v.height;
  const withinCap = candidates.filter((v) => Math.max(v.width, v.height) <= maxDimension);
  if (withinCap.length) {
    return [...withinCap].sort((a, b) => area(b) - area(a) || b.bandwidth - a.bandwidth)[0];
  }
  return [...candidates].sort((a, b) => area(a) - area(b) || a.bandwidth - b.bandwidth)[0];
}

export interface HlsSingleFile {
  /** 可整檔下載的 mp4 網址。 */
  fileUrl: string;
  /** 清單宣告的總位元組數（未知為 0）。 */
  totalBytes: number;
}

/**
 * 判定媒體清單是否為「單一 fMP4 檔的 byte-range 平鋪」：
 * #EXT-X-MAP 初始化段與所有分段指向同一檔、範圍自 0 起
 * 依序相連。成立時整檔下載即完整 mp4；多檔分段或範圍不連續
 * 回 null（不硬湊，避免下載出播不了的檔案）。
 * 單一分段且無 byte-range 時，該分段本身就是整檔。
 */
export function parseHlsSingleFile(text: string, baseUrl: string): HlsSingleFile | null {
  const lines = String(text || '').split(/\r?\n/);
  interface Range {
    uri: string;
    start: number;
    length: number;
  }
  const ranges: Range[] = [];
  let pendingRange: { length: number; start: number } | null = null;
  let segmentCount = 0;
  let lastSegmentUri = '';

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;
    if (line.startsWith('#EXT-X-MAP')) {
      const attrs = parseHlsAttributes(line);
      if (!attrs.URI) return null;
      const range = parseByteRange(attrs.BYTERANGE);
      if (!range) return null;
      ranges.push({ uri: resolveUri(attrs.URI, baseUrl), ...range });
    } else if (line.startsWith('#EXT-X-BYTERANGE')) {
      pendingRange = parseByteRange(line.slice(line.indexOf(':') + 1));
      if (!pendingRange) return null;
    } else if (!line.startsWith('#')) {
      segmentCount += 1;
      lastSegmentUri = resolveUri(line, baseUrl);
      if (pendingRange) {
        ranges.push({ uri: lastSegmentUri, ...pendingRange });
        pendingRange = null;
      }
    }
  }

  if (!ranges.length) {
    // 無 byte-range：只有單一分段時才等同整檔。
    if (segmentCount === 1 && lastSegmentUri) return { fileUrl: lastSegmentUri, totalBytes: 0 };
    return null;
  }
  const fileUrl = ranges[0].uri;
  let expectedStart = 0;
  let totalBytes = 0;
  for (const range of ranges) {
    if (range.uri !== fileUrl) return null;
    if (range.start !== expectedStart) return null;
    expectedStart += range.length;
    totalBytes += range.length;
  }
  return { fileUrl, totalBytes };
}

function parseByteRange(raw: string | undefined): { length: number; start: number } | null {
  const m = /^(\d+)@(\d+)$/.exec(String(raw || '').trim());
  if (!m) return null;
  return { length: Number(m[1]), start: Number(m[2]) };
}

// ---------------------------------------------------------------------------
// 純函式：方形／直式選擇與本地影片優先
// ---------------------------------------------------------------------------

export type MotionCoverSurface = 'square' | 'tall';

export interface MotionCoverPair {
  square: string;
  tall: string;
  /** 是否來自抓取快取（false = 專輯資料夾本地影片或無影片）。 */
  fromCache: boolean;
}

/** 依顯示區域選版本，缺該版本時退回另一版本。 */
export function pickMotionCoverSrc(pair: MotionCoverPair, surface: MotionCoverSurface): string {
  if (surface === 'tall') return pair.tall || pair.square;
  return pair.square || pair.tall;
}

/**
 * 解析一首歌／一張專輯的動態封面雙版本：
 * 專輯資料夾本地影片優先（方形與直式都用它），
 * 沒有本地影片才用抓取快取的方形／直式 mp4。
 */
export function resolveMotionCoverPair(
  input: { localMotionCover?: string | null },
  record: AnimatedArtworkRecord | null | undefined,
): MotionCoverPair {
  const local = String(input.localMotionCover || '').trim();
  if (local) return { square: local, tall: local, fromCache: false };
  if (record && (record.squarePath || record.tallPath)) {
    return {
      square: record.squarePath || '',
      tall: record.tallPath || '',
      fromCache: true,
    };
  }
  return { square: '', tall: '', fromCache: false };
}

// ---------------------------------------------------------------------------
// Mapping 持久化（echoSystem kv，與 iTunes 覆寫紀錄同一模式）
// ---------------------------------------------------------------------------

const STORAGE_KEY = 'animated-artwork.cache.v1';

/** 快取版本號：顯示層 computed 讀它即可在抓取／清除後自動更新。 */
export const animatedArtworkVersion = ref(0);

let records: AnimatedArtworkRecord[] = [];
let loaded = false;
let loadPromise: Promise<void> | null = null;

function sanitizeRecord(raw: unknown): AnimatedArtworkRecord | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const key = typeof obj.key === 'string' ? obj.key.trim() : '';
  if (!key) return null;
  const str = (v: unknown) =>
    typeof v === 'string' && v.trim() ? v.trim() : undefined;
  const squarePath = str(obj.squarePath);
  const tallPath = str(obj.tallPath);
  if (!squarePath && !tallPath) return null;
  return {
    key,
    artist: str(obj.artist) || '',
    album: str(obj.album) || '',
    squarePath,
    tallPath,
    squareSourceUrl: str(obj.squareSourceUrl),
    tallSourceUrl: str(obj.tallSourceUrl),
    bytes: Number(obj.bytes) || 0,
    updatedAt: Number(obj.updatedAt) || 0,
  };
}

/** 載入 mapping（只載一次；壞資料丟棄）。純本地讀取，不連網。 */
export function ensureAnimatedArtworkLoaded(): Promise<void> {
  if (loaded) return Promise.resolve();
  if (!loadPromise) {
    loadPromise = echoSystem
      .kvGetJson<unknown[]>(STORAGE_KEY, [])
      .then((raw) => {
        records = (Array.isArray(raw) ? raw : [])
          .map(sanitizeRecord)
          .filter((r): r is AnimatedArtworkRecord => Boolean(r));
        loaded = true;
        animatedArtworkVersion.value += 1;
      })
      .catch(() => {
        records = [];
        loaded = true;
      });
  }
  return loadPromise;
}

/** 查已抓取的紀錄（同步讀記憶體；先 ensureAnimatedArtworkLoaded）。 */
export function getAnimatedArtworkRecord(
  artist: string,
  album: string,
): AnimatedArtworkRecord | null {
  // 簡繁字典載入後正規化結果會變；讀版本號讓 computed 重查，
  // 並主動觸發字典載入（本地檔案，不連網）。
  void zhConvertVersion.value;
  void ensureZhConvertLoaded();
  if (!String(artist || '').trim() || !String(album || '').trim()) return null;
  return matchAnimatedArtworkRecord(records, artist, album);
}

/** 目前快取紀錄筆數（診斷顯示用；同步讀記憶體）。 */
export function animatedArtworkRecordCount(): number {
  void animatedArtworkVersion.value;
  return records.length;
}

/**
 * 一首歌的動態封面雙版本（所有播放介面共用，v2.8.2）：
 * 本地影片優先，沒有才用抓取快取。歌手名查不到時再用英文名
 * 查一次（抓取時可能用 Apple 英文名、標籤是中文名，反之亦然）。
 * 呼叫端仍負責 motionCoverEnabled 與 isLocalSong 守衛。
 * 直屏沉浸、方形框、歌詞迷你封面、橫屏、3D 封面牆都走這裡，
 * 避免某個介面只看本地影片、抓了快取卻在該介面靜態。
 */
export function motionCoverPairForSong(
  song:
    | {
        motionCover?: string | null;
        artist?: string | null;
        album?: string | null;
        artistEnglishName?: string | null;
      }
    | null
    | undefined,
  animatedArtworkEnabled: boolean,
): MotionCoverPair {
  void animatedArtworkVersion.value;
  if (!song) return { square: '', tall: '', fromCache: false };
  let record: AnimatedArtworkRecord | null = null;
  if (animatedArtworkEnabled && !String(song.motionCover || '').trim()) {
    record = getAnimatedArtworkRecord(song.artist || '', song.album || '');
    if (!record && song.artistEnglishName) {
      record = getAnimatedArtworkRecord(song.artistEnglishName, song.album || '');
    }
  }
  return resolveMotionCoverPair({ localMotionCover: song.motionCover }, record);
}

async function persistRecords(): Promise<void> {
  await echoSystem.kvSetJson(STORAGE_KEY, records);
  animatedArtworkVersion.value += 1;
}

// ---------------------------------------------------------------------------
// 抓取流程（使用者主動觸發才呼叫）
// ---------------------------------------------------------------------------

export type ArtworkFetchImpl = (url: string, init?: { signal?: AbortSignal }) => Promise<{
  ok: boolean;
  status: number;
  json: () => Promise<unknown>;
  text: () => Promise<string>;
}>;

export type ArtworkDownloadImpl = (
  url: string,
  fileName: string,
) => Promise<{ path: string; bytes: number }>;

export interface FetchAnimatedArtworkDeps {
  fetchImpl?: ArtworkFetchImpl;
  downloadImpl?: ArtworkDownloadImpl;
  maxDimension?: number;
}

const FETCH_TIMEOUT_MS = 20000;

async function fetchWithTimeout(
  fetchImpl: ArtworkFetchImpl,
  url: string,
): Promise<Awaited<ReturnType<ArtworkFetchImpl>>> {
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = controller
    ? setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS)
    : null;
  try {
    return await fetchImpl(url, controller ? { signal: controller.signal } : undefined);
  } catch {
    throw new AnimatedArtworkError('network');
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** m3u8（主清單或媒體清單）解析成可整檔下載的 mp4 網址。 */
async function resolveDownloadableMp4(
  fetchImpl: ArtworkFetchImpl,
  playlistUrl: string,
  maxDimension: number,
): Promise<string> {
  if (/\.mp4($|\?)/i.test(playlistUrl)) return playlistUrl;
  const res = await fetchWithTimeout(fetchImpl, playlistUrl);
  if (!res.ok) throw new AnimatedArtworkError('http', res.status);
  const text = await res.text().catch(() => '');
  if (!text.includes('#EXTM3U')) throw new AnimatedArtworkError('parse');

  const variants = parseHlsMasterPlaylist(text, playlistUrl);
  if (!variants.length) {
    // 本身就是媒體清單。
    const single = parseHlsSingleFile(text, playlistUrl);
    if (!single) throw new AnimatedArtworkError('unsupported');
    return single.fileUrl;
  }
  const variant = pickHlsVariant(variants, maxDimension);
  if (!variant) throw new AnimatedArtworkError('unsupported');
  const variantRes = await fetchWithTimeout(fetchImpl, variant.uri);
  if (!variantRes.ok) throw new AnimatedArtworkError('http', variantRes.status);
  const variantText = await variantRes.text().catch(() => '');
  const single = parseHlsSingleFile(variantText, variant.uri);
  if (!single) throw new AnimatedArtworkError('unsupported');
  return single.fileUrl;
}

/**
 * 抓取並快取一張專輯的動態封面（方形＋直式）。
 * 任一版本成功即存 mapping；兩種版本都失敗才拋錯。
 * 只應由使用者主動操作觸發（本地零聯網守衛不動）。
 */
export async function fetchAndCacheAnimatedArtwork(
  artist: string,
  album: string,
  deps: FetchAnimatedArtworkDeps = {},
): Promise<AnimatedArtworkRecord> {
  const cleanArtist = String(artist || '').trim();
  const cleanAlbum = String(album || '').trim();
  if (!cleanArtist || !cleanAlbum) throw new AnimatedArtworkError('empty-query');

  const fetchImpl =
    deps.fetchImpl ??
    (typeof fetch !== 'undefined' ? (fetch as unknown as ArtworkFetchImpl) : null);
  if (!fetchImpl) throw new AnimatedArtworkError('network');
  const downloadImpl = deps.downloadImpl ?? defaultDownloadImpl;
  const maxDimension = deps.maxDimension ?? 1080;

  const searchRes = await fetchWithTimeout(
    fetchImpl,
    buildArtworkSearchUrl(cleanArtist, cleanAlbum),
  );
  if (!searchRes.ok) throw new AnimatedArtworkError('http', searchRes.status);
  const raw = await searchRes.json().catch(() => null);
  if (raw === null) throw new AnimatedArtworkError('parse');
  const found = parseArtworkSearchResponse(raw);
  if (!found) throw new AnimatedArtworkError('not-found');

  const key = animatedArtworkCacheKey(cleanArtist, cleanAlbum);
  const record: AnimatedArtworkRecord = {
    key,
    artist: cleanArtist,
    album: cleanAlbum,
    squareSourceUrl: found.squareUrl || undefined,
    tallSourceUrl: found.tallUrl || undefined,
    bytes: 0,
    updatedAt: Date.now(),
  };

  let lastError: AnimatedArtworkError | null = null;
  const jobs: Array<{ variant: 'square' | 'tall'; url: string }> = [];
  if (found.squareUrl) jobs.push({ variant: 'square', url: found.squareUrl });
  if (found.tallUrl) jobs.push({ variant: 'tall', url: found.tallUrl });

  for (const job of jobs) {
    try {
      const mp4Url = await resolveDownloadableMp4(fetchImpl, job.url, maxDimension);
      const saved = await downloadImpl(mp4Url, animatedArtworkFileName(key, job.variant));
      if (!saved.path) throw new AnimatedArtworkError('download');
      if (job.variant === 'square') record.squarePath = saved.path;
      else record.tallPath = saved.path;
      record.bytes += saved.bytes || 0;
    } catch (e) {
      lastError =
        e instanceof AnimatedArtworkError ? e : new AnimatedArtworkError('download');
    }
  }

  if (!record.squarePath && !record.tallPath) {
    throw lastError ?? new AnimatedArtworkError('download');
  }

  await ensureAnimatedArtworkLoaded();
  // 同一張專輯以不同寫法重新抓取時取代舊紀錄，不留兩筆互相遮蔽。
  records = [
    record,
    ...records.filter(
      (r) =>
        r.key !== key &&
        animatedArtworkMatchScore(r, cleanArtist, cleanAlbum) < 80,
    ),
  ];
  await persistRecords();
  return record;
}

async function defaultDownloadImpl(
  url: string,
  fileName: string,
): Promise<{ path: string; bytes: number }> {
  if (!motionCoverNative.isSupported()) throw new AnimatedArtworkError('unsupported');
  try {
    return await motionCoverNative.downloadArtwork(url, fileName);
  } catch {
    throw new AnimatedArtworkError('download');
  }
}

/** 清除全部抓取快取（原生檔案＋mapping）。 */
export async function clearAnimatedArtworkCache(): Promise<void> {
  if (motionCoverNative.isSupported()) {
    await motionCoverNative.clearArtworkCache().catch(() => undefined);
  }
  records = [];
  loaded = true;
  await echoSystem.kvDelete(STORAGE_KEY).catch(() => undefined);
  animatedArtworkVersion.value += 1;
}

export async function getAnimatedArtworkCacheStats(): Promise<{
  files: number;
  bytes: number;
}> {
  if (motionCoverNative.isSupported()) {
    const stats = await motionCoverNative.getArtworkCacheStats().catch(() => null);
    if (stats) return stats;
  }
  await ensureAnimatedArtworkLoaded();
  return {
    files: records.reduce(
      (n, r) => n + (r.squarePath ? 1 : 0) + (r.tallPath ? 1 : 0),
      0,
    ),
    bytes: records.reduce((n, r) => n + (r.bytes || 0), 0),
  };
}
