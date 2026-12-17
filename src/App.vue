<script setup lang="ts">
import { computed, defineAsyncComponent, onMounted, onUnmounted, reactive, ref, watch } from 'vue';
import { useRouter } from 'vue-router';
import { Icon } from '@iconify/vue';
import iconX from '@iconify/icons-tabler/x';
import iconDevices from '@iconify/icons-tabler/devices';
import iconPlayerPlayFilled from '@iconify/icons-tabler/player-play-filled';
import { echoSystem } from '@/native/echoSystem';
import {
  isDesktopUiMode,
  resolveActiveShellMode,
  shouldShowFormFactorEscapePill,
  type DeviceFormFactor,
  type UiFormFactorOverride,
} from '@/platform/runtime';
import { initKugouEngine } from '@/services/kugou/kugouEngine';
import { hydratePlaylistCoverCache } from '@/services/playback/playlistCoverResolver';
import { checkForAppUpdate, FALLBACK_APP_VERSION, type ReleaseUpdateInfo } from '@/services/update/updateService';
import { buildLocalSyncEnvelope, mergeIncomingLanStatsPayload } from '@/services/sync/meluneSyncRunner';
import { useSettingsStore } from '@/stores/settings';
import { useAccountsStore } from '@/stores/accounts';
import { usePluginsStore } from '@/stores/plugins';
import { usePlayerStore } from '@/stores/player';
import { useStatsStore } from '@/stores/stats';
import { useUiStore } from '@/stores/ui';
import { useNetworkStore } from '@/stores/network';
import { formatDevicePlatformLabel, useConnectStore } from '@/services/sync/meluneConnectService';
import AppShell from '@/layouts/AppShell.vue';
import SplashOverlay from '@/components/SplashOverlay.vue';
import NowPlayingSheet from '@/components/NowPlayingSheet.vue';
import { DesktopShellAsync } from '@/desktop/loadDesktopShell';
import { installV27Runtime } from '@/services/v27/v27Runtime';
import ComplianceDisclaimerModal, {
  COMPLIANCE_ACCEPTED_KEY,
  hasComplianceFastMirror,
  shouldShowComplianceDisclaimer,
  writeComplianceFastMirror,
  type ComplianceAcceptanceRecord,
} from '@/components/ComplianceDisclaimerModal.vue';

const FoliaPortraitWallStage = defineAsyncComponent(() => import('@/components/FoliaPortraitWallStage.vue'));
const AudioEffectSheet = defineAsyncComponent(() => import('@/components/AudioEffectSheet.vue'));
const AccountVipSheet = defineAsyncComponent(() => import('@/components/AccountVipSheet.vue'));
const LoginModal = defineAsyncComponent(() => import('@/components/LoginModal.vue'));
const SongActionSheet = defineAsyncComponent(() => import('@/components/SongActionSheet.vue'));
const AddToPlaylistSheet = defineAsyncComponent(() => import('@/components/AddToPlaylistSheet.vue'));
const SongCommentsSheet = defineAsyncComponent(() => import('@/components/SongCommentsSheet.vue'));
const ArtistPickerSheet = defineAsyncComponent(() => import('@/components/ArtistPickerSheet.vue'));
const UnblockSourceSheet = defineAsyncComponent(() => import('@/components/UnblockSourceSheet.vue'));
const PluginDetailSheet = defineAsyncComponent(() => import('@/components/PluginDetailSheet.vue'));
const PluginInstallModal = defineAsyncComponent(() => import('@/components/PluginInstallModal.vue'));
const LyricPosterModal = defineAsyncComponent(() => import('@/components/LyricPosterModal.vue'));
const VerificationModal = defineAsyncComponent(() => import('@/components/VerificationModal.vue'));
const UpdateModal = defineAsyncComponent(() => import('@/components/UpdateModal.vue'));
const DesktopUpdateModal = defineAsyncComponent(() => import('@/desktop/components/DesktopUpdateModal.vue'));
const MobileConnectSheet = defineAsyncComponent(() => import('@/components/MobileConnectSheet.vue'));
const TvShellAsync = defineAsyncComponent(() => import('@/tv/TvShell.vue'));
const CarShellAsync = defineAsyncComponent(() => import('@/car/CarShell.vue'));

const mountedOverlays = reactive({
  portraitWall: false,
  audioEffect: false,
  accountVip: false,
  login: false,
  songAction: false,
  addToPlaylist: false,
  songComments: false,
  artistPicker: false,
  unblockSource: false,
  pluginDetail: false,
  pluginInstall: false,
  lyricPoster: false,
  verification: false,
  update: false,
  connect: false,
});

const router = useRouter();
const settings = useSettingsStore();
const accounts = useAccountsStore();
const plugins = usePluginsStore();
const player = usePlayerStore();
const stats = useStatsStore();
const ui = useUiStore();
const network = useNetworkStore();
const connect = useConnectStore();
const detectedFormFactor = computed({
  get: () => ui.detectedFormFactor,
  set: (v: DeviceFormFactor) => {
    ui.detectedFormFactor = v;
  },
});
const activeShellMode = computed(() =>
  resolveActiveShellMode({
    override: settings.uiFormFactorMode,
    detected: detectedFormFactor.value,
  }),
);
const desktopMode = computed(() => activeShellMode.value === 'desktop');
const tvMode = computed(() => activeShellMode.value === 'tv');
const carMode = computed(() => activeShellMode.value === 'car');
const viewportWidth = ref(typeof window !== 'undefined' ? window.innerWidth : 412);
const viewportHeight = ref(typeof window !== 'undefined' ? window.innerHeight : 915);
function syncViewportMetrics() {
  if (typeof window === 'undefined') return;
  viewportWidth.value = window.innerWidth;
  viewportHeight.value = window.innerHeight;
}
const showFormFactorEscapePill = computed(() =>
  shouldShowFormFactorEscapePill({
    override: settings.uiFormFactorMode,
    detected: detectedFormFactor.value,
    activeShell: activeShellMode.value,
    viewportWidth: viewportWidth.value,
    viewportHeight: viewportHeight.value,
  }),
);

watch(
  activeShellMode,
  (mode) => {
    if (typeof document === 'undefined') return;
    document.documentElement.classList.toggle('is-tv-mode', mode === 'tv');
    document.documentElement.classList.toggle('is-car-mode', mode === 'car');
  },
  { immediate: true },
);

function confirmPendingFormFactorSwitch() {
  const target = ui.pendingFormFactorConfirm;
  if (!target) return;
  const previousMode: UiFormFactorOverride = settings.uiFormFactorMode;
  ui.pendingFormFactorConfirm = null;
  ui.accountSheetOpen = false;
  echoSystem.haptic('selection');
  settings.uiFormFactorMode = target;
  ui.startFormFactorRevertCountdown(previousMode, (restoreMode) => {
    settings.uiFormFactorMode = restoreMode;
    ui.showToast('已自動恢復為手機/平板模式', 2800);
  }, 12);
}

function exitManualFormFactorPreview() {
  echoSystem.haptic('selection');
  ui.clearFormFactorRevertTimer();
  settings.uiFormFactorMode = 'auto';
  ui.showToast('已退出預覽，恢復手機/平板模式');
}

// On desktop, redirect legacy mobile account-sheet triggers directly to promoted top-level workbench routes
watch(
  () => [ui.accountSheetOpen, ui.accountSheetTab] as const,
  ([open, tab]) => {
    if (!desktopMode.value || !open) return;
    ui.accountSheetOpen = false;
    if (tab === 'plugins') {
      void router.push('/desktop/plugins');
    } else if (tab === 'settings') {
      void router.push('/desktop/settings');
    } else {
      void router.push('/desktop/replay');
    }
  },
);

const splashDone = ref(true);
const skipInitialSplash = ref(true);
const complianceReady = ref(hasComplianceFastMirror(FALLBACK_APP_VERSION));
const pendingCompliancePrompt = ref(false);
let firstFrameNotified = false;

function signalFirstFrameReady() {
  if (firstFrameNotified) return;
  firstFrameNotified = true;
  if (typeof requestAnimationFrame === 'function') {
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        void echoSystem.notifyFirstFrameReady();
      });
    });
  } else {
    void echoSystem.notifyFirstFrameReady();
  }
}
const pendingAutoUpdate = ref<ReleaseUpdateInfo | null>(null);
let autoUpdatePromptTimer: ReturnType<typeof setTimeout> | null = null;
let nowPlayingPrewarmTimer: ReturnType<typeof setTimeout> | null = null;
let onlineServicesStarted = false;
let resolvedAppVersion = FALLBACK_APP_VERSION;
let pendingOpenNowPlayingOnConsent = false;
let pendingDeepLinkOnConsent = '';
let pendingOpenPluginIdOnConsent = '';
let removeAfterEachHook: (() => void) | null = null;
let mobileHostSnapTimer: ReturnType<typeof setInterval> | null = null;
let cachedMobileStatsEnvelopeJson = '';
let mobileLastPausedAtMs = 0;
let mobileIslandTouchStartY = 0;
const pullingContinueMobile = ref(false);

function onContinueIslandTouchStart(e: TouchEvent) {
  mobileIslandTouchStartY = e.touches[0]?.clientY ?? 0;
}

function onContinueIslandTouchEnd(e: TouchEvent) {
  const endY = e.changedTouches[0]?.clientY ?? mobileIslandTouchStartY;
  if (endY - mobileIslandTouchStartY < -28) {
    echoSystem.haptic('light');
    connect.dismissContinuePlayingPrompt();
  }
}

function resolveMobileLyricPreview(): { currentLine: string; nextLine: string } {
  const lines = player.lyrics.lines;
  if (!lines.length) return { currentLine: '', nextLine: '' };
  const s = player.currentSong;
  const trackKey = s ? (s.hash ? s.hash.toLowerCase() : s.id) : '';
  const offsetMs = trackKey ? settings.getLyricOffset(trackKey) : 0;
  const posMs = player.getInterpolatedTimeMs() + offsetMs;
  let lo = 0;
  let hi = lines.length - 1;
  let ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (lines[mid].startMs <= posMs + 60) {
      ans = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  const active = ans >= 0 ? lines[ans] : lines[0];
  const next = ans >= 0 ? lines[ans + 1] : lines[1];
  return {
    currentLine: active?.text?.trim() || '',
    nextLine: next?.text?.trim() || '',
  };
}

async function refreshCachedMobileStatsEnvelope() {
  if (desktopMode.value) return;
  try {
    const env = await buildLocalSyncEnvelope();
    cachedMobileStatsEnvelopeJson = JSON.stringify(env);
  } catch {
    // non-fatal
  }
}

let cachedMobileQueueDigest = '';
let cachedMobileQueueJson = '[]';
let lastMobileSnapshotPushedAt = 0;

function getSerializedMobileQueueJson(): string {
  const list = player.queue;
  const len = Math.min(list.length, 120);
  const head = len > 0 ? list[0]?.id || '' : '';
  const tail = len > 0 ? list[len - 1]?.id || '' : '';
  const cur = player.currentSong?.id || '';
  const digest = `${list.length}:${len}:${head}:${tail}:${cur}:${player.currentIndex}`;
  if (digest !== cachedMobileQueueDigest) {
    cachedMobileQueueDigest = digest;
    cachedMobileQueueJson = JSON.stringify(list.slice(0, 120));
  }
  return cachedMobileQueueJson;
}

function emitMobileHostSnapshotNow(force = true) {
  if (desktopMode.value || !plugins.hasDeviceConnectCapability || !settings.connectAllowControlled) return;
  const now = Date.now();
  if (!force && !player.isPlaying && !connect.hasLivePeers && now - lastMobileSnapshotPushedAt < 5000) {
    return;
  }
  lastMobileSnapshotPushedAt = now;
  const s = player.currentSong;
  const lp = resolveMobileLyricPreview();
  void connect.pushPcPlaybackSnapshot({
    title: s?.title || '',
    artist: s?.artist || '',
    album: s?.album || '',
    coverUrl: s?.coverUrl || '',
    isPlaying: player.isPlaying,
    positionMs: Math.round(player.getInterpolatedTimeMs()),
    durationMs: Math.round(player.durationMs || (s?.duration || 0) * 1000),
    volume: 1,
    playMode: player.playMode,
    isFavorite: player.isCurrentFavorite,
    lyricLine: lp.currentLine,
    nextLyricLine: lp.nextLine,
    qualityLabel: player.activeAudioSpec?.codec || player.activeStreamQuality || 'FLAC',
    queueJson: getSerializedMobileQueueJson(),
    currentIndex: player.currentIndex,
    statsJson: cachedMobileStatsEnvelopeJson || JSON.stringify({ totalSeconds: stats.totalSeconds }),
    pausedAtMs: player.isPlaying ? 0 : mobileLastPausedAtMs,
    updatedAtMs: now,
  });
}

async function activateMobileHostRuntime() {
  if (desktopMode.value || !onlineServicesStarted) return;
  if (!plugins.hasDeviceConnectCapability || !settings.connectAllowControlled) return;
  await connect.hydrateConfig();
  await connect.syncAccountFingerprintToPc(accounts.activeAccount?.userid);
  await connect.bindAndroidConnectHost({
    onRemoteCommand(command, value) {
      if (command === 'toggle') void player.togglePlay();
      else if (command === 'play') void player.togglePlay(true);
      else if (command === 'pause') void player.togglePlay(false);
      else if (command === 'next') void player.next();
      else if (command === 'previous') void player.previous(true);
      else if (command === 'seek' && typeof value === 'number') void player.seek(value);
      else if (command === 'favorite' && player.currentSong) void player.toggleFavorite(player.currentSong);
      else if (command === 'playMode') player.cyclePlayMode();
      else if (command === 'playIndex' && typeof value === 'number') {
        const idx = Math.max(0, Math.min(player.queue.length - 1, Math.round(value)));
        if (player.queue[idx]) void player.playQueue(player.queue, idx);
      }
      setTimeout(() => emitMobileHostSnapshotNow(), 120);
    },
    async onHandoffIncoming(payload, fromName) {
      if (payload.queue.length > 0) {
        await player.applyHandoffState(payload);
        emitMobileHostSnapshotNow();
        ui.showToast(`已從「${fromName}」精準接力播放`);
      }
    },
    onHandoffPulled(toName) {
      if (player.isPlaying) {
        void player.togglePlay(false);
      }
      emitMobileHostSnapshotNow();
      ui.showToast(`已無縫流轉至「${toName}」繼續播放`);
    },
    onQueueInsertNext(song, fromName) {
      player.addToQueueNext(song);
      emitMobileHostSnapshotNow();
      ui.showToast(`已將「${fromName}」推送的《${song.title}》加入下一首播放`);
    },
    onStatsMerge(payload, fromName) {
      void mergeIncomingLanStatsPayload(payload).then(() => {
        void refreshCachedMobileStatsEnvelope();
        ui.showToast(`已與「${fromName}」完成聽歌檔案雙向累加同步`);
      });
    },
    onTrackReceived(ev) {
      ui.showToast(`已無線接收來自「${ev.fromDeviceName}」的《${ev.fileName}》`, 3200);
      if (ev.autoPlay && ev.path) {
        const cleanTitle = ev.fileName.replace(/\.[^.]+$/, '') || ev.fileName;
        void player.playSong({
          id: `lan_recv_${Date.now()}`,
          hash: '',
          title: cleanTitle,
          artist: ev.fromDeviceName || '區域網直傳',
          album: '迷音無線傳歌',
          duration: 0,
          coverUrl: '',
          resolvedUrl: ev.path,
          sourceTag: '無線傳歌 · 無損直放',
        });
      }
    },
    onPeerConnected(peer) {
      ui.showToast(`「${peer.deviceName || '迷音裝置'}」已連線本機`, 2600);
    },
    onPeerDisconnected(ev) {
      const label = ev.deviceName || '遠端裝置';
      const msg =
        ev.reason === 'client_disconnect'
          ? `「${label}」已主動斷開迷音接力連線`
          : ev.reason === 'host_revoked'
            ? `已移除裝置「${label}」的連線授權`
            : `「${label}」已離線斷開連線`;
      ui.showToast(msg, 3000);
    },
  });
  await refreshCachedMobileStatsEnvelope();
  emitMobileHostSnapshotNow();
  if (mobileHostSnapTimer) clearInterval(mobileHostSnapTimer);
  mobileHostSnapTimer = setInterval(() => {
    emitMobileHostSnapshotNow(false);
  }, 500);
}

function stopMobileHostRuntime() {
  if (mobileHostSnapTimer) {
    clearInterval(mobileHostSnapTimer);
    mobileHostSnapTimer = null;
  }
  if (!desktopMode.value) {
    void connect.deactivateAndroidConnectHost();
  }
}

async function handleContinueFromRemoteOnMobile() {
  if (pullingContinueMobile.value) return;
  pullingContinueMobile.value = true;
  try {
    echoSystem.haptic('medium');
    const prompt = connect.continuePlayingPrompt;
    if (prompt?.deviceId && connect.activeRemoteHost?.deviceId !== prompt.deviceId) {
      const target = connect.pairedHosts.find(
        (h) =>
          h.deviceId === prompt.deviceId ||
          (prompt.hostIp && prompt.port && h.hostIp === prompt.hostIp && h.port === prompt.port),
      );
      if (target) {
        await connect.selectTargetHost(target);
      }
    }
    const sourceName = prompt?.deviceName || connect.activeRemoteHost?.deviceName || '其他裝置';
    const res = await connect.pullHandoffFromRemoteHost({ forceAutoPlay: true });
    if (res.ok && res.queue.length > 0) {
      connect.dismissContinuePlayingPrompt();
      await player.applyHandoffState(res);
      ui.showToast(`已從「${sourceName}」無縫接力繼續播放`);
    } else {
      ui.showToast(res.error || '未能拉取對方播放佇列', 2600);
    }
  } finally {
    pullingContinueMobile.value = false;
  }
}

function openRequestedPluginSurface(pluginId: string) {
  const cleanId = String(pluginId || '').trim();
  if (!cleanId) return;
  if (!plugins.getInstalledPlugin(cleanId)) return;
  if (ui.nowPlayingOpen) {
    ui.nowPlayingOpen = false;
  }
  plugins.openPlugin(cleanId);
}

function flushPendingAutoUpdateIfReady() {
  if (!splashDone.value || !complianceReady.value || ui.complianceModalOpen || !pendingAutoUpdate.value) return;
  if (autoUpdatePromptTimer) clearTimeout(autoUpdatePromptTimer);
  autoUpdatePromptTimer = setTimeout(() => {
    autoUpdatePromptTimer = null;
    if (!splashDone.value || !complianceReady.value || ui.complianceModalOpen || !pendingAutoUpdate.value || ui.updateReleaseInfo) {
      return;
    }
    const next = pendingAutoUpdate.value;
    pendingAutoUpdate.value = null;
    ui.updateReleaseInfo = next;
  }, 260);
}

/**
 * Strictly gated behind explicit user acceptance of ComplianceDisclaimerModal:
 * ZERO external network requests or plugin launch hooks fire before the user agrees!
 */
function startOnlineServicesOnce() {
  if (onlineServicesStarted) return;
  onlineServicesStarted = true;
  complianceReady.value = true;

  void initKugouEngine().then(() => {
    player.syncNativeContextAndCatalog(true);
  });
  if (accounts.activeAccount) {
    void player.ensureFavoriteListReady();
    void accounts.refreshAccountProfile(accounts.activeAccount.userid).finally(() => {
      player.syncNativeContextAndCatalog(true);
      if (accounts.isLoggedIn) {
        void player.ensureFavoriteListReady();
      }
    });
  }
  if (pendingOpenNowPlayingOnConsent && player.currentSong) {
    pendingOpenNowPlayingOnConsent = false;
    ui.openNowPlaying('cover');
  }
  if (pendingDeepLinkOnConsent) {
    const uri = pendingDeepLinkOnConsent;
    pendingDeepLinkOnConsent = '';
    setTimeout(() => {
      void plugins.handleDeepLinkUri(uri);
    }, 450);
  }
  if (pendingOpenPluginIdOnConsent) {
    const pid = pendingOpenPluginIdOnConsent;
    pendingOpenPluginIdOnConsent = '';
    setTimeout(() => {
      openRequestedPluginSurface(pid);
    }, 420);
  }

  setTimeout(() => {
    void plugins.runLaunchHooks();
  }, 2000);

  // Plugin-gated mobile LAN auto-discovery, symmetric host mode & smart linkage
  connect.configureSmartBehavior({
    isLocalPlaying: () => player.isPlaying,
    getLocalTrackKey: () => {
      const s = player.currentSong;
      return s ? `${s.title.trim().toLowerCase()}::${String(s.artist || '').trim().toLowerCase()}` : '';
    },
    getLocalPositionMs: () => Math.round(player.getInterpolatedTimeMs()),
    getLocalPlaybackHint: () => {
      const s = player.currentSong;
      if (!s?.title?.trim()) return null;
      return {
        title: s.title,
        artist: s.artist || '',
        coverUrl: s.coverUrl || '',
        isPlaying: player.isPlaying,
        positionMs: Math.round(player.getInterpolatedTimeMs()),
        durationMs: Math.round(player.durationMs || (s.duration || 0) * 1000),
        pausedAtMs: player.isPlaying ? 0 : mobileLastPausedAtMs,
        updatedAtMs: Date.now(),
      };
    },
    isContinuePromptEnabled: () => settings.connectContinuePromptEnabled,
    isExclusivePlaybackEnabled: () => settings.connectExclusivePlayback,
    getUserId: () => accounts.activeAccount?.userid,
  });
  if (!desktopMode.value && plugins.hasDeviceConnectCapability) {
    void connect.startMobileAutoSynergy(() => accounts.activeAccount?.userid);
    if (settings.connectAllowControlled) {
      void activateMobileHostRuntime();
    }
  }

  // Automatic cold-start update check (queues gracefully behind Splash & Compliance modal)
  setTimeout(async () => {
    // Pre-warm UpdateModal chunk ahead of time so manual or auto update prompt never cold-flashes on Android WebView
    mountedOverlays.update = true;
    if (!settings.autoCheckUpdate) return;
    try {
      const update = await checkForAppUpdate({
        silent: true,
        currentVersion: resolvedAppVersion,
        mirrorMode: settings.updateMirrorMode,
        customMirror: settings.customUpdateMirror,
        channel: settings.updateChannel,
      });
      if (update?.hasUpdate) {
        ui.availableUpdateVersion = update.latestVersion;
        pendingAutoUpdate.value = update;
      }
    } catch {
      // silent network error
    }
  }, 800);
}

watch([splashDone, complianceReady, () => ui.complianceModalOpen, pendingAutoUpdate], () => {
  flushPendingAutoUpdateIfReady();
});

watch(
  () => [ui.complianceAccepted, ui.complianceModalOpen],
  ([accepted, open]) => {
    if (accepted && !open && !onlineServicesStarted) {
      startOnlineServicesOnce();
    }
  },
);

watch(
  () => ({
    portraitWall: ui.portraitCoverWallOpen,
    audioEffect: ui.audioEffectSheetOpen,
    accountVip: ui.accountSheetOpen,
    login: ui.loginModalOpen,
    songAction: Boolean(ui.actionSheetSong),
    addToPlaylist: Boolean(ui.addToPlaylistSongs && ui.addToPlaylistSongs.length),
    songComments: Boolean(ui.commentsSheetSong),
    artistPicker: Boolean(ui.artistPickerCandidates && ui.artistPickerCandidates.length),
    unblockSource: Boolean(ui.unblockModalSong),
    pluginDetail: Boolean(plugins.detailPlugin),
    pluginInstall: Boolean(plugins.pendingReview),
    lyricPoster: Boolean(ui.lyricPosterSong),
    verification: Boolean(accounts.pendingChallenge),
    update: Boolean(ui.updateReleaseInfo),
    connect: Boolean(ui.connectSheetOpen),
  }),
  (next) => {
    if (next.portraitWall) mountedOverlays.portraitWall = true;
    if (next.audioEffect) mountedOverlays.audioEffect = true;
    if (next.accountVip) mountedOverlays.accountVip = true;
    if (next.login) mountedOverlays.login = true;
    if (next.songAction) mountedOverlays.songAction = true;
    if (next.addToPlaylist) mountedOverlays.addToPlaylist = true;
    if (next.songComments) mountedOverlays.songComments = true;
    if (next.artistPicker) mountedOverlays.artistPicker = true;
    if (next.unblockSource) mountedOverlays.unblockSource = true;
    if (next.pluginDetail) mountedOverlays.pluginDetail = true;
    if (next.pluginInstall) mountedOverlays.pluginInstall = true;
    if (next.lyricPoster) mountedOverlays.lyricPoster = true;
    if (next.verification) mountedOverlays.verification = true;
    if (next.update) mountedOverlays.update = true;
    if (next.connect) mountedOverlays.connect = true;
  },
  { immediate: true },
);

watch(
  () => ui.nowPlayingOpen,
  (open) => {
    if (!open) return;
    if (mountedOverlays.audioEffect && mountedOverlays.songComments && mountedOverlays.songAction) return;
    if (nowPlayingPrewarmTimer) clearTimeout(nowPlayingPrewarmTimer);
    // Pre-warm high-frequency NowPlaying bottom sheets after entrance settles so first tap never cold-snaps
    nowPlayingPrewarmTimer = setTimeout(() => {
      nowPlayingPrewarmTimer = null;
      mountedOverlays.audioEffect = true;
      mountedOverlays.songComments = true;
      mountedOverlays.songAction = true;
    }, 350);
  },
);

watch(
  () => router.currentRoute.value.path,
  (path) => {
    if (!isDesktopUiMode() && path === '/connect') {
      void router.replace('/home');
      ui.openConnectSheet();
    }
  },
  { immediate: true },
);

watch(
  () => network.lastRecoveredAt,
  (ts) => {
    if (!ts) return;
    player.recoverOnNetworkRestored();
    void initKugouEngine().then(() => {
      player.syncNativeContextAndCatalog(true);
    });
  },
);

watch(
  () => [accounts.activeAccount?.userid || '', accounts.activeAccount?.token || '', accounts.activeAccount?.vipType || 0],
  () => {
    player.syncNativeContextAndCatalog(false);
    if (!desktopMode.value && onlineServicesStarted && plugins.hasDeviceConnectCapability) {
      void connect.scanLanHostsOnce(accounts.activeAccount?.userid);
      if (settings.connectAllowControlled) {
        void connect.syncAccountFingerprintToPc(accounts.activeAccount?.userid);
      }
    }
  },
);

watch(
  () => [plugins.hasDeviceConnectCapability, settings.connectAllowControlled] as const,
  ([enabled, allowControlled]) => {
    if (desktopMode.value || !onlineServicesStarted) return;
    if (enabled && !(typeof document !== 'undefined' && document.hidden)) {
      void connect.startMobileAutoSynergy(() => accounts.activeAccount?.userid);
    } else if (!enabled) {
      connect.stopMobileAutoSynergy({ pluginDisabled: true });
    }
    if (enabled && allowControlled) {
      void activateMobileHostRuntime();
    } else {
      stopMobileHostRuntime();
    }
  },
);

watch(
  () => player.isPlaying,
  (playing, prevPlaying) => {
    if (desktopMode.value) return;
    if (playing) {
      mobileLastPausedAtMs = 0;
      void connect.notifyLocalPlaybackStarted();
    } else {
      if (prevPlaying || (player.currentSong && mobileLastPausedAtMs === 0)) {
        mobileLastPausedAtMs = Date.now();
      }
      connect.evaluateContinuePlayingPrompt(false);
    }
    emitMobileHostSnapshotNow();
  },
);

watch(
  () => [player.currentSong?.id, player.currentIndex] as const,
  () => {
    if (desktopMode.value) return;
    if (!player.isPlaying && player.currentSong) {
      mobileLastPausedAtMs = Date.now();
    }
    emitMobileHostSnapshotNow();
  },
);

watch(
  () => [player.currentSong?.id, player.currentIndex, stats.totalSeconds] as const,
  () => {
    if (!desktopMode.value && plugins.hasDeviceConnectCapability && settings.connectAllowControlled) {
      emitMobileHostSnapshotNow();
    }
  },
);

watch(
  () => connect.lastDisconnectNotice?.seq || 0,
  (seq) => {
    if (desktopMode.value || !seq) return;
    const notice = connect.lastDisconnectNotice;
    if (notice?.message) {
      ui.showToast(notice.message, 3200);
    }
  },
);

function handleMobileConnectVisibility() {
  if (desktopMode.value || !onlineServicesStarted) return;
  if (document.hidden || !plugins.hasDeviceConnectCapability) {
    connect.stopMobileAutoSynergy();
  } else {
    void connect.startMobileAutoSynergy(() => accounts.activeAccount?.userid);
  }
}

onUnmounted(() => {
  if (typeof window !== 'undefined') {
    window.removeEventListener('resize', syncViewportMetrics);
    window.removeEventListener('orientationchange', syncViewportMetrics);
  }
  if (typeof document !== 'undefined') {
    document.removeEventListener('visibilitychange', handleMobileConnectVisibility);
  }
  if (!desktopMode.value) {
    connect.stopMobileAutoSynergy();
    stopMobileHostRuntime();
  }
  if (autoUpdatePromptTimer) {
    clearTimeout(autoUpdatePromptTimer);
    autoUpdatePromptTimer = null;
  }
  if (nowPlayingPrewarmTimer) {
    clearTimeout(nowPlayingPrewarmTimer);
    nowPlayingPrewarmTimer = null;
  }
  if (removeAfterEachHook) {
    removeAfterEachHook();
    removeAfterEachHook = null;
  }
  ui.clearFormFactorRevertTimer();
  network.dispose();
});

function onSplashDone() {
  splashDone.value = true;
  if (pendingCompliancePrompt.value) {
    pendingCompliancePrompt.value = false;
    ui.complianceModalOpen = true;
  }
  flushPendingAutoUpdateIfReady();
}

onMounted(async () => {
  syncViewportMetrics();
  if (typeof window !== 'undefined') {
    window.addEventListener('resize', syncViewportMetrics, { passive: true });
    window.addEventListener('orientationchange', syncViewportMetrics, { passive: true });
  }
  network.init();
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', handleMobileConnectVisibility);
  }
  await ui.initSystemInsets();
  const launchFlags = await echoSystem.getLaunchFlags();
  if (
    launchFlags.detectedFormFactor === 'tv' ||
    launchFlags.detectedFormFactor === 'car' ||
    launchFlags.detectedFormFactor === 'tablet' ||
    launchFlags.detectedFormFactor === 'phone'
  ) {
    detectedFormFactor.value = launchFlags.detectedFormFactor;
  }
  resolvedAppVersion = launchFlags.versionName || FALLBACK_APP_VERSION;
  pendingOpenNowPlayingOnConsent = Boolean(launchFlags.openNowPlaying);
  pendingDeepLinkOnConsent = String(launchFlags.pendingDeepLink || '').trim();
  pendingOpenPluginIdOnConsent = String(launchFlags.pendingOpenPluginId || '').trim();
  // Warm resume while native background playback service is active -> skip 1.95s cold splash immediately!
  if (launchFlags.playbackServiceActive || launchFlags.openNowPlaying) {
    skipInitialSplash.value = true;
    splashDone.value = true;
  }

  removeAfterEachHook = router.afterEach((to, from) => {
    if (from.name === 'plugin-page' && to.name !== 'plugin-page' && to.name !== 'playlist') {
      const restored = plugins.consumePendingReturnToHub();
      if (restored) {
        ui.accountSheetTab = restored.tab;
        ui.accountSheetOpen = true;
      }
    }
  });

  // Pure local-sandbox hydration first (zero external network calls)
  await Promise.all([
    settings.hydrate(),
    accounts.hydrate({ deferNetworkRefresh: true }),
    plugins.hydrate(resolvedAppVersion),
    player.hydrate(),
    stats.hydrate(),
    hydratePlaylistCoverCache(),
  ]);
  installV27Runtime();

  // Instant 0ms cold launch by default! Only play brand splash when explicitly enabled in Settings.
  if (settings.enableSplashAnimation && !launchFlags.playbackServiceActive && !launchFlags.openNowPlaying) {
    ui.replaySplash();
  }

  await echoSystem.onHardwareBack(() => {
    if (plugins.pendingReview) {
      plugins.cancelInstallReview();
      return;
    }
    if (plugins.detailPluginId) {
      plugins.closePluginDetail();
      return;
    }
    if (ui.closeTopOverlay()) return;
    const isRootTab = ['/home', '/library', '/search'].includes(router.currentRoute.value.path);
    if (!isRootTab && window.history.length > 1) {
      router.back();
    } else {
      void echoSystem.moveToBackground();
    }
  });

  await echoSystem.onOpenNowPlayingIntent(() => {
    if (complianceReady.value && player.currentSong) {
      ui.openNowPlaying('cover');
    }
  });

  await echoSystem.onDeepLink((uri) => {
    if (complianceReady.value) {
      void plugins.handleDeepLinkUri(uri);
    } else {
      pendingDeepLinkOnConsent = uri;
    }
  });

  await echoSystem.onOpenPluginIntent((pluginId) => {
    if (complianceReady.value) {
      openRequestedPluginSurface(pluginId);
    } else {
      pendingOpenPluginIdOnConsent = pluginId;
    }
  });

  await echoSystem.onAudioMatchOrbAction((ev) => {
    if (ev?.action === 'open_app') {
      if (complianceReady.value) {
        openRequestedPluginSurface('melune-audio-match');
      } else {
        pendingOpenPluginIdOnConsent = 'melune-audio-match';
      }
    }
  });

  // Mandatory compliance disclaimer gate on first launch AND after EVERY version update
  const compliance = await echoSystem.kvGetJson<ComplianceAcceptanceRecord | null>(COMPLIANCE_ACCEPTED_KEY, null);
  if (shouldShowComplianceDisclaimer(compliance, resolvedAppVersion)) {
    writeComplianceFastMirror('');
    ui.complianceAccepted = false;
    complianceReady.value = false;
    if (splashDone.value) {
      ui.complianceModalOpen = true;
    } else {
      pendingCompliancePrompt.value = true;
    }
    signalFirstFrameReady();
  } else {
    writeComplianceFastMirror(resolvedAppVersion);
    ui.complianceAccepted = true;
    startOnlineServicesOnce();
    signalFirstFrameReady();
  }
});
</script>

<template>
  <template v-if="desktopMode">
    <DesktopShellAsync v-if="complianceReady" />
  </template>
  <template v-else-if="tvMode">
    <TvShellAsync v-if="complianceReady" />
  </template>
  <template v-else-if="carMode">
    <CarShellAsync v-if="complianceReady" />
  </template>
  <template v-else>
    <AppShell v-if="complianceReady" />
    <NowPlayingSheet />
  </template>
  <FoliaPortraitWallStage v-if="mountedOverlays.portraitWall" />
  <AudioEffectSheet v-if="mountedOverlays.audioEffect" />
  <AccountVipSheet v-if="mountedOverlays.accountVip" />
  <LoginModal v-if="mountedOverlays.login" />
  <SongActionSheet v-if="mountedOverlays.songAction" />
  <AddToPlaylistSheet v-if="mountedOverlays.addToPlaylist" />
  <SongCommentsSheet v-if="mountedOverlays.songComments" />
  <ArtistPickerSheet v-if="mountedOverlays.artistPicker" />
  <UnblockSourceSheet v-if="mountedOverlays.unblockSource" />
  <PluginDetailSheet v-if="mountedOverlays.pluginDetail" />
  <PluginInstallModal v-if="mountedOverlays.pluginInstall" />
  <LyricPosterModal v-if="mountedOverlays.lyricPoster" />
  <VerificationModal v-if="mountedOverlays.verification" />
  <DesktopUpdateModal v-if="mountedOverlays.update && desktopMode" />
  <UpdateModal v-else-if="mountedOverlays.update" />
  <MobileConnectSheet v-if="mountedOverlays.connect && !desktopMode" />
  <ComplianceDisclaimerModal :is-tv-mode="tvMode" />
  <SplashOverlay :skip-initial="skipInitialSplash" @done="onSplashDone" />

  <!-- Anti-Trap Confirmation Modal when manually switching Phone/Tablet -> Car/TV -->
  <Transition name="lg-dialog" appear>
    <div
      v-if="ui.pendingFormFactorConfirm"
      class="fixed inset-0 z-[116] flex items-center justify-center p-4"
      style="background: rgba(0, 0, 0, 0.48);"
      data-form-factor-confirm-modal
      @click="ui.pendingFormFactorConfirm = null"
    >
      <div
        class="lg-dialog-card w-full max-w-[340px] rounded-[24px] p-5 space-y-4 border border-[var(--hairline)] shadow-2xl"
        style="background: var(--lg-sheet-bg);"
        @click.stop
      >
        <div class="space-y-1.5 text-center">
          <div class="text-[17px] font-bold text-[var(--text-primary)] tracking-tight">
            切換為{{ ui.pendingFormFactorConfirm === 'car' ? '車機駕駛艙' : 'Android TV 大屏' }}模式？
          </div>
          <p class="m-0 text-[13px] leading-relaxed text-[var(--text-secondary)]">
            當前裝置識別為{{ detectedFormFactor === 'tablet' ? '平板' : '手機' }}，大屏佈局專用於橫向車載/電視螢幕。切入後若
            <strong class="text-[var(--text-primary)]">12 秒內未點擊保留</strong>，將自動恢復手機模式；您也可隨時點擊右下角懸浮膠囊一鍵退回。
          </p>
        </div>
        <div class="grid grid-cols-2 gap-2.5">
          <button
            type="button"
            class="h-10.5 rounded-[13px] border border-[var(--hairline)] bg-[var(--bg-subtle)] text-[14px] font-semibold text-[var(--text-primary)] am-tap"
            data-form-factor-confirm-cancel
            @click="ui.pendingFormFactorConfirm = null"
          >
            取消
          </button>
          <button
            type="button"
            class="h-10.5 rounded-[13px] border-0 am-accent-bg text-[var(--accent-fg)] text-[14px] font-semibold am-tap shadow-sm"
            data-form-factor-confirm-ok
            @click="confirmPendingFormFactorSwitch"
          >
            切換並預覽
          </button>
        </div>
      </div>
    </div>
  </Transition>

  <!-- 12-Second Auto-Revert Safety Bar (Un-clippable inside safe area whenever manually previewing Car/TV) -->
  <Transition name="am-toast">
    <div
      v-if="ui.formFactorRevertSeconds > 0 && (carMode || tvMode)"
      data-form-factor-revert-bar
      class="fixed left-1/2 -translate-x-1/2 z-[113] w-[min(94vw,430px)] rounded-[18px] px-3.5 py-2.5 border border-white/18 shadow-2xl flex items-center justify-between gap-2.5"
      style="top: calc(var(--safe-top) + 10px); background: rgba(18, 22, 34, 0.94); color: #ffffff;"
    >
      <div class="min-w-0 flex-1">
        <div class="text-[12.5px] font-bold leading-snug truncate">
          {{ carMode ? '車機模式預覽' : 'TV 大屏模式預覽' }} · {{ ui.formFactorRevertSeconds }}s 後自動退回
        </div>
        <div class="text-[11px] text-white/70 truncate">
          若當前螢幕排版不便操作，等待倒計時結束即可自動恢復
        </div>
      </div>
      <div class="flex items-center gap-1.5 shrink-0">
        <button
          type="button"
          class="h-8 px-2.5 rounded-full border border-white/22 bg-white/12 text-white text-[11.5px] font-semibold am-tap"
          data-form-factor-keep-btn
          @click="ui.confirmKeepFormFactor()"
        >
          保留
        </button>
        <button
          type="button"
          class="h-8 px-3 rounded-full border-0 am-accent-bg text-[var(--accent-fg)] text-[11.5px] font-semibold am-tap"
          data-form-factor-revert-btn
          @click="ui.revertFormFactorNow()"
        >
          立即返回
        </button>
      </div>
    </div>
  </Transition>

  <!-- Always-Reachable Safe-Area Escape Pill whenever Portrait/Narrow Phone manually stays in Car or TV preview -->
  <button
    v-if="showFormFactorEscapePill && ui.formFactorRevertSeconds <= 0 && complianceReady"
    type="button"
    data-form-factor-escape-pill
    class="fixed z-[111] h-9 px-3.5 rounded-full border border-white/22 text-white text-[12px] font-semibold inline-flex items-center gap-1.5 shadow-xl am-tap"
    style="bottom: calc(var(--safe-bottom) + 14px); right: 12px; background: rgba(18, 22, 34, 0.9);"
    @click="exitManualFormFactorPreview"
  >
    <Icon :icon="iconX" class="w-3.5 h-3.5 shrink-0" />
    <span>返回手機模式</span>
  </button>

  <!-- Smart Continue-Playing Dynamic-Island Floating Pill (Mobile / Tablet Top Anchor, Swipe-Up to Dismiss) -->
  <Transition name="am-toast">
    <div
      v-if="
        !desktopMode &&
        !tvMode &&
        !carMode &&
        complianceReady &&
        plugins.hasDeviceConnectCapability &&
        connect.continuePlayingPrompt &&
        !ui.nowPlayingOpen &&
        !ui.connectSheetOpen &&
        !ui.toastMessage &&
        network.isOnline
      "
      data-mobile-continue-capsule
      class="fixed left-1/2 -translate-x-1/2 z-[76] w-[min(92vw,376px)] rounded-full lg-capsule pl-2 pr-2 py-1.5 flex items-center gap-2.5 shadow-lg"
      style="top: calc(var(--safe-top) + 10px);"
      @touchstart.passive="onContinueIslandTouchStart"
      @touchend.passive="onContinueIslandTouchEnd"
    >
      <div class="relative shrink-0">
        <img
          v-if="connect.continuePlayingPrompt.coverUrl"
          :src="connect.continuePlayingPrompt.coverUrl"
          alt=""
          referrerpolicy="no-referrer"
          class="w-8.5 h-8.5 rounded-full object-cover shadow-xs bg-[var(--bg-subtle)]"
        />
        <div
          v-else
          class="w-8.5 h-8.5 rounded-full bg-[var(--bg-subtle)] am-accent-text flex items-center justify-center"
        >
          <Icon :icon="iconDevices" class="w-4 h-4" />
        </div>
        <span
          class="absolute -bottom-0.5 -right-0.5 w-2.5 h-2.5 rounded-full border-[1.5px] border-[var(--bg-canvas)]"
          :class="connect.continuePlayingPrompt.remoteState === 'playing' ? 'bg-[#34c759]' : 'bg-[#ff9f0a]'"
        />
      </div>
      <div class="min-w-0 flex-1 leading-tight">
        <div class="flex items-center gap-1.5 text-[10.5px] font-semibold text-[var(--text-secondary)] truncate">
          <span class="am-accent-text shrink-0">
            {{ connect.continuePlayingPrompt.remoteState === 'playing' ? '正在播放' : '剛剛暫停' }}
          </span>
          <span class="truncate">
            · {{ formatDevicePlatformLabel(connect.continuePlayingPrompt.platform) }}「{{ connect.continuePlayingPrompt.deviceName }}」
          </span>
        </div>
        <div class="text-[12.5px] font-bold text-[var(--text-primary)] truncate mt-0.5">
          {{ connect.continuePlayingPrompt.title }}
          <span v-if="connect.continuePlayingPrompt.artist" class="font-normal text-[var(--text-secondary)]">
            · {{ connect.continuePlayingPrompt.artist }}
          </span>
        </div>
      </div>
      <button
        type="button"
        class="h-7.5 px-3 rounded-full border-0 bg-[var(--text-primary)] text-[var(--bg-canvas)] text-[11.5px] font-semibold inline-flex items-center gap-1 shrink-0 am-tap"
        :disabled="pullingContinueMobile"
        data-mobile-continue-btn
        @click="handleContinueFromRemoteOnMobile"
      >
        <Icon :icon="iconPlayerPlayFilled" class="w-3 h-3" />
        <span>{{ pullingContinueMobile ? '接力中' : '繼續' }}</span>
      </button>
      <button
        type="button"
        class="w-6.5 h-6.5 rounded-full border-0 bg-[var(--bg-subtle)] text-[var(--text-secondary)] flex items-center justify-center shrink-0 am-tap"
        aria-label="關閉續播提示"
        @click="connect.dismissContinuePlayingPrompt()"
      >
        <Icon :icon="iconX" class="w-3.5 h-3.5" />
      </button>
    </div>
  </Transition>

  <!-- Lightweight Non-Intrusive Offline Status Pill (ONLY visible while truly offline) -->
  <Transition name="am-toast">
    <div
      v-if="!network.isOnline && complianceReady"
      data-offline-banner
      class="fixed top-[calc(var(--safe-top)+8px)] left-1/2 -translate-x-1/2 z-[114] px-3.5 py-1.5 rounded-full bg-[#1c1c1e]/92 text-white text-[11.5px] font-semibold flex items-center gap-2 whitespace-nowrap max-w-[90vw] shadow-md pointer-events-none"
    >
      <span class="w-2 h-2 rounded-full bg-[#ff9f0a] shrink-0" />
      <span class="truncate">當前無網路連線，恢復後將自動重連</span>
    </div>
  </Transition>

  <!-- iOS 26 Liquid Glass Top-Floating Pill Toast (keeps MiniPlayer, TabBar & Sheet footers clear) -->
  <Transition name="am-toast">
    <div
      v-if="ui.toastMessage"
      data-app-toast-pill
      class="fixed top-[calc(var(--safe-top)+12px)] left-1/2 -translate-x-1/2 z-[115] px-4 py-2 rounded-full lg-capsule text-[13px] font-semibold text-[var(--text-primary)] whitespace-nowrap max-w-[88vw] truncate pointer-events-none shadow-md"
    >
      {{ ui.toastMessage }}
    </div>
  </Transition>
</template>
