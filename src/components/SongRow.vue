<script lang="ts">
// Module-level tracker so swiping open one row smoothly closes any previously opened row (authentic iOS behavior).
let activeSwipeCloser: (() => void) | null = null;
</script>

<script setup lang="ts">
import { computed, onUnmounted, ref } from 'vue';
import { Icon } from '@iconify/vue';
import iconDots from '@iconify/icons-tabler/dots';
import iconMusic from '@iconify/icons-tabler/music';
import iconHeart from '@iconify/icons-tabler/heart';
import iconHeartFilled from '@iconify/icons-tabler/heart-filled';
import iconPlaylistAdd from '@iconify/icons-tabler/playlist-add';
import iconCheck from '@iconify/icons-tabler/check';
import type { PlaylistActionContext, Song } from '@/types/music';
import { usePlayerStore } from '@/stores/player';
import { useSettingsStore } from '@/stores/settings';
import { visibleCoverUrlFor } from '@/services/playback/localOfflineGuard';
import { formatArtistDisplayName } from '@/services/itunes/itunesClient';
import {
  ensureItunesMetaLoaded,
  getItunesMetaOverride,
} from '@/services/itunes/itunesMeta';
import { useUiStore } from '@/stores/ui';
import { useI18n } from '@/i18n';
import { echoSystem } from '@/native/echoSystem';
import HrBadge from './HrBadge.vue';
import TitleMarkerBadges from './TitleMarkerBadges.vue';
import { titleBadgeKind } from '@/services/playback/hiResBadge';

const ACTION_WIDTH = 136;

const props = withDefaults(
  defineProps<{
    song: Song;
    index?: number;
    showCover?: boolean;
    showIndex?: boolean;
    highlighted?: boolean;
    playlistContext?: PlaylistActionContext | null;
    selectable?: boolean;
    selected?: boolean;
    showDuration?: boolean;
  }>(),
  {
    showCover: true,
    showIndex: false,
    showDuration: false,
  },
);

const emit = defineEmits<{
  play: [song: Song];
  'toggle-select': [song: Song];
}>();

const player = usePlayerStore();
const settings = useSettingsStore();
void ensureItunesMetaLoaded();
// iTunes 補齊封面（已下載 data URL）優先；其餘沿用本地離線守衛。
const visibleCoverUrl = computed(
  () =>
    getItunesMetaOverride(props.song)?.coverDataUrl ||
    visibleCoverUrlFor(props.song, settings.localOfflineModeEnabled),
);
const displayArtist = computed(() =>
  formatArtistDisplayName(
    player.displayTextOf(props.song.artist),
    props.song.artistEnglishName || getItunesMetaOverride(props.song)?.artistEnglishName,
  ),
);
const ui = useUiStore();
const { t } = useI18n();

const isCurrent = computed(
  () => Boolean(player.currentSong && player.currentSong.id === props.song.id && player.currentSong.hash === props.song.hash),
);

const isFavorited = computed(() => player.isSongFavorite(props.song));
// HR badge (v2.4): after the title, only for actual 24-bit+ lossless files
// (scanner codec/bitDepth on the song). Cheap pure check per row; the badge
// component only mounts for qualifying rows, so long lists stay light.
// Title-slot badge (v2.8.1): ADM > HR > HiFi > AAC, same slot logic
// as the playback page.
const rowTitleBadge = computed(() => titleBadgeKind(props.song, props.song));

const durationText = computed(() => {
  const total = Math.max(0, Math.round(props.song.duration || 0));
  if (!total) return '';
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
});

const swipeX = ref(0);
const swiping = ref(false);

let longPressTimer: ReturnType<typeof setTimeout> | null = null;
let triggeredLongPress = false;
let startX = 0;
let startY = 0;
let startOffset = 0;
let gestureAxis: 'none' | 'x' | 'y' = 'none';
let justSwiped = false;

function closeSwipe() {
  swipeX.value = 0;
  swiping.value = false;
  if (activeSwipeCloser === closeSwipe) {
    activeSwipeCloser = null;
  }
}

function clearLongPress() {
  if (longPressTimer) {
    clearTimeout(longPressTimer);
    longPressTimer = null;
  }
}

function onTouchStart(e: TouchEvent) {
  if (props.selectable) return;
  const t = e.touches[0];
  if (!t) return;
  triggeredLongPress = false;
  justSwiped = false;
  startX = t.clientX;
  startY = t.clientY;
  startOffset = swipeX.value;
  gestureAxis = 'none';

  if (activeSwipeCloser && activeSwipeCloser !== closeSwipe) {
    activeSwipeCloser();
  }

  if (swipeX.value === 0) {
    longPressTimer = setTimeout(() => {
      triggeredLongPress = true;
      echoSystem.haptic('heavy');
      ui.openSongActions(props.song, props.playlistContext ?? null);
    }, 460);
  }
}

function onTouchMove(e: TouchEvent) {
  if (props.selectable) return;
  const t = e.touches[0];
  if (!t) return;
  const dx = t.clientX - startX;
  const dy = t.clientY - startY;

  if (Math.abs(dx) > 6 || Math.abs(dy) > 6) {
    clearLongPress();
  }

  if (gestureAxis === 'none') {
    if (Math.abs(dx) > 10 && Math.abs(dx) > Math.abs(dy) * 1.35) {
      if (dx < 0 || startOffset < 0) {
        gestureAxis = 'x';
        swiping.value = true;
      }
    } else if (Math.abs(dy) > 8 && Math.abs(dy) >= Math.abs(dx)) {
      gestureAxis = 'y';
      if (swipeX.value < 0) closeSwipe();
    }
  }

  if (gestureAxis === 'x') {
    e.preventDefault();
    let next = startOffset + dx;
    if (next > 0) next = 0;
    if (next < -ACTION_WIDTH) {
      next = -ACTION_WIDTH + (next + ACTION_WIDTH) * 0.25;
    }
    swipeX.value = next;
  }
}

function onTouchEnd() {
  clearLongPress();
  if (gestureAxis === 'x') {
    swiping.value = false;
    justSwiped = true;
    const shouldOpen = swipeX.value < -54;
    if (shouldOpen) {
      if (startOffset === 0) echoSystem.haptic('selection');
      swipeX.value = -ACTION_WIDTH;
      activeSwipeCloser = closeSwipe;
    } else {
      closeSwipe();
    }
  }
  gestureAxis = 'none';
}

function onRowClick() {
  if (props.selectable) {
    echoSystem.haptic('selection');
    emit('toggle-select', props.song);
    return;
  }
  if (triggeredLongPress || justSwiped) {
    triggeredLongPress = false;
    justSwiped = false;
    return;
  }
  if (swipeX.value < -4) {
    closeSwipe();
    return;
  }
  emit('play', props.song);
}

function openActionsMenu() {
  ui.openSongActions(props.song, props.playlistContext ?? null);
}

function onSwipePlayNext() {
  closeSwipe();
  player.addToQueueNext(props.song);
}

function onSwipeToggleFavorite() {
  closeSwipe();
  void player.toggleFavorite(props.song);
}

onUnmounted(() => {
  clearLongPress();
  if (activeSwipeCloser === closeSwipe) {
    activeSwipeCloser = null;
  }
});
</script>

<template>
  <div class="song-row-shell" :class="{ 'is-highlighted': highlighted }">
    <!-- Lazy-mounted iOS Swipe-Left Action Tray (0 extra DOM nodes while scrolling vertically) -->
    <div v-if="swipeX < -1 || swiping" class="swipe-actions" :aria-label="t('song.quickActions')">
      <button
        type="button"
        class="swipe-action-btn is-next"
        @click.stop="onSwipePlayNext"
      >
        <Icon :icon="iconPlaylistAdd" class="w-5 h-5" />
        <span>{{ t('song.playNext') }}</span>
      </button>
      <button
        type="button"
        class="swipe-action-btn is-fav"
        @click.stop="onSwipeToggleFavorite"
      >
        <Icon :icon="isFavorited ? iconHeartFilled : iconHeart" class="w-5 h-5" />
        <span>{{ isFavorited ? t('song.unfavorite') : t('song.favorite') }}</span>
      </button>
    </div>

    <div
      class="song-row"
      :class="{ 'is-swiping': swiping }"
      :style="swipeX !== 0 ? { transform: `translate3d(${swipeX}px, 0, 0)` } : undefined"
      role="button"
      tabindex="0"
      @click="onRowClick"
      @touchstart.passive="onTouchStart"
      @touchmove="onTouchMove"
      @touchend.passive="onTouchEnd"
      @touchcancel.passive="onTouchEnd"
      @contextmenu.prevent="!selectable && openActionsMenu()"
    >
      <div
        v-if="selectable"
        class="song-checkbox w-5.5 h-5.5 rounded-full flex items-center justify-center shrink-0"
        :class="
          selected
            ? 'is-checked am-accent-bg text-[var(--accent-fg)] shadow-xs'
            : 'border-2 border-[var(--text-tertiary)]/60 bg-transparent'
        "
      >
        <Icon v-if="selected" :icon="iconCheck" class="w-3.5 h-3.5" />
      </div>

      <div v-if="showCover" class="song-cover" data-song-cover>
        <img v-if="visibleCoverUrl" :src="visibleCoverUrl" :alt="song.title" loading="lazy" class="w-full h-full object-cover" />
        <div v-else class="w-full h-full flex items-center justify-center bg-[var(--bg-subtle)] text-[var(--text-tertiary)]">
          <Icon :icon="iconMusic" class="w-4.5 h-4.5" />
        </div>
        <div v-if="isCurrent" class="song-playing-overlay">
          <div class="eq-bars" :class="{ paused: !player.isPlaying }">
            <span /><span /><span />
          </div>
        </div>
      </div>

      <!-- Apple Music iOS Top 100 Rankings Order: Flush-Left Cover -> Compact Bold Rank Numeral -> Title/Artist -->
      <div
        v-if="showIndex && index !== undefined && showCover"
        class="w-6 text-center text-[14.5px] tabular-nums shrink-0"
        :class="
          isCurrent
            ? 'am-accent-text font-extrabold'
            : index < 3
              ? 'am-accent-text font-bold'
              : 'text-[var(--text-secondary)] font-semibold'
        "
        data-song-rank-index
      >
        {{ index + 1 }}
      </div>

      <div
        v-else-if="!showCover && index !== undefined"
        class="w-6 flex items-center justify-center text-center text-[13.5px] font-medium tabular-nums shrink-0"
        :class="isCurrent ? 'am-accent-text font-semibold' : 'text-[var(--text-tertiary)]'"
        data-song-track-index
      >
        <div v-if="isCurrent" class="eq-bars eq-bars-accent" :class="{ paused: !player.isPlaying }">
          <span /><span /><span />
        </div>
        <template v-else>{{ index + 1 }}</template>
      </div>

      <div class="song-row-body flex-1 min-w-0 py-2.5 am-hairline-b flex items-center gap-2">
        <div class="flex-1 min-w-0">
          <div class="title-badge-row" data-title-badge-row="list">
            <span
              class="title-badge-row__title text-[15.5px] font-medium truncate leading-snug tracking-[-0.01em]"
              :class="[
                isCurrent ? 'am-accent-text font-semibold' : 'text-[var(--text-primary)]',
                song.isGray ? 'opacity-55' : '',
              ]"
            >
              {{ player.displayTextOf(song.title) }}
            </span>
            <HrBadge
              v-if="rowTitleBadge"
              :kind="rowTitleBadge"
              :data-songrow-hr-badge="rowTitleBadge === 'hr' ? '' : undefined"
              :data-songrow-hifi-badge="rowTitleBadge === 'hifi' ? '' : undefined"
              data-songrow-quality-badge
            />
            <TitleMarkerBadges :song="song" />
          </div>
          <div class="flex items-center gap-1.5 mt-0.5 min-w-0">
            <span v-if="song.isGray" class="am-badge am-badge-gray">{{ t('song.unblockTag') }}</span>
            <span class="text-[12.5px] text-[var(--text-secondary)] truncate leading-tight">
              {{ displayArtist }}
            </span>
          </div>
        </div>

        <span
          v-if="showDuration && durationText"
          class="text-[12.5px] text-[var(--text-secondary)] tabular-nums shrink-0"
          data-song-duration
        >
          {{ durationText }}
        </span>

        <button
          v-if="!selectable"
          type="button"
          class="w-10 h-10 -mr-1 rounded-full flex items-center justify-center bg-transparent border-0 text-[var(--text-secondary)] am-tap shrink-0"
          :aria-label="t('song.actions')"
          @click.stop="openActionsMenu"
        >
          <Icon :icon="iconDots" class="w-5 h-5" />
        </button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.song-row-shell {
  position: relative;
  overflow: hidden;
  contain: layout style;
  transition: background-color 420ms ease;
}

.song-row-shell.is-highlighted {
  background-color: rgba(52, 86, 190, 0.16);
}

.swipe-actions {
  position: absolute;
  top: 0;
  right: 0;
  bottom: 0;
  width: 136px;
  display: flex;
}

.swipe-action-btn {
  flex: 1;
  border: 0;
  color: #ffffff;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 3px;
  font-size: 11px;
  font-weight: 600;
  cursor: pointer;
}

.swipe-action-btn.is-next {
  background: #5856d6;
}

.swipe-action-btn.is-fav {
  background: var(--accent);
}

.song-row-shell:last-child .song-row-body {
  border-bottom-color: transparent;
}

.song-row {
  position: relative;
  z-index: 1;
  display: flex;
  align-items: center;
  min-height: 58px;
  gap: 11px;
  padding: 0 18px;
  cursor: pointer;
  background-color: var(--bg-canvas);
  transition: transform 260ms var(--spring-snappy), background-color 140ms ease;
}

.song-row.is-swiping {
  transition: none;
}

.song-row:active {
  background-color: var(--bg-subtle);
}

.song-cover {
  position: relative;
  width: 48px;
  height: 48px;
  border-radius: 5px;
  overflow: hidden;
  flex-shrink: 0;
  border: 0.5px solid rgba(128, 128, 128, 0.16);
  box-shadow: 0 1px 4px rgba(0, 0, 0, 0.08);
}

.song-playing-overlay {
  position: absolute;
  inset: 0;
  background: rgba(0, 0, 0, 0.42);
  display: flex;
  align-items: center;
  justify-content: center;
}

.eq-bars {
  display: flex;
  align-items: flex-end;
  gap: 2.5px;
  height: 14px;
}
.eq-bars span {
  width: 3px;
  border-radius: 2px;
  background: #ffffff;
  animation: eq-bounce 0.9s ease-in-out infinite;
}
.eq-bars span:nth-child(1) { height: 7px; animation-delay: 0s; }
.eq-bars span:nth-child(2) { height: 14px; animation-delay: 0.2s; }
.eq-bars span:nth-child(3) { height: 9px; animation-delay: 0.4s; }
.eq-bars.paused span { animation-play-state: paused; }
.eq-bars-accent span { background: var(--accent); }

@keyframes eq-bounce {
  0%, 100% { transform: scaleY(0.45); }
  50% { transform: scaleY(1); }
}

.am-badge {
  font-size: 9px;
  font-weight: 700;
  letter-spacing: 0.02em;
  padding: 1px 4px;
  border-radius: 4px;
  background: var(--bg-subtle);
  color: var(--text-secondary);
  flex-shrink: 0;
}
.am-badge-gray {
  color: var(--accent);
}

.song-checkbox {
  transition:
    transform 240ms var(--spring-pop),
    background-color 180ms ease,
    border-color 180ms ease;
}

.song-checkbox.is-checked {
  transform: scale(1.06);
  animation: song-check-pop 280ms var(--spring-pop);
}

@keyframes song-check-pop {
  0% {
    transform: scale(0.76);
  }
  60% {
    transform: scale(1.16);
  }
  100% {
    transform: scale(1.06);
  }
}
</style>
