<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue';
import { Icon } from '@iconify/vue';
import iconX from '@iconify/icons-tabler/x';
import iconDownload from '@iconify/icons-tabler/download';
import iconRefresh from '@iconify/icons-tabler/refresh';
import iconShieldCheck from '@iconify/icons-tabler/shield-check';
import iconFolderOpen from '@iconify/icons-tabler/folder-open';
import iconExternalLink from '@iconify/icons-tabler/external-link';
import iconAlertCircle from '@iconify/icons-tabler/alert-circle';
import iconCheck from '@iconify/icons-tabler/check';
import iconSparkles from '@iconify/icons-tabler/sparkles';
import { useUiStore } from '@/stores/ui';
import { useSettingsStore } from '@/stores/settings';
import { echoSystem } from '@/native/echoSystem';
import {
  tauriSystemBridge,
  type DesktopInstallModeInfo,
  type DesktopUpdateProgressEvent,
} from '@/platform/tauriBridges';
import { isDesktopRuntime } from '@/platform/runtime';
import { skipUpdateVersion } from '@/services/update/updateService';
import PureToneMark from '@/components/PureToneMark.vue';
import ChangelogCardView from '@/components/ChangelogCardView.vue';

const ui = useUiStore();
const settings = useSettingsStore();

const info = computed(() => ui.updateReleaseInfo);
const installMode = ref<DesktopInstallModeInfo>({
  mode: 'installed',
  exePath: '',
  installDir: '',
  canSelfInstall: true,
});

const stage = ref<'idle' | 'downloading' | 'verifying' | 'ready' | 'error'>('idle');
const progressPercent = ref(0);
const downloadedBytes = ref(0);
const totalBytes = ref(0);
const speedBytesPerSec = ref(0);
const activeMirrorLabel = ref('');
const downloadedFilePath = ref('');
const verifiedSha256 = ref(false);
const actualSha256 = ref('');
const statusMessage = ref('');
const installing = ref(false);
let unlistenProgress: (() => void) | null = null;

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 MB';
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatSpeed(bps: number): string {
  if (!Number.isFinite(bps) || bps <= 0) return '';
  if (bps < 1024 * 1024) return `${(bps / 1024).toFixed(0)} KB/s`;
  return `${(bps / (1024 * 1024)).toFixed(2)} MB/s`;
}

const publishedDate = computed(() => {
  const raw = info.value?.publishedAt || '';
  if (!raw) return '';
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleDateString('zh-CN', { year: 'numeric', month: 'short', day: 'numeric' });
});

const sizeLabel = computed(() => {
  const bytes = totalBytes.value || info.value?.apkSizeBytes || 0;
  return bytes > 0 ? formatBytes(bytes) : '';
});

const isPortable = computed(() => installMode.value.mode === 'portable');

watch(
  () => ui.updateReleaseInfo?.latestVersion,
  () => {
    stage.value = 'idle';
    progressPercent.value = 0;
    downloadedBytes.value = 0;
    totalBytes.value = info.value?.apkSizeBytes || 0;
    speedBytesPerSec.value = 0;
    activeMirrorLabel.value = '';
    downloadedFilePath.value = '';
    verifiedSha256.value = false;
    actualSha256.value = '';
    statusMessage.value = '';
    installing.value = false;
  },
);

onMounted(async () => {
  if (!isDesktopRuntime()) return;
  installMode.value = await tauriSystemBridge.getInstallMode().catch(() => installMode.value);
  unlistenProgress = await tauriSystemBridge.onDesktopUpdateProgress((ev: DesktopUpdateProgressEvent) => {
    if (ev.stage === 'downloading') {
      stage.value = 'downloading';
      progressPercent.value = Math.max(0, Math.min(100, ev.percent || 0));
      downloadedBytes.value = ev.downloadedBytes || 0;
      if (ev.totalBytes > 0) totalBytes.value = ev.totalBytes;
      speedBytesPerSec.value = ev.speedBytesPerSec || 0;
      activeMirrorLabel.value = ev.activeMirrorLabel || '';
      if (ev.message) statusMessage.value = ev.message;
    } else if (ev.stage === 'verifying') {
      stage.value = 'verifying';
      progressPercent.value = 99.8;
      statusMessage.value = ev.message || '正在校驗 SHA-256 完整性...';
    } else if (ev.stage === 'ready') {
      stage.value = 'ready';
      progressPercent.value = 100;
      downloadedFilePath.value = ev.filePath || '';
      verifiedSha256.value = Boolean(ev.verified);
      actualSha256.value = ev.sha256 || '';
      statusMessage.value = ev.message || '更新包已校驗就緒';
    } else if (ev.stage === 'cancelled') {
      stage.value = 'idle';
      progressPercent.value = 0;
      statusMessage.value = '已取消下載';
    } else if (ev.stage === 'error') {
      stage.value = 'error';
      statusMessage.value = ev.message || '下載失敗，請稍後重試';
    }
  });
});

onUnmounted(() => {
  unlistenProgress?.();
  unlistenProgress = null;
});

async function startInAppDownload() {
  const rel = info.value;
  if (!rel || stage.value === 'downloading' || stage.value === 'verifying') return;

  if (!isDesktopRuntime()) {
    const url = rel.downloadCandidates?.[0]?.url || rel.apkUrl || rel.htmlUrl;
    if (url) await echoSystem.openExternalUrl(url);
    return;
  }

  stage.value = 'downloading';
  progressPercent.value = 0;
  statusMessage.value = '正在選擇最快國內鏡像節點...';
  try {
    const candidates =
      rel.downloadCandidates && rel.downloadCandidates.length > 0
        ? rel.downloadCandidates
        : rel.apkUrl
          ? [{ url: rel.apkUrl, label: 'GitHub 直連' }]
          : [];

    const res = await tauriSystemBridge.downloadDesktopUpdate({
      version: rel.latestVersion,
      fileName: rel.apkFileName || `Miyin-v${rel.latestVersion}-x64-setup.exe`,
      expectedSha256: rel.apkSha256 || undefined,
      candidates,
    });

    if (res.ok && res.filePath) {
      stage.value = 'ready';
      progressPercent.value = 100;
      downloadedFilePath.value = res.filePath;
      verifiedSha256.value = Boolean(res.verified);
      actualSha256.value = res.sha256 || '';
      activeMirrorLabel.value = res.mirrorLabel || activeMirrorLabel.value;
    } else if ((stage.value as string) !== 'idle') {
      stage.value = 'error';
      statusMessage.value = res.error || '下載失敗，可嘗試手動前往 GitHub 下載';
    }
  } catch (err: any) {
    stage.value = 'error';
    statusMessage.value = err?.message || '應用內更新下載異常';
  }
}

async function cancelDownload() {
  if (!isDesktopRuntime()) return;
  await tauriSystemBridge.cancelDesktopUpdate().catch(() => {});
  stage.value = 'idle';
  progressPercent.value = 0;
  statusMessage.value = '';
}

async function installAndRestart() {
  if (!downloadedFilePath.value || installing.value) return;
  installing.value = true;
  try {
    const res = await tauriSystemBridge.installDesktopUpdate(downloadedFilePath.value, false);
    if (res.launched) {
      ui.showToast(res.message);
    } else {
      installing.value = false;
      statusMessage.value = res.message;
    }
  } catch (err: any) {
    installing.value = false;
    stage.value = 'error';
    statusMessage.value = err?.message || '拉起安裝程式失敗';
  }
}

async function revealDownloadedInstaller() {
  if (!downloadedFilePath.value) return;
  await tauriSystemBridge.revealInFolder(downloadedFilePath.value).catch(() => {});
}

async function openReleasePage() {
  const url = info.value?.htmlUrl;
  if (url) await echoSystem.openExternalUrl(url);
}

async function handleSkipVersion() {
  const ver = info.value?.latestVersion;
  if (ver) {
    await skipUpdateVersion(ver);
    ui.showToast(`已跳過 v${ver} 版本提醒`);
  }
  ui.updateReleaseInfo = null;
}

function closeModal() {
  if (stage.value === 'downloading') {
    void cancelDownload();
  }
  ui.updateReleaseInfo = null;
}
</script>

<template>
  <Teleport to="body">
    <Transition name="dt-modal-fade">
      <div
        v-if="info"
        class="fixed inset-0 z-[130] flex items-center justify-center p-6 bg-black/42 backdrop-blur-[6px]"
        data-desktop-update-modal
        @click.self="closeModal"
      >
        <div
          class="dt-popover w-full max-w-[540px] max-h-[84vh] rounded-[22px] overflow-hidden flex flex-col shadow-2xl border border-[var(--glass-border)]"
        >
          <!-- macOS Software Update Header -->
          <div class="px-6 pt-5 pb-4 flex items-start gap-4 border-b border-[var(--hairline)]">
            <div
              class="w-14 h-14 rounded-[16px] shrink-0 flex items-center justify-center shadow-md"
              style="background: linear-gradient(145deg, #3b63d4 0%, #1d2f6e 100%);"
            >
              <PureToneMark :size="34" />
            </div>

            <div class="min-w-0 flex-1">
              <div class="flex items-center gap-2 flex-wrap">
                <h2 class="text-[18px] font-bold tracking-tight text-[var(--text-primary)] m-0">
                  發現迷音 PC 新版本
                </h2>
                <span
                  class="px-2 py-0.5 rounded-full text-[11px] font-bold"
                  :class="
                    info.isPrerelease
                      ? 'bg-[#ff9f0a]/16 text-[#d97706]'
                      : 'bg-[var(--accent)]/14 am-accent-text'
                  "
                >
                  {{ info.isPrerelease ? 'Beta 測試版' : '正式版' }}
                </span>
              </div>

              <div class="mt-1.5 flex items-center gap-2 text-[12.5px] text-[var(--text-secondary)] flex-wrap">
                <span class="font-mono font-semibold">v{{ info.currentVersion }}</span>
                <span class="opacity-45">→</span>
                <span class="font-mono font-bold am-accent-text">v{{ info.latestVersion }}</span>
                <span v-if="sizeLabel" class="opacity-50">·</span>
                <span v-if="sizeLabel">{{ sizeLabel }}</span>
                <span v-if="publishedDate" class="opacity-50">·</span>
                <span v-if="publishedDate">{{ publishedDate }}</span>
              </div>

              <div class="mt-2 flex items-center gap-2 flex-wrap">
                <span
                  class="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-[var(--bg-subtle)] text-[11px] font-medium text-[var(--text-secondary)]"
                >
                  <Icon :icon="iconSparkles" class="w-3 h-3 am-accent-text" />
                  <span>{{ isPortable ? '便攜版 (Portable)' : '安裝版 · 支援一鍵覆蓋升級並重啟' }}</span>
                </span>
                <span
                  v-if="info.apkSha256"
                  class="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-[#34c759]/12 text-[#249c43] dark:text-[#4ade80] text-[11px] font-semibold"
                >
                  <Icon :icon="iconShieldCheck" class="w-3 h-3" />
                  <span>SHA-256 校驗保護</span>
                </span>
              </div>
            </div>

            <button
              type="button"
              class="w-8 h-8 rounded-full border-0 bg-transparent hover:bg-[var(--bg-subtle)] text-[var(--text-tertiary)] hover:text-[var(--text-primary)] flex items-center justify-center cursor-pointer transition-colors shrink-0"
              aria-label="關閉"
              @click="closeModal"
            >
              <Icon :icon="iconX" class="w-4 h-4" />
            </button>
          </div>

          <!-- Release Notes Body -->
          <div class="flex-1 min-h-0 overflow-y-auto dt-scroll px-6 py-4">
            <ChangelogCardView :markdown="info.releaseNotes" />
          </div>

          <!-- Download / Verify Progress Strip -->
          <div
            v-if="stage !== 'idle'"
            class="px-6 py-3.5 border-t border-[var(--hairline)] bg-[var(--bg-subtle)]/45"
          >
            <div class="flex items-center justify-between gap-2 text-[12px]">
              <div class="flex items-center gap-1.5 min-w-0">
                <Icon
                  v-if="stage === 'ready'"
                  :icon="iconCheck"
                  class="w-4 h-4 text-[#34c759] shrink-0"
                />
                <Icon
                  v-else-if="stage === 'error'"
                  :icon="iconAlertCircle"
                  class="w-4 h-4 text-[#ff3b30] shrink-0"
                />
                <Icon
                  v-else
                  :icon="iconRefresh"
                  class="w-3.5 h-3.5 am-accent-text animate-spin shrink-0"
                />
                <span class="font-semibold text-[var(--text-primary)] truncate">
                  <template v-if="stage === 'downloading'">
                    正在下載 {{ activeMirrorLabel ? `(${activeMirrorLabel})` : '' }}
                  </template>
                  <template v-else-if="stage === 'verifying'">
                    正在進行 SHA-256 完整性校驗...
                  </template>
                  <template v-else-if="stage === 'ready'">
                    {{ verifiedSha256 ? 'SHA-256 校驗通過，安裝包已就緒' : '安裝包已下載完成' }}
                  </template>
                  <template v-else>
                    {{ statusMessage || '下載失敗' }}
                  </template>
                </span>
              </div>

              <span
                v-if="stage === 'downloading'"
                class="text-[11.5px] font-mono tabular-nums text-[var(--text-secondary)] shrink-0"
              >
                {{ formatBytes(downloadedBytes) }}
                <template v-if="totalBytes > 0"> / {{ formatBytes(totalBytes) }}</template>
                <template v-if="speedBytesPerSec > 0"> · {{ formatSpeed(speedBytesPerSec) }}</template>
              </span>
            </div>

            <div
              v-if="stage === 'downloading' || stage === 'verifying' || stage === 'ready'"
              class="mt-2 h-1.5 w-full rounded-full bg-[var(--hairline)] overflow-hidden"
            >
              <div
                class="h-full rounded-full transition-all duration-150"
                :class="stage === 'ready' ? 'bg-[#34c759]' : 'bg-[var(--accent)]'"
                :style="{ width: `${Math.max(4, progressPercent)}%` }"
              />
            </div>

            <p
              v-if="statusMessage && (stage === 'ready' || stage === 'error')"
              class="mt-1.5 mb-0 text-[11.5px] text-[var(--text-secondary)] leading-relaxed"
            >
              {{ statusMessage }}
            </p>
          </div>

          <!-- Apple macOS Action Footer -->
          <div class="px-6 py-4 border-t border-[var(--hairline)] flex items-center justify-between gap-3">
            <div class="flex items-center gap-2">
              <button
                v-if="stage === 'idle' || stage === 'error'"
                type="button"
                class="h-8.5 px-3 rounded-[9px] border-0 bg-transparent hover:bg-[var(--bg-subtle)] text-[12.5px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer transition-colors"
                @click="handleSkipVersion"
              >
                跳過此版本
              </button>
              <button
                type="button"
                class="h-8.5 px-3 rounded-[9px] border-0 bg-transparent hover:bg-[var(--bg-subtle)] text-[12.5px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] inline-flex items-center gap-1 cursor-pointer transition-colors"
                @click="openReleasePage"
              >
                <Icon :icon="iconExternalLink" class="w-3.5 h-3.5" />
                <span>GitHub Release</span>
              </button>
            </div>

            <div class="flex items-center gap-2.5">
              <button
                v-if="stage === 'downloading'"
                type="button"
                class="h-9 px-4 rounded-[10px] border border-[var(--hairline)] bg-[var(--bg-card)] hover:bg-[var(--bg-subtle)] text-[13px] font-semibold text-[var(--text-primary)] cursor-pointer transition-colors"
                @click="cancelDownload"
              >
                取消下載
              </button>

              <template v-else-if="stage === 'ready'">
                <button
                  type="button"
                  class="h-9 px-3.5 rounded-[10px] border border-[var(--hairline)] bg-[var(--bg-card)] hover:bg-[var(--bg-subtle)] text-[12.5px] font-semibold text-[var(--text-primary)] inline-flex items-center gap-1.5 cursor-pointer transition-colors"
                  @click="revealDownloadedInstaller"
                >
                  <Icon :icon="iconFolderOpen" class="w-4 h-4" />
                  <span>開啟目錄</span>
                </button>
                <button
                  type="button"
                  class="h-9 px-5 rounded-[10px] border-0 bg-[var(--accent)] text-[var(--accent-fg)] hover:opacity-92 text-[13px] font-semibold inline-flex items-center gap-1.5 cursor-pointer shadow-sm transition-opacity disabled:opacity-50"
                  :disabled="installing"
                  @click="installAndRestart"
                >
                  <Icon :icon="iconCheck" class="w-4 h-4" />
                  <span>{{ isPortable ? '定位便攜壓縮包' : installing ? '正在啟動安裝...' : '立即安裝並重啟' }}</span>
                </button>
              </template>

              <template v-else>
                <button
                  type="button"
                  class="h-9 px-4 rounded-[10px] border border-[var(--hairline)] bg-[var(--bg-card)] hover:bg-[var(--bg-subtle)] text-[13px] font-semibold text-[var(--text-primary)] cursor-pointer transition-colors"
                  @click="closeModal"
                >
                  稍後提醒
                </button>
                <button
                  type="button"
                  class="h-9 px-5 rounded-[10px] border-0 bg-[var(--accent)] text-[var(--accent-fg)] hover:opacity-92 text-[13px] font-semibold inline-flex items-center gap-1.5 cursor-pointer shadow-sm transition-opacity"
                  data-desktop-start-update-btn
                  @click="startInAppDownload"
                >
                  <Icon :icon="iconDownload" class="w-4 h-4" />
                  <span>{{ stage === 'error' ? '重試應用內下載' : '立即應用內更新' }}</span>
                </button>
              </template>
            </div>
          </div>
        </div>
      </div>
    </Transition>
  </Teleport>
</template>

<style scoped>
.dt-modal-fade-enter-active,
.dt-modal-fade-leave-active {
  transition: opacity 160ms ease, transform 160ms ease;
}
.dt-modal-fade-enter-from,
.dt-modal-fade-leave-to {
  opacity: 0;
}
</style>
