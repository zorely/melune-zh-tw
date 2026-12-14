<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';
import { Icon } from '@iconify/vue';
import iconRefresh from '@iconify/icons-tabler/refresh';
import iconSearch from '@iconify/icons-tabler/search';
import iconX from '@iconify/icons-tabler/x';
import type { Song } from '@/types/music';
import { kugouApi } from '@/services/kugou/kugouEngine';
import { useNetworkStore } from '@/stores/network';
import { usePlayerStore } from '@/stores/player';
import { useI18n } from '@/i18n';
import { useDesktopStore } from '../desktopState';
import DesktopPlaylistHero from '../DesktopPlaylistHero.vue';
import DesktopSongTable from '../DesktopSongTable.vue';

defineOptions({ name: 'DesktopNewSongsView' });

const network = useNetworkStore();
const player = usePlayerStore();
const desktop = useDesktopStore();
const { t } = useI18n();

const scrollRef = ref<HTMLElement | null>(null);
const filterInputRef = ref<HTMLInputElement | null>(null);

const REGIONS = [
  { id: 21608, label: '華語精選' },
  { id: 21609, label: '歐美新歌' },
  { id: 21610, label: '韓國新歌' },
  { id: 21611, label: '日本新歌' },
] as const;

const activeRegionId = ref<number>(21608);
const songs = ref<Song[]>([]);
const loading = ref(true);
const loadError = ref(false);
const searchOpen = ref(false);
const filterQuery = ref('');

const activeRegionLabel = computed(
  () => REGIONS.find((r) => r.id === activeRegionId.value)?.label || '華語精選',
);

const heroCovers = computed(() =>
  songs.value
    .map((s) => s.coverUrl)
    .filter((u): u is string => Boolean(u))
    .slice(0, 4),
);

const filteredSongs = computed(() => {
  const kw = filterQuery.value.trim().toLowerCase();
  if (!kw) return songs.value;
  return songs.value.filter(
    (s) =>
      s.title.toLowerCase().includes(kw) ||
      s.artist.toLowerCase().includes(kw) ||
      s.album.toLowerCase().includes(kw),
  );
});

async function loadNewSongs(typeId = activeRegionId.value) {
  loading.value = true;
  loadError.value = false;
  try {
    const res = await kugouApi.getNewSongs(1, 50, typeId);
    songs.value = res;
    if (!res.length) loadError.value = true;
  } catch {
    songs.value = [];
    loadError.value = true;
  } finally {
    loading.value = false;
  }
}

function switchRegion(typeId: number) {
  if (activeRegionId.value === typeId) return;
  activeRegionId.value = typeId;
  filterQuery.value = '';
  void loadNewSongs(typeId);
}

function shufflePlay() {
  const list = filteredSongs.value;
  if (!list.length) return;
  const idx = Math.floor(Math.random() * list.length);
  void player.playQueue(list, idx, 'shuffle');
}

onMounted(() => void loadNewSongs());
watch(
  () => desktop.pageFilterFocusSeq,
  (seq) => {
    if (seq > 0) {
      searchOpen.value = true;
      filterInputRef.value?.focus();
    }
  },
);
watch(
  () => network.lastRecoveredAt,
  (ts) => {
    if (ts && (loadError.value || !songs.value.length)) {
      void loadNewSongs();
    }
  },
);
</script>

<template>
  <div ref="scrollRef" class="h-full overflow-y-auto dt-scroll pb-28 select-none" data-desktop-newsongs-view>
    <div class="dt-stage-container">
      <DesktopPlaylistHero
      :playlist-key="`desktop-newsongs-${activeRegionId}`"
      :title="t('desktop.newsongs.title')"
      :subtitle="t('desktop.newsongs.subtitle', { region: activeRegionLabel })"
      :description="t('desktop.newsongs.desc')"
      :cover-url="heroCovers[0] || ''"
      :fallback-covers="heroCovers"
      badge-text="NEW RELEASES"
      :track-count="filteredSongs.length"
      :syncing="loading"
      :show-search="true"
      :show-sync="true"
      @play-all="filteredSongs.length && player.playQueue(filteredSongs, 0)"
      @shuffle-all="shufflePlay"
      @toggle-search="searchOpen = !searchOpen"
      @manual-sync="loadNewSongs(activeRegionId)"
    />

    <!-- Region Category Pills + Optional Filter Input -->
    <div class="px-8 pb-3 flex flex-wrap items-center justify-between gap-3 dt-stage-pad">
      <div class="flex flex-wrap items-center gap-2">
        <button
          v-for="reg in REGIONS"
          :key="reg.id"
          type="button"
          class="h-8 px-3.5 rounded-full text-[12.5px] font-semibold border transition-colors cursor-pointer"
          :class="
            activeRegionId === reg.id
              ? 'bg-[var(--accent)] text-[var(--accent-fg)] border-transparent shadow-xs'
              : 'bg-[var(--bg-card)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] border-[var(--hairline)]'
          "
          @click="switchRegion(reg.id)"
        >
          {{ reg.label }}
        </button>
      </div>

      <div
        v-if="searchOpen"
        class="dt-liquid-pill h-8.5 w-[240px] px-3 rounded-full flex items-center gap-2 focus-within:border-[var(--accent)]"
      >
        <Icon :icon="iconSearch" class="w-3.5 h-3.5 text-[var(--text-tertiary)] shrink-0" />
        <input
          ref="filterInputRef"
          v-model="filterQuery"
          type="text"
          :placeholder="t('desktop.newsongs.filterPlaceholder')"
          class="flex-1 min-w-0 bg-transparent border-0 outline-none text-[12px] text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)]"
        />
        <button
          v-if="filterQuery"
          type="button"
          class="bg-transparent border-0 p-0 text-[var(--text-tertiary)] cursor-pointer"
          @click="filterQuery = ''"
        >
          <Icon :icon="iconX" class="w-3.5 h-3.5" />
        </button>
      </div>
    </div>

    <div v-if="loading && !songs.length" class="px-8 space-y-2 dt-stage-pad">
      <div v-for="i in 8" :key="i" class="h-12 rounded-[12px] dt-skeleton-shimmer" />
    </div>

    <div v-else-if="loadError && !songs.length" class="py-16 text-center space-y-3">
      <p class="text-[13.5px] text-[var(--text-secondary)] m-0">{{ t('desktop.home.discoveryRetry') }}</p>
      <button
        type="button"
        class="h-8.5 px-4 rounded-full bg-[var(--accent)] text-[var(--accent-fg)] text-[12.5px] font-semibold border-0 inline-flex items-center gap-1.5 cursor-pointer"
        @click="loadNewSongs(activeRegionId)"
      >
        <Icon :icon="iconRefresh" class="w-4 h-4" />
        <span>{{ t('common.retry') }}</span>
      </button>
    </div>

      <DesktopSongTable
        v-else
        :songs="filteredSongs"
        :scroll-container="scrollRef"
        :empty-text="t('desktop.table.empty')"
        @play="(_, idx) => player.playQueue(filteredSongs, idx)"
      />
    </div>
  </div>
</template>
