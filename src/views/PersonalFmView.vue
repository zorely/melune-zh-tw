<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useRouter } from 'vue-router';
import { Icon } from '@iconify/vue';
import iconChevronLeft from '@iconify/icons-tabler/chevron-left';
import iconChevronRight from '@iconify/icons-tabler/chevron-right';
import iconCompass from '@iconify/icons-tabler/compass';
import iconDisc from '@iconify/icons-tabler/disc';
import iconFlame from '@iconify/icons-tabler/flame';
import iconHeart from '@iconify/icons-tabler/heart';
import iconHeartOff from '@iconify/icons-tabler/heart-off';
import iconMusic from '@iconify/icons-tabler/music';
import iconPlayerPauseFilled from '@iconify/icons-tabler/player-pause-filled';
import iconPlayerPlayFilled from '@iconify/icons-tabler/player-play-filled';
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
import { useCollapsingTitle } from '@/composables/useCollapsingTitle';
import { echoSystem } from '@/native/echoSystem';
import SegmentedControl from '@/components/SegmentedControl.vue';

const router = useRouter();
const player = usePlayerStore();
const network = useNetworkStore();
const { t } = useI18n();
const { largeTitleOpacity, compactTitleOpacity, headerGlassActive, onScroll } = useCollapsingTitle();

type FmSectionTab = 'roam' | 'stations';
type RoamModeId = 'normal' | 'small' | 'peak';

const activeTab = ref<FmSectionTab>(player.fmMode === 'radio' ? 'stations' : 'roam');
const selectedMode = ref<RoamModeId>(
  player.fmMode === 'small' ? 'small' : player.fmMode === 'peak' ? 'peak' : 'normal',
);
const selectedPoolId = ref<PersonalFmPoolId>(player.fmPoolId);

const stations = ref<FmStationItem[]>([]);
const loadingStations = ref(true);
const stationsError = ref(false);
const activeStationCat = ref('全部');
const startingPlayback = ref(false);
const startingSlow = ref(false);
let startSlowTimer: ReturnType<typeof setTimeout> | null = null;
let startOpSeq = 0;

const sectionTabs: Array<{ id: FmSectionTab; label: string }> = [
  { id: 'roam', label: '個性漫遊' },
  { id: 'stations', label: '風格電台' },
];

const roamModes: Array<{
  id: RoamModeId;
  shortLabel: string;
  title: string;
  desc: string;
  icon: typeof iconHeart;
  stageClass: string;
}> = [
  {
    id: 'normal',
    shortLabel: '收藏',
    title: '收藏 Radio',
    desc: '基於日常收聽與收藏偏愛即時推送',
    icon: iconHeart,
    stageClass: 'stage-normal',
  },
  {
    id: 'small',
    shortLabel: '小眾',
    title: '小眾 Radio',
    desc: '挖掘冷門寶藏與獨立音樂人佳作',
    icon: iconSparkles,
    stageClass: 'stage-small',
  },
  {
    id: 'peak',
    shortLabel: '速覽',
    title: '速覽 Radio',
    desc: '快速邂逅高潮抓耳的風格好歌',
    icon: iconWaveSine,
    stageClass: 'stage-peak',
  },
];

const poolCards: Array<{
  id: PersonalFmPoolId;
  label: string;
  sub: string;
  icon: typeof iconHeart;
}> = [
  { id: 0, label: '口味', sub: '懂你常聽', icon: iconHeart },
  { id: 1, label: '風格', sub: '相近曲風', icon: iconMusic },
  { id: 2, label: '探索', sub: '發現驚喜', icon: iconCompass },
];

const activeModeMeta = computed(() => roamModes.find((m) => m.id === selectedMode.value) || roamModes[0]);

const selectedPoolLabel = computed(() => {
  return selectedPoolId.value === 1 ? '風格' : selectedPoolId.value === 2 ? '探索' : '口味';
});

const isPlayingSelectedRoam = computed(
  () =>
    player.playMode === 'fm' &&
    player.activeFmMode === selectedMode.value &&
    player.activeFmPoolId === selectedPoolId.value &&
    Boolean(player.currentSong),
);

const isHeroSpinning = computed(() => isPlayingSelectedRoam.value && player.isPlaying);

/** Build up to 3 distinct covers for the EchoMusic-inspired staggered vinyl preview stack. */
const vinylCovers = computed<string[]>(() => {
  const seen = new Set<string>();
  const out: string[] = [];
  const pushCover = (url?: string) => {
    const clean = String(url || '').trim();
    if (clean && !seen.has(clean)) {
      seen.add(clean);
      out.push(clean);
    }
  };
  if (isPlayingSelectedRoam.value && player.currentSong?.coverUrl) {
    pushCover(player.currentSong.coverUrl);
    for (let i = player.currentIndex + 1; i < player.queue.length && out.length < 3; i += 1) {
      pushCover(player.queue[i]?.coverUrl);
    }
  } else if (player.playMode !== 'fm' && player.currentSong?.coverUrl) {
    pushCover(player.currentSong.coverUrl);
  }
  for (const s of player.recentPlays) {
    if (out.length >= 3) break;
    pushCover(s.coverUrl);
  }
  return out.slice(0, 3);
});

const heroBgCover = computed(() => vinylCovers.value[0] || '');

const stationCategories = computed(() => {
  const cats = new Set<string>(['全部']);
  for (const s of stations.value) {
    if (s.category) cats.add(s.category);
  }
  return Array.from(cats);
});

const visibleStations = computed(() => {
  if (activeStationCat.value === '全部') return stations.value;
  return stations.value.filter((s) => s.category === activeStationCat.value);
});

const featuredStations = computed(() => stations.value.slice(0, 6));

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

function selectRoamMode(mode: RoamModeId) {
  echoSystem.haptic('selection');
  selectedMode.value = mode;
  // Preview & persist preference ONLY — never auto-play before user taps Play!
  player.setPersonalFmPreferences({ mode, poolId: selectedPoolId.value });
}

function selectRoamPool(poolId: PersonalFmPoolId) {
  echoSystem.haptic('selection');
  selectedPoolId.value = poolId;
  // Preview & persist preference ONLY — never auto-play before user taps Play!
  player.setPersonalFmPreferences({ mode: selectedMode.value, poolId });
}

function cancelPendingFmStart() {
  echoSystem.haptic('light');
  startOpSeq += 1;
  clearStartSlowTimer();
  startingPlayback.value = false;
}

async function startOrRefreshSelectedRoam() {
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
      mode: selectedMode.value as PersonalFmMode,
      poolId: selectedPoolId.value,
    });
  } finally {
    if (op === startOpSeq) {
      clearStartSlowTimer();
      startingPlayback.value = false;
    }
  }
}

async function handlePrimaryRoamPlay() {
  echoSystem.haptic('light');
  if (isPlayingSelectedRoam.value) {
    await player.togglePlay();
    return;
  }
  await startOrRefreshSelectedRoam();
}

async function forceRefreshSelectedRoam() {
  echoSystem.haptic('selection');
  await startOrRefreshSelectedRoam();
}

async function handleDislikeSkip() {
  echoSystem.haptic('light');
  await player.dislikeCurrentFmTrack();
}

async function playStation(st: FmStationItem) {
  echoSystem.haptic('selection');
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
      station: { fmid: st.fmid, fmtype: st.fmtype, name: st.name, coverUrl: st.coverUrl || undefined },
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
    if (!ts) return;
    if (stationsError.value || !stations.value.length) {
      void loadStations(true);
    }
  },
);

onMounted(() => {
  void loadStations();
});

onBeforeUnmount(() => {
  clearStartSlowTimer();
});
</script>

<template>
  <div class="h-full flex flex-col relative bg-[var(--bg-canvas)]" data-personal-fm-page>
    <!-- Collapsing Sticky Header -->
    <header class="sticky-bar" :class="{ 'sticky-glass': headerGlassActive }">
      <div class="h-11 px-3 flex items-center justify-between gap-2">
        <button
          type="button"
          class="flex items-center gap-0.5 text-[16px] font-medium am-accent-text bg-transparent border-0 p-1 am-tap shrink-0"
          @click="router.back()"
        >
          <Icon :icon="iconChevronLeft" class="w-6 h-6" />
          <span>{{ t('common.back') }}</span>
        </button>
        <span
          class="text-[16px] font-semibold truncate flex-1 text-center text-[var(--text-primary)] pointer-events-none"
          :style="{ opacity: compactTitleOpacity }"
        >
          私人 FM
        </span>
        <span class="w-12 shrink-0" />
      </div>
    </header>

    <div class="flex-1 am-scroll pb-48" @scroll.passive="onScroll">
      <div class="max-w-4xl mx-auto">
      <!-- Editorial Title Header -->
      <div class="px-5 md:px-6 pt-[calc(var(--safe-top)+46px)] pb-3" :style="{ opacity: largeTitleOpacity }">
        <h1 class="text-[30px] font-bold tracking-tight text-[var(--text-primary)] m-0">私人 FM</h1>
        <p class="text-[13px] text-[var(--text-secondary)] mt-1 m-0">
          即時推送契合口味的音樂，隨反饋動態更新專屬電台
        </p>
      </div>

      <!-- Clean 2-Tab Section Switcher: Roam | Stations -->
      <div class="px-5 md:px-6 pb-4 max-w-md">
        <SegmentedControl v-model="activeTab" :options="sectionTabs" data-fm-section-tabs />
      </div>

      <!-- ==================== TAB 1: IMMERSIVE VINYL RADIO ROAM ==================== -->
      <div v-show="activeTab === 'roam'" class="px-5 md:px-6 space-y-5" data-fm-tab-roam>
        <!-- Light/Dark Dual-Mode Airy Vinyl Radio Stage (Zero Light-Mode Black Slab, Zero Accidental Auto-Play) -->
        <section
          class="fm-vinyl-stage relative rounded-[26px] overflow-hidden"
          :class="activeModeMeta.stageClass"
          data-fm-vinyl-stage
        >
          <!-- Soft Cover Backdrop Glow -->
          <img v-if="heroBgCover" :src="heroBgCover" alt="" class="fm-stage-bg-img" />
          <div class="fm-stage-scrim" />

          <div class="relative z-10 p-4 md:p-5 space-y-4">
            <!-- Top Row: Frosted Roam Mode Capsules (Select Only, Zero Auto-Play) -->
            <div class="flex items-center justify-between gap-2">
              <div class="fm-mode-bar inline-flex items-center gap-1 p-1 rounded-full">
                <button
                  v-for="mode in roamModes"
                  :key="mode.id"
                  type="button"
                  class="h-7.5 px-3 rounded-full text-[12px] font-semibold border-0 inline-flex items-center gap-1 am-tap transition-colors"
                  :class="
                    selectedMode === mode.id
                      ? 'fm-mode-pill-active shadow-xs'
                      : 'bg-transparent fm-mode-pill-idle'
                  "
                  :data-fm-mode="mode.id"
                  @click="selectRoamMode(mode.id)"
                >
                  <Icon :icon="mode.icon" class="w-3.5 h-3.5 shrink-0" />
                  <span>{{ mode.shortLabel }}</span>
                </button>
              </div>

              <span class="px-2.5 h-6.5 rounded-full fm-stage-pill text-[11px] font-semibold inline-flex items-center shrink-0">
                {{ selectedPoolLabel }}
              </span>
            </div>

            <!-- Middle Row: EchoMusic-Inspired 3-Disc Staggered Vinyl Showcase + Mode Meta -->
            <div class="flex items-center gap-4 pt-1">
              <!-- Staggered 3-Vinyl Stack -->
              <div class="fm-vinyl-stack shrink-0" aria-hidden="true">
                <!-- Trailing Disc 3 -->
                <div class="fm-vinyl-disc is-back-2">
                  <img v-if="vinylCovers[2]" :src="vinylCovers[2]" alt="" class="fm-vinyl-art" />
                  <div v-else class="fm-vinyl-placeholder" />
                  <span class="fm-vinyl-hole" />
                </div>
                <!-- Trailing Disc 2 -->
                <div class="fm-vinyl-disc is-back-1">
                  <img v-if="vinylCovers[1]" :src="vinylCovers[1]" alt="" class="fm-vinyl-art" />
                  <div v-else class="fm-vinyl-placeholder" />
                  <span class="fm-vinyl-hole" />
                </div>
                <!-- Main Front Vinyl Disc -->
                <div class="fm-vinyl-disc is-front" :class="{ 'is-spinning': isHeroSpinning }">
                  <img v-if="vinylCovers[0]" :src="vinylCovers[0]" alt="" class="fm-vinyl-art" />
                  <div v-else class="fm-vinyl-placeholder flex items-center justify-center">
                    <Icon :icon="activeModeMeta.icon" class="w-8 h-8 fm-stage-pill-icon" />
                  </div>
                  <span class="fm-vinyl-groove" />
                  <span class="fm-vinyl-hole" />
                </div>
              </div>

              <!-- Title & Live Context -->
              <div class="min-w-0 flex-1 space-y-1">
                <div class="inline-flex items-center gap-1.5 text-[11px] font-semibold fm-stage-sub">
                  <span class="fm-wave-bars is-accent" :class="{ 'is-live': isHeroSpinning }" aria-hidden="true">
                    <i /><i /><i /><i />
                  </span>
                  <span>{{ isHeroSpinning ? '正在漫遊播放' : '準備就緒' }}</span>
                </div>
                <div class="text-[22px] font-extrabold tracking-tight leading-tight truncate fm-stage-title">
                  {{ activeModeMeta.title }}
                </div>
                <p class="m-0 text-[12px] fm-stage-sub leading-snug line-clamp-2">
                  {{
                    startingPlayback
                      ? startingSlow
                        ? '網路較慢，正在拉取推薦曲目…'
                        : '正在調頻載入推薦曲目…'
                      : isPlayingSelectedRoam && player.currentSong
                        ? `${player.currentSong.title} · ${player.currentSong.artist}`
                        : activeModeMeta.desc
                  }}
                </p>
              </div>
            </div>

            <!-- Bottom Control Row: Weak-Network Cancel / Dislike / Primary Play Pill -->
            <div class="flex items-center justify-between gap-2.5 pt-1">
              <div class="min-w-0 flex-1">
                <button
                  v-if="startingPlayback && startingSlow"
                  type="button"
                  class="h-8 px-3 rounded-full fm-stage-sec-btn text-[11.5px] font-semibold am-tap"
                  data-fm-cancel-btn
                  @click="cancelPendingFmStart"
                >
                  取消載入
                </button>
                <div v-else class="text-[11px] fm-stage-muted truncate">
                  {{
                    isPlayingSelectedRoam && player.currentSong
                      ? '隨時切換模式，點擊播放生效'
                      : '點擊上方模式或下方偏好僅預覽，點右側開播'
                  }}
                </div>
              </div>

              <div class="flex items-center gap-2 shrink-0">
                <button
                  v-if="isPlayingSelectedRoam && !startingPlayback"
                  type="button"
                  class="h-10.5 px-3 rounded-full fm-stage-sec-btn text-[12px] font-semibold inline-flex items-center gap-1 am-tap"
                  aria-label="換一批推薦"
                  title="換一批推薦"
                  data-fm-refresh-btn
                  @click="forceRefreshSelectedRoam"
                >
                  <Icon :icon="iconRefresh" class="w-3.5 h-3.5 shrink-0" />
                  <span>換一批</span>
                </button>
                <button
                  v-if="player.playMode === 'fm' && player.currentSong"
                  type="button"
                  class="w-10.5 h-10.5 rounded-full fm-stage-sec-btn flex items-center justify-center am-tap"
                  aria-label="不喜歡並換一首"
                  title="不喜歡並換一首"
                  data-fm-dislike-btn
                  @click="handleDislikeSkip"
                >
                  <Icon :icon="iconHeartOff" class="w-4.5 h-4.5" />
                </button>
                <button
                  type="button"
                  class="h-10.5 px-4.5 rounded-full fm-stage-primary-btn text-[13.5px] font-bold border-0 inline-flex items-center gap-1.5 shadow-sm am-tap"
                  data-fm-primary-play-btn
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
                    class="w-4 h-4 shrink-0"
                    :class="{ 'animate-spin': startingPlayback }"
                  />
                  <span>
                    {{
                      startingPlayback
                        ? '調頻中'
                        : isPlayingSelectedRoam && player.isPlaying
                          ? '暫停'
                          : isPlayingSelectedRoam
                            ? '繼續播放'
                            : player.playMode === 'fm'
                              ? '切換並播放'
                              : '開始播放'
                    }}
                  </span>
                </button>
              </div>
            </div>
          </div>
        </section>

        <!-- Airy 3-Card Recommendation Pool Selector (Select Only, Zero Auto-Play) -->
        <section class="space-y-2.5" data-fm-pool-control>
          <div class="flex items-center justify-between px-1">
            <span class="text-[13px] font-bold text-[var(--text-primary)]">推薦偏好</span>
            <span class="text-[11.5px] text-[var(--text-tertiary)]">切換偏好僅預覽儲存</span>
          </div>
          <div class="grid grid-cols-3 gap-2.5">
            <button
              v-for="pool in poolCards"
              :key="pool.id"
              type="button"
              class="fm-pool-tile am-tap"
              :class="{ 'is-active': selectedPoolId === pool.id }"
              :data-fm-pool-id="pool.id"
              @click="selectRoamPool(pool.id)"
            >
              <span
                class="w-8 h-8 rounded-[10px] flex items-center justify-center mb-1.5"
                :class="selectedPoolId === pool.id ? 'am-accent-bg text-[var(--accent-fg)]' : 'bg-[var(--bg-subtle)] am-accent-text'"
              >
                <Icon :icon="pool.icon" class="w-4 h-4" />
              </span>
              <span class="text-[13.5px] font-bold text-[var(--text-primary)] leading-tight">{{ pool.label }}</span>
              <span class="text-[11px] text-[var(--text-secondary)] mt-0.5 truncate w-full text-center">{{ pool.sub }}</span>
            </button>
          </div>
        </section>

        <!-- Quick Preview of Official Style Stations right inside Roam View -->
        <section v-if="featuredStations.length" class="space-y-2.5">
          <div class="flex items-center justify-between px-1">
            <span class="text-[13px] font-bold text-[var(--text-primary)]">熱門場景電台</span>
            <button
              type="button"
              class="bg-transparent border-0 p-0 text-[12px] font-semibold am-accent-text inline-flex items-center gap-0.5 am-tap"
              @click="activeTab = 'stations'"
            >
              <span>全部 {{ stations.length }} 個</span>
              <Icon :icon="iconChevronRight" class="w-3.5 h-3.5" />
            </button>
          </div>
          <div class="grid grid-cols-2 md:grid-cols-3 gap-2.5">
            <button
              v-for="(st, idx) in featuredStations"
              :key="`feat-${st.fmid}-${st.fmtype}`"
              type="button"
              class="fm-station-tile am-tap"
              :class="{
                'is-playing':
                  player.playMode === 'fm' && player.activeFmMode === 'radio' && player.activeFmStationId === st.fmid,
              }"
              @click="playStation(st)"
            >
              <span
                class="w-9 h-9 rounded-[11px] flex items-center justify-center text-white shrink-0 shadow-xs"
                :style="{ background: stationVisualFor(st.category, idx).bg }"
              >
                <Icon :icon="stationVisualFor(st.category, idx).icon" class="w-4.5 h-4.5" />
              </span>
              <div class="min-w-0 flex-1 text-left">
                <div class="text-[13px] font-semibold text-[var(--text-primary)] truncate">{{ st.name }}</div>
                <div class="text-[10.5px] text-[var(--text-secondary)] truncate mt-0.5">{{ st.category || '風格電台' }}</div>
              </div>
            </button>
          </div>
        </section>
      </div>

      <!-- ==================== TAB 2: 44 OFFICIAL STYLE STATIONS ==================== -->
      <div v-show="activeTab === 'stations'" class="space-y-3" data-fm-tab-stations>
        <!-- Single-Row Horizontal Category Chips -->
        <div v-if="stationCategories.length > 1" class="px-5 md:px-6 am-hscroll flex items-center gap-1.5">
          <button
            v-for="cat in stationCategories"
            :key="cat"
            type="button"
            class="px-3.5 h-8 rounded-full text-[12.5px] font-semibold border-0 shrink-0 am-tap"
            :class="activeStationCat === cat ? 'am-accent-bg text-[var(--accent-fg)]' : 'bg-[var(--bg-subtle)] text-[var(--text-secondary)]'"
            @click="activeStationCat = cat"
          >
            {{ cat }}
          </button>
        </div>

        <div v-if="loadingStations" class="px-5 md:px-6 grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-2.5">
          <div v-for="i in 8" :key="i" class="h-16 rounded-[16px] bg-[var(--bg-subtle)] animate-pulse" />
        </div>

        <div v-else-if="!visibleStations.length" class="px-5 py-16 text-center space-y-3">
          <div class="text-[13px] text-[var(--text-secondary)]">
            {{ !network.isOnline ? '當前無網路連線，恢復後將自動重試' : '暫無風格電台資料，網路可能較慢' }}
          </div>
          <button
            type="button"
            class="h-9 px-4 rounded-full am-accent-bg text-[var(--accent-fg)] text-[13px] font-semibold border-0 am-tap inline-flex items-center gap-1.5"
            data-fm-stations-retry-btn
            @click="loadStations(true)"
          >
            <Icon :icon="iconRefresh" class="w-4 h-4" />
            <span>點擊重試</span>
          </button>
        </div>

        <div v-else class="px-5 md:px-6 grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-2.5">
          <button
            v-for="(st, idx) in visibleStations"
            :key="`${st.fmid}-${st.fmtype}`"
            type="button"
            class="fm-station-tile am-tap"
            :class="{
              'is-playing':
                player.playMode === 'fm' && player.activeFmMode === 'radio' && player.activeFmStationId === st.fmid,
            }"
            @click="playStation(st)"
          >
            <span
              class="w-9 h-9 rounded-[11px] flex items-center justify-center text-white shrink-0 shadow-xs"
              :style="{ background: stationVisualFor(st.category, idx).bg }"
            >
              <Icon :icon="stationVisualFor(st.category, idx).icon" class="w-4.5 h-4.5" />
            </span>
            <div class="min-w-0 flex-1 text-left">
              <div class="text-[13.5px] font-semibold text-[var(--text-primary)] truncate">{{ st.name }}</div>
              <div class="text-[11px] text-[var(--text-secondary)] truncate mt-0.5">{{ st.category || '風格電台' }}</div>
            </div>
            <span
              v-if="player.playMode === 'fm' && player.activeFmMode === 'radio' && player.activeFmStationId === st.fmid && player.isPlaying"
              class="fm-wave-bars is-accent is-live shrink-0"
              aria-hidden="true"
            >
              <i /><i /><i />
            </span>
            <Icon v-else :icon="iconPlayerPlayFilled" class="w-3.5 h-3.5 text-[var(--text-tertiary)] shrink-0" />
          </button>
        </div>
      </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.fm-vinyl-stage {
  min-height: 212px;
  isolation: isolate;
  border: 1px solid var(--ml-hero-border);
  box-shadow: var(--ml-hero-shadow);
}

.fm-vinyl-stage.stage-normal {
  background: var(--ml-hero-rose-bg);
}

.fm-vinyl-stage.stage-small {
  background: var(--ml-hero-indigo-bg);
}

.fm-vinyl-stage.stage-peak {
  background: var(--ml-hero-emerald-bg);
}

.fm-stage-bg-img {
  position: absolute;
  top: -16px;
  right: -16px;
  bottom: -16px;
  left: -16px;
  width: calc(100% + 32px);
  height: calc(100% + 32px);
  object-fit: cover;
  opacity: var(--ml-hero-blur-opacity);
  filter: blur(24px) saturate(135%);
  pointer-events: none;
}

.fm-stage-scrim {
  position: absolute;
  top: 0;
  right: 0;
  bottom: 0;
  left: 0;
  background: var(--ml-hero-scrim);
  pointer-events: none;
}

.fm-mode-bar {
  background: var(--ml-hero-mode-bar-bg);
  border: 0.5px solid var(--ml-hero-mode-bar-border);
}

.fm-mode-pill-active {
  background: var(--ml-hero-mode-active-bg);
  color: var(--ml-hero-mode-active-fg);
}

.fm-mode-pill-idle {
  color: var(--ml-hero-mode-idle-fg);
}

.fm-stage-title {
  color: var(--ml-hero-title);
}

.fm-stage-sub {
  color: var(--ml-hero-sub);
}

.fm-stage-muted {
  color: var(--ml-hero-muted);
}

.fm-stage-pill {
  background: var(--ml-hero-pill-bg);
  color: var(--ml-hero-pill-fg);
}

.fm-stage-pill-icon {
  color: var(--ml-hero-pill-fg);
}

.fm-stage-primary-btn {
  background: var(--ml-hero-btn-primary-bg);
  color: var(--ml-hero-btn-primary-fg);
}

.fm-stage-sec-btn {
  background: var(--ml-hero-btn-sec-bg);
  color: var(--ml-hero-btn-sec-fg);
  border: 1px solid var(--ml-hero-btn-sec-border);
}

/* Staggered 3-Disc Vinyl Cover Showcase */
.fm-vinyl-stack {
  position: relative;
  width: 128px;
  height: 98px;
}

.fm-vinyl-disc {
  position: absolute;
  top: 50%;
  border-radius: 999px;
  overflow: hidden;
  border: 2.5px solid var(--ml-hero-vinyl-rim);
  box-shadow: var(--ml-hero-cover-shadow);
  background: var(--ml-hero-tile-bg);
}

.fm-vinyl-disc.is-front {
  left: 0;
  width: 96px;
  height: 96px;
  margin-top: -48px;
  z-index: 3;
  border-color: var(--ml-hero-cover-border);
}

.fm-vinyl-disc.is-back-1 {
  left: 26px;
  width: 82px;
  height: 82px;
  margin-top: -41px;
  z-index: 2;
  opacity: 0.88;
}

.fm-vinyl-disc.is-back-2 {
  left: 50px;
  width: 68px;
  height: 68px;
  margin-top: -34px;
  z-index: 1;
  opacity: 0.65;
}

.fm-vinyl-disc.is-front.is-spinning {
  animation: fmVinylSpin 16s linear infinite;
}

@keyframes fmVinylSpin {
  from {
    transform: rotate(0deg);
  }
  to {
    transform: rotate(360deg);
  }
}

.fm-vinyl-art {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}

.fm-vinyl-placeholder {
  width: 100%;
  height: 100%;
  background: var(--ml-hero-pill-bg);
}

.fm-vinyl-groove {
  position: absolute;
  top: 6px;
  right: 6px;
  bottom: 6px;
  left: 6px;
  border-radius: 999px;
  border: 1px solid rgba(255, 255, 255, 0.24);
  pointer-events: none;
}

.fm-vinyl-hole {
  position: absolute;
  top: 50%;
  left: 50%;
  width: 16px;
  height: 16px;
  margin-top: -8px;
  margin-left: -8px;
  border-radius: 999px;
  background: var(--ml-hero-vinyl-hole-bg);
  border: 2px solid var(--ml-hero-vinyl-hole-border);
  pointer-events: none;
}

/* Equalizer Rhythm Bars */
.fm-wave-bars {
  display: inline-flex;
  align-items: flex-end;
  gap: 2px;
  height: 12px;
}

.fm-wave-bars i {
  display: block;
  width: 2.5px;
  height: 5px;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.85);
}

.fm-wave-bars.is-accent i {
  background: var(--accent);
}

.fm-wave-bars i:nth-child(2) {
  height: 9px;
}

.fm-wave-bars i:nth-child(3) {
  height: 6px;
}

.fm-wave-bars i:nth-child(4) {
  height: 10px;
}

.fm-wave-bars.is-live i {
  animation: fmWavePulse 900ms ease-in-out infinite alternate;
}

.fm-wave-bars.is-live i:nth-child(2) {
  animation-delay: 180ms;
}

.fm-wave-bars.is-live i:nth-child(3) {
  animation-delay: 360ms;
}

.fm-wave-bars.is-live i:nth-child(4) {
  animation-delay: 520ms;
}

@keyframes fmWavePulse {
  from {
    height: 3px;
  }
  to {
    height: 12px;
  }
}

/* Pool Preference Tiles */
.fm-pool-tile {
  border-radius: 18px;
  padding: 12px 8px;
  background: var(--bg-card);
  border: 1.5px solid transparent;
  box-shadow: 0 2px 8px rgba(15, 23, 42, 0.04);
  display: flex;
  flex-direction: column;
  align-items: center;
  min-width: 0;
  transition: border-color 180ms ease, background-color 180ms ease;
}

.fm-pool-tile.is-active {
  background: rgba(52, 86, 190, 0.10);
  border-color: rgba(52, 86, 190, 0.42);
}

.dark .fm-pool-tile.is-active {
  background: rgba(107, 150, 255, 0.15);
  border-color: rgba(107, 150, 255, 0.48);
}

/* Station Cards */
.fm-station-tile {
  border-radius: 16px;
  padding: 11px 11px;
  background: var(--bg-card);
  border: 1.5px solid transparent;
  box-shadow: 0 2px 8px rgba(15, 23, 42, 0.04);
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
  transition: border-color 180ms ease, background-color 180ms ease;
}

.fm-station-tile.is-playing {
  background: rgba(52, 86, 190, 0.10);
  border-color: rgba(52, 86, 190, 0.42);
}

.dark .fm-station-tile.is-playing {
  background: rgba(107, 150, 255, 0.14);
  border-color: rgba(107, 150, 255, 0.45);
}
</style>
