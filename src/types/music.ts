export type AudioQuality = '128' | '320' | 'flac' | 'high';

/** iTunes 商店地區（v2.8.1 搜尋 / 補齊資料用，預設 TW）。 */
export type ItunesCountry = 'TW' | 'HK' | 'US' | 'JP';

export type PlayMode = 'sequence' | 'shuffle' | 'repeat-one' | 'fm';

export type SleepTimerMode = 'off' | '15' | '30' | '60' | 'track';

export type PlaylistSortMode = 'default' | 'newest' | 'oldest' | 'title' | 'artist';

export interface SongArtistRef {
  id: string;
  name: string;
}

export interface Song {
  id: string;
  hash: string;
  hash320?: string;
  hashFlac?: string;
  hashHigh?: string;
  mixSongId?: number;
  fileId?: number;
  addedAt?: number;
  albumId?: string;
  /** Disc / volume number within an album, when the source provides it. */
  discNumber?: number;
  /** Track number within its disc, when the source provides it. */
  trackNumber?: number;
  title: string;
  artist: string;
  artists?: SongArtistRef[];
  album: string;
  duration: number; // seconds
  /** Large-tier cover (original resolution locally; player/album pages). */
  coverUrl: string;
  /** 480px list-thumb tier when the local scanner produced one. */
  coverThumbUrl?: string;
  isVip?: boolean;
  isGray?: boolean;
  privilege?: number;
  /** Runtime tag when resolved via unblock */
  sourceTag?: string;
  /** Originating music-source plugin ID (enables origin-first direct stream resolution) */
  sourcePluginId?: string;
  /** Explicit URL override when unblocked */
  resolvedUrl?: string;
  resolvedQuality?: AudioQuality;
  resolvedHeaders?: Record<string, string>;
  /** Desktop local filesystem path for wireless LAN transfer */
  localFilePath?: string;
  /** Actual file spec when known (local scan/probe metadata, not decoder output). */
  codec?: string;
  bitDepth?: number;
  sampleRate?: number;
  bitrateKbps?: number;
  /**
   * Local motion cover: playable URI (content:// or file path) of a video
   * found next to the album files by the Android scanner. Local only —
   * never a remote URL (local playback stays zero-network).
   */
  motionCover?: string;
  /** iTunes purchase-atom evidence in the file (codec layer detection). */
  isItunesPurchase?: boolean;
  /** Apple Digital Master file-atom evidence; never inferred from purchase alone. */
  isAppleDigitalMaster?: boolean;
  /** Dolby Atmos (ec-3/JOC) evidence from the codec layer. */
  isDolbyAtmos?: boolean;
  /** Detected surround spec label, e.g. "E-AC-3 · 5.1". */
  dolbyAtmosSpec?: string;
  localFileName?: string;
  /**
   * CUE sheet virtual track window inside one local audio file (v2.6).
   * cueStartMs/cueEndMs bound playback within the shared file; absent on
   * ordinary tracks. cueEndMs absent/<=0 means "to end of file".
   */
  cueStartMs?: number;
  cueEndMs?: number;
  /** 1-based track number inside the .cue sheet, when scanner-provided. */
  cueTrackNumber?: number;
  /** ReplayGain 標籤（v2.7，檔案內標籤值，單位 dB / peak 線性）。 */
  replayGainTrackDb?: number;
  replayGainAlbumDb?: number;
  replayGainTrackPeak?: number;
  replayGainAlbumPeak?: number;
  /** Encoder metadata 原文（MQA 偵測依據，v2.7）。 */
  encoder?: string;
  isMqa?: boolean;
  /** True when track originates from KuGou Personal Cloud Disk (prioritizes /user/cloud/url) */
  isCloudTrack?: boolean;
  cloudKvId?: string;
  cloudFileId?: string;
  cloudHash?: string;
  /**
   * iTunes 補齊資料（v2.8.1，使用者主動補齊才寫入，持久化於
   * itunesMeta 曲庫覆寫紀錄）：歌手英文名、發行日期（YYYY-MM-DD）、
   * 曲風與 iTunes 識別碼。顯示歌手名請用
   * formatArtistDisplayName(artist, artistEnglishName)。
   */
  artistEnglishName?: string;
  releaseDate?: string;
  genre?: string;
  itunesTrackId?: number;
  itunesCollectionId?: number;
  itunesArtistId?: number;
  /**
   * 插播佇列標記（v1.0.1）：僅存在於播放佇列條目（隨佇列持久化），
   * 表示此曲是獨立動態佇列的插播、非原播放清單成員。
   * 離開佇列語境（最近播放／換新清單）時由 queueRules.stripQueueInsert 移除。
   */
  queueInsert?: boolean;
}

export interface PlaylistSummary {
  id: string;
  listId?: string;
  globalCollectionId: string;
  name: string;
  coverUrl: string;
  trackCount: number;
  creator?: string;
  description?: string;
  isFavorite?: boolean;
  /** True when created/owned by the active account (editable, accepts track additions/removals). */
  isOwner?: boolean;
  isPrivate?: boolean;
  totalVer?: number;
  createUserId?: string;
  createListId?: string;
}

export interface PlaylistActionContext {
  listId: string;
  globalCollectionId: string;
  name: string;
  isOwner: boolean;
  isFavorite: boolean;
  onTrackRemoved?: (song: Song) => void;
  onTracksRemoved?: (songs: Song[]) => void;
}

export interface LyricWord {
  startMs: number;
  durationMs: number;
  text: string;
}

export interface LyricLine {
  startMs: number;
  endMs: number;
  text: string;
  translation?: string;
  romanization?: string;
  words?: LyricWord[];
  /** TTML ttm:agent id (duet attribution), when the source provides it. */
  agent?: string;
  /** 'right' for the non-primary singer in a duet (Apple Music style). */
  duetSide?: 'left' | 'right';
}

export interface ParsedLyrics {
  lines: LyricLine[];
  hasWordTiming: boolean;
  hasTranslation: boolean;
  hasRomanization?: boolean;
  source:
    | 'kugou-krc'
    | 'kugou-lrc'
    | 'netease'
    | 'lrclib'
    | 'local-ttml'
    | 'local-lrc'
    | 'embedded'
    | 'none';
}

export interface VipTierStatus {
  active: boolean;
  endTime?: string;
}

export interface AccountProfile {
  userid: string;
  token: string;
  t1?: string;
  vipToken?: string;
  nickname: string;
  avatar: string;
  vipType?: number;
  isVip?: boolean;
  vipEndTime?: string;
  tvipEndTime?: string;
  pGrade?: number;
  friends?: number;
  follows?: number;
  fans?: number;
  visitors?: number;
  gender?: number; // 1 male, 0/2 female
  province?: string;
  city?: string;
  registerTime?: number; // unix sec
  listenDurationMin?: number; // KuGou cumulative minutes
  vipTiers?: {
    svip: VipTierStatus;
    luxuryVip: VipTierStatus;
    conceptVip: VipTierStatus;
    listenVip: VipTierStatus;
  };
  addedAt: number;
  lastUsedAt: number;
}

export type VipStepStatus = 'idle' | 'running' | 'success' | 'already' | 'failed' | 'skipped';

export interface VipStepState {
  baseVip: VipStepStatus;
  upgrade: VipStepStatus;
  conceptAd: VipStepStatus;
  conceptListen: VipStepStatus;
}

export interface VipStepDetails {
  baseVip: string;
  upgrade: string;
  conceptAd: string;
  conceptListen: string;
}

export interface VipLedgerEntry {
  id: string;
  userId: string;
  claimDate: string; // YYYY-MM-DD
  claimedAt: number;
  expiryText: string;
  upgradeSuccess: boolean;
  conceptSuccess: boolean;
  status: 'success' | 'failed';
  message: string;
}

export interface UnblockCandidate {
  id: string;
  channel: 'kugou-alt' | 'external';
  channelLabel: string;
  provider?: 'kuwo-direct' | 'gdstudio-joox' | 'bilibili-dash' | 'gdstudio' | 'custom';
  sourcePlatform?: string;
  externalId?: string;
  lyricId?: string;
  hash?: string;
  fallbackHashes?: string[];
  title: string;
  artist: string;
  album: string;
  duration: number;
  quality: AudioQuality;
  score: number;
  url?: string;
  headers?: Record<string, string>;
}

export interface PinnedSource {
  trackKey: string;
  channel: 'kugou-alt' | 'external';
  provider?: 'kuwo-direct' | 'gdstudio-joox' | 'bilibili-dash' | 'gdstudio' | 'custom';
  sourcePlatform?: string;
  externalId?: string;
  hash?: string;
  fallbackHashes?: string[];
  title: string;
  artist: string;
  quality: AudioQuality;
  url?: string;
  headers?: Record<string, string>;
  urlCachedAt: number;
}

export interface CoverPalette {
  accentLight: string;
  accentDark: string;
  fluidColors: [string, string, string, string];
  /** Dominant cover colour at natural lightness (detail-page backdrop). */
  dominant?: string;
}

export interface HotSearchItem {
  keyword: string;
  reason?: string;
  tag?: string;
  rank: number;
}

export interface HotSearchTab {
  title: string;
  items: HotSearchItem[];
}

export interface SongComment {
  id: string;
  tid: string;
  pid?: string;
  specialId?: string;
  userId?: string;
  userName: string;
  userAvatar: string;
  isVip: boolean;
  content: string;
  addTime: string;
  location?: string;
  likeCount: number;
  liked?: boolean;
  replyCount: number;
  replyToUser?: string;
}

export interface CommentClassifyTag {
  id: string;
  name: string;
  count?: number;
}

export interface CommentHotwordTag {
  word: string;
  count?: number;
}

export interface SongCommentsPage {
  comments: SongComment[];
  total: number;
  hasMore: boolean;
  specialId?: string;
  classifies: CommentClassifyTag[];
  hotwords: CommentHotwordTag[];
}

export interface ArtistSummary {
  id: string;
  name: string;
  /** iTunes 英文名（v2.8.1）；顯示用 formatArtistDisplayName(name, englishName)。 */
  englishName?: string;
  avatar: string;
  songCount: number;
  albumCount: number;
  fansCount: number;
  isFollow?: boolean;
}

export interface ArtistBioSection {
  title: string;
  content: string;
}

export interface ArtistDetail extends ArtistSummary {
  mvCount: number;
  birthday?: string;
  intro: string;
  longIntro: string;
  bioSections?: ArtistBioSection[];
}

export interface SongQualitySpec {
  quality: string;
  label: string;
  bitrate: number;
  sizeText: string;
  extname: string;
  needVip: boolean;
  obtainable: boolean;
}

export interface SongEnrichedMeta {
  albumId?: string;
  albumName?: string;
  durationSec?: number;
  coverUrl?: string;
  qualities: SongQualitySpec[];
}

export interface AlbumSummary {
  id: string;
  name: string;
  artist: string;
  artistId?: string;
  /** iTunes 英文名（v2.8.1）；顯示用 formatArtistDisplayName(artist, artistEnglishName)。 */
  artistEnglishName?: string;
  coverUrl: string;
  publishDate?: string;
  /** 發行日期 YYYY-MM-DD（v2.8.1 iTunes 補齊；顯示到年月日）。 */
  releaseDate?: string;
  genre?: string;
  songCount?: number;
  language?: string;
  intro?: string;
}

export interface AlbumDetail extends AlbumSummary {
  songs: Song[];
}

export interface SongClimaxRange {
  startMs: number;
  endMs: number;
}

export interface CloudSongItem extends Song {
  kvId?: string;
  fileSizeBytes?: number;
  uploadTime?: string;
}

export interface MvStreamOption {
  label: string;
  url: string;
  bitrate?: number;
}

export interface MvVideoInfo {
  mvId?: string;
  hash: string;
  title: string;
  artist?: string;
  coverUrl?: string;
  duration?: number;
  streamUrls: MvStreamOption[];
}

export interface PlaylistImportTaskResult {
  ok: boolean;
  taskId?: string;
  listId?: string;
  status?: number;
  message: string;
}
