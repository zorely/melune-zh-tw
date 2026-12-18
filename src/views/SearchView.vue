<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';
import { useRouter } from 'vue-router';
import { Icon } from '@iconify/vue';
import iconSearch from '@iconify/icons-tabler/search';
import iconX from '@iconify/icons-tabler/x';
import iconFlame from '@iconify/icons-tabler/flame';
import iconUser from '@iconify/icons-tabler/user';
import iconDisc from '@iconify/icons-tabler/disc';
import iconChevronRight from '@iconify/icons-tabler/chevron-right';
import iconWaveSine from '@iconify/icons-tabler/wave-sine';
import type { AlbumSummary, ArtistSummary, HotSearchTab, PlaylistSummary, Song } from '@/types/music';
import { formatCompactCount, kugouApi } from '@/services/kugou/kugouEngine';
import { getPlaylistCacheKey, getResolvedPlaylistCovers } from '@/services/playback/playlistCoverResolver';
import { echoSystem } from '@/native/echoSystem';
import { useNetworkStore } from '@/stores/network';
import { usePlayerStore } from '@/stores/player';
import { usePluginsStore } from '@/stores/plugins';
import { useI18n } from '@/i18n';
import { useCollapsingTitle } from '@/composables/useCollapsingTitle';
import AvatarButton from '@/components/AvatarButton.vue';
import SongRow from '@/components/SongRow.vue';
import PlaylistCover from '@/components/PlaylistCover.vue';
import AlbumStackView from '@/components/AlbumStackView.vue';
import AlbumShelfView, { type AlbumShelfItem } from '@/components/AlbumShelfView.vue';
import AlbumDisplayToggle from '@/components/AlbumDisplayToggle.vue';
import ItunesSearchPanel from '@/components/ItunesSearchPanel.vue';
import { formatArtistDisplayName, formatReleaseDate } from '@/services/itunes/itunesClient';
import { useSettingsStore } from '@/stores/settings';

type SearchTab = 'song' | 'artist' | 'album' | 'playlist';

const router = useRouter();
const network = useNetworkStore();
const player = usePlayerStore();
const plugins = usePluginsStore();
const { t, effectiveLocale } = useI18n();
const settings = useSettingsStore();
const { scrollContainerRef, largeTitleOpacity, compactTitleOpacity, headerGlassActive, onScroll } = useCollapsingTitle();

const HISTORY_KEY = 'search.history.v1';

const audioMatchPluginReady = computed(() => plugins.isPluginActive('melune-audio-match'));
function openAudioMatchPlugin() {
  echoSystem.haptic('light');
  plugins.openPluginPanel('melune-audio-match');
}
const query = ref('');
const submittedQuery = ref('');
const selectedSource = ref<string>('kugou');
const searchSourceOptions = computed(() => [
  { id: 'kugou', label: '酷狗' },
  ...(settings.itunesEnabled ? [{ id: 'itunes', label: t('itunes.sourceLabel') }] : []),
  ...plugins.searchProviders.map((p) => ({ id: p.id, label: p.label })),
]);
const activeTab = ref<SearchTab>('song');
const searchTabDir = ref<'am-slide-left' | 'am-slide-right'>('am-slide-left');
const searchTabOrder: SearchTab[] = ['song', 'artist', 'album', 'playlist'];
const activeTabIndex = computed(() => {
  const idx = searchTabOrder.indexOf(activeTab.value);
  return idx >= 0 ? idx : 0;
});

function switchSearchTab(next: SearchTab) {
  if (activeTab.value === next) return;
  searchTabDir.value = searchTabOrder.indexOf(next) > searchTabOrder.indexOf(activeTab.value) ? 'am-slide-left' : 'am-slide-right';
  echoSystem.haptic('selection');
  activeTab.value = next;
}
const hotTabs = ref<HotSearchTab[]>([]);
const activeHotTabIdx = ref(0);
const history = ref<string[]>([]);
const suggestions = ref<string[]>([]);

const songs = ref<Song[]>([]);
const artists = ref<ArtistSummary[]>([]);
const albums = ref<AlbumSummary[]>([]);
const playlists = ref<PlaylistSummary[]>([]);
const searching = ref(false);
let suggestTimer: ReturnType<typeof setTimeout> | null = null;

const activeHotTab = computed(() => hotTabs.value[activeHotTabIdx.value] || hotTabs.value[0] || null);

async function loadHotTabs() {
  hotTabs.value = await kugouApi.getHotSearchTabs().catch(() => []);
}

onMounted(async () => {
  history.value = await echoSystem.kvGetJson<string[]>(HISTORY_KEY, []);
  await loadHotTabs();
});

watch(
  () => network.lastRecoveredAt,
  (ts) => {
    if (ts && !hotTabs.value.length) {
      void loadHotTabs();
    }
  },
);

watch(query, (val) => {
  if (suggestTimer) clearTimeout(suggestTimer);
  const trimmed = val.trim();
  if (!trimmed) {
    suggestions.value = [];
    submittedQuery.value = '';
    return;
  }
  suggestTimer = setTimeout(async () => {
    if (selectedSource.value !== 'kugou') return;
    if (trimmed === submittedQuery.value) return;
    suggestions.value = await kugouApi.getSearchSuggest(trimmed).catch(() => []);
  }, 280);
});

watch(searchSourceOptions, (opts) => {
  if (!opts.length || !opts.some((o) => o.id === selectedSource.value)) {
    selectedSource.value = 'kugou';
  }
});

function selectSearchSource(sourceId: string) {
  if (selectedSource.value === sourceId) return;
  echoSystem.haptic('selection');
  selectedSource.value = sourceId;
  activeTab.value = 'song';
  if (submittedQuery.value) {
    void runSearch(submittedQuery.value);
  }
}

async function runSearch(keyword?: string) {
  const kw = (keyword ?? query.value).trim();
  if (!kw) return;
  echoSystem.haptic('light');
  query.value = kw;
  submittedQuery.value = kw;
  suggestions.value = [];
  searching.value = true;

  const nextHist = [kw, ...history.value.filter((h) => h !== kw)].slice(0, 12);
  history.value = nextHist;
  void echoSystem.kvSetJson(HISTORY_KEY, nextHist);

  try {
    if (selectedSource.value === 'itunes') {
      // iTunes 面板自行抓取（使用者送出搜尋才連線）。
      songs.value = [];
      artists.value = [];
      albums.value = [];
      playlists.value = [];
      return;
    }
    if (selectedSource.value !== 'kugou') {
      const extRes = await plugins.searchViaProvider(selectedSource.value, kw, 1, 35);
      songs.value = extRes.songs;
      artists.value = [];
      albums.value = [];
      playlists.value = [];
      return;
    }
    const [songRes, artistRes, albumRes, plRes] = await Promise.all([
      kugouApi.searchSongs(kw, 1, 35).catch(() => ({ songs: [], total: 0 })),
      kugouApi.searchArtists(kw, 1, 18).catch(() => []),
      kugouApi.searchAlbums(kw, 1, 20).catch(() => []),
      kugouApi.searchPlaylists(kw, 1, 20).catch(() => []),
    ]);
    songs.value = songRes.songs;
    artists.value = artistRes;
    albums.value = albumRes;
    playlists.value = plRes;
  } finally {
    searching.value = false;
  }
}

function clearSearch() {
  query.value = '';
  submittedQuery.value = '';
  suggestions.value = [];
  songs.value = [];
  artists.value = [];
  albums.value = [];
  playlists.value = [];
}

function clearHistory() {
  echoSystem.haptic('selection');
  history.value = [];
  void echoSystem.kvSetJson(HISTORY_KEY, []);
}

function openArtist(art: ArtistSummary) {
  echoSystem.haptic('light');
  void router.push({
    path: `/artist/${encodeURIComponent(art.id)}`,
    query: { name: art.name, avatar: art.avatar },
  });
}

function openSearchPlaylist(pl: PlaylistSummary) {
  void router.push({ path: `/playlist/${encodeURIComponent(pl.globalCollectionId || pl.id)}`, query: { name: pl.name, cover: pl.coverUrl, count: String(pl.trackCount), owner: '0', intro: pl.description || '', createUserId: pl.createUserId || '', createListId: pl.createListId || '' } });
}

// Shelf/stack items for the playlist tab, sharing the album display mode.
const playlistShelfItems = computed<AlbumShelfItem[]>(() =>
  playlists.value.map((pl) => ({
    id: pl.globalCollectionId || pl.id,
    name: pl.name,
    subtitle: pl.creator || t('search.songUnitShort', { count: pl.trackCount }),
    coverUrl: getResolvedPlaylistCovers(getPlaylistCacheKey(pl), pl.coverUrl)[0] || pl.coverUrl || '',
  })),
);
function openPlaylistShelfItem(item: AlbumShelfItem) {
  const pl = playlists.value.find((p) => (p.globalCollectionId || p.id) === item.id);
  if (pl) openSearchPlaylist(pl);
}

function openAlbum(al: AlbumSummary) {
  echoSystem.haptic('light');
  void router.push({
    path: `/album/${encodeURIComponent(al.id)}`,
    query: { name: al.name, cover: al.coverUrl, artist: al.artist, artistId: al.artistId || '' },
  });
}
</script>

<template>
  <div class="h-full flex flex-col relative">
    <!-- Zero-Overlap Collapsing Sticky Header -->
    <header class="sticky-bar" :class="{ 'sticky-glass': headerGlassActive }">
      <div class="flex items-center justify-between h-11 px-5">
        <span
          class="text-[17px] font-bold tracking-tight text-[var(--text-primary)] pointer-events-none"
          :style="{ opacity: compactTitleOpacity }"
        >
          {{ t('search.title') }}
        </span>
        <AvatarButton class="md:hidden" />
      </div>
    </header>

    <div ref="scrollContainerRef" class="flex-1 am-scroll pb-48 md:pb-24" @scroll.passive="onScroll">
      <div class="px-5 pt-[calc(var(--safe-top)+48px)] pb-3">
        <h1
          class="text-[34px] font-bold tracking-[-0.025em] leading-none text-[var(--text-primary)]"
          :style="{ opacity: largeTitleOpacity }"
        >
          {{ t('search.title') }}
        </h1>
      </div>

      <!-- Sticky Search Input Bar cleanly sitting under header (solid canvas prevents double backdrop-filter seam flash) -->
      <div class="px-5 pb-3 sticky top-[calc(var(--safe-top)+44px)] z-15 bg-[var(--bg-canvas)] max-w-4xl">
        <form class="search-box" @submit.prevent="runSearch()">
          <Icon :icon="iconSearch" class="w-4.5 h-4.5 text-[var(--text-secondary)] shrink-0" />
          <input
            v-model="query"
            type="search"
            enterkeyhint="search"
            :placeholder="t('search.placeholder')"
            class="flex-1 min-w-0 bg-transparent border-0 outline-none text-[15.5px] text-[var(--text-primary)] placeholder:text-[var(--text-secondary)]"
          />
          <button
            v-if="query"
            type="button"
            class="w-5 h-5 rounded-full bg-[var(--text-tertiary)] text-[var(--bg-canvas)] border-0 flex items-center justify-center shrink-0"
            @click="clearSearch"
          >
            <Icon :icon="iconX" class="w-3 h-3" />
          </button>
          <button
            v-if="audioMatchPluginReady"
            type="button"
            class="w-7 h-7 rounded-full bg-transparent text-[var(--text-secondary)] border-0 flex items-center justify-center shrink-0 am-tap"
            :aria-label="t('audioMatch.title')"
            data-audio-match-btn
            @click="openAudioMatchPlugin"
          >
            <Icon :icon="iconWaveSine" class="w-4.5 h-4.5" />
          </button>
        </form>

        <!-- Dynamic Multi-Source Search Switcher (only visible when 1+ music-source plugins are active) -->
        <div
          v-if="searchSourceOptions.length > 1"
          class="flex items-center gap-1.5 overflow-x-auto no-scrollbar pt-2.5"
          data-search-source-pills
        >
          <button
            v-for="src in searchSourceOptions"
            :key="src.id"
            type="button"
            class="h-7.5 px-3 rounded-full text-[12.5px] font-semibold border transition-colors shrink-0 am-tap"
            :class="
              selectedSource === src.id
                ? 'am-accent-bg text-[var(--accent-fg)] border-transparent shadow-xs'
                : 'bg-[var(--bg-subtle)] text-[var(--text-secondary)] border-[var(--hairline)]'
            "
            :data-search-source-pill="src.id"
            @click="selectSearchSource(src.id)"
          >
            {{ src.label }}
          </button>
        </div>
      </div>

      <!-- Live Suggestions -->
      <div v-if="suggestions.length && !submittedQuery" class="px-5 divide-y divide-[var(--hairline)]">
        <button
          v-for="s in suggestions"
          :key="s"
          type="button"
          class="w-full h-12 flex items-center gap-3 bg-transparent border-0 text-left text-[15px] text-[var(--text-primary)] am-tap"
          @click="runSearch(s)"
        >
          <Icon :icon="iconSearch" class="w-4 h-4 text-[var(--text-tertiary)] shrink-0" />
          <span class="truncate">{{ s }}</span>
        </button>
      </div>

      <!-- ==================== SEARCH RESULTS (4-TAB: SONGS / ARTISTS / ALBUMS / PLAYLISTS) ==================== -->
      <div v-else-if="submittedQuery" class="overflow-x-hidden">
        <ItunesSearchPanel
          v-if="selectedSource === 'itunes'"
          :query="submittedQuery"
          :country="settings.itunesCountry"
          :enabled="settings.itunesEnabled"
        />
        <div v-if="selectedSource === 'kugou'" class="px-5 mb-3 am-hairline-b">
          <div class="srch-tab-bar" role="tablist" data-search-result-tabs>
            <div
              class="srch-tab-indicator"
              :style="{
                width: '25%',
                left: `${activeTabIndex * 25}%`,
              }"
            />
            <button
              type="button"
              role="tab"
              :aria-selected="activeTab === 'song'"
              class="srch-tab-btn"
              :class="activeTab === 'song' ? 'text-[var(--text-primary)] font-bold' : 'text-[var(--text-secondary)] font-medium'"
              @click="switchSearchTab('song')"
            >
              {{ t('search.songsTab') }}
            </button>
            <button
              type="button"
              role="tab"
              :aria-selected="activeTab === 'artist'"
              class="srch-tab-btn"
              :class="activeTab === 'artist' ? 'text-[var(--text-primary)] font-bold' : 'text-[var(--text-secondary)] font-medium'"
              @click="switchSearchTab('artist')"
            >
              {{ t('search.artistsTab') }}
            </button>
            <button
              type="button"
              role="tab"
              :aria-selected="activeTab === 'album'"
              class="srch-tab-btn"
              :class="activeTab === 'album' ? 'text-[var(--text-primary)] font-bold' : 'text-[var(--text-secondary)] font-medium'"
              @click="switchSearchTab('album')"
            >
              {{ t('search.albumsTab') }}
            </button>
            <button
              type="button"
              role="tab"
              :aria-selected="activeTab === 'playlist'"
              class="srch-tab-btn"
              :class="activeTab === 'playlist' ? 'text-[var(--text-primary)] font-bold' : 'text-[var(--text-secondary)] font-medium'"
              @click="switchSearchTab('playlist')"
            >
              {{ t('search.playlistsTab') }}
            </button>
          </div>
        </div>

        <div v-if="searching && selectedSource !== 'itunes'" class="py-12 text-center text-[14px] text-[var(--text-secondary)]">{{ t('search.searching') }}</div>

        <div v-else-if="selectedSource !== 'itunes'" class="pt-tab-overlap">
        <Transition :name="searchTabDir">
          <!-- Tab 1: Songs -->
          <div v-if="activeTab === 'song'" key="search-song">
            <div v-if="!songs.length" class="py-12 text-center text-[14px] text-[var(--text-secondary)]">{{ t('search.noResults') }}</div>
            <SongRow
              v-for="(song, idx) in songs"
              :key="song.hash || `${song.id}-${idx}`"
              :song="song"
              @play="player.playQueue(songs, idx)"
            />
          </div>

          <!-- Tab 2: Artists -->
          <div v-else-if="activeTab === 'artist'" key="search-artist" class="px-5 space-y-2">
            <div v-if="!artists.length" class="py-12 text-center text-[14px] text-[var(--text-secondary)]">{{ t('search.noResults') }}</div>
            <button
              v-for="art in artists"
              :key="art.id"
              type="button"
              class="w-full p-2.5 rounded-[18px] bg-[var(--bg-card)] border border-[var(--hairline)] flex items-center gap-3 text-left shadow-xs am-tap"
              @click="openArtist(art)"
            >
              <div class="w-13 h-13 rounded-full overflow-hidden bg-[var(--bg-subtle)] shrink-0 flex items-center justify-center">
                <img v-if="art.avatar" :src="art.avatar" :alt="art.name" class="w-full h-full object-cover" loading="lazy" />
                <Icon v-else :icon="iconUser" class="w-6 h-6 text-[var(--text-tertiary)]" />
              </div>
              <div class="min-w-0 flex-1">
                <div class="text-[15px] font-bold text-[var(--text-primary)] truncate">{{ formatArtistDisplayName(art.name, art.englishName) }}</div>
                <div class="text-[12px] text-[var(--text-secondary)] truncate mt-0.5 tabular-nums">
                  <template v-if="art.songCount > 0">{{ t('artist.songsUnit', { count: formatCompactCount(art.songCount, effectiveLocale) }) }}</template>
                  <template v-if="art.albumCount > 0"> · {{ t('artist.albumsUnit', { count: formatCompactCount(art.albumCount, effectiveLocale) }) }}</template>
                  <template v-if="art.fansCount > 0"> · {{ t('artist.fansUnit', { count: formatCompactCount(art.fansCount, effectiveLocale) }) }}</template>
                </div>
              </div>
              <Icon :icon="iconChevronRight" class="w-4.5 h-4.5 text-[var(--text-tertiary)] shrink-0" />
            </button>
          </div>

          <!-- Tab 3: Albums -->
          <div v-else-if="activeTab === 'album'" key="search-album" class="px-5">
            <div v-if="!albums.length" class="py-12 text-center text-[var(--text-secondary)] text-[14px]">{{ t('search.noResults') }}</div>
            <template v-else>
              <div class="flex justify-end pb-3"><AlbumDisplayToggle /></div>
              <AlbumStackView
                v-if="settings.albumDisplayMode === 'stack'"
                :items="albums"
                @select="(item) => openAlbum(item as AlbumSummary)"
              />
              <AlbumShelfView
                v-else-if="settings.albumDisplayMode === 'shelf'"
                :items="albums"
                @select="(item) => openAlbum(item as AlbumSummary)"
              />
              <div v-else class="grid grid-cols-2 sm:grid-cols-3 gap-4">
              <div
                v-for="al in albums"
                :key="al.id"
                class="cursor-pointer am-tap min-w-0"
                @click="openAlbum(al)"
              >
                <div class="aspect-square rounded-[14px] overflow-hidden bg-[var(--bg-subtle)] shadow-sm flex items-center justify-center">
                  <img v-if="al.coverUrl" :src="al.coverUrl" :alt="al.name" class="w-full h-full object-cover" loading="lazy" />
                  <Icon v-else :icon="iconDisc" class="w-10 h-10 text-[var(--text-tertiary)]" />
                </div>
                <div class="text-[14px] font-semibold truncate mt-2 text-[var(--text-primary)]">{{ al.name }}</div>
                <div class="text-[12px] text-[var(--text-secondary)] truncate mt-0.5">
                  {{ formatArtistDisplayName(al.artist, al.artistEnglishName) }}<template v-if="al.releaseDate || al.publishDate"> · {{ formatReleaseDate(al.releaseDate || al.publishDate) || (al.publishDate || '').slice(0, 4) }}</template>
                </div>
              </div>
              </div>
            </template>
          </div>

          <!-- Tab 4: Playlists -->
          <div v-else key="search-playlist" class="px-5">
            <div v-if="!playlists.length" class="py-12 text-center text-[14px] text-[var(--text-secondary)]">{{ t('search.noResults') }}</div>
            <template v-else>
              <div class="flex justify-end pb-3"><AlbumDisplayToggle /></div>
              <AlbumStackView
                v-if="settings.albumDisplayMode === 'stack'"
                :items="playlistShelfItems.map((p) => ({ id: p.id, name: p.name, artist: p.subtitle || '', coverUrl: p.coverUrl }))"
                @select="openPlaylistShelfItem"
              />
              <AlbumShelfView
                v-else-if="settings.albumDisplayMode === 'shelf'"
                :items="playlistShelfItems"
                @select="openPlaylistShelfItem"
              />
            <div v-else class="grid grid-cols-2 sm:grid-cols-3 gap-4">
              <div
                v-for="pl in playlists"
                :key="pl.id"
                class="cursor-pointer am-tap min-w-0"
                @click="openSearchPlaylist(pl)"
              >
                <div class="aspect-square rounded-[14px] overflow-hidden shadow-sm">
                  <PlaylistCover
                    :playlist-key="getPlaylistCacheKey(pl)"
                    :cover-url="pl.coverUrl"
                    :alt="pl.name"
                  />
                </div>
                <div class="text-[14px] font-medium truncate mt-2 text-[var(--text-primary)]">{{ pl.name }}</div>
                <div class="text-[12px] text-[var(--text-secondary)] tabular-nums">{{ t('search.songUnitShort', { count: pl.trackCount }) }}</div>
              </div>
            </div>
            </template>
          </div>
        </Transition>
        </div>
      </div>

      <!-- ==================== EMPTY STATE: RECENT SEARCHES + MULTI-CHART HOT SEARCH BOARD ==================== -->
      <div v-else class="px-5 space-y-6 pt-2">
        <section v-if="history.length">
          <div class="flex items-center justify-between mb-2.5">
            <h2 class="text-[17px] font-bold text-[var(--text-primary)]">{{ t('search.recentTitle') }}</h2>
            <button
              type="button"
              class="text-[13px] font-medium am-accent-text bg-transparent border-0 p-0 am-tap"
              @click="clearHistory"
            >
              {{ t('search.clearHistory') }}
            </button>
          </div>
          <div class="flex flex-wrap gap-2">
            <button
              v-for="h in history"
              :key="h"
              type="button"
              class="px-3.5 py-1.5 rounded-full bg-[var(--bg-subtle)] text-[13.5px] text-[var(--text-primary)] border-0 am-tap max-w-full truncate"
              @click="runSearch(h)"
            >
              {{ h }}
            </button>
          </div>
        </section>

        <!-- Ranked Trending Hot Search Charts -->
        <section v-if="hotTabs.length" class="space-y-3">
          <div class="flex items-center justify-between gap-2">
            <h2 class="text-[18px] font-bold text-[var(--text-primary)] flex items-center gap-1.5 m-0">
              <Icon :icon="iconFlame" class="w-5 h-5 am-accent-text" />
              <span>{{ t('search.hotTitle') }}</span>
            </h2>
          </div>

          <!-- Chart Category Pills (when multiple KuGou hot tabs exist) -->
          <div v-if="hotTabs.length > 1" class="flex items-center gap-2 am-hscroll pb-0.5">
            <button
              v-for="(tab, idx) in hotTabs"
              :key="`${tab.title}-${idx}`"
              type="button"
              class="px-3.5 h-7.5 rounded-full text-[12px] font-semibold shrink-0 transition-colors am-tap"
              :class="
                activeHotTabIdx === idx
                  ? 'am-accent-bg text-[var(--accent-fg)] border border-transparent shadow-xs'
                  : 'bg-[var(--bg-card)] text-[var(--text-secondary)] border border-[var(--hairline)]'
              "
              @click="echoSystem.haptic('selection'); activeHotTabIdx = idx"
            >
              {{ tab.title }}
            </button>
          </div>

          <!-- Ranked Top 20 Chart Card -->
          <div
            v-if="activeHotTab"
            class="rounded-[22px] bg-[var(--bg-card)] border border-[var(--hairline)] overflow-hidden divide-y divide-[var(--hairline)] shadow-xs"
            data-search-hot-board
          >
            <button
              v-for="item in activeHotTab.items"
              :key="`${item.rank}-${item.keyword}`"
              type="button"
              class="w-full px-4 py-3 bg-transparent border-0 flex items-center gap-3 text-left active:bg-[var(--bg-subtle)] transition-colors"
              @click="runSearch(item.keyword)"
            >
              <span
                class="w-6 h-6 rounded-[7px] inline-flex items-center justify-center tabular-nums shrink-0"
                :class="
                  item.rank === 1
                    ? 'bg-[#ff3b30]/14 text-[#ff3b30] text-[13px] font-extrabold'
                    : item.rank === 2
                      ? 'bg-[#ff9500]/14 text-[#e08200] text-[13px] font-extrabold'
                      : item.rank === 3
                        ? 'bg-[#f59e0b]/14 text-[#d97706] text-[13px] font-extrabold'
                        : 'bg-transparent text-[var(--text-tertiary)] font-semibold text-[13px]'
                "
              >
                {{ item.rank }}
              </span>
              <div class="min-w-0 flex-1">
                <div class="flex items-center gap-1.5 min-w-0">
                  <span
                    class="text-[14.5px] truncate text-[var(--text-primary)]"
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
                <div v-if="item.reason" class="text-[11.5px] text-[var(--text-secondary)] truncate mt-0.5">
                  {{ item.reason }}
                </div>
              </div>
              <Icon :icon="iconSearch" class="w-4 h-4 text-[var(--text-tertiary)] shrink-0 opacity-65" />
            </button>
          </div>
        </section>
      </div>
    </div>
  </div>
</template>

<style scoped>
.search-box {
  height: 44px;
  border-radius: 14px;
  background: var(--bg-subtle);
  border: 0.5px solid var(--hairline);
  padding: 0 13px;
  display: flex;
  align-items: center;
  gap: 8px;
}

/* Capsule tab bar (Albums | Playlists shelf-style switch). */
.srch-tab-bar {
  position: relative;
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  height: 40px;
  contain: layout paint style;
  isolation: isolate;
  background: var(--bg-subtle, rgb(127 127 127 / 0.16));
  border-radius: 999px;
}

.srch-tab-btn {
  position: relative;
  z-index: 1;
  background: transparent;
  border: 0;
  font-size: 13.5px;
  display: flex;
  align-items: center;
  justify-content: center;
  transition: color 160ms ease;
  -webkit-tap-highlight-color: transparent;
}

.srch-tab-indicator {
  position: absolute;
  top: 0;
  bottom: 0;
  padding: 3px;
  box-sizing: border-box;
  pointer-events: none;
  transition: left 200ms cubic-bezier(0.22, 1, 0.36, 1);
}

.srch-tab-indicator::after {
  content: '';
  display: block;
  width: 100%;
  height: 100%;
  border-radius: 999px;
  background: var(--bg-elevated, #fff);
  box-shadow: 0 1px 4px rgb(0 0 0 / 0.16);
}
.srch-tab-btn:focus-visible {
  outline: 2px solid var(--accent, #888);
  outline-offset: -2px;
  border-radius: 999px;
}
</style>
