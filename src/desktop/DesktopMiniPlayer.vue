<script setup lang="ts">
import { computed, onUnmounted, ref, watch } from 'vue';
import { Icon } from '@iconify/vue';
import iconPlayerPlayFilled from '@iconify/icons-tabler/player-play-filled';
import iconPlayerPauseFilled from '@iconify/icons-tabler/player-pause-filled';
import iconPlayerTrackPrevFilled from '@iconify/icons-tabler/player-track-prev-filled';
import iconPlayerTrackNextFilled from '@iconify/icons-tabler/player-track-next-filled';
import iconHeart from '@iconify/icons-tabler/heart';
import iconHeartFilled from '@iconify/icons-tabler/heart-filled';
import iconBadgeCc from '@iconify/icons-tabler/badge-cc';
import iconPictureInPictureOff from '@iconify/icons-tabler/picture-in-picture-off';
import iconMinus from '@iconify/icons-tabler/minus';
import iconMusic from '@iconify/icons-tabler/music';
import iconVolume from '@iconify/icons-tabler/volume';
import iconPlaylist from '@iconify/icons-tabler/playlist';
import iconPin from '@iconify/icons-tabler/pin';
import iconPinFilled from '@iconify/icons-tabler/pin-filled';
import { isDesktopRuntime } from '@/platform/runtime';
import { tauriSystemBridge } from '@/platform/tauriBridges';
import { usePlayerStore } from '@/stores/player';
import { useI18n } from '@/i18n';
import { useDesktopStore } from './desktopState';

const player = usePlayerStore();
const desktop = useDesktopStore();
const { t } = useI18n();

const song = computed(() => player.currentSong);
const durationMs = computed(() => Math.max(0, player.durationMs || (song.value?.duration || 0) * 1000));
const smoothTimeMs = ref(player.currentTimeMs);
const scrubbing = ref(false);
const scrubRatio = ref(0);
const progressBarRef = ref<HTMLElement | null>(null);
const volumeHudVisible = ref(false);
const queueExpanded = ref(false);
const alwaysOnTop = ref(true);
let volumeHudTimer: ReturnType<typeof setTimeout> | null = null;
let rafId: number | null = null;

function tick() {
  rafId = null;
  if (!scrubbing.value) {
    const maxMs = durationMs.value;
    const interp = player.getInterpolatedTimeMs();
    smoothTimeMs.value = maxMs > 0 ? Math.max(0, Math.min(maxMs, interp)) : Math.max(0, interp);
  }
  if (player.isPlaying && !player.isBuffering) {
    rafId = requestAnimationFrame(tick);
  }
}

watch(
  () => [player.isPlaying, player.isBuffering, player.currentTimeMs] as const,
  ([playing, buffering]) => {
    if (!scrubbing.value) {
      smoothTimeMs.value = player.getInterpolatedTimeMs();
    }
    if (playing && !buffering) {
      if (rafId === null) rafId = requestAnimationFrame(tick);
    } else if (rafId !== null) {
      cancelAnimationFrame(rafId);
      rafId = null;
    }
  },
  { immediate: true },
);

onUnmounted(() => {
  if (rafId !== null) cancelAnimationFrame(rafId);
  if (volumeHudTimer !== null) clearTimeout(volumeHudTimer);
});

const activeLyricPair = computed(() => {
  const lines = player.lyrics.lines;
  if (!lines.length) return { current: '', next: '' };
  const tMs = smoothTimeMs.value;
  let activeIdx = 0;
  for (let i = 0; i < lines.length; i += 1) {
    if (lines[i].startMs <= tMs + 140) activeIdx = i;
    else break;
  }
  return {
    current: lines[activeIdx]?.text?.trim() || '',
    next: lines[activeIdx + 1]?.text?.trim() || '',
  };
});

const activeLyricText = computed(() => activeLyricPair.value.current);

const subtitleText = computed(() => {
  if (!song.value) return t('app.slogan');
  if (activeLyricText.value && player.isPlaying) {
    return activeLyricText.value;
  }
  return song.value.artist || t('app.slogan');
});

function toggleMiniQueue() {
  queueExpanded.value = !queueExpanded.value;
  if (isDesktopRuntime()) {
    void tauriSystemBridge.setMiniWindowHeight(queueExpanded.value ? 344 : 126).catch(() => {});
  }
}

function toggleAlwaysOnTop() {
  alwaysOnTop.value = !alwaysOnTop.value;
  if (isDesktopRuntime()) {
    void tauriSystemBridge.setMiniAlwaysOnTop(alwaysOnTop.value).catch(() => {});
  }
}

function playMiniQueueAt(index: number) {
  if (index < 0 || index >= player.queue.length) return;
  void player.playQueue(player.queue, index);
}

const progressPct = computed(() => {
  if (scrubbing.value) return Math.max(0, Math.min(100, scrubRatio.value * 100));
  return durationMs.value > 0 ? Math.max(0, Math.min(100, (smoothTimeMs.value / durationMs.value) * 100)) : 0;
});

const climaxSpan = computed(() => {
  const clx = player.climaxRange;
  const dur = durationMs.value;
  if (!clx || dur <= 0 || clx.endMs <= clx.startMs) return null;
  const startRatio = Math.max(0, Math.min(0.98, clx.startMs / dur));
  const endRatio = Math.max(startRatio + 0.02, Math.min(1, clx.endMs / dur));
  return {
    leftPct: `${(startRatio * 100).toFixed(2)}%`,
    widthPct: `${((endRatio - startRatio) * 100).toFixed(2)}%`,
  };
});

function ratioFromClientX(clientX: number): number {
  const el = progressBarRef.value;
  if (!el) return 0;
  const rect = el.getBoundingClientRect();
  if (rect.width <= 0) return 0;
  return Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
}

function onScrubDown(e: PointerEvent) {
  if (!song.value || durationMs.value <= 0) return;
  scrubbing.value = true;
  scrubRatio.value = ratioFromClientX(e.clientX);
  (e.currentTarget as HTMLElement | null)?.setPointerCapture?.(e.pointerId);
}

function onScrubMove(e: PointerEvent) {
  if (!scrubbing.value) return;
  scrubRatio.value = ratioFromClientX(e.clientX);
}

function onScrubUp(e: PointerEvent) {
  if (!scrubbing.value) return;
  const r = ratioFromClientX(e.clientX);
  scrubbing.value = false;
  if (durationMs.value > 0) {
    const targetMs = Math.round(r * durationMs.value);
    smoothTimeMs.value = targetMs;
    void player.seek(targetMs);
  }
}

function onScrubCancel() {
  scrubbing.value = false;
}

function onWheelVolume(e: WheelEvent) {
  desktop.adjustVolume(e.deltaY < 0 ? 0.05 : -0.05);
  volumeHudVisible.value = true;
  if (volumeHudTimer !== null) clearTimeout(volumeHudTimer);
  volumeHudTimer = setTimeout(() => {
    volumeHudVisible.value = false;
  }, 1150);
}
</script>

<template>
  <div
    class="w-full h-full relative overflow-hidden bg-[var(--dt-window-bg)] text-[var(--text-primary)] select-none flex flex-col justify-between"
    data-desktop-mini-player
    data-tauri-drag-region
    @wheel.prevent="onWheelVolume"
  >
    <!-- Soft Blurred Artwork Backdrop -->
    <img
      v-if="song?.coverUrl"
      :src="song.coverUrl"
      alt=""
      class="absolute inset-0 w-full h-full object-cover scale-125 blur-2xl opacity-30 pointer-events-none"
    />
    <div class="absolute inset-0 bg-[var(--dt-canvas-bg)]/68 backdrop-blur-xl pointer-events-none" />

    <!-- Transient Mouse-Wheel Volume Pill -->
    <Transition name="am-toast">
      <div
        v-if="volumeHudVisible"
        class="absolute top-2.5 left-1/2 -translate-x-1/2 z-30 px-2.5 py-1 rounded-full bg-black/72 text-white text-[11px] font-bold tabular-nums flex items-center gap-1 shadow-lg pointer-events-none backdrop-blur-md"
        data-mini-volume-hud
      >
        <Icon :icon="iconVolume" class="w-3.5 h-3.5" />
        <span>{{ Math.round(desktop.volume * 100) }}%</span>
      </div>
    </Transition>

    <!-- Main Row -->
    <div
      class="relative z-10 shrink-0 h-[116px] px-3.5 py-2.5 flex items-center gap-3"
      data-tauri-drag-region
      @dblclick="desktop.setMiniMode(false)"
    >
      <!-- Cover -->
      <button
        type="button"
        class="group relative w-[76px] h-[76px] rounded-[14px] overflow-hidden border border-[var(--hairline)] bg-[var(--bg-subtle)] shrink-0 p-0 cursor-pointer shadow-md"
        :title="t('desktop.mini.restore')"
        @click="desktop.setMiniMode(false)"
      >
        <img v-if="song?.coverUrl" :src="song.coverUrl" alt="" class="w-full h-full object-cover" />
        <div v-else class="w-full h-full flex items-center justify-center text-[var(--text-tertiary)]">
          <Icon :icon="iconMusic" class="w-7 h-7" />
        </div>
        <div
          class="absolute inset-0 bg-black/45 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center text-white"
        >
          <Icon :icon="iconPictureInPictureOff" class="w-5 h-5" />
        </div>
      </button>

      <!-- Track Meta + Dual-Line Live Lyric + Controls -->
      <div class="flex-1 min-w-0 flex flex-col justify-between h-[84px]">
        <div class="flex items-start justify-between gap-2" data-tauri-drag-region>
          <div class="min-w-0">
            <div class="text-[13.5px] font-bold text-[var(--text-primary)] truncate leading-tight">
              {{ song ? song.title : t('app.fullName') }}
            </div>
            <div
              class="text-[11.5px] truncate mt-0.5 transition-colors"
              :class="activeLyricText && player.isPlaying ? 'am-accent-text font-medium' : 'text-[var(--text-secondary)]'"
              data-mini-live-lyric
            >
              {{ subtitleText }}
            </div>
            <div
              v-if="activeLyricPair.next && player.isPlaying"
              class="text-[10px] text-[var(--text-tertiary)] truncate leading-tight"
              data-mini-next-lyric
            >
              {{ activeLyricPair.next }}
            </div>
          </div>

          <div class="flex items-center gap-0.5 shrink-0">
            <button
              type="button"
              class="w-6 h-6 rounded-md border-0 flex items-center justify-center cursor-pointer transition-colors"
              :class="
                alwaysOnTop
                  ? 'bg-[var(--dt-selected-row)] am-accent-text'
                  : 'bg-transparent text-[var(--text-secondary)] hover:bg-[var(--dt-hover-row)]'
              "
              :title="alwaysOnTop ? '取消視窗置頂' : '視窗始終置頂'"
              data-mini-pin-btn
              @click.stop="toggleAlwaysOnTop"
            >
              <Icon :icon="alwaysOnTop ? iconPinFilled : iconPin" class="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              class="w-6 h-6 rounded-md border-0 flex items-center justify-center cursor-pointer transition-colors"
              :class="
                queueExpanded
                  ? 'bg-[var(--dt-selected-row)] am-accent-text'
                  : 'bg-transparent text-[var(--text-secondary)] hover:bg-[var(--dt-hover-row)]'
              "
              :title="queueExpanded ? '收起待播佇列' : '展開待播佇列'"
              data-mini-queue-toggle
              @click.stop="toggleMiniQueue"
            >
              <Icon :icon="iconPlaylist" class="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              class="w-6 h-6 rounded-md border-0 flex items-center justify-center cursor-pointer transition-colors"
              :class="
                desktop.desktopLyricsState.visible
                  ? 'bg-[var(--dt-selected-row)] am-accent-text'
                  : 'bg-transparent text-[var(--text-secondary)] hover:bg-[var(--dt-hover-row)]'
              "
              :title="t('desktop.dock.floatingLyrics')"
              @click.stop="desktop.toggleDesktopLyrics()"
            >
              <Icon :icon="iconBadgeCc" class="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              class="w-6 h-6 rounded-md border-0 bg-transparent hover:bg-[var(--dt-hover-row)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] flex items-center justify-center cursor-pointer transition-colors"
              :title="t('desktop.mini.restore')"
              @click.stop="desktop.setMiniMode(false)"
            >
              <Icon :icon="iconPictureInPictureOff" class="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              class="w-6 h-6 rounded-md border-0 bg-transparent hover:bg-[var(--dt-hover-row)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] flex items-center justify-center cursor-pointer transition-colors"
              :title="t('desktop.mini.close')"
              @click.stop="desktop.runWindowAction('close')"
            >
              <Icon :icon="iconMinus" class="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        <!-- Compact Transport -->
        <div class="flex items-center justify-between pt-1">
          <div class="flex items-center gap-2">
            <button
              type="button"
              class="w-7 h-7 rounded-full border-0 bg-transparent hover:bg-[var(--dt-hover-row)] text-[var(--text-primary)] flex items-center justify-center cursor-pointer"
              :title="t('desktop.dock.prev')"
              @click.stop="player.previous()"
            >
              <Icon :icon="iconPlayerTrackPrevFilled" class="w-4 h-4" />
            </button>

            <button
              type="button"
              class="w-8 h-8 rounded-full border-0 bg-[var(--text-primary)] text-[var(--bg-canvas)] hover:opacity-90 active:scale-95 flex items-center justify-center cursor-pointer shadow-sm transition-transform"
              :title="t('desktop.dock.playPause')"
              @click.stop="player.togglePlay()"
            >
              <Icon :icon="player.isPlaying ? iconPlayerPauseFilled : iconPlayerPlayFilled" class="w-4 h-4" />
            </button>

            <button
              type="button"
              class="w-7 h-7 rounded-full border-0 bg-transparent hover:bg-[var(--dt-hover-row)] text-[var(--text-primary)] flex items-center justify-center cursor-pointer"
              :title="t('desktop.dock.next')"
              @click.stop="player.next()"
            >
              <Icon :icon="iconPlayerTrackNextFilled" class="w-4 h-4" />
            </button>
          </div>

          <button
            v-if="song"
            type="button"
            class="w-7 h-7 rounded-full border-0 bg-transparent hover:bg-[var(--dt-hover-row)] flex items-center justify-center cursor-pointer"
            :title="player.isCurrentFavorite ? t('desktop.dock.unlike') : t('desktop.dock.like')"
            @click.stop="player.toggleFavorite(song)"
          >
            <Icon
              :icon="player.isCurrentFavorite ? iconHeartFilled : iconHeart"
              class="w-4 h-4"
              :class="player.isCurrentFavorite ? 'text-[#ff2d55]' : 'text-[var(--text-secondary)]'"
            />
          </button>
        </div>
      </div>
    </div>

    <!-- Expandable Frosted Glass Mini Up-Next Queue Drawer -->
    <div
      v-if="queueExpanded"
      class="relative z-10 flex-1 min-h-0 border-t border-[var(--hairline)] px-2.5 py-2 overflow-y-auto dt-scroll space-y-1"
      data-mini-queue-drawer
      @wheel.stop
    >
      <div class="px-1.5 pb-0.5 flex items-center justify-between text-[10.5px] font-semibold text-[var(--text-tertiary)]">
        <span>待播佇列</span>
        <span class="tabular-nums">{{ player.queue.length }} 首</span>
      </div>
      <div v-if="!player.queue.length" class="py-6 text-center text-[11.5px] text-[var(--text-tertiary)]">
        暫無待播歌曲
      </div>
      <button
        v-for="(item, idx) in player.queue.slice(0, 24)"
        :key="`${item.id}-${idx}`"
        type="button"
        class="w-full px-2 py-1.5 rounded-[9px] border-0 flex items-center justify-between gap-2 text-left cursor-pointer transition-colors"
        :class="
          idx === player.currentIndex
            ? 'bg-[var(--dt-selected-row)] am-accent-text font-semibold'
            : 'bg-transparent hover:bg-[var(--dt-hover-row)] text-[var(--text-primary)]'
        "
        @click.stop="playMiniQueueAt(idx)"
      >
        <div class="min-w-0 flex-1">
          <div class="text-[11.5px] truncate">{{ item.title }}</div>
          <div class="text-[10px] text-[var(--text-secondary)] truncate">{{ item.artist }}</div>
        </div>
        <span v-if="idx === player.currentIndex" class="w-1.5 h-1.5 rounded-full bg-[var(--accent)] shrink-0" />
      </button>
    </div>

    <!-- Draggable Progress Edge with Climax Segment -->
    <div
      ref="progressBarRef"
      class="relative z-10 h-[6px] w-full bg-[var(--bg-subtle)]/80 cursor-pointer shrink-0 group touch-none"
      data-mini-progress-bar
      @pointerdown="onScrubDown"
      @pointermove="onScrubMove"
      @pointerup="onScrubUp"
      @pointercancel="onScrubCancel"
    >
      <div
        v-if="climaxSpan"
        class="absolute top-0 bottom-0 pointer-events-none opacity-65"
        :style="{ left: climaxSpan.leftPct, width: climaxSpan.widthPct, background: 'var(--accent)' }"
        data-mini-climax-segment
      />
      <div
        class="relative z-[1] h-full bg-[var(--accent)] transition-none"
        :style="{ width: `${progressPct.toFixed(2)}%` }"
      />
    </div>
  </div>
</template>
