<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { useRouter } from 'vue-router';
import { Icon } from '@iconify/vue';
import iconDevices from '@iconify/icons-tabler/devices';
import iconDeviceMobile from '@iconify/icons-tabler/device-mobile';
import iconDeviceTablet from '@iconify/icons-tabler/device-tablet';
import iconDeviceDesktop from '@iconify/icons-tabler/device-desktop';
import iconCloud from '@iconify/icons-tabler/cloud';
import iconChevronRight from '@iconify/icons-tabler/chevron-right';
import iconRefresh from '@iconify/icons-tabler/refresh';
import iconArrowUpRight from '@iconify/icons-tabler/arrow-up-right';
import iconArrowDownLeft from '@iconify/icons-tabler/arrow-down-left';
import iconPlayerPlayFilled from '@iconify/icons-tabler/player-play-filled';
import iconPlayerPauseFilled from '@iconify/icons-tabler/player-pause-filled';
import iconPlayerTrackPrevFilled from '@iconify/icons-tabler/player-track-prev-filled';
import iconPlayerTrackNextFilled from '@iconify/icons-tabler/player-track-next-filled';
import iconVolume from '@iconify/icons-tabler/volume';
import iconDisc from '@iconify/icons-tabler/disc';
import iconQrcode from '@iconify/icons-tabler/qrcode';
import {
  formatDevicePlatformLabel,
  useConnectStore,
  type SelectableConnectPeer,
} from '@/services/sync/meluneConnectService';
import { useAccountsStore } from '@/stores/accounts';
import { usePlayerStore } from '@/stores/player';
import { useUiStore } from '@/stores/ui';
import { buildQrSvgPath } from '@/utils/qrSvg';
import { useDesktopStore } from '../desktopState';

const props = defineProps<{
  open: boolean;
}>();

const router = useRouter();
const connect = useConnectStore();
const accounts = useAccountsStore();
const player = usePlayerStore();
const ui = useUiStore();
const desktop = useDesktopStore();

const scanning = ref(false);
const localVolPct = ref(80);
const showQrWhenConnected = ref(false);
let volHoldUntil = 0;

const remotePb = computed(() => connect.remoteStatus?.playback || null);
const onlineClients = computed(() =>
  (connect.hostInfo.connectedClients || []).filter((c) => c.online !== false),
);
const hasAnyConnectedPeer = computed(
  () => Boolean(connect.activeRemoteHost && connect.isHostOnline) || onlineClients.value.length > 0,
);
const primaryOnlineClient = computed(() => onlineClients.value[0] || null);

watch(
  () => remotePb.value?.volume,
  (v) => {
    if (typeof v !== 'number' || !Number.isFinite(v) || Date.now() < volHoldUntil) return;
    localVolPct.value = Math.max(0, Math.min(100, Math.round(v * 100)));
  },
  { immediate: true },
);

watch(
  () => props.open,
  (isOpen) => {
    if (isOpen) {
      showQrWhenConnected.value = false;
      void connect.refreshPcHostInfo();
      void connect.scanLanHostsOnce(accounts.activeAccount?.userid);
      if (connect.activeRemoteHost) {
        void connect.pollActiveRemoteStatus();
      }
    }
  },
);

function getPeerIcon(platform?: string) {
  const p = String(platform || '').toLowerCase();
  if (p.includes('tablet') || p.includes('ipad')) return iconDeviceTablet;
  if (p.includes('win') || p.includes('mac') || p.includes('desktop')) return iconDeviceDesktop;
  if (p.includes('phone') || p === 'android' || p === 'ios') return iconDeviceMobile;
  return iconDevices;
}

async function refreshAll() {
  scanning.value = true;
  try {
    await connect.refreshPcHostInfo();
    await connect.scanLanHostsOnce(accounts.activeAccount?.userid);
    if (connect.activeRemoteHost) await connect.pollActiveRemoteStatus();
  } finally {
    scanning.value = false;
  }
}

async function selectPeer(peer: SelectableConnectPeer) {
  const ok = await connect.selectTargetHost(peer, accounts.activeAccount?.userid);
  if (ok) {
    ui.showToast(`已切換控制「${peer.deviceName}」`);
  } else {
    openFullConnectView();
    ui.showToast(connect.lastActionError || `請在接力頁輸入「${peer.deviceName}」的 6 位配對碼`, 2800);
  }
}

function onVolumeInput(e: Event) {
  const val = Number((e.target as HTMLInputElement).value);
  if (!Number.isFinite(val)) return;
  localVolPct.value = val;
  volHoldUntil = Date.now() + 900;
  void connect.sendRemoteControl('volume', val / 100, { skipImmediatePoll: true });
}

async function quickPushToActivePeer() {
  if (!connect.activeRemoteHost || !player.queue.length) {
    ui.showToast('當前電腦暫無可推送的播放佇列');
    return;
  }
  const pos = Math.max(0, Math.round(player.getInterpolatedTimeMs()));
  if (player.isPlaying) await player.togglePlay(false);
  const ok = await connect.pushHandoffToRemoteHost({
    queue: player.queue,
    currentIndex: Math.max(0, player.currentIndex),
    positionMs: pos,
    isPlaying: true,
    playMode: player.playMode,
  });
  ui.showToast(ok ? `已推給「${connect.activeRemoteHost.deviceName}」繼續播放` : connect.lastActionError || '推送失敗');
}

async function quickPullFromActivePeer() {
  const res = await connect.pullHandoffFromRemoteHost({ forceAutoPlay: true });
  if (!res.ok || !res.queue.length) {
    ui.showToast(res.error || '對方暫無可拉回的播放佇列');
    return;
  }
  await player.applyHandoffState(res);
  ui.showToast(`已從「${connect.activeRemoteHost?.deviceName || '遠端裝置'}」拉回電腦繼續播放`);
}

const qr = computed(() =>
  buildQrSvgPath(connect.hostInfo.pairingUrl || `http://${connect.hostInfo.hostIp}:${connect.hostInfo.port}/`),
);

const formattedPin = computed(() => {
  const raw = String(connect.hostInfo.pin || '').trim();
  return raw.length === 6 ? `${raw.slice(0, 3)} · ${raw.slice(3)}` : raw || '--- · ---';
});

function openFullConnectView() {
  desktop.closeDockPopover();
  void router.push('/desktop/connect');
}
</script>

<template>
  <Transition name="dt-popover">
    <div
      v-if="open"
      class="dt-popover dt-popover-origin-br w-[356px] max-h-[calc(100vh-148px)] dt-scroll rounded-[22px] p-4 space-y-3 select-none"
      data-desktop-connect-popover
      @mousedown.stop
      @click.stop
    >
      <!-- Header -->
      <div class="flex items-center justify-between gap-2">
        <div class="flex items-center gap-2.5 min-w-0">
          <div
            class="w-8.5 h-8.5 rounded-[11px] bg-[var(--bg-subtle)] am-accent-text flex items-center justify-center shrink-0"
          >
            <Icon :icon="iconDevices" class="w-4.5 h-4.5" />
          </div>
          <div class="min-w-0">
            <div class="text-[13.5px] font-bold text-[var(--text-primary)] truncate">迷音接力 2.0</div>
            <div class="text-[11px] text-[var(--text-secondary)] truncate">
              {{ connect.hostInfo.accountFp ? '同 Wi-Fi 同帳號自動免密互聯' : '同 Wi-Fi 掃碼即刻接力與遙控' }}
            </div>
          </div>
        </div>
        <button
          type="button"
          class="w-7 h-7 rounded-full border-0 bg-[var(--bg-subtle)] hover:bg-[var(--dt-hover-row)] text-[var(--text-secondary)] flex items-center justify-center cursor-pointer"
          title="掃描與重新整理裝置"
          @click="refreshAll"
        >
          <Icon :icon="iconRefresh" class="w-3.5 h-3.5" :class="{ 'animate-spin': scanning }" />
        </button>
      </div>

      <!-- Deduplicated Nearby / Paired Peers Switcher -->
      <div v-if="connect.uniqueSelectablePeers.length" class="flex flex-wrap gap-1.5" data-desktop-popover-peers>
        <button
          v-for="peer in connect.uniqueSelectablePeers"
          :key="peer.deviceId"
          type="button"
          class="h-7.5 px-2.5 rounded-full border-0 inline-flex items-center gap-1.5 text-[11.5px] font-semibold cursor-pointer dt-spring-press"
          :class="
            connect.activeRemoteHost?.deviceId === peer.deviceId && connect.isHostOnline
              ? 'bg-[var(--text-primary)] text-[var(--bg-canvas)] shadow-xs'
              : 'bg-[var(--bg-subtle)] text-[var(--text-primary)] hover:bg-[var(--dt-hover-row)]'
          "
          @click="selectPeer(peer)"
        >
          <Icon :icon="getPeerIcon(peer.platform)" class="w-3.5 h-3.5 shrink-0" />
          <span class="max-w-[130px] truncate">{{ peer.deviceName }}</span>
          <span
            v-if="connect.activeRemoteHost?.deviceId === peer.deviceId && connect.isHostOnline"
            class="w-1.5 h-1.5 rounded-full bg-[#34c759] shrink-0"
          />
        </button>
      </div>

      <!-- Mini Full-Featured Remote Console (Active Peer Connected) -->
      <div
        v-if="connect.activeRemoteHost && connect.isHostOnline"
        class="p-3 rounded-[16px] bg-[var(--bg-subtle)]/75 border border-[var(--hairline)] space-y-2.5"
        data-desktop-popover-active-remote
      >
        <div class="flex items-center gap-2.5">
          <img
            v-if="remotePb?.coverUrl"
            :src="remotePb.coverUrl"
            alt=""
            referrerpolicy="no-referrer"
            class="w-10 h-10 rounded-[10px] object-cover shrink-0 bg-[var(--bg-card)] shadow-xs"
          />
          <div
            v-else
            class="w-10 h-10 rounded-[10px] bg-[var(--bg-card)] am-accent-text flex items-center justify-center shrink-0"
          >
            <Icon :icon="iconDisc" class="w-5 h-5" />
          </div>
          <div class="min-w-0 flex-1">
            <div class="text-[12.5px] font-bold text-[var(--text-primary)] truncate">
              {{ remotePb?.title || `${connect.activeRemoteHost.deviceName} · 待機` }}
            </div>
            <div class="text-[11px] text-[var(--text-secondary)] truncate">
              {{ remotePb?.lyricLine || remotePb?.artist || `${formatDevicePlatformLabel(connect.activeRemoteHost.platform)}已互聯` }}
            </div>
          </div>
          <span
            class="px-2 py-0.5 rounded-full text-[10px] font-bold shrink-0"
            :class="remotePb?.isPlaying ? 'pt-tone-success' : 'pt-tone-warning'"
          >
            {{ remotePb?.isPlaying ? '播放中' : '已暫停' }}
          </span>
        </div>

        <!-- Mini Transport + Volume -->
        <div class="flex items-center justify-between gap-2 pt-0.5">
          <div class="flex items-center gap-1">
            <button
              type="button"
              class="w-7.5 h-7.5 rounded-full border-0 bg-[var(--bg-card)] text-[var(--text-primary)] flex items-center justify-center cursor-pointer dt-spring-press"
              title="上一首"
              @click="connect.sendRemoteControl('previous')"
            >
              <Icon :icon="iconPlayerTrackPrevFilled" class="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              class="w-8.5 h-8.5 rounded-full border-0 bg-[var(--text-primary)] text-[var(--bg-canvas)] flex items-center justify-center cursor-pointer dt-spring-press"
              title="播放 / 暫停"
              @click="connect.sendRemoteControl('toggle')"
            >
              <Icon :icon="remotePb?.isPlaying ? iconPlayerPauseFilled : iconPlayerPlayFilled" class="w-4 h-4" />
            </button>
            <button
              type="button"
              class="w-7.5 h-7.5 rounded-full border-0 bg-[var(--bg-card)] text-[var(--text-primary)] flex items-center justify-center cursor-pointer dt-spring-press"
              title="下一首"
              @click="connect.sendRemoteControl('next')"
            >
              <Icon :icon="iconPlayerTrackNextFilled" class="w-3.5 h-3.5" />
            </button>
          </div>

          <div class="flex items-center gap-1.5 flex-1 max-w-[140px]">
            <Icon :icon="iconVolume" class="w-3.5 h-3.5 text-[var(--text-secondary)] shrink-0" />
            <input
              type="range"
              min="0"
              max="100"
              :value="localVolPct"
              aria-label="遠端音量"
              class="flex-1 h-1 accent-[var(--accent)] cursor-pointer"
              @input="onVolumeInput"
            />
            <span class="text-[10px] font-mono text-[var(--text-tertiary)] w-7 text-right tabular-nums">
              {{ localVolPct }}%
            </span>
          </div>
        </div>

        <!-- One-Tap Push / Pull Handoff -->
        <div class="grid grid-cols-2 gap-2">
          <button
            type="button"
            class="h-8 rounded-full border-0 bg-[var(--accent)] text-[var(--accent-fg)] text-[11.5px] font-semibold inline-flex items-center justify-center gap-1 cursor-pointer dt-spring-press"
            @click="quickPushToActivePeer"
          >
            <Icon :icon="iconArrowUpRight" class="w-3.5 h-3.5" />
            <span>推給{{ formatDevicePlatformLabel(connect.activeRemoteHost.platform) }}</span>
          </button>
          <button
            type="button"
            class="h-8 rounded-full border-0 bg-[var(--bg-card)] text-[var(--text-primary)] text-[11.5px] font-semibold inline-flex items-center justify-center gap-1 cursor-pointer dt-spring-press"
            @click="quickPullFromActivePeer"
          >
            <Icon :icon="iconArrowDownLeft" class="w-3.5 h-3.5" />
            <span>拉回電腦聽</span>
          </button>
        </div>
      </div>

      <!-- Connected Client Card (Phone/Tablet linked to PC; auto-hides QR until user taps "扫码配对更多设备") -->
      <div
        v-else-if="onlineClients.length > 0 && primaryOnlineClient"
        class="p-3 rounded-[16px] bg-[var(--bg-subtle)]/75 border border-[var(--hairline)] space-y-2.5"
        data-desktop-popover-connected-clients
      >
        <div class="flex items-center gap-2.5">
          <div
            class="w-10 h-10 rounded-[10px] bg-[var(--bg-card)] am-accent-text flex items-center justify-center shrink-0 relative"
          >
            <Icon :icon="getPeerIcon(primaryOnlineClient.platform)" class="w-5 h-5" />
            <span class="absolute -bottom-0.5 -right-0.5 w-2.5 h-2.5 rounded-full bg-[#34c759] border-2 border-[var(--bg-card)]" />
          </div>
          <div class="min-w-0 flex-1">
            <div class="text-[12.5px] font-bold text-[var(--text-primary)] truncate">
              {{ primaryOnlineClient.deviceName }}
            </div>
            <div class="text-[11px] text-[var(--text-secondary)] truncate">
              {{
                primaryOnlineClient.playbackHint?.title
                  ? `${primaryOnlineClient.playbackHint.isPlaying ? '正在播放' : '剛剛暫停'} · ${primaryOnlineClient.playbackHint.title}`
                  : `${formatDevicePlatformLabel(primaryOnlineClient.platform)}已互聯 · ${primaryOnlineClient.hostIp}`
              }}
            </div>
          </div>
          <span class="px-2 py-0.5 rounded-full text-[10px] font-bold pt-tone-success shrink-0">
            已互聯{{ onlineClients.length > 1 ? ` · ${onlineClients.length}臺` : '' }}
          </span>
        </div>

        <div class="flex items-center justify-between gap-2 pt-0.5">
          <button
            type="button"
            class="flex-1 h-8 rounded-full border-0 bg-[var(--accent)] text-[var(--accent-fg)] text-[11.5px] font-semibold inline-flex items-center justify-center gap-1 cursor-pointer dt-spring-press"
            @click="refreshAll"
          >
            <Icon :icon="iconRefresh" class="w-3.5 h-3.5" :class="{ 'animate-spin': scanning }" />
            <span>{{ scanning ? '正在建立反向遙控…' : '同步反向遙控與續播' }}</span>
          </button>
        </div>
      </div>

      <!-- Compact QR Pairing Card: visible automatically when disconnected, or on-demand when connected -->
      <div
        v-if="!hasAnyConnectedPeer || showQrWhenConnected"
        class="p-3 rounded-[14px] bg-[var(--dt-glass-card-bg)] border border-[var(--hairline)] flex items-center gap-3"
        data-desktop-popover-qr-card
      >
        <div class="w-[72px] h-[72px] rounded-[10px] bg-white p-1.5 shrink-0 shadow-xs">
          <svg
            :viewBox="`0 0 ${qr.viewBoxSize} ${qr.viewBoxSize}`"
            class="w-full h-full block"
            shape-rendering="crispEdges"
          >
            <path :d="qr.path" fill="#0b0d14" />
          </svg>
        </div>
        <div class="min-w-0 flex-1 space-y-1">
          <div class="text-[12px] font-semibold text-[var(--text-primary)]">同 Wi-Fi 自動發現三端</div>
          <div class="text-[11px] text-[var(--text-secondary)] leading-snug">
            開啟手機/平板迷音自動免密互認，或直接掃碼配對
          </div>
          <div class="text-[11px] font-mono font-bold am-accent-text">
            配對碼：{{ formattedPin }}
          </div>
        </div>
      </div>

      <!-- Subtle On-Demand QR Toggle When Already Connected -->
      <button
        v-if="hasAnyConnectedPeer"
        type="button"
        class="w-full h-8 px-3 rounded-[11px] border border-[var(--hairline)] bg-transparent hover:bg-[var(--dt-hover-row)] text-[11.5px] font-medium text-[var(--text-secondary)] flex items-center justify-center gap-1.5 cursor-pointer transition-colors"
        data-desktop-popover-toggle-qr
        @click="showQrWhenConnected = !showQrWhenConnected"
      >
        <Icon :icon="iconQrcode" class="w-3.5 h-3.5" />
        <span>{{ showQrWhenConnected ? '收起配對二維碼' : '掃碼配對更多裝置' }}</span>
      </button>

      <!-- Open Full Workbench -->
      <button
        type="button"
        class="w-full px-3 py-2.5 rounded-[13px] border border-[var(--hairline)] bg-[var(--bg-subtle)]/55 hover:bg-[var(--dt-hover-row)] flex items-center justify-between gap-2 cursor-pointer transition-colors duration-120"
        @click="openFullConnectView"
      >
        <div class="flex items-center gap-2 min-w-0">
          <Icon :icon="iconCloud" class="w-4 h-4 am-accent-text shrink-0" />
          <div class="min-w-0 text-left">
            <div class="text-[12px] font-semibold text-[var(--text-primary)] truncate">開啟完整接力工作臺（佇列 / 無線傳歌 / NAS）</div>
            <div class="text-[10.5px] text-[var(--text-secondary)] truncate">
              {{ connect.webdavConfig.lastSyncSummary || '遠端佇列點播 · 區域網無損傳歌 · WebDAV 跨網同步' }}
            </div>
          </div>
        </div>
        <Icon :icon="iconChevronRight" class="w-4 h-4 text-[var(--text-tertiary)] shrink-0" />
      </button>
    </div>
  </Transition>
</template>
