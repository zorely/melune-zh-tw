<script setup lang="ts">
/**
 * iTunes 設定分組（v2.8.1）：開關（預設開）、商店地區、清除快取。
 * 獨立元件掛在 SettingsTabPanel 尾部，減少與其他設定改動的衝突。
 */
import { Icon } from '@iconify/vue';
import iconMusic from '@iconify/icons-tabler/music';
import iconTrash from '@iconify/icons-tabler/trash';
import type { ItunesCountry } from '@/types/music';
import { useI18n, type I18nKey } from '@/i18n';
import { echoSystem } from '@/native/echoSystem';
import { useSettingsStore } from '@/stores/settings';
import { useUiStore } from '@/stores/ui';
import { clearItunesCache, ITUNES_COUNTRIES } from '@/services/itunes/itunesClient';

const { t } = useI18n();
const settings = useSettingsStore();
const ui = useUiStore();

const countryLabelKey: Record<ItunesCountry, I18nKey> = {
  TW: 'itunes.countryTW',
  HK: 'itunes.countryHK',
  US: 'itunes.countryUS',
  JP: 'itunes.countryJP',
};

function selectCountry(country: ItunesCountry) {
  echoSystem.haptic('selection');
  settings.itunesCountry = country;
}

function onClearCache() {
  echoSystem.haptic('light');
  clearItunesCache();
  ui.showToast(t('itunes.cacheCleared'));
}
</script>

<template>
  <section class="space-y-2" data-settings-itunes>
    <div class="flex items-center gap-2 px-1">
      <span class="w-6 h-6 rounded-[7px] bg-[#fa2d48]/12 text-[#fa2d48] inline-flex items-center justify-center shrink-0">
        <Icon :icon="iconMusic" class="w-3.5 h-3.5" />
      </span>
      <span class="text-[15px] font-bold text-[var(--text-primary)]">{{ t('itunes.settingsTitle') }}</span>
    </div>

    <div class="rounded-[20px] bg-[var(--bg-card)] border border-[var(--hairline)] divide-y divide-[var(--hairline)] overflow-hidden shadow-xs">
      <div class="px-4 py-3.5 flex items-center gap-3">
        <div class="min-w-0 flex-1">
          <div class="text-[14px] font-semibold text-[var(--text-primary)]">{{ t('itunes.settingsEnabled') }}</div>
          <div class="text-[11.5px] leading-snug text-[var(--text-secondary)] mt-0.5">{{ t('itunes.settingsDesc') }}</div>
        </div>
        <input
          v-model="settings.itunesEnabled"
          type="checkbox"
          class="ios-switch shrink-0"
          data-itunes-enabled-toggle
        />
      </div>

      <div class="px-4 py-3.5 space-y-2.5">
        <div class="text-[14px] font-semibold text-[var(--text-primary)]">{{ t('itunes.settingsCountry') }}</div>
        <div class="grid grid-cols-4 gap-1.5">
          <button
            v-for="country in ITUNES_COUNTRIES"
            :key="country"
            type="button"
            class="h-9 px-1 rounded-xl text-[12.5px] font-semibold border-0 am-tap transition-colors truncate disabled:opacity-45"
            :class="
              settings.itunesCountry === country
                ? 'am-accent-bg text-[var(--accent-fg)] shadow-xs'
                : 'bg-[var(--bg-subtle)] text-[var(--text-primary)]'
            "
            :disabled="!settings.itunesEnabled"
            :data-itunes-country="country"
            @click="selectCountry(country)"
          >
            {{ t(countryLabelKey[country]) }} {{ country }}
          </button>
        </div>
      </div>

      <button
        type="button"
        class="w-full px-4 py-3.5 bg-transparent border-0 flex items-center gap-2.5 text-left am-tap"
        data-itunes-clear-cache
        @click="onClearCache"
      >
        <span class="w-7 h-7 rounded-[8px] bg-[#ff3b30]/12 text-[#ff3b30] inline-flex items-center justify-center shrink-0">
          <Icon :icon="iconTrash" class="w-4 h-4" />
        </span>
        <span class="text-[14px] font-medium text-[var(--text-primary)]">{{ t('itunes.clearCache') }}</span>
      </button>
    </div>
  </section>
</template>
