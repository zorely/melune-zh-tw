<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue';
import { Icon } from '@iconify/vue';
import iconDeviceDesktop from '@iconify/icons-tabler/device-desktop';
import iconDeviceTablet from '@iconify/icons-tabler/device-tablet';
import iconDeviceMobile from '@iconify/icons-tabler/device-mobile';
import iconDevices from '@iconify/icons-tabler/devices';
import iconBroadcast from '@iconify/icons-tabler/broadcast';
import iconRefresh from '@iconify/icons-tabler/refresh';
import iconQrcode from '@iconify/icons-tabler/qrcode';
import iconPlayerPlayFilled from '@iconify/icons-tabler/player-play-filled';
import iconPlayerPauseFilled from '@iconify/icons-tabler/player-pause-filled';
import iconPlayerTrackPrevFilled from '@iconify/icons-tabler/player-track-prev-filled';
import iconPlayerTrackNextFilled from '@iconify/icons-tabler/player-track-next-filled';
import iconHeart from '@iconify/icons-tabler/heart';
import iconHeartFilled from '@iconify/icons-tabler/heart-filled';
import iconArrowUpRight from '@iconify/icons-tabler/arrow-up-right';
import iconArrowDownLeft from '@iconify/icons-tabler/arrow-down-left';
import iconChevronDown from '@iconify/icons-tabler/chevron-down';
import iconChevronRight from '@iconify/icons-tabler/chevron-right';
import iconVolume from '@iconify/icons-tabler/volume';
import iconVolumeOff from '@iconify/icons-tabler/volume-off';
import iconSearch from '@iconify/icons-tabler/search';
import iconDisc from '@iconify/icons-tabler/disc';
import iconCloud from '@iconify/icons-tabler/cloud';
import iconChartBar from '@iconify/icons-tabler/chart-bar';
import iconWifi from '@iconify/icons-tabler/wifi';
import iconWifiOff from '@iconify/icons-tabler/wifi-off';
import iconCheck from '@iconify/icons-tabler/check';
import iconServer from '@iconify/icons-tabler/server';
import iconPlugOff from '@iconify/icons-tabler/plug-off';
import iconAlertTriangle from '@iconify/icons-tabler/alert-triangle';
import iconPlaylist from '@iconify/icons-tabler/playlist';
import { useApplePaneTransition } from '@/composables/useApplePaneTransition';
import {
  formatDevicePlatformLabel,
  getDefaultLocalClientName,
  useConnectStore,
  type SelectableConnectPeer,
} from '@/services/sync/meluneConnectService';
import { executeFullWebDavSync, executeLanStatsSync } from '@/services/sync/meluneSyncRunner';
import { WEBDAV_PRESETS, type WebDavPresetId } from '@/services/sync/webdavSyncService';
import type { ConnectNasTrackMeta } from '@/platform/tauriBridges';
import { useAccountsStore } from '@/stores/accounts';
import { usePlayerStore } from '@/stores/player';
import { useSettingsStore } from '@/stores/settings';
import { useUiStore } from '@/stores/ui';
import { echoSystem } from '@/native/echoSystem';
import { buildQrSvgPath } from '@/utils/qrSvg';

type PanelTab = 'relay' | 'nas' | 'cloud';
type NasFilter = 'all' | 'lossless' | 'dsd';

const props = withDefaults(
  defineProps<{
    active?: boolean;
  }>(),
  { active: true },
);

const emit = defineEmits<{
  (e: 'close'): void;
  (e: 'active-scroll-el', el: HTMLElement | null): void;
}>();

const connect = useConnectStore();
const accounts = useAccountsStore();
const player = usePlayerStore();
const settings = useSettingsStore();
const ui = useUiStore();

const relayScrollRef = ref<HTMLElement | null>(null);
const nasScrollRef = ref<HTMLElement | null>(null);
const cloudScrollRef = ref<HTMLElement | null>(null);

const activeTab = ref<PanelTab>('relay');
const scanning = ref(false);
const qrScanning = ref(false);
const lanStatsSyncing = ref(false);
const manualOpen = ref(false);
const manualIp = ref('');
const manualPort = ref(43828);
const manualPin = ref('');
const pairingManual = ref(false);
const disconnecting = ref(false);
const hostQrExpanded = ref(false);
const syncingLocalHostLib = ref(false);
const remoteQueueExpanded = ref(false);

// Interactive Remote Progress Scrubber state (optimistic drag, zero poll jump!)
const seekTrackRef = ref<HTMLElement | null>(null);
const isDraggingSeek = ref(false);
const dragSeekMs = ref(0);
let seekSyncHoldUntil = 0;

// PC Lossless NAS browser state
const nasQuery = ref('');
const nasFilter = ref<NasFilter>('all');
let nasSearchTimer: ReturnType<typeof setTimeout> | null = null;

// WebDAV cloud disclosure state
const davConfigOpen = ref(false);
const davTesting = ref(false);

// 120Hz Silky Optimistic Volume Slider state (zero poll snap-back!)
const volumeTrackRef = ref<HTMLElement | null>(null);
const localVolumePct = ref(85);
const isDraggingVolume = ref(false);
let volumeSyncHoldUntil = 0;
let volumeSendTimer: ReturnType<typeof setTimeout> | null = null;
let lastVolumeSentAt = 0;
let pendingVolumePct: number | null = null;

const remotePb = computed(() => connect.remoteStatus?.playback || null);
const remotePlatformLabel = computed(() =>
  formatDevicePlatformLabel(connect.activeRemoteHost?.platform || 'windows'),
);
const localSelfLabel = computed(() => {
  const name = getDefaultLocalClientName();
  return name.includes('平板') ? '平板' : '手機';
});

const allSelectablePeers = computed<SelectableConnectPeer[]>(() => connect.uniqueSelectablePeers);

const unconnectedDiscoveredPeers = computed<SelectableConnectPeer[]>(() =>
  connect.uniqueSelectablePeers.filter(
    (p) => !(isLiveConnected.value && connect.activeRemoteHost?.deviceId === p.deviceId),
  ),
);

const localHostQr = computed(() =>
  buildQrSvgPath(
    connect.hostInfo.pairingUrl || `http://${connect.hostInfo.hostIp}:${connect.hostInfo.port}/`,
  ),
);

const localHostPinFormatted = computed(() => {
  const raw = String(connect.hostInfo.pin || '').trim();
  return raw.length === 6 ? `${raw.slice(0, 3)} · ${raw.slice(3)}` : raw || '--- · ---';
});

const displaySeekPosMs = computed(() => {
  const dur = Math.max(0, Number(remotePb.value?.durationMs || 0));
  if (isDraggingSeek.value || Date.now() < seekSyncHoldUntil) {
    return Math.max(0, Math.min(dur || dragSeekMs.value, dragSeekMs.value));
  }
  return Math.max(0, Math.min(dur || Number(remotePb.value?.positionMs || 0), Number(remotePb.value?.positionMs || 0)));
});

const displaySeekPct = computed(() => {
  const dur = Number(remotePb.value?.durationMs || 0);
  if (dur <= 0) return 0;
  return Math.max(0, Math.min(100, (displaySeekPosMs.value / dur) * 100));
});

function getPlatformIcon(platform?: string) {
  const p = String(platform || '').toLowerCase();
  if (p.includes('tablet') || p.includes('ipad')) return iconDeviceTablet;
  if (p.includes('phone') || p === 'android' || p === 'ios') return iconDeviceMobile;
  if (p.includes('win') || p.includes('mac') || p.includes('desktop') || p.includes('linux')) {
    return iconDeviceDesktop;
  }
  return iconDevices;
}

function formatMsClock(ms: number): string {
  const s = Math.max(0, Math.floor((ms || 0) / 1000));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${m}:${String(r).padStart(2, '0')}`;
}

function computeSeekMsFromClientX(clientX: number): number {
  const el = seekTrackRef.value;
  const dur = Number(remotePb.value?.durationMs || 0);
  if (!el || dur <= 0) return 0;
  const rect = el.getBoundingClientRect();
  if (rect.width <= 0) return 0;
  const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
  return Math.round(ratio * dur);
}

function onSeekPointerDown(e: PointerEvent) {
  if (!remotePb.value?.durationMs) return;
  const target = e.currentTarget as HTMLElement | null;
  target?.setPointerCapture?.(e.pointerId);
  isDraggingSeek.value = true;
  seekSyncHoldUntil = Date.now() + 1200;
  dragSeekMs.value = computeSeekMsFromClientX(e.clientX);
  echoSystem.haptic('light');
}

function onSeekPointerMove(e: PointerEvent) {
  if (!isDraggingSeek.value) return;
  seekSyncHoldUntil = Date.now() + 1200;
  dragSeekMs.value = computeSeekMsFromClientX(e.clientX);
}

function onSeekPointerEnd(e: PointerEvent) {
  if (!isDraggingSeek.value) return;
  const target = e.currentTarget as HTMLElement | null;
  target?.releasePointerCapture?.(e.pointerId);
  isDraggingSeek.value = false;
  seekSyncHoldUntil = Date.now() + 1200;
  const targetMs = dragSeekMs.value;
  void connect.sendRemoteControl('seek', targetMs);
}

async function handleSelectPeerChip(peer: SelectableConnectPeer) {
  if (connect.activeRemoteHost?.deviceId === peer.deviceId && isLiveConnected.value) return;
  echoSystem.haptic('selection');
  const ok = await connect.selectTargetHost(peer, accounts.activeAccount?.userid);
  if (ok) {
    ui.showToast(`已切換控制「${peer.deviceName}」`);
    if (activeTab.value === 'nas') void refreshNasLibrary();
  } else {
    manualIp.value = peer.hostIp;
    manualPort.value = peer.port;
    manualOpen.value = true;
    ui.showToast(connect.lastActionError || `請掃碼或輸入「${peer.deviceName}」的 6 位配對碼`, 3000);
  }
}

async function handleSyncLocalHostLib() {
  if (syncingLocalHostLib.value) return;
  syncingLocalHostLib.value = true;
  try {
    await connect.syncAndroidLocalLibraryToHost();
    ui.showToast(`本機曲庫已索引（${connect.hostInfo.nasTrackCount || 0} 首可供其他裝置直聽）`);
  } finally {
    syncingLocalHostLib.value = false;
  }
}

async function handleRotateLocalHostPin() {
  await connect.rotatePin();
  ui.showToast('已重新整理本機 6 位配對碼');
}
const isLiveConnected = computed(
  () => Boolean(connect.activeRemoteHost) && connect.connectionState === 'connected',
);
const isConnectingState = computed(
  () =>
    Boolean(connect.activeRemoteHost) &&
    (connect.connectionState === 'connecting' || connect.connectionState === 'reconnecting'),
);
const isBrokenConnection = computed(
  () =>
    Boolean(connect.activeRemoteHost) &&
    (connect.connectionState === 'auth_expired' ||
      connect.connectionState === 'pc_disabled' ||
      connect.connectionState === 'offline'),
);

watch(
  () => remotePb.value?.volume,
  (vol) => {
    if (typeof vol !== 'number' || !Number.isFinite(vol)) return;
    if (isDraggingVolume.value || Date.now() < volumeSyncHoldUntil) return;
    localVolumePct.value = Math.max(0, Math.min(100, Math.round(vol * 100)));
  },
  { immediate: true },
);

const tabList = computed<ReadonlyArray<{ id: PanelTab; label: string }>>(() => [
  { id: 'relay', label: '接力遙控' },
  { id: 'nas', label: `${connect.activeRemoteHost ? remotePlatformLabel.value : '對方'}曲庫` },
  { id: 'cloud', label: '跨網同步' },
]);
const activeTabIndex = computed(() => Math.max(0, tabList.value.findIndex((t) => t.id === activeTab.value)));
const paneTransition = useApplePaneTransition(activeTabIndex);

function syncActiveScrollEl() {
  const el =
    activeTab.value === 'nas'
      ? nasScrollRef.value
      : activeTab.value === 'cloud'
        ? cloudScrollRef.value
        : relayScrollRef.value;
  emit('active-scroll-el', el);
}

function switchTab(next: PanelTab) {
  if (activeTab.value === next) return;
  activeTab.value = next;
}

const activePresetMeta = computed(
  () => WEBDAV_PRESETS.find((p) => p.id === connect.webdavConfig.preset) || WEBDAV_PRESETS[0],
);

const filteredNasTracks = computed<ConnectNasTrackMeta[]>(() => {
  const list = connect.nasTracks;
  if (nasFilter.value === 'all') return list;
  if (nasFilter.value === 'dsd') {
    return list.filter((t) => /^(DSF|DFF|DSD)$/i.test(t.format));
  }
  return list.filter((t) => /^(FLAC|WAV|ALAC|AIFF|DSF|DFF|DSD)$/i.test(t.format));
});

const nasTotalSizeLabel = computed(() => {
  const bytes = connect.nasTotalSizeBytes || 0;
  if (bytes <= 0) return '';
  if (bytes >= 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  return `${(bytes / (1024 * 1024)).toFixed(0)} MB`;
});

const brokenBadgeLabel = computed(() => {
  if (connect.connectionState === 'auth_expired') return '令牌已失效';
  if (connect.connectionState === 'pc_disabled') return '電腦未開啟接力';
  return '已斷開離線';
});

const brokenHeadline = computed(() => {
  if (connect.connectionState === 'auth_expired') return '配對授權已失效，需要重新掃碼配對';
  if (connect.connectionState === 'pc_disabled') return '電腦端當前已關閉「迷音接力」外掛';
  return '電腦已退出或不在同一 Wi-Fi 網路';
});

function formatDuration(sec: number): string {
  const s = Math.max(0, Math.floor(sec || 0));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${m}:${String(r).padStart(2, '0')}`;
}

function formatBadgeClass(fmt: string): string {
  const up = String(fmt || '').toUpperCase();
  if (up === 'DSF' || up === 'DFF' || up === 'DSD') return 'pt-tone-warning';
  if (up === 'FLAC' || up === 'WAV' || up === 'ALAC' || up === 'AIFF') return 'pt-tone-success';
  return 'pt-tone-info';
}

function hydrateVisibleNasCovers(list: ConnectNasTrackMeta[]) {
  const batch = list.filter((t) => t.hasCover && !connect.nasCoverMap[t.id]).slice(0, 18);
  for (const item of batch) {
    void connect.fetchRemoteNasCover(item.id);
  }
}

async function activatePanel() {
  await connect.hydrateConfig();
  void echoSystem.startLanDiscovery().catch(() => {});
  void refreshScan();
  if (connect.activeRemoteHost) {
    connect.startRemoteStatusPolling();
    if (activeTab.value === 'nas') {
      void refreshNasLibrary();
    }
  }
}

onMounted(() => {
  syncActiveScrollEl();
  if (props.active) {
    void activatePanel();
  }
});

watch(
  () => props.active,
  (isActive) => {
    if (isActive) {
      syncActiveScrollEl();
      void activatePanel();
    } else {
      connect.stopRemoteStatusPolling();
    }
  },
);

watch(activeTab, (tab) => {
  echoSystem.haptic('selection');
  syncActiveScrollEl();
  if (tab === 'nas' && isLiveConnected.value) {
    if (connect.nasTracks.length === 0) {
      void refreshNasLibrary();
    } else {
      hydrateVisibleNasCovers(filteredNasTracks.value);
    }
  }
});

watch(nasQuery, () => {
  if (!isLiveConnected.value || activeTab.value !== 'nas') return;
  if (nasSearchTimer) clearTimeout(nasSearchTimer);
  nasSearchTimer = setTimeout(() => {
    void refreshNasLibrary();
  }, 260);
});

onUnmounted(() => {
  connect.stopRemoteStatusPolling();
  if (nasSearchTimer) clearTimeout(nasSearchTimer);
  if (volumeSendTimer) clearTimeout(volumeSendTimer);
});

async function refreshScan() {
  scanning.value = true;
  try {
    await connect.scanLanHostsOnce(accounts.activeAccount?.userid);
    if (connect.activeRemoteHost) {
      await connect.verifyOrReconnectActiveHost(accounts.activeAccount?.userid, { silentFailureThreshold: 1 });
    }
  } finally {
    scanning.value = false;
  }
}

async function refreshNasLibrary() {
  const list = await connect.fetchRemoteNasLibrary(nasQuery.value);
  if (list.length > 0) {
    hydrateVisibleNasCovers(list);
  }
}

async function refreshCurrentTab() {
  if (activeTab.value === 'nas') {
    await refreshNasLibrary();
  } else {
    await refreshScan();
  }
}

defineExpose({
  refresh: refreshCurrentTab,
  isBusy: computed(() => scanning.value || connect.nasLoading),
});

function scheduleThrottledVolumeSend(pct: number, immediate = false) {
  const clamped = Math.max(0, Math.min(100, Math.round(pct)));
  pendingVolumePct = clamped;
  const now = Date.now();
  const elapsed = now - lastVolumeSentAt;

  const flush = () => {
    if (volumeSendTimer) {
      clearTimeout(volumeSendTimer);
      volumeSendTimer = null;
    }
    if (pendingVolumePct === null) return;
    const target = pendingVolumePct;
    pendingVolumePct = null;
    lastVolumeSentAt = Date.now();
    void connect.sendRemoteControl('volume', target / 100, { skipImmediatePoll: true });
  };

  if (immediate || elapsed >= 80) {
    flush();
  } else if (!volumeSendTimer) {
    volumeSendTimer = setTimeout(flush, 80 - elapsed);
  }
}

function computeVolumeFromClientX(clientX: number): number {
  const el = volumeTrackRef.value;
  if (!el) return localVolumePct.value;
  const rect = el.getBoundingClientRect();
  if (rect.width <= 0) return localVolumePct.value;
  const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
  return Math.round(ratio * 100);
}

function onVolumePointerDown(e: PointerEvent) {
  const target = e.currentTarget as HTMLElement | null;
  target?.setPointerCapture?.(e.pointerId);
  isDraggingVolume.value = true;
  volumeSyncHoldUntil = Date.now() + 900;
  const nextPct = computeVolumeFromClientX(e.clientX);
  localVolumePct.value = nextPct;
  echoSystem.haptic('light');
  scheduleThrottledVolumeSend(nextPct, false);
}

function onVolumePointerMove(e: PointerEvent) {
  if (!isDraggingVolume.value) return;
  volumeSyncHoldUntil = Date.now() + 900;
  const nextPct = computeVolumeFromClientX(e.clientX);
  if (nextPct !== localVolumePct.value) {
    if (nextPct === 0 || nextPct === 100) echoSystem.haptic('light');
    localVolumePct.value = nextPct;
    scheduleThrottledVolumeSend(nextPct, false);
  }
}

function onVolumePointerEnd(e: PointerEvent) {
  if (!isDraggingVolume.value) return;
  const target = e.currentTarget as HTMLElement | null;
  target?.releasePointerCapture?.(e.pointerId);
  isDraggingVolume.value = false;
  volumeSyncHoldUntil = Date.now() + 900;
  scheduleThrottledVolumeSend(localVolumePct.value, true);
}

async function handlePushToPc() {
  if (!connect.activeRemoteHost) return;
  if (!player.queue.length) {
    ui.showToast('當前手機暫無播放佇列');
    return;
  }
  echoSystem.haptic('medium');
  const capturedMs = Math.max(0, Math.round(player.getInterpolatedTimeMs()));
  const wasPlaying = player.isPlaying;
  if (wasPlaying) {
    await player.togglePlay(false);
  }
  const ok = await connect.pushHandoffToRemoteHost({
    queue: player.queue,
    currentIndex: Math.max(0, player.currentIndex),
    positionMs: capturedMs,
    isPlaying: true,
    playMode: player.playMode,
  });
  if (ok) {
    ui.showToast(`已精準接力至「${connect.activeRemoteHost.deviceName}」`);
    connect.startRemoteStatusPolling();
  } else {
    if (wasPlaying) void player.togglePlay(true);
    ui.showToast(connect.lastActionError || '推送失敗，請確認電腦已啟動且處於同一 Wi-Fi', 3200);
  }
}

async function handlePullToPhone() {
  echoSystem.haptic('medium');
  const res = await connect.pullHandoffFromRemoteHost({ forceAutoPlay: true });
  if (!res.ok || !res.queue.length) {
    ui.showToast(res.error || '電腦當前暫無可拉回的佇列', 3000);
    return;
  }
  await player.applyHandoffState(res);
  ui.showToast('已精準拉回手機繼續播放');
  emit('close');
}

async function handlePlayRemoteQueueIndex(index: number) {
  echoSystem.haptic('light');
  await connect.sendRemoteControl('playIndex', index);
}

async function handlePlayNasTrack(index: number) {
  const list = filteredNasTracks.value;
  if (!list.length || index < 0 || index >= list.length) return;
  echoSystem.haptic('medium');
  const songs = list
    .map((t) => connect.buildNasPlayableSong(t))
    .filter((s): s is NonNullable<typeof s> => Boolean(s));
  if (!songs.length) {
    ui.showToast('請先連線電腦裝置');
    return;
  }
  const picked = list[index];
  if (picked && picked.hasCover && !connect.nasCoverMap[picked.id]) {
    const coverUrl = await connect.fetchRemoteNasCover(picked.id);
    if (coverUrl && songs[index]) {
      songs[index].coverUrl = coverUrl;
    }
  }
  await player.playQueue(songs, index, 'sequence', { skipCrossfade: true });
  ui.showToast(`正在直連無損串流：${picked.title}`);
  emit('close');
}

async function handleRetryReconnect() {
  echoSystem.haptic('light');
  scanning.value = true;
  try {
    const ok = await connect.verifyOrReconnectActiveHost(accounts.activeAccount?.userid, {
      silentFailureThreshold: 1,
    });
    if (ok) {
      echoSystem.haptic('success');
      ui.showToast(`已重新連上「${connect.activeRemoteHost?.deviceName}」`);
      connect.startRemoteStatusPolling();
      if (activeTab.value === 'nas') void refreshNasLibrary();
    } else {
      ui.showToast(connect.connectionNotice || '暫未連上電腦，可嘗試重新掃碼配對', 3000);
    }
  } finally {
    scanning.value = false;
  }
}

async function handleDisconnect(forget = false) {
  if (disconnecting.value) return;
  echoSystem.haptic('light');
  disconnecting.value = true;
  try {
    const name = connect.activeRemoteHost?.deviceName || '電腦';
    await connect.disconnectActiveHost(forget);
    ui.showToast(forget ? `已斷開並移除「${name}」配對記錄` : `已斷開與「${name}」的連線`);
  } finally {
    disconnecting.value = false;
  }
}

async function handleScanQr() {
  if (qrScanning.value) return;
  echoSystem.haptic('medium');
  qrScanning.value = true;
  try {
    const qr = await echoSystem.scanQrCode();
    if (qr.cancelled) {
      if (qr.error) ui.showToast(qr.error, 3000);
      return;
    }
    const res = await connect.pairByQrContent(qr.content, getDefaultLocalClientName());
    if (res.ok && res.host) {
      echoSystem.haptic('success');
      ui.showToast(`已掃碼連線「${res.host.deviceName}」`);
      connect.startRemoteStatusPolling();
      void refreshNasLibrary();
    } else {
      ui.showToast(res.error || '掃碼配對失敗，請確認處於同一 Wi-Fi', 3200);
    }
  } finally {
    qrScanning.value = false;
  }
}

async function handleManualPair() {
  if (pairingManual.value) return;
  pairingManual.value = true;
  try {
    const res = await connect.pairWithHostByPin({
      hostIp: manualIp.value,
      port: manualPort.value,
      pin: manualPin.value,
      clientDeviceName: getDefaultLocalClientName(),
    });
    if (res.ok && res.host) {
      echoSystem.haptic('success');
      ui.showToast(`已連線「${res.host.deviceName}」`);
      manualPin.value = '';
      manualOpen.value = false;
      connect.startRemoteStatusPolling();
      void refreshNasLibrary();
    } else {
      ui.showToast(res.error || '配對失敗，請檢查 IP 與 6 位配對碼', 3200);
    }
  } finally {
    pairingManual.value = false;
  }
}

async function handleSyncLanStats() {
  if (lanStatsSyncing.value) return;
  lanStatsSyncing.value = true;
  try {
    const res = await executeLanStatsSync();
    ui.showToast(res.message, 3200);
  } finally {
    lanStatsSyncing.value = false;
  }
}

function selectWebDavPreset(id: WebDavPresetId) {
  const meta = WEBDAV_PRESETS.find((p) => p.id === id);
  void connect.updateWebDavConfig({
    preset: id,
    endpointUrl: meta?.placeholderUrl || connect.webdavConfig.endpointUrl,
  });
}

async function handleTestWebDav() {
  if (davTesting.value) return;
  davTesting.value = true;
  try {
    await connect.updateWebDavConfig({ ...connect.webdavConfig });
    const res = await connect.testWebDav();
    ui.showToast(res.message);
  } finally {
    davTesting.value = false;
  }
}

async function handleSyncWebDavNow() {
  await connect.updateWebDavConfig({ ...connect.webdavConfig });
  const res = await executeFullWebDavSync();
  ui.showToast(res.message);
}
</script>

<template>
  <div class="flex-1 min-h-0 flex flex-col overflow-hidden" data-mobile-connect-panel>
    <!-- Unified Official Plugin Full-Pill Segmented Switcher (.pr-segmented parity) -->
    <div class="shrink-0 px-4 pt-3 pb-2.5">
      <div class="pr-segmented" role="tablist" data-mobile-connect-tabs>
        <button
          v-for="tab in tabList"
          :key="tab.id"
          type="button"
          role="tab"
          :aria-selected="activeTab === tab.id"
          class="pr-seg-item am-tap"
          :class="{ 'is-active': activeTab === tab.id }"
          :data-connect-tab="tab.id"
          @click="switchTab(tab.id)"
        >
          <span class="truncate">{{ tab.label }}</span>
          <span
            v-if="tab.id === 'nas' && connect.nasTotal > 0"
            class="pr-seg-badge tabular-nums"
          >
            {{ connect.nasTotal }}
          </span>
        </button>
      </div>
    </div>

    <!-- Persistent 3-Pane Apple Parallax Stage (ZERO unmount, ZERO flicker, preserved scroll!) -->
    <div class="pt-pane-stage">
      <!-- ================= PANE 0: RELAY & WIRELESS REMOTE ================= -->
      <div
        ref="relayScrollRef"
        class="pt-pane am-scroll px-4 pt-1 pb-[calc(var(--safe-bottom)+28px)] space-y-3"
        :class="paneTransition.getPaneClass(0)"
        :aria-hidden="activeTabIndex !== 0"
      >
        <!-- Multi-Device Peer Switcher Rail (Only shown when 2+ distinct devices or not yet connected) -->
        <div
          v-if="allSelectablePeers.length > 1 || (!isLiveConnected && allSelectablePeers.length > 0)"
          class="flex items-center gap-2 overflow-x-auto pb-0.5 no-scrollbar"
          data-mobile-connect-peer-switcher
        >
          <button
            v-for="peer in allSelectablePeers"
            :key="`${peer.deviceId}-${peer.hostIp}`"
            type="button"
            class="h-8.5 px-3 rounded-full border-0 inline-flex items-center gap-1.5 text-[12px] font-semibold shrink-0 am-tap transition-colors"
            :class="
              connect.activeRemoteHost?.deviceId === peer.deviceId && isLiveConnected
                ? 'bg-[var(--text-primary)] text-[var(--bg-canvas)] shadow-xs'
                : 'bg-[var(--bg-card)] text-[var(--text-primary)] shadow-xs'
            "
            @click="handleSelectPeerChip(peer)"
          >
            <Icon :icon="getPlatformIcon(peer.platform)" class="w-3.5 h-3.5 shrink-0" />
            <span class="max-w-[132px] truncate">{{ peer.deviceName }}</span>
            <span
              v-if="connect.activeRemoteHost?.deviceId === peer.deviceId && isLiveConnected"
              class="w-1.5 h-1.5 rounded-full bg-[#34c759] shrink-0"
            />
          </button>
        </div>

        <!-- STATE A: VERIFIED LIVE CONNECTED — UNIFIED APPLE AIRPLAY HERO CONSOLE -->
        <template v-if="isLiveConnected && connect.activeRemoteHost">
          <section
            class="rounded-[24px] bg-[var(--bg-card)] p-4 space-y-3.5 shadow-xs"
            data-mobile-connect-active-host
          >
            <!-- Compact Single-Line Connected Device Strip (Zero Duplicate Cards!) -->
            <div class="flex items-center justify-between gap-2 pb-2.5 am-hairline-b">
              <div class="flex items-center gap-2 min-w-0">
                <span class="w-2 h-2 rounded-full bg-[#34c759] shrink-0" />
                <Icon :icon="getPlatformIcon(connect.activeRemoteHost.platform)" class="w-4 h-4 text-[var(--text-secondary)] shrink-0" />
                <span class="text-[13px] font-bold text-[var(--text-primary)] truncate">
                  {{ connect.activeRemoteHost.deviceName }}
                </span>
                <span class="text-[11px] font-mono text-[var(--text-tertiary)] truncate shrink-0">
                  {{ connect.activeRemoteHost.hostIp }}
                </span>
              </div>
              <div class="flex items-center gap-1.5 shrink-0">
                <span
                  class="text-[10.5px] font-semibold px-2 py-0.5 rounded-full shrink-0"
                  :class="remotePb?.isPlaying ? 'pt-tone-success' : 'bg-[var(--bg-subtle)] text-[var(--text-secondary)]'"
                >
                  {{ remotePb?.isPlaying ? '播放中' : '已暫停' }}
                </span>
                <button
                  type="button"
                  class="w-7 h-7 rounded-full border-0 bg-[var(--bg-subtle)] text-[var(--text-secondary)] flex items-center justify-center am-tap"
                  aria-label="重新整理裝置狀態"
                  @click="refreshScan"
                >
                  <Icon :icon="iconRefresh" class="w-3.5 h-3.5" :class="{ 'animate-spin': scanning }" />
                </button>
              </div>
            </div>

            <!-- Now Playing Artwork + Dual-Line Lyrics + Scrubber -->
            <div v-if="remotePb?.title" class="space-y-2.5">
              <div class="flex items-center gap-3">
                <img
                  v-if="remotePb.coverUrl"
                  :src="remotePb.coverUrl"
                  alt=""
                  referrerpolicy="no-referrer"
                  class="w-12 h-12 rounded-[13px] object-cover shrink-0 bg-[var(--bg-subtle)] shadow-xs"
                />
                <div
                  v-else
                  class="w-12 h-12 rounded-[13px] bg-[var(--bg-subtle)] text-[var(--text-secondary)] flex items-center justify-center shrink-0"
                >
                  <Icon :icon="iconDisc" class="w-5.5 h-5.5" />
                </div>
                <div class="min-w-0 flex-1">
                  <div class="text-[15px] font-bold text-[var(--text-primary)] truncate">
                    {{ remotePb.title }}
                  </div>
                  <div class="text-[12.5px] text-[var(--text-secondary)] truncate mt-0.5">
                    {{ remotePb.artist || `${remotePlatformLabel}正在播放` }}
                  </div>
                </div>
                <button
                  type="button"
                  class="w-9 h-9 rounded-full border-0 bg-[var(--bg-subtle)] flex items-center justify-center shrink-0 am-tap"
                  :class="remotePb?.isFavorite ? 'text-[#ff2d55]' : 'text-[var(--text-secondary)]'"
                  aria-label="收藏"
                  @click="echoSystem.haptic('light'); connect.sendRemoteControl('favorite')"
                >
                  <Icon :icon="remotePb?.isFavorite ? iconHeartFilled : iconHeart" class="w-4.5 h-4.5" />
                </button>
              </div>

              <!-- Live Dual-Line Lyrics Preview -->
              <div
                v-if="remotePb.lyricLine || remotePb.nextLyricLine"
                class="rounded-[13px] bg-[var(--bg-subtle)]/75 px-3 py-2 space-y-0.5"
                data-mobile-connect-lyrics
              >
                <div class="text-[12.5px] font-semibold text-[var(--text-primary)] truncate">
                  {{ remotePb.lyricLine || '♪' }}
                </div>
                <div v-if="remotePb.nextLyricLine" class="text-[11px] text-[var(--text-secondary)] truncate">
                  {{ remotePb.nextLyricLine }}
                </div>
              </div>

              <!-- Interactive Remote Progress Scrubber (Apple Neutral High-Contrast Fill) -->
              <div v-if="remotePb.durationMs > 0" class="space-y-1 select-none" data-mobile-connect-scrubber>
                <div
                  ref="seekTrackRef"
                  class="relative h-6 flex items-center cursor-pointer touch-none"
                  role="slider"
                  aria-label="遠端播放進度"
                  :aria-valuenow="displaySeekPosMs"
                  aria-valuemin="0"
                  :aria-valuemax="remotePb.durationMs"
                  @pointerdown="onSeekPointerDown"
                  @pointermove="onSeekPointerMove"
                  @pointerup="onSeekPointerEnd"
                  @pointercancel="onSeekPointerEnd"
                >
                  <div
                    class="w-full rounded-full overflow-hidden bg-[var(--bg-subtle)] transition-[height] duration-150"
                    :class="isDraggingSeek ? 'h-2.5' : 'h-1.5'"
                  >
                    <div
                      class="h-full rounded-full bg-[var(--text-primary)]"
                      :style="{
                        width: `${displaySeekPct}%`,
                        transition: isDraggingSeek ? 'none' : 'width 180ms linear',
                      }"
                    />
                  </div>
                </div>
                <div class="flex items-center justify-between text-[10.5px] font-mono text-[var(--text-tertiary)] tabular-nums">
                  <span>{{ formatMsClock(displaySeekPosMs) }}</span>
                  <span>{{ formatMsClock(remotePb.durationMs) }}</span>
                </div>
              </div>
            </div>
            <div v-else class="py-2 text-center text-[12.5px] text-[var(--text-secondary)]">
              {{ connect.activeRemoteHost.deviceName }} 當前暫無播放歌曲，可直接推送佇列接力
            </div>

            <!-- Single-Row Minimal Apple Control Center Transport (Monochrome High-Contrast, Zero Neon Glare) -->
            <div class="flex items-center justify-center gap-6 py-0.5">
              <button
                type="button"
                class="w-10.5 h-10.5 rounded-full border-0 bg-[var(--bg-subtle)] text-[var(--text-primary)] flex items-center justify-center am-tap"
                aria-label="上一曲"
                @click="echoSystem.haptic('light'); connect.sendRemoteControl('previous')"
              >
                <Icon :icon="iconPlayerTrackPrevFilled" class="w-4.5 h-4.5" />
              </button>
              <button
                type="button"
                class="w-13 h-13 rounded-full border-0 bg-[var(--text-primary)] text-[var(--bg-canvas)] flex items-center justify-center am-tap shadow-sm"
                aria-label="播放暫停"
                @click="echoSystem.haptic('medium'); connect.sendRemoteControl('toggle')"
              >
                <Icon
                  :icon="remotePb?.isPlaying ? iconPlayerPauseFilled : iconPlayerPlayFilled"
                  class="w-5.5 h-5.5"
                />
              </button>
              <button
                type="button"
                class="w-10.5 h-10.5 rounded-full border-0 bg-[var(--bg-subtle)] text-[var(--text-primary)] flex items-center justify-center am-tap"
                aria-label="下一曲"
                @click="echoSystem.haptic('light'); connect.sendRemoteControl('next')"
              >
                <Icon :icon="iconPlayerTrackNextFilled" class="w-4.5 h-4.5" />
              </button>
            </div>

            <!-- 120Hz Silky Apple Capsule Volume Slider (Crisp Neutral Bar — Zero Garish Yellow!) -->
            <div class="flex items-center gap-3 select-none">
              <button
                type="button"
                class="w-7 h-7 rounded-full border-0 bg-transparent text-[var(--text-secondary)] flex items-center justify-center shrink-0 am-tap"
                aria-label="靜音切換"
                @click="
                  localVolumePct = localVolumePct > 0 ? 0 : 80;
                  volumeSyncHoldUntil = Date.now() + 900;
                  scheduleThrottledVolumeSend(localVolumePct, true);
                "
              >
                <Icon :icon="localVolumePct === 0 ? iconVolumeOff : iconVolume" class="w-4.5 h-4.5" />
              </button>
              <div
                ref="volumeTrackRef"
                class="relative flex-1 h-8 flex items-center cursor-pointer touch-none"
                role="slider"
                aria-label="遠端音量"
                :aria-valuenow="localVolumePct"
                aria-valuemin="0"
                aria-valuemax="100"
                data-mobile-connect-volume-slider
                @pointerdown="onVolumePointerDown"
                @pointermove="onVolumePointerMove"
                @pointerup="onVolumePointerEnd"
                @pointercancel="onVolumePointerEnd"
              >
                <div
                  class="w-full rounded-full overflow-hidden bg-[var(--bg-subtle)] transition-[height] duration-150"
                  :class="isDraggingVolume ? 'h-3' : 'h-2'"
                >
                  <div
                    class="h-full rounded-full bg-[var(--text-primary)]"
                    :style="{
                      width: `${localVolumePct}%`,
                      transition: isDraggingVolume ? 'none' : 'width 140ms cubic-bezier(0.25, 1, 0.5, 1)',
                    }"
                  />
                </div>
              </div>
              <span class="w-9 text-right text-[12px] font-semibold text-[var(--text-secondary)] tabular-nums shrink-0">
                {{ localVolumePct }}%
              </span>
            </div>

            <!-- Full-Pill Side-by-Side Primary/Secondary Handoff Buttons -->
            <div class="grid grid-cols-2 gap-2.5 pt-0.5">
              <button
                type="button"
                class="h-10.5 rounded-full border-0 bg-[var(--text-primary)] text-[var(--bg-canvas)] text-[13px] font-semibold flex items-center justify-center gap-1.5 am-tap"
                data-mobile-connect-push
                @click="handlePushToPc"
              >
                <Icon :icon="iconArrowUpRight" class="w-4 h-4 shrink-0" />
                <span>推給{{ remotePlatformLabel }}播</span>
              </button>
              <button
                type="button"
                class="h-10.5 rounded-full border-0 bg-[var(--bg-subtle)] text-[var(--text-primary)] text-[13px] font-semibold flex items-center justify-center gap-1.5 am-tap"
                data-mobile-connect-pull
                @click="handlePullToPhone"
              >
                <Icon :icon="iconArrowDownLeft" class="w-4 h-4 shrink-0" />
                <span>拉回{{ localSelfLabel }}聽</span>
              </button>
            </div>

            <!-- Expandable Remote Up-Next Queue Drawer -->
            <div v-if="connect.parsedRemoteQueue.length > 0" class="pt-2 am-hairline-t">
              <button
                type="button"
                class="w-full py-1 border-0 bg-transparent flex items-center justify-between text-[12px] font-semibold text-[var(--text-secondary)] am-tap"
                @click="remoteQueueExpanded = !remoteQueueExpanded"
              >
                <span class="inline-flex items-center gap-1.5">
                  <Icon :icon="iconPlaylist" class="w-4 h-4" />
                  <span>{{ remotePlatformLabel }}待播佇列 ({{ connect.parsedRemoteQueue.length }})</span>
                </span>
                <Icon
                  :icon="iconChevronDown"
                  class="w-4 h-4 transition-transform duration-200"
                  :class="remoteQueueExpanded ? 'rotate-180' : ''"
                />
              </button>
              <div v-if="remoteQueueExpanded" class="mt-2 max-h-[190px] overflow-y-auto space-y-1">
                <button
                  v-for="(song, idx) in connect.parsedRemoteQueue.slice(0, 30)"
                  :key="`${song.id}-${idx}`"
                  type="button"
                  class="w-full px-2.5 py-2 rounded-[11px] border-0 flex items-center justify-between gap-2 text-left am-tap"
                  :class="
                    idx === (remotePb?.currentIndex ?? -1)
                      ? 'bg-[var(--bg-subtle)] font-bold'
                      : 'bg-transparent'
                  "
                  @click="handlePlayRemoteQueueIndex(idx)"
                >
                  <div class="min-w-0 flex-1">
                    <div class="text-[12.5px] text-[var(--text-primary)] truncate">
                      {{ idx + 1 }}. {{ song.title }}
                    </div>
                    <div class="text-[11px] text-[var(--text-secondary)] truncate">{{ song.artist }}</div>
                  </div>
                  <span
                    v-if="idx === (remotePb?.currentIndex ?? -1)"
                    class="text-[10.5px] font-semibold pt-tone-success px-2 py-0.5 rounded-full shrink-0"
                  >
                    當前
                  </span>
                </button>
              </div>
            </div>
          </section>

          <!-- Card 3: Standard iOS Inset Grouped Actions List -->
          <section class="rounded-[22px] bg-[var(--bg-card)] shadow-xs overflow-hidden">
            <button
              type="button"
              class="w-full px-4 py-3.5 border-0 bg-transparent flex items-center justify-between gap-3 text-left am-hairline-b am-row-press"
              @click="switchTab('nas')"
            >
              <div class="flex items-center gap-3 min-w-0">
                <Icon :icon="iconServer" class="w-4.5 h-4.5 am-accent-text shrink-0" />
                <div class="min-w-0">
                  <div class="text-[13.5px] font-semibold text-[var(--text-primary)]">瀏覽{{ remotePlatformLabel }}無損曲庫</div>
                  <div class="text-[11.5px] text-[var(--text-secondary)] truncate mt-0.5">
                    {{ connect.nasTotal > 0 ? `已就緒 ${connect.nasTotal} 首本地無損/DSD 曲目` : `零佔用直連收聽${remotePlatformLabel}本地歌曲` }}
                  </div>
                </div>
              </div>
              <Icon :icon="iconChevronRight" class="w-4 h-4 text-[var(--text-tertiary)] shrink-0" />
            </button>

            <button
              type="button"
              class="w-full px-4 py-3.5 border-0 bg-transparent flex items-center justify-between gap-3 text-left am-hairline-b am-row-press"
              :disabled="lanStatsSyncing"
              @click="handleSyncLanStats"
            >
              <div class="flex items-center gap-3 min-w-0">
                <Icon :icon="iconChartBar" class="w-4.5 h-4.5 am-accent-text shrink-0" :class="{ 'animate-pulse': lanStatsSyncing }" />
                <div class="min-w-0">
                  <div class="text-[13.5px] font-semibold text-[var(--text-primary)]">
                    {{ lanStatsSyncing ? '正在同步雙端聽歌檔案…' : '同步雙端聽歌檔案' }}
                  </div>
                  <div class="text-[11.5px] text-[var(--text-secondary)] truncate mt-0.5">
                    手機與電腦按曲目無重複累加合併
                  </div>
                </div>
              </div>
              <Icon :icon="iconChevronRight" class="w-4 h-4 text-[var(--text-tertiary)] shrink-0" />
            </button>

            <button
              type="button"
              class="w-full px-4 py-3.5 border-0 bg-transparent flex items-center justify-between gap-3 text-left am-hairline-b am-row-press"
              :disabled="qrScanning"
              data-mobile-connect-scan-qr-btn
              @click="handleScanQr"
            >
              <div class="flex items-center gap-3 min-w-0">
                <Icon :icon="iconQrcode" class="w-4.5 h-4.5 am-accent-text shrink-0" />
                <span class="text-[13.5px] font-semibold text-[var(--text-primary)]">掃碼切換其他電腦</span>
              </div>
              <Icon :icon="iconChevronRight" class="w-4 h-4 text-[var(--text-tertiary)] shrink-0" />
            </button>

            <button
              type="button"
              class="w-full px-4 py-3.5 border-0 bg-transparent flex items-center justify-between gap-3 text-left am-row-press"
              :disabled="disconnecting"
              data-mobile-connect-disconnect-btn
              @click="handleDisconnect(false)"
            >
              <div class="flex items-center gap-3 min-w-0">
                <Icon :icon="iconPlugOff" class="w-4.5 h-4.5 text-[var(--tone-danger-fg)] shrink-0" />
                <span class="text-[13.5px] font-semibold text-[var(--tone-danger-fg)]">斷開當前連線</span>
              </div>
            </button>
          </section>
        </template>

        <!-- STATE B: CONNECTING / RECONNECTING -->
        <section
          v-else-if="isConnectingState && connect.activeRemoteHost"
          class="rounded-[22px] bg-[var(--bg-card)] p-5 space-y-3.5 text-center shadow-xs"
          data-mobile-connect-connecting
        >
          <div class="mx-auto w-12 h-12 rounded-[16px] bg-[var(--bg-subtle)] am-accent-text flex items-center justify-center">
            <Icon :icon="iconRefresh" class="w-6 h-6 animate-spin" />
          </div>
          <div class="space-y-1">
            <div class="text-[15px] font-bold text-[var(--text-primary)]">
              正在連線 {{ connect.activeRemoteHost.deviceName }}…
            </div>
            <p class="m-0 text-[12px] font-mono text-[var(--text-secondary)]">
              {{ connect.activeRemoteHost.hostIp }}:{{ connect.activeRemoteHost.port }}
            </p>
          </div>
          <div class="flex items-center justify-center gap-2 pt-1">
            <button
              type="button"
              class="h-9.5 px-4 rounded-full border-0 am-accent-bg text-[12.5px] font-semibold am-tap"
              data-mobile-connect-scan-qr-btn
              @click="handleScanQr"
            >
              改用掃碼連線
            </button>
            <button
              type="button"
              class="h-9.5 px-4 rounded-full border-0 bg-[var(--bg-subtle)] text-[var(--text-secondary)] text-[12.5px] font-semibold am-tap"
              @click="handleDisconnect(false)"
            >
              取消連線
            </button>
          </div>
        </section>

        <!-- STATE C: DISCONNECTED / AUTH EXPIRED / PC PLUGIN DISABLED -->
        <section
          v-else-if="isBrokenConnection && connect.activeRemoteHost"
          class="rounded-[22px] bg-[var(--bg-card)] overflow-hidden shadow-xs"
          data-mobile-connect-disconnected-card
        >
          <div class="px-4 py-3.5 flex items-center justify-between gap-2.5 am-hairline-b">
            <div class="flex items-center gap-3 min-w-0">
              <div
                class="w-10 h-10 rounded-[14px] flex items-center justify-center shrink-0"
                :class="connect.connectionState === 'auth_expired' ? 'pt-tone-warning' : 'pt-tone-danger'"
              >
                <Icon :icon="connect.connectionState === 'auth_expired' ? iconAlertTriangle : iconWifiOff" class="w-5 h-5" />
              </div>
              <div class="min-w-0">
                <div class="text-[14.5px] font-bold text-[var(--text-primary)] truncate">
                  {{ connect.activeRemoteHost.deviceName }}
                </div>
                <div class="text-[11.5px] font-mono text-[var(--text-secondary)] truncate mt-0.5">
                  {{ connect.activeRemoteHost.hostIp }}:{{ connect.activeRemoteHost.port }}
                </div>
              </div>
            </div>
            <span
              class="px-2.5 py-0.5 rounded-full text-[11px] font-semibold shrink-0"
              :class="connect.connectionState === 'auth_expired' ? 'pt-tone-warning' : 'pt-tone-danger'"
            >
              {{ brokenBadgeLabel }}
            </span>
          </div>

          <div class="p-4 space-y-3">
            <p class="m-0 text-[12.5px] text-[var(--text-secondary)] leading-relaxed">
              {{ connect.connectionNotice || brokenHeadline }}
            </p>
            <div class="grid grid-cols-2 gap-2.5">
              <button
                type="button"
                class="h-10 rounded-full border-0 am-accent-bg text-[13px] font-semibold flex items-center justify-center gap-1.5 am-tap"
                :disabled="qrScanning"
                data-mobile-connect-scan-qr-btn
                @click="handleScanQr"
              >
                <Icon :icon="iconQrcode" class="w-4 h-4 shrink-0" />
                <span>重新掃碼</span>
              </button>
              <button
                type="button"
                class="h-10 rounded-full border-0 bg-[var(--bg-subtle)] text-[var(--text-primary)] text-[13px] font-semibold flex items-center justify-center gap-1.5 am-tap"
                :disabled="scanning"
                @click="handleRetryReconnect"
              >
                <Icon :icon="iconRefresh" class="w-4 h-4 shrink-0" :class="{ 'animate-spin': scanning }" />
                <span>重試連線</span>
              </button>
            </div>
            <button
              type="button"
              class="w-full h-8.5 rounded-full border-0 bg-transparent text-[12px] font-semibold text-[var(--tone-danger-fg)] am-tap"
              @click="handleDisconnect(true)"
            >
              斷開並移除此電腦記錄
            </button>
          </div>
        </section>

        <!-- STATE D: NEVER CONNECTED — PURE APPLE GROUPED CARD -->
        <section
          v-else
          class="rounded-[22px] bg-[var(--bg-card)] p-5 space-y-3.5 text-center shadow-xs"
          data-mobile-connect-empty-radar
        >
          <div class="mx-auto w-12 h-12 rounded-[16px] bg-[var(--bg-subtle)] am-accent-text flex items-center justify-center">
            <Icon :icon="iconWifi" class="w-6 h-6" />
          </div>
          <div class="space-y-1">
            <div class="text-[15.5px] font-bold text-[var(--text-primary)]">
              掃一掃連線電腦
            </div>
            <p class="m-0 text-[12.5px] text-[var(--text-secondary)] leading-relaxed">
              在迷音 PC 端開啟「迷音接力」掃碼一次即可永久配對，支援毫秒續播接力、雙端聽歌檔案同步與電腦無損 NAS 直連。
            </p>
          </div>

          <button
            type="button"
            class="w-full h-10.5 rounded-full border-0 am-accent-bg text-[13.5px] font-semibold flex items-center justify-center gap-2 am-tap"
            :disabled="qrScanning"
            data-mobile-connect-scan-qr-btn
            @click="handleScanQr"
          >
            <Icon :icon="iconQrcode" class="w-4.5 h-4.5" />
            <span>{{ qrScanning ? '正在啟動相機…' : '掃一掃連線電腦' }}</span>
          </button>
        </section>

        <!-- Other Unconnected LAN Peers (Never duplicates the already-connected device!) -->
        <section
          v-if="unconnectedDiscoveredPeers.length > 0"
          class="rounded-[22px] bg-[var(--bg-card)] overflow-hidden shadow-xs"
        >
          <div class="px-4 py-2.5 flex items-center justify-between am-hairline-b">
            <span class="text-[12px] font-semibold text-[var(--text-secondary)]">
              附近其他可接力裝置 ({{ unconnectedDiscoveredPeers.length }})
            </span>
            <button
              type="button"
              class="border-0 bg-transparent text-[12px] font-semibold am-accent-text p-0 am-tap"
              @click="refreshScan"
            >
              重新整理
            </button>
          </div>
          <div class="divide-y divide-[var(--hairline)]">
            <button
              v-for="peer in unconnectedDiscoveredPeers"
              :key="`${peer.deviceId}-${peer.hostIp}`"
              type="button"
              class="w-full px-4 py-3 border-0 bg-transparent flex items-center justify-between gap-2.5 text-left am-row-press"
              @click="handleSelectPeerChip(peer)"
            >
              <div class="flex items-center gap-3 min-w-0">
                <div class="w-9 h-9 rounded-[12px] bg-[var(--bg-subtle)] text-[var(--text-primary)] flex items-center justify-center shrink-0">
                  <Icon :icon="getPlatformIcon(peer.platform)" class="w-4.5 h-4.5" />
                </div>
                <div class="min-w-0">
                  <div class="text-[13.5px] font-semibold text-[var(--text-primary)] truncate">
                    {{ peer.deviceName }}
                  </div>
                  <div class="text-[11px] font-mono text-[var(--text-secondary)]">
                    {{ peer.hostIp }}:{{ peer.port }}
                  </div>
                </div>
              </div>
              <span class="px-3 py-1 rounded-full text-[11.5px] font-semibold bg-[var(--text-primary)] text-[var(--bg-canvas)] shrink-0">
                連線
              </span>
            </button>
          </div>
        </section>

        <!-- Host Role & Smart Multi-Device Linkage Card (Phone ↔ Tablet ↔ PC) -->
        <section
          class="rounded-[22px] bg-[var(--bg-card)] overflow-hidden shadow-xs"
          data-mobile-connect-host-card
        >
          <div class="px-4 py-3.5 flex items-center justify-between gap-3 am-hairline-b">
            <div class="flex items-center gap-3 min-w-0">
              <div class="w-9 h-9 rounded-[12px] bg-[var(--bg-subtle)] am-accent-text flex items-center justify-center shrink-0">
                <Icon :icon="iconBroadcast" class="w-4.5 h-4.5" />
              </div>
              <div class="min-w-0">
                <div class="text-[13.5px] font-semibold text-[var(--text-primary)]">
                  允許作為被控端（接收接力）
                </div>
                <div class="text-[11.5px] text-[var(--text-secondary)] truncate mt-0.5">
                  {{
                    settings.connectAllowControlled
                      ? `${connect.hostInfo.hostIp}:${connect.hostInfo.port} · 可被手機/平板/電腦控制`
                      : '開啟後電腦與其他裝置可發現本機並雙向續播（預設開啟）'
                  }}
                </div>
              </div>
            </div>
            <input
              type="checkbox"
              class="ios-switch shrink-0"
              :checked="settings.connectAllowControlled"
              aria-label="允許作為被控端"
              data-mobile-host-role-switch
              @change="settings.connectAllowControlled = !settings.connectAllowControlled"
            />
          </div>

          <!-- Expandable Local Host QR & PIN when Allowed Controlled -->
          <div v-if="settings.connectAllowControlled" class="px-4 py-3 space-y-2.5 am-hairline-b bg-[var(--bg-subtle)]/35">
            <div class="flex items-center justify-between gap-2">
              <div class="text-[12.5px] font-mono text-[var(--text-secondary)] whitespace-nowrap">
                配對碼：<strong class="text-[var(--text-primary)] tracking-[0.12em]">{{ localHostPinFormatted }}</strong>
              </div>
              <button
                type="button"
                class="h-7 px-3 rounded-full border-0 bg-[var(--bg-card)] text-[11.5px] font-semibold text-[var(--text-secondary)] whitespace-nowrap shrink-0 am-tap"
                @click="handleRotateLocalHostPin"
              >
                重新整理碼
              </button>
            </div>
            <div class="grid grid-cols-2 gap-2">
              <button
                type="button"
                class="h-8 px-3 rounded-full border-0 bg-[var(--bg-card)] text-[12px] font-semibold text-[var(--text-primary)] whitespace-nowrap am-tap"
                @click="hostQrExpanded = !hostQrExpanded"
              >
                {{ hostQrExpanded ? '收起二維碼' : '顯示二維碼' }}
              </button>
              <button
                type="button"
                class="h-8 px-3 rounded-full border-0 bg-[var(--bg-card)] text-[12px] font-semibold am-accent-text whitespace-nowrap am-tap"
                :disabled="syncingLocalHostLib"
                @click="handleSyncLocalHostLib"
              >
                {{ syncingLocalHostLib ? '索引中…' : `共享曲庫 (${connect.hostInfo.nasTrackCount || 0})` }}
              </button>
            </div>
            <div v-if="hostQrExpanded" class="flex items-center gap-3.5 pt-1">
              <div class="w-[104px] h-[104px] rounded-[14px] bg-white p-2 shadow-xs shrink-0">
                <svg
                  :viewBox="`0 0 ${localHostQr.viewBoxSize} ${localHostQr.viewBoxSize}`"
                  class="w-full h-full block"
                  shape-rendering="crispEdges"
                  data-connect-qr-svg
                >
                  <path :d="localHostQr.path" fill="#0b0d14" />
                </svg>
              </div>
              <div class="text-[11.5px] text-[var(--text-secondary)] leading-relaxed">
                用另一臺手機、平板或電腦掃描此二維碼即可將本機設為被控端；登入同一帳號在同一 Wi-Fi 下也會自動發現免密連線。
              </div>
            </div>
          </div>

          <!-- Smart Linkage Toggles -->
          <label class="px-4 py-3 flex items-center justify-between gap-3 am-hairline-b cursor-pointer">
            <div class="min-w-0">
              <div class="text-[13px] font-semibold text-[var(--text-primary)]">自動獨佔播放</div>
              <div class="text-[11px] text-[var(--text-secondary)] mt-0.5">本機開始播放時自動暫停對方裝置，防止兩頭同時發聲</div>
            </div>
            <input
              type="checkbox"
              class="ios-switch shrink-0"
              :checked="settings.connectExclusivePlayback"
              @change="settings.connectExclusivePlayback = !settings.connectExclusivePlayback"
            />
          </label>
          <label class="px-4 py-3 flex items-center justify-between gap-3 cursor-pointer">
            <div class="min-w-0">
              <div class="text-[13px] font-semibold text-[var(--text-primary)]">智慧續播提醒膠囊</div>
              <div class="text-[11px] text-[var(--text-secondary)] mt-0.5">檢測到其他裝置正在播放或剛剛暫停（15 分鐘內）時，頂部彈出續播膠囊</div>
            </div>
            <input
              type="checkbox"
              class="ios-switch shrink-0"
              :checked="settings.connectContinuePromptEnabled"
              @change="settings.connectContinuePromptEnabled = !settings.connectContinuePromptEnabled"
            />
          </label>
        </section>

        <!-- Collapsible Manual Pairing Disclosure (matches PluginPanelRenderer collapsible card) -->
        <section class="rounded-[22px] bg-[var(--bg-card)] overflow-hidden shadow-xs">
          <button
            type="button"
            class="w-full px-4 py-3.5 border-0 bg-transparent flex items-center justify-between text-left"
            @click="manualOpen = !manualOpen"
          >
            <span class="text-[13px] font-semibold text-[var(--text-secondary)]">
              無法掃碼？手動輸入 IP 與配對碼
            </span>
            <Icon
              :icon="iconChevronDown"
              class="w-4 h-4 text-[var(--text-tertiary)] transition-transform duration-200"
              :class="manualOpen ? 'rotate-180' : ''"
            />
          </button>
          <div v-if="manualOpen" class="px-4 pb-4 pt-2.5 space-y-2.5 am-hairline-t">
            <div class="grid grid-cols-3 gap-2">
              <input
                v-model="manualIp"
                type="text"
                placeholder="電腦 IP (192.168.x.x)"
                class="col-span-2 h-10 px-3.5 rounded-full bg-[var(--bg-subtle)] border-0 text-[13px] text-[var(--text-primary)] outline-none"
              />
              <input
                v-model.number="manualPort"
                type="number"
                placeholder="43828"
                class="h-10 px-2.5 rounded-full bg-[var(--bg-subtle)] border-0 text-[13px] text-[var(--text-primary)] outline-none text-center font-mono"
              />
            </div>
            <div class="flex gap-2">
              <input
                v-model="manualPin"
                type="text"
                maxlength="6"
                placeholder="6 位配對碼"
                class="flex-1 min-w-0 h-10 px-3.5 rounded-full bg-[var(--bg-subtle)] border-0 text-[14px] text-[var(--text-primary)] font-mono tracking-[0.2em] outline-none"
              />
              <button
                type="button"
                class="h-10 px-5 rounded-full border-0 am-accent-bg text-[13px] font-semibold am-tap shrink-0"
                :disabled="pairingManual"
                @click="handleManualPair"
              >
                {{ pairingManual ? '連線中…' : '配對' }}
              </button>
            </div>
          </div>
        </section>
      </div>

      <!-- ================= PANE 1: PC LOSSLESS MUSIC NAS ================= -->
      <div
        ref="nasScrollRef"
        class="pt-pane am-scroll px-4 pt-1 pb-[calc(var(--safe-bottom)+28px)] space-y-3"
        :class="paneTransition.getPaneClass(1)"
        :aria-hidden="activeTabIndex !== 1"
      >
        <section
          v-if="!isLiveConnected"
          class="rounded-[22px] p-5 bg-[var(--bg-card)] text-center space-y-3 shadow-xs"
          data-mobile-nas-unconnected
        >
          <div class="mx-auto w-12 h-12 rounded-[16px] bg-[var(--bg-subtle)] am-accent-text flex items-center justify-center">
            <Icon :icon="iconServer" class="w-6 h-6" />
          </div>
          <div class="text-[15px] font-bold text-[var(--text-primary)]">
            {{ isBrokenConnection ? brokenHeadline : '連線電腦即可直聽無損曲庫' }}
          </div>
          <p class="m-0 text-[12.5px] text-[var(--text-secondary)] leading-relaxed">
            {{
              isBrokenConnection
                ? (connect.connectionNotice || '請返回「接力遙控」重試連線或重新掃碼配對')
                : '免下載、零佔用手機儲存，直接區域網無損串流電腦本地 FLAC / Hi-Res / DSD 大碟。'
            }}
          </p>
          <button
            type="button"
            class="h-10 px-5 rounded-full border-0 am-accent-bg text-[13px] font-semibold inline-flex items-center gap-1.5 am-tap"
            @click="switchTab('relay')"
          >
            <Icon :icon="iconQrcode" class="w-4 h-4" />
            <span>{{ isBrokenConnection ? '前往重新連線' : '前往掃碼連線' }}</span>
          </button>
        </section>

        <template v-else>
          <section
            class="rounded-[22px] p-4 bg-[var(--bg-card)] space-y-3 shadow-xs"
            data-mobile-nas-browser
          >
            <div class="flex items-center justify-between gap-2">
              <div class="min-w-0">
                <div class="text-[14px] font-bold text-[var(--text-primary)] truncate">
                  {{ connect.activeRemoteHost?.deviceName }} · 無損曲庫
                </div>
                <div class="text-[11.5px] text-[var(--text-secondary)] mt-0.5 tabular-nums">
                  共 {{ connect.nasTotal }} 首
                  <span v-if="connect.nasLosslessCount > 0"> · {{ connect.nasLosslessCount }} 首無損/DSD</span>
                  <span v-if="nasTotalSizeLabel"> · {{ nasTotalSizeLabel }}</span>
                </div>
              </div>
              <button
                type="button"
                class="w-8 h-8 rounded-full border-0 bg-[var(--bg-subtle)] text-[var(--text-secondary)] flex items-center justify-center shrink-0 am-tap"
                aria-label="刷新曲庫"
                @click="refreshNasLibrary"
              >
                <Icon :icon="iconRefresh" class="w-4 h-4" :class="{ 'animate-spin': connect.nasLoading }" />
              </button>
            </div>

            <div class="relative">
              <Icon
                :icon="iconSearch"
                class="w-4 h-4 text-[var(--text-tertiary)] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none"
              />
              <input
                v-model="nasQuery"
                type="text"
                placeholder="搜尋歌名、歌手、專輯或 DSD/FLAC…"
                class="w-full h-9.5 pl-9.5 pr-3.5 rounded-full bg-[var(--bg-subtle)] border-0 text-[13px] text-[var(--text-primary)] outline-none"
              />
            </div>

            <div class="pr-chip-rail">
              <button
                v-for="chip in [
                  { id: 'all', label: '全部曲目' },
                  { id: 'lossless', label: '無損 FLAC / Hi-Res' },
                  { id: 'dsd', label: 'DSD 母帶' },
                ]"
                :key="chip.id"
                type="button"
                class="pr-filter-chip am-tap"
                :class="
                  nasFilter === chip.id
                    ? 'am-accent-bg text-[var(--accent-fg)]'
                    : 'bg-[var(--bg-subtle)] text-[var(--text-secondary)]'
                "
                @click="nasFilter = chip.id as NasFilter"
              >
                {{ chip.label }}
              </button>
            </div>
          </section>

          <div
            v-if="connect.nasLoading && !filteredNasTracks.length"
            class="py-10 text-center text-[13px] text-[var(--text-secondary)]"
          >
            正在讀取電腦本地無損曲庫…
          </div>

          <section
            v-else-if="connect.nasError"
            class="rounded-[22px] p-4 bg-[var(--bg-card)] shadow-xs space-y-2.5"
          >
            <div class="text-[12.5px] text-[var(--tone-danger-fg)] leading-relaxed">{{ connect.nasError }}</div>
            <button
              type="button"
              class="h-8.5 px-4 rounded-full border-0 am-accent-bg text-[12px] font-semibold am-tap"
              @click="switchTab('relay')"
            >
              前往接力遙控重新連線
            </button>
          </section>

          <section
            v-else-if="!filteredNasTracks.length"
            class="rounded-[22px] p-6 bg-[var(--bg-card)] text-center space-y-1.5 shadow-xs"
          >
            <div class="text-[14px] font-bold text-[var(--text-primary)]">電腦端暫無可串流的本地歌曲</div>
            <div class="text-[12px] text-[var(--text-secondary)] leading-relaxed">
              請在迷音 PC 端「本地音樂」新增目錄並掃描一次，手機端重新整理後即可直連播放。
            </div>
          </section>

          <section
            v-else
            class="rounded-[22px] bg-[var(--bg-card)] divide-y divide-[var(--hairline)] overflow-hidden shadow-xs"
          >
            <button
              v-for="(track, idx) in filteredNasTracks"
              :key="track.id"
              type="button"
              class="w-full px-3.5 py-2.5 border-0 bg-transparent flex items-center gap-3 text-left am-row-press"
              @click="handlePlayNasTrack(idx)"
            >
              <img
                v-if="connect.nasCoverMap[track.id]"
                :src="connect.nasCoverMap[track.id]"
                alt=""
                class="w-10 h-10 rounded-[10px] object-cover shrink-0 bg-[var(--bg-subtle)]"
              />
              <div
                v-else
                class="w-10 h-10 rounded-[10px] bg-[var(--bg-subtle)] am-accent-text flex items-center justify-center shrink-0"
              >
                <Icon :icon="iconDisc" class="w-4.5 h-4.5" />
              </div>
              <div class="min-w-0 flex-1">
                <div class="text-[13.5px] font-semibold text-[var(--text-primary)] truncate">
                  {{ track.title }}
                </div>
                <div class="text-[11.5px] text-[var(--text-secondary)] truncate mt-0.5">
                  {{ track.artist }}<span v-if="track.album"> · {{ track.album }}</span>
                </div>
              </div>
              <div class="flex flex-col items-end gap-1 shrink-0">
                <span
                  class="px-1.5 py-0.5 rounded-[6px] text-[10px] font-bold tracking-wide"
                  :class="formatBadgeClass(track.format)"
                >
                  {{ track.format }}
                </span>
                <span class="text-[10.5px] text-[var(--text-tertiary)] tabular-nums">
                  {{ formatDuration(track.duration) }}
                </span>
              </div>
            </button>
          </section>
        </template>
      </div>

      <!-- ================= PANE 2: CROSS-NETWORK WEBDAV SYNC ================= -->
      <div
        ref="cloudScrollRef"
        class="pt-pane am-scroll px-4 pt-1 pb-[calc(var(--safe-bottom)+28px)] space-y-3"
        :class="paneTransition.getPaneClass(2)"
        :aria-hidden="activeTabIndex !== 2"
      >
        <section
          class="rounded-[22px] p-4 bg-[var(--bg-card)] space-y-3.5 shadow-xs"
          data-mobile-connect-cloud
        >
          <div class="flex items-center justify-between gap-2.5">
            <div class="flex items-center gap-3 min-w-0">
              <div class="w-10 h-10 rounded-[14px] bg-[var(--bg-subtle)] am-accent-text flex items-center justify-center shrink-0">
                <Icon :icon="iconCloud" class="w-5 h-5" />
              </div>
              <div class="min-w-0">
                <div class="text-[14.5px] font-bold text-[var(--text-primary)] truncate">
                  WebDAV 跨網雙向同步
                </div>
                <div class="text-[11.5px] text-[var(--text-secondary)] truncate mt-0.5">
                  {{
                    connect.webdavConfig.enabled
                      ? `${activePresetMeta.label} · ${connect.webdavConfig.lastSyncSummary || '已就緒'}`
                      : '出門在外用自有網盤雙向無重複累加聽歌檔案'
                  }}
                </div>
              </div>
            </div>
            <input
              type="checkbox"
              class="ios-switch"
              :checked="connect.webdavConfig.enabled"
              aria-label="啟用 WebDAV 跨網同步"
              @change="connect.updateWebDavConfig({ enabled: !connect.webdavConfig.enabled })"
            />
          </div>

          <div class="grid grid-cols-2 gap-2.5">
            <button
              type="button"
              class="h-10 rounded-full border-0 am-accent-bg text-[13px] font-semibold flex items-center justify-center gap-1.5 am-tap"
              :disabled="connect.webdavSyncing"
              @click="handleSyncWebDavNow"
            >
              <Icon :icon="iconRefresh" class="w-4 h-4" :class="{ 'animate-spin': connect.webdavSyncing }" />
              <span>{{ connect.webdavSyncing ? '同步中…' : '立即雙向同步' }}</span>
            </button>
            <button
              type="button"
              class="h-10 rounded-full border-0 bg-[var(--bg-subtle)] text-[var(--text-primary)] text-[13px] font-semibold flex items-center justify-center gap-1.5 am-tap"
              :disabled="davTesting"
              @click="handleTestWebDav"
            >
              <Icon :icon="iconCheck" class="w-4 h-4" />
              <span>{{ davTesting ? '測試中…' : '測試連通性' }}</span>
            </button>
          </div>
        </section>

        <section class="rounded-[22px] bg-[var(--bg-card)] overflow-hidden shadow-xs">
          <button
            type="button"
            class="w-full px-4 py-3.5 border-0 bg-transparent flex items-center justify-between text-left"
            @click="davConfigOpen = !davConfigOpen"
          >
            <span class="text-[13px] font-semibold text-[var(--text-primary)]">
              配置 WebDAV 伺服器帳號與路徑
            </span>
            <Icon
              :icon="iconChevronDown"
              class="w-4 h-4 text-[var(--text-tertiary)] transition-transform duration-200"
              :class="davConfigOpen ? 'rotate-180' : ''"
            />
          </button>
          <div v-if="davConfigOpen" class="px-4 pb-4 pt-2.5 space-y-3 am-hairline-t">
            <div class="pr-chip-rail">
              <button
                v-for="p in WEBDAV_PRESETS"
                :key="p.id"
                type="button"
                class="pr-filter-chip am-tap"
                :class="
                  connect.webdavConfig.preset === p.id
                    ? 'am-accent-bg text-[var(--accent-fg)]'
                    : 'bg-[var(--bg-subtle)] text-[var(--text-secondary)]'
                "
                @click="selectWebDavPreset(p.id)"
              >
                {{ p.label }}
              </button>
            </div>
            <div class="space-y-2">
              <input
                v-model="connect.webdavConfig.endpointUrl"
                type="url"
                :placeholder="activePresetMeta.placeholderUrl"
                class="w-full h-10 px-3.5 rounded-full bg-[var(--bg-subtle)] border-0 text-[13px] text-[var(--text-primary)] outline-none"
              />
              <div class="grid grid-cols-2 gap-2">
                <input
                  v-model="connect.webdavConfig.username"
                  type="text"
                  placeholder="帳號 / 郵箱"
                  class="h-10 px-3.5 rounded-full bg-[var(--bg-subtle)] border-0 text-[13px] text-[var(--text-primary)] outline-none"
                />
                <input
                  v-model="connect.webdavConfig.password"
                  type="password"
                  placeholder="應用專用密碼"
                  class="h-10 px-3.5 rounded-full bg-[var(--bg-subtle)] border-0 text-[13px] text-[var(--text-primary)] outline-none"
                />
              </div>
              <label class="flex items-center justify-between gap-2 pt-1.5">
                <span class="text-[12.5px] font-medium text-[var(--text-secondary)]">啟動應用時自動靜默合併檔案</span>
                <input
                  type="checkbox"
                  class="ios-switch"
                  :checked="connect.webdavConfig.autoSyncOnLaunch"
                  @change="connect.updateWebDavConfig({ autoSyncOnLaunch: !connect.webdavConfig.autoSyncOnLaunch })"
                />
              </label>
            </div>
          </div>
        </section>
      </div>
    </div>
  </div>
</template>

<style scoped>
/* Exact parity with PluginPanelRenderer.vue official Apple Inset Grouped controls */
.pr-segmented {
  display: flex;
  align-items: center;
  padding: 3px;
  border-radius: 999px;
  background: var(--bg-subtle);
}

.pr-seg-item {
  flex: 1;
  min-width: 0;
  height: 32px;
  padding: 0 8px;
  border: 0;
  border-radius: 999px;
  background: transparent;
  color: var(--text-secondary);
  font-size: 12.5px;
  font-weight: 600;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  transition: background-color 180ms ease, color 180ms ease, box-shadow 180ms ease;
}

.pr-seg-item.is-active {
  background: var(--bg-card);
  color: var(--text-primary);
  box-shadow: 0 2px 8px rgba(0, 0, 0, 0.08);
}

.pr-seg-badge {
  margin-left: 5px;
  padding: 1px 6px;
  border-radius: 999px;
  font-size: 10px;
  font-weight: 700;
  background: rgba(128, 128, 148, 0.16);
}

.pr-chip-rail {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  padding-bottom: 2px;
}

.pr-filter-chip {
  flex-shrink: 0;
  margin-right: 6px;
  margin-bottom: 6px;
  padding: 6px 12px;
  border-radius: 999px;
  border: 0;
  font-size: 12px;
  font-weight: 600;
  white-space: nowrap;
  cursor: pointer;
}
</style>
