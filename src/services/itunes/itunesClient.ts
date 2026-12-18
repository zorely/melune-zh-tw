/**
* iTunes Search API client（v2.8.1）。
*
* 本地零聯網原則：本模組只在使用者主動搜尋 / 補齊資料 / 套用封面時
* 才發出請求，播放與瀏覽本地曲庫不會觸發任何 iTunes 連線。
*
* - 免金鑰公開 API：https://itunes.apple.com/search 與 /lookup
* - 節流：滑動視窗約 20 次 / 分鐘（Apple 公開建議上限），超額排隊等待
* - 快取：記憶體 + localStorage 持久，鍵含 country / term / id，
* 命中快取不佔節流額度
* - 錯誤一律以 ItunesError 代碼回報，UI 映射繁體提示，不露 raw 英文
*/
import type { ItunesCountry} from '@/types/music';

export type { ItunesCountry};

export const ITUNES_COUNTRIES: ItunesCountry[] = ['TW', 'HK', 'US', 'JP'];

export function sanitizeItunesCountry(raw: unknown): ItunesCountry {
return raw === 'HK' || raw === 'US' || raw === 'JP' || raw === 'TW'? raw: 'TW';
}

export interface ItunesTrack {
trackId: number;
trackName: string;
artistId: number;
artistName: string;
collectionId: number;
collectionName: string;
artworkUrl: string;
/** 升解析後的高解析封面（1000x1000bb）。 */
artworkUrlHiRes: string;
/** YYYY-MM-DD（取 releaseDate 日期部分，不受時區影響）。 */
releaseDate: string;
genre: string;
durationSec: number;
trackNumber?: number;
trackCount?: number;
discNumber?: number;
discCount?: number;
country: ItunesCountry;
}

export interface ItunesAlbum {
collectionId: number;
collectionName: string;
artistId: number;
artistName: string;
artworkUrl: string;
artworkUrlHiRes: string;
releaseDate: string;
genre: string;
trackCount?: number;
copyright?: string;
country: ItunesCountry;
}

export interface ItunesArtist {
artistId: number;
artistName: string;
genre: string;
country: ItunesCountry;
}

export interface ItunesSearchResult {
songs: ItunesTrack[];
albums: ItunesAlbum[];
artists: ItunesArtist[];
}

export type ItunesErrorCode = 'network' | 'http' | 'parse' | 'disabled' | 'empty';

export class ItunesError extends Error {
code: ItunesErrorCode;
status?: number;
constructor(code: ItunesErrorCode, status?: number) {
super(`itunes:${code}`);
this.name = 'ItunesError';
this.code = code;
this.status = status;
}
}

// ---------------------------------------------------------------------------
// 純函式：封面升解析 / 發行日 / 英文名 / 候選評分
// ---------------------------------------------------------------------------

/**
* artworkUrl100 升解析：Apple 圖床路徑以 `100x100bb.jpg` 結尾，
* 換成 `1000x1000bb.jpg` 即取得高解析封面。非此格式原樣回傳。
*/
export function upgradeArtworkUrl(url: string, size = 1000): string {
const clean = String(url || '').trim();
if (!clean) return '';
return clean.replace(/\/\d+x\d+bb(\.[a-z0-9]+)?(?=$|[?#])/i, `/${size}x${size}bb$1`);
}

/**
* 解析 iTunes releaseDate（ISO 8601，如 2026-12-18T08:00:00Z）為
* YYYY-MM-DD。直接取日期部分，不經 Date 換算，避免時區差一天。
* 無法解析回 ''。
*/
export function parseItunesReleaseDate(raw: unknown): string {
const clean = String(raw?? '').trim();
const m = clean.match(/^(\d{4})-(\d{2})-(\d{2})/);
if (!m) return '';
const month = Number(m[2]);
const day = Number(m[3]);
if (month < 1 || month > 12 || day < 1 || day > 31) return '';
return `${m[1]}-${m[2]}-${m[3]}`;
}

/** 任意來源的日期字串正規化為 YYYY-MM-DD（專輯頁顯示到年月日用）。 */
export function formatReleaseDate(raw: unknown): string {
return parseItunesReleaseDate(raw);
}

const CJK_RE = /[\u3400-\u9fff\uf900-\ufaff]/;
const LATIN_RE = /[A-Za-z]/;

export function containsCjk(text: string): boolean {
return CJK_RE.test(String(text || ''));
}

/** 是否為拉丁字母為主的名字（可視為英文名）：含拉丁字母且不含中日韓漢字。 */
export function isLatinName(text: string): boolean {
const clean = String(text || '').trim();
return Boolean(clean) && LATIN_RE.test(clean) &&!CJK_RE.test(clean);
}

/**
* 歌手顯示名：本地名含中文且 iTunes 英文名為拉丁字母時組合
* 「林家謙 (Terence Lam)」；避免重複（英文名已含在本地名中、
* 兩者相同、或本地名本身就是英文時只顯示本地名）。
*
* 播放頁整合介面：`formatArtistDisplayName(song.artist, song.artistEnglishName)`。
*/
export function formatArtistDisplayName(
localName: string,
englishName?: string | null,
): string {
const local = String(localName || '').trim();
const english = String(englishName || '').trim();
if (!local) return english;
if (!english) return local;
if (!containsCjk(local)) return local;
if (!isLatinName(english)) return local;
if (local.toLowerCase() === english.toLowerCase()) return local;
if (local.toLowerCase().includes(english.toLowerCase())) return local;
return `${local} (${english})`;
}

/**
* 由 iTunes artistName 推導英文名：本地名含中文、iTunes 名為拉丁字母
* 時，iTunes 名即英文名；其餘情況回 ''（需另查 US 商店，見
* fetchArtistEnglishName）。
*/
export function deriveArtistEnglishName(localName: string, itunesArtistName: string): string {
const itunes = String(itunesArtistName || '').trim();
if (!containsCjk(localName)) return '';
if (!isLatinName(itunes)) return '';
if (String(localName).toLowerCase().includes(itunes.toLowerCase())) return '';
return itunes;
}

/** 候選比對正規化：小寫、去標點空白、去 feat. 後綴標記。 */
export function normalizeMatchText(raw: string): string {
return String(raw || '')
.toLowerCase()
.replace(/[（(][^）)]*(?:feat\.?|ft\.?|with)[^）)]*[）)]/gi, '')
.replace(/\b(?:feat\.?|ft\.?)\b.*$/i, '')
.replace(/[\s\-_·・,，.。:：;；'"“”‘’()（）[\]/\\|&＋+]/g, '')
.trim();
}

export interface CandidateScoreInput {
title: string;
artist: string;
album?: string;
durationSec?: number;
}

/**
* 補齊資料候選評分（0–100）：歌名完全相同 50 / 互相包含 32，
* 歌手完全相同 30 / 互相包含 18，專輯相同 10，
* 時長差 ≤2 秒 10 / ≤5 秒 5。僅供排序與顯示匹配度，不自動套用。
*/
export function scoreItunesCandidate(local: CandidateScoreInput, cand: ItunesTrack): number {
let score = 0;
const lt = normalizeMatchText(local.title);
const ct = normalizeMatchText(cand.trackName);
if (lt && ct) {
if (lt === ct) score += 50;
else if (lt.includes(ct) || ct.includes(lt)) score += 32;
}
const la = normalizeMatchText(local.artist);
const ca = normalizeMatchText(cand.artistName);
if (la && ca) {
if (la === ca) score += 30;
else if (la.includes(ca) || ca.includes(la)) score += 18;
}
const lb = normalizeMatchText(local.album || '');
const cb = normalizeMatchText(cand.collectionName);
if (lb && cb && (lb === cb || lb.includes(cb) || cb.includes(lb))) score += 10;
const ld = Number(local.durationSec || 0);
if (ld > 0 && cand.durationSec > 0) {
const diff = Math.abs(ld - cand.durationSec);
if (diff <= 2) score += 10;
else if (diff <= 5) score += 5;
}
return Math.min(100, score);
}

// ---------------------------------------------------------------------------
// API 回應解析（fixture 可測，不打真 API）
// ---------------------------------------------------------------------------

function num(raw: unknown): number {
const n = Number(raw);
return Number.isFinite(n)? n: 0;
}

function str(raw: unknown): string {
return typeof raw === 'string'? raw.trim(): '';
}

export function parseItunesTrack(raw: any, country: ItunesCountry): ItunesTrack | null {
if (!raw || typeof raw!== 'object') return null;
const trackId = num(raw.trackId);
const trackName = str(raw.trackName);
if (!trackId ||!trackName) return null;
const artworkUrl = str(raw.artworkUrl100) || str(raw.artworkUrl60) || str(raw.artworkUrl30);
return {
trackId,
trackName,
artistId: num(raw.artistId),
artistName: str(raw.artistName),
collectionId: num(raw.collectionId),
collectionName: str(raw.collectionName),
artworkUrl,
artworkUrlHiRes: upgradeArtworkUrl(artworkUrl),
releaseDate: parseItunesReleaseDate(raw.releaseDate),
genre: str(raw.primaryGenreName),
durationSec: raw.trackTimeMillis? Math.round(num(raw.trackTimeMillis) / 1000): 0,
trackNumber: num(raw.trackNumber) > 0? num(raw.trackNumber): undefined,
trackCount: num(raw.trackCount) > 0? num(raw.trackCount): undefined,
discNumber: num(raw.discNumber) > 0? num(raw.discNumber): undefined,
discCount: num(raw.discCount) > 0? num(raw.discCount): undefined,
country,
};
}

export function parseItunesAlbum(raw: any, country: ItunesCountry): ItunesAlbum | null {
if (!raw || typeof raw!== 'object') return null;
const collectionId = num(raw.collectionId);
const collectionName = str(raw.collectionName);
if (!collectionId ||!collectionName) return null;
const artworkUrl = str(raw.artworkUrl100) || str(raw.artworkUrl60) || str(raw.artworkUrl30);
return {
collectionId,
collectionName,
artistId: num(raw.artistId),
artistName: str(raw.artistName),
artworkUrl,
artworkUrlHiRes: upgradeArtworkUrl(artworkUrl),
releaseDate: parseItunesReleaseDate(raw.releaseDate),
genre: str(raw.primaryGenreName),
trackCount: num(raw.trackCount) > 0? num(raw.trackCount): undefined,
copyright: str(raw.copyright) || undefined,
country,
};
}

export function parseItunesArtist(raw: any, country: ItunesCountry): ItunesArtist | null {
if (!raw || typeof raw!== 'object') return null;
const artistId = num(raw.artistId);
const artistName = str(raw.artistName);
if (!artistId ||!artistName) return null;
return {
artistId,
artistName,
genre: str(raw.primaryGenreName),
country,
};
}

/** 解析 /search 或 /lookup 回應，依 wrapperType / kind 分三區。 */
export function parseItunesResponse(payload: any, country: ItunesCountry): ItunesSearchResult {
const results = Array.isArray(payload?.results)? payload.results: [];
const songs: ItunesTrack[] = [];
const albums: ItunesAlbum[] = [];
const artists: ItunesArtist[] = [];
const seenSongs = new Set<number>();
const seenAlbums = new Set<number>();
const seenArtists = new Set<number>();
for (const raw of results) {
const wrapper = str(raw?.wrapperType);
const kind = str(raw?.kind);
if (wrapper === 'track' || kind === 'song') {
const track = parseItunesTrack(raw, country);
if (track &&!seenSongs.has(track.trackId)) {
seenSongs.add(track.trackId);
songs.push(track);
}
} else if (wrapper === 'collection' || kind === 'album') {
const album = parseItunesAlbum(raw, country);
if (album &&!seenAlbums.has(album.collectionId)) {
seenAlbums.add(album.collectionId);
albums.push(album);
}
} else if (wrapper === 'artist') {
const artist = parseItunesArtist(raw, country);
if (artist &&!seenArtists.has(artist.artistId)) {
seenArtists.add(artist.artistId);
artists.push(artist);
}
}
}
return { songs, albums, artists};
}

// ---------------------------------------------------------------------------
// 快取鍵 / 快取（記憶體 + localStorage）
// ---------------------------------------------------------------------------

export const ITUNES_CACHE_PREFIX = 'melune.itunes.cache.v1:';
const CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const CACHE_MAX_ENTRIES = 200;

export function itunesSearchCacheKey(country: ItunesCountry, term: string): string {
const normalized = String(term || '').trim().toLowerCase().replace(/\s+/g, ' ');
return `search:${country}:${normalized}`;
}

export function itunesLookupCacheKey(
country: ItunesCountry,
id: number,
entity: string,
): string {
return `lookup:${country}:${id}:${entity}`;
}

interface CacheEntry<T> {
t: number;
v: T;
}

const memoryCache = new Map<string, CacheEntry<unknown>>();

function webStorage(): Storage | null {
try {
return typeof localStorage!== 'undefined'? localStorage: null;
} catch {
return null;
}
}

function cacheGet<T>(key: string, now = Date.now()): T | null {
const mem = memoryCache.get(key) as CacheEntry<T> | undefined;
if (mem) {
if (now - mem.t <= CACHE_TTL_MS) return mem.v;
memoryCache.delete(key);
}
const store = webStorage();
if (!store) return null;
try {
const raw = store.getItem(ITUNES_CACHE_PREFIX + key);
if (!raw) return null;
const entry = JSON.parse(raw) as CacheEntry<T>;
if (!entry || typeof entry.t!== 'number' || now - entry.t > CACHE_TTL_MS) {
store.removeItem(ITUNES_CACHE_PREFIX + key);
return null;
}
memoryCache.set(key, entry as CacheEntry<unknown>);
return entry.v;
} catch {
return null;
}
}

function cacheSet<T>(key: string, value: T, now = Date.now()): void {
const entry: CacheEntry<T> = { t: now, v: value};
memoryCache.set(key, entry as CacheEntry<unknown>);
const store = webStorage();
if (!store) return;
try {
store.setItem(ITUNES_CACHE_PREFIX + key, JSON.stringify(entry));
prunePersistentCache(store);
} catch {
// localStorage 滿了就只留記憶體快取，不讓搜尋失敗。
}
}

function prunePersistentCache(store: Storage): void {
const keys: Array<{ key: string; t: number}> = [];
for (let i = 0; i < store.length; i += 1) {
const key = store.key(i);
if (!key ||!key.startsWith(ITUNES_CACHE_PREFIX)) continue;
let t = 0;
try {
t = Number(JSON.parse(store.getItem(key) || '{}')?.t) || 0;
} catch {
t = 0;
}
keys.push({ key, t});
}
if (keys.length <= CACHE_MAX_ENTRIES) return;
keys.sort((a, b) => a.t - b.t);
for (const item of keys.slice(0, keys.length - CACHE_MAX_ENTRIES)) {
store.removeItem(item.key);
}
}

/** 清除 iTunes 快取（記憶體 + localStorage），回傳清除筆數。 */
export function clearItunesCache(): number {
const memCount = memoryCache.size;
memoryCache.clear();
let removed = 0;
const store = webStorage();
if (store) {
const keys: string[] = [];
for (let i = 0; i < store.length; i += 1) {
const key = store.key(i);
if (key && key.startsWith(ITUNES_CACHE_PREFIX)) keys.push(key);
}
for (const key of keys) store.removeItem(key);
removed = keys.length;
}
return Math.max(memCount, removed);
}

/** 測試用：直接寫入 / 讀取快取，驗證鍵與 TTL 行為。 */
export const __itunesCacheForTest = { cacheGet, cacheSet, memoryCache};

// ---------------------------------------------------------------------------
// 節流（滑動視窗，約 20 次 / 分鐘）
// ---------------------------------------------------------------------------

export class ItunesRateLimiter {
private stamps: number[] = [];
private queue: Promise<void> = Promise.resolve();
constructor(
private limit = 20,
private windowMs = 60_000,
private now: () => number = () => Date.now(),
private sleep: (ms: number) => Promise<void> = (ms) =>
new Promise((resolve) => setTimeout(resolve, ms)),
) {}

/** 取得一次請求額度；超額時排隊等到視窗滑出，不丟棄請求。 */
acquire(): Promise<void> {
const run = async () => {
for (;;) {
const now = this.now();
this.stamps = this.stamps.filter((t) => now - t < this.windowMs);
if (this.stamps.length < this.limit) {
this.stamps.push(now);
return;
}
const waitMs = this.windowMs - (now - this.stamps[0]) + 10;
await this.sleep(Math.max(10, waitMs));
}
};
this.queue = this.queue.then(run, run);
return this.queue;
}
}

const rateLimiter = new ItunesRateLimiter(20, 60_000);

// ---------------------------------------------------------------------------
// 請求層
// ---------------------------------------------------------------------------

export type ItunesFetch = (url: string, init?: RequestInit) => Promise<Response>;

export interface ItunesRequestOptions {
country?: ItunesCountry;
/** 測試注入用；正式環境用全域 fetch。 */
fetchImpl?: ItunesFetch;
/** 測試注入用節流器；正式環境用共用節流器。 */
limiter?: ItunesRateLimiter;
timeoutMs?: number;
}

async function requestJson(url: string, opts: ItunesRequestOptions): Promise<any> {
const fetchImpl = opts.fetchImpl?? (typeof fetch!== 'undefined'? fetch: null);
if (!fetchImpl) throw new ItunesError('network');
await (opts.limiter?? rateLimiter).acquire();
const controller = typeof AbortController!== 'undefined'? new AbortController(): null;
const timer = controller
? setTimeout(() => controller.abort(), opts.timeoutMs?? 15_000)
: null;
let res: Response;
try {
res = await fetchImpl(url, controller? { signal: controller.signal}: undefined);
} catch {
throw new ItunesError('network');
} finally {
if (timer) clearTimeout(timer);
}
if (!res.ok) throw new ItunesError('http', res.status);
try {
return await res.json();
} catch {
throw new ItunesError('parse');
}
}

export function buildItunesSearchUrl(term: string, country: ItunesCountry, limit = 30): string {
const params = new URLSearchParams({
term: term.trim(),
media: 'music',
entity: 'song,album,musicArtist',
country,
limit: String(limit),
});
return `https://itunes.apple.com/search?${params.toString()}`;
}

export function buildItunesLookupUrl(
id: number,
entity: 'song' | 'album' | 'musicArtist' | '',
country: ItunesCountry,
limit = 50,
): string {
const params = new URLSearchParams({ id: String(id), country, limit: String(limit)});
if (entity) params.set('entity', entity);
return `https://itunes.apple.com/lookup?${params.toString()}`;
}

/** 搜尋歌曲 / 專輯 / 歌手三區（使用者主動搜尋時才呼叫）。 */
export async function searchItunes(
term: string,
opts: ItunesRequestOptions = {},
): Promise<ItunesSearchResult> {
const country = sanitizeItunesCountry(opts.country);
const clean = String(term || '').trim();
if (!clean) throw new ItunesError('empty');
const key = itunesSearchCacheKey(country, clean);
const cached = cacheGet<ItunesSearchResult>(key);
if (cached) return cached;
const payload = await requestJson(buildItunesSearchUrl(clean, country), opts);
const result = parseItunesResponse(payload, country);
cacheSet(key, result);
return result;
}

async function lookupItunes(
id: number,
entity: 'song' | 'album' | 'musicArtist' | '',
opts: ItunesRequestOptions,
): Promise<ItunesSearchResult> {
const country = sanitizeItunesCountry(opts.country);
if (!id) throw new ItunesError('empty');
const key = itunesLookupCacheKey(country, id, entity || 'self');
const cached = cacheGet<ItunesSearchResult>(key);
if (cached) return cached;
const payload = await requestJson(buildItunesLookupUrl(id, entity, country), opts);
const result = parseItunesResponse(payload, country);
cacheSet(key, result);
return result;
}

/** 查專輯曲目清單（依碟號 / 曲號排序）。 */
export async function lookupItunesAlbumTracks(
collectionId: number,
opts: ItunesRequestOptions = {},
): Promise<{ album: ItunesAlbum | null; tracks: ItunesTrack[]}> {
const result = await lookupItunes(collectionId, 'song', opts);
const tracks = [...result.songs].sort(
(a, b) =>
(a.discNumber || 1) - (b.discNumber || 1) ||
(a.trackNumber || 9999) - (b.trackNumber || 9999),
);
return { album: result.albums[0]?? null, tracks};
}

/** 查歌手專輯（依發行日新到舊）。 */
export async function lookupItunesArtistAlbums(
artistId: number,
opts: ItunesRequestOptions = {},
): Promise<{ artist: ItunesArtist | null; albums: ItunesAlbum[]}> {
const result = await lookupItunes(artistId, 'album', opts);
const albums = [...result.albums].sort((a, b) => b.releaseDate.localeCompare(a.releaseDate));
return { artist: result.artists[0]?? null, albums};
}

/** 查歌手熱門曲（lookup entity=song 回傳熱門曲目）。 */
export async function lookupItunesArtistTopSongs(
artistId: number,
opts: ItunesRequestOptions = {},
): Promise<ItunesTrack[]> {
const result = await lookupItunes(artistId, 'song', opts);
return result.songs;
}

/**
* 查歌手英文名：本地名含中文、目前商店 artistName 非拉丁字母時，
* 以同一 artistId 查 US 商店取得英文名（如林家謙 → Terence Lam）。
* 查不到或不適用回 ''，不拋錯（英文名是加分項，不擋補齊流程）。
*/
export async function fetchArtistEnglishName(
artistId: number,
localName: string,
opts: ItunesRequestOptions = {},
): Promise<string> {
if (!artistId ||!containsCjk(localName)) return '';
try {
const result = await lookupItunes(artistId, '', {...opts, country: 'US'});
const name = result.artists[0]?.artistName || '';
return deriveArtistEnglishName(localName, name);
} catch {
return '';
}
}
