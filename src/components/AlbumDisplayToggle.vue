<script setup lang="ts">
import { useI18n } from '@/i18n';
import { useSettingsStore } from '@/stores/settings';

const { t } = useI18n();
const settings = useSettingsStore();
</script>

<template>
  <div class="album-display-toggle" role="group" :aria-label="t('search.albumsTab')">
    <button
      type="button"
      :class="{ 'is-on': settings.albumDisplayMode === 'grid' }"
      :aria-pressed="settings.albumDisplayMode === 'grid'"
      @click="settings.albumDisplayMode = 'grid'"
    >
      {{ t('album.displayGrid') }}
    </button>
    <button
      type="button"
      :class="{ 'is-on': settings.albumDisplayMode === 'stack' }"
      :aria-pressed="settings.albumDisplayMode === 'stack'"
      @click="settings.albumDisplayMode = 'stack'"
    >
      {{ t('album.displayStack') }}
    </button>
    <button
      type="button"
      :class="{ 'is-on': settings.albumDisplayMode === 'shelf' }"
      :aria-pressed="settings.albumDisplayMode === 'shelf'"
      @click="settings.albumDisplayMode = 'shelf'"
    >
      {{ t('album.displayShelf') }}
    </button>
  </div>
</template>

<style scoped>
.album-display-toggle {
  display: inline-flex;
  gap: 2px;
  padding: 2px;
  border-radius: 999px;
  background: var(--bg-subtle, rgb(127 127 127 / 0.16));
}
.album-display-toggle button {
  border: 0;
  border-radius: 999px;
  padding: 5px 14px;
  background: transparent;
  color: var(--text-secondary, #888);
  font-size: 12.5px;
  font-weight: 600;
  cursor: pointer;
  -webkit-tap-highlight-color: transparent;
}
.album-display-toggle button:focus-visible {
  outline: 2px solid var(--accent, #888);
  outline-offset: 1px;
}
.album-display-toggle button.is-on {
  background: var(--bg-elevated, #fff);
  color: var(--text-primary, #111);
  box-shadow: 0 1px 4px rgb(0 0 0 / 0.16);
}
</style>
