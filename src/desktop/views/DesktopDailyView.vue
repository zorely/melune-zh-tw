<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';
import { Icon } from '@iconify/vue';
import iconRefresh from '@iconify/icons-tabler/refresh';
import type { Song } from '@/types/music';
import { kugouApi } from '@/services/kugou/kugouEngine';
import {
  readDailyRecommendSnapshot,
  writeDailyRecommendSnapshot,
} from '@/services/playback/playlistSnapshotCache';
import { useAccountsStore } from '@/stores/accounts';
import { useNetworkStore } from '@/stores/network';
import { usePlayerStore } from '@/stores/player';
import { useI18n } from '@/i18n';
import DesktopPlaylistHero from '../DesktopPlaylistHero.vue';
import DesktopSongTable from '../DesktopSongTable.vue';

defineOptions({ name: 'DesktopDailyView' });

const accounts = useAccountsStore();
const network = useNetworkStore();
const player = usePlayerStore();
const { t, effectiveLocale } = useI18n();

const scrollRef = ref<HTMLElement | null>(null);
const songs = ref<Song[]>([]);
const loading = ref(true);
const loadError = ref(false);

const now = new Date();
const weekdayLabels = ['週日', '週一', '週二', '週三', '週四', '週五', '週六'];
const enWeekdays = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];
const dateBadge = computed(() =>
  effectiveLocale.value === 'en'
    ? `DAILY MIX · ${now.getMonth() + 1}/${now.getDate()} ${enWeekdays[now.getDay()] || ''}`
    : `DAILY MIX · ${now.getMonth() + 1}月${now.getDate()}日 ${weekdayLabels[now.getDay()] || ''}`,
);

const heroCovers = computed(() =>
  songs.value
    .map((s) => s.coverUrl)
    .filter((u): u is string => Boolean(u))
    .slice(0, 4),
);

async function loadDaily(forceRefresh = false) {
  const uid = accounts.activeAccount?.userid || '';
  loadError.value = false;
  if (!forceRefresh && uid && !songs.value.length) {
    const cached = await readDailyRecommendSnapshot(uid);
    if (cached?.length) {
      songs.value = cached;
      loading.value = false;
    }
  }
  if (!songs.value.length || forceRefresh) loading.value = true;
  try {
    const fresh = await kugouApi.getEverydayRecommend();
    if (fresh.length > 0) {
      songs.value = fresh;
      if (uid) void writeDailyRecommendSnapshot(uid, fresh);
    } else if (!songs.value.length) {
      loadError.value = true;
    }
  } catch {
    if (!songs.value.length) loadError.value = true;
  } finally {
    loading.value = false;
  }
}

function shufflePlay() {
  if (!songs.value.length) return;
  const idx = Math.floor(Math.random() * songs.value.length);
  void player.playQueue(songs.value, idx, 'shuffle');
}

onMounted(() => void loadDaily(false));
watch(
  () => network.lastRecoveredAt,
  (ts) => {
    if (ts && (loadError.value || !songs.value.length)) {
      void loadDaily(true);
    }
  },
);
</script>

<template>
  <div ref="scrollRef" class="h-full overflow-y-auto dt-scroll pb-28 select-none" data-desktop-daily-view>
    <div class="dt-stage-container">
      <DesktopPlaylistHero
      playlist-key="desktop-daily-recommend"
      :title="t('daily.title')"
      :subtitle="t('daily.subtitle')"
      :description="t('desktop.home.dailyFallback')"
      :cover-url="heroCovers[0] || ''"
      :fallback-covers="heroCovers"
      :badge-text="dateBadge"
      :track-count="songs.length"
      :syncing="loading"
      :show-sync="true"
      @play-all="songs.length && player.playQueue(songs, 0)"
      @shuffle-all="shufflePlay"
      @manual-sync="loadDaily(true)"
    />

    <div v-if="loading && !songs.length" class="px-8 space-y-2 dt-stage-pad">
      <div v-for="i in 8" :key="i" class="h-12 rounded-[12px] dt-skeleton-shimmer" />
    </div>

    <div v-else-if="loadError && !songs.length" class="py-16 text-center space-y-3">
      <p class="text-[13.5px] text-[var(--text-secondary)] m-0">{{ t('desktop.home.discoveryRetry') }}</p>
      <button
        type="button"
        class="h-8.5 px-4 rounded-full bg-[var(--accent)] text-[var(--accent-fg)] text-[12.5px] font-semibold border-0 inline-flex items-center gap-1.5 cursor-pointer"
        @click="loadDaily(true)"
      >
        <Icon :icon="iconRefresh" class="w-4 h-4" />
        <span>{{ t('common.retry') }}</span>
      </button>
    </div>

      <DesktopSongTable
        v-else
        :songs="songs"
        :scroll-container="scrollRef"
        :empty-text="t('desktop.table.empty')"
        @play="(_, idx) => player.playQueue(songs, idx)"
      />
    </div>
  </div>
</template>
