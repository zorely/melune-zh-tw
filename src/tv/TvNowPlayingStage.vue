<script setup lang="ts">
import { computed, nextTick, onUnmounted, ref, watch } from 'vue';
import { Icon } from '@iconify/vue';
import iconAdjustments from '@iconify/icons-tabler/adjustments-horizontal';
import iconArrowLeft from '@iconify/icons-tabler/arrow-left';
import iconBolt from '@iconify/icons-tabler/bolt';
import iconClock from '@iconify/icons-tabler/clock';
import iconDevices from '@iconify/icons-tabler/devices';
import iconHeart from '@iconify/icons-tabler/heart';
import iconHeartFilled from '@iconify/icons-tabler/heart-filled';
import iconLanguage from '@iconify/icons-tabler/language';
import iconList from '@iconify/icons-tabler/list';
import iconMicrophone from '@iconify/icons-tabler/microphone-2';
import iconMusic from '@iconify/icons-tabler/music';
import iconPhoto from '@iconify/icons-tabler/photo';
import iconPlayerPauseFilled from '@iconify/icons-tabler/player-pause-filled';
import iconPlayerPlayFilled from '@iconify/icons-tabler/player-play-filled';
import iconPlayerSkipBackFilled from '@iconify/icons-tabler/player-skip-back-filled';
import iconPlayerSkipForwardFilled from '@iconify/icons-tabler/player-skip-forward-filled';
import iconSwitchHorizontal from '@iconify/icons-tabler/switch-horizontal';
import iconTypography from '@iconify/icons-tabler/typography';
import iconX from '@iconify/icons-tabler/x';
import type { EqPresetId } from '@/constants/audioEq';
import type { AudioQuality, LyricWord, UnblockCandidate } from '@/types/music';
import { pluginRuntime } from '@/services/plugins/pluginRuntime';
import { usePlayerStore } from '@/stores/player';
import { usePluginsStore } from '@/stores/plugins';
import { useSettingsStore } from '@/stores/settings';
import { useUiStore } from '@/stores/ui';
import PureToneMark from '@/components/PureToneMark.vue';

const props = defineProps<{
  open: boolean;
  screensaverIdleMins?: number;
}>();

const emit = defineEmits<{
  (e: 'close'): void;
  (e: 'open-remote'): void;
}>();

const player = usePlayerStore();
const plugins = usePluginsStore();
const settings = useSettingsStore();
const ui = useUiStore();

const lyricsPaneRef = ref<HTMLElement | null>(null);
const rightPaneMode = ref<'lyrics' | 'queue'>('lyrics');
const quickDrawerOpen = ref(false);
const posterMode = ref(false);
const posterClock = ref('');
const posterDate = ref('');
const posterDriftIdx = ref(0);
const altCandidates = ref<UnblockCandidate[]>([]);
const altLoading = ref(false);
const nowMs = ref(0);
let tickTimer: ReturnType<typeof setInterval> | null = null;
let driftTimer: ReturnType<typeof setInterval> | null = null;
let idleTimer: ReturnType<typeof setTimeout> | null = null;

const tvQuickQualities: Array<{ id: AudioQuality; label: string }> = [
  { id: 'high', label: 'Hi-Res 母带' },
  { id: 'flac', label: '无损 FLAC' },
  { id: '320', label: '高品 320K' },
  { id: '128', label: '标准 128K' },
];

const tvQuickEqs: Array<{ id: Exclude<EqPresetId, 'custom'>; label: string }> = [
  { id: 'flat', label: '原声直出' },
  { id: 'live', label: '客厅影院环绕' },
  { id: 'bass', label: '重低音增强' },
  { id: 'vocal', label: '清晰人声' },
  { id: 'night', label: '深夜轻柔' },
];

const OLED_DRIFT_OFFSETS: Array<[number, number]> = [
  [0, 0],
  [16, -10],
  [-14, 12],
  [12, 10],
  [-16, -8],
];

const posterDriftStyle = computed(() => {
  const [x, y] = OLED_DRIFT_OFFSETS[posterDriftIdx.value % OLED_DRIFT_OFFSETS.length];
  return { transform: `translate3d(${x}px, ${y}px, 0)` };
});

const activeLyricLineObj = computed(() => {
  const lines = lyricLines.value;
  if (!lines.length || activeLineIndex.value < 0) return null;
  return lines[activeLineIndex.value] || null;
});

const nextLyricLineText = computed(() => {
  const lines = lyricLines.value;
  if (!lines.length || activeLineIndex.value < 0) return '';
  return lines[activeLineIndex.value + 1]?.text || '';
});

function updatePosterClock() {
  const d = new Date();
  const wk = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'][d.getDay()] || '';
  posterClock.value = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  posterDate.value = `${d.getMonth() + 1}月${d.getDate()}日 · ${wk}`;
}

function clearIdleScreensaverTimer() {
  if (idleTimer) {
    clearTimeout(idleTimer);
    idleTimer = null;
  }
}

function armIdleScreensaverTimer() {
  clearIdleScreensaverTimer();
  const mins = Number(props.screensaverIdleMins || 0);
  if (!props.open || posterMode.value || quickDrawerOpen.value || mins <= 0) return;
  idleTimer = setTimeout(() => {
    if (props.open && !quickDrawerOpen.value && player.currentSong) {
      enterPosterMode();
    }
  }, mins * 60 * 1000);
}

function enterPosterMode() {
  quickDrawerOpen.value = false;
  updatePosterClock();
  posterMode.value = true;
  clearIdleScreensaverTimer();
  if (driftTimer) clearInterval(driftTimer);
  driftTimer = setInterval(() => {
    posterDriftIdx.value += 1;
    updatePosterClock();
  }, 45000);
}

function exitPosterMode() {
  if (!posterMode.value) return;
  posterMode.value = false;
  if (driftTimer) {
    clearInterval(driftTimer);
    driftTimer = null;
  }
  armIdleScreensaverTimer();
}

function onStageWindowKeydown(ev: KeyboardEvent) {
  if (!props.open) return;
  if (posterMode.value) {
    ev.preventDefault();
    ev.stopPropagation();
    exitPosterMode();
    return;
  }
  if (quickDrawerOpen.value && (ev.key === 'Escape' || ev.key === 'Backspace' || ev.key === 'GoBack')) {
    ev.preventDefault();
    ev.stopPropagation();
    quickDrawerOpen.value = false;
    armIdleScreensaverTimer();
    return;
  }
  armIdleScreensaverTimer();
}

const displayedTvQuality = computed<AudioQuality>(() =>
  player.currentSong && player.activeStreamQuality ? player.activeStreamQuality : settings.quality,
);

function isTvQualityAvailable(q: AudioQuality): boolean {
  if (!player.currentSong) return true;
  const avail = player.availableQualities;
  if (!avail || avail.length === 0) return true;
  return avail.includes(q);
}

function switchTvQuality(q: AudioQuality) {
  if (!isTvQualityAvailable(q)) return;
  player.selectQualityForCurrentTrack(q);
}

function switchTvEq(id: Exclude<EqPresetId, 'custom'>, label: string) {
  settings.applyEqPreset(id);
  ui.showToast(`已切换客厅音效：${label}`);
}

async function fetchAlternateSources() {
  const s = player.currentSong;
  if (!s) return;
  altLoading.value = true;
  altCandidates.value = [];
  try {
    const list = await pluginRuntime.scanAudioCandidates(s, settings.quality);
    altCandidates.value = list.slice(0, 6);
    if (!altCandidates.value.length) {
      ui.showToast('未检索到其他音源备选，请确认已启用音源插件');
    }
  } finally {
    altLoading.value = false;
  }
}

async function pickAlternateSource(cand: UnblockCandidate) {
  const s = player.currentSong;
  if (!s) return;
  const ok = await player.applyUnblockCandidate(s, cand, true);
  if (ok) {
    quickDrawerOpen.value = false;
    ui.showToast(`已切换音源：${cand.channelLabel || cand.provider}`);
  } else {
    ui.showToast('该备选音源暂不可播，请尝试其他候选');
  }
}

const song = computed(() => player.currentSong);
const isAccompany = computed(() => settings.songEffectId === 'accompany');

const nextUpSong = computed(() => {
  const q = player.queue;
  if (!q.length) return null;
  const idx = player.currentIndex;
  if (idx >= 0 && idx + 1 < q.length) return q[idx + 1];
  if (q.length > 1) return q[0];
  return null;
});

const lyricLines = computed(() => player.lyrics.lines || []);
const durationMs = computed(() => Math.max(1, player.durationMs || (song.value?.duration || 0) * 1000));

const activeLineIndex = computed(() => {
  const lines = lyricLines.value;
  if (!lines.length) return -1;
  const t = nowMs.value + 70;
  let lo = 0;
  let hi = lines.length - 1;
  let ans = 0;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (lines[mid].startMs <= t) {
      ans = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return ans;
});

const progressPct = computed(() => Math.max(0, Math.min(100, (nowMs.value / durationMs.value) * 100)));

const climaxBandStyle = computed(() => {
  const c = player.climaxRange;
  if (!c || durationMs.value <= 0) return null;
  const left = Math.max(0, Math.min(96, (c.startMs / durationMs.value) * 100));
  const width = Math.max(3, Math.min(100 - left, ((c.endMs - c.startMs) / durationMs.value) * 100));
  return { left: `${left}%`, width: `${width}%` };
});

const lyricSizeLabel = computed(() =>
  settings.lyricFontSize === 'xlarge' ? '超大字' : settings.lyricFontSize === 'standard' ? '标准字' : '客厅大字',
);

function cycleLyricSize() {
  const order = ['standard', 'large', 'xlarge'] as const;
  const cur = order.indexOf(settings.lyricFontSize);
  const next = order[(cur + 1) % order.length];
  settings.lyricFontSize = next;
  ui.showToast(`大屏歌词字号：${next === 'xlarge' ? '超大 KTV' : next === 'standard' ? '标准' : '客厅大字'}`);
}

function formatTime(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

function getWordSweepStyle(w: LyricWord): Record<string, string> {
  const elapsed = nowMs.value - w.startMs;
  const dur = Math.max(60, w.durationMs || 180);
  const pct = Math.max(0, Math.min(100, (elapsed / dur) * 100));
  return {
    backgroundImage: `linear-gradient(90deg, #ffffff ${pct.toFixed(1)}%, rgba(255, 255, 255, 0.36) ${pct.toFixed(1)}%)`,
  };
}

function jumpToClimax() {
  const c = player.climaxRange;
  if (!c) return;
  void player.seek(c.startMs);
  ui.showToast('已跳转至副歌高潮段');
}

function seekByDelta(deltaMs: number) {
  if (!song.value || durationMs.value <= 1) return;
  const target = Math.max(0, Math.min(durationMs.value, nowMs.value + deltaMs));
  nowMs.value = target;
  void player.seek(target);
  ui.showToast(deltaMs > 0 ? '快进 10 秒' : '快退 10 秒', 1200);
}

function onScrubberKeydown(ev: KeyboardEvent) {
  if (ev.key === 'ArrowLeft') {
    ev.preventDefault();
    ev.stopPropagation();
    seekByDelta(-10000);
  } else if (ev.key === 'ArrowRight') {
    ev.preventDefault();
    ev.stopPropagation();
    seekByDelta(10000);
  }
}

function onScrubberClick(ev: MouseEvent) {
  const el = ev.currentTarget as HTMLElement | null;
  if (!el || !song.value || durationMs.value <= 1) return;
  const rect = el.getBoundingClientRect();
  if (!rect.width) return;
  const ratio = Math.max(0, Math.min(1, (ev.clientX - rect.left) / rect.width));
  const target = Math.round(ratio * durationMs.value);
  nowMs.value = target;
  void player.seek(target);
}

async function toggleKtvAccompany() {
  const target = isAccompany.value ? 'off' : 'accompany';
  const ok = await player.applySongEffect(target);
  if (ok) {
    ui.showToast(target === 'accompany' ? '已切换至 KTV 纯伴奏模式' : '已恢复原唱人声');
  } else {
    ui.showToast('当前曲目暂不支持原唱/伴奏切换');
  }
}

function startTicker() {
  stopTicker();
  nowMs.value = player.getInterpolatedTimeMs();
  tickTimer = setInterval(() => {
    nowMs.value = player.getInterpolatedTimeMs();
  }, 55);
}

function stopTicker() {
  if (tickTimer) {
    clearInterval(tickTimer);
    tickTimer = null;
  }
}

watch(
  () => props.open,
  (isOpen) => {
    if (isOpen) {
      rightPaneMode.value = 'lyrics';
      quickDrawerOpen.value = false;
      posterMode.value = false;
      altCandidates.value = [];
      updatePosterClock();
      startTicker();
      armIdleScreensaverTimer();
      window.addEventListener('keydown', onStageWindowKeydown, true);
    } else {
      stopTicker();
      clearIdleScreensaverTimer();
      exitPosterMode();
      quickDrawerOpen.value = false;
      window.removeEventListener('keydown', onStageWindowKeydown, true);
    }
  },
  { immediate: true },
);

watch(
  () => props.screensaverIdleMins,
  () => {
    armIdleScreensaverTimer();
  },
);

watch(activeLineIndex, async (idx) => {
  if (!props.open || rightPaneMode.value !== 'lyrics' || idx < 0) return;
  await nextTick();
  const pane = lyricsPaneRef.value;
  if (!pane) return;
  const activeEl = pane.querySelector<HTMLElement>(`[data-tv-lyric-idx="${idx}"]`);
  if (activeEl) {
    const targetTop = Math.max(0, activeEl.offsetTop - pane.clientHeight * 0.38);
    pane.scrollTo({ top: targetTop, behavior: 'smooth' });
  }
});

onUnmounted(() => {
  stopTicker();
  clearIdleScreensaverTimer();
  if (driftTimer) clearInterval(driftTimer);
  window.removeEventListener('keydown', onStageWindowKeydown, true);
});
</script>

<template>
  <Transition name="tv-ktv-reveal" appear>
    <div v-if="open" class="tv-ktv-overlay" data-tv-scope="overlay" data-tv-ktv-stage>
      <div
        class="tv-ambient-bg"
        :style="song?.coverUrl ? { backgroundImage: `url(${JSON.stringify(song.coverUrl)})` } : undefined"
        aria-hidden="true"
      />
      <div class="tv-ambient-vignette" aria-hidden="true" />

      <!-- Unified Slim Top Cinema Bar (Zero double-header clutter, guaranteed inside 540dp!) -->
      <header class="tv-ktv-topbar">
        <div class="flex items-center gap-3 min-w-0">
          <button
            type="button"
            class="tv-dock-btn tv-focusable"
            data-tv-focusable
            data-tv-autofocus
            @click="emit('close')"
          >
            <Icon :icon="iconArrowLeft" class="w-4.5 h-4.5" />
            <span>返回主页</span>
          </button>

          <div class="flex items-center gap-2 min-w-0">
            <PureToneMark :size="24" class="rounded-[7px] shrink-0" />
            <span class="px-2.5 py-0.5 rounded-full bg-white/12 text-[12px] font-semibold text-white/90 whitespace-nowrap">
              {{ player.sourceTag || player.activeStreamQuality?.toUpperCase() || 'FLAC' }}
            </span>
            <span
              v-if="isAccompany"
              class="px-2.5 py-0.5 rounded-full bg-emerald-500/24 text-[12px] font-semibold text-emerald-300 whitespace-nowrap"
            >
              KTV 伴奏中
            </span>
            <span
              v-if="player.sleepTimerBadge"
              class="px-2.5 py-0.5 rounded-full bg-indigo-400/24 text-[12px] font-semibold text-indigo-200 inline-flex items-center gap-1 whitespace-nowrap"
            >
              <Icon :icon="iconClock" class="w-3.5 h-3.5" />
              <span>{{ player.sleepTimerBadge }}</span>
            </span>
          </div>
        </div>

        <div class="flex items-center gap-2 shrink-0">
          <button
            type="button"
            class="tv-dock-btn tv-focusable"
            :class="{ '!bg-white !text-[#090a0f]': quickDrawerOpen }"
            data-tv-focusable
            data-tv-ktv-quick-btn
            @click="quickDrawerOpen = !quickDrawerOpen; altCandidates = []"
          >
            <Icon :icon="iconAdjustments" class="w-4 h-4" />
            <span>音质音效</span>
          </button>

          <button
            type="button"
            class="tv-dock-btn tv-focusable"
            data-tv-focusable
            data-tv-ktv-poster-btn
            @click="enterPosterMode"
          >
            <Icon :icon="iconPhoto" class="w-4 h-4" />
            <span>画报屏保</span>
          </button>

          <button
            type="button"
            class="tv-dock-btn tv-focusable"
            data-tv-focusable
            data-tv-ktv-font-btn
            @click="cycleLyricSize"
          >
            <Icon :icon="iconTypography" class="w-4 h-4" />
            <span>{{ lyricSizeLabel }}</span>
          </button>

          <button
            type="button"
            class="tv-dock-btn tv-focusable"
            :class="{ '!bg-white !text-[#090a0f]': rightPaneMode === 'queue' }"
            data-tv-focusable
            data-tv-ktv-queue-toggle
            @click="rightPaneMode = rightPaneMode === 'queue' ? 'lyrics' : 'queue'"
          >
            <Icon :icon="iconList" class="w-4 h-4" />
            <span>队列 ({{ player.queue.length }})</span>
          </button>

          <button
            type="button"
            class="tv-dock-btn tv-focusable"
            data-tv-focusable
            data-tv-ktv-remote
            @click="emit('open-remote')"
          >
            <Icon :icon="iconDevices" class="w-4 h-4" />
            <span>手机点歌</span>
          </button>
        </div>
      </header>

      <!-- Main Golden-Ratio 2-Column Cinema Body (40% Visual + Unified Glass Dock | 60% Masked Full-Height Lyrics) -->
      <div class="tv-ktv-body">
        <!-- Left 40%: Cover, Metadata, Focusable D-Pad Scrubber & Unified Glass Control Capsule -->
        <div class="tv-ktv-left">
          <img
            v-if="song?.coverUrl"
            :src="song.coverUrl"
            alt=""
            class="tv-ktv-cover"
          />
          <div
            v-else
            class="tv-ktv-cover flex items-center justify-center bg-white/10"
          >
            <Icon :icon="iconMusic" class="w-20 h-20 text-white/40" />
          </div>

          <div class="w-full max-w-[420px] space-y-1">
            <h2 class="tv-ktv-title">{{ song?.title || '等待点歌播放' }}</h2>
            <p class="tv-ktv-artist">{{ song?.artist || '迷音 MIYIN TV' }}</p>
          </div>

          <!-- D-Pad Focusable 10-Foot Scrubber (Left/Right +-10s seek + Climax Jump) -->
          <div class="w-full max-w-[420px] space-y-1.5">
            <div
              role="slider"
              tabindex="0"
              aria-label="播放进度（遥控器左右键快进快退 10 秒）"
              :aria-valuenow="Math.round(progressPct)"
              aria-valuemin="0"
              aria-valuemax="100"
              class="tv-ktv-scrubber tv-focusable"
              data-tv-focusable
              data-tv-ktv-scrubber
              @keydown="onScrubberKeydown"
              @click="onScrubberClick"
            >
              <div class="relative h-2 rounded-full bg-white/20 overflow-hidden">
                <div
                  v-if="climaxBandStyle"
                  class="absolute top-0 bottom-0 bg-amber-300/60"
                  :style="climaxBandStyle"
                />
                <div
                  class="relative h-full rounded-full bg-white transition-all duration-100"
                  :style="{ width: `${progressPct}%` }"
                />
              </div>
            </div>
            <div class="flex items-center justify-between text-[12.5px] text-white/65 tabular-nums font-mono">
              <span>{{ formatTime(nowMs) }}</span>
              <button
                v-if="player.climaxRange"
                type="button"
                class="px-2.5 py-0.5 rounded-full border-0 bg-amber-400/22 text-[11.5px] font-semibold text-amber-200 inline-flex items-center gap-1 cursor-pointer tv-focusable"
                data-tv-focusable
                @click="jumpToClimax"
              >
                <Icon :icon="iconBolt" class="w-3 h-3" />
                <span>跳副歌</span>
              </button>
              <span>{{ formatTime(durationMs) }}</span>
            </div>
          </div>

          <!-- Unified Single-Row Frosted Glass Control Dock (Zero vertical overflow!) -->
          <div class="tv-ktv-control-dock" data-tv-ktv-controls>
            <button
              type="button"
              class="tv-ktv-icon-btn tv-focusable"
              :class="{ 'is-active-emerald': isAccompany }"
              data-tv-focusable
              data-tv-ktv-accompany
              :title="isAccompany ? '切回原唱' : 'KTV 伴奏'"
              @click="toggleKtvAccompany"
            >
              <Icon :icon="iconMicrophone" class="w-4.5 h-4.5" />
            </button>

            <button
              type="button"
              class="tv-ktv-icon-btn tv-focusable"
              data-tv-focusable
              aria-label="上一首"
              @click="player.previous(true)"
            >
              <Icon :icon="iconPlayerSkipBackFilled" class="w-5 h-5" />
            </button>

            <button
              type="button"
              class="tv-ktv-play-btn tv-focusable"
              data-tv-focusable
              aria-label="播放暂停"
              @click="player.togglePlay()"
            >
              <Icon :icon="player.isPlaying ? iconPlayerPauseFilled : iconPlayerPlayFilled" class="w-7 h-7" />
            </button>

            <button
              type="button"
              class="tv-ktv-icon-btn tv-focusable"
              data-tv-focusable
              aria-label="下一首"
              @click="player.next()"
            >
              <Icon :icon="iconPlayerSkipForwardFilled" class="w-5 h-5" />
            </button>

            <button
              v-if="song"
              type="button"
              class="tv-ktv-icon-btn tv-focusable"
              data-tv-focusable
              aria-label="喜欢"
              @click="player.toggleFavorite(song)"
            >
              <Icon
                :icon="player.isCurrentFavorite ? iconHeartFilled : iconHeart"
                class="w-4.5 h-4.5"
                :class="player.isCurrentFavorite ? 'text-[#fa2d48]' : ''"
              />
            </button>

            <button
              type="button"
              class="tv-ktv-icon-btn tv-focusable"
              :class="{ 'is-active-soft': settings.showTranslation }"
              data-tv-focusable
              aria-label="切换译文"
              @click="settings.showTranslation = !settings.showTranslation"
            >
              <Icon :icon="iconLanguage" class="w-4.5 h-4.5" />
            </button>
          </div>
        </div>

        <!-- Right 60%: Full-Height Vertical-Fade-Masked KTV Lyrics OR Up-Next Queue -->
        <div class="tv-ktv-right-shell">
          <Transition name="tv-pane-swap" mode="out-in">
            <div v-if="rightPaneMode === 'queue'" key="queue" class="tv-ktv-queue-pane" data-tv-ktv-queue-pane>
              <div class="flex items-center justify-between pb-2.5 mb-2 border-b border-white/12">
                <h3 class="text-[20px] font-extrabold text-white m-0">当前待播队列（{{ player.queue.length }}）</h3>
                <button
                  type="button"
                  class="tv-dock-btn tv-focusable"
                  data-tv-focusable
                  @click="rightPaneMode = 'lyrics'"
                >
                  返回大屏歌词
                </button>
              </div>
              <div class="tv-ktv-queue-scroll">
                <button
                  v-for="(item, idx) in player.queue"
                  :key="`${item.hash || item.id}_${idx}`"
                  type="button"
                  class="tv-track-item tv-focusable shrink-0"
                  :class="{ 'is-playing': idx === player.currentIndex }"
                  data-tv-focusable
                  @click="player.playQueue(player.queue, idx); rightPaneMode = 'lyrics'"
                >
                  <span class="w-7 text-center text-[13.5px] font-mono tabular-nums text-white/50 shrink-0">{{ idx + 1 }}</span>
                  <img v-if="item.coverUrl" :src="item.coverUrl" alt="" class="w-10 h-10 rounded-lg object-cover shrink-0" />
                  <span v-else class="w-10 h-10 rounded-lg bg-white/10 flex items-center justify-center shrink-0">
                    <Icon :icon="iconMusic" class="w-5 h-5 text-white/45" />
                  </span>
                  <span class="flex-1 min-w-0">
                    <span class="block text-[15px] font-bold text-white truncate">{{ item.title }}</span>
                    <span class="block text-[12.5px] text-white/60 truncate mt-0.5">{{ item.artist }}</span>
                  </span>
                </button>
              </div>
            </div>

            <div
              v-else
              key="lyrics"
              ref="lyricsPaneRef"
              class="tv-ktv-lyrics-pane"
              :class="`is-size-${settings.lyricFontSize}`"
              data-tv-ktv-lyrics-pane
            >
              <div v-if="!lyricLines.length" class="h-full flex flex-col items-center justify-center text-white/55 gap-3">
                <Icon :icon="iconMusic" class="w-14 h-14 opacity-50" />
                <div class="text-[22px] font-semibold">纯音乐或正在获取逐字歌词…</div>
              </div>
              <div v-else class="tv-ktv-lyrics-list">
                <div
                  v-for="(line, idx) in lyricLines"
                  :key="`${line.startMs}_${idx}`"
                  :data-tv-lyric-idx="idx"
                  class="tv-ktv-line"
                  :class="{
                    'is-active': idx === activeLineIndex,
                    'is-past': idx < activeLineIndex,
                  }"
                >
                  <div v-if="idx === activeLineIndex && line.words?.length" data-tv-ktv-word-sweep>
                    <span
                      v-for="(w, wi) in line.words"
                      :key="`${w.startMs}_${wi}`"
                      class="tv-ktv-word"
                      :style="getWordSweepStyle(w)"
                    >{{ w.text }}</span>
                  </div>
                  <div v-else>{{ line.text }}</div>
                  <div v-if="settings.showRomanization && line.romanization" class="tv-ktv-roma">
                    {{ line.romanization }}
                  </div>
                  <div v-if="settings.showTranslation && line.translation" class="tv-ktv-trans">
                    {{ line.translation }}
                  </div>
                </div>
              </div>
            </div>
          </Transition>

          <!-- Floating Bottom-Right Next-Up Preview Pill (Eliminates dead bottom-right black void!) -->
          <div v-if="rightPaneMode === 'lyrics' && nextUpSong" class="tv-ktv-next-pill" data-tv-ktv-next-up>
            <span class="text-white/55 text-[11.5px] font-semibold shrink-0">下一首</span>
            <span class="text-white text-[12.5px] font-bold truncate">{{ nextUpSong.title }}</span>
            <span class="text-white/60 text-[12px] truncate">· {{ nextUpSong.artist }}</span>
          </div>
        </div>
      </div>

      <!-- KTV Stage In-Place Remote Quick Drawer (Quality / EQ / Cross-Source Switcher) -->
      <Transition name="tv-modal-pop">
        <div
          v-if="quickDrawerOpen"
          class="tv-ktv-quick-scrim"
          data-tv-ktv-quick-drawer
          @click.self="quickDrawerOpen = false"
        >
          <div class="tv-ktv-quick-sheet">
            <div class="flex items-center justify-between gap-3 pb-3 border-b border-white/12">
              <div>
                <div class="text-[19px] font-extrabold text-white">客厅快捷音质与音效</div>
                <div class="text-[12.5px] text-white/60 mt-0.5">无需退出歌词大屏，方向键实时调整</div>
              </div>
              <button
                type="button"
                class="tv-dock-btn tv-focusable !px-2.5"
                data-tv-focusable
                aria-label="关闭快捷抽屉"
                @click="quickDrawerOpen = false"
              >
                <Icon :icon="iconX" class="w-4.5 h-4.5" />
              </button>
            </div>

            <div class="space-y-3.5 pt-3">
              <div class="space-y-2">
                <div class="text-[12.5px] font-bold text-white/65">串流音质</div>
                <div class="flex flex-wrap gap-2">
                  <button
                    v-for="q in tvQuickQualities"
                    :key="q.id"
                    type="button"
                    class="tv-btn-glass tv-focusable disabled:opacity-35 disabled:cursor-not-allowed"
                    :class="{ '!bg-white !text-[#090a0f]': displayedTvQuality === q.id && isTvQualityAvailable(q.id) }"
                    :disabled="!isTvQualityAvailable(q.id)"
                    data-tv-focusable
                    @click="switchTvQuality(q.id)"
                  >
                    {{ q.label }}
                  </button>
                </div>
                <div v-if="player.qualityCapReason" class="text-[11.5px] text-white/55">
                  {{ player.qualityCapReason }}
                </div>
              </div>

              <div class="space-y-2">
                <div class="text-[12.5px] font-bold text-white/65">客厅 10 段音效预设</div>
                <div class="flex flex-wrap gap-2">
                  <button
                    v-for="eq in tvQuickEqs"
                    :key="eq.id"
                    type="button"
                    class="tv-btn-glass tv-focusable"
                    :class="{ '!bg-white !text-[#090a0f]': settings.eqPreset === eq.id }"
                    data-tv-focusable
                    @click="switchTvEq(eq.id, eq.label)"
                  >
                    {{ eq.label }}
                  </button>
                </div>
              </div>

              <div v-if="song && plugins.audioSourcePlugins.length > 0" class="space-y-2">
                <div class="flex items-center justify-between gap-2">
                  <span class="text-[12.5px] font-bold text-white/65">跨音源热切换</span>
                  <button
                    type="button"
                    class="tv-btn-glass tv-focusable !h-8 !px-3 !text-[12px]"
                    data-tv-focusable
                    :disabled="altLoading"
                    @click="fetchAlternateSources"
                  >
                    <Icon :icon="iconSwitchHorizontal" class="w-3.5 h-3.5" />
                    <span>{{ altLoading ? '检索中…' : '查找备选音源' }}</span>
                  </button>
                </div>
                <div v-if="altCandidates.length" class="flex flex-wrap gap-2">
                  <button
                    v-for="cand in altCandidates"
                    :key="cand.id"
                    type="button"
                    class="tv-btn-glass tv-focusable !h-9 !px-3.5 !text-[12.5px]"
                    data-tv-focusable
                    @click="pickAlternateSource(cand)"
                  >
                    {{ cand.channelLabel || cand.provider }} · {{ cand.title }}
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
      </Transition>

      <!-- OLED-Safe Living-Room Ambient Poster Cinema Screensaver -->
      <Transition name="tv-modal-pop">
        <div
          v-if="posterMode"
          class="tv-poster-screensaver"
          data-tv-poster-screensaver
          @click="exitPosterMode"
        >
          <div
            class="tv-ambient-bg"
            :style="song?.coverUrl ? { backgroundImage: `url(${JSON.stringify(song.coverUrl)})` } : undefined"
            aria-hidden="true"
          />
          <div class="tv-poster-screensaver-scrim" aria-hidden="true" />

          <div class="tv-poster-screensaver-stage" :style="posterDriftStyle">
            <div class="tv-poster-art-frame">
              <img v-if="song?.coverUrl" :src="song.coverUrl" alt="" class="w-full h-full object-cover" />
              <div v-else class="w-full h-full flex items-center justify-center bg-white/8">
                <Icon :icon="iconMusic" class="w-20 h-20 text-white/35" />
              </div>
            </div>

            <div class="tv-poster-info-col">
              <div class="tv-poster-clock-wrap">
                <div class="tv-poster-clock tabular-nums">{{ posterClock }}</div>
                <div class="tv-poster-date">{{ posterDate }}</div>
              </div>

              <div class="space-y-1.5 min-w-0">
                <div class="flex items-center gap-2">
                  <span class="px-2.5 py-0.5 rounded-full bg-white/14 text-[12px] font-bold text-white/90">
                    {{ player.sourceTag || player.activeStreamQuality?.toUpperCase() || 'FLAC' }}
                  </span>
                  <span class="text-[12px] font-semibold text-white/50">OLED 防烧屏画报模式 · 按任意键返回</span>
                </div>
                <h1 class="tv-poster-song-title">{{ song?.title || '迷音 MIYIN TV' }}</h1>
                <p class="tv-poster-song-artist">{{ song?.artist || '客厅 Hi-Res 沉浸画报' }}</p>
              </div>

              <div v-if="activeLyricLineObj" class="tv-poster-lyric-box">
                <div class="tv-poster-lyric-active">{{ activeLyricLineObj.text }}</div>
                <div v-if="nextLyricLineText" class="tv-poster-lyric-next">{{ nextLyricLineText }}</div>
              </div>
            </div>
          </div>
        </div>
      </Transition>
    </div>
  </Transition>
</template>
