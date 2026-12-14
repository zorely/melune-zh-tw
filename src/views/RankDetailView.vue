<script setup lang="ts">
import { computed, defineAsyncComponent, onMounted, ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { Icon } from '@iconify/vue';
import iconArrowsShuffle from '@iconify/icons-tabler/arrows-shuffle';
import iconChevronLeft from '@iconify/icons-tabler/chevron-left';
import iconPlayerPlayFilled from '@iconify/icons-tabler/player-play-filled';
import iconTrophy from '@iconify/icons-tabler/trophy';
import type { Song } from '@/types/music';
import { kugouApi } from '@/services/kugou/kugouEngine';
import { usePlayerStore } from '@/stores/player';
import { useI18n } from '@/i18n';
import { useCollapsingTitle } from '@/composables/useCollapsingTitle';
import { isDesktopUiMode } from '@/platform/runtime';
import SongRow from '@/components/SongRow.vue';
const DesktopPlaylistHero = defineAsyncComponent(() => import('@/desktop/DesktopPlaylistHero.vue'));
const DesktopSongTable = defineAsyncComponent(() => import('@/desktop/DesktopSongTable.vue'));

const route = useRoute();
const router = useRouter();
const player = usePlayerStore();
const { t } = useI18n();
const { compactTitleOpacity, headerGlassActive, onScroll } = useCollapsingTitle();
const isDesktop = computed(() => isDesktopUiMode());

const rankId = computed(() => Number(route.params.id || 8888));
const rankName = computed(() => String(route.query.name || '音樂排行榜'));
const rankCover = computed(() => String(route.query.cover || ''));
const rankIntro = computed(() => String(route.query.intro || ''));
const rankFreq = computed(() => String(route.query.freq || ''));

const songs = ref<Song[]>([]);
const total = ref(0);
const page = ref(1);
const loading = ref(true);
const loadingMore = ref(false);

const hasMore = computed(() => songs.value.length < total.value);

async function fetchPage(targetPage: number) {
  const res = await kugouApi.getRankSongs(rankId.value, targetPage, 100);
  if (targetPage === 1) {
    songs.value = res.songs;
  } else {
    const seen = new Set(songs.value.map((s) => s.hash));
    const next = [...songs.value];
    for (const item of res.songs) {
      if (!seen.has(item.hash)) {
        seen.add(item.hash);
        next.push(item);
      }
    }
    songs.value = next;
  }
  total.value = res.total;
  page.value = targetPage;
}

async function loadMore() {
  if (loadingMore.value || !hasMore.value) return;
  loadingMore.value = true;
  try {
    await fetchPage(page.value + 1);
  } finally {
    loadingMore.value = false;
  }
}

function shufflePlay() {
  if (!songs.value.length) return;
  const idx = Math.floor(Math.random() * songs.value.length);
  void player.playQueue(songs.value, idx, 'shuffle');
}

onMounted(async () => {
  try {
    await fetchPage(1);
  } catch {
    songs.value = [];
  } finally {
    loading.value = false;
  }
});
</script>

<template>
  <div class="h-full flex flex-col relative bg-[var(--bg-canvas)]">
    <header v-if="!isDesktop" class="sticky-bar" :class="{ 'sticky-glass': headerGlassActive }">
      <div class="h-11 px-3 flex items-center justify-between gap-2">
        <button
          type="button"
          class="flex items-center gap-0.5 text-[16px] font-medium am-accent-text bg-transparent border-0 p-1 am-tap shrink-0"
          @click="router.back()"
        >
          <Icon :icon="iconChevronLeft" class="w-6 h-6" />
          <span>{{ t('common.back') }}</span>
        </button>
        <span
          class="text-[16px] font-semibold truncate flex-1 text-center text-[var(--text-primary)] pointer-events-none"
          :style="{ opacity: compactTitleOpacity }"
        >
          {{ rankName }}
        </span>
        <span class="w-12 shrink-0" />
      </div>
    </header>

    <div class="flex-1 am-scroll pb-48" @scroll.passive="onScroll">
      <DesktopPlaylistHero
        v-if="isDesktop"
        :playlist-key="`rank_${rankId}`"
        :title="rankName"
        :subtitle="rankFreq || '官方即時榜單'"
        :description="rankIntro"
        :cover-url="rankCover || songs[0]?.coverUrl || ''"
        badge-text="排行榜"
        :track-count="total || songs.length"
        @play-all="songs.length && player.playQueue(songs, 0)"
        @shuffle-all="shufflePlay"
      />

      <div
        v-else
        class="px-5 md:px-7 pt-[calc(var(--safe-top)+56px)] pb-5 text-center md:text-left md:flex md:items-end md:gap-7 max-w-[1380px] mx-auto w-full"
        data-rank-hero
      >
        <div class="w-44 h-44 md:w-[188px] md:h-[188px] mx-auto md:mx-0 rounded-[18px] overflow-hidden bg-[var(--bg-subtle)] shadow-xl flex items-center justify-center shrink-0">
          <img v-if="rankCover || songs[0]?.coverUrl" :src="rankCover || songs[0]?.coverUrl" :alt="rankName" class="w-full h-full object-cover" />
          <Icon v-else :icon="iconTrophy" class="w-14 h-14 am-accent-text" />
        </div>
        <div class="min-w-0 flex-1">
          <h1 class="text-[23px] md:text-[28px] font-bold tracking-tight mt-4 md:mt-0 text-[var(--text-primary)]">{{ rankName }}</h1>
          <p class="text-[12.5px] md:text-[13.5px] text-[var(--text-secondary)] mt-1 px-4 md:px-0 leading-relaxed">
            {{ [rankFreq, total ? `共 ${total} 首` : ''].filter(Boolean).join(' · ') || rankIntro }}
          </p>

          <div class="grid grid-cols-2 gap-3 mt-5 md:mt-4 max-w-sm md:max-w-[320px] mx-auto md:mx-0">
            <button
              type="button"
              class="h-11 rounded-[14px] am-accent-bg text-[var(--accent-fg)] text-[15px] font-semibold border-0 flex items-center justify-center gap-1.5 shadow-xs am-tap"
              :disabled="!songs.length"
              @click="player.playQueue(songs, 0)"
            >
              <Icon :icon="iconPlayerPlayFilled" class="w-4.5 h-4.5" />
              <span>{{ t('common.playAll') }}</span>
            </button>
            <button
              type="button"
              class="h-11 rounded-[14px] bg-[var(--bg-subtle)] text-[var(--text-primary)] text-[15px] font-semibold border-0 flex items-center justify-center gap-1.5 am-tap"
              :disabled="!songs.length"
              @click="shufflePlay"
            >
              <Icon :icon="iconArrowsShuffle" class="w-4.5 h-4.5 am-accent-text" />
              <span>{{ t('common.shuffle') }}</span>
            </button>
          </div>
        </div>
      </div>

      <div v-if="loading" class="px-5 space-y-2.5">
        <div v-for="i in 8" :key="i" class="h-14 rounded-xl bg-[var(--bg-subtle)] animate-pulse" />
      </div>

      <DesktopSongTable
        v-else-if="isDesktop"
        :songs="songs"
        @play="(_, idx) => player.playQueue(songs, idx)"
      />

      <div v-else data-rank-song-list>
        <SongRow
          v-for="(song, idx) in songs"
          :key="song.id"
          :song="song"
          :index="idx"
          :show-cover="true"
          :show-index="true"
          :active="player.currentSong?.hash === song.hash"
          @play="player.playQueue(songs, idx)"
        />
      </div>

      <div v-if="hasMore" class="px-5 pt-4">
        <button
          type="button"
          :disabled="loadingMore"
          class="w-full h-10 rounded-[14px] bg-[var(--bg-subtle)] text-[13.5px] font-semibold text-[var(--text-secondary)] border-0 am-tap"
          @click="loadMore"
        >
          {{ loadingMore ? '載入中…' : t('common.loadMore') }}
        </button>
      </div>
    </div>
  </div>
</template>
