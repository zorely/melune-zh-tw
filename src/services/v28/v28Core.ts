/**
 * v2.8（階段二）純邏輯核心：OpenSubsonic/Navidrome、SMB、FTP、Dropbox、
 * UPnP renderer/server、處理後音訊投放、Chromecast、DoP、SACD ISO、
 * 耳機模擬/目標曲線、HiRes Direct 內置 DAC、Shoutcast 目錄。
 *
 * 全部為獨立實作，僅參考公開規格行為（Subsonic/OpenSubsonic REST API、
 * Dropbox API v2、UPnP AVTransport/RenderingControl/ConnectionManager/
 * ContentDirectory、DoP 開放規格、SACD Scarlet Book 公開結構、
 * Shoutcast 目錄 API、Android audio policy 檔案格式），
 * 不複製任何第三方播放器的程式碼、資源或文案。
 * 網路函式只做參數組裝/解析；實際連線一律由使用者主動開啟、
 * 填入設定或點選瀏覽時觸發，本地播放零聯網守衛不受影響。
 */
import { clampFinite, escapeXmlText, md5Hex, pickFrom, unescapeXmlText } from '../v27/v27Core';
import type { AutoEqBand, AutoEqEntry } from '@/utils/autoEqCatalog';

export { clampFinite, escapeXmlText, md5Hex, pickFrom, unescapeXmlText };

function cleanText(raw: unknown, max = 512): string {
  return typeof raw === 'string' ? raw.trim().slice(0, max) : '';
}

function cleanUrl(raw: unknown, max = 2048): string {
  const text = cleanText(raw, max);
  return /^https?:\/\//i.test(text) ? text.replace(/\/+$/, '') : '';
}

// ---------------------------------------------------------------------------
// 1. OpenSubsonic / Navidrome
// ---------------------------------------------------------------------------

export interface SubsonicOptions {
  serverUrl: string;
  username: string;
  password: string;
}

export const DEFAULT_SUBSONIC: SubsonicOptions = { serverUrl: '', username: '', password: '' };

export function sanitizeSubsonic(raw: unknown): SubsonicOptions {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Partial<SubsonicOptions>;
  return {
    serverUrl: cleanUrl(r.serverUrl),
    username: cleanText(r.username, 128),
    password: typeof r.password === 'string' ? r.password.slice(0, 256) : '',
  };
}

export function subsonicReady(opts: SubsonicOptions): boolean {
  return Boolean(opts.serverUrl && opts.username && opts.password);
}

/** Subsonic token 認證：t = md5(password + salt)，s = salt。 */
export function subsonicAuthParams(
  opts: SubsonicOptions,
  salt: string,
): Record<string, string> {
  return {
    u: opts.username,
    t: md5Hex(opts.password + salt),
    s: salt,
    v: '1.16.1',
    c: 'miyin',
    f: 'json',
  };
}

export function subsonicSalt(random: () => number = Math.random): string {
  let salt = '';
  for (let i = 0; i < 12; i += 1) {
    salt += 'abcdefghijklmnopqrstuvwxyz0123456789'[Math.floor(random() * 36) % 36];
  }
  return salt;
}

export function subsonicApiUrl(
  opts: SubsonicOptions,
  method: string,
  params: Record<string, string | number> = {},
  salt: string = subsonicSalt(),
): string {
  const query = new URLSearchParams({
    ...subsonicAuthParams(opts, salt),
    ...Object.fromEntries(Object.entries(params).map(([k, v]) => [k, String(v)])),
  });
  return `${opts.serverUrl}/rest/${method}.view?${query.toString()}`;
}

/** 串流 URL（原檔直通，format=raw 避免伺服器轉碼）。 */
export function subsonicStreamUrl(opts: SubsonicOptions, songId: string, salt?: string): string {
  return subsonicApiUrl(opts, 'stream', { id: songId, format: 'raw' }, salt);
}

export function subsonicCoverUrl(opts: SubsonicOptions, coverArtId: string, salt?: string): string {
  if (!coverArtId) return '';
  return subsonicApiUrl(opts, 'getCoverArt', { id: coverArtId, size: 512 }, salt);
}

export interface SubsonicArtist {
  id: string;
  name: string;
  albumCount: number;
}

export interface SubsonicAlbum {
  id: string;
  name: string;
  artist: string;
  artistId: string;
  year: number;
  songCount: number;
  durationSec: number;
  coverArtId: string;
}

export interface SubsonicSong {
  id: string;
  title: string;
  artist: string;
  album: string;
  albumId: string;
  durationSec: number;
  track: number;
  discNumber: number;
  suffix: string;
  bitRateKbps: number;
  coverArtId: string;
}

export interface SubsonicPlaylist {
  id: string;
  name: string;
  songCount: number;
  durationSec: number;
}

type JsonRecord = Record<string, unknown>;

function asRecord(raw: unknown): JsonRecord {
  return raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as JsonRecord) : {};
}

function asArray(raw: unknown): JsonRecord[] {
  if (Array.isArray(raw)) return raw.map(asRecord);
  if (raw && typeof raw === 'object') return [asRecord(raw)];
  return [];
}

function str(raw: unknown): string {
  return typeof raw === 'string' ? raw : raw === undefined || raw === null ? '' : String(raw);
}

function num(raw: unknown): number {
  const n = Number(raw);
  return Number.isFinite(n) ? n : 0;
}

/** 解析 Subsonic 回應信封；error 時丟出繁體錯誤訊息。 */
export function subsonicResponseRoot(json: unknown): JsonRecord {
  const root = asRecord(asRecord(json)['subsonic-response']);
  if (!Object.keys(root).length) throw new Error('伺服器回應無法解析，請確認伺服器位址');
  if (str(root.status) !== 'ok') {
    const error = asRecord(root.error);
    const code = num(error.code);
    if (code === 40) throw new Error('認證失敗，請檢查帳號密碼');
    if (code === 50) throw new Error('此帳號沒有權限執行此操作');
    throw new Error(str(error.message) || `伺服器錯誤（代碼 ${code || '未知'}）`);
  }
  return root;
}

export function parseSubsonicArtists(json: unknown): SubsonicArtist[] {
  const root = subsonicResponseRoot(json);
  const indexes = asArray(asRecord(root.artists).index);
  const out: SubsonicArtist[] = [];
  for (const index of indexes) {
    for (const artist of asArray(index.artist)) {
      out.push({
        id: str(artist.id),
        name: str(artist.name),
        albumCount: num(artist.albumCount),
      });
    }
  }
  return out.filter((a) => a.id && a.name);
}

export function parseSubsonicAlbum(raw: unknown): SubsonicAlbum {
  const a = asRecord(raw);
  return {
    id: str(a.id),
    name: str(a.name || a.title),
    artist: str(a.artist),
    artistId: str(a.artistId),
    year: num(a.year),
    songCount: num(a.songCount),
    durationSec: num(a.duration),
    coverArtId: str(a.coverArt),
  };
}

export function parseSubsonicArtistAlbums(json: unknown): SubsonicAlbum[] {
  const root = subsonicResponseRoot(json);
  return asArray(asRecord(root.artist).album).map(parseSubsonicAlbum).filter((a) => a.id);
}

export function parseSubsonicAlbumList(json: unknown): SubsonicAlbum[] {
  const root = subsonicResponseRoot(json);
  return asArray(asRecord(root.albumList2 ?? root.albumList).album)
    .map(parseSubsonicAlbum)
    .filter((a) => a.id);
}

export function parseSubsonicSong(raw: unknown): SubsonicSong {
  const s = asRecord(raw);
  return {
    id: str(s.id),
    title: str(s.title),
    artist: str(s.artist),
    album: str(s.album),
    albumId: str(s.albumId),
    durationSec: num(s.duration),
    track: num(s.track),
    discNumber: num(s.discNumber) || 1,
    suffix: str(s.suffix).toLowerCase(),
    bitRateKbps: num(s.bitRate),
    coverArtId: str(s.coverArt),
  };
}

export function parseSubsonicAlbumSongs(json: unknown): SubsonicSong[] {
  const root = subsonicResponseRoot(json);
  return asArray(asRecord(root.album).song).map(parseSubsonicSong).filter((s) => s.id);
}

export function parseSubsonicPlaylists(json: unknown): SubsonicPlaylist[] {
  const root = subsonicResponseRoot(json);
  return asArray(asRecord(root.playlists).playlist)
    .map((p) => ({
      id: str(p.id),
      name: str(p.name),
      songCount: num(p.songCount),
      durationSec: num(p.duration),
    }))
    .filter((p) => p.id);
}

export function parseSubsonicPlaylistSongs(json: unknown): SubsonicSong[] {
  const root = subsonicResponseRoot(json);
  return asArray(asRecord(root.playlist).entry).map(parseSubsonicSong).filter((s) => s.id);
}

export interface SubsonicSearchResult {
  artists: SubsonicArtist[];
  albums: SubsonicAlbum[];
  songs: SubsonicSong[];
}

export function parseSubsonicSearch(json: unknown): SubsonicSearchResult {
  const root = subsonicResponseRoot(json);
  const result = asRecord(root.searchResult3 ?? root.searchResult2);
  return {
    artists: asArray(result.artist)
      .map((a) => ({ id: str(a.id), name: str(a.name), albumCount: num(a.albumCount) }))
      .filter((a) => a.id),
    albums: asArray(result.album).map(parseSubsonicAlbum).filter((a) => a.id),
    songs: asArray(result.song).map(parseSubsonicSong).filter((s) => s.id),
  };
}

// ---------------------------------------------------------------------------
// 2. SMB 來源設定
// ---------------------------------------------------------------------------

export interface SmbOptions {
  host: string;
  share: string;
  username: string;
  password: string;
  domain: string;
  startPath: string;
}

export const DEFAULT_SMB: SmbOptions = {
  host: '',
  share: '',
  username: '',
  password: '',
  domain: '',
  startPath: '',
};

export function sanitizeSmb(raw: unknown): SmbOptions {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Partial<SmbOptions>;
  return {
    host: cleanText(r.host, 256).replace(/^smb:\/\//i, '').replace(/\/.*$/, ''),
    share: cleanText(r.share, 128).replace(/^\/+|\/+$/g, ''),
    username: cleanText(r.username, 128),
    password: typeof r.password === 'string' ? r.password.slice(0, 256) : '',
    domain: cleanText(r.domain, 128),
    startPath: cleanText(r.startPath, 512).replace(/^\/+|\/+$/g, ''),
  };
}

export function smbReady(opts: SmbOptions): boolean {
  return Boolean(opts.host && opts.share);
}

/**
 * SMB 串流 URI：帳密編碼進 URI 交給原生 DataSource（僅在本機程序內使用，
 * 不寫入日誌）。path 為 share 內相對路徑。
 */
export function smbStreamUri(opts: SmbOptions, path: string): string {
  const userInfo = opts.username
    ? `${encodeURIComponent(opts.domain ? `${opts.domain}\\${opts.username}` : opts.username)}:${encodeURIComponent(opts.password)}@`
    : '';
  const cleanPath = path.replace(/^\/+/, '').split('/').map(encodeURIComponent).join('/');
  return `smb://${userInfo}${opts.host}/${encodeURIComponent(opts.share)}/${cleanPath}`;
}

// ---------------------------------------------------------------------------
// 3. FTP 來源設定
// ---------------------------------------------------------------------------

export interface FtpOptions {
  host: string;
  port: number;
  username: string;
  password: string;
  startPath: string;
  passive: boolean;
  /** FTPS（explicit TLS）。 */
  secure: boolean;
}

export const DEFAULT_FTP: FtpOptions = {
  host: '',
  port: 21,
  username: 'anonymous',
  password: '',
  startPath: '',
  passive: true,
  secure: false,
};

export function sanitizeFtp(raw: unknown): FtpOptions {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Partial<FtpOptions>;
  return {
    host: cleanText(r.host, 256).replace(/^ftps?:\/\//i, '').replace(/\/.*$/, ''),
    port: Math.round(clampFinite(r.port, 1, 65535, 21)),
    username: cleanText(r.username, 128) || 'anonymous',
    password: typeof r.password === 'string' ? r.password.slice(0, 256) : '',
    startPath: cleanText(r.startPath, 512).replace(/^\/+|\/+$/g, ''),
    passive: r.passive !== false,
    secure: r.secure === true,
  };
}

export function ftpReady(opts: FtpOptions): boolean {
  return Boolean(opts.host);
}

export function ftpStreamUri(opts: FtpOptions, path: string): string {
  const scheme = opts.secure ? 'ftps' : 'ftp';
  const userInfo = `${encodeURIComponent(opts.username)}:${encodeURIComponent(opts.password)}@`;
  const cleanPath = path.replace(/^\/+/, '').split('/').map(encodeURIComponent).join('/');
  const passiveFlag = opts.passive ? '' : '?passive=0';
  return `${scheme}://${userInfo}${opts.host}:${opts.port}/${cleanPath}${passiveFlag}`;
}

/** 遠端檔案條目（SMB/FTP/Dropbox 共用）。 */
export interface RemoteFileEntry {
  name: string;
  path: string;
  isDirectory: boolean;
  sizeBytes: number;
  modifiedMs: number;
}

export function parentRemotePath(path: string): string {
  const clean = path.replace(/\/+$/, '');
  const idx = clean.lastIndexOf('/');
  return idx <= 0 ? '' : clean.slice(0, idx);
}

// ---------------------------------------------------------------------------
// 4. Dropbox 來源（OAuth，App key 由使用者填入）
// ---------------------------------------------------------------------------

export interface DropboxOptions {
  appKey: string;
  accessToken: string;
  refreshToken: string;
  accountName: string;
}

export const DEFAULT_DROPBOX: DropboxOptions = {
  appKey: '',
  accessToken: '',
  refreshToken: '',
  accountName: '',
};

export function dropboxReadyCheck(opts: DropboxOptions): boolean {
  return Boolean(opts.appKey && opts.accessToken);
}

export function sanitizeDropbox(raw: unknown): DropboxOptions {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Partial<DropboxOptions>;
  return {
    appKey: cleanText(r.appKey, 128),
    accessToken: cleanText(r.accessToken, 512),
    refreshToken: cleanText(r.refreshToken, 512),
    accountName: cleanText(r.accountName, 128),
  };
}

/**
 * Dropbox OAuth 授權頁 URL（authorization code + offline 存取，
 * 使用者授權後把授權碼貼回 App 換 token；不內建任何 App key）。
 */
export function dropboxAuthorizeUrl(appKey: string): string {
  const query = new URLSearchParams({
    client_id: appKey.trim(),
    response_type: 'code',
    token_access_type: 'offline',
  });
  return `https://www.dropbox.com/oauth2/authorize?${query.toString()}`;
}

export interface DropboxTokenResult {
  accessToken: string;
  refreshToken: string;
  accountId: string;
}

export function parseDropboxToken(json: unknown): DropboxTokenResult {
  const root = asRecord(json);
  const accessToken = str(root.access_token);
  if (!accessToken) {
    throw new Error(str(root.error_description) || str(root.error) || 'Dropbox 授權失敗');
  }
  return {
    accessToken,
    refreshToken: str(root.refresh_token),
    accountId: str(root.account_id),
  };
}

export function parseDropboxList(json: unknown): RemoteFileEntry[] {
  const root = asRecord(json);
  return asArray(root.entries)
    .map((entry) => {
      const tag = str(entry['.tag']);
      const path = str(entry.path_display || entry.path_lower);
      return {
        name: str(entry.name) || path.split('/').pop() || path,
        path,
        isDirectory: tag === 'folder',
        sizeBytes: num(entry.size),
        modifiedMs: Date.parse(str(entry.server_modified)) || 0,
      };
    })
    .filter((e) => e.path)
    .sort((a, b) =>
      a.isDirectory === b.isDirectory
        ? a.name.localeCompare(b.name)
        : a.isDirectory
          ? -1
          : 1,
    );
}

export function parseDropboxTemporaryLink(json: unknown): string {
  const link = str(asRecord(json).link);
  if (!link) throw new Error('Dropbox 未回傳串流連結');
  return link;
}

// ---------------------------------------------------------------------------
// 5. UPnP renderer（手機被投）+ MediaServer 分享
// ---------------------------------------------------------------------------

export interface UpnpRendererOptions {
  /** 自訂服務名（其他裝置上看到的名稱）。 */
  serviceName: string;
  /** App 啟動時自動開啟 renderer/server。 */
  autoStart: boolean;
  /** 分享手機本地曲庫（MediaServer ContentDirectory）。 */
  shareLibrary: boolean;
}

export const DEFAULT_UPNP_RENDERER: UpnpRendererOptions = {
  serviceName: '迷音 MIYIN',
  autoStart: false,
  shareLibrary: false,
};

export function sanitizeUpnpRenderer(raw: unknown): UpnpRendererOptions {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Partial<UpnpRendererOptions>;
  return {
    serviceName: cleanText(r.serviceName, 64) || DEFAULT_UPNP_RENDERER.serviceName,
    autoStart: r.autoStart === true,
    shareLibrary: r.shareLibrary === true,
  };
}

// ---------------------------------------------------------------------------
// 6. 處理後音訊投放（UPnP）
// ---------------------------------------------------------------------------

export type ProcessedCastFormat = 'wav' | 'flac';
export type CastSourceMode = 'processed' | 'original';

export interface ProcessedCastOptions {
  /** processed = 解碼/DSP 後音訊即時串流；original = 送原檔。 */
  sourceMode: CastSourceMode;
  format: ProcessedCastFormat;
  /** DSD 強制轉 PCM 後再投放（不送 DoP/DSD 原始位元）。 */
  forceDsdAsPcm: boolean;
  /** 處理後串流採樣率上限（Hz），0 = 跟隨來源。 */
  sampleRateCapHz: number;
}

export const CAST_SAMPLE_RATE_CAPS = [0, 48000, 96000, 192000] as const;

export const DEFAULT_PROCESSED_CAST: ProcessedCastOptions = {
  sourceMode: 'processed',
  format: 'wav',
  forceDsdAsPcm: true,
  sampleRateCapHz: 96000,
};

export function sanitizeProcessedCast(raw: unknown): ProcessedCastOptions {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Partial<ProcessedCastOptions>;
  return {
    sourceMode: r.sourceMode === 'original' ? 'original' : 'processed',
    format: r.format === 'flac' ? 'flac' : 'wav',
    forceDsdAsPcm: r.forceDsdAsPcm !== false,
    sampleRateCapHz: pickFrom(r.sampleRateCapHz, CAST_SAMPLE_RATE_CAPS, 96000),
  };
}

/** 投放串流實際採樣率：不超過上限，且只降到標準檔位。 */
export function castStreamSampleRate(sourceRate: number, capHz: number): number {
  const rate = Math.round(clampFinite(sourceRate, 8000, 768000, 48000));
  if (capHz <= 0 || rate <= capHz) return rate;
  const ladder = [192000, 176400, 96000, 88200, 48000, 44100];
  return ladder.find((r) => r <= capHz) ?? 44100;
}

// ---------------------------------------------------------------------------
// 7. Chromecast
// ---------------------------------------------------------------------------

export interface ChromecastOptions {
  /** 每裝置採樣率上限記憶：deviceId -> Hz（預設 96000，可限 48000）。 */
  deviceSampleRateCapHz: Record<string, number>;
  defaultSampleRateCapHz: number;
  /** 使用處理後音訊（true）或原檔（false）。 */
  useProcessedAudio: boolean;
  format: ProcessedCastFormat;
}

export const CHROMECAST_CAP_OPTIONS = [48000, 96000] as const;

export const DEFAULT_CHROMECAST: ChromecastOptions = {
  deviceSampleRateCapHz: {},
  defaultSampleRateCapHz: 96000,
  useProcessedAudio: true,
  format: 'wav',
};

export function sanitizeChromecast(raw: unknown): ChromecastOptions {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Partial<ChromecastOptions>;
  const caps: Record<string, number> = {};
  if (r.deviceSampleRateCapHz && typeof r.deviceSampleRateCapHz === 'object') {
    for (const [k, v] of Object.entries(r.deviceSampleRateCapHz)) {
      const key = cleanText(k, 128);
      if (key) caps[key] = pickFrom(v, CHROMECAST_CAP_OPTIONS, 96000);
      if (Object.keys(caps).length >= 64) break;
    }
  }
  return {
    deviceSampleRateCapHz: caps,
    defaultSampleRateCapHz: pickFrom(r.defaultSampleRateCapHz, CHROMECAST_CAP_OPTIONS, 96000),
    useProcessedAudio: r.useProcessedAudio !== false,
    format: r.format === 'flac' ? 'flac' : 'wav',
  };
}

export function chromecastCapForDevice(opts: ChromecastOptions, deviceId: string): number {
  return opts.deviceSampleRateCapHz[deviceId] ?? opts.defaultSampleRateCapHz;
}

// ---------------------------------------------------------------------------
// 8. DoP / DSD 輸出模式
// ---------------------------------------------------------------------------

export type DsdOutputMode = 'pcm' | 'dop' | 'native';

export interface DsdOptions {
  mode: DsdOutputMode;
}

export const DEFAULT_DSD: DsdOptions = { mode: 'pcm' };

export function sanitizeDsd(raw: unknown): DsdOptions {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Partial<DsdOptions>;
  return { mode: r.mode === 'dop' || r.mode === 'native' ? r.mode : 'pcm' };
}

/** DoP 載波採樣率：DSD64 -> 176.4kHz、DSD128 -> 352.8kHz、DSD256 -> 705.6kHz。 */
export function dopCarrierSampleRate(dsdRateHz: number): number {
  return Math.round(dsdRateHz / 16);
}

export interface DsdModeDecision {
  /** 實際採用的路徑。 */
  effective: DsdOutputMode;
  /** 需要向使用者顯示的繁體提示（空字串 = 不需提示）。 */
  notice: string;
}

/**
 * DSD 模式決策：Native 需 DAC 宣告 UAC2 原生 DSD 格式 alt setting，
 * 不支援時退回 DoP；DoP 需 USB 獨佔且 DAC 支援載波採樣率/24-bit，
 * 否則退回轉 PCM。
 */
export function decideDsdMode(input: {
  mode: DsdOutputMode;
  usbExclusiveActive: boolean;
  dacSupportsNativeDsd: boolean;
  dacSupportsDopCarrier: boolean;
}): DsdModeDecision {
  if (input.mode === 'pcm') return { effective: 'pcm', notice: '' };
  if (!input.usbExclusiveActive) {
    return {
      effective: 'pcm',
      notice: 'DoP／原生 DSD 需開啟 USB 獨佔輸出，目前先以 PCM 播放。',
    };
  }
  if (input.mode === 'native') {
    if (input.dacSupportsNativeDsd) return { effective: 'native', notice: '' };
    if (input.dacSupportsDopCarrier) {
      return {
        effective: 'dop',
        notice: '此 DAC 未宣告原生 DSD 格式，已自動改用 DoP 輸出。',
      };
    }
    return {
      effective: 'pcm',
      notice: '此 DAC 不支援原生 DSD 與 DoP 載波採樣率，已改以 PCM 播放。',
    };
  }
  // dop
  if (input.dacSupportsDopCarrier) return { effective: 'dop', notice: '' };
  return {
    effective: 'pcm',
    notice: '此 DAC 不支援 DoP 載波採樣率（DSD64 需 176.4kHz／24-bit），已改以 PCM 播放。',
  };
}

/**
 * DoP 封裝（與原生 DopPacker 同口徑）：每聲道 2 個 DSD byte 打進
 * 24-bit PCM sample，最高 byte 為標記 0x05 / 0xFA 交替。
 * 輸入為交錯 DSD byte（L,R,L,R...，每聲道連續 2 byte 一幀），
 * 輸出為 24-bit little-endian PCM byte。
 */
export function packDopFrames(
  dsdInterleaved: Uint8Array,
  channels: number,
  startMarker: 0x05 | 0xfa = 0x05,
): { pcm: Uint8Array; nextMarker: 0x05 | 0xfa } {
  const frameDsdBytes = channels * 2;
  const frames = Math.floor(dsdInterleaved.length / frameDsdBytes);
  const pcm = new Uint8Array(frames * channels * 3);
  let marker: number = startMarker;
  let out = 0;
  for (let f = 0; f < frames; f += 1) {
    for (let ch = 0; ch < channels; ch += 1) {
      const base = f * frameDsdBytes + ch * 2;
      // 24-bit sample 值 = marker<<16 | dsdByte0<<8 | dsdByte1，LE 寫出。
      pcm[out] = dsdInterleaved[base + 1];
      pcm[out + 1] = dsdInterleaved[base];
      pcm[out + 2] = marker;
      out += 3;
    }
    marker = marker === 0x05 ? 0xfa : 0x05;
  }
  return { pcm, nextMarker: marker as 0x05 | 0xfa };
}

// ---------------------------------------------------------------------------
// 9. SACD ISO（型別；解析在原生 SacdIso）
// ---------------------------------------------------------------------------

export interface SacdTrackInfo {
  areaIndex: number;
  trackNumber: number;
  title: string;
  startLsn: number;
  lengthLsn: number;
  durationSec: number;
  channels: number;
  dst: boolean;
}

export interface SacdDiscInfo {
  albumTitle: string;
  areas: Array<{
    areaIndex: number;
    kind: string;
    channels: number;
    dst: boolean;
    trackCount: number;
  }>;
  tracks: SacdTrackInfo[];
  iso9660VolumeId: string;
}

// ---------------------------------------------------------------------------
// 10. 耳機模擬 / 目標曲線
// ---------------------------------------------------------------------------

export type HeadphoneTargetId = 'harmanAeOe' | 'harmanIe' | 'studio' | 'flat';

export interface HeadphoneSimOptions {
  enabled: boolean;
  /** 使用者自己的耳機（AutoEQ 目錄鍵 brand|model|source）。 */
  ownHeadphoneKey: string;
  /** 模擬目標：另一款耳機鍵，或目標曲線 id（target:xxx）。 */
  simulateKey: string;
  limiterEnabled: boolean;
}

export const DEFAULT_HEADPHONE_SIM: HeadphoneSimOptions = {
  enabled: false,
  ownHeadphoneKey: '',
  simulateKey: 'target:harmanAeOe',
  limiterEnabled: true,
};

export function sanitizeHeadphoneSim(raw: unknown): HeadphoneSimOptions {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Partial<HeadphoneSimOptions>;
  return {
    enabled: r.enabled === true,
    ownHeadphoneKey: cleanText(r.ownHeadphoneKey, 256),
    simulateKey: cleanText(r.simulateKey, 256) || DEFAULT_HEADPHONE_SIM.simulateKey,
    limiterEnabled: r.limiterEnabled !== false,
  };
}

export function autoEqEntryKey(entry: AutoEqEntry): string {
  return `${entry.brand}|${entry.model}|${entry.source}`;
}

/**
 * 公開目標曲線近似（以參數 EQ band 表示，相對於平坦）：
 * - Harman AE/OE、Harman IE：依公開發表的 Harman 目標曲線形狀近似
 *   （低頻棚架 + 耳道增益峰 + 高頻滾降），非官方數據。
 * - Studio：錄音室監聽近似（輕微低頻棚架、平坦中高頻）。
 * - Flat：全平坦。
 * AutoEQ 目錄的校正本身即以 Harman 目標為準，因此「模擬目標曲線」
 * = 目標曲線 band − 自己耳機的 Harman 校正 band 的反運算組合，
 * 見 computeHeadphoneSimulation。
 */
export const HEADPHONE_TARGETS: Record<HeadphoneTargetId, AutoEqBand[]> = {
  harmanAeOe: [
    { type: 'low-shelf', frequencyHz: 105, gainDb: 5.5, q: 0.7, enabled: true },
    { type: 'peaking', frequencyHz: 250, gainDb: -1.5, q: 1.0, enabled: true },
    { type: 'peaking', frequencyHz: 3000, gainDb: 4.0, q: 1.2, enabled: true },
    { type: 'peaking', frequencyHz: 6000, gainDb: -2.0, q: 2.0, enabled: true },
    { type: 'high-shelf', frequencyHz: 10000, gainDb: -4.0, q: 0.7, enabled: true },
  ],
  harmanIe: [
    { type: 'low-shelf', frequencyHz: 105, gainDb: 6.5, q: 0.7, enabled: true },
    { type: 'peaking', frequencyHz: 300, gainDb: -2.0, q: 1.0, enabled: true },
    { type: 'peaking', frequencyHz: 3000, gainDb: 5.0, q: 1.2, enabled: true },
    { type: 'peaking', frequencyHz: 7000, gainDb: -3.0, q: 2.0, enabled: true },
    { type: 'high-shelf', frequencyHz: 10000, gainDb: -5.0, q: 0.7, enabled: true },
  ],
  studio: [
    { type: 'low-shelf', frequencyHz: 105, gainDb: 2.0, q: 0.7, enabled: true },
    { type: 'peaking', frequencyHz: 3000, gainDb: 1.5, q: 1.2, enabled: true },
    { type: 'high-shelf', frequencyHz: 10000, gainDb: -1.5, q: 0.7, enabled: true },
  ],
  flat: [],
};

export interface HeadphoneSimulationResult {
  bands: AutoEqBand[];
  /** Limiter 前置增益（dB，≤0），避免模擬增益造成削波。 */
  preampDb: number;
  description: string;
}

function negateBands(bands: readonly AutoEqBand[]): AutoEqBand[] {
  return bands.map((b) => ({ ...b, gainDb: -b.gainDb }));
}

/**
 * 耳機模擬計算：
 * - AutoEQ 校正 C(耳機) 把耳機響應拉到 Harman 目標，即
 *   耳機原始響應 ≈ Harman − C。
 * - 模擬另一款耳機 T：在自己耳機 O 上要得到 T 的原始響應，
 *   EQ = (Harman − C(T)) − (Harman − C(O)) = C(O) − C(T)。
 * - 模擬目標曲線 G：EQ = G − (Harman − C(O))；以目錄校正的
 *   Harman 基準近似 Harman ≈ HEADPHONE_TARGETS.harmanAeOe，
 *   故 EQ = C(O) + (G − Harman近似)。
 * Band 直接串接（參數 EQ 鏈可容納），同頻率不合併以保留 Q 形狀；
 * preamp 取負的最大正增益總和近似並夾在 -24..0，作為 limiter。
 */
export function computeHeadphoneSimulation(input: {
  own: AutoEqEntry;
  simulateEntry?: AutoEqEntry | null;
  targetId?: HeadphoneTargetId | null;
  limiterEnabled: boolean;
}): HeadphoneSimulationResult {
  const ownBands = input.own.bands.map((b) => ({ ...b }));
  let bands: AutoEqBand[];
  let description: string;
  if (input.simulateEntry) {
    bands = [...ownBands, ...negateBands(input.simulateEntry.bands)];
    description = `${input.own.brand} ${input.own.model} → ${input.simulateEntry.brand} ${input.simulateEntry.model}`;
  } else {
    const targetId = input.targetId ?? 'harmanAeOe';
    const target = HEADPHONE_TARGETS[targetId];
    bands = [...ownBands, ...target.map((b) => ({ ...b })), ...negateBands(HEADPHONE_TARGETS.harmanAeOe)];
    description = `${input.own.brand} ${input.own.model} → ${targetId}`;
  }
  bands = bands
    .filter((b) => Math.abs(b.gainDb) > 0.05)
    .slice(0, 20)
    .map((b) => ({ ...b, gainDb: Math.round(clampFinite(b.gainDb, -18, 18, 0) * 10) / 10 }));
  const maxBoost = bands.reduce((sum, b) => sum + Math.max(0, b.gainDb), 0);
  const preampDb = input.limiterEnabled
    ? Math.round(clampFinite(-maxBoost * 0.7, -24, 0, 0) * 10) / 10
    : 0;
  return { bands, preampDb, description };
}

// ---------------------------------------------------------------------------
// 11. HiRes Direct 內置 DAC
// ---------------------------------------------------------------------------

export type HiResDirectFormat = 'auto' | 'packed24' | 'format824' | 'int16' | 'int32' | 'float';
export type HiResBitPerfectMode = 'off' | 'on' | 'whenPossible';

export const HIRES_BUFFER_OPTIONS = [0, 4096, 8192, 16384, 32768, 65536] as const;

export interface HiResDirectOptions {
  enabled: boolean;
  format: HiResDirectFormat;
  bitPerfectMode: HiResBitPerfectMode;
  /** AudioTrack 緩衝（bytes），0 = 系統預設。 */
  bufferBytes: number;
}

export const DEFAULT_HIRES_DIRECT: HiResDirectOptions = {
  enabled: false,
  format: 'auto',
  bitPerfectMode: 'whenPossible',
  bufferBytes: 0,
};

export function sanitizeHiResDirect(raw: unknown): HiResDirectOptions {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Partial<HiResDirectOptions>;
  const formats: HiResDirectFormat[] = ['auto', 'packed24', 'format824', 'int16', 'int32', 'float'];
  return {
    enabled: r.enabled === true,
    format: formats.includes(r.format as HiResDirectFormat) ? (r.format as HiResDirectFormat) : 'auto',
    bitPerfectMode:
      r.bitPerfectMode === 'on' || r.bitPerfectMode === 'off' ? r.bitPerfectMode : 'whenPossible',
    bufferBytes: pickFrom(r.bufferBytes, HIRES_BUFFER_OPTIONS, 0),
  };
}

/** 已知具備內置 Hi-Res DAC / direct 輸出路徑的品牌（Build.BRAND/MANUFACTURER）。 */
export const HIRES_DIRECT_BRANDS = [
  'lg', 'hiby', 'fiio', 'cayin', 'shanling', 'ibasso', 'sony', 'samsung',
  'asus', 'onkyo', 'pioneer', 'tempotec', 'astell&kern', 'ak', 'cowon',
  'hidizs', 'xduoo', 'luxury&precision', 'lotoo', 'questyle', 'meizu',
] as const;

/** 已知型號關鍵字（Build.MODEL/DEVICE 子字串，小寫比對）。 */
export const HIRES_DIRECT_MODEL_HINTS = [
  'v10', 'v20', 'v30', 'v35', 'v40', 'v50', 'v60', 'g6', 'g7', 'g8', // LG Quad DAC
  'r5', 'r6', 'r8', 'rs2', 'rs6', 'rs8', // HiBy
  'm11', 'm15', 'm17', 'm23', 'm27', // FiiO
  'n3pro', 'n6', 'n7', 'n8', // Cayin
  'm3x', 'm6', 'm7', 'm8', 'm9', // Shanling
  'dx160', 'dx220', 'dx240', 'dx300', 'dx320', 'dx340', // iBasso
  'nw-wm', 'nw-zx', 'nw-a', 'xperia', // Sony
  'rog phone', 'zenfone', // Asus
  'dp-x1', 'dp-s1', 'xdp-', // Onkyo/Pioneer
  'v1', 'v3', 'v6', // TempoTec（弱提示，仍以 policy 解析為準）
] as const;

export interface HiResDeviceMatch {
  brandMatched: boolean;
  modelMatched: boolean;
  matchedBrand: string;
}

export function matchHiResDirectDevice(brand: string, model: string): HiResDeviceMatch {
  const b = brand.trim().toLowerCase();
  const m = model.trim().toLowerCase();
  const matchedBrand = HIRES_DIRECT_BRANDS.find((known) => b === known || b.includes(known)) ?? '';
  return {
    brandMatched: Boolean(matchedBrand),
    modelMatched: HIRES_DIRECT_MODEL_HINTS.some((hint) => m.includes(hint)),
    matchedBrand,
  };
}

export interface AudioPolicyDirectOutput {
  name: string;
  flags: string;
  samplingRates: number[];
  formats: string[];
  channelMasks: string[];
  isDirect: boolean;
}

/**
 * 解析 audio_policy_configuration.xml（/system/etc 或 vendor 路徑）：
 * 找出 output mixPort，標記 flags 含 AUDIO_OUTPUT_FLAG_DIRECT 的
 * direct 輸出與其支援採樣率/格式。純文字解析，不依賴 DOM。
 */
export function parseAudioPolicyConfiguration(xml: string): AudioPolicyDirectOutput[] {
  const outputs: AudioPolicyDirectOutput[] = [];
  const mixPortRe = /<mixPort\b([^>]*)>([\s\S]*?)<\/mixPort>/gi;
  let m: RegExpExecArray | null;
  const attr = (attrs: string, name: string): string =>
    attrs.match(new RegExp(`\\b${name}\\s*=\\s*"([^"]*)"`, 'i'))?.[1] ?? '';
  while ((m = mixPortRe.exec(String(xml ?? ''))) !== null) {
    const attrs = m[1];
    const body = m[2];
    if (attr(attrs, 'role') && attr(attrs, 'role') !== 'source') continue;
    const flags = attr(attrs, 'flags');
    const profiles = [...body.matchAll(/<profile\b([^>]*)\/?>/gi)].map((p) => p[1]);
    const samplingRates = new Set<number>();
    const formats = new Set<string>();
    const channelMasks = new Set<string>();
    for (const profile of profiles) {
      for (const rate of attr(profile, 'samplingRates').split(/[\s,]+/)) {
        const n = Number(rate);
        if (Number.isFinite(n) && n > 0) samplingRates.add(n);
      }
      for (const format of attr(profile, 'format').split(/[\s,]+/)) {
        if (format) formats.add(format);
      }
      for (const mask of attr(profile, 'channelMasks').split(/[\s,]+/)) {
        if (mask) channelMasks.add(mask);
      }
    }
    outputs.push({
      name: attr(attrs, 'name'),
      flags,
      samplingRates: [...samplingRates].sort((a, b) => a - b),
      formats: [...formats],
      channelMasks: [...channelMasks],
      isDirect: /AUDIO_OUTPUT_FLAG_DIRECT/i.test(flags),
    });
  }
  return outputs;
}

export function hiResDirectSupportedRates(outputs: readonly AudioPolicyDirectOutput[]): number[] {
  const rates = new Set<number>();
  for (const output of outputs) {
    if (!output.isDirect) continue;
    for (const rate of output.samplingRates) rates.add(rate);
  }
  return [...rates].sort((a, b) => a - b);
}

// ---------------------------------------------------------------------------
// 12. Shoutcast 電台目錄
// ---------------------------------------------------------------------------

export interface ShoutcastOptions {
  apiKey: string;
}

export const DEFAULT_SHOUTCAST: ShoutcastOptions = { apiKey: '' };

export function sanitizeShoutcast(raw: unknown): ShoutcastOptions {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Partial<ShoutcastOptions>;
  return { apiKey: cleanText(r.apiKey, 128) };
}

export interface ShoutcastStation {
  id: string;
  name: string;
  genre: string;
  bitRateKbps: number;
  listeners: number;
  format: string;
}

/** Shoutcast 目錄 API URL（key 由使用者填入，不內建）。 */
export function shoutcastDirectoryUrl(
  apiKey: string,
  kind: 'top500' | 'genre' | 'search',
  query = '',
): string {
  const key = encodeURIComponent(apiKey.trim());
  if (kind === 'genre') {
    return `https://api.shoutcast.com/legacy/genrelist?k=${key}&f=json`;
  }
  if (kind === 'search') {
    return `https://api.shoutcast.com/legacy/stationsearch?k=${key}&f=json&search=${encodeURIComponent(query)}`;
  }
  return `https://api.shoutcast.com/legacy/Top500?k=${key}&f=json`;
}

export function shoutcastTuneUrl(apiKey: string, stationId: string): string {
  return `https://yp.shoutcast.com/sbin/tunein-station.pls?id=${encodeURIComponent(stationId)}&k=${encodeURIComponent(apiKey.trim())}`;
}

/** 解析 Shoutcast 目錄 JSON（stationlist.station 陣列或單筆）。 */
export function parseShoutcastStations(json: unknown): ShoutcastStation[] {
  const root = asRecord(json);
  const list = asRecord(root.stationlist ?? root);
  return asArray(list.station)
    .map((s) => ({
      id: str(s.id),
      name: str(s.name),
      genre: str(s.genre),
      bitRateKbps: num(s.br),
      listeners: num(s.lc),
      format: str(s.mt),
    }))
    .filter((s) => s.id && s.name);
}

export function parseShoutcastGenres(json: unknown): string[] {
  const root = asRecord(json);
  const list = asRecord(root.genrelist ?? root);
  return asArray(list.genre)
    .map((g) => str(g.name))
    .filter(Boolean);
}

/** 解析 tunein 回傳的 PLS 播放清單，取第一個串流 URL。 */
export function parsePlsStreamUrl(plsText: string): string {
  const match = String(plsText ?? '').match(/^File\d+\s*=\s*(\S+)\s*$/im);
  return match?.[1]?.trim() ?? '';
}

// ---------------------------------------------------------------------------
// v2.8 設定總包
// ---------------------------------------------------------------------------

export interface V28Settings {
  subsonic: SubsonicOptions;
  smb: SmbOptions;
  ftp: FtpOptions;
  dropbox: DropboxOptions;
  upnpRenderer: UpnpRendererOptions;
  processedCast: ProcessedCastOptions;
  chromecast: ChromecastOptions;
  dsd: DsdOptions;
  headphoneSim: HeadphoneSimOptions;
  hiresDirect: HiResDirectOptions;
  shoutcast: ShoutcastOptions;
}

export const DEFAULT_V28_SETTINGS: V28Settings = {
  subsonic: { ...DEFAULT_SUBSONIC },
  smb: { ...DEFAULT_SMB },
  ftp: { ...DEFAULT_FTP },
  dropbox: { ...DEFAULT_DROPBOX },
  upnpRenderer: { ...DEFAULT_UPNP_RENDERER },
  processedCast: { ...DEFAULT_PROCESSED_CAST },
  chromecast: { ...DEFAULT_CHROMECAST, deviceSampleRateCapHz: {} },
  dsd: { ...DEFAULT_DSD },
  headphoneSim: { ...DEFAULT_HEADPHONE_SIM },
  hiresDirect: { ...DEFAULT_HIRES_DIRECT },
  shoutcast: { ...DEFAULT_SHOUTCAST },
};

export function sanitizeV28Settings(raw: unknown): V28Settings {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Partial<V28Settings>;
  return {
    subsonic: sanitizeSubsonic(r.subsonic),
    smb: sanitizeSmb(r.smb),
    ftp: sanitizeFtp(r.ftp),
    dropbox: sanitizeDropbox(r.dropbox),
    upnpRenderer: sanitizeUpnpRenderer(r.upnpRenderer),
    processedCast: sanitizeProcessedCast(r.processedCast),
    chromecast: sanitizeChromecast(r.chromecast),
    dsd: sanitizeDsd(r.dsd),
    headphoneSim: sanitizeHeadphoneSim(r.headphoneSim),
    hiresDirect: sanitizeHiResDirect(r.hiresDirect),
    shoutcast: sanitizeShoutcast(r.shoutcast),
  };
}
