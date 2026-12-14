<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';
import { useRouter } from 'vue-router';
import { Icon } from '@iconify/vue';
import iconChevronLeft from '@iconify/icons-tabler/chevron-left';
import iconPlayerPlayFilled from '@iconify/icons-tabler/player-play-filled';
import iconArrowsShuffle from '@iconify/icons-tabler/arrows-shuffle';
import iconSparkles from '@iconify/icons-tabler/sparkles';
import iconRefresh from '@iconify/icons-tabler/refresh';
import iconMusic from '@iconify/icons-tabler/music';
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
import { useCollapsingTitle } from '@/composables/useCollapsingTitle';
import SongRow from '@/components/SongRow.vue';

const router = useRouter();
const accounts = useAccountsStore();
const network = useNetworkStore();
const player = usePlayerStore();
const { t } = useI18n();
const { compactTitleOpacity, headerGlassActive, onScroll } = useCollapsingTitle();
const songs = ref<Song[]>([]);
const loading = ref(true);
const loadError = ref(false);

const now = new Date();
const todayDay = String(now.getDate()).padStart(2, '0');
const todayMonthLabel = `${now.getMonth() + 1}月`;
const weekdayLabels = ['週日', '週一', '週二', '週三', '週四', '週五', '週六'];
const todayWeekday = weekdayLabels[now.getDay()] || '';

const heroCovers = computed(() =>
  songs.value
    .map((s) => s.coverUrl)
    .filter((u): u is string => Boolean(u))
    .slice(0, 3),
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
  if (!songs.value.length) loading.value = true;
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

onMounted(() => {
  void loadDaily(false);
});

watch(
  () => network.lastRecoveredAt,
  (ts) => {
    if (ts && (loadError.value || !songs.value.length)) {
      void loadDaily(true);
    }
  },
);

function shufflePlay() {
  if (!songs.value.length) return;
  const idx = Math.floor(Math.random() * songs.value.length);
  void player.playQueue(songs.value, idx, 'shuffle');
}
</script>

<template>
  <div class="h-full flex flex-col relative bg-[var(--bg-canvas)]">
    <header class="sticky-bar" :class="{ 'sticky-glass': headerGlassActive }">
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
          {{ t('daily.title') }}
        </span>
        <span class="w-12 shrink-0" />
      </div>
    </header>

    <div class="flex-1 am-scroll pb-48" @scroll.passive="onScroll">
      <div class="max-w-4xl mx-auto">
      <!-- Apple Music Editorial Atmosphere Hero Card (Light/Dark Dual-Mode Airy Glass) -->
      <div class="px-4 md:px-6 pt-[calc(var(--safe-top)+52px)] pb-4">
        <section class="daily-hero-stage" data-daily-hero>
          <img
            v-if="heroCovers[0]"
            :src="heroCovers[0]"
            class="daily-hero-blur"
            alt=""
            aria-hidden="true"
          />
          <div class="daily-hero-scrim" aria-hidden="true" />

          <div class="relative z-[1] space-y-5">
            <div class="flex items-start justify-between gap-3">
              <!-- Editorial Date + Title -->
              <div class="min-w-0 flex-1 space-y-2">
                <div class="inline-flex items-center gap-1.5 px-2.5 h-6 rounded-full daily-hero-pill text-[11px] font-semibold tracking-wide">
                  <Icon :icon="iconSparkles" class="w-3.5 h-3.5" />
                  <span>DAILY MIX · {{ todayMonthLabel }} {{ todayWeekday }}</span>
                </div>
                <div class="flex items-baseline gap-2.5">
                  <span class="text-[42px] font-extrabold leading-none tracking-tight am-accent-text tabular-nums">
                    {{ todayDay }}
                  </span>
                  <div class="min-w-0">
                    <h1 class="text-[22px] font-bold tracking-tight daily-hero-title leading-tight m-0 truncate">
                      {{ t('daily.title') }}
                    </h1>
                    <p class="text-[12px] daily-hero-sub mt-1 m-0 truncate">
                      {{ t('daily.subtitle') }} · {{ t('common.songsCount', { count: songs.length }) }}
                    </p>
                  </div>
                </div>
              </div>

              <!-- Staggered 3-Cover Preview Stack -->
              <div class="daily-cover-stack shrink-0">
                <div v-if="heroCovers[2]" class="daily-stack-item is-back-2">
                  <img :src="heroCovers[2]" class="w-full h-full object-cover" alt="" />
                </div>
                <div v-if="heroCovers[1]" class="daily-stack-item is-back-1">
                  <img :src="heroCovers[1]" class="w-full h-full object-cover" alt="" />
                </div>
                <div class="daily-stack-item is-front">
                  <img v-if="heroCovers[0]" :src="heroCovers[0]" class="w-full h-full object-cover" alt="" />
                  <div v-else class="w-full h-full flex items-center justify-center daily-hero-pill">
                    <Icon :icon="iconMusic" class="w-7 h-7" />
                  </div>
                </div>
              </div>
            </div>

            <div class="grid grid-cols-2 gap-2.5 max-w-md">
              <button
                type="button"
                class="h-11 rounded-[14px] daily-btn-primary text-[14.5px] font-bold border-0 flex items-center justify-center gap-1.5 shadow-sm am-tap disabled:opacity-45"
                :disabled="!songs.length"
                @click="player.playQueue(songs, 0)"
              >
                <Icon :icon="iconPlayerPlayFilled" class="w-4 h-4" />
                <span>{{ t('common.play') }}</span>
              </button>
              <button
                type="button"
                class="h-11 rounded-[14px] daily-btn-secondary text-[14.5px] font-semibold flex items-center justify-center gap-1.5 am-tap disabled:opacity-45"
                :disabled="!songs.length"
                @click="shufflePlay"
              >
                <Icon :icon="iconArrowsShuffle" class="w-4 h-4" />
                <span>{{ t('common.shuffle') }}</span>
              </button>
            </div>
          </div>
        </section>
      </div>

      <div v-if="loading" class="px-4 md:px-6 space-y-2.5">
        <div v-for="i in 8" :key="i" class="h-14 rounded-2xl bg-[var(--bg-subtle)] animate-pulse" />
      </div>

      <div v-else-if="loadError && !songs.length" class="px-5 py-14 text-center space-y-3">
        <p class="text-[13.5px] text-[var(--text-secondary)] m-0">網路連線較慢，未能獲取今日推薦</p>
        <button
          type="button"
          class="px-4 h-9 rounded-full am-accent-bg text-[var(--accent-fg)] text-[13px] font-semibold border-0 inline-flex items-center gap-1.5 am-tap"
          @click="loadDaily(true)"
        >
          <Icon :icon="iconRefresh" class="w-4 h-4" />
          <span>重新載入</span>
        </button>
      </div>

      <div v-else class="px-2 md:px-4">
        <SongRow
          v-for="(song, idx) in songs"
          :key="song.id"
          :song="song"
          :index="idx"
          :active="player.currentSong?.hash === song.hash"
          @play="player.playQueue(songs, idx)"
        />
      </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.daily-hero-stage {
  position: relative;
  overflow: hidden;
  border-radius: 26px;
  padding: 20px 18px 18px;
  background: var(--ml-hero-blue-bg);
  border: 1px solid var(--ml-hero-border);
  box-shadow: var(--ml-hero-shadow);
}

.daily-hero-blur {
  position: absolute;
  top: -22%;
  left: -18%;
  width: 136%;
  height: 144%;
  object-fit: cover;
  opacity: var(--ml-hero-blur-opacity);
  filter: blur(34px) saturate(1.45);
  pointer-events: none;
}

.daily-hero-scrim {
  position: absolute;
  top: 0;
  right: 0;
  bottom: 0;
  left: 0;
  background: var(--ml-hero-scrim);
  pointer-events: none;
}

.daily-hero-title {
  color: var(--ml-hero-title);
}

.daily-hero-sub {
  color: var(--ml-hero-sub);
}

.daily-hero-pill {
  background: var(--ml-hero-pill-bg);
  color: var(--ml-hero-pill-fg);
}

.daily-btn-primary {
  background: var(--ml-hero-btn-primary-bg);
  color: var(--ml-hero-btn-primary-fg);
}

.daily-btn-secondary {
  background: var(--ml-hero-btn-sec-bg);
  color: var(--ml-hero-btn-sec-fg);
  border: 1px solid var(--ml-hero-btn-sec-border);
}

.daily-cover-stack {
  position: relative;
  width: 92px;
  height: 82px;
}

.daily-stack-item {
  position: absolute;
  width: 72px;
  height: 72px;
  border-radius: 14px;
  overflow: hidden;
  border: 1.5px solid var(--ml-hero-cover-border);
  box-shadow: var(--ml-hero-cover-shadow);
}

.daily-stack-item.is-front {
  right: 0;
  top: 5px;
  z-index: 3;
}

.daily-stack-item.is-back-1 {
  right: 12px;
  top: 2px;
  transform: scale(0.92) rotate(-6deg);
  opacity: 0.82;
  z-index: 2;
}

.daily-stack-item.is-back-2 {
  right: 22px;
  top: 0;
  transform: scale(0.84) rotate(-12deg);
  opacity: 0.56;
  z-index: 1;
}
</style>
