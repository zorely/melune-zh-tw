<script setup lang="ts">
import { computed, defineAsyncComponent, onMounted, onUnmounted, ref, watch } from 'vue';
import { useRouter } from 'vue-router';
import { Icon } from '@iconify/vue';
import iconDisc from '@iconify/icons-tabler/disc';
import iconPhoto from '@iconify/icons-tabler/photo';
import iconCarouselHorizontal from '@iconify/icons-tabler/carousel-horizontal';
import iconLayoutColumns from '@iconify/icons-tabler/layout-columns';
import iconLayoutGrid from '@iconify/icons-tabler/layout-grid';
import iconArrowsMinimize from '@iconify/icons-tabler/arrows-minimize';
import iconHeart from '@iconify/icons-tabler/heart';
import iconHeartFilled from '@iconify/icons-tabler/heart-filled';
import iconDots from '@iconify/icons-tabler/dots';
import iconChevronRight from '@iconify/icons-tabler/chevron-right';
import iconPlayerPlayFilled from '@iconify/icons-tabler/player-play-filled';
import iconPlayerPauseFilled from '@iconify/icons-tabler/player-pause-filled';
import iconPlayerTrackNextFilled from '@iconify/icons-tabler/player-track-next-filled';
import iconPlayerTrackPrevFilled from '@iconify/icons-tabler/player-track-prev-filled';
import iconPlaylist from '@iconify/icons-tabler/playlist';
import iconLanguage from '@iconify/icons-tabler/language';
import iconMusic from '@iconify/icons-tabler/music';
import iconRepeat from '@iconify/icons-tabler/repeat';
import iconRepeatOnce from '@iconify/icons-tabler/repeat-once';
import iconArrowsShuffle from '@iconify/icons-tabler/arrows-shuffle';
import iconTrash from '@iconify/icons-tabler/trash';
import iconX from '@iconify/icons-tabler/x';
import type { SongClimaxRange } from '@/types/music';
import { openArtistProfileFromSong } from '@/services/playback/artistNavigation';
import { computeQueueWindow, stepCriticallyDampedSpring } from '@/utils/heroMorph';
import { usePlayerStore } from '@/stores/player';
import { usePluginsStore } from '@/stores/plugins';
import { useSettingsStore } from '@/stores/settings';
import { useUiStore } from '@/stores/ui';
import { useI18n } from '@/i18n';
import { echoSystem } from '@/native/echoSystem';
import KrcLyricsView from './KrcLyricsView.vue';
import MotionCover from './MotionCover.vue';
import AudioBadges from './AudioBadges.vue';
import HrBadge from './HrBadge.vue';
import { isHiResSpec } from '@/services/playback/hiResBadge';
import { isLocalSong } from '@/services/playback/localOfflineGuard';
import { echoPlayer } from '@/native/echoPlayer';
import iconVolume from '@iconify/icons-tabler/volume';
import iconVolume2 from '@iconify/icons-tabler/volume-2';
import iconVolume3 from '@iconify/icons-tabler/volume-3';
const CoverFlowStage = defineAsyncComponent(() => import('./CoverFlowStage.vue'));
const FoliaCanvasMosaicStage = defineAsyncComponent(() => import('./FoliaCanvasMosaicStage.vue'));

const props = defineProps<{
  active: boolean;
  displayedCoverUrl: string;
  climaxRange: SongClimaxRange | null;
}>();

const emit = defineEmits<{
  (e: 'mode-change', mode: 'studio' | 'mosaic' | 'coverflow'): void;
  (e: 'opaque-change', opaque: boolean): void;
}>();

const router = useRouter();
const player = usePlayerStore();
const plugins = usePluginsStore();
const settings = useSettingsStore();
const ui = useUiStore();
const { t } = useI18n();

type LandscapeMode = 'studio' | 'mosaic' | 'coverflow';

const registeredStages = computed(() => plugins.effectiveLandscapeStages);
const activePluginStudioStage = computed(() =>
  registeredStages.value.find((s) => s.id === 'studio' || s.engine === 'landscape-studio') || null,
);
const activePluginMosaicStage = computed(() =>
  registeredStages.value.find((s) => s.id === 'mosaic' || s.engine === 'folia-canvas-mosaic') || null,
);
const activePluginCoverFlowStage = computed(() =>
  registeredStages.value.find((s) => s.id === 'coverflow' || s.engine === 'coverflow-3d') || null,
);

const availableModes = computed<Array<{ id: LandscapeMode; icon: any; label: string; opaque: boolean }>>(() => {
  const list: Array<{ id: LandscapeMode; icon: any; label: string; opaque: boolean }> = [];
  for (const stage of registeredStages.value) {
    if (stage.id === 'studio' || stage.engine === 'landscape-studio') {
      if (!list.some((item) => item.id === 'studio')) {
        list.push({
          id: 'studio',
          icon: iconLayoutColumns,
          label: stage.shortLabel || stage.label || t('np.landscapeStudio'),
          opaque: Boolean(stage.opaque),
        });
      }
    } else if (stage.id === 'mosaic' || stage.engine === 'folia-canvas-mosaic') {
      if (!list.some((item) => item.id === 'mosaic')) {
        list.push({
          id: 'mosaic',
          icon: iconLayoutGrid,
          label: stage.shortLabel || stage.label || t('np.landscapeMosaic'),
          opaque: stage.opaque !== false,
        });
      }
    } else if (stage.id === 'coverflow' || stage.engine === 'coverflow-3d') {
      if (!list.some((item) => item.id === 'coverflow')) {
        list.push({
          id: 'coverflow',
          icon: iconCarouselHorizontal,
          label: stage.shortLabel || stage.label || t('np.landscapeCoverFlow'),
          opaque: Boolean(stage.opaque),
        });
      }
    }
  }
  return list;
});

function clampAvailableMode(candidate: unknown): LandscapeMode {
  const list = availableModes.value;
  if (list.some((item) => item.id === candidate)) {
    return candidate as LandscapeMode;
  }
  return list[0]?.id || 'studio';
}

function resolvePreferredMode(): LandscapeMode {
  return clampAvailableMode(ui.requestedLandscapeStage || settings.landscapeDefaultMode);
}

let userOverrodeModeInSession = false;
const mode = ref<LandscapeMode>(resolvePreferredMode());
const artStyle = ref<'cover' | 'vinyl'>('cover');
const rightPane = ref<'lyrics' | 'queue'>('lyrics');
const showOffsetBar = ref(false);
const hudVisible = ref(true);
const heartBurst = ref(false);

function syncRequestedOrDefaultStage() {
  const req = ui.requestedLandscapeStage;
  if (req && availableModes.value.some((item) => item.id === req)) {
    mode.value = req;
    userOverrodeModeInSession = true;
    ui.requestedLandscapeStage = null;
    revealHud(req === 'studio');
    return;
  }
  if (!userOverrodeModeInSession) {
    const preferred = clampAvailableMode(settings.landscapeDefaultMode);
    if (preferred !== mode.value) {
      mode.value = preferred;
      revealHud(preferred === 'studio');
    }
  }
}

watch(
  [mode, availableModes],
  ([nextMode]) => {
    const safeMode = clampAvailableMode(nextMode);
    if (safeMode !== mode.value) {
      mode.value = safeMode;
      return;
    }
    const meta = availableModes.value.find((item) => item.id === safeMode);
    emit('mode-change', safeMode);
    emit('opaque-change', Boolean(meta?.opaque));
  },
  { immediate: true },
);

watch(
  [() => ui.requestedLandscapeStage, availableModes],
  () => {
    syncRequestedOrDefaultStage();
  },
  { immediate: true },
);

watch(
  () => settings.landscapeDefaultMode,
  (pref) => {
    userOverrodeModeInSession = false;
    const safe = clampAvailableMode(pref);
    if (safe !== mode.value) {
      mode.value = safe;
    }
  },
);

let hudHideTimer: ReturnType<typeof setTimeout> | null = null;
let heartBurstTimer: ReturnType<typeof setTimeout> | null = null;

function clearHudTimer() {
  if (hudHideTimer) {
    clearTimeout(hudHideTimer);
    hudHideTimer = null;
  }
}

function scheduleHudAutoHide() {
  clearHudTimer();
  if (
    !props.active ||
    mode.value !== 'studio' ||
    !player.isPlaying ||
    scrubbing.value ||
    showOffsetBar.value ||
    rightPane.value === 'queue'
  ) {
    return;
  }
  hudHideTimer = setTimeout(() => {
    if (
      props.active &&
      mode.value === 'studio' &&
      player.isPlaying &&
      !scrubbing.value &&
      rightPane.value !== 'queue'
    ) {
      hudVisible.value = false;
    }
  }, 3500);
}

function revealHud(autoHide = true) {
  hudVisible.value = true;
  if (autoHide) scheduleHudAutoHide();
  else clearHudTimer();
}

function toggleHud() {
  if (mode.value !== 'studio') return;
  if (hudVisible.value) {
    clearHudTimer();
    hudVisible.value = false;
  } else {
    revealHud(true);
  }
}

const nextModeMeta = computed(() => {
  const list = availableModes.value;
  const idx = list.findIndex((item) => item.id === mode.value);
  const next = list[(idx + 1) % list.length] || list[0];
  return { next: next.id, icon: next.icon, label: next.label };
});

function toggleMode() {
  echoSystem.haptic('selection');
  const next = nextModeMeta.value.next;
  userOverrodeModeInSession = true;
  mode.value = next;
  showOffsetBar.value = false;
  revealHud(next === 'studio');
}

function toggleArtStyle() {
  echoSystem.haptic('selection');
  artStyle.value = artStyle.value === 'cover' ? 'vinyl' : 'cover';
  revealHud(true);
}

function exitLandscape() {
  ui.setNowPlayingLandscape(false);
}

watch(
  () => [props.active, player.isPlaying],
  ([isAct, playing]) => {
    if (!isAct) {
      clearHudTimer();
      hudVisible.value = true;
      userOverrodeModeInSession = false;
      mode.value = clampAvailableMode(settings.landscapeDefaultMode);
      return;
    }
    syncRequestedOrDefaultStage();
    if (!playing) revealHud(false);
    else scheduleHudAutoHide();
  },
  { immediate: true },
);

// ---- Direct-DOM Zero-Rebound Artwork Gesture (Tap Play / Double-Tap Heart / Horizontal Flick) ----

const artworkHolderRef = ref<HTMLElement | null>(null);
let touchStartX = 0;
let touchStartY = 0;
let lastTouchX = 0;
let lastTouchTime = 0;
let swipeVel = 0;
let dragX = 0;
let gestureAxis: 'none' | 'x' | 'y' = 'none';
let artRaf = 0;
let artRafLast = 0;
let artTarget = 0;
let artCommitDir: 'next' | 'prev' | null = null;
let lastTapAt = 0;

function stopArtAnim() {
  if (artRaf) {
    cancelAnimationFrame(artRaf);
    artRaf = 0;
  }
  artRafLast = 0;
}

function applyArtTransformDirect(tx: number) {
  const el = artworkHolderRef.value;
  if (!el) return;
  const ratio = Math.min(1, Math.abs(tx) / 180);
  const scale = 1 - ratio * 0.1;
  const opacity = Math.max(0.2, 1 - ratio * 0.72);
  el.style.transform = `translate3d(${tx.toFixed(2)}px, 0, 0) scale3d(${scale.toFixed(4)}, ${scale.toFixed(4)}, 1)`;
  el.style.opacity = String(opacity.toFixed(3));
}

function stepArtSpring(now: number) {
  const dt = artRafLast > 0 ? (now - artRafLast) / 1000 : 1 / 120;
  artRafLast = now;
  const step = stepCriticallyDampedSpring(dragX, artTarget, swipeVel, dt, 18, 0.8, 12);
  dragX = step.position;
  swipeVel = step.velocity;
  applyArtTransformDirect(dragX);

  if (!step.settled) {
    artRaf = requestAnimationFrame(stepArtSpring);
    return;
  }

  stopArtAnim();
  if (artCommitDir) {
    const dir = artCommitDir;
    artCommitDir = null;
    dragX = dir === 'next' ? 140 : -140;
    artTarget = 0;
    swipeVel = dir === 'next' ? -420 : 420;
    applyArtTransformDirect(dragX);
    artRafLast = typeof performance !== 'undefined' ? performance.now() : 0;
    artRaf = requestAnimationFrame(stepArtSpring);
  } else {
    const el = artworkHolderRef.value;
    if (el) {
      el.style.transform = '';
      el.style.opacity = '';
    }
  }
}

function onArtTouchStart(e: TouchEvent) {
  const t0 = e.touches[0];
  if (!t0) return;
  stopArtAnim();
  artCommitDir = null;
  touchStartX = t0.clientX;
  touchStartY = t0.clientY;
  lastTouchX = t0.clientX;
  lastTouchTime = typeof performance !== 'undefined' ? performance.now() : Date.now();
  swipeVel = 0;
  dragX = 0;
  gestureAxis = 'none';
}

function onArtTouchMove(e: TouchEvent) {
  const t0 = e.touches[0];
  if (!t0) return;
  const dx = t0.clientX - touchStartX;
  const dy = t0.clientY - touchStartY;
  if (gestureAxis === 'none' && (Math.abs(dx) > 8 || Math.abs(dy) > 8)) {
    gestureAxis = Math.abs(dx) >= Math.abs(dy) ? 'x' : 'y';
  }
  if (gestureAxis !== 'x') return;

  const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const dt = Math.max(4, now - lastTouchTime);
  swipeVel = ((t0.clientX - lastTouchX) / dt) * 1000;
  lastTouchX = t0.clientX;
  lastTouchTime = now;
  dragX = player.queue.length > 1 ? dx * 0.9 : dx * 0.25;
  applyArtTransformDirect(dragX);
}

function onArtTouchEnd(e: TouchEvent) {
  const t0 = e.changedTouches[0];
  const dx = (t0?.clientX ?? touchStartX) - touchStartX;
  const dy = (t0?.clientY ?? touchStartY) - touchStartY;

  if (gestureAxis === 'x') {
    const hasSiblings = player.queue.length > 1;
    const commitNext = hasSiblings && (dx < -54 || (swipeVel < -380 && dx < -18));
    const commitPrev = hasSiblings && (dx > 54 || (swipeVel > 380 && dx > 18));
    if (commitNext || commitPrev) {
      artCommitDir = commitNext ? 'next' : 'prev';
      artTarget = commitNext ? -185 : 185;
      if (commitNext) void player.next();
      else void player.previous(true);
    } else {
      artCommitDir = null;
      artTarget = 0;
    }
    artRafLast = typeof performance !== 'undefined' ? performance.now() : 0;
    artRaf = requestAnimationFrame(stepArtSpring);
  } else if (Math.abs(dx) < 12 && Math.abs(dy) < 12) {
    const now = Date.now();
    if (now - lastTapAt < 280 && player.currentSong) {
      lastTapAt = 0;
      void player.toggleFavorite(player.currentSong);
      heartBurst.value = true;
      if (heartBurstTimer) clearTimeout(heartBurstTimer);
      heartBurstTimer = setTimeout(() => {
        heartBurst.value = false;
      }, 620);
    } else {
      lastTapAt = now;
      void player.togglePlay();
      revealHud(true);
    }
  }
  gestureAxis = 'none';
}

// ---- Scrubber & Helpers ----

const scrubbing = ref(false);
const scrubRatio = ref(0);
let scrubPointerId: number | null = null;

const progressRatio = computed(() => {
  if (scrubbing.value) return scrubRatio.value;
  if (!player.durationMs) return 0;
  return Math.max(0, Math.min(1, player.currentTimeMs / player.durationMs));
});

const displayElapsedMs = computed(() =>
  scrubbing.value ? Math.round(scrubRatio.value * player.durationMs) : player.currentTimeMs,
);
const displayRemainingMs = computed(() => Math.max(0, player.durationMs - displayElapsedMs.value));

const climaxBarStyle = computed(() => {
  const clx = props.climaxRange;
  const dur = player.durationMs;
  if (!clx || dur <= 0) return null;
  const startPct = Math.max(0, Math.min(98, (clx.startMs / dur) * 100));
  const endPct = Math.max(startPct + 2, Math.min(100, (clx.endMs / dur) * 100));
  return { left: `${startPct.toFixed(2)}%`, width: `${(endPct - startPct).toFixed(2)}%` };
});

function fmtTime(ms: number): string {
  const sec = Math.max(0, Math.floor(ms / 1000));
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

function updateScrub(el: HTMLElement, clientX: number) {
  const rect = el.getBoundingClientRect();
  scrubRatio.value = Math.max(0, Math.min(1, (clientX - rect.left) / Math.max(1, rect.width)));
}

function onScrubDown(e: PointerEvent) {
  e.stopPropagation();
  const el = e.currentTarget as HTMLElement;
  scrubPointerId = e.pointerId;
  try {
    el.setPointerCapture(e.pointerId);
  } catch {
    // ignore
  }
  scrubbing.value = true;
  clearHudTimer();
  echoSystem.haptic('selection');
  updateScrub(el, e.clientX);
}

function onScrubMove(e: PointerEvent) {
  if (!scrubbing.value || e.pointerId !== scrubPointerId) return;
  e.stopPropagation();
  updateScrub(e.currentTarget as HTMLElement, e.clientX);
}

function finishScrub(e: PointerEvent, commit: boolean) {
  if (!scrubbing.value || e.pointerId !== scrubPointerId) return;
  e.stopPropagation();
  const el = e.currentTarget as HTMLElement;
  try {
    if (el.hasPointerCapture?.(e.pointerId)) el.releasePointerCapture(e.pointerId);
  } catch {
    // ignore
  }
  scrubPointerId = null;
  scrubbing.value = false;
  if (commit && player.durationMs > 0) {
    echoSystem.haptic('light');
    void player.seek(Math.round(scrubRatio.value * player.durationMs));
  }
  scheduleHudAutoHide();
}

const currentTrackOffsetKey = computed(() => {
  const s = player.currentSong;
  return s ? (s.hash ? s.hash.toLowerCase() : s.id) : '';
});
const currentLyricOffsetMs = computed(() => settings.getLyricOffset(currentTrackOffsetKey.value));
const lyricOffsetLabel = computed(() => {
  const sec = currentLyricOffsetMs.value / 1000;
  if (sec === 0) return '0.0s';
  return `${sec > 0 ? '+' : ''}${sec.toFixed(1)}s`;
});

function nudgeOffset(deltaMs: number) {
  const key = currentTrackOffsetKey.value;
  if (!key) return;
  echoSystem.haptic('selection');
  revealHud(false);
  settings.adjustLyricOffset(key, deltaMs);
}

function resetOffset() {
  const key = currentTrackOffsetKey.value;
  if (!key) return;
  echoSystem.haptic('light');
  settings.resetLyricOffset(key);
  ui.showToast(t('np.lyricOffsetReset'));
}

// Subtle StandBy tabletop clock badge (HH:mm, updated every 15s)
function formatClockNow(): string {
  const d = new Date();
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}
const clockText = ref(formatClockNow());
let clockTimer: ReturnType<typeof setInterval> | null = null;

onMounted(() => {
  clockText.value = formatClockNow();
  clockTimer = setInterval(() => {
    clockText.value = formatClockNow();
  }, 15_000);
});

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

// v2.5 Duo landscape: motion cover on the left card, actual-spec label
// (not the raw generic tag), HR/Atmos badges, and a volume row.
const motionCoverSrc = computed(() => {
  const song = player.currentSong;
  if (!settings.motionCoverEnabled || !song?.motionCover || !isLocalSong(song)) return '';
  return song.motionCover;
});
const currentIsHr = computed(() => isHiResSpec(player.displayAudioSpec));

const lsVolume = ref(1);
const lsVolumeDragging = ref(false);
let lsVolumeLastSent = -1;
function applyLsVolume(next: number) {
  const clean = Math.max(0, Math.min(1, Math.round(next * 100) / 100));
  lsVolume.value = clean;
  if (clean !== lsVolumeLastSent) {
    lsVolumeLastSent = clean;
    void echoPlayer.setVolume(clean);
  }
}
function lsVolumeFromPointer(e: PointerEvent): number {
  const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
  return rect.width <= 0 ? lsVolume.value : (e.clientX - rect.left) / rect.width;
}
function onLsVolumePointerDown(e: PointerEvent) {
  e.stopPropagation();
  lsVolumeDragging.value = true;
  (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
  applyLsVolume(lsVolumeFromPointer(e));
  revealHud(true);
}
function onLsVolumePointerMove(e: PointerEvent) {
  if (lsVolumeDragging.value) applyLsVolume(lsVolumeFromPointer(e));
}
function onLsVolumePointerEnd() {
  lsVolumeDragging.value = false;
}

const visibleQueueItems = computed(() => {
  const win = computeQueueWindow(player.queue.length, player.currentIndex, 12, 40);
  return player.queue.slice(win.start, win.end).map((item, offset) => ({
    item,
    index: win.start + offset,
  }));
});

async function openCurrentArtist() {
  const s = player.currentSong;
  if (!s) return;
  echoSystem.haptic('light');
  ui.setNowPlayingLandscape(false);
  await openArtistProfileFromSong(s, router, ui, {
    resolving: t('artist.resolving'),
    notFound: t('artist.notFound'),
  });
}

onUnmounted(() => {
  clearHudTimer();
  stopArtAnim();
  if (heartBurstTimer) clearTimeout(heartBurstTimer);
  if (clockTimer) clearInterval(clockTimer);
});
</script>

<template>
  <div v-if="player.currentSong" class="ls-root" data-landscape-studio @click="revealHud(true)">
    <!-- Subtle StandBy Tabletop Clock Badge (Top-Left, hidden in full-bleed Folia Mosaic) -->
    <div
      v-if="mode !== 'mosaic'"
      class="ls-clock-badge tabular-nums"
      :class="{ 'is-quiet': !hudVisible && mode === 'studio' }"
      data-landscape-clock
    >
      {{ clockText }}
    </div>

    <!-- Minimal Auto-Hiding Corner Capsule HUD (ZERO center top-bar occlusion!) -->
    <div
      class="ls-corner-hud"
      :class="{ 'is-hidden': !hudVisible && mode === 'studio' }"
      @click.stop
    >
      <template v-if="mode === 'studio'">
        <button
          v-if="rightPane === 'lyrics'"
          type="button"
          class="ls-chip-pill am-tap"
          :class="{ 'is-on': showOffsetBar || currentLyricOffsetMs !== 0 }"
          @click="showOffsetBar = !showOffsetBar; revealHud(!showOffsetBar); echoSystem.haptic('selection')"
        >
          {{ currentLyricOffsetMs !== 0 ? lyricOffsetLabel : t('np.lyricOffset') }}
        </button>

        <button
          v-if="rightPane === 'lyrics'"
          type="button"
          class="ls-chip-pill am-tap"
          :class="{ 'is-on': settings.lyricsToTraditional }"
          :aria-label="t('np.lyricsToTraditional')"
          :aria-pressed="settings.lyricsToTraditional"
          data-lyrics-to-traditional-btn
          @click="settings.lyricsToTraditional = !settings.lyricsToTraditional; revealHud(true); echoSystem.haptic('selection')"
        >
          繁
        </button>

        <button
          v-if="rightPane === 'lyrics' && player.lyrics.hasRomanization"
          type="button"
          class="ls-chip-circle am-tap text-[11px] font-bold"
          :class="{ 'is-on': settings.showRomanization }"
          :aria-label="t('player.toggleRomanization')"
          data-landscape-romanization-btn
          @click="settings.showRomanization = !settings.showRomanization; echoSystem.haptic('selection'); revealHud(true)"
        >
          音
        </button>

        <button
          v-if="rightPane === 'lyrics' && player.lyrics.hasTranslation"
          type="button"
          class="ls-chip-circle am-tap"
          :class="{ 'is-on': settings.showTranslation }"
          aria-label="Toggle translation"
          data-landscape-translation-btn
          @click="settings.showTranslation = !settings.showTranslation; echoSystem.haptic('selection'); revealHud(true)"
        >
          <Icon :icon="iconLanguage" class="w-4 h-4" />
        </button>

        <button
          type="button"
          class="ls-chip-circle am-tap"
          :class="{ 'is-solid': rightPane === 'queue' }"
          aria-label="Up Next"
          @click="echoSystem.haptic('selection'); rightPane = rightPane === 'queue' ? 'lyrics' : 'queue'; revealHud(rightPane === 'lyrics')"
        >
          <Icon :icon="iconPlaylist" class="w-4 h-4" />
        </button>
      </template>

      <button
        v-if="availableModes.length > 1"
        type="button"
        class="ls-chip-pill am-tap"
        data-landscape-mode-switch
        @click="toggleMode"
      >
        <Icon :icon="nextModeMeta.icon" class="w-3.5 h-3.5 shrink-0" />
        <span>{{ nextModeMeta.label }}</span>
      </button>

      <button
        type="button"
        class="ls-chip-pill is-exit am-tap"
        :aria-label="t('np.exitLandscape')"
        data-exit-landscape-btn
        @click="exitLandscape"
      >
        <Icon :icon="iconArrowsMinimize" class="w-3.5 h-3.5 shrink-0" />
        <span>{{ t('np.exitLandscape') }}</span>
      </button>
    </div>

    <!-- ==================== NON-BLOCKING STAGE BODY (Instant switch; zero out-in lock!) ==================== -->
    <div v-if="mode === 'studio' && activePluginStudioStage" class="ls-split-grid ls-stage-layer" data-landscape-split>
        <!-- Left Column (42%): Crisp Cover OR Compact Spinning Vinyl + Height-Safe Deck (<= 94px) -->
        <div class="ls-left-col">
          <div
            class="ls-art-stage"
            @touchstart.passive="onArtTouchStart"
            @touchmove.passive="onArtTouchMove"
            @touchend.passive="onArtTouchEnd"
            @click.stop
          >
            <div ref="artworkHolderRef" class="ls-art-holder">
              <Transition name="ls-art-swap" mode="out-in">
                <!-- Sub-style A: Apple Music / StandBy Crisp Rounded Cover -->
                <div
                  v-if="artStyle === 'cover'"
                  key="art-cover"
                  class="ls-cover-card"
                  :class="{ 'is-paused': !player.isPlaying }"
                >
                  <img
                    v-if="displayedCoverUrl"
                    :src="displayedCoverUrl"
                    decoding="async"
                    :alt="player.currentDisplayTitle"
                    class="w-full h-full object-cover"
                  />
                  <div v-else class="w-full h-full flex items-center justify-center bg-white/10 text-white/40">
                    <Icon :icon="iconMusic" class="w-10 h-10" />
                  </div>
                  <MotionCover
                    v-if="motionCoverSrc"
                    :src="motionCoverSrc"
                    :active="active && mode === 'studio' && player.isPlaying"
                    data-landscape-motion-cover
                  />
                </div>

                <!-- Sub-style B: Compact Zero-Overflow Spinning Vinyl Disc -->
                <div v-else key="art-vinyl" class="ls-disc-ring">
                  <div class="ls-disc-spin" :class="{ 'is-paused': !player.isPlaying }">
                    <div class="ls-disc-grooves" />
                    <div class="ls-disc-label">
                      <img
                        v-if="displayedCoverUrl"
                        :src="displayedCoverUrl"
                        decoding="async"
                        :alt="player.currentDisplayTitle"
                        class="w-full h-full object-cover"
                      />
                      <div v-else class="w-full h-full flex items-center justify-center bg-white/10 text-white/40">
                        <Icon :icon="iconMusic" class="w-8 h-8" />
                      </div>
                      <div class="ls-disc-spindle" />
                    </div>
                  </div>
                  <div class="ls-disc-sheen" />
                </div>
              </Transition>

              <Transition name="heart-pop">
                <div v-if="heartBurst" class="ls-heart-burst">
                  <Icon :icon="iconHeartFilled" class="w-12 h-12 text-[#ff375f] drop-shadow-2xl" />
                </div>
              </Transition>
            </div>

            <!-- Tiny Corner Toggle: Cover <-> Vinyl -->
            <button
              type="button"
              class="ls-art-style-btn am-tap"
              :aria-label="artStyle === 'cover' ? t('np.landscapeArtVinyl') : t('np.landscapeArtCover')"
              @click.stop="toggleArtStyle"
            >
              <Icon :icon="artStyle === 'cover' ? iconDisc : iconPhoto" class="w-3.5 h-3.5" />
            </button>
          </div>

          <!-- Compact 3-Row Deck (<= 94px total height -> mathematically zero clipping on 340dp phones!) -->
          <div class="ls-compact-deck" @click.stop>
            <div class="flex items-center justify-between gap-2 min-w-0">
              <div class="min-w-0 flex-1">
                <div class="flex items-center gap-1.5 min-w-0">
                  <span class="text-[14.5px] font-bold text-white truncate leading-tight">
                    {{ player.currentDisplayTitle }}
                  </span>
                  <span
                    v-if="player.displaySourceTag"
                    class="px-1.5 py-0.5 rounded-[5px] bg-white/15 text-white/90 text-[9px] font-semibold shrink-0 inline-flex items-center gap-1"
                    data-landscape-spec-label
                  >
                    {{ player.displaySourceTag }}
                    <HrBadge v-if="currentIsHr" data-landscape-hr-badge />
                  </span>
                </div>
                <button
                  type="button"
                  class="inline-flex items-center gap-0.5 max-w-full bg-transparent border-0 p-0 text-[11.5px] text-white/65 active:text-white text-left"
                  @click="openCurrentArtist"
                >
                  <span class="truncate">{{ player.currentDisplayArtist }}</span>
                  <Icon :icon="iconChevronRight" class="w-3 h-3 opacity-60 shrink-0" />
                </button>
                <div class="text-white/85" data-landscape-badges>
                  <AudioBadges :spec="player.displayAudioSpec" :song="player.currentSong" show-spec hide-hi-res />
                </div>
              </div>
              <div class="flex items-center gap-1 shrink-0">
                <button
                  type="button"
                  class="ls-mini-btn am-tap"
                  aria-label="Favorite"
                  @click="player.toggleFavorite(player.currentSong)"
                >
                  <Icon
                    :icon="player.isCurrentFavorite ? iconHeartFilled : iconHeart"
                    class="w-4 h-4"
                    :class="player.isCurrentFavorite ? 'text-[#ff375f]' : 'text-white/90'"
                  />
                </button>
                <button
                  type="button"
                  class="ls-mini-btn am-tap"
                  aria-label="More"
                  @click="ui.openSongActions(player.currentSong)"
                >
                  <Icon :icon="iconDots" class="w-4 h-4 text-white/90" />
                </button>
              </div>
            </div>

            <div class="flex items-center gap-2">
              <span class="text-[10px] font-medium tabular-nums text-white/58 shrink-0">{{ fmtTime(displayElapsedMs) }}</span>
              <div
                class="ls-scrub-hit flex-1"
                @pointerdown="onScrubDown"
                @pointermove="onScrubMove"
                @pointerup="finishScrub($event, true)"
                @pointercancel="finishScrub($event, false)"
              >
                <div class="ls-scrub-track" :class="{ 'is-scrubbing': scrubbing }">
                  <div v-if="climaxBarStyle" class="ls-scrub-climax" :style="climaxBarStyle" />
                  <div class="ls-scrub-fill" :style="{ transform: `scaleX(${progressRatio})` }" />
                </div>
              </div>
              <span class="text-[10px] font-medium tabular-nums text-white/58 shrink-0">-{{ fmtTime(displayRemainingMs) }}</span>
            </div>

            <div class="flex items-center justify-between">
              <button
                type="button"
                class="ls-mini-btn am-tap text-white/75"
                :aria-label="playModeLabel"
                data-landscape-playmode-btn
                @click="player.cyclePlayMode()"
              >
                <Icon :icon="playModeIcon" class="w-4.5 h-4.5" />
              </button>
              <button type="button" class="ls-mini-btn am-tap text-white" aria-label="Previous" @click="player.previous(true)">
                <Icon :icon="iconPlayerTrackPrevFilled" class="w-5.5 h-5.5" />
              </button>
              <button
                type="button"
                class="ls-play-btn am-tap"
                :aria-label="player.isPlaying ? 'Pause' : 'Play'"
                @click="player.togglePlay()"
              >
                <Icon :icon="player.isPlaying ? iconPlayerPauseFilled : iconPlayerPlayFilled" class="w-5.5 h-5.5" />
              </button>
              <button type="button" class="ls-mini-btn am-tap text-white" aria-label="Next" @click="player.next()">
                <Icon :icon="iconPlayerTrackNextFilled" class="w-5.5 h-5.5" />
              </button>
              <button
                type="button"
                class="ls-mini-btn am-tap"
                :class="rightPane === 'queue' ? 'text-white' : 'text-white/75'"
                aria-label="Up Next"
                data-landscape-queue-btn
                @click="echoSystem.haptic('selection'); rightPane = rightPane === 'queue' ? 'lyrics' : 'queue'; revealHud(rightPane === 'lyrics')"
              >
                <Icon :icon="iconPlaylist" class="w-4.5 h-4.5" />
              </button>
            </div>

            <div class="ls-volume-row" data-landscape-volume-row>
              <Icon
                :icon="lsVolume <= 0.001 ? iconVolume3 : iconVolume2"
                class="w-4 h-4 shrink-0 text-white/55"
                aria-hidden="true"
              />
              <div
                class="ls-volume-hit"
                role="slider"
                tabindex="0"
                :aria-label="t('desktop.dock.volume')"
                aria-valuemin="0"
                aria-valuemax="100"
                :aria-valuenow="Math.round(lsVolume * 100)"
                data-landscape-volume-slider
                @pointerdown="onLsVolumePointerDown"
                @pointermove="onLsVolumePointerMove"
                @pointerup="onLsVolumePointerEnd"
                @pointercancel="onLsVolumePointerEnd"
              >
                <div class="ls-volume-track" :class="{ 'is-dragging': lsVolumeDragging }">
                  <div class="ls-volume-fill" :style="{ width: `${lsVolume * 100}%` }" />
                </div>
              </div>
              <Icon :icon="iconVolume" class="w-[18px] h-[18px] shrink-0 text-white/55" aria-hidden="true" />
            </div>
          </div>
        </div>

        <!-- Right Column (58%): Full-Height 120Hz Canvas Lyrics OR Queue -->
        <div class="ls-right-col">
          <Transition name="am-expand">
            <div
              v-if="rightPane === 'lyrics' && showOffsetBar"
              class="flex items-center justify-center gap-1.5 pt-10 pb-1 shrink-0"
              @click.stop
            >
              <button type="button" class="ls-chip-pill am-tap" @click="nudgeOffset(-1000)">-1s</button>
              <button type="button" class="ls-chip-pill am-tap" @click="nudgeOffset(-500)">-0.5s</button>
              <button type="button" class="ls-chip-pill is-on am-tap" @click="resetOffset">{{ lyricOffsetLabel }}</button>
              <button type="button" class="ls-chip-pill am-tap" @click="nudgeOffset(500)">+0.5s</button>
              <button type="button" class="ls-chip-pill am-tap" @click="nudgeOffset(1000)">+1s</button>
            </div>
          </Transition>

          <Transition name="ls-pane-fade" mode="out-in">
            <div v-if="rightPane === 'lyrics'" key="ls-lyrics" class="flex-1 min-h-0">
              <KrcLyricsView
                :active="active && mode === 'studio' && rightPane === 'lyrics'"
                :compact="true"
                :centered="true"
                @user-scroll="revealHud(true)"
                @tap-blank="toggleHud"
              />
            </div>

            <div v-else key="ls-queue" class="flex-1 min-h-0 flex flex-col pt-10" @click.stop>
              <div class="flex items-center justify-between gap-2 pb-2 shrink-0">
                <div class="text-[13.5px] font-bold text-white">
                  {{ t('np.upNext') }}
                  <span class="text-[11px] font-normal text-white/55 ml-1">{{ player.queue.length }}</span>
                </div>
                <div class="flex items-center gap-1.5">
                  <button
                    type="button"
                    class="ls-chip-pill am-tap"
                    @click="player.cyclePlayMode()"
                  >
                    <Icon :icon="playModeIcon" class="w-3.5 h-3.5" />
                    <span>{{ playModeLabel }}</span>
                  </button>
                  <button
                    type="button"
                    class="ls-chip-circle !w-7 !h-7 am-tap"
                    :aria-label="t('np.clearQueue')"
                    @click="player.clearQueue(); ui.nowPlayingOpen = false"
                  >
                    <Icon :icon="iconTrash" class="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
              <div class="flex-1 am-scroll space-y-1 pr-1">
                <div
                  v-for="row in visibleQueueItems"
                  :key="`ls-q-${row.item.id}-${row.index}`"
                  class="flex items-center gap-2.5 p-1.5 rounded-xl transition-colors"
                  :class="row.index === player.currentIndex ? 'bg-white/18' : 'active:bg-white/10'"
                  @click="player.playQueue(player.queue, row.index)"
                >
                  <div class="w-8 h-8 rounded-[7px] overflow-hidden shrink-0 bg-white/10">
                    <img v-if="row.item.coverUrl" :src="row.item.coverUrl" loading="lazy" decoding="async" class="w-full h-full object-cover" alt="" />
                  </div>
                  <div class="min-w-0 flex-1">
                    <div class="text-[13px] font-medium text-white truncate">{{ player.displayTextOf(row.item.title) }}</div>
                    <div class="text-[11px] text-white/55 truncate">{{ player.displayTextOf(row.item.artist) }}</div>
                  </div>
                  <button
                    type="button"
                    class="w-7 h-7 rounded-full flex items-center justify-center text-white/50 bg-transparent border-0 am-tap shrink-0"
                    @click.stop="player.removeFromQueue(row.index)"
                  >
                    <Icon :icon="iconX" class="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            </div>
          </Transition>
        </div>
      </div>

      <!-- ==================== PLUGIN STAGE: FOLIA SINGLE-CANVAS MOSAIC ==================== -->
      <div
        v-else-if="mode === 'mosaic' && activePluginMosaicStage"
        class="w-full h-full ls-stage-layer"
        data-landscape-mosaic
        @click.stop
      >
        <FoliaCanvasMosaicStage
          :active="active && mode === 'mosaic'"
          :displayed-cover-url="displayedCoverUrl"
          :stage-options="activePluginMosaicStage.options"
        />
      </div>

      <!-- ==================== MODE 2: 3D COVER FLOW RECORD WALL ==================== -->
      <div
        v-else-if="mode === 'coverflow' && activePluginCoverFlowStage"
        class="w-full h-full ls-stage-layer"
        data-landscape-coverflow
        @click.stop
      >
        <CoverFlowStage
          :active="active && mode === 'coverflow'"
          :stage-options="activePluginCoverFlowStage.options"
        />
      </div>
  </div>
</template>

<style scoped>
.ls-root {
  position: relative;
  z-index: 2;
  width: 100%;
  height: 100%;
  overflow: hidden;
  user-select: none;
}

/* Minimal Top-Left StandBy Clock Badge */
.ls-clock-badge {
  position: absolute;
  top: max(var(--safe-top), 12px);
  left: max(var(--safe-left), 20px);
  z-index: 28;
  font-size: 13px;
  font-weight: 600;
  letter-spacing: 0.04em;
  color: rgba(255, 255, 255, 0.72);
  pointer-events: none;
  transition: opacity 280ms ease;
}

.ls-clock-badge.is-quiet {
  opacity: 0.42;
}

/* Minimal Top-Right Corner HUD (isolated above all stages so mode switch & exit ALWAYS respond!) */
.ls-stage-layer {
  position: relative;
  z-index: 1;
  isolation: isolate;
}

.ls-corner-hud {
  position: absolute;
  top: max(var(--safe-top), 10px);
  right: max(var(--safe-right), 16px);
  z-index: 50;
  pointer-events: auto;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  transition: opacity 240ms ease, transform 280ms var(--spring-ease);
}

.ls-corner-hud.is-hidden {
  opacity: 0;
  transform: translate3d(0, -8px, 0);
  pointer-events: none;
}

.ls-chip-pill,
.ls-chip-circle {
  height: 30px;
  border-radius: 999px;
  border: 0.5px solid rgba(255, 255, 255, 0.28);
  background: rgba(10, 12, 22, 0.72);
  color: rgba(255, 255, 255, 0.96);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  font-size: 11px;
  font-weight: 600;
}

.ls-chip-pill {
  padding: 0 11px;
}

.ls-chip-circle {
  width: 30px;
  padding: 0;
}

.ls-chip-pill.is-on,
.ls-chip-circle.is-on {
  background: rgba(255, 255, 255, 0.26);
  color: #ffffff;
}

.ls-chip-circle.is-solid {
  background: rgba(255, 255, 255, 0.94);
  color: #111116;
}

.ls-chip-pill.is-exit {
  background: rgba(255, 255, 255, 0.16);
}

/* ==================== MODE 1: TRUE-FULLSCREEN SPLIT IMMERSION ==================== */
.ls-split-grid {
  width: 100%;
  height: 100%;
  display: grid;
  grid-template-columns: minmax(0, 42%) minmax(0, 58%);
  gap: 16px;
  padding: max(var(--safe-top), 10px) max(var(--safe-right), 20px) max(var(--safe-bottom), 10px) max(var(--safe-left), 20px);
  overflow: hidden;
}

.ls-left-col {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 10px;
  min-height: 0;
  height: 100%;
}

.ls-art-stage {
  position: relative;
  width: min(46vh, 210px);
  height: min(46vh, 210px);
  flex-shrink: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
}

.ls-art-holder {
  position: relative;
  width: 100%;
  height: 100%;
}

.ls-cover-card {
  position: relative;
  width: 100%;
  height: 100%;
  border-radius: 20px;
  overflow: hidden;
  background: rgba(255, 255, 255, 0.08);
  border: 0.75px solid rgba(255, 255, 255, 0.20);
  box-shadow: 0 20px 44px rgba(0, 0, 0, 0.50);
  transition: transform 360ms var(--spring-ease);
}

.ls-cover-card.is-paused {
  transform: scale(0.92);
}

.ls-art-style-btn {
  position: absolute;
  right: 8px;
  bottom: 8px;
  z-index: 6;
  width: 26px;
  height: 26px;
  border-radius: 50%;
  border: 0.5px solid rgba(255, 255, 255, 0.26);
  background: rgba(14, 18, 30, 0.62);
  color: rgba(255, 255, 255, 0.92);
  display: flex;
  align-items: center;
  justify-content: center;
}

.ls-disc-ring {
  position: relative;
  width: 100%;
  height: 100%;
  border-radius: 50%;
  padding: 5px;
  background: radial-gradient(circle at 30% 30%, rgba(255, 255, 255, 0.22), rgba(14, 16, 22, 0.85) 68%);
  box-shadow: 0 18px 42px rgba(0, 0, 0, 0.54), 0 0 0 1px rgba(255, 255, 255, 0.14);
}

.ls-disc-spin {
  position: relative;
  width: 100%;
  height: 100%;
  border-radius: 50%;
  overflow: hidden;
  display: flex;
  align-items: center;
  justify-content: center;
  animation: melune-vinyl-spin 22s linear infinite;
  will-change: transform;
}

.ls-disc-spin.is-paused {
  animation-play-state: paused;
}

@keyframes melune-vinyl-spin {
  from { transform: rotate(0deg); }
  to { transform: rotate(360deg); }
}

.ls-disc-grooves {
  position: absolute;
  top: 0;
  right: 0;
  bottom: 0;
  left: 0;
  border-radius: 50%;
  background:
    repeating-radial-gradient(
      circle at center,
      #14151a 0px,
      #14151a 2px,
      #20222a 2.5px,
      #101116 4px
    );
}

.ls-disc-label {
  position: relative;
  z-index: 2;
  width: 58%;
  height: 58%;
  border-radius: 50%;
  overflow: hidden;
  border: 2px solid rgba(255, 255, 255, 0.22);
  box-shadow: 0 0 0 4px rgba(0, 0, 0, 0.45);
}

.ls-disc-spindle {
  position: absolute;
  top: 50%;
  left: 50%;
  width: 14px;
  height: 14px;
  margin-left: -7px;
  margin-top: -7px;
  border-radius: 50%;
  background: rgba(16, 18, 24, 0.88);
  border: 2px solid rgba(255, 255, 255, 0.45);
}

.ls-disc-sheen {
  position: absolute;
  top: 5px;
  right: 5px;
  bottom: 5px;
  left: 5px;
  border-radius: 50%;
  pointer-events: none;
  background: linear-gradient(
    132deg,
    rgba(255, 255, 255, 0.20) 0%,
    transparent 34%,
    transparent 64%,
    rgba(255, 255, 255, 0.12) 100%
  );
}

.ls-heart-burst {
  position: absolute;
  top: 0;
  right: 0;
  bottom: 0;
  left: 0;
  z-index: 8;
  display: flex;
  align-items: center;
  justify-content: center;
  pointer-events: none;
}

.ls-compact-deck {
  width: 100%;
  max-width: 310px;
  display: flex;
  flex-direction: column;
  gap: 3px;
  flex-shrink: 0;
}

.ls-mini-btn {
  width: 30px;
  height: 30px;
  border-radius: 50%;
  border: 0;
  background: transparent;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}

.ls-play-btn {
  width: 36px;
  height: 36px;
  border-radius: 50%;
  border: 0;
  background: rgba(255, 255, 255, 0.94);
  color: #111116;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  box-shadow: 0 4px 14px rgba(0, 0, 0, 0.30);
}

.ls-scrub-hit {
  padding: 6px 0;
  cursor: pointer;
  touch-action: none;
}

.ls-scrub-track {
  position: relative;
  height: 4px;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.24);
  overflow: hidden;
  transition: height 160ms var(--spring-ease);
}

.ls-scrub-track.is-scrubbing {
  height: 8px;
}

.ls-scrub-climax {
  position: absolute;
  top: 0;
  bottom: 0;
  background: rgba(176, 214, 255, 0.45);
  pointer-events: none;
}

.ls-scrub-fill {
  position: relative;
  z-index: 1;
  width: 100%;
  height: 100%;
  background: rgba(255, 255, 255, 0.95);
  border-radius: 999px;
  transform-origin: left center;
}

.ls-right-col {
  display: flex;
  flex-direction: column;
  min-height: 0;
  height: 100%;
  overflow: hidden;
}

/* Smooth Pure-GPU Internal Transitions for Landscape Studio */
.ls-stage-fade-enter-active,
.ls-pane-fade-enter-active {
  transition:
    opacity 220ms ease,
    transform 280ms var(--spring-ease);
}
.ls-stage-fade-leave-active,
.ls-pane-fade-leave-active {
  transition:
    opacity 140ms ease,
    transform 160ms ease;
}
.ls-stage-fade-enter-from {
  opacity: 0;
  transform: scale3d(0.97, 0.97, 1);
}
.ls-stage-fade-leave-to {
  opacity: 0;
  transform: scale3d(0.98, 0.98, 1);
}
.ls-pane-fade-enter-from {
  opacity: 0;
  transform: translate3d(0, 10px, 0);
}
.ls-pane-fade-leave-to {
  opacity: 0;
  transform: translate3d(0, -6px, 0);
}

.ls-art-swap-enter-active {
  transition:
    opacity 220ms ease,
    transform 290ms var(--spring-ease);
}
.ls-art-swap-leave-active {
  transition:
    opacity 130ms ease,
    transform 140ms ease;
}
.ls-art-swap-enter-from {
  opacity: 0;
  transform: scale3d(0.88, 0.88, 1);
}
.ls-art-swap-leave-to {
  opacity: 0;
  transform: scale3d(0.92, 0.92, 1);
}

.ls-volume-row {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 0 2px;
}
.ls-volume-hit {
  flex: 1;
  min-width: 0;
  padding: 8px 0;
  cursor: pointer;
  touch-action: none;
  user-select: none;
  outline: none;
}
.ls-volume-track {
  height: 4px;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.25);
  overflow: hidden;
  transition: height 180ms var(--spring-ease);
}
.ls-volume-track.is-dragging {
  height: 8px;
}
.ls-volume-fill {
  height: 100%;
  background: rgba(255, 255, 255, 0.94);
  border-radius: 999px;
}
</style>
