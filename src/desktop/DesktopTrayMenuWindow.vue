<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue';
import { Icon } from '@iconify/vue';
import iconAppWindow from '@iconify/icons-tabler/app-window';
import iconBadgeCc from '@iconify/icons-tabler/badge-cc';
import iconHeart from '@iconify/icons-tabler/heart';
import iconHeartFilled from '@iconify/icons-tabler/heart-filled';
import iconLock from '@iconify/icons-tabler/lock';
import iconLockOpen from '@iconify/icons-tabler/lock-open';
import iconMusic from '@iconify/icons-tabler/music';
import iconPictureInPicture from '@iconify/icons-tabler/picture-in-picture';
import iconPlayerPauseFilled from '@iconify/icons-tabler/player-pause-filled';
import iconPlayerPlayFilled from '@iconify/icons-tabler/player-play-filled';
import iconPlayerSkipBackFilled from '@iconify/icons-tabler/player-skip-back-filled';
import iconPlayerSkipForwardFilled from '@iconify/icons-tabler/player-skip-forward-filled';
import iconPower from '@iconify/icons-tabler/power';
import iconSettings from '@iconify/icons-tabler/settings';
import iconVolume from '@iconify/icons-tabler/volume';
import iconVolume2 from '@iconify/icons-tabler/volume-2';
import iconVolumeOff from '@iconify/icons-tabler/volume-off';
import { isDesktopRuntime, prewarmTauriBindings } from '@/platform/runtime';
import { tauriSystemBridge, type TrayMenuSyncPayload } from '@/platform/tauriBridges';

const state = ref<TrayMenuSyncPayload>({
  title: '',
  artist: '',
  coverUrl: '',
  isPlaying: false,
  isFavorite: false,
  progress: 0,
  volume: 0.85,
  muted: false,
  miniMode: false,
  lyricsVisible: false,
  lyricsLocked: false,
  dark: true,
  accentColor: '#fa2d48',
});

const coverFailed = ref(false);
const volumeSliderRef = ref<HTMLElement | null>(null);
const volumeDragging = ref(false);
let unlistenState: (() => void) | null = null;
let broadcastChannel: BroadcastChannel | null = null;

const volumeIcon = computed(() => {
  if (state.value.muted || state.value.volume <= 0.005) return iconVolumeOff;
  if (state.value.volume < 0.5) return iconVolume2;
  return iconVolume;
});

const displayVolumePct = computed(() =>
  Math.round((state.value.muted ? 0 : Math.max(0, Math.min(1, state.value.volume))) * 100),
);

function applyPayload(next: Partial<TrayMenuSyncPayload>) {
  if (next.coverUrl !== undefined && next.coverUrl !== state.value.coverUrl) {
    coverFailed.value = false;
  }
  state.value = { ...state.value, ...next };
  if (typeof document !== 'undefined') {
    document.documentElement.classList.toggle('dark', Boolean(state.value.dark));
    syncDocumentBg(Boolean(state.value.dark));
    if (state.value.accentColor) {
      document.documentElement.style.setProperty('--accent', state.value.accentColor);
    }
  }
}

function sendAction(action: string, value?: number) {
  if (action === 'toggle_play') {
    state.value.isPlaying = !state.value.isPlaying;
  } else if (action === 'toggle_favorite' && state.value.title) {
    state.value.isFavorite = !state.value.isFavorite;
  } else if (action === 'toggle_mute') {
    state.value.muted = !state.value.muted;
  }
  if (isDesktopRuntime()) {
    void tauriSystemBridge.trayAction(action, value);
  }
  try {
    broadcastChannel?.postMessage({ type: 'action', action, value });
  } catch {
    // ignore
  }
}

function updateVolumeFromPointer(clientX: number) {
  const el = volumeSliderRef.value;
  if (!el) return;
  const rect = el.getBoundingClientRect();
  if (rect.width <= 0) return;
  const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
  state.value.volume = ratio;
  state.value.muted = ratio <= 0.005;
  sendAction('volume', ratio);
}

function onVolumeDown(e: PointerEvent) {
  e.preventDefault();
  volumeDragging.value = true;
  try {
    volumeSliderRef.value?.setPointerCapture(e.pointerId);
  } catch {
    // non-fatal
  }
  updateVolumeFromPointer(e.clientX);
}

function onVolumeMove(e: PointerEvent) {
  if (!volumeDragging.value) return;
  updateVolumeFromPointer(e.clientX);
}

function onVolumeUp(e: PointerEvent) {
  if (!volumeDragging.value) return;
  volumeDragging.value = false;
  try {
    if (volumeSliderRef.value?.hasPointerCapture?.(e.pointerId)) {
      volumeSliderRef.value.releasePointerCapture(e.pointerId);
    }
  } catch {
    // ignore
  }
}

function onVolumeWheel(e: WheelEvent) {
  const step = e.deltaY < 0 ? 0.05 : -0.05;
  const next = Math.max(0, Math.min(1, (state.value.muted ? 0 : state.value.volume) + step));
  state.value.volume = next;
  state.value.muted = next <= 0.005;
  sendAction('volume', next);
}

function onKeyDown(e: KeyboardEvent) {
  if (e.key === 'Escape') {
    void tauriSystemBridge.hideTrayMenu();
  }
}

function syncDocumentBg(dark: boolean) {
  if (typeof document === 'undefined') return;
  const bg = dark ? '#181b24' : '#f8f9fc';
  document.documentElement.style.background = bg;
  document.body.style.background = bg;
  const appEl = document.getElementById('app');
  if (appEl) appEl.style.background = bg;
}

onMounted(async () => {
  if (typeof document !== 'undefined') {
    document.documentElement.classList.remove('is-transparent-window');
    document.body.style.overflow = 'hidden';
    document.body.classList.add('is-desktop-mode', 'is-tray-menu-window');
    syncDocumentBg(Boolean(state.value.dark));
  }
  window.addEventListener('keydown', onKeyDown);

  if (typeof BroadcastChannel !== 'undefined') {
    broadcastChannel = new BroadcastChannel('melune-tray-menu');
    broadcastChannel.onmessage = (ev) => {
      if (ev.data?.type === 'state' && ev.data?.payload) {
        applyPayload(ev.data.payload);
      }
    };
  }

  await prewarmTauriBindings();
  if (isDesktopRuntime()) {
    const initial = await tauriSystemBridge.getTrayState().catch(() => null);
    if (initial) applyPayload(initial);
    unlistenState = await tauriSystemBridge
      .onTrayState((payload) => applyPayload(payload))
      .catch(() => null);
  }
});

onUnmounted(() => {
  window.removeEventListener('keydown', onKeyDown);
  if (unlistenState) {
    unlistenState();
    unlistenState = null;
  }
  broadcastChannel?.close();
});
</script>

<template>
  <div class="tray-shell-outer" :class="{ 'is-dark': state.dark }" data-desktop-tray-menu>
    <div class="tray-glass-card">
      <!-- Top Apple Liquid Glass Now-Playing Console Card -->
      <div class="tray-now-card">
        <div class="tray-now-head">
          <div class="tray-cover">
            <img
              v-if="state.coverUrl && !coverFailed"
              :src="state.coverUrl"
              alt=""
              referrerpolicy="no-referrer"
              class="w-full h-full object-cover"
              @error="coverFailed = true"
            />
            <div v-else class="tray-cover-fallback">
              <Icon :icon="iconMusic" class="w-5 h-5" />
            </div>
          </div>

          <div class="min-w-0 flex-1">
            <div class="tray-song-title">
              {{ state.title || '迷音 · Miyin' }}
            </div>
            <div class="tray-song-artist">
              {{ state.artist || '準備好沉浸於純淨無損之聲' }}
            </div>
          </div>

          <button
            v-if="state.title"
            type="button"
            class="tray-heart-btn"
            :class="{ 'is-fav': state.isFavorite }"
            title="喜歡 / 取消喜歡"
            @click="sendAction('toggle_favorite')"
          >
            <Icon :icon="state.isFavorite ? iconHeartFilled : iconHeart" class="w-4 h-4" />
          </button>
        </div>

        <!-- Subtle progress hairline -->
        <div class="tray-progress-track">
          <div
            class="tray-progress-fill"
            :style="{ width: `${Math.round(Math.max(0, Math.min(1, state.progress || 0)) * 100)}%` }"
          />
        </div>

        <!-- Transport controls (stays open so user can skip multiple tracks freely!) -->
        <div class="tray-transport">
          <button
            type="button"
            class="tray-ctl-btn"
            title="上一曲"
            @click="sendAction('previous')"
          >
            <Icon :icon="iconPlayerSkipBackFilled" class="w-4 h-4" />
          </button>
          <button
            type="button"
            class="tray-play-btn"
            :title="state.isPlaying ? '暫停' : '播放'"
            @click="sendAction('toggle_play')"
          >
            <Icon
              :icon="state.isPlaying ? iconPlayerPauseFilled : iconPlayerPlayFilled"
              class="w-4 h-4"
              :class="state.isPlaying ? '' : 'translate-x-[0.5px]'"
            />
          </button>
          <button
            type="button"
            class="tray-ctl-btn"
            title="下一曲"
            @click="sendAction('next')"
          >
            <Icon :icon="iconPlayerSkipForwardFilled" class="w-4 h-4" />
          </button>
        </div>
      </div>

      <!-- Interactive Mini Volume Strip (stays open on drag/wheel!) -->
      <div class="tray-vol-row" @wheel.prevent="onVolumeWheel">
        <button
          type="button"
          class="tray-vol-mute"
          :title="state.muted ? '取消靜音' : '靜音'"
          @click="sendAction('toggle_mute')"
        >
          <Icon :icon="volumeIcon" class="w-4 h-4" />
        </button>

        <div
          ref="volumeSliderRef"
          class="tray-vol-slider"
          role="slider"
          aria-label="音量"
          :aria-valuenow="displayVolumePct"
          aria-valuemin="0"
          aria-valuemax="100"
          @pointerdown="onVolumeDown"
          @pointermove="onVolumeMove"
          @pointerup="onVolumeUp"
          @pointercancel="onVolumeUp"
        >
          <div class="tray-vol-track">
            <div class="tray-vol-fill" :style="{ width: `${displayVolumePct}%` }" />
          </div>
          <div class="tray-vol-thumb" :style="{ left: `${displayVolumePct}%` }" />
        </div>

        <span class="tray-vol-pct">{{ displayVolumePct }}%</span>
      </div>

      <div class="tray-divider" />

      <!-- Grouped Apple HIG Menu Rows -->
      <div class="tray-menu-group">
        <button type="button" class="tray-menu-row" @click="sendAction('show_main')">
          <span class="tray-row-icon">
            <Icon :icon="iconAppWindow" class="w-4 h-4" />
          </span>
          <span class="tray-row-label">顯示迷音主視窗</span>
        </button>

        <button type="button" class="tray-menu-row" @click="sendAction('toggle_mini')">
          <span class="tray-row-icon">
            <Icon :icon="iconPictureInPicture" class="w-4 h-4" />
          </span>
          <span class="tray-row-label">切換迷你懸浮小窗</span>
          <span v-if="state.miniMode" class="tray-status-pill is-on">已開啟</span>
        </button>
      </div>

      <div class="tray-divider" />

      <div class="tray-menu-group">
        <button type="button" class="tray-menu-row" @click="sendAction('toggle_lyrics')">
          <span class="tray-row-icon">
            <Icon :icon="iconBadgeCc" class="w-4 h-4" />
          </span>
          <span class="tray-row-label">桌面懸浮歌詞</span>
          <span class="tray-status-pill" :class="{ 'is-on': state.lyricsVisible }">
            {{ state.lyricsVisible ? '已顯示' : '已隱藏' }}
          </span>
        </button>

        <button type="button" class="tray-menu-row" @click="sendAction('toggle_lyrics_lock')">
          <span class="tray-row-icon">
            <Icon :icon="state.lyricsLocked ? iconLockOpen : iconLock" class="w-4 h-4" />
          </span>
          <span class="tray-row-label">
            {{ state.lyricsLocked ? '解鎖桌面歌詞（可拖動）' : '鎖定桌面歌詞（防誤觸）' }}
          </span>
        </button>

        <button type="button" class="tray-menu-row" @click="sendAction('open_settings')">
          <span class="tray-row-icon">
            <Icon :icon="iconSettings" class="w-4 h-4" />
          </span>
          <span class="tray-row-label">偏好設定</span>
        </button>
      </div>

      <div class="tray-divider" />

      <!-- Destructive Quit Row -->
      <div class="tray-menu-group">
        <button type="button" class="tray-menu-row is-danger" @click="sendAction('quit')">
          <span class="tray-row-icon">
            <Icon :icon="iconPower" class="w-4 h-4" />
          </span>
          <span class="tray-row-label">退出迷音 · Miyin</span>
        </button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.tray-shell-outer {
  width: 100vw;
  height: 100vh;
  padding: 0;
  box-sizing: border-box;
  background: #f8f9fc;
  user-select: none;
  -webkit-user-select: none;
  display: flex;
  align-items: stretch;
  justify-content: stretch;
  font-family: 'Segoe UI Variable Text', 'Microsoft YaHei UI', -apple-system, BlinkMacSystemFont, sans-serif;
}

.tray-shell-outer.is-dark {
  background: #181b24;
}

.tray-glass-card {
  flex: 1;
  display: flex;
  flex-direction: column;
  padding: 8px;
  border-radius: 0;
  background: #f8f9fc;
  border: 0;
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.85);
  color: #14171f;
  overflow: hidden;
  animation: tray-pop-in 140ms cubic-bezier(0.22, 1, 0.36, 1);
}

.tray-shell-outer.is-dark .tray-glass-card {
  background: #181b24;
  border: 0;
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.08);
  color: #f4f6fb;
}

@keyframes tray-pop-in {
  from {
    opacity: 0;
    transform: translate3d(0, 4px, 0);
  }
  to {
    opacity: 1;
    transform: translate3d(0, 0, 0);
  }
}

.tray-now-card {
  padding: 6px 6px 8px;
  border-radius: 0;
  background: transparent;
  border: 0;
  border-bottom: 0.5px solid rgba(15, 23, 42, 0.09);
}

.tray-shell-outer.is-dark .tray-now-card {
  background: transparent;
  border-color: rgba(255, 255, 255, 0.09);
}

.tray-now-head {
  display: flex;
  align-items: center;
  gap: 9px;
}

.tray-cover {
  width: 40px;
  height: 40px;
  border-radius: 9px;
  overflow: hidden;
  flex-shrink: 0;
  background: rgba(15, 23, 42, 0.08);
  box-shadow: 0 3px 10px rgba(0, 0, 0, 0.16);
}

.tray-cover-fallback {
  width: 100%;
  height: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
  background: linear-gradient(135deg, var(--accent, #fa2d48), #ff7a59);
  color: #fff;
}

.tray-song-title {
  font-size: 12.5px;
  font-weight: 700;
  line-height: 1.25;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.tray-song-artist {
  margin-top: 2px;
  font-size: 11px;
  opacity: 0.65;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.tray-heart-btn {
  width: 28px;
  height: 28px;
  border-radius: 999px;
  border: 0;
  background: transparent;
  color: inherit;
  opacity: 0.62;
  display: flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  flex-shrink: 0;
  transition: background-color 120ms ease, opacity 120ms ease, transform 120ms ease;
}

.tray-heart-btn:hover {
  opacity: 1;
  background: rgba(128, 128, 128, 0.14);
}

.tray-heart-btn.is-fav {
  opacity: 1;
  color: #ff2d55;
}

.tray-progress-track {
  margin-top: 8px;
  height: 2.5px;
  border-radius: 999px;
  background: rgba(128, 128, 128, 0.22);
  overflow: hidden;
}

.tray-progress-fill {
  height: 100%;
  border-radius: 999px;
  background: var(--accent, #fa2d48);
  transition: width 220ms linear;
}

.tray-transport {
  margin-top: 7px;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 14px;
}

.tray-ctl-btn {
  width: 30px;
  height: 30px;
  border-radius: 999px;
  border: 0;
  background: transparent;
  color: inherit;
  opacity: 0.84;
  display: flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  transition: background-color 120ms ease, transform 120ms ease;
}

.tray-ctl-btn:hover {
  opacity: 1;
  background: rgba(128, 128, 128, 0.16);
}

.tray-ctl-btn:active,
.tray-play-btn:active {
  transform: scale(0.92);
}

.tray-play-btn {
  width: 34px;
  height: 34px;
  border-radius: 999px;
  border: 0;
  background: #14171f;
  color: #ffffff;
  display: flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  box-shadow: 0 4px 12px rgba(15, 23, 42, 0.22);
  transition: filter 120ms ease, transform 120ms ease, background-color 120ms ease;
}

.tray-shell-outer.is-dark .tray-play-btn {
  background: #f5f7fb;
  color: #11131a;
  box-shadow: 0 4px 14px rgba(0, 0, 0, 0.38);
}

.tray-play-btn:hover {
  filter: brightness(1.06);
}

.tray-vol-row {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 7px 6px 3px;
}

.tray-vol-mute {
  width: 24px;
  height: 24px;
  border-radius: 999px;
  border: 0;
  background: transparent;
  color: inherit;
  opacity: 0.72;
  display: flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  flex-shrink: 0;
}

.tray-vol-mute:hover {
  opacity: 1;
  background: rgba(128, 128, 128, 0.14);
}

.tray-vol-slider {
  flex: 1;
  height: 18px;
  position: relative;
  display: flex;
  align-items: center;
  cursor: pointer;
  touch-action: none;
}

.tray-vol-track {
  width: 100%;
  height: 4px;
  border-radius: 999px;
  background: rgba(128, 128, 128, 0.24);
  overflow: hidden;
}

.tray-vol-fill {
  height: 100%;
  border-radius: 999px;
  background: var(--accent, #fa2d48);
}

.tray-vol-thumb {
  position: absolute;
  top: 50%;
  width: 11px;
  height: 11px;
  border-radius: 999px;
  transform: translate(-50%, -50%);
  background: #ffffff;
  border: 1px solid rgba(0, 0, 0, 0.16);
  box-shadow: 0 1px 5px rgba(0, 0, 0, 0.28);
  pointer-events: none;
}

.tray-vol-pct {
  width: 32px;
  text-align: right;
  font-size: 10.5px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  opacity: 0.62;
  flex-shrink: 0;
}

.tray-divider {
  height: 0.5px;
  margin: 5px 4px;
  background: rgba(15, 23, 42, 0.09);
}

.tray-shell-outer.is-dark .tray-divider {
  background: rgba(255, 255, 255, 0.10);
}

.tray-menu-group {
  display: flex;
  flex-direction: column;
  gap: 1px;
}

.tray-menu-row {
  width: 100%;
  height: 31px;
  padding: 0 8px;
  border-radius: 9px;
  border: 0;
  background: transparent;
  color: inherit;
  display: flex;
  align-items: center;
  gap: 9px;
  text-align: left;
  font-size: 12.5px;
  font-weight: 500;
  cursor: pointer;
  transition: background-color 110ms ease, color 110ms ease;
}

.tray-menu-row:hover {
  background: rgba(15, 23, 42, 0.065);
}

.tray-shell-outer.is-dark .tray-menu-row:hover {
  background: rgba(255, 255, 255, 0.09);
}

.tray-row-icon {
  width: 18px;
  height: 18px;
  display: flex;
  align-items: center;
  justify-content: center;
  opacity: 0.78;
  flex-shrink: 0;
}

.tray-row-label {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.tray-status-pill {
  padding: 1.5px 6.5px;
  border-radius: 999px;
  font-size: 10px;
  font-weight: 600;
  background: rgba(128, 128, 128, 0.16);
  opacity: 0.75;
  flex-shrink: 0;
}

.tray-status-pill.is-on {
  opacity: 1;
  background: rgba(52, 199, 89, 0.18);
  color: #248a3d;
}

.tray-shell-outer.is-dark .tray-status-pill.is-on {
  background: rgba(48, 209, 88, 0.22);
  color: #30d158;
}

.tray-menu-row.is-danger {
  color: #e53935;
}

.tray-shell-outer.is-dark .tray-menu-row.is-danger {
  color: #ff5c5c;
}

.tray-menu-row.is-danger:hover {
  background: rgba(255, 59, 48, 0.12);
}
</style>
