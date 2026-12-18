<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';
import { useRouter } from 'vue-router';
import { Icon } from '@iconify/vue';
import iconChevronRight from '@iconify/icons-tabler/chevron-right';
import iconHeartFilled from '@iconify/icons-tabler/heart-filled';
import iconHistory from '@iconify/icons-tabler/history';
import iconPlayerPauseFilled from '@iconify/icons-tabler/player-pause-filled';
import iconPlayerPlayFilled from '@iconify/icons-tabler/player-play-filled';
import iconRadio from '@iconify/icons-tabler/radio';
import iconRefresh from '@iconify/icons-tabler/refresh';
import iconSparkles from '@iconify/icons-tabler/sparkles';
import iconTrophy from '@iconify/icons-tabler/trophy';
import iconUser from '@iconify/icons-tabler/user';
import type { PlaylistSummary, Song } from '@/types/music';
import { kugouApi, type RankChartSummary } from '@/services/kugou/kugouEngine';
import {
  backfillMissingPlaylistCovers,
  getPlaylistCacheKey,
} from '@/services/playback/playlistCoverResolver';
import {
  readDailyRecommendSnapshot,
  readPlaylistSnapshot,
  readPlaylistSortPref,
  resolveFavoriteQuickPlaySongs,
  sortPlaylistSongs,
  writeDailyRecommendSnapshot,
} from '@/services/playback/playlistSnapshotCache';
import { useAccountsStore } from '@/stores/accounts';
import { usePlayerStore } from '@/stores/player';
import { usePlaylistsStore } from '@/stores/playlists';
import { useUiStore } from '@/stores/ui';
import { useNetworkStore } from '@/stores/network';
import { useI18n } from '@/i18n';
import PlaylistCover from '@/components/PlaylistCover.vue';
import { useDesktopStore } from '../desktopState';
import DesktopCoverCard from '../components/DesktopCoverCard.vue';
import DesktopHorizontalShelf from '../components/DesktopHorizontalShelf.vue';
import DesktopSmartImage from '../components/DesktopSmartImage.vue';

defineOptions({ name: 'DesktopHomeView' });

const router = useRouter();
const accounts = useAccountsStore();
const player = usePlayerStore();
const playlistsStore = usePlaylistsStore();
const ui = useUiStore();
const network = useNetworkStore();
const desktop = useDesktopStore();
const { t, effectiveLocale } = useI18n();

const dailySongs = ref<Song[]>([]);
const rankCharts = ref<RankChartSummary[]>([]);
const newSongs = ref<Song[]>([]);
const topPlaylists = ref<PlaylistSummary[]>([]);
const followNewSongs = ref<Song[]>([]);
const playlists = computed(() => playlistsStore.playlists);
const favoritePlaylist = computed(() => playlists.value.find((p) => p.isFavorite) || null);
const loadingDiscovery = ref(false);
const discoveryFailed = ref(false);
const refreshing = ref(false);

const EN_MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
const todayLabel = computed(() => {
  const now = new Date();
  if (effectiveLocale.value === 'en') {
    return `${EN_MONTHS[now.getMonth()]} ${now.getDate()}`;
  }
  return `${now.getMonth() + 1}月${now.getDate()}日`;
});

const greetingText = computed(() => {
  const h = new Date().getHours();
  const base =
    h >= 5 && h < 12
      ? t('home.greetingMorning')
      : h >= 12 && h < 18
        ? t('home.greetingAfternoon')
        : t('home.greetingEvening');
  const nick = accounts.activeAccount?.nickname?.trim();
  return nick ? `${base}，${nick}` : base;
});

const dailyHeroCover = computed(() => dailySongs.value[0]?.coverUrl || newSongs.value[0]?.coverUrl || '');
const isFmLivePlaying = computed(() => player.playMode === 'fm' && player.isPlaying);
const fmHeroCover = computed(() => {
  // 1. Live FM track cover updates in real time on every track change
  if (player.playMode === 'fm' && player.currentSong?.coverUrl) {
    return player.currentSong.coverUrl;
  }
  // 2. Selected style radio station cover when in radio mode
  if (player.fmMode === 'radio' && player.fmStation?.coverUrl) {
    return player.fmStation.coverUrl;
  }
  // 3. Remembered last played FM song cover
  if (player.lastFmSong?.coverUrl) {
    return player.lastFmSong.coverUrl;
  }
  // 4. Deterministic pool/mode-seeded fallback so changing FM style updates cover immediately
  const pool = [
    ...player.recentPlays.filter((s) => Boolean(s.coverUrl)),
    ...dailySongs.value.slice(1).filter((s) => Boolean(s.coverUrl)),
    ...newSongs.value.filter((s) => Boolean(s.coverUrl)),
  ];
  if (!pool.length) return '';
  const seed = `${player.fmMode}:${player.fmPoolId}:${player.fmStation?.fmid || ''}`;
  let hash = 0;
  for (let i = 0; i < seed.length; i += 1) {
    hash = (hash * 31 + seed.charCodeAt(i)) >>> 0;
  }
  return pool[hash % pool.length]?.coverUrl || '';
});
const fmHeroCaption = computed(() => {
  if (player.playMode === 'fm' && player.currentSong) {
    return `${player.currentSong.title} · ${player.currentSong.artist}`;
  }
  if (player.lastFmSong?.title) {
    return `上次漫遊：${player.lastFmSong.title} · ${player.lastFmSong.artist}`;
  }
  return '無盡私人漫遊 · 秒切佇列';
});
function handleFmHeroPlayClick() {
  if (player.playMode === 'fm' && player.currentSong) {
    void player.togglePlay();
    return;
  }
  void player.playPersonalFm();
}
const recentHeroCover = computed(() => player.recentPlays[0]?.coverUrl || newSongs.value[2]?.coverUrl || '');
const dailyPosterFailed = ref(false);
const fmPosterFailed = ref(false);
watch(dailyHeroCover, () => { dailyPosterFailed.value = false; });
watch(fmHeroCover, () => { fmPosterFailed.value = false; });

function qualityTag(song: Song): string {
  if (song.hashHigh) return 'Hi-Res';
  if (song.hashFlac) return 'FLAC';
  if (song.hash320) return 'HQ';
  return '';
}

function formatDuration(sec?: number): string {
  const s = Math.max(0, Math.floor(Number(sec || 0)));
  if (s <= 0) return '--:--';
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

function openPlaylist(pl: PlaylistSummary) {
  void router.push({
    path: `/playlist/${encodeURIComponent(pl.globalCollectionId || pl.id)}`,
    query: {
      name: pl.name,
      cover: pl.coverUrl,
      count: String(pl.trackCount),
      listId: pl.listId || '',
      favorite: pl.isFavorite ? '1' : '0',
      owner: pl.isOwner === false ? '0' : '1',
      intro: pl.description || '',
      createUserId: pl.createUserId || '',
      createListId: pl.createListId || '',
    },
  });
}

async function quickPlayPlaylist(pl: PlaylistSummary) {
  const key = getPlaylistCacheKey(pl);
  const snap = await readPlaylistSnapshot(key).catch(() => null);
  const orderSongs = async (raw: Song[]): Promise<Song[]> => {
    if (pl.isFavorite) return resolveFavoriteQuickPlaySongs(raw);
    const mode = await readPlaylistSortPref(key, false);
    return sortPlaylistSongs(raw, mode);
  };
  if (snap?.songs.length) {
    const ordered = await orderSongs(snap.songs);
    void player.playQueue(ordered, 0);
    return;
  }
  try {
    const res = await kugouApi.getPlaylistTracksPaged({
      globalCollectionId: pl.globalCollectionId || pl.id,
      listId: pl.listId,
      page: 1,
      pagesize: 100,
    });
    if (res.songs.length) {
      const ordered = await orderSongs(res.songs);
      void player.playQueue(ordered, 0);
    } else {
      openPlaylist(pl);
    }
  } catch {
    openPlaylist(pl);
  }
}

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
    // fallback to detail route
  }
  openRank(chart);
}

function onNewSongContextMenu(song: Song, e: MouseEvent) {
  desktop.openContextMenu({
    x: e.clientX,
    y: e.clientY,
    song,
    songs: [song],
    playlistContext: null,
  });
}

async function loadPublicDiscovery(force = false) {
  if (!force && rankCharts.value.length > 0 && newSongs.value.length > 0) return;
  loadingDiscovery.value = true;
  discoveryFailed.value = false;
  try {
    const [ranks, fresh, plaza] = await Promise.all([
      kugouApi.getRankList().catch(() => []),
      kugouApi.getNewSongs(1, 24).catch(() => []),
      kugouApi.getTopPlaylists(1, 12, 0).catch(() => []),
    ]);
    if (ranks.length > 0) rankCharts.value = ranks;
    if (fresh.length > 0) newSongs.value = fresh;
    if (plaza.length > 0) topPlaylists.value = plaza;
    if (!rankCharts.value.length && !newSongs.value.length) {
      discoveryFailed.value = true;
    }
  } finally {
    loadingDiscovery.value = false;
  }
}

async function loadHomeData(force = false) {
  if (force) refreshing.value = true;
  try {
    void loadPublicDiscovery(force);

    if (!accounts.isLoggedIn) {
      dailySongs.value = [];
      playlistsStore.reset();
      return;
    }
    const uid = accounts.activeAccount?.userid || '';

    if (uid && !force) {
      const cachedDaily = await readDailyRecommendSnapshot(uid);
      if (cachedDaily?.length) {
        dailySongs.value = cachedDaily;
      }
    }

    const [daily, pls, followFresh] = await Promise.all([
      kugouApi.getEverydayRecommend().catch(() => []),
      playlistsStore.fetchPlaylists(true).catch(() => playlistsStore.playlists),
      kugouApi.getFollowArtistsNewSongs(16).catch(() => []),
    ]);
    if (daily.length > 0) {
      dailySongs.value = daily;
      if (uid) void writeDailyRecommendSnapshot(uid, daily);
    }
    if (followFresh.length > 0) {
      followNewSongs.value = followFresh;
    }

    void backfillMissingPlaylistCovers(pls);

    const fav = pls.find((p) => p.isFavorite);
    if (fav && fav.listId) {
      const favKey = getPlaylistCacheKey(fav);
      const snap = await readPlaylistSnapshot(favKey);
      if (snap?.songs.length) {
        void player.syncFavoritesFromPlaylist(fav.listId, snap.songs, fav.globalCollectionId);
      } else {
        kugouApi
          .getPlaylistTracksPaged({
            globalCollectionId: fav.globalCollectionId,
            listId: fav.listId,
            page: 1,
            pagesize: 300,
          })
          .then((res) => player.syncFavoritesFromPlaylist(fav.listId!, res.songs, fav.globalCollectionId))
          .catch(() => {});
      }
    }
  } finally {
    refreshing.value = false;
  }
}

onMounted(() => void loadHomeData());
watch(() => accounts.activeAccount?.userid, () => void loadHomeData());
watch(
  () => network.lastRecoveredAt,
  (ts) => {
    if (!ts) return;
    if (!rankCharts.value.length || !newSongs.value.length || (accounts.isLoggedIn && !dailySongs.value.length)) {
      void loadHomeData();
    }
  },
);
</script>

<template>
  <div class="h-full overflow-y-auto overflow-x-hidden dt-scroll px-7 pt-6 pb-28 select-none relative" data-desktop-home-view>
    <div class="dt-ambient-top-glow" aria-hidden="true" />
    <div class="dt-stage-container relative z-10 min-w-0">
      <!-- Apple Music Editorial Greeting Header -->
      <header class="flex items-end justify-between gap-4 pb-4 border-b border-[var(--hairline)]">
        <div class="min-w-0">
          <div class="text-[11px] font-bold uppercase tracking-[0.12em] text-[var(--text-tertiary)] mb-1">
            {{ todayLabel }} · Miyin
          </div>
          <h1 class="dt-apple-title truncate">
            {{ greetingText }}
          </h1>
        </div>

        <div class="flex items-center gap-2 shrink-0 pb-0.5">
          <button
            v-if="!accounts.isLoggedIn"
            type="button"
            class="h-8 px-3.5 rounded-full border-0 bg-[var(--accent)] text-[var(--accent-fg)] hover:brightness-108 active:scale-[0.985] text-[12px] font-semibold flex items-center gap-1.5 cursor-pointer transition-all duration-120 shadow-xs"
            @click="ui.loginModalOpen = true"
          >
            <Icon :icon="iconUser" class="w-3.5 h-3.5" />
            <span>{{ t('desktop.home.loginSyncBtn') }}</span>
          </button>

          <button
            type="button"
            class="w-8 h-8 rounded-full border border-[var(--hairline)] bg-[var(--bg-card)] hover:bg-[var(--dt-hover-row)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] flex items-center justify-center cursor-pointer transition-colors duration-120"
            :title="t('desktop.home.refresh')"
            :disabled="refreshing"
            @click="loadHomeData(true)"
          >
            <Icon :icon="iconRefresh" class="w-3.5 h-3.5" :class="{ 'animate-spin': refreshing }" />
          </button>
        </div>
      </header>

      <!-- 1. Apple Music Top Picks for You — Full-Bleed Magazine Editorial Posters -->
      <section class="mt-6" data-desktop-home-editorial-picks>
        <div class="flex items-center justify-between mb-3.5">
          <h2 class="dt-apple-section-title">為你精選</h2>
          <span class="text-[11.5px] font-medium text-[var(--text-tertiary)]">每日更新 · 專屬聲場</span>
        </div>

        <div class="dt-editorial-duo-grid grid gap-5">
          <!-- Editorial Magazine Poster 1: Daily Mix -->
          <article class="group flex flex-col min-w-0 cursor-pointer" @click="router.push('/daily')">
            <div class="mb-2 min-w-0">
              <div class="text-[10.5px] font-bold uppercase tracking-[0.09em] am-accent-text">
                {{ todayLabel }} · DAILY MIX
              </div>
              <div class="text-[15.5px] font-bold text-[var(--text-primary)] truncate leading-snug mt-0.5">
                {{ t('home.dailyCurated') }}
              </div>
              <div class="text-[12px] text-[var(--text-secondary)] truncate">
                {{ dailySongs.length ? t('desktop.home.dailyReady', { count: dailySongs.length }) : t('desktop.home.dailyFallback') }}
              </div>
            </div>

            <div
              class="dt-apple-poster dt-apple-poster-daily relative h-[220px] rounded-[18px] overflow-hidden shadow-[0_12px_32px_rgba(15,23,42,0.13)] dark:shadow-[0_16px_38px_rgba(0,0,0,0.52)] ring-1 ring-inset ring-black/6 dark:ring-white/12 transition-all duration-200 group-hover:-translate-y-0.5 group-hover:shadow-[0_18px_42px_rgba(15,23,42,0.22)]"
            >
              <!-- Full-bleed cover art if available -->
              <img
                v-if="dailyHeroCover && !dailyPosterFailed"
                :src="dailyHeroCover"
                alt=""
                referrerpolicy="no-referrer"
                class="absolute inset-0 w-full h-full object-cover transition-transform duration-300 ease-out group-hover:scale-[1.03]"
                @error="dailyPosterFailed = true"
              />
              <!-- Artistic Apple Music Station Typography Overlay when no cover yet -->
              <div v-else class="absolute inset-x-0 top-0 bottom-[66px] px-5 pt-4 pb-2 flex flex-col justify-between pointer-events-none">
                <div class="flex items-center gap-1.5 text-white/85 text-[10.5px] font-bold tracking-[0.14em] uppercase">
                  <Icon :icon="iconSparkles" class="w-3.5 h-3.5" />
                  <span>Miyin CURATED</span>
                </div>
                <div class="text-white/95 text-[28px] font-black tracking-tight leading-[1.04] drop-shadow-sm">
                  Daily<br />Mix
                </div>
              </div>

              <!-- Atmospheric bottom frosted glass caption bar -->
              <div
                class="absolute inset-x-0 bottom-0 px-4 py-3.5 bg-gradient-to-t from-black/78 via-black/48 to-transparent flex items-end justify-between gap-3"
              >
                <div class="min-w-0">
                  <div class="text-[12.5px] font-semibold text-white truncate">
                    {{ dailySongs[0] ? `${dailySongs[0].title} · ${dailySongs[0].artist}` : '根據你的收藏與聽歌習慣每日定製' }}
                  </div>
                  <div class="text-[11px] text-white/75 truncate mt-0.5">
                    {{ dailySongs.length ? `精選 ${dailySongs.length} 首今日靈感單曲` : '登入後解鎖 30 首專屬每日推薦' }}
                  </div>
                </div>
                <button
                  type="button"
                  class="w-10 h-10 rounded-full border border-white/25 bg-white/20 hover:bg-white text-white hover:text-[#111318] backdrop-blur-md flex items-center justify-center cursor-pointer transition-all duration-120 shrink-0 shadow-md"
                  :title="t('desktop.hero.playAll')"
                  @click.stop="dailySongs.length ? player.playQueue(dailySongs, 0) : router.push('/daily')"
                >
                  <Icon :icon="iconPlayerPlayFilled" class="w-4.5 h-4.5 translate-x-[0.5px]" />
                </button>
              </div>
            </div>
          </article>

          <!-- Editorial Magazine Poster 2: Personal FM Radio -->
          <article class="group flex flex-col min-w-0 cursor-pointer" @click="router.push('/fm')">
            <div class="mb-2 min-w-0">
              <div class="text-[10.5px] font-bold uppercase tracking-[0.09em] text-[var(--tone-success-fg)]">
                PERSONAL STATION · LIVE
              </div>
              <div class="text-[15.5px] font-bold text-[var(--text-primary)] truncate leading-snug mt-0.5">
                {{ t('home.fmTitle') }}
              </div>
              <div class="text-[12px] text-[var(--text-secondary)] truncate">
                {{ player.fmSummaryLabel }}
              </div>
            </div>

            <div
              class="dt-apple-poster dt-apple-poster-fm relative h-[220px] rounded-[18px] overflow-hidden shadow-[0_12px_32px_rgba(15,23,42,0.13)] dark:shadow-[0_16px_38px_rgba(0,0,0,0.52)] ring-1 ring-inset ring-black/6 dark:ring-white/12 transition-all duration-200 group-hover:-translate-y-0.5 group-hover:shadow-[0_18px_42px_rgba(15,23,42,0.22)]"
            >
              <Transition name="fm-cover-fade">
                <img
                  v-if="fmHeroCover && !fmPosterFailed"
                  :key="fmHeroCover"
                  :src="fmHeroCover"
                  alt=""
                  referrerpolicy="no-referrer"
                  class="absolute inset-0 w-full h-full object-cover transition-transform duration-300 ease-out group-hover:scale-[1.03]"
                  @error="fmPosterFailed = true"
                />
              </Transition>
              <div v-if="!fmHeroCover || fmPosterFailed" class="absolute inset-x-0 top-0 bottom-[66px] px-5 pt-4 pb-2 flex flex-col justify-between pointer-events-none">
                <div class="flex items-center gap-1.5 text-white/85 text-[10.5px] font-bold tracking-[0.14em] uppercase">
                  <Icon :icon="iconRadio" class="w-3.5 h-3.5" />
                  <span>INFINITE RADIO</span>
                </div>
                <div class="text-white/95 text-[28px] font-black tracking-tight leading-[1.04] drop-shadow-sm">
                  Personal<br />Station
                </div>
              </div>

              <div
                class="absolute inset-x-0 bottom-0 px-4 py-3.5 bg-gradient-to-t from-black/78 via-black/48 to-transparent flex items-end justify-between gap-3"
              >
                <div class="min-w-0 flex items-center gap-2">
                  <button
                    type="button"
                    class="h-8 px-3.5 rounded-full border border-white/25 bg-white/18 hover:bg-white/28 text-white backdrop-blur-md text-[11.5px] font-semibold cursor-pointer transition-colors duration-120 shrink-0"
                    @click.stop="router.push('/fm')"
                  >
                    切換電台風格
                  </button>
                  <span class="text-[11px] text-white/80 truncate">{{ fmHeroCaption }}</span>
                </div>
                <button
                  type="button"
                  class="w-10 h-10 rounded-full border border-white/25 bg-white/20 hover:bg-white text-white hover:text-[#111318] backdrop-blur-md flex items-center justify-center cursor-pointer transition-all duration-120 shrink-0 shadow-md"
                  :title="isFmLivePlaying ? '暫停私人電台' : '開始漫遊電台'"
                  @click.stop="handleFmHeroPlayClick"
                >
                  <Icon
                    :icon="isFmLivePlaying ? iconPlayerPauseFilled : iconPlayerPlayFilled"
                    class="w-4.5 h-4.5"
                    :class="isFmLivePlaying ? '' : 'translate-x-[0.5px]'"
                  />
                </button>
              </div>
            </div>
          </article>
        </div>
      </section>

      <!-- 2. Apple Music 4-Card Balanced Quick Access Bento (Zero empty slot, ZERO playlist duplication!) -->
      <section class="mt-7 pt-5 border-t border-[var(--hairline)]" data-desktop-home-quick-picks>
        <div class="flex items-baseline justify-between mb-3.5">
          <h2 class="dt-apple-section-title">{{ effectiveLocale === 'en' ? 'Quick Access' : '快捷入口' }}</h2>
          <span class="text-[11.5px] text-[var(--text-tertiary)]">
            {{ effectiveLocale === 'en' ? 'Jump straight into favorites & stats' : '一鍵直達常聽與年度統計' }}
          </span>
        </div>
        <div class="dt-quick-access-grid grid gap-3.5">
          <!-- 1. Favorites -->
          <div
            class="group dt-quick-bento-card relative h-[76px] rounded-[16px] px-3.5 flex items-center gap-3.5 overflow-hidden cursor-pointer transition-all duration-200"
            data-home-quick-card="favorites"
            @click="favoritePlaylist ? openPlaylist(favoritePlaylist) : router.push('/library')"
          >
            <div class="w-12 h-12 rounded-[12px] shrink-0 overflow-hidden bg-gradient-to-br from-[#ff375f] via-[#fa2d48] to-[#be123c] flex items-center justify-center shadow-sm">
              <Icon :icon="iconHeartFilled" class="w-5.5 h-5.5 text-white drop-shadow-xs" />
            </div>
            <div class="min-w-0 flex-1">
              <div class="text-[14px] font-bold text-[var(--text-primary)] truncate">
                {{ favoritePlaylist?.name || t('library.favorites') }}
              </div>
              <div class="text-[11.5px] text-[var(--text-secondary)] truncate mt-0.5 tabular-nums">
                {{
                  favoritePlaylist
                    ? t('desktop.home.favCount', { count: favoritePlaylist.trackCount })
                    : effectiveLocale === 'en'
                      ? 'Your hearted tracks'
                      : '收藏的收藏音樂'
                }}
              </div>
            </div>
            <button
              v-if="favoritePlaylist"
              type="button"
              class="w-8 h-8 rounded-full border-0 bg-[var(--accent)] text-[var(--accent-fg)] flex items-center justify-center opacity-0 group-hover:opacity-100 scale-95 group-hover:scale-100 transition-all duration-150 cursor-pointer shrink-0 shadow-sm"
              :title="t('desktop.hero.playAll')"
              @click.stop="quickPlayPlaylist(favoritePlaylist)"
            >
              <Icon :icon="iconPlayerPlayFilled" class="w-3.5 h-3.5 translate-x-[0.5px]" />
            </button>
          </div>

          <!-- 2. Recently Played -->
          <div
            class="group dt-quick-bento-card relative h-[76px] rounded-[16px] px-3.5 flex items-center gap-3.5 overflow-hidden cursor-pointer transition-all duration-200"
            data-home-quick-card="recent"
            @click="router.push('/recent')"
          >
            <div class="w-12 h-12 rounded-[12px] shrink-0 overflow-hidden bg-[var(--bg-subtle)] shadow-sm">
              <DesktopSmartImage :src="recentHeroCover" fallback-icon="music" />
            </div>
            <div class="min-w-0 flex-1">
              <div class="text-[14px] font-bold text-[var(--text-primary)] truncate">{{ t('home.recentPlays') }}</div>
              <div class="text-[11.5px] text-[var(--text-secondary)] truncate mt-0.5 tabular-nums">
                {{ player.recentPlays.length ? t('desktop.home.recentCount', { count: player.recentPlays.length }) : t('desktop.home.recentFallback') }}
              </div>
            </div>
            <button
              type="button"
              class="w-8 h-8 rounded-full border-0 bg-[var(--accent)] text-[var(--accent-fg)] flex items-center justify-center opacity-0 group-hover:opacity-100 scale-95 group-hover:scale-100 transition-all duration-150 cursor-pointer shrink-0 shadow-sm"
              :title="t('desktop.hero.playAll')"
              @click.stop="player.recentPlays.length ? player.playQueue(player.recentPlays, 0) : router.push('/recent')"
            >
              <Icon :icon="iconPlayerPlayFilled" class="w-3.5 h-3.5 translate-x-[0.5px]" />
            </button>
          </div>

          <!-- 3. Official Charts -->
          <div
            class="group dt-quick-bento-card relative h-[76px] rounded-[16px] px-3.5 flex items-center gap-3.5 overflow-hidden cursor-pointer transition-all duration-200"
            data-home-quick-card="rankings"
            @click="router.push('/rankings')"
          >
            <div class="w-12 h-12 rounded-[12px] shrink-0 overflow-hidden bg-[var(--bg-subtle)] shadow-sm">
              <DesktopSmartImage :src="rankCharts[0]?.coverUrl" fallback-icon="trophy" />
            </div>
            <div class="min-w-0 flex-1">
              <div class="text-[14px] font-bold text-[var(--text-primary)] truncate">{{ t('desktop.home.chartsTitle') }}</div>
              <div class="text-[11.5px] text-[var(--text-secondary)] truncate mt-0.5 tabular-nums">
                {{ t('desktop.home.chartsCount', { count: rankCharts.length || 55 }) }}
              </div>
            </div>
            <button
              type="button"
              class="w-8 h-8 rounded-full border-0 bg-[var(--accent)] text-[var(--accent-fg)] flex items-center justify-center opacity-0 group-hover:opacity-100 scale-95 group-hover:scale-100 transition-all duration-150 cursor-pointer shrink-0 shadow-sm"
              :title="t('desktop.hero.playAll')"
              @click.stop="rankCharts[0] ? quickPlayRank(rankCharts[0]) : router.push('/rankings')"
            >
              <Icon :icon="iconPlayerPlayFilled" class="w-3.5 h-3.5 translate-x-[0.5px]" />
            </button>
          </div>

          <!-- 4. Replay Listening Archive -->
          <div
            class="group dt-quick-bento-card relative h-[76px] rounded-[16px] px-3.5 flex items-center gap-3.5 overflow-hidden cursor-pointer transition-all duration-200"
            data-home-quick-card="replay"
            @click="router.push('/desktop/replay')"
          >
            <div class="w-12 h-12 rounded-[12px] shrink-0 overflow-hidden bg-gradient-to-br from-[#3456be] via-[#4f72e5] to-[#6b96ff] flex items-center justify-center shadow-sm">
              <Icon :icon="iconHistory" class="w-5.5 h-5.5 text-white drop-shadow-xs" />
            </div>
            <div class="min-w-0 flex-1">
              <div class="text-[14px] font-bold text-[var(--text-primary)] truncate">
                {{ effectiveLocale === 'en' ? 'Replay Archive' : 'Replay 聽歌檔案' }}
              </div>
              <div class="text-[11.5px] text-[var(--text-secondary)] truncate mt-0.5">
                {{ effectiveLocale === 'en' ? 'Annual stats & cross-device totals' : '年度旋律與雙端累計統計' }}
              </div>
            </div>
            <Icon :icon="iconChevronRight" class="w-4 h-4 text-[var(--text-tertiary)] group-hover:text-[var(--text-primary)] group-hover:translate-x-0.5 transition-all shrink-0" />
          </div>
        </div>
      </section>

      <!-- Weak Network Retry Banner -->
      <section
        v-if="discoveryFailed && !loadingDiscovery && !rankCharts.length && !newSongs.length"
        class="mt-5 rounded-[14px] bg-[var(--bg-card)] border border-[var(--hairline)] px-4 py-3 flex items-center justify-between gap-3"
      >
        <span class="text-[13px] text-[var(--text-secondary)]">{{ t('desktop.home.discoveryRetry') }}</span>
        <button
          type="button"
          class="h-7.5 px-3.5 rounded-full border-0 bg-[var(--accent)] text-[var(--accent-fg)] text-[12px] font-semibold cursor-pointer"
          @click="loadPublicDiscovery(true)"
        >
          {{ t('common.retry') }}
        </button>
      </section>

      <!-- 3. Your Playlists Gallery (Zero-Broken-Cover Horizontal Shelf) -->
      <div v-if="playlists.length" class="mt-9" data-desktop-home-playlists>
        <DesktopHorizontalShelf
          :title="t('home.yourPlaylists')"
          :action-label="`${t('desktop.home.viewAll')} (${playlists.length})`"
          :clickable-title="true"
          @title-click="router.push('/library')"
          @action-click="router.push('/library')"
        >
          <div v-for="pl in playlists.slice(0, 14)" :key="pl.id" class="w-[172px] shrink-0">
            <DesktopCoverCard
              :title="pl.name"
              :subtitle="t('common.totalSongs', { count: pl.trackCount })"
              :playlist-key="getPlaylistCacheKey(pl)"
              :cover-url="pl.coverUrl"
              @open="openPlaylist(pl)"
              @play="quickPlayPlaylist(pl)"
            />
          </div>
        </DesktopHorizontalShelf>
      </div>

      <!-- 4. Official Rankings Rich Top-3 Preview Shelf -->
      <div v-if="rankCharts.length || loadingDiscovery" class="mt-9" data-desktop-home-rankings>
        <DesktopHorizontalShelf
          :title="t('desktop.home.officialCharts')"
          :action-label="t('desktop.home.allCharts', { count: rankCharts.length || 55 })"
          :clickable-title="true"
          @title-click="router.push('/rankings')"
          @action-click="router.push('/rankings')"
        >
          <template v-if="loadingDiscovery && !rankCharts.length">
            <div v-for="i in 4" :key="i" class="w-[292px] h-[132px] shrink-0 rounded-[14px] dt-skeleton-shimmer" />
          </template>
          <template v-else>
            <div
              v-for="chart in rankCharts.slice(0, 10)"
              :key="chart.rankId"
              class="group w-[296px] shrink-0 rounded-[14px] p-3 bg-[var(--dt-glass-card-bg)] hover:bg-[var(--dt-glass-card-hover)] border border-[var(--hairline)] flex items-center gap-3.5 cursor-pointer transition-colors duration-120"
              @click="openRank(chart)"
            >
              <div class="relative w-[96px] h-[96px] rounded-[11px] overflow-hidden shrink-0 shadow-xs">
                <DesktopSmartImage :src="chart.coverUrl" :alt="chart.name" fallback-icon="trophy" />
                <button
                  type="button"
                  class="absolute right-1.5 bottom-1.5 w-7.5 h-7.5 rounded-full border-0 bg-[var(--accent)] text-[var(--accent-fg)] flex items-center justify-center opacity-0 group-hover:opacity-100 active:scale-95 transition-all duration-120 cursor-pointer shadow"
                  :title="t('desktop.hero.playAll')"
                  @click.stop="quickPlayRank(chart)"
                >
                  <Icon :icon="iconPlayerPlayFilled" class="w-3.5 h-3.5 translate-x-[0.5px]" />
                </button>
              </div>
              <div class="min-w-0 flex-1 space-y-1.5">
                <div class="flex items-center justify-between gap-1.5">
                  <span class="text-[14px] font-bold text-[var(--text-primary)] truncate group-hover:am-accent-text transition-colors duration-120">
                    {{ chart.name }}
                  </span>
                  <span
                    v-if="chart.updateFrequency"
                    class="text-[10px] font-semibold text-[var(--text-tertiary)] shrink-0"
                  >
                    {{ chart.updateFrequency }}
                  </span>
                </div>
                <div v-if="chart.previewSongs.length" class="space-y-1">
                  <div
                    v-for="(ps, pIdx) in chart.previewSongs.slice(0, 3)"
                    :key="pIdx"
                    class="text-[11.5px] text-[var(--text-secondary)] truncate"
                  >
                    <span class="font-bold text-[var(--text-primary)] mr-1 tabular-nums">{{ pIdx + 1 }}</span>
                    <span>{{ ps.title }}</span>
                    <span v-if="ps.artist" class="text-[var(--text-tertiary)]"> - {{ ps.artist }}</span>
                  </div>
                </div>
                <div v-else class="text-[11.5px] text-[var(--text-tertiary)]">
                  {{ chart.intro || '官方即時熱播榜單' }}
                </div>
              </div>
            </div>
          </template>
        </DesktopHorizontalShelf>
      </div>

      <!-- 5. New Song Express — Crisp 2-Column PC Track Grid -->
      <section v-if="newSongs.length || loadingDiscovery" class="mt-9" data-desktop-home-new-songs>
        <div class="flex items-center justify-between mb-3.5">
          <button
            type="button"
            class="dt-apple-section-title inline-flex items-center gap-1 bg-transparent border-0 p-0 hover:am-accent-text cursor-pointer transition-colors duration-120"
            @click="router.push('/new-songs')"
          >
            <span>{{ t('desktop.home.newSongs') }}</span>
            <Icon :icon="iconChevronRight" class="w-4.5 h-4.5 text-[var(--text-tertiary)]" />
          </button>
          <div class="flex items-center gap-3 shrink-0">
            <button
              v-if="newSongs.length"
              type="button"
              class="h-7 px-3 rounded-full border border-[var(--hairline)] bg-[var(--bg-card)] hover:bg-[var(--dt-hover-row)] text-[12px] font-semibold text-[var(--text-primary)] inline-flex items-center gap-1 cursor-pointer transition-colors duration-120"
              @click="player.playQueue(newSongs, 0)"
            >
              <Icon :icon="iconPlayerPlayFilled" class="w-3 h-3 am-accent-text" />
              <span>{{ t('desktop.hero.playAll') }}</span>
            </button>
            <button
              type="button"
              class="text-[12.5px] font-semibold am-accent-text hover:underline bg-transparent border-0 p-0 cursor-pointer whitespace-nowrap"
              @click="router.push('/new-songs')"
            >
              {{ t('desktop.home.moreNewSongs') }}
            </button>
          </div>
        </div>

        <div v-if="loadingDiscovery && !newSongs.length" class="grid grid-cols-1 lg:grid-cols-2 gap-2">
          <div v-for="i in 6" :key="i" class="h-[56px] rounded-[11px] dt-skeleton-shimmer" />
        </div>

        <div v-else class="grid grid-cols-1 lg:grid-cols-2 gap-x-4 gap-y-1">
          <div
            v-for="(song, idx) in newSongs.slice(0, 10)"
            :key="song.hash || `${song.id}-${idx}`"
            class="group h-[58px] px-2.5 rounded-[11px] hover:bg-[var(--dt-hover-row)] flex items-center gap-3 cursor-pointer transition-colors duration-120"
            @click="player.playQueue(newSongs, idx)"
            @contextmenu.prevent="onNewSongContextMenu(song, $event)"
          >
            <div class="relative w-11 h-11 rounded-[9px] overflow-hidden bg-[var(--bg-subtle)] shrink-0">
              <DesktopSmartImage :src="song.coverUrl" :alt="song.title" />
              <div class="absolute inset-0 bg-black/38 opacity-0 group-hover:opacity-100 flex items-center justify-center transition-opacity duration-120">
                <Icon :icon="iconPlayerPlayFilled" class="w-4 h-4 text-white" />
              </div>
            </div>

            <div class="min-w-0 flex-1">
              <div class="flex items-center gap-1.5 min-w-0">
                <span class="text-[13.5px] font-semibold text-[var(--text-primary)] truncate">
                  {{ song.title }}
                </span>
                <span
                  v-if="qualityTag(song)"
                  class="px-1.5 py-0.5 rounded text-[9px] font-bold leading-none bg-[var(--bg-subtle)] text-[var(--text-secondary)] shrink-0"
                >
                  {{ qualityTag(song) }}
                </span>
              </div>
              <div class="text-[11.5px] text-[var(--text-secondary)] truncate mt-0.5">
                {{ song.artist }}<template v-if="song.album"> · {{ song.album }}</template>
              </div>
            </div>

            <span class="text-[11.5px] tabular-nums text-[var(--text-tertiary)] shrink-0 pr-1">
              {{ formatDuration(song.duration) }}
            </span>
          </div>
        </div>
      </section>

      <!-- 6. Recently Played Gallery -->
      <div v-if="player.recentPlays.length" class="mt-9" data-desktop-home-recent>
        <DesktopHorizontalShelf
          :title="t('home.recentPlays')"
          :action-label="t('desktop.home.viewAll')"
          :clickable-title="true"
          @title-click="router.push('/recent')"
          @action-click="router.push('/recent')"
        >
          <div v-for="(song, idx) in player.recentPlays.slice(0, 12)" :key="`${song.id}-${idx}`" class="w-[172px] shrink-0">
            <DesktopCoverCard
              :title="song.title"
              :subtitle="song.artist"
              :cover-url="song.coverUrl"
              @open="player.playSong(song)"
              @play="player.playSong(song)"
            />
          </div>
        </DesktopHorizontalShelf>
      </div>

      <!-- 7. Curated Top Playlist Plaza -->
      <div v-if="topPlaylists.length" class="mt-9" data-desktop-home-top-playlists>
        <DesktopHorizontalShelf :title="t('desktop.home.topPlaylistsTitle')">
          <div v-for="pl in topPlaylists.slice(0, 14)" :key="`plaza-${pl.id}`" class="w-[172px] shrink-0">
            <DesktopCoverCard
              :title="pl.name"
              :subtitle="pl.creator || t('common.totalSongs', { count: pl.trackCount })"
              :playlist-key="getPlaylistCacheKey(pl)"
              :cover-url="pl.coverUrl"
              @open="openPlaylist(pl)"
              @play="quickPlayPlaylist(pl)"
            />
          </div>
        </DesktopHorizontalShelf>
      </div>

      <!-- 8. Followed Artists New Releases -->
      <section v-if="accounts.isLoggedIn && followNewSongs.length" class="mt-9" data-desktop-home-follow-new>
        <div class="flex items-center justify-between mb-3.5">
          <h2 class="dt-apple-section-title">
            {{ t('desktop.home.followNewTitle') }}
          </h2>
          <button
            type="button"
            class="h-7 px-3 rounded-full border border-[var(--hairline)] bg-[var(--bg-card)] hover:bg-[var(--dt-hover-row)] text-[12px] font-semibold text-[var(--text-primary)] inline-flex items-center gap-1 cursor-pointer transition-colors duration-120"
            @click="player.playQueue(followNewSongs, 0)"
          >
            <Icon :icon="iconPlayerPlayFilled" class="w-3 h-3 am-accent-text" />
            <span>{{ t('desktop.hero.playAll') }}</span>
          </button>
        </div>
        <div class="grid grid-cols-1 lg:grid-cols-2 gap-x-4 gap-y-1">
          <div
            v-for="(song, idx) in followNewSongs.slice(0, 8)"
            :key="`fnew-${song.hash || song.id}-${idx}`"
            class="group h-[58px] px-2.5 rounded-[11px] hover:bg-[var(--dt-hover-row)] flex items-center gap-3 cursor-pointer transition-colors duration-120"
            @click="player.playQueue(followNewSongs, idx)"
            @contextmenu.prevent="onNewSongContextMenu(song, $event)"
          >
            <div class="relative w-11 h-11 rounded-[9px] overflow-hidden bg-[var(--bg-subtle)] shrink-0">
              <DesktopSmartImage :src="song.coverUrl" :alt="song.title" />
            </div>
            <div class="min-w-0 flex-1">
              <div class="text-[13.5px] font-semibold text-[var(--text-primary)] truncate">{{ song.title }}</div>
              <div class="text-[11.5px] text-[var(--text-secondary)] truncate mt-0.5">{{ song.artist }}</div>
            </div>
            <span class="text-[11.5px] tabular-nums text-[var(--text-tertiary)] shrink-0 pr-1">
              {{ formatDuration(song.duration) }}
            </span>
          </div>
        </div>
      </section>
    </div>
  </div>
</template>

<style scoped>
.dt-editorial-duo-grid {
  grid-template-columns: minmax(0, 1fr);
}

@container dtstage (min-width: 600px) {
  .dt-editorial-duo-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}

.dt-apple-poster-daily {
  background:
    radial-gradient(circle at 18% 18%, rgba(164, 198, 255, 0.56) 0%, transparent 52%),
    radial-gradient(circle at 86% 24%, rgba(250, 74, 125, 0.42) 0%, transparent 54%),
    linear-gradient(142deg, #3a61d6 0%, #24388c 48%, #151b3b 100%);
}

.dt-apple-poster-fm {
  background:
    radial-gradient(circle at 22% 16%, rgba(110, 231, 183, 0.50) 0%, transparent 50%),
    radial-gradient(circle at 84% 28%, rgba(56, 189, 248, 0.45) 0%, transparent 54%),
    linear-gradient(142deg, #0d9473 0%, #0f5d63 50%, #102a38 100%);
}

.dt-quick-access-grid {
  grid-template-columns: repeat(2, minmax(0, 1fr));
}

@container dtstage (min-width: 720px) {
  .dt-quick-access-grid {
    grid-template-columns: repeat(4, minmax(0, 1fr));
  }
}

.dt-quick-bento-card {
  background: var(--dt-glass-card-bg);
  border: 1px solid var(--dt-glass-card-border, var(--hairline));
  box-shadow: 0 2px 10px rgba(15, 23, 42, 0.04), inset 0 1px 0 rgba(255, 255, 255, 0.55);
}

.dt-quick-bento-card:hover {
  background: var(--dt-glass-card-hover);
  transform: translateY(-1.5px);
  box-shadow: 0 8px 20px rgba(15, 23, 42, 0.08), inset 0 1px 0 rgba(255, 255, 255, 0.72);
}

.dark .dt-quick-bento-card {
  box-shadow: 0 4px 14px rgba(0, 0, 0, 0.24), inset 0 1px 0 rgba(255, 255, 255, 0.08);
}

.dark .dt-quick-bento-card:hover {
  box-shadow: 0 10px 24px rgba(0, 0, 0, 0.36), inset 0 1px 0 rgba(255, 255, 255, 0.14);
}
</style>
