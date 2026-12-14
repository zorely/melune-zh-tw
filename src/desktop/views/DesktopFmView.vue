<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { Icon } from '@iconify/vue';
import iconCompass from '@iconify/icons-tabler/compass';
import iconDisc from '@iconify/icons-tabler/disc';
import iconFlame from '@iconify/icons-tabler/flame';
import iconHeart from '@iconify/icons-tabler/heart';
import iconHeartFilled from '@iconify/icons-tabler/heart-filled';
import iconHeartOff from '@iconify/icons-tabler/heart-off';
import iconMaximize from '@iconify/icons-tabler/maximize';
import iconMusic from '@iconify/icons-tabler/music';
import iconPlayerPauseFilled from '@iconify/icons-tabler/player-pause-filled';
import iconPlayerPlayFilled from '@iconify/icons-tabler/player-play-filled';
import iconPlayerTrackNextFilled from '@iconify/icons-tabler/player-track-next-filled';
import iconRadio from '@iconify/icons-tabler/radio';
import iconRefresh from '@iconify/icons-tabler/refresh';
import iconSparkles from '@iconify/icons-tabler/sparkles';
import iconUsers from '@iconify/icons-tabler/users';
import iconWaveSine from '@iconify/icons-tabler/wave-sine';
import iconWorld from '@iconify/icons-tabler/world';
import {
  kugouApi,
  type FmStationItem,
  type PersonalFmMode,
  type PersonalFmPoolId,
} from '@/services/kugou/kugouEngine';
import { usePlayerStore } from '@/stores/player';
import { useNetworkStore } from '@/stores/network';
import { useI18n } from '@/i18n';
import KrcLyricsView from '@/components/KrcLyricsView.vue';
import { useDesktopStore } from '../desktopState';

defineOptions({ name: 'DesktopFmView' });

type RoamModeId = 'normal' | 'small' | 'peak';

const player = usePlayerStore();
const network = useNetworkStore();
const desktop = useDesktopStore();
const { t } = useI18n();

const selectedMode = ref<RoamModeId>(
  player.fmMode === 'small' ? 'small' : player.fmMode === 'peak' ? 'peak' : 'normal',
);
const selectedPoolId = ref<PersonalFmPoolId>(player.fmPoolId);

const stations = ref<FmStationItem[]>([]);
const loadingStations = ref(true);
const stationsError = ref(false);
const activeStationCat = ref('__ALL__');
const startingPlayback = ref(false);
const startingSlow = ref(false);
let startSlowTimer: ReturnType<typeof setTimeout> | null = null;
let startOpSeq = 0;

const roamModes = computed<Array<{
  id: RoamModeId;
  shortLabel: string;
  title: string;
  desc: string;
  icon: typeof iconHeart;
  gradient: string;
}>>(() => [
  {
    id: 'normal',
    shortLabel: t('desktop.fm.modeNormal'),
    title: t('desktop.fm.modeNormal'),
    desc: t('desktop.fm.modeNormalSub'),
    icon: iconHeart,
    gradient: 'linear-gradient(145deg, rgba(250,45,72,0.14) 0%, rgba(168,85,247,0.09) 100%)',
  },
  {
    id: 'small',
    shortLabel: t('desktop.fm.modeSmall'),
    title: t('desktop.fm.modeSmall'),
    desc: t('desktop.fm.modeSmallSub'),
    icon: iconSparkles,
    gradient: 'linear-gradient(145deg, rgba(99,102,241,0.16) 0%, rgba(56,189,248,0.09) 100%)',
  },
  {
    id: 'peak',
    shortLabel: t('desktop.fm.modePeak'),
    title: t('desktop.fm.modePeak'),
    desc: t('desktop.fm.modePeakSub'),
    icon: iconWaveSine,
    gradient: 'linear-gradient(145deg, rgba(16,185,129,0.16) 0%, rgba(20,184,166,0.09) 100%)',
  },
]);

const poolCards = computed<Array<{
  id: PersonalFmPoolId;
  label: string;
  sub: string;
  icon: typeof iconHeart;
}>>(() => [
  { id: 0, label: t('desktop.fm.poolTaste'), sub: t('desktop.fm.poolTasteSub'), icon: iconHeart },
  { id: 1, label: t('desktop.fm.poolStyle'), sub: t('desktop.fm.poolStyleSub'), icon: iconMusic },
  { id: 2, label: t('desktop.fm.poolExplore'), sub: t('desktop.fm.poolExploreSub'), icon: iconCompass },
]);

const activeModeMeta = computed(() => roamModes.value.find((m) => m.id === selectedMode.value) || roamModes.value[0]);

const isPlayingSelectedRoam = computed(
  () =>
    player.playMode === 'fm' &&
    player.activeFmMode === selectedMode.value &&
    player.activeFmPoolId === selectedPoolId.value &&
    Boolean(player.currentSong),
);

const isFmLive = computed(() => player.playMode === 'fm' && Boolean(player.currentSong));
const isHeroSpinning = computed(() => isFmLive.value && player.isPlaying);

const fmUpcomingEntries = computed(() => {
  if (!isFmLive.value || !player.queue.length) return [];
  const cur = Math.max(0, player.currentIndex);
  return player.queue
    .map((song, queueIndex) => ({ song, queueIndex }))
    .slice(cur, cur + 8);
});

const isCurrentFavorite = computed(() => {
  const hash = player.currentSong?.hash?.toLowerCase();
  return Boolean(hash && player.favoriteHashes.has(hash));
});

const vinylCover = computed(() => {
  if (player.currentSong?.coverUrl) return player.currentSong.coverUrl;
  return player.recentPlays[0]?.coverUrl || '';
});

const stationCategories = computed(() => {
  const cats = new Set<string>(['__ALL__']);
  for (const s of stations.value) {
    if (s.category) cats.add(s.category);
  }
  return Array.from(cats);
});

const visibleStations = computed(() => {
  if (activeStationCat.value === '__ALL__' || activeStationCat.value === '全部') return stations.value;
  return stations.value.filter((s) => s.category === activeStationCat.value);
});

function stationVisualFor(cat?: string, idx = 0) {
  const clean = String(cat || '').trim();
  if (clean.includes('DJ')) {
    return { icon: iconDisc, bg: 'linear-gradient(135deg, #f97316 0%, #ef4444 100%)' };
  }
  if (clean.includes('語言')) {
    return { icon: iconWorld, bg: 'linear-gradient(135deg, #0ea5e9 0%, #2563eb 100%)' };
  }
  if (clean.includes('人群')) {
    return { icon: iconUsers, bg: 'linear-gradient(135deg, #ec4899 0%, #a855f7 100%)' };
  }
  if (clean.includes('風格')) {
    return { icon: iconMusic, bg: 'linear-gradient(135deg, #10b981 0%, #059669 100%)' };
  }
  if (clean.includes('主題')) {
    return { icon: iconFlame, bg: 'linear-gradient(135deg, #fa2d48 0%, #f59e0b 100%)' };
  }
  const fallbacks = [
    'linear-gradient(135deg, #fa2d48 0%, #f97316 100%)',
    'linear-gradient(135deg, #3b82f6 0%, #6366f1 100%)',
    'linear-gradient(135deg, #10b981 0%, #14b8a6 100%)',
    'linear-gradient(135deg, #8b5cf6 0%, #ec4899 100%)',
  ];
  return { icon: iconRadio, bg: fallbacks[idx % fallbacks.length] };
}

function clearStartSlowTimer() {
  if (startSlowTimer !== null) {
    clearTimeout(startSlowTimer);
    startSlowTimer = null;
  }
  startingSlow.value = false;
}

async function startRoamChannel(mode: RoamModeId, poolId: PersonalFmPoolId) {
  const op = ++startOpSeq;
  startingPlayback.value = true;
  clearStartSlowTimer();
  startSlowTimer = setTimeout(() => {
    startSlowTimer = null;
    if (op === startOpSeq && startingPlayback.value) {
      startingSlow.value = true;
    }
  }, 2500);
  try {
    await player.playPersonalFm({
      mode: mode as PersonalFmMode,
      poolId,
      station: null,
    });
  } finally {
    if (op === startOpSeq) {
      clearStartSlowTimer();
      startingPlayback.value = false;
    }
  }
}

function selectRoamMode(mode: RoamModeId) {
  selectedMode.value = mode;
  player.setPersonalFmPreferences({ mode, poolId: selectedPoolId.value });
  void startRoamChannel(mode, selectedPoolId.value);
}

function selectRoamPool(poolId: PersonalFmPoolId) {
  selectedPoolId.value = poolId;
  player.setPersonalFmPreferences({ mode: selectedMode.value, poolId });
  void startRoamChannel(selectedMode.value, poolId);
}

async function refreshCurrentFmBatch() {
  if (player.playMode === 'fm' && player.activeFmMode === 'radio' && player.fmStation) {
    const st = player.fmStation;
    await playStation({
      fmid: st.fmid,
      fmtype: st.fmtype,
      name: st.name,
      category: '',
    });
    return;
  }
  await startRoamChannel(selectedMode.value, selectedPoolId.value);
}

function cancelPendingFmStart() {
  startOpSeq += 1;
  clearStartSlowTimer();
  startingPlayback.value = false;
}

async function handlePrimaryRoamPlay() {
  if (isPlayingSelectedRoam.value) {
    await player.togglePlay();
    return;
  }
  await startRoamChannel(selectedMode.value, selectedPoolId.value);
}

async function playStation(st: FmStationItem) {
  const op = ++startOpSeq;
  startingPlayback.value = true;
  clearStartSlowTimer();
  startSlowTimer = setTimeout(() => {
    startSlowTimer = null;
    if (op === startOpSeq && startingPlayback.value) {
      startingSlow.value = true;
    }
  }, 2500);
  try {
    await player.playPersonalFm({
      mode: 'radio',
      station: { fmid: st.fmid, fmtype: st.fmtype, name: st.name },
    });
  } finally {
    if (op === startOpSeq) {
      clearStartSlowTimer();
      startingPlayback.value = false;
    }
  }
}

async function loadStations(force = false) {
  if (!force && stations.value.length > 0) return;
  loadingStations.value = true;
  stationsError.value = false;
  try {
    const list = await kugouApi.getFmStations();
    stations.value = list;
    if (!list.length) stationsError.value = true;
  } catch {
    stations.value = [];
    stationsError.value = true;
  } finally {
    loadingStations.value = false;
  }
}

watch(
  () => network.lastRecoveredAt,
  (ts) => {
    if (ts && (stationsError.value || !stations.value.length)) {
      void loadStations(true);
    }
  },
);

watch(
  () => [player.activeFmMode, player.activeFmPoolId] as const,
  ([activeMode, activePool]) => {
    if (activeMode === 'normal' || activeMode === 'small' || activeMode === 'peak') {
      selectedMode.value = activeMode;
    }
    if (activePool === 0 || activePool === 1 || activePool === 2) {
      selectedPoolId.value = activePool;
    }
  },
);

onMounted(() => void loadStations());
onBeforeUnmount(() => clearStartSlowTimer());
</script>

<template>
  <div class="h-full overflow-y-auto dt-scroll px-8 pt-6 pb-28 select-none dt-stage-pad relative" data-desktop-fm-view>
    <div class="dt-ambient-top-glow" aria-hidden="true" />
    <div class="dt-stage-container max-w-[1320px] mx-auto space-y-6 relative z-10">
      <!-- Header -->
      <header class="dt-page-header">
        <div class="min-w-0">
          <h1 class="dt-apple-title">{{ t('desktop.fm.title') }}</h1>
          <p class="text-[12.5px] text-[var(--text-secondary)] mt-1.5 mb-0">
            {{ t('desktop.fm.subtitle', { count: stations.length || 44 }) }}
          </p>
        </div>
        <span
          class="dt-liquid-pill px-3 py-1 rounded-full text-[11.5px] font-semibold text-[var(--text-secondary)] shrink-0"
        >
          {{ isFmLive ? t('desktop.fm.listening', { label: player.fmSummaryLabel }) : t('desktop.fm.readyHint') }}
        </span>
      </header>

      <!-- ==================== 2-COLUMN PC VINYL DECK + LIVE LYRICS STAGE (@container stack < 780px) ==================== -->
      <section class="dt-fm-hero-grid grid gap-5 items-stretch">
        <!-- Left Column: Apple HIG 16px Rounded Vinyl Deck & Instant Style Switching -->
        <div
          class="dt-editorial-hero rounded-[16px] p-5 flex flex-col justify-between gap-5 min-w-0 border border-[var(--dt-panel-border)]"
          :style="{ backgroundImage: activeModeMeta.gradient }"
        >
          <!-- Mode Switcher Row -->
          <div class="flex flex-wrap items-center justify-between gap-2 relative z-10">
            <div class="dt-seg-group inline-flex items-center gap-1 p-1 rounded-full">
              <button
                v-for="mode in roamModes"
                :key="mode.id"
                type="button"
                class="h-7.5 px-3 rounded-full text-[12px] font-semibold border-0 inline-flex items-center gap-1.5 cursor-pointer transition-all"
                :class="
                  selectedMode === mode.id
                    ? 'bg-[var(--accent)] text-[var(--accent-fg)] shadow-xs'
                    : 'bg-transparent text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                "
                @click="selectRoamMode(mode.id)"
              >
                <Icon :icon="mode.icon" class="w-3.5 h-3.5" />
                <span>{{ mode.shortLabel }}</span>
              </button>
            </div>

            <button
              v-if="startingPlayback && startingSlow"
              type="button"
              class="dt-liquid-pill h-7 px-3 rounded-full text-[11.5px] font-semibold text-[var(--text-secondary)] cursor-pointer"
              @click="cancelPendingFmStart"
            >
              {{ t('desktop.fm.cancelLoad') }}
            </button>
          </div>

        <!-- Vinyl Turntable & Active Song -->
        <div class="flex items-center gap-5 relative z-10 py-1">
          <div class="relative w-[144px] h-[144px] shrink-0 flex items-center justify-center">
            <div
              class="dt-fm-vinyl w-[144px] h-[144px] rounded-full overflow-hidden border-[5px] border-[#181a20] shadow-[0_14px_34px_rgba(0,0,0,0.28)] relative"
              :class="{ 'is-spinning': isHeroSpinning }"
            >
              <img v-if="vinylCover" :src="vinylCover" alt="" class="w-full h-full object-cover" />
              <div
                v-else
                class="w-full h-full bg-gradient-to-br from-[#232736] to-[#12151f] flex items-center justify-center text-white/60"
              >
                <Icon :icon="iconRadio" class="w-10 h-10" />
              </div>
              <span class="dt-fm-vinyl-hole" />
            </div>
          </div>

          <div class="min-w-0 flex-1 space-y-1.5">
            <div class="text-[11px] font-bold uppercase tracking-wider am-accent-text">
              {{ activeModeMeta.title }}
            </div>
            <div class="text-[20px] font-bold tracking-tight text-[var(--text-primary)] truncate leading-snug">
              {{ isFmLive && player.currentSong ? player.currentSong.title : activeModeMeta.title }}
            </div>
            <div class="text-[13px] text-[var(--text-secondary)] truncate">
              {{
                startingPlayback
                  ? t('desktop.fm.tuning')
                  : isFmLive && player.currentSong
                    ? `${player.currentSong.artist}${player.currentSong.album ? ` · ${player.currentSong.album}` : ''}`
                    : activeModeMeta.desc
              }}
            </div>

            <!-- Action Transport Console -->
            <div class="pt-3 flex items-center gap-2.5">
              <button
                type="button"
                class="h-10 px-5 rounded-full border-0 bg-[var(--accent)] text-[var(--accent-fg)] hover:opacity-92 text-[13px] font-bold inline-flex items-center gap-1.5 cursor-pointer shadow-sm"
                @click="handlePrimaryRoamPlay"
              >
                <Icon
                  :icon="
                    startingPlayback
                      ? iconRefresh
                      : isPlayingSelectedRoam && player.isPlaying
                        ? iconPlayerPauseFilled
                        : iconPlayerPlayFilled
                  "
                  class="w-4 h-4"
                  :class="{ 'animate-spin': startingPlayback }"
                />
                <span>
                  {{
                    startingPlayback
                      ? t('desktop.fm.tuning')
                      : isPlayingSelectedRoam && player.isPlaying
                        ? t('desktop.fm.pauseRoam')
                        : t('desktop.fm.startRoam')
                  }}
                </span>
              </button>

              <button
                v-if="isFmLive && player.currentSong"
                type="button"
                class="w-10 h-10 rounded-full border border-[var(--hairline)] bg-[var(--bg-card)] hover:bg-[var(--dt-hover-row)] flex items-center justify-center cursor-pointer transition-colors"
                :class="isCurrentFavorite ? 'text-[#ff2d55]' : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'"
                title="收藏喜歡"
                @click="player.toggleFavorite(player.currentSong)"
              >
                <Icon :icon="isCurrentFavorite ? iconHeartFilled : iconHeart" class="w-4.5 h-4.5" />
              </button>

              <button
                v-if="isFmLive && player.currentSong"
                type="button"
                class="w-10 h-10 rounded-full border border-[var(--hairline)] bg-[var(--bg-card)] hover:bg-[var(--dt-hover-row)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] flex items-center justify-center cursor-pointer transition-colors"
                title="不喜歡並換一首"
                @click="player.dislikeCurrentFmTrack()"
              >
                <Icon :icon="iconHeartOff" class="w-4.5 h-4.5" />
              </button>

              <button
                v-if="isFmLive && player.currentSong"
                type="button"
                class="w-10 h-10 rounded-full border border-[var(--hairline)] bg-[var(--bg-card)] hover:bg-[var(--dt-hover-row)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] flex items-center justify-center cursor-pointer transition-colors"
                title="下一首"
                @click="player.next()"
              >
                <Icon :icon="iconPlayerTrackNextFilled" class="w-4.5 h-4.5" />
              </button>
            </div>
          </div>
        </div>

        <!-- Recommendation Pool Selector (Instant Queue Switch) -->
        <div class="grid grid-cols-3 gap-2.5 relative z-10">
          <button
            v-for="pool in poolCards"
            :key="pool.id"
            type="button"
            class="px-3 py-2.5 rounded-[12px] border text-left flex items-center gap-2.5 cursor-pointer transition-all"
            :class="
              selectedPoolId === pool.id
                ? 'bg-[var(--dt-selected-row)] border-[var(--accent)] shadow-xs'
                : 'bg-[var(--bg-card)]/75 hover:bg-[var(--dt-hover-row)] border-[var(--dt-panel-border)]'
            "
            @click="selectRoamPool(pool.id)"
          >
            <span
              class="w-8 h-8 rounded-full flex items-center justify-center shrink-0"
              :class="selectedPoolId === pool.id ? 'bg-[var(--accent)] text-[var(--accent-fg)]' : 'bg-[var(--bg-subtle)] am-accent-text'"
            >
              <Icon :icon="pool.icon" class="w-4 h-4" />
            </span>
            <div class="min-w-0">
              <div class="text-[12.5px] font-bold text-[var(--text-primary)] leading-tight">{{ pool.label }}</div>
              <div class="text-[10.5px] text-[var(--text-secondary)] truncate mt-0.5">{{ pool.sub }}</div>
            </div>
          </button>
        </div>
      </div>

      <!-- Right Column: Live 120Hz Karaoke Lyrics Stage -->
      <div
        class="rounded-[16px] border border-[var(--dt-panel-border)] bg-gradient-to-br from-[#161a26] via-[#121622] to-[#0b0d14] text-white overflow-hidden flex flex-col min-h-[320px] max-h-[380px] min-w-0 relative shadow-sm"
      >
        <img
          v-if="vinylCover"
          :src="vinylCover"
          alt=""
          class="absolute inset-0 w-full h-full object-cover opacity-22 blur-2xl scale-110 pointer-events-none"
        />
        <div class="relative z-10 px-4 py-3 flex items-center justify-between border-b border-white/10 shrink-0">
          <div class="flex items-center gap-2 min-w-0">
            <span class="w-2 h-2 rounded-full" :class="player.isPlaying ? 'bg-[#34c759]' : 'bg-white/35'" />
            <span class="text-[12.5px] font-semibold text-white/90 truncate">
              {{ player.currentSong ? `${player.currentSong.title} — ${t('desktop.inspector.tabLyrics')}` : t('desktop.fm.liveLyrics') }}
            </span>
          </div>
          <button
            v-if="player.currentSong"
            type="button"
            class="h-7 px-2.5 rounded-full bg-white/10 hover:bg-white/18 border border-white/12 text-white/90 text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer transition-colors"
            @click="desktop.openImmersive()"
          >
            <Icon :icon="iconMaximize" class="w-3.5 h-3.5" />
            <span>{{ t('desktop.fm.openStage') }}</span>
          </button>
        </div>

        <div v-if="player.currentSong" class="relative z-10 flex-1 min-h-0 px-3">
          <KrcLyricsView :active="true" :compact="true" theme="dark" />
        </div>
        <div
          v-else
          class="relative z-10 flex-1 flex flex-col items-center justify-center gap-2 text-white/55 px-6 text-center"
        >
          <Icon :icon="iconMusic" class="w-9 h-9 opacity-60" />
          <p class="text-[13px] m-0">{{ t('desktop.fm.lyricsEmpty') }}</p>
        </div>
      </div>
    </section>

    <!-- ==================== LIVE FM QUEUE PREVIEW & ONE-CLICK REFRESH BATCH ==================== -->
    <section
      v-if="fmUpcomingEntries.length"
      class="rounded-[16px] bg-[var(--dt-glass-card-bg)] border border-[var(--dt-panel-border)] p-4 space-y-3"
      data-desktop-fm-queue-preview
    >
      <div class="flex items-center justify-between gap-3">
        <div class="flex items-center gap-2 min-w-0">
          <h2 class="text-[14.5px] font-semibold text-[var(--text-primary)] m-0">
            {{ t('desktop.fm.queuePreviewTitle') }}
          </h2>
          <span class="px-2 py-0.5 rounded-full text-[11px] font-medium bg-[var(--dt-glass-pill-bg)] text-[var(--text-secondary)] truncate">
            {{ player.fmSummaryLabel }} · {{ player.queue.length }}
          </span>
        </div>

        <button
          type="button"
          :disabled="startingPlayback"
          class="dt-ghost-btn !h-7.5 !px-3 !rounded-full !text-[12px]"
          data-fm-refresh-batch-btn
          @click="refreshCurrentFmBatch"
        >
          <Icon :icon="iconRefresh" class="w-3.5 h-3.5" :class="{ 'animate-spin': startingPlayback }" />
          <span>{{ t('desktop.fm.refreshBatch') }}</span>
        </button>
      </div>

      <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2">
        <button
          v-for="entry in fmUpcomingEntries"
          :key="`fmq-${entry.queueIndex}-${entry.song.hash || entry.song.id}`"
          type="button"
          class="group p-2 rounded-[10px] border text-left flex items-center gap-2.5 cursor-pointer transition-colors"
          :class="
            entry.queueIndex === player.currentIndex
              ? 'bg-[var(--dt-selected-row)] border-[var(--accent)]/40'
              : 'bg-[var(--dt-panel-bg)]/60 border-[var(--dt-hairline)] hover:bg-[var(--dt-hover-row)]'
          "
          @click="player.playQueue(player.queue, entry.queueIndex, 'fm')"
        >
          <div class="w-9 h-9 rounded-[8px] overflow-hidden bg-[var(--bg-subtle)] shrink-0 flex items-center justify-center">
            <img v-if="entry.song.coverUrl" :src="entry.song.coverUrl" alt="" class="w-full h-full object-cover" />
            <Icon v-else :icon="iconMusic" class="w-4 h-4 text-[var(--text-tertiary)]" />
          </div>
          <div class="min-w-0 flex-1">
            <div
              class="text-[12.5px] font-semibold truncate"
              :class="entry.queueIndex === player.currentIndex ? 'am-accent-text' : 'text-[var(--text-primary)]'"
            >
              {{ entry.song.title }}
            </div>
            <div class="text-[11px] text-[var(--text-secondary)] truncate">{{ entry.song.artist }}</div>
          </div>
        </button>
      </div>
    </section>

    <!-- ==================== 44 OFFICIAL STYLE & SCENE STATIONS MULTI-COLUMN GRID ==================== -->
    <section class="space-y-4" data-desktop-fm-stations>
      <div class="flex flex-wrap items-center justify-between gap-3">
        <div class="flex items-center gap-2">
          <h2 class="text-[17px] font-bold tracking-tight text-[var(--text-primary)] m-0">{{ t('desktop.fm.stationsTitle') }}</h2>
          <span class="text-[12px] text-[var(--text-tertiary)] tabular-nums">{{ t('desktop.fm.channelsCount', { count: visibleStations.length }) }}</span>
        </div>

        <div v-if="stationCategories.length > 1" class="flex flex-wrap items-center gap-1.5">
          <button
            v-for="cat in stationCategories"
            :key="cat"
            type="button"
            class="h-7.5 px-3 rounded-full text-[12px] font-semibold border-0 cursor-pointer transition-colors"
            :class="
              activeStationCat === cat
                ? 'bg-[var(--accent)] text-[var(--accent-fg)] shadow-xs'
                : 'bg-[var(--bg-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
            "
            @click="activeStationCat = cat"
          >
            {{ cat === '__ALL__' ? t('desktop.fm.allStations') : cat }}
          </button>
        </div>
      </div>

      <div v-if="loadingStations" class="grid grid-cols-[repeat(auto-fill,minmax(195px,1fr))] gap-3">
        <div v-for="i in 10" :key="i" class="h-[64px] rounded-[15px] dt-skeleton-shimmer" />
      </div>

      <div
        v-else-if="!visibleStations.length"
        class="dt-liquid-card rounded-[18px] py-12 text-center space-y-3"
      >
        <div class="text-[13px] text-[var(--text-secondary)]">
          {{ !network.isOnline ? t('desktop.home.discoveryRetry') : t('desktop.rankings.emptyError') }}
        </div>
        <button
          type="button"
          class="h-8.5 px-4 rounded-full bg-[var(--accent)] text-[var(--accent-fg)] text-[12.5px] font-semibold border-0 inline-flex items-center gap-1.5 cursor-pointer"
          @click="loadStations(true)"
        >
          <Icon :icon="iconRefresh" class="w-4 h-4" />
          <span>{{ t('common.retry') }}</span>
        </button>
      </div>

      <div v-else class="grid grid-cols-[repeat(auto-fill,minmax(195px,1fr))] gap-3">
        <button
          v-for="(st, idx) in visibleStations"
          :key="`${st.fmid}-${st.fmtype}`"
          type="button"
          class="dt-liquid-card dt-liquid-card-interactive dt-spring-press group h-[64px] px-3.5 rounded-[12px] flex items-center gap-3 text-left cursor-pointer"
          :class="
            player.playMode === 'fm' && player.activeFmMode === 'radio' && player.activeFmStationId === st.fmid
              ? '!border-[var(--accent)] bg-[var(--dt-selected-row)]'
              : ''
          "
          @click="playStation(st)"
        >
          <span
            class="w-9 h-9 rounded-[10px] flex items-center justify-center text-white shrink-0 shadow-xs"
            :style="{ background: stationVisualFor(st.category, idx).bg }"
          >
            <Icon :icon="stationVisualFor(st.category, idx).icon" class="w-4.5 h-4.5" />
          </span>
          <div class="min-w-0 flex-1">
            <div class="text-[13px] font-semibold text-[var(--text-primary)] truncate">{{ st.name }}</div>
            <div class="text-[11px] text-[var(--text-secondary)] truncate mt-0.5">{{ st.category || t('desktop.fm.title') }}</div>
          </div>
          <Icon
            :icon="iconPlayerPlayFilled"
            class="w-3.5 h-3.5 shrink-0 transition-opacity"
            :class="
              player.playMode === 'fm' && player.fmMode === 'radio' && player.fmStation?.fmid === st.fmid
                ? 'am-accent-text opacity-100'
                : 'text-[var(--text-tertiary)] opacity-0 group-hover:opacity-100'
            "
          />
        </button>
      </div>
    </section>
    </div>
  </div>
</template>

<style scoped>
.dt-fm-hero-grid {
  grid-template-columns: 1fr;
}

@container dtstage (min-width: 780px) {
  .dt-fm-hero-grid {
    grid-template-columns: minmax(340px, 1.02fr) minmax(300px, 1fr);
  }
}

.dt-fm-vinyl.is-spinning {
  animation: dtFmSpin 18s linear infinite;
}

@keyframes dtFmSpin {
  from {
    transform: rotate(0deg);
  }
  to {
    transform: rotate(360deg);
  }
}

.dt-fm-vinyl-hole {
  position: absolute;
  top: 50%;
  left: 50%;
  width: 24px;
  height: 24px;
  margin-top: -12px;
  margin-left: -12px;
  border-radius: 9999px;
  background: #141720;
  border: 3px solid rgba(255, 255, 255, 0.25);
  box-shadow: inset 0 2px 4px rgba(0, 0, 0, 0.6);
}
</style>
