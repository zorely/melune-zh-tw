<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue';
import { Icon } from '@iconify/vue';
import iconCloud from '@iconify/icons-tabler/cloud';
import iconCloudUpload from '@iconify/icons-tabler/cloud-upload';
import iconRefresh from '@iconify/icons-tabler/refresh';
import iconSearch from '@iconify/icons-tabler/search';
import iconX from '@iconify/icons-tabler/x';
import iconPlayerPlayFilled from '@iconify/icons-tabler/player-play-filled';
import iconPlayerTrackNext from '@iconify/icons-tabler/player-track-next';
import iconDownload from '@iconify/icons-tabler/download';
import iconTrash from '@iconify/icons-tabler/trash';
import iconMusic from '@iconify/icons-tabler/music';
import iconChecklist from '@iconify/icons-tabler/checklist';
import iconCheck from '@iconify/icons-tabler/check';
import iconPlaylistAdd from '@iconify/icons-tabler/playlist-add';
import type { CloudSongItem } from '@/types/music';
import { kugouApi } from '@/services/kugou/kugouEngine';
import { formatBytes } from '@/services/update/updateService';
import { isDesktopRuntime, tauriListen } from '@/platform/runtime';
import { echoSystem } from '@/native/echoSystem';
import { useCloudUploadStore } from '@/services/cloud/cloudUploadStore';
import { useAccountsStore } from '@/stores/accounts';
import { usePlayerStore } from '@/stores/player';
import { useUiStore } from '@/stores/ui';
import { useI18n } from '@/i18n';
import CloudUploadModal from '@/components/CloudUploadModal.vue';
import DesktopEmptyState from '../components/DesktopEmptyState.vue';
import { hydrateCloudSongCovers } from '../desktopCoverHydrator';
import { useDesktopDownloadStore } from '../desktopDownloadStore';

defineOptions({ name: 'DesktopCloudView' });

type CloudSortMode = 'default' | 'title' | 'artist' | 'size';

const accounts = useAccountsStore();
const player = usePlayerStore();
const ui = useUiStore();
const desktopDownloads = useDesktopDownloadStore();
const cloudUpload = useCloudUploadStore();
const { t } = useI18n();

const songs = ref<CloudSongItem[]>([]);
const totalCount = ref(0);
const usedBytes = ref(0);
const maxBytes = ref(0);
const loading = ref(false);
const loadingMore = ref(false);
const currentPage = ref(1);
const hasMore = ref(false);
const searchQuery = ref('');
const sortMode = ref<CloudSortMode>('default');

// Upload modal, drag-drop & batch selection
const uploadModalOpen = ref(false);
const uploadModalTab = ref<'choose' | 'queue'>('choose');
const isDragOver = ref(false);
const batchMode = ref(false);
const selectedKeys = ref<Set<string>>(new Set());
const batchDeleting = ref(false);

let coverAbort = { aborted: false };
let stopUploadSub: (() => void) | null = null;
let stopTauriDrop: (() => void) | null = null;
let stopTauriOver: (() => void) | null = null;
let stopTauriLeave: (() => void) | null = null;
const PAGE_SIZE = 50;

function trackKey(item: CloudSongItem): string {
  return String(item.kvId || item.cloudKvId || item.fileId || item.hash || item.id);
}

const filteredSongs = computed(() => {
  const kw = searchQuery.value.trim().toLowerCase();
  const base = kw
    ? songs.value.filter(
        (s) =>
          s.title.toLowerCase().includes(kw) ||
          s.artist.toLowerCase().includes(kw) ||
          s.album.toLowerCase().includes(kw),
      )
    : songs.value;

  if (sortMode.value === 'default') return base;
  const copy = [...base];
  if (sortMode.value === 'title') {
    copy.sort((a, b) => a.title.localeCompare(b.title, 'zh-Hans-CN'));
  } else if (sortMode.value === 'artist') {
    copy.sort((a, b) => a.artist.localeCompare(b.artist, 'zh-Hans-CN'));
  } else if (sortMode.value === 'size') {
    copy.sort((a, b) => (b.fileSizeBytes || 0) - (a.fileSizeBytes || 0));
  }
  return copy;
});

const selectedSongs = computed(() => filteredSongs.value.filter((s) => selectedKeys.value.has(trackKey(s))));

const storagePercent = computed(() => {
  if (!maxBytes.value || maxBytes.value <= 0) return 0;
  return Math.max(0, Math.min(100, (usedBytes.value / maxBytes.value) * 100));
});

const latestUploadTask = computed(
  () =>
    cloudUpload.tasks.find(
      (t) =>
        t.status === 'uploading' ||
        t.status === 'probing' ||
        t.status === 'matching' ||
        t.status === 'committing' ||
        t.status === 'queued',
    ) || cloudUpload.tasks[0] || null,
);

function patchCloudCover(songKey: string, coverUrl: string) {
  const idx = songs.value.findIndex((s) => (s.hash || s.kvId || s.id).toLowerCase() === songKey);
  if (idx >= 0) {
    songs.value[idx] = {
      ...songs.value[idx],
      coverUrl,
    };
  }
}

async function loadCloudSongs(reset = true) {
  if (reset) {
    coverAbort.aborted = true;
    currentPage.value = 1;
  }
  if (!accounts.isLoggedIn) {
    songs.value = [];
    totalCount.value = 0;
    hasMore.value = false;
    return;
  }
  if (reset) loading.value = true;
  else loadingMore.value = true;
  try {
    const targetPage = reset ? 1 : currentPage.value + 1;
    const res = await kugouApi.getCloudSongs(targetPage, PAGE_SIZE);
    if (reset) {
      songs.value = res.songs;
    } else {
      const seen = new Set(songs.value.map(trackKey));
      const merged = [...songs.value];
      for (const s of res.songs) {
        const k = trackKey(s);
        if (!seen.has(k)) {
          seen.add(k);
          merged.push(s);
        }
      }
      songs.value = merged;
    }
    currentPage.value = targetPage;
    hasMore.value = res.hasMore;
    totalCount.value = Math.max(res.total, songs.value.length);
    if (res.listVer > 0) cloudUpload.setCloudListVer(res.listVer);
    if (res.usedSizeBytes) usedBytes.value = res.usedSizeBytes;
    if (res.maxSizeBytes) maxBytes.value = res.maxSizeBytes;

    const sig = { aborted: false };
    coverAbort = sig;
    void hydrateCloudSongCovers(res.songs, patchCloudCover, sig);
  } catch {
    ui.showToast(t('playlist.actionFailed'));
  } finally {
    loading.value = false;
    loadingMore.value = false;
  }
}

function handleScroll(ev: Event) {
  if (loading.value || loadingMore.value || !hasMore.value) return;
  const el = ev.target as HTMLElement | null;
  if (!el) return;
  if (el.scrollHeight - el.scrollTop - el.clientHeight < 340) {
    void loadCloudSongs(false);
  }
}

function openUploadModal(tab: 'choose' | 'queue' = 'choose') {
  uploadModalTab.value = tab;
  uploadModalOpen.value = true;
}

function playAllCloud() {
  if (!filteredSongs.value.length) return;
  void playCloudItem(filteredSongs.value[0], 0);
}

async function playCloudItem(_item: CloudSongItem, idx: number) {
  if (batchMode.value) {
    toggleSelectItem(filteredSongs.value[idx]);
    return;
  }
  // Always enqueue the full cloud list! urlResolver natively prioritizes /user/cloud/url for every isCloudTrack.
  void player.playQueue(filteredSongs.value, idx);
}

function toggleBatchMode() {
  batchMode.value = !batchMode.value;
  selectedKeys.value = new Set();
}

function toggleSelectItem(item?: CloudSongItem) {
  if (!item) return;
  const k = trackKey(item);
  const next = new Set(selectedKeys.value);
  if (next.has(k)) next.delete(k);
  else next.add(k);
  selectedKeys.value = next;
}

function toggleSelectAll() {
  if (selectedKeys.value.size === filteredSongs.value.length) {
    selectedKeys.value = new Set();
  } else {
    selectedKeys.value = new Set(filteredSongs.value.map(trackKey));
  }
}

async function deleteCloudItem(item: CloudSongItem) {
  const fid = item.kvId || item.fileId;
  if (!fid) return;
  try {
    const ok = await kugouApi.deleteCloudSongs([fid], item.mixSongId ? [item.mixSongId] : []);
    if (ok) {
      songs.value = songs.value.filter((s) => (s.kvId || s.fileId) !== fid);
      totalCount.value = Math.max(0, totalCount.value - 1);
      ui.showToast(t('common.done'));
    } else {
      ui.showToast(t('playlist.actionFailed'));
    }
  } catch {
    ui.showToast(t('playlist.actionFailed'));
  }
}

async function batchDeleteSelected() {
  if (!selectedSongs.value.length || batchDeleting.value) return;
  batchDeleting.value = true;
  try {
    const fileIds = selectedSongs.value.map((s) => s.kvId || s.fileId).filter((v): v is string | number => Boolean(v));
    const mixIds = selectedSongs.value.map((s) => s.mixSongId).filter((v): v is number => Boolean(v));
    if (!fileIds.length) return;
    const ok = await kugouApi.deleteCloudSongs(fileIds, mixIds);
    if (ok) {
      const removed = new Set(fileIds.map(String));
      songs.value = songs.value.filter((s) => !removed.has(String(s.kvId || s.fileId)));
      totalCount.value = Math.max(0, totalCount.value - fileIds.length);
      selectedKeys.value = new Set();
      batchMode.value = false;
      ui.showToast(`已從音樂雲端硬碟刪除 ${fileIds.length} 首曲目`);
    } else {
      ui.showToast(t('playlist.actionFailed'));
    }
  } catch {
    ui.showToast(t('playlist.actionFailed'));
  } finally {
    batchDeleting.value = false;
  }
}

function batchDownloadSelected() {
  if (!selectedSongs.value.length) return;
  void desktopDownloads.enqueueSongs(selectedSongs.value);
  ui.showToast(`已將 ${selectedSongs.value.length} 首雲端硬碟歌曲加入下載佇列`);
}

function batchAddToPlaylist() {
  if (!selectedSongs.value.length) return;
  ui.openAddToPlaylist(selectedSongs.value);
}

// Drag-and-drop audio files/folders into Cloud Disk
function onDomDragOver(ev: DragEvent) {
  if (!accounts.isLoggedIn) return;
  ev.preventDefault();
  isDragOver.value = true;
}

function onDomDragLeave(ev: DragEvent) {
  if (ev.currentTarget === ev.target) {
    isDragOver.value = false;
  }
}

function onDomDrop(ev: DragEvent) {
  ev.preventDefault();
  isDragOver.value = false;
  if (!accounts.isLoggedIn) return;
  const files = Array.from(ev.dataTransfer?.files || []);
  if (!files.length) return;
  const { added, rejected } = cloudUpload.enqueueWebFiles(files);
  if (added > 0) {
    const skipHint = rejected.length ? `（跳過 ${rejected.length} 個不相容/超限檔案）` : '';
    ui.showToast(`已接收拖拽並加入 ${added} 首到雲端硬碟上傳佇列${skipHint}`);
    openUploadModal('queue');
  } else if (rejected.length) {
    ui.showToast(rejected[0].reason);
  }
}

async function handleTauriDroppedPaths(paths: string[]) {
  if (!accounts.isLoggedIn || !paths.length) return;
  const filePaths: string[] = [];
  let skippedTooLarge = 0;
  for (const p of paths) {
    const clean = String(p || '').trim();
    if (!clean) continue;
    // Try scanning as folder first; if not a directory, enqueue as individual audio file
    try {
      const folderScan = await echoSystem.scanUploadFolderPaths(clean);
      filePaths.push(...folderScan.paths);
      skippedTooLarge += folderScan.skippedTooLarge;
    } catch {
      filePaths.push(clean);
    }
  }
  if (!filePaths.length) {
    ui.showToast(skippedTooLarge > 0 ? `拖拽音訊超過 100MB 限制（跳過 ${skippedTooLarge} 個）` : '未檢測到可上傳音訊檔案');
    return;
  }
  const count = cloudUpload.enqueueNativePaths(filePaths);
  ui.showToast(`已加入 ${count} 首本地音訊至雲端硬碟上傳佇列`);
  openUploadModal('queue');
}

function formatDur(sec?: number): string {
  const s = Math.max(0, Math.floor(Number(sec || 0)));
  if (s <= 0) return '--:--';
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

onMounted(async () => {
  void loadCloudSongs(true);
  stopUploadSub = cloudUpload.onCloudUploaded(() => {
    void loadCloudSongs(true);
  });
  if (isDesktopRuntime()) {
    stopTauriOver = await tauriListen('tauri://drag-enter', () => {
      if (accounts.isLoggedIn) isDragOver.value = true;
    }).catch(() => null);
    stopTauriLeave = await tauriListen('tauri://drag-leave', () => {
      isDragOver.value = false;
    }).catch(() => null);
    stopTauriDrop = await tauriListen<{ paths?: string[] }>('tauri://drag-drop', (payload) => {
      isDragOver.value = false;
      if (Array.isArray(payload?.paths) && payload.paths.length > 0) {
        void handleTauriDroppedPaths(payload.paths);
      }
    }).catch(() => null);
  }
});
watch(() => accounts.activeUserId, () => void loadCloudSongs(true));
onUnmounted(() => {
  coverAbort.aborted = true;
  stopUploadSub?.();
  stopTauriOver?.();
  stopTauriLeave?.();
  stopTauriDrop?.();
});
</script>

<template>
  <div
    class="h-full overflow-y-auto dt-scroll px-8 pt-6 pb-28 select-none dt-stage-pad relative"
    data-desktop-cloud-view
    @scroll.passive="handleScroll"
    @dragover="onDomDragOver"
    @dragleave="onDomDragLeave"
    @drop="onDomDrop"
  >
    <div class="dt-ambient-top-glow" aria-hidden="true" />

    <!-- Drag-and-Drop Overlay -->
    <div
      v-if="isDragOver"
      class="fixed inset-0 z-50 bg-black/45 flex items-center justify-center p-10 pointer-events-none"
      style="-webkit-backdrop-filter: blur(8px); backdrop-filter: blur(8px)"
    >
      <div class="max-w-md w-full rounded-[24px] border-2 border-dashed border-emerald-400 bg-[var(--bg-card)]/95 p-8 text-center space-y-2 shadow-2xl">
        <Icon :icon="iconCloudUpload" class="w-12 h-12 text-emerald-400 mx-auto" />
        <div class="text-[18px] font-bold text-[var(--text-primary)]">鬆開立即上傳到音樂雲端硬碟</div>
        <p class="text-[13px] text-[var(--text-secondary)] m-0">
          支援單曲與整個資料夾拖拽 · 自動匹配曲庫與秒傳 · 單檔案 ≤ 100MB
        </p>
      </div>
    </div>

    <div class="dt-stage-container max-w-[1320px] mx-auto space-y-5 relative z-10">
      <!-- Unified Editorial Cloud Header -->
      <header class="dt-page-header">
        <div class="min-w-0">
          <h1 class="dt-apple-title">
            {{ t('desktop.cloud.title') }}
          </h1>
          <div class="mt-1.5 flex flex-wrap items-center gap-3 text-[13px] text-[var(--text-secondary)]">
            <span>{{ t('desktop.cloud.subtitle', { count: totalCount }) }}</span>
            <div v-if="maxBytes > 0" class="flex items-center gap-2">
              <div class="w-28 h-1.5 rounded-full bg-[var(--dt-glass-pill-bg)] overflow-hidden">
                <div
                  class="h-full rounded-full bg-[var(--accent)] transition-all duration-300"
                  :style="{ width: `${storagePercent.toFixed(1)}%` }"
                />
              </div>
              <span class="text-[11.5px] font-mono text-[var(--text-tertiary)]">
                {{ formatBytes(usedBytes) }} / {{ formatBytes(maxBytes) }}
              </span>
            </div>
          </div>
        </div>

        <div class="flex flex-wrap items-center gap-2 shrink-0">
          <button
            v-if="filteredSongs.length"
            type="button"
            class="dt-spring-press h-8.5 px-4 rounded-lg border-0 bg-[var(--accent)] text-[var(--accent-fg)] text-[12.5px] font-semibold inline-flex items-center gap-1.5 cursor-pointer"
            @click="playAllCloud"
          >
            <Icon :icon="iconPlayerPlayFilled" class="w-3.5 h-3.5" />
            <span>{{ t('desktop.hero.playAll') }}</span>
          </button>

          <button
            v-if="accounts.isLoggedIn"
            type="button"
            class="dt-spring-press h-8.5 px-3.5 rounded-lg border border-emerald-500/35 bg-emerald-500/14 text-emerald-500 text-[12.5px] font-semibold inline-flex items-center gap-1.5 cursor-pointer"
            data-desktop-cloud-upload-trigger
            @click="openUploadModal('choose')"
          >
            <Icon :icon="iconCloudUpload" class="w-4 h-4" />
            <span>上傳到雲端硬碟</span>
            <span
              v-if="cloudUpload.activeCount > 0"
              class="px-1.5 py-0.2 rounded-full bg-emerald-500 text-white text-[10.5px] tabular-nums"
            >
              {{ cloudUpload.activeCount }}
            </span>
          </button>

          <button
            v-if="songs.length > 0"
            type="button"
            class="dt-ghost-btn"
            :class="{ '!border-[var(--accent)] !text-[var(--accent)]': batchMode }"
            @click="toggleBatchMode"
          >
            <Icon :icon="iconChecklist" class="w-4 h-4" />
            <span>{{ batchMode ? '退出多選' : '批次管理' }}</span>
          </button>

          <select
            v-if="songs.length > 0"
            v-model="sortMode"
            aria-label="雲端硬碟排序方式"
            class="h-8.5 px-2.5 rounded-lg bg-[var(--dt-glass-pill-bg)] border border-[var(--dt-panel-border)] text-[12px] text-[var(--text-primary)] outline-none cursor-pointer"
          >
            <option value="default">預設排序</option>
            <option value="title">按歌名</option>
            <option value="artist">按歌手</option>
            <option value="size">按檔案大小</option>
          </select>

          <div class="h-8.5 px-3 rounded-lg bg-[var(--dt-glass-pill-bg)] border border-[var(--dt-panel-border)] focus-within:border-[var(--accent)] flex items-center gap-2 min-w-[200px] transition-colors">
            <Icon :icon="iconSearch" class="w-3.5 h-3.5 text-[var(--text-tertiary)] shrink-0" />
            <input
              v-model="searchQuery"
              type="text"
              :placeholder="t('desktop.cloud.searchPlaceholder')"
              class="flex-1 min-w-0 bg-transparent border-0 outline-none text-[12.5px] text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)]"
            />
            <button
              v-if="searchQuery"
              type="button"
              class="w-4 h-4 border-0 bg-transparent text-[var(--text-secondary)] flex items-center justify-center cursor-pointer p-0"
              @click="searchQuery = ''"
            >
              <Icon :icon="iconX" class="w-3.5 h-3.5" />
            </button>
          </div>

          <button type="button" class="dt-ghost-btn" :disabled="loading" @click="loadCloudSongs(true)">
            <Icon :icon="iconRefresh" class="w-4 h-4" :class="{ 'animate-spin': loading }" />
            <span>{{ t('desktop.sidebar.refreshPlaylists') }}</span>
          </button>
        </div>
      </header>

      <!-- Live Upload Status Bar -->
      <div
        v-if="latestUploadTask"
        class="rounded-[14px] bg-[var(--dt-glass-card-bg)] border border-[var(--dt-panel-border)] px-4 py-3 flex items-center justify-between gap-4 cursor-pointer hover:border-emerald-500/45 transition-colors"
        @click="openUploadModal('queue')"
      >
        <div class="flex items-center gap-3 min-w-0 flex-1">
          <span class="w-8 h-8 rounded-lg bg-emerald-500/15 text-emerald-500 flex items-center justify-center shrink-0">
            <Icon :icon="iconCloudUpload" class="w-4.5 h-4.5" />
          </span>
          <div class="min-w-0 flex-1 space-y-1">
            <div class="flex items-center justify-between gap-2 text-[12.5px]">
              <span class="font-semibold text-[var(--text-primary)] truncate">
                {{ cloudUpload.activeCount > 0 ? `上傳佇列進行中 (${cloudUpload.activeCount})` : '最近上傳任務' }} · {{ latestUploadTask.title }}
              </span>
              <span class="text-[11.5px] text-[var(--text-secondary)] shrink-0">{{ latestUploadTask.message }}</span>
            </div>
            <div class="h-1.5 rounded-full bg-[var(--dt-glass-pill-bg)] overflow-hidden">
              <div
                class="h-full rounded-full bg-emerald-500 transition-all duration-200"
                :style="{ width: `${Math.max(4, latestUploadTask.percent)}%` }"
              />
            </div>
          </div>
        </div>
        <span class="text-[12px] font-semibold text-emerald-500 shrink-0">查看傳輸詳情</span>
      </div>

      <!-- Batch Action Bar -->
      <div
        v-if="batchMode && filteredSongs.length > 0"
        class="rounded-[14px] bg-[var(--dt-glass-card-bg)] border border-[var(--accent)]/35 px-4 py-2.5 flex flex-wrap items-center justify-between gap-3"
      >
        <div class="flex items-center gap-3">
          <button
            type="button"
            class="h-7.5 px-3 rounded-lg border border-[var(--dt-panel-border)] bg-[var(--dt-glass-pill-bg)] text-[12px] font-semibold text-[var(--text-primary)] cursor-pointer"
            @click="toggleSelectAll"
          >
            {{ selectedKeys.size === filteredSongs.length ? '取消全選' : `全選 (${filteredSongs.length})` }}
          </button>
          <span class="text-[12.5px] font-semibold text-[var(--text-primary)] tabular-nums">
            已選擇 {{ selectedSongs.length }} 首雲端硬碟曲目
          </span>
        </div>
        <div class="flex items-center gap-2">
          <button
            type="button"
            class="dt-ghost-btn"
            :disabled="!selectedSongs.length"
            @click="batchAddToPlaylist"
          >
            <Icon :icon="iconPlaylistAdd" class="w-4 h-4" />
            <span>加入播放清單</span>
          </button>
          <button
            type="button"
            class="dt-ghost-btn"
            :disabled="!selectedSongs.length"
            @click="batchDownloadSelected"
          >
            <Icon :icon="iconDownload" class="w-4 h-4" />
            <span>批次下載</span>
          </button>
          <button
            type="button"
            class="h-8 px-3.5 rounded-lg border-0 bg-rose-500 text-white text-[12.5px] font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-45"
            :disabled="!selectedSongs.length || batchDeleting"
            @click="batchDeleteSelected"
          >
            <Icon :icon="iconTrash" class="w-3.5 h-3.5" />
            <span>{{ batchDeleting ? '刪除中…' : '批次刪除' }}</span>
          </button>
        </div>
      </div>

      <!-- Content -->
      <DesktopEmptyState
        v-if="!accounts.isLoggedIn"
        :icon="iconCloud"
        :title="t('desktop.cloud.loginRequired')"
        :description="t('desktop.account.notLoggedInHint')"
      >
        <template #actions>
          <button
            type="button"
            class="dt-spring-press h-9 px-5 rounded-full border-0 bg-[var(--accent)] text-[var(--accent-fg)] text-[12.5px] font-semibold cursor-pointer"
            @click="ui.loginModalOpen = true"
          >
            {{ t('desktop.titlebar.login') }}
          </button>
        </template>
      </DesktopEmptyState>

      <div v-else-if="loading && !songs.length" class="space-y-2">
        <div v-for="i in 8" :key="i" class="h-[56px] rounded-[12px] dt-skeleton-shimmer" />
      </div>

      <DesktopEmptyState
        v-else-if="!filteredSongs.length"
        :icon="iconCloud"
        :title="searchQuery ? '未找到匹配的雲端硬碟歌曲' : t('desktop.cloud.empty')"
        description="拖拽本地音訊檔案或資料夾到視窗，或點擊下方按鈕上傳至私人音樂雲端硬碟（支援雲端秒傳）"
      >
        <template #actions>
          <button
            v-if="!searchQuery"
            type="button"
            class="dt-spring-press h-9 px-5 rounded-full border-0 bg-emerald-500 text-white text-[12.5px] font-semibold inline-flex items-center gap-1.5 cursor-pointer"
            @click="openUploadModal('choose')"
          >
            <Icon :icon="iconCloudUpload" class="w-4 h-4" />
            <span>上傳到雲端硬碟</span>
          </button>
        </template>
      </DesktopEmptyState>

      <div
        v-else
        class="rounded-[12px] bg-[var(--dt-glass-card-bg)] border border-[var(--dt-panel-border)] p-1.5 divide-y divide-[var(--dt-hairline)]"
        data-cloud-song-list
      >
        <div
          v-for="(item, idx) in filteredSongs"
          :key="trackKey(item)"
          class="group flex items-center gap-3 px-3 py-2.5 rounded-[10px] hover:bg-[var(--dt-hover-row)] transition-colors cursor-pointer"
          @dblclick="playCloudItem(item, idx)"
          @click="batchMode ? toggleSelectItem(item) : undefined"
        >
          <button
            v-if="batchMode"
            type="button"
            class="w-5 h-5 rounded-md border flex items-center justify-center shrink-0 p-0 cursor-pointer"
            :class="
              selectedKeys.has(trackKey(item))
                ? 'bg-[var(--accent)] border-[var(--accent)] text-[var(--accent-fg)]'
                : 'bg-transparent border-[var(--text-tertiary)]/50'
            "
            @click.stop="toggleSelectItem(item)"
          >
            <Icon v-if="selectedKeys.has(trackKey(item))" :icon="iconCheck" class="w-3.5 h-3.5" />
          </button>

          <!-- Real Album Cover + Hover Play Overlay -->
          <button
            type="button"
            class="dt-spring-press relative w-10 h-10 rounded-[8px] overflow-hidden bg-[var(--bg-subtle)] border border-[var(--dt-hairline)] flex items-center justify-center p-0 cursor-pointer shrink-0 shadow-2xs"
            data-cloud-item-cover
            @click.stop="playCloudItem(item, idx)"
          >
            <img
              v-if="item.coverUrl"
              :src="item.coverUrl"
              alt=""
              loading="lazy"
              class="w-full h-full object-cover"
            />
            <Icon v-else :icon="iconMusic" class="w-4 h-4 text-[var(--text-tertiary)]" />
            <span
              class="absolute inset-0 bg-black/48 text-white flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity"
            >
              <Icon :icon="iconPlayerPlayFilled" class="w-4 h-4 translate-x-[0.5px]" />
            </span>
          </button>

          <div class="flex-1 min-w-0">
            <div class="text-[13.5px] font-semibold text-[var(--text-primary)] truncate">{{ item.title }}</div>
            <div class="text-[11.5px] text-[var(--text-secondary)] truncate mt-0.5">
              {{ item.artist }}<span v-if="item.album"> · {{ item.album }}</span>
            </div>
          </div>

          <span v-if="item.fileSizeBytes" class="text-[11px] font-mono text-[var(--text-tertiary)] hidden sm:inline">
            {{ formatBytes(item.fileSizeBytes) }}
          </span>
          <span class="w-12 text-right text-[11.5px] font-medium tabular-nums text-[var(--text-tertiary)]">
            {{ formatDur(item.duration) }}
          </span>

          <!-- Hover Quick Actions: Play Next / Native Download / Delete -->
          <div v-if="!batchMode" class="flex items-center gap-1 opacity-0 group-hover:opacity-100 transition-opacity">
            <button
              type="button"
              class="w-7.5 h-7.5 rounded-lg border-0 bg-transparent hover:bg-[var(--bg-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] flex items-center justify-center cursor-pointer"
              :title="t('desktop.context.playNext')"
              @click.stop="
                player.addToQueueNext(item);
                ui.showToast(t('desktop.context.addedNext'));
              "
            >
              <Icon :icon="iconPlayerTrackNext" class="w-4 h-4" />
            </button>

            <button
              type="button"
              class="w-7.5 h-7.5 rounded-lg border-0 bg-transparent hover:bg-[var(--bg-subtle)] text-[var(--text-secondary)] hover:am-accent-text flex items-center justify-center cursor-pointer"
              :title="t('desktop.context.download')"
              @click.stop="desktopDownloads.enqueueSongs([item])"
            >
              <Icon :icon="iconDownload" class="w-4 h-4" />
            </button>

            <button
              type="button"
              class="w-7.5 h-7.5 rounded-lg border-0 bg-transparent hover:bg-rose-500/15 text-[var(--text-tertiary)] hover:text-rose-500 flex items-center justify-center cursor-pointer"
              :title="t('common.delete')"
              @click.stop="deleteCloudItem(item)"
            >
              <Icon :icon="iconTrash" class="w-4 h-4" />
            </button>
          </div>
        </div>
      </div>

      <!-- Load More Pagination Button -->
      <div v-if="hasMore" class="flex justify-center pt-1">
        <button
          type="button"
          class="dt-ghost-btn"
          :disabled="loadingMore"
          @click="loadCloudSongs(false)"
        >
          {{ loadingMore ? '正在載入更多雲端硬碟曲目…' : `載入更多（已顯示 ${songs.length} / ${totalCount}）` }}
        </button>
      </div>
    </div>

    <CloudUploadModal
      :open="uploadModalOpen"
      variant="desktop"
      :initial-tab="uploadModalTab"
      @close="uploadModalOpen = false"
    />
  </div>
</template>
