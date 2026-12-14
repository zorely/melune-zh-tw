<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue';
import { isHiResSpec } from '@/services/playback/hiResBadge';
import { useRouter } from 'vue-router';
import { Icon } from '@iconify/vue';
import iconPlayerPlayFilled from '@iconify/icons-tabler/player-play-filled';
import iconPlayerPauseFilled from '@iconify/icons-tabler/player-pause-filled';
import iconPlayerTrackPrevFilled from '@iconify/icons-tabler/player-track-prev-filled';
import iconPlayerTrackNextFilled from '@iconify/icons-tabler/player-track-next-filled';
import iconHeart from '@iconify/icons-tabler/heart';
import iconHeartFilled from '@iconify/icons-tabler/heart-filled';
import iconRepeat from '@iconify/icons-tabler/repeat';
import iconRepeatOnce from '@iconify/icons-tabler/repeat-once';
import iconArrowsShuffle from '@iconify/icons-tabler/arrows-shuffle';
import iconMessageQuote from '@iconify/icons-tabler/blockquote';
import iconPlaylist from '@iconify/icons-tabler/playlist';
import iconMessageCircle from '@iconify/icons-tabler/message-circle';
import iconAdjustments from '@iconify/icons-tabler/adjustments';
import iconBadgeCc from '@iconify/icons-tabler/badge-cc';
import iconVolume from '@iconify/icons-tabler/volume';
import iconVolume2 from '@iconify/icons-tabler/volume-2';
import iconVolume3 from '@iconify/icons-tabler/volume-3';
import iconHeadphones from '@iconify/icons-tabler/headphones';
import iconDevices from '@iconify/icons-tabler/devices';
import iconCheck from '@iconify/icons-tabler/check';
import iconArrowsMaximize from '@iconify/icons-tabler/arrows-maximize';
import iconMusic from '@iconify/icons-tabler/music';
import { openArtistProfileFromSong } from '@/services/playback/artistNavigation';
import { usePlayerStore } from '@/stores/player';
import { usePluginsStore } from '@/stores/plugins';
import { useSettingsStore } from '@/stores/settings';
import { useUiStore } from '@/stores/ui';
import { useI18n } from '@/i18n';
import { useDesktopStore } from './desktopState';
import DesktopAudioFxPopover from './components/DesktopAudioFxPopover.vue';
import DesktopPlaybackOptionsPopover from './components/DesktopPlaybackOptionsPopover.vue';
import DesktopConnectPopover from './components/DesktopConnectPopover.vue';
import DesktopSpectrumVisualizer from './components/DesktopSpectrumVisualizer.vue';
import DesktopSmartImage from './components/DesktopSmartImage.vue';
import { useConnectStore } from '@/services/sync/meluneConnectService';
import { useOpticalGlassLens } from '@/composables/useOpticalGlassLens';

const router = useRouter();
const player = usePlayerStore();
const plugins = usePluginsStore();
const settings = useSettingsStore();
const ui = useUiStore();
const desktop = useDesktopStore();
const connect = useConnectStore();
const { t } = useI18n();

const scrubbing = ref(false);
const scrubRatio = ref(0);
const hoverRatio = ref<number | null>(null);
const deviceMenuOpen = ref(false);
const devicePopoverRef = ref<HTMLElement | null>(null);
const audioFxAnchorRef = ref<HTMLElement | null>(null);
const qualityAnchorRef = ref<HTMLElement | null>(null);
const connectAnchorRef = ref<HTMLElement | null>(null);
const scrubberRef = ref<HTMLElement | null>(null);
const volumeSliderRef = ref<HTMLElement | null>(null);
const dockArtRef = ref<HTMLElement | null>(null);
const dockMetaRef = ref<HTMLElement | null>(null);
const dockCapsuleRef = ref<HTMLElement | null>(null);
useOpticalGlassLens(dockCapsuleRef, 'dock', 22);
const volumeDragging = ref(false);
const volumeHovered = ref(false);

// 60fps interpolated timeline clock + optimistic post-seek lock (zero progress snap-back)
const smoothTimeMs = ref(player.currentTimeMs);
let rafId: number | null = null;
let postSeekLockUntil = 0;
let postSeekTargetMs = 0;

const song = computed(() => player.currentSong);
const durationMs = computed(() => Math.max(0, player.durationMs || (song.value?.duration || 0) * 1000));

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
  if (player.isPlaying && !player.isBuffering) {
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
  () => [player.isPlaying, player.isBuffering] as const,
  ([playing, buffering]) => {
    syncClockNow();
    if (playing && !buffering) {
      startClockLoop();
    } else {
      stopClockLoop();
    }
  },
  { immediate: true },
);

watch(
  () => player.currentTimeMs,
  () => {
    if (!scrubbing.value) {
      syncClockNow();
    }
  },
);

watch(
  () => player.currentSong?.hash || player.currentSong?.id || '',
  () => {
    postSeekLockUntil = 0;
    smoothTimeMs.value = player.currentTimeMs;
  },
);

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

const playModeIcon = computed(() => {
  if (player.playMode === 'repeat-one') return iconRepeatOnce;
  if (player.playMode === 'shuffle') return iconArrowsShuffle;
  return iconRepeat;
});

const playModeLabel = computed(() => {
  if (player.playMode === 'repeat-one') return t('desktop.dock.modeRepeatOne');
  if (player.playMode === 'shuffle') return t('desktop.dock.modeShuffle');
  return t('desktop.dock.modeLoop');
});

const qualityBadge = computed(() => {
  const sp = player.activeAudioSpec;
  if (sp && sp.codec) {
    const codecUpper = sp.codec.toUpperCase();
    if (codecUpper.startsWith('DSD')) {
      return { text: codecUpper, accent: true };
    }
    if (isHiResSpec(sp)) {
      return { text: 'Hi-Res', accent: true };
    }
    if (codecUpper === 'FLAC' || codecUpper === 'ALAC' || codecUpper === 'WAV') {
      return { text: codecUpper, accent: true };
    }
    if (sp.bitrateKbps >= 256) {
      return { text: 'HQ', accent: false };
    }
    return { text: codecUpper, accent: false };
  }
  const q = player.activeStreamQuality || settings.quality;
  if (q === 'high') return { text: 'Hi-Res', accent: true };
  if (q === 'flac') return { text: 'FLAC', accent: true };
  if (q === '320') return { text: 'HQ', accent: false };
  return { text: '128k', accent: false };
});

const qualityTooltip = computed(() => {
  const sp = player.activeAudioSpec;
  if (sp && sp.codec) {
    const sr = sp.sampleRate ? `${(sp.sampleRate / 1000).toFixed(sp.sampleRate % 1000 === 0 ? 0 : 1)}kHz` : '';
    const bits = sp.bitDepth ? `${sp.bitDepth}bit` : '';
    const kbps = sp.bitrateKbps ? `${sp.bitrateKbps}kbps` : '';
    return [sp.codec, sr, bits, kbps].filter(Boolean).join(' · ');
  }
  return t('desktop.playback.qualityBtnHint');
});

const hasAnyAudioFxActive = computed(
  () =>
    player.activeSongEffectId !== 'off' ||
    settings.songEffectId !== 'off' ||
    settings.eqPreset !== 'flat' ||
    Boolean(settings.spatialEffectId),
);

const volumeIcon = computed(() => {
  if (desktop.muted || desktop.volume <= 0.001) return iconVolume3;
  if (desktop.volume < 0.5) return iconVolume2;
  return iconVolume;
});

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
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

function ratioFromPointer(clientX: number): number {
  const el = scrubberRef.value;
  if (!el) return 0;
  const rect = el.getBoundingClientRect();
  if (rect.width <= 0) return 0;
  return Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
}

function onScrubDown(e: PointerEvent) {
  if (!song.value || durationMs.value <= 0) return;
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

function volumeRatioFromPointer(clientX: number): number {
  const el = volumeSliderRef.value;
  if (!el) return desktop.volume;
  const rect = el.getBoundingClientRect();
  if (rect.width <= 0) return desktop.volume;
  return Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
}

function onVolumePointerDown(e: PointerEvent) {
  volumeDragging.value = true;
  desktop.setVolume(volumeRatioFromPointer(e.clientX));
  (e.currentTarget as HTMLElement | null)?.setPointerCapture?.(e.pointerId);
}

function onVolumePointerMove(e: PointerEvent) {
  if (!volumeDragging.value) return;
  desktop.setVolume(volumeRatioFromPointer(e.clientX));
}

function onVolumePointerUp() {
  volumeDragging.value = false;
}

function onVolumeWheel(e: WheelEvent) {
  e.preventDefault();
  desktop.adjustVolume(e.deltaY < 0 ? 0.05 : -0.05);
}

function openArtist() {
  if (!song.value) return;
  void openArtistProfileFromSong(song.value, router, ui, {
    resolving: t('artist.resolving'),
    notFound: t('artist.notFound'),
  });
}

async function toggleDeviceMenu() {
  if (!deviceMenuOpen.value) {
    desktop.closeDockPopover();
  }
  deviceMenuOpen.value = !deviceMenuOpen.value;
  if (deviceMenuOpen.value) {
    await desktop.refreshOutputDevices();
  }
}

function toggleAudioFxPopover() {
  deviceMenuOpen.value = false;
  desktop.toggleDockPopover('audioFx');
}

function togglePlaybackOptionsPopover() {
  deviceMenuOpen.value = false;
  desktop.toggleDockPopover('playbackOptions');
}

function toggleConnectPopover() {
  deviceMenuOpen.value = false;
  desktop.toggleDockPopover('connect');
  if (desktop.activeDockPopover === 'connect') {
    void connect.refreshPcHostInfo();
  }
}

async function pickOutputDevice(deviceId: string, name: string) {
  const ok = await desktop.selectOutputDevice(deviceId);
  deviceMenuOpen.value = false;
  if (ok) {
    ui.showToast(t('desktop.dock.outputSwitched', { name }));
  }
}

function onGlobalClick(e: MouseEvent) {
  const target = e.target as Node | null;
  if (deviceMenuOpen.value && target) {
    const insideAnchor = devicePopoverRef.value?.contains(target);
    const insidePopover = (target as HTMLElement)?.closest?.('[data-desktop-output-popover]');
    if (!insideAnchor && !insidePopover) {
      deviceMenuOpen.value = false;
    }
  }
  if (desktop.activeDockPopover === 'audioFx' && target) {
    const insideAnchor = audioFxAnchorRef.value?.contains(target);
    const insidePopover = (target as HTMLElement)?.closest?.('[data-desktop-audiofx-popover]');
    if (!insideAnchor && !insidePopover) {
      desktop.closeDockPopover();
    }
  } else if (desktop.activeDockPopover === 'playbackOptions' && target) {
    const insideAnchor = qualityAnchorRef.value?.contains(target);
    const insidePopover = (target as HTMLElement)?.closest?.('[data-desktop-playback-options-popover]');
    if (!insideAnchor && !insidePopover) {
      desktop.closeDockPopover();
    }
  } else if (desktop.activeDockPopover === 'connect' && target) {
    const insideAnchor = connectAnchorRef.value?.contains(target);
    const insidePopover = (target as HTMLElement)?.closest?.('[data-desktop-connect-popover]');
    if (!insideAnchor && !insidePopover) {
      desktop.closeDockPopover();
    }
  }
}

onMounted(() => {
  document.addEventListener('mousedown', onGlobalClick);
});

onUnmounted(() => {
  stopClockLoop();
  document.removeEventListener('mousedown', onGlobalClick);
});
</script>

<template>
  <footer class="w-full shrink-0 relative z-30" data-desktop-player-dock>
    <!-- Floating Dock Popovers MUST live outside .dt-player-dock (.dt-player-dock > * uses position:relative; z-index:1 for optical refraction!) -->
    <!-- Anchored EchoMusic-style Audio FX & EQ Floating Popover -->
    <div
      class="absolute left-1/2 -translate-x-1/2 bottom-[80px] z-[96] pointer-events-auto"
      data-dock-popover-layer="audioFx"
    >
      <DesktopAudioFxPopover
        :open="desktop.activeDockPopover === 'audioFx'"
        placement="dock"
        @close="desktop.closeDockPopover()"
      />
    </div>

    <!-- Anchored Quality / Transition / Speed / Sleep Timer Floating Popover -->
    <div
      class="absolute left-2 bottom-[80px] z-[96] pointer-events-auto"
      data-dock-popover-layer="playbackOptions"
    >
      <DesktopPlaybackOptionsPopover :open="desktop.activeDockPopover === 'playbackOptions'" />
    </div>

    <!-- Anchored MIYIN Connect Zero-Friction Device Handoff Popover -->
    <div
      class="absolute right-2 bottom-[80px] z-[96] pointer-events-auto"
      data-dock-popover-layer="connect"
    >
      <DesktopConnectPopover :open="desktop.activeDockPopover === 'connect'" />
    </div>

    <!-- Anchored Audio Output Device Switcher Popover (isolated above optical lens rim!) -->
    <div
      class="absolute right-2 bottom-[80px] z-[96] pointer-events-auto"
      data-dock-popover-layer="outputDevice"
    >
      <Transition name="dt-popover">
        <div
          v-if="deviceMenuOpen"
          class="dt-popover dt-popover-origin-br w-[268px] max-h-[calc(100vh-148px)] rounded-[16px] p-2 select-none"
          data-desktop-output-popover
          @mousedown.stop
          @click.stop
        >
          <div class="px-2 py-1 text-[11px] font-semibold text-[var(--text-tertiary)]">
            {{ t('desktop.dock.outputDeviceHeader') }}
          </div>
          <div v-if="desktop.loadingDevices" class="px-2 py-3 text-[12px] text-[var(--text-tertiary)] text-center">
            {{ t('desktop.dock.outputLoading') }}
          </div>
          <div v-else-if="desktop.outputDevices.length === 0" class="px-2 py-3 text-[12px] text-[var(--text-tertiary)] text-center">
            {{ t('desktop.dock.outputDefault') }}
          </div>
          <div v-else class="space-y-0.5 max-h-[220px] dt-scroll">
            <button
              v-for="dev in desktop.outputDevices"
              :key="dev.id"
              type="button"
              class="w-full px-2.5 py-2 rounded-xl border-0 flex items-center gap-2 text-left text-[12px] cursor-pointer transition-colors"
              :class="
                dev.isSelected
                  ? 'bg-[var(--dt-selected-row)] am-accent-text font-semibold'
                  : 'bg-transparent text-[var(--text-primary)] hover:bg-[var(--dt-hover-row)]'
              "
              @click="pickOutputDevice(dev.id, dev.name)"
            >
              <span class="truncate flex-1">{{ dev.name }}</span>
              <Icon v-if="dev.isSelected" :icon="iconCheck" class="w-4 h-4 shrink-0" />
            </button>
          </div>
        </div>
      </Transition>
    </div>

    <div
      ref="dockCapsuleRef"
      class="dt-player-dock dt-dock-shell relative w-full h-[70px] rounded-[18px] select-none"
      data-desktop-floating-dock-capsule
    >
      <!-- Left: Artwork (click -> Immersive Stage) with Cover Breathing Aura + Track Info + Heart + Honest Quality Badge -->
      <div class="min-w-0 flex items-center gap-3">
        <div class="relative shrink-0">
          <div
            v-if="song"
            class="dt-dock-cover-aura"
            :class="{ 'is-playing': player.isPlaying }"
            aria-hidden="true"
            data-dock-cover-aura
          />
          <button
            ref="dockArtRef"
            type="button"
            class="dt-dock-art group relative z-10 w-[52px] h-[52px] rounded-[10px] overflow-hidden border border-[var(--dt-panel-border)] bg-[var(--bg-subtle)] p-0 cursor-pointer shadow-sm"
            :disabled="!song"
            :title="t('desktop.dock.expandStage')"
            @click="song && desktop.openImmersive(undefined, dockArtRef, dockMetaRef)"
          >
            <DesktopSmartImage
              v-if="song?.coverUrl"
              :src="song.coverUrl"
              :alt="song.title"
              img-class="w-full h-full object-cover transition-transform duration-150 group-hover:scale-105"
            />
            <div v-else class="w-full h-full flex items-center justify-center text-[var(--text-tertiary)]">
              <Icon :icon="iconMusic" class="w-5 h-5" />
            </div>
            <div
              v-if="song"
              class="absolute inset-0 bg-black/38 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center text-white"
            >
              <Icon :icon="iconArrowsMaximize" class="w-4 h-4" />
            </div>
          </button>
        </div>

        <div ref="dockMetaRef" class="dt-dock-meta flex-1 min-w-0">
          <!-- Row 1: 100% exclusive width for Song Title (never clipped by quality pills!) -->
          <div class="flex items-center min-w-0">
            <button
              type="button"
              class="block w-full text-[13.5px] font-semibold text-[var(--text-primary)] truncate border-0 bg-transparent p-0 text-left hover:underline cursor-pointer leading-snug"
              :title="song ? song.title : t('app.fullName')"
              data-dock-song-title
              @click="song && desktop.openImmersive(undefined, dockArtRef, dockMetaRef)"
            >
              {{ song ? song.title : t('app.fullName') }}
            </button>
          </div>

          <!-- Row 2: Live Spectrum + Artist + Compact Quality Tag (hover/click reveals full kHz/bit spec) -->
          <div class="mt-0.5 flex items-center gap-1.5 min-w-0">
            <DesktopSpectrumVisualizer
              v-if="settings.desktopSpectrumEnabled && player.isPlaying && song"
              variant="dock"
              :bar-count="6"
              class="shrink-0"
            />
            <button
              v-if="song"
              type="button"
              class="min-w-0 text-[11.5px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] truncate border-0 bg-transparent p-0 text-left cursor-pointer leading-snug"
              @click="openArtist"
            >
              {{ song.artist }}
            </button>
            <span v-else class="min-w-0 text-[11.5px] text-[var(--text-tertiary)] truncate leading-snug">
              {{ t('app.slogan') }}
            </span>
            <button
              ref="qualityAnchorRef"
              type="button"
              class="px-1.5 py-[2px] rounded-[5px] border text-[9px] font-bold tracking-wide shrink-0 leading-none cursor-pointer transition-colors"
              :class="
                desktop.activeDockPopover === 'playbackOptions'
                  ? 'border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-fg)]'
                  : qualityBadge.accent
                    ? 'border-[var(--accent)]/25 bg-[var(--accent)]/12 am-accent-text hover:bg-[var(--accent)]/22'
                    : 'border-[var(--hairline)] bg-[var(--bg-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
              "
              :title="qualityTooltip"
              data-dock-quality-btn
              @click.stop="togglePlaybackOptionsPopover"
            >
              {{ qualityBadge.text }}
            </button>
          </div>
        </div>

        <button
          v-if="song"
          type="button"
          class="w-8 h-8 rounded-full border-0 bg-transparent hover:bg-[var(--dt-hover-row)] flex items-center justify-center cursor-pointer shrink-0 transition-colors"
          :title="player.isCurrentFavorite ? t('desktop.dock.unlike') : t('desktop.dock.like')"
          @click="player.toggleFavorite(song)"
        >
          <Icon
            :icon="player.isCurrentFavorite ? iconHeartFilled : iconHeart"
            class="w-[18px] h-[18px]"
            :class="player.isCurrentFavorite ? 'text-[#ff2d55]' : 'text-[var(--text-secondary)]'"
          />
        </button>
      </div>

      <!-- Center: Transport Controls + Precision 60fps Interactive Scrubber -->
      <div class="min-w-0 flex flex-col items-center justify-center gap-1.5">
        <div class="dt-dock-transport-row flex items-center gap-3">
          <button
            type="button"
            class="w-7 h-7 rounded-full border-0 bg-transparent hover:bg-[var(--dt-hover-row)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] flex items-center justify-center cursor-pointer transition-colors"
            :title="playModeLabel"
            @click="player.cyclePlayMode()"
          >
            <Icon :icon="playModeIcon" class="w-4 h-4" />
          </button>

          <button
            type="button"
            class="w-8 h-8 rounded-full border-0 bg-transparent hover:bg-[var(--dt-hover-row)] text-[var(--text-primary)] flex items-center justify-center cursor-pointer transition-colors"
            :title="t('desktop.dock.prev')"
            @click="player.previous()"
          >
            <Icon :icon="iconPlayerTrackPrevFilled" class="w-[18px] h-[18px]" />
          </button>

          <button
            type="button"
            class="dt-spring-press w-9 h-9 rounded-full border-0 bg-[var(--text-primary)] text-[var(--bg-canvas)] hover:scale-[1.06] active:scale-95 flex items-center justify-center cursor-pointer transition-transform shadow-sm"
            :title="t('desktop.dock.playPause')"
            @click="player.togglePlay()"
          >
            <Transition name="dt-icon-morph" mode="out-in">
              <Icon
                :key="player.isPlaying ? 'pause' : 'play'"
                :icon="player.isPlaying ? iconPlayerPauseFilled : iconPlayerPlayFilled"
                class="w-[18px] h-[18px]"
              />
            </Transition>
          </button>

          <button
            type="button"
            class="w-8 h-8 rounded-full border-0 bg-transparent hover:bg-[var(--dt-hover-row)] text-[var(--text-primary)] flex items-center justify-center cursor-pointer transition-colors"
            :title="t('desktop.dock.next')"
            @click="player.next()"
          >
            <Icon :icon="iconPlayerTrackNextFilled" class="w-[18px] h-[18px]" />
          </button>

          <button
            ref="audioFxAnchorRef"
            type="button"
            class="w-7 h-7 rounded-full border-0 flex items-center justify-center cursor-pointer transition-colors"
            :class="
              desktop.activeDockPopover === 'audioFx'
                ? 'bg-[var(--dt-selected-row)] am-accent-text'
                : hasAnyAudioFxActive
                  ? 'bg-transparent am-accent-text hover:bg-[var(--dt-hover-row)]'
                  : 'bg-transparent text-[var(--text-secondary)] hover:bg-[var(--dt-hover-row)] hover:text-[var(--text-primary)]'
            "
            :title="t('desktop.dock.audioFx')"
            data-dock-audiofx-btn
            @click.stop="toggleAudioFxPopover"
          >
            <Icon :icon="iconAdjustments" class="w-4 h-4" />
          </button>

          <button
            v-if="player.activeSongEffectId !== 'off'"
            type="button"
            class="h-6 px-2.5 rounded-full border border-[var(--accent)]/35 bg-[var(--accent)]/12 am-accent-text hover:bg-[var(--accent)]/20 text-[10.5px] font-semibold flex items-center gap-1 cursor-pointer transition-all dt-spring-press shrink-0"
            :title="t('desktop.dock.restoreOriginalHint')"
            data-desktop-restore-original-pill
            @click="player.applySongEffect('off')"
          >
            <span>{{ player.activeSongEffectLabel || t('desktop.dock.effectActive') }}</span>
            <span class="opacity-70">· {{ t('desktop.dock.restoreOriginal') }}</span>
          </button>
        </div>

        <div class="w-full max-w-[460px] flex items-center gap-2">
          <span class="w-9 text-right text-[10.5px] font-medium tabular-nums text-[var(--text-tertiary)] shrink-0">
            {{ formatTime(displayedCurrentMs) }}
          </span>

          <div
            ref="scrubberRef"
            class="group relative flex-1 h-4 flex items-center cursor-pointer touch-none"
            @pointerdown="onScrubDown"
            @pointermove="onScrubMove"
            @pointerup="onScrubUp"
            @pointercancel="onScrubCancel"
            @pointerleave="hoverRatio = null"
          >
            <div class="relative w-full h-[4px] group-hover:h-[5.5px] rounded-full bg-[var(--bg-subtle)] overflow-hidden transition-all">
              <div
                v-if="climaxSpan"
                class="dt-climax-band absolute top-0 bottom-0 rounded-full pointer-events-none"
                :style="{ left: climaxSpan.leftPct, width: climaxSpan.widthPct }"
                data-climax-segment
              />
              <div
                class="relative z-[1] h-full rounded-full bg-[var(--accent)] transition-none"
                :style="{ width: `${(progressRatio * 100).toFixed(3)}%` }"
              />
            </div>

            <div
              v-if="climaxSpan"
              class="absolute top-1/2 -translate-y-1/2 -translate-x-1/2 w-[3px] h-[7px] rounded-full bg-[var(--accent)] opacity-85 pointer-events-none transition-all group-hover:h-[9px]"
              :style="{ left: climaxSpan.leftPct }"
              data-climax-marker-start
            />
            <div
              v-if="climaxSpan"
              class="absolute top-1/2 -translate-y-1/2 -translate-x-1/2 w-[3px] h-[7px] rounded-full bg-[var(--accent)] opacity-70 pointer-events-none transition-all group-hover:h-[9px]"
              :style="{ left: climaxSpan.endPct }"
              data-climax-marker-end
            />

            <div
              class="absolute top-1/2 -translate-y-1/2 -translate-x-1/2 w-2.5 h-2.5 rounded-full bg-[var(--text-primary)] shadow transition-opacity pointer-events-none z-[2]"
              :class="scrubbing ? 'opacity-100 scale-110' : 'opacity-0 group-hover:opacity-100'"
              :style="{ left: `${(progressRatio * 100).toFixed(3)}%` }"
            />

            <div
              v-if="hoverRatio !== null && durationMs > 0"
              class="dt-popover absolute -top-7 -translate-x-1/2 px-2.5 py-0.5 rounded-lg text-[10.5px] font-semibold text-[var(--text-primary)] tabular-nums whitespace-nowrap pointer-events-none z-10"
              :style="{ left: `${(hoverRatio * 100).toFixed(2)}%` }"
              data-dock-hover-bubble
            >
              {{ hoverScrubTooltip }}
            </div>
          </div>

          <span class="w-9 text-left text-[10.5px] font-medium tabular-nums text-[var(--text-tertiary)] shrink-0">
            {{ formatTime(durationMs) }}
          </span>
        </div>
      </div>

      <!-- Right: Floating Lyrics + 3-in-1 Inspector Toggles + Output Device Switcher + Volume -->
      <div class="dt-dock-right shrink-0 flex items-center justify-end gap-0.5">
        <button
          type="button"
          class="dt-dock-util-btn w-8 h-8 rounded-full border-0 flex items-center justify-center cursor-pointer transition-colors"
          :class="
            desktop.desktopLyricsState.visible
              ? 'bg-[var(--dt-selected-row)] am-accent-text'
              : 'bg-transparent text-[var(--text-secondary)] hover:bg-[var(--dt-hover-row)] hover:text-[var(--text-primary)]'
          "
          :title="t('desktop.dock.floatingLyrics')"
          @click="desktop.toggleDesktopLyrics()"
        >
          <Icon :icon="iconBadgeCc" class="w-[17px] h-[17px]" />
        </button>

        <button
          type="button"
          class="dt-dock-util-btn w-8 h-8 rounded-full border-0 flex items-center justify-center cursor-pointer transition-colors"
          :class="
            desktop.inspectorOpen && desktop.inspectorTab === 'lyrics'
              ? 'bg-[var(--dt-selected-row)] am-accent-text'
              : 'bg-transparent text-[var(--text-secondary)] hover:bg-[var(--dt-hover-row)] hover:text-[var(--text-primary)]'
          "
          :title="t('desktop.dock.lyricsPanel')"
          @click="desktop.toggleInspector('lyrics')"
        >
          <Icon :icon="iconMessageQuote" class="w-[17px] h-[17px]" />
        </button>

        <button
          type="button"
          class="dt-dock-util-btn w-8 h-8 rounded-full border-0 flex items-center justify-center cursor-pointer transition-colors"
          :class="
            desktop.inspectorOpen && desktop.inspectorTab === 'queue'
              ? 'bg-[var(--dt-selected-row)] am-accent-text'
              : 'bg-transparent text-[var(--text-secondary)] hover:bg-[var(--dt-hover-row)] hover:text-[var(--text-primary)]'
          "
          :title="t('desktop.dock.queuePanel')"
          @click="desktop.toggleInspector('queue')"
        >
          <Icon :icon="iconPlaylist" class="w-[17px] h-[17px]" />
        </button>

        <button
          type="button"
          class="dt-dock-util-btn dt-dock-comments-btn w-8 h-8 rounded-full border-0 flex items-center justify-center cursor-pointer transition-colors"
          :class="
            desktop.inspectorOpen && desktop.inspectorTab === 'comments'
              ? 'bg-[var(--dt-selected-row)] am-accent-text'
              : 'bg-transparent text-[var(--text-secondary)] hover:bg-[var(--dt-hover-row)] hover:text-[var(--text-primary)]'
          "
          :title="t('desktop.dock.commentsPanel')"
          @click="desktop.toggleInspector('comments')"
        >
          <Icon :icon="iconMessageCircle" class="w-[17px] h-[17px]" />
        </button>

        <!-- Plugin-Gated MIYIN Connect Device Handoff Button -->
        <button
          v-if="plugins.hasDeviceConnectCapability"
          ref="connectAnchorRef"
          type="button"
          class="dt-dock-util-btn relative w-8 h-8 rounded-full border-0 flex items-center justify-center cursor-pointer transition-colors"
          :class="
            desktop.activeDockPopover === 'connect'
              ? 'bg-[var(--dt-selected-row)] am-accent-text'
              : connect.hasLivePeers
                ? 'bg-transparent text-[var(--tone-success-fg)] hover:bg-[var(--dt-hover-row)]'
                : 'bg-transparent text-[var(--text-secondary)] hover:bg-[var(--dt-hover-row)] hover:text-[var(--text-primary)]'
          "
          title="迷音接力 · 多裝置聯動"
          data-dock-connect-btn
          @click.stop="toggleConnectPopover"
        >
          <Icon :icon="iconDevices" class="w-[17px] h-[17px]" />
          <span
            v-if="connect.hasLivePeers"
            class="absolute top-1.5 right-1.5 w-2 h-2 rounded-full bg-[#34c759] ring-2 ring-[var(--bg-canvas)]"
          />
        </button>

        <!-- Output Device Switcher -->
        <div ref="devicePopoverRef" class="relative">
          <button
            type="button"
            class="dt-dock-util-btn w-8 h-8 rounded-full border-0 flex items-center justify-center cursor-pointer transition-colors"
            :class="
              deviceMenuOpen
                ? 'bg-[var(--dt-selected-row)] am-accent-text'
                : 'bg-transparent text-[var(--text-secondary)] hover:bg-[var(--dt-hover-row)] hover:text-[var(--text-primary)]'
            "
            :title="t('desktop.dock.outputDevice')"
            data-dock-output-btn
            @click.stop="toggleDeviceMenu"
          >
            <Icon :icon="iconHeadphones" class="w-[17px] h-[17px]" />
          </button>
        </div>

        <!-- Custom Liquid Glass Volume Capsule Slider + Mouse Wheel -->
        <div
          class="dt-dock-vol-wrap flex items-center gap-1.5 pl-1.5 ml-0.5 border-l border-[var(--hairline)]"
          @wheel.prevent="onVolumeWheel"
        >
          <button
            type="button"
            class="dt-dock-mute-btn w-7 h-7 rounded-full border-0 bg-transparent hover:bg-[var(--dt-hover-row)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] flex items-center justify-center cursor-pointer transition-colors"
            :title="desktop.muted ? t('desktop.dock.unmute') : t('desktop.dock.mute')"
            @click="desktop.toggleMute()"
          >
            <Icon :icon="volumeIcon" class="w-4 h-4" />
          </button>

          <div
            ref="volumeSliderRef"
            class="dt-dock-vol-slider group/vol relative w-[68px] h-5 flex items-center cursor-pointer touch-none"
            role="slider"
            :aria-label="t('desktop.dock.volume')"
            :aria-valuenow="Math.round(desktop.volume * 100)"
            aria-valuemin="0"
            aria-valuemax="100"
            @pointerdown="onVolumePointerDown"
            @pointermove="onVolumePointerMove"
            @pointerup="onVolumePointerUp"
            @pointercancel="onVolumePointerUp"
            @mouseenter="volumeHovered = true"
            @mouseleave="volumeHovered = false"
          >
            <div class="w-full h-[4.5px] group-hover/vol:h-[6px] rounded-full bg-[var(--bg-subtle)] overflow-hidden transition-all shadow-[inset_0_1px_2px_rgba(0,0,0,0.12)]">
              <div
                class="h-full rounded-full bg-[var(--accent)] transition-none"
                :style="{ width: `${Math.round((desktop.muted ? 0 : desktop.volume) * 100)}%` }"
              />
            </div>

            <div
              class="absolute top-1/2 -translate-y-1/2 -translate-x-1/2 w-3 h-3 rounded-full bg-white border border-black/15 shadow-[0_2px_6px_rgba(0,0,0,0.22)] transition-transform pointer-events-none"
              :class="volumeDragging || volumeHovered ? 'scale-105 opacity-100' : 'scale-75 opacity-0'"
              :style="{ left: `${Math.round((desktop.muted ? 0 : desktop.volume) * 100)}%` }"
            />

            <div
              v-if="volumeDragging || volumeHovered"
              class="absolute -top-6 -translate-x-1/2 px-1.5 py-0.5 rounded-md bg-[var(--text-primary)] text-[var(--bg-canvas)] text-[10px] font-semibold tabular-nums pointer-events-none shadow"
              :style="{ left: `${Math.round((desktop.muted ? 0 : desktop.volume) * 100)}%` }"
            >
              {{ Math.round((desktop.muted ? 0 : desktop.volume) * 100) }}%
            </div>
          </div>
        </div>
      </div>
    </div>
  </footer>
</template>

<style scoped>
.dt-dock-shell {
  container-type: inline-size;
  display: grid;
  grid-template-columns: minmax(204px, 1.08fr) minmax(228px, 1.18fr) auto;
  align-items: center;
  gap: 10px;
  padding-inline: 14px;
  max-width: 100%;
  box-sizing: border-box;
}

.dt-dock-right {
  min-width: 0;
}

.dt-dock-util-btn {
  width: 30px;
  height: 30px;
}

.dt-dock-art {
  width: 46px;
  height: 46px;
}

@container (max-width: 860px) {
  .dt-dock-shell {
    grid-template-columns: minmax(164px, 0.96fr) minmax(204px, 1.2fr) auto;
    gap: 8px;
    padding-inline: 11px;
  }
  .dt-dock-art {
    width: 42px;
    height: 42px;
  }
  .dt-dock-util-btn {
    width: 28px;
    height: 28px;
  }
  .dt-dock-vol-wrap {
    gap: 5px;
    padding-left: 6px;
    margin-left: 2px;
  }
  .dt-dock-mute-btn {
    width: 26px;
    height: 26px;
  }
  .dt-dock-vol-slider {
    width: 54px;
  }
}

@container (max-width: 720px) {
  .dt-dock-shell {
    grid-template-columns: minmax(142px, 0.92fr) minmax(186px, 1.18fr) auto;
    gap: 6px;
    padding-inline: 10px;
  }
  .dt-dock-art {
    width: 40px;
    height: 40px;
  }
  .dt-dock-transport-row {
    gap: 6px;
  }
  .dt-dock-util-btn {
    width: 26px;
    height: 26px;
  }
  .dt-dock-comments-btn {
    display: none;
  }
  .dt-dock-vol-wrap {
    gap: 4px;
    padding-left: 5px;
    margin-left: 1px;
  }
  .dt-dock-mute-btn {
    width: 24px;
    height: 24px;
  }
  .dt-dock-vol-slider {
    width: 42px;
  }
}

@container (max-width: 600px) {
  .dt-dock-vol-slider {
    display: none;
  }
}

@container (max-width: 500px) {
  .dt-dock-shell {
    grid-template-columns: minmax(104px, 0.82fr) minmax(160px, 1.2fr) auto;
    gap: 6px;
    padding-inline: 9px;
  }
  .dt-dock-art {
    width: 36px;
    height: 36px;
  }
  .dt-dock-vol-wrap {
    display: none;
  }
}
</style>
