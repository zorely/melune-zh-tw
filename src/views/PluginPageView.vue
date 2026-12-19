<script setup lang="ts">
import { computed, onMounted, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { Icon } from '@iconify/vue';
import iconChevronLeft from '@iconify/icons-tabler/chevron-left';
import iconDots from '@iconify/icons-tabler/dots';
import iconPuzzle from '@iconify/icons-tabler/puzzle';
import iconSettings from '@iconify/icons-tabler/settings';
import { usePluginsStore } from '@/stores/plugins';
import { useI18n } from '@/i18n';
import { useCollapsingTitle } from '@/composables/useCollapsingTitle';
import { echoSystem } from '@/native/echoSystem';
import { isDesktopUiMode } from '@/platform/runtime';
import { pluginVisualSurfaceStyle, resolvePluginVisual } from '@/services/plugins/pluginUiMeta';
import PluginPanelRenderer from '@/components/PluginPanelRenderer.vue';

const route = useRoute();
const router = useRouter();
const plugins = usePluginsStore();
const { t } = useI18n();
const { headerGlassActive, onScroll } = useCollapsingTitle();
const isDesktop = computed(() => isDesktopUiMode());

const pluginId = computed(() => decodeURIComponent(String(route.params.id || '')).trim());
const installedPlugin = computed(() => plugins.getInstalledPlugin(pluginId.value));
const visual = computed(() => (installedPlugin.value ? resolvePluginVisual(installedPlugin.value.manifest) : null));
const isActivePlugin = computed(() => plugins.isPluginActive(pluginId.value));
const pageTitle = computed(() => installedPlugin.value?.manifest.name || pluginId.value || '擴充套件');

onMounted(() => {
  // 本地音樂原套件未安裝時進內建曲庫頁；已安裝則顯示原套件面板。
  if (pluginId.value === 'melune-local-music' && !installedPlugin.value) {
    void router.replace('/local-music');
  }
});

watch(
  pluginId,
  (id) => {
    if (id && plugins.isPluginActive(id)) {
      plugins.activePanelPluginId = id;
    }
  },
  { immediate: true },
);

function handleBack() {
  echoSystem.haptic('light');
  if (typeof window !== 'undefined' && window.history.length > 1) {
    router.back();
  } else if (isDesktop.value) {
    void router.replace('/desktop/plugins');
  } else {
    void router.replace('/library');
  }
}

function openManageSheet() {
  if (!pluginId.value) return;
  echoSystem.haptic('light');
  plugins.openPluginManage(pluginId.value);
}
</script>

<template>
  <div class="h-full flex flex-col relative" data-plugin-full-page>
    <!-- Mobile Navigation Header (Never shown on PC Desktop!) -->
    <header v-if="!isDesktop" class="sticky-bar" :class="{ 'sticky-glass': headerGlassActive }">
      <div class="h-11 px-3 flex items-center justify-between gap-2">
        <button
          type="button"
          class="min-h-[44px] min-w-[68px] flex items-center gap-0.5 text-[16px] font-medium am-accent-text bg-transparent border-0 px-1 am-tap shrink-0"
          data-plugin-page-back-btn
          @click="handleBack"
        >
          <Icon :icon="iconChevronLeft" class="w-6 h-6 shrink-0" />
          <span>{{ t('common.back') }}</span>
        </button>

        <span
          class="flex-1 text-center text-[16.5px] font-semibold text-[var(--text-primary)] truncate pointer-events-none"
          data-plugin-page-title
        >
          {{ pageTitle }}
        </span>

        <button
          v-if="installedPlugin"
          type="button"
          class="min-w-[44px] min-h-[44px] rounded-full flex items-center justify-end bg-transparent border-0 pr-1 text-[var(--text-secondary)] am-tap shrink-0"
          aria-label="管理擴充套件"
          data-plugin-page-manage-btn
          @click="openManageSheet"
        >
          <Icon :icon="iconDots" class="w-5 h-5" />
        </button>
        <div v-else class="min-w-[44px] shrink-0" />
      </div>
    </header>

    <div
      class="flex-1"
      :class="
        isDesktop
          ? 'overflow-y-auto dt-scroll px-8 pt-6 pb-28'
          : 'am-scroll px-4 pt-[calc(var(--safe-top)+52px)] pb-48'
      "
      @scroll.passive="onScroll"
    >
      <div :class="isDesktop ? 'max-w-[1040px] mx-auto space-y-5' : ''">
        <!-- Apple macOS Tahoe Native PC Plugin Workbench Header -->
        <header
          v-if="isDesktop"
          class="flex items-center justify-between gap-4 pb-4 border-b border-[var(--hairline)]"
        >
          <div class="flex items-center gap-3.5 min-w-0">
            <div
              v-if="visual"
              class="w-11 h-11 rounded-[14px] flex items-center justify-center text-white shrink-0 shadow-sm"
              :style="pluginVisualSurfaceStyle(visual)"
            >
              <Icon :icon="visual.icon" class="w-5.5 h-5.5" />
            </div>
            <div class="min-w-0">
              <div class="flex items-center gap-2">
                <div
                  role="heading"
                  aria-level="1"
                  class="text-[22px] font-bold tracking-tight text-[var(--text-primary)] truncate m-0"
                  data-plugin-page-title
                >
                  {{ pageTitle }}
                </div>
                <span
                  v-if="installedPlugin"
                  class="px-2 py-0.5 rounded-full text-[10.5px] font-semibold bg-[var(--bg-subtle)] text-[var(--text-secondary)]"
                >
                  v{{ installedPlugin.manifest.version }}
                </span>
                <span
                  v-if="installedPlugin?.manifest.platforms?.includes('desktop')"
                  class="px-2 py-0.5 rounded-full text-[10.5px] font-semibold pt-tone-success"
                >
                  {{ t('desktop.plugins.desktopBadge') }}
                </span>
              </div>
              <p
                v-if="installedPlugin?.manifest.tagline || installedPlugin?.manifest.description"
                class="text-[12.5px] text-[var(--text-secondary)] truncate mt-0.5 mb-0"
              >
                {{ installedPlugin.manifest.tagline || installedPlugin.manifest.description }}
              </p>
            </div>
          </div>

          <button
            v-if="installedPlugin"
            type="button"
            class="h-8.5 px-3.5 rounded-full border border-[var(--hairline)] bg-[var(--bg-card)] hover:bg-[var(--dt-hover-row)] text-[12.5px] font-semibold text-[var(--text-primary)] inline-flex items-center gap-1.5 cursor-pointer transition-colors shrink-0"
            data-plugin-page-manage-btn
            @click="openManageSheet"
          >
            <Icon :icon="iconSettings" class="w-4 h-4 am-accent-text" />
            <span>{{ t('desktop.nav.settings') }}</span>
          </button>
        </header>

        <PluginPanelRenderer v-if="isActivePlugin" :plugin-id="pluginId" :full-page="true" />

        <div
          v-else
          class="rounded-[22px] bg-[var(--bg-card)] p-6 text-center space-y-3 shadow-xs mt-4 border border-[var(--hairline)]"
        >
          <Icon :icon="iconPuzzle" class="w-10 h-10 text-[var(--text-tertiary)] mx-auto" />
          <div class="text-[15px] font-semibold text-[var(--text-primary)]">擴充套件未啟用或未安裝</div>
          <button
            type="button"
            class="h-9.5 px-4.5 rounded-full am-accent-bg text-[var(--accent-fg)] text-[13px] font-semibold border-0 am-tap cursor-pointer"
            @click="handleBack"
          >
            {{ t('common.back') }}
          </button>
        </div>
      </div>
    </div>
  </div>
</template>
