<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue';
import { useRouter } from 'vue-router';
import { Icon } from '@iconify/vue';
import iconChevronLeft from '@iconify/icons-tabler/chevron-left';
import iconChevronDown from '@iconify/icons-tabler/chevron-down';
import iconDeviceDesktop from '@iconify/icons-tabler/device-desktop';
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
import iconCloud from '@iconify/icons-tabler/cloud';
import iconCheck from '@iconify/icons-tabler/check';
import iconVolume from '@iconify/icons-tabler/volume';
import iconChartBar from '@iconify/icons-tabler/chart-bar';
import iconWifi from '@iconify/icons-tabler/wifi';
import { useConnectStore } from '@/services/sync/meluneConnectService';
import { executeFullWebDavSync, executeLanStatsSync } from '@/services/sync/meluneSyncRunner';
import { WEBDAV_PRESETS, type WebDavPresetId } from '@/services/sync/webdavSyncService';
import { useAccountsStore } from '@/stores/accounts';
import { usePlayerStore } from '@/stores/player';
import { useUiStore } from '@/stores/ui';
import { echoSystem } from '@/native/echoSystem';

const router = useRouter();
const connect = useConnectStore();
const accounts = useAccountsStore();
const player = usePlayerStore();
const ui = useUiStore();

const manualIp = ref('');
const manualPin = ref('');
const showManualEntry = ref(false);
const pairing = ref(false);
const scanning = ref(false);
const qrScanning = ref(false);
const lanStatsSyncing = ref(false);
const davTesting = ref(false);
let discoveryTimer: ReturnType<typeof setInterval> | null = null;

const remotePb = computed(() => connect.remoteStatus?.playback || null);
const pcVolumePct = computed(() => Math.round((remotePb.value?.volume ?? 0.85) * 100));
const activePresetMeta = computed(
  () => WEBDAV_PRESETS.find((p) => p.id === connect.webdavConfig.preset) || WEBDAV_PRESETS[0],
);

const syncMatrixItems = [
  { title: '队列与毫秒进度接力', desc: '局域网一键流转至电脑或拉回手机续播' },
  { title: '听歌档案与时长统计', desc: 'CRDT 双向无损合并双端 Replay 数据' },
  { title: '最近播放与歌词偏移', desc: '保留最近 100 首记录及逐曲歌词微调' },
  { title: '音质 EQ 与外观偏好', desc: '跨设备保持一致的听感与玻璃材质设置' },
];

onMounted(async () => {
  await connect.hydrateConfig();
  await echoSystem.startLanDiscovery().catch(() => {});
  await refreshLanScan();
  if (connect.activeRemoteHost) {
    connect.startRemoteStatusPolling();
  }
  discoveryTimer = setInterval(() => {
    void connect.scanLanHostsOnce(accounts.activeAccount?.userid);
  }, 3000);
});

onUnmounted(() => {
  if (discoveryTimer) clearInterval(discoveryTimer);
  connect.stopRemoteStatusPolling();
});

async function refreshLanScan() {
  scanning.value = true;
  try {
    await connect.scanLanHostsOnce(accounts.activeAccount?.userid);
    if (connect.activeRemoteHost) {
      await connect.pollActiveRemoteStatus();
    }
  } finally {
    scanning.value = false;
  }
}

async function handleScanQrConnect() {
  if (qrScanning.value) return;
  echoSystem.haptic('medium');
  qrScanning.value = true;
  try {
    const qr = await echoSystem.scanQrCode();
    if (qr.cancelled) {
      if (qr.error) ui.showToast(qr.error, 3000);
      return;
    }
    const res = await connect.pairByQrContent(qr.content, '迷音手机版');
    if (res.ok && res.host) {
      echoSystem.haptic('success');
      ui.showToast(`已扫码连接「${res.host.deviceName}」`);
      connect.startRemoteStatusPolling();
    } else {
      ui.showToast(res.error || '扫码配对失败，请确认处于同一 Wi-Fi', 3200);
    }
  } finally {
    qrScanning.value = false;
  }
}

async function handleManualPair() {
  if (pairing.value) return;
  pairing.value = true;
  try {
    const res = await connect.pairWithHostByPin({
      hostIp: manualIp.value,
      port: 43828,
      pin: manualPin.value,
      clientDeviceName: '迷音手机版',
    });
    if (res.ok) {
      echoSystem.haptic('success');
      ui.showToast(`已连接「${res.host?.deviceName}」`);
      manualPin.value = '';
      showManualEntry.value = false;
      connect.startRemoteStatusPolling();
    } else {
      ui.showToast(res.error || '连接失败');
    }
  } finally {
    pairing.value = false;
  }
}

async function handleHandoffToPc() {
  if (!connect.activeRemoteHost) return;
  if (!player.queue.length) {
    ui.showToast('当前手机播放队列为空');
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
    ui.showToast(`已精准接力至「${connect.activeRemoteHost.deviceName}」`);
    connect.startRemoteStatusPolling();
  } else {
    if (wasPlaying) void player.togglePlay(true);
    ui.showToast('接力发送失败，请检查同 Wi-Fi 连接');
  }
}

async function handlePullBackToPhone() {
  echoSystem.haptic('medium');
  const res = await connect.pullHandoffFromRemoteHost();
  if (!res.ok || !res.queue.length) {
    ui.showToast('电脑当前暂无可拉回的播放队列');
    return;
  }
  await player.applyHandoffState(res);
  ui.showToast('已精准拉回手机继续播放');
}

async function handleSyncLanStats() {
  if (lanStatsSyncing.value) return;
  lanStatsSyncing.value = true;
  try {
    const res = await executeLanStatsSync();
    ui.showToast(res.message);
  } finally {
    lanStatsSyncing.value = false;
  }
}

function onPcVolumeInput(e: Event) {
  const val = Number((e.target as HTMLInputElement)?.value || 80);
  void connect.sendRemoteControl('volume', Math.max(0, Math.min(1, val / 100)));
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

async function syncWebDavNow() {
  await connect.updateWebDavConfig({ ...connect.webdavConfig });
  const res = await executeFullWebDavSync();
  ui.showToast(res.message);
}
</script>

<template>
  <div class="h-full flex flex-col relative bg-[var(--bg-canvas)] text-[var(--text-primary)] overflow-hidden" data-mobile-connect-view>
    <!-- Proper Safe-Top Header (Zero Notch Overlap!) -->
    <header class="sticky-bar sticky-glass shrink-0">
      <div class="h-11 px-3 flex items-center justify-between gap-2">
        <button
          type="button"
          class="w-9 h-9 rounded-full border-0 bg-transparent flex items-center justify-center text-[var(--text-primary)] am-tap shrink-0"
          aria-label="返回"
          @click="router.back()"
        >
          <Icon :icon="iconChevronLeft" class="w-5.5 h-5.5" />
        </button>
        <span class="text-[16px] font-bold truncate">迷音接力 · PC 联动</span>
        <button
          type="button"
          class="w-9 h-9 rounded-full border-0 bg-transparent flex items-center justify-center text-[var(--text-secondary)] am-tap shrink-0"
          aria-label="扫描局域网设备"
          @click="refreshLanScan"
        >
          <Icon :icon="iconRefresh" class="w-4.5 h-4.5" :class="{ 'animate-spin': scanning }" />
        </button>
      </div>
    </header>

    <div
      class="flex-1 min-h-0 am-scroll px-4 space-y-4"
      style="padding-top: calc(var(--safe-top, 0px) + 56px); padding-bottom: calc(128px + var(--safe-bottom, 0px));"
    >
      <!-- Hero Continuity Card: Connected PC Deck OR Prominent QR Scan Call-to-Action -->
      <section
        v-if="connect.activeRemoteHost"
        class="rounded-[22px] p-4 space-y-3.5 border"
        style="background: var(--ml-hero-blue-bg); border-color: var(--ml-hero-border);"
        data-mobile-connect-connected-card
      >
        <div class="flex items-center justify-between gap-2">
          <div class="flex items-center gap-2.5 min-w-0">
            <div class="w-10 h-10 rounded-[13px] bg-[var(--accent)] text-[var(--accent-fg)] flex items-center justify-center shrink-0">
              <Icon :icon="iconDeviceDesktop" class="w-5 h-5" />
            </div>
            <div class="min-w-0">
              <div class="text-[15px] font-bold truncate" style="color: var(--ml-hero-title);">
                {{ connect.activeRemoteHost.deviceName }}
              </div>
              <div class="text-[11.5px] truncate" style="color: var(--ml-hero-sub);">
                {{ connect.activeRemoteHost.autoMatched ? '同账号免密已连' : '已安全配对' }} · {{ connect.activeRemoteHost.hostIp }}
              </div>
            </div>
          </div>
          <span class="px-2.5 py-0.5 rounded-full text-[11px] font-bold pt-tone-success shrink-0">
            已连接
          </span>
        </div>

        <!-- 1-Tap Handoff Action Pair -->
        <div class="grid grid-cols-2 gap-2">
          <button
            type="button"
            class="h-10 rounded-[12px] border-0 text-[13px] font-semibold flex items-center justify-center gap-1.5 am-tap"
            style="background: var(--ml-hero-btn-primary-bg); color: var(--ml-hero-btn-primary-fg);"
            @click="handleHandoffToPc"
          >
            <Icon :icon="iconArrowUpRight" class="w-4 h-4 shrink-0" />
            <span class="truncate">接力到电脑</span>
          </button>
          <button
            type="button"
            class="h-10 rounded-[12px] text-[13px] font-semibold flex items-center justify-center gap-1.5 am-tap"
            style="background: var(--ml-hero-btn-sec-bg); color: var(--ml-hero-btn-sec-fg); border: 1px solid var(--ml-hero-btn-sec-border);"
            @click="handlePullBackToPhone"
          >
            <Icon :icon="iconArrowDownLeft" class="w-4 h-4 shrink-0" />
            <span class="truncate">拉回手机听</span>
          </button>
        </div>

        <!-- Wireless Remote Control -->
        <div
          v-if="remotePb"
          class="p-3.5 rounded-[16px] space-y-3"
          style="background: var(--ml-hero-tile-bg); border: 1px solid var(--ml-hero-tile-border);"
        >
          <div class="flex items-center gap-3 min-w-0">
            <img
              v-if="remotePb.coverUrl"
              :src="remotePb.coverUrl"
              alt=""
              referrerpolicy="no-referrer"
              class="w-11 h-11 rounded-[10px] object-cover shrink-0 bg-[var(--bg-subtle)]"
            />
            <div class="min-w-0 flex-1">
              <div class="text-[14px] font-bold truncate" style="color: var(--ml-hero-title);">
                {{ remotePb.title || '电脑等待播放' }}
              </div>
              <div class="text-[12px] truncate" style="color: var(--ml-hero-sub);">
                {{ remotePb.artist || '迷音 PC' }}
              </div>
              <div v-if="remotePb.lyricLine" class="text-[11px] am-accent-text truncate mt-0.5">
                {{ remotePb.lyricLine }}
              </div>
            </div>
          </div>

          <div class="flex items-center justify-around pt-0.5">
            <button
              type="button"
              class="w-10 h-10 rounded-full border-0 bg-[var(--bg-subtle)] text-[var(--text-primary)] flex items-center justify-center am-tap"
              aria-label="上一曲"
              @click="connect.sendRemoteControl('previous')"
            >
              <Icon :icon="iconPlayerTrackPrevFilled" class="w-4.5 h-4.5" />
            </button>
            <button
              type="button"
              class="w-12 h-12 rounded-full border-0 bg-[var(--accent)] text-[var(--accent-fg)] flex items-center justify-center shadow am-tap"
              aria-label="播放暂停"
              @click="connect.sendRemoteControl('toggle')"
            >
              <Icon :icon="remotePb.isPlaying ? iconPlayerPauseFilled : iconPlayerPlayFilled" class="w-5.5 h-5.5" />
            </button>
            <button
              type="button"
              class="w-10 h-10 rounded-full border-0 bg-[var(--bg-subtle)] text-[var(--text-primary)] flex items-center justify-center am-tap"
              aria-label="下一曲"
              @click="connect.sendRemoteControl('next')"
            >
              <Icon :icon="iconPlayerTrackNextFilled" class="w-4.5 h-4.5" />
            </button>
            <button
              type="button"
              class="w-10 h-10 rounded-full border-0 bg-[var(--bg-subtle)] flex items-center justify-center am-tap"
              aria-label="收藏"
              @click="connect.sendRemoteControl('favorite')"
            >
              <Icon
                :icon="remotePb.isFavorite ? iconHeartFilled : iconHeart"
                class="w-4.5 h-4.5"
                :class="remotePb.isFavorite ? 'text-[#ff2d55]' : 'text-[var(--text-secondary)]'"
              />
            </button>
          </div>

          <div class="flex items-center gap-2 pt-0.5">
            <Icon :icon="iconVolume" class="w-4 h-4 text-[var(--text-secondary)] shrink-0" />
            <input
              type="range"
              min="0"
              max="100"
              :value="pcVolumePct"
              class="flex-1 min-w-0 accent-[var(--accent)]"
              aria-label="电脑音量"
              @input="onPcVolumeInput"
            />
            <span class="w-9 text-right text-[11px] font-semibold text-[var(--text-tertiary)] tabular-nums shrink-0">
              {{ pcVolumePct }}%
            </span>
          </div>
        </div>

        <!-- Secondary Utility Row: 1-Tap LAN Replay Sync & Scan Another PC -->
        <div class="grid grid-cols-2 gap-2">
          <button
            type="button"
            class="h-9 rounded-[11px] text-[12px] font-semibold flex items-center justify-center gap-1.5 am-tap"
            style="background: var(--ml-hero-tile-bg); color: var(--ml-hero-title); border: 1px solid var(--ml-hero-tile-border);"
            :disabled="lanStatsSyncing"
            @click="handleSyncLanStats"
          >
            <Icon :icon="iconChartBar" class="w-3.5 h-3.5 shrink-0" />
            <span class="truncate">{{ lanStatsSyncing ? '同步中…' : '同步听歌档案' }}</span>
          </button>
          <button
            type="button"
            class="h-9 rounded-[11px] text-[12px] font-semibold flex items-center justify-center gap-1.5 am-tap"
            style="background: var(--ml-hero-tile-bg); color: var(--ml-hero-title); border: 1px solid var(--ml-hero-tile-border);"
            :disabled="qrScanning"
            data-mobile-connect-scan-qr-btn
            @click="handleScanQrConnect"
          >
            <Icon :icon="iconQrcode" class="w-3.5 h-3.5 shrink-0" />
            <span class="truncate">扫码切换电脑</span>
          </button>
        </div>
      </section>

      <!-- Not Connected Hero: Prominent Native QR Scanner CTA -->
      <section
        v-else
        class="rounded-[22px] p-5 space-y-4 border"
        style="background: var(--ml-hero-blue-bg); border-color: var(--ml-hero-border);"
        data-mobile-connect-hero-scan
      >
        <div class="flex items-start gap-3">
          <div class="w-11 h-11 rounded-[14px] bg-[var(--accent)] text-[var(--accent-fg)] flex items-center justify-center shrink-0 shadow-xs">
            <Icon :icon="iconWifi" class="w-5.5 h-5.5" />
          </div>
          <div class="min-w-0 flex-1">
            <div class="text-[16px] font-bold leading-snug" style="color: var(--ml-hero-title);">
              扫一扫即刻连接电脑
            </div>
            <p class="m-0 mt-1 text-[12px] leading-relaxed" style="color: var(--ml-hero-sub);">
              打开电脑端「迷音接力」二维码对准一扫即可配对，无需手填 IP；同 Wi-Fi 登录同账号亦会自动免密互认。
            </p>
          </div>
        </div>

        <button
          type="button"
          class="w-full h-11 rounded-[14px] border-0 bg-[var(--accent)] text-[var(--accent-fg)] text-[14px] font-bold flex items-center justify-center gap-2 shadow-sm am-tap"
          :disabled="qrScanning"
          data-mobile-connect-scan-qr-btn
          @click="handleScanQrConnect"
        >
          <Icon :icon="iconQrcode" class="w-5 h-5 shrink-0" />
          <span>{{ qrScanning ? '正在打开相机…' : '扫一扫连接电脑' }}</span>
        </button>
      </section>

      <!-- Auto-Discovered LAN PCs + Collapsible Manual Fallback -->
      <section class="rounded-[18px] p-4 bg-[var(--bg-card)] border border-[var(--hairline)] space-y-3">
        <div class="flex items-center justify-between gap-2">
          <span class="text-[13.5px] font-bold">局域网自动发现的迷音电脑</span>
          <span class="text-[11px] text-[var(--text-tertiary)] tabular-nums">
            {{ connect.discoveredHosts.length }} 台在线
          </span>
        </div>

        <div v-if="connect.discoveredHosts.length" class="space-y-2">
          <button
            v-for="peer in connect.discoveredHosts"
            :key="peer.deviceId"
            type="button"
            class="w-full px-3 py-2.5 rounded-[12px] border border-[var(--hairline)] bg-[var(--bg-subtle)] flex items-center justify-between gap-2 text-left am-tap"
            @click="manualIp = peer.hostIp; connect.trySilentAutoConnectPeer(peer, accounts.activeAccount?.userid).then((h) => h && (connect.activeRemoteHost = h))"
          >
            <div class="flex items-center gap-2.5 min-w-0">
              <Icon :icon="iconDeviceDesktop" class="w-4.5 h-4.5 am-accent-text shrink-0" />
              <div class="min-w-0">
                <div class="text-[13.5px] font-semibold truncate">{{ peer.deviceName }}</div>
                <div class="text-[11px] font-mono text-[var(--text-secondary)] truncate">{{ peer.hostIp }}:{{ peer.port }}</div>
              </div>
            </div>
            <span class="text-[12px] font-semibold am-accent-text shrink-0">连接</span>
          </button>
        </div>
        <p v-else class="m-0 text-[12px] text-[var(--text-secondary)] leading-relaxed">
          在同一 Wi-Fi 下启用电脑端「迷音接力」插件后将自动出现在此列表。
        </p>

        <!-- Collapsible Manual IP / PIN Fallback (Strict min-w-0 w-full for zero overflow!) -->
        <div class="pt-2 border-t border-[var(--hairline)]">
          <button
            type="button"
            class="w-full py-1 border-0 bg-transparent flex items-center justify-between text-[12.5px] font-semibold text-[var(--text-secondary)]"
            @click="showManualEntry = !showManualEntry"
          >
            <span>跨网段？手动输入 IP 与 6 位配对码</span>
            <Icon
              :icon="iconChevronDown"
              class="w-4 h-4 transition-transform shrink-0"
              :class="showManualEntry ? 'rotate-180' : ''"
            />
          </button>

          <div v-if="showManualEntry" class="pt-3 space-y-2.5">
            <div class="grid grid-cols-5 gap-2">
              <input
                v-model="manualIp"
                type="text"
                placeholder="电脑 IP (192.168.x.x)"
                class="col-span-3 min-w-0 w-full h-10 px-3 rounded-[10px] bg-[var(--bg-subtle)] border border-[var(--hairline)] text-[13px] text-[var(--text-primary)] outline-none"
              />
              <input
                v-model="manualPin"
                type="text"
                maxlength="6"
                inputmode="numeric"
                placeholder="6位码"
                class="col-span-2 min-w-0 w-full h-10 px-2.5 rounded-[10px] bg-[var(--bg-subtle)] border border-[var(--hairline)] text-[13px] text-center font-mono text-[var(--text-primary)] outline-none"
              />
            </div>
            <button
              type="button"
              class="w-full h-10 rounded-[11px] border-0 bg-[var(--accent)] text-[var(--accent-fg)] text-[13px] font-semibold am-tap"
              :disabled="pairing"
              @click="handleManualPair"
            >
              {{ pairing ? '配对中…' : '配对并连接电脑' }}
            </button>
          </div>
        </div>
      </section>

      <!-- Sync Capabilities Checklist -->
      <section class="rounded-[18px] p-4 bg-[var(--bg-card)] border border-[var(--hairline)] space-y-2.5">
        <div class="text-[13.5px] font-bold">双端同步范围</div>
        <div class="grid grid-cols-1 gap-2">
          <div
            v-for="item in syncMatrixItems"
            :key="item.title"
            class="flex items-start gap-2.5 px-3 py-2 rounded-[12px] bg-[var(--bg-subtle)]"
          >
            <span class="w-5 h-5 rounded-full bg-[var(--accent)] text-[var(--accent-fg)] flex items-center justify-center shrink-0 mt-0.5">
              <Icon :icon="iconCheck" class="w-3 h-3" />
            </span>
            <div class="min-w-0 flex-1">
              <div class="text-[12.5px] font-semibold text-[var(--text-primary)]">{{ item.title }}</div>
              <div class="text-[11px] text-[var(--text-secondary)] mt-0.5 leading-snug">{{ item.desc }}</div>
            </div>
          </div>
        </div>
      </section>

      <!-- Cross-Network WebDAV Bidirectional Sync (Clean 2x2 Presets, Strict min-w-0) -->
      <section class="rounded-[18px] p-4 bg-[var(--bg-card)] border border-[var(--hairline)] space-y-3">
        <div class="flex items-center justify-between gap-2">
          <div class="flex items-center gap-2 min-w-0">
            <Icon :icon="iconCloud" class="w-4.5 h-4.5 am-accent-text shrink-0" />
            <span class="text-[13.5px] font-bold truncate">跨网 WebDAV 双向同步</span>
          </div>
          <input
            :checked="connect.webdavConfig.enabled"
            type="checkbox"
            class="ios-switch shrink-0"
            @change="connect.updateWebDavConfig({ enabled: !connect.webdavConfig.enabled })"
          />
        </div>

        <div class="grid grid-cols-2 gap-2">
          <button
            v-for="p in WEBDAV_PRESETS"
            :key="p.id"
            type="button"
            class="h-9 px-2.5 rounded-[10px] border text-[12px] font-semibold truncate am-tap"
            :class="
              connect.webdavConfig.preset === p.id
                ? 'border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-fg)]'
                : 'border-[var(--hairline)] bg-[var(--bg-subtle)] text-[var(--text-primary)]'
            "
            @click="selectWebDavPreset(p.id)"
          >
            {{ p.label }}
          </button>
        </div>

        <p class="m-0 text-[11.5px] text-[var(--text-secondary)] leading-relaxed">
          {{ activePresetMeta.hint }}
        </p>

        <input
          v-model="connect.webdavConfig.endpointUrl"
          type="text"
          :placeholder="activePresetMeta.placeholderUrl"
          class="w-full min-w-0 h-10 px-3 rounded-[10px] bg-[var(--bg-subtle)] border border-[var(--hairline)] text-[12.5px] text-[var(--text-primary)] outline-none"
        />

        <div class="grid grid-cols-2 gap-2">
          <input
            v-model="connect.webdavConfig.username"
            type="text"
            placeholder="账号"
            class="min-w-0 w-full h-10 px-3 rounded-[10px] bg-[var(--bg-subtle)] border border-[var(--hairline)] text-[12.5px] text-[var(--text-primary)] outline-none"
          />
          <input
            v-model="connect.webdavConfig.password"
            type="password"
            placeholder="应用密码"
            class="min-w-0 w-full h-10 px-3 rounded-[10px] bg-[var(--bg-subtle)] border border-[var(--hairline)] text-[12.5px] text-[var(--text-primary)] outline-none"
          />
        </div>

        <div
          v-if="connect.webdavConfig.lastSyncSummary"
          class="px-3 py-2 rounded-[10px] bg-[var(--bg-subtle)] text-[11.5px] text-[var(--text-secondary)]"
        >
          {{ connect.webdavConfig.lastSyncSummary }}
        </div>

        <div class="grid grid-cols-3 gap-2">
          <button
            type="button"
            class="h-10 rounded-[11px] border border-[var(--hairline)] bg-[var(--bg-subtle)] text-[var(--text-primary)] text-[12.5px] font-semibold am-tap"
            :disabled="davTesting"
            @click="handleTestWebDav"
          >
            {{ davTesting ? '测试中…' : '测试连接' }}
          </button>
          <button
            type="button"
            class="col-span-2 h-10 rounded-[11px] border-0 bg-[var(--accent)] text-[var(--accent-fg)] text-[13px] font-semibold am-tap"
            :disabled="connect.webdavSyncing"
            @click="syncWebDavNow"
          >
            {{ connect.webdavSyncing ? '双向合并中…' : '立即双向同步全部档案' }}
          </button>
        </div>
      </section>
    </div>
  </div>
</template>
