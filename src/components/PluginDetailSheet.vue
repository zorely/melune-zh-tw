<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { Icon } from '@iconify/vue';
import iconChevronLeft from '@iconify/icons-tabler/chevron-left';
import iconDots from '@iconify/icons-tabler/dots';
import iconMaximize from '@iconify/icons-tabler/maximize';
import iconX from '@iconify/icons-tabler/x';
import iconShare from '@iconify/icons-tabler/share-2';
import iconTrash from '@iconify/icons-tabler/trash';
import iconDatabase from '@iconify/icons-tabler/database';
import iconRefresh from '@iconify/icons-tabler/refresh';
import iconDownload from '@iconify/icons-tabler/download';
import iconShieldCheck from '@iconify/icons-tabler/shield-check';
import iconTerminal from '@iconify/icons-tabler/terminal';
import { usePluginsStore } from '@/stores/plugins';
import { useUiStore } from '@/stores/ui';
import { useI18n } from '@/i18n';
import { useDraggableSheet } from '@/composables/useDraggableSheet';
import { echoSystem } from '@/native/echoSystem';
import { PLUGIN_PERMISSION_META, pluginVisualSurfaceStyle, resolvePluginVisual } from '@/services/plugins/pluginUiMeta';
import { pluginDescriptionText } from '@/services/plugins/pluginDisplayText';
import PluginPanelRenderer from './PluginPanelRenderer.vue';
import MobileConnectPanel from './MobileConnectPanel.vue';

const plugins = usePluginsStore();
const ui = useUiStore();
const { t, effectiveLocale } = useI18n();

const bodyScrollRef = ref<HTMLElement | null>(null);
const confirmClear = ref(false);
const clearingData = ref(false);
const diagTick = ref(0);

const plugin = computed(() => plugins.detailPlugin);
const isOpen = computed(() => Boolean(plugin.value));
const isManageMode = computed(() => plugins.detailMode === 'manage');
const visual = computed(() => (plugin.value ? resolvePluginVisual(plugin.value.manifest) : null));
const availableUpdate = computed(() =>
  plugin.value ? plugins.getAvailableUpdate(plugin.value.manifest.id) : null,
);
const checkingThis = computed(
  () => Boolean(plugin.value && plugins.checkingSinglePluginId === plugin.value.manifest.id),
);
const diagnostics = computed(() => {
  void diagTick.value;
  if (!plugin.value) return null;
  return plugins.getDiagnostics(plugin.value.manifest.id);
});
const pinned = computed(() => (plugin.value ? plugins.isPinned(plugin.value.manifest.id) : false));
const libraryPinned = computed(() => (plugin.value ? plugins.isLibraryPinned(plugin.value.manifest.id) : false));
const isPagePresentation = computed(() =>
  plugin.value ? plugins.resolvePluginPresentation(plugin.value.manifest.id) === 'page' : false,
);
const isDeviceConnectPlugin = computed(() =>
  Boolean(plugin.value && plugins.hasPluginCapability(plugin.value.manifest.id, 'device.connect')),
);
const canPinToLibrary = computed(() => {
  if (!plugin.value) return false;
  if (isPagePresentation.value || isDeviceConnectPlugin.value) return true;
  return Boolean(diagnostics.value?.hasPanel || plugins.getStatus(plugin.value.manifest.id).hasPanel);
});
const canLaunchPlugin = computed(() => {
  if (!plugin.value) return false;
  return (
    plugins.isPluginActive(plugin.value.manifest.id) &&
    Boolean(isDeviceConnectPlugin.value || diagnostics.value?.hasPanel || plugins.getStatus(plugin.value.manifest.id).hasPanel)
  );
});

const capabilitySummary = computed(() => {
  const d = diagnostics.value;
  if (!d) return '--';
  const tags: string[] = [];
  if (d.hasPanel) tags.push('面板');
  if (d.hasAudioResolver) tags.push('音源');
  if (d.hasVocalRemover) tags.push('人聲消除 DSP');
  if (d.hasMediaDownloader) tags.push('歌曲下載');
  if (d.hasLandscapeStage) tags.push('橫屏舞台');
  if (d.hasLyricStyle) tags.push('歌詞樣式');
  if (d.hasLyricFilter) tags.push('歌詞');
  if (d.hasLaunchHook) tags.push('生命週期');
  return tags.length ? tags.join(' · ') : '已就緒';
});

const dragSheet = useDraggableSheet({
  scrollElRef: bodyScrollRef,
  onDismiss: () => {
    plugins.closePluginDetail();
  },
});

watch(
  () => [plugins.detailPluginId, plugins.detailMode] as const,
  ([id]) => {
    confirmClear.value = false;
    if (id) {
      dragSheet.reset();
      diagTick.value += 1;
    }
  },
);

function formatLogTime(ts: number): string {
  const d = new Date(ts);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

async function handleTogglePin() {
  if (!plugin.value) return;
  echoSystem.haptic('selection');
  const next = await plugins.togglePinPlugin(plugin.value.manifest.id);
  ui.showToast(next ? '已固定到首頁快捷直達' : '已從首頁快捷區移除');
}

async function handleToggleLibraryPin() {
  if (!plugin.value) return;
  echoSystem.haptic('selection');
  const next = await plugins.toggleLibraryPinPlugin(plugin.value.manifest.id);
  ui.showToast(next ? '已在資料庫顯示快捷膠囊' : '已從資料庫隱藏');
}

function handleOpenManageFromPanel() {
  if (!plugin.value) return;
  echoSystem.haptic('light');
  plugins.openPluginManage(plugin.value.manifest.id, true);
}

function handleBackToPanel() {
  if (!plugin.value) return;
  echoSystem.haptic('light');
  plugins.detailCanReturnToPanel = false;
  plugins.detailMode = 'panel';
}

function handleLaunchFromManage() {
  if (!plugin.value) return;
  echoSystem.haptic('light');
  plugins.openPlugin(plugin.value.manifest.id);
}

async function handleSingleUpdateAction() {
  if (!plugin.value || checkingThis.value) return;
  echoSystem.haptic('light');
  if (availableUpdate.value) {
    plugins.requestInstallReview(
      availableUpdate.value.manifest,
      availableUpdate.value.registryUrl,
      availableUpdate.value.registryName,
    );
    return;
  }
  try {
    const res = await plugins.checkSinglePluginUpdate(plugin.value.manifest.id);
    if (res.hasUpdate && res.update) {
      plugins.requestInstallReview(res.update.manifest, res.update.registryUrl, res.update.registryName);
    } else {
      ui.showToast(`「${plugin.value.manifest.name}」已是最新版本`);
    }
  } catch (err: any) {
    ui.showToast(err?.message || '檢查外掛更新失敗', 3000);
  }
}

async function handleClearData() {
  if (!plugin.value || clearingData.value) return;
  if (!confirmClear.value) {
    echoSystem.haptic('light');
    confirmClear.value = true;
    return;
  }
  clearingData.value = true;
  try {
    const removed = await plugins.clearPluginStorage(plugin.value.manifest.id);
    confirmClear.value = false;
    diagTick.value += 1;
    echoSystem.haptic('success');
    ui.showToast(`已清空 ${removed} 條外掛獨立資料`);
  } finally {
    clearingData.value = false;
  }
}

async function handleUninstall() {
  if (!plugin.value) return;
  echoSystem.haptic('medium');
  const name = plugin.value.manifest.name;
  await plugins.uninstallPlugin(plugin.value.manifest.id);
  ui.showToast(`已解除安裝「${name}」`);
}
</script>

<template>
  <Transition name="lg-modal" appear>
    <div
      v-if="isOpen && plugin && visual"
      class="fixed inset-0 z-[92] flex flex-col justify-end lg-scrim"
      @click="plugins.closePluginDetail()"
    >
      <div class="lg-sheet-slide items-center" @click.stop>
        <div
          :ref="dragSheet.setSheetEl"
          class="lg-sheet-panel lg-sheet-wide w-full h-[80vh] max-h-[80vh] rounded-t-[28px] shadow-2xl flex flex-col overflow-hidden"
          :style="dragSheet.sheetStyle.value"
          :data-plugin-sheet-mode="plugins.detailMode"
          data-plugin-detail-sheet
        >
        <!-- Drag Handle + Mode-Scoped Header -->
        <div
          class="shrink-0 am-hairline-b"
          @touchstart.passive="dragSheet.onHandleTouchStart"
          @touchmove="dragSheet.onHandleTouchMove"
          @touchend.passive="dragSheet.onHandleTouchEnd"
          @touchcancel.passive="dragSheet.onHandleTouchEnd"
        >
          <div class="pt-3 pb-1.5 flex justify-center">
            <div class="w-10 h-1 rounded-full bg-[var(--text-tertiary)] opacity-40" />
          </div>

          <div class="px-4 pt-1 pb-3 space-y-2.5">
            <div class="flex items-center gap-2.5">
              <!-- Back button only when entering manage from interactive panel -->
              <button
                v-if="isManageMode && plugins.detailCanReturnToPanel"
                type="button"
                class="h-9 pl-1.5 pr-2.5 rounded-full bg-[var(--bg-subtle)] border-0 inline-flex items-center gap-0.5 text-[13.5px] font-semibold am-accent-text shrink-0 am-tap"
                data-plugin-sheet-back-to-panel
                @click="handleBackToPanel"
              >
                <Icon :icon="iconChevronLeft" class="w-4.5 h-4.5" />
                <span>{{ t('common.back') }}</span>
              </button>

              <div
                class="w-10 h-10 rounded-[14px] flex items-center justify-center text-white shadow-sm shrink-0"
                :style="pluginVisualSurfaceStyle(visual)"
              >
                <Icon :icon="visual.icon" class="w-5 h-5" />
              </div>

              <div class="min-w-0 flex-1">
                <div class="flex items-center gap-1.5 min-w-0">
                  <h2 class="text-[17px] font-bold text-[var(--text-primary)] truncate m-0">
                    {{ plugin.manifest.name }}
                  </h2>
                  <span
                    v-if="isManageMode || plugins.developerMode"
                    class="px-1.5 py-0.5 rounded-md bg-[var(--bg-subtle)] text-[10.5px] font-semibold text-[var(--text-secondary)] shrink-0 tabular-nums"
                  >
                    v{{ plugin.manifest.version }}
                  </span>
                </div>
                <div class="text-[12px] text-[var(--text-secondary)] truncate mt-0.5">
                  {{
                    isManageMode && plugins.developerMode
                      ? plugin.manifest.author
                      : pluginDescriptionText(plugin.manifest, effectiveLocale)
                  }}
                </div>
              </div>

              <!-- PANEL MODE HEADER ACTIONS: clean Manage (...) + Close (X) ONLY -->
              <template v-if="!isManageMode">
                <button
                  type="button"
                  class="w-9 h-9 rounded-full bg-[var(--bg-subtle)] border-0 flex items-center justify-center text-[var(--text-secondary)] shrink-0 am-tap"
                  aria-label="外掛管理"
                  data-plugin-sheet-manage-btn
                  @click="handleOpenManageFromPanel"
                >
                  <Icon :icon="iconDots" class="w-4.5 h-4.5" />
                </button>
              </template>

              <!-- MANAGE MODE HEADER ACTIONS: Global Enable Switch -->
              <template v-else>
                <input
                  :checked="plugin.enabled && !plugins.safeMode"
                  :disabled="plugins.safeMode"
                  type="checkbox"
                  class="ios-switch shrink-0"
                  @change="echoSystem.haptic('selection'); plugins.togglePluginEnabled(plugin.manifest.id)"
                />
              </template>

              <button
                type="button"
                class="w-9 h-9 rounded-full bg-[var(--bg-subtle)] border-0 flex items-center justify-center text-[var(--text-secondary)] shrink-0 am-tap"
                :aria-label="t('common.close')"
                @click="plugins.closePluginDetail()"
              >
                <Icon :icon="iconX" class="w-4.5 h-4.5" />
              </button>
            </div>

            <!-- Independent OTA Update Banner when a new plugin version is ready -->
            <div
              v-if="availableUpdate"
              class="rounded-2xl bg-[var(--bg-card)] px-3.5 py-2.5 flex items-center justify-between gap-2.5 shadow-xs"
            >
              <div class="min-w-0">
                <div class="text-[12.5px] font-bold text-[var(--text-primary)]">
                  {{ availableUpdate.isHotfixSameVersion ? '發現熱修復更新' : `發現新版 v${availableUpdate.manifest.version}` }}
                </div>
                <div class="text-[11px] text-[var(--text-secondary)] truncate">
                  獨立熱更新 · 無需升級軟體，資料無損保留
                </div>
              </div>
              <button
                type="button"
                class="h-8 px-3.5 rounded-full am-accent-bg text-[var(--accent-fg)] text-[12px] font-semibold border-0 inline-flex items-center gap-1 shrink-0 am-tap"
                @click="handleSingleUpdateAction"
              >
                <Icon :icon="iconDownload" class="w-3.5 h-3.5" />
                <span>{{ t('plugins.btnUpdate') }}</span>
              </button>
            </div>
          </div>
        </div>

        <!-- Dedicated Parallax Pane Host for Device Connect Plugin -->
        <div
          v-if="!isManageMode && isDeviceConnectPlugin && plugin.enabled && !plugins.safeMode"
          class="flex-1 min-h-0 flex flex-col overflow-hidden"
          @touchstart.passive="dragSheet.onBodyTouchStart"
          @touchmove="dragSheet.onBodyTouchMove"
          @touchend.passive="dragSheet.onBodyTouchEnd"
          @touchcancel.passive="dragSheet.onBodyTouchEnd"
        >
          <MobileConnectPanel
            :active="isOpen && !isManageMode"
            @active-scroll-el="(el) => { bodyScrollRef = el; }"
            @close="plugins.closePluginDetail()"
          />
        </div>

        <!-- Scrollable Sheet Body -->
        <div
          v-else
          ref="bodyScrollRef"
          class="flex-1 min-h-0 am-scroll px-4 pt-3.5 pb-[calc(var(--safe-bottom)+28px)] space-y-3.5"
          @touchstart.passive="dragSheet.onBodyTouchStart"
          @touchmove="dragSheet.onBodyTouchMove"
          @touchend.passive="dragSheet.onBodyTouchEnd"
          @touchcancel.passive="dragSheet.onBodyTouchEnd"
        >
          <!-- CONTAINER 1: PURE INTERACTIVE LIGHT-SHEET PANEL (ZERO management footer!) -->
          <template v-if="!isManageMode">
            <div
              v-if="plugins.safeMode || !plugin.enabled"
              class="rounded-[22px] bg-[var(--bg-card)] p-5 text-center shadow-xs space-y-2.5"
            >
              <div class="text-[14.5px] font-bold text-[var(--text-primary)]">
                {{ plugins.safeMode ? t('plugins.pausedSafeMode') : t('plugins.disabledState') }}
              </div>
              <p class="text-[12.5px] text-[var(--text-secondary)] m-0">
                點擊右上角「···」即可啟用或管理本外掛。
              </p>
            </div>
            <PluginPanelRenderer v-else :plugin-id="plugin.manifest.id" />
          </template>

          <!-- CONTAINER 2: DEDICATED MANAGEMENT DRAWER (NEVER mounts heavy PluginPanelRenderer!) -->
          <template v-else>
            <!-- Direct launch CTA when plugin owns a full-screen page or sheet panel -->
            <button
              v-if="canLaunchPlugin"
              type="button"
              class="w-full h-11 rounded-full am-accent-bg text-[var(--accent-fg)] text-[14px] font-semibold border-0 inline-flex items-center justify-center gap-2 shadow-xs am-tap"
              data-plugin-sheet-open-page-btn
              @click="handleLaunchFromManage"
            >
              <Icon v-if="isPagePresentation" :icon="iconMaximize" class="w-4 h-4" />
              <span>{{ isPagePresentation ? t('plugins.openFullPage') : t('plugins.detailTabPanel') }}</span>
            </button>

            <!-- Plain-Language Consumer Management Card -->
            <section
              class="rounded-[22px] bg-[var(--bg-card)] p-4 shadow-xs space-y-3"
              data-plugin-simple-actions
            >
              <label class="flex items-center justify-between gap-3 cursor-pointer">
                <div class="min-w-0 flex-1">
                  <div class="text-[14.5px] font-medium text-[var(--text-primary)]">{{ t('plugins.pinHomeLabel') }}</div>
                  <div class="text-[11.5px] text-[var(--text-secondary)] mt-0.5 leading-snug">
                    {{ t('plugins.pinHomeSub') }}
                  </div>
                </div>
                <input
                  :checked="pinned"
                  type="checkbox"
                  class="ios-switch shrink-0"
                  @change="handleTogglePin"
                />
              </label>

              <label
                v-if="canPinToLibrary"
                class="pt-3 am-hairline-t flex items-center justify-between gap-3 cursor-pointer"
              >
                <div class="min-w-0 flex-1">
                  <div class="text-[14.5px] font-medium text-[var(--text-primary)]">{{ t('plugins.pinLibraryLabel') }}</div>
                  <div class="text-[11.5px] text-[var(--text-secondary)] mt-0.5 leading-snug">
                    {{ t('plugins.pinLibrarySub') }}
                  </div>
                </div>
                <input
                  :checked="libraryPinned"
                  type="checkbox"
                  class="ios-switch shrink-0"
                  data-plugin-pin-library-switch
                  @change="handleToggleLibraryPin"
                />
              </label>

              <div class="pt-3 am-hairline-t grid grid-cols-2 gap-2.5">
                <button
                  type="button"
                  class="h-10 rounded-full text-[13px] font-semibold border-0 inline-flex items-center justify-center gap-1.5 am-tap"
                  :class="
                    availableUpdate
                      ? 'am-accent-bg text-[var(--accent-fg)] shadow-xs'
                      : 'bg-[var(--bg-subtle)] text-[var(--text-primary)]'
                  "
                  :disabled="checkingThis"
                  @click="handleSingleUpdateAction"
                >
                  <Icon
                    :icon="availableUpdate ? iconDownload : iconRefresh"
                    class="w-4 h-4"
                    :class="{ 'animate-spin': checkingThis }"
                  />
                  <span>
                    {{
                      checkingThis
                        ? '檢查中…'
                        : availableUpdate
                          ? t('plugins.installUpdateNow')
                          : t('plugins.checkSingleUpdate')
                    }}
                  </span>
                </button>

                <button
                  v-if="!plugins.isBuiltinPluginId(plugin.manifest.id)"
                  type="button"
                  class="h-10 rounded-full text-[#ff3b30] text-[13px] font-semibold border-0 inline-flex items-center justify-center gap-1.5 am-tap"
                  style="background-color: rgba(255, 59, 48, 0.12);"
                  @click="handleUninstall"
                >
                  <Icon :icon="iconTrash" class="w-4 h-4" />
                  <span>{{ t('plugins.uninstallExt') }}</span>
                </button>
              </div>
            </section>

            <!-- Developer Mode Diagnostics, Logs, Permissions & Data Tools -->
            <template v-if="plugins.developerMode && diagnostics">
              <section class="space-y-2">
                <div class="text-[12px] font-semibold uppercase tracking-wide text-[var(--text-secondary)] px-2">
                  {{ t('plugins.diagOverview') }}
                </div>
                <div class="rounded-[22px] bg-[var(--bg-card)] p-4 shadow-xs space-y-3">
                  <div class="grid grid-cols-2 gap-2">
                    <div class="rounded-2xl bg-[var(--bg-subtle)] px-3 py-2.5">
                      <div class="text-[11px] text-[var(--text-secondary)]">執行狀態</div>
                      <div
                        class="text-[13.5px] font-bold mt-0.5"
                        :class="diagnostics.loaded ? 'text-[var(--tone-success-fg)]' : 'text-[var(--text-secondary)]'"
                      >
                        {{ diagnostics.loaded ? '沙箱執行中' : plugins.safeMode ? '安全模式暫停' : '未啟用' }}
                      </div>
                    </div>
                    <div class="rounded-2xl bg-[var(--bg-subtle)] px-3 py-2.5">
                      <div class="text-[11px] text-[var(--text-secondary)]">初始化耗時</div>
                      <div class="text-[13.5px] font-bold text-[var(--text-primary)] mt-0.5 tabular-nums">
                        {{ diagnostics.loadDurationMs }} ms
                      </div>
                    </div>
                    <div class="rounded-2xl bg-[var(--bg-subtle)] px-3 py-2.5">
                      <div class="text-[11px] text-[var(--text-secondary)]">已掛載能力</div>
                      <div class="text-[13px] font-bold text-[var(--text-primary)] mt-0.5 truncate">
                        {{ capabilitySummary }}
                      </div>
                    </div>
                    <div class="rounded-2xl bg-[var(--bg-subtle)] px-3 py-2.5">
                      <div class="text-[11px] text-[var(--text-secondary)]">SHA-256 指紋</div>
                      <div class="text-[12px] font-mono font-semibold text-[var(--text-primary)] mt-0.5 truncate">
                        {{ plugin.manifest.sha256.slice(0, 12) }}…
                      </div>
                    </div>
                  </div>
                </div>
              </section>

              <section class="space-y-2">
                <div class="flex items-center justify-between px-2">
                  <span class="text-[12px] font-semibold uppercase tracking-wide text-[var(--text-secondary)] inline-flex items-center gap-1">
                    <Icon :icon="iconTerminal" class="w-3.5 h-3.5" />
                    <span>{{ t('plugins.diagLogs', { count: diagnostics.logs.length }) }}</span>
                  </span>
                  <button
                    type="button"
                    class="text-[11.5px] font-semibold am-accent-text bg-transparent border-0 inline-flex items-center gap-1 am-tap"
                    @click="echoSystem.haptic('light'); diagTick += 1"
                  >
                    <Icon :icon="iconRefresh" class="w-3.5 h-3.5" />
                    <span>重新整理</span>
                  </button>
                </div>

                <div class="rounded-[22px] bg-[var(--bg-card)] p-3.5 shadow-xs">
                  <div
                    v-if="diagnostics.logs.length"
                    class="space-y-1.5 max-h-52 am-scroll font-mono text-[11px] leading-snug"
                  >
                    <div
                      v-for="(entry, li) in [...diagnostics.logs].reverse()"
                      :key="`${entry.ts}-${li}`"
                      class="flex items-start gap-2 px-2 py-1 rounded-lg bg-[var(--bg-subtle)]"
                    >
                      <span class="text-[var(--text-tertiary)] shrink-0 tabular-nums">{{ formatLogTime(entry.ts) }}</span>
                      <span
                        class="w-1.5 h-1.5 rounded-full mt-1.5 shrink-0"
                        :class="
                          entry.level === 'error'
                            ? 'bg-[#ff3b30]'
                            : entry.level === 'warn'
                              ? 'bg-[#ff9500]'
                              : 'bg-[#34c759]'
                        "
                      />
                      <span class="text-[var(--text-primary)] break-all">{{ entry.message }}</span>
                    </div>
                  </div>
                  <div v-else class="py-4 text-center text-[12px] text-[var(--text-tertiary)]">
                    暫無執行日誌
                  </div>
                </div>
              </section>

              <section class="space-y-2">
                <div class="text-[12px] font-semibold uppercase tracking-wide text-[var(--text-secondary)] px-2 inline-flex items-center gap-1">
                  <Icon :icon="iconShieldCheck" class="w-3.5 h-3.5 text-[#34c759]" />
                  <span>{{ t('plugins.permissionsTitle', { count: plugin.manifest.permissions.length }) }}</span>
                </div>
                <div class="rounded-[22px] bg-[var(--bg-card)] divide-y divide-[var(--hairline)] overflow-hidden shadow-xs">
                  <div
                    v-for="perm in plugin.manifest.permissions"
                    :key="perm"
                    class="px-4 py-2.5"
                  >
                    <div class="text-[13px] font-semibold text-[var(--text-primary)]">
                      {{ PLUGIN_PERMISSION_META[perm]?.label || perm }}
                    </div>
                    <div class="text-[11.5px] text-[var(--text-secondary)] mt-0.5 leading-snug">
                      {{ PLUGIN_PERMISSION_META[perm]?.desc || perm }}
                    </div>
                  </div>
                </div>
              </section>

              <section class="rounded-[22px] bg-[var(--bg-card)] p-4 shadow-xs space-y-2.5">
                <button
                  v-if="plugin.registryUrl"
                  type="button"
                  class="w-full h-10 rounded-full bg-[var(--bg-subtle)] text-[var(--text-primary)] text-[13px] font-semibold border-0 inline-flex items-center justify-center gap-1.5 am-tap"
                  @click="plugins.copyShareLink(plugin.registryUrl, plugin.manifest.id)"
                >
                  <Icon :icon="iconShare" class="w-4 h-4 am-accent-text" />
                  <span>{{ t('plugins.shareMeluneLink') }}</span>
                </button>

                <button
                  type="button"
                  class="w-full h-10 rounded-full text-[13px] font-semibold border-0 inline-flex items-center justify-center gap-1.5 am-tap"
                  :class="
                    confirmClear
                      ? 'bg-[#ff9500] text-white'
                      : 'bg-[var(--bg-subtle)] text-[var(--text-primary)]'
                  "
                  :disabled="clearingData"
                  @click="handleClearData"
                >
                  <Icon :icon="iconDatabase" class="w-4 h-4" />
                  <span>
                    {{
                      clearingData
                        ? '正在清空…'
                        : confirmClear
                          ? t('plugins.confirmClearData')
                          : t('plugins.clearData')
                    }}
                  </span>
                </button>
              </section>
            </template>
          </template>
        </div>
        </div>
      </div>
    </div>
  </Transition>
</template>
