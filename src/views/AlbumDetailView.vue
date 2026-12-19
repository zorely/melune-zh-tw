<script setup lang="ts">
import { computed, defineAsyncComponent, onMounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { Icon } from '@iconify/vue';
import iconChevronLeft from '@iconify/icons-tabler/chevron-left';
import iconPlayerPlayFilled from '@iconify/icons-tabler/player-play-filled';
import iconArrowsShuffle from '@iconify/icons-tabler/arrows-shuffle';
import iconDisc from '@iconify/icons-tabler/disc';
import iconChevronRight from '@iconify/icons-tabler/chevron-right';
import iconPlaylistAdd from '@iconify/icons-tabler/playlist-add';
import iconMovie from '@iconify/icons-tabler/movie';
import type { AlbumDetail, Song } from '@/types/music';
import { kugouApi } from '@/services/kugou/kugouEngine';
import { navigateToArtistRef } from '@/services/playback/artistNavigation';
import { usePlayerStore } from '@/stores/player';
import { useUiStore } from '@/stores/ui';
import { useI18n } from '@/i18n';
import { echoSystem } from '@/native/echoSystem';
import { isDesktopUiMode } from '@/platform/runtime';
import SongRow from '@/components/SongRow.vue';
import AlbumMetaLine from '@/components/AlbumMetaLine.vue';
import FluidCoverBackground from '@/components/FluidCoverBackground.vue';
import { resolveFluidTheme } from '@/utils/playerUi';
import MotionCover from '@/components/MotionCover.vue';
import { MOTION_COVER_PRIORITY } from '@/utils/motionCover';
import { coverUrlAtSize, pickCoverUrl } from '@/utils/coverImage';
import { normalizeCoverUrl } from '@/services/cover/artwork';
import { useSettingsStore } from '@/stores/settings';
import { isLocalSong } from '@/services/playback/localOfflineGuard';
import { formatArtistDisplayName, formatReleaseDate } from '@/services/itunes/itunesClient';
import { ensureItunesMetaLoaded, getItunesMetaOverride } from '@/services/itunes/itunesMeta';
import { useCoverTheme } from '@/composables/useCoverTheme';
import { useAnimatedArtworkFetch } from '@/composables/useAnimatedArtworkFetch';
import {
  animatedArtworkVersion,
  ensureAnimatedArtworkLoaded,
  getAnimatedArtworkRecord,
  pickMotionCoverSrc,
  resolveMotionCoverPair,
} from '@/services/animatedArtwork/animatedArtwork';
import { convertToTraditional, convertToTraditionalChars, ensureZhConvertLoaded, zhConvertVersion } from '@/utils/zhConvert';
const DesktopPlaylistHero = defineAsyncComponent(() => import('@/desktop/DesktopPlaylistHero.vue'));
const DesktopSongTable = defineAsyncComponent(() => import('@/desktop/DesktopSongTable.vue'));

const route = useRoute();
const router = useRouter();
const player = usePlayerStore();
const ui = useUiStore();
const settings = useSettingsStore();
const { t } = useI18n();
const isDesktop = computed(() => isDesktopUiMode());

const albumId = computed(() => decodeURIComponent(String(route.params.id || '')));
const fallbackName = computed(() => String(route.query.name || ''));
const fallbackCover = computed(() => String(route.query.cover || ''));
const fallbackArtist = computed(() => String(route.query.artist || ''));
const fallbackArtistId = computed(() => String(route.query.artistId || ''));

const album = ref<AlbumDetail | null>(null);
const loading = ref(true);
const introExpanded = ref(false);
const scrollTop = ref(0);
const albumMotionReady = ref(false);

// Display-layer Traditional conversion only: English titles/artists stay
// exactly as-is, Simplified characters become Taiwan Traditional.
const displayTitle = computed(() => {
  void zhConvertVersion.value;
  return convertToTraditionalChars(album.value?.name || fallbackName.value || 'Album');
});
void ensureItunesMetaLoaded();
const songs = computed(() => album.value?.songs || []);
// Album hero / motion header are large surfaces: iTunes override cover
// first, otherwise the large cover tier (local original, remote upgraded).
const displayCover = computed(() => {
  const overrideCover = songs.value
    .map((s) => getItunesMetaOverride(s)?.coverDataUrl)
    .find(Boolean);
  if (overrideCover) return overrideCover;
  const songCover = songs.value.find((s) => s.coverUrl || s.coverThumbUrl);
  const raw = album.value?.coverUrl || fallbackCover.value || '';
  if (raw) return coverUrlAtSize(normalizeCoverUrl(raw), 1080);
  return songCover ? pickCoverUrl(songCover, 420) : '';
});
const displayReleaseDate = computed(
  () =>
    formatReleaseDate(album.value?.releaseDate || album.value?.publishDate) ||
    album.value?.publishDate?.slice(0, 4) ||
    '',
);
const displayGenre = computed(() => album.value?.genre || album.value?.language || '');
const displayArtist = computed(() => {
  void zhConvertVersion.value;
  const local = convertToTraditionalChars(album.value?.artist || fallbackArtist.value || '');
  const english =
    album.value?.artistEnglishName || album.value?.songs?.[0]?.artistEnglishName;
  return formatArtistDisplayName(local, english);
});
const displayIntro = computed(() => {
  void zhConvertVersion.value;
  return album.value?.intro ? convertToTraditional(album.value.intro) : '';
});
const { themeStyle, palette: coverPalette } = useCoverTheme(displayCover);
const displayArtistId = computed(() => album.value?.artistId || fallbackArtistId.value || '');

// Motion-cover album header (v2.6.2, Apple Music behaviour): when a
// local track of this album carries an album-folder motion video, the
// header is a full-width video with a bottom gradient melting into
// the page background; the track list sits below the gradient.
// v2.6.3: aspect-fit (whole frame, never cropped) over a blurred
// extension of the static cover. No motion video -> the classic
// square cover hero below, also aspect-fit over the blurred fill.
watch(
  () => songs.value.find((s) => s.motionCover)?.motionCover || '',
  () => {
    albumMotionReady.value = false;
  },
);
const albumMotionCoverSrc = computed(() => {
  if (!settings.motionCoverEnabled || isDesktop.value) return '';
  // 專輯頁 uber header 用直式 tall（全寬 3:4 貼頂），缺版退回方形。
  return pickMotionCoverSrc(albumMotionCoverPair.value, 'tall');
});
const albumMotionIsTall = computed(
  () =>
    albumMotionCoverPair.value.fromCache &&
    Boolean(albumMotionCoverPair.value.tall) &&
    albumMotionCoverSrc.value === albumMotionCoverPair.value.tall,
);

// ---- v2.8.1 第 19 條：Apple Music 動態封面抓取 ----
// 本地專輯沒有動態影片時提供「抓動態封面」入口（已有本地影片或
// 已抓過則顯示重新抓取）。只在使用者主動點擊時連線；抓到的方形／
// 直式 mp4 存 App 快取，之後播放讀本地檔。查詢用原始標籤的
// 歌手＋專輯名（不經繁簡轉換）。
void ensureAnimatedArtworkLoaded();
const { fetchingArtwork, fetchAnimatedArtworkFor } = useAnimatedArtworkFetch();
// 抓取與查詢都優先用本地歌曲標籤，與播放時以 song.artist／
// song.album 查詢同一組名稱；專輯物件／路由參數可能是顯示名
// 或資料夾名，拿來存 mapping 會讓播放查不到（v2.8.2）。
const albumQueryArtist = computed(
  () =>
    songs.value.find((s) => isLocalSong(s) && s.artist)?.artist ||
    album.value?.artist ||
    fallbackArtist.value ||
    songs.value[0]?.artist ||
    '',
);
const albumQueryName = computed(
  () =>
    songs.value.find((s) => isLocalSong(s) && s.album)?.album ||
    album.value?.name ||
    fallbackName.value ||
    songs.value[0]?.album ||
    '',
);
const albumHasLocalSongs = computed(() => songs.value.some((s) => isLocalSong(s)));
const albumLocalMotionCover = computed(
  () => songs.value.find((s) => s.motionCover && isLocalSong(s))?.motionCover || '',
);
const albumArtworkRecord = computed(() => {
  void animatedArtworkVersion.value;
  if (!settings.animatedArtworkEnabled) return null;
  return getAnimatedArtworkRecord(albumQueryArtist.value, albumQueryName.value);
});
const albumMotionCoverPair = computed(() =>
  resolveMotionCoverPair(
    { localMotionCover: albumLocalMotionCover.value },
    albumArtworkRecord.value,
  ),
);
const showFetchArtwork = computed(
  () =>
    !isDesktop.value &&
    settings.animatedArtworkEnabled &&
    albumHasLocalSongs.value &&
    Boolean(albumQueryArtist.value && albumQueryName.value),
);
const fetchArtworkLabel = computed(() =>
  fetchingArtwork.value
    ? t('animatedArtwork.fetching')
    : albumLocalMotionCover.value || albumArtworkRecord.value
      ? t('animatedArtwork.refetch')
      : t('animatedArtwork.fetch'),
);
function onFetchArtwork() {
  echoSystem.haptic('light');
  void fetchAnimatedArtworkFor(albumQueryArtist.value, albumQueryName.value);
}
watch(albumMotionCoverSrc, () => {
  albumMotionReady.value = false;
});

// Group by disc only when the source carries disc numbers.
const discGroups = computed(() => {
  if (!songs.value.some((s) => s.discNumber)) return null;
  const groups = new Map<number, Song[]>();
  for (const song of songs.value) {
    const disc = song.discNumber || 1;
    if (!groups.has(disc)) groups.set(disc, []);
    groups.get(disc)!.push(song);
  }
  return [...groups.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([disc, list]) => ({
      disc,
      // v2.7：碟內依曲號排序（無曲號者保持原順序排後）。
      list: [...list].sort((x, y) => (x.trackNumber || 9999) - (y.trackNumber || 9999)),
    }));
});

const compactTitleOpacity = computed(() => Number(Math.max(0, Math.min(1, (scrollTop.value - 200) / 40)).toFixed(3)));
const headerGlassActive = computed(() => scrollTop.value > 180);

function onScroll(e: Event) {
  scrollTop.value = (e.target as HTMLElement)?.scrollTop ?? 0;
}

async function loadAlbum() {
  loading.value = true;
  introExpanded.value = false;
  try {
    album.value = await kugouApi.getAlbumDetail(albumId.value);
  } catch {
    album.value = null;
  } finally {
    loading.value = false;
  }
}

function expandToNowPlaying() {
  // 點播放無縫展開全屏：同一原生播放器 owner 交接（專輯 60 →
  // 全屏 100），影片不重建、不暫停、不黑屏；迷你矩形供展開轉場。
  const pill = document.querySelector('.mini-pill');
  const rect = pill?.getBoundingClientRect();
  ui.miniPlayerRect = rect
    ? { left: rect.left, top: rect.top, width: rect.width, height: rect.height }
    : null;
  ui.openNowPlaying('cover');
}

function playAll() {
  if (!songs.value.length) return;
  echoSystem.haptic('medium');
  void player.playQueue(songs.value, 0);
  expandToNowPlaying();
}

function shufflePlay() {
  if (!songs.value.length) return;
  echoSystem.haptic('medium');
  const idx = Math.floor(Math.random() * songs.value.length);
  void player.playQueue(songs.value, idx, 'shuffle');
  expandToNowPlaying();
}

function playSong(song: Song) {
  const idx = songs.value.findIndex((s) => s.id === song.id && s.hash === song.hash);
  void player.playQueue(songs.value, idx >= 0 ? idx : 0);
}

async function openArtist() {
  if (!displayArtist.value) return;
  echoSystem.haptic('light');
  await navigateToArtistRef(
    { id: displayArtistId.value, name: displayArtist.value },
    router,
    ui,
    { resolving: t('artist.resolving'), notFound: t('artist.notFound') },
  );
}

onMounted(() => {
  void ensureZhConvertLoaded();
  void loadAlbum();
});
watch(albumId, () => void loadAlbum());
</script>

<template>
  <div class="h-full flex flex-col relative bg-[var(--bg-canvas)] detail-themed" :style="themeStyle" data-album-detail>
    <!-- v2.5 flowing cover-colour background (breathing orbs over the
         dominant-colour gradient; static under reduced-motion/low battery) -->
    <FluidCoverBackground
      v-if="coverPalette && !isDesktop"
      :active="true"
      :colors="coverPalette.fluidColors"
      :theme="resolveFluidTheme(settings.fluidThemeMode, settings.isDark)"
      :animated="settings.fluidDynamicEnabled"
      data-album-fluid-bg
    />
    <header v-if="!isDesktop" class="sticky-bar relative z-[1]" :class="{ 'sticky-glass': headerGlassActive }">
      <div class="h-11 px-3 flex items-center justify-between gap-2">
        <button
          type="button"
          class="flex items-center gap-0.5 text-[15.5px] font-medium am-accent-text bg-transparent border-0 p-1 am-tap shrink-0"
          @click="router.back()"
        >
          <Icon :icon="iconChevronLeft" class="w-6 h-6" />
          <span>{{ t('common.back') }}</span>
        </button>
        <span
          class="text-[16px] font-bold truncate flex-1 text-center text-[var(--text-primary)] pointer-events-none"
          :style="{ opacity: compactTitleOpacity }"
        >
          {{ displayTitle }}
        </span>
        <div class="w-14 flex items-center justify-end shrink-0">
          <button
            v-if="songs.length"
            type="button"
            class="w-9 h-9 rounded-full bg-transparent border-0 flex items-center justify-center am-accent-text am-tap"
            :aria-label="t('song.addToPlaylist')"
            @click="ui.openAddToPlaylist(songs)"
          >
            <Icon :icon="iconPlaylistAdd" class="w-5 h-5" />
          </button>
        </div>
      </div>
    </header>

    <div class="flex-1 am-scroll pb-48 relative z-[1]" @scroll.passive="onScroll">
      <!-- Apple Music Desktop Left-Cover Hero -->
      <DesktopPlaylistHero
        v-if="isDesktop"
        :playlist-key="`album_${albumId}`"
        :title="displayTitle"
        :subtitle="displayArtist"
        :description="displayIntro"
        :cover-url="displayCover"
        :badge-text="t('album.badge')"
        :track-count="songs.length"
        @play-all="playAll"
        @shuffle-all="shufflePlay"
      >
        <template #meta>
          <AlbumMetaLine :genre="displayGenre" :year="displayReleaseDate" :songs="songs" />
        </template>
      </DesktopPlaylistHero>

      <!-- Full-width 3:4 top motion-cover header (Apple Music
           treatment; only when a local motion video exists) -->
      <div
        v-if="!isDesktop"
        class="relative w-full overflow-hidden album-motion-header"
        :class="{ 'is-motion-ready': albumMotionReady, 'is-tall': albumMotionIsTall }"
        data-album-motion-header
      >
        <img
          v-if="displayCover"
          :src="displayCover"
          alt=""
          aria-hidden="true"
          class="album-art-blur-fill"
          data-album-art-blur-fill
        />
        <img
          v-if="displayCover"
          :src="displayCover"
          :alt="displayTitle"
          class="absolute inset-0 w-full h-full object-contain album-motion-poster"
          referrerpolicy="no-referrer"
        />
        <div
          v-else
          class="absolute inset-0 album-motion-poster-placeholder"
          data-album-poster-placeholder
          aria-hidden="true"
        />
        <MotionCover
          v-if="albumMotionCoverSrc"
          :src="albumMotionCoverSrc"
          :active="!ui.nowPlayingOpen"
          :claim="!ui.nowPlayingOpen"
          label="album"
          :priority="MOTION_COVER_PRIORITY.albumHeader"
          :tall-frame="albumMotionIsTall"
          data-album-motion-cover
          @ready="albumMotionReady = true"
          @error="albumMotionReady = false"
        />
        <div class="album-motion-legibility" aria-hidden="true" />
        <!-- Bottom gradient melts the header into the page background
             (Apple Music album header treatment): it fades the poster
             and blurred letterbox extension; the aspect-fit video
             keeps its whole frame above it. -->
        <div
          class="absolute inset-x-0 bottom-0 pointer-events-none album-motion-gradient"
          aria-hidden="true"
        />
      </div>

      <!-- Apple Music Album Hero: Centered on Phone, Horizontal Split on Tablet (>= 768px) -->
      <section
        v-if="!isDesktop"
        class="px-5 md:px-7 pb-5 max-w-[1380px] mx-auto w-full space-y-3 album-hero-over-motion"
        data-album-hero
      >
        <div class="flex flex-col md:flex-row items-center md:items-end text-center md:text-left gap-3.5 md:gap-7">
          <div
            v-if="false"
            class="detail-cover-enter relative album-square-cover overflow-hidden bg-[var(--bg-subtle)] flex items-center justify-center shrink-0"
          >
            <img
              v-if="displayCover"
              :src="displayCover"
              alt=""
              aria-hidden="true"
              class="album-art-blur-fill"
              data-album-hero-blur-fill
            />
            <img v-if="displayCover" :src="displayCover" :alt="displayTitle" class="relative w-full h-full object-contain" />
            <Icon v-else :icon="iconDisc" class="w-14 h-14 text-[var(--text-tertiary)]" />
          </div>

          <div class="space-y-2 min-w-0 flex-1 w-full">
            <div class="space-y-1 max-w-full px-2 md:px-0">
              <span class="inline-block px-2 py-0.5 rounded-md bg-[var(--bg-subtle)] text-[10px] font-extrabold am-accent-text tracking-wider">
                {{ t('album.badge') }}
              </span>
              <h1 class="album-hero-title text-[32px] md:text-[32px] font-bold tracking-tight leading-snug m-0">
                {{ displayTitle }}
              </h1>
              <button
                v-if="displayArtist"
                type="button"
                class="album-hero-artist inline-flex items-center gap-0.5 bg-transparent border-0 p-0 text-[20px] md:text-[15px] font-semibold am-tap"
                @click="openArtist"
              >
                <span>{{ displayArtist }}</span>
                <Icon :icon="iconChevronRight" class="w-4 h-4 opacity-70" />
              </button>
              <div class="album-hero-meta text-[11px] flex items-center justify-center md:justify-start gap-1.5 flex-wrap">
                <AlbumMetaLine :genre="displayGenre" :year="displayReleaseDate" :songs="songs" />
                <template v-if="songs.length"><span class="opacity-55">·</span><span class="tabular-nums">{{ t('common.songsCount', { count: songs.length }) }}</span></template>
              </div>
            </div>

            <!-- 播放／隨機等寬藥丸＋加入圓鈕（定版：高 44、圓角 30、
                 文字 18、間隔 16、上下 margin 16） -->
            <div class="album-pill-row">
              <button
                type="button"
                class="album-pill-btn am-tap"
                :disabled="!songs.length"
                @click="shufflePlay"
              >
                <Icon :icon="iconArrowsShuffle" class="w-5 h-5" />
                <span>{{ t('common.shuffle') }}</span>
              </button>
              <button
                type="button"
                class="album-pill-btn am-tap"
                :disabled="!songs.length"
                @click="playAll"
              >
                <Icon :icon="iconPlayerPlayFilled" class="w-5 h-5" />
                <span>{{ t('common.play') }}</span>
              </button>
              <button
                type="button"
                class="album-add-btn am-tap"
                :disabled="!songs.length"
                :aria-label="t('song.addToPlaylist')"
                @click="ui.openAddToPlaylist(songs)"
              >
                <Icon :icon="iconPlaylistAdd" class="w-5 h-5" />
              </button>
            </div>

            <!-- v2.8.1 第 19 條：抓 Apple Music 動態封面（使用者主動觸發才連網） -->
            <div v-if="showFetchArtwork" class="w-full max-w-sm md:max-w-[320px] mx-auto md:mx-0 pt-1 space-y-1.5">
              <button
                type="button"
                class="w-full h-10 rounded-full bg-[var(--bg-subtle)] am-accent-text text-[13.5px] font-semibold border-0 inline-flex items-center justify-center gap-1.5 shadow-xs am-tap disabled:opacity-50"
                :disabled="fetchingArtwork"
                data-album-fetch-animated-artwork
                @click="onFetchArtwork"
              >
                <Icon :icon="iconMovie" class="w-4 h-4" />
                <span>{{ fetchArtworkLabel }}</span>
              </button>
              <p
                v-if="albumMotionCoverPair.fromCache"
                class="text-[11px] text-[var(--text-tertiary)] text-center md:text-left m-0"
                data-album-animated-artwork-source
              >
                {{ t('animatedArtwork.source') }}
              </p>
            </div>
          </div>
        </div>

        <!-- Expandable Album Intro -->
        <div
          v-if="displayIntro"
          class="w-full text-left rounded-[18px] bg-[var(--bg-card)] px-4 py-3 shadow-xs space-y-1 cursor-pointer"
          @click="introExpanded = !introExpanded"
        >
          <div class="text-[12px] font-bold text-[var(--text-primary)]">{{ t('album.introTitle') }}</div>
          <p
            class="text-[12.5px] leading-relaxed text-[var(--text-secondary)] m-0"
            :class="{ 'line-clamp-2': !introExpanded }"
          >
            {{ displayIntro }}
          </p>
          <div class="text-right text-[11.5px] font-semibold am-accent-text">
            {{ introExpanded ? t('album.collapseIntro') : t('album.expandIntro') }}
          </div>
        </div>
      </section>

      <!-- Tracklist -->
      <section>
        <div v-if="loading" class="py-12 text-center text-[13.5px] text-[var(--text-secondary)]">
          {{ t('common.loading') }}
        </div>
        <div v-else-if="!songs.length" class="py-12 text-center text-[13.5px] text-[var(--text-secondary)]">
          {{ t('album.empty') }}
        </div>
        <DesktopSongTable
          v-else-if="isDesktop"
          :songs="songs"
          :empty-text="t('album.empty')"
          @play="(song) => playSong(song)"
        />
        <div v-else-if="discGroups">
          <template v-for="group in discGroups" :key="group.disc">
            <h2 class="px-5 pt-4 pb-1 text-[15px] font-bold text-[var(--text-primary)] m-0">
              {{ t('album.discNumber', { count: group.disc }) }}
            </h2>
            <SongRow
              v-for="(song, idx) in group.list"
              :key="`${song.hash || song.id}-${group.disc}-${idx}`"
              :song="song"
              :index="song.trackNumber ? song.trackNumber - 1 : idx"
              :show-cover="false"
              show-index
              show-duration
              @play="playSong(song)"
            />
          </template>
        </div>
        <div v-else>
          <SongRow
            v-for="(song, idx) in songs"
            :key="`${song.hash || song.id}-${idx}`"
            :song="song"
            :index="song.trackNumber ? song.trackNumber - 1 : idx"
            :show-cover="false"
            show-index
            show-duration
            @play="playSong(song)"
          />
        </div>
      </section>
    </div>
  </div>
</template>

<style scoped>
/* Full-width motion header (v2.8.1): poster crossfades once the video
   first frame is up, bottom gradient melts into the page background. */
.album-motion-header {
  transition: opacity 0.45s ease;
}
.album-motion-poster {
  transition: opacity 0.45s ease;
}
.album-motion-header.is-motion-ready .album-motion-poster {
  /* 首幀就緒後靜幀完全退場，影片全幅鋪滿不蒙霧 */
  opacity: 0;
}
.album-motion-poster-placeholder {
  background: linear-gradient(180deg, #3b2d5c 0%, #241a3d 45%, var(--bg-canvas) 100%);
  transition: opacity 0.45s ease;
}
.album-motion-header.is-motion-ready .album-motion-poster-placeholder {
  opacity: 0;
}
.album-motion-header {
  height: min(68vw, 460px);
}
.album-motion-header.is-tall {
  /* 全寬 3:4 貼頂 */
  height: min(calc(100vw * 4 / 3), 78dvh);
}
.album-motion-gradient {
  /* 底部 150px 色漸層融進頁面底色 */
  height: 150px;
  background: linear-gradient(
    to bottom,
    transparent 0%,
    color-mix(in srgb, var(--bg-canvas) 62%, transparent) 55%,
    var(--bg-canvas) 100%
  );
}
.album-motion-legibility {
  /* 頂部 120px legibility：黑 25% → 透明 */
  position: absolute;
  inset: 0 0 auto 0;
  height: 120px;
  pointer-events: none;
  background: linear-gradient(to bottom, rgba(0, 0, 0, 0.25), transparent);
}
/* 標題區疊在 header 底部漸層上，置中白字 */
.album-hero-over-motion {
  position: relative;
  margin-top: -150px;
  padding-top: 0;
  color: #ffffff;
}
.album-hero-over-motion .album-hero-title,
.album-hero-over-motion .album-hero-artist,
.album-hero-over-motion .album-hero-meta {
  color: #ffffff;
  text-shadow: 0 1px 10px rgba(0, 0, 0, 0.45);
}
.album-hero-title {
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
  color: var(--text-primary);
}
.album-hero-artist {
  color: var(--accent);
}
.album-hero-meta {
  color: var(--text-secondary);
}
/* 無動態素材：1:1 方圖左右留 72、圓角 8、陰影 10 */
.album-square-cover {
  width: min(calc(100vw - 144px), 360px);
  height: min(calc(100vw - 144px), 360px);
  border-radius: 8px;
  box-shadow: 0 10px 28px rgba(0, 0, 0, 0.32);
}
@media (min-width: 768px) {
  .album-square-cover {
    width: 196px;
    height: 196px;
  }
}
.album-pill-row {
  display: flex;
  align-items: center;
  gap: 16px;
  margin: 16px auto;
  width: 100%;
  max-width: 480px;
}
.album-pill-btn {
  flex: 1;
  height: 44px;
  border-radius: 30px;
  border: 0;
  background: rgba(0, 0, 0, 0.9);
  color: #ffffff;
  font-size: 18px;
  font-weight: 600;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
}
.album-add-btn {
  width: 44px;
  height: 44px;
  flex-shrink: 0;
  border-radius: 50%;
  border: 0;
  background: rgba(0, 0, 0, 0.9);
  color: #ffffff;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}
/* Blurred cover extension behind the aspect-fit artwork (v2.6.3). */
.album-art-blur-fill {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  object-fit: cover;
  filter: blur(28px) saturate(160%) brightness(0.72);
  transform: scale(1.18);
  pointer-events: none;
}

/* v2.8.4 Craft 專輯頁：uber 比例 3.2 參考（非 tall 動態封面
   頂部全幅高約寬/1.47 與 3:4 tall 協調）、底部漸層 150px、
   標題 32 置中、歌手 20、類型·年份 11、播放藥丸高 44 圓角 30、
   播放圖標區 36。學版面參數獨立實作。 */
.album-motion-header {
  --album-uber-ratio: 3.2;
  --album-gradient-height: 150px;
}
.album-hero-over-motion .album-hero-title {
  font-size: 32px;
  line-height: 1.15;
  text-align: center;
}
.album-hero-over-motion .album-hero-artist {
  font-size: 20px;
  justify-content: center;
}
.album-hero-over-motion .album-hero-meta {
  font-size: 11px;
  justify-content: center;
}
.album-pill-btn svg {
  width: 36px;
  height: 36px;
  padding: 7px;
  box-sizing: border-box;
}
</style>
