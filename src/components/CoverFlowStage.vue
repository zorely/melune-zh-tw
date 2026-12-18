<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue';
import { Icon } from '@iconify/vue';
import iconMusic from '@iconify/icons-tabler/music';
import iconPlayerPlayFilled from '@iconify/icons-tabler/player-play-filled';
import iconPlayerPauseFilled from '@iconify/icons-tabler/player-pause-filled';
import iconPlayerTrackNextFilled from '@iconify/icons-tabler/player-track-next-filled';
import iconPlayerTrackPrevFilled from '@iconify/icons-tabler/player-track-prev-filled';
import iconHeart from '@iconify/icons-tabler/heart';
import iconHeartFilled from '@iconify/icons-tabler/heart-filled';
import iconRepeat from '@iconify/icons-tabler/repeat';
import iconRepeatOnce from '@iconify/icons-tabler/repeat-once';
import iconArrowsShuffle from '@iconify/icons-tabler/arrows-shuffle';
import type { MeluneLandscapeStageOptions } from '@/services/plugins/types';
import {
  computeCoverFlowCanvasCard,
  stepCriticallyDampedSpring,
  type CoverFlowProjectionOptions,
} from '@/utils/heroMorph';
import { usePlayerStore } from '@/stores/player';
import { useSettingsStore } from '@/stores/settings';
import { isLocalSong } from '@/services/playback/localOfflineGuard';
import MotionCover from './MotionCover.vue';
import { MOTION_COVER_PRIORITY } from '@/utils/motionCover';
import HrBadge from './HrBadge.vue';
import DolbyAtmosBadge from './DolbyAtmosBadge.vue';
import MarqueeTitle from './MarqueeTitle.vue';
import TitleMarkerBadges from './TitleMarkerBadges.vue';
import { atmosBadgeLabel, formatSpecLabel, titleBadgeKind } from '@/services/playback/hiResBadge';
import {
  lyricSubMode,
  lyricSubModeLabel,
  nextLyricSubSettings,
  pickLyricSubLine,
} from '@/services/playback/lyricSubLine';
import { useI18n } from '@/i18n';
import { echoSystem } from '@/native/echoSystem';
import {
  animatedArtworkVersion,
  ensureAnimatedArtworkLoaded,
  motionCoverPairForSong,
  pickMotionCoverSrc,
} from '@/services/animatedArtwork/animatedArtwork';

const props = defineProps<{
  active: boolean;
  stageOptions?: MeluneLandscapeStageOptions;
}>();

const player = usePlayerStore();
const settings = useSettingsStore();
const { t } = useI18n();

const stageRef = ref<HTMLElement | null>(null);
const centerIndex = ref(Math.max(0, player.currentIndex));
const cardSizePx = ref(200);
const controlsVisible = ref(true);
let controlsHideTimer: ReturnType<typeof setTimeout> | null = null;

function clearControlsTimer() {
  if (controlsHideTimer) {
    clearTimeout(controlsHideTimer);
    controlsHideTimer = null;
  }
}

function scheduleControlsAutoHide() {
  clearControlsTimer();
  if (!props.active || !player.isPlaying || isDragging) return;
  controlsHideTimer = setTimeout(() => {
    if (props.active && player.isPlaying && !isDragging) {
      controlsVisible.value = false;
    }
  }, 3500);
}

function wakeControls(autoHide = true) {
  controlsVisible.value = true;
  if (autoHide) scheduleControlsAutoHide();
  else clearControlsTimer();
}

// Title-slot badge (v2.8.1): ADM > HR > HiFi > AAC after the title.
const focusedQualityBadge = computed(() =>
  isFocusedCurrent.value
    ? titleBadgeKind(player.displayAudioSpec, player.currentSong)
    : null,
);
const focusedSpecLabel = computed(() =>
  isFocusedCurrent.value ? formatSpecLabel(player.displayAudioSpec) : '',
);
// v2.6.3: Atmos in the same title slot, before HR/HiFi (side by side).
const focusedIsAtmos = computed(
  () =>
    isFocusedCurrent.value &&
    Boolean(atmosBadgeLabel(player.currentSong, player.displayAudioSpec)),
);

// v2.8.2 第 6 條：3D 封面牆歌詞面板——目前行下方顯示翻譯或羅馬拼音
// （有資料才顯示），切換寫回歌詞頁共用設定，兩邊同步。
const coverFlowLyric = computed(() => {
  if (!props.active || !isFocusedCurrent.value) return null;
  const lines = player.lyrics.lines;
  if (!lines.length) return null;
  const tMs = Math.max(0, player.currentTimeMs + 120);
  let idx = -1;
  for (let i = 0; i < lines.length; i += 1) {
    if (lines[i].startMs <= tMs) idx = i;
    else break;
  }
  if (idx < 0 || !lines[idx].text) return null;
  return {
    text: lines[idx].text,
    sub: pickLyricSubLine(lines[idx], settings),
  };
});
const lyricSubToggleVisible = computed(
  () =>
    isFocusedCurrent.value &&
    Boolean(player.lyrics.hasTranslation || player.lyrics.hasRomanization),
);
const lyricSubLabel = computed(() => lyricSubModeLabel(lyricSubMode(settings)));
function cycleLyricSub() {
  const next = nextLyricSubSettings(settings);
  settings.showTranslation = next.showTranslation;
  settings.showRomanization = next.showRomanization;
  echoSystem.haptic('selection');
  wakeControls(true);
}

// v2.5: the centred card plays its album motion cover (one native
// overlay, centre only, so the 3D wall stays cheap). Active only while
// the card is settled at centre; the overlay rect tracks the card.
void ensureAnimatedArtworkLoaded();
function centerMotionSrc(song: (typeof player.queue)[number]): string {
  void animatedArtworkVersion.value;
  if (!settings.motionCoverEnabled || !song || !isLocalSong(song)) return '';
  // 3D 封面牆方形卡用 square；本地影片優先，沒有才用抓取快取。
  return pickMotionCoverSrc(
    motionCoverPairForSong(song, settings.animatedArtworkEnabled),
    'square',
  );
}

const CARD_FALLBACK_COLORS: readonly string[] = [
  '#232b42',
  '#35223e',
  '#1d3533',
  '#3d232b',
  '#272c46',
  '#352d22',
];

const playModeIcon = computed(() => {
  if (player.playMode === 'shuffle') return iconArrowsShuffle;
  if (player.playMode === 'repeat-one') return iconRepeatOnce;
  return iconRepeat;
});

const playModeLabel = computed(() => {
  if (player.playMode === 'shuffle') return t('np.mode.shuffle');
  if (player.playMode === 'repeat-one') return t('np.mode.repeatOne');
  if (player.playMode === 'fm') return t('np.mode.fm');
  return t('np.mode.sequence');
});

const maxIndex = computed(() => Math.max(0, player.queue.length - 1));

const focusedSong = computed(() => {
  const idx = centerIndex.value;
  return idx >= 0 && idx < player.queue.length ? player.queue[idx] : null;
});

const isFocusedCurrent = computed(() => centerIndex.value === player.currentIndex);

const projectionTuning = computed<CoverFlowProjectionOptions>(() => {
  const compactSpread = props.stageOptions?.coverFlowSpread === 'compact';
  return compactSpread
    ? { spreadRatio: 0.72, outerStepRatio: 0.36, baseTiltDeg: 18, maxTiltDeg: 32 }
    : { spreadRatio: 0.84, outerStepRatio: 0.46, baseTiltDeg: 18, maxTiltDeg: 32 };
});

// Bounded center ± 8 window so DOM nodes & decoded cover <img> elements stay stable during pan
const visibleDeckSlots = computed(() => {
  const total = player.queue.length;
  if (!total) return [];
  const center = Math.max(0, Math.min(total - 1, centerIndex.value));
  const start = Math.max(0, center - 8);
  const end = Math.min(total - 1, center + 8);
  const list: Array<{ index: number; song: (typeof player.queue)[number]; fallbackColor: string }> = [];
  for (let i = start; i <= end; i += 1) {
    const song = player.queue[i];
    if (!song) continue;
    list.push({
      index: i,
      song,
      fallbackColor: CARD_FALLBACK_COLORS[i % CARD_FALLBACK_COLORS.length],
    });
  }
  return list;
});

const slotElByIndex = new Map<number, HTMLElement>();
const tiltElByIndex = new Map<number, HTMLElement>();
const shadeLElByIndex = new Map<number, HTMLElement>();
const shadeRElByIndex = new Map<number, HTMLElement>();
const rimElByIndex = new Map<number, HTMLElement>();
const lastZByIndex = new Map<number, number>();

function applySingleCardTransform(
  idx: number,
  el: HTMLElement,
  cx = stageW * 0.5,
  cy = stageH * 0.49,
  opts = projectionTuning.value,
) {
  const offset = idx - scrollPos;
  const g = computeCoverFlowCanvasCard(offset, cardSize, cx, cy, opts);
  const txPx = g.cx - cx;
  const angleDeg = (g.angleRad * 180) / Math.PI;
  const yawDeg = offset < 0 ? angleDeg : offset > 0 ? -angleDeg : 0;

  if (lastZByIndex.get(idx) !== g.zOrder) {
    lastZByIndex.set(idx, g.zOrder);
    el.style.zIndex = String(g.zOrder);
  }

  if (g.alpha <= 0.01) {
    el.style.opacity = '0';
    el.style.pointerEvents = 'none';
    el.style.transform = `translate3d(${txPx.toFixed(1)}px, 0, 0) scale(0.5)`;
    return;
  }

  el.style.opacity = g.alpha >= 0.995 ? '1' : g.alpha.toFixed(3);
  el.style.pointerEvents = 'auto';
  // Outer slot carries ONLY flat 2D transform + cached z-index; inner .cf-tilt isolates 3D perspective
  el.style.transform = `translate3d(${txPx.toFixed(2)}px, 0, 0) scale(${g.scale.toFixed(4)})`;

  const tiltEl = tiltElByIndex.get(idx);
  if (tiltEl) {
    // Center hero card stays 100% flat (zero perspective distortion / WebView shimmer)
    tiltEl.style.transform =
      Math.abs(yawDeg) < 0.25 ? 'none' : `perspective(920px) rotateY(${yawDeg.toFixed(2)}deg)`;
  }

  const shadeL = shadeLElByIndex.get(idx);
  const shadeR = shadeRElByIndex.get(idx);
  const shadeStr = g.shadeAlpha <= 0.01 ? '0' : g.shadeAlpha.toFixed(3);
  if (shadeL) shadeL.style.opacity = offset < -0.02 ? shadeStr : '0';
  if (shadeR) shadeR.style.opacity = offset > 0.02 ? shadeStr : '0';

  const rimEl = rimElByIndex.get(idx);
  if (rimEl) {
    const isCenter = idx === centerIndex.value;
    if (rimEl.classList.contains('is-center') !== isCenter) {
      rimEl.classList.toggle('is-center', isCenter);
    }
  }
}

function syncCardDomCache() {
  slotElByIndex.clear();
  tiltElByIndex.clear();
  shadeLElByIndex.clear();
  shadeRElByIndex.clear();
  rimElByIndex.clear();
  const deck = stageRef.value;
  if (!deck) return;
  const nodes = deck.querySelectorAll<HTMLElement>('[data-cf-index]');
  for (let i = 0; i < nodes.length; i += 1) {
    const el = nodes[i];
    const rawIdx = el.getAttribute('data-cf-index');
    const idx = rawIdx !== null ? Number(rawIdx) : NaN;
    if (!Number.isFinite(idx)) continue;
    slotElByIndex.set(idx, el);
    const tilt = el.querySelector<HTMLElement>('[data-cf-tilt]');
    const shadeL = el.querySelector<HTMLElement>('[data-cf-shade-l]');
    const shadeR = el.querySelector<HTMLElement>('[data-cf-shade-r]');
    const rim = el.querySelector<HTMLElement>('[data-cf-rim]');
    if (tilt) tiltElByIndex.set(idx, tilt);
    if (shadeL) shadeLElByIndex.set(idx, shadeL);
    if (shadeR) shadeRElByIndex.set(idx, shadeR);
    if (rim) rimElByIndex.set(idx, rim);
  }
  const activeKeys = new Set(slotElByIndex.keys());
  lastZByIndex.forEach((_v, k) => {
    if (!activeKeys.has(k)) lastZByIndex.delete(k);
  });
}

// ---- Flattened 2-Layer GPU Perspective Deck Physics (ZERO center-flash, ZERO gradient repaint!) ----
let stageW = 760;
let stageH = 260;
let cardSize = 200;
let scrollPos = Math.max(0, player.currentIndex);
let velocity = 0;
let animTarget: number | null = null;
let isDragging = false;
let didDragMove = false;
let dragStartX = 0;
let dragStartScroll = 0;
let lastDragX = 0;
let lastDragTime = 0;
let activePointerId = -1;
let rafId = 0;
let lastRafNow = 0;
let dirty = true;
let lastHapticIdx = Math.max(0, player.currentIndex);

function resolveCardSizePx(w: number, h: number): number {
  const scalePreset = props.stageOptions?.coverFlowScale;
  const maxPx = scalePreset === 'compact' ? 248 : 300;
  const ratioH = scalePreset === 'compact' ? 0.68 : 0.78;
  const ratioW = scalePreset === 'compact' ? 0.30 : 0.35;
  return Math.round(Math.max(156, Math.min(maxPx, (h - 24) * ratioH, w * ratioW)));
}

function applyDeckTransforms() {
  if (stageW <= 0 || stageH <= 0 || slotElByIndex.size === 0) return;
  const cx = stageW * 0.5;
  const cy = stageH * 0.49;
  const opts = projectionTuning.value;

  slotElByIndex.forEach((el, idx) => {
    applySingleCardTransform(idx, el, cx, cy, opts);
  });
}

function measureStage() {
  const el = stageRef.value;
  if (!el) return;
  const rect = el.getBoundingClientRect();
  const w = Math.round(rect.width || el.clientWidth);
  const h = Math.round(rect.height || el.clientHeight);
  if (w < 120 || h < 80) return;
  stageW = w;
  stageH = h;
  cardSize = resolveCardSizePx(w, h);
  cardSizePx.value = cardSize;
  markDirty();
}

function syncCenterDetent() {
  const rounded = Math.max(0, Math.min(maxIndex.value, Math.round(scrollPos)));
  if (rounded !== centerIndex.value) {
    centerIndex.value = rounded;
    if (rounded !== lastHapticIdx) {
      lastHapticIdx = rounded;
      echoSystem.haptic('selection');
    }
    void nextTick(() => applyDeckTransforms());
  }
}

function markDirty() {
  dirty = true;
  ensureRaf();
}

function stopAnim() {
  if (rafId) {
    cancelAnimationFrame(rafId);
    rafId = 0;
  }
  lastRafNow = 0;
  animTarget = null;
  velocity = 0;
}

function ensureRaf() {
  if (!props.active || rafId) return;
  lastRafNow = performance.now();
  rafId = requestAnimationFrame(stepFrame);
}

function stepFrame(now: number) {
  rafId = 0;
  if (!props.active) return;

  const dt = lastRafNow > 0 ? Math.min(0.05, Math.max(0.001, (now - lastRafNow) / 1000)) : 1 / 120;
  lastRafNow = now;
  let needMore = false;

  if (animTarget !== null && !isDragging) {
    const step = stepCriticallyDampedSpring(scrollPos, animTarget, velocity, dt, 13.5, 0.004, 0.04);
    scrollPos = step.position;
    velocity = step.velocity;
    syncCenterDetent();
    dirty = true;
    if (step.settled) {
      scrollPos = animTarget;
      syncCenterDetent();
      animTarget = null;
      velocity = 0;
    } else {
      needMore = true;
    }
  }

  // Zero idle redraws: RAF halts completely when spring has settled & user is not dragging!
  if (dirty) {
    applyDeckTransforms();
    dirty = false;
  }

  if (needMore) {
    rafId = requestAnimationFrame(stepFrame);
  }
}

function springToIndex(targetIdx: number, initialVelocity = 0) {
  const clamped = Math.max(0, Math.min(maxIndex.value, Math.round(targetIdx)));
  animTarget = clamped;
  velocity = initialVelocity;
  ensureRaf();
}

function onPointerDown(e: PointerEvent) {
  if (!props.active || !player.queue.length || (e.button !== 0 && e.pointerType === 'mouse')) return;
  e.stopPropagation();
  wakeControls(false);
  animTarget = null;
  velocity = 0;
  activePointerId = e.pointerId;
  isDragging = true;
  didDragMove = false;
  dragStartX = e.clientX;
  dragStartScroll = scrollPos;
  lastDragX = e.clientX;
  lastDragTime = performance.now();
  try {
    stageRef.value?.setPointerCapture(e.pointerId);
  } catch {
    // ignore synthetic pointer capture
  }
}

function onPointerMove(e: PointerEvent) {
  if (!isDragging || e.pointerId !== activePointerId) return;
  const dx = e.clientX - dragStartX;
  if (Math.abs(dx) > 7) didDragMove = true;
  const stepPx = Math.max(88, cardSize * 0.76);
  let nextScroll = dragStartScroll - dx / stepPx;
  if (nextScroll < 0) nextScroll = nextScroll * 0.26;
  else if (nextScroll > maxIndex.value) nextScroll = maxIndex.value + (nextScroll - maxIndex.value) * 0.26;

  const now = performance.now();
  const dtMs = Math.max(4, now - lastDragTime);
  velocity = (-(e.clientX - lastDragX) / stepPx / dtMs) * 1000;
  lastDragX = e.clientX;
  lastDragTime = now;
  scrollPos = nextScroll;
  syncCenterDetent();
  markDirty();
}

function handleCardOrStageTap(targetIdx: number | null) {
  if (targetIdx === null) {
    if (controlsVisible.value && player.isPlaying) {
      clearControlsTimer();
      controlsVisible.value = false;
    } else {
      wakeControls(true);
    }
    return;
  }

  if (Math.abs(targetIdx - scrollPos) > 0.35) {
    echoSystem.haptic('selection');
    springToIndex(targetIdx);
    wakeControls(true);
    return;
  }
  wakeControls(true);
  if (targetIdx === player.currentIndex) {
    void player.togglePlay();
  } else {
    echoSystem.haptic('medium');
    void player.playQueue(player.queue, targetIdx);
  }
}

function onPointerUp(e: PointerEvent) {
  if (e.pointerId !== activePointerId) return;
  isDragging = false;
  activePointerId = -1;
  try {
    stageRef.value?.releasePointerCapture(e.pointerId);
  } catch {
    // ignore
  }

  if (didDragMove) {
    const projected = scrollPos + Math.max(-5, Math.min(5, velocity * 0.24));
    springToIndex(projected, Math.max(-16, Math.min(16, velocity * 0.5)));
    wakeControls(true);
    return;
  }

  // Hit-test topmost card under release coordinates (respects pointer capture redirect)
  const hitEl = typeof document !== 'undefined' ? document.elementFromPoint(e.clientX, e.clientY) : null;
  const cardNode = hitEl?.closest?.('[data-cf-index]') as HTMLElement | null;
  const rawIdx = cardNode?.getAttribute('data-cf-index');
  const targetIdx = rawIdx !== null && rawIdx !== undefined ? Number(rawIdx) : null;
  handleCardOrStageTap(Number.isFinite(targetIdx as number) ? targetIdx : null);
}

function onWheel(e: WheelEvent) {
  if (!player.queue.length) return;
  const delta = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
  if (Math.abs(delta) < 4) return;
  wakeControls(true);
  springToIndex(Math.round(scrollPos) + (delta > 0 ? 1 : -1));
}

function playFocusedTrack() {
  wakeControls(true);
  const idx = centerIndex.value;
  if (idx < 0 || idx >= player.queue.length) return;
  if (idx === player.currentIndex) {
    void player.togglePlay();
  } else {
    echoSystem.haptic('medium');
    void player.playQueue(player.queue, idx);
  }
}

watch(
  () => player.currentIndex,
  (nextIdx) => {
    if (nextIdx >= 0 && !isDragging) {
      if (props.active) {
        springToIndex(nextIdx);
        wakeControls(true);
      } else {
        scrollPos = nextIdx;
        centerIndex.value = nextIdx;
        lastHapticIdx = nextIdx;
      }
    }
  },
);

watch(
  () => props.active,
  (isAct) => {
    if (isAct) {
      if (player.currentIndex >= 0 && !isDragging) {
        stopAnim();
        scrollPos = player.currentIndex;
        centerIndex.value = player.currentIndex;
        lastHapticIdx = player.currentIndex;
      }
      measureStage();
      void nextTick(() => {
        syncCardDomCache();
        applyDeckTransforms();
      });
      wakeControls(player.isPlaying);
    } else {
      stopAnim();
      clearControlsTimer();
    }
  },
  { immediate: true },
);

watch(
  () => player.queue.length,
  (len) => {
    const safeMax = Math.max(0, len - 1);
    if (scrollPos > safeMax) {
      scrollPos = safeMax;
      centerIndex.value = safeMax;
    }
    if (props.active) {
      void nextTick(() => applyDeckTransforms());
    }
  },
);

watch(
  () => player.isPlaying,
  (playingNow) => {
    if (props.active) {
      wakeControls(Boolean(playingNow));
    }
  },
);

watch(
  () => [props.stageOptions?.coverFlowScale, props.stageOptions?.coverFlowSpread],
  () => {
    if (props.active) {
      measureStage();
      void nextTick(() => applyDeckTransforms());
    }
  },
);

watch(
  visibleDeckSlots,
  () => {
    void nextTick(() => {
      syncCardDomCache();
      if (props.active) {
        applyDeckTransforms();
      }
    });
  },
);

let resizeObs: ResizeObserver | null = null;
onMounted(() => {
  syncCardDomCache();
  measureStage();
  if (typeof ResizeObserver !== 'undefined' && stageRef.value) {
    resizeObs = new ResizeObserver(() => measureStage());
    resizeObs.observe(stageRef.value);
  }
  if (props.active) {
    void nextTick(() => {
      syncCardDomCache();
      applyDeckTransforms();
    });
    wakeControls(player.isPlaying);
  }
});

onUnmounted(() => {
  stopAnim();
  clearControlsTimer();
  resizeObs?.disconnect();
  resizeObs = null;
  slotElByIndex.clear();
  tiltElByIndex.clear();
  shadeLElByIndex.clear();
  shadeRElByIndex.clear();
  rimElByIndex.clear();
  lastZByIndex.clear();
});
</script>

<template>
  <div class="cf-root" data-coverflow-stage>
    <!-- Pure GPU Flat 17-Slot 3D Card Deck (Zero 2D Slice Jitter, Zero Idle Redraws!) -->
    <div
      ref="stageRef"
      class="cf-stage"
      data-coverflow-deck
      @wheel.passive="onWheel"
      @pointerdown="onPointerDown"
      @pointermove="onPointerMove"
      @pointerup="onPointerUp"
      @pointercancel="onPointerUp"
    >
      <div
        v-for="slot in visibleDeckSlots"
        :key="slot.index"
        :data-cf-index="slot.index"
        class="cf-slot"
        :style="{
          width: `${cardSizePx}px`,
          height: `${cardSizePx}px`,
          marginLeft: `${-cardSizePx * 0.5}px`,
          marginTop: `${-cardSizePx * 0.5}px`,
        }"
      >
        <div
          data-cf-tilt
          class="cf-tilt"
          :style="{ background: slot.fallbackColor }"
        >
          <!-- v2.6.3: centre card gets a blurred extension fill behind
               the aspect-fit artwork; side cards letterbox on their
               fallback colour. Artwork is never cropped. -->
          <img
            v-if="slot.song.coverUrl && slot.index === centerIndex"
            :src="slot.song.coverUrl"
            alt=""
            aria-hidden="true"
            decoding="async"
            referrerpolicy="no-referrer"
            draggable="false"
            class="cf-card-blur-fill"
            data-coverflow-art-blur-fill
          />
          <img
            v-if="slot.song.coverUrl"
            :src="slot.song.coverUrl"
            :alt="slot.song.title"
            decoding="async"
            referrerpolicy="no-referrer"
            draggable="false"
            class="cf-card-img"
          />
          <div v-else class="cf-card-fallback">
            <Icon :icon="iconMusic" class="w-14 h-14 text-white/35" />
          </div>

          <MotionCover
            v-if="slot.index === centerIndex && centerMotionSrc(slot.song)"
            :src="centerMotionSrc(slot.song)"
            :active="active"
            :priority="MOTION_COVER_PRIORITY.nowPlaying - 10"
            data-coverflow-motion-cover
          />
          <div data-cf-shade-l class="cf-shade-l" />
          <div data-cf-shade-r class="cf-shade-r" />
          <div data-cf-rim class="cf-card-rim" />
        </div>

        <!-- Outside 3D perspective & overflow-hidden so Android GPU never re-rasters card corners every frame -->
        <div
          v-if="slot.index === player.currentIndex && slot.index === centerIndex"
          class="cf-eq-badge"
          :class="{ 'is-paused': !player.isPlaying }"
        >
          <span class="cf-eq-bar cf-eq-1" />
          <span class="cf-eq-bar cf-eq-2" />
          <span class="cf-eq-bar cf-eq-3" />
        </div>
      </div>
    </div>

    <!-- Compact Centered Track Metadata + Auto-Hiding Floating Glass Controls -->
    <div v-if="focusedSong" class="cf-bottom-bar" @touchstart.stop>
      <div class="cf-meta-block">
        <div class="title-badge-row is-centered text-white" data-title-badge-row="coverflow">
          <MarqueeTitle
            :text="player.displayTextOf(focusedSong.title)"
            class="title-badge-row__title text-[19px] font-bold text-white leading-tight"
            data-coverflow-title-marquee
          />
          <DolbyAtmosBadge
            v-if="focusedIsAtmos"
            class="shrink-0 text-white"
            data-coverflow-atmos-badge
          />
          <HrBadge
            v-if="focusedQualityBadge"
            class="shrink-0"
            :kind="focusedQualityBadge"
            data-coverflow-quality-badge
          />
          <TitleMarkerBadges v-if="isFocusedCurrent" :song="focusedSong" />
        </div>
        <div class="text-[13.5px] text-white/68 truncate mt-1 leading-tight">
          {{ player.displayTextOf(focusedSong.artist) }}
          <span v-if="focusedSong.album" class="opacity-70"> · {{ player.displayTextOf(focusedSong.album) }}</span>
          <span class="opacity-55 ml-2 tabular-nums">{{ centerIndex + 1 }} / {{ player.queue.length }}</span>
        </div>
        <div
          v-if="focusedSpecLabel"
          class="text-[12px] font-medium text-white/55 tabular-nums mt-0.5 leading-tight"
          data-coverflow-spec-label
        >
          {{ focusedSpecLabel }}
        </div>
      </div>

      <div
        v-if="coverFlowLyric"
        class="cf-lyric-panel"
        data-coverflow-lyric-panel
      >
        <div class="cf-lyric-line" data-coverflow-lyric-line>{{ coverFlowLyric.text }}</div>
        <div
          v-if="coverFlowLyric.sub"
          class="cf-lyric-sub"
          :data-coverflow-lyric-sub="coverFlowLyric.sub.kind"
        >
          {{ coverFlowLyric.sub.text }}
        </div>
        <button
          v-if="lyricSubToggleVisible"
          type="button"
          class="cf-lyric-sub-toggle am-tap"
          :aria-label="t('player.toggleRomanization')"
          data-coverflow-lyric-sub-toggle
          @click="cycleLyricSub"
        >
          {{ lyricSubLabel }}
        </button>
      </div>

      <div class="cf-controls-row mt-2" :class="{ 'is-idle-hidden': !controlsVisible }" data-coverflow-controls>
        <button
          type="button"
          class="cf-icon-btn am-tap"
          :aria-label="t('song.favorite')"
          @click="wakeControls(true); player.currentSong && player.toggleFavorite(player.currentSong)"
        >
          <Icon
            :icon="player.isCurrentFavorite ? iconHeartFilled : iconHeart"
            class="w-4.5 h-4.5"
            :class="player.isCurrentFavorite ? 'text-[#ff375f]' : 'text-white/85'"
          />
        </button>

        <button
          type="button"
          class="cf-icon-btn am-tap ml-2.5"
          aria-label="上一首"
          @click="wakeControls(true); player.previous(true)"
        >
          <Icon :icon="iconPlayerTrackPrevFilled" class="w-5.5 h-5.5 text-white" />
        </button>

        <button
          type="button"
          class="cf-primary-btn am-tap ml-2.5"
          @click="playFocusedTrack"
        >
          <Icon
            :icon="isFocusedCurrent && player.isPlaying ? iconPlayerPauseFilled : iconPlayerPlayFilled"
            class="w-5.5 h-5.5"
          />
          <span v-if="!isFocusedCurrent" class="text-[11.5px] font-semibold pr-1 ml-1">
            {{ t('common.play') }}
          </span>
        </button>

        <button
          type="button"
          class="cf-icon-btn am-tap ml-2.5"
          aria-label="下一首"
          @click="wakeControls(true); player.next()"
        >
          <Icon :icon="iconPlayerTrackNextFilled" class="w-5.5 h-5.5 text-white" />
        </button>

        <button
          type="button"
          class="cf-icon-btn am-tap ml-2.5"
          :aria-label="playModeLabel"
          data-coverflow-playmode-btn
          @click="wakeControls(true); player.cyclePlayMode()"
        >
          <Icon :icon="playModeIcon" class="w-4.5 h-4.5 text-white/85" />
        </button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.cf-root {
  position: relative;
  width: 100%;
  height: 100%;
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  padding: max(var(--safe-top), 32px) max(var(--safe-right), 18px) max(var(--safe-bottom), 14px) max(var(--safe-left), 18px);
  overflow: hidden;
  user-select: none;
}

.cf-stage {
  position: relative;
  flex: 1;
  min-height: 0;
  width: 100%;
  overflow: hidden;
  touch-action: none;
  cursor: grab;
}

.cf-stage:active {
  cursor: grabbing;
}

.cf-slot {
  position: absolute;
  left: 50%;
  top: 49%;
  opacity: 0;
  pointer-events: none;
  contain: layout style paint;
  isolation: isolate;
  transform-origin: center center;
}

.cf-tilt {
  position: relative;
  width: 100%;
  height: 100%;
  border-radius: 16px;
  overflow: hidden;
  backface-visibility: hidden;
  transform-origin: center center;
}

.cf-card-img {
  position: relative;
  display: block;
  width: 100%;
  height: 100%;
  object-fit: contain;
  pointer-events: none;
}

.cf-card-blur-fill {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  object-fit: cover;
  filter: blur(28px) saturate(160%) brightness(0.72);
  transform: scale(1.18);
  pointer-events: none;
}

.cf-card-fallback {
  width: 100%;
  height: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
}

.cf-shade-l,
.cf-shade-r {
  position: absolute;
  top: 0;
  right: 0;
  bottom: 0;
  left: 0;
  pointer-events: none;
  opacity: 0;
}

.cf-shade-l {
  background: linear-gradient(90deg, rgba(6, 8, 16, 0.90) 0%, rgba(6, 8, 16, 0.16) 100%);
}

.cf-shade-r {
  background: linear-gradient(270deg, rgba(6, 8, 16, 0.90) 0%, rgba(6, 8, 16, 0.16) 100%);
}

.cf-card-rim {
  position: absolute;
  top: 0;
  right: 0;
  bottom: 0;
  left: 0;
  border-radius: 16px;
  border: 1px solid rgba(255, 255, 255, 0.20);
  pointer-events: none;
}

.cf-card-rim.is-center {
  border-color: rgba(255, 255, 255, 0.42);
}

.cf-eq-badge {
  position: absolute;
  right: 8%;
  bottom: 8%;
  z-index: 4;
  width: 28px;
  height: 28px;
  border-radius: 50%;
  background: rgba(18, 22, 32, 0.72);
  border: 0.8px solid rgba(255, 255, 255, 0.24);
  display: flex;
  align-items: flex-end;
  justify-content: center;
  padding-bottom: 8px;
  pointer-events: none;
}

.cf-eq-bar {
  display: block;
  width: 2.4px;
  height: 11px;
  margin: 0 1.1px;
  border-radius: 1.2px;
  background: #ffffff;
  transform-origin: bottom center;
  animation: cf-eq-pulse 0.76s ease-in-out infinite alternate;
}

.cf-eq-2 {
  animation-delay: 0.24s;
}

.cf-eq-3 {
  animation-delay: 0.46s;
}

.cf-eq-badge.is-paused .cf-eq-bar {
  animation-play-state: paused;
  transform: scaleY(0.45);
}

.cf-eq-badge.is-paused .cf-eq-2 {
  transform: scaleY(0.72);
}

@keyframes cf-eq-pulse {
  0% {
    transform: scaleY(0.32);
  }
  100% {
    transform: scaleY(1);
  }
}

.cf-bottom-bar {
  position: relative;
  z-index: 20;
  transform: translate3d(0, 0, 0);
  flex-shrink: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  padding: 2px 12px 0;
}

.cf-meta-block {
  text-align: center;
  width: min(88vw, 720px);
}

/* v2.8.2 歌詞面板：目前行＋翻譯／羅馬拼音副行，切換鈕在右側 */
.cf-lyric-panel {
  position: relative;
  width: min(88vw, 720px);
  margin-top: 8px;
  padding: 8px 44px 8px 16px;
  border-radius: 16px;
  background: rgba(10, 12, 22, 0.42);
  border: 0.5px solid rgba(255, 255, 255, 0.14);
  text-align: center;
}
.cf-lyric-line {
  font-size: 16px;
  font-weight: 700;
  line-height: 1.35;
  color: rgba(255, 255, 255, 0.96);
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}
.cf-lyric-sub {
  margin-top: 2px;
  font-size: 13px;
  font-weight: 500;
  line-height: 1.35;
  color: rgba(255, 255, 255, 0.66);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.cf-lyric-sub-toggle {
  position: absolute;
  right: 8px;
  top: 50%;
  transform: translateY(-50%);
  width: 30px;
  height: 30px;
  border-radius: 50%;
  border: 0.5px solid rgba(255, 255, 255, 0.28);
  background: rgba(255, 255, 255, 0.12);
  color: #ffffff;
  font-size: 12px;
  font-weight: 700;
  display: flex;
  align-items: center;
  justify-content: center;
}

.cf-controls-row {
  display: inline-flex;
  align-items: center;
  padding: 6px 16px;
  border-radius: 999px;
  background: linear-gradient(180deg, rgba(255, 255, 255, 0.16) 0%, rgba(255, 255, 255, 0.08) 100%);
  border: 0.5px solid rgba(255, 255, 255, 0.20);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.24), 0 8px 22px rgba(0, 0, 0, 0.24);
  opacity: 1;
  transform: translate3d(0, 0, 0);
  transition: opacity 280ms ease, transform 280ms cubic-bezier(0.22, 1, 0.36, 1);
}

.cf-controls-row.is-idle-hidden {
  opacity: 0;
  transform: translate3d(0, 10px, 0);
  pointer-events: none;
}

.cf-icon-btn {
  width: 40px;
  height: 40px;
  border-radius: 50%;
  border: 0;
  background: transparent;
  display: flex;
  align-items: center;
  justify-content: center;
}

.cf-primary-btn {
  min-width: 48px;
  height: 48px;
  padding: 0 10px;
  border-radius: 999px;
  border: 0;
  background: rgba(255, 255, 255, 0.94);
  color: #111116;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  box-shadow: 0 4px 14px rgba(0, 0, 0, 0.28);
}
</style>
