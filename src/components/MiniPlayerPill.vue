<script setup lang="ts">
import { computed, ref } from 'vue';
import { Icon } from '@iconify/vue';
import iconPlayerPlayFilled from '@iconify/icons-tabler/player-play-filled';
import iconPlayerPauseFilled from '@iconify/icons-tabler/player-pause-filled';
import iconPlayerTrackPrevFilled from '@iconify/icons-tabler/player-track-prev-filled';
import iconPlayerTrackNextFilled from '@iconify/icons-tabler/player-track-next-filled';
import iconHeart from '@iconify/icons-tabler/heart';
import iconHeartFilled from '@iconify/icons-tabler/heart-filled';
import iconMessageCircle from '@iconify/icons-tabler/blockquote';
import iconPlaylist from '@iconify/icons-tabler/playlist';
import iconMusic from '@iconify/icons-tabler/music';
import iconRefresh from '@iconify/icons-tabler/refresh';
import iconDevices from '@iconify/icons-tabler/devices';
import { usePlayerStore } from '@/stores/player';
import { useSettingsStore } from '@/stores/settings';
import { isLocalSong, visibleCoverUrlFor } from '@/services/playback/localOfflineGuard';
import MotionCover from './MotionCover.vue';
import { MOTION_COVER_PRIORITY } from '@/utils/motionCover';
import {
  ensureAnimatedArtworkLoaded,
  motionCoverPairForSong,
  pickMotionCoverSrc,
} from '@/services/animatedArtwork/animatedArtwork';
import { useI18n } from '@/i18n';
import { useUiStore } from '@/stores/ui';
import { useNetworkStore } from '@/stores/network';
import { usePluginsStore } from '@/stores/plugins';
import { useConnectStore } from '@/services/sync/meluneConnectService';
import { echoSystem } from '@/native/echoSystem';
import { useOpticalGlassLens } from '@/composables/useOpticalGlassLens';

const player = usePlayerStore();
const settings = useSettingsStore();
const visibleCoverUrl = computed(() => visibleCoverUrlFor(player.currentSong, settings.localOfflineModeEnabled));
// 迷你封面動態版（方形）：本地影片優先、抓取快取補位。
// 點開全屏時同一來源交接給播放頁 owner，不重播不黑屏。
void ensureAnimatedArtworkLoaded();
const miniMotionCoverSrc = computed(() => {
  const song = player.currentSong;
  if (!settings.motionCoverEnabled || !song || !isLocalSong(song)) return '';
  return pickMotionCoverSrc(
    motionCoverPairForSong(song, settings.animatedArtworkEnabled),
    'square',
  );
});
const { t } = useI18n();
const ui = useUiStore();
const network = useNetworkStore();
const plugins = usePluginsStore();
const connect = useConnectStore();
const miniPillRef = ref<HTMLElement | null>(null);
useOpticalGlassLens(miniPillRef, 'pill', 22);

const isWeakLoading = computed(
  () =>
    player.isResolvingSlow ||
    player.isBufferingSlow ||
    (!network.isOnline && (player.isResolving || player.isBuffering)),
);

const subtitleText = computed(() => {
  if (!network.isOnline && (player.isResolving || player.isBuffering || player.playbackStalledReason === 'offline')) {
    return t('player.offlineWait');
  }
  if (player.playbackStalledReason === 'timeout') {
    return t('player.timeoutRetrySide');
  }
  if (player.playbackStalledReason === 'error') {
    return t('player.interruptedRetrySide');
  }
  if (player.isResolvingSlow || player.isBufferingSlow) {
    return t('player.bufferingSlow');
  }
  if (player.isResolving) {
    return t('player.resolvingSource');
  }
  if (player.isBuffering) {
    return t('player.buffering');
  }
  // Salt-Player-style mini-bar lyric (v2.5): while playing, the subtitle
  // becomes the current lyric line; artist returns when paused/no lyrics.
  if (player.isPlaying && player.lyrics.lines.length) {
    const tMs = player.currentTimeMs + 120;
    let line = '';
    for (const l of player.lyrics.lines) {
      if (l.startMs <= tMs) line = l.text;
      else break;
    }
    if (line.trim()) return line.trim();
  }
  return player.currentDisplayArtist || '';
});

function handlePrimaryPlayOrRetry() {
  if (player.playbackStalledReason) {
    echoSystem.haptic('light');
    void player.retryCurrentPlayback();
    return;
  }
  void player.togglePlay();
}

const progressPct = computed(() => {
  if (!player.durationMs) return 0;
  return Math.max(0, Math.min(100, (player.currentTimeMs / player.durationMs) * 100));
});

const dragX = ref(0);
const isSwiping = ref(false);
let touchStartX = 0;
let touchStartY = 0;
let dragAxis: 'none' | 'x' | 'y' = 'none';
let swipedRecently = false;
let swipeResetTimer: ReturnType<typeof setTimeout> | null = null;

const trackTransitionKey = computed(() => player.currentSong?.id || player.currentSong?.hash || '');
const playIconKey = computed(() =>
  player.playbackStalledReason ? 'retry' : player.isPlaying ? 'pause' : 'play',
);

const pillTransformStyle = computed(() => {
  const glowColor = player.palette.fluidColors?.[0] || '#3456be';
  return {
    transform: `translate3d(${dragX.value.toFixed(1)}px, 0, 0)`,
    transition: isSwiping.value ? 'none' : 'transform 280ms var(--spring-pop)',
    '--mini-glow-color': glowColor,
  };
});

function handlePillClick() {
  if (swipedRecently) return;
  // 展開轉場起點：記錄迷你播放器矩形，全屏容器自此展開（不重建、
  // 靜幀墊底，封面連續不跳、不黑屏）。
  const rect = miniPillRef.value?.getBoundingClientRect();
  if (rect && rect.width > 0) {
    ui.miniPlayerRect = { left: rect.left, top: rect.top, width: rect.width, height: rect.height };
  }
  ui.openNowPlaying('cover');
}

function onTouchStart(e: TouchEvent) {
  touchStartX = e.touches[0]?.clientX ?? 0;
  touchStartY = e.touches[0]?.clientY ?? 0;
  dragAxis = 'none';
  dragX.value = 0;
  isSwiping.value = false;
}

function onTouchMove(e: TouchEvent) {
  const x = e.touches[0]?.clientX ?? touchStartX;
  const y = e.touches[0]?.clientY ?? touchStartY;
  const dx = x - touchStartX;
  const dy = y - touchStartY;

  if (dragAxis === 'none') {
    if (Math.abs(dx) < 8 && Math.abs(dy) < 8) return;
    dragAxis = Math.abs(dx) > Math.abs(dy) * 1.15 ? 'x' : 'y';
  }
  if (dragAxis !== 'x') return;

  isSwiping.value = true;
  dragX.value = Math.max(-36, Math.min(36, dx * 0.42));
}

function onTouchEnd(e: TouchEvent) {
  const dx = (e.changedTouches[0]?.clientX ?? touchStartX) - touchStartX;
  const wasHorizontal = dragAxis === 'x';
  dragAxis = 'none';
  isSwiping.value = false;
  dragX.value = 0;

  if (wasHorizontal && Math.abs(dx) >= 48) {
    swipedRecently = true;
    if (swipeResetTimer) clearTimeout(swipeResetTimer);
    swipeResetTimer = setTimeout(() => {
      swipedRecently = false;
    }, 280);
    echoSystem.haptic('light');
    if (dx < 0) void player.next();
    else void player.previous();
  }
}

function onTouchCancel() {
  dragAxis = 'none';
  isSwiping.value = false;
  dragX.value = 0;
}
</script>

<template>
  <div
    v-if="player.currentSong"
    ref="miniPillRef"
    class="mini-pill lg-capsule lg-optical-lens"
    :style="pillTransformStyle"
    role="button"
    tabindex="0"
    @click="handlePillClick"
    @touchstart.passive="onTouchStart"
    @touchmove.passive="onTouchMove"
    @touchend.passive="onTouchEnd"
    @touchcancel.passive="onTouchCancel"
  >
    <div class="mini-ambient-glow" aria-hidden="true" />

    <Transition name="mini-track" mode="out-in">
      <div :key="trackTransitionKey" class="mini-track-body">
        <div class="mini-cover">
          <img
            v-if="visibleCoverUrl"
            :src="visibleCoverUrl"
            :alt="player.currentDisplayTitle"
            class="w-full h-full object-cover"
          />
          <div v-else class="w-full h-full flex items-center justify-center bg-[var(--bg-subtle)] text-[var(--text-secondary)]">
            <Icon :icon="iconMusic" class="w-5 h-5" />
          </div>
          <MotionCover
            v-if="miniMotionCoverSrc"
            :src="miniMotionCoverSrc"
            :active="player.isPlaying && !ui.nowPlayingOpen"
            :claim="!ui.nowPlayingOpen"
            label="mini"
            :priority="MOTION_COVER_PRIORITY.miniPlayer"
            data-mini-motion-cover
          />
        </div>

        <div class="flex-1 min-w-0 pr-1">
          <div class="text-[15px] font-semibold truncate leading-tight text-[var(--text-primary)]">
            {{ player.currentDisplayTitle }}
          </div>
          <div
            class="text-[12px] truncate leading-tight mt-0.5 flex items-center gap-1"
            :class="
              player.playbackStalledReason
                ? 'text-[#ff9500] font-medium'
                : isWeakLoading
                  ? 'am-accent-text font-medium'
                  : 'text-[var(--text-secondary)]'
            "
          >
            <Icon
              v-if="player.isResolving || player.isBuffering"
              :icon="iconRefresh"
              class="w-3 h-3 animate-spin shrink-0"
            />
            <span class="truncate" data-mini-subtitle>{{ subtitleText }}</span>
          </div>
        </div>
      </div>
    </Transition>

    <div class="flex items-center gap-0.5 md:gap-1.5 shrink-0 relative z-[1]" @click.stop>
      <!-- Tablet-only Favorite toggle -->
      <button
        type="button"
        class="mini-btn mini-btn-tablet-only am-tap"
        :class="player.isCurrentFavorite ? 'text-[#fa2d48]' : 'text-[var(--text-secondary)]'"
        :aria-label="t('player.favorite')"
        data-mini-tablet-like
        @click="player.currentSong && player.toggleFavorite(player.currentSong)"
      >
        <Icon :icon="player.isCurrentFavorite ? iconHeartFilled : iconHeart" class="w-[19px] h-[19px]" />
      </button>
      <button
        v-if="plugins.hasDeviceConnectCapability && connect.hasLivePeers"
        type="button"
        class="mini-btn relative am-tap"
        :aria-label="t('player.relayFound')"
        data-mini-connect-btn
        @click="ui.openConnectSheet()"
      >
        <Icon :icon="iconDevices" class="w-[19px] h-[19px] text-[#34c759]" />
        <span class="absolute top-2 right-2 w-1.5 h-1.5 rounded-full bg-[#34c759]" />
      </button>
      <!-- Tablet-only Previous button -->
      <button
        type="button"
        class="mini-btn mini-btn-tablet-only am-tap"
        :aria-label="t('player.previous')"
        data-mini-tablet-prev
        @click="player.previous()"
      >
        <Icon :icon="iconPlayerTrackPrevFilled" class="w-[20px] h-[20px]" />
      </button>
      <button
        type="button"
        class="mini-btn am-tap"
        :aria-label="player.playbackStalledReason ? t('player.retryLoad') : player.isPlaying ? t('player.pause') : t('common.play')"
        @click="handlePrimaryPlayOrRetry"
      >
        <Transition name="mini-icon-pop" mode="out-in">
          <Icon
            :key="playIconKey"
            :icon="
              player.playbackStalledReason
                ? iconRefresh
                : player.isPlaying
                  ? iconPlayerPauseFilled
                  : iconPlayerPlayFilled
            "
            class="w-[22px] h-[22px]"
            :class="{ 'am-accent-text': Boolean(player.playbackStalledReason) }"
          />
        </Transition>
      </button>
      <button
        type="button"
        class="mini-btn am-tap"
        :aria-label="t('player.next')"
        @click="player.next()"
      >
        <Icon :icon="iconPlayerTrackNextFilled" class="w-[21px] h-[21px]" />
      </button>
      <!-- Tablet-only Lyrics & Queue shortcuts -->
      <span class="mini-tablet-divider w-[1px] h-4 bg-[var(--hairline)] mx-0.5" aria-hidden="true" />
      <button
        type="button"
        class="mini-btn mini-btn-tablet-only text-[var(--text-secondary)] am-tap"
        :aria-label="t('player.lyrics')"
        data-mini-tablet-lyrics
        @click="ui.openNowPlaying('lyrics')"
      >
        <Icon :icon="iconMessageCircle" class="w-[19px] h-[19px]" />
      </button>
      <button
        type="button"
        class="mini-btn mini-btn-tablet-only text-[var(--text-secondary)] am-tap"
        :aria-label="t('player.queue')"
        data-mini-tablet-queue
        @click="ui.openNowPlaying('queue')"
      >
        <Icon :icon="iconPlaylist" class="w-[19px] h-[19px]" />
      </button>
    </div>

    <!-- Subtle Liquid Glass edge progress line -->
    <div class="mini-progress-rail z-[1]">
      <div class="mini-progress-fill" :style="{ width: `${progressPct}%` }" />
    </div>
  </div>
</template>

<style scoped>
.mini-pill {
  position: relative;
  height: var(--miniplayer-height);
  border-radius: 22px;
  padding: 6px 9px 6px 8px;
  display: flex;
  align-items: center;
  gap: 11px;
  cursor: pointer;
  overflow: hidden;
}

.mini-ambient-glow {
  position: absolute;
  inset: 0;
  pointer-events: none;
  opacity: 0.18;
  background: radial-gradient(circle at 12% 50%, var(--mini-glow-color, #3456be) 0%, transparent 64%);
  transition: opacity 320ms ease;
}

.mini-track-body {
  position: relative;
  z-index: 1;
  display: flex;
  align-items: center;
  gap: 11px;
  flex: 1;
  min-width: 0;
}

.mini-track-enter-active {
  transition: opacity 160ms ease, transform 220ms var(--spring-snappy);
}
.mini-track-leave-active {
  transition: opacity 110ms ease, transform 110ms ease;
}
.mini-track-enter-from {
  opacity: 0;
  transform: translate3d(0, 6px, 0);
}
.mini-track-leave-to {
  opacity: 0;
  transform: translate3d(0, -5px, 0);
}

.mini-icon-pop-enter-active {
  transition: opacity 120ms ease, transform 200ms var(--spring-pop);
}
.mini-icon-pop-leave-active {
  transition: opacity 80ms ease, transform 80ms ease;
}
.mini-icon-pop-enter-from,
.mini-icon-pop-leave-to {
  opacity: 0;
  transform: scale(0.72);
}

.mini-cover {
  position: relative;
  /* Craft 參數：迷你縮圖 41、圓角 5（v2.8.4） */
  width: 41px;
  height: 41px;
  border-radius: 5px;
  overflow: hidden;
  flex-shrink: 0;
  box-shadow: 0 4px 12px rgba(0, 0, 0, 0.16);
}

.mini-btn {
  width: 42px;
  height: 42px;
  border-radius: 50%;
  border: 0;
  background: transparent;
  color: var(--text-primary);
  display: flex;
  align-items: center;
  justify-content: center;
}

.mini-btn-tablet-only,
.mini-tablet-divider {
  display: none;
}

@media (min-width: 768px) {
  .mini-btn-tablet-only {
    display: inline-flex;
  }

  .mini-tablet-divider {
    display: inline-block;
  }
}

.mini-progress-rail {
  position: absolute;
  left: 16px;
  right: 16px;
  bottom: 0;
  height: 2px;
  border-radius: 999px;
  overflow: hidden;
  background: transparent;
}

.mini-progress-fill {
  height: 100%;
  background: var(--accent);
  opacity: 0.72;
  border-radius: 999px;
  transition: width 260ms linear;
}
</style>
