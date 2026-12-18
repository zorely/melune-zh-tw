import { defineStore } from 'pinia';
import { computed, ref } from 'vue';
import router from '@/router';
import type { Song } from '@/types/music';
import { echoPlayer } from '@/native/echoPlayer';
import { isDesktopRuntime } from '@/platform/runtime';
import { isPluginDesktopCompatible } from '@/desktop/desktopPlugins';
import { echoSystem } from '@/native/echoSystem';
import { compareSemver, FALLBACK_APP_VERSION } from '@/services/update/updateService';
import { useAccountsStore } from './accounts';
import { usePlayerStore } from './player';
import { usePlaylistsStore } from './playlists';
import { useSettingsStore } from './settings';
import { useUiStore } from './ui';
import {
  buildMelunePluginShareLink,
  normalizeRegistryUrl,
  parseMeluneExtensionDeepLink,
} from '@/services/plugins/deepLink';
import {
  downloadAndVerifyPluginBundle,
  fetchPluginRegistry,
  parseLocalPluginBundleJson,
  validatePluginManifest,
} from '@/services/plugins/registryClient';
import { isDesktopUiMode } from '@/platform/runtime';
import { useConnectStore } from '@/services/sync/meluneConnectService';
import { executeFullWebDavSync, executeLanStatsSync } from '@/services/sync/meluneSyncRunner';
import { pluginRuntime } from '@/services/plugins/pluginRuntime';
import {
  BUILTIN_LOCAL_MUSIC_ID,
  ensureBuiltinLocalMusic,
  isBuiltinPluginId,
} from '@/services/plugins/builtin/builtinLocalMusic';
import { withStoreTimeout } from '@/services/plugins/storeCatalog';
import {
  DEFAULT_PLUGIN_REGISTRY_ID,
  DEFAULT_PLUGIN_REGISTRY_URL,
  BROKEN_DEFAULT_PLUGIN_REGISTRY_URL,
  BROKEN_DEFAULT_PLUGIN_REGISTRY_ID,
  LEGACY_PLUGIN_REGISTRY_ID,
  LEGACY_PLUGIN_REGISTRY_REPO,
  DEFAULT_PLUGIN_REGISTRY_REPO,
  type InstalledMelunePlugin,
  type MeluneAudioEffectState,
  type MeluneKaraokeMode,
  type MelunePanelBadge,
  type MelunePlayerFooterIcon,
  type MelunePluginManifest,
  type MelunePluginPresentation,
  type SavedPluginRegistry,
} from '@/services/plugins/types';

const REGISTRIES_KEY = 'plugins.registries.v1';
const INSTALLED_KEY = 'plugins.installed.v1';
const SAFE_MODE_KEY = 'plugins.safemode.v1';
const META_KEY = 'plugins.meta.v1';
const DEFAULT_STALE_TTL_MS = 15 * 60_000;

interface PluginsMetaRecord {
  defaultRegistryDismissed?: boolean;
  pinnedIds?: string[];
  libraryPinnedIds?: string[];
  libraryDismissedIds?: string[];
  hiddenPlayerShortcutIds?: string[];
  developerMode?: boolean;
  lastAutoSyncAt?: number;
}

const LEGACY_PAGE_PLUGIN_IDS = new Set([
  'melune-local-music',
  'melune-song-download',
  'melune-playlist-import',
]);

const DEFAULT_LIBRARY_PLUGIN_IDS = new Set([
  'melune-local-music',
  'melune-song-download',
]);

// Plugins superseded by built-in features and automatically pruned on upgrade
const RETIRED_PLUGIN_IDS = new Set([
  'melune-sleep-timer',
  'melune-karaoke',
]);

function isDefaultLibraryPlugin(item: InstalledMelunePlugin): boolean {
  if (item.manifest.entrySurface === 'library') return true;
  if (item.manifest.entrySurface === 'home' || item.manifest.entrySurface === 'none') return false;
  return DEFAULT_LIBRARY_PLUGIN_IDS.has(item.manifest.id);
}

export interface PluginInstallReview {
  manifest: MelunePluginManifest;
  registryUrl?: string;
  registryName?: string;
  isUpdate: boolean;
}

export interface PluginUpdateCandidate {
  manifest: MelunePluginManifest;
  registryUrl: string;
  registryName: string;
  isHotfixSameVersion: boolean;
}

/**
 * 擴充套件地址遷移：商店伺服器改放使用者自己的 GitHub
 * （zorely/miyin 的 plugins 分支）。舊存檔裡的上游來源地址與
 * 1.0.0 誤改的地址，一律遷移到自家伺服器；套件清單與已安裝
 * 套件全部保留。App 本身的 repo 連結不經此函式處理。
 */
export function migrateLegacyGithubPluginUrl(url: string): string {
  if (!url) return url;
  return url
    .replace(
      /raw\.githubusercontent\.com\/(?:HaydenXue|xhd2005)\/melune-plugins\/main\/(melune-(?:desktop-)?registry\.json)/gi,
      `raw.githubusercontent.com/${DEFAULT_PLUGIN_REGISTRY_REPO}/plugins/$1`,
    )
    .replace(
      /raw\.githubusercontent\.com\/(?:HaydenXue|xhd2005)\/melune-plugins\/main\/plugins\//gi,
      `raw.githubusercontent.com/${DEFAULT_PLUGIN_REGISTRY_REPO}/plugins/plugins/`,
    )
    .replace(
      /raw\.githubusercontent\.com\/zorely\/(?:melune-zh-tw|miyin)\/(?:main|plugins)\/(melune-(?:desktop-)?registry\.json)/gi,
      `raw.githubusercontent.com/${DEFAULT_PLUGIN_REGISTRY_REPO}/plugins/$1`,
    )
    .replace(
      /raw\.githubusercontent\.com\/zorely\/(?:melune-zh-tw|miyin)\/(?:main|plugins)\/plugins\//gi,
      `raw.githubusercontent.com/${DEFAULT_PLUGIN_REGISTRY_REPO}/plugins/plugins/`,
    )
    .replace(
      /jsdelivr\.net\/gh\/(?:HaydenXue|xhd2005)\/melune-plugins@[^/]+\/(melune-(?:desktop-)?registry\.json)/gi,
      `jsdelivr.net/gh/${DEFAULT_PLUGIN_REGISTRY_REPO}@plugins/$1`,
    )
    .replace(
      /jsdelivr\.net\/gh\/(?:HaydenXue|xhd2005)\/melune-plugins@[^/]+\/plugins\//gi,
      `jsdelivr.net/gh/${DEFAULT_PLUGIN_REGISTRY_REPO}@plugins/plugins/`,
    );
}

export function isDefaultRegistryEntry(reg: Pick<SavedPluginRegistry, 'id' | 'url'>): boolean {
  const normalizedUrl = migrateLegacyGithubPluginUrl(reg.url || '');
  return (
    reg.id === DEFAULT_PLUGIN_REGISTRY_ID ||
    reg.id === BROKEN_DEFAULT_PLUGIN_REGISTRY_ID ||
    reg.id === LEGACY_PLUGIN_REGISTRY_ID ||
    reg.id === 'haydenxue-melune-desktop-plugins' ||
    reg.id === 'xhd2005-melune-desktop-plugins' ||
    normalizedUrl === DEFAULT_PLUGIN_REGISTRY_URL ||
    normalizedUrl === BROKEN_DEFAULT_PLUGIN_REGISTRY_URL ||
    normalizedUrl.endsWith('/melune-desktop-registry.json')
  );
}

export const usePluginsStore = defineStore('plugins', () => {
  const registries = ref<SavedPluginRegistry[]>([]);
  const installed = ref<InstalledMelunePlugin[]>([]);
  const safeMode = ref(false);
  const developerMode = ref(false);
  const busy = ref(false);
  const syncingRegistryUrl = ref('');
  const checkingSinglePluginId = ref('');
  const updatingAll = ref(false);
  const installingId = ref('');
  const activePanelPluginId = ref('');
  const detailPluginId = ref('');
  const detailMode = ref<'panel' | 'manage'>('panel');
  const detailCanReturnToPanel = ref(false);
  const hubSubTab = ref<'installed' | 'store'>('installed');
  const hubScrollTop = ref<number>(0);
  const pendingReturnToHub = ref<boolean>(false);
  const pendingReturnTab = ref<'profile' | 'plugins' | 'settings'>('plugins');
  const hiddenPlayerShortcutIds = ref<string[]>([]);
  const pendingReview = ref<PluginInstallReview | null>(null);
  const defaultRegistryDismissed = ref(false);
  const defaultLoading = ref(false);
  const defaultLoadError = ref('');
  const pinnedIds = ref<string[]>([]);
  const libraryPinnedIds = ref<string[]>([]);
  const libraryDismissedIds = ref<string[]>([]);
  const lastAutoSyncAt = ref(0);
  const runtimeTick = ref(0);

  let hydrated = false;
  let unsubStatus: (() => void) | null = null;
  let unsubPanel: (() => void) | null = null;
  let appVersionCache = FALLBACK_APP_VERSION;
  let defaultFetchPromise: Promise<boolean> | null = null;
  let staleSyncPromise: Promise<void> | null = null;

  function bindHostBridge() {
    const accounts = useAccountsStore();
    const player = usePlayerStore();
    const playlistsStore = usePlaylistsStore();
    const settingsStore = useSettingsStore();
    const ui = useUiStore();

    const toPluginPlaylist = (p: {
      id: string;
      listId?: string;
      globalCollectionId: string;
      name: string;
      trackCount: number;
      isFavorite?: boolean;
      isOwner?: boolean;
      isPrivate?: boolean;
    }) => ({
      id: p.id,
      listId: p.listId,
      globalCollectionId: p.globalCollectionId,
      name: p.name,
      trackCount: p.trackCount,
      isFavorite: p.isFavorite,
      isOwner: p.isOwner,
      isPrivate: p.isPrivate,
    });

    pluginRuntime.setHostBridge({
      getAppVersion: () => appVersionCache,
      getActiveAccount: () => {
        const a = accounts.activeAccount;
        if (!a) return null;
        return {
          userid: a.userid,
          nickname: a.nickname,
          avatar: a.avatar,
          isVip: Boolean(a.isVip || a.tvipEndTime),
          tvipEndTime: a.tvipEndTime,
          vipEndTime: a.vipEndTime,
        };
      },
      listAccounts: () =>
        accounts.accounts.map((a) => ({
          userid: a.userid,
          nickname: a.nickname,
          avatar: a.avatar,
          isVip: Boolean(a.isVip || a.tvipEndTime),
          tvipEndTime: a.tvipEndTime,
          vipEndTime: a.vipEndTime,
        })),
      getAuthForUser: (userid?: string) => {
        const target = userid
          ? accounts.accounts.find((a) => a.userid === String(userid))
          : accounts.activeAccount;
        if (!target?.token) return null;
        return { token: target.token, userid: target.userid, t1: target.t1 };
      },
      refreshAccount: async (userid?: string) => {
        const targetId = userid || accounts.activeAccount?.userid;
        if (targetId) {
          await accounts.refreshAccountProfile(targetId);
        }
      },
      showToast: (msg: string, durationMs?: number) => {
        ui.showToast(msg, durationMs);
      },
      getCurrentTrack: () => {
        const s = player.currentSong;
        if (!s) return null;
        return {
          id: s.id,
          hash: s.hash,
          title: s.title,
          artist: s.artist,
          album: s.album,
          albumId: s.albumId,
          mixSongId: s.mixSongId,
          duration: s.duration,
        };
      },
      isPlaying: () => Boolean(player.isPlaying),
      pausePlayback: async () => {
        await player.togglePlay(false);
      },
      playTracks: async (tracks, startIndex = 0) => {
        if (!tracks.length) return;
        await player.playQueue(tracks, startIndex);
      },
      favoriteTrack: async (song) => {
        if (!song?.hash) return false;
        const key = song.hash.toLowerCase();
        if (player.favoriteHashes.has(key)) {
          ui.showToast('已在“我喜歡”播放清單中');
          return true;
        }
        await player.toggleFavorite(song);
        return player.favoriteHashes.has(key);
      },
      listUserPlaylists: async () => {
        const list = await playlistsStore.fetchPlaylists(false);
        return list.map(toPluginPlaylist);
      },
      createUserPlaylist: async (name: string, isPrivate = false) => {
        if (!accounts.isLoggedIn) {
          throw new Error('請先登入酷狗帳號後再新建雲端播放清單');
        }
        const created = await playlistsStore.createPlaylist({ name, isPrivate });
        return created ? toPluginPlaylist(created) : null;
      },
      addTracksToUserPlaylist: async (listId: string, tracks) => {
        if (!accounts.isLoggedIn) {
          throw new Error('請先登入酷狗帳號後再寫入雲端播放清單');
        }
        const target =
          playlistsStore.findById(listId) ||
          ({
            id: listId,
            listId,
            globalCollectionId: '',
            name: '',
            coverUrl: '',
            trackCount: 0,
            isOwner: true,
          });
        return playlistsStore.addSongsToPlaylist(target, tracks);
      },
      refreshUserPlaylists: async () => {
        const list = await playlistsStore.fetchPlaylists(true);
        return list.map(toPluginPlaylist);
      },
      checkLocalAudioPermission: () => echoSystem.checkLocalAudioPermission(),
      requestLocalAudioPermission: () => echoSystem.requestLocalAudioPermission(),
      pickLocalAudioFolder: () => echoSystem.pickLocalAudioFolder(),
      scanLocalAudio: (opts) => echoSystem.scanLocalAudio(opts),
      downloadAudioFile: (opts) => echoSystem.downloadAudioFile(opts),
      cancelAudioDownload: (taskId) => echoSystem.cancelAudioDownload(taskId),
      onAudioDownloadProgress: (cb) => echoSystem.onAudioDownloadProgress(cb),
      getLyricStyle: () => settingsStore.lyricRenderMode,
      setLyricStyle: (styleId: string) => {
        if (styleId === 'karaoke' || styleId === 'line') {
          settingsStore.lyricRenderMode = styleId;
        } else {
          settingsStore.lyricRenderMode = 'karaoke';
        }
      },
      getLandscapeStage: () => settingsStore.landscapeDefaultMode,
      setLandscapeStage: (stageId: string) => {
        if (stageId === 'studio' || stageId === 'mosaic' || stageId === 'coverflow') {
          settingsStore.landscapeDefaultMode = stageId;
        }
      },
      previewLandscapeStage: (stageId: string) => {
        if (!hasLandscapeCapability.value) {
          ui.showToast('請先啟用支援橫屏舞台的擴充套件（如封面視界）');
          return false;
        }
        if (!player.currentSong) {
          ui.showToast('請先播放一首歌曲再進入橫屏體驗');
          return false;
        }
        detailPluginId.value = '';
        clearPendingReturnToHub();
        ui.accountSheetOpen = false;
        const targetStage = stageId === 'mosaic' || stageId === 'coverflow' ? stageId : 'studio';
        ui.openNowPlayingLandscape(targetStage);
        return true;
      },
      openPortraitCoverWall: (tab?: 'playlists' | 'albums' | 'artists' | 'queue') => {
        detailPluginId.value = '';
        detailCanReturnToPanel.value = false;
        clearPendingReturnToHub();
        ui.accountSheetOpen = false;
        const safeTab =
          tab === 'playlists' || tab === 'albums' || tab === 'artists' || tab === 'queue' ? tab : 'albums';
        ui.openPortraitCoverWall(safeTab);
        return true;
      },
      setVocalRemovalConfig: (config) => echoPlayer.setVocalRemovalConfig(config),
      swapTrackVariantStream: (opts) => echoPlayer.swapTrackVariantStream(opts),
      selectVariantAudioTrack: (audioTrackIndex, variantId) =>
        echoPlayer.selectVariantAudioTrack({ audioTrackIndex, variantId }),
      restoreOriginalTrackStream: () => echoPlayer.restoreOriginalTrackStream(),
      getTrackVariantStatus: () => echoPlayer.getTrackVariantStatus(),
      openPlaylist: (playlistId: string) => {
        const cleanId = String(playlistId || '').trim();
        if (!cleanId) return;
        detailPluginId.value = '';
        clearPendingReturnToHub();
        detailCanReturnToPanel.value = false;
        ui.accountSheetOpen = false;
        void router.push(`/playlist/${encodeURIComponent(cleanId)}`);
      },
      openPluginPanel: (pluginId: string) => {
        if (!pluginId) return;
        openPlugin(pluginId);
      },
      openHostWorkbench: (target: 'downloads' | 'connect') => {
        detailPluginId.value = '';
        detailCanReturnToPanel.value = false;
        clearPendingReturnToHub();
        if (target === 'connect') {
          if (isDesktopUiMode()) {
            ui.accountSheetOpen = false;
            void router.push('/desktop/connect');
          } else {
            const connectPlugin = installed.value.find(
              (item) => item.enabled && pluginRuntime.hasPluginCapability(item.manifest.id, 'device.connect'),
            );
            if (connectPlugin) {
              detailMode.value = 'panel';
              detailCanReturnToPanel.value = false;
              detailPluginId.value = connectPlugin.manifest.id;
            } else {
              activePanelPluginId.value = '';
              ui.openConnectSheet();
            }
          }
        } else if (isDesktopUiMode()) {
          ui.accountSheetOpen = false;
          void router.push('/desktop/downloads');
        }
      },
      activateConnect: async () => {
        const connect = useConnectStore();
        await connect.hydrateConfig();
        if (isDesktopUiMode()) {
          await connect.setDiscoveryEnabled(true);
        } else {
          await connect.startMobileAutoSynergy(() => accounts.activeAccount?.userid);
        }
      },
      deactivateConnect: async () => {
        const connect = useConnectStore();
        if (isDesktopUiMode()) {
          await connect.deactivatePcConnectHost();
        } else {
          connect.stopMobileAutoSynergy();
        }
      },
      getConnectStatus: () => {
        const connect = useConnectStore();
        return {
          running: Boolean(connect.hostInfo.running),
          hostIp: connect.hostInfo.hostIp || '127.0.0.1',
          port: connect.hostInfo.port || 43828,
          pin: connect.hostInfo.pin || '',
          connectedCount: connect.hostInfo.connectedClients.length,
          discoveredCount: connect.discoveredHosts.length,
          activeRemoteName: connect.activeRemoteHost?.deviceName || '',
          webdavEnabled: Boolean(connect.webdavConfig.enabled),
          lastSyncSummary: connect.webdavConfig.lastSyncSummary || '',
        };
      },
      syncLanStatsNow: () => executeLanStatsSync(),
      syncWebDavFullNow: () => executeFullWebDavSync(),
      scanQrCode: () => echoSystem.scanQrCode(),
      getPlayerShortcutVisible: (pluginId: string) => isPlayerShortcutVisible(pluginId),
      setPlayerShortcutVisible: (pluginId: string, visible: boolean) => {
        void setPlayerShortcutVisible(pluginId, visible);
      },
    });
  }

  async function persistMeta() {
    const record: PluginsMetaRecord = {
      defaultRegistryDismissed: defaultRegistryDismissed.value,
      pinnedIds: [...pinnedIds.value],
      libraryPinnedIds: [...libraryPinnedIds.value],
      libraryDismissedIds: [...libraryDismissedIds.value],
      hiddenPlayerShortcutIds: [...hiddenPlayerShortcutIds.value],
      developerMode: developerMode.value,
      lastAutoSyncAt: lastAutoSyncAt.value,
    };
    await echoSystem.kvSetJson(META_KEY, record);
  }

  const enabledCount = computed(() => {
    void runtimeTick.value;
    if (safeMode.value) return 0;
    return installed.value.filter((p) => p.enabled).length;
  });

  const hasAudioResolverPlugin = computed(() => {
    void runtimeTick.value;
    return pluginRuntime.hasAudioResolvers();
  });

  const registeredLandscapeStages = computed(() => {
    void runtimeTick.value;
    return pluginRuntime.getRegisteredLandscapeStages();
  });

  // Legacy v2.x melune-folia registered only 'mosaic': smoothly synthesize studio & coverflow until updated to v3.0.0
  const effectiveLandscapeStages = computed(() => {
    const raw = registeredLandscapeStages.value;
    const foliaLegacy = installed.value.some(
      (p) => p.manifest.id === 'melune-folia' && p.enabled && compareSemver(p.manifest.version, '3.0.0') < 0,
    );
    if (!foliaLegacy || !raw.length) return raw;
    const result = [...raw];
    if (!result.some((s) => s.id === 'studio' || s.engine === 'landscape-studio')) {
      result.unshift({
        id: 'studio',
        pluginId: 'melune-folia',
        label: '沉浸工作臺',
        shortLabel: '沉浸台',
        engine: 'landscape-studio',
        opaque: false,
      });
    }
    if (!result.some((s) => s.id === 'coverflow' || s.engine === 'coverflow-3d')) {
      result.push({
        id: 'coverflow',
        pluginId: 'melune-folia',
        label: '3D 封面牆',
        shortLabel: '3D 封面',
        engine: 'coverflow-3d',
        opaque: false,
      });
    }
    return result;
  });

  const hasLandscapeCapability = computed(() => effectiveLandscapeStages.value.length > 0);

  const hasPortraitCoverWall = computed(() =>
    effectiveLandscapeStages.value.some(
      (s) => s.supportsPortraitWall || s.id === 'mosaic' || s.engine === 'folia-canvas-mosaic',
    ),
  );

  const hasMediaDownloader = computed(() => {
    void runtimeTick.value;
    return pluginRuntime.hasMediaDownloader();
  });

  const hasDeviceConnectCapability = computed(() => {
    void runtimeTick.value;
    return !safeMode.value && pluginRuntime.hasDeviceConnect();
  });

  const hasDesktopDownloadCapability = computed(() => {
    void runtimeTick.value;
    return !safeMode.value && pluginRuntime.hasMediaDownloader();
  });

  function hasPluginCapability(pluginId: string, cap: 'device.connect' | 'media.download'): boolean {
    void runtimeTick.value;
    return pluginRuntime.hasPluginCapability(pluginId, cap);
  }

  function getPluginWorkbenchRoute(pluginId: string): string | null {
    void runtimeTick.value;
    return pluginRuntime.getNativeWorkbenchRoute(pluginId);
  }

  async function enqueueMediaDownload(songs: Song[], playlistName?: string): Promise<boolean> {
    if (safeMode.value || !Array.isArray(songs) || !songs.length) return false;
    return pluginRuntime.enqueueMediaDownload(songs, playlistName ? { playlistName } : undefined);
  }

  const hasKaraokeCapability = computed(() => {
    void runtimeTick.value;
    return !safeMode.value && pluginRuntime.hasAudioEffect();
  });

  const karaokeState = computed<MeluneAudioEffectState | null>(() => {
    void runtimeTick.value;
    if (safeMode.value) return null;
    return pluginRuntime.getAudioEffectState();
  });

  async function setKaraokeMode(mode: MeluneKaraokeMode): Promise<boolean> {
    if (safeMode.value) return false;
    const ok = await pluginRuntime.setAudioEffectMode(mode);
    runtimeTick.value += 1;
    return ok;
  }

  async function setKaraokeEffect(effectId: string): Promise<boolean> {
    if (safeMode.value) return false;
    const ok = await pluginRuntime.setAudioEffectById(effectId);
    runtimeTick.value += 1;
    return ok;
  }

  async function setKaraokeStrength(strengthPctOrRatio: number): Promise<boolean> {
    if (safeMode.value) return false;
    const ratio = strengthPctOrRatio > 1 ? strengthPctOrRatio / 100 : strengthPctOrRatio;
    const ok = await pluginRuntime.setAudioEffectStrength(Math.max(0.1, Math.min(1, ratio)));
    runtimeTick.value += 1;
    return ok;
  }

  async function cycleKaraokeMode(): Promise<boolean> {
    if (safeMode.value) return false;
    const ok = await pluginRuntime.cycleAudioEffectMode();
    runtimeTick.value += 1;
    return ok;
  }

  const MAX_FOOTER_PLUGIN_ACTIONS = 2;

  interface ResolvedPlayerFooterAction {
    id: string;
    pluginId: string;
    icon: MelunePlayerFooterIcon;
    label: string;
    active: boolean;
    synthetic?: boolean;
  }

  const playerFooterActions = computed<ResolvedPlayerFooterAction[]>(() => {
    void runtimeTick.value;
    if (safeMode.value) return [];
    const list: ResolvedPlayerFooterAction[] = [];
    for (const item of pluginRuntime.getRegisteredPlayerActions()) {
      if (!isPlayerShortcutVisible(item.pluginId)) continue;
      list.push(item);
    }
    if (
      hasAudioResolverPlugin.value &&
      isPlayerShortcutVisible('melune-smart-unblock') &&
      !list.some((item) => item.pluginId === 'melune-smart-unblock')
    ) {
      list.push({
        id: 'unblock',
        pluginId: 'melune-smart-unblock',
        icon: 'sparkles',
        label: '音源匹配',
        active: false,
        synthetic: true,
      });
    }
    return list.slice(0, MAX_FOOTER_PLUGIN_ACTIONS);
  });

  async function triggerPlayerFooterAction(act: ResolvedPlayerFooterAction): Promise<void> {
    if (!act) return;
    if (act.synthetic && act.pluginId === 'melune-smart-unblock') {
      const song = usePlayerStore().currentSong;
      if (song) {
        useUiStore().unblockModalSong = song;
      }
      return;
    }
    await pluginRuntime.invokePlayerAction(act.pluginId, act.id);
    runtimeTick.value += 1;
  }

  const registeredLyricStyles = computed(() => {
    void runtimeTick.value;
    return pluginRuntime.getRegisteredLyricStyles();
  });

  const audioSourcePlugins = computed(() => {
    void runtimeTick.value;
    if (safeMode.value) return [];
    return pluginRuntime.listAudioSourcePlugins();
  });

  const searchProviders = computed(() => {
    void runtimeTick.value;
    if (safeMode.value) return [];
    return pluginRuntime.listSearchProviders();
  });

  async function searchViaProvider(providerId: string, query: string, page = 1, pageSize = 30) {
    if (safeMode.value) return { songs: [], total: 0 };
    return pluginRuntime.searchViaProvider(providerId, query, page, pageSize);
  }

  function hasLandscapeStagePreset(id?: string): boolean {
    void runtimeTick.value;
    return pluginRuntime.hasLandscapeStagePreset(id);
  }

  function hasLyricStylePreset(id?: string): boolean {
    void runtimeTick.value;
    return pluginRuntime.hasLyricStylePreset(id);
  }

  const hasDefaultRegistry = computed(() => registries.value.some((r) => isDefaultRegistryEntry(r)));

  const detailPlugin = computed(() => {
    if (!detailPluginId.value) return null;
    return installed.value.find((p) => p.manifest.id === detailPluginId.value) || null;
  });

  // 1.0.0 正式版：擴充套件安裝版本限制全部取消，任何套件都可安裝。
  function isAppVersionCompatible(
    _manifest: Pick<MelunePluginManifest, 'minAppVersion'>,
  ): boolean {
    return true;
  }

  /**
   * Independent OTA update detector:
   * Detects BOTH semantic version upgrades AND same-version SHA-256 hotfix updates.
   */
  function getAvailableUpdate(pluginId: string): PluginUpdateCandidate | null {
    // 本地音樂已內建固定，商店版本不視為更新、不重複安裝。
    if (isBuiltinPluginId(pluginId)) return null;
    const local = installed.value.find((p) => p.manifest.id === pluginId);
    if (!local) return null;
    let best: PluginUpdateCandidate | null = null;
    for (const reg of registries.value) {
      const candidate = reg.plugins.find((p) => p.id === pluginId);
      if (!candidate) continue;
      const cmp = compareSemver(candidate.version, local.manifest.version);
      const hotfixSameVersion =
        cmp === 0 && candidate.sha256.toLowerCase() !== local.manifest.sha256.toLowerCase();
      if (cmp > 0 || hotfixSameVersion) {
        if (
          !best ||
          compareSemver(candidate.version, best.manifest.version) > 0 ||
          (compareSemver(candidate.version, best.manifest.version) === 0 && !best.isHotfixSameVersion)
        ) {
          best = {
            manifest: candidate,
            registryUrl: reg.url,
            registryName: reg.name,
            isHotfixSameVersion: hotfixSameVersion,
          };
        }
      }
    }
    return best;
  }

  const availableUpdatesCount = computed(() => {
    void runtimeTick.value;
    let count = 0;
    for (const item of installed.value) {
      if (getAvailableUpdate(item.manifest.id)) count += 1;
    }
    return count;
  });

  const pinnedPanelPlugins = computed(() => {
    void runtimeTick.value;
    if (safeMode.value || !pinnedIds.value.length) return [];
    const out: InstalledMelunePlugin[] = [];
    for (const id of pinnedIds.value) {
      const item = installed.value.find((p) => p.manifest.id === id && p.enabled);
      if (item) out.push(item);
    }
    return out;
  });

  function isPinned(pluginId: string): boolean {
    return pinnedIds.value.includes(pluginId);
  }

  async function togglePinPlugin(pluginId: string): Promise<boolean> {
    const idx = pinnedIds.value.indexOf(pluginId);
    let nextPinned = false;
    if (idx >= 0) {
      pinnedIds.value.splice(idx, 1);
      nextPinned = false;
    } else {
      pinnedIds.value.push(pluginId);
      nextPinned = true;
    }
    await persistMeta();
    return nextPinned;
  }

  function isPlayerShortcutVisible(pluginId: string): boolean {
    void runtimeTick.value;
    return !hiddenPlayerShortcutIds.value.includes(pluginId);
  }

  async function setPlayerShortcutVisible(pluginId: string, visible: boolean): Promise<boolean> {
    const cleanId = String(pluginId || '').trim();
    if (!cleanId) return true;
    const currentlyVisible = !hiddenPlayerShortcutIds.value.includes(cleanId);
    const nextVisible = Boolean(visible);
    if (currentlyVisible !== nextVisible) {
      if (nextVisible) {
        hiddenPlayerShortcutIds.value = hiddenPlayerShortcutIds.value.filter((id) => id !== cleanId);
      } else {
        hiddenPlayerShortcutIds.value = [...hiddenPlayerShortcutIds.value, cleanId];
      }
      runtimeTick.value += 1;
      await persistMeta();
    }
    return nextVisible;
  }

  async function togglePlayerShortcutVisible(pluginId: string): Promise<boolean> {
    return setPlayerShortcutVisible(pluginId, !isPlayerShortcutVisible(pluginId));
  }

  const libraryPanelPlugins = computed(() => {
    void runtimeTick.value;
    if (safeMode.value || !libraryPinnedIds.value.length) return [];
    const out: InstalledMelunePlugin[] = [];
    for (const id of libraryPinnedIds.value) {
      const item = installed.value.find((p) => p.manifest.id === id && p.enabled);
      if (item && pluginRuntime.getPluginRuntimeStatus(id).hasPanel) {
        out.push(item);
      }
    }
    return out;
  });

  function isLibraryPinned(pluginId: string): boolean {
    return libraryPinnedIds.value.includes(pluginId);
  }

  async function toggleLibraryPinPlugin(pluginId: string): Promise<boolean> {
    if (isBuiltinPluginId(pluginId)) return true; // 內建固定釘在曲庫
    const idx = libraryPinnedIds.value.indexOf(pluginId);
    let nextPinned = false;
    if (idx >= 0) {
      libraryPinnedIds.value.splice(idx, 1);
      if (!libraryDismissedIds.value.includes(pluginId)) {
        libraryDismissedIds.value.push(pluginId);
      }
      nextPinned = false;
    } else {
      libraryPinnedIds.value.push(pluginId);
      libraryDismissedIds.value = libraryDismissedIds.value.filter((id) => id !== pluginId);
      nextPinned = true;
    }
    await persistMeta();
    return nextPinned;
  }

  async function setDeveloperMode(enabled: boolean) {
    developerMode.value = Boolean(enabled);
    await persistMeta();
  }

  async function persistAll() {
    await Promise.all([
      echoSystem.kvSetJson(REGISTRIES_KEY, registries.value),
      echoSystem.kvSetJson(INSTALLED_KEY, installed.value),
      echoSystem.kvSetJson(SAFE_MODE_KEY, { enabled: safeMode.value }),
      persistMeta(),
    ]);
  }

  async function hydrate(appVersion = FALLBACK_APP_VERSION) {
    appVersionCache = appVersion || FALLBACK_APP_VERSION;
    bindHostBridge();
    if (!unsubStatus) {
      unsubStatus = pluginRuntime.subscribeStatus(() => {
        runtimeTick.value += 1;
      });
    }
    if (!unsubPanel) {
      unsubPanel = pluginRuntime.subscribePanelUpdates(() => {
        runtimeTick.value += 1;
      });
    }

    const [savedRegs, savedInstalled, savedSafe, savedMeta] = await Promise.all([
      echoSystem.kvGetJson<SavedPluginRegistry[]>(REGISTRIES_KEY, []),
      echoSystem.kvGetJson<InstalledMelunePlugin[]>(INSTALLED_KEY, []),
      echoSystem.kvGetJson<{ enabled?: boolean }>(SAFE_MODE_KEY, { enabled: false }),
      echoSystem.kvGetJson<PluginsMetaRecord>(META_KEY, {}),
    ]);

    // Strictly decoupled from App updates: NEVER overwrite or reset user's installed plugins or data!
    // Only auto-prune explicitly retired plugins superseded by core features (e.g. melune-sleep-timer).
    const rawInstalled = Array.isArray(savedInstalled) ? savedInstalled : [];
    const removedRetiredIds = rawInstalled
      .filter((p) => RETIRED_PLUGIN_IDS.has(p.manifest.id))
      .map((p) => p.manifest.id);
    let migratedLegacyUrls = false;
    const migratedRegs = (Array.isArray(savedRegs) ? savedRegs : []).map((reg) => {
      const nextUrl = migrateLegacyGithubPluginUrl(reg.url);
      const nextHome = reg.homepage ? migrateLegacyGithubPluginUrl(reg.homepage) : reg.homepage;
      const nextId =
        reg.id === LEGACY_PLUGIN_REGISTRY_ID || reg.id === BROKEN_DEFAULT_PLUGIN_REGISTRY_ID
          ? DEFAULT_PLUGIN_REGISTRY_ID
          : reg.id === 'xhd2005-melune-desktop-plugins'
            ? 'haydenxue-melune-desktop-plugins'
            : reg.id;
      const nextPlugins = (reg.plugins || []).map((p) => {
        const nextDl = migrateLegacyGithubPluginUrl(p.downloadUrl || '');
        const nextHomepage = p.homepage ? migrateLegacyGithubPluginUrl(p.homepage) : p.homepage;
        if (nextDl !== (p.downloadUrl || '') || nextHomepage !== p.homepage) {
          migratedLegacyUrls = true;
          return { ...p, downloadUrl: nextDl, homepage: nextHomepage };
        }
        return p;
      });
      if (nextUrl !== reg.url || nextHome !== reg.homepage || nextId !== reg.id) {
        migratedLegacyUrls = true;
        return { ...reg, id: nextId, url: nextUrl, homepage: nextHome, plugins: nextPlugins };
      }
      return { ...reg, plugins: nextPlugins };
    });

    // v1.0.0 正式版修復：1.0.0 把預設源誤改到沒有 registry 檔的 repo，
    // 存檔裡的預設源地址與套件下載地址一併遷移回原本來源；
    // 已快取的套件清單與已安裝套件全部保留，不刪任何套件。
    for (const reg of migratedRegs) {
      if (isDefaultRegistryEntry(reg) && reg.url !== DEFAULT_PLUGIN_REGISTRY_URL && !reg.url.endsWith('/melune-desktop-registry.json')) {
        reg.url = DEFAULT_PLUGIN_REGISTRY_URL;
        reg.lastSyncedAt = undefined;
        migratedLegacyUrls = true;
      }
    }
    registries.value = migratedRegs;
    installed.value = rawInstalled
      .filter((p) => !RETIRED_PLUGIN_IDS.has(p.manifest.id))
      .map((item) => {
        const nextRegUrl = item.registryUrl ? migrateLegacyGithubPluginUrl(item.registryUrl) : item.registryUrl;
        const nextDl = item.manifest.downloadUrl
          ? migrateLegacyGithubPluginUrl(item.manifest.downloadUrl)
          : item.manifest.downloadUrl;
        const nextHome = item.manifest.homepage
          ? migrateLegacyGithubPluginUrl(item.manifest.homepage)
          : item.manifest.homepage;
        if (nextRegUrl !== item.registryUrl || nextDl !== item.manifest.downloadUrl || nextHome !== item.manifest.homepage) {
          migratedLegacyUrls = true;
          return {
            ...item,
            registryUrl: nextRegUrl,
            manifest: {
              ...item.manifest,
              downloadUrl: nextDl,
              homepage: nextHome,
            },
          };
        }
        return item;
      });
    safeMode.value = Boolean(savedSafe?.enabled);
    defaultRegistryDismissed.value = Boolean(savedMeta?.defaultRegistryDismissed);
    developerMode.value = Boolean(savedMeta?.developerMode);
    lastAutoSyncAt.value = Number(savedMeta?.lastAutoSyncAt || 0);
    pinnedIds.value = Array.isArray(savedMeta?.pinnedIds)
      ? savedMeta.pinnedIds.filter((id) => typeof id === 'string' && installed.value.some((p) => p.manifest.id === id))
      : [];
    const nextLibDismissed = Array.isArray(savedMeta?.libraryDismissedIds)
      ? savedMeta.libraryDismissedIds.filter((id): id is string => typeof id === 'string')
      : [];
    const nextLibPinned = Array.isArray(savedMeta?.libraryPinnedIds)
      ? savedMeta.libraryPinnedIds.filter(
          (id) => typeof id === 'string' && installed.value.some((p) => p.manifest.id === id),
        )
      : [];
    let libPinnedChanged = removedRetiredIds.length > 0;
    for (const item of installed.value) {
      if (
        isDefaultLibraryPlugin(item) &&
        !nextLibPinned.includes(item.manifest.id) &&
        !nextLibDismissed.includes(item.manifest.id)
      ) {
        nextLibPinned.push(item.manifest.id);
        libPinnedChanged = true;
      }
    }
    // 本地音樂內建固定：開箱可用、不需商店取得，固定釘在曲庫。
    const builtinChanged = ensureBuiltinLocalMusic(installed.value);
    const builtinDismissedIdx = nextLibDismissed.indexOf(BUILTIN_LOCAL_MUSIC_ID);
    if (builtinDismissedIdx >= 0) nextLibDismissed.splice(builtinDismissedIdx, 1);
    if (!nextLibPinned.includes(BUILTIN_LOCAL_MUSIC_ID)) {
      nextLibPinned.push(BUILTIN_LOCAL_MUSIC_ID);
      libPinnedChanged = true;
    }
    if (builtinChanged) {
      await echoSystem.kvSetJson(INSTALLED_KEY, installed.value);
    }
    libraryDismissedIds.value = nextLibDismissed;
    libraryPinnedIds.value = nextLibPinned;
    hiddenPlayerShortcutIds.value = Array.isArray(savedMeta?.hiddenPlayerShortcutIds)
      ? savedMeta.hiddenPlayerShortcutIds.filter(
          (id): id is string => typeof id === 'string' && !RETIRED_PLUGIN_IDS.has(id),
        )
      : [];
    pluginRuntime.setSafeMode(safeMode.value);

    for (const retiredId of removedRetiredIds) {
      await pluginRuntime.clearPluginData(retiredId);
    }
    if (removedRetiredIds.length || migratedLegacyUrls) {
      await Promise.all([
        echoSystem.kvSetJson(REGISTRIES_KEY, registries.value),
        echoSystem.kvSetJson(INSTALLED_KEY, installed.value),
      ]);
    }

    // Strictly local hydration: ZERO network fetches on cold start!
    if (!safeMode.value) {
      const desktopEnv = isDesktopRuntime();
      for (const item of installed.value) {
        if (item.enabled && (!desktopEnv || isPluginDesktopCompatible(item.manifest))) {
          await pluginRuntime.loadPlugin(item);
        }
      }
    }
    if (libPinnedChanged) {
      await persistMeta();
    }
    hydrated = true;
    runtimeTick.value += 1;
  }

  /**
   * On-demand official registry bootstrap:
   * Called ONLY when the user opens the "扩展插件" tab.
   * Never fires at cold start, never auto-installs any plugin, respects user dismissal.
   */
  async function refreshDefaultRegistryFromRemote(): Promise<boolean> {
    if (defaultFetchPromise) return defaultFetchPromise;
    defaultLoading.value = true;
    defaultFetchPromise = (async () => {
      try {
        await withStoreTimeout(addOrRefreshRegistry(DEFAULT_PLUGIN_REGISTRY_URL));
        lastAutoSyncAt.value = Date.now();
        await persistMeta();
        defaultLoadError.value = '';
        return true;
      } catch (err: any) {
        // 同步失敗不清空商店：已快取清單與已安裝套件保留，只提示可重試
        defaultLoadError.value = err?.message || '無法連線擴充商店，請稍後重試';
        return false;
      } finally {
        defaultLoading.value = false;
        defaultFetchPromise = null;
      }
    })();
    return defaultFetchPromise;
  }

  async function ensureDefaultRegistryLoaded(): Promise<boolean> {
    if (defaultRegistryDismissed.value) {
      return false;
    }
    const existing = registries.value.find((r) => isDefaultRegistryEntry(r));
    if (existing && existing.plugins.length && existing.lastSyncedAt) {
      return false;
    }
    return refreshDefaultRegistryFromRemote();
  }

  /** 商店錯誤提示的重試按鈕：強制重新同步原本來源的清單。 */
  async function retryDefaultRegistry(): Promise<boolean> {
    defaultRegistryDismissed.value = false;
    defaultLoadError.value = '';
    return refreshDefaultRegistryFromRemote();
  }

  /**
   * Silent independent OTA index check when opening the Plugins tab:
   * Refreshes cached registries if stale (>= 15 min), completely independent of App APK updates.
   */
  async function syncRegistriesIfStale(ttlMs = DEFAULT_STALE_TTL_MS): Promise<boolean> {
    const defaultEntry = registries.value.find((r) => isDefaultRegistryEntry(r));
    if (!defaultRegistryDismissed.value && (!defaultEntry || !defaultEntry.plugins.length || !defaultEntry.lastSyncedAt)) {
      return ensureDefaultRegistryLoaded();
    }
    if (!registries.value.length) return false;
    if (Date.now() - lastAutoSyncAt.value < ttlMs) return false;
    if (staleSyncPromise) {
      await staleSyncPromise;
      return true;
    }
    staleSyncPromise = (async () => {
      try {
        await refreshAllRegistries();
        lastAutoSyncAt.value = Date.now();
        await persistMeta();
      } finally {
        staleSyncPromise = null;
      }
    })();
    await staleSyncPromise;
    return true;
  }

  async function restoreDefaultRegistry(): Promise<SavedPluginRegistry> {
    defaultRegistryDismissed.value = false;
    defaultLoadError.value = '';
    await persistMeta();
    const ok = await refreshDefaultRegistryFromRemote();
    const entry = registries.value.find((r) => isDefaultRegistryEntry(r));
    if (entry) return entry;
    if (!ok) throw new Error(defaultLoadError.value || '恢復擴充商店來源失敗，請稍後重試');
    throw new Error('恢復擴充商店來源失敗，請稍後重試');
  }

  async function setSafeMode(enabled: boolean) {
    safeMode.value = Boolean(enabled);
    pluginRuntime.setSafeMode(safeMode.value);
    if (!safeMode.value) {
      bindHostBridge();
      for (const item of installed.value) {
        if (item.enabled) {
          await pluginRuntime.loadPlugin(item);
        }
      }
    }
    await echoSystem.kvSetJson(SAFE_MODE_KEY, { enabled: safeMode.value });
    runtimeTick.value += 1;
  }

  async function addOrRefreshRegistry(rawUrl: string): Promise<SavedPluginRegistry> {
    const normalized = normalizeRegistryUrl(rawUrl);
    if (!normalized) {
      throw new Error('請輸入有效的 HTTPS 外掛源地址或 owner/repo');
    }
    syncingRegistryUrl.value = normalized;
    busy.value = true;
    try {
      const { registry, normalizedUrl } = await fetchPluginRegistry(normalized);
      const now = Date.now();
      const idx = registries.value.findIndex((r) => r.url === normalizedUrl || r.id === registry.id);
      const entry: SavedPluginRegistry = {
        id: registry.id,
        name: registry.name,
        url: normalizedUrl,
        homepage: registry.homepage,
        maintainer: registry.maintainer,
        description: registry.description,
        updatedAt: registry.updatedAt,
        addedAt: idx >= 0 ? registries.value[idx].addedAt : now,
        lastSyncedAt: now,
        plugins: registry.plugins,
      };
      if (idx >= 0) {
        registries.value.splice(idx, 1, entry);
      } else {
        registries.value.unshift(entry);
      }
      if (isDefaultRegistryEntry(entry) && defaultRegistryDismissed.value) {
        defaultRegistryDismissed.value = false;
        await persistMeta();
      }
      await echoSystem.kvSetJson(REGISTRIES_KEY, registries.value);
      runtimeTick.value += 1;
      return entry;
    } finally {
      syncingRegistryUrl.value = '';
      busy.value = false;
    }
  }

  async function refreshAllRegistries(): Promise<{ syncedCount: number; updatesCount: number }> {
    if (!registries.value.length) {
      if (!defaultRegistryDismissed.value) {
        await ensureDefaultRegistryLoaded();
      }
      return { syncedCount: registries.value.length, updatesCount: availableUpdatesCount.value };
    }
    const urls = registries.value.map((r) => r.url);
    let syncedCount = 0;
    for (const url of urls) {
      try {
        await addOrRefreshRegistry(url);
        syncedCount += 1;
      } catch {
        // continue syncing other registries
      }
    }
    if (syncedCount > 0) {
      lastAutoSyncAt.value = Date.now();
      await persistMeta();
    }
    return { syncedCount, updatesCount: availableUpdatesCount.value };
  }

  /**
   * Checks ONLY a single installed plugin against its own remote registry for independent OTA update.
   */
  async function checkSinglePluginUpdate(pluginId: string): Promise<{
    hasUpdate: boolean;
    update: PluginUpdateCandidate | null;
    latestVersion: string;
  }> {
    const local = getInstalledPlugin(pluginId);
    if (!local) {
      return { hasUpdate: false, update: null, latestVersion: '' };
    }
    checkingSinglePluginId.value = pluginId;
    try {
      const targetUrl = local.registryUrl || DEFAULT_PLUGIN_REGISTRY_URL;
      await addOrRefreshRegistry(targetUrl);
      const update = getAvailableUpdate(pluginId);
      return {
        hasUpdate: Boolean(update),
        update,
        latestVersion: update?.manifest.version || local.manifest.version,
      };
    } finally {
      checkingSinglePluginId.value = '';
    }
  }

  async function installVerifiedManifest(
    manifest: MelunePluginManifest,
    registryUrl?: string,
    options: { silentToast?: boolean; isUpdate?: boolean } = {},
  ): Promise<boolean> {
    const ui = useUiStore();
    if (!isAppVersionCompatible(manifest)) {
      if (!options.silentToast) {
        ui.showToast(`「${manifest.name}」需要迷音 v${manifest.minAppVersion} 及以上版本`, 3400);
      }
      return false;
    }
    installingId.value = manifest.id;
    try {
      const bundle = await downloadAndVerifyPluginBundle(manifest, registryUrl);
      const now = Date.now();
      const existingIdx = installed.value.findIndex((p) => p.manifest.id === manifest.id);
      const existing = existingIdx >= 0 ? installed.value[existingIdx] : null;
      const record: InstalledMelunePlugin = {
        manifest: { ...manifest, sha256: bundle.sha256 },
        code: bundle.code,
        sourceUrl: bundle.sourceUrl,
        registryUrl: registryUrl || existing?.registryUrl,
        enabled: existing ? existing.enabled : true,
        installedAt: existing ? existing.installedAt : now,
        updatedAt: now,
        grantedPermissions: [...manifest.permissions],
      };

      // Lossless upgrade: strictly preserves ext.data.<id>:* storage & user's enabled/pinned state!
      if (existingIdx >= 0) {
        installed.value.splice(existingIdx, 1, record);
      } else {
        installed.value.unshift(record);
      }
      await echoSystem.kvSetJson(INSTALLED_KEY, installed.value);
      if (
        isDefaultLibraryPlugin(record) &&
        !libraryPinnedIds.value.includes(record.manifest.id) &&
        !libraryDismissedIds.value.includes(record.manifest.id)
      ) {
        libraryPinnedIds.value.push(record.manifest.id);
        await persistMeta();
      }

      if (!safeMode.value && record.enabled) {
        bindHostBridge();
        const ok = await pluginRuntime.loadPlugin(record);
        if (!ok) {
          const st = pluginRuntime.getPluginRuntimeStatus(record.manifest.id);
          if (!options.silentToast) {
            ui.showToast(st.lastError || '外掛已更新，但初始化異常', 3200);
          }
          return false;
        }
      }
      if (!options.silentToast) {
        echoSystem.haptic('success');
        ui.showToast(`${options.isUpdate ? '已獨立熱更新' : '已安裝'}「${record.manifest.name}」`);
      }
      return true;
    } catch (err: any) {
      if (!options.silentToast) {
        ui.showToast(err?.message || '外掛安裝失敗', 3400);
      }
      return false;
    } finally {
      installingId.value = '';
      runtimeTick.value += 1;
    }
  }

  async function installLocalPluginBundle(rawJsonText: string): Promise<boolean> {
    const ui = useUiStore();
    try {
      const parsed = parseLocalPluginBundleJson(rawJsonText);
      const manifest = parsed.manifest;
      if (!isAppVersionCompatible(manifest)) {
        ui.showToast(`「${manifest.name}」需要迷音 v${manifest.minAppVersion} 及以上版本`, 3400);
        return false;
      }
      installingId.value = manifest.id;
      const now = Date.now();
      const existingIdx = installed.value.findIndex((p) => p.manifest.id === manifest.id);
      const existing = existingIdx >= 0 ? installed.value[existingIdx] : null;
      const record: InstalledMelunePlugin = {
        manifest: { ...manifest, sha256: parsed.sha256 },
        code: parsed.code,
        sourceUrl: `local://${manifest.id}.melune-ext.json`,
        registryUrl: existing?.registryUrl,
        enabled: true,
        installedAt: existing ? existing.installedAt : now,
        updatedAt: now,
        grantedPermissions: [...manifest.permissions],
      };
      if (existingIdx >= 0) {
        installed.value.splice(existingIdx, 1, record);
      } else {
        installed.value.unshift(record);
      }
      await echoSystem.kvSetJson(INSTALLED_KEY, installed.value);
      if (
        isDefaultLibraryPlugin(record) &&
        !libraryPinnedIds.value.includes(record.manifest.id) &&
        !libraryDismissedIds.value.includes(record.manifest.id)
      ) {
        libraryPinnedIds.value.push(record.manifest.id);
        await persistMeta();
      }
      if (!safeMode.value) {
        bindHostBridge();
        const ok = await pluginRuntime.loadPlugin(record);
        if (!ok) {
          const st = pluginRuntime.getPluginRuntimeStatus(record.manifest.id);
          ui.showToast(st.lastError || '本地外掛包匯入成功，但初始化異常', 3400);
          return false;
        }
      }
      echoSystem.haptic('success');
      ui.showToast(`已從本地匯入並啟用「${record.manifest.name}」`);
      return true;
    } catch (err: any) {
      ui.showToast(err?.message || '本地外掛包解析失敗', 3400);
      return false;
    } finally {
      installingId.value = '';
      runtimeTick.value += 1;
    }
  }

  async function updateAllAvailablePlugins(): Promise<{ updated: number; failed: number }> {
    if (updatingAll.value) return { updated: 0, failed: 0 };
    updatingAll.value = true;
    let updated = 0;
    let failed = 0;
    try {
      const snapshot = [...installed.value];
      for (const item of snapshot) {
        const up = getAvailableUpdate(item.manifest.id);
        if (!up) continue;
        const ok = await installVerifiedManifest(up.manifest, up.registryUrl, {
          silentToast: true,
          isUpdate: true,
        });
        if (ok) updated += 1;
        else failed += 1;
      }
      if (updated > 0) {
        echoSystem.haptic('success');
        useUiStore().showToast(
          failed > 0 ? `已熱更新 ${updated} 款外掛（${failed} 款失敗）` : `已無損熱更新 ${updated} 款外掛`,
        );
      }
      return { updated, failed };
    } finally {
      updatingAll.value = false;
      runtimeTick.value += 1;
    }
  }

  async function removeRegistry(url: string) {
    const target = registries.value.find((r) => r.url === url);
    if (target && isDefaultRegistryEntry(target)) {
      defaultRegistryDismissed.value = true;
      await persistMeta();
    }
    registries.value = registries.value.filter((r) => r.url !== url);
    await echoSystem.kvSetJson(REGISTRIES_KEY, registries.value);
    runtimeTick.value += 1;
  }

  function getInstalledPlugin(id: string): InstalledMelunePlugin | undefined {
    return installed.value.find((p) => p.manifest.id === id);
  }

  function isPluginActive(pluginId: string): boolean {
    void runtimeTick.value;
    if (safeMode.value) return false;
    return installed.value.some((p) => p.manifest.id === pluginId && p.enabled);
  }

  function resolvePluginPresentation(pluginId: string): MelunePluginPresentation {
    if (!isDesktopUiMode() && pluginRuntime.hasPluginCapability(pluginId, 'device.connect')) {
      return 'sheet';
    }
    const manifest = getInstalledPlugin(pluginId)?.manifest;
    if (manifest?.presentation === 'page' || manifest?.presentation === 'sheet') {
      return manifest.presentation;
    }
    return LEGACY_PAGE_PLUGIN_IDS.has(pluginId) ? 'page' : 'sheet';
  }

  function saveHubScrollTop(top: number) {
    hubScrollTop.value = Math.max(0, Math.round(Number(top) || 0));
  }

  function clearPendingReturnToHub() {
    pendingReturnToHub.value = false;
  }

  function consumePendingReturnToHub(): { tab: 'profile' | 'plugins' | 'settings'; scrollTop: number } | null {
    if (!pendingReturnToHub.value) return null;
    pendingReturnToHub.value = false;
    return {
      tab: pendingReturnTab.value,
      scrollTop: hubScrollTop.value,
    };
  }

  function openPluginManage(pluginId: string, fromPanel = false) {
    if (!getInstalledPlugin(pluginId)) return;
    detailMode.value = 'manage';
    detailCanReturnToPanel.value = Boolean(fromPanel);
    detailPluginId.value = pluginId;
  }

  function openPlugin(pluginId: string): boolean {
    if (!getInstalledPlugin(pluginId)) return false;
    const ui = useUiStore();
    const nativeRoute = isPluginActive(pluginId) ? pluginRuntime.getNativeWorkbenchRoute(pluginId) : null;
    if (nativeRoute) {
      if (ui.accountSheetOpen) {
        pendingReturnToHub.value = true;
        pendingReturnTab.value = ui.accountSheetTab || 'plugins';
        ui.accountSheetOpen = false;
      } else {
        pendingReturnToHub.value = false;
      }
      detailPluginId.value = '';
      detailCanReturnToPanel.value = false;
      void router.push(nativeRoute);
      return true;
    }
    if (!isPluginActive(pluginId) || !getStatus(pluginId).hasPanel) {
      // Sheet-stacked management view keeps underlying Plugin Center intact
      openPluginManage(pluginId, false);
      return true;
    }
    activePanelPluginId.value = pluginId;
    if (resolvePluginPresentation(pluginId) === 'page') {
      if (ui.accountSheetOpen) {
        pendingReturnToHub.value = true;
        pendingReturnTab.value = ui.accountSheetTab || 'plugins';
        ui.accountSheetOpen = false;
      } else {
        pendingReturnToHub.value = false;
      }
      detailPluginId.value = '';
      detailCanReturnToPanel.value = false;
      void router.push(`/plugin/${encodeURIComponent(pluginId)}`);
      return true;
    }
    // Sheet plugin (z-92) stacks cleanly over AccountVipSheet (z-75) without dismissing Plugin Center!
    detailMode.value = 'panel';
    detailCanReturnToPanel.value = false;
    detailPluginId.value = pluginId;
    return true;
  }

  function openPluginPanel(pluginId: string): boolean {
    if (!isPluginActive(pluginId)) return false;
    return openPlugin(pluginId);
  }

  function openPluginDetail(pluginId: string) {
    openPlugin(pluginId);
  }

  function closePluginDetail() {
    detailPluginId.value = '';
    detailCanReturnToPanel.value = false;
  }

  function requestInstallReview(manifest: MelunePluginManifest, registryUrl?: string, registryName?: string) {
    const validated = validatePluginManifest(manifest);
    const existing = getInstalledPlugin(validated.id);
    pendingReview.value = {
      manifest: validated,
      registryUrl,
      registryName,
      isUpdate: Boolean(existing),
    };
  }

  function cancelInstallReview() {
    pendingReview.value = null;
  }

  async function confirmPendingInstall(): Promise<boolean> {
    const req = pendingReview.value;
    if (!req) return false;
    const ok = await installVerifiedManifest(req.manifest, req.registryUrl, {
      isUpdate: req.isUpdate,
    });
    if (ok) pendingReview.value = null;
    return ok;
  }

  async function togglePluginEnabled(pluginId: string) {
    if (isBuiltinPluginId(pluginId)) return; // 內建固定功能不可停用
    const idx = installed.value.findIndex((p) => p.manifest.id === pluginId);
    if (idx < 0) return;
    const target = installed.value[idx];
    const nextEnabled = !target.enabled;
    const updated: InstalledMelunePlugin = { ...target, enabled: nextEnabled };
    installed.value.splice(idx, 1, updated);
    await echoSystem.kvSetJson(INSTALLED_KEY, installed.value);

    if (nextEnabled && !safeMode.value) {
      bindHostBridge();
      await pluginRuntime.loadPlugin(updated);
    } else {
      await pluginRuntime.unloadPlugin(pluginId);
    }
    runtimeTick.value += 1;
  }

  async function clearPluginStorage(pluginId: string): Promise<number> {
    const removed = await pluginRuntime.clearPluginData(pluginId);
    runtimeTick.value += 1;
    return removed;
  }

  async function uninstallPlugin(pluginId: string) {
    if (isBuiltinPluginId(pluginId)) return; // 內建固定功能不可卸載
    await pluginRuntime.unloadPlugin(pluginId);
    installed.value = installed.value.filter((p) => p.manifest.id !== pluginId);
    if (activePanelPluginId.value === pluginId) {
      activePanelPluginId.value = '';
    }
    if (detailPluginId.value === pluginId) {
      detailPluginId.value = '';
      detailCanReturnToPanel.value = false;
    }
    let metaChanged = false;
    if (pinnedIds.value.includes(pluginId)) {
      pinnedIds.value = pinnedIds.value.filter((id) => id !== pluginId);
      metaChanged = true;
    }
    if (libraryPinnedIds.value.includes(pluginId)) {
      libraryPinnedIds.value = libraryPinnedIds.value.filter((id) => id !== pluginId);
      metaChanged = true;
    }
    if (hiddenPlayerShortcutIds.value.includes(pluginId)) {
      hiddenPlayerShortcutIds.value = hiddenPlayerShortcutIds.value.filter((id) => id !== pluginId);
      metaChanged = true;
    }
    if (metaChanged) {
      await persistMeta();
    }
    await echoSystem.kvSetJson(INSTALLED_KEY, installed.value);
    runtimeTick.value += 1;
  }

  async function handleDeepLinkUri(rawUri: string): Promise<boolean> {
    const intent = parseMeluneExtensionDeepLink(rawUri);
    if (!intent) return false;
    const ui = useUiStore();
    ui.openAccountSheet('plugins');
    try {
      const saved = await addOrRefreshRegistry(intent.registryUrl);
      if (intent.pluginId) {
        const target = saved.plugins.find((p) => p.id === intent.pluginId);
        if (target) {
          requestInstallReview(target, saved.url, saved.name);
        } else {
          ui.showToast(`源「${saved.name}」中未找到外掛 ${intent.pluginId}`, 3000);
        }
      } else {
        ui.showToast(`已匯入外掛源「${saved.name}」（${saved.plugins.length} 款擴充套件）`);
      }
      return true;
    } catch (err: any) {
      ui.showToast(err?.message || '解析擴充套件連結失敗', 3200);
      return false;
    }
  }

  async function copyShareLink(registryUrl: string, pluginId?: string) {
    const link = buildMelunePluginShareLink(registryUrl, pluginId);
    if (!link) return;
    await echoSystem.copyToClipboard(link);
    echoSystem.haptic('success');
    useUiStore().showToast('已複製 melune:// 擴充套件分享連結');
  }

  async function runLaunchHooks() {
    if (!hydrated || safeMode.value) return;
    await pluginRuntime.runLaunchHooks();
  }

  async function notifyAuthLogin(userid: string) {
    if (!hydrated || safeMode.value) return;
    await pluginRuntime.runAuthLoginHooks(userid);
  }

  function getStatus(pluginId: string) {
    void runtimeTick.value;
    return pluginRuntime.getPluginRuntimeStatus(pluginId);
  }

  function getDiagnostics(pluginId: string) {
    void runtimeTick.value;
    return pluginRuntime.getPluginDiagnostics(pluginId);
  }

  function getBadge(pluginId: string): MelunePanelBadge | null {
    void runtimeTick.value;
    return pluginRuntime.getPluginBadge(pluginId);
  }

  return {
    registries,
    installed,
    safeMode,
    developerMode,
    busy,
    syncingRegistryUrl,
    checkingSinglePluginId,
    updatingAll,
    installingId,
    activePanelPluginId,
    detailPluginId,
    detailMode,
    detailCanReturnToPanel,
    detailPlugin,
    hubSubTab,
    hubScrollTop,
    pendingReturnToHub,
    pendingReturnTab,
    saveHubScrollTop,
    clearPendingReturnToHub,
    consumePendingReturnToHub,
    pendingReview,
    defaultRegistryDismissed,
    defaultLoading,
    defaultLoadError,
    pinnedIds,
    pinnedPanelPlugins,
    libraryPinnedIds,
    libraryDismissedIds,
    libraryPanelPlugins,
    hiddenPlayerShortcutIds,
    isPlayerShortcutVisible,
    setPlayerShortcutVisible,
    togglePlayerShortcutVisible,
    hasDefaultRegistry,
    enabledCount,
    hasAudioResolverPlugin,
    audioSourcePlugins,
    searchProviders,
    searchViaProvider,
    registeredLandscapeStages,
    effectiveLandscapeStages,
    hasLandscapeCapability,
    hasPortraitCoverWall,
    hasMediaDownloader,
    hasDeviceConnectCapability,
    hasDesktopDownloadCapability,
    hasPluginCapability,
    getPluginWorkbenchRoute,
    enqueueMediaDownload,
    installLocalPluginBundle,
    hasKaraokeCapability,
    karaokeState,
    setKaraokeMode,
    setKaraokeEffect,
    setKaraokeStrength,
    cycleKaraokeMode,
    playerFooterActions,
    triggerPlayerFooterAction,
    registeredLyricStyles,
    hasLandscapeStagePreset,
    hasLyricStylePreset,
    availableUpdatesCount,
    hydrate,
    persistAll,
    ensureDefaultRegistryLoaded,
    retryDefaultRegistry,
    syncRegistriesIfStale,
    restoreDefaultRegistry,
    refreshAllRegistries,
    checkSinglePluginUpdate,
    updateAllAvailablePlugins,
    isAppVersionCompatible,
    isBuiltinPluginId,
    setSafeMode,
    setDeveloperMode,
    addOrRefreshRegistry,
    removeRegistry,
    getInstalledPlugin,
    isPluginActive,
    resolvePluginPresentation,
    openPlugin,
    openPluginManage,
    openPluginPanel,
    getAvailableUpdate,
    openPluginDetail,
    closePluginDetail,
    isPinned,
    togglePinPlugin,
    isLibraryPinned,
    toggleLibraryPinPlugin,
    requestInstallReview,
    cancelInstallReview,
    confirmPendingInstall,
    togglePluginEnabled,
    clearPluginStorage,
    uninstallPlugin,
    handleDeepLinkUri,
    copyShareLink,
    runLaunchHooks,
    notifyAuthLogin,
    getStatus,
    getDiagnostics,
    getBadge,
  };
});
