import CryptoJS from 'crypto-js';
import type { AudioQuality, ParsedLyrics, PinnedSource, Song, UnblockCandidate } from '@/types/music';
import { nativeHttpRequest, type NativeHttpRequestOptions } from '@/native/echoHttp';
import {
  isAllowedWebAuthUrl,
  isNativeWebAuthSupported,
  openNativeWebAuthLogin,
  type WebAuthLoginOptions,
} from '@/native/echoWebAuth';
import { echoPlayer, type TrackVariantStatus, type VocalRemovalConfigPayload } from '@/native/echoPlayer';
import {
  echoSystem,
  type AudioDownloadProgressEvent,
  type DownloadAudioFileOptions,
  type DownloadAudioFileResult,
  type HapticStyle,
  type LocalAudioScanOptions,
  type LocalAudioScanResult,
  type PickedLocalFolderResult,
} from '@/native/echoSystem';
import { callKugouRoute, kugouApi } from '@/services/kugou/kugouEngine';
import { FALLBACK_APP_VERSION } from '@/services/update/updateService';
import { isDesktopUiMode } from '@/platform/runtime';
import { tauriSystemBridge } from '@/platform/tauriBridges';
import { computeUtf8Sha256Hex } from './registryClient';
import type {
  InstalledMelunePlugin,
  MeluneAudioEffectHandler,
  MeluneAudioEffectState,
  MeluneAudioResolverProvider,
  MeluneConnectStatusSnapshot,
  MeluneDeviceConnectProvider,
  MeluneKaraokeMode,
  MeluneLandscapeStagePreset,
  MeluneLyricFilter,
  MeluneLyricStylePreset,
  MeluneMediaDownloader,
  MelunePanelBadge,
  MelunePanelProvider,
  MelunePanelView,
  MelunePermission,
  MelunePlayerFooterAction,
  MelunePlayerFooterIcon,
  MelunePluginContext,
  MelunePluginDefinition,
  MeluneSearchProvider,
  MeluneVocalRemovalConfig,
  PluginAccountSummary,
  PluginLogEntry,
  PluginLogLevel,
  PluginPlaylistSummary,
  PluginResolvedAudio,
  PluginResolvedDownload,
  PluginRuntimeDiagnostics,
  PluginTrackSummary,
} from './types';

function formatLrcTimestamp(ms: number): string {
  const safeMs = Math.max(0, Math.round(ms));
  const min = Math.floor(safeMs / 60000);
  const sec = Math.floor((safeMs % 60000) / 1000);
  const cs = Math.floor((safeMs % 1000) / 10);
  return `${String(min).padStart(2, '0')}:${String(sec).padStart(2, '0')}.${String(cs).padStart(2, '0')}`;
}

export interface PluginHostBridge {
  getAppVersion: () => string;
  getActiveAccount: () => PluginAccountSummary | null;
  listAccounts: () => PluginAccountSummary[];
  getAuthForUser: (userid?: string) => { token: string; userid: string; t1?: string } | null;
  refreshAccount: (userid?: string) => Promise<void>;
  showToast: (msg: string, durationMs?: number) => void;
  getCurrentTrack?: () => PluginTrackSummary | null;
  isPlaying?: () => boolean;
  pausePlayback?: () => Promise<void>;
  playTracks?: (tracks: Song[], startIndex?: number) => Promise<void>;
  favoriteTrack?: (song: Song) => Promise<boolean>;
  listUserPlaylists?: () => Promise<PluginPlaylistSummary[]>;
  createUserPlaylist?: (name: string, isPrivate?: boolean) => Promise<PluginPlaylistSummary | null>;
  addTracksToUserPlaylist?: (listId: string, tracks: Song[]) => Promise<number>;
  refreshUserPlaylists?: () => Promise<PluginPlaylistSummary[]>;
  getPlaylistTracks?: (listId: string, globalCollectionId?: string) => Promise<Song[]>;
  resolveTrackDownload?: (
    song: Song,
    preferredQuality?: AudioQuality,
    enablePluginFallback?: boolean,
  ) => Promise<PluginResolvedDownload>;
  fetchFormattedLyrics?: (song: Song, preferBilingual?: boolean) => Promise<string>;
  checkLocalAudioPermission?: () => Promise<boolean>;
  requestLocalAudioPermission?: () => Promise<boolean>;
  pickLocalAudioFolder?: () => Promise<PickedLocalFolderResult>;
  scanLocalAudio?: (options?: LocalAudioScanOptions) => Promise<LocalAudioScanResult>;
  downloadAudioFile?: (options: DownloadAudioFileOptions) => Promise<DownloadAudioFileResult>;
  cancelAudioDownload?: (taskId: string) => Promise<{ cancelled: boolean }>;
  onAudioDownloadProgress?: (cb: (ev: AudioDownloadProgressEvent) => void) => Promise<() => void>;
  openFolder?: (path?: string) => Promise<boolean>;
  setVocalRemovalConfig?: (config: VocalRemovalConfigPayload) => Promise<void>;
  swapTrackVariantStream?: (options: {
    url: string;
    headers?: Record<string, string>;
    variantId: string;
    audioTrackIndex?: number;
  }) => Promise<{ ok: boolean; error?: string }>;
  selectVariantAudioTrack?: (audioTrackIndex: number, variantId?: string) => Promise<boolean>;
  restoreOriginalTrackStream?: () => Promise<boolean>;
  getTrackVariantStatus?: () => Promise<TrackVariantStatus>;
  getLyricStyle?: () => string;
  setLyricStyle?: (styleId: string) => void;
  getLandscapeStage?: () => string;
  setLandscapeStage?: (stageId: string) => void;
  previewLandscapeStage?: (stageId: string) => boolean | void;
  openPortraitCoverWall?: (tab?: 'playlists' | 'albums' | 'artists' | 'queue') => boolean | void;
  openPlaylist?: (playlistId: string) => void;
  openPluginPanel?: (pluginId: string) => void;
  openHostWorkbench?: (target: 'downloads' | 'connect') => void;
  activateConnect?: () => Promise<void>;
  deactivateConnect?: () => Promise<void>;
  getConnectStatus?: () => MeluneConnectStatusSnapshot;
  syncLanStatsNow?: () => Promise<{ ok: boolean; message: string }>;
  syncWebDavFullNow?: () => Promise<{ ok: boolean; message: string }>;
  scanQrCode?: () => Promise<{ cancelled: boolean; content: string; error?: string }>;
  getPlayerShortcutVisible?: (pluginId: string) => boolean;
  setPlayerShortcutVisible?: (pluginId: string, visible: boolean) => void;
}

const DEFAULT_HOST_BRIDGE: PluginHostBridge = {
  getAppVersion: () => FALLBACK_APP_VERSION,
  getActiveAccount: () => null,
  listAccounts: () => [],
  getAuthForUser: () => null,
  refreshAccount: async () => {},
  showToast: () => {},
  getCurrentTrack: () => null,
  isPlaying: () => false,
  pausePlayback: async () => {},
  playTracks: async () => {},
  listUserPlaylists: async () => [],
  createUserPlaylist: async () => null,
  addTracksToUserPlaylist: async () => 0,
  refreshUserPlaylists: async () => [],
  getPlaylistTracks: async (listId: string, globalCollectionId?: string) => {
    const res = await kugouApi.getPlaylistTracksPaged({
      globalCollectionId,
      listId,
      page: 1,
      pagesize: 300,
    });
    return res.songs || [];
  },
  resolveTrackDownload: async (song: Song, preferredQuality: AudioQuality = '320', enablePluginFallback = true) => {
    const { resolvePlayableStream } = await import('@/services/playback/urlResolver');
    const resolved = await resolvePlayableStream(song, preferredQuality, {
      enableUnblock: enablePluginFallback,
      bypassCache: true,
    });
    if (!resolved?.url || resolved.sourceTag === '试听片段' || resolved.sourceTag === '試聽片段') {
      throw new Error('僅返回試聽片段或暫無完整音源，已跳過下載');
    }
    return {
      url: resolved.url,
      quality: resolved.quality,
      sourceTag: resolved.sourceTag,
      isUnblocked: resolved.isUnblocked,
      headers: resolved.headers,
    };
  },
  fetchFormattedLyrics: async (song: Song, preferBilingual = true) => {
    const { fetchLyricsForSong } = await import('@/services/playback/krcParser');
    const parsed = await fetchLyricsForSong(song);
    if (!parsed?.lines?.length) return '';
    const out: string[] = [];
    if (song.title) out.push(`[ti:${song.title}]`);
    if (song.artist) out.push(`[ar:${song.artist}]`);
    if (song.album) out.push(`[al:${song.album}]`);
    for (const line of parsed.lines) {
      const ts = `[${formatLrcTimestamp(line.startMs)}]`;
      const text = String(line.text || '').trim();
      if (!text) continue;
      out.push(`${ts}${text}`);
      const trans = preferBilingual ? String(line.translation || '').trim() : '';
      if (trans && trans !== text) {
        out.push(`${ts}${trans}`);
      }
    }
    return out.join('\n');
  },
  checkLocalAudioPermission: () => echoSystem.checkLocalAudioPermission(),
  requestLocalAudioPermission: () => echoSystem.requestLocalAudioPermission(),
  pickLocalAudioFolder: () => echoSystem.pickLocalAudioFolder(),
  scanLocalAudio: (opts) => echoSystem.scanLocalAudio(opts),
  downloadAudioFile: (opts) => echoSystem.downloadAudioFile(opts),
  cancelAudioDownload: (taskId) => echoSystem.cancelAudioDownload(taskId),
  onAudioDownloadProgress: (cb) => echoSystem.onAudioDownloadProgress(cb),
  openFolder: async (path?: string) => Boolean((await tauriSystemBridge.openFolder(path))?.opened),
  setVocalRemovalConfig: (config) => echoPlayer.setVocalRemovalConfig(config),
  swapTrackVariantStream: (opts) => echoPlayer.swapTrackVariantStream(opts),
  selectVariantAudioTrack: (audioTrackIndex, variantId) =>
    echoPlayer.selectVariantAudioTrack({ audioTrackIndex, variantId }),
  restoreOriginalTrackStream: () => echoPlayer.restoreOriginalTrackStream(),
  getTrackVariantStatus: () => echoPlayer.getTrackVariantStatus(),
  getLyricStyle: () => 'karaoke',
  setLyricStyle: () => {},
  getLandscapeStage: () => 'studio',
  setLandscapeStage: () => {},
  previewLandscapeStage: () => false,
  openPortraitCoverWall: () => false,
  openPlaylist: () => {},
  getPlayerShortcutVisible: () => true,
  setPlayerShortcutVisible: () => {},
};

const ALLOWED_KUGOU_PLUGIN_ROUTES = new Set<string>([
  '/youth/day/vip',
  '/youth/day/vip/upgrade',
  '/youth/vip',
  '/youth/listen/song',
  '/youth/month/vip/record',
  '/youth/union/vip',
  '/user/listen/report',
  '/playhistory/upload',
  '/user/grade/info',
  '/user/vip/detail',
  '/user/batch/union/vipinfo',
  '/v2/batch_union_vipinfo',
  '/team/period/info',
  '/team/my/info',
  '/team/my',
  '/team/join',
  '/team/my/status',
  '/team/history',
  '/search',
  '/privilege/lite',
  '/song/url',
  '/song/url/new',
  '/audio/accompany/matching',
]);

const MAX_PLUGIN_LOGS = 20;

interface LoadedPluginEntry {
  id: string;
  installed: InstalledMelunePlugin;
  definition: MelunePluginDefinition;
  audioResolvers: MeluneAudioResolverProvider[];
  searchProviders: MeluneSearchProvider[];
  lyricFilters: MeluneLyricFilter[];
  landscapeStages: MeluneLandscapeStagePreset[];
  lyricStyles: MeluneLyricStylePreset[];
  panelProvider: MelunePanelProvider | null;
  mediaDownloader: MeluneMediaDownloader | null;
  deviceConnect: MeluneDeviceConnectProvider | null;
  audioEffectHandler: MeluneAudioEffectHandler | null;
  playerActions: MelunePlayerFooterAction[];
  downloadProgressUnsubs: Array<() => void>;
  launchHooks: Array<() => Promise<void> | void>;
  authLoginHooks: Array<(userid: string) => Promise<void> | void>;
  trackChangeHooks: Array<(track: PluginTrackSummary | null) => void>;
  loadDurationMs: number;
  lastError: string;
}

const DEFAULT_VOCAL_REMOVAL: MeluneVocalRemovalConfig = {
  enabled: false,
  strength: 1,
  lowCutHz: 100,
  highCutHz: 7500,
  bassBoostDb: 1.5,
};

class MelunePluginRuntime {
  private host: PluginHostBridge = DEFAULT_HOST_BRIDGE;
  private loaded = new Map<string, LoadedPluginEntry>();
  private pluginLogs = new Map<string, PluginLogEntry[]>();
  private safeMode = false;
  private panelListeners = new Set<(pluginId: string) => void>();
  private statusListeners = new Set<() => void>();
  private currentVocalRemoval: MeluneVocalRemovalConfig = { ...DEFAULT_VOCAL_REMOVAL };

  private async resetVocalRemovalHost(): Promise<void> {
    this.currentVocalRemoval = { ...DEFAULT_VOCAL_REMOVAL };
    try {
      if (this.host.setVocalRemovalConfig) {
        await this.host.setVocalRemovalConfig({ enabled: false });
      } else {
        await echoPlayer.setVocalRemovalConfig({ enabled: false });
      }
    } catch {
      // non-fatal native DSP reset failure
    }
  }

  private appendLog(pluginId: string, level: PluginLogLevel, message: string) {
    const text = String(message || '').trim().slice(0, 260);
    if (!text) return;
    let bucket = this.pluginLogs.get(pluginId);
    if (!bucket) {
      bucket = [];
      this.pluginLogs.set(pluginId, bucket);
    }
    bucket.push({ ts: Date.now(), level, message: text });
    if (bucket.length > MAX_PLUGIN_LOGS) {
      bucket.splice(0, bucket.length - MAX_PLUGIN_LOGS);
    }
  }

  setHostBridge(bridge: PluginHostBridge) {
    this.host = bridge;
  }

  isSafeMode(): boolean {
    return this.safeMode;
  }

  setSafeMode(enabled: boolean) {
    this.safeMode = Boolean(enabled);
    if (this.safeMode) {
      void this.unloadAll();
    }
    this.emitStatusChange();
  }

  subscribePanelUpdates(cb: (pluginId: string) => void): () => void {
    this.panelListeners.add(cb);
    return () => this.panelListeners.delete(cb);
  }

  subscribeStatus(cb: () => void): () => void {
    this.statusListeners.add(cb);
    return () => this.statusListeners.delete(cb);
  }

  private emitPanelUpdate(pluginId: string) {
    for (const cb of this.panelListeners) {
      try {
        cb(pluginId);
      } catch {
        // isolate UI listener errors
      }
    }
  }

  private emitStatusChange() {
    for (const cb of this.statusListeners) {
      try {
        cb();
      } catch {
        // ignore
      }
    }
  }

  private assertPermission(pluginId: string, granted: Set<MelunePermission>, perm: MelunePermission) {
    if (!granted.has(perm)) {
      const msg = `外掛「${pluginId}」未獲得權限：${perm}`;
      this.appendLog(pluginId, 'error', msg);
      throw new Error(msg);
    }
  }

  private assertSafeHttpUrl(url: string) {
    const trimmed = String(url || '').trim();
    if (!/^https?:\/\//i.test(trimmed)) {
      throw new Error('外掛網路請求僅允許 http:// 或 https:// 協議');
    }
  }

  private assertSafeStorageKey(key: string): string {
    const clean = String(key || '').trim();
    if (!clean || clean.length > 120 || clean.includes('..')) {
      throw new Error('外掛儲存鍵名不合法');
    }
    return clean;
  }

  async loadPlugin(installed: InstalledMelunePlugin): Promise<boolean> {
    const id = installed.manifest.id;
    await this.unloadPlugin(id);

    if (this.safeMode || !installed.enabled) {
      return false;
    }

    // Re-verify code integrity on every load so tampered storage never executes
    const actualSha = computeUtf8Sha256Hex(installed.code);
    if (actualSha !== installed.manifest.sha256.toLowerCase()) {
      this.recordLoadError(installed, '本地外掛程式碼完整性校驗失敗，已拒絕載入');
      return false;
    }

    const loadStart = Date.now();
    const granted = new Set<MelunePermission>(installed.grantedPermissions || installed.manifest.permissions);
    const entry: LoadedPluginEntry = {
      id,
      installed,
      definition: { setup: () => {} },
      audioResolvers: [],
      searchProviders: [],
      lyricFilters: [],
      landscapeStages: [],
      lyricStyles: [],
      panelProvider: null,
      mediaDownloader: null,
      deviceConnect: null,
      audioEffectHandler: null,
      playerActions: [],
      downloadProgressUnsubs: [],
      launchHooks: [],
      authLoginHooks: [],
      trackChangeHooks: [],
      loadDurationMs: 0,
      lastError: '',
    };

    const storagePrefix = `ext.data.${id}:`;

    const isDesktop = isDesktopUiMode();
    const ua = typeof navigator !== 'undefined' ? navigator.userAgent.toLowerCase() : '';
    const detectedOs: 'android' | 'windows' | 'macos' | 'linux' | 'web' = isDesktop
      ? ua.includes('mac')
        ? 'macos'
        : ua.includes('linux')
          ? 'linux'
          : 'windows'
      : ua.includes('android')
        ? 'android'
        : 'web';

    const ctx: MelunePluginContext = {
      pluginId: id,
      appVersion: this.host.getAppVersion(),
      env: Object.freeze({
        platform: isDesktop ? 'desktop' : 'android',
        os: detectedOs,
        isDesktop,
      }),
      permissions: Object.freeze(Array.from(granted)),
      storage: {
        get: async <T>(key: string, fallback: T): Promise<T> => {
          this.assertPermission(id, granted, 'storage');
          const safeKey = this.assertSafeStorageKey(key);
          return echoSystem.kvGetJson<T>(`${storagePrefix}${safeKey}`, fallback);
        },
        set: async (key: string, value: unknown): Promise<void> => {
          this.assertPermission(id, granted, 'storage');
          const safeKey = this.assertSafeStorageKey(key);
          await echoSystem.kvSetJson(`${storagePrefix}${safeKey}`, value);
        },
        remove: async (key: string): Promise<void> => {
          this.assertPermission(id, granted, 'storage');
          const safeKey = this.assertSafeStorageKey(key);
          await echoSystem.kvDelete(`${storagePrefix}${safeKey}`);
        },
      },
      http: {
        request: async (opts: NativeHttpRequestOptions) => {
          this.assertPermission(id, granted, 'network');
          this.assertSafeHttpUrl(opts.url);
          return nativeHttpRequest(opts);
        },
        getText: async (url: string, headers: Record<string, string> = {}, timeoutMs = 6000) => {
          this.assertPermission(id, granted, 'network');
          this.assertSafeHttpUrl(url);
          try {
            const res = await nativeHttpRequest({
              method: 'GET',
              url,
              headers,
              connectTimeoutMs: 4200,
              readTimeoutMs: timeoutMs,
            });
            if (res.status >= 200 && res.status < 400) {
              return { status: res.status, body: res.body || '', headers: res.headers || {}, url: res.url || url };
            }
          } catch {
            // non-fatal
          }
          return null;
        },
        getJson: async (url: string, headers: Record<string, string> = {}, timeoutMs = 6000) => {
          const text = await ctx.http.getText(url, headers, timeoutMs);
          if (!text?.body) return null;
          try {
            return JSON.parse(text.body);
          } catch {
            return null;
          }
        },
        postJson: async (url: string, body: unknown, headers: Record<string, string> = {}, timeoutMs = 7000) => {
          this.assertPermission(id, granted, 'network');
          this.assertSafeHttpUrl(url);
          const res = await nativeHttpRequest({
            method: 'POST',
            url,
            headers: {
              'Content-Type': 'application/json',
              Accept: 'application/json',
              ...headers,
            },
            body: typeof body === 'string' ? body : JSON.stringify(body ?? {}),
            connectTimeoutMs: 4500,
            readTimeoutMs: timeoutMs,
          });
          let json: any = null;
          try {
            json = res.body ? JSON.parse(res.body) : null;
          } catch {
            json = null;
          }
          return { status: res.status, json, body: res.body || '' };
        },
      },
      auth: {
        isWebLoginSupported: () => isNativeWebAuthSupported(),
        openWebLogin: async (options: WebAuthLoginOptions) => {
          this.assertPermission(id, granted, 'network');
          if (!options || !isAllowedWebAuthUrl(options.url)) {
            return {
              ok: false,
              cancelled: false,
              cookie: '',
              cookies: {},
              error: '目標登入地址不在官方音源白名單域名內，已攔截',
            };
          }
          return openNativeWebAuthLogin(options);
        },
      },
      kugou: {
        callRoute: async (route: string, params: Record<string, unknown> = {}, options?: { userid?: string }) => {
          this.assertPermission(id, granted, 'kugou.api');
          const normRoute = route.startsWith('/') ? route : `/${route}`;
          if (!ALLOWED_KUGOU_PLUGIN_ROUTES.has(normRoute)) {
            throw new Error(`外掛「${id}」無權呼叫路由：${normRoute}`);
          }
          let authOverride: { token: string; userid: string; t1?: string } | null | undefined;
          if (options?.userid) {
            this.assertPermission(id, granted, 'kugou.auth');
            authOverride = this.host.getAuthForUser(options.userid);
            if (!authOverride) {
              throw new Error(`未找到已登入賬號 ${options.userid}`);
            }
          }
          // Strip any accidental token injection from params so host controls auth strictly
          const safeParams = { ...params };
          delete safeParams.token;
          try {
            const res = await callKugouRoute(normRoute, safeParams, {
              authOverride,
              skipVerification: false,
            });
            return { status: res.status, body: res.body || {} };
          } catch (err: any) {
            // KuGouMusicApi rejects non-zero business responses (e.g. 131001 already claimed,
            // 297001 already upgraded, 143001/143004/143005/143010 team codes) as plain `{ status: 502, body }` objects.
            // Preserve structured body so plugins evaluate business error codes accurately instead of failing blindly!
            const structuredBody = err?.body ?? err?.response?.body ?? err?.response?.data;
            if (structuredBody && typeof structuredBody === 'object') {
              const statusNum = Number(err?.status ?? err?.response?.status ?? 502) || 502;
              return { status: statusNum, body: structuredBody };
            }
            this.appendLog(id, 'warn', `路由 ${normRoute} 異常: ${err?.message || String(err || '未知錯誤')}`);
            throw err;
          }
        },
        searchSongs: async (keyword: string, page = 1, pagesize = 12) => {
          this.assertPermission(id, granted, 'kugou.api');
          return kugouApi.searchSongs(keyword, page, pagesize);
        },
        getSongUrl: async (
          hash: string,
          quality = '320',
          opts?: { albumId?: string; albumAudioId?: number; ppageId?: string },
        ) => {
          this.assertPermission(id, granted, 'kugou.api');
          const res = await kugouApi.getSongUrl(hash, quality, opts);
          return { status: res.status, body: res.body || {} };
        },
        resolveSongEffectUrl: async (
          song: { hash?: string; title?: string; artist?: string; albumId?: string; mixSongId?: number },
          effectId: 'accompany' | 'vocal' | 'piano' | 'subwoofer' | 'ancient' | 'surnay' | 'dj',
        ) => {
          this.assertPermission(id, granted, 'kugou.api');
          return kugouApi.resolveSongEffectUrl(song, effectId);
        },
        getActiveAccount: () => {
          this.assertPermission(id, granted, 'kugou.auth');
          return this.host.getActiveAccount();
        },
        listAccounts: () => {
          this.assertPermission(id, granted, 'kugou.auth');
          return this.host.listAccounts();
        },
        refreshAccount: async (userid?: string) => {
          this.assertPermission(id, granted, 'kugou.auth');
          await this.host.refreshAccount(userid);
        },
        listUserPlaylists: async () => {
          this.assertPermission(id, granted, 'kugou.playlist');
          return this.host.listUserPlaylists ? this.host.listUserPlaylists() : [];
        },
        createPlaylist: async (name: string, isPrivate = false) => {
          this.assertPermission(id, granted, 'kugou.playlist');
          const cleanName = String(name || '').trim();
          if (!cleanName) throw new Error('播放清單名稱不能為空');
          return this.host.createUserPlaylist ? this.host.createUserPlaylist(cleanName, Boolean(isPrivate)) : null;
        },
        addTracksToPlaylist: async (listId: string, tracks: Song[]) => {
          this.assertPermission(id, granted, 'kugou.playlist');
          const cleanListId = String(listId || '').trim();
          if (!cleanListId || !Array.isArray(tracks) || !tracks.length) return 0;
          return this.host.addTracksToUserPlaylist ? this.host.addTracksToUserPlaylist(cleanListId, tracks) : 0;
        },
        refreshPlaylists: async () => {
          this.assertPermission(id, granted, 'kugou.playlist');
          return this.host.refreshUserPlaylists ? this.host.refreshUserPlaylists() : [];
        },
        getPlaylistTracks: async (listId: string, globalCollectionId?: string) => {
          this.assertPermission(id, granted, 'kugou.playlist');
          if (this.host.getPlaylistTracks) {
            return this.host.getPlaylistTracks(String(listId || ''), globalCollectionId);
          }
          const fn = DEFAULT_HOST_BRIDGE.getPlaylistTracks!;
          return fn(String(listId || ''), globalCollectionId);
        },
        resolveTrackDownload: async (
          song: Song,
          preferredQuality: AudioQuality = '320',
          enablePluginFallback = true,
        ) => {
          this.assertPermission(id, granted, 'kugou.api');
          const fn = this.host.resolveTrackDownload || DEFAULT_HOST_BRIDGE.resolveTrackDownload!;
          return fn(song, preferredQuality, enablePluginFallback);
        },
        fetchFormattedLyrics: async (song: Song, preferBilingual = true) => {
          this.assertPermission(id, granted, 'kugou.api');
          const fn = this.host.fetchFormattedLyrics || DEFAULT_HOST_BRIDGE.fetchFormattedLyrics!;
          return fn(song, preferBilingual);
        },
      },
      crypto: {
        md5Hex: (text: string) => CryptoJS.MD5(String(text || '')).toString(),
        aes128EcbHex: (plaintext: string, keyUtf8: string) => {
          const encrypted = CryptoJS.AES.encrypt(
            CryptoJS.enc.Utf8.parse(String(plaintext || '')),
            CryptoJS.enc.Utf8.parse(String(keyUtf8 || '')),
            {
              mode: CryptoJS.mode.ECB,
              padding: CryptoJS.pad.Pkcs7,
            },
          );
          return encrypted.ciphertext.toString(CryptoJS.enc.Hex).toUpperCase();
        },
      },
      ui: {
        toast: (msg: string, durationMs?: number) => {
          this.host.showToast(String(msg || ''), durationMs);
        },
        haptic: (style: HapticStyle = 'light') => {
          echoSystem.haptic(style);
        },
        copy: async (text: string) => {
          await echoSystem.copyToClipboard(String(text || ''));
        },
        refreshPanel: () => {
          this.emitPanelUpdate(id);
        },
        getLyricStyle: () => {
          return this.host.getLyricStyle ? this.host.getLyricStyle() : 'karaoke';
        },
        setLyricStyle: (styleId: string) => {
          this.assertPermission(id, granted, 'lyric.style');
          this.host.setLyricStyle?.(String(styleId || 'karaoke').trim());
        },
        getLandscapeStage: () => {
          return this.host.getLandscapeStage ? this.host.getLandscapeStage() : 'studio';
        },
        setLandscapeStage: (stageId: string) => {
          this.assertPermission(id, granted, 'landscape.stage');
          this.host.setLandscapeStage?.(String(stageId || 'studio').trim());
        },
        previewLandscapeStage: (stageId: string) => {
          this.assertPermission(id, granted, 'landscape.stage');
          this.host.previewLandscapeStage?.(String(stageId || 'mosaic').trim());
        },
        openPortraitCoverWall: (tab?: 'playlists' | 'albums' | 'artists' | 'queue') => {
          this.assertPermission(id, granted, 'landscape.stage');
          const safeTab =
            tab === 'playlists' || tab === 'albums' || tab === 'artists' || tab === 'queue' ? tab : 'albums';
          this.host.openPortraitCoverWall?.(safeTab);
        },
        openPlaylist: (playlistId: string) => {
          this.assertPermission(id, granted, 'kugou.playlist');
          const cleanId = String(playlistId || '').trim();
          if (cleanId) {
            this.host.openPlaylist?.(cleanId);
          }
        },
        openSelfPanel: () => {
          this.assertPermission(id, granted, 'ui.panel');
          this.host.openPluginPanel?.(id);
        },
        openHostWorkbench: (target: 'downloads' | 'connect') => {
          if (target === 'connect') {
            this.assertPermission(id, granted, 'device.connect');
          } else {
            this.assertPermission(id, granted, 'media.download');
          }
          this.host.openHostWorkbench?.(target);
        },
        getPlayerShortcutVisible: () => {
          return this.host.getPlayerShortcutVisible ? Boolean(this.host.getPlayerShortcutVisible(id)) : true;
        },
        setPlayerShortcutVisible: (visible: boolean) => {
          this.host.setPlayerShortcutVisible?.(id, Boolean(visible));
          this.emitStatusChange();
          this.emitPanelUpdate(id);
        },
      },
      connect: {
        activate: async () => {
          this.assertPermission(id, granted, 'device.connect');
          await this.host.activateConnect?.();
          this.emitStatusChange();
        },
        deactivate: async () => {
          this.assertPermission(id, granted, 'device.connect');
          await this.host.deactivateConnect?.();
          this.emitStatusChange();
        },
        openWorkbench: () => {
          this.assertPermission(id, granted, 'device.connect');
          this.host.openHostWorkbench?.('connect');
        },
        getStatus: () => {
          this.assertPermission(id, granted, 'device.connect');
          if (this.host.getConnectStatus) return this.host.getConnectStatus();
          return {
            running: false,
            hostIp: '127.0.0.1',
            port: 43828,
            pin: '',
            connectedCount: 0,
            discoveredCount: 0,
            activeRemoteName: '',
            webdavEnabled: false,
            lastSyncSummary: '',
          };
        },
        syncLanStatsNow: async () => {
          this.assertPermission(id, granted, 'device.connect');
          return this.host.syncLanStatsNow
            ? this.host.syncLanStatsNow()
            : { ok: false, message: '當前環境不支援區域網同步' };
        },
        syncWebDavFullNow: async () => {
          this.assertPermission(id, granted, 'device.connect');
          return this.host.syncWebDavFullNow
            ? this.host.syncWebDavFullNow()
            : { ok: false, message: '尚未配置 WebDAV' };
        },
        scanQrCode: async () => {
          this.assertPermission(id, granted, 'device.connect');
          return this.host.scanQrCode ? this.host.scanQrCode() : echoSystem.scanQrCode();
        },
      },
      player: {
        getCurrentTrack: () => {
          this.assertPermission(id, granted, 'player.control');
          return this.host.getCurrentTrack ? this.host.getCurrentTrack() : null;
        },
        isPlaying: () => {
          this.assertPermission(id, granted, 'player.control');
          return this.host.isPlaying ? Boolean(this.host.isPlaying()) : false;
        },
        pause: async () => {
          this.assertPermission(id, granted, 'player.control');
          if (this.host.pausePlayback) {
            await this.host.pausePlayback();
          }
        },
        playTracks: async (tracks: Song[], startIndex = 0) => {
          this.assertPermission(id, granted, 'player.control');
          if (!Array.isArray(tracks) || !tracks.length) return;
          if (this.host.playTracks) {
            const safeIdx = Math.max(0, Math.min(tracks.length - 1, Math.floor(startIndex) || 0));
            const tagged = entry.audioResolvers.length > 0
              ? tracks.map((t) => (t && !t.sourcePluginId ? { ...t, sourcePluginId: id } : t))
              : tracks;
            await this.host.playTracks(tagged, safeIdx);
          }
        },
        favoriteTrack: async (song: Song) => {
          this.assertPermission(id, granted, 'player.control');
          if (!song?.hash || !this.host.favoriteTrack) return false;
          return this.host.favoriteTrack(song);
        },
        onTrackChange: (handler: (track: PluginTrackSummary | null) => void) => {
          this.assertPermission(id, granted, 'player.control');
          if (typeof handler === 'function') {
            entry.trackChangeHooks.push(handler);
          }
        },
      },
      media: {
        checkPermission: async () => {
          this.assertPermission(id, granted, 'media.local');
          return this.host.checkLocalAudioPermission
            ? Boolean(await this.host.checkLocalAudioPermission())
            : echoSystem.checkLocalAudioPermission();
        },
        requestPermission: async () => {
          this.assertPermission(id, granted, 'media.local');
          return this.host.requestLocalAudioPermission
            ? Boolean(await this.host.requestLocalAudioPermission())
            : echoSystem.requestLocalAudioPermission();
        },
        pickFolder: async () => {
          this.assertPermission(id, granted, 'media.local');
          return this.host.pickLocalAudioFolder
            ? this.host.pickLocalAudioFolder()
            : echoSystem.pickLocalAudioFolder();
        },
        scanLocalAudio: async (options?: LocalAudioScanOptions) => {
          this.assertPermission(id, granted, 'media.local');
          return this.host.scanLocalAudio
            ? this.host.scanLocalAudio(options)
            : echoSystem.scanLocalAudio(options);
        },
        downloadAudioFile: async (options: DownloadAudioFileOptions) => {
          this.assertPermission(id, granted, 'media.download');
          const fn = this.host.downloadAudioFile || DEFAULT_HOST_BRIDGE.downloadAudioFile!;
          return fn(options);
        },
        cancelAudioDownload: async (taskId: string) => {
          this.assertPermission(id, granted, 'media.download');
          const fn = this.host.cancelAudioDownload || DEFAULT_HOST_BRIDGE.cancelAudioDownload!;
          return fn(String(taskId || ''));
        },
        onDownloadProgress: async (handler: (ev: AudioDownloadProgressEvent) => void) => {
          this.assertPermission(id, granted, 'media.download');
          const fn = this.host.onAudioDownloadProgress || DEFAULT_HOST_BRIDGE.onAudioDownloadProgress!;
          const unsub = await fn(handler);
          entry.downloadProgressUnsubs.push(unsub);
          return unsub;
        },
        openFolder: async (path?: string) => {
          if (!granted.has('media.local') && !granted.has('media.download')) {
            throw new Error(`Plugin "${id}" lacks media.local / media.download permission`);
          }
          const fn = this.host.openFolder || DEFAULT_HOST_BRIDGE.openFolder!;
          return fn(path);
        },
      },
      audio: {
        setVocalRemoval: async (config: MeluneVocalRemovalConfig) => {
          this.assertPermission(id, granted, 'audio.dsp');
          const normalized: MeluneVocalRemovalConfig = {
            enabled: Boolean(config?.enabled),
            strength: Math.max(0, Math.min(1, Number(config?.strength ?? 1))),
            lowCutHz: Math.max(70, Math.min(400, Math.round(Number(config?.lowCutHz ?? 100)))),
            highCutHz: Math.max(2200, Math.min(10000, Math.round(Number(config?.highCutHz ?? 7500)))),
            bassBoostDb: Math.max(0, Math.min(6, Number(config?.bassBoostDb ?? 1.5))),
          };
          this.currentVocalRemoval = normalized;
          const fn = this.host.setVocalRemovalConfig || DEFAULT_HOST_BRIDGE.setVocalRemovalConfig!;
          await fn(normalized);
          this.emitStatusChange();
        },
        getVocalRemoval: () => ({ ...this.currentVocalRemoval }),
        swapTrackVariant: async (opts: {
          url: string;
          headers?: Record<string, string>;
          variantId: string;
          audioTrackIndex?: number;
        }) => {
          this.assertPermission(id, granted, 'audio.dsp');
          const fn = this.host.swapTrackVariantStream || DEFAULT_HOST_BRIDGE.swapTrackVariantStream!;
          return fn(opts);
        },
        selectVariantAudioTrack: async (audioTrackIndex: number, variantId?: string) => {
          this.assertPermission(id, granted, 'audio.dsp');
          const fn = this.host.selectVariantAudioTrack || DEFAULT_HOST_BRIDGE.selectVariantAudioTrack!;
          return fn(audioTrackIndex, variantId);
        },
        restoreOriginalTrack: async () => {
          this.assertPermission(id, granted, 'audio.dsp');
          const fn = this.host.restoreOriginalTrackStream || DEFAULT_HOST_BRIDGE.restoreOriginalTrackStream!;
          return fn();
        },
        getTrackVariantStatus: async () => {
          this.assertPermission(id, granted, 'audio.dsp');
          const fn = this.host.getTrackVariantStatus || DEFAULT_HOST_BRIDGE.getTrackVariantStatus!;
          return fn();
        },
      },
      audioMatch: {
        startCapture: async (options?: {
          maxDurationMs?: number;
          background?: boolean;
          floatingCapsule?: boolean;
        }) => {
          this.assertPermission(id, granted, 'kugou.api');
          return echoSystem.startAudioMatchCapture(options || { maxDurationMs: 12000 });
        },
        getSnapshot: async (includePcm = true) => {
          this.assertPermission(id, granted, 'kugou.api');
          return echoSystem.getAudioMatchSnapshot(includePcm);
        },
        stopCapture: async () => {
          this.assertPermission(id, granted, 'kugou.api');
          return echoSystem.stopAudioMatchCapture();
        },
        matchPcmBase64: async (pcmBase64: string) => {
          this.assertPermission(id, granted, 'kugou.api');
          if (!pcmBase64) return [];
          const bin = atob(pcmBase64);
          const bytes = new Uint8Array(bin.length);
          for (let i = 0; i < bin.length; i += 1) {
            bytes[i] = bin.charCodeAt(i);
          }
          return kugouApi.matchAudioPcm(bytes);
        },
        notifyResult: async (title: string, artist = '') => {
          this.assertPermission(id, granted, 'kugou.api');
          return echoSystem.notifyAudioMatchResult(title, artist);
        },
        checkOverlayPermission: async () => {
          this.assertPermission(id, granted, 'kugou.api');
          return echoSystem.checkLockScreenOverlayPermission();
        },
        openOverlaySettings: async () => {
          this.assertPermission(id, granted, 'kugou.api');
          return echoSystem.openLockScreenPermissionSettings();
        },
        setOrbVisible: async (visible: boolean) => {
          this.assertPermission(id, granted, 'kugou.api');
          return echoSystem.setAudioMatchOrbVisible(visible);
        },
        updateOrbState: async (payload: {
          phase: 'idle' | 'listening' | 'probing' | 'matched' | 'empty' | 'error';
          title?: string;
          artist?: string;
          hash?: string;
          durationMs?: number;
          message?: string;
        }) => {
          this.assertPermission(id, granted, 'kugou.api');
          return echoSystem.updateAudioMatchOrbState(payload);
        },
        onOrbAction: async (
          handler: (ev: {
            action: 'start' | 'stop' | 'play' | 'favorite' | 'open_app' | 'dismiss';
            hash?: string;
          }) => void,
        ) => {
          this.assertPermission(id, granted, 'kugou.api');
          const unsub = await echoSystem.onAudioMatchOrbAction(handler);
          entry.downloadProgressUnsubs.push(unsub);
          return unsub;
        },
        onCaptureTick: async (handler: (ev: { durationMs: number; level: number; active: boolean }) => void) => {
          this.assertPermission(id, granted, 'kugou.api');
          const unsub = await echoSystem.onAudioMatchCaptureTick(handler);
          entry.downloadProgressUnsubs.push(unsub);
          return unsub;
        },
      },
      log: (level: PluginLogLevel, message: string) => {
        const safeLevel: PluginLogLevel = level === 'error' || level === 'warn' ? level : 'info';
        this.appendLog(id, safeLevel, message);
      },
      registerAudioResolver: (provider: MeluneAudioResolverProvider) => {
        this.assertPermission(id, granted, 'audio.resolver');
        entry.audioResolvers.push(provider);
      },
      registerSearchProvider: (provider: MeluneSearchProvider) => {
        this.assertPermission(id, granted, 'audio.resolver');
        if (provider && typeof provider.search === 'function' && String(provider.label || '').trim()) {
          entry.searchProviders.push(provider);
          this.emitStatusChange();
        }
      },
      registerAudioEffect: (handler: MeluneAudioEffectHandler) => {
        this.assertPermission(id, granted, 'audio.dsp');
        if (handler && typeof handler.getState === 'function' && typeof handler.setMode === 'function') {
          entry.audioEffectHandler = handler;
          this.emitStatusChange();
        }
      },
      registerLyricFilter: (filter: MeluneLyricFilter) => {
        this.assertPermission(id, granted, 'lyric.filter');
        entry.lyricFilters.push(filter);
      },
      registerLyricStyle: (preset: MeluneLyricStylePreset) => {
        this.assertPermission(id, granted, 'lyric.style');
        if (!preset?.id || !preset?.label) return;
        const idx = entry.lyricStyles.findIndex((item) => item.id === preset.id);
        if (idx >= 0) {
          entry.lyricStyles[idx] = { ...preset };
        } else {
          entry.lyricStyles.push({ ...preset });
        }
        this.emitStatusChange();
      },
      registerLandscapeStage: (preset: MeluneLandscapeStagePreset) => {
        this.assertPermission(id, granted, 'landscape.stage');
        if (!preset?.id || !preset?.label) return;
        const idx = entry.landscapeStages.findIndex((item) => item.id === preset.id);
        if (idx >= 0) {
          entry.landscapeStages[idx] = { ...preset };
        } else {
          entry.landscapeStages.push({ ...preset });
        }
        this.emitStatusChange();
      },
      clearLandscapeStages: () => {
        this.assertPermission(id, granted, 'landscape.stage');
        entry.landscapeStages = [];
        this.emitStatusChange();
      },
      registerMediaDownloader: (handler: MeluneMediaDownloader) => {
        this.assertPermission(id, granted, 'media.download');
        if (handler && typeof handler.enqueueTracks === 'function') {
          entry.mediaDownloader = handler;
          this.emitStatusChange();
        }
      },
      registerDeviceConnect: (handler: MeluneDeviceConnectProvider) => {
        this.assertPermission(id, granted, 'device.connect');
        entry.deviceConnect = handler || {};
        this.emitStatusChange();
      },
      registerPlayerAction: (action: Omit<MelunePlayerFooterAction, 'pluginId'>) => {
        this.assertPermission(id, granted, 'ui.panel');
        if (!action || !action.id || typeof action.onTap !== 'function') return;
        const cleanId = String(action.id).trim();
        const normalized: MelunePlayerFooterAction = {
          id: cleanId,
          pluginId: id,
          icon: action.icon || 'sparkles',
          label: String(action.label || '').trim() || id,
          isActive: action.isActive,
          onTap: action.onTap,
        };
        const existingIdx = entry.playerActions.findIndex((a) => a.id === cleanId);
        if (existingIdx >= 0) {
          entry.playerActions[existingIdx] = normalized;
        } else {
          entry.playerActions.push(normalized);
        }
        this.emitStatusChange();
      },
      registerPanel: (provider: MelunePanelProvider) => {
        this.assertPermission(id, granted, 'ui.panel');
        entry.panelProvider = provider;
      },
      onAppLaunch: (handler: () => Promise<void> | void) => {
        this.assertPermission(id, granted, 'lifecycle.launch');
        entry.launchHooks.push(handler);
      },
      onAuthLogin: (handler: (userid: string) => Promise<void> | void) => {
        this.assertPermission(id, granted, 'lifecycle.launch');
        entry.authLoginHooks.push(handler);
      },
    };

    try {
      const moduleBox: { exports: unknown } = { exports: {} };
      const definePlugin = (def: MelunePluginDefinition): MelunePluginDefinition => def;
      // Strict sandboxed factory: plugin receives ONLY explicit `melune` SDK & `module`/`exports`
      const factory = new Function(
        'module',
        'exports',
        'defineMelunePlugin',
        `"use strict";\n${installed.code}\nreturn module.exports;`,
      );
      const exported = factory(moduleBox, moduleBox.exports, definePlugin) as
        | MelunePluginDefinition
        | { default?: MelunePluginDefinition }
        | ((ctx: MelunePluginContext) => Promise<void> | void);

      let def: MelunePluginDefinition | null = null;
      if (typeof exported === 'function') {
        def = { setup: exported };
      } else if (exported && typeof exported === 'object') {
        if ('setup' in exported && typeof exported.setup === 'function') {
          def = exported as MelunePluginDefinition;
        } else if ('default' in exported && exported.default && typeof exported.default.setup === 'function') {
          def = exported.default;
        }
      }

      if (!def) {
        throw new Error('外掛入口未匯出有效的 setup(ctx) 函式');
      }

      entry.definition = def;
      await def.setup(ctx);
      entry.loadDurationMs = Math.max(0, Date.now() - loadStart);
      this.loaded.set(id, entry);
      this.appendLog(id, 'info', `已載入 v${installed.manifest.version}（耗時 ${entry.loadDurationMs}ms）`);
      this.emitStatusChange();
      this.emitPanelUpdate(id);
      return true;
    } catch (err: any) {
      this.recordLoadError(installed, err?.message || '外掛初始化失敗');
      return false;
    }
  }

  private recordLoadError(installed: InstalledMelunePlugin, message: string) {
    this.appendLog(installed.manifest.id, 'error', message);
    this.loaded.set(installed.manifest.id, {
      id: installed.manifest.id,
      installed,
      definition: { setup: () => {} },
      audioResolvers: [],
      searchProviders: [],
      lyricFilters: [],
      landscapeStages: [],
      lyricStyles: [],
      panelProvider: null,
      mediaDownloader: null,
      deviceConnect: null,
      audioEffectHandler: null,
      playerActions: [],
      downloadProgressUnsubs: [],
      launchHooks: [],
      authLoginHooks: [],
      trackChangeHooks: [],
      loadDurationMs: 0,
      lastError: message,
    });
    this.emitStatusChange();
  }

  async unloadPlugin(pluginId: string): Promise<void> {
    const existing = this.loaded.get(pluginId);
    if (!existing) return;
    this.loaded.delete(pluginId);
    if (existing.audioEffectHandler) {
      await this.resetVocalRemovalHost();
    }
    if (existing.deviceConnect && !this.hasDeviceConnect()) {
      try {
        await this.host.deactivateConnect?.();
      } catch {
        // non-fatal connect cleanup error
      }
    }
    for (const unsub of existing.downloadProgressUnsubs) {
      try {
        unsub();
      } catch {
        // ignore
      }
    }
    try {
      await existing.definition.teardown?.();
    } catch {
      // non-fatal teardown error
    }
    this.appendLog(pluginId, 'info', '擴充套件已解除安裝/停用');
    this.emitStatusChange();
  }

  async clearPluginData(pluginId: string): Promise<number> {
    const cleanId = String(pluginId || '').trim();
    if (!cleanId) return 0;
    const prefix = `ext.data.${cleanId}:`;
    const removed = await echoSystem.kvDeleteByPrefix(prefix);
    this.appendLog(cleanId, 'info', `已清理隔離儲存資料（共 ${removed} 項）`);
    const existing = this.loaded.get(cleanId);
    if (existing && !this.safeMode && existing.installed.enabled) {
      await this.loadPlugin(existing.installed);
    } else {
      this.emitPanelUpdate(cleanId);
      this.emitStatusChange();
    }
    return removed;
  }

  getPluginDiagnostics(pluginId: string): PluginRuntimeDiagnostics {
    const entry = this.loaded.get(pluginId);
    const logs = [...(this.pluginLogs.get(pluginId) || [])];
    if (!entry) {
      return {
        loaded: false,
        loadDurationMs: 0,
        hasPanel: false,
        hasAudioResolver: false,
        hasLyricFilter: false,
        hasLandscapeStage: false,
        hasLyricStyle: false,
        hasMediaDownloader: false,
        hasDeviceConnect: false,
        hasVocalRemover: false,
        hasLaunchHook: false,
        lastError: '',
        logs,
      };
    }
    return {
      loaded: !entry.lastError,
      loadDurationMs: entry.loadDurationMs,
      hasPanel: Boolean(entry.panelProvider),
      hasAudioResolver: entry.audioResolvers.length > 0,
      hasLyricFilter: entry.lyricFilters.length > 0,
      hasLandscapeStage: entry.landscapeStages.length > 0,
      hasLyricStyle: entry.lyricStyles.length > 0,
      hasMediaDownloader: Boolean(entry.mediaDownloader),
      hasDeviceConnect: Boolean(entry.deviceConnect),
      hasVocalRemover: Boolean(entry.audioEffectHandler),
      hasLaunchHook: entry.launchHooks.length > 0 || entry.authLoginHooks.length > 0,
      lastError: entry.lastError,
      logs,
    };
  }

  async unloadAll(): Promise<void> {
    const ids = Array.from(this.loaded.keys());
    for (const id of ids) {
      await this.unloadPlugin(id);
    }
  }

  getPluginRuntimeStatus(pluginId: string): {
    loaded: boolean;
    hasPanel: boolean;
    hasAudioResolver: boolean;
    hasLyricFilter: boolean;
    lastError: string;
  } {
    const entry = this.loaded.get(pluginId);
    if (!entry) {
      return { loaded: false, hasPanel: false, hasAudioResolver: false, hasLyricFilter: false, lastError: '' };
    }
    return {
      loaded: !entry.lastError,
      hasPanel: Boolean(entry.panelProvider),
      hasAudioResolver: entry.audioResolvers.length > 0,
      hasLyricFilter: entry.lyricFilters.length > 0,
      lastError: entry.lastError,
    };
  }

  // ---- Audio Resolver Host Hooks ----

  hasAudioResolvers(): boolean {
    if (this.safeMode) return false;
    for (const entry of this.loaded.values()) {
      if (!entry.lastError && entry.audioResolvers.length > 0) return true;
    }
    return false;
  }

  hasAudioResolver(pluginId?: string): boolean {
    if (this.safeMode) return false;
    if (!pluginId) return this.hasAudioResolvers();
    const entry = this.loaded.get(pluginId);
    return Boolean(entry && !entry.lastError && entry.audioResolvers.length > 0);
  }

  listAudioSourcePlugins(): Array<{ pluginId: string; label: string }> {
    if (this.safeMode) return [];
    const list: Array<{ pluginId: string; label: string }> = [];
    for (const entry of this.loaded.values()) {
      if (entry.lastError || entry.audioResolvers.length === 0) continue;
      list.push({
        pluginId: entry.id,
        label: entry.installed.manifest.name || entry.audioResolvers[0]?.label || entry.id,
      });
    }
    return list;
  }

  listSearchProviders(): Array<{ id: string; pluginId: string; label: string; badge?: string }> {
    if (this.safeMode) return [];
    const list: Array<{ id: string; pluginId: string; label: string; badge?: string }> = [];
    for (const entry of this.loaded.values()) {
      if (entry.lastError || entry.searchProviders.length === 0) continue;
      for (const sp of entry.searchProviders) {
        const providerId = String(sp.id || entry.id).trim();
        list.push({
          id: providerId,
          pluginId: entry.id,
          label: String(sp.label || entry.installed.manifest.name || entry.id).trim(),
          badge: sp.badge,
        });
      }
    }
    return list;
  }

  async searchViaProvider(
    providerId: string,
    query: string,
    page = 1,
    pageSize = 30,
  ): Promise<{ songs: Song[]; total: number }> {
    if (this.safeMode) return { songs: [], total: 0 };
    const cleanId = String(providerId || '').trim();
    const kw = String(query || '').trim();
    if (!cleanId || !kw) return { songs: [], total: 0 };
    for (const entry of this.loaded.values()) {
      if (entry.lastError || entry.searchProviders.length === 0) continue;
      for (const sp of entry.searchProviders) {
        const idMatch = String(sp.id || entry.id).trim() === cleanId || entry.id === cleanId;
        if (!idMatch) continue;
        try {
          const res = await sp.search(kw, page, pageSize);
          const rawSongs = Array.isArray(res?.songs) ? res.songs : [];
          const songs: Song[] = rawSongs.map((s) => ({
            ...s,
            sourcePluginId: s.sourcePluginId || entry.id,
          }));
          return { songs, total: Number(res?.total ?? songs.length) || songs.length };
        } catch (err: any) {
          this.appendLog(entry.id, 'warn', `擴充套件搜尋異常: ${err?.message || String(err || '未知錯誤')}`);
          return { songs: [], total: 0 };
        }
      }
    }
    return { songs: [], total: 0 };
  }

  private getOrderedAudioResolverEntries(priorityOrder?: string[]): LoadedPluginEntry[] {
    if (this.safeMode) return [];
    const active = Array.from(this.loaded.values()).filter((e) => !e.lastError && e.audioResolvers.length > 0);
    if (!priorityOrder || !priorityOrder.length) return active;
    const rank = new Map<string, number>();
    priorityOrder.forEach((pid, idx) => rank.set(pid, idx));
    return active.slice().sort((a, b) => {
      const ra = rank.has(a.id) ? rank.get(a.id)! : 9999;
      const rb = rank.has(b.id) ? rank.get(b.id)! : 9999;
      return ra - rb;
    });
  }

  private getActiveAudioResolvers(priorityOrder?: string[]): MeluneAudioResolverProvider[] {
    const list: MeluneAudioResolverProvider[] = [];
    for (const entry of this.getOrderedAudioResolverEntries(priorityOrder)) {
      list.push(...entry.audioResolvers);
    }
    return list;
  }

  async getPinnedAudio(song: Song): Promise<PinnedSource | null> {
    for (const resolver of this.getActiveAudioResolvers()) {
      if (!resolver.getPinned) continue;
      try {
        const pin = await resolver.getPinned(song);
        if (pin) return pin;
      } catch {
        // isolate plugin errors
      }
    }
    return null;
  }

  async pinAudioSource(
    song: Song,
    candidate: UnblockCandidate,
    resolvedUrl: string,
    headers?: Record<string, string>,
  ): Promise<void> {
    for (const resolver of this.getActiveAudioResolvers()) {
      if (!resolver.pin) continue;
      try {
        await resolver.pin(song, candidate, resolvedUrl, headers);
        return;
      } catch {
        // continue
      }
    }
  }

  async unpinAudioSource(song: Song): Promise<void> {
    for (const resolver of this.getActiveAudioResolvers()) {
      if (!resolver.unpin) continue;
      try {
        await resolver.unpin(song);
      } catch {
        // ignore
      }
    }
  }

  async scanAudioCandidates(song: Song, quality: AudioQuality): Promise<UnblockCandidate[]> {
    const resolvers = this.getActiveAudioResolvers();
    if (!resolvers.length) return [];
    const settled = await Promise.allSettled(resolvers.map((r) => r.searchCandidates(song, quality)));
    const merged: UnblockCandidate[] = [];
    for (const s of settled) {
      if (s.status === 'fulfilled' && Array.isArray(s.value)) {
        merged.push(...s.value);
      }
    }
    return merged.sort((a, b) => b.score - a.score).slice(0, 16);
  }

  async resolveAudioCandidate(
    candidate: UnblockCandidate,
    quality: AudioQuality,
    expectedDurationSec = 0,
  ): Promise<{ url: string; quality: AudioQuality; headers?: Record<string, string>; sourceTag?: string } | null> {
    for (const resolver of this.getActiveAudioResolvers()) {
      try {
        const res = await resolver.resolveCandidate(candidate, quality, expectedDurationSec);
        if (res?.url && /^https?:\/\//i.test(res.url)) return res;
      } catch {
        // try next resolver
      }
    }
    return null;
  }

  async resolveFallbackAudio(
    song: Song,
    quality: AudioQuality,
    options?: { priorityOrder?: string[]; onlyPluginId?: string },
  ): Promise<PluginResolvedAudio | null> {
    const resolvers = options?.onlyPluginId
      ? (this.loaded.get(options.onlyPluginId)?.lastError
          ? []
          : this.loaded.get(options.onlyPluginId)?.audioResolvers || [])
      : this.getActiveAudioResolvers(options?.priorityOrder);
    for (const resolver of resolvers) {
      try {
        const res = await resolver.resolveFallback(song, quality);
        if (res?.url && /^https?:\/\//i.test(res.url)) return res;
      } catch {
        // isolate resolver errors
      }
    }
    return null;
  }

  // ---- Lyric Filter Host Hooks ----

  async applyLyricFilters(lyrics: ParsedLyrics, song: Song): Promise<ParsedLyrics> {
    if (this.safeMode || !lyrics.lines.length) return lyrics;
    let current = lyrics;
    for (const entry of this.loaded.values()) {
      if (entry.lastError || !entry.lyricFilters.length) continue;
      for (const filter of entry.lyricFilters) {
        try {
          const next = await filter(current, song);
          if (next && Array.isArray(next.lines)) {
            current = next;
          }
        } catch {
          // isolate broken lyric filter
        }
      }
    }
    return current;
  }

  // ---- Declarative Landscape Stage & Lyric Style Extensions ----

  getRegisteredLandscapeStages(): Array<MeluneLandscapeStagePreset & { pluginId: string }> {
    if (this.safeMode) return [];
    const list: Array<MeluneLandscapeStagePreset & { pluginId: string }> = [];
    for (const entry of this.loaded.values()) {
      if (entry.lastError) continue;
      for (const stage of entry.landscapeStages) {
        list.push({ ...stage, pluginId: entry.id });
      }
    }
    return list;
  }

  getRegisteredLyricStyles(): Array<MeluneLyricStylePreset & { pluginId: string }> {
    if (this.safeMode) return [];
    const list: Array<MeluneLyricStylePreset & { pluginId: string }> = [];
    for (const entry of this.loaded.values()) {
      if (entry.lastError) continue;
      for (const style of entry.lyricStyles) {
        list.push({ ...style, pluginId: entry.id });
      }
    }
    return list;
  }

  hasLandscapeStagePreset(id?: string): boolean {
    const stages = this.getRegisteredLandscapeStages();
    if (!id) return stages.length > 0;
    return stages.some((s) => s.id === id);
  }

  hasLyricStylePreset(id?: string): boolean {
    const styles = this.getRegisteredLyricStyles();
    if (!id) return styles.length > 0;
    return styles.some((s) => s.id === id);
  }

  hasMediaDownloader(): boolean {
    if (this.safeMode) return false;
    for (const entry of this.loaded.values()) {
      if (!entry.lastError && entry.mediaDownloader) return true;
    }
    return false;
  }

  hasDeviceConnect(): boolean {
    if (this.safeMode) return false;
    for (const entry of this.loaded.values()) {
      if (!entry.lastError && entry.deviceConnect) return true;
    }
    return false;
  }

  hasPluginCapability(pluginId: string, capability: 'device.connect' | 'media.download'): boolean {
    if (this.safeMode) return false;
    const entry = this.loaded.get(pluginId);
    if (!entry || entry.lastError) return false;
    if (capability === 'device.connect') return Boolean(entry.deviceConnect);
    return Boolean(entry.mediaDownloader);
  }

  getNativeWorkbenchRoute(pluginId: string): string | null {
    if (this.safeMode) return null;
    const entry = this.loaded.get(pluginId);
    if (!entry || entry.lastError) return null;
    if (entry.deviceConnect && isDesktopUiMode()) {
      return '/desktop/connect';
    }
    if (entry.mediaDownloader && isDesktopUiMode()) {
      return '/desktop/downloads';
    }
    return null;
  }

  async enqueueMediaDownload(songs: Song[], meta?: { playlistName?: string }): Promise<boolean> {
    if (this.safeMode || !Array.isArray(songs) || !songs.length) return false;
    for (const entry of this.loaded.values()) {
      if (entry.lastError || !entry.mediaDownloader) continue;
      await entry.mediaDownloader.enqueueTracks(songs, meta);
      this.emitPanelUpdate(entry.id);
      this.emitStatusChange();
      return true;
    }
    return false;
  }

  hasAudioEffect(): boolean {
    if (this.safeMode) return false;
    for (const entry of this.loaded.values()) {
      if (!entry.lastError && entry.audioEffectHandler) return true;
    }
    return false;
  }

  getAudioEffectState(): MeluneAudioEffectState | null {
    if (this.safeMode) return null;
    for (const entry of this.loaded.values()) {
      if (entry.lastError || !entry.audioEffectHandler) continue;
      try {
        return entry.audioEffectHandler.getState();
      } catch {
        return null;
      }
    }
    return null;
  }

  async setAudioEffectMode(mode: MeluneKaraokeMode): Promise<boolean> {
    if (this.safeMode) return false;
    for (const entry of this.loaded.values()) {
      if (entry.lastError || !entry.audioEffectHandler) continue;
      await entry.audioEffectHandler.setMode(mode);
      this.emitPanelUpdate(entry.id);
      this.emitStatusChange();
      return true;
    }
    return false;
  }

  async setAudioEffectById(effectId: string): Promise<boolean> {
    if (this.safeMode) return false;
    for (const entry of this.loaded.values()) {
      if (entry.lastError || !entry.audioEffectHandler) continue;
      if (typeof entry.audioEffectHandler.setEffect === 'function') {
        await entry.audioEffectHandler.setEffect(effectId);
      } else {
        await entry.audioEffectHandler.setMode(effectId === 'off' ? 'off' : 'instrumental');
      }
      this.emitPanelUpdate(entry.id);
      this.emitStatusChange();
      return true;
    }
    return false;
  }

  async setAudioEffectStrength(strength: number): Promise<boolean> {
    if (this.safeMode) return false;
    const clamped = Math.max(0, Math.min(1, Number(strength)));
    for (const entry of this.loaded.values()) {
      if (entry.lastError || !entry.audioEffectHandler) continue;
      if (typeof entry.audioEffectHandler.setStrength === 'function') {
        await entry.audioEffectHandler.setStrength(clamped);
        this.emitPanelUpdate(entry.id);
        this.emitStatusChange();
        return true;
      }
    }
    return false;
  }

  async cycleAudioEffectMode(): Promise<boolean> {
    if (this.safeMode) return false;
    for (const entry of this.loaded.values()) {
      if (entry.lastError || !entry.audioEffectHandler) continue;
      await entry.audioEffectHandler.cycleMode();
      this.emitPanelUpdate(entry.id);
      this.emitStatusChange();
      return true;
    }
    return false;
  }

  getRegisteredPlayerActions(): Array<{
    id: string;
    pluginId: string;
    icon: MelunePlayerFooterIcon;
    label: string;
    active: boolean;
  }> {
    if (this.safeMode) return [];
    const out: Array<{
      id: string;
      pluginId: string;
      icon: MelunePlayerFooterIcon;
      label: string;
      active: boolean;
    }> = [];
    for (const entry of this.loaded.values()) {
      if (entry.lastError || !entry.playerActions.length) continue;
      for (const act of entry.playerActions) {
        let active = false;
        try {
          active = Boolean(act.isActive?.());
        } catch {
          active = false;
        }
        out.push({
          id: act.id,
          pluginId: entry.id,
          icon: act.icon,
          label: act.label,
          active,
        });
      }
    }
    return out;
  }

  async invokePlayerAction(pluginId: string, actionId: string): Promise<boolean> {
    if (this.safeMode) return false;
    const entry = this.loaded.get(pluginId);
    if (!entry || entry.lastError) return false;
    const target = entry.playerActions.find((a) => a.id === actionId);
    if (!target) return false;
    await target.onTap();
    this.emitStatusChange();
    return true;
  }

  // ---- Declarative UI Panel Host Hooks ----

  getPluginBadge(pluginId: string): MelunePanelBadge | null {
    if (this.safeMode) return null;
    const entry = this.loaded.get(pluginId);
    if (!entry || entry.lastError || !entry.panelProvider?.getBadge) return null;
    try {
      const badge = entry.panelProvider.getBadge();
      if (!badge || !badge.text) return null;
      return { text: String(badge.text).slice(0, 24), tone: badge.tone || 'muted' };
    } catch {
      return null;
    }
  }

  async renderPluginPanel(pluginId: string): Promise<MelunePanelView | null> {
    if (this.safeMode) return null;
    const entry = this.loaded.get(pluginId);
    if (!entry || entry.lastError || !entry.panelProvider) return null;
    try {
      return await entry.panelProvider.render();
    } catch (err: any) {
      entry.lastError = err?.message || '面板渲染異常';
      this.emitStatusChange();
      return null;
    }
  }

  async dispatchPluginAction(
    pluginId: string,
    action: string,
    payload?: Record<string, unknown>,
  ): Promise<void> {
    if (this.safeMode) return;
    const entry = this.loaded.get(pluginId);
    if (!entry || entry.lastError || !entry.panelProvider) return;
    try {
      this.appendLog(pluginId, 'info', `執行面板操作: ${action}`);
      await entry.panelProvider.onAction(action, payload);
      this.emitPanelUpdate(pluginId);
    } catch (err: any) {
      const msg = err?.message || '外掛執行失敗';
      this.appendLog(pluginId, 'error', `操作 ${action} 失敗: ${msg}`);
      this.host.showToast(msg);
    }
  }

  // ---- Lifecycle Host Hooks ----

  async runLaunchHooks(): Promise<void> {
    if (this.safeMode) return;
    for (const entry of this.loaded.values()) {
      if (entry.lastError) continue;
      for (const hook of entry.launchHooks) {
        try {
          await hook();
        } catch {
          // isolate launch hook failure
        }
      }
    }
  }

  async runAuthLoginHooks(userid: string): Promise<void> {
    if (this.safeMode) return;
    for (const entry of this.loaded.values()) {
      if (entry.lastError) continue;
      for (const hook of entry.authLoginHooks) {
        try {
          await hook(userid);
        } catch {
          // isolate auth hook failure
        }
      }
    }
  }

  notifyTrackChange(song: Song | null): void {
    if (this.safeMode) return;
    const summary: PluginTrackSummary | null = song
      ? {
          id: song.id,
          hash: song.hash,
          title: song.title,
          artist: song.artist,
          album: song.album,
          albumId: song.albumId,
          mixSongId: song.mixSongId,
          duration: song.duration,
        }
      : null;
    for (const entry of this.loaded.values()) {
      if (entry.lastError || !entry.trackChangeHooks.length) continue;
      for (const hook of entry.trackChangeHooks) {
        try {
          hook(summary);
        } catch {
          // isolate track hook errors
        }
      }
    }
  }
}

export const pluginRuntime = new MelunePluginRuntime();
