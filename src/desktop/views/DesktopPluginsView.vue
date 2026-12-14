<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { Icon } from '@iconify/vue';
import iconPuzzle from '@iconify/icons-tabler/puzzle';
import iconRefresh from '@iconify/icons-tabler/refresh';
import iconPlus from '@iconify/icons-tabler/plus';
import iconShieldCheck from '@iconify/icons-tabler/shield-check';
import iconDownload from '@iconify/icons-tabler/download';
import iconTrash from '@iconify/icons-tabler/trash';
import iconCheck from '@iconify/icons-tabler/check';
import iconTerminal2 from '@iconify/icons-tabler/terminal-2';
import iconInfoCircle from '@iconify/icons-tabler/info-circle';
import iconX from '@iconify/icons-tabler/x';
import iconPin from '@iconify/icons-tabler/pin';
import iconPinnedOff from '@iconify/icons-tabler/pinned-off';
import iconFileImport from '@iconify/icons-tabler/file-import';
import iconExternalLink from '@iconify/icons-tabler/external-link';
import { pluginVisualSurfaceStyle, resolvePluginVisual } from '@/services/plugins/pluginUiMeta';
import { usePluginsStore } from '@/stores/plugins';
import { useSettingsStore } from '@/stores/settings';
import { useUiStore } from '@/stores/ui';
import { useI18n } from '@/i18n';
import PluginPanelRenderer from '@/components/PluginPanelRenderer.vue';
import DesktopSegmentedGlider from '../components/DesktopSegmentedGlider.vue';
import {
  ensureDesktopRegistryLoaded,
  getDesktopHiddenMobileCount,
  getDesktopPluginPlatformScope,
  getDesktopVisibleInstalledPlugins,
  getDesktopVisibleRegistryPlugins,
  type DesktopRegistryPluginEntry,
} from '../desktopPlugins';

const route = useRoute();
const router = useRouter();
const plugins = usePluginsStore();
const settings = useSettingsStore();
const ui = useUiStore();
const { t } = useI18n();

type HubTab = 'installed' | 'store';
type InspectorMode = 'panel' | 'info';

const activeTab = ref<HubTab>('installed');
const selectedPluginId = ref<string>('');
const inspectorMode = ref<InspectorMode>('panel');
const addRepoOpen = ref(false);
const repoUrlInput = ref('');
const addingRepo = ref(false);
const localBundleInputRef = ref<HTMLInputElement | null>(null);
const importingBundle = ref(false);

const visibleInstalled = computed(() => getDesktopVisibleInstalledPlugins(plugins.installed));
const visibleStore = computed(() => getDesktopVisibleRegistryPlugins(plugins.registries));
const hiddenMobileCount = computed(() => getDesktopHiddenMobileCount(plugins.registries));

const tabOptions = computed(() => [
  { id: 'installed', label: `${t('desktop.ext.tabInstalled')} (${visibleInstalled.value.length})` },
  { id: 'store', label: `${t('desktop.ext.tabStore')} (${visibleStore.value.length})` },
]);

const selectedInstalled = computed(
  () => visibleInstalled.value.find((item) => item.manifest.id === selectedPluginId.value) || null,
);

const selectedStoreEntry = computed<DesktopRegistryPluginEntry | null>(
  () => visibleStore.value.find((entry) => entry.manifest.id === selectedPluginId.value) || null,
);

const selectedStatus = computed(() =>
  selectedInstalled.value ? plugins.getStatus(selectedInstalled.value.manifest.id) : null,
);

const selectedDiagnostics = computed(() =>
  selectedInstalled.value ? plugins.getDiagnostics(selectedInstalled.value.manifest.id) : null,
);

const canShowLivePanel = computed(() =>
  Boolean(selectedInstalled.value?.enabled && !plugins.safeMode && selectedStatus.value?.hasPanel),
);

const selectedWorkbenchRoute = computed(() =>
  selectedInstalled.value?.enabled && !plugins.safeMode
    ? plugins.getPluginWorkbenchRoute(selectedInstalled.value.manifest.id)
    : null,
);

function triggerLocalBundlePick() {
  localBundleInputRef.value?.click();
}

async function handleLocalBundleFileChange(ev: Event) {
  const input = ev.target as HTMLInputElement | null;
  const file = input?.files?.[0];
  if (!file) return;
  importingBundle.value = true;
  try {
    const text = await file.text();
    const ok = await plugins.installLocalPluginBundle(text);
    if (ok) {
      activeTab.value = 'installed';
      if (visibleInstalled.value.length) {
        selectedPluginId.value = visibleInstalled.value[0].manifest.id;
      }
    }
  } finally {
    importingBundle.value = false;
    if (input) input.value = '';
  }
}

watch(
  () => route.query.select,
  (sel) => {
    const id = String(sel || '').trim();
    if (id && visibleInstalled.value.some((p) => p.manifest.id === id)) {
      activeTab.value = 'installed';
      selectedPluginId.value = id;
    }
  },
  { immediate: true },
);

watch(
  [activeTab, visibleInstalled, visibleStore],
  () => {
    if (activeTab.value === 'installed') {
      if (!selectedInstalled.value && visibleInstalled.value.length) {
        selectedPluginId.value = visibleInstalled.value[0].manifest.id;
      }
    } else if (!selectedStoreEntry.value && visibleStore.value.length) {
      selectedPluginId.value = visibleStore.value[0].manifest.id;
    }
  },
  { immediate: true },
);

watch(selectedInstalled, (inst) => {
  if (!inst) return;
  const st = plugins.getStatus(inst.manifest.id);
  inspectorMode.value = inst.enabled && st?.hasPanel && !plugins.safeMode ? 'panel' : 'info';
});

function isInstalledId(id: string): boolean {
  return Boolean(plugins.getInstalledPlugin(id));
}

async function handleRefresh() {
  await plugins.refreshAllRegistries().catch(() => {});
  ui.showToast(t('common.done'));
}

async function submitAddRegistry() {
  const url = repoUrlInput.value.trim();
  if (!url || addingRepo.value) return;
  addingRepo.value = true;
  try {
    await plugins.addOrRefreshRegistry(url);
    repoUrlInput.value = '';
    addRepoOpen.value = false;
    activeTab.value = 'store';
    ui.showToast(t('common.done'));
  } catch (err: any) {
    ui.showToast(err?.message || t('playlist.actionFailed'));
  } finally {
    addingRepo.value = false;
  }
}

async function handleUninstall(id: string) {
  await plugins.uninstallPlugin(id);
  if (selectedPluginId.value === id) {
    selectedPluginId.value = visibleInstalled.value[0]?.manifest.id || '';
  }
  ui.showToast(t('common.done'));
}

onMounted(() => {
  void ensureDesktopRegistryLoaded(plugins);
});
</script>

<template>
  <div class="h-full flex flex-col overflow-hidden select-none relative" data-desktop-plugins-view>
    <div class="dt-ambient-top-glow" aria-hidden="true" />
    <!-- Frameless Editorial Header -->
    <div class="px-8 pt-6 shrink-0 relative z-10">
      <div class="max-w-[1320px] mx-auto">
        <header class="dt-page-header">
          <div class="min-w-0">
            <h1 class="dt-apple-title">{{ t('desktop.ext.title') }}</h1>
            <p class="text-[13px] text-[var(--text-secondary)] mt-1.5 mb-0">
              {{ t('desktop.ext.subtitle') }}
              <span v-if="hiddenMobileCount > 0" class="text-[var(--text-tertiary)]">
                · {{ t('desktop.ext.mobileFiltered', { count: hiddenMobileCount }) }}
              </span>
            </p>
          </div>

          <div class="flex items-center flex-wrap gap-1.5 shrink-0">
            <DesktopSegmentedGlider
              :model-value="activeTab"
              :options="tabOptions"
              @update:model-value="(val) => (activeTab = val as HubTab)"
            />

            <button type="button" class="dt-ghost-btn" @click="addRepoOpen = !addRepoOpen">
              <Icon :icon="iconPlus" class="w-4 h-4" />
              <span>{{ t('desktop.ext.addSource') }}</span>
            </button>

            <input
              ref="localBundleInputRef"
              type="file"
              accept=".json,.melune-ext.json,application/json"
              class="hidden"
              @change="handleLocalBundleFileChange"
            />
            <button
              type="button"
              class="dt-ghost-btn"
              :disabled="importingBundle"
              data-desktop-import-local-plugin
              @click="triggerLocalBundlePick"
            >
              <Icon :icon="iconFileImport" class="w-4 h-4" />
              <span>{{ importingBundle ? '匯入中…' : '匯入本地包' }}</span>
            </button>

            <button type="button" class="dt-ghost-btn" :disabled="plugins.busy" @click="handleRefresh">
              <Icon :icon="iconRefresh" class="w-4 h-4" :class="{ 'animate-spin': plugins.busy }" />
              <span>{{ t('desktop.ext.refresh') }}</span>
            </button>

            <button
              type="button"
              class="dt-ghost-btn"
              :class="plugins.safeMode ? '!text-amber-500' : ''"
              @click="plugins.setSafeMode(!plugins.safeMode)"
            >
              <Icon :icon="iconShieldCheck" class="w-4 h-4" />
              <span>{{ plugins.safeMode ? t('desktop.ext.safeModeOn') : t('desktop.ext.safeMode') }}</span>
            </button>
          </div>
        </header>

        <!-- Inline Add Custom Registry Bar -->
        <form
          v-if="addRepoOpen"
          class="py-3 border-b border-[var(--dt-hairline)] flex items-center gap-2"
          @submit.prevent="submitAddRegistry"
        >
          <input
            v-model="repoUrlInput"
            type="text"
            :placeholder="t('desktop.ext.addSourcePlaceholder')"
            class="flex-1 min-w-0 h-8.5 px-3 rounded-lg bg-[var(--dt-glass-pill-bg)] border border-[var(--dt-hairline)] focus:border-[var(--accent)] text-[12.5px] text-[var(--text-primary)] outline-none"
          />
          <button
            type="submit"
            :disabled="addingRepo || !repoUrlInput.trim()"
            class="h-8.5 px-4 rounded-lg border-0 bg-[var(--accent)] text-[var(--accent-fg)] text-[12.5px] font-semibold cursor-pointer disabled:opacity-45"
          >
            {{ t('desktop.ext.addConfirm') }}
          </button>
          <button type="button" class="dt-ghost-btn !px-2" @click="addRepoOpen = false">
            <Icon :icon="iconX" class="w-4 h-4" />
          </button>
        </form>
      </div>
    </div>

    <!-- Native 2-Pane Desktop Extension Workbench (Zero Mobile Bottom-Sheet Shell!) -->
    <div class="flex-1 min-h-0 flex overflow-hidden max-w-[1384px] w-full mx-auto px-8 pt-4 pb-6 gap-6">
      <!-- Left Master List -->
      <aside
        class="w-[300px] xl:w-[336px] shrink-0 h-full overflow-y-auto dt-scroll pr-3 border-r border-[var(--dt-hairline)] space-y-1.5"
        data-desktop-ext-list
      >
        <!-- Installed Desktop Extensions -->
        <template v-if="activeTab === 'installed'">
          <div
            v-if="!visibleInstalled.length"
            class="py-16 px-4 text-center space-y-3 text-[var(--text-secondary)]"
          >
            <Icon :icon="iconPuzzle" class="w-8 h-8 mx-auto opacity-45" />
            <div class="text-[13.5px] font-semibold text-[var(--text-primary)]">
              {{ t('desktop.ext.emptyInstalled') }}
            </div>
            <p class="text-[12px] m-0 leading-relaxed">{{ t('desktop.ext.emptyInstalledDesc') }}</p>
            <button
              type="button"
              class="h-8 px-4 rounded-lg border-0 bg-[var(--accent)] text-[var(--accent-fg)] text-[12px] font-semibold cursor-pointer"
              @click="activeTab = 'store'"
            >
              {{ t('desktop.ext.browseStore') }}
            </button>
          </div>

          <div
            v-for="item in visibleInstalled"
            :key="item.manifest.id"
            class="p-2.5 rounded-xl flex items-center gap-3 cursor-pointer transition-colors"
            :class="
              selectedPluginId === item.manifest.id
                ? 'dt-nav-active'
                : 'hover:bg-[var(--dt-hover-row)]'
            "
            data-desktop-ext-item
            @click="selectedPluginId = item.manifest.id"
          >
            <span
              class="w-9 h-9 rounded-[10px] flex items-center justify-center text-white shrink-0"
              :style="pluginVisualSurfaceStyle(resolvePluginVisual(item.manifest))"
            >
              <Icon :icon="resolvePluginVisual(item.manifest).icon" class="w-4.5 h-4.5" />
            </span>
            <div class="flex-1 min-w-0">
              <div class="text-[13px] font-semibold text-[var(--text-primary)] truncate">
                {{ item.manifest.name }}
              </div>
              <div class="text-[11px] text-[var(--text-secondary)] truncate">
                v{{ item.manifest.version }} · {{ item.manifest.tagline || item.manifest.description }}
              </div>
            </div>
            <button
              type="button"
              class="w-7 h-7 rounded-full border-0 flex items-center justify-center cursor-pointer transition-colors shrink-0"
              :class="
                settings.isDesktopPluginPinnedToSidebar(item.manifest)
                  ? 'bg-[var(--dt-selected-row)] am-accent-text'
                  : 'bg-transparent text-[var(--text-tertiary)] hover:bg-[var(--dt-hover-row)] hover:text-[var(--text-primary)]'
              "
              :title="settings.isDesktopPluginPinnedToSidebar(item.manifest) ? '從側邊欄取消固定' : '固定到側邊欄'"
              data-desktop-ext-pin-btn
              @click.stop="settings.toggleDesktopPluginSidebarPin(item.manifest)"
            >
              <Icon
                :icon="settings.isDesktopPluginPinnedToSidebar(item.manifest) ? iconPin : iconPinnedOff"
                class="w-3.5 h-3.5"
              />
            </button>
            <button
              type="button"
              class="dt-switch shrink-0"
              :class="item.enabled ? 'is-on' : ''"
              @click.stop="plugins.togglePluginEnabled(item.manifest.id)"
            >
              <span class="dt-switch-thumb" />
            </button>
          </div>
        </template>

        <!-- Filtered Desktop-Compatible Store -->
        <template v-else>
          <div v-if="plugins.defaultLoading && !visibleStore.length" class="space-y-2">
            <div v-for="i in 4" :key="i" class="h-14 rounded-xl dt-skeleton-shimmer" />
          </div>

          <div
            v-else-if="!visibleStore.length"
            class="py-16 px-4 text-center text-[12.5px] text-[var(--text-secondary)] space-y-2"
          >
            <p class="m-0">{{ t('desktop.ext.emptyStore') }}</p>
            <button type="button" class="dt-ghost-btn" @click="handleRefresh">
              <Icon :icon="iconRefresh" class="w-4 h-4" />
              <span>{{ t('desktop.ext.refresh') }}</span>
            </button>
          </div>

          <div
            v-for="entry in visibleStore"
            :key="entry.manifest.id"
            class="p-2.5 rounded-xl flex items-center gap-3 cursor-pointer transition-colors"
            :class="
              selectedPluginId === entry.manifest.id
                ? 'bg-[var(--dt-selected-row)]'
                : 'hover:bg-[var(--dt-hover-row)]'
            "
            data-desktop-store-item
            @click="selectedPluginId = entry.manifest.id"
          >
            <span
              class="w-9 h-9 rounded-[10px] flex items-center justify-center text-white shrink-0"
              :style="pluginVisualSurfaceStyle(resolvePluginVisual(entry.manifest))"
            >
              <Icon :icon="resolvePluginVisual(entry.manifest).icon" class="w-4.5 h-4.5" />
            </span>
            <div class="flex-1 min-w-0">
              <div class="flex items-center gap-1.5 min-w-0">
                <span class="text-[13px] font-semibold text-[var(--text-primary)] truncate">
                  {{ entry.manifest.name }}
                </span>
                <span
                  class="px-1.5 py-[1px] rounded text-[9.5px] font-semibold shrink-0"
                  :class="
                    getDesktopPluginPlatformScope(entry.manifest) === 'desktop-only'
                      ? 'bg-[var(--accent)]/14 am-accent-text'
                      : 'bg-[var(--dt-glass-pill-bg)] text-[var(--text-tertiary)]'
                  "
                  data-desktop-ext-scope-badge
                >
                  {{
                    getDesktopPluginPlatformScope(entry.manifest) === 'desktop-only'
                      ? t('desktop.ext.scopeDesktopOnly')
                      : t('desktop.ext.scopeCrossPlatform')
                  }}
                </span>
              </div>
              <div class="text-[11px] text-[var(--text-secondary)] truncate">
                {{ entry.manifest.tagline || entry.manifest.description }}
              </div>
            </div>
            <span
              v-if="isInstalledId(entry.manifest.id)"
              class="px-2 py-0.5 rounded-md text-[10.5px] font-semibold bg-[var(--dt-glass-pill-bg)] text-[var(--text-secondary)] shrink-0"
            >
              {{ t('desktop.ext.installedBadge') }}
            </span>
            <button
              v-else
              type="button"
              class="h-7 px-2.5 rounded-lg border-0 bg-[var(--accent)] text-[var(--accent-fg)] text-[11.5px] font-semibold cursor-pointer shrink-0"
              @click.stop="plugins.requestInstallReview(entry.manifest, entry.registryUrl, entry.registryName)"
            >
              {{ t('desktop.ext.install') }}
            </button>
          </div>
        </template>
      </aside>

      <!-- Right Native Detail & Live Extension Surface -->
      <section class="flex-1 min-w-0 h-full overflow-y-auto dt-scroll pb-10" data-desktop-ext-detail>
        <!-- Installed Selected Detail -->
        <template v-if="activeTab === 'installed' && selectedInstalled">
          <div class="flex flex-wrap items-center justify-between gap-4 pb-4 border-b border-[var(--dt-hairline)]">
            <div class="flex items-center gap-3.5 min-w-0">
              <span
                class="w-12 h-12 rounded-[14px] flex items-center justify-center text-white shrink-0 shadow-sm"
                :style="pluginVisualSurfaceStyle(resolvePluginVisual(selectedInstalled.manifest))"
              >
                <Icon :icon="resolvePluginVisual(selectedInstalled.manifest).icon" class="w-6 h-6" />
              </span>
              <div class="min-w-0">
                <div class="flex items-center gap-2">
                  <h2 class="text-[19px] font-bold text-[var(--text-primary)] m-0 truncate">
                    {{ selectedInstalled.manifest.name }}
                  </h2>
                  <span class="text-[11.5px] font-mono text-[var(--text-tertiary)]">
                    v{{ selectedInstalled.manifest.version }}
                  </span>
                </div>
                <p class="text-[12.5px] text-[var(--text-secondary)] mt-0.5 mb-0 truncate">
                  {{ selectedInstalled.manifest.author }} · {{ selectedInstalled.manifest.id }}
                </p>
              </div>
            </div>

            <div class="flex items-center flex-wrap gap-1.5">
              <button
                v-if="selectedWorkbenchRoute"
                type="button"
                class="dt-spring-press h-8 px-3.5 rounded-full border-0 bg-[var(--accent)] text-[var(--accent-fg)] text-[12px] font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                data-desktop-ext-open-workbench
                @click="router.push(selectedWorkbenchRoute)"
              >
                <Icon :icon="iconExternalLink" class="w-3.5 h-3.5" />
                <span>開啟獨立工作臺</span>
              </button>
              <button
                type="button"
                class="dt-ghost-btn"
                :class="settings.isDesktopPluginPinnedToSidebar(selectedInstalled.manifest) ? '!bg-[var(--dt-selected-row)] !am-accent-text' : ''"
                @click="settings.toggleDesktopPluginSidebarPin(selectedInstalled.manifest)"
              >
                <Icon :icon="iconPin" class="w-4 h-4" />
                <span>{{ settings.isDesktopPluginPinnedToSidebar(selectedInstalled.manifest) ? '已固定側邊欄' : '固定到側邊欄' }}</span>
              </button>
              <button
                v-if="canShowLivePanel"
                type="button"
                class="dt-ghost-btn"
                :class="inspectorMode === 'panel' ? '!bg-[var(--dt-selected-row)] !am-accent-text' : ''"
                @click="inspectorMode = 'panel'"
              >
                <Icon :icon="iconTerminal2" class="w-4 h-4" />
                <span>{{ t('desktop.ext.panelView') }}</span>
              </button>
              <button
                type="button"
                class="dt-ghost-btn"
                :class="inspectorMode === 'info' ? '!bg-[var(--dt-selected-row)] !am-accent-text' : ''"
                @click="inspectorMode = 'info'"
              >
                <Icon :icon="iconInfoCircle" class="w-4 h-4" />
                <span>{{ t('desktop.ext.detailsView') }}</span>
              </button>
              <button
                type="button"
                class="dt-ghost-btn hover:!text-[#ff3b30]"
                @click="handleUninstall(selectedInstalled.manifest.id)"
              >
                <Icon :icon="iconTrash" class="w-4 h-4" />
                <span>{{ t('desktop.ext.uninstall') }}</span>
              </button>
            </div>
          </div>

          <div v-if="inspectorMode === 'panel' && canShowLivePanel" class="pt-5">
            <PluginPanelRenderer :plugin-id="selectedInstalled.manifest.id" :full-page="false" />
          </div>

          <div v-else class="pt-5 space-y-6">
            <p class="text-[13.5px] leading-relaxed text-[var(--text-primary)] m-0">
              {{ selectedInstalled.manifest.description }}
            </p>

            <div class="space-y-2">
              <div class="text-[11.5px] font-bold uppercase tracking-wider text-[var(--text-tertiary)]">
                {{ t('desktop.ext.permissionsTitle') }}
              </div>
              <div class="flex flex-wrap gap-1.5">
                <span
                  v-for="perm in selectedInstalled.manifest.permissions"
                  :key="perm"
                  class="px-2.5 py-1 rounded-lg bg-[var(--dt-glass-pill-bg)] text-[11.5px] font-mono text-[var(--text-secondary)]"
                >
                  {{ perm }}
                </span>
              </div>
            </div>

            <div v-if="selectedDiagnostics?.logs?.length" class="space-y-2">
              <div class="text-[11.5px] font-bold uppercase tracking-wider text-[var(--text-tertiary)]">
                {{ t('desktop.ext.logsTitle') }}
              </div>
              <div class="rounded-xl bg-[var(--dt-glass-card-bg)] border border-[var(--dt-hairline)] p-3 font-mono text-[11.5px] space-y-1 max-h-[240px] overflow-y-auto dt-scroll">
                <div v-for="(log, idx) in selectedDiagnostics.logs.slice(-20)" :key="idx" class="text-[var(--text-secondary)]">
                  <span class="opacity-55 mr-2">[{{ log.level }}]</span>{{ log.message }}
                </div>
              </div>
            </div>
          </div>
        </template>

        <!-- Store Selected Preview -->
        <template v-else-if="activeTab === 'store' && selectedStoreEntry">
          <div class="flex flex-wrap items-center justify-between gap-4 pb-4 border-b border-[var(--dt-hairline)]">
            <div class="flex items-center gap-3.5 min-w-0">
              <span
                class="w-12 h-12 rounded-[14px] flex items-center justify-center text-white shrink-0 shadow-sm"
                :style="pluginVisualSurfaceStyle(resolvePluginVisual(selectedStoreEntry.manifest))"
              >
                <Icon :icon="resolvePluginVisual(selectedStoreEntry.manifest).icon" class="w-6 h-6" />
              </span>
              <div class="min-w-0">
                <div class="flex items-center gap-2">
                  <h2 class="text-[19px] font-bold text-[var(--text-primary)] m-0 truncate">
                    {{ selectedStoreEntry.manifest.name }}
                  </h2>
                  <span class="text-[11.5px] font-mono text-[var(--text-tertiary)]">
                    v{{ selectedStoreEntry.manifest.version }}
                  </span>
                </div>
                <p class="text-[12.5px] text-[var(--text-secondary)] mt-0.5 mb-0 truncate">
                  {{ selectedStoreEntry.manifest.author }} · {{ selectedStoreEntry.registryName }}
                </p>
              </div>
            </div>

            <button
              v-if="!isInstalledId(selectedStoreEntry.manifest.id)"
              type="button"
              class="dt-spring-press h-9 px-4.5 rounded-lg border-0 bg-[var(--accent)] text-[var(--accent-fg)] text-[13px] font-semibold inline-flex items-center gap-1.5 cursor-pointer"
              @click="
                plugins.requestInstallReview(
                  selectedStoreEntry.manifest,
                  selectedStoreEntry.registryUrl,
                  selectedStoreEntry.registryName,
                )
              "
            >
              <Icon :icon="iconDownload" class="w-4 h-4" />
              <span>{{ t('desktop.ext.install') }}</span>
            </button>
            <span
              v-else
              class="h-9 px-3.5 rounded-lg bg-[var(--dt-glass-pill-bg)] text-[12.5px] font-semibold text-[var(--text-secondary)] inline-flex items-center gap-1.5"
            >
              <Icon :icon="iconCheck" class="w-4 h-4 text-emerald-500" />
              <span>{{ t('desktop.ext.installedBadge') }}</span>
            </span>
          </div>

          <div class="pt-5 space-y-5">
            <p class="text-[14px] leading-relaxed text-[var(--text-primary)] m-0">
              {{ selectedStoreEntry.manifest.description }}
            </p>
            <div class="space-y-2">
              <div class="text-[11.5px] font-bold uppercase tracking-wider text-[var(--text-tertiary)]">
                {{ t('desktop.ext.permissionsTitle') }}
              </div>
              <div class="flex flex-wrap gap-1.5">
                <span
                  v-for="perm in selectedStoreEntry.manifest.permissions"
                  :key="perm"
                  class="px-2.5 py-1 rounded-lg bg-[var(--dt-glass-pill-bg)] text-[11.5px] font-mono text-[var(--text-secondary)]"
                >
                  {{ perm }}
                </span>
              </div>
            </div>
          </div>
        </template>

        <!-- Empty Right Pane -->
        <div
          v-else
          class="h-full flex flex-col items-center justify-center text-center text-[var(--text-tertiary)] gap-2"
        >
          <Icon :icon="iconPuzzle" class="w-9 h-9 opacity-40" />
          <p class="text-[13px] m-0">{{ t('desktop.ext.selectHint') }}</p>
        </div>
      </section>
    </div>
  </div>
</template>
