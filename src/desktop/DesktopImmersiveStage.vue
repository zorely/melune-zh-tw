<script setup lang="ts">
import { computed, nextTick, onUnmounted, ref, watch } from 'vue';
import { Icon } from '@iconify/vue';
import iconChevronDown from '@iconify/icons-tabler/chevron-down';
import iconArrowsMaximize from '@iconify/icons-tabler/arrows-maximize';
import iconArrowsMinimize from '@iconify/icons-tabler/arrows-minimize';
import iconPlayerPlayFilled from '@iconify/icons-tabler/player-play-filled';
import iconPlayerPauseFilled from '@iconify/icons-tabler/player-pause-filled';
import iconPlayerTrackPrevFilled from '@iconify/icons-tabler/player-track-prev-filled';
import iconPlayerTrackNextFilled from '@iconify/icons-tabler/player-track-next-filled';
import iconHeart from '@iconify/icons-tabler/heart';
import iconHeartFilled from '@iconify/icons-tabler/heart-filled';
import iconAdjustments from '@iconify/icons-tabler/adjustments';
import iconBadgeCc from '@iconify/icons-tabler/badge-cc';
import iconLanguage from '@iconify/icons-tabler/language';
import iconMusic from '@iconify/icons-tabler/music';
import iconSparkles from '@iconify/icons-tabler/sparkles';
import iconPhoto from '@iconify/icons-tabler/photo';
import { useDecodedCover } from '@/composables/useDecodedCover';
import { usePlayerStore } from '@/stores/player';
import { useSettingsStore } from '@/stores/settings';
import { useUiStore } from '@/stores/ui';
import { useI18n } from '@/i18n';
import FluidCoverBackground from '@/components/FluidCoverBackground.vue';
import KrcLyricsView from '@/components/KrcLyricsView.vue';
import DesktopAudioFxPopover from './components/DesktopAudioFxPopover.vue';
import DesktopSpectrumVisualizer from './components/DesktopSpectrumVisualizer.vue';
import { useDesktopStore, type DesktopImmersiveMode } from './desktopState';

const STAGE_ENTER_EASING = 'cubic-bezier(0.22, 1, 0.36, 1)';
const STAGE_LEAVE_EASING = 'cubic-bezier(0.32, 0.72, 0, 1)';

const player = usePlayerStore();
const settings = useSettingsStore();
const ui = useUiStore();
const desktop = useDesktopStore();
const { t } = useI18n();

const { displayedCoverUrl } = useDecodedCover(() => player.currentSong?.coverUrl || '');

// 3-second mouse-idle HUD auto-hide
const hudVisible = ref(true);
const stageAudioFxOpen = ref(false);
let idleTimer: ReturnType<typeof setTimeout> | null = null;

// 60fps interpolated timeline + full pointer drag scrubbing
const scrubbing = ref(false);
const scrubRatio = ref(0);
const hoverRatio = ref<number | null>(null);
const stageScrubberRef = ref<HTMLElement | null>(null);
const smoothTimeMs = ref(player.currentTimeMs);
let rafId: number | null = null;
let postSeekLockUntil = 0;
let postSeekTargetMs = 0;

function clearIdleTimer() {
  if (idleTimer !== null) {
    clearTimeout(idleTimer);
    idleTimer = null;
  }
}

function wakeHud() {
  hudVisible.value = true;
  clearIdleTimer();
  if (!desktop.immersiveOpen) return;
  idleTimer = setTimeout(() => {
    hudVisible.value = false;
  }, 3000);
}

const durationMs = computed(() => Math.max(0, player.durationMs || (player.currentSong?.duration || 0) * 1000));

function syncClockNow() {
  const now = performance.now();
  const maxMs = durationMs.value;
  if (now < postSeekLockUntil) {
    smoothTimeMs.value = maxMs > 0 ? Math.min(maxMs, postSeekTargetMs) : postSeekTargetMs;
    return;
  }
  const interp = player.getInterpolatedTimeMs();
  smoothTimeMs.value = maxMs > 0 ? Math.max(0, Math.min(maxMs, interp)) : Math.max(0, interp);
}

function tickClock() {
  rafId = null;
  if (!scrubbing.value) {
    syncClockNow();
  }
  if (desktop.immersiveOpen && player.isPlaying && !player.isBuffering) {
    rafId = requestAnimationFrame(tickClock);
  }
}

function startClockLoop() {
  if (rafId !== null) return;
  rafId = requestAnimationFrame(tickClock);
}

function stopClockLoop() {
  if (rafId !== null) {
    cancelAnimationFrame(rafId);
    rafId = null;
  }
}

watch(
  () => [desktop.immersiveOpen, player.isPlaying, player.isBuffering] as const,
  ([open, playing, buffering]) => {
    if (open) {
      wakeHud();
      syncClockNow();
      if (playing && !buffering) {
        startClockLoop();
      } else {
        stopClockLoop();
      }
    } else {
      clearIdleTimer();
      stopClockLoop();
      hudVisible.value = true;
      stageAudioFxOpen.value = false;
    }
  },
  { immediate: true },
);

watch(
  () => player.currentTimeMs,
  () => {
    if (desktop.immersiveOpen && !scrubbing.value) {
      syncClockNow();
    }
  },
);

function onStageEscapeCapture(e: KeyboardEvent) {
  if (e.key !== 'Escape' || !desktop.immersiveOpen) return;
  if (ui.lyricPosterSong) return; // Let DesktopShell/ui.closeTopOverlay close the higher z-[145] Lyric Poster first!
  if (stageAudioFxOpen.value) {
    stageAudioFxOpen.value = false;
    e.stopImmediatePropagation();
    e.preventDefault();
  }
}

watch(
  () => desktop.immersiveOpen,
  (open) => {
    if (typeof window === 'undefined') return;
    if (open) {
      window.addEventListener('keydown', onStageEscapeCapture, true);
    } else {
      window.removeEventListener('keydown', onStageEscapeCapture, true);
    }
  },
  { immediate: true },
);

onUnmounted(() => {
  if (typeof window !== 'undefined') {
    window.removeEventListener('keydown', onStageEscapeCapture, true);
  }
  cancelStageAnimations();
  clearIdleTimer();
  stopClockLoop();
});

const stageModes = computed<Array<{ id: DesktopImmersiveMode; label: string }>>(() => [
  { id: 'studio', label: t('desktop.stage.modeStudio') },
  { id: 'centered', label: t('desktop.stage.modeCentered') },
  { id: 'vinyl', label: '黑膠舞台' },
]);

const currentTrackOffsetKey = computed(() => {
  const s = player.currentSong;
  return s ? (s.hash ? s.hash.toLowerCase() : s.id) : '';
});

const currentLyricOffsetMs = computed(() =>
  currentTrackOffsetKey.value ? settings.getLyricOffset(currentTrackOffsetKey.value) : 0,
);

const currentLyricOffsetLabel = computed(() => {
  const sec = currentLyricOffsetMs.value / 1000;
  if (Math.abs(sec) < 0.01) return '0.0s';
  return `${sec > 0 ? '+' : ''}${sec.toFixed(1)}s`;
});

function nudgeLyricOffset(deltaMs: number) {
  if (!currentTrackOffsetKey.value) return;
  const next = settings.adjustLyricOffset(currentTrackOffsetKey.value, deltaMs);
  ui.showToast(`歌詞偏移已調整為 ${next >= 0 ? '+' : ''}${(next / 1000).toFixed(1)}s`);
}

function resetCurrentLyricOffset() {
  if (!currentTrackOffsetKey.value) return;
  settings.resetLyricOffset(currentTrackOffsetKey.value);
  ui.showToast('已重置本曲歌詞偏移');
}

const stageCoverSlotRef = ref<HTMLElement | null>(null);
const stageMetaSlotRef = ref<HTMLElement | null>(null);
const stageHudRef = ref<HTMLElement | null>(null);
const stageLyricsColRef = ref<HTMLElement | null>(null);
const leavingStage = ref(false);
const stageContentReady = ref(false);
const activeAnimations: Animation[] = [];
let enterRaf1: number | null = null;
let enterRaf2: number | null = null;
let contentReadyTimer: ReturnType<typeof setTimeout> | null = null;

function cancelStageAnimations() {
  if (enterRaf1 !== null) {
    cancelAnimationFrame(enterRaf1);
    enterRaf1 = null;
  }
  if (enterRaf2 !== null) {
    cancelAnimationFrame(enterRaf2);
    enterRaf2 = null;
  }
  if (contentReadyTimer !== null) {
    clearTimeout(contentReadyTimer);
    contentReadyTimer = null;
  }
  while (activeAnimations.length) {
    const anim = activeAnimations.pop();
    try {
      anim?.cancel();
    } catch {
      // ignore
    }
  }
}

const stagePaletteVars = computed(() => {
  const pal = player.palette;
  const energy = Math.max(0, Math.min(1, Number(player.audioEnergy || 0)));
  return {
    '--stage-accent': pal.accentDark || '#6B96FF',
    '--stage-accent-light': pal.accentLight || '#3456BE',
    '--stage-fluid-1': pal.fluidColors[0] || '#28469E',
    '--stage-fluid-2': pal.fluidColors[1] || '#1A2D70',
    '--stage-fluid-3': pal.fluidColors[2] || '#0B1336',
    '--stage-energy': String(energy.toFixed(3)),
  };
});

/**
 * Synchronously pins the newly mounted stage offscreen BEFORE WebView2 paints frame 0,
 * preventing any initial flash or dropped-frame teleportation.
 */
function onStageBeforeEnter(el: Element) {
  const rootEl = el as HTMLElement;
  stageContentReady.value = false;
  if (!settings.desktopImmersiveMotion) return;
  rootEl.style.transform = 'translate3d(0, 100%, 0)';
  rootEl.style.opacity = '0.96';
}

/**
 * Bulletproof macOS depth-recede + double-rAF synchronized 420ms GPU slide-up expand.
 * Deferring heavy lyrics scroll & orb motion by 55ms guarantees locked 120-175Hz smoothness.
 */
function onStageEnter(el: Element, done: () => void) {
  leavingStage.value = false;
  cancelStageAnimations();
  const rootEl = el as HTMLElement;
  if (!settings.desktopImmersiveMotion || typeof rootEl.animate !== 'function') {
    rootEl.style.transform = '';
    rootEl.style.opacity = '';
    stageContentReady.value = true;
    done();
    return;
  }

  const runAnim = () => {
    rootEl.style.transform = '';
    rootEl.style.opacity = '';
    const waiters: Promise<unknown>[] = [];
    const pushAnim = (anim: Animation | undefined) => {
      if (!anim) return;
      activeAnimations.push(anim);
      waiters.push(anim.finished.catch(() => undefined));
    };

    // 1. Full-viewport GPU spring slide-up sheet (clock starts ONLY after frame-0 layout settles!)
    pushAnim(
      rootEl.animate(
        [
          { transform: 'translate3d(0, 100%, 0)', opacity: 0.96 },
          { transform: 'translate3d(0, 0, 0)', opacity: 1 },
        ],
        { duration: 420, easing: STAGE_ENTER_EASING, fill: 'both' },
      ),
    );

    // 2. Gentle artwork bloom settle (0.90 -> 1.0)
    const coverEl = stageCoverSlotRef.value;
    if (coverEl && typeof coverEl.animate === 'function') {
      pushAnim(
        coverEl.animate(
          [
            { transform: 'scale(0.9)', opacity: 0.35 },
            { transform: 'scale(1)', opacity: 1 },
          ],
          { duration: 450, delay: 45, easing: STAGE_ENTER_EASING, fill: 'both' },
        ),
      );
    }

    // 3. Staggered HUD, metadata & lyrics settle
    for (const partEl of [stageHudRef.value, stageMetaSlotRef.value, stageLyricsColRef.value]) {
      if (!partEl || typeof partEl.animate !== 'function') continue;
      pushAnim(
        partEl.animate(
          [
            { opacity: 0, transform: 'translate3d(0, 22px, 0)' },
            { opacity: 1, transform: 'translate3d(0, 0, 0)' },
          ],
          { duration: 340, delay: 70, easing: STAGE_ENTER_EASING, fill: 'both' },
        ),
      );
    }

    contentReadyTimer = setTimeout(() => {
      contentReadyTimer = null;
      stageContentReady.value = true;
    }, 55);

    if (!waiters.length) {
      stageContentReady.value = true;
      done();
      return;
    }
    void Promise.all(waiters).then(() => {
      stageContentReady.value = true;
      cancelStageAnimations();
      done();
    });
  };

  if (typeof requestAnimationFrame === 'function') {
    enterRaf1 = requestAnimationFrame(() => {
      enterRaf1 = null;
      enterRaf2 = requestAnimationFrame(() => {
        enterRaf2 = null;
        runAnim();
      });
    });
  } else {
    void nextTick(runAnim);
  }
}

/**
 * Silky 320ms slide-down collapse synchronized with the underlying workspace rebounding back to scale(1).
 */
function onStageLeave(el: Element, done: () => void) {
  cancelStageAnimations();
  leavingStage.value = true;
  const rootEl = el as HTMLElement;
  if (!settings.desktopImmersiveMotion || typeof rootEl.animate !== 'function') {
    leavingStage.value = false;
    stageContentReady.value = false;
    done();
    return;
  }

  const waiters: Promise<unknown>[] = [];
  const pushAnim = (anim: Animation | undefined) => {
    if (!anim) return;
    activeAnimations.push(anim);
    waiters.push(anim.finished.catch(() => undefined));
  };

  for (const partEl of [stageHudRef.value, stageLyricsColRef.value, stageMetaSlotRef.value]) {
    if (!partEl || typeof partEl.animate !== 'function') continue;
    pushAnim(
      partEl.animate(
        [
          { opacity: 1, transform: 'translate3d(0, 0, 0)' },
          { opacity: 0, transform: 'translate3d(0, 14px, 0)' },
        ],
        { duration: 150, easing: 'ease-out', fill: 'both' },
      ),
    );
  }

  const coverEl = stageCoverSlotRef.value;
  if (coverEl && typeof coverEl.animate === 'function') {
    pushAnim(
      coverEl.animate(
        [
          { transform: 'scale(1)', opacity: 1 },
          { transform: 'scale(0.92)', opacity: 0.72 },
        ],
        { duration: 260, easing: STAGE_LEAVE_EASING, fill: 'both' },
      ),
    );
  }

  pushAnim(
    rootEl.animate(
      [
        { transform: 'translate3d(0, 0, 0)', opacity: 1 },
        { transform: 'translate3d(0, 100%, 0)', opacity: 0.94 },
      ],
      { duration: 320, easing: STAGE_LEAVE_EASING, fill: 'both' },
    ),
  );

  void Promise.all(waiters).then(() => {
    leavingStage.value = false;
    stageContentReady.value = false;
    cancelStageAnimations();
    done();
  });
}

function openLyricPoster() {
  if (!player.currentSong) return;
  stageAudioFxOpen.value = false;
  ui.lyricPosterSong = player.currentSong;
}

const progressRatio = computed(() => {
  if (scrubbing.value) return scrubRatio.value;
  if (durationMs.value <= 0) return 0;
  return Math.max(0, Math.min(1, smoothTimeMs.value / durationMs.value));
});

const displayedCurrentMs = computed(() =>
  scrubbing.value ? Math.round(scrubRatio.value * durationMs.value) : Math.round(smoothTimeMs.value),
);

const hoverPreviewMs = computed(() =>
  hoverRatio.value === null ? 0 : Math.round(hoverRatio.value * durationMs.value),
);

const climaxSpan = computed(() => {
  const clx = player.climaxRange;
  const dur = durationMs.value;
  if (!clx || dur <= 0 || clx.endMs <= clx.startMs) return null;
  const startRatio = Math.max(0, Math.min(0.98, clx.startMs / dur));
  const endRatio = Math.max(startRatio + 0.02, Math.min(1, clx.endMs / dur));
  return {
    startMs: clx.startMs,
    endMs: clx.endMs,
    startRatio,
    endRatio,
    leftPct: `${(startRatio * 100).toFixed(2)}%`,
    widthPct: `${((endRatio - startRatio) * 100).toFixed(2)}%`,
    endPct: `${(endRatio * 100).toFixed(2)}%`,
  };
});

const hoverScrubTooltip = computed(() => {
  const cur = formatTime(hoverPreviewMs.value);
  const span = climaxSpan.value;
  if (span && hoverRatio.value !== null && hoverRatio.value >= span.startRatio && hoverRatio.value <= span.endRatio) {
    return `${t('desktop.climax.tooltip', { start: formatTime(span.startMs), end: formatTime(span.endMs) })} · ${cur}`;
  }
  return cur;
});

function formatTime(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

function ratioFromPointer(clientX: number): number {
  const el = stageScrubberRef.value;
  if (!el) return 0;
  const rect = el.getBoundingClientRect();
  if (rect.width <= 0) return 0;
  return Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
}

function onScrubDown(e: PointerEvent) {
  if (durationMs.value <= 0) return;
  scrubbing.value = true;
  scrubRatio.value = ratioFromPointer(e.clientX);
  (e.currentTarget as HTMLElement | null)?.setPointerCapture?.(e.pointerId);
}

function onScrubMove(e: PointerEvent) {
  const r = ratioFromPointer(e.clientX);
  hoverRatio.value = r;
  if (scrubbing.value) {
    scrubRatio.value = r;
  }
}

function onScrubUp(e: PointerEvent) {
  if (!scrubbing.value) return;
  const finalRatio = ratioFromPointer(e.clientX);
  scrubbing.value = false;
  if (durationMs.value > 0) {
    const targetMs = Math.round(finalRatio * durationMs.value);
    postSeekTargetMs = targetMs;
    postSeekLockUntil = performance.now() + 360;
    smoothTimeMs.value = targetMs;
    void player.seek(targetMs);
  }
}

function onScrubCancel() {
  scrubbing.value = false;
  hoverRatio.value = null;
}
</script>

<template>
  <Transition :css="false" @before-enter="onStageBeforeEnter" @enter="onStageEnter" @leave="onStageLeave">
    <div
      v-if="desktop.immersiveOpen"
      class="dt-immersive-stage fixed inset-0 z-[105] overflow-hidden bg-[#0a0c12] text-white select-none flex flex-col will-change-transform"
      :style="stagePaletteVars"
      data-desktop-immersive-stage
      @mousemove="wakeHud"
      @mousedown="
        wakeHud();
        stageAudioFxOpen = false;
      "
    >
      <FluidCoverBackground
        :colors="player.palette.fluidColors"
        :palette="player.palette"
        :active="desktop.immersiveOpen || leavingStage"
        :static-mode="!stageContentReady"
      />

      <!-- Top Floating Liquid Glass HUD (auto-fades after 3s idle) -->
      <header
        ref="stageHudRef"
        class="relative z-20 h-[64px] px-7 flex items-center justify-between transition-opacity duration-500"
        :class="hudVisible ? 'opacity-100' : 'opacity-0 pointer-events-none'"
        data-tauri-drag-region
      >
        <button
          type="button"
          class="h-9 px-4 rounded-full border border-white/16 bg-white/10 hover:bg-white/18 backdrop-blur-xl text-white text-[13px] font-semibold flex items-center gap-1.5 cursor-pointer transition-all dt-spring-press"
          @click="desktop.closeImmersive()"
        >
          <Icon :icon="iconChevronDown" class="w-4 h-4" />
          <span>{{ t('desktop.stage.collapse') }}</span>
        </button>

        <div class="p-1 rounded-full bg-white/10 border border-white/16 backdrop-blur-xl flex items-center gap-1 shadow-lg">
          <button
            v-for="mode in stageModes"
            :key="mode.id"
            type="button"
            class="h-7.5 px-4 rounded-full border-0 text-[12.5px] font-semibold transition-all cursor-pointer"
            :class="
              desktop.immersiveMode === mode.id
                ? 'bg-white text-[#10131e] shadow-sm'
                : 'bg-transparent text-white/76 hover:text-white'
            "
            :data-stage-mode-btn="mode.id"
            @click="desktop.immersiveMode = mode.id"
          >
            {{ mode.label }}
          </button>
        </div>

        <div class="flex items-center gap-2">
          <!-- Single-Track Lyric Offset Fine-Tuner Pill (-0.5s / 0.0s / +0.5s) -->
          <div
            v-if="player.currentSong"
            class="h-9 px-1.5 rounded-full border border-white/16 bg-white/10 backdrop-blur-xl inline-flex items-center gap-0.5 text-[11px] font-semibold text-white/90"
            title="單曲歌詞時間軸微調（點擊中間重置）"
            data-stage-lyric-offset-pill
          >
            <button
              type="button"
              class="h-6.5 px-2 rounded-full border-0 bg-transparent hover:bg-white/16 text-white/85 cursor-pointer tabular-nums"
              @click.stop="nudgeLyricOffset(-500)"
            >
              −0.5s
            </button>
            <button
              type="button"
              class="h-6.5 px-1.5 rounded-full border-0 bg-transparent hover:bg-white/14 cursor-pointer tabular-nums min-w-[38px] text-center"
              :class="currentLyricOffsetMs !== 0 ? 'text-[#ffd60a] font-bold' : 'text-white/65'"
              @click.stop="resetCurrentLyricOffset"
            >
              {{ currentLyricOffsetLabel }}
            </button>
            <button
              type="button"
              class="h-6.5 px-2 rounded-full border-0 bg-transparent hover:bg-white/16 text-white/85 cursor-pointer tabular-nums"
              @click.stop="nudgeLyricOffset(500)"
            >
              +0.5s
            </button>
          </div>

          <button
            v-if="player.currentSong"
            type="button"
            class="w-9 h-9 rounded-full border border-white/16 bg-white/10 hover:bg-white/18 backdrop-blur-xl text-white flex items-center justify-center cursor-pointer transition-all dt-spring-press"
            :title="t('desktop.stage.lyricPoster')"
            data-stage-lyric-poster-btn
            @click.stop="openLyricPoster"
          >
            <Icon :icon="iconPhoto" class="w-4 h-4" />
          </button>
          <button
            v-if="player.lyrics.hasRomanization"
            type="button"
            class="w-9 h-9 rounded-full border backdrop-blur-xl flex items-center justify-center cursor-pointer transition-colors text-[12px] font-bold"
            :class="
              settings.showRomanization
                ? 'border-white/30 bg-white/22 text-white'
                : 'border-white/16 bg-white/10 hover:bg-white/18 text-white/70'
            "
            title="音譯 / 羅馬音"
            data-stage-romanization-btn
            @click="settings.showRomanization = !settings.showRomanization"
          >
            音
          </button>
          <button
            type="button"
            class="w-9 h-9 rounded-full border backdrop-blur-xl flex items-center justify-center cursor-pointer transition-colors"
            :class="
              settings.showTranslation
                ? 'border-white/30 bg-white/22 text-white'
                : 'border-white/16 bg-white/10 hover:bg-white/18 text-white/70'
            "
            :title="t('desktop.settings.showTrans')"
            @click="settings.showTranslation = !settings.showTranslation"
          >
            <Icon :icon="iconLanguage" class="w-4 h-4" />
          </button>
          <button
            type="button"
            class="w-9 h-9 rounded-full border backdrop-blur-xl flex items-center justify-center cursor-pointer transition-colors"
            :class="
              desktop.desktopLyricsState.visible
                ? 'border-white/30 bg-white/22 text-white'
                : 'border-white/16 bg-white/10 hover:bg-white/18 text-white/70'
            "
            :title="t('desktop.dock.floatingLyrics')"
            @click="desktop.toggleDesktopLyrics()"
          >
            <Icon :icon="iconBadgeCc" class="w-4 h-4" />
          </button>
          <button
            type="button"
            class="w-9 h-9 rounded-full border backdrop-blur-xl flex items-center justify-center cursor-pointer transition-colors"
            :class="
              stageAudioFxOpen
                ? 'border-white/35 bg-white/24 text-white'
                : 'border-white/16 bg-white/10 hover:bg-white/18 text-white'
            "
            :title="t('desktop.dock.audioFx')"
            @mousedown.stop
            @click.stop="stageAudioFxOpen = !stageAudioFxOpen"
          >
            <Icon :icon="iconAdjustments" class="w-4 h-4" />
          </button>
          <button
            type="button"
            class="w-9 h-9 rounded-full border border-white/16 bg-white/10 hover:bg-white/18 backdrop-blur-xl text-white flex items-center justify-center cursor-pointer transition-colors"
            :title="t('desktop.stage.fullscreen')"
            @click="desktop.runWindowAction('toggleFullscreen')"
          >
            <Icon :icon="desktop.windowState.fullscreen ? iconArrowsMinimize : iconArrowsMaximize" class="w-4 h-4" />
          </button>
        </div>
      </header>

      <!-- Anchored Stage Audio FX Popover (Zero modal overlay!) -->
      <div class="fixed top-[68px] right-7 z-[120]">
        <DesktopAudioFxPopover
          :open="stageAudioFxOpen"
          placement="stage"
          @close="stageAudioFxOpen = false"
        />
      </div>

      <!-- Stage Body (NO inner overflow-hidden so cover aura blur never slices a horizontal line below the 64px HUD!) -->
      <div class="relative z-10 flex-1 min-h-0 flex items-center justify-center">
        <!-- Mode 1: Dual-column Apple Music Studio -->
        <div
          v-if="desktop.immersiveMode === 'studio'"
          class="w-full max-w-[1280px] h-full px-10 pb-8 grid grid-cols-12 gap-12 items-center"
        >
          <div class="col-span-5 flex flex-col items-center justify-center relative">
            <!-- Cover-extracted Luminous Aura Halo pulsing with Rust RMS energy -->
            <div
              class="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-[58%] w-[410px] h-[410px] rounded-full pointer-events-none blur-[76px] transition-all duration-700"
              :style="{
                background: `radial-gradient(circle, var(--stage-accent) 0%, var(--stage-fluid-1) 46%, transparent 74%)`,
                opacity: player.isPlaying ? String((0.36 + Number(player.audioEnergy || 0) * 0.34).toFixed(3)) : '0.18',
                transform: `translate(-50%, -58%) scale(${(1 + Number(player.audioEnergy || 0) * 0.08).toFixed(3)})`,
              }"
            />
            <div
              ref="stageCoverSlotRef"
              class="relative z-10 w-[310px] h-[310px] xl:w-[376px] xl:h-[376px] rounded-[28px] overflow-hidden border border-white/20 bg-white/8 transition-transform duration-500 will-change-transform"
              :class="player.isPlaying ? 'scale-100' : 'scale-[0.94]'"
              :style="{
                boxShadow: `0 32px 84px rgba(0, 0, 0, 0.56), inset 0 1px 0 rgba(255, 255, 255, 0.25), 0 0 46px color-mix(in srgb, var(--stage-accent) 30%, transparent)`,
              }"
            >
              <img v-if="displayedCoverUrl" :src="displayedCoverUrl" alt="" class="w-full h-full object-cover" />
              <div v-else class="w-full h-full flex items-center justify-center text-white/40">
                <Icon :icon="iconMusic" class="w-16 h-16" />
              </div>
            </div>

            <!-- 16-Band Real-Time Rust Audio Spectrum -->
            <div v-if="settings.desktopSpectrumEnabled" class="relative z-10 mt-4 w-full flex justify-center">
              <DesktopSpectrumVisualizer variant="stage" :bar-count="16" />
            </div>

            <div ref="stageMetaSlotRef" class="relative z-10 w-full max-w-[376px] mt-4">
              <div class="flex items-start justify-between gap-3">
                <div class="min-w-0">
                  <h2 class="text-[23px] font-bold tracking-tight truncate m-0 leading-snug">
                    {{ player.currentSong?.title || t('app.fullName') }}
                  </h2>
                  <p class="text-[14.5px] text-white/70 truncate mt-1 mb-0 font-medium">
                    {{ player.currentSong?.artist || '' }}
                  </p>
                </div>
                <button
                  v-if="player.currentSong"
                  type="button"
                  class="w-9 h-9 rounded-full border border-white/12 bg-white/10 hover:bg-white/20 flex items-center justify-center cursor-pointer shrink-0 transition-colors dt-spring-press"
                  :title="player.isCurrentFavorite ? t('desktop.dock.unlike') : t('desktop.dock.like')"
                  @click="player.toggleFavorite(player.currentSong)"
                >
                  <Icon
                    :icon="player.isCurrentFavorite ? iconHeartFilled : iconHeart"
                    class="w-5 h-5"
                    :class="player.isCurrentFavorite ? 'text-[#ff3b6b]' : 'text-white/82'"
                  />
                </button>
              </div>

              <!-- 60fps Draggable Progress Bar -->
              <div class="mt-4">
                <div
                  ref="stageScrubberRef"
                  class="group relative h-5 flex items-center cursor-pointer touch-none"
                  @pointerdown="onScrubDown"
                  @pointermove="onScrubMove"
                  @pointerup="onScrubUp"
                  @pointercancel="onScrubCancel"
                  @pointerleave="hoverRatio = null"
                >
                  <div class="relative w-full h-1.5 group-hover:h-2 rounded-full bg-white/18 overflow-hidden transition-all">
                    <div
                      v-if="climaxSpan"
                      class="absolute top-0 bottom-0 rounded-full pointer-events-none"
                      :style="{
                        left: climaxSpan.leftPct,
                        width: climaxSpan.widthPct,
                        background: 'color-mix(in srgb, var(--stage-accent) 62%, rgba(255, 255, 255, 0.35))',
                        boxShadow: '0 0 10px var(--stage-accent)',
                      }"
                      data-climax-segment
                    />
                    <div
                      class="relative z-[1] h-full rounded-full transition-none"
                      :style="{
                        width: `${(progressRatio * 100).toFixed(3)}%`,
                        background: 'linear-gradient(90deg, var(--stage-accent), #ffffff)',
                        boxShadow: '0 0 10px var(--stage-accent)',
                      }"
                    />
                  </div>
                  <div
                    v-if="climaxSpan"
                    class="absolute top-1/2 -translate-y-1/2 -translate-x-1/2 w-[3px] h-[9px] rounded-full bg-white/90 shadow pointer-events-none"
                    :style="{ left: climaxSpan.leftPct }"
                  />
                  <div
                    v-if="climaxSpan"
                    class="absolute top-1/2 -translate-y-1/2 -translate-x-1/2 w-[3px] h-[9px] rounded-full bg-white/75 pointer-events-none"
                    :style="{ left: climaxSpan.endPct }"
                  />
                  <div
                    class="absolute top-1/2 -translate-y-1/2 -translate-x-1/2 w-3 h-3 rounded-full bg-white shadow transition-opacity pointer-events-none z-[2]"
                    :class="scrubbing ? 'opacity-100 scale-110' : 'opacity-0 group-hover:opacity-100'"
                    :style="{ left: `${(progressRatio * 100).toFixed(3)}%` }"
                  />
                  <div
                    v-if="hoverRatio !== null && durationMs > 0"
                    class="absolute -top-6 -translate-x-1/2 px-2 py-0.5 rounded-md bg-white text-[#10131e] text-[10.5px] font-bold tabular-nums whitespace-nowrap pointer-events-none shadow z-10"
                    :style="{ left: `${(hoverRatio * 100).toFixed(2)}%` }"
                  >
                    {{ hoverScrubTooltip }}
                  </div>
                </div>
                <div class="mt-1.5 flex items-center justify-between text-[11px] tabular-nums text-white/55">
                  <span>{{ formatTime(displayedCurrentMs) }}</span>
                  <button
                    v-if="climaxSpan"
                    type="button"
                    class="h-5.5 px-2.5 rounded-full border border-white/18 bg-white/10 hover:bg-white/20 text-white/90 text-[10.5px] font-semibold inline-flex items-center gap-1 cursor-pointer transition-colors dt-spring-press"
                    :title="t('desktop.climax.tooltip', { start: formatTime(climaxSpan.startMs), end: formatTime(climaxSpan.endMs) })"
                    data-stage-jump-climax-btn
                    @click="player.jumpToClimax()"
                  >
                    <Icon :icon="iconSparkles" class="w-3 h-3" />
                    <span>{{ t('desktop.climax.jump') }} {{ formatTime(climaxSpan.startMs) }}</span>
                  </button>
                  <span>{{ formatTime(durationMs) }}</span>
                </div>
              </div>

              <!-- Transport -->
              <div class="mt-4 flex items-center justify-center gap-7">
                <button
                  type="button"
                  class="w-10 h-10 rounded-full border-0 bg-transparent hover:bg-white/12 text-white flex items-center justify-center cursor-pointer transition-colors dt-spring-press"
                  :title="t('desktop.dock.prev')"
                  @click="player.previous()"
                >
                  <Icon :icon="iconPlayerTrackPrevFilled" class="w-6 h-6" />
                </button>
                <button
                  type="button"
                  class="w-13 h-13 rounded-full border-0 bg-white text-[#10131e] hover:scale-105 active:scale-95 flex items-center justify-center cursor-pointer transition-transform shadow-xl"
                  :title="t('desktop.dock.playPause')"
                  @click="player.togglePlay()"
                >
                  <Icon :icon="player.isPlaying ? iconPlayerPauseFilled : iconPlayerPlayFilled" class="w-6 h-6" />
                </button>
                <button
                  type="button"
                  class="w-10 h-10 rounded-full border-0 bg-transparent hover:bg-white/12 text-white flex items-center justify-center cursor-pointer transition-colors dt-spring-press"
                  :title="t('desktop.dock.next')"
                  @click="player.next()"
                >
                  <Icon :icon="iconPlayerTrackNextFilled" class="w-6 h-6" />
                </button>
              </div>
            </div>
          </div>

          <div ref="stageLyricsColRef" class="col-span-7 h-full py-4 min-h-0">
            <KrcLyricsView
              v-if="stageContentReady"
              :active="desktop.immersiveOpen && desktop.immersiveMode === 'studio'"
              theme="dark"
            />
          </div>
        </div>

        <!-- Mode 2: Spinning Vinyl Record Turntable Stage (EchoMusic / Audiophile Vinyl Showcase) -->
        <div
          v-else-if="desktop.immersiveMode === 'vinyl'"
          class="w-full max-w-[1280px] h-full px-10 pb-8 grid grid-cols-12 gap-12 items-center"
          data-stage-vinyl-view
        >
          <div class="col-span-5 flex flex-col items-center justify-center relative">
            <!-- Luminous Turntable Aura -->
            <div
              class="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-[58%] w-[410px] h-[410px] rounded-full pointer-events-none blur-[80px] transition-all duration-700"
              :style="{
                background: `radial-gradient(circle, var(--stage-accent) 0%, var(--stage-fluid-1) 46%, transparent 74%)`,
                opacity: player.isPlaying ? String((0.32 + Number(player.audioEnergy || 0) * 0.36).toFixed(3)) : '0.16',
              }"
            />

            <!-- Turntable Platter + Metallic Tonearm -->
            <div ref="stageCoverSlotRef" class="relative z-10 w-[332px] h-[332px] xl:w-[374px] xl:h-[374px] flex items-center justify-center">
              <!-- Metallic Tonearm (pivots gracefully onto disc when playing) -->
              <svg
                viewBox="0 0 120 180"
                class="dt-vinyl-tonearm absolute -top-4 -right-2 w-[96px] h-[144px] z-20 pointer-events-none"
                :class="player.isPlaying ? 'is-engaged' : 'is-parked'"
                aria-hidden="true"
              >
                <circle cx="88" cy="24" r="16" fill="rgba(255,255,255,0.16)" stroke="rgba(255,255,255,0.42)" stroke-width="2" />
                <circle cx="88" cy="24" r="6" fill="rgba(255,255,255,0.85)" />
                <path d="M88 24 L74 114 L46 146" fill="none" stroke="url(#tonearmGrad)" stroke-width="5" stroke-linecap="round" stroke-linejoin="round" />
                <rect x="34" y="138" width="16" height="24" rx="4" transform="rotate(38 42 150)" fill="#e2e8f0" stroke="#475569" stroke-width="1.5" />
                <defs>
                  <linearGradient id="tonearmGrad" x1="88" y1="24" x2="46" y2="146" gradientUnits="userSpaceOnUse">
                    <stop offset="0%" stop-color="#f8fafc" />
                    <stop offset="55%" stop-color="#cbd5e1" />
                    <stop offset="100%" stop-color="#94a3b8" />
                  </linearGradient>
                </defs>
              </svg>

              <!-- Outer Glass Rim + Spinning Vinyl Disc -->
              <div class="w-[308px] h-[308px] xl:w-[348px] xl:h-[348px] rounded-full p-2.5 bg-white/10 border border-white/18 backdrop-blur-xl shadow-2xl flex items-center justify-center">
                <div
                  class="dt-vinyl-disc w-full h-full rounded-full flex items-center justify-center relative"
                  :class="player.isPlaying ? 'is-spinning' : 'is-paused'"
                >
                  <!-- Center Album Label -->
                  <div class="w-[56%] h-[56%] rounded-full overflow-hidden border-[3px] border-black/80 shadow-xl relative bg-[#111520]">
                    <img v-if="displayedCoverUrl" :src="displayedCoverUrl" alt="" class="w-full h-full object-cover" />
                    <div v-else class="w-full h-full flex items-center justify-center text-white/40">
                      <Icon :icon="iconMusic" class="w-12 h-12" />
                    </div>
                    <!-- Spindle Center Hole -->
                    <div class="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 w-4 h-4 rounded-full bg-[#0b0d14] border-2 border-white/35 shadow-inner" />
                  </div>
                </div>
              </div>
            </div>

            <div ref="stageMetaSlotRef" class="relative z-10 w-full max-w-[376px] mt-5">
              <div class="flex items-start justify-between gap-3">
                <div class="min-w-0">
                  <h2 class="text-[22px] font-bold tracking-tight truncate m-0 leading-snug">
                    {{ player.currentSong?.title || t('app.fullName') }}
                  </h2>
                  <p class="text-[14px] text-white/70 truncate mt-1 mb-0 font-medium">
                    {{ player.currentSong?.artist || '' }}
                  </p>
                </div>
                <button
                  v-if="player.currentSong"
                  type="button"
                  class="w-9 h-9 rounded-full border border-white/12 bg-white/10 hover:bg-white/20 flex items-center justify-center cursor-pointer shrink-0 transition-colors dt-spring-press"
                  @click="player.toggleFavorite(player.currentSong)"
                >
                  <Icon
                    :icon="player.isCurrentFavorite ? iconHeartFilled : iconHeart"
                    class="w-5 h-5"
                    :class="player.isCurrentFavorite ? 'text-[#ff3b6b]' : 'text-white/82'"
                  />
                </button>
              </div>

              <!-- 60fps Draggable Scrubber -->
              <div class="mt-4">
                <div
                  ref="stageScrubberRef"
                  class="group relative h-5 flex items-center cursor-pointer touch-none"
                  @pointerdown="onScrubDown"
                  @pointermove="onScrubMove"
                  @pointerup="onScrubUp"
                  @pointercancel="onScrubCancel"
                  @pointerleave="hoverRatio = null"
                >
                  <div class="relative w-full h-1.5 group-hover:h-2 rounded-full bg-white/18 overflow-hidden transition-all">
                    <div
                      v-if="climaxSpan"
                      class="absolute top-0 bottom-0 rounded-full pointer-events-none"
                      :style="{
                        left: climaxSpan.leftPct,
                        width: climaxSpan.widthPct,
                        background: 'color-mix(in srgb, var(--stage-accent) 62%, rgba(255, 255, 255, 0.35))',
                      }"
                    />
                    <div
                      class="relative z-[1] h-full rounded-full transition-none"
                      :style="{
                        width: `${(progressRatio * 100).toFixed(3)}%`,
                        background: 'linear-gradient(90deg, var(--stage-accent), #ffffff)',
                      }"
                    />
                  </div>
                </div>
                <div class="mt-1.5 flex items-center justify-between text-[11px] tabular-nums text-white/55">
                  <span>{{ formatTime(displayedCurrentMs) }}</span>
                  <button
                    v-if="climaxSpan"
                    type="button"
                    class="h-5.5 px-2.5 rounded-full border border-white/18 bg-white/10 hover:bg-white/20 text-white/90 text-[10.5px] font-semibold inline-flex items-center gap-1 cursor-pointer"
                    @click="player.jumpToClimax()"
                  >
                    <Icon :icon="iconSparkles" class="w-3 h-3" />
                    <span>{{ t('desktop.climax.jump') }} {{ formatTime(climaxSpan.startMs) }}</span>
                  </button>
                  <span>{{ formatTime(durationMs) }}</span>
                </div>
              </div>

              <!-- Transport -->
              <div class="mt-4 flex items-center justify-center gap-7">
                <button
                  type="button"
                  class="w-10 h-10 rounded-full border-0 bg-transparent hover:bg-white/12 text-white flex items-center justify-center cursor-pointer"
                  @click="player.previous()"
                >
                  <Icon :icon="iconPlayerTrackPrevFilled" class="w-6 h-6" />
                </button>
                <button
                  type="button"
                  class="w-13 h-13 rounded-full border-0 bg-white text-[#10131e] hover:scale-105 active:scale-95 flex items-center justify-center cursor-pointer shadow-xl"
                  @click="player.togglePlay()"
                >
                  <Icon :icon="player.isPlaying ? iconPlayerPauseFilled : iconPlayerPlayFilled" class="w-6 h-6" />
                </button>
                <button
                  type="button"
                  class="w-10 h-10 rounded-full border-0 bg-transparent hover:bg-white/12 text-white flex items-center justify-center cursor-pointer"
                  @click="player.next()"
                >
                  <Icon :icon="iconPlayerTrackNextFilled" class="w-6 h-6" />
                </button>
              </div>
            </div>
          </div>

          <div ref="stageLyricsColRef" class="col-span-7 h-full py-4 min-h-0">
            <KrcLyricsView
              v-if="stageContentReady"
              :active="desktop.immersiveOpen && desktop.immersiveMode === 'vinyl'"
              theme="dark"
            />
          </div>
        </div>

        <!-- Mode 3: Centered Pure Lyrics (Apple Music / Poetry Stage) -->
        <div
          v-else
          class="w-full max-w-[940px] h-full px-8 pb-6 flex flex-col"
        >
          <div class="flex items-center justify-center gap-4 mb-3 shrink-0">
            <div
              ref="stageCoverSlotRef"
              class="w-[64px] h-[64px] rounded-[16px] overflow-hidden border border-white/22 shrink-0 shadow-lg"
              :style="{
                boxShadow: '0 12px 30px rgba(0,0,0,0.44), 0 0 26px color-mix(in srgb, var(--stage-accent) 40%, transparent)',
              }"
            >
              <img v-if="displayedCoverUrl" :src="displayedCoverUrl" alt="" class="w-full h-full object-cover" />
              <div v-else class="w-full h-full flex items-center justify-center text-white/40 bg-white/10">
                <Icon :icon="iconMusic" class="w-6 h-6" />
              </div>
            </div>
            <div ref="stageMetaSlotRef" class="text-left min-w-0 max-w-[460px]">
              <div class="text-[20px] font-bold tracking-tight truncate">{{ player.currentSong?.title }}</div>
              <div class="text-[13.5px] text-white/68 mt-0.5 truncate font-medium">{{ player.currentSong?.artist }}</div>
            </div>
          </div>

          <div v-if="settings.desktopSpectrumEnabled" class="flex justify-center mb-2 shrink-0">
            <DesktopSpectrumVisualizer variant="stage" :bar-count="16" />
          </div>

          <div ref="stageLyricsColRef" class="flex-1 min-h-0">
            <KrcLyricsView
              v-if="stageContentReady"
              :active="desktop.immersiveOpen && desktop.immersiveMode === 'centered'"
              :centered="true"
              theme="dark"
            />
          </div>

          <!-- Centered Stage Floating Glass Transport Capsule -->
          <div
            class="mt-3 mx-auto w-full max-w-[540px] px-5 py-2.5 rounded-full border border-white/16 bg-white/10 backdrop-blur-2xl flex items-center gap-4 shrink-0 transition-opacity duration-500"
            :class="hudVisible ? 'opacity-100' : 'opacity-45 hover:opacity-100'"
          >
            <div class="flex items-center gap-2 shrink-0">
              <button
                type="button"
                class="w-8 h-8 rounded-full border-0 bg-transparent hover:bg-white/14 text-white flex items-center justify-center cursor-pointer transition-colors"
                :title="t('desktop.dock.prev')"
                @click="player.previous()"
              >
                <Icon :icon="iconPlayerTrackPrevFilled" class="w-4 h-4" />
              </button>
              <button
                type="button"
                class="w-9 h-9 rounded-full border-0 bg-white text-[#10131e] hover:scale-105 active:scale-95 flex items-center justify-center cursor-pointer transition-transform shadow"
                :title="t('desktop.dock.playPause')"
                @click="player.togglePlay()"
              >
                <Icon :icon="player.isPlaying ? iconPlayerPauseFilled : iconPlayerPlayFilled" class="w-4 h-4" />
              </button>
              <button
                type="button"
                class="w-8 h-8 rounded-full border-0 bg-transparent hover:bg-white/14 text-white flex items-center justify-center cursor-pointer transition-colors"
                :title="t('desktop.dock.next')"
                @click="player.next()"
              >
                <Icon :icon="iconPlayerTrackNextFilled" class="w-4 h-4" />
              </button>
            </div>

            <span class="text-[11px] tabular-nums text-white/65 shrink-0">{{ formatTime(displayedCurrentMs) }}</span>
            <div
              ref="stageScrubberRef"
              class="group relative flex-1 h-4 flex items-center cursor-pointer touch-none"
              @pointerdown="onScrubDown"
              @pointermove="onScrubMove"
              @pointerup="onScrubUp"
              @pointercancel="onScrubCancel"
              @pointerleave="hoverRatio = null"
            >
              <div class="relative w-full h-1 group-hover:h-1.5 rounded-full bg-white/20 overflow-hidden transition-all">
                <div
                  v-if="climaxSpan"
                  class="absolute top-0 bottom-0 rounded-full pointer-events-none"
                  :style="{
                    left: climaxSpan.leftPct,
                    width: climaxSpan.widthPct,
                    background: 'color-mix(in srgb, var(--stage-accent) 65%, rgba(255,255,255,0.35))',
                  }"
                  data-climax-segment
                />
                <div
                  class="relative z-[1] h-full rounded-full transition-none bg-white"
                  :style="{ width: `${(progressRatio * 100).toFixed(3)}%` }"
                />
              </div>
            </div>
            <span class="text-[11px] tabular-nums text-white/65 shrink-0">{{ formatTime(durationMs) }}</span>
          </div>
        </div>
      </div>
    </div>
  </Transition>
</template>

<style scoped>
.dt-vinyl-disc {
  background:
    radial-gradient(circle at center, rgba(255, 255, 255, 0.08) 0%, rgba(255, 255, 255, 0.02) 32%, transparent 33%),
    repeating-radial-gradient(
      circle at center,
      #141720 0px,
      #141720 2px,
      #0c0e15 3px,
      #1a1e2a 4px
    );
  box-shadow:
    inset 0 0 28px rgba(0, 0, 0, 0.82),
    0 24px 64px rgba(0, 0, 0, 0.62);
  animation: dt-vinyl-rotate 22s linear infinite;
}

.dt-vinyl-disc.is-paused {
  animation-play-state: paused;
}

.dt-vinyl-tonearm {
  transform-origin: 73% 14%;
  transition: transform 520ms cubic-bezier(0.22, 1, 0.36, 1);
  filter: drop-shadow(0 8px 14px rgba(0, 0, 0, 0.48));
}

.dt-vinyl-tonearm.is-engaged {
  transform: rotate(0deg);
}

.dt-vinyl-tonearm.is-parked {
  transform: rotate(-28deg);
}

@keyframes dt-vinyl-rotate {
  from {
    transform: rotate(0deg);
  }
  to {
    transform: rotate(360deg);
  }
}
</style>
