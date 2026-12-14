<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { Icon } from '@iconify/vue';
import iconFlame from '@iconify/icons-tabler/flame';
import iconClock from '@iconify/icons-tabler/clock';
import iconPlayerPlayFilled from '@iconify/icons-tabler/player-play-filled';
import iconTrash from '@iconify/icons-tabler/trash';
import iconX from '@iconify/icons-tabler/x';
import iconSearch from '@iconify/icons-tabler/search';
import type { AlbumSummary, ArtistSummary, HotSearchTab, PlaylistSummary, Song } from '@/types/music';
import { formatCompactCount, kugouApi } from '@/services/kugou/kugouEngine';
import { getPlaylistCacheKey } from '@/services/playback/playlistCoverResolver';
import { echoSystem } from '@/native/echoSystem';
import { useNetworkStore } from '@/stores/network';
import { usePlayerStore } from '@/stores/player';
import { usePluginsStore } from '@/stores/plugins';
import { useI18n } from '@/i18n';
import { useDesktopStore } from '../desktopState';
import DesktopSongTable from '../DesktopSongTable.vue';
import DesktopCoverCard from '../components/DesktopCoverCard.vue';
import DesktopSegmentedGlider from '../components/DesktopSegmentedGlider.vue';
import DesktopEmptyState from '../components/DesktopEmptyState.vue';

defineOptions({ name: 'DesktopSearchView' });

type SearchTab = 'song' | 'lyric' | 'artist' | 'album' | 'playlist';

const HISTORY_KEY = 'search.history.v1';

const route = useRoute();
const router = useRouter();
const network = useNetworkStore();
const player = usePlayerStore();
const plugins = usePluginsStore();
const desktop = useDesktopStore();
const { t, effectiveLocale } = useI18n();

const scrollRef = ref<HTMLElement | null>(null);
const submittedQuery = ref('');
const selectedSource = ref<string>('kugou');
const searchSourceOptions = computed(() => {
  if (!plugins.searchProviders.length) return [];
  return [
    { id: 'kugou', label: '酷狗' },
    ...plugins.searchProviders.map((p) => ({ id: p.id, label: p.label })),
  ];
});
const activeTab = ref<SearchTab>('song');
const hotTabs = ref<HotSearchTab[]>([]);
const activeHotTabIdx = ref(0);
const history = ref<string[]>([]);

const songs = ref<Song[]>([]);
const lyricSongs = ref<Song[]>([]);
const artists = ref<ArtistSummary[]>([]);
const albums = ref<AlbumSummary[]>([]);
const playlists = ref<PlaylistSummary[]>([]);
const searching = ref(false);
let searchSeq = 0;

const activeHotTab = computed(() => hotTabs.value[activeHotTabIdx.value] || hotTabs.value[0] || null);

async function loadHotTabs() {
  hotTabs.value = await kugouApi.getHotSearchTabs().catch(() => []);
}

async function loadHistory() {
  history.value = await echoSystem.kvGetJson<string[]>(HISTORY_KEY, []);
}

watch(searchSourceOptions, (opts) => {
  if (!opts.length || !opts.some((o) => o.id === selectedSource.value)) {
    selectedSource.value = 'kugou';
  }
});

function selectSearchSource(sourceId: string) {
  if (selectedSource.value === sourceId) return;
  selectedSource.value = sourceId;
  activeTab.value = 'song';
  if (submittedQuery.value) {
    void runSearch(submittedQuery.value);
  }
}

async function runSearch(keyword: string) {
  const kw = keyword.trim();
  if (!kw) {
    submittedQuery.value = '';
    songs.value = [];
    lyricSongs.value = [];
    artists.value = [];
    albums.value = [];
    playlists.value = [];
    return;
  }

  const seq = ++searchSeq;
  submittedQuery.value = kw;
  searching.value = true;

  const nextHist = [kw, ...history.value.filter((h) => h !== kw)].slice(0, 14);
  history.value = nextHist;
  void echoSystem.kvSetJson(HISTORY_KEY, nextHist);

  try {
    if (selectedSource.value !== 'kugou') {
      const extRes = await plugins.searchViaProvider(selectedSource.value, kw, 1, 40);
      if (seq !== searchSeq) return;
      songs.value = extRes.songs;
      lyricSongs.value = [];
      artists.value = [];
      albums.value = [];
      playlists.value = [];
      return;
    }
    const [songRes, lyricRes, artistRes, albumRes, plRes] = await Promise.all([
      kugouApi.searchSongs(kw, 1, 40).catch(() => ({ songs: [], total: 0 })),
      kugouApi.searchByLyrics(kw, 1, 30).catch(() => ({ songs: [], total: 0 })),
      kugouApi.searchArtists(kw, 1, 24).catch(() => []),
      kugouApi.searchAlbums(kw, 1, 24).catch(() => []),
      kugouApi.searchPlaylists(kw, 1, 24).catch(() => []),
    ]);
    if (seq !== searchSeq) return;
    songs.value = songRes.songs;
    lyricSongs.value = lyricRes.songs;
    artists.value = artistRes;
    albums.value = albumRes;
    playlists.value = plRes;
  } finally {
    if (seq === searchSeq) {
      searching.value = false;
    }
  }
}

function triggerKeyword(kw: string) {
  const clean = kw.trim();
  if (!clean) return;
  if (String(route.query.q || '').trim() === clean) {
    void runSearch(clean);
  } else {
    void router.replace({ path: '/search', query: { q: clean } });
  }
}

function clearSearch() {
  void router.replace({ path: '/search' });
}

function clearHistory() {
  history.value = [];
  void echoSystem.kvSetJson(HISTORY_KEY, []);
}

function openArtist(art: ArtistSummary) {
  void router.push({
    path: `/artist/${encodeURIComponent(art.id)}`,
    query: { name: art.name, avatar: art.avatar },
  });
}

function openAlbum(al: AlbumSummary) {
  void router.push({
    path: `/album/${encodeURIComponent(al.id)}`,
    query: { name: al.name, cover: al.coverUrl, artist: al.artist, artistId: al.artistId || '' },
  });
}

function openPlaylist(pl: PlaylistSummary) {
  void router.push({
    path: `/playlist/${encodeURIComponent(pl.globalCollectionId || pl.id)}`,
    query: {
      name: pl.name,
      cover: pl.coverUrl,
      count: String(pl.trackCount),
      owner: '0',
      intro: pl.description || '',
      createUserId: pl.createUserId || '',
      createListId: pl.createListId || '',
    },
  });
}

watch(
  () => String(route.query.q || '').trim(),
  (nextQ) => {
    if (nextQ) {
      if (nextQ !== submittedQuery.value) {
        activeTab.value = 'song';
        void runSearch(nextQ);
      }
    } else {
      submittedQuery.value = '';
      songs.value = [];
      artists.value = [];
      albums.value = [];
      playlists.value = [];
      lyricSongs.value = [];
      void loadHistory();
    }
  },
  { immediate: true },
);

onMounted(async () => {
  await Promise.all([loadHistory(), loadHotTabs()]);
});

watch(
  () => network.lastRecoveredAt,
  (ts) => {
    if (ts && !hotTabs.value.length) {
      void loadHotTabs();
    }
  },
);
</script>

<template>
  <div ref="scrollRef" class="h-full overflow-y-auto dt-scroll pb-28 select-none" data-desktop-search-view>
    <div class="dt-stage-container">
    <!-- ==================== RESULT MODE (Driven by Topbar DesktopSearchPopover & route.query.q) ==================== -->
    <template v-if="submittedQuery">
      <header class="px-7 pt-5 pb-4 border-b border-[var(--hairline)] flex flex-wrap items-center justify-between gap-4">
        <div class="min-w-0">
          <div class="text-[11.5px] font-semibold text-[var(--text-tertiary)]">{{ t('desktop.search.resultsLabel') }}</div>
          <h1 class="dt-apple-title truncate mt-0.5">
            「{{ submittedQuery }}」
          </h1>
        </div>

        <div class="flex items-center gap-2 shrink-0">
          <button
            v-if="songs.length"
            type="button"
            class="h-8.5 px-4 rounded-full border-0 bg-[var(--accent)] text-[var(--accent-fg)] hover:opacity-92 text-[12.5px] font-semibold flex items-center gap-1.5 cursor-pointer shadow-xs"
            @click="player.playQueue(songs, 0)"
          >
            <Icon :icon="iconPlayerPlayFilled" class="w-3.5 h-3.5" />
            <span>{{ t('desktop.search.playAllSongs') }}</span>
          </button>

          <button
            type="button"
            class="h-8.5 px-3.5 rounded-full border border-[var(--hairline)] bg-[var(--bg-card)] hover:bg-[var(--dt-hover-row)] text-[12.5px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] flex items-center gap-1.5 cursor-pointer transition-colors"
            @click="clearSearch"
          >
            <Icon :icon="iconX" class="w-3.5 h-3.5" />
            <span>{{ t('desktop.search.backToHot') }}</span>
          </button>
        </div>
      </header>

      <!-- Dynamic Multi-Source Search Switcher (only visible when 1+ music-source plugins are active) -->
      <div
        v-if="searchSourceOptions.length > 1"
        class="px-7 pt-3.5 pb-1 flex items-center gap-2 flex-wrap dt-stage-pad"
        data-desktop-search-source-pills
      >
        <span class="text-[11.5px] font-semibold text-[var(--text-tertiary)] mr-1">搜尋音源</span>
        <button
          v-for="src in searchSourceOptions"
          :key="src.id"
          type="button"
          class="h-7.5 px-3.5 rounded-full text-[12px] font-semibold border cursor-pointer transition-colors"
          :class="
            selectedSource === src.id
              ? 'bg-[var(--accent)] text-[var(--accent-fg)] border-transparent shadow-xs'
              : 'bg-[var(--bg-card)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] border-[var(--hairline)]'
          "
          :data-desktop-search-source-pill="src.id"
          @click="selectSearchSource(src.id)"
        >
          {{ src.label }}
        </button>
      </div>

      <!-- Segmented Result Tabs (with Lyrics Search!) -->
      <div v-if="selectedSource === 'kugou'" class="px-7 pt-4 pb-3 overflow-x-auto dt-stage-pad">
        <DesktopSegmentedGlider
          :model-value="activeTab"
          :options="[
            { id: 'song', label: `${t('search.songsTab')} (${songs.length})` },
            { id: 'lyric', label: `${t('search.lyricsTab')} (${lyricSongs.length})` },
            { id: 'artist', label: `${t('search.artistsTab')} (${artists.length})` },
            { id: 'album', label: `${t('search.albumsTab')} (${albums.length})` },
            { id: 'playlist', label: `${t('search.playlistsTab')} (${playlists.length})` },
          ]"
          @update:model-value="(val) => (activeTab = val as SearchTab)"
        />
      </div>

      <div v-if="searching" class="px-7 space-y-2 py-4 dt-stage-pad">
        <div v-for="i in 8" :key="i" class="h-[52px] rounded-[12px] dt-skeleton-shimmer" />
      </div>

      <template v-else>
        <!-- Songs: Full 5-Column Virtualized DesktopSongTable -->
        <DesktopSongTable
          v-if="activeTab === 'song'"
          :songs="songs"
          :scroll-container="scrollRef"
          :empty-text="t('search.noResults')"
          @play="(_, idx) => player.playQueue(songs, idx)"
        />

        <!-- Lyrics Search Matches -->
        <DesktopSongTable
          v-else-if="activeTab === 'lyric'"
          :songs="lyricSongs"
          :scroll-container="scrollRef"
          :empty-text="t('search.noResults')"
          @play="(_, idx) => player.playQueue(lyricSongs, idx)"
        />

        <!-- Artists: Adaptive Circular Gallery -->
        <div v-else-if="activeTab === 'artist'" class="px-7 pt-2 dt-stage-pad">
          <DesktopEmptyState v-if="!artists.length" :title="t('search.noResults')" />
          <div v-else class="dt-cover-grid">
            <DesktopCoverCard
              v-for="art in artists"
              :key="art.id"
              :title="art.name"
              :subtitle="
                art.fansCount > 0
                  ? t('artist.fansUnit', { count: formatCompactCount(art.fansCount, effectiveLocale) })
                  : art.songCount > 0
                    ? t('common.totalSongs', { count: art.songCount })
                    : t('search.artistsTab')
              "
              :cover-url="art.avatar"
              :circle="true"
              :show-play="false"
              fallback-icon="user"
              @open="openArtist(art)"
            />
          </div>
        </div>

        <!-- Albums: Adaptive Cover Grid -->
        <div v-else-if="activeTab === 'album'" class="px-7 pt-2 dt-stage-pad">
          <DesktopEmptyState v-if="!albums.length" :title="t('search.noResults')" />
          <div v-else class="dt-cover-grid">
            <DesktopCoverCard
              v-for="al in albums"
              :key="al.id"
              :title="al.name"
              :subtitle="al.publishDate ? `${al.artist} · ${al.publishDate.slice(0, 4)}` : al.artist"
              :cover-url="al.coverUrl"
              fallback-icon="disc"
              @open="openAlbum(al)"
              @play="openAlbum(al)"
            />
          </div>
        </div>

        <!-- Playlists: Adaptive Cover Grid -->
        <div v-else class="px-7 pt-2 dt-stage-pad">
          <DesktopEmptyState v-if="!playlists.length" :title="t('search.noResults')" />
          <div v-else class="dt-cover-grid">
            <DesktopCoverCard
              v-for="pl in playlists"
              :key="pl.id"
              :title="pl.name"
              :subtitle="t('common.totalSongs', { count: pl.trackCount })"
              :playlist-key="getPlaylistCacheKey(pl)"
              :cover-url="pl.coverUrl"
              @open="openPlaylist(pl)"
              @play="openPlaylist(pl)"
            />
          </div>
        </div>
      </template>
    </template>

    <!-- ==================== DISCOVERY MODE: Widescreen 2-Column Hot Board + Recent History ==================== -->
    <div v-else class="px-7 pt-5 space-y-6">
      <header class="flex items-end justify-between gap-4 pb-4 border-b border-[var(--hairline)]">
        <div>
          <div class="text-[11px] font-bold uppercase tracking-[0.14em] am-accent-text mb-1">BROWSE & DISCOVER</div>
          <h1 class="dt-apple-title">{{ t('desktop.search.discoverTitle') }}</h1>
          <p class="text-[12.5px] text-[var(--text-secondary)] mt-1.5 mb-0">
            {{ t('desktop.search.discoverHint') }}
          </p>
        </div>

        <div class="flex items-center gap-2 shrink-0">
          <button
            type="button"
            class="dt-spring-press h-8.5 px-4 rounded-lg border-0 bg-[var(--accent)] text-[var(--accent-fg)] hover:opacity-92 text-[12.5px] font-semibold flex items-center gap-1.5 cursor-pointer"
            data-desktop-search-focus-btn
            @click="desktop.requestFocusSearch()"
          >
            <Icon :icon="iconSearch" class="w-3.5 h-3.5" />
            <span>{{ t('desktop.search.focusSearch') }}</span>
          </button>
        </div>
      </header>

      <div class="grid grid-cols-1 xl:grid-cols-[minmax(0,1.75fr)_minmax(280px,1fr)] gap-6 items-start">
        <!-- Left: Hot Search Charts (2-Column Dense Liquid Glass Card) -->
        <section class="dt-liquid-card rounded-[20px] p-5">
          <div class="flex flex-wrap items-center justify-between gap-3 mb-4">
            <div class="flex items-center gap-2 text-[16px] font-bold text-[var(--text-primary)]">
              <Icon :icon="iconFlame" class="w-5 h-5 am-accent-text" />
              <span>{{ t('search.hotTitle') }}</span>
            </div>

            <div v-if="hotTabs.length > 1" class="flex flex-wrap items-center gap-1.5">
              <button
                v-for="(tab, idx) in hotTabs"
                :key="`${tab.title}-${idx}`"
                type="button"
                class="h-7 px-3 rounded-full text-[11.5px] font-semibold border transition-colors cursor-pointer"
                :class="
                  activeHotTabIdx === idx
                    ? 'bg-[var(--accent)] text-[var(--accent-fg)] border-transparent'
                    : 'bg-[var(--bg-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] border-transparent'
                "
                @click="activeHotTabIdx = idx"
              >
                {{ tab.title }}
              </button>
            </div>
          </div>

          <div
            v-if="activeHotTab"
            class="grid grid-cols-1 md:grid-cols-2 gap-x-4 gap-y-1"
            data-desktop-hot-board
          >
            <button
              v-for="item in activeHotTab.items"
              :key="`${item.rank}-${item.keyword}`"
              type="button"
              class="px-3 py-2.5 rounded-[12px] bg-transparent hover:bg-[var(--dt-hover-row)] border-0 flex items-center gap-3 text-left cursor-pointer transition-colors min-w-0"
              @click="triggerKeyword(item.keyword)"
            >
              <span
                class="w-6 h-6 rounded-[7px] inline-flex items-center justify-center tabular-nums shrink-0 text-[12px]"
                :class="
                  item.rank === 1
                    ? 'bg-[#ff3b30]/14 text-[#ff3b30] font-extrabold'
                    : item.rank === 2
                      ? 'bg-[#ff9500]/14 text-[#e08200] font-extrabold'
                      : item.rank === 3
                        ? 'bg-[#f59e0b]/14 text-[#d97706] font-extrabold'
                        : 'text-[var(--text-tertiary)] font-semibold'
                "
              >
                {{ item.rank }}
              </span>
              <div class="min-w-0 flex-1">
                <div class="flex items-center gap-1.5 min-w-0">
                  <span
                    class="text-[13.5px] truncate text-[var(--text-primary)]"
                    :class="item.rank <= 3 ? 'font-bold' : 'font-medium'"
                  >
                    {{ item.keyword }}
                  </span>
                  <span
                    v-if="item.tag"
                    class="px-1.5 py-0.5 rounded text-[9px] font-extrabold leading-none shrink-0"
                    :class="
                      item.tag === 'NEW'
                        ? 'bg-[#34c759]/16 text-[#2fb350]'
                        : 'bg-[#ff3b30]/14 text-[#ff3b30]'
                    "
                  >
                    {{ item.tag }}
                  </span>
                </div>
                <div v-if="item.reason" class="text-[11px] text-[var(--text-secondary)] truncate mt-0.5">
                  {{ item.reason }}
                </div>
              </div>
            </button>
          </div>
          <div v-else class="py-12 text-center text-[13px] text-[var(--text-tertiary)]">
            {{ t('desktop.search.loadingHot') }}
          </div>
        </section>

        <!-- Right: Recent Search History Liquid Glass Card -->
        <section class="dt-liquid-card rounded-[20px] p-5 space-y-4">
          <div class="flex items-center justify-between gap-2">
            <div class="flex items-center gap-2 text-[15px] font-bold text-[var(--text-primary)]">
              <Icon :icon="iconClock" class="w-4.5 h-4.5 text-[var(--text-tertiary)]" />
              <span>{{ t('search.recentTitle') }}</span>
            </div>
            <button
              v-if="history.length"
              type="button"
              class="text-[12px] font-medium text-[var(--text-secondary)] hover:text-[#ff3b30] bg-transparent border-0 p-0 inline-flex items-center gap-1 cursor-pointer transition-colors"
              @click="clearHistory"
            >
              <Icon :icon="iconTrash" class="w-3.5 h-3.5" />
              <span>{{ t('common.clear') }}</span>
            </button>
          </div>

          <div v-if="history.length" class="flex flex-wrap gap-2">
            <button
              v-for="h in history"
              :key="h"
              type="button"
              class="px-3 py-1.5 rounded-full bg-[var(--bg-subtle)] hover:bg-[var(--dt-selected-row)] text-[12.5px] font-medium text-[var(--text-primary)] border-0 cursor-pointer max-w-full truncate transition-colors"
              @click="triggerKeyword(h)"
            >
              {{ h }}
            </button>
          </div>
          <div v-else class="py-8 text-center text-[12.5px] text-[var(--text-tertiary)]">
            {{ t('desktop.search.emptyHistory') }}
          </div>
        </section>
      </div>
    </div>
    </div>
  </div>
</template>
