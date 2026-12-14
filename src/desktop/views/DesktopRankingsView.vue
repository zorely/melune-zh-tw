<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';
import { useRouter } from 'vue-router';
import { Icon } from '@iconify/vue';
import iconPlayerPlayFilled from '@iconify/icons-tabler/player-play-filled';
import iconTrophy from '@iconify/icons-tabler/trophy';
import iconRefresh from '@iconify/icons-tabler/refresh';
import { kugouApi, type RankChartSummary } from '@/services/kugou/kugouEngine';
import { useNetworkStore } from '@/stores/network';
import { usePlayerStore } from '@/stores/player';
import { useI18n } from '@/i18n';
import DesktopCoverCard from '../components/DesktopCoverCard.vue';

defineOptions({ name: 'DesktopRankingsView' });

const router = useRouter();
const network = useNetworkStore();
const player = usePlayerStore();
const { t } = useI18n();

const charts = ref<RankChartSummary[]>([]);
const loading = ref(true);
const loadError = ref(false);
const activeZone = ref('__ALL__');

const ZONE_ORDER = ['熱門榜', '地區榜', '特色榜', '全球榜', '曲風榜', '其他'];

const zones = computed(() => {
  const present = new Set<string>();
  for (const c of charts.value) {
    if (c.zone) present.add(c.zone);
  }
  const ordered = ZONE_ORDER.filter((z) => present.has(z));
  for (const z of present) {
    if (!ordered.includes(z)) ordered.push(z);
  }
  return ['__ALL__', ...ordered];
});

const visibleCharts = computed(() => {
  if (activeZone.value === '__ALL__' || activeZone.value === '全部') return charts.value;
  return charts.value.filter((c) => c.zone === activeZone.value);
});

const featuredCharts = computed(() =>
  activeZone.value === '__ALL__' || activeZone.value === '全部' ? visibleCharts.value.slice(0, 6) : [],
);

const gridCharts = computed(() =>
  activeZone.value === '__ALL__' || activeZone.value === '全部' ? visibleCharts.value.slice(6) : visibleCharts.value,
);

function openRank(chart: RankChartSummary) {
  void router.push({
    path: `/rank/${chart.rankId}`,
    query: {
      name: chart.name,
      cover: chart.coverUrl,
      intro: chart.intro,
      freq: chart.updateFrequency,
    },
  });
}

async function quickPlayRank(chart: RankChartSummary) {
  try {
    const res = await kugouApi.getRankSongs(chart.rankId, 1, 50);
    if (res.songs.length) {
      void player.playQueue(res.songs, 0);
      return;
    }
  } catch {
    // fallback to opening rank detail
  }
  openRank(chart);
}

async function loadRankings() {
  loading.value = true;
  loadError.value = false;
  try {
    charts.value = await kugouApi.getRankList();
    if (!charts.value.length) loadError.value = true;
  } catch {
    charts.value = [];
    loadError.value = true;
  } finally {
    loading.value = false;
  }
}

onMounted(() => void loadRankings());
watch(
  () => network.lastRecoveredAt,
  (ts) => {
    if (ts && (loadError.value || !charts.value.length)) {
      void loadRankings();
    }
  },
);
</script>

<template>
  <div class="h-full overflow-y-auto dt-scroll px-7 pt-5 pb-28 select-none dt-stage-pad" data-desktop-rankings-view>
    <div class="dt-stage-container space-y-6">
    <!-- Header -->
    <header class="dt-page-header">
      <div>
        <div class="flex items-baseline gap-3">
          <h1 class="dt-apple-title">{{ t('desktop.rankings.title') }}</h1>
          <span class="text-[13px] text-[var(--text-secondary)] tabular-nums">
            {{ t('desktop.rankings.totalCharts', { count: charts.length || 55 }) }}
          </span>
        </div>
      </div>

      <button
        type="button"
        class="dt-ghost-btn"
        :disabled="loading"
        @click="loadRankings"
      >
        <Icon :icon="iconRefresh" class="w-4 h-4" :class="{ 'animate-spin': loading }" />
        <span>{{ t('desktop.rankings.refresh') }}</span>
      </button>
    </header>

    <!-- Zone Filter Pills -->
    <div v-if="zones.length > 1" class="flex flex-wrap items-center gap-2">
      <button
        v-for="z in zones"
        :key="z"
        type="button"
        class="h-8 px-3.5 rounded-full text-[12.5px] font-semibold border transition-colors cursor-pointer"
        :class="
          activeZone === z
            ? 'bg-[var(--accent)] text-[var(--accent-fg)] border-transparent shadow-xs'
            : 'bg-[var(--bg-card)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] border-[var(--hairline)]'
        "
        @click="activeZone = z"
      >
        {{ z === '__ALL__' ? t('desktop.fm.allStations') : z }}
      </button>
    </div>

    <!-- Loading Skeleton -->
    <div v-if="loading" class="space-y-6">
      <div class="grid grid-cols-[repeat(auto-fill,minmax(290px,1fr))] gap-4">
        <div v-for="i in 6" :key="`sk-f-${i}`" class="h-[132px] rounded-[20px] dt-skeleton-shimmer" />
      </div>
      <div class="dt-cover-grid">
        <div v-for="i in 6" :key="`sk-g-${i}`" class="space-y-2">
          <div class="aspect-square rounded-[18px] dt-skeleton-shimmer" />
          <div class="h-3.5 w-3/4 rounded dt-skeleton-shimmer" />
        </div>
      </div>
    </div>

    <!-- Empty / Error -->
    <div
      v-else-if="!visibleCharts.length"
      class="dt-liquid-card rounded-[20px] py-16 text-center space-y-3"
    >
      <p class="text-[13.5px] text-[var(--text-secondary)] m-0">{{ t('desktop.rankings.emptyError') }}</p>
      <button
        type="button"
        class="h-8.5 px-4 rounded-full bg-[var(--accent)] text-[var(--accent-fg)] text-[12.5px] font-semibold border-0 inline-flex items-center gap-1.5 cursor-pointer"
        @click="loadRankings"
      >
        <Icon :icon="iconRefresh" class="w-4 h-4" />
        <span>{{ t('desktop.rankings.reload') }}</span>
      </button>
    </div>

    <template v-else>
      <!-- Flagship Top Hall-of-Fame Cards (Gold / Silver / Bronze + Adaptive Grid) -->
      <section v-if="featuredCharts.length" class="space-y-3.5" data-desktop-rankings-featured>
        <h2 class="text-[16px] font-bold tracking-tight text-[var(--text-primary)] m-0">{{ t('desktop.rankings.flagship') }}</h2>
        <div class="grid grid-cols-[repeat(auto-fill,minmax(295px,1fr))] gap-4">
          <div
            v-for="(chart, fIdx) in featuredCharts"
            :key="`feat-${chart.rankId}`"
            class="dt-glass-card dt-liquid-card-interactive dt-spring-press group rounded-[22px] p-3.5 flex items-center gap-4 cursor-pointer relative overflow-hidden"
            :class="
              fIdx === 0
                ? 'ring-1 ring-[#fbbf24]/45'
                : fIdx === 1
                  ? 'ring-1 ring-[#94a3b8]/40'
                  : fIdx === 2
                    ? 'ring-1 ring-[#d97706]/35'
                    : ''
            "
            @click="openRank(chart)"
          >
            <div
              v-if="fIdx < 3"
              class="pointer-events-none absolute -top-10 -right-10 w-32 h-32 rounded-full opacity-20 blur-2xl"
              :style="{
                background: fIdx === 0 ? '#fbbf24' : fIdx === 1 ? '#94a3b8' : '#d97706',
              }"
            />
            <div class="relative w-[104px] h-[104px] rounded-[16px] overflow-hidden bg-[var(--bg-subtle)] border border-[var(--dt-glass-border)] shrink-0 shadow-md">
              <span
                v-if="fIdx < 3"
                class="absolute top-1.5 left-1.5 z-10 w-5.5 h-5.5 rounded-full text-[10.5px] font-black text-white flex items-center justify-center shadow"
                :style="{
                  background:
                    fIdx === 0
                      ? 'linear-gradient(135deg,#fbbf24,#f59e0b)'
                      : fIdx === 1
                        ? 'linear-gradient(135deg,#cbd5e1,#64748b)'
                        : 'linear-gradient(135deg,#fb923c,#b45309)',
                }"
              >
                {{ fIdx + 1 }}
              </span>
              <img
                v-if="chart.coverUrl"
                :src="chart.coverUrl"
                :alt="chart.name"
                loading="lazy"
                class="w-full h-full object-cover group-hover:scale-105 transition-transform duration-500"
              />
              <div v-else class="w-full h-full flex items-center justify-center am-accent-text">
                <Icon :icon="iconTrophy" class="w-9 h-9" />
              </div>
              <button
                type="button"
                class="absolute right-2 bottom-2 w-8 h-8 rounded-full border border-white/25 bg-[var(--accent)] text-[var(--accent-fg)] flex items-center justify-center opacity-0 group-hover:opacity-100 hover:scale-105 transition-all cursor-pointer shadow-md"
                :title="t('desktop.rankings.playNow')"
                @click.stop="quickPlayRank(chart)"
              >
                <Icon :icon="iconPlayerPlayFilled" class="w-3.5 h-3.5 translate-x-[0.5px]" />
              </button>
            </div>

            <div class="min-w-0 flex-1 space-y-1.5">
              <div class="flex items-center justify-between gap-2">
                <div class="text-[15px] font-bold text-[var(--text-primary)] truncate">{{ chart.name }}</div>
                <span
                  v-if="chart.updateFrequency"
                  class="px-2 py-0.5 rounded-full bg-[var(--bg-subtle)] text-[10px] font-semibold text-[var(--text-secondary)] shrink-0"
                >
                  {{ chart.updateFrequency }}
                </span>
              </div>

              <div v-if="chart.previewSongs.length" class="space-y-1">
                <div
                  v-for="(s, idx) in chart.previewSongs.slice(0, 3)"
                  :key="idx"
                  class="text-[12px] text-[var(--text-secondary)] truncate"
                >
                  <span
                    class="font-bold mr-1.5 tabular-nums"
                    :class="idx === 0 ? 'text-[#ff3b30]' : idx === 1 ? 'text-[#ff9500]' : 'text-[var(--text-primary)]'"
                  >
                    {{ idx + 1 }}
                  </span>
                  <span class="text-[var(--text-primary)] font-medium">{{ s.title }}</span>
                  <span class="opacity-70"> - {{ s.artist }}</span>
                </div>
              </div>
              <p v-else-if="chart.intro" class="text-[12px] text-[var(--text-secondary)] line-clamp-2 m-0">
                {{ chart.intro }}
              </p>
            </div>
          </div>
        </div>
      </section>

      <!-- All Remaining Charts in Adaptive Cover Grid -->
      <section v-if="gridCharts.length" class="space-y-3.5" data-desktop-rankings-grid>
        <div class="flex items-center justify-between">
          <h2 class="text-[16px] font-bold tracking-tight text-[var(--text-primary)] m-0">
            {{ activeZone === '__ALL__' || activeZone === '全部' ? t('desktop.rankings.moreCharts') : activeZone }}
          </h2>
          <span class="text-[12px] text-[var(--text-tertiary)] tabular-nums">{{ t('desktop.rankings.chartsUnit', { count: gridCharts.length }) }}</span>
        </div>

        <div class="dt-cover-grid">
          <DesktopCoverCard
            v-for="chart in gridCharts"
            :key="chart.rankId"
            :title="chart.name"
            :subtitle="chart.previewSongs[0] ? `1. ${chart.previewSongs[0].title}` : chart.intro || t('desktop.rankings.title')"
            :cover-url="chart.coverUrl"
            :badge="chart.updateFrequency"
            fallback-icon="trophy"
            @open="openRank(chart)"
            @play="quickPlayRank(chart)"
          />
        </div>
      </section>
    </template>
    </div>
  </div>
</template>
