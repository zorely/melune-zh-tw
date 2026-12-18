<script setup lang="ts">
/**
 * iTunes 搜尋結果面板（v2.8.1）：歌曲 / 專輯 / 歌手三區，
 * 點專輯看曲目、點歌手看專輯與熱門曲。不做 30 秒試聽。
 * 只在使用者送出搜尋後才連線（本地零聯網）。
 */
import { onMounted, ref, watch } from 'vue';
import { Icon } from '@iconify/vue';
import iconChevronLeft from '@iconify/icons-tabler/chevron-left';
import iconChevronRight from '@iconify/icons-tabler/chevron-right';
import iconDisc from '@iconify/icons-tabler/disc';
import iconMusic from '@iconify/icons-tabler/music';
import iconUser from '@iconify/icons-tabler/user';
import { useI18n } from '@/i18n';
import { echoSystem } from '@/native/echoSystem';
import {
  fetchArtistEnglishName,
  formatArtistDisplayName,
  ItunesError,
  lookupItunesAlbumTracks,
  lookupItunesArtistAlbums,
  lookupItunesArtistTopSongs,
  searchItunes,
  type ItunesAlbum,
  type ItunesArtist,
  type ItunesCountry,
  type ItunesSearchResult,
  type ItunesTrack,
} from '@/services/itunes/itunesClient';

const props = defineProps<{
  query: string;
  country: ItunesCountry;
  enabled: boolean;
}>();

const { t } = useI18n();

type PanelView =
  | { kind: 'results' }
  | { kind: 'album'; album: ItunesAlbum; from: PanelView }
  | { kind: 'artist'; artist: ItunesArtist };

const view = ref<PanelView>({ kind: 'results' });
const loading = ref(false);
const errorText = ref('');
const result = ref<ItunesSearchResult | null>(null);

const albumTracks = ref<ItunesTrack[]>([]);
const albumDetail = ref<ItunesAlbum | null>(null);
const artistAlbums = ref<ItunesAlbum[]>([]);
const artistTopSongs = ref<ItunesTrack[]>([]);
const artistEnglishName = ref('');
const detailLoading = ref(false);
const detailError = ref('');

function errorMessage(e: unknown): string {
  if (e instanceof ItunesError) {
    if (e.code === 'network') return t('itunes.errorNetwork');
    if (e.code === 'http') return t('itunes.errorHttp');
  }
  return t('itunes.errorGeneric');
}

function formatDuration(sec: number): string {
  if (!sec) return '';
  return `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`;
}

let searchSeq = 0;
async function runSearch() {
  const term = props.query.trim();
  view.value = { kind: 'results' };
  errorText.value = '';
  result.value = null;
  if (!term) return;
  if (!props.enabled) {
    errorText.value = t('itunes.disabledHint');
    return;
  }
  const seq = ++searchSeq;
  loading.value = true;
  try {
    const res = await searchItunes(term, { country: props.country });
    if (seq !== searchSeq) return;
    result.value = res;
  } catch (e) {
    if (seq !== searchSeq) return;
    errorText.value = errorMessage(e);
  } finally {
    if (seq === searchSeq) loading.value = false;
  }
}

async function openAlbum(album: ItunesAlbum) {
  echoSystem.haptic('light');
  view.value = { kind: 'album', album, from: view.value };
  albumDetail.value = album;
  albumTracks.value = [];
  detailError.value = '';
  detailLoading.value = true;
  try {
    const res = await lookupItunesAlbumTracks(album.collectionId, { country: props.country });
    albumTracks.value = res.tracks;
    if (res.album) albumDetail.value = res.album;
  } catch (e) {
    detailError.value = errorMessage(e);
  } finally {
    detailLoading.value = false;
  }
}

async function openArtist(artist: ItunesArtist) {
  echoSystem.haptic('light');
  view.value = { kind: 'artist', artist };
  artistAlbums.value = [];
  artistTopSongs.value = [];
  artistEnglishName.value = '';
  detailError.value = '';
  detailLoading.value = true;
  try {
    const [albumsRes, topSongs, english] = await Promise.all([
      lookupItunesArtistAlbums(artist.artistId, { country: props.country }),
      lookupItunesArtistTopSongs(artist.artistId, { country: props.country }),
      fetchArtistEnglishName(artist.artistId, artist.artistName, { country: props.country }),
    ]);
    artistAlbums.value = albumsRes.albums;
    artistTopSongs.value = topSongs;
    artistEnglishName.value = english;
  } catch (e) {
    detailError.value = errorMessage(e);
  } finally {
    detailLoading.value = false;
  }
}

function goBack() {
  echoSystem.haptic('light');
  if (view.value.kind === 'album') view.value = view.value.from;
  else view.value = { kind: 'results' };
}

watch(() => [props.query, props.country, props.enabled], () => void runSearch());
onMounted(() => void runSearch());
</script>

<template>
  <div data-itunes-search-panel>
    <!-- ================= 專輯曲目 ================= -->
    <div v-if="view.kind === 'album'" class="px-5 pb-4">
      <button
        type="button"
        class="flex items-center gap-0.5 text-[15px] font-medium am-accent-text bg-transparent border-0 p-0 pb-3 am-tap"
        @click="goBack"
      >
        <Icon :icon="iconChevronLeft" class="w-5 h-5" />
        <span>{{ t('itunes.back') }}</span>
      </button>
      <div class="flex gap-4 items-start pb-4">
        <div class="w-28 h-28 rounded-[14px] overflow-hidden bg-[var(--bg-subtle)] shadow-sm shrink-0 flex items-center justify-center">
          <img
            v-if="albumDetail?.artworkUrlHiRes"
            :src="albumDetail.artworkUrlHiRes"
            :alt="albumDetail.collectionName"
            class="w-full h-full object-cover"
          />
          <Icon v-else :icon="iconDisc" class="w-10 h-10 text-[var(--text-tertiary)]" />
        </div>
        <div class="min-w-0 flex-1 space-y-1">
          <div class="text-[11px] font-extrabold tracking-wider am-accent-text">{{ t('itunes.albumTracks') }}</div>
          <h2 class="text-[19px] font-bold leading-snug text-[var(--text-primary)] m-0">{{ albumDetail?.collectionName }}</h2>
          <div class="text-[14px] font-semibold am-accent-text">{{ albumDetail?.artistName }}</div>
          <div class="text-[12px] text-[var(--text-secondary)] tabular-nums">
            <template v-if="albumDetail?.genre">{{ albumDetail.genre }} · </template>
            <template v-if="albumDetail?.releaseDate">{{ albumDetail.releaseDate }} · </template>
            <template v-if="albumTracks.length">{{ t('itunes.trackCount', { count: albumTracks.length }) }}</template>
          </div>
        </div>
      </div>
      <div v-if="detailLoading" class="py-10 text-center text-[14px] text-[var(--text-secondary)]">{{ t('itunes.loadingDetail') }}</div>
      <div v-else-if="detailError" class="py-10 text-center text-[14px] text-[var(--text-secondary)]">{{ detailError }}</div>
      <div v-else-if="!albumTracks.length" class="py-10 text-center text-[14px] text-[var(--text-secondary)]">{{ t('itunes.emptyDetail') }}</div>
      <div v-else class="divide-y divide-[var(--hairline)]">
        <div v-for="track in albumTracks" :key="track.trackId" class="flex items-center gap-3 py-2.5">
          <span class="w-6 text-center text-[13px] tabular-nums text-[var(--text-tertiary)] shrink-0">{{ track.trackNumber || '' }}</span>
          <div class="min-w-0 flex-1">
            <div class="text-[15px] font-medium truncate text-[var(--text-primary)]">{{ track.trackName }}</div>
            <div class="text-[12px] text-[var(--text-secondary)] truncate">
              {{ track.artistName }}<template v-if="track.releaseDate"> · {{ track.releaseDate }}</template>
            </div>
          </div>
          <span class="text-[12.5px] tabular-nums text-[var(--text-secondary)] shrink-0">{{ formatDuration(track.durationSec) }}</span>
        </div>
      </div>
      <p class="text-[11px] text-[var(--text-tertiary)] pt-4 m-0">{{ t('itunes.sourceNote') }}</p>
    </div>

    <!-- ================= 歌手頁 ================= -->
    <div v-else-if="view.kind === 'artist'" class="px-5 pb-4">
      <button
        type="button"
        class="flex items-center gap-0.5 text-[15px] font-medium am-accent-text bg-transparent border-0 p-0 pb-3 am-tap"
        @click="goBack"
      >
        <Icon :icon="iconChevronLeft" class="w-5 h-5" />
        <span>{{ t('itunes.back') }}</span>
      </button>
      <div class="flex items-center gap-3.5 pb-4">
        <div class="w-16 h-16 rounded-full bg-[var(--bg-subtle)] flex items-center justify-center shrink-0 overflow-hidden">
          <img
            v-if="artistAlbums[0]?.artworkUrlHiRes"
            :src="artistAlbums[0].artworkUrlHiRes"
            :alt="view.artist.artistName"
            class="w-full h-full object-cover"
          />
          <Icon v-else :icon="iconUser" class="w-7 h-7 text-[var(--text-tertiary)]" />
        </div>
        <div class="min-w-0">
          <h2 class="text-[20px] font-bold text-[var(--text-primary)] m-0 truncate">
            {{ formatArtistDisplayName(view.artist.artistName, artistEnglishName) }}
          </h2>
          <div v-if="view.artist.genre" class="text-[12.5px] text-[var(--text-secondary)] mt-0.5">{{ view.artist.genre }}</div>
        </div>
      </div>
      <div v-if="detailLoading" class="py-10 text-center text-[14px] text-[var(--text-secondary)]">{{ t('itunes.loadingDetail') }}</div>
      <div v-else-if="detailError" class="py-10 text-center text-[14px] text-[var(--text-secondary)]">{{ detailError }}</div>
      <template v-else>
        <section v-if="artistTopSongs.length" class="pb-5">
          <h3 class="text-[16px] font-bold text-[var(--text-primary)] m-0 pb-2">{{ t('itunes.artistTopSongs') }}</h3>
          <div class="divide-y divide-[var(--hairline)]">
            <div v-for="track in artistTopSongs" :key="track.trackId" class="flex items-center gap-3 py-2.5">
              <div class="w-11 h-11 rounded-[8px] overflow-hidden bg-[var(--bg-subtle)] shrink-0 flex items-center justify-center">
                <img v-if="track.artworkUrl" :src="track.artworkUrl" :alt="track.trackName" class="w-full h-full object-cover" loading="lazy" />
                <Icon v-else :icon="iconMusic" class="w-4.5 h-4.5 text-[var(--text-tertiary)]" />
              </div>
              <div class="min-w-0 flex-1">
                <div class="text-[15px] font-medium truncate text-[var(--text-primary)]">{{ track.trackName }}</div>
                <div class="text-[12px] text-[var(--text-secondary)] truncate">
                  {{ track.collectionName }}<template v-if="track.releaseDate"> · {{ track.releaseDate }}</template>
                </div>
              </div>
              <span class="text-[12.5px] tabular-nums text-[var(--text-secondary)] shrink-0">{{ formatDuration(track.durationSec) }}</span>
            </div>
          </div>
        </section>
        <section v-if="artistAlbums.length">
          <h3 class="text-[16px] font-bold text-[var(--text-primary)] m-0 pb-2.5">{{ t('itunes.artistAlbums') }}</h3>
          <div class="grid grid-cols-2 sm:grid-cols-3 gap-4">
            <button
              v-for="album in artistAlbums"
              :key="album.collectionId"
              type="button"
              class="bg-transparent border-0 p-0 text-left cursor-pointer am-tap min-w-0"
              @click="openAlbum(album)"
            >
              <div class="aspect-square rounded-[14px] overflow-hidden bg-[var(--bg-subtle)] shadow-sm flex items-center justify-center">
                <img v-if="album.artworkUrlHiRes" :src="album.artworkUrlHiRes" :alt="album.collectionName" class="w-full h-full object-cover" loading="lazy" />
                <Icon v-else :icon="iconDisc" class="w-10 h-10 text-[var(--text-tertiary)]" />
              </div>
              <div class="text-[14px] font-semibold truncate mt-2 text-[var(--text-primary)]">{{ album.collectionName }}</div>
              <div class="text-[12px] text-[var(--text-secondary)] truncate mt-0.5 tabular-nums">
                <template v-if="album.releaseDate">{{ album.releaseDate }}</template>
                <template v-if="album.genre"> · {{ album.genre }}</template>
              </div>
            </button>
          </div>
        </section>
        <div v-if="!artistTopSongs.length && !artistAlbums.length" class="py-10 text-center text-[14px] text-[var(--text-secondary)]">
          {{ t('itunes.emptyDetail') }}
        </div>
      </template>
      <p class="text-[11px] text-[var(--text-tertiary)] pt-4 m-0">{{ t('itunes.sourceNote') }}</p>
    </div>

    <!-- ================= 搜尋結果三區 ================= -->
    <div v-else class="px-5 pb-4 space-y-6">
      <div v-if="loading" class="py-12 text-center text-[14px] text-[var(--text-secondary)]">{{ t('itunes.searching') }}</div>
      <div v-else-if="errorText" class="py-12 text-center text-[14px] text-[var(--text-secondary)]">{{ errorText }}</div>
      <template v-else-if="result">
        <div
          v-if="!result.songs.length && !result.albums.length && !result.artists.length"
          class="py-12 text-center text-[14px] text-[var(--text-secondary)]"
        >
          {{ t('itunes.noResults') }}
        </div>

        <section v-if="result.songs.length" data-itunes-songs>
          <h3 class="text-[17px] font-bold text-[var(--text-primary)] m-0 pb-1.5">{{ t('itunes.songsSection') }}</h3>
          <div class="divide-y divide-[var(--hairline)]">
            <div v-for="track in result.songs" :key="track.trackId" class="flex items-center gap-3 py-2.5">
              <div class="w-11 h-11 rounded-[8px] overflow-hidden bg-[var(--bg-subtle)] shrink-0 flex items-center justify-center">
                <img v-if="track.artworkUrl" :src="track.artworkUrl" :alt="track.trackName" class="w-full h-full object-cover" loading="lazy" />
                <Icon v-else :icon="iconMusic" class="w-4.5 h-4.5 text-[var(--text-tertiary)]" />
              </div>
              <div class="min-w-0 flex-1">
                <div class="text-[15px] font-medium truncate text-[var(--text-primary)]">{{ track.trackName }}</div>
                <div class="text-[12.5px] text-[var(--text-secondary)] truncate">
                  {{ track.artistName }}<template v-if="track.collectionName"> · {{ track.collectionName }}</template>
                </div>
                <div class="text-[11.5px] text-[var(--text-tertiary)] truncate tabular-nums">
                  <template v-if="track.releaseDate">{{ track.releaseDate }}</template>
                  <template v-if="track.genre"> · {{ track.genre }}</template>
                </div>
              </div>
              <span class="text-[12.5px] tabular-nums text-[var(--text-secondary)] shrink-0">{{ formatDuration(track.durationSec) }}</span>
            </div>
          </div>
        </section>

        <section v-if="result.albums.length" data-itunes-albums>
          <h3 class="text-[17px] font-bold text-[var(--text-primary)] m-0 pb-2.5">{{ t('itunes.albumsSection') }}</h3>
          <div class="grid grid-cols-2 sm:grid-cols-3 gap-4">
            <button
              v-for="album in result.albums"
              :key="album.collectionId"
              type="button"
              class="bg-transparent border-0 p-0 text-left cursor-pointer am-tap min-w-0"
              @click="openAlbum(album)"
            >
              <div class="aspect-square rounded-[14px] overflow-hidden bg-[var(--bg-subtle)] shadow-sm flex items-center justify-center">
                <img v-if="album.artworkUrlHiRes" :src="album.artworkUrlHiRes" :alt="album.collectionName" class="w-full h-full object-cover" loading="lazy" />
                <Icon v-else :icon="iconDisc" class="w-10 h-10 text-[var(--text-tertiary)]" />
              </div>
              <div class="text-[14px] font-semibold truncate mt-2 text-[var(--text-primary)]">{{ album.collectionName }}</div>
              <div class="text-[12px] text-[var(--text-secondary)] truncate mt-0.5">{{ album.artistName }}</div>
              <div class="text-[11.5px] text-[var(--text-tertiary)] truncate tabular-nums">
                <template v-if="album.releaseDate">{{ album.releaseDate }}</template>
                <template v-if="album.genre"> · {{ album.genre }}</template>
                <template v-if="album.trackCount"> · {{ t('itunes.trackCount', { count: album.trackCount }) }}</template>
              </div>
            </button>
          </div>
        </section>

        <section v-if="result.artists.length" data-itunes-artists>
          <h3 class="text-[17px] font-bold text-[var(--text-primary)] m-0 pb-2">{{ t('itunes.artistsSection') }}</h3>
          <div class="space-y-2">
            <button
              v-for="artist in result.artists"
              :key="artist.artistId"
              type="button"
              class="w-full p-2.5 rounded-[18px] bg-[var(--bg-card)] border border-[var(--hairline)] flex items-center gap-3 text-left shadow-xs am-tap"
              @click="openArtist(artist)"
            >
              <div class="w-13 h-13 rounded-full bg-[var(--bg-subtle)] shrink-0 flex items-center justify-center">
                <Icon :icon="iconUser" class="w-6 h-6 text-[var(--text-tertiary)]" />
              </div>
              <div class="min-w-0 flex-1">
                <div class="text-[15px] font-bold text-[var(--text-primary)] truncate">{{ artist.artistName }}</div>
                <div v-if="artist.genre" class="text-[12px] text-[var(--text-secondary)] truncate mt-0.5">{{ artist.genre }}</div>
              </div>
              <Icon :icon="iconChevronRight" class="w-4.5 h-4.5 text-[var(--text-tertiary)] shrink-0" />
            </button>
          </div>
        </section>

        <p class="text-[11px] text-[var(--text-tertiary)] m-0">{{ t('itunes.sourceNote') }}</p>
      </template>
    </div>
  </div>
</template>
