<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { Icon } from '@iconify/vue';
import iconChartBar from '@iconify/icons-tabler/chart-bar';
import iconClock from '@iconify/icons-tabler/clock';
import iconDisc from '@iconify/icons-tabler/disc';
import iconMusic from '@iconify/icons-tabler/music';
import iconPlayerPlay from '@iconify/icons-tabler/player-play';
import iconUser from '@iconify/icons-tabler/user';
import { useStatsStore } from '@/stores/stats';
import { useI18n, type I18nKey } from '@/i18n';
import { buildAnnualReport, listAnnualReportYears } from '@/utils/annualReport';

const stats = useStatsStore();
const { t } = useI18n();

/** libraryV26.* keys with a zh-TW fallback until messages.ts carries them. */
function tt(key: string, fallback: string, params?: Record<string, string | number>): string {
  const text = t(key as I18nKey, params);
  if (text !== key) return text;
  let out = fallback;
  for (const [k, v] of Object.entries(params ?? {})) {
    out = out.replace(new RegExp(`\\{${k}\\}`, 'g'), String(v));
  }
  return out;
}

const currentYear = new Date().getFullYear();
const years = computed<number[]>(() => {
  const found = listAnnualReportYears(stats.monthlyStats);
  return found.length > 0 ? found : [currentYear];
});

const selectedYear = ref<number>(years.value[0] ?? currentYear);
watch(years, (next) => {
  if (!next.includes(selectedYear.value)) selectedYear.value = next[0] ?? currentYear;
});

const report = computed(() =>
  buildAnnualReport(
    {
      year: selectedYear.value,
      monthly: stats.monthlyStats,
      songs: stats.annualSongs,
      artists: stats.annualArtists,
    },
    { topSongLimit: 10, topArtistLimit: 10, topAlbumLimit: 10 },
  ),
);

const maxMonthSeconds = computed(() =>
  Math.max(1, ...report.value.monthly.map((point) => point.seconds)),
);

const peakMonth = computed(() => {
  let best = report.value.monthly[0];
  for (const point of report.value.monthly) {
    if (point.seconds > (best?.seconds ?? 0)) best = point;
  }
  return best && best.seconds > 0 ? best : null;
});

function barHeightPct(seconds: number): number {
  if (seconds <= 0) return 0;
  return Math.max(4, Math.round((seconds / maxMonthSeconds.value) * 100));
}

function formatTotalDuration(totalSeconds: number): string {
  const totalMinutes = Math.round(totalSeconds / 60);
  if (totalMinutes < 60) {
    return tt('libraryV26.annualDurationM', '{minutes} 分鐘', { minutes: totalMinutes });
  }
  return tt('libraryV26.annualDurationHM', '{hours} 小時 {minutes} 分', {
    hours: Math.floor(totalMinutes / 60),
    minutes: totalMinutes % 60,
  });
}

const hasTopData = computed(
  () =>
    report.value.topSongs.length > 0 ||
    report.value.topArtists.length > 0 ||
    report.value.topAlbums.length > 0,
);
</script>

<template>
  <div class="rounded-2xl bg-[var(--bg-subtle)] px-3.5 py-3 space-y-3.5" data-annual-report-panel>
    <div class="flex items-center gap-2">
      <Icon :icon="iconChartBar" class="w-4 h-4 am-accent-text" />
      <span class="text-[13.5px] font-semibold text-[var(--text-primary)]">
        {{ tt('libraryV26.annualTitle', '年度聆聽報告') }}
      </span>
    </div>

    <!-- Year selector -->
    <div class="flex gap-1.5 overflow-x-auto pb-0.5" role="radiogroup" :aria-label="tt('libraryV26.annualTitle', '年度聆聽報告')">
      <button
        v-for="year in years"
        :key="year"
        type="button"
        role="radio"
        :aria-checked="selectedYear === year"
        class="h-8 px-3 rounded-xl text-[12.5px] font-semibold border-0 am-tap shrink-0 tabular-nums"
        :class="
          selectedYear === year
            ? 'am-accent-bg text-[var(--accent-fg)] shadow-xs'
            : 'bg-[var(--bg-card)] text-[var(--text-primary)]'
        "
        :data-annual-year="year"
        @click="selectedYear = year"
      >
        {{ tt('libraryV26.annualYear', '{year} 年', { year }) }}
      </button>
    </div>

    <!-- Honest data provenance -->
    <p class="text-[11px] text-[var(--text-secondary)] leading-snug">
      <template v-if="stats.statsStartedAt">
        {{ tt('libraryV26.annualDataSince', '統計自 {date} 起累積。', { date: stats.statsStartedAt }) }}
      </template>
      {{ tt('libraryV26.annualCumulativeNote', '總時長、次數與月度分佈依所選年份計算；歌曲、歌手與專輯排行是統計起始以來的累計，舊資料未依年份切分。') }}
    </p>

    <div
      v-if="!report.hasData && !hasTopData"
      class="rounded-xl bg-[var(--bg-card)] px-4 py-5 text-center text-[12.5px] text-[var(--text-secondary)]"
    >
      {{ tt('libraryV26.annualNoData', '這一年還沒有聆聽紀錄。') }}
    </div>

    <template v-else>
      <!-- Totals -->
      <div class="grid grid-cols-3 gap-2">
        <div class="rounded-xl bg-[var(--bg-card)] px-3 py-2.5">
          <div class="flex items-center gap-1 text-[10.5px] font-semibold text-[var(--text-secondary)]">
            <Icon :icon="iconClock" class="w-3.5 h-3.5" />
            <span>{{ tt('libraryV26.annualTotalDuration', '總聆聽時長') }}</span>
          </div>
          <div class="text-[15px] font-bold text-[var(--text-primary)] mt-1 tabular-nums">
            {{ formatTotalDuration(report.totalSeconds) }}
          </div>
        </div>
        <div class="rounded-xl bg-[var(--bg-card)] px-3 py-2.5">
          <div class="flex items-center gap-1 text-[10.5px] font-semibold text-[var(--text-secondary)]">
            <Icon :icon="iconPlayerPlay" class="w-3.5 h-3.5" />
            <span>{{ tt('libraryV26.annualTotalPlays', '播放次數') }}</span>
          </div>
          <div class="text-[15px] font-bold text-[var(--text-primary)] mt-1 tabular-nums">
            {{ tt('libraryV26.annualPlaysUnit', '{count} 次', { count: report.totalPlays }) }}
          </div>
        </div>
        <div class="rounded-xl bg-[var(--bg-card)] px-3 py-2.5">
          <div class="flex items-center gap-1 text-[10.5px] font-semibold text-[var(--text-secondary)]">
            <Icon :icon="iconChartBar" class="w-3.5 h-3.5" />
            <span>{{ tt('libraryV26.annualActiveMonths', '有紀錄月份') }}</span>
          </div>
          <div class="text-[15px] font-bold text-[var(--text-primary)] mt-1 tabular-nums">
            {{ tt('libraryV26.annualMonthUnit', '{count} 個月', { count: report.activeMonths }) }}
          </div>
        </div>
      </div>

      <!-- Monthly distribution (pure CSS bars) -->
      <div>
        <div class="text-[12px] font-semibold text-[var(--text-primary)] mb-2">
          {{ tt('libraryV26.annualMonthlyTrend', '月度分佈') }}
          <span v-if="peakMonth" class="font-medium text-[var(--text-secondary)] tabular-nums">
            ·
            {{
              tt('libraryV26.annualPeakMonth', '聽最多的是 {month} 月（{minutes} 分鐘）', {
                month: peakMonth.month,
                minutes: peakMonth.minutes,
              })
            }}
          </span>
        </div>
        <div v-if="report.hasData" class="flex items-end gap-1 h-[104px]" data-annual-monthly-chart>
          <div
            v-for="point in report.monthly"
            :key="point.monthKey"
            class="flex-1 min-w-0 h-full flex flex-col items-center justify-end gap-1"
            :title="
              tt('libraryV26.annualMonthTooltip', '{month} 月：{minutes} 分鐘，{plays} 次', {
                month: point.month,
                minutes: point.minutes,
                plays: point.plays,
              })
            "
          >
            <div
              class="w-full max-w-[18px] rounded-t-md transition-[height] duration-300"
              :class="point.isActive ? 'am-accent-bg' : 'bg-[var(--hairline)]'"
              :style="{ height: `${Math.max(3, barHeightPct(point.seconds) * 0.78)}%` }"
            />
            <span class="text-[9.5px] text-[var(--text-tertiary)] tabular-nums leading-none">
              {{ point.month }}
            </span>
          </div>
        </div>
        <p v-else class="text-[11.5px] text-[var(--text-secondary)] leading-snug">
          {{ tt('libraryV26.annualNoMonthly', '舊資料沒有這一年的月度紀錄，無法顯示月度分佈。') }}
        </p>
      </div>

      <!-- Top songs -->
      <div v-if="report.topSongs.length > 0">
        <div class="flex items-center gap-1.5 text-[12px] font-semibold text-[var(--text-primary)] mb-1.5">
          <Icon :icon="iconMusic" class="w-3.5 h-3.5 am-accent-text" />
          <span>{{ tt('libraryV26.annualTopSongs', '最常聽的歌曲') }}</span>
        </div>
        <ol class="space-y-1">
          <li
            v-for="(song, idx) in report.topSongs"
            :key="song.key"
            class="flex items-center gap-2.5 rounded-xl bg-[var(--bg-card)] px-3 py-2"
          >
            <span class="w-5 text-center text-[12px] font-bold am-accent-text tabular-nums shrink-0">
              {{ idx + 1 }}
            </span>
            <img
              v-if="song.coverUrl"
              :src="song.coverUrl"
              class="w-8 h-8 rounded-lg object-cover shrink-0"
              alt=""
              loading="lazy"
            />
            <span class="flex-1 min-w-0">
              <span class="block truncate text-[13px] font-semibold text-[var(--text-primary)]">
                {{ song.title }}
              </span>
              <span class="block truncate text-[11px] text-[var(--text-secondary)]">
                {{ song.artist }}<template v-if="song.album"> · {{ song.album }}</template>
              </span>
            </span>
            <span class="text-[11.5px] font-semibold text-[var(--text-secondary)] tabular-nums shrink-0">
              {{ tt('libraryV26.annualPlaysUnit', '{count} 次', { count: song.count }) }}
            </span>
          </li>
        </ol>
      </div>

      <!-- Top artists -->
      <div v-if="report.topArtists.length > 0">
        <div class="flex items-center gap-1.5 text-[12px] font-semibold text-[var(--text-primary)] mb-1.5">
          <Icon :icon="iconUser" class="w-3.5 h-3.5 am-accent-text" />
          <span>{{ tt('libraryV26.annualTopArtists', '最常聽的歌手') }}</span>
        </div>
        <ol class="space-y-1">
          <li
            v-for="(artist, idx) in report.topArtists"
            :key="artist.name"
            class="flex items-center gap-2.5 rounded-xl bg-[var(--bg-card)] px-3 py-2"
          >
            <span class="w-5 text-center text-[12px] font-bold am-accent-text tabular-nums shrink-0">
              {{ idx + 1 }}
            </span>
            <span class="flex-1 min-w-0 truncate text-[13px] font-semibold text-[var(--text-primary)]">
              {{ artist.name }}
            </span>
            <span class="text-[11.5px] font-semibold text-[var(--text-secondary)] tabular-nums shrink-0">
              {{ tt('libraryV26.annualPlaysUnit', '{count} 次', { count: artist.count }) }}
            </span>
          </li>
        </ol>
      </div>

      <!-- Top albums (only when album data exists; never fabricated) -->
      <div>
        <div class="flex items-center gap-1.5 text-[12px] font-semibold text-[var(--text-primary)] mb-1.5">
          <Icon :icon="iconDisc" class="w-3.5 h-3.5 am-accent-text" />
          <span>{{ tt('libraryV26.annualTopAlbums', '最常聽的專輯') }}</span>
        </div>
        <ol v-if="report.topAlbums.length > 0" class="space-y-1">
          <li
            v-for="(album, idx) in report.topAlbums"
            :key="`${album.album}-${album.artist ?? ''}`"
            class="flex items-center gap-2.5 rounded-xl bg-[var(--bg-card)] px-3 py-2"
          >
            <span class="w-5 text-center text-[12px] font-bold am-accent-text tabular-nums shrink-0">
              {{ idx + 1 }}
            </span>
            <img
              v-if="album.coverUrl"
              :src="album.coverUrl"
              class="w-8 h-8 rounded-lg object-cover shrink-0"
              alt=""
              loading="lazy"
            />
            <span class="flex-1 min-w-0">
              <span class="block truncate text-[13px] font-semibold text-[var(--text-primary)]">
                {{ album.album }}
              </span>
              <span v-if="album.artist" class="block truncate text-[11px] text-[var(--text-secondary)]">
                {{ album.artist }}
              </span>
            </span>
            <span class="text-[11.5px] font-semibold text-[var(--text-secondary)] tabular-nums shrink-0">
              {{ tt('libraryV26.annualPlaysUnit', '{count} 次', { count: album.count }) }}
            </span>
          </li>
        </ol>
        <p v-else class="text-[11.5px] text-[var(--text-secondary)] leading-snug">
          {{ tt('libraryV26.annualNoAlbumData', '舊資料未記錄專輯資訊，無法產生專輯排行；之後播放的歌曲會開始累積專輯紀錄。') }}
        </p>
      </div>
    </template>
  </div>
</template>
