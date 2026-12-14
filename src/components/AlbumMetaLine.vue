<script setup lang="ts">
import { computed } from 'vue';
import {
  albumFormatFlags,
  type AlbumFormatSongLike,
  type AudioSpecLike,
} from '@/services/playback/hiResBadge';

/**
 * Apple-Music-style info line: "Genre · Year · [icon] Dolby Atmos · [icon] Lossless".
 * Only parts backed by real data render. Icons are self-drawn SVG
 * approximations (double-D / waveform), not Apple/Dolby trademark artwork.
 * This line complements the cover-corner Hi-Res / purchase badges: format
 * icons live here, certification-style badges stay on the artwork.
 */
const props = withDefaults(
  defineProps<{
    genre?: string;
    year?: string;
    songs?: AlbumFormatSongLike[];
    /** Single-track mode (now playing): actual decoded spec. */
    spec?: AudioSpecLike | null;
    song?: AlbumFormatSongLike | null;
  }>(),
  { genre: '', year: '', songs: () => [], spec: null, song: null },
);

const flags = computed(() => {
  const list = props.songs.length ? props.songs : props.song ? [props.song] : [];
  const base = albumFormatFlags(list);
  return {
    atmos: base.atmos,
    lossless: base.lossless || (props.spec ? albumFormatFlags([{ codec: props.spec.codec }]).lossless : false),
  };
});
const hasAny = computed(() => Boolean(props.genre || props.year || flags.value.atmos || flags.value.lossless));
</script>

<template>
  <span v-if="hasAny" class="album-meta-line" data-album-meta-line>
    <span v-if="genre">{{ genre }}</span>
    <span v-if="genre && (year || flags.atmos || flags.lossless)" class="album-meta-dot">·</span>
    <span v-if="year" class="tabular-nums">{{ year }}</span>
    <span v-if="(genre || year) && (flags.atmos || flags.lossless)" class="album-meta-dot">·</span>
    <span v-if="flags.atmos" class="album-meta-format" data-meta-atmos>
      <svg class="album-meta-icon" viewBox="0 0 24 14" fill="currentColor" aria-hidden="true">
        <path d="M1 1h5.2c3 0 5.3 2.7 5.3 6s-2.3 6-5.3 6H1V1zm2.4 2.2v7.6h2.7c1.7 0 3-1.7 3-3.8s-1.3-3.8-3-3.8H3.4z" />
        <path d="M23 1h-5.2c-3 0-5.3 2.7-5.3 6s2.3 6 5.3 6H23V1zm-2.4 2.2v7.6h-2.7c-1.7 0-3-1.7-3-3.8s1.3-3.8 3-3.8h2.7z" />
      </svg>
      Dolby Atmos
    </span>
    <span v-if="flags.atmos && flags.lossless" class="album-meta-dot">·</span>
    <span v-if="flags.lossless" class="album-meta-format" data-meta-lossless>
      <svg class="album-meta-icon" viewBox="0 0 20 14" fill="currentColor" aria-hidden="true">
        <rect x="0" y="5" width="2.4" height="4" rx="1.2" />
        <rect x="4.4" y="2.5" width="2.4" height="9" rx="1.2" />
        <rect x="8.8" y="0" width="2.4" height="14" rx="1.2" />
        <rect x="13.2" y="3.5" width="2.4" height="7" rx="1.2" />
        <rect x="17.6" y="5.5" width="2.4" height="3" rx="1.2" />
      </svg>
      Lossless
    </span>
  </span>
</template>

<style scoped>
.album-meta-line {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  flex-wrap: wrap;
}
.album-meta-dot {
  opacity: 0.55;
}
.album-meta-format {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-weight: 600;
  white-space: nowrap;
}
.album-meta-icon {
  height: 0.85em;
  width: auto;
  flex-shrink: 0;
}
</style>
