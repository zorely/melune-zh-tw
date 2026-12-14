<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue';
import { useRouter } from 'vue-router';
import { Icon } from '@iconify/vue';
import iconDeviceMobile from '@iconify/icons-tabler/device-mobile';
import iconDeviceTablet from '@iconify/icons-tabler/device-tablet';
import iconDeviceDesktop from '@iconify/icons-tabler/device-desktop';
import iconDevices from '@iconify/icons-tabler/devices';
import iconCloud from '@iconify/icons-tabler/cloud';
import iconRefresh from '@iconify/icons-tabler/refresh';
import iconCheck from '@iconify/icons-tabler/check';
import iconShieldCheck from '@iconify/icons-tabler/shield-check';
import iconWifi from '@iconify/icons-tabler/wifi';
import iconCopy from '@iconify/icons-tabler/copy';
import iconFolderOpen from '@iconify/icons-tabler/folder-open';
import iconServer from '@iconify/icons-tabler/server';
import iconDisc from '@iconify/icons-tabler/disc';
import iconArrowRight from '@iconify/icons-tabler/arrow-right';
import iconArrowUpRight from '@iconify/icons-tabler/arrow-up-right';
import iconArrowDownLeft from '@iconify/icons-tabler/arrow-down-left';
import iconPlugOff from '@iconify/icons-tabler/plug-off';
import iconPlayerPlayFilled from '@iconify/icons-tabler/player-play-filled';
import iconPlayerPauseFilled from '@iconify/icons-tabler/player-pause-filled';
import iconPlayerTrackPrevFilled from '@iconify/icons-tabler/player-track-prev-filled';
import iconPlayerTrackNextFilled from '@iconify/icons-tabler/player-track-next-filled';
import iconHeart from '@iconify/icons-tabler/heart';
import iconHeartFilled from '@iconify/icons-tabler/heart-filled';
import iconVolume from '@iconify/icons-tabler/volume';
import iconVolumeOff from '@iconify/icons-tabler/volume-off';
import iconRepeat from '@iconify/icons-tabler/repeat';
import iconRepeatOnce from '@iconify/icons-tabler/repeat-once';
import iconArrowsShuffle from '@iconify/icons-tabler/arrows-shuffle';
import iconPlaylist from '@iconify/icons-tabler/playlist';
import iconSend from '@iconify/icons-tabler/send';
import iconHistory from '@iconify/icons-tabler/history';
import iconSearch from '@iconify/icons-tabler/search';
import iconCornerDownRight from '@iconify/icons-tabler/corner-down-right';
import {
  formatDevicePlatformLabel,
  useConnectStore,
  type SelectableConnectPeer,
} from '@/services/sync/meluneConnectService';
import { executeFullWebDavSync } from '@/services/sync/meluneSyncRunner';
import { WEBDAV_PRESETS, type WebDavPresetId } from '@/services/sync/webdavSyncService';
import { useAccountsStore } from '@/stores/accounts';
import { usePlayerStore } from '@/stores/player';
import { useSettingsStore } from '@/stores/settings';
import { useUiStore } from '@/stores/ui';
import { echoSystem, type LocalAudioTrackInfo } from '@/native/echoSystem';
import { tauriSystemBridge, type ConnectPeerInfo } from '@/platform/tauriBridges';
import type { PlayMode } from '@/types/music';
import { buildQrSvgPath } from '@/utils/qrSvg';
import DesktopSegmentedGlider from '../components/DesktopSegmentedGlider.vue';

defineOptions({ name: 'DesktopConnectView' });

type ConnectTab = 'lan' | 'cloud';
type RemoteSubTab = 'queue' | 'transfer' | 'nas';

const LOCAL_FOLDERS_KV_KEY = 'desktop.localFolders.v1';

const router = useRouter();
const connect = useConnectStore();
const accounts = useAccountsStore();
const player = usePlayerStore();
const settings = useSettingsStore();
const ui = useUiStore();

const activeTab = ref<ConnectTab>('lan');
const tabDirection = ref<'forward' | 'backward'>('forward');
const syncingNas = ref(false);
const davStatusMsg = ref('');
const davStatusOk = ref<boolean | null>(null);
const remoteSubTab = ref<RemoteSubTab>('queue');
const pinTargetPeer = ref<ConnectPeerInfo | null>(null);
const pinInput = ref('');
const pairingPeer = ref(false);

// PC Local tracks picker for One-Click Wireless Transfer (FLAC/DSD -> Phone/Tablet)
const pcLocalTracks = ref<LocalAudioTrackInfo[]>([]);
const loadingLocalTracks = ref(false);
const transferSearch = ref('');
const transferAutoPlay = ref(true);
const transferringPath = ref('');

// Interactive remote progress scrubber & 120Hz volume slider for PC controlling Phone/Tablet
const pcSeekTrackRef = ref<HTMLElement | null>(null);
const pcDraggingSeek = ref(false);
const pcDragSeekMs = ref(0);
let pcSeekHoldUntil = 0;

const pcVolTrackRef = ref<HTMLElement | null>(null);
const pcRemoteVolPct = ref(80);
const pcDraggingVol = ref(false);
let pcVolHoldUntil = 0;
let pcVolSendTimer: ReturnType<typeof setTimeout> | null = null;
let pcLastVolSentAt = 0;
let pcPendingVolPct: number | null = null;

const remotePb = computed(() => connect.remoteStatus?.playback || null);
const remotePlatformLabel = computed(() =>
  formatDevicePlatformLabel(connect.activeRemoteHost?.platform || 'android-phone'),
);

const nearbyRemotePeers = computed<SelectableConnectPeer[]>(() => connect.uniqueSelectablePeers);

const filteredTransferTracks = computed<LocalAudioTrackInfo[]>(() => {
  const q = transferSearch.value.trim().toLowerCase();
  const list = pcLocalTracks.value;
  if (!q) return list.slice(0, 40);
  return list
    .filter(
      (t) =>
        t.title.toLowerCase().includes(q) ||
        t.artist.toLowerCase().includes(q) ||
        t.fileName.toLowerCase().includes(q) ||
        t.format.toLowerCase().includes(q),
    )
    .slice(0, 40);
});

watch(
  () => remotePb.value?.volume,
  (vol) => {
    if (typeof vol !== 'number' || !Number.isFinite(vol)) return;
    if (pcDraggingVol.value || Date.now() < pcVolHoldUntil) return;
    pcRemoteVolPct.value = Math.max(0, Math.min(100, Math.round(vol * 100)));
  },
  { immediate: true },
);

const pcDisplaySeekMs = computed(() => {
  const dur = Math.max(0, Number(remotePb.value?.durationMs || 0));
  if (pcDraggingSeek.value || Date.now() < pcSeekHoldUntil) {
    return Math.max(0, Math.min(dur || pcDragSeekMs.value, pcDragSeekMs.value));
  }
  return Math.max(0, Math.min(dur || Number(remotePb.value?.positionMs || 0), Number(remotePb.value?.positionMs || 0)));
});

const pcDisplaySeekPct = computed(() => {
  const dur = Number(remotePb.value?.durationMs || 0);
  if (dur <= 0) return 0;
  return Math.max(0, Math.min(100, (pcDisplaySeekMs.value / dur) * 100));
});

function getPeerIcon(platform?: string) {
  const p = String(platform || '').toLowerCase();
  if (p.includes('tablet') || p.includes('ipad')) return iconDeviceTablet;
  if (p.includes('win') || p.includes('mac') || p.includes('desktop')) return iconDeviceDesktop;
  if (p.includes('phone') || p === 'android' || p === 'ios') return iconDeviceMobile;
  return iconDevices;
}

function formatMsClock(ms: number): string {
  const s = Math.max(0, Math.floor((ms || 0) / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

function computePcSeekMs(clientX: number): number {
  const el = pcSeekTrackRef.value;
  const dur = Number(remotePb.value?.durationMs || 0);
  if (!el || dur <= 0) return 0;
  const rect = el.getBoundingClientRect();
  if (rect.width <= 0) return 0;
  return Math.round(Math.max(0, Math.min(1, (clientX - rect.left) / rect.width)) * dur);
}

function onPcSeekPointerDown(e: PointerEvent) {
  if (!remotePb.value?.durationMs) return;
  (e.currentTarget as HTMLElement | null)?.setPointerCapture?.(e.pointerId);
  pcDraggingSeek.value = true;
  pcSeekHoldUntil = Date.now() + 1200;
  pcDragSeekMs.value = computePcSeekMs(e.clientX);
}

function onPcSeekPointerMove(e: PointerEvent) {
  if (!pcDraggingSeek.value) return;
  pcSeekHoldUntil = Date.now() + 1200;
  pcDragSeekMs.value = computePcSeekMs(e.clientX);
}

function onPcSeekPointerEnd(e: PointerEvent) {
  if (!pcDraggingSeek.value) return;
  (e.currentTarget as HTMLElement | null)?.releasePointerCapture?.(e.pointerId);
  pcDraggingSeek.value = false;
  pcSeekHoldUntil = Date.now() + 1200;
  void connect.sendRemoteControl('seek', pcDragSeekMs.value);
}

function schedulePcRemoteVol(pct: number, immediate = false) {
  const clamped = Math.max(0, Math.min(100, Math.round(pct)));
  pcPendingVolPct = clamped;
  const elapsed = Date.now() - pcLastVolSentAt;
  const flush = () => {
    if (pcVolSendTimer) {
      clearTimeout(pcVolSendTimer);
      pcVolSendTimer = null;
    }
    if (pcPendingVolPct === null) return;
    const target = pcPendingVolPct;
    pcPendingVolPct = null;
    pcLastVolSentAt = Date.now();
    void connect.sendRemoteControl('volume', target / 100, { skipImmediatePoll: true });
  };
  if (immediate || elapsed >= 80) flush();
  else if (!pcVolSendTimer) pcVolSendTimer = setTimeout(flush, 80 - elapsed);
}

function computePcVolPct(clientX: number): number {
  const el = pcVolTrackRef.value;
  if (!el) return pcRemoteVolPct.value;
  const rect = el.getBoundingClientRect();
  if (rect.width <= 0) return pcRemoteVolPct.value;
  return Math.round(Math.max(0, Math.min(1, (clientX - rect.left) / rect.width)) * 100);
}

function onPcVolPointerDown(e: PointerEvent) {
  (e.currentTarget as HTMLElement | null)?.setPointerCapture?.(e.pointerId);
  pcDraggingVol.value = true;
  pcVolHoldUntil = Date.now() + 900;
  pcRemoteVolPct.value = computePcVolPct(e.clientX);
  schedulePcRemoteVol(pcRemoteVolPct.value, false);
}

function onPcVolPointerMove(e: PointerEvent) {
  if (!pcDraggingVol.value) return;
  pcVolHoldUntil = Date.now() + 900;
  const next = computePcVolPct(e.clientX);
  if (next !== pcRemoteVolPct.value) {
    pcRemoteVolPct.value = next;
    schedulePcRemoteVol(next, false);
  }
}

function onPcVolPointerEnd(e: PointerEvent) {
  if (!pcDraggingVol.value) return;
  (e.currentTarget as HTMLElement | null)?.releasePointerCapture?.(e.pointerId);
  pcDraggingVol.value = false;
  pcVolHoldUntil = Date.now() + 900;
  schedulePcRemoteVol(pcRemoteVolPct.value, true);
}

function getPlayModeIcon(mode?: string) {
  if (mode === 'shuffle') return iconArrowsShuffle;
  if (mode === 'repeat-one') return iconRepeatOnce;
  return iconRepeat;
}

function getPlayModeLabel(mode?: string): string {
  if (mode === 'shuffle') return '隨機播放';
  if (mode === 'repeat-one') return '單曲循環';
  return '列表循環';
}

async function handleCycleRemotePlayMode() {
  const cur = (remotePb.value?.playMode || 'sequence') as PlayMode;
  const next: PlayMode = cur === 'sequence' ? 'shuffle' : cur === 'shuffle' ? 'repeat-one' : 'sequence';
  const ok = await connect.sendRemoteControl('playMode', next);
  if (ok) ui.showToast(`已將${remotePlatformLabel.value}切換為${getPlayModeLabel(next)}`);
}

async function handlePushCurrentSongNext() {
  if (!player.currentSong) {
    ui.showToast('當前電腦暫無正在播放的歌曲');
    return;
  }
  const ok = await connect.pushSongNextToRemoteHost(player.currentSong);
  if (ok) {
    ui.showToast(`已將「${player.currentSong.title}」插播至${remotePlatformLabel.value}下一首`);
  } else {
    ui.showToast(connect.lastActionError || '插播失敗');
  }
}

async function loadPcLocalTracksForTransfer(force = false) {
  if (loadingLocalTracks.value || (!force && pcLocalTracks.value.length > 0)) return;
  loadingLocalTracks.value = true;
  try {
    let folders: string[] = [];
    try {
      const parsed = await echoSystem.kvGetJson<string[]>(LOCAL_FOLDERS_KV_KEY, []);
      if (Array.isArray(parsed)) folders = parsed.filter((s): s is string => typeof s === 'string');
    } catch {}
    const res = await echoSystem.scanLocalAudio({
      safTreeUris: folders,
      includeFolders: folders,
    });
    pcLocalTracks.value = res.tracks || [];
  } finally {
    loadingLocalTracks.value = false;
  }
}

async function handleTransferLocalTrack(track: LocalAudioTrackInfo) {
  if (connect.transferringTrack) return;
  transferringPath.value = track.contentUri || track.id;
  try {
    const res = await connect.sendLocalTrackToActiveHost({
      filePath: track.contentUri,
      fileName: track.fileName || `${track.title}.${track.format.toLowerCase()}`,
      autoPlay: transferAutoPlay.value,
    });
    ui.showToast(res.message, 3200);
  } finally {
    transferringPath.value = '';
  }
}

function formatActivityTime(ts: number): string {
  const d = new Date(ts);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}`;
}

async function handleSelectRemotePeer(peer: SelectableConnectPeer) {
  const ok = await connect.selectTargetHost(peer, accounts.activeAccount?.userid);
  if (ok) {
    pinTargetPeer.value = null;
    ui.showToast(`已連線「${peer.deviceName}」`);
  } else {
    pinTargetPeer.value = peer as ConnectPeerInfo;
    pinInput.value = '';
    ui.showToast(`請輸入「${peer.deviceName}」上顯示的 6 位配對碼`, 2800);
  }
}

async function handlePairPeerWithPin() {
  if (!pinTargetPeer.value || pairingPeer.value) return;
  pairingPeer.value = true;
  try {
    const res = await connect.pairWithHostByPin({
      hostIp: pinTargetPeer.value.hostIp,
      port: pinTargetPeer.value.port,
      pin: pinInput.value,
      clientDeviceName: connect.hostInfo.deviceName || '迷音電腦端',
    });
    if (res.ok && res.host) {
      ui.showToast(`已成功配對並連線「${res.host.deviceName}」`);
      pinTargetPeer.value = null;
      pinInput.value = '';
      connect.startRemoteStatusPolling();
    } else {
      ui.showToast(res.error || '配對碼錯誤或裝置未開啟被控模式', 3000);
    }
  } finally {
    pairingPeer.value = false;
  }
}

async function handlePushPcQueueToPeer() {
  if (!connect.activeRemoteHost) return;
  if (!player.queue.length) {
    ui.showToast('當前電腦暫無播放佇列');
    return;
  }
  const capturedMs = Math.max(0, Math.round(player.getInterpolatedTimeMs()));
  const wasPlaying = player.isPlaying;
  if (wasPlaying) await player.togglePlay(false);
  const ok = await connect.pushHandoffToRemoteHost({
    queue: player.queue,
    currentIndex: Math.max(0, player.currentIndex),
    positionMs: capturedMs,
    isPlaying: true,
    playMode: player.playMode,
  });
  if (ok) {
    ui.showToast(`已無縫接力至「${connect.activeRemoteHost.deviceName}」`);
  } else {
    if (wasPlaying) void player.togglePlay(true);
    ui.showToast(connect.lastActionError || '推送失敗');
  }
}

async function handlePullPeerQueueToPc() {
  const res = await connect.pullHandoffFromRemoteHost({ forceAutoPlay: true });
  if (!res.ok || !res.queue.length) {
    ui.showToast(res.error || '對方當前暫無可拉回的佇列');
    return;
  }
  await player.applyHandoffState(res);
  ui.showToast(`已從「${connect.activeRemoteHost?.deviceName || '遠端裝置'}」拉回電腦繼續播放`);
}

async function handleSwitchRemoteSubTab(next: RemoteSubTab) {
  remoteSubTab.value = next;
  if (next === 'nas' && connect.nasTracks.length === 0) {
    await connect.fetchRemoteNasLibrary('');
  } else if (next === 'transfer' && pcLocalTracks.value.length === 0) {
    await loadPcLocalTracksForTransfer();
  }
}

async function handlePlayRemoteNasTrackOnPc(index: number) {
  const songs = connect.nasTracks
    .map((t) => connect.buildNasPlayableSong(t))
    .filter((s): s is NonNullable<typeof s> => Boolean(s));
  if (!songs.length || !songs[index]) return;
  await player.playQueue(songs, index, 'sequence', { skipCrossfade: true });
  ui.showToast(`正在直連無損串流：${songs[index].title}`);
}

const tabOptions = [
  { id: 'lan', label: '區域網接力 · 無損 NAS' },
  { id: 'cloud', label: '跨網 WebDAV 雲同步' },
];

watch(activeTab, (next, prev) => {
  const prevIdx = tabOptions.findIndex((o) => o.id === prev);
  const nextIdx = tabOptions.findIndex((o) => o.id === next);
  tabDirection.value = nextIdx >= prevIdx ? 'forward' : 'backward';
});

const tabTransitionName = computed(() =>
  tabDirection.value === 'forward' ? 'pt-sub-push' : 'pt-sub-pop',
);

const onlineClientsCount = computed(
  () => connect.hostInfo.connectedClients.filter((c) => c.online !== false).length,
);

async function handleDisconnectClient(deviceId: string, deviceName: string) {
  await connect.disconnectPcClient(deviceId);
  ui.showToast(`已移除「${deviceName}」的連線授權`);
}

const qr = computed(() =>
  buildQrSvgPath(connect.hostInfo.pairingUrl || `http://${connect.hostInfo.hostIp}:${connect.hostInfo.port}/`),
);

const formattedPin = computed(() => {
  const raw = String(connect.hostInfo.pin || '').trim();
  if (raw.length === 6) return `${raw.slice(0, 3)} · ${raw.slice(3)}`;
  return raw || '--- · ---';
});

const activePresetMeta = computed(
  () => WEBDAV_PRESETS.find((p) => p.id === connect.webdavConfig.preset) || WEBDAV_PRESETS[0],
);

const nasTotalTracks = computed(() => connect.hostInfo.nasTrackCount || 0);
const nasLosslessTracks = computed(() => connect.hostInfo.nasLosslessCount || 0);

onMounted(async () => {
  await connect.hydrateConfig();
  await connect.refreshPcHostInfo();
  await connect.scanLanHostsOnce(accounts.activeAccount?.userid);
  if (connect.activeRemoteHost) {
    connect.startRemoteStatusPolling();
  }
  if (nasTotalTracks.value === 0) {
    void handleRefreshNasIndex(true);
  }
});

onUnmounted(() => {
  connect.stopRemoteStatusPolling();
  if (pcVolSendTimer) clearTimeout(pcVolSendTimer);
});

async function handleRefreshNasIndex(silent = false) {
  if (syncingNas.value) return;
  syncingNas.value = true;
  try {
    await connect.syncPcLocalLibraryToNas();
    if (!silent) {
      ui.showToast(`家庭無損 NAS 索引已更新（${connect.hostInfo.nasTrackCount || 0} 首本地曲目）`);
    }
  } finally {
    syncingNas.value = false;
  }
}

function selectPreset(id: WebDavPresetId) {
  const meta = WEBDAV_PRESETS.find((p) => p.id === id);
  void connect.updateWebDavConfig({
    preset: id,
    endpointUrl: meta?.placeholderUrl || connect.webdavConfig.endpointUrl,
  });
}

async function handleCopyPairingUrl() {
  if (!connect.hostInfo.pairingUrl) return;
  await echoSystem.copyToClipboard(connect.hostInfo.pairingUrl);
  ui.showToast('已複製區域網遙控連結');
}

async function handleRotatePin() {
  await connect.rotatePin();
  ui.showToast('已重新整理 6 位安全配對碼');
}

async function handleTestWebDav() {
  davStatusMsg.value = '';
  davStatusOk.value = null;
  await connect.updateWebDavConfig({ ...connect.webdavConfig });
  const res = await connect.testWebDav();
  davStatusOk.value = res.ok;
  davStatusMsg.value = res.message;
  ui.showToast(res.message);
}

async function handleSyncWebDavNow() {
  davStatusMsg.value = '';
  davStatusOk.value = null;
  await connect.updateWebDavConfig({ ...connect.webdavConfig });
  const res = await executeFullWebDavSync();
  davStatusOk.value = res.ok;
  davStatusMsg.value = res.message;
  ui.showToast(res.message);
}
</script>

<template>
  <div class="h-full overflow-y-auto dt-scroll px-8 pt-6 pb-32 select-none relative dt-stage-pad" data-desktop-connect-view>
    <div class="dt-ambient-top-glow" aria-hidden="true" />
    <div class="dt-stage-container max-w-[1280px] mx-auto relative z-10 space-y-6">
      <!-- Apple Continuity Minimal Header + 2-Tab Segmented Control -->
      <header class="dt-page-header">
        <div class="min-w-0">
          <div class="text-[11px] font-bold uppercase tracking-[0.12em] text-[var(--text-tertiary)] mb-1">
            MIYIN CONTINUITY
          </div>
          <h1 class="dt-apple-title truncate">迷音接力</h1>
          <p class="text-[13px] text-[var(--text-secondary)] mt-1.5 mb-0">
            零後端區域網直連 —— 毫秒精準播放接力、手機免下載直聽電腦無損 NAS 曲庫（FLAC / Hi-Res / DSD）
          </p>
        </div>

        <div class="flex items-center gap-3 flex-wrap">
          <DesktopSegmentedGlider
            v-model="activeTab"
            :options="tabOptions"
            data-desktop-connect-tabs
          />
          <button
            type="button"
            class="dt-ghost-btn !rounded-full dt-glass-pill-control"
            @click="connect.refreshPcHostInfo()"
          >
            <Icon :icon="iconRefresh" class="w-4 h-4" />
            <span>重新整理狀態</span>
          </button>
        </div>
      </header>

      <!-- Simultaneous Zero-Gap Apple Overlap Tab Transition -->
      <div class="pt-tab-overlap">
      <Transition :name="tabTransitionName">
      <!-- ================= TAB 1: LAN CONTINUITY + PC LOSSLESS NAS ================= -->
      <div v-if="activeTab === 'lan'" key="lan" class="dt-connect-main-grid">
        <!-- Left / Top Hero: Apple Continuity Clean Glass QR Studio -->
        <section
          class="dt-glass-card rounded-[24px] p-6 space-y-5 min-w-0"
        >
          <div class="flex items-start justify-between gap-3">
            <div class="flex items-center gap-3.5 min-w-0">
              <div
                class="w-11 h-11 rounded-[14px] bg-[var(--bg-subtle)] am-accent-text flex items-center justify-center shrink-0"
              >
                <Icon :icon="iconWifi" class="w-5.5 h-5.5" />
              </div>
              <div class="min-w-0">
                <div class="flex items-center gap-2">
                  <h2 class="m-0 text-[18px] font-bold text-[var(--text-primary)] truncate">
                    區域網互聯主機
                  </h2>
                  <span
                    class="px-2.5 py-0.5 rounded-full text-[11px] font-bold shrink-0"
                    :class="connect.hostInfo.running && connect.hostInfo.discoveryEnabled ? 'pt-tone-success' : 'bg-[var(--bg-subtle)] text-[var(--text-secondary)]'"
                  >
                    {{ connect.hostInfo.running && connect.hostInfo.discoveryEnabled ? '線上廣播中' : '待機' }}
                  </span>
                </div>
                <div class="text-[12.5px] font-mono text-[var(--text-secondary)] mt-0.5 truncate">
                  {{ connect.hostInfo.deviceName }} · {{ connect.hostInfo.hostIp }}:{{ connect.hostInfo.port }}
                </div>
              </div>
            </div>

            <button
              type="button"
              role="switch"
              :aria-checked="connect.hostInfo.discoveryEnabled"
              class="dt-switch shrink-0"
              :class="connect.hostInfo.discoveryEnabled ? 'is-on' : ''"
              title="開啟/關閉同 Wi-Fi 自動發現廣播"
              @click="connect.setDiscoveryEnabled(!connect.hostInfo.discoveryEnabled)"
            >
              <span class="dt-switch-thumb" />
            </button>
          </div>

          <!-- High-Contrast Crisp White QR + Spaced 6-Digit PIN -->
          <div
            class="p-5 rounded-[20px] bg-[var(--bg-subtle)]/65 border border-[var(--hairline)] flex flex-col sm:flex-row items-center gap-6"
          >
            <div class="w-[164px] h-[164px] rounded-[18px] bg-white p-3.5 shadow-sm shrink-0 ring-1 ring-black/5">
              <svg
                :viewBox="`0 0 ${qr.viewBoxSize} ${qr.viewBoxSize}`"
                class="w-full h-full block"
                shape-rendering="crispEdges"
                data-connect-qr-svg
              >
                <path :d="qr.path" fill="#0b0d14" />
              </svg>
            </div>

            <div class="flex-1 min-w-0 space-y-3 text-center sm:text-left">
              <div>
                <div class="text-[11px] font-bold uppercase tracking-[0.1em] text-[var(--text-tertiary)]">
                  手機端「掃一掃」或輸入 6 位安全配對碼
                </div>
                <div class="mt-1.5 flex items-center justify-center sm:justify-start gap-2.5 flex-wrap">
                  <span
                    class="text-[26px] font-extrabold font-mono tracking-[0.12em] text-[var(--text-primary)] whitespace-nowrap shrink-0"
                  >
                    {{ formattedPin }}
                  </span>
                  <button
                    type="button"
                    class="h-8 px-3.5 rounded-full text-[12px] font-semibold border border-[var(--hairline)] bg-[var(--bg-card)] text-[var(--text-primary)] hover:bg-[var(--dt-hover-row)] dt-spring-press cursor-pointer whitespace-nowrap shrink-0"
                    @click="handleRotatePin"
                  >
                    重新整理碼
                  </button>
                </div>
              </div>

              <p class="m-0 text-[12.5px] leading-relaxed text-[var(--text-secondary)]">
                開啟迷音手機版「擴充套件中心 → 迷音接力」抽屜掃碼即可永久配對；也可直接用手機瀏覽器掃碼開啟免安裝網頁遙控器。
              </p>

              <div class="flex items-center justify-center sm:justify-start gap-2.5 flex-wrap pt-0.5">
                <button
                  type="button"
                  class="h-9 px-4 rounded-full border-0 text-[12.5px] font-semibold inline-flex items-center gap-1.5 dt-spring-press cursor-pointer"
                  style="background: var(--accent); color: var(--accent-fg);"
                  @click="handleCopyPairingUrl"
                >
                  <Icon :icon="iconCopy" class="w-4 h-4" />
                  <span>複製遙控連結</span>
                </button>
              </div>
            </div>
          </div>

          <!-- Account Auto-Handshake Indicator -->
          <div
            class="px-4 py-3 rounded-[14px] bg-[var(--bg-subtle)]/55 border border-[var(--hairline)] flex items-center gap-2.5 text-[12.5px] text-[var(--text-secondary)]"
          >
            <Icon :icon="iconShieldCheck" class="w-4.5 h-4.5 shrink-0" style="color: var(--tone-success-fg);" />
            <span v-if="accounts.isLoggedIn">
              已啟用同帳號 HMAC 自動指紋 —— <strong>手機登入同一帳號接入同 Wi-Fi 自動免密互認</strong>
            </span>
            <span v-else>
              使用迷音手機版掃碼一次即可永久記住本臺電腦，所有通訊僅在家庭區域網內完成。
            </span>
          </div>
          <!-- Smart Linkage Preferences + Multi-Device Peer Control -->
          <section class="pt-2 border-t border-[var(--dt-hairline)] space-y-2.5" data-desktop-connect-smart-prefs>
            <div class="flex items-center justify-between gap-3 px-3.5 py-2.5 rounded-[13px] bg-[var(--bg-subtle)]/55">
              <div class="min-w-0">
                <div class="text-[12.5px] font-semibold text-[var(--text-primary)]">自動獨佔播放</div>
                <div class="text-[11px] text-[var(--text-secondary)]">電腦開播時自動暫停手機/平板，防止兩頭同時出聲</div>
              </div>
              <button
                type="button"
                role="switch"
                :aria-checked="settings.connectExclusivePlayback"
                class="dt-switch shrink-0"
                :class="settings.connectExclusivePlayback ? 'is-on' : ''"
                @click="settings.connectExclusivePlayback = !settings.connectExclusivePlayback"
              >
                <span class="dt-switch-thumb" />
              </button>
            </div>
            <div class="flex items-center justify-between gap-3 px-3.5 py-2.5 rounded-[13px] bg-[var(--bg-subtle)]/55">
              <div class="min-w-0">
                <div class="text-[12.5px] font-semibold text-[var(--text-primary)]">智慧續播提醒膠囊</div>
                <div class="text-[11px] text-[var(--text-secondary)]">手機或平板正在播放或剛剛暫停（15 分鐘內）時，底部自動浮出「立即接力」膠囊</div>
              </div>
              <button
                type="button"
                role="switch"
                :aria-checked="settings.connectContinuePromptEnabled"
                class="dt-switch shrink-0"
                :class="settings.connectContinuePromptEnabled ? 'is-on' : ''"
                @click="settings.connectContinuePromptEnabled = !settings.connectContinuePromptEnabled"
              >
                <span class="dt-switch-thumb" />
              </button>
            </div>
          </section>
        </section>

        <!-- Right / Bottom Stack: Family Lossless Music NAS + Connected Devices -->
        <div class="dt-connect-side-grid min-w-0">
          <!-- PC Lossless Music NAS Status Card -->
          <section class="dt-glass-card rounded-[22px] p-5 space-y-4 min-w-0" data-desktop-connect-nas-card>
            <div class="flex items-start justify-between gap-3">
              <div class="flex items-center gap-3 min-w-0">
                <div
                  class="w-10 h-10 rounded-[13px] bg-[var(--bg-subtle)] am-accent-text flex items-center justify-center shrink-0"
                >
                  <Icon :icon="iconServer" class="w-5 h-5" />
                </div>
                <div class="min-w-0">
                  <h3 class="m-0 text-[15.5px] font-bold text-[var(--text-primary)] truncate">
                    家庭無損音樂 NAS
                  </h3>
                  <div class="text-[12px] text-[var(--text-secondary)] mt-0.5">
                    手機直連串流電腦本地曲庫 · 支援 FLAC / Hi-Res / DSD
                  </div>
                </div>
              </div>
              <span class="px-2.5 py-0.5 rounded-full text-[11px] font-bold pt-tone-success shrink-0">
                已就緒
              </span>
            </div>

            <div class="grid grid-cols-2 gap-3">
              <div class="rounded-[14px] p-3.5 bg-[var(--bg-subtle)]">
                <div class="text-[11px] font-semibold text-[var(--text-secondary)]">已索引共享曲目</div>
                <div class="text-[24px] font-extrabold text-[var(--text-primary)] tabular-nums mt-1">
                  {{ nasTotalTracks }}
                  <span class="text-[12px] font-medium text-[var(--text-secondary)]">首</span>
                </div>
              </div>
              <div class="rounded-[14px] p-3.5 bg-[var(--bg-subtle)]">
                <div class="text-[11px] font-semibold text-[var(--text-secondary)]">無損 / DSD 母帶</div>
                <div class="text-[24px] font-extrabold am-accent-text tabular-nums mt-1">
                  {{ nasLosslessTracks }}
                  <span class="text-[12px] font-medium text-[var(--text-secondary)]">首</span>
                </div>
              </div>
            </div>

            <div class="flex items-center gap-2.5 flex-wrap pt-0.5">
              <button
                type="button"
                class="flex-1 min-w-[132px] h-9.5 px-4 rounded-[12px] border-0 bg-[var(--accent)] text-[var(--accent-fg)] text-[12.5px] font-semibold inline-flex items-center justify-center gap-1.5 dt-spring-press cursor-pointer whitespace-nowrap"
                :disabled="syncingNas"
                @click="handleRefreshNasIndex(false)"
              >
                <Icon :icon="iconRefresh" class="w-4 h-4 shrink-0" :class="{ 'animate-spin': syncingNas }" />
                <span>{{ syncingNas ? '索引同步中…' : '重新整理 NAS 曲庫' }}</span>
              </button>
              <button
                type="button"
                class="h-9.5 px-3.5 rounded-[12px] border-0 bg-[var(--bg-subtle)] text-[var(--text-primary)] text-[12.5px] font-semibold inline-flex items-center justify-center gap-1.5 dt-spring-press cursor-pointer hover:bg-[var(--dt-hover-row)] whitespace-nowrap shrink-0"
                @click="router.push('/desktop/local')"
              >
                <Icon :icon="iconDisc" class="w-4 h-4 shrink-0" />
                <span>本地音樂</span>
                <Icon :icon="iconArrowRight" class="w-3.5 h-3.5 opacity-70 shrink-0" />
              </button>
            </div>
          </section>

          <!-- Symmetric Remote Control & Nearby Mobile/Tablet Peers Card (PC controlling Phone / Tablet!) -->
          <section
            class="dt-glass-card rounded-[22px] p-5 space-y-3.5 min-w-0"
            data-desktop-connect-remote-peers
          >
            <div class="flex items-center justify-between gap-2">
              <div class="flex items-center gap-2 min-w-0">
                <Icon :icon="iconDevices" class="w-4.5 h-4.5 am-accent-text shrink-0" />
                <div class="text-[14px] font-bold text-[var(--text-primary)] truncate">
                  反向遙控手機 / 平板 ({{ nearbyRemotePeers.length }})
                </div>
              </div>
              <button
                type="button"
                class="h-7 px-2.5 rounded-full border-0 bg-[var(--bg-subtle)] hover:bg-[var(--dt-hover-row)] text-[11.5px] font-semibold text-[var(--text-secondary)] cursor-pointer"
                @click="connect.scanLanHostsOnce(accounts.activeAccount?.userid)"
              >
                掃描附近
              </button>
            </div>

            <!-- Peer Switcher Chips -->
            <div v-if="nearbyRemotePeers.length" class="flex flex-wrap gap-2">
              <button
                v-for="peer in nearbyRemotePeers"
                :key="peer.deviceId"
                type="button"
                class="h-8 px-3 rounded-full border-0 inline-flex items-center gap-1.5 text-[12px] font-semibold cursor-pointer dt-spring-press"
                :class="
                  connect.activeRemoteHost?.deviceId === peer.deviceId && connect.isHostOnline
                    ? 'bg-[var(--accent)] text-[var(--accent-fg)]'
                    : 'bg-[var(--bg-subtle)] text-[var(--text-primary)] hover:bg-[var(--dt-hover-row)]'
                "
                @click="handleSelectRemotePeer(peer)"
              >
                <Icon :icon="getPeerIcon(peer.platform)" class="w-3.5 h-3.5 shrink-0" />
                <span class="max-w-[140px] truncate">{{ peer.deviceName }}</span>
                <span class="text-[10.5px] opacity-75">{{ formatDevicePlatformLabel(peer.platform) }}</span>
              </button>
            </div>

            <!-- Optional Inline 6-Digit PIN Box when pairing non-same-account Tablet/Phone -->
            <div v-if="pinTargetPeer" class="p-3 rounded-[14px] bg-[var(--bg-subtle)] flex items-center gap-2">
              <input
                v-model="pinInput"
                type="text"
                maxlength="6"
                :placeholder="`輸入 ${pinTargetPeer.deviceName} 的 6 位碼`"
                class="flex-1 min-w-0 h-8.5 px-3 rounded-[10px] bg-[var(--bg-card)] border border-[var(--hairline)] text-[12.5px] font-mono tracking-[0.15em] text-[var(--text-primary)] outline-none"
              />
              <button
                type="button"
                class="h-8.5 px-3.5 rounded-[10px] border-0 bg-[var(--accent)] text-[var(--accent-fg)] text-[12px] font-semibold cursor-pointer shrink-0"
                :disabled="pairingPeer"
                @click="handlePairPeerWithPin"
              >
                {{ pairingPeer ? '配對中' : '確認連線' }}
              </button>
            </div>

            <!-- Live Connected Remote Device Continuity 2.0 Console -->
            <div
              v-if="connect.activeRemoteHost && connect.isHostOnline"
              class="rounded-[18px] bg-[var(--bg-subtle)]/75 border border-[var(--hairline)] p-4 space-y-3.5"
              data-desktop-remote-control-card
            >
              <!-- Track Hero + Status Pill -->
              <div class="flex items-center gap-3">
                <img
                  v-if="remotePb?.coverUrl"
                  :src="remotePb.coverUrl"
                  alt=""
                  referrerpolicy="no-referrer"
                  class="w-12 h-12 rounded-[11px] object-cover shrink-0 bg-[var(--bg-card)] shadow-xs"
                />
                <div
                  v-else
                  class="w-12 h-12 rounded-[11px] bg-[var(--bg-card)] am-accent-text flex items-center justify-center shrink-0"
                >
                  <Icon :icon="getPeerIcon(connect.activeRemoteHost.platform)" class="w-5.5 h-5.5" />
                </div>
                <div class="min-w-0 flex-1">
                  <div class="flex items-center gap-2">
                    <span class="text-[13.5px] font-bold text-[var(--text-primary)] truncate">
                      {{ remotePb?.title || `${connect.activeRemoteHost.deviceName} · 已就緒` }}
                    </span>
                    <span
                      class="px-2 py-0.5 rounded-full text-[10px] font-bold shrink-0"
                      :class="remotePb?.isPlaying ? 'pt-tone-success' : 'bg-[var(--bg-card)] text-[var(--text-secondary)]'"
                    >
                      {{ remotePb?.isPlaying ? '播放中' : '已暫停' }}
                    </span>
                  </div>
                  <div class="text-[12px] text-[var(--text-secondary)] truncate mt-0.5">
                    {{ remotePb?.artist || `${connect.activeRemoteHost.hostIp}:${connect.activeRemoteHost.port}` }}
                  </div>
                </div>
                <button
                  type="button"
                  class="w-7.5 h-7.5 rounded-full border-0 bg-[var(--bg-card)] text-[var(--text-secondary)] hover:text-[#ff3b30] flex items-center justify-center cursor-pointer shrink-0"
                  title="斷開反向遙控"
                  @click="connect.disconnectActiveHost(false)"
                >
                  <Icon :icon="iconPlugOff" class="w-3.5 h-3.5" />
                </button>
              </div>

              <!-- Large Dual-Line Live Synced Lyrics Stage -->
              <div
                v-if="remotePb?.lyricLine || remotePb?.nextLyricLine"
                class="rounded-[12px] bg-[var(--bg-card)]/85 border border-[var(--hairline)] px-3.5 py-2.5 space-y-0.5"
                data-desktop-remote-lyrics
              >
                <div class="text-[13px] font-bold text-[var(--text-primary)] truncate">
                  {{ remotePb.lyricLine || '♪' }}
                </div>
                <div v-if="remotePb.nextLyricLine" class="text-[11.5px] text-[var(--text-secondary)] truncate">
                  {{ remotePb.nextLyricLine }}
                </div>
              </div>

              <!-- Interactive Progress Scrubber -->
              <div v-if="remotePb && remotePb.durationMs > 0" class="space-y-1 select-none">
                <div
                  ref="pcSeekTrackRef"
                  class="h-4 flex items-center cursor-pointer touch-none"
                  @pointerdown="onPcSeekPointerDown"
                  @pointermove="onPcSeekPointerMove"
                  @pointerup="onPcSeekPointerEnd"
                  @pointercancel="onPcSeekPointerEnd"
                >
                  <div class="w-full h-1.5 rounded-full bg-[var(--bg-card)] overflow-hidden">
                    <div class="h-full rounded-full bg-[var(--accent)]" :style="{ width: `${pcDisplaySeekPct}%` }" />
                  </div>
                </div>
                <div class="flex justify-between text-[10.5px] font-mono text-[var(--text-tertiary)] tabular-nums">
                  <span>{{ formatMsClock(pcDisplaySeekMs) }}</span>
                  <span>{{ formatMsClock(remotePb.durationMs) }}</span>
                </div>
              </div>

              <!-- Transport + Mode + Favorite + Handoff -->
              <div class="flex items-center justify-between gap-2 flex-wrap">
                <div class="flex items-center gap-1.5">
                  <button
                    type="button"
                    class="w-8 h-8 rounded-full border-0 bg-[var(--bg-card)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] flex items-center justify-center cursor-pointer dt-spring-press"
                    :title="`切換${remotePlatformLabel}播放模式（當前：${getPlayModeLabel(remotePb?.playMode)}）`"
                    @click="handleCycleRemotePlayMode"
                  >
                    <Icon :icon="getPlayModeIcon(remotePb?.playMode)" class="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    class="w-8 h-8 rounded-full border-0 bg-[var(--bg-card)] text-[var(--text-primary)] flex items-center justify-center cursor-pointer dt-spring-press"
                    title="上一曲"
                    @click="connect.sendRemoteControl('previous')"
                  >
                    <Icon :icon="iconPlayerTrackPrevFilled" class="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    class="w-9.5 h-9.5 rounded-full border-0 bg-[var(--accent)] text-[var(--accent-fg)] flex items-center justify-center cursor-pointer dt-spring-press shadow-xs"
                    title="播放 / 暫停"
                    @click="connect.sendRemoteControl('toggle')"
                  >
                    <Icon :icon="remotePb?.isPlaying ? iconPlayerPauseFilled : iconPlayerPlayFilled" class="w-4 h-4" />
                  </button>
                  <button
                    type="button"
                    class="w-8 h-8 rounded-full border-0 bg-[var(--bg-card)] text-[var(--text-primary)] flex items-center justify-center cursor-pointer dt-spring-press"
                    title="下一曲"
                    @click="connect.sendRemoteControl('next')"
                  >
                    <Icon :icon="iconPlayerTrackNextFilled" class="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    class="w-8 h-8 rounded-full border-0 bg-[var(--bg-card)] flex items-center justify-center cursor-pointer dt-spring-press"
                    :class="remotePb?.isFavorite ? 'text-[#ff2d55]' : 'text-[var(--text-secondary)]'"
                    title="收藏 / 取消收藏"
                    @click="connect.sendRemoteControl('favorite')"
                  >
                    <Icon :icon="remotePb?.isFavorite ? iconHeartFilled : iconHeart" class="w-3.5 h-3.5" />
                  </button>
                </div>
                <div class="flex items-center gap-1.5 flex-wrap">
                  <button
                    type="button"
                    class="h-8 px-2.5 rounded-full border-0 bg-[var(--accent)] text-[var(--accent-fg)] text-[11.5px] font-semibold inline-flex items-center gap-1 cursor-pointer dt-spring-press"
                    @click="handlePushPcQueueToPeer"
                  >
                    <Icon :icon="iconArrowUpRight" class="w-3.5 h-3.5" />
                    <span>推給{{ remotePlatformLabel }}</span>
                  </button>
                  <button
                    type="button"
                    class="h-8 px-2.5 rounded-full border-0 bg-[var(--bg-card)] text-[var(--text-primary)] text-[11.5px] font-semibold inline-flex items-center gap-1 cursor-pointer dt-spring-press"
                    @click="handlePullPeerQueueToPc"
                  >
                    <Icon :icon="iconArrowDownLeft" class="w-3.5 h-3.5" />
                    <span>拉回電腦</span>
                  </button>
                </div>
              </div>

              <!-- 120Hz Remote Media Volume Slider (PC controlling Phone/Tablet AudioManager) -->
              <div class="flex items-center gap-2.5 select-none" data-desktop-remote-volume>
                <button
                  type="button"
                  class="w-6.5 h-6.5 rounded-full border-0 bg-transparent text-[var(--text-secondary)] hover:text-[var(--text-primary)] flex items-center justify-center shrink-0 cursor-pointer"
                  :title="`${remotePlatformLabel}靜音切換`"
                  @click="
                    pcRemoteVolPct = pcRemoteVolPct > 0 ? 0 : 75;
                    pcVolHoldUntil = Date.now() + 900;
                    schedulePcRemoteVol(pcRemoteVolPct, true);
                  "
                >
                  <Icon :icon="pcRemoteVolPct === 0 ? iconVolumeOff : iconVolume" class="w-4 h-4" />
                </button>
                <div
                  ref="pcVolTrackRef"
                  class="flex-1 h-5 flex items-center cursor-pointer touch-none"
                  role="slider"
                  :aria-label="`${remotePlatformLabel}音量`"
                  :aria-valuenow="pcRemoteVolPct"
                  aria-valuemin="0"
                  aria-valuemax="100"
                  @pointerdown="onPcVolPointerDown"
                  @pointermove="onPcVolPointerMove"
                  @pointerup="onPcVolPointerEnd"
                  @pointercancel="onPcVolPointerEnd"
                >
                  <div class="w-full h-1.5 rounded-full bg-[var(--bg-card)] overflow-hidden">
                    <div
                      class="h-full rounded-full bg-[var(--accent)]"
                      :style="{
                        width: `${pcRemoteVolPct}%`,
                        transition: pcDraggingVol ? 'none' : 'width 140ms ease',
                      }"
                    />
                  </div>
                </div>
                <span class="w-9 text-right text-[11px] font-mono text-[var(--text-secondary)] tabular-nums shrink-0">
                  {{ pcRemoteVolPct }}%
                </span>
              </div>

              <!-- Connect 2.0 Interactive Workbench Sub-Tabs: Remote Queue | Wireless Transfer | Remote NAS -->
              <div class="pt-2 border-t border-[var(--hairline)] space-y-2.5">
                <div class="grid grid-cols-3 gap-1.5 p-1 rounded-[12px] bg-[var(--bg-card)]/80" data-desktop-connect-subtabs>
                  <button
                    type="button"
                    class="h-7.5 px-2 rounded-[9px] border-0 text-[11.5px] font-semibold inline-flex items-center justify-center gap-1 cursor-pointer transition-colors"
                    :class="remoteSubTab === 'queue' ? 'bg-[var(--accent)] text-[var(--accent-fg)]' : 'bg-transparent text-[var(--text-secondary)] hover:text-[var(--text-primary)]'"
                    @click="handleSwitchRemoteSubTab('queue')"
                  >
                    <Icon :icon="iconPlaylist" class="w-3.5 h-3.5 shrink-0" />
                    <span class="truncate">待播佇列 ({{ connect.parsedRemoteQueue.length }})</span>
                  </button>
                  <button
                    type="button"
                    class="h-7.5 px-2 rounded-[9px] border-0 text-[11.5px] font-semibold inline-flex items-center justify-center gap-1 cursor-pointer transition-colors"
                    :class="remoteSubTab === 'transfer' ? 'bg-[var(--accent)] text-[var(--accent-fg)]' : 'bg-transparent text-[var(--text-secondary)] hover:text-[var(--text-primary)]'"
                    @click="handleSwitchRemoteSubTab('transfer')"
                  >
                    <Icon :icon="iconSend" class="w-3.5 h-3.5 shrink-0" />
                    <span class="truncate">無線傳歌</span>
                  </button>
                  <button
                    type="button"
                    class="h-7.5 px-2 rounded-[9px] border-0 text-[11.5px] font-semibold inline-flex items-center justify-center gap-1 cursor-pointer transition-colors"
                    :class="remoteSubTab === 'nas' ? 'bg-[var(--accent)] text-[var(--accent-fg)]' : 'bg-transparent text-[var(--text-secondary)] hover:text-[var(--text-primary)]'"
                    @click="handleSwitchRemoteSubTab('nas')"
                  >
                    <Icon :icon="iconServer" class="w-3.5 h-3.5 shrink-0" />
                    <span class="truncate">{{ remotePlatformLabel }}曲庫</span>
                  </button>
                </div>

                <!-- Sub-Tab 1: Live Remote Up-Next Queue Viewer & Click-to-Play -->
                <div v-if="remoteSubTab === 'queue'" class="space-y-1.5" data-desktop-remote-queue>
                  <div class="flex items-center justify-between gap-2">
                    <span class="text-[11px] font-semibold text-[var(--text-secondary)]">
                      點擊任意曲目即可遙控{{ remotePlatformLabel }}秒切
                    </span>
                    <button
                      v-if="player.currentSong"
                      type="button"
                      class="h-6.5 px-2.5 rounded-full border-0 bg-[var(--bg-card)] hover:bg-[var(--dt-hover-row)] text-[11px] font-semibold am-accent-text inline-flex items-center gap-1 cursor-pointer shrink-0"
                      @click="handlePushCurrentSongNext"
                    >
                      <Icon :icon="iconCornerDownRight" class="w-3 h-3" />
                      <span>插播當前歌</span>
                    </button>
                  </div>
                  <div v-if="!connect.parsedRemoteQueue.length" class="py-4 text-center text-[11.5px] text-[var(--text-secondary)]">
                    {{ remotePlatformLabel }}當前佇列為空，點擊「推給{{ remotePlatformLabel }}」可立即推送
                  </div>
                  <div v-else class="max-h-[200px] overflow-y-auto dt-scroll space-y-1">
                    <button
                      v-for="(song, idx) in connect.parsedRemoteQueue.slice(0, 40)"
                      :key="`${song.id}-${idx}`"
                      type="button"
                      class="w-full px-2.5 py-1.5 rounded-[10px] border-0 flex items-center justify-between gap-2 text-left cursor-pointer transition-colors"
                      :class="
                        idx === (remotePb?.currentIndex ?? -1)
                          ? 'bg-[var(--bg-card)] ring-1 ring-[var(--accent)]/40'
                          : 'bg-[var(--bg-card)]/65 hover:bg-[var(--dt-hover-row)]'
                      "
                      @click="connect.sendRemoteControl('playIndex', idx)"
                    >
                      <div class="min-w-0 flex-1">
                        <div class="text-[12px] font-semibold text-[var(--text-primary)] truncate">
                          <span class="text-[10.5px] font-mono text-[var(--text-tertiary)] mr-1.5">{{ idx + 1 }}</span>
                          {{ song.title }}
                        </div>
                        <div class="text-[10.5px] text-[var(--text-secondary)] truncate">{{ song.artist }}</div>
                      </div>
                      <span
                        v-if="idx === (remotePb?.currentIndex ?? -1)"
                        class="px-1.5 py-0.5 rounded-full text-[10px] font-bold pt-tone-success shrink-0"
                      >
                        當前
                      </span>
                    </button>
                  </div>
                </div>

                <!-- Sub-Tab 2: One-Click Wireless Local Track Transfer (PC FLAC/DSD -> Phone Music/MIYIN/) -->
                <div v-else-if="remoteSubTab === 'transfer'" class="space-y-2" data-desktop-wireless-transfer>
                  <div class="flex items-center justify-between gap-2">
                    <div class="relative flex-1 min-w-0">
                      <Icon :icon="iconSearch" class="w-3.5 h-3.5 text-[var(--text-tertiary)] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                      <input
                        v-model="transferSearch"
                        type="text"
                        placeholder="搜尋電腦本地 FLAC / DSD 傳給對方…"
                        class="w-full h-7.5 pl-8 pr-2.5 rounded-[9px] bg-[var(--bg-card)] border border-[var(--hairline)] text-[11.5px] text-[var(--text-primary)] outline-none"
                      />
                    </div>
                    <label class="inline-flex items-center gap-1.5 text-[11px] font-semibold text-[var(--text-secondary)] shrink-0 cursor-pointer">
                      <input v-model="transferAutoPlay" type="checkbox" class="accent-[var(--accent)]" />
                      <span>傳完即播</span>
                    </label>
                    <button
                      type="button"
                      class="w-7.5 h-7.5 rounded-[9px] border-0 bg-[var(--bg-card)] text-[var(--text-secondary)] flex items-center justify-center cursor-pointer shrink-0"
                      title="重新掃描本地音樂"
                      @click="loadPcLocalTracksForTransfer(true)"
                    >
                      <Icon :icon="iconRefresh" class="w-3.5 h-3.5" :class="{ 'animate-spin': loadingLocalTracks }" />
                    </button>
                  </div>

                  <div v-if="loadingLocalTracks" class="py-4 text-center text-[11.5px] text-[var(--text-secondary)]">
                    正在載入電腦本地曲目…
                  </div>
                  <div v-else-if="!filteredTransferTracks.length" class="py-4 text-center text-[11.5px] text-[var(--text-secondary)]">
                    暫無電腦本地音訊，請先在左側「本地音樂」新增曲庫目錄
                  </div>
                  <div v-else class="max-h-[195px] overflow-y-auto dt-scroll space-y-1">
                    <div
                      v-for="track in filteredTransferTracks"
                      :key="track.contentUri || track.id"
                      class="px-2.5 py-1.5 rounded-[10px] bg-[var(--bg-card)] flex items-center justify-between gap-2"
                    >
                      <div class="min-w-0 flex-1">
                        <div class="text-[12px] font-semibold text-[var(--text-primary)] truncate">{{ track.title }}</div>
                        <div class="text-[10.5px] text-[var(--text-secondary)] truncate">
                          {{ track.artist }} · {{ track.format.toUpperCase() }}
                        </div>
                      </div>
                      <button
                        type="button"
                        class="h-7 px-2.5 rounded-full border-0 bg-[var(--accent)] text-[var(--accent-fg)] text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer shrink-0 dt-spring-press"
                        :disabled="connect.transferringTrack"
                        @click="handleTransferLocalTrack(track)"
                      >
                        <Icon :icon="iconSend" class="w-3 h-3" />
                        <span>{{ transferringPath === (track.contentUri || track.id) ? '傳輸中…' : '無線傳歌' }}</span>
                      </button>
                    </div>
                  </div>
                </div>

                <!-- Sub-Tab 3: Stream Remote Phone/Tablet Local NAS Library on PC -->
                <div v-else class="space-y-1.5" data-desktop-remote-nas>
                  <div v-if="connect.nasLoading" class="text-[11.5px] text-[var(--text-secondary)] py-4 text-center">
                    讀取遠端本地曲庫中…
                  </div>
                  <div v-else-if="!connect.nasTracks.length" class="text-[11.5px] text-[var(--text-secondary)] py-4 text-center">
                    對方暫無共享本地曲目
                  </div>
                  <div v-else class="max-h-[195px] overflow-y-auto dt-scroll space-y-1">
                    <button
                      v-for="(t, idx) in connect.nasTracks.slice(0, 40)"
                      :key="t.id"
                      type="button"
                      class="w-full px-2.5 py-1.5 rounded-[9px] border-0 bg-[var(--bg-card)] hover:bg-[var(--dt-hover-row)] flex items-center justify-between gap-2 text-left cursor-pointer"
                      @click="handlePlayRemoteNasTrackOnPc(idx)"
                    >
                      <div class="min-w-0">
                        <div class="text-[12px] font-semibold text-[var(--text-primary)] truncate">{{ t.title }}</div>
                        <div class="text-[10.5px] text-[var(--text-secondary)] truncate">{{ t.artist }}</div>
                      </div>
                      <span class="px-1.5 py-0.5 rounded-[5px] text-[10px] font-bold pt-tone-success shrink-0">
                        {{ t.format }}
                      </span>
                    </button>
                  </div>
                </div>
              </div>
            </div>

            <div
              v-else-if="!nearbyRemotePeers.length"
              class="py-4 px-3 text-center rounded-[14px] bg-[var(--bg-subtle)] text-[12px] text-[var(--text-secondary)] leading-relaxed"
            >
              在手機或平板的「迷音接力」開啟「允許作為被控端」（平板預設已開啟），電腦即可直接反向遙控、互推歌曲或串流對方曲庫。
            </div>
          </section>

          <!-- Connected Mobile Devices Card -->
          <section class="dt-glass-card rounded-[22px] p-5 space-y-3.5">
            <div class="flex items-center justify-between gap-2">
              <div class="text-[14px] font-bold text-[var(--text-primary)]">
                已配對移動裝置 ({{ connect.hostInfo.connectedClients.length }})
              </div>
              <span
                class="px-2 py-0.5 rounded-full text-[11px] font-bold"
                :class="onlineClientsCount > 0 ? 'pt-tone-success' : 'bg-[var(--bg-subtle)] text-[var(--text-tertiary)]'"
              >
                {{ onlineClientsCount > 0 ? `${onlineClientsCount} 臺線上` : '暫無線上' }}
              </span>
            </div>

            <div v-if="connect.hostInfo.connectedClients.length" class="space-y-2">
              <div
                v-for="client in connect.hostInfo.connectedClients"
                :key="client.deviceId"
                class="px-3.5 py-2.5 rounded-[14px] bg-[var(--bg-subtle)] flex items-center justify-between gap-2.5"
              >
                <div class="flex items-center gap-2.5 min-w-0">
                  <div
                    class="w-8.5 h-8.5 rounded-[10px] flex items-center justify-center shrink-0"
                    :class="client.online !== false ? 'pt-tone-success' : 'bg-[var(--bg-card)] text-[var(--text-tertiary)]'"
                  >
                    <Icon :icon="iconDeviceMobile" class="w-4.5 h-4.5" />
                  </div>
                  <div class="min-w-0">
                    <div class="text-[13.5px] font-semibold text-[var(--text-primary)] truncate">
                      {{ client.deviceName }}
                    </div>
                    <div class="text-[11px] font-mono text-[var(--text-secondary)]">
                      {{ client.hostIp }} · {{ client.platform }}
                    </div>
                  </div>
                </div>
                <div class="flex items-center gap-1.5 shrink-0">
                  <span
                    class="px-2 py-0.5 rounded-full text-[10.5px] font-bold shrink-0"
                    :class="client.online !== false ? 'pt-tone-success' : 'pt-tone-warning'"
                  >
                    {{ client.online !== false ? '即時線上' : '已離線' }}
                  </span>
                  <button
                    type="button"
                    class="w-7 h-7 rounded-full border-0 pt-tone-danger flex items-center justify-center cursor-pointer dt-spring-press"
                    title="斷開並移除此裝置授權"
                    @click="handleDisconnectClient(client.deviceId, client.deviceName)"
                  >
                    <Icon :icon="iconPlugOff" class="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            </div>

            <div v-else class="py-5 text-center space-y-1.5 rounded-[14px] bg-[var(--bg-subtle)]">
              <div class="text-[13px] font-semibold text-[var(--text-primary)]">等待手機端掃碼連線</div>
              <div class="text-[11.5px] text-[var(--text-secondary)]">
                連線後可雙向精準接力播放，或在手機端免下載直聽左側無損 NAS 曲庫
              </div>
            </div>

            <!-- Received LAN Audio Files (if any) -->
            <div v-if="connect.receivedTracks.length" class="pt-2 border-t border-[var(--dt-hairline)] space-y-1.5">
              <div class="text-[11.5px] font-bold text-[var(--text-secondary)]">最近區域網接收曲目</div>
              <button
                v-for="item in connect.receivedTracks.slice(0, 3)"
                :key="item.path"
                type="button"
                class="w-full px-3 py-2 rounded-[11px] border-0 bg-[var(--bg-subtle)] hover:bg-[var(--dt-hover-row)] flex items-center justify-between gap-2 text-left cursor-pointer"
                @click="tauriSystemBridge.revealInFolder(item.path)"
              >
                <span class="text-[12.5px] font-medium text-[var(--text-primary)] truncate">{{ item.fileName }}</span>
                <Icon :icon="iconFolderOpen" class="w-4 h-4 text-[var(--text-secondary)] shrink-0" />
              </button>
            </div>
            <!-- Continuity Activity Timeline Card -->
            <div class="pt-3 border-t border-[var(--dt-hairline)] space-y-2" data-desktop-connect-activity-log>
              <div class="flex items-center justify-between gap-2">
                <span class="text-[12px] font-bold text-[var(--text-primary)] inline-flex items-center gap-1.5">
                  <Icon :icon="iconHistory" class="w-3.5 h-3.5 am-accent-text" />
                  <span>接力動態時間線</span>
                </span>
                <span class="text-[10.5px] text-[var(--text-tertiary)] tabular-nums">
                  {{ connect.activityLog.length }} 條記錄
                </span>
              </div>
              <div v-if="connect.activityLog.length" class="space-y-1.5 max-h-[160px] overflow-y-auto dt-scroll">
                <div
                  v-for="entry in connect.activityLog.slice(0, 12)"
                  :key="entry.id"
                  class="px-3 py-2 rounded-[11px] bg-[var(--bg-subtle)]/70 flex items-center justify-between gap-2"
                >
                  <div class="min-w-0">
                    <div class="text-[12px] font-semibold text-[var(--text-primary)] truncate">
                      {{ entry.title }}
                      <span class="font-normal text-[var(--text-secondary)]"> · {{ entry.deviceName }}</span>
                    </div>
                    <div class="text-[11px] text-[var(--text-secondary)] truncate">{{ entry.subtitle }}</div>
                  </div>
                  <span class="text-[10.5px] font-mono text-[var(--text-tertiary)] shrink-0 tabular-nums">
                    {{ formatActivityTime(entry.at) }}
                  </span>
                </div>
              </div>
              <div v-else class="px-3 py-2.5 rounded-[11px] bg-[var(--bg-subtle)]/50 text-[11.5px] text-[var(--text-secondary)]">
                推歌、拉回、插播下一首或無線傳歌后，即時動態會記錄在這裡。
              </div>
            </div>
          </section>
        </div>
      </div>

      <!-- ================= TAB 2: CROSS-NETWORK WEBDAV CLOUD SYNC ================= -->
      <section v-else key="cloud" class="max-w-[780px] dt-glass-card rounded-[24px] p-6 space-y-5" data-desktop-connect-cloud-panel>
        <div class="flex items-start justify-between gap-4">
          <div class="flex items-center gap-3.5 min-w-0">
            <div
              class="w-11 h-11 rounded-[14px] text-white flex items-center justify-center shrink-0 shadow-sm"
              style="background: linear-gradient(135deg, #3b82f6 0%, #06b6d4 100%);"
            >
              <Icon :icon="iconCloud" class="w-5.5 h-5.5" />
            </div>
            <div class="min-w-0">
              <h2 class="m-0 text-[17px] font-bold text-[var(--text-primary)] truncate">
                跨網路 WebDAV 雙向同步
              </h2>
              <p class="m-0 mt-0.5 text-[12.5px] text-[var(--text-secondary)]">
                外出不在同一區域網時，通過堅果雲 / Nextcloud / Alist / 自建 NAS 自動無損合併 Replay 聽歌檔案、最近播放與音效偏好
              </p>
            </div>
          </div>

          <button
            type="button"
            role="switch"
            :aria-checked="connect.webdavConfig.enabled"
            class="dt-switch shrink-0"
            :class="connect.webdavConfig.enabled ? 'is-on' : ''"
            title="啟用/關閉跨網 WebDAV 同步"
            @click="connect.updateWebDavConfig({ enabled: !connect.webdavConfig.enabled })"
          >
            <span class="dt-switch-thumb" />
          </button>
        </div>

        <!-- Provider Preset Pills -->
        <div class="flex flex-wrap gap-2">
          <button
            v-for="p in WEBDAV_PRESETS"
            :key="p.id"
            type="button"
            class="h-8.5 px-3.5 rounded-full text-[12.5px] font-semibold border-0 dt-spring-press cursor-pointer"
            :class="
              connect.webdavConfig.preset === p.id
                ? 'bg-[var(--accent)] text-[var(--accent-fg)]'
                : 'bg-[var(--bg-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
            "
            @click="selectPreset(p.id)"
          >
            {{ p.label }}
          </button>
        </div>

        <!-- Clean Apple Inset Form -->
        <div class="space-y-3.5">
          <div>
            <label class="block text-[11.5px] font-semibold text-[var(--text-secondary)] mb-1.5">
              WebDAV 伺服器地址
            </label>
            <input
              v-model="connect.webdavConfig.endpointUrl"
              type="url"
              :placeholder="activePresetMeta.placeholderUrl"
              class="w-full h-10 px-3.5 rounded-[12px] bg-[var(--bg-subtle)] border border-[var(--hairline)] text-[13px] text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
            />
          </div>

          <div class="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
            <div>
              <label class="block text-[11.5px] font-semibold text-[var(--text-secondary)] mb-1.5">帳號 / 郵箱</label>
              <input
                v-model="connect.webdavConfig.username"
                type="text"
                placeholder="WebDAV 使用者名稱"
                class="w-full h-10 px-3.5 rounded-[12px] bg-[var(--bg-subtle)] border border-[var(--hairline)] text-[13px] text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
              />
            </div>
            <div>
              <label class="block text-[11.5px] font-semibold text-[var(--text-secondary)] mb-1.5">應用專用密碼</label>
              <input
                v-model="connect.webdavConfig.password"
                type="password"
                placeholder="應用密碼 / Token"
                class="w-full h-10 px-3.5 rounded-[12px] bg-[var(--bg-subtle)] border border-[var(--hairline)] text-[13px] text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
              />
            </div>
          </div>

          <div class="flex items-center justify-between gap-3 px-3.5 py-2.5 rounded-[12px] bg-[var(--bg-subtle)]">
            <div class="text-[12.5px] font-medium text-[var(--text-primary)]">啟動迷音時自動靜默同步雙端檔案</div>
            <button
              type="button"
              role="switch"
              :aria-checked="connect.webdavConfig.autoSyncOnLaunch"
              class="dt-switch shrink-0"
              :class="connect.webdavConfig.autoSyncOnLaunch ? 'is-on' : ''"
              @click="connect.updateWebDavConfig({ autoSyncOnLaunch: !connect.webdavConfig.autoSyncOnLaunch })"
            >
              <span class="dt-switch-thumb" />
            </button>
          </div>
        </div>

        <div
          v-if="davStatusMsg || connect.webdavConfig.lastSyncSummary"
          class="px-4 py-2.5 rounded-[12px] text-[12.5px] font-medium"
          :class="
            davStatusOk === false
              ? 'pt-tone-danger'
              : davStatusOk === true
                ? 'pt-tone-success'
                : 'bg-[var(--bg-subtle)] text-[var(--text-secondary)]'
          "
        >
          {{ davStatusMsg || `上次同步：${connect.webdavConfig.lastSyncSummary}` }}
        </div>

        <div class="flex items-center gap-3 pt-1">
          <button
            type="button"
            class="h-10 px-5 rounded-[12px] border-0 bg-[var(--accent)] text-[var(--accent-fg)] text-[13px] font-semibold inline-flex items-center gap-2 dt-spring-press cursor-pointer"
            :disabled="connect.webdavSyncing"
            @click="handleSyncWebDavNow"
          >
            <Icon :icon="iconRefresh" class="w-4 h-4" :class="{ 'animate-spin': connect.webdavSyncing }" />
            <span>{{ connect.webdavSyncing ? '雙向同步中…' : '立即雙向合併同步' }}</span>
          </button>
          <button
            type="button"
            class="h-10 px-4 rounded-[12px] border-0 bg-[var(--bg-subtle)] text-[var(--text-primary)] text-[13px] font-semibold inline-flex items-center gap-1.5 dt-spring-press cursor-pointer hover:bg-[var(--dt-hover-row)]"
            :disabled="connect.webdavTesting"
            @click="handleTestWebDav"
          >
            <Icon :icon="iconCheck" class="w-4 h-4" />
            <span>{{ connect.webdavTesting ? '測試中…' : '測試連通性' }}</span>
          </button>
        </div>
      </section>
      </Transition>
      </div>
    </div>
  </div>
</template>
