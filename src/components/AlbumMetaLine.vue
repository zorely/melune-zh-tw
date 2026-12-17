<script setup lang="ts">
import { computed } from 'vue';
import type { AudioSpecLike } from '@/services/playback/hiResBadge';
import { albumIsDolbyAtmos, albumIsHiFi, albumIsHr, type AlbumBadgeTrackLike } from '@/utils/albumBadges';
import HrBadge from './HrBadge.vue';
import DolbyAtmosBadge from './DolbyAtmosBadge.vue';

/**
 * Apple-Music-style info line: "Genre · Year · [Dolby Atmos] [HR]".
 * (Lossless label removed in v2.2 per user request; the HR badge covers it.)
 * Only parts backed by real data render. Badges are self-drawn
 * approximations, not Apple/Dolby/Sony trademark artwork.
 *
 * Album mode (songs given): HR / Dolby Atmos badges follow the album
 * policy in utils/albumBadges (majority of tracks by actual spec /
 * JOC evidence). Single-track mode (now playing) shows no format badges
 * here — that screen already carries HR after its quality pill and the
 * Atmos badge in its meta row, so this line must not stack duplicates.
 */
const props = withDefaults(
  defineProps<{
    genre?: string;
    year?: string;
    songs?: AlbumBadgeTrackLike[];
    /** Single-track mode (now playing): actual decoded spec. */
    spec?: AudioSpecLike | null;
    song?: AlbumBadgeTrackLike | null;
  }>(),
  { genre: '', year: '', songs: () => [], spec: null, song: null },
);

const isAlbumMode = computed(() => props.songs.length > 0);
const showAtmos = computed(() => isAlbumMode.value && albumIsDolbyAtmos(props.songs));
const showHr = computed(() => isAlbumMode.value && albumIsHr(props.songs));
const showHiFi = computed(() => isAlbumMode.value && !showHr.value && albumIsHiFi(props.songs));
const hasAny = computed(() => Boolean(props.genre || props.year || showAtmos.value || showHr.value || showHiFi.value));
</script>

<template>
  <span v-if="hasAny" class="album-meta-line" data-album-meta-line>
    <span v-if="genre">{{ genre }}</span>
    <span v-if="genre && year" class="album-meta-dot">·</span>
    <span v-if="year" class="tabular-nums">{{ year }}</span>
    <DolbyAtmosBadge v-if="showAtmos" data-meta-atmos />
    <HrBadge v-if="showHr" data-meta-hr />
    <HrBadge v-else-if="showHiFi" kind="hifi" data-meta-hifi />
  </span>
</template>

<style scoped>
.album-meta-line {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}
.album-meta-dot {
  opacity: 0.55;
}
</style>
