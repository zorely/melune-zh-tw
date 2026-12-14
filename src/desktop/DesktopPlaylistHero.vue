<script setup lang="ts">
import { Icon } from '@iconify/vue';
import iconPlayerPlayFilled from '@iconify/icons-tabler/player-play-filled';
import iconArrowsShuffle from '@iconify/icons-tabler/arrows-shuffle';
import iconSearch from '@iconify/icons-tabler/search';
import iconRefresh from '@iconify/icons-tabler/refresh';
import iconArrowsSort from '@iconify/icons-tabler/arrows-sort';
import iconChecklist from '@iconify/icons-tabler/checklist';
import iconDownload from '@iconify/icons-tabler/download';
import { useI18n } from '@/i18n';
import PlaylistCover from '@/components/PlaylistCover.vue';

const { t } = useI18n();

defineProps<{
  playlistKey?: string;
  title: string;
  subtitle?: string;
  description?: string;
  coverUrl?: string;
  dynamicCoverVideoUrl?: string;
  fallbackCovers?: string[];
  badgeText?: string;
  trackCount?: number;
  syncing?: boolean;
  sortLabel?: string;
  showSearch?: boolean;
  showSort?: boolean;
  showSync?: boolean;
  showBatch?: boolean;
  showDownloadAll?: boolean;
}>();

const emit = defineEmits<{
  'play-all': [];
  'shuffle-all': [];
  'toggle-search': [];
  'cycle-sort': [];
  'manual-sync': [];
  'enter-batch': [];
  'download-all': [];
}>();
</script>

<template>
  <section class="dt-hero-wrap px-8 pt-7 pb-6 flex items-end gap-7 dt-stage-pad" data-desktop-playlist-hero>
    <!-- Borderless Apple Music Artwork with Deep Ambient Drop Shadow (Supports Dynamic Album Video) -->
    <div
      class="dt-hero-art detail-cover-enter w-[224px] h-[224px] rounded-[13px] overflow-hidden shrink-0 ring-1 ring-inset ring-black/[0.08] dark:ring-white/[0.12] shadow-[0_22px_54px_rgba(15,23,42,0.22)] bg-[var(--bg-subtle)] relative"
    >
      <video
        v-if="dynamicCoverVideoUrl"
        :key="dynamicCoverVideoUrl"
        :src="dynamicCoverVideoUrl"
        :poster="coverUrl"
        autoplay
        loop
        muted
        playsinline
        class="w-full h-full object-cover"
      />
      <PlaylistCover
        v-else
        :playlist-key="playlistKey || title"
        :cover-url="coverUrl || ''"
        :fallback-covers="fallbackCovers"
        :alt="title"
        class="w-full h-full"
      />
    </div>

    <!-- Right Editorial Meta & Apple Music Action Row -->
    <div class="flex-1 min-w-0 pb-0.5">
      <div v-if="badgeText" class="mb-1.5">
        <span class="text-[11px] font-bold uppercase tracking-[0.12em] am-accent-text">
          {{ badgeText }}
        </span>
      </div>

      <h1 class="text-[33px] font-extrabold tracking-[-0.028em] text-[var(--text-primary)] leading-[1.14] truncate m-0">
        {{ title }}
      </h1>

      <div v-if="subtitle || trackCount !== undefined" class="mt-2 flex items-center gap-2 text-[13.5px] font-medium text-[var(--text-secondary)]">
        <span v-if="subtitle" class="am-accent-text font-semibold">{{ subtitle }}</span>
        <slot name="meta" />
        <span v-if="subtitle && trackCount !== undefined" class="opacity-50">·</span>
        <span v-if="trackCount !== undefined" class="tabular-nums">{{ t('common.totalSongs', { count: trackCount }) }}</span>
      </div>

      <p
        v-if="description"
        class="mt-2.5 text-[13px] leading-relaxed text-[var(--text-secondary)] line-clamp-2 max-w-[740px] mb-0"
      >
        {{ description }}
      </p>

      <div class="mt-5 flex flex-wrap items-center gap-2.5">
        <button
          type="button"
          class="dt-spring-press h-9 px-5.5 rounded-full border-0 bg-[var(--accent)] text-[var(--accent-fg)] hover:opacity-92 text-[13px] font-semibold flex items-center gap-2 cursor-pointer shadow-xs"
          @click="emit('play-all')"
        >
          <Icon :icon="iconPlayerPlayFilled" class="w-4 h-4" />
          <span>{{ t('desktop.hero.playAll') }}</span>
        </button>

        <button
          type="button"
          class="dt-spring-press h-9 px-4.5 rounded-full border-0 bg-[var(--bg-subtle)] hover:bg-[var(--dt-hover-row)] text-[var(--text-primary)] text-[13px] font-semibold flex items-center gap-2 cursor-pointer transition-colors"
          @click="emit('shuffle-all')"
        >
          <Icon :icon="iconArrowsShuffle" class="w-4 h-4 am-accent-text" />
          <span>{{ t('desktop.hero.shuffle') }}</span>
        </button>

        <button
          v-if="showSearch"
          type="button"
          class="dt-spring-press h-9 px-3 rounded-[10px] border-0 bg-transparent hover:bg-[var(--bg-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] text-[12.5px] font-medium flex items-center gap-1.5 cursor-pointer transition-colors"
          @click="emit('toggle-search')"
        >
          <Icon :icon="iconSearch" class="w-4 h-4" />
          <span>{{ t('desktop.hero.searchList') }}</span>
        </button>

        <button
          v-if="showSort"
          type="button"
          class="dt-spring-press h-9 px-3 rounded-[10px] border-0 bg-transparent hover:bg-[var(--bg-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] text-[12.5px] font-medium flex items-center gap-1.5 cursor-pointer transition-colors"
          @click="emit('cycle-sort')"
        >
          <Icon :icon="iconArrowsSort" class="w-4 h-4" />
          <span>{{ sortLabel || t('desktop.hero.sort') }}</span>
        </button>

        <button
          v-if="showBatch"
          type="button"
          class="dt-liquid-pill h-9 px-3.5 rounded-full text-[var(--text-secondary)] hover:text-[var(--text-primary)] text-[12.5px] font-medium flex items-center gap-1.5 cursor-pointer transition-all"
          @click="emit('enter-batch')"
        >
          <Icon :icon="iconChecklist" class="w-4 h-4" />
          <span>{{ t('desktop.hero.batch') }}</span>
        </button>

        <button
          v-if="showDownloadAll"
          type="button"
          class="dt-liquid-pill h-9 px-3.5 rounded-full text-[var(--text-secondary)] hover:text-[var(--text-primary)] text-[12.5px] font-medium flex items-center gap-1.5 cursor-pointer transition-all"
          @click="emit('download-all')"
        >
          <Icon :icon="iconDownload" class="w-4 h-4" />
          <span>{{ t('desktop.hero.downloadAll') }}</span>
        </button>

        <button
          v-if="showSync"
          type="button"
          class="dt-liquid-pill dt-spring-press w-9 h-9 rounded-full text-[var(--text-secondary)] hover:text-[var(--text-primary)] flex items-center justify-center cursor-pointer transition-all"
          :disabled="syncing"
          :title="t('desktop.hero.syncLatest')"
          @click="emit('manual-sync')"
        >
          <Icon :icon="iconRefresh" class="w-4 h-4" :class="{ 'animate-spin': syncing }" />
        </button>
      </div>
    </div>
  </section>
</template>

<style scoped>
@container dtstage (max-width: 640px) {
  .dt-hero-wrap {
    flex-direction: column;
    align-items: flex-start;
    gap: 16px;
  }

  .dt-hero-art {
    width: 148px;
    height: 148px;
    border-radius: 18px;
  }
}
</style>
