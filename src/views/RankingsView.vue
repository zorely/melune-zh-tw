<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';
import { useRouter } from 'vue-router';
import { Icon } from '@iconify/vue';
import iconChevronLeft from '@iconify/icons-tabler/chevron-left';
import iconChevronRight from '@iconify/icons-tabler/chevron-right';
import iconTrophy from '@iconify/icons-tabler/trophy';
import iconRefresh from '@iconify/icons-tabler/refresh';
import { kugouApi, type RankChartSummary } from '@/services/kugou/kugouEngine';
import { useNetworkStore } from '@/stores/network';
import { useI18n } from '@/i18n';
import { useCollapsingTitle } from '@/composables/useCollapsingTitle';
import { echoSystem } from '@/native/echoSystem';

const router = useRouter();
const network = useNetworkStore();
const { t } = useI18n();
const { largeTitleOpacity, compactTitleOpacity, headerGlassActive, onScroll } = useCollapsingTitle();

const charts = ref<RankChartSummary[]>([]);
const loading = ref(true);
const loadError = ref(false);
const activeZone = ref('全部');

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
  return ['全部', ...ordered];
});

const visibleCharts = computed(() => {
  if (activeZone.value === '全部') return charts.value;
  return charts.value.filter((c) => c.zone === activeZone.value);
});

const featuredCharts = computed(() =>
  activeZone.value === '全部' ? visibleCharts.value.slice(0, 4) : [],
);

const listCharts = computed(() =>
  activeZone.value === '全部' ? visibleCharts.value.slice(4) : visibleCharts.value,
);

function openRank(chart: RankChartSummary) {
  echoSystem.haptic('light');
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

onMounted(() => {
  void loadRankings();
});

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
  <div class="h-full flex flex-col relative bg-[var(--bg-canvas)]">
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
          音樂排行榜
        </span>
        <span class="w-12 shrink-0" />
      </div>
    </header>

    <div class="flex-1 am-scroll pb-48" @scroll.passive="onScroll">
      <div class="px-5 pt-[calc(var(--safe-top)+48px)] pb-3" :style="{ opacity: largeTitleOpacity }">
        <div class="text-[11px] font-bold uppercase tracking-[0.14em] am-accent-text mb-1">CHARTS</div>
        <h1 class="text-[31px] font-extrabold tracking-tight text-[var(--text-primary)] m-0 leading-none">
          音樂排行榜
        </h1>
        <p class="text-[13px] text-[var(--text-secondary)] mt-1.5 m-0">
          精選 {{ charts.length || 55 }} 個官方即時音樂榜單
        </p>
      </div>

      <!-- Zone Filter Chips (Single-Row Horizontal Scroll) -->
      <div v-if="zones.length > 1" class="px-5 pb-3.5 am-hscroll flex items-center gap-2">
        <button
          v-for="z in zones"
          :key="z"
          type="button"
          class="px-3.5 h-8 rounded-full text-[12.5px] font-semibold shrink-0 am-tap transition-colors"
          :class="
            activeZone === z
              ? 'am-accent-bg text-[var(--accent-fg)] border border-transparent shadow-xs'
              : 'bg-[var(--bg-card)] text-[var(--text-secondary)] border border-[var(--hairline)]'
          "
          @click="echoSystem.haptic('selection'); activeZone = z"
        >
          {{ z }}
        </button>
      </div>

      <div v-if="loading" class="px-5 space-y-3">
        <div class="grid grid-cols-2 md:grid-cols-4 gap-3">
          <div v-for="i in 4" :key="`sk-top-${i}`" class="rk-poster-box rounded-[20px] bg-[var(--bg-subtle)] animate-pulse" />
        </div>
        <div v-for="i in 4" :key="i" class="h-24 rounded-[18px] bg-[var(--bg-subtle)] animate-pulse" />
      </div>

      <div v-else-if="!visibleCharts.length" class="px-5 py-16 text-center space-y-3">
        <p class="text-[14px] text-[var(--text-secondary)] m-0">暫無榜單資料，請檢查網路後重試</p>
        <button
          type="button"
          class="px-4 h-9 rounded-full am-accent-bg text-[var(--accent-fg)] text-[13px] font-semibold border-0 inline-flex items-center gap-1.5 am-tap"
          @click="loadRankings"
        >
          <Icon :icon="iconRefresh" class="w-4 h-4" />
          <span>重新載入</span>
        </button>
      </div>

      <div v-else class="px-5 space-y-5">
        <!-- Apple Music 2-Column Editorial Featured Chart Posters -->
        <section v-if="featuredCharts.length" class="space-y-2.5" data-rankings-featured>
          <div class="flex items-center justify-between">
            <h2 class="text-[17px] font-bold tracking-tight text-[var(--text-primary)] m-0">官方精選榜</h2>
            <span class="text-[11.5px] font-semibold text-[var(--text-tertiary)]">即時熱度</span>
          </div>
          <div class="grid grid-cols-2 md:grid-cols-4 gap-3">
            <button
              v-for="chart in featuredCharts"
              :key="`feat-${chart.rankId}`"
              type="button"
              class="rk-poster-card am-tap text-left border-0 p-0"
              @click="openRank(chart)"
            >
              <div class="rk-poster-box">
                <img
                  v-if="chart.coverUrl"
                  :src="chart.coverUrl"
                  :alt="chart.name"
                  loading="lazy"
                  class="rk-poster-img"
                />
                <div
                  v-else
                  class="rk-poster-img flex items-center justify-center text-white/90"
                  style="background: linear-gradient(135deg, #27408b 0%, #111526 100%);"
                >
                  <Icon :icon="iconTrophy" class="w-10 h-10" />
                </div>
                <div class="rk-poster-scrim" />
                <span
                  v-if="chart.updateFrequency"
                  class="absolute top-2.5 left-2.5 px-2 py-0.5 rounded-full bg-black/45 text-white/92 text-[10px] font-semibold"
                >
                  {{ chart.updateFrequency }}
                </span>
                <div class="absolute left-3 right-3 bottom-3 space-y-0.5">
                  <div class="text-[15px] font-bold text-white leading-snug truncate">{{ chart.name }}</div>
                  <div v-if="chart.previewSongs[0]" class="text-[11px] text-white/78 truncate">
                    1. {{ chart.previewSongs[0].title }}
                  </div>
                </div>
              </div>
            </button>
          </div>
        </section>

        <!-- Categorized Full Chart Cards -->
        <section v-if="listCharts.length" class="space-y-2.5">
          <div v-if="featuredCharts.length" class="flex items-center justify-between">
            <h2 class="text-[17px] font-bold tracking-tight text-[var(--text-primary)] m-0">更多榜單</h2>
            <span class="text-[11.5px] font-semibold text-[var(--text-tertiary)] tabular-nums">
              {{ listCharts.length }} 個榜單
            </span>
          </div>
          <div class="grid grid-cols-1 md:grid-cols-2 gap-2.5 md:gap-3">
            <button
              v-for="chart in listCharts"
              :key="chart.rankId"
              type="button"
              class="w-full rounded-[20px] bg-[var(--rank-card-bg)] border border-[var(--rank-card-border)] p-3 flex items-center gap-3.5 text-left am-tap"
              style="box-shadow: var(--rank-card-shadow);"
              @click="openRank(chart)"
            >
              <div class="w-20 h-20 rounded-[14px] overflow-hidden bg-[var(--bg-subtle)] shrink-0 relative">
                <img
                  v-if="chart.coverUrl"
                  :src="chart.coverUrl"
                  :alt="chart.name"
                  loading="lazy"
                  class="w-full h-full object-cover"
                />
                <div v-else class="w-full h-full flex items-center justify-center am-accent-text">
                  <Icon :icon="iconTrophy" class="w-7 h-7" />
                </div>
              </div>

              <div class="min-w-0 flex-1 space-y-1">
                <div class="flex items-center justify-between gap-2">
                  <div class="text-[15.5px] font-bold text-[var(--text-primary)] truncate">{{ chart.name }}</div>
                  <span
                    v-if="chart.updateFrequency"
                    class="px-2 py-0.5 rounded-full bg-[var(--bg-subtle)] text-[10px] font-semibold text-[var(--text-secondary)] shrink-0"
                  >
                    {{ chart.updateFrequency }}
                  </span>
                </div>
                <div v-if="chart.previewSongs.length" class="space-y-0.5">
                  <div
                    v-for="(s, idx) in chart.previewSongs"
                    :key="idx"
                    class="text-[12px] text-[var(--text-secondary)] truncate"
                  >
                    <span class="font-semibold text-[var(--text-primary)] mr-1 tabular-nums">
                      {{ idx + 1 }}.
                    </span>
                    <span>{{ s.title }}</span>
                    <span class="opacity-70"> - {{ s.artist }}</span>
                  </div>
                </div>
                <div v-else-if="chart.intro" class="text-[12px] text-[var(--text-secondary)] truncate">
                  {{ chart.intro }}
                </div>
              </div>

              <Icon :icon="iconChevronRight" class="w-4.5 h-4.5 text-[var(--text-tertiary)] shrink-0" />
            </button>
          </div>
        </section>
      </div>
    </div>
  </div>
</template>

<style scoped>
.rk-poster-card {
  position: relative;
  border-radius: 20px;
  overflow: hidden;
  background: var(--bg-subtle);
  box-shadow: 0 10px 26px rgba(15, 23, 42, 0.14);
}

.rk-poster-box {
  position: relative;
  width: 100%;
  padding-top: 100%;
}

.rk-poster-img {
  position: absolute;
  top: 0;
  right: 0;
  bottom: 0;
  left: 0;
  width: 100%;
  height: 100%;
  object-fit: cover;
}

.rk-poster-scrim {
  position: absolute;
  top: 0;
  right: 0;
  bottom: 0;
  left: 0;
  background: linear-gradient(180deg, rgba(0, 0, 0, 0.04) 22%, rgba(0, 0, 0, 0.72) 100%);
  pointer-events: none;
}
</style>
