<script setup lang="ts">
import { onMounted, onUnmounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { Icon } from '@iconify/vue';
import iconX from '@iconify/icons-tabler/x';
import iconUpload from '@iconify/icons-tabler/upload';
import iconDevices from '@iconify/icons-tabler/devices';
import iconPlayerPlayFilled from '@iconify/icons-tabler/player-play-filled';
import { useAccountsStore } from '@/stores/accounts';
import { usePlayerStore } from '@/stores/player';
import { usePluginsStore } from '@/stores/plugins';
import { useSettingsStore } from '@/stores/settings';
import { useStatsStore } from '@/stores/stats';
import { useUiStore } from '@/stores/ui';
import { formatDevicePlatformLabel, useConnectStore } from '@/services/sync/meluneConnectService';
import { buildLocalSyncEnvelope, mergeIncomingLanStatsPayload } from '@/services/sync/meluneSyncRunner';
import { useI18n } from '@/i18n';
import { echoPlayer } from '@/native/echoPlayer';
import { isDesktopRuntime, prewarmTauriBindings } from '@/platform/runtime';
import {
  tauriSystemBridge,
  type DesktopLyricsSyncPayload,
  type TrayMenuSyncPayload,
} from '@/platform/tauriBridges';
import DesktopTitlebar from './DesktopTitlebar.vue';
import DesktopSidebar from './DesktopSidebar.vue';
import DesktopPlayerDock from './DesktopPlayerDock.vue';
import DesktopRightInspector from './DesktopRightInspector.vue';
import DesktopImmersiveStage from './DesktopImmersiveStage.vue';
import DesktopMiniPlayer from './DesktopMiniPlayer.vue';
import DesktopContextMenu from './DesktopContextMenu.vue';
import DesktopImportPlaylistModal from './components/DesktopImportPlaylistModal.vue';
import DesktopTrackDiagnosticsModal from './components/DesktopTrackDiagnosticsModal.vue';
import { resolveDesktopRouteComponent } from './desktopRouteMap';
import { useDesktopStore } from './desktopState';
import { useDesktopShortcuts } from './useDesktopShortcuts';
import { useDesktopOverlayScrollbars } from './useDesktopOverlayScrollbars';
import { importDroppedAudioFiles } from './localAudioHelper';
import { ensureDesktopLiquidGlassSvgFilter } from '@/utils/liquidGlassLens';
import './desktop-glass.css';

const route = useRoute();
const router = useRouter();
const accounts = useAccountsStore();
const player = usePlayerStore();
const plugins = usePluginsStore();
const settings = useSettingsStore();
const stats = useStatsStore();
const ui = useUiStore();
const desktop = useDesktopStore();
const connect = useConnectStore();
const { t } = useI18n();
useDesktopOverlayScrollbars();

let unlistenWindowState: (() => void) | null = null;
let unlistenLyricsState: (() => void) | null = null;
let unlistenTrayHint: (() => void) | null = null;
let unlistenOutputDevice: (() => void) | null = null;
let unlistenTrayCommand: (() => void) | null = null;
let lyricsSyncTimer: ReturnType<typeof setInterval> | null = null;
let connectSnapTimer: ReturnType<typeof setInterval> | null = null;
let lyricsCmdChannel: BroadcastChannel | null = null;
let lyricsSyncChannel: BroadcastChannel | null = null;
let traySyncChannel: BroadcastChannel | null = null;
let lastLyricsBroadcastKey = '';
let autoCollapsedByNarrowInspector = false;
let autoCollapsedByCompactViewport = false;
let lastViewportWidth = typeof window !== 'undefined' ? window.innerWidth : 1360;
const audioFileDragOver = ref(false);
const pullingContinueDesktop = ref(false);
let audioDragDepth = 0;

function isExternalAudioDrag(e: DragEvent): boolean {
  if (desktop.draggingSongs.length > 0) return false;
  const types = Array.from(e.dataTransfer?.types || []);
  return types.includes('Files');
}

function onShellDragEnter(e: DragEvent) {
  if (!isExternalAudioDrag(e)) return;
  e.preventDefault();
  audioDragDepth += 1;
  audioFileDragOver.value = true;
}

function onShellDragOver(e: DragEvent) {
  if (!isExternalAudioDrag(e)) return;
  e.preventDefault();
  if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
  audioFileDragOver.value = true;
}

function onShellDragLeave(e: DragEvent) {
  if (!isExternalAudioDrag(e)) return;
  audioDragDepth = Math.max(0, audioDragDepth - 1);
  if (audioDragDepth === 0) {
    audioFileDragOver.value = false;
  }
}

async function onShellDrop(e: DragEvent) {
  if (!isExternalAudioDrag(e)) return;
  e.preventDefault();
  audioDragDepth = 0;
  audioFileDragOver.value = false;
  const files = Array.from(e.dataTransfer?.files || []);
  if (!files.length) return;
  const { songs } = await importDroppedAudioFiles(files);
  if (!songs.length) {
    ui.showToast(t('desktop.local.noValidAudio'));
    return;
  }
  void player.playQueue(songs, 0);
  ui.showToast(t('desktop.local.importedAndPlayed', { count: songs.length }));
}

/**
 * 4-Tier Responsive Window Scaling Engine:
 * - Compact  (< 1060px / 980x640 Snap): auto-closes inspector on shrink, collapses sidebar < 1020px
 * - Medium   (1060px - 1259px): mutual exclusion between expanded sidebar & inspector
 * - Standard (1260px - 1799px): full 3-column 16px rounded island layout
 * - UltraWide (>= 1800px): expanded stage & dock breathing room (handled via CSS + max-w)
 */
function syncResponsiveWindowTier(reason: 'mount' | 'resize' | 'inspector' = 'resize') {
  if (typeof window === 'undefined') return;
  const w = window.innerWidth;

  // Entering or mounting in compact tier (< 1060px): auto-close inspector so center stage & dock breathe cleanly
  if (
    w < 1060 &&
    desktop.inspectorOpen &&
    (reason === 'mount' || (reason === 'resize' && lastViewportWidth >= 1060))
  ) {
    desktop.closeInspector();
  }
  lastViewportWidth = w;

  if (w < 1020) {
    if (!desktop.sidebarCollapsed) {
      desktop.sidebarCollapsed = true;
      autoCollapsedByCompactViewport = true;
    }
    return;
  }

  if (autoCollapsedByCompactViewport && w >= 1020) {
    autoCollapsedByCompactViewport = false;
    if (!(w < 1260 && desktop.inspectorOpen)) {
      desktop.sidebarCollapsed = false;
    }
  }

  const isMediumTight = w < 1260;
  if (isMediumTight && desktop.inspectorOpen && !desktop.sidebarCollapsed) {
    desktop.sidebarCollapsed = true;
    autoCollapsedByNarrowInspector = true;
  } else if ((!isMediumTight || !desktop.inspectorOpen) && autoCollapsedByNarrowInspector) {
    desktop.sidebarCollapsed = false;
    autoCollapsedByNarrowInspector = false;
  }
}

function onWindowResize() {
  syncResponsiveWindowTier('resize');
}

watch(
  () => desktop.inspectorOpen,
  () => {
    syncResponsiveWindowTier('inspector');
  },
);

const FILTERABLE_ROUTES = new Set([
  'playlist',
  'album',
  'rank-detail',
  'new-songs',
  'recent',
  'artist',
  'library',
  'desktop-local',
  'desktop-similar',
  'desktop-downloads',
]);

useDesktopShortcuts({
  isEnabled: () => settings.desktopGlobalShortcuts,
  getCustomShortcuts: () => settings.desktopCustomShortcuts,
  onTogglePlay: () => void player.togglePlay(),
  onNext: () => void player.next(),
  onPrevious: () => void player.previous(),
  onSeekForward: () => {
    const nextMs = Math.min(player.durationMs || player.currentTimeMs + 5000, player.getInterpolatedTimeMs() + 5000);
    void player.seek(nextMs);
  },
  onSeekBackward: () => {
    const prevMs = Math.max(0, player.getInterpolatedTimeMs() - 5000);
    void player.seek(prevMs);
  },
  onVolumeUp: () => desktop.adjustVolume(0.05),
  onVolumeDown: () => desktop.adjustVolume(-0.05),
  onToggleMute: () => desktop.toggleMute(),
  onFocusSearch: () => desktop.requestFocusSearch(),
  onFocusPageFilter: () => {
    const name = String(route.name || '');
    if (FILTERABLE_ROUTES.has(name)) {
      desktop.requestFocusPageFilter();
    } else {
      desktop.requestFocusSearch();
    }
  },
  onLocateCurrent: () => desktop.requestLocateCurrentSong(),
  onToggleDesktopLyrics: () => void desktop.toggleDesktopLyrics(),
  onZoomIn: () => {
    settings.stepDesktopUiScale(5);
    ui.showToast(`${t('desktop.settings.uiScale')}: ${settings.desktopUiScale}%`, 1200);
  },
  onZoomOut: () => {
    settings.stepDesktopUiScale(-5);
    ui.showToast(`${t('desktop.settings.uiScale')}: ${settings.desktopUiScale}%`, 1200);
  },
  onZoomReset: () => {
    settings.resetDesktopUiScale();
    ui.showToast(`${t('desktop.settings.uiScale')}: 100%`, 1200);
  },
  onToggleFullscreen: () => void desktop.runWindowAction('toggleFullscreen'),
  onEscape: () => {
    if (desktop.contextMenu.open) {
      desktop.closeContextMenu();
      return;
    }
    if (desktop.activeDockPopover !== 'none') {
      desktop.closeDockPopover();
      return;
    }
    if (desktop.importModalOpen) {
      desktop.closeImportModal();
      return;
    }
    if (plugins.pendingReview) {
      plugins.cancelInstallReview();
      return;
    }
    if (ui.closeTopOverlay()) return;
    if (desktop.immersiveOpen) {
      desktop.closeImmersive();
      return;
    }
    if (desktop.inspectorOpen) {
      desktop.closeInspector();
    }
  },
  onHistoryBack: () => router.back(),
  onHistoryForward: () => router.forward(),
});

function buildDesktopLyricsPayload(): DesktopLyricsSyncPayload {
  const song = player.currentSong;
  const lines = player.lyrics.lines;
  const trackKey = song ? (song.hash ? song.hash.toLowerCase() : song.id) : '';
  const offsetMs = trackKey ? settings.getLyricOffset(trackKey) : 0;
  const posMs = player.getInterpolatedTimeMs() + offsetMs;
  const accentColor =
    settings.accentMode === 'classic-red'
      ? '#fa2d48'
      : settings.accentMode === 'apple-red'
        ? '#6b96ff'
        : player.palette?.accentDark || '#ff4d6d';

  if (!lines.length) {
    return {
      title: song?.title || '',
      artist: song?.artist || '',
      currentLine: '',
      nextLine: '',
      translation: '',
      lineProgress: 0,
      isPlaying: player.isPlaying,
      locked: desktop.desktopLyricsState.locked,
      dualLine: settings.desktopLyricsDualLine,
      fontSize: settings.desktopLyricsFontSize,
      colorPreset: settings.desktopLyricsColor,
      accentColor,
      lyricOffsetMs: offsetMs,
    };
  }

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
  const lineSpanMs = active.endMs > active.startMs ? active.endMs - active.startMs : 0;
  const dur = Math.max(
    400,
    lineSpanMs || (next ? Math.max(400, next.startMs - active.startMs) : 3500),
  );
  const lineProgress = ans >= 0 ? Math.max(0, Math.min(1, (posMs - active.startMs) / dur)) : 0;

  return {
    title: song?.title || '',
    artist: song?.artist || '',
    currentLine: active.text.trim(),
    nextLine: next?.text.trim() || '',
    translation: settings.showTranslation ? active.translation?.trim() || '' : '',
    lineProgress,
    isPlaying: player.isPlaying,
    locked: desktop.desktopLyricsState.locked,
    dualLine: settings.desktopLyricsDualLine,
    fontSize: settings.desktopLyricsFontSize,
    colorPreset: settings.desktopLyricsColor,
    accentColor,
    lyricOffsetMs: offsetMs,
  };
}

function pushDesktopLyricsSnapshot(force = false) {
  if (!desktop.desktopLyricsState.visible) return;
  const payload = buildDesktopLyricsPayload();
  const quantizedProgress = Math.round(payload.lineProgress * 40);
  const key = `${payload.currentLine}|${payload.nextLine}|${payload.translation}|${payload.title}|${payload.isPlaying ? 1 : 0}|${payload.dualLine ? 1 : 0}|${payload.fontSize}|${payload.colorPreset}|${payload.locked ? 1 : 0}|${payload.lyricOffsetMs ?? 0}|${quantizedProgress}`;
  if (!force && key === lastLyricsBroadcastKey) return;
  lastLyricsBroadcastKey = key;
  void tauriSystemBridge.syncDesktopLyrics(payload);
  try {
    lyricsSyncChannel?.postMessage(payload);
  } catch {
    // ignore broadcast channel error
  }
}

function startDesktopLyricsBroadcast() {
  stopDesktopLyricsBroadcast();
  lastLyricsBroadcastKey = '';
  pushDesktopLyricsSnapshot(true);
  lyricsSyncTimer = setInterval(() => {
    pushDesktopLyricsSnapshot(false);
  }, 85);
}

function stopDesktopLyricsBroadcast() {
  if (lyricsSyncTimer !== null) {
    clearInterval(lyricsSyncTimer);
    lyricsSyncTimer = null;
  }
}

function switchCloseToDirectQuit() {
  settings.setDesktopCloseToTray(false);
  desktop.trayHintVisible = false;
  ui.showToast(t('common.done'));
}

watch(
  () => accounts.activeAccount?.userid,
  (uid) => {
    if (isDesktopRuntime() && plugins.hasDeviceConnectCapability) {
      void connect.syncAccountFingerprintToPc(uid);
    }
  },
);

async function activatePcConnectRuntime() {
  if (!isDesktopRuntime()) return;
  connect.configureSmartBehavior({
    isLocalPlaying: () => player.isPlaying,
    getLocalTrackKey: () => {
      const s = player.currentSong;
      return s ? `${s.title.trim().toLowerCase()}::${String(s.artist || '').trim().toLowerCase()}` : '';
    },
    getLocalPositionMs: () => Math.round(player.getInterpolatedTimeMs()),
    isContinuePromptEnabled: () => settings.connectContinuePromptEnabled,
    isExclusivePlaybackEnabled: () => settings.connectExclusivePlayback,
    getUserId: () => accounts.activeAccount?.userid,
  });
  await connect.hydrateConfig();
  await connect.syncAccountFingerprintToPc(accounts.activeAccount?.userid);
  await connect.bindPcConnectHost({
    onRemoteCommand(command, value) {
      if (command === 'toggle') void player.togglePlay();
      else if (command === 'play') void player.togglePlay(true);
      else if (command === 'pause') void player.togglePlay(false);
      else if (command === 'next') void player.next();
      else if (command === 'previous') void player.previous(true);
      else if (command === 'seek' && typeof value === 'number') void player.seek(value);
      else if (command === 'volume' && typeof value === 'number') desktop.setVolume(value);
      else if (command === 'favorite' && player.currentSong) void player.toggleFavorite(player.currentSong);
      else if (command === 'playMode') player.cyclePlayMode();
      else if (command === 'playIndex' && typeof value === 'number') {
        const idx = Math.max(0, Math.min(player.queue.length - 1, Math.round(value)));
        if (player.queue[idx]) void player.playQueue(player.queue, idx);
      }
      setTimeout(() => emitPcConnectSnapshotNow(), 120);
    },
    async onHandoffIncoming(payload, fromName) {
      if (payload.queue.length > 0) {
        await player.applyHandoffState(payload);
        emitPcConnectSnapshotNow();
        ui.showToast(`已從「${fromName}」精準接力播放`);
      }
    },
    onHandoffPulled(toName) {
      if (player.isPlaying) {
        void player.togglePlay(false);
      }
      emitPcConnectSnapshotNow();
      ui.showToast(`已無縫流轉至「${toName}」繼續播放`);
    },
    onQueueInsertNext(song, fromName) {
      player.addToQueueNext(song);
      emitPcConnectSnapshotNow();
      ui.showToast(`已將「${fromName}」推送的《${song.title}》加入下一首播放`);
    },
    onStatsMerge(payload, fromName) {
      void mergeIncomingLanStatsPayload(payload).then(() => {
        void refreshCachedPcStatsEnvelope();
        ui.showToast(`已與「${fromName}」完成聽歌檔案雙向累加同步`);
      });
    },
    onTrackReceived(ev) {
      ui.showToast(`收到區域網曲目：${ev.fileName}`, 3200);
      if (ev.autoPlay && ev.path) {
        const cleanTitle = ev.fileName.replace(/\.[^.]+$/, '') || ev.fileName;
        void player.playSong({
          id: `lan_recv_pc_${Date.now()}`,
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
      ui.showToast(`「${peer.deviceName || '迷音手機端'}」已連線本臺電腦`, 2600);
    },
    onPeerDisconnected(ev) {
      const label = ev.deviceName || '移動裝置';
      const msg =
        ev.reason === 'client_disconnect'
          ? `「${label}」已主動斷開迷音接力連線`
          : ev.reason === 'host_revoked'
            ? `已移除裝置「${label}」的連線授權`
            : `「${label}」已離線斷開連線`;
      ui.showToast(msg, 3000);
    },
  });

  if (connectSnapTimer !== null) {
    clearInterval(connectSnapTimer);
    connectSnapTimer = null;
  }
  await refreshCachedPcStatsEnvelope();
  emitPcConnectSnapshotNow();
  void connect.syncPcLocalLibraryToNas();
  connectSnapTimer = setInterval(() => {
    emitPcConnectSnapshotNow(false);
  }, 500);
}

let cachedPcStatsEnvelopeJson = '';
let pcLastPausedAtMs = 0;
async function refreshCachedPcStatsEnvelope() {
  if (!isDesktopRuntime()) return;
  try {
    const env = await buildLocalSyncEnvelope();
    cachedPcStatsEnvelopeJson = JSON.stringify(env);
  } catch {
    // non-fatal
  }
}

watch(
  () => [stats.totalSeconds, stats.totalPlays, player.recentPlays.length] as const,
  () => {
    if (isDesktopRuntime() && plugins.hasDeviceConnectCapability) {
      void refreshCachedPcStatsEnvelope();
    }
  },
);

let cachedPcQueueDigest = '';
let cachedPcQueueJson = '[]';
let lastPcSnapshotPushedAt = 0;

function getSerializedPcQueueJson(): string {
  const list = player.queue;
  const len = Math.min(list.length, 120);
  const head = len > 0 ? list[0]?.id || '' : '';
  const tail = len > 0 ? list[len - 1]?.id || '' : '';
  const cur = player.currentSong?.id || '';
  const digest = `${list.length}:${len}:${head}:${tail}:${cur}:${player.currentIndex}`;
  if (digest !== cachedPcQueueDigest) {
    cachedPcQueueDigest = digest;
    cachedPcQueueJson = JSON.stringify(list.slice(0, 120));
  }
  return cachedPcQueueJson;
}

function emitPcConnectSnapshotNow(force = true) {
  if (!isDesktopRuntime() || !plugins.hasDeviceConnectCapability) return;
  const now = Date.now();
  if (!force && !player.isPlaying && !connect.hasLivePeers && now - lastPcSnapshotPushedAt < 5000) {
    return;
  }
  lastPcSnapshotPushedAt = now;
  const s = player.currentSong;
  const lp = buildDesktopLyricsPayload();
  void connect.pushPcPlaybackSnapshot({
    title: s?.title || '',
    artist: s?.artist || '',
    album: s?.album || '',
    coverUrl: s?.coverUrl || '',
    isPlaying: player.isPlaying,
    positionMs: Math.round(player.getInterpolatedTimeMs()),
    durationMs: Math.round(player.durationMs || (s?.duration || 0) * 1000),
    volume: desktop.muted ? 0 : desktop.volume,
    playMode: player.playMode,
    isFavorite: player.isCurrentFavorite,
    lyricLine: lp.currentLine,
    nextLyricLine: lp.nextLine,
    qualityLabel: player.activeAudioSpec?.codec || player.activeStreamQuality || 'FLAC',
    queueJson: getSerializedPcQueueJson(),
    currentIndex: player.currentIndex,
    statsJson: cachedPcStatsEnvelopeJson || JSON.stringify({ totalSeconds: stats.totalSeconds }),
    pausedAtMs: player.isPlaying ? 0 : pcLastPausedAtMs,
    updatedAtMs: now,
  });
}

watch(
  () => player.isPlaying,
  (playing, prevPlaying) => {
    if (playing) {
      pcLastPausedAtMs = 0;
      void connect.notifyLocalPlaybackStarted();
    } else {
      if (prevPlaying || (player.currentSong && pcLastPausedAtMs === 0)) {
        pcLastPausedAtMs = Date.now();
      }
      connect.evaluateContinuePlayingPrompt(false);
    }
    emitPcConnectSnapshotNow();
  },
);

watch(
  () => [player.currentSong?.id, player.currentIndex] as const,
  () => {
    if (!player.isPlaying && player.currentSong) {
      pcLastPausedAtMs = Date.now();
    }
    emitPcConnectSnapshotNow();
  },
);

async function handleContinueFromRemoteOnDesktop() {
  if (pullingContinueDesktop.value) return;
  pullingContinueDesktop.value = true;
  try {
    const prompt = connect.continuePlayingPrompt;
    const sourceName = prompt?.deviceName || connect.activeRemoteHost?.deviceName || '移動裝置';
    if ((!connect.activeRemoteHost || !connect.isHostOnline) && prompt) {
      const target = connect.uniqueSelectablePeers.find(
        (p) =>
          p.deviceId === prompt.deviceId ||
          (prompt.hostIp && prompt.port && p.hostIp === prompt.hostIp && p.port === prompt.port),
      );
      if (target) {
        await connect.selectTargetHost(target, accounts.activeAccount?.userid);
      }
    }
    const res = await connect.pullHandoffFromRemoteHost({ forceAutoPlay: true });
    if (res.ok && res.queue.length > 0) {
      connect.dismissContinuePlayingPrompt();
      await player.applyHandoffState(res);
      emitPcConnectSnapshotNow();
      ui.showToast(`已從「${sourceName}」無縫接力到電腦播放`);
    } else {
      ui.showToast(res.error || '未能拉取對方播放佇列，請確認手機端已開啟被控接力', 2800);
    }
  } finally {
    pullingContinueDesktop.value = false;
  }
}

function stopPcConnectRuntime() {
  if (connectSnapTimer !== null) {
    clearInterval(connectSnapTimer);
    connectSnapTimer = null;
  }
  if (isDesktopRuntime()) {
    void connect.deactivatePcConnectHost();
  }
}

watch(
  () => plugins.hasDeviceConnectCapability,
  (enabled) => {
    if (!isDesktopRuntime()) return;
    if (enabled) {
      void activatePcConnectRuntime();
    } else {
      stopPcConnectRuntime();
    }
  },
);

watch(
  () => desktop.desktopLyricsState.visible,
  (visible) => {
    if (visible) {
      startDesktopLyricsBroadcast();
    } else {
      stopDesktopLyricsBroadcast();
    }
  },
  { immediate: true },
);

watch(
  () =>
    [
      player.currentSong?.hash,
      player.isPlaying,
      player.lyrics.lines.length,
      settings.showTranslation,
      settings.desktopLyricsDualLine,
      settings.desktopLyricsFontSize,
      settings.desktopLyricsColor,
      desktop.desktopLyricsState.locked,
    ] as const,
  () => {
    if (desktop.desktopLyricsState.visible) {
      pushDesktopLyricsSnapshot(true);
    }
  },
);

// Sync dynamic album palette to CSS variables for subtle ambient glass refraction
watch(
  () => player.palette,
  (pal) => {
    if (typeof document === 'undefined' || !pal) return;
    const root = document.documentElement.style;
    const [c1, c2, c3, c4] = pal.fluidColors;
    root.setProperty('--fluid-1', c1);
    root.setProperty('--fluid-2', c2);
    root.setProperty('--fluid-3', c3);
    root.setProperty('--fluid-4', c4);
  },
  { immediate: true, deep: true },
);

function pushTrayMenuSnapshot() {
  if (!isDesktopRuntime()) return;
  const s = player.currentSong;
  const dur = player.durationMs || (s?.duration ? s.duration * 1000 : 0);
  const pos = player.getInterpolatedTimeMs();
  const isDark =
    typeof document !== 'undefined' ? document.documentElement.classList.contains('dark') : true;
  const accentColor =
    settings.accentMode === 'classic-red'
      ? '#fa2d48'
      : settings.accentMode === 'apple-red'
        ? '#6b96ff'
        : player.palette?.accentDark || '#fa2d48';
  const payload: TrayMenuSyncPayload = {
    title: s?.title || '',
    artist: s?.artist || '',
    coverUrl: s?.coverUrl || '',
    isPlaying: player.isPlaying,
    isFavorite: player.isCurrentFavorite,
    progress: dur > 0 ? Math.max(0, Math.min(1, pos / dur)) : 0,
    volume: desktop.volume,
    muted: desktop.muted,
    miniMode: desktop.miniPlayerMode,
    lyricsVisible: desktop.desktopLyricsState.visible,
    lyricsLocked: desktop.desktopLyricsState.locked,
    dark: isDark,
    accentColor,
  };
  void tauriSystemBridge.syncTrayState(payload).catch(() => {});
  try {
    traySyncChannel?.postMessage({ type: 'state', payload });
  } catch {
    // ignore
  }
}

watch(
  () => [
    player.currentSong?.id,
    player.currentSong?.coverUrl,
    player.isPlaying,
    player.isCurrentFavorite,
    Math.floor(player.currentTimeMs / 2500),
    desktop.volume,
    desktop.muted,
    desktop.miniPlayerMode,
    desktop.desktopLyricsState.visible,
    desktop.desktopLyricsState.locked,
    settings.appearance,
    settings.accentMode,
    player.palette?.accentDark,
  ],
  () => {
    pushTrayMenuSnapshot();
  },
);

onMounted(async () => {
  if (typeof document !== 'undefined') {
    document.body.classList.add('is-desktop-mode');
    ensureDesktopLiquidGlassSvgFilter();
  }
  if (typeof window !== 'undefined') {
    window.addEventListener('resize', onWindowResize);
    syncResponsiveWindowTier('mount');
  }
  settings.applyDesktopVisualPrefs();
  await prewarmTauriBindings();
  // Sync saved desktop volume, transition mode & LUFS loudness into Rust engine immediately on startup
  void echoPlayer.setVolume?.(desktop.muted ? 0 : desktop.volume);
  void echoPlayer.setTransitionConfig?.({
    mode: settings.transitionMode,
    durationMs: settings.transitionDurationMs,
    beatSync: settings.transitionBeatSync,
    fadeInEnabled: settings.playbackFadeInEnabled,
    fadeInMs: settings.playbackFadeInMs,
  });
  void echoPlayer.setLoudnessConfig?.({
    enabled: settings.volumeLeveling,
    targetLufs: settings.volumeTargetLufs,
  });
  await desktop.syncWindowState();
  await desktop.refreshOutputDevices();

  if (typeof BroadcastChannel !== 'undefined') {
    lyricsCmdChannel = new BroadcastChannel('melune-desktop-lyrics-cmd');
    lyricsSyncChannel = new BroadcastChannel('melune-desktop-lyrics-sync');
    traySyncChannel = new BroadcastChannel('melune-tray-menu');
    lyricsCmdChannel.onmessage = (ev) => {
      const action = ev.data?.action;
      if (action === 'togglePlay') void player.togglePlay();
      else if (action === 'next') void player.next();
      else if (action === 'previous') void player.previous();
      else if (action === 'offsetBack' || action === 'offsetForward' || action === 'offsetReset') {
        const s = player.currentSong;
        if (!s) return;
        const key = s.hash ? s.hash.toLowerCase() : s.id;
        if (action === 'offsetReset') {
          settings.resetLyricOffset(key);
        } else {
          settings.adjustLyricOffset(key, action === 'offsetForward' ? 500 : -500);
        }
        pushDesktopLyricsSnapshot(true);
      }
    };
  }

  if (isDesktopRuntime()) {
    if (plugins.hasDeviceConnectCapability) {
      void activatePcConnectRuntime();
    }

    const lyricsSt = await tauriSystemBridge.getDesktopLyricsState().catch(() => null);
    if (lyricsSt) {
      desktop.desktopLyricsState = lyricsSt;
    }
    unlistenWindowState = await tauriSystemBridge
      .onWindowStateChange((next) => {
        desktop.windowState = next;
        desktop.miniPlayerMode = Boolean(next.miniMode);
      })
      .catch(() => null);
    unlistenLyricsState = await tauriSystemBridge
      .onDesktopLyricsStateChange((next) => {
        desktop.desktopLyricsState = next;
      })
      .catch(() => null);
    unlistenTrayHint = await tauriSystemBridge
      .onMinimizedToTrayHint(() => {
        desktop.trayHintVisible = true;
      })
      .catch(() => null);
    unlistenOutputDevice = await echoPlayer
      .onOutputDeviceChanged((ev) => {
        void desktop.refreshOutputDevices();
        if (ev.isAuto && ev.deviceName) {
          const prefix = ev.fellBackToDefault ? '原輸出裝置已斷開，已自動切回：' : '音訊輸出已自動切換：';
          ui.showToast(`${prefix}${ev.deviceName}`, 2400);
        }
      })
      .catch(() => null);
    unlistenTrayCommand = await tauriSystemBridge
      .onTrayCommand((ev) => {
        if (ev.action === 'toggle_favorite' && player.currentSong) {
          void player.toggleFavorite(player.currentSong);
        } else if (ev.action === 'volume' && typeof ev.value === 'number') {
          desktop.setVolume(ev.value);
        } else if (ev.action === 'toggle_mute') {
          desktop.toggleMute();
        } else if (ev.action === 'open_settings') {
          void router.push('/desktop/settings');
        }
        pushTrayMenuSnapshot();
      })
      .catch(() => null);
    pushTrayMenuSnapshot();
  }
});

onUnmounted(() => {
  if (typeof window !== 'undefined') {
    window.removeEventListener('resize', onWindowResize);
  }
  if (connectSnapTimer !== null) {
    clearInterval(connectSnapTimer);
    connectSnapTimer = null;
  }
  stopDesktopLyricsBroadcast();
  if (typeof document !== 'undefined') {
    document.body.classList.remove('is-desktop-mode');
    (document.documentElement.style as unknown as Record<string, string>).zoom = '';
  }
  if (unlistenWindowState) {
    unlistenWindowState();
    unlistenWindowState = null;
  }
  if (unlistenLyricsState) {
    unlistenLyricsState();
    unlistenLyricsState = null;
  }
  if (unlistenTrayHint) {
    unlistenTrayHint();
    unlistenTrayHint = null;
  }
  if (unlistenOutputDevice) {
    unlistenOutputDevice();
    unlistenOutputDevice = null;
  }
  if (unlistenTrayCommand) {
    unlistenTrayCommand();
    unlistenTrayCommand = null;
  }
  lyricsCmdChannel?.close();
  lyricsSyncChannel?.close();
  traySyncChannel?.close();
});
</script>

<template>
  <!-- Apple Music Compact Always-on-Top MiniPlayer Mode -->
  <DesktopMiniPlayer v-if="desktop.miniPlayerMode" />

  <!-- Full Apple Music macOS Edge-to-Edge Native Desktop Workspace -->
  <div
    v-else
    class="is-desktop-shell w-full h-full flex flex-col overflow-hidden relative bg-[#000000] text-[var(--text-primary)]"
    data-desktop-shell
    @dragenter="onShellDragEnter"
    @dragover="onShellDragOver"
    @dragleave="onShellDragLeave"
    @drop="onShellDrop"
  >
    <!-- macOS Depth-Recede Main Workspace Container (Spotify × Apple Music Inset Rounded Canvas) -->
    <div
      class="dt-workspace-depth w-full h-full flex flex-col overflow-hidden relative bg-[var(--dt-frame-bg)]"
      :class="{
        'is-stage-open': desktop.immersiveOpen && settings.desktopImmersiveMotion,
        'dt-window-rim': !desktop.windowState.maximized && !desktop.windowState.fullscreen,
      }"
      data-desktop-workspace-depth
    >
      <!-- Subtle Album Ambient Tint -->
      <div class="dt-ambient-layer" :class="{ 'is-disabled': !settings.desktopAmbientTint }" />

      <!-- Top Frameless Unified Titlebar -->
      <DesktopTitlebar />

      <!-- Classic 3-Column 16px Rounded Floating Island Workspace (Full-Height Sidebar | Rounded Editorial Stage + Compact Dock | Rounded Inspector) -->
      <div class="flex-1 min-h-0 flex gap-2.5 px-2.5 pb-2.5 relative z-10 overflow-hidden" data-desktop-inset-workspace>
        <!-- Left Full-Height Translucent Rounded Island Sidebar (Zero Dock Overlap!) -->
        <DesktopSidebar />

        <!-- Center Rounded Editorial Canvas + Compact Floating Liquid Glass Player Capsule -->
        <main
          class="dt-content-stage dt-canvas-panel flex-1 min-w-0 h-full relative overflow-hidden flex flex-col"
          data-desktop-rounded-canvas
        >
          <div class="flex-1 min-h-0 relative overflow-hidden">
            <router-view v-slot="{ Component, route: currentRoute }">
              <KeepAlive include="DesktopHomeView,DesktopLibraryView,DesktopSearchView">
                <component
                  :is="resolveDesktopRouteComponent(currentRoute, Component)"
                  :key="currentRoute.meta?.depth ? currentRoute.fullPath : String(currentRoute.name)"
                  class="w-full h-full dt-route-enter"
                />
              </KeepAlive>
            </router-view>
          </div>

          <!-- Smart Continue-Playing Floating Capsule (Phone / Tablet Playing or Recently Paused <=15m -> 1-click resume on PC) -->
          <Transition name="dt-popover">
            <div
              v-if="plugins.hasDeviceConnectCapability && connect.continuePlayingPrompt && !connect.handoffSuggestion"
              class="pointer-events-auto absolute left-1/2 -translate-x-1/2 bottom-[92px] z-[35] dt-popover rounded-full pl-2 pr-2 py-1.5 flex items-center gap-2.5 max-w-[520px]"
              data-desktop-continue-capsule
            >
              <div class="relative shrink-0">
                <img
                  v-if="connect.continuePlayingPrompt.coverUrl"
                  :src="connect.continuePlayingPrompt.coverUrl"
                  class="w-8 h-8 rounded-full object-cover bg-[var(--bg-subtle)]"
                  alt=""
                />
                <div
                  v-else
                  class="w-8 h-8 rounded-full bg-[var(--bg-subtle)] am-accent-text flex items-center justify-center"
                >
                  <Icon :icon="iconDevices" class="w-4 h-4" />
                </div>
                <span
                  class="absolute -bottom-0.5 -right-0.5 w-2.5 h-2.5 rounded-full border-[1.5px] border-[var(--bg-canvas)]"
                  :class="connect.continuePlayingPrompt.remoteState === 'playing' ? 'bg-[#34c759]' : 'bg-[#ff9f0a]'"
                />
              </div>
              <div class="min-w-0 text-[11.5px] leading-tight">
                <div class="flex items-center gap-1.5 font-semibold text-[var(--text-primary)] truncate">
                  <span
                    class="px-1.5 py-0.5 rounded-full text-[9.5px] font-bold shrink-0"
                    :class="connect.continuePlayingPrompt.remoteState === 'playing' ? 'pt-tone-success' : 'pt-tone-warning'"
                  >
                    {{ connect.continuePlayingPrompt.remoteState === 'playing' ? '正在播放' : '剛剛暫停' }}
                  </span>
                  <span class="truncate">
                    繼續播放{{ formatDevicePlatformLabel(connect.continuePlayingPrompt.platform) }}「{{ connect.continuePlayingPrompt.deviceName }}」
                  </span>
                </div>
                <div class="text-[10.5px] text-[var(--text-secondary)] truncate mt-0.5">
                  {{ connect.continuePlayingPrompt.title }}
                  <span v-if="connect.continuePlayingPrompt.artist"> · {{ connect.continuePlayingPrompt.artist }}</span>
                </div>
              </div>
              <button
                type="button"
                class="h-7 px-3 rounded-full border-0 bg-[var(--accent)] text-[var(--accent-fg)] text-[11.5px] font-semibold inline-flex items-center gap-1 cursor-pointer dt-spring-press shrink-0"
                :disabled="pullingContinueDesktop"
                data-desktop-continue-btn
                @click="handleContinueFromRemoteOnDesktop"
              >
                <Icon :icon="iconPlayerPlayFilled" class="w-3 h-3" />
                <span>{{ pullingContinueDesktop ? '接力中' : '立即接力' }}</span>
              </button>
              <button
                type="button"
                class="w-6 h-6 rounded-full border-0 bg-[var(--dt-glass-pill-bg)] hover:bg-[var(--dt-hover-row)] text-[var(--text-secondary)] flex items-center justify-center cursor-pointer shrink-0"
                aria-label="關閉續播提示"
                @click="connect.dismissContinuePlayingPrompt()"
              >
                <Icon :icon="iconX" class="w-3.5 h-3.5" />
              </button>
            </div>
          </Transition>

          <!-- Plugin-Driven Continuity Handoff Floating Capsule (auto-dismisses after 6.5s) -->
          <Transition name="dt-popover">
            <div
              v-if="plugins.hasDeviceConnectCapability && connect.handoffSuggestion"
              class="pointer-events-auto absolute left-1/2 -translate-x-1/2 bottom-[92px] z-[35] dt-popover rounded-full pl-2 pr-2.5 py-1.5 flex items-center gap-2.5 max-w-[440px]"
              data-desktop-handoff-capsule
            >
              <img
                v-if="connect.handoffSuggestion.coverUrl"
                :src="connect.handoffSuggestion.coverUrl"
                class="w-7 h-7 rounded-full object-cover shrink-0"
                alt=""
              />
              <div class="min-w-0 text-[11.5px] leading-tight">
                <div class="font-semibold text-[var(--text-primary)] truncate">
                  來自「{{ connect.handoffSuggestion.fromDeviceName }}」接力 · {{ connect.handoffSuggestion.title }}
                </div>
                <div class="text-[10.5px] text-[var(--text-tertiary)] truncate">
                  {{ connect.handoffSuggestion.artist }}
                </div>
              </div>
              <button
                type="button"
                class="w-6 h-6 rounded-full border-0 bg-[var(--dt-glass-pill-bg)] hover:bg-[var(--dt-hover-row)] text-[var(--text-secondary)] flex items-center justify-center cursor-pointer shrink-0"
                @click="connect.dismissHandoffSuggestion()"
              >
                <Icon :icon="iconX" class="w-3.5 h-3.5" />
              </button>
            </div>
          </Transition>

          <!-- Smooth Apple Music Bottom Edge Veil so scrolling cards never bleed through the floating dock -->
          <div class="dt-dock-bottom-veil" aria-hidden="true" />

          <!-- Compact Floating Liquid Glass Player Dock Capsule — strictly centered inside center stage (never touches sidebar/inspector!) -->
          <div
            class="pointer-events-none absolute inset-x-0 bottom-0 z-30 flex justify-center px-3 pb-3"
            data-desktop-centered-dock-host
          >
            <div class="pointer-events-auto w-full max-w-[780px] 2xl:max-w-[860px]">
              <DesktopPlayerDock />
            </div>
          </div>
        </main>

        <!-- Right 3rd-Column Translucent Rounded Inspector (Now Playing + Lyrics | Queue | Comments | Similar) -->
        <DesktopRightInspector />
      </div>
    </div>

    <!-- First-Time Minimized-to-Tray Gentle Liquid Glass Hint Card -->
    <Transition name="dt-popover">
      <div
        v-if="desktop.trayHintVisible"
        class="dt-popover fixed top-[60px] right-4 z-[120] w-[332px] rounded-[18px] p-3.5 space-y-2.5 select-none"
        data-desktop-tray-hint
      >
        <div class="flex items-start justify-between gap-2">
          <div>
            <div class="text-[13px] font-bold text-[var(--text-primary)]">
              {{ t('desktop.trayHint.title') }}
            </div>
            <p class="text-[11.5px] text-[var(--text-secondary)] mt-1 mb-0 leading-relaxed">
              {{ t('desktop.trayHint.desc') }}
            </p>
          </div>
          <button
            type="button"
            class="w-6 h-6 rounded-full border-0 bg-[var(--bg-subtle)] text-[var(--text-secondary)] flex items-center justify-center cursor-pointer shrink-0"
            @click="desktop.trayHintVisible = false"
          >
            <Icon :icon="iconX" class="w-3.5 h-3.5" />
          </button>
        </div>
        <div class="flex items-center justify-end gap-2">
          <button
            type="button"
            class="h-7 px-3 rounded-full border border-[var(--hairline)] bg-[var(--bg-subtle)] hover:bg-[var(--dt-hover-row)] text-[11.5px] font-semibold text-[var(--text-primary)] cursor-pointer"
            @click="switchCloseToDirectQuit"
          >
            {{ t('desktop.trayHint.switchDirect') }}
          </button>
          <button
            type="button"
            class="h-7 px-3 rounded-full border-0 bg-[var(--accent)] text-[var(--accent-fg)] text-[11.5px] font-semibold cursor-pointer"
            @click="desktop.trayHintVisible = false"
          >
            {{ t('desktop.trayHint.gotIt') }}
          </button>
        </div>
      </div>
    </Transition>

    <!-- Global External Audio File Drag-and-Drop Veil -->
    <Transition name="dt-popover">
      <div
        v-if="audioFileDragOver"
        class="fixed inset-0 z-[150] bg-black/42 backdrop-blur-md flex items-center justify-center p-8 pointer-events-none select-none"
        data-desktop-audio-dropzone
      >
        <div
          class="dt-popover max-w-[460px] w-full rounded-[28px] p-8 border-2 border-dashed border-[var(--accent)] flex flex-col items-center text-center gap-3 shadow-2xl"
        >
          <div class="w-16 h-16 rounded-2xl bg-[var(--accent)] text-[var(--accent-fg)] flex items-center justify-center shadow-lg">
            <Icon :icon="iconUpload" class="w-8 h-8" />
          </div>
          <div class="text-[18px] font-bold text-[var(--text-primary)]">
            {{ t('desktop.local.dropTitle') }}
          </div>
          <p class="text-[12.5px] text-[var(--text-secondary)] m-0 leading-relaxed">
            {{ t('desktop.local.dropDesc') }}
          </p>
        </div>
      </div>
    </Transition>

    <!-- Full-Window / Full-Screen Immersive Stage -->
    <DesktopImmersiveStage />

    <!-- Global Desktop Glass Right-Click Menu & Modals -->
    <DesktopContextMenu />
    <DesktopImportPlaylistModal />
    <DesktopTrackDiagnosticsModal />
  </div>
</template>
