/**
 * v2.7（階段一）純邏輯核心：USB 設定面、DSP（Crossfeed/平衡/單聲道）、
 * ReplayGain、曲庫排序/多碟、Last.fm、TTS、自訂電台、WebDAV 瀏覽、
 * UPnP ContentDirectory、設定匯出入、MQA 偵測、網路播放設定。
 *
 * 全部為獨立實作（僅參考公開規格行為：Last.fm Scrobbling API、
 * UPnP ContentDirectory/DIDL-Lite、WebDAV RFC 4918、ICY metadata、
 * ReplayGain 標籤慣例、Bauer 式交叉饋入的公開原理），
 * 不複製任何第三方播放器的程式碼、資源或文案。
 * 網路相關函式只做參數組裝/解析；實際連線一律由使用者主動開啟或設定後觸發。
 */
import CryptoJS from 'crypto-js';

// ---------------------------------------------------------------------------
// 共用小工具
// ---------------------------------------------------------------------------

export function clampFinite(raw: unknown, min: number, max: number, fallback: number): number {
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

export function pickFrom<T extends number>(raw: unknown, allowed: readonly T[], fallback: T): T {
  const n = Number(raw);
  return (allowed as readonly number[]).includes(n) ? (n as T) : fallback;
}

export function escapeXmlText(raw: string): string {
  return String(raw ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

export function unescapeXmlText(raw: string): string {
  return String(raw ?? '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_m, d) => String.fromCodePoint(parseInt(d, 10)))
    .replace(/&amp;/g, '&');
}

export function md5Hex(text: string): string {
  return CryptoJS.MD5(text).toString(CryptoJS.enc.Hex);
}

// ---------------------------------------------------------------------------
// 1. USB 設定面
// ---------------------------------------------------------------------------

export type UsbBitPerfectMode = 'off' | 'on' | 'whenPossible';
export const USB_WARMUP_MS_OPTIONS = [0, 100, 200, 300, 400, 500, 1000, 1500, 2500] as const;
export const USB_BUFFER_MS_OPTIONS = [100, 200, 400, 600] as const;
export const USB_SAMPLE_RATE_LIMIT_OPTIONS = [
  0, 44100, 48000, 88200, 96000, 176400, 192000, 384000,
] as const;
export const USB_VOLUME_CURVE_OPTIONS = [1.0, 0.3333, 0.6666] as const;
export const USB_VOLUME_STEP_OPTIONS = [20, 40, 50, 100, 250] as const;

export interface UsbV27Options {
  bitPerfectMode: UsbBitPerfectMode;
  /** DAC 暖機靜音（毫秒），播放前先送靜音讓 DAC 鎖定。 */
  warmupSilenceMs: number;
  /** USB 緩衝（毫秒）：原生 ring 目標水位。 */
  bufferMs: number;
  /** 限制取樣率（Hz），0 = 無限制。超過時在 USB 路徑降取樣。 */
  sampleRateLimitHz: number;
  /** 硬體音量曲線指數。 */
  hardwareVolumeCurve: number;
  /** 音量步進數（把 0..100% 切成幾步）。 */
  volumeSteps: number;
  /** 左右聲道分開音量。 */
  separateChannelVolume: boolean;
  leftVolumePercent: number;
  rightVolumePercent: number;
  releaseOnHome: boolean;
  releaseOnAudioFocusLoss: boolean;
  releaseOnTransientFocusLoss: boolean;
  /** 插上 DAC 自動啟動獨佔輸出（需已授權）。 */
  autoStartOnInsert: boolean;
  /** per-device 初始音量記憶：deviceKey -> percent。 */
  deviceInitialVolume: Record<string, number>;
  /** 使用 DAC feedback endpoint 同步（關閉時用標稱速率）。 */
  feedbackEnabled: boolean;
  /** Force 16-bit 輸出。 */
  force16Bit: boolean;
}

export const DEFAULT_USB_V27: UsbV27Options = {
  bitPerfectMode: 'off',
  warmupSilenceMs: 0,
  bufferMs: 200,
  sampleRateLimitHz: 0,
  hardwareVolumeCurve: 1.0,
  volumeSteps: 20,
  separateChannelVolume: false,
  leftVolumePercent: 100,
  rightVolumePercent: 100,
  releaseOnHome: false,
  releaseOnAudioFocusLoss: false,
  releaseOnTransientFocusLoss: false,
  autoStartOnInsert: false,
  deviceInitialVolume: {},
  feedbackEnabled: true,
  force16Bit: false,
};

export function sanitizeUsbV27(raw: unknown): UsbV27Options {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Partial<UsbV27Options>;
  const deviceInitialVolume: Record<string, number> = {};
  if (r.deviceInitialVolume && typeof r.deviceInitialVolume === 'object') {
    for (const [k, v] of Object.entries(r.deviceInitialVolume)) {
      const key = String(k).trim().slice(0, 120);
      if (key) deviceInitialVolume[key] = Math.round(clampFinite(v, 0, 100, 70));
      if (Object.keys(deviceInitialVolume).length >= 64) break;
    }
  }
  return {
    bitPerfectMode:
      r.bitPerfectMode === 'on' || r.bitPerfectMode === 'whenPossible' ? r.bitPerfectMode : 'off',
    warmupSilenceMs: pickFrom(r.warmupSilenceMs, USB_WARMUP_MS_OPTIONS, 0),
    bufferMs: pickFrom(r.bufferMs, USB_BUFFER_MS_OPTIONS, 200),
    sampleRateLimitHz: pickFrom(r.sampleRateLimitHz, USB_SAMPLE_RATE_LIMIT_OPTIONS, 0),
    hardwareVolumeCurve: pickFrom(r.hardwareVolumeCurve, USB_VOLUME_CURVE_OPTIONS, 1.0),
    volumeSteps: pickFrom(r.volumeSteps, USB_VOLUME_STEP_OPTIONS, 20),
    separateChannelVolume: r.separateChannelVolume === true,
    leftVolumePercent: Math.round(clampFinite(r.leftVolumePercent, 0, 100, 100)),
    rightVolumePercent: Math.round(clampFinite(r.rightVolumePercent, 0, 100, 100)),
    releaseOnHome: r.releaseOnHome === true,
    releaseOnAudioFocusLoss: r.releaseOnAudioFocusLoss === true,
    releaseOnTransientFocusLoss: r.releaseOnTransientFocusLoss === true,
    autoStartOnInsert: r.autoStartOnInsert === true,
    deviceInitialVolume,
    feedbackEnabled: r.feedbackEnabled !== false,
    force16Bit: r.force16Bit === true,
  };
}

/**
 * bit-perfect 決策（與原生 V27UsbLogic.decideBitPerfect 同口徑）：
 * - off：不旁路。
 * - on：強制旁路全部 DSP 與數位音量；DAC 不支援源取樣率/位深時回 unsupported 供 UI 提示。
 * - whenPossible：DAC 支援源取樣率且位深才旁路，否則走一般路徑。
 */
export interface BitPerfectDecision {
  bypassDsp: boolean;
  bypassDigitalVolume: boolean;
  supported: boolean;
  reason: 'off' | 'forced' | 'supported' | 'unsupportedRate' | 'unsupportedDepth';
}

export function decideBitPerfect(
  mode: UsbBitPerfectMode,
  sourceSampleRate: number,
  sourceBitDepth: number,
  dacSupportedRates: readonly number[],
  dacMaxBitDepth: number,
): BitPerfectDecision {
  if (mode === 'off') {
    return { bypassDsp: false, bypassDigitalVolume: false, supported: true, reason: 'off' };
  }
  const rateOk =
    sourceSampleRate <= 0 ||
    dacSupportedRates.length === 0 ||
    dacSupportedRates.includes(sourceSampleRate);
  const depthOk = sourceBitDepth <= 0 || dacMaxBitDepth <= 0 || sourceBitDepth <= dacMaxBitDepth;
  if (mode === 'on') {
    return {
      bypassDsp: true,
      bypassDigitalVolume: true,
      supported: rateOk && depthOk,
      reason: !rateOk ? 'unsupportedRate' : !depthOk ? 'unsupportedDepth' : 'forced',
    };
  }
  // whenPossible
  if (rateOk && depthOk) {
    return { bypassDsp: true, bypassDigitalVolume: true, supported: true, reason: 'supported' };
  }
  return {
    bypassDsp: false,
    bypassDigitalVolume: false,
    supported: false,
    reason: !rateOk ? 'unsupportedRate' : 'unsupportedDepth',
  };
}

/** 硬體音量曲線：percent(0..100) 經指數曲線映射到 dB（-60..0）。 */
export function hardwareVolumeDbForPercent(percent: number, curveExponent: number): number {
  const p = clampFinite(percent, 0, 100, 0) / 100;
  if (p <= 0) return -60;
  const curved = Math.pow(p, clampFinite(curveExponent, 0.05, 4, 1));
  // 曲線值 1 -> 0dB，趨近 0 -> -60dB（對數映射）。
  return Math.max(-60, Math.min(0, 60 * Math.log10(Math.max(curved, 1e-3))));
}

/** 音量步進量化：把 percent 對齊到 steps 檔位。 */
export function quantizeVolumePercent(percent: number, steps: number): number {
  const cleanSteps = pickFrom(steps, USB_VOLUME_STEP_OPTIONS, 20);
  const p = clampFinite(percent, 0, 100, 0);
  return Math.round((Math.round((p / 100) * cleanSteps) / cleanSteps) * 1000) / 10;
}

/** 限制取樣率：回傳 USB 路徑實際使用的取樣率（超過上限時取上限，DAC 不支援再由原生降級）。 */
export function limitedSampleRate(sourceRate: number, limitHz: number): number {
  if (sourceRate <= 0) return sourceRate;
  if (limitHz <= 0 || sourceRate <= limitHz) return sourceRate;
  return limitHz;
}

// ---------------------------------------------------------------------------
// 2. DSP：Crossfeed / 左右平衡 / 單聲道
// ---------------------------------------------------------------------------

export interface DspV27Options {
  crossfeedEnabled: boolean;
  /** 交叉饋入強度（dB，1.0–15.0，0.1 步進；數值越大饋入越弱）。 */
  crossfeedStrengthDb: number;
  /** 低通截止（Hz，300–2000）。 */
  crossfeedCutoffHz: number;
  /** 左右平衡 -1（全左）.. 1（全右），0 置中。 */
  balance: number;
  monoEnabled: boolean;
}

export const DEFAULT_DSP_V27: DspV27Options = {
  crossfeedEnabled: false,
  crossfeedStrengthDb: 4.5,
  crossfeedCutoffHz: 700,
  balance: 0,
  monoEnabled: false,
};

export function sanitizeDspV27(raw: unknown): DspV27Options {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Partial<DspV27Options>;
  return {
    crossfeedEnabled: r.crossfeedEnabled === true,
    crossfeedStrengthDb:
      Math.round(clampFinite(r.crossfeedStrengthDb, 1, 15, 4.5) * 10) / 10,
    crossfeedCutoffHz: Math.round(clampFinite(r.crossfeedCutoffHz, 300, 2000, 700)),
    balance: Math.round(clampFinite(r.balance, -1, 1, 0) * 100) / 100,
    monoEnabled: r.monoEnabled === true,
  };
}

/** 平衡增益（等功率）：balance -1..1 -> [leftGain, rightGain]。 */
export function balanceGains(balance: number): [number, number] {
  const b = clampFinite(balance, -1, 1, 0);
  const angle = ((b + 1) * Math.PI) / 4; // 0..pi/2，置中兩邊皆為 1
  return [
    Math.min(1, Math.cos(angle) * Math.SQRT2),
    Math.min(1, Math.sin(angle) * Math.SQRT2),
  ];
}

// ---------------------------------------------------------------------------
// 3. ReplayGain 標籤模式
// ---------------------------------------------------------------------------

export type ReplayGainMode = 'off' | 'track' | 'album';

export interface ReplayGainOptions {
  mode: ReplayGainMode;
  /** 補償偏移（dB，-12..+12）。 */
  offsetDb: number;
}

export const DEFAULT_REPLAYGAIN: ReplayGainOptions = { mode: 'off', offsetDb: 0 };

export function sanitizeReplayGain(raw: unknown): ReplayGainOptions {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Partial<ReplayGainOptions>;
  return {
    mode: r.mode === 'track' || r.mode === 'album' ? r.mode : 'off',
    offsetDb: Math.round(clampFinite(r.offsetDb, -12, 12, 0) * 10) / 10,
  };
}

export interface ReplayGainTags {
  trackGainDb?: number | null;
  albumGainDb?: number | null;
  trackPeak?: number | null;
  albumPeak?: number | null;
}

/** 解析 ReplayGain 標籤值（"-6.54 dB" / "-6.54"）。 */
export function parseReplayGainDb(raw: unknown): number | null {
  if (raw === null || raw === undefined) return null;
  const m = String(raw).trim().match(/^[+-]?\d+(?:\.\d+)?/);
  if (!m) return null;
  const n = Number(m[0]);
  return Number.isFinite(n) ? Math.max(-24, Math.min(24, n)) : null;
}

export function parseReplayGainPeak(raw: unknown): number | null {
  if (raw === null || raw === undefined) return null;
  const n = Number(String(raw).trim());
  return Number.isFinite(n) && n > 0 ? Math.min(4, n) : null;
}

/**
 * ReplayGain 實際增益（dB）：
 * - mode=track 用 track gain（缺失時退 album），album 反之；都缺回 null（不套用）。
 * - 加上補償偏移；有 peak 時限制增益避免削波（gain <= -20*log10(peak)）。
 */
export function replayGainAppliedDb(
  options: ReplayGainOptions,
  tags: ReplayGainTags,
): number | null {
  if (options.mode === 'off') return null;
  const primary = options.mode === 'track' ? tags.trackGainDb : tags.albumGainDb;
  const fallback = options.mode === 'track' ? tags.albumGainDb : tags.trackGainDb;
  const gain = primary ?? fallback;
  if (gain === null || gain === undefined || !Number.isFinite(gain)) return null;
  const peak =
    (options.mode === 'track' ? tags.trackPeak : tags.albumPeak) ??
    (options.mode === 'track' ? tags.albumPeak : tags.trackPeak);
  let applied = gain + options.offsetDb;
  if (peak && peak > 0) {
    const maxGain = -20 * Math.log10(peak);
    applied = Math.min(applied, maxGain);
  }
  return Math.max(-24, Math.min(24, Math.round(applied * 100) / 100));
}

/**
 * 與 BS.1770 響度均衡的互斥優先序（UI 與原生同口徑）：
 * ReplayGain 開啟且該曲有 RG 標籤時，RG 優先、BS.1770 暫停套用；
 * 無 RG 標籤時退回 BS.1770（若開啟）。兩者都不開 = 不調整。
 */
export type LoudnessPriority = 'replayGain' | 'bs1770' | 'none';
export function loudnessPriority(
  rg: ReplayGainOptions,
  tags: ReplayGainTags,
  bs1770Enabled: boolean,
): LoudnessPriority {
  if (replayGainAppliedDb(rg, tags) !== null) return 'replayGain';
  if (bs1770Enabled) return 'bs1770';
  return 'none';
}

// ---------------------------------------------------------------------------
// 4. 曲庫：忽略 The/A、多碟分組、檔案數字排序、metadata 編碼
// ---------------------------------------------------------------------------

export type FileNumericSortMode = 'standard' | 'firstNumber' | 'firstThreeNumbers';
export type MetadataEncoding = 'auto' | 'utf-8' | 'big5' | 'gb18030' | 'shift_jis' | 'euc-kr' | 'iso-8859-1';

export interface LibraryV27Options {
  ignoreTheForArtist: boolean;
  ignoreAForAlbum: boolean;
  fileNumericSort: FileNumericSortMode;
  metadataEncoding: MetadataEncoding;
}

export const DEFAULT_LIBRARY_V27: LibraryV27Options = {
  ignoreTheForArtist: false,
  ignoreAForAlbum: false,
  fileNumericSort: 'standard',
  metadataEncoding: 'auto',
};

const METADATA_ENCODINGS: MetadataEncoding[] = [
  'auto', 'utf-8', 'big5', 'gb18030', 'shift_jis', 'euc-kr', 'iso-8859-1',
];

export function sanitizeLibraryV27(raw: unknown): LibraryV27Options {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Partial<LibraryV27Options>;
  return {
    ignoreTheForArtist: r.ignoreTheForArtist === true,
    ignoreAForAlbum: r.ignoreAForAlbum === true,
    fileNumericSort:
      r.fileNumericSort === 'firstNumber' || r.fileNumericSort === 'firstThreeNumbers'
        ? r.fileNumericSort
        : 'standard',
    metadataEncoding: METADATA_ENCODINGS.includes(r.metadataEncoding as MetadataEncoding)
      ? (r.metadataEncoding as MetadataEncoding)
      : 'auto',
  };
}

/** 排序鍵：依開關忽略開頭的 "The "（藝人）/ "A "、"An "（專輯）。 */
export function artistSortKey(name: string, ignoreThe: boolean): string {
  const clean = String(name ?? '').trim();
  if (ignoreThe) return clean.replace(/^the\s+/i, '');
  return clean;
}

export function albumSortKey(name: string, ignoreA: boolean): string {
  const clean = String(name ?? '').trim();
  if (ignoreA) return clean.replace(/^(a|an)\s+/i, '');
  return clean;
}

export interface DiscTrackLike {
  album: string;
  artist?: string;
  discNumber?: number;
  trackNumber?: number;
  title?: string;
  fileName?: string;
  localFileName?: string;
}

/** 多碟合併鍵：同專輯名（忽略大小寫/空白）+ 同藝人視為同一張專輯。 */
export function albumGroupKey(track: DiscTrackLike): string {
  const album = String(track.album ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
  const artist = String(track.artist ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
  return `${album}::${artist}`;
}

export interface AlbumGroup<T extends DiscTrackLike> {
  key: string;
  album: string;
  artist: string;
  discCount: number;
  tracks: T[];
}

/** 多碟分組：合併同專輯多碟，曲目依碟號→曲號→檔名數字排序。 */
export function groupAlbumsMultiDisc<T extends DiscTrackLike>(
  tracks: readonly T[],
  numericMode: FileNumericSortMode = 'standard',
): AlbumGroup<T>[] {
  const map = new Map<string, AlbumGroup<T>>();
  for (const track of tracks) {
    const key = albumGroupKey(track);
    let group = map.get(key);
    if (!group) {
      group = {
        key,
        album: String(track.album ?? ''),
        artist: String(track.artist ?? ''),
        discCount: 1,
        tracks: [],
      };
      map.set(key, group);
    }
    group.tracks.push(track);
    group.discCount = Math.max(group.discCount, track.discNumber || 1);
  }
  for (const group of map.values()) {
    group.tracks.sort((a, b) => compareDiscTrack(a, b, numericMode));
  }
  return [...map.values()];
}

export function compareDiscTrack<T extends DiscTrackLike>(
  a: T,
  b: T,
  numericMode: FileNumericSortMode = 'standard',
): number {
  const discDiff = (a.discNumber || 1) - (b.discNumber || 1);
  if (discDiff !== 0) return discDiff;
  const trackA = a.trackNumber || 0;
  const trackB = b.trackNumber || 0;
  if (trackA > 0 && trackB > 0 && trackA !== trackB) return trackA - trackB;
  if (trackA > 0 && trackB === 0) return -1;
  if (trackA === 0 && trackB > 0) return 1;
  const nameA = a.localFileName || a.fileName || a.title || '';
  const nameB = b.localFileName || b.fileName || b.title || '';
  return compareFileNameNumeric(nameA, nameB, numericMode);
}

/**
 * 檔案數字排序：
 * - standard：自然排序（數字段以數值比較）。
 * - firstNumber：只看檔名中第一個數字（無數字者排後，再以自然排序決勝）。
 * - firstThreeNumbers：依序看前三個數字。
 */
export function compareFileNameNumeric(
  a: string,
  b: string,
  mode: FileNumericSortMode = 'standard',
): number {
  if (mode !== 'standard') {
    const limit = mode === 'firstNumber' ? 1 : 3;
    const numsA = extractNumbers(a).slice(0, limit);
    const numsB = extractNumbers(b).slice(0, limit);
    for (let i = 0; i < limit; i += 1) {
      const va = numsA[i];
      const vb = numsB[i];
      if (va === undefined && vb === undefined) break;
      if (va === undefined) return 1;
      if (vb === undefined) return -1;
      if (va !== vb) return va - vb;
    }
  }
  return naturalCompare(a, b);
}

export function extractNumbers(name: string): number[] {
  const matches = String(name ?? '').match(/\d+(?:\.\d+)?/g);
  return matches ? matches.map((m) => Number(m)).filter((n) => Number.isFinite(n)) : [];
}

export function naturalCompare(a: string, b: string): number {
  const ax = String(a ?? '');
  const bx = String(b ?? '');
  const chunkRe = /(\d+(?:\.\d+)?)|(\D+)/g;
  const aChunks = ax.match(chunkRe) ?? [];
  const bChunks = bx.match(chunkRe) ?? [];
  const len = Math.max(aChunks.length, bChunks.length);
  for (let i = 0; i < len; i += 1) {
    const ca = aChunks[i];
    const cb = bChunks[i];
    if (ca === undefined) return -1;
    if (cb === undefined) return 1;
    const na = Number(ca);
    const nb = Number(cb);
    if (Number.isFinite(na) && Number.isFinite(nb) && /^\d/.test(ca) && /^\d/.test(cb)) {
      if (na !== nb) return na - nb;
      if (ca.length !== cb.length) return ca.length - cb.length;
    } else {
      const cmp = ca.localeCompare(cb, undefined, { sensitivity: 'base' });
      if (cmp !== 0) return cmp;
    }
  }
  return ax.localeCompare(bx, undefined, { sensitivity: 'base' });
}

// ---------------------------------------------------------------------------
// 5. Last.fm scrobble
// ---------------------------------------------------------------------------

export interface LastFmOptions {
  enabled: boolean;
  /** 使用者自行申請填入，不內建任何 key。 */
  apiKey: string;
  apiSecret: string;
  username: string;
  /** auth.getMobileSession 換得的 session key（不存密碼）。 */
  sessionKey: string;
  wifiOnly: boolean;
}

export const DEFAULT_LASTFM: LastFmOptions = {
  enabled: false,
  apiKey: '',
  apiSecret: '',
  username: '',
  sessionKey: '',
  wifiOnly: true,
};

export function sanitizeLastFm(raw: unknown): LastFmOptions {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Partial<LastFmOptions>;
  const clean = (v: unknown, max = 128) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
  return {
    enabled: r.enabled === true,
    apiKey: clean(r.apiKey),
    apiSecret: clean(r.apiSecret),
    username: clean(r.username, 64),
    sessionKey: clean(r.sessionKey),
    wifiOnly: r.wifiOnly !== false,
  };
}

export function lastFmReady(opts: LastFmOptions): boolean {
  return Boolean(opts.enabled && opts.apiKey && opts.apiSecret && opts.sessionKey);
}

/** Last.fm API 簽名：參數依 key 排序串接 + secret，MD5（不含 format/callback）。 */
export function lastFmSignature(params: Record<string, string>, apiSecret: string): string {
  const keys = Object.keys(params)
    .filter((k) => k !== 'format' && k !== 'callback' && k !== 'api_sig')
    .sort();
  const base = keys.map((k) => `${k}${params[k]}`).join('') + apiSecret;
  return md5Hex(base);
}

export function lastFmSignedParams(
  params: Record<string, string>,
  apiKey: string,
  apiSecret: string,
): Record<string, string> {
  const withKey = { ...params, api_key: apiKey };
  return { ...withKey, api_sig: lastFmSignature(withKey, apiSecret), format: 'json' };
}

/**
 * Scrobble 門檻（Last.fm 規範）：曲目長度須 > 30 秒，且已播放過半或滿 4 分鐘（取先到）。
 */
export function shouldScrobble(durationSec: number, playedSec: number): boolean {
  if (!Number.isFinite(durationSec) || durationSec <= 30) return false;
  const threshold = Math.min(durationSec / 2, 240);
  return playedSec >= threshold;
}

export function lastFmNowPlayingParams(input: {
  artist: string;
  track: string;
  album?: string;
  durationSec?: number;
  sessionKey: string;
}): Record<string, string> {
  const params: Record<string, string> = {
    method: 'track.updateNowPlaying',
    artist: input.artist,
    track: input.track,
    sk: input.sessionKey,
  };
  if (input.album) params.album = input.album;
  if (input.durationSec && input.durationSec > 0) {
    params.duration = String(Math.round(input.durationSec));
  }
  return params;
}

export function lastFmScrobbleParams(input: {
  artist: string;
  track: string;
  album?: string;
  durationSec?: number;
  /** 開始播放的 Unix 秒。 */
  timestampSec: number;
  sessionKey: string;
}): Record<string, string> {
  const params: Record<string, string> = {
    method: 'track.scrobble',
    artist: input.artist,
    track: input.track,
    timestamp: String(Math.floor(input.timestampSec)),
    sk: input.sessionKey,
  };
  if (input.album) params.album = input.album;
  if (input.durationSec && input.durationSec > 0) {
    params.duration = String(Math.round(input.durationSec));
  }
  return params;
}

// ---------------------------------------------------------------------------
// 6. TTS 播報
// ---------------------------------------------------------------------------

export type TtsAnnounceMode = 'off' | 'title' | 'artistTitle' | 'titleArtist';

export interface TtsOptions {
  mode: TtsAnnounceMode;
  /** 延遲播報（秒），預設 3。 */
  delaySec: number;
  /** 播報音量 0..100，預設 70。 */
  volumePercent: number;
  /** 語音名稱（空 = 系統預設）。 */
  voiceName: string;
  /** 播報時降低音樂音量（ducking）。 */
  ducking: boolean;
}

export const DEFAULT_TTS: TtsOptions = {
  mode: 'off',
  delaySec: 3,
  volumePercent: 70,
  voiceName: '',
  ducking: true,
};

export function sanitizeTts(raw: unknown): TtsOptions {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Partial<TtsOptions>;
  return {
    mode:
      r.mode === 'title' || r.mode === 'artistTitle' || r.mode === 'titleArtist'
        ? r.mode
        : 'off',
    delaySec: Math.round(clampFinite(r.delaySec, 0, 30, 3) * 10) / 10,
    volumePercent: Math.round(clampFinite(r.volumePercent, 0, 100, 70)),
    voiceName: typeof r.voiceName === 'string' ? r.voiceName.trim().slice(0, 120) : '',
    ducking: r.ducking !== false,
  };
}

export function ttsAnnouncementText(
  mode: TtsAnnounceMode,
  title: string,
  artist: string,
): string {
  const t = String(title ?? '').trim();
  const a = String(artist ?? '').trim();
  switch (mode) {
    case 'title':
      return t;
    case 'artistTitle':
      return [a, t].filter(Boolean).join('，');
    case 'titleArtist':
      return [t, a].filter(Boolean).join('，');
    default:
      return '';
  }
}

// ---------------------------------------------------------------------------
// 7. 自訂電台（URL 清單 / ICY / XML 匯入匯出）
// ---------------------------------------------------------------------------

export interface RadioStation {
  id: string;
  name: string;
  url: string;
}

export function sanitizeRadioStations(raw: unknown): RadioStation[] {
  if (!Array.isArray(raw)) return [];
  const out: RadioStation[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    const r = (item && typeof item === 'object' ? item : {}) as Partial<RadioStation>;
    const url = typeof r.url === 'string' ? r.url.trim().slice(0, 2048) : '';
    if (!/^https?:\/\//i.test(url) || seen.has(url)) continue;
    seen.add(url);
    out.push({
      id: typeof r.id === 'string' && r.id.trim() ? r.id.trim().slice(0, 64) : `radio-${out.length + 1}`,
      name: typeof r.name === 'string' && r.name.trim() ? r.name.trim().slice(0, 120) : url,
      url,
    });
    if (out.length >= 500) break;
  }
  return out;
}

/** ICY metadata 解析：StreamTitle='...';StreamUrl='...'; */
export function parseIcyMetadata(raw: string): { title: string; url: string } {
  const text = String(raw ?? '').replace(/\0+$/g, '');
  const titleMatch = text.match(/StreamTitle='([^']*)'/i);
  const urlMatch = text.match(/StreamUrl='([^']*)'/i);
  return { title: titleMatch?.[1]?.trim() ?? '', url: urlMatch?.[1]?.trim() ?? '' };
}

export function radioStationsToXml(stations: readonly RadioStation[]): string {
  const items = stations
    .map(
      (s) =>
        `  <station name="${escapeXmlText(s.name)}" url="${escapeXmlText(s.url)}" />`,
    )
    .join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>\n<stations version="1">\n${items}\n</stations>\n`;
}

export function parseRadioStationsXml(xml: string): RadioStation[] {
  const stations: RadioStation[] = [];
  const re = /<station\b([^>]*)\/?>/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(String(xml ?? ''))) !== null) {
    const attrs = m[1];
    const name = attrs.match(/\bname\s*=\s*"([^"]*)"/i)?.[1] ?? '';
    const url = attrs.match(/\burl\s*=\s*"([^"]*)"/i)?.[1] ?? '';
    if (url) {
      stations.push({
        id: `radio-${stations.length + 1}`,
        name: unescapeXmlText(name),
        url: unescapeXmlText(url),
      });
    }
  }
  // 也接受 <station><name>..</name><url>..</url></station> 形式。
  if (stations.length === 0) {
    const blockRe = /<station\b[^>]*>([\s\S]*?)<\/station>/gi;
    while ((m = blockRe.exec(String(xml ?? ''))) !== null) {
      const name = m[1].match(/<name>([\s\S]*?)<\/name>/i)?.[1] ?? '';
      const url = m[1].match(/<url>([\s\S]*?)<\/url>/i)?.[1] ?? '';
      if (url.trim()) {
        stations.push({
          id: `radio-${stations.length + 1}`,
          name: unescapeXmlText(name.trim()),
          url: unescapeXmlText(url.trim()),
        });
      }
    }
  }
  return sanitizeRadioStations(stations);
}

// ---------------------------------------------------------------------------
// 8. WebDAV 曲庫瀏覽（PROPFIND 解析 / Digest 認證）
// ---------------------------------------------------------------------------

export interface WebDavEntry {
  href: string;
  name: string;
  isDirectory: boolean;
  sizeBytes: number;
  contentType: string;
}

const AUDIO_EXTENSIONS = new Set([
  'mp3', 'flac', 'm4a', 'aac', 'ogg', 'oga', 'opus', 'wav', 'aif', 'aiff',
  'ape', 'wv', 'dsf', 'dff', 'wma', 'mp4', 'm4b', 'alac', 'caf',
]);

export function isAudioFileName(name: string): boolean {
  const ext = String(name ?? '').split('.').pop()?.toLowerCase() ?? '';
  return AUDIO_EXTENSIONS.has(ext);
}

export function webDavPropfindBody(): string {
  return (
    '<?xml version="1.0" encoding="utf-8"?>' +
    '<propfind xmlns="DAV:"><prop><displayname/><resourcetype/>' +
    '<getcontentlength/><getcontenttype/></prop></propfind>'
  );
}

/** 解析 PROPFIND multistatus 回應（命名空間前綴不敏感）。 */
export function parseWebDavPropfind(xml: string, requestUrl: string): WebDavEntry[] {
  const entries: WebDavEntry[] = [];
  const responseRe = /<(?:\w+:)?response\b[^>]*>([\s\S]*?)<\/(?:\w+:)?response>/gi;
  let m: RegExpExecArray | null;
  const tag = (block: string, name: string): string => {
    const mm = block.match(
      new RegExp(`<(?:\\w+:)?${name}\\b[^>]*>([\\s\\S]*?)</(?:\\w+:)?${name}>`, 'i'),
    );
    return mm ? unescapeXmlText(mm[1].trim()) : '';
  };
  while ((m = responseRe.exec(String(xml ?? ''))) !== null) {
    const block = m[1];
    const hrefRaw = tag(block, 'href');
    if (!hrefRaw) continue;
    let href = hrefRaw;
    try {
      href = new URL(hrefRaw, requestUrl).toString();
    } catch {
      // 保持原值
    }
    const isDirectory = /<(?:\w+:)?collection\b/i.test(block) || href.endsWith('/');
    let name = tag(block, 'displayname');
    if (!name) {
      const path = href.replace(/\/+$/, '');
      name = decodeURIComponent(path.split('/').pop() ?? path);
    } else {
      try {
        name = decodeURIComponent(name);
      } catch {
        // 保持原值
      }
    }
    entries.push({
      href,
      name,
      isDirectory,
      sizeBytes: Number(tag(block, 'getcontentlength')) || 0,
      contentType: tag(block, 'getcontenttype'),
    });
  }
  // 第一筆通常是請求的資料夾本身，剔除。
  const normalizedRequest = requestUrl.endsWith('/') ? requestUrl : `${requestUrl}/`;
  return entries.filter((e) => {
    const h = e.href.endsWith('/') ? e.href : `${e.href}/`;
    return h !== normalizedRequest;
  });
}

export interface DigestChallenge {
  realm: string;
  nonce: string;
  qop?: string;
  opaque?: string;
  algorithm?: string;
}

export function parseDigestChallenge(header: string): DigestChallenge | null {
  const text = String(header ?? '');
  if (!/^\s*Digest\b/i.test(text)) return null;
  const field = (name: string): string | undefined => {
    const quoted = text.match(new RegExp(`${name}\\s*=\\s*"([^"]*)"`, 'i'));
    if (quoted) return quoted[1];
    const bare = text.match(new RegExp(`${name}\\s*=\\s*([^,\\s]+)`, 'i'));
    return bare?.[1];
  };
  const realm = field('realm');
  const nonce = field('nonce');
  if (realm === undefined || !nonce) return null;
  return {
    realm,
    nonce,
    qop: field('qop'),
    opaque: field('opaque'),
    algorithm: field('algorithm'),
  };
}

/** HTTP Digest 認證 Authorization 標頭（RFC 7616，MD5 / MD5-sess，qop=auth）。 */
export function digestAuthorizationHeader(input: {
  username: string;
  password: string;
  method: string;
  uri: string;
  challenge: DigestChallenge;
  cnonce?: string;
  nonceCount?: number;
}): string {
  const { challenge } = input;
  const cnonce = input.cnonce ?? md5Hex(`${Date.now()}-${Math.random()}`).slice(0, 16);
  const nc = (input.nonceCount ?? 1).toString(16).padStart(8, '0');
  let ha1 = md5Hex(`${input.username}:${challenge.realm}:${input.password}`);
  if ((challenge.algorithm ?? '').toLowerCase() === 'md5-sess') {
    ha1 = md5Hex(`${ha1}:${challenge.nonce}:${cnonce}`);
  }
  const ha2 = md5Hex(`${input.method.toUpperCase()}:${input.uri}`);
  const useQop = challenge.qop?.split(',').map((s) => s.trim()).includes('auth');
  const response = useQop
    ? md5Hex(`${ha1}:${challenge.nonce}:${nc}:${cnonce}:auth:${ha2}`)
    : md5Hex(`${ha1}:${challenge.nonce}:${ha2}`);
  const parts = [
    `username="${input.username}"`,
    `realm="${challenge.realm}"`,
    `nonce="${challenge.nonce}"`,
    `uri="${input.uri}"`,
    `response="${response}"`,
  ];
  if (challenge.algorithm) parts.push(`algorithm=${challenge.algorithm}`);
  if (challenge.opaque) parts.push(`opaque="${challenge.opaque}"`);
  if (useQop) parts.push('qop=auth', `nc=${nc}`, `cnonce="${cnonce}"`);
  return `Digest ${parts.join(', ')}`;
}

export function basicAuthorizationHeader(username: string, password: string): string {
  const raw = `${username}:${password}`;
  const bytes = new TextEncoder().encode(raw);
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return `Basic ${btoa(bin)}`;
}

// ---------------------------------------------------------------------------
// 9. UPnP ContentDirectory（Browse/Search SOAP + DIDL-Lite 解析）
// ---------------------------------------------------------------------------

export const UPNP_CONTENT_DIRECTORY_TYPE = 'urn:schemas-upnp-org:service:ContentDirectory:1';
export const UPNP_MEDIA_SERVER_TYPE = 'urn:schemas-upnp-org:device:MediaServer:1';

export function upnpBrowseSoap(objectId: string, startingIndex = 0, requestedCount = 200): string {
  return (
    '<?xml version="1.0" encoding="utf-8"?>' +
    '<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" ' +
    's:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/">' +
    '<s:Body><u:Browse xmlns:u="urn:schemas-upnp-org:service:ContentDirectory:1">' +
    `<ObjectID>${escapeXmlText(objectId || '0')}</ObjectID>` +
    '<BrowseFlag>BrowseDirectChildren</BrowseFlag>' +
    '<Filter>*</Filter>' +
    `<StartingIndex>${Math.max(0, Math.floor(startingIndex))}</StartingIndex>` +
    `<RequestedCount>${Math.max(0, Math.floor(requestedCount))}</RequestedCount>` +
    '<SortCriteria></SortCriteria>' +
    '</u:Browse></s:Body></s:Envelope>'
  );
}

export function upnpSearchSoap(
  containerId: string,
  criteria: string,
  startingIndex = 0,
  requestedCount = 200,
): string {
  return (
    '<?xml version="1.0" encoding="utf-8"?>' +
    '<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" ' +
    's:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/">' +
    '<s:Body><u:Search xmlns:u="urn:schemas-upnp-org:service:ContentDirectory:1">' +
    `<ContainerID>${escapeXmlText(containerId || '0')}</ContainerID>` +
    `<SearchCriteria>${escapeXmlText(criteria)}</SearchCriteria>` +
    '<Filter>*</Filter>' +
    `<StartingIndex>${Math.max(0, Math.floor(startingIndex))}</StartingIndex>` +
    `<RequestedCount>${Math.max(0, Math.floor(requestedCount))}</RequestedCount>` +
    '<SortCriteria></SortCriteria>' +
    '</u:Search></s:Body></s:Envelope>'
  );
}

/** 標題搜尋條件（UPnP SearchCriteria 語法）。 */
export function upnpTitleSearchCriteria(keyword: string): string {
  const clean = String(keyword ?? '').replace(/"/g, '').trim();
  if (!clean) return '*';
  return `dc:title contains "${clean}" and upnp:class derivedfrom "object.item.audioItem"`;
}

export interface UpnpEntry {
  id: string;
  parentId: string;
  title: string;
  isContainer: boolean;
  childCount: number;
  artist: string;
  album: string;
  durationSec: number;
  resourceUrl: string;
  protocolInfo: string;
}

/** 解析 DIDL-Lite（Browse/Search 回應的 Result 欄位內容或整份 SOAP）。 */
export function parseDidlLite(xml: string): UpnpEntry[] {
  let text = String(xml ?? '');
  // SOAP 回應中 Result 是跳脫過的 DIDL；先取出並還原。
  const resultMatch = text.match(/<Result>([\s\S]*?)<\/Result>/i);
  if (resultMatch) text = unescapeXmlText(resultMatch[1]);
  const entries: UpnpEntry[] = [];
  const blockRe = /<(container|item)\b([^>]*)>([\s\S]*?)<\/\1>/gi;
  let m: RegExpExecArray | null;
  const attr = (attrs: string, name: string): string =>
    attrs.match(new RegExp(`\\b${name}\\s*=\\s*"([^"]*)"`, 'i'))?.[1] ?? '';
  const tag = (block: string, name: string): string => {
    const mm = block.match(
      new RegExp(`<(?:\\w+:)?${name}\\b[^>]*>([\\s\\S]*?)</(?:\\w+:)?${name}>`, 'i'),
    );
    return mm ? unescapeXmlText(mm[1].trim()) : '';
  };
  while ((m = blockRe.exec(text)) !== null) {
    const kind = m[1].toLowerCase();
    const attrs = m[2];
    const block = m[3];
    const resMatch = block.match(/<res\b([^>]*)>([\s\S]*?)<\/res>/i);
    const resAttrs = resMatch?.[1] ?? '';
    const durationRaw = attr(resAttrs, 'duration');
    entries.push({
      id: unescapeXmlText(attr(attrs, 'id')),
      parentId: unescapeXmlText(attr(attrs, 'parentID')),
      title: tag(block, 'title'),
      isContainer: kind === 'container',
      childCount: Number(attr(attrs, 'childCount')) || 0,
      artist: tag(block, 'artist') || tag(block, 'creator'),
      album: tag(block, 'album'),
      durationSec: parseUpnpDuration(durationRaw),
      resourceUrl: resMatch ? unescapeXmlText(resMatch[2].trim()) : '',
      protocolInfo: attr(resAttrs, 'protocolInfo'),
    });
  }
  return entries;
}

export function parseUpnpDuration(raw: string): number {
  const m = String(raw ?? '').trim().match(/^(\d+):(\d{1,2}):(\d{1,2})(?:\.(\d+))?$/);
  if (!m) return 0;
  return Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) + Number(`0.${m[4] ?? 0}`);
}

// ---------------------------------------------------------------------------
// 10. 設定匯出/匯入 + 串流速率
// ---------------------------------------------------------------------------

export const SETTINGS_EXPORT_VERSION = 1;

export interface SettingsExportEnvelope<T = unknown> {
  app: 'miyin';
  kind: 'settings';
  version: number;
  exportedAt: string;
  settings: T;
}

export function buildSettingsExport<T>(settings: T, now = new Date()): SettingsExportEnvelope<T> {
  return {
    app: 'miyin',
    kind: 'settings',
    version: SETTINGS_EXPORT_VERSION,
    exportedAt: now.toISOString(),
    settings,
  };
}

export function parseSettingsExport<T = Record<string, unknown>>(
  raw: string,
): { ok: true; settings: T; version: number } | { ok: false; error: string } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(String(raw ?? ''));
  } catch {
    return { ok: false, error: 'invalid_json' };
  }
  if (!parsed || typeof parsed !== 'object') return { ok: false, error: 'invalid_shape' };
  const env = parsed as Partial<SettingsExportEnvelope<T>>;
  // 容許直接匯入舊版裸設定物件（無信封）。
  if (env.kind !== 'settings' || env.settings === undefined) {
    return { ok: true, settings: parsed as T, version: 0 };
  }
  if (typeof env.version !== 'number' || env.version > SETTINGS_EXPORT_VERSION) {
    return { ok: false, error: 'unsupported_version' };
  }
  if (!env.settings || typeof env.settings !== 'object') {
    return { ok: false, error: 'invalid_shape' };
  }
  return { ok: true, settings: env.settings, version: env.version };
}

/** 串流下載速率（Mbps）：bytes 差 / 秒差。 */
export function streamRateMbps(bytesDelta: number, secondsDelta: number): number {
  if (!(bytesDelta >= 0) || !(secondsDelta > 0)) return 0;
  return Math.round(((bytesDelta * 8) / secondsDelta / 1_000_000) * 100) / 100;
}

// ---------------------------------------------------------------------------
// 11. MQA 檔案偵測（只偵測提示，不解碼）
// ---------------------------------------------------------------------------

export interface MqaDetection {
  isMqa: boolean;
  /** 判定依據（encoder metadata 原文片段）。 */
  evidence: string;
}

/**
 * MQA 偵測：encoder metadata 含 MQA 標記（如 "MQAENCODER"、
 * "MQA Encoder"、"MQAEncode"）即判定。僅提示與 bit-perfect 直通，
 * 本程式不做 MQA 解碼/展開。
 */
export function detectMqaFromEncoder(encoder: unknown): MqaDetection {
  const text = typeof encoder === 'string' ? encoder.trim() : '';
  if (!text) return { isMqa: false, evidence: '' };
  if (/\bmqa\b|mqaencoder|mqa\s*encode/i.test(text)) {
    return { isMqa: true, evidence: text.slice(0, 120) };
  }
  return { isMqa: false, evidence: '' };
}

// ---------------------------------------------------------------------------
// 12. 網路播放設定
// ---------------------------------------------------------------------------

export const NETWORK_CHUNK_KB_OPTIONS = [32, 64, 256] as const;

export interface NetworkPlaybackOptions {
  /** 網路緩衝秒數（5–120）。 */
  bufferSec: number;
  /** 下載 chunk 大小（KB）。 */
  chunkKb: number;
  /** Quick start：緩衝達低水位即開始播放。 */
  quickStart: boolean;
}

export const DEFAULT_NETWORK_PLAYBACK: NetworkPlaybackOptions = {
  bufferSec: 30,
  chunkKb: 64,
  quickStart: true,
};

export function sanitizeNetworkPlayback(raw: unknown): NetworkPlaybackOptions {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Partial<NetworkPlaybackOptions>;
  return {
    bufferSec: Math.round(clampFinite(r.bufferSec, 5, 120, 30)),
    chunkKb: pickFrom(r.chunkKb, NETWORK_CHUNK_KB_OPTIONS, 64),
    quickStart: r.quickStart !== false,
  };
}

/** 由網路設定推導 Media3 LoadControl 參數（毫秒）。 */
export function loadControlParams(opts: NetworkPlaybackOptions): {
  minBufferMs: number;
  maxBufferMs: number;
  bufferForPlaybackMs: number;
  bufferForPlaybackAfterRebufferMs: number;
} {
  const maxBufferMs = Math.round(opts.bufferSec * 1000);
  return {
    minBufferMs: Math.max(5000, Math.round(maxBufferMs * 0.66)),
    maxBufferMs,
    bufferForPlaybackMs: opts.quickStart ? 800 : 2500,
    bufferForPlaybackAfterRebufferMs: opts.quickStart ? 1500 : 4000,
  };
}

// ---------------------------------------------------------------------------
// v2.7 設定總包
// ---------------------------------------------------------------------------

export interface V27Settings {
  usb: UsbV27Options;
  dsp: DspV27Options;
  replayGain: ReplayGainOptions;
  library: LibraryV27Options;
  lastFm: LastFmOptions;
  tts: TtsOptions;
  radioStations: RadioStation[];
  network: NetworkPlaybackOptions;
}

export const DEFAULT_V27_SETTINGS: V27Settings = {
  usb: { ...DEFAULT_USB_V27 },
  dsp: { ...DEFAULT_DSP_V27 },
  replayGain: { ...DEFAULT_REPLAYGAIN },
  library: { ...DEFAULT_LIBRARY_V27 },
  lastFm: { ...DEFAULT_LASTFM },
  tts: { ...DEFAULT_TTS },
  radioStations: [],
  network: { ...DEFAULT_NETWORK_PLAYBACK },
};

export function sanitizeV27Settings(raw: unknown): V27Settings {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Partial<V27Settings>;
  return {
    usb: sanitizeUsbV27(r.usb),
    dsp: sanitizeDspV27(r.dsp),
    replayGain: sanitizeReplayGain(r.replayGain),
    library: sanitizeLibraryV27(r.library),
    lastFm: sanitizeLastFm(r.lastFm),
    tts: sanitizeTts(r.tts),
    radioStations: sanitizeRadioStations(r.radioStations),
    network: sanitizeNetworkPlayback(r.network),
  };
}
