<script setup lang="ts">
import { onMounted, onUnmounted, ref } from 'vue';
import { Icon } from '@iconify/vue';
import iconX from '@iconify/icons-tabler/x';
import iconLink from '@iconify/icons-tabler/link';
import iconCheck from '@iconify/icons-tabler/check';
import { kugouApi } from '@/services/kugou/kugouEngine';
import { useAccountsStore } from '@/stores/accounts';
import { usePlaylistsStore } from '@/stores/playlists';
import { useUiStore } from '@/stores/ui';
import { useI18n } from '@/i18n';
import { useDesktopStore } from '../desktopState';

const desktop = useDesktopStore();
const accounts = useAccountsStore();
const playlistsStore = usePlaylistsStore();
const ui = useUiStore();
const { t } = useI18n();

const shareUrl = ref('');
const sourcePlatform = ref<number>(1);
const submitting = ref(false);
const resultMsg = ref('');
const resultOk = ref(false);

const sourceOptions = [
  { id: 1, label: '網易雲音樂' },
  { id: 2, label: 'QQ 音樂' },
  { id: 3, label: '酷狗 / 通用外鏈' },
];

async function submitImport() {
  if (!accounts.isLoggedIn) {
    ui.loginModalOpen = true;
    return;
  }
  const url = shareUrl.value.trim();
  if (!url || submitting.value) return;
  submitting.value = true;
  resultMsg.value = '';
  resultOk.value = false;
  try {
    const res = await kugouApi.importExternalPlaylist({ url, source: sourcePlatform.value });
    resultOk.value = res.ok;
    resultMsg.value = res.message;
    if (res.ok) {
      shareUrl.value = '';
      await playlistsStore.fetchPlaylists(true).catch(() => {});
      ui.showToast(res.message || t('common.done'));
    }
  } catch (err: any) {
    resultMsg.value = err?.message || t('playlist.actionFailed');
  } finally {
    submitting.value = false;
  }
}

const popoverCardRef = ref<HTMLElement | null>(null);

function onWindowMouseDown(e: MouseEvent) {
  if (!desktop.importModalOpen) return;
  const target = e.target as Node | null;
  if (popoverCardRef.value && target && !popoverCardRef.value.contains(target)) {
    const trigger = document.querySelector('[data-sidebar-import-playlist-btn]');
    if (trigger && trigger.contains(target)) return;
    desktop.closeImportModal();
  }
}

onMounted(() => {
  document.addEventListener('mousedown', onWindowMouseDown);
});

onUnmounted(() => {
  document.removeEventListener('mousedown', onWindowMouseDown);
});
</script>

<template>
  <Transition name="dt-popover">
    <div
      v-if="desktop.importModalOpen"
      ref="popoverCardRef"
      class="dt-popover fixed bottom-[88px] z-[112] w-[420px] max-w-[calc(100vw-32px)] rounded-[22px] p-5 space-y-3.5 shadow-2xl select-none"
      :style="{ left: desktop.sidebarCollapsed ? '84px' : '266px' }"
      data-desktop-import-modal
      @mousedown.stop
      @click.stop
    >
      <div class="space-y-3.5">
        <div class="flex items-center justify-between gap-3">
          <div class="flex items-center gap-2.5">
            <span class="dt-icon-badge" style="background: linear-gradient(135deg, #3b82f6 0%, #6366f1 100%)">
              <Icon :icon="iconLink" class="w-4 h-4" />
            </span>
            <div>
              <h3 class="text-[16px] font-bold text-[var(--text-primary)] m-0">
                {{ t('desktop.import.title') }}
              </h3>
              <p class="text-[11.5px] text-[var(--text-secondary)] m-0">
                {{ t('desktop.import.subtitle') }}
              </p>
            </div>
          </div>
          <button
            type="button"
            class="w-7.5 h-7.5 rounded-full border-0 bg-[var(--bg-subtle)] text-[var(--text-secondary)] flex items-center justify-center cursor-pointer"
            @click="desktop.closeImportModal()"
          >
            <Icon :icon="iconX" class="w-4 h-4" />
          </button>
        </div>

        <div class="flex flex-wrap gap-1.5">
          <button
            v-for="src in sourceOptions"
            :key="src.id"
            type="button"
            class="h-7.5 px-3 rounded-full border text-[12px] font-semibold cursor-pointer transition-all dt-spring-press"
            :class="
              sourcePlatform === src.id
                ? 'border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-fg)] shadow-xs'
                : 'border-[var(--hairline)] bg-[var(--bg-subtle)] text-[var(--text-primary)]'
            "
            @click="sourcePlatform = src.id"
          >
            {{ src.label }}
          </button>
        </div>

        <textarea
          v-model="shareUrl"
          rows="3"
          class="w-full p-3.5 rounded-2xl bg-[var(--bg-subtle)] border border-[var(--hairline)] focus:border-[var(--accent)] text-[12.5px] text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)] outline-none resize-none"
          :placeholder="t('desktop.import.placeholder')"
        />

        <div
          v-if="resultMsg"
          class="px-3.5 py-2.5 rounded-xl text-[12px] font-medium flex items-center gap-2"
          :class="resultOk ? 'bg-emerald-500/12 text-emerald-500' : 'bg-rose-500/12 text-rose-500'"
        >
          <Icon v-if="resultOk" :icon="iconCheck" class="w-4 h-4 shrink-0" />
          <span>{{ resultMsg }}</span>
        </div>

        <div class="flex items-center justify-end gap-2 pt-1">
          <button
            type="button"
            class="dt-liquid-pill h-9 px-4 rounded-full text-[12.5px] font-medium cursor-pointer"
            @click="desktop.closeImportModal()"
          >
            {{ t('common.cancel') }}
          </button>
          <button
            type="button"
            class="dt-spring-press h-9 px-5 rounded-full border-0 bg-[var(--accent)] text-[var(--accent-fg)] text-[12.5px] font-semibold cursor-pointer disabled:opacity-50"
            :disabled="submitting || !shareUrl.trim()"
            @click="submitImport"
          >
            {{ submitting ? t('common.loading') : t('desktop.import.submit') }}
          </button>
        </div>
      </div>
    </div>
  </Transition>
</template>
