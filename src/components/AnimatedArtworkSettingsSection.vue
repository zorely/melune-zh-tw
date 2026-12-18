<script setup lang="ts">
/**
 * Apple Music 動態封面設定分組（v2.8.1 第 19 條）：開關（預設開）、
 * 來源標示、第三方服務風險說明、快取大小與清除。
 * 獨立元件掛在 SettingsTabPanel 尾部（iTunes 分組之後）。
 */
import { onMounted, ref, watch } from 'vue';
import { Icon } from '@iconify/vue';
import iconMovie from '@iconify/icons-tabler/movie';
import iconTrash from '@iconify/icons-tabler/trash';
import { useI18n } from '@/i18n';
import { echoSystem } from '@/native/echoSystem';
import { useSettingsStore } from '@/stores/settings';
import { useUiStore } from '@/stores/ui';
import {
  animatedArtworkVersion,
  clearAnimatedArtworkCache,
  getAnimatedArtworkCacheStats,
} from '@/services/animatedArtwork/animatedArtwork';

const { t } = useI18n();
const settings = useSettingsStore();
const ui = useUiStore();

const cacheFiles = ref(0);
const cacheBytes = ref(0);

function formatBytes(bytes: number): string {
  if (!bytes) return '0 MB';
  const mb = bytes / (1024 * 1024);
  return mb >= 100 ? `${Math.round(mb)} MB` : `${mb.toFixed(1)} MB`;
}

async function refreshStats() {
  const stats = await getAnimatedArtworkCacheStats().catch(() => ({ files: 0, bytes: 0 }));
  cacheFiles.value = stats.files;
  cacheBytes.value = stats.bytes;
}

async function onClearCache() {
  echoSystem.haptic('light');
  await clearAnimatedArtworkCache();
  await refreshStats();
  ui.showToast(t('animatedArtwork.cacheCleared'));
}

onMounted(() => void refreshStats());
watch(animatedArtworkVersion, () => void refreshStats());
</script>

<template>
  <section class="space-y-2" data-settings-animated-artwork>
    <div class="flex items-center gap-2 px-1">
      <span class="w-6 h-6 rounded-[7px] bg-[#fa2d48]/12 text-[#fa2d48] inline-flex items-center justify-center shrink-0">
        <Icon :icon="iconMovie" class="w-3.5 h-3.5" />
      </span>
      <span class="text-[15px] font-bold text-[var(--text-primary)]">{{ t('animatedArtwork.settingsTitle') }}</span>
    </div>

    <div class="rounded-[20px] bg-[var(--bg-card)] border border-[var(--hairline)] divide-y divide-[var(--hairline)] overflow-hidden shadow-xs">
      <div class="px-4 py-3.5 flex items-center gap-3">
        <div class="min-w-0 flex-1">
          <div class="text-[14px] font-semibold text-[var(--text-primary)]">{{ t('animatedArtwork.settingsEnabled') }}</div>
          <div class="text-[11.5px] leading-snug text-[var(--text-secondary)] mt-0.5">{{ t('animatedArtwork.settingsDesc') }}</div>
        </div>
        <input
          v-model="settings.animatedArtworkEnabled"
          type="checkbox"
          class="ios-switch shrink-0"
          data-animated-artwork-enabled-toggle
        />
      </div>

      <div class="px-4 py-3.5 space-y-1">
        <div class="text-[12px] font-medium text-[var(--text-primary)]">{{ t('animatedArtwork.source') }}</div>
        <div class="text-[11.5px] leading-snug text-[var(--text-secondary)]">{{ t('animatedArtwork.riskNote') }}</div>
        <div class="text-[11.5px] text-[var(--text-secondary)]" data-animated-artwork-cache-stats>
          {{ t('animatedArtwork.cacheStats', { count: cacheFiles, size: formatBytes(cacheBytes) }) }}
        </div>
      </div>

      <button
        type="button"
        class="w-full px-4 py-3.5 bg-transparent border-0 flex items-center gap-2.5 text-left am-tap"
        data-animated-artwork-clear-cache
        @click="onClearCache"
      >
        <span class="w-7 h-7 rounded-[8px] bg-[#ff3b30]/12 text-[#ff3b30] inline-flex items-center justify-center shrink-0">
          <Icon :icon="iconTrash" class="w-4 h-4" />
        </span>
        <span class="text-[14px] font-medium text-[var(--text-primary)]">{{ t('animatedArtwork.clearCache') }}</span>
      </button>
    </div>
  </section>
</template>
