import type { AudioQuality, ParsedLyrics, PinnedSource, Song, UnblockCandidate } from '@/types/music';
import type { NativeHttpRequestOptions, NativeHttpResponse } from '@/native/echoHttp';
import type { WebAuthLoginOptions, WebAuthLoginResult } from '@/native/echoWebAuth';
import type { TrackVariantStatus } from '@/native/echoPlayer';
import type {
  AudioDownloadProgressEvent,
  DownloadAudioFileOptions,
  DownloadAudioFileResult,
  HapticStyle,
  LocalAudioFolderInfo,
  LocalAudioScanResult,
  LocalAudioTrackInfo,
} from '@/native/echoSystem';

export type PluginLocalAudioTrack = LocalAudioTrackInfo;
export type PluginLocalAudioFolder = LocalAudioFolderInfo;
export type PluginLocalAudioScanResult = LocalAudioScanResult;

export const MELUNE_EXT_PROTOCOL = 'melune-ext/v1' as const;
export const MELUNE_REGISTRY_PROTOCOL = 'melune-registry/v1' as const;
export const LEGACY_PLUGIN_REGISTRY_ID = 'xhd2005-melune-plugins' as const;
export const LEGACY_PLUGIN_REGISTRY_REPO = 'xhd2005/melune-plugins' as const;
export const DEFAULT_PLUGIN_REGISTRY_ID = 'haydenxue-melune-plugins' as const;
export const DEFAULT_PLUGIN_REGISTRY_REPO = 'zorely/miyin' as const;
/** 擴充商店伺服器放在使用者自己的 GitHub（plugins 分支），套件清單與原本全部一致。 */
export const DEFAULT_PLUGIN_REGISTRY_URL =
  'https://raw.githubusercontent.com/zorely/miyin/plugins/melune-registry.json' as const;
/** 原本上游來源，存檔遷移時辨識用。 */
export const ORIGINAL_PLUGIN_REGISTRY_URL =
  'https://raw.githubusercontent.com/HaydenXue/melune-plugins/main/melune-registry.json' as const;
/** 1.0.0 清除上游資訊時誤改的預設地址：該 repo 沒有 registry 檔，商店同步必失敗，須遷移回原本來源。 */
export const BROKEN_DEFAULT_PLUGIN_REGISTRY_URL =
  'https://raw.githubusercontent.com/zorely/melune-zh-tw/main/melune-registry.json' as const;
export const BROKEN_DEFAULT_PLUGIN_REGISTRY_ID = 'zorely-miyin-plugins' as const;

export type PluginLogLevel = 'info' | 'warn' | 'error';

export interface PluginLogEntry {
  ts: number;
  level: PluginLogLevel;
  message: string;
}

export interface PluginRuntimeDiagnostics {
  loaded: boolean;
  loadDurationMs: number;
  hasPanel: boolean;
  hasAudioResolver: boolean;
  hasLyricFilter: boolean;
  hasLandscapeStage: boolean;
  hasLyricStyle: boolean;
  hasMediaDownloader: boolean;
  hasDeviceConnect: boolean;
  hasVocalRemover: boolean;
  hasLaunchHook: boolean;
  lastError: string;
  logs: PluginLogEntry[];
}

export type MelunePermission =
  | 'storage'
  | 'network'
  | 'kugou.api'
  | 'kugou.auth'
  | 'kugou.playlist'
  | 'audio.resolver'
  | 'audio.dsp'
  | 'lyric.filter'
  | 'lyric.style'
  | 'landscape.stage'
  | 'ui.panel'
  | 'lifecycle.launch'
  | 'player.control'
  | 'media.local'
  | 'media.download'
  | 'device.connect';

export const ALL_MELUNE_PERMISSIONS: readonly MelunePermission[] = [
  'storage',
  'network',
  'kugou.api',
  'kugou.auth',
  'kugou.playlist',
  'audio.resolver',
  'audio.dsp',
  'lyric.filter',
  'lyric.style',
  'landscape.stage',
  'ui.panel',
  'lifecycle.launch',
  'player.control',
  'media.local',
  'media.download',
  'device.connect',
] as const;

export type MelunePluginCategory = 'audio' | 'lyrics' | 'account' | 'utility';
export type MelunePluginPresentation = 'page' | 'sheet';
export type MelunePluginEntrySurface = 'library' | 'home' | 'none';
export type MelunePluginPlatform = 'android' | 'desktop';

export interface MelunePluginManifest {
  protocol: typeof MELUNE_EXT_PROTOCOL;
  id: string;
  name: string;
  version: string;
  author: string;
  license?: string;
  description: string;
  tagline?: string;
  featured?: boolean;
  icon?: string;
  category?: MelunePluginCategory;
  presentation?: MelunePluginPresentation;
  entrySurface?: MelunePluginEntrySurface;
  platforms?: MelunePluginPlatform[];
  entry?: string;
  downloadUrl?: string;
  sha256: string;
  minAppVersion?: string;
  homepage?: string;
  permissions: MelunePermission[];
  hostPermissions?: MelunePermission[];
}

export interface MeluneRegistryIndex {
  protocol: typeof MELUNE_REGISTRY_PROTOCOL;
  id: string;
  name: string;
  maintainer?: string;
  description?: string;
  homepage?: string;
  updatedAt?: string;
  plugins: MelunePluginManifest[];
}

export interface SavedPluginRegistry {
  id: string;
  name: string;
  url: string;
  homepage?: string;
  maintainer?: string;
  description?: string;
  updatedAt?: string;
  addedAt: number;
  lastSyncedAt?: number;
  plugins: MelunePluginManifest[];
}

export interface InstalledMelunePlugin {
  manifest: MelunePluginManifest;
  code: string;
  sourceUrl: string;
  registryUrl?: string;
  enabled: boolean;
  installedAt: number;
  updatedAt: number;
  grantedPermissions: MelunePermission[];
}

export interface PluginAccountSummary {
  userid: string;
  nickname: string;
  avatar?: string;
  isVip: boolean;
  tvipEndTime?: string;
  vipEndTime?: string;
}

export interface PluginResolvedAudio {
  url: string;
  quality: AudioQuality;
  sourceTag: string;
  headers?: Record<string, string>;
}

export interface MeluneAudioResolverProvider {
  id?: string;
  label?: string;
  searchCandidates: (song: Song, quality: AudioQuality) => Promise<UnblockCandidate[]>;
  resolveCandidate: (
    candidate: UnblockCandidate,
    quality: AudioQuality,
    expectedDurationSec?: number,
  ) => Promise<{ url: string; quality: AudioQuality; headers?: Record<string, string>; sourceTag?: string } | null>;
  resolveFallback: (song: Song, quality: AudioQuality) => Promise<PluginResolvedAudio | null>;
  getPinned?: (song: Song) => Promise<PinnedSource | null>;
  pin?: (
    song: Song,
    candidate: UnblockCandidate,
    resolvedUrl: string,
    headers?: Record<string, string>,
  ) => Promise<void>;
  unpin?: (song: Song) => Promise<void>;
}

export type MeluneLyricFilter = (lyrics: ParsedLyrics, song: Song) => ParsedLyrics | Promise<ParsedLyrics>;

export interface MeluneLandscapeStageOptions {
  gap?: number;
  showTileCaptions?: boolean;
  rimGlow?: boolean;
  autoRecenter?: boolean;
  contrast?: 'soft' | 'high';
  highlightGlow?: boolean;
  portraitGap?: number;
  portraitShowCaptions?: boolean;
  portraitDefaultTab?: 'playlists' | 'albums' | 'artists' | 'queue';
  coverFlowScale?: 'compact' | 'standard' | 'large';
  coverFlowSpread?: 'compact' | 'wide';
  honeycombScale?: 'compact' | 'standard' | 'large';
}

export interface MeluneLandscapeStagePreset {
  id: string;
  label: string;
  shortLabel?: string;
  engine: 'landscape-studio' | 'coverflow-3d' | 'folia-canvas-mosaic';
  opaque?: boolean;
  supportsPortraitWall?: boolean;
  options?: MeluneLandscapeStageOptions;
}

export interface MeluneLyricStyleOptions {
  variant?: 'classic' | 'poster' | 'editorial';
  fontScale?: number;
  highlightGlow?: boolean;
  contrast?: 'soft' | 'high';
  showBackgroundPill?: boolean;
}

export interface MeluneLyricStylePreset {
  id: string;
  label: string;
  shortLabel?: string;
  engine: 'folia-editorial';
  options?: MeluneLyricStyleOptions;
}

// ---- Declarative Liquid Glass UI Schema (Zero untrusted raw HTML!) ----

export type MelunePanelBlock =
  | {
      type: 'segmented';
      id: string;
      value: string;
      action: string;
      size?: 'sm' | 'md';
      options: Array<{ id: string; label: string; badge?: string }>;
    }
  | {
      type: 'compact-header';
      title: string;
      subtitle?: string;
      coverUrl?: string;
      badge?: string;
      tone?: 'accent' | 'indigo' | 'emerald' | 'rose' | 'teal';
      backAction?: {
        label?: string;
        action: string;
        payload?: Record<string, unknown>;
      };
      primaryAction?: {
        label: string;
        action: string;
        payload?: Record<string, unknown>;
        disabled?: boolean;
        loading?: boolean;
        allowWhileBusy?: boolean;
      };
      secondaryAction?: {
        label: string;
        action: string;
        payload?: Record<string, unknown>;
        disabled?: boolean;
        loading?: boolean;
        allowWhileBusy?: boolean;
      };
    }
  | {
      type: 'hero-banner';
      title: string;
      subtitle?: string;
      badge?: string;
      avatarUrl?: string;
      compact?: boolean;
      tone?: 'accent' | 'indigo' | 'emerald' | 'rose' | 'teal';
      stats?: Array<{ label: string; value: string }>;
      primaryAction?: {
        label: string;
        action: string;
        payload?: Record<string, unknown>;
        disabled?: boolean;
        loading?: boolean;
        allowWhileBusy?: boolean;
      };
      secondaryAction?: {
        label: string;
        action: string;
        payload?: Record<string, unknown>;
        disabled?: boolean;
        loading?: boolean;
        allowWhileBusy?: boolean;
      };
    }
  | {
      type: 'filter-chips';
      title?: string;
      items: Array<{
        id: string;
        label: string;
        count?: number | string;
        active?: boolean;
        action: string;
        payload?: Record<string, unknown>;
        allowWhileBusy?: boolean;
      }>;
    }
  | {
      type: 'search-bar';
      id: string;
      placeholder?: string;
      value: string;
      action: string;
      submitLabel?: string;
      clearAction?: string;
    }
  | {
      type: 'media-grid';
      title?: string;
      columns?: 2 | 3;
      circle?: boolean;
      emptyText?: string;
      items: Array<{
        id: string;
        title: string;
        subtitle?: string;
        badge?: string;
        coverUrl?: string;
        /** Local motion-cover video URI for shelf/stack centre playback. */
        motionCover?: string;
        placeholderColor?: string;
        action: string;
        payload?: Record<string, unknown>;
      }>;
    }
  | {
      type: 'stepper';
      activeIndex: number;
      steps: Array<{
        label: string;
        status?: 'idle' | 'active' | 'done' | 'error';
      }>;
    }
  | {
      type: 'hero-stat';
      label: string;
      value: string;
      unit?: string;
      sub?: string;
      badge?: string;
    }
  | {
      type: 'kv-grid';
      columns?: 2 | 3;
      items: Array<{ label: string; value: string; accent?: boolean; muted?: boolean }>;
    }
  | {
      type: 'notice';
      tone?: 'info' | 'success' | 'warning' | 'error';
      title?: string;
      text: string;
    }
  | {
      type: 'copy-code';
      label: string;
      code: string;
      hint?: string;
    }
  | {
      type: 'button-row';
      buttons: Array<{
        id: string;
        label: string;
        action: string;
        payload?: Record<string, unknown>;
        variant?: 'primary' | 'secondary' | 'danger';
        disabled?: boolean;
        loading?: boolean;
        allowWhileBusy?: boolean;
      }>;
    }
  | {
      type: 'toggle';
      id: string;
      label: string;
      sub?: string;
      value: boolean;
      action: string;
    }
  | {
      type: 'text-input';
      id: string;
      label: string;
      placeholder?: string;
      value: string;
      submitLabel?: string;
      action: string;
      hint?: string;
      clearable?: boolean;
      multiline?: boolean;
      rows?: number;
    }
  | {
      type: 'steps';
      items: Array<{
        label: string;
        status: 'idle' | 'running' | 'success' | 'already' | 'failed' | 'skipped';
        detail?: string;
      }>;
    }
  | {
      type: 'calendar';
      title: string;
      cells: Array<{
        empty?: boolean;
        key: string;
        day?: number;
        isToday?: boolean;
        isClaimed?: boolean;
        isFailed?: boolean;
        isFuture?: boolean;
      }>;
    }
  | {
      type: 'badge-list';
      title?: string;
      items: Array<{
        label: string;
        active?: boolean;
        action?: string;
        payload?: Record<string, unknown>;
      }>;
    }
  | {
      type: 'progress';
      label: string;
      current: number;
      total: number;
      detail?: string;
      sub?: string;
      tone?: 'accent' | 'success' | 'warning';
    }
  | {
      type: 'track-list';
      title?: string;
      emptyText?: string;
      items: Array<{
        id: string;
        title: string;
        artist: string;
        album?: string;
        coverUrl?: string;
        rank?: number;
        badge?: string;
        badgeTone?: 'muted' | 'success' | 'warning' | 'accent';
        durationText?: string;
        active?: boolean;
        checked?: boolean;
        action: string;
        payload?: Record<string, unknown>;
        secondaryAction?: {
          label: string;
          icon?: 'wand' | 'search' | 'refresh' | 'edit' | 'check';
          action: string;
          payload?: Record<string, unknown>;
        };
      }>;
    }
  | {
      type: 'action-list';
      title?: string;
      items: Array<{
        id?: string;
        title: string;
        subtitle?: string;
        sub?: string;
        badge?: string;
        badgeTone?: 'default' | 'accent' | 'muted' | 'success' | 'warning';
        action?: string;
        payload?: Record<string, unknown>;
        actionLabel?: string;
        secondaryAction?:
          | string
          | {
              label: string;
              action: string;
              payload?: Record<string, unknown>;
            };
        secondaryPayload?: Record<string, unknown>;
        secondaryLabel?: string;
        variant?: 'primary' | 'secondary' | 'danger';
        disabled?: boolean;
      }>;
    }
  | {
      type: 'collapsible';
      id: string;
      title: string;
      summary?: string;
      badge?: string;
      defaultOpen?: boolean;
      blocks: MelunePanelBlock[];
    }
  | {
      type: 'qr-card';
      id: string;
      value: string;
      imageUrl?: string;
      title?: string;
      subtitle?: string;
      statusText?: string;
      actionLabel?: string;
      action?: string;
      payload?: Record<string, unknown>;
    }
  | {
      type: 'tile-grid';
      id: string;
      title?: string;
      columns?: 2 | 3;
      items: Array<{
        id: string;
        label: string;
        active?: boolean;
        disabled?: boolean;
        loading?: boolean;
        action: string;
        payload?: Record<string, unknown>;
      }>;
    };

export interface MelunePanelBadge {
  text: string;
  tone?: 'accent' | 'success' | 'warning' | 'muted';
}

export interface MelunePanelSection {
  title?: string;
  blocks: MelunePanelBlock[];
}

export interface MelunePanelView {
  displayMode?: 'sheet' | 'page';
  subtitle?: string;
  sections: MelunePanelSection[];
}

export interface MelunePanelProvider {
  getBadge?: () => MelunePanelBadge | null;
  render: () => Promise<MelunePanelView> | MelunePanelView;
  onAction: (action: string, payload?: Record<string, unknown>) => Promise<void> | void;
}

export interface PluginPlaylistSummary {
  id: string;
  listId?: string;
  globalCollectionId: string;
  name: string;
  trackCount: number;
  isFavorite?: boolean;
  isOwner?: boolean;
  isPrivate?: boolean;
}

export interface PluginTrackSummary {
  id: string;
  hash: string;
  title: string;
  artist: string;
  album?: string;
  albumId?: string;
  mixSongId?: number;
  duration?: number;
}

export interface MeluneMediaDownloader {
  enqueueTracks: (songs: Song[], meta?: { playlistName?: string }) => Promise<void> | void;
  openDesktopWorkbench?: () => void;
}

export interface MeluneDeviceConnectProvider {
  openWorkbench?: () => void;
  getBadge?: () => MelunePanelBadge | null;
}

export interface MeluneConnectStatusSnapshot {
  running: boolean;
  hostIp: string;
  port: number;
  pin: string;
  connectedCount: number;
  discoveredCount: number;
  activeRemoteName: string;
  webdavEnabled: boolean;
  lastSyncSummary: string;
}

export type MeluneKaraokeMode = 'off' | 'instrumental';

export interface MeluneVocalRemovalConfig {
  enabled: boolean;
  strength?: number;
  lowCutHz?: number;
  highCutHz?: number;
  bassBoostDb?: number;
}

export interface MeluneAudioEffectState {
  enabled: boolean;
  mode: MeluneKaraokeMode;
  modeLabel: string;
  effectId?: string;
  effectLabel?: string;
  engine?: 'cloud' | 'local';
  switching?: boolean;
  strength: number;
  lowCutHz: number;
  highCutHz: number;
  bassBoostDb: number;
}

export interface MeluneAudioEffectHandler {
  id: string;
  label: string;
  getState: () => MeluneAudioEffectState;
  setMode: (mode: MeluneKaraokeMode) => Promise<void> | void;
  setEffect?: (effectId: string) => Promise<void> | void;
  setStrength?: (strength: number) => Promise<void> | void;
  cycleMode: () => Promise<void> | void;
}

export type MelunePlayerFooterIcon = 'microphone' | 'sparkles' | 'wand' | 'music' | 'sliders';

export interface MelunePlayerFooterAction {
  id: string;
  pluginId: string;
  icon: MelunePlayerFooterIcon;
  label: string;
  isActive?: () => boolean;
  onTap: () => void | Promise<void>;
}

export interface PluginResolvedDownload {
  url: string;
  quality: AudioQuality;
  sourceTag: string;
  isUnblocked: boolean;
  headers?: Record<string, string>;
}

export interface MelunePluginContext {
  readonly pluginId: string;
  readonly appVersion: string;
  readonly env: {
    readonly platform: MelunePluginPlatform;
    readonly os: 'android' | 'windows' | 'macos' | 'linux' | 'web';
    readonly isDesktop: boolean;
  };
  readonly permissions: readonly MelunePermission[];
  readonly storage: {
    get: <T>(key: string, fallback: T) => Promise<T>;
    set: (key: string, value: unknown) => Promise<void>;
    remove: (key: string) => Promise<void>;
  };
  readonly http: {
    request: (opts: NativeHttpRequestOptions) => Promise<NativeHttpResponse>;
    getText: (
      url: string,
      headers?: Record<string, string>,
      timeoutMs?: number,
    ) => Promise<{ status: number; body: string; headers: Record<string, string>; url: string } | null>;
    getJson: (url: string, headers?: Record<string, string>, timeoutMs?: number) => Promise<any>;
    postJson: (
      url: string,
      body: unknown,
      headers?: Record<string, string>,
      timeoutMs?: number,
    ) => Promise<{ status: number; json: any; body: string }>;
  };
  readonly kugou: {
    callRoute: (
      route: string,
      params?: Record<string, unknown>,
      options?: { userid?: string },
    ) => Promise<{ status: number; body: Record<string, any> }>;
    searchSongs: (keyword: string, page?: number, pagesize?: number) => Promise<{ songs: Song[]; total: number }>;
    getSongUrl: (
      hash: string,
      quality?: string,
      opts?: { albumId?: string; albumAudioId?: number; ppageId?: string },
    ) => Promise<{ status: number; body: Record<string, any> }>;
    resolveSongEffectUrl?: (
      song: { hash?: string; title?: string; artist?: string; albumId?: string; mixSongId?: number },
      effectId: 'accompany' | 'vocal' | 'piano' | 'subwoofer' | 'ancient' | 'surnay' | 'dj',
    ) => Promise<{
      url: string;
      kind: 'official_accompany' | 'magic_mkv' | 'magic_stream';
      audioTrackIndex: number;
      label: string;
    } | null>;
    getActiveAccount: () => PluginAccountSummary | null;
    listAccounts: () => PluginAccountSummary[];
    refreshAccount: (userid?: string) => Promise<void>;
    listUserPlaylists: () => Promise<PluginPlaylistSummary[]>;
    createPlaylist: (name: string, isPrivate?: boolean) => Promise<PluginPlaylistSummary | null>;
    addTracksToPlaylist: (listId: string, tracks: Song[]) => Promise<number>;
    refreshPlaylists: () => Promise<PluginPlaylistSummary[]>;
    getPlaylistTracks?: (listId: string, globalCollectionId?: string) => Promise<Song[]>;
    resolveTrackDownload?: (
      song: Song,
      preferredQuality?: AudioQuality,
      enablePluginFallback?: boolean,
    ) => Promise<PluginResolvedDownload>;
    fetchFormattedLyrics?: (song: Song, preferBilingual?: boolean) => Promise<string>;
  };
  readonly crypto?: {
    md5Hex: (text: string) => string;
    aes128EcbHex: (plaintext: string, keyUtf8: string) => string;
  };
  readonly auth?: {
    isWebLoginSupported: () => boolean;
    openWebLogin: (options: WebAuthLoginOptions) => Promise<WebAuthLoginResult>;
  };
  readonly ui: {
    toast: (msg: string, durationMs?: number) => void;
    haptic: (style?: HapticStyle) => void;
    copy: (text: string) => Promise<void>;
    refreshPanel: () => void;
    getLyricStyle?: () => string;
    setLyricStyle?: (styleId: string) => void;
    getLandscapeStage?: () => string;
    setLandscapeStage?: (stageId: string) => void;
    previewLandscapeStage?: (stageId: string) => void;
    openPortraitCoverWall?: (tab?: 'playlists' | 'albums' | 'artists' | 'queue') => void;
    openPlaylist?: (playlistId: string) => void;
    openSelfPanel?: () => void;
    openHostWorkbench?: (target: 'downloads' | 'connect') => void;
    getPlayerShortcutVisible?: () => boolean;
    setPlayerShortcutVisible?: (visible: boolean) => void;
  };
  readonly connect?: {
    activate: () => Promise<void>;
    deactivate: () => Promise<void>;
    openWorkbench: () => void;
    getStatus: () => MeluneConnectStatusSnapshot;
    syncLanStatsNow: () => Promise<{ ok: boolean; message: string }>;
    syncWebDavFullNow: () => Promise<{ ok: boolean; message: string }>;
    scanQrCode: () => Promise<{ cancelled: boolean; content: string; error?: string }>;
  };
  readonly player: {
    getCurrentTrack: () => PluginTrackSummary | null;
    isPlaying: () => boolean;
    pause: () => Promise<void>;
    playTracks: (tracks: Song[], startIndex?: number) => Promise<void>;
    favoriteTrack?: (song: Song) => Promise<boolean>;
    onTrackChange: (handler: (track: PluginTrackSummary | null) => void) => void;
  };
  readonly media: {
    checkPermission: () => Promise<boolean>;
    requestPermission: () => Promise<boolean>;
    pickFolder?: () => Promise<{ cancelled: boolean; treeUri?: string; path?: string; label?: string }>;
    scanLocalAudio: (options?: {
      minDurationSec?: number;
      limit?: number;
      includeFolders?: string[];
      excludeFolders?: string[];
      excludeRecordings?: boolean;
      safTreeUris?: string[];
    }) => Promise<LocalAudioScanResult>;
    downloadAudioFile?: (options: DownloadAudioFileOptions) => Promise<DownloadAudioFileResult>;
    cancelAudioDownload?: (taskId: string) => Promise<{ cancelled: boolean }>;
    onDownloadProgress?: (handler: (ev: AudioDownloadProgressEvent) => void) => Promise<() => void>;
    openFolder?: (path?: string) => Promise<boolean>;
  };
  readonly audio?: {
    setVocalRemoval: (config: MeluneVocalRemovalConfig) => Promise<void>;
    getVocalRemoval: () => MeluneVocalRemovalConfig;
    swapTrackVariant?: (options: {
      url: string;
      headers?: Record<string, string>;
      variantId: string;
      audioTrackIndex?: number;
    }) => Promise<{ ok: boolean; error?: string }>;
    selectVariantAudioTrack?: (audioTrackIndex: number, variantId?: string) => Promise<boolean>;
    restoreOriginalTrack?: () => Promise<boolean>;
    getTrackVariantStatus?: () => Promise<TrackVariantStatus>;
  };
  readonly audioMatch?: {
    startCapture: (options?: {
      maxDurationMs?: number;
      background?: boolean;
      floatingCapsule?: boolean;
    }) => Promise<{
      granted: boolean;
      started?: boolean;
      backgroundActive?: boolean;
      error?: string;
    }>;
    getSnapshot: (includePcm?: boolean) => Promise<{
      bytesCount: number;
      durationMs: number;
      level: number;
      pcmBase64: string;
      active: boolean;
    }>;
    stopCapture: () => Promise<{ stopped: boolean }>;
    matchPcmBase64: (pcmBase64: string) => Promise<
      Array<{
        title: string;
        artist: string;
        album: string;
        albumId: string;
        hash: string;
        hash128: string;
        hash320: string;
        mixSongId: number;
        coverUrl: string;
        durationMs: number;
        dist: number;
      }>
    >;
    notifyResult: (title: string, artist?: string) => Promise<boolean>;
    checkOverlayPermission: () => Promise<boolean>;
    openOverlaySettings: () => Promise<boolean>;
    setOrbVisible?: (visible: boolean) => Promise<{ ok: boolean; visible: boolean; hasPermission: boolean }>;
    updateOrbState?: (payload: {
      phase: 'idle' | 'listening' | 'probing' | 'matched' | 'empty' | 'error';
      title?: string;
      artist?: string;
      hash?: string;
      durationMs?: number;
      message?: string;
    }) => Promise<boolean>;
    onOrbAction?: (
      handler: (ev: { action: 'start' | 'stop' | 'play' | 'favorite' | 'open_app' | 'dismiss'; hash?: string }) => void,
    ) => Promise<() => void>;
    onCaptureTick?: (
      handler: (ev: { durationMs: number; level: number; active: boolean }) => void,
    ) => Promise<() => void>;
  };
  readonly log: (level: PluginLogLevel, message: string) => void;
  readonly registerAudioResolver: (provider: MeluneAudioResolverProvider) => void;
  readonly registerSearchProvider?: (provider: MeluneSearchProvider) => void;
  readonly registerAudioEffect?: (handler: MeluneAudioEffectHandler) => void;
  readonly registerLyricFilter: (filter: MeluneLyricFilter) => void;
  readonly registerLyricStyle: (preset: MeluneLyricStylePreset) => void;
  readonly registerLandscapeStage: (preset: MeluneLandscapeStagePreset) => void;
  readonly clearLandscapeStages?: () => void;
  readonly registerMediaDownloader?: (handler: MeluneMediaDownloader) => void;
  readonly registerDeviceConnect?: (handler: MeluneDeviceConnectProvider) => void;
  readonly registerPlayerAction?: (action: Omit<MelunePlayerFooterAction, 'pluginId'>) => void;
  readonly registerPanel: (provider: MelunePanelProvider) => void;
  readonly onAppLaunch: (handler: () => Promise<void> | void) => void;
  readonly onAuthLogin: (handler: (userid: string) => Promise<void> | void) => void;
}

export interface MeluneSearchProvider {
  id?: string;
  label: string;
  badge?: string;
  search: (query: string, page?: number, pageSize?: number) => Promise<{ songs: Song[]; total?: number }>;
}

export interface MelunePluginDefinition {
  setup: (ctx: MelunePluginContext) => Promise<void> | void;
  teardown?: () => Promise<void> | void;
}

export interface PendingPluginInstallIntent {
  kind: 'registry' | 'plugin';
  registryUrl: string;
  pluginId?: string;
}
