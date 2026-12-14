<script setup lang="ts">
import { computed, onUnmounted, ref, watch } from 'vue';
import { Icon } from '@iconify/vue';
import iconDownload from '@iconify/icons-tabler/download';
import iconExternalLink from '@iconify/icons-tabler/external-link';
import iconX from '@iconify/icons-tabler/x';
import iconSparkles from '@iconify/icons-tabler/sparkles';
import iconShieldCheck from '@iconify/icons-tabler/shield-check';
import { useUiStore } from '@/stores/ui';
import { useI18n } from '@/i18n';
import { echoSystem } from '@/native/echoSystem';
import { formatBytes, skipUpdateVersion } from '@/services/update/updateService';
import PureToneMark from './PureToneMark.vue';
import ChangelogCardView from './ChangelogCardView.vue';

const ui = useUiStore();
const { t } = useI18n();
const info = computed(() => ui.updateReleaseInfo);

const downloading = ref(false);
const cancelling = ref(false);
const progressPct = ref(0);
const downloadedText = ref('');
const speedText = ref('');
const activeNodeLabel = ref('');
const errorText = ref('');
let unsubProgress: (() => void) | null = null;
let listenerSetupPromise: Promise<void> | null = null;

async function ensureProgressListener(): Promise<void> {
  if (unsubProgress) return;
  if (!listenerSetupPromise) {
    listenerSetupPromise = echoSystem
      .onUpdateDownloadProgress((ev) => {
        if (ev.sourceLabel) activeNodeLabel.value = ev.sourceLabel;
        if (ev.cancelled) {
          downloading.value = false;
          cancelling.value = false;
          progressPct.value = 0;
          downloadedText.value = '';
          speedText.value = '';
          errorText.value = '';
          ui.showToast(t('update.cancelledToast'));
          return;
        }
        if (ev.error) {
          downloading.value = false;
          cancelling.value = false;
          speedText.value = '';
          errorText.value = ev.error;
          return;
        }
        progressPct.value = Math.max(0, Math.min(100, Number(ev.percent || 0)));
        if (ev.totalBytes > 0) {
          downloadedText.value = `${formatBytes(ev.downloadedBytes)} / ${formatBytes(ev.totalBytes)}`;
        } else if (ev.downloadedBytes > 0) {
          downloadedText.value = formatBytes(ev.downloadedBytes);
        }
        if (ev.speedBytesPerSec && ev.speedBytesPerSec > 0 && !ev.done) {
          speedText.value = `${formatBytes(ev.speedBytesPerSec)}/s`;
        } else if (ev.done) {
          speedText.value = '';
        }
        if (ev.done) {
          downloading.value = false;
          cancelling.value = false;
          ui.showToast('安裝包校驗通過，請在系統彈窗中確認安裝');
        }
      })
      .then((unsub) => {
        unsubProgress = unsub;
      })
      .finally(() => {
        listenerSetupPromise = null;
      });
  }
  await listenerSetupPromise;
}

watch(
  info,
  async (val) => {
    errorText.value = '';
    progressPct.value = 0;
    downloadedText.value = '';
    speedText.value = '';
    activeNodeLabel.value = '';
    downloading.value = false;
    cancelling.value = false;
    if (val) {
      await ensureProgressListener();
    }
  },
  { immediate: true },
);

onUnmounted(() => {
  unsubProgress?.();
  unsubProgress = null;
  listenerSetupPromise = null;
});

function close() {
  if (downloading.value) return;
  ui.updateReleaseInfo = null;
}

async function handleDownloadInstall() {
  if (!info.value || downloading.value) return;
  echoSystem.haptic('medium');
  errorText.value = '';

  const candidates = info.value.downloadCandidates?.length
    ? info.value.downloadCandidates
    : info.value.apkUrl
      ? [{ url: info.value.apkUrl, label: 'GitHub' }]
      : [];

  if (!candidates.length) {
    await echoSystem.openExternalUrl(info.value.htmlUrl);
    return;
  }

  await ensureProgressListener();
  downloading.value = true;
  cancelling.value = false;
  progressPct.value = 2;
  speedText.value = '';
  activeNodeLabel.value = candidates[0].label;
  const res = await echoSystem.downloadAndInstallApk({
    url: candidates[0].url,
    candidates,
    fileName: info.value.apkFileName,
    expectedSha256: info.value.apkSha256,
    expectedSizeBytes: info.value.apkSizeBytes || 0,
  });
  if (!res.started) {
    downloading.value = false;
    cancelling.value = false;
    if (res.message) {
      errorText.value = res.message;
      ui.showToast(res.message, 3200);
    }
  }
}

async function handleCancelDownload() {
  if (!downloading.value || cancelling.value) return;
  echoSystem.haptic('light');
  cancelling.value = true;
  await echoSystem.cancelUpdateDownload();
  downloading.value = false;
  cancelling.value = false;
  progressPct.value = 0;
  downloadedText.value = '';
  speedText.value = '';
}

async function handleOpenBrowser() {
  if (!info.value) return;
  echoSystem.haptic('light');
  const preferredUrl = info.value.downloadCandidates?.[0]?.url || info.value.apkUrl || info.value.htmlUrl;
  await echoSystem.openExternalUrl(preferredUrl);
}

async function handleSkip() {
  if (!info.value) return;
  echoSystem.haptic('selection');
  await skipUpdateVersion(info.value.latestVersion);
  ui.updateReleaseInfo = null;
  ui.showToast(`已暫忽略 v${info.value.latestVersion}`);
}
</script>

<template>
  <Transition name="lg-modal" appear>
    <div
      v-if="info"
      class="fixed inset-0 z-[95] flex flex-col justify-end lg-scrim"
      @click="close"
    >
      <div class="lg-sheet-slide" @click.stop>
        <div
          class="lg-sheet-panel rounded-t-[28px] w-full px-5 pt-4 pb-[calc(var(--safe-bottom)+20px)] max-h-[84vh] flex flex-col"
        >
        <div class="flex items-start justify-between pb-3.5 am-hairline-b shrink-0">
          <div class="flex items-center min-w-0 mr-3">
            <PureToneMark :size="44" />
            <div class="min-w-0 ml-3">
              <div class="flex items-center flex-wrap">
                <span class="text-[19px] font-bold tracking-tight text-[var(--text-primary)] mr-1.5">{{ t('update.found') }}</span>
                <span class="px-2 py-0.5 rounded-full am-accent-bg text-[var(--accent-fg)] text-[11px] font-bold mr-1.5">
                  v{{ info.latestVersion }}
                </span>
                <span
                  v-if="info.isPrerelease"
                  class="px-2 py-0.5 rounded-full bg-[#ff9500]/18 text-[#d97706] text-[10px] font-extrabold tracking-wide uppercase"
                  data-update-beta-badge
                >
                  BETA
                </span>
              </div>
              <div class="text-[12px] text-[var(--text-secondary)] mt-0.5 tabular-nums truncate">
                {{ t('update.current', { ver: info.currentVersion }) }}
                <template v-if="info.apkSizeBytes"> · {{ formatBytes(info.apkSizeBytes) }}</template>
                <template v-if="info.publishedAt"> · {{ info.publishedAt }}</template>
              </div>
              <div
                v-if="info.checkedVia"
                class="mt-1 inline-flex items-center text-[10.5px] font-semibold am-accent-text"
              >
                <Icon :icon="iconShieldCheck" class="w-3 h-3 shrink-0 mr-1" />
                <span class="truncate">{{ t('update.checkedVia', { node: info.checkedVia }) }}</span>
              </div>
            </div>
          </div>

          <button
            v-if="!downloading"
            type="button"
            class="w-8 h-8 rounded-full bg-[var(--bg-subtle)] border-0 flex items-center justify-center text-[var(--text-primary)] am-tap shrink-0"
            @click="close"
          >
            <Icon :icon="iconX" class="w-4 h-4" />
          </button>
        </div>

        <!-- Release Notes Changelog (Apple App Store Highlight Cards) -->
        <div class="flex-1 am-scroll py-3.5 space-y-2.5">
          <div class="flex items-center text-[12px] font-semibold uppercase tracking-wider text-[var(--text-secondary)]">
            <Icon :icon="iconSparkles" class="w-3.5 h-3.5 am-accent-text mr-1.5" />
            <span>{{ t('update.changelog') }}</span>
          </div>

          <ChangelogCardView :markdown="info.releaseNotes || ''" />

          <!-- Download Progress Bar + Active Mirror Node -->
          <div v-if="downloading || progressPct > 0" class="rounded-[16px] bg-[var(--bg-card)] p-3.5 space-y-1.5">
            <div class="flex items-center justify-between text-[12px] font-semibold">
              <span class="text-[var(--text-primary)]">
                {{ progressPct >= 100 ? '校驗通過，正在拉起安裝…' : '正在下載安裝包…' }}
              </span>
              <span class="am-accent-text tabular-nums">
                {{ progressPct }}%
                <template v-if="speedText"> · {{ speedText }}</template>
                <template v-if="downloadedText"> ({{ downloadedText }})</template>
              </span>
            </div>
            <div v-if="activeNodeLabel" class="text-[11px] text-[var(--text-secondary)] truncate">
              {{ t('update.sourceNode', { node: activeNodeLabel }) }}
            </div>
            <div class="h-2 rounded-full bg-[var(--bg-subtle)] overflow-hidden">
              <div
                class="h-full rounded-full am-accent-bg transition-all duration-200"
                :style="{ width: `${progressPct}%` }"
              />
            </div>
          </div>

          <p v-if="errorText" class="text-[12px] text-[#ff3b30] px-1">{{ errorText }}</p>
        </div>

        <!-- Actions -->
        <div class="pt-3 am-hairline-t space-y-2 shrink-0">
          <button
            type="button"
            class="w-full h-12 rounded-[15px] am-accent-bg text-[var(--accent-fg)] text-[15px] font-semibold border-0 flex items-center justify-center am-tap"
            :disabled="downloading"
            @click="handleDownloadInstall"
          >
            <Icon :icon="iconDownload" class="w-4.5 h-4.5 mr-2" />
            <span>{{ downloading ? t('update.downloading', { pct: progressPct }) : t('update.downloadNow') }}</span>
          </button>

          <div class="grid grid-cols-2 gap-2">
            <button
              type="button"
              class="h-10 rounded-[12px] bg-[var(--bg-subtle)] text-[var(--text-primary)] text-[13px] font-semibold border-0 flex items-center justify-center am-tap"
              @click="handleOpenBrowser"
            >
              <Icon :icon="iconExternalLink" class="w-4 h-4 shrink-0 mr-1.5" />
              <span class="truncate">{{ t('update.browserDownload') }}</span>
            </button>
            <button
              v-if="downloading"
              type="button"
              class="h-10 rounded-[12px] bg-[var(--bg-subtle)] text-[#ff3b30] text-[13px] font-semibold border-0 am-tap"
              :disabled="cancelling"
              data-update-cancel-btn
              @click="handleCancelDownload"
            >
              {{ t('update.cancelDownload') }}
            </button>
            <button
              v-else
              type="button"
              class="h-10 rounded-[12px] bg-[var(--bg-subtle)] text-[var(--text-secondary)] text-[13px] font-semibold border-0 am-tap"
              @click="close"
            >
              {{ t('update.later') }}
            </button>
          </div>

          <button
            v-if="!downloading"
            type="button"
            class="w-full py-1.5 text-[12px] font-medium text-[var(--text-tertiary)] bg-transparent border-0 text-center am-tap"
            @click="handleSkip"
          >
            {{ t('update.ignoreVersion', { ver: info.latestVersion }) }}
          </button>
        </div>
        </div>
      </div>
    </div>
  </Transition>
</template>
