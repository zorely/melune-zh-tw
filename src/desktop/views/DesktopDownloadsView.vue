<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';
import { Icon } from '@iconify/vue';
import iconPlus from '@iconify/icons-tabler/plus';
import iconFolderOpen from '@iconify/icons-tabler/folder-open';
import iconFolderPlus from '@iconify/icons-tabler/folder-plus';
import iconLink from '@iconify/icons-tabler/link';
import iconSearch from '@iconify/icons-tabler/search';
import iconTrash from '@iconify/icons-tabler/trash';
import iconPlayerPlayFilled from '@iconify/icons-tabler/player-play-filled';
import iconPlayerPause from '@iconify/icons-tabler/player-pause';
import iconRefresh from '@iconify/icons-tabler/refresh';
import iconSparkles from '@iconify/icons-tabler/sparkles';
import iconX from '@iconify/icons-tabler/x';
import iconCheck from '@iconify/icons-tabler/check';
import iconMusic from '@iconify/icons-tabler/music';
import iconPlaylist from '@iconify/icons-tabler/playlist';
import iconListCheck from '@iconify/icons-tabler/list-check';
import iconDownload from '@iconify/icons-tabler/download';
import iconDisc from '@iconify/icons-tabler/disc';
import type { AudioQuality, PlaylistSummary, Song } from '@/types/music';
import { kugouApi } from '@/services/kugou/kugouEngine';
import { getPlaylistCacheKey } from '@/services/playback/playlistCoverResolver';
import { readPlaylistSnapshot } from '@/services/playback/playlistSnapshotCache';
import { usePlayerStore } from '@/stores/player';
import { usePlaylistsStore } from '@/stores/playlists';
import { useI18n } from '@/i18n';
import DesktopSegmentedGlider from '../components/DesktopSegmentedGlider.vue';
import DesktopSmartImage from '../components/DesktopSmartImage.vue';
import {
  useDesktopDownloadStore,
  type DesktopDownloadTask,
  type DownloadFileNameFormat,
} from '../desktopDownloadStore';
import { formatFileSize } from '../localAudioHelper';

const player = usePlayerStore();
const playlistsStore = usePlaylistsStore();
const downloads = useDesktopDownloadStore();
const { t, effectiveLocale } = useI18n();
const isEn = computed(() => effectiveLocale.value === 'en');

type DownloadTab = 'active' | 'done' | 'pick' | 'settings';

const activeTab = ref<DownloadTab>('active');
const searchQuery = ref('');
const batchManageMode = ref(false);
const selectedTaskIds = ref<Set<string>>(new Set());
const confirmDialog = ref<{ kind: 'cancelAll' | 'clearDone'; title: string; desc: string } | null>(null);

// Inline 2-pane Track Picker state (Tab 3: pick)
const pickerSourceMode = ref<'queue' | 'playlist'>('queue');
const selectedPlaylistId = ref<string>('');
const playlistSongs = ref<Song[]>([]);
const loadingPickerTracks = ref(false);
const pickerSearchQuery = ref('');
const pickerSelectedKeys = ref<Set<string>>(new Set());

const tabOptions = computed(() => [
  { id: 'active', label: `${t('desktop.downloads.tabActive')} (${downloads.activeTabCount})` },
  { id: 'done', label: `${t('desktop.downloads.tabDone')} (${downloads.completedTasks.length})` },
  { id: 'pick', label: isEn.value ? 'Pick Tracks' : '挑歌下載' },
  { id: 'settings', label: isEn.value ? 'Policy' : '下載策略' },
]);

const qualityOptions = computed(() => [
  { id: 'flac', label: 'FLAC 無損' },
  { id: '320', label: '320k HQ' },
  { id: '128', label: '128k 標準' },
]);

const nameFormatOptions = computed(() => [
  { id: 'artist-title', label: t('desktop.downloads.fmtArtistTitle') },
  { id: 'title-artist', label: t('desktop.downloads.fmtTitleArtist') },
  { id: 'title', label: t('desktop.downloads.fmtTitleOnly') },
]);

const concurrencyOptions = [
  { id: '1', label: '1 執行緒' },
  { id: '2', label: '2 執行緒' },
  { id: '3', label: '3 執行緒' },
  { id: '4', label: '4 執行緒' },
];

const visibleTasks = computed<DesktopDownloadTask[]>(() => {
  const base = activeTab.value === 'done' ? downloads.completedTasks : downloads.activeTasks;
  const kw = searchQuery.value.trim().toLowerCase();
  if (!kw) return base;
  return base.filter(
    (task) =>
      task.song.title.toLowerCase().includes(kw) ||
      task.song.artist.toLowerCase().includes(kw) ||
      task.song.album.toLowerCase().includes(kw),
  );
});

const shortDirLabel = computed(() => {
  const raw = downloads.downloadDir.trim();
  if (!raw) return 'Music / MIYIN';
  const parts = raw.replace(/\\/g, '/').split('/').filter(Boolean);
  return parts.length > 2 ? `…/${parts.slice(-2).join('/')}` : raw;
});

const activePlaylist = computed<PlaylistSummary | null>(
  () => playlistsStore.playlists.find((p) => p.id === selectedPlaylistId.value) || null,
);

function pickerSongKey(song: Song, idx: number): string {
  return (song.hash || song.id || `idx_${idx}`).toLowerCase();
}

const rawPickerSongs = computed<Song[]>(() =>
  pickerSourceMode.value === 'queue' ? player.queue : playlistSongs.value,
);

const filteredPickerSongs = computed(() => {
  const q = pickerSearchQuery.value.trim().toLowerCase();
  return rawPickerSongs.value
    .map((song, idx) => ({ song, key: pickerSongKey(song, idx) }))
    .filter(({ song }) => {
      if (!q) return true;
      return (
        song.title.toLowerCase().includes(q) ||
        song.artist.toLowerCase().includes(q) ||
        song.album.toLowerCase().includes(q)
      );
    });
});

const pickerSelectedSummary = computed(() => {
  const chosen: Song[] = [];
  let skippedDone = 0;
  for (let i = 0; i < rawPickerSongs.value.length; i += 1) {
    const s = rawPickerSongs.value[i];
    if (!pickerSelectedKeys.value.has(pickerSongKey(s, i))) continue;
    chosen.push(s);
    if (downloads.skipExisting && downloads.isSongAlreadyDownloaded(s)) {
      skippedDone += 1;
    }
  }
  return {
    chosen,
    total: chosen.length,
    skippedDone,
    actual: Math.max(0, chosen.length - skippedDone),
  };
});

async function selectPickerPlaylist(pl: PlaylistSummary) {
  pickerSourceMode.value = 'playlist';
  selectedPlaylistId.value = pl.id;
  pickerSelectedKeys.value = new Set();
  loadingPickerTracks.value = true;
  try {
    const cacheKey = getPlaylistCacheKey(pl);
    const snap = await readPlaylistSnapshot(cacheKey).catch(() => null);
    if (snap?.songs?.length) {
      playlistSongs.value = snap.songs;
      loadingPickerTracks.value = false;
      return;
    }
    const res = await kugouApi.getPlaylistTracksPaged({
      globalCollectionId: pl.globalCollectionId || pl.id,
      listId: pl.listId,
      page: 1,
      pagesize: 200,
    });
    playlistSongs.value = res.songs || [];
  } catch {
    playlistSongs.value = [];
  } finally {
    loadingPickerTracks.value = false;
  }
}

function selectPickerQueue() {
  pickerSourceMode.value = 'queue';
  pickerSelectedKeys.value = new Set();
}

function togglePickerSong(key: string) {
  const next = new Set(pickerSelectedKeys.value);
  if (next.has(key)) next.delete(key);
  else next.add(key);
  pickerSelectedKeys.value = next;
}

function toggleSelectAllPickerVisible() {
  if (
    filteredPickerSongs.value.length > 0 &&
    filteredPickerSongs.value.every((item) => pickerSelectedKeys.value.has(item.key))
  ) {
    pickerSelectedKeys.value = new Set();
    return;
  }
  const next = new Set(pickerSelectedKeys.value);
  for (const item of filteredPickerSongs.value) {
    next.add(item.key);
  }
  pickerSelectedKeys.value = next;
}

async function submitPickerEnqueue(startPaused: boolean) {
  const list = pickerSelectedSummary.value.chosen;
  if (!list.length) return;
  const subfolder =
    pickerSourceMode.value === 'playlist' && downloads.playlistSubfolder && activePlaylist.value
      ? activePlaylist.value.name
      : undefined;
  await downloads.enqueueSongs(list, {
    subfolder,
    startPaused,
    skipExisting: downloads.skipExisting,
  });
  pickerSelectedKeys.value = new Set();
  activeTab.value = 'active';
}

watch(activeTab, async (tab) => {
  batchManageMode.value = false;
  selectedTaskIds.value = new Set();
  if (tab === 'pick') {
    if (!playlistsStore.playlists.length) {
      await playlistsStore.fetchPlaylists(false).catch(() => {});
    }
    if (pickerSourceMode.value === 'playlist' && !selectedPlaylistId.value && playlistsStore.playlists.length) {
      void selectPickerPlaylist(playlistsStore.playlists[0]);
    } else if (player.queue.length === 0 && playlistsStore.playlists.length && !selectedPlaylistId.value) {
      void selectPickerPlaylist(playlistsStore.playlists[0]);
    }
  }
});

function toggleBatchMode() {
  batchManageMode.value = !batchManageMode.value;
  if (!batchManageMode.value) {
    selectedTaskIds.value = new Set();
  }
}

function toggleSelectTask(id: string) {
  const next = new Set(selectedTaskIds.value);
  if (next.has(id)) next.delete(id);
  else next.add(id);
  selectedTaskIds.value = next;
}

function selectAllVisibleTasks() {
  if (selectedTaskIds.value.size === visibleTasks.value.length && visibleTasks.value.length > 0) {
    selectedTaskIds.value = new Set();
    return;
  }
  selectedTaskIds.value = new Set(visibleTasks.value.map((task) => task.id));
}

function statusText(task: DesktopDownloadTask): string {
  if (task.status === 'queued') return task.stageDetail || t('desktop.downloads.statusQueued');
  if (task.status === 'resolving') return task.stageDetail || t('desktop.downloads.statusResolving');
  if (task.status === 'tagging') return task.stageDetail || t('desktop.downloads.statusTagging');
  if (task.status === 'paused') return t('desktop.downloads.statusPaused');
  if (task.status === 'downloading') {
    const spd = task.speedBytesPerSec > 0 ? ` · ${formatFileSize(task.speedBytesPerSec)}/s` : '';
    return `${task.stageDetail || t('desktop.downloads.tabActive')} ${task.progress}%${spd}`;
  }
  if (task.status === 'done') {
    const extras: string[] = [formatFileSize(task.totalBytes || task.receivedBytes)];
    if (task.lrcWritten) extras.push('.LRC');
    if (task.unblocked) extras.push(t('desktop.downloads.unblockedBadge'));
    return extras.join(' · ');
  }
  if (task.status === 'cancelled') return t('desktop.downloads.statusCancelled');
  return task.errorMessage || t('desktop.downloads.statusError');
}

function requestConfirmCancelAll() {
  confirmDialog.value = {
    kind: 'cancelAll',
    title: t('desktop.downloads.confirmCancelAllTitle'),
    desc: t('desktop.downloads.confirmCancelAllDesc'),
  };
}

function requestConfirmClearDone() {
  confirmDialog.value = {
    kind: 'clearDone',
    title: t('desktop.downloads.confirmClearDoneTitle'),
    desc: t('desktop.downloads.confirmClearDoneDesc'),
  };
}

async function executeConfirmDialog() {
  const dlg = confirmDialog.value;
  confirmDialog.value = null;
  if (!dlg) return;
  if (dlg.kind === 'cancelAll') {
    await downloads.cancelAllActive();
  } else {
    downloads.clearFinished();
  }
}

async function runBatchPause() {
  await downloads.batchPause(Array.from(selectedTaskIds.value));
  selectedTaskIds.value = new Set();
}

function runBatchResume() {
  downloads.batchResume(Array.from(selectedTaskIds.value));
  selectedTaskIds.value = new Set();
}

async function runBatchCancel() {
  await downloads.batchCancel(Array.from(selectedTaskIds.value));
  selectedTaskIds.value = new Set();
}

function runBatchRemove() {
  downloads.batchRemove(Array.from(selectedTaskIds.value));
  selectedTaskIds.value = new Set();
}

onMounted(() => {
  void downloads.ensureInitialized();
  if (downloads.activeTabCount === 0 && downloads.completedTasks.length > 0) {
    activeTab.value = 'done';
  }
});
</script>

<template>
  <div
    class="h-full flex flex-col overflow-hidden select-none relative"
    data-desktop-downloads-view
  >
    <div class="dt-ambient-top-glow" aria-hidden="true" />

    <!-- Top Fixed Editorial Header + Inline Metric Capsules + 4-Tab Segmented Glider -->
    <div class="px-8 pt-6 pb-4 shrink-0 relative z-10 dt-stage-pad-x">
      <div class="dt-stage-container max-w-[1360px] mx-auto space-y-4">
        <header class="dt-page-header !pb-3">
          <div class="min-w-0">
            <h1 class="dt-apple-title">{{ t('desktop.downloads.title') }}</h1>
            <div class="flex flex-wrap items-center gap-2 mt-2" data-downloads-overview-strip>
              <span class="dt-glass-pill-control px-2.5 py-1 rounded-full text-[11.5px] font-medium text-[var(--text-secondary)] tabular-nums">
                已下載 <strong class="am-accent-text font-bold">{{ downloads.completedTasks.length }}</strong> 首 · {{ formatFileSize(downloads.totalCompletedBytes) }}
              </span>
              <span class="dt-glass-pill-control px-2.5 py-1 rounded-full text-[11.5px] font-medium text-[var(--text-secondary)] tabular-nums">
                佇列 <strong class="text-[var(--text-primary)] font-bold">{{ downloads.activeCount }}</strong>
                <template v-if="downloads.currentTotalSpeedBytesPerSec > 0">
                  · {{ formatFileSize(downloads.currentTotalSpeedBytesPerSec) }}/s
                </template>
              </span>
              <button
                type="button"
                class="dt-glass-pill-control px-2.5 py-1 rounded-full text-[11.5px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer transition-colors"
                @click="activeTab = 'settings'"
              >
                {{ downloads.preferredQuality.toUpperCase() }} · {{ downloads.maxConcurrency }}× · {{ downloads.writeLrc ? '.LRC' : '純音訊' }}
              </button>
              <button
                type="button"
                class="dt-glass-pill-control px-2.5 py-1 rounded-full text-[11.5px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] inline-flex items-center gap-1 cursor-pointer transition-colors"
                @click="downloads.openDownloadDir()"
              >
                <Icon :icon="iconFolderOpen" class="w-3.5 h-3.5 am-accent-text" />
                <span class="max-w-[180px] truncate">{{ shortDirLabel }}</span>
              </button>
            </div>
          </div>

          <div class="flex items-center flex-wrap gap-2 shrink-0">
            <button
              type="button"
              class="dt-spring-press h-8.5 px-4 rounded-full border-0 bg-[var(--accent)] text-[var(--accent-fg)] text-[12.5px] font-semibold inline-flex items-center gap-1.5 cursor-pointer"
              data-downloads-add-from-playlist-btn
              @click="activeTab = 'pick'"
            >
              <Icon :icon="iconPlus" class="w-4 h-4" />
              <span>挑歌下載</span>
            </button>
            <button type="button" class="dt-ghost-btn !rounded-full" @click="downloads.openDownloadDir()">
              <Icon :icon="iconFolderOpen" class="w-4 h-4" />
              <span>{{ t('desktop.downloads.openDir') }}</span>
            </button>
          </div>
        </header>

        <!-- 4-Tab Inline Workbench Switcher + Contextual Search -->
        <div class="flex flex-wrap items-center justify-between gap-3">
          <DesktopSegmentedGlider
            :model-value="activeTab"
            :options="tabOptions"
            data-downloads-tabs
            @update:model-value="(val) => (activeTab = val as DownloadTab)"
          />

          <div v-if="activeTab === 'active' || activeTab === 'done'" class="flex items-center gap-2 flex-wrap">
            <div class="h-8.5 w-[210px] px-3 rounded-full dt-glass-pill-control focus-within:border-[var(--accent)] flex items-center gap-2">
              <Icon :icon="iconSearch" class="w-3.5 h-3.5 text-[var(--text-tertiary)] shrink-0" />
              <input
                v-model="searchQuery"
                type="text"
                :placeholder="t('playlist.searchPlaceholder')"
                class="flex-1 min-w-0 bg-transparent border-0 outline-none text-[12px] text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)]"
              />
            </div>

            <button
              v-if="visibleTasks.length > 0"
              type="button"
              class="h-8.5 px-3.5 rounded-full border text-[12px] font-semibold inline-flex items-center gap-1.5 cursor-pointer transition-colors"
              :class="
                batchManageMode
                  ? 'bg-[var(--accent)] text-[var(--accent-fg)] border-transparent'
                  : 'bg-transparent border-[var(--dt-panel-border)] text-[var(--text-primary)] hover:bg-[var(--dt-hover-row)]'
              "
              data-downloads-batch-toggle
              @click="toggleBatchMode"
            >
              <Icon :icon="iconListCheck" class="w-3.5 h-3.5" />
              <span>{{ batchManageMode ? t('desktop.downloads.doneBatch') : t('desktop.downloads.batchManage') }}</span>
            </button>
          </div>
        </div>
      </div>
    </div>

    <!-- ==================== TAB 1 & TAB 2: ACTIVE / DONE TASK LIST ==================== -->
    <div
      v-if="activeTab === 'active' || activeTab === 'done'"
      class="flex-1 min-h-0 overflow-y-auto dt-scroll px-8 pb-28 relative z-10 dt-stage-pad-x"
    >
      <div class="dt-stage-container max-w-[1360px] mx-auto space-y-3">
        <div
          v-if="visibleTasks.length > 0"
          class="flex flex-wrap items-center justify-between gap-2 px-1 text-[12px]"
        >
          <div class="flex items-center gap-2">
            <button
              v-if="batchManageMode"
              type="button"
              class="dt-ghost-btn !h-7 !px-2.5 !rounded-full !text-[12px]"
              @click="selectAllVisibleTasks"
            >
              {{ selectedTaskIds.size === visibleTasks.length ? t('common.clear') : t('desktop.downloads.selectAll') }}
            </button>
            <span
              v-if="activeTab === 'active' && downloads.currentTotalSpeedBytesPerSec > 0"
              class="am-accent-text font-semibold tabular-nums"
            >
              ● {{ formatFileSize(downloads.currentTotalSpeedBytesPerSec) }}/s
            </span>
          </div>

          <div class="flex items-center flex-wrap gap-1.5">
            <template v-if="activeTab === 'active'">
              <button
                v-if="downloads.activeCount > 0"
                type="button"
                class="dt-ghost-btn !h-7.5 !px-3 !rounded-full !text-[12px]"
                data-downloads-pause-all-btn
                @click="downloads.pauseAll()"
              >
                <Icon :icon="iconPlayerPause" class="w-3.5 h-3.5" />
                <span>{{ t('desktop.downloads.pauseAll') }}</span>
              </button>
              <button
                v-if="downloads.pausedCount > 0"
                type="button"
                class="dt-ghost-btn !h-7.5 !px-3 !rounded-full !text-[12px]"
                data-downloads-resume-all-btn
                @click="downloads.resumeAll()"
              >
                <Icon :icon="iconPlayerPlayFilled" class="w-3.5 h-3.5" />
                <span>{{ t('desktop.downloads.resumeAll') }}</span>
              </button>
              <button
                v-if="downloads.failedCount > 0"
                type="button"
                class="dt-ghost-btn !h-7.5 !px-3 !rounded-full !text-[12px]"
                data-downloads-retry-all-btn
                @click="downloads.retryAllFailed()"
              >
                <Icon :icon="iconRefresh" class="w-3.5 h-3.5" />
                <span>{{ t('desktop.downloads.retryAll') }}</span>
              </button>
              <button
                v-if="downloads.activeCount > 0 || downloads.pausedCount > 0"
                type="button"
                class="dt-ghost-btn !h-7.5 !px-3 !rounded-full !text-[12px] hover:!text-rose-500"
                @click="requestConfirmCancelAll"
              >
                <Icon :icon="iconX" class="w-3.5 h-3.5" />
                <span>{{ t('desktop.downloads.cancelAll') }}</span>
              </button>
            </template>
            <template v-else>
              <button
                type="button"
                class="dt-ghost-btn !h-7.5 !px-3 !rounded-full !text-[12px] hover:!text-rose-500"
                @click="requestConfirmClearDone"
              >
                <Icon :icon="iconTrash" class="w-3.5 h-3.5" />
                <span>{{ t('desktop.downloads.clearDone') }}</span>
              </button>
            </template>
          </div>
        </div>

        <!-- Minimal Apple Music Empty State (Zero bulky promo cards!) -->
        <section
          v-if="!visibleTasks.length"
          class="dt-glass-card rounded-[20px] py-16 px-6 flex flex-col items-center justify-center text-center gap-3"
          data-downloads-empty-state
        >
          <span class="w-12 h-12 rounded-2xl dt-glass-pill-control flex items-center justify-center text-[var(--text-tertiary)]">
            <Icon :icon="iconDownload" class="w-6 h-6" />
          </span>
          <div class="text-[15px] font-bold text-[var(--text-primary)]">
            {{ activeTab === 'done' ? '還沒有已下載的曲目' : '當前沒有進行中的下載任務' }}
          </div>
          <p class="text-[12.5px] text-[var(--text-secondary)] m-0 max-w-[380px]">
            從你的播放清單或當前播放佇列批次挑歌，支援 FLAC 無損、內嵌封面標籤與雙語 .LRC 同步寫入。
          </p>
          <button
            type="button"
            class="mt-1 dt-spring-press h-9 px-5 rounded-full border-0 bg-[var(--accent)] text-[var(--accent-fg)] text-[12.5px] font-semibold inline-flex items-center gap-1.5 cursor-pointer"
            @click="activeTab = 'pick'"
          >
            <Icon :icon="iconPlus" class="w-4 h-4" />
            <span>前往挑歌下載</span>
          </button>
        </section>

        <!-- Clean Liquid Glass Task List -->
        <section v-else class="dt-glass-card rounded-[18px] p-1.5 divide-y divide-[var(--dt-hairline)]">
          <div
            v-for="task in visibleTasks"
            :key="task.id"
            class="group flex items-center gap-3.5 px-3 py-2.5 rounded-[12px] hover:bg-[var(--dt-hover-row)] transition-colors"
            :class="selectedTaskIds.has(task.id) ? 'bg-[var(--dt-selected-row)]' : ''"
            data-desktop-download-row
            @click="batchManageMode && toggleSelectTask(task.id)"
            @dblclick="!batchManageMode && task.status === 'done' && downloads.playDownloadedTask(task)"
          >
            <button
              v-if="batchManageMode"
              type="button"
              class="w-5 h-5 rounded-full border flex items-center justify-center shrink-0 cursor-pointer"
              :class="
                selectedTaskIds.has(task.id)
                  ? 'bg-[var(--accent)] border-transparent text-[var(--accent-fg)]'
                  : 'border-[var(--dt-panel-border)] bg-transparent'
              "
              @click.stop="toggleSelectTask(task.id)"
            >
              <Icon v-if="selectedTaskIds.has(task.id)" :icon="iconCheck" class="w-3 h-3" />
            </button>

            <div class="w-11 h-11 rounded-[10px] overflow-hidden bg-[var(--bg-subtle)] border border-[var(--dt-hairline)] shrink-0">
              <DesktopSmartImage
                :src="task.song.coverUrl"
                :alt="task.song.title"
                :seed="task.song.hash || task.song.title"
                class="w-full h-full object-cover"
              />
            </div>

            <div class="flex-1 min-w-0 space-y-1">
              <div class="flex items-center gap-2 min-w-0">
                <span class="text-[13.5px] font-semibold text-[var(--text-primary)] truncate">
                  {{ task.song.title }}
                </span>
                <span class="px-2 py-[1px] rounded-full text-[10px] font-bold uppercase bg-[var(--dt-glass-pill-bg)] text-[var(--text-secondary)] shrink-0">
                  {{ task.quality }}
                </span>
                <span v-if="task.status === 'done'" class="inline-flex items-center text-emerald-500 shrink-0">
                  <Icon :icon="iconCheck" class="w-3.5 h-3.5" />
                </span>
              </div>

              <div
                class="text-[11.5px] truncate"
                :class="task.status === 'error' ? 'text-rose-500' : 'text-[var(--text-secondary)]'"
              >
                {{ task.song.artist }} · {{ statusText(task) }}
              </div>

              <div
                v-if="task.status === 'queued' || task.status === 'resolving' || task.status === 'downloading' || task.status === 'tagging'"
                class="h-1.5 w-full max-w-[380px] rounded-full bg-[var(--bg-subtle)] overflow-hidden"
              >
                <div
                  class="h-full rounded-full bg-[var(--accent)] transition-all duration-200"
                  :style="{ width: `${Math.max(4, task.progress)}%` }"
                />
              </div>
            </div>

            <div v-if="!batchManageMode" class="flex items-center gap-1 shrink-0">
              <button
                v-if="task.status === 'done'"
                type="button"
                class="w-8 h-8 rounded-full border-0 bg-transparent hover:bg-[var(--bg-subtle)] text-[var(--text-primary)] flex items-center justify-center cursor-pointer"
                :title="t('desktop.table.play')"
                @click.stop="downloads.playDownloadedTask(task)"
              >
                <Icon :icon="iconPlayerPlayFilled" class="w-4 h-4" />
              </button>
              <button
                v-if="task.status === 'done' && (task.savedPath || task.contentUri)"
                type="button"
                class="w-8 h-8 rounded-full border-0 bg-transparent hover:bg-[var(--bg-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] flex items-center justify-center cursor-pointer"
                :title="t('desktop.downloads.revealFile')"
                data-download-reveal-btn
                @click.stop="downloads.revealTaskFile(task)"
              >
                <Icon :icon="iconFolderOpen" class="w-4 h-4" />
              </button>
              <button
                v-if="task.status === 'queued' || task.status === 'resolving' || task.status === 'downloading'"
                type="button"
                class="w-8 h-8 rounded-full border-0 bg-transparent hover:bg-[var(--bg-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] flex items-center justify-center cursor-pointer"
                :title="t('desktop.downloads.pauseOne')"
                @click.stop="downloads.pauseTask(task.id)"
              >
                <Icon :icon="iconPlayerPause" class="w-4 h-4" />
              </button>
              <button
                v-if="task.status === 'paused'"
                type="button"
                class="w-8 h-8 rounded-full border-0 bg-transparent hover:bg-[var(--bg-subtle)] am-accent-text flex items-center justify-center cursor-pointer"
                :title="t('desktop.downloads.resumeOne')"
                @click.stop="downloads.resumeTask(task.id)"
              >
                <Icon :icon="iconPlayerPlayFilled" class="w-4 h-4" />
              </button>
              <button
                v-if="task.status === 'error' || task.status === 'cancelled'"
                type="button"
                class="w-8 h-8 rounded-full border-0 bg-transparent hover:bg-[var(--bg-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] flex items-center justify-center cursor-pointer"
                :title="t('desktop.downloads.retry')"
                @click.stop="downloads.retryTask(task.id)"
              >
                <Icon :icon="iconRefresh" class="w-4 h-4" />
              </button>
              <button
                v-if="task.status === 'error' || task.status === 'paused'"
                type="button"
                class="h-7 px-2.5 rounded-full border border-[var(--dt-panel-border)] bg-transparent hover:bg-[var(--dt-hover-row)] text-[11px] font-semibold am-accent-text inline-flex items-center gap-1 cursor-pointer"
                :title="t('desktop.downloads.retryUnblock')"
                data-download-unblock-retry-btn
                @click.stop="downloads.retryWithUnblock(task.id)"
              >
                <Icon :icon="iconSparkles" class="w-3.5 h-3.5" />
                <span>{{ t('desktop.downloads.retryUnblock') }}</span>
              </button>
              <button
                v-if="task.status === 'queued' || task.status === 'resolving' || task.status === 'downloading'"
                type="button"
                class="w-8 h-8 rounded-full border-0 bg-transparent hover:bg-[var(--bg-subtle)] text-[var(--text-secondary)] hover:text-rose-500 flex items-center justify-center cursor-pointer"
                :title="t('common.cancel')"
                @click.stop="downloads.cancelTask(task.id)"
              >
                <Icon :icon="iconX" class="w-4 h-4" />
              </button>
              <button
                v-else
                type="button"
                class="w-8 h-8 rounded-full border-0 bg-transparent hover:bg-[var(--bg-subtle)] text-[var(--text-tertiary)] hover:text-rose-500 flex items-center justify-center cursor-pointer opacity-0 group-hover:opacity-100 transition-opacity"
                :title="t('common.delete')"
                @click.stop="downloads.removeTask(task.id)"
              >
                <Icon :icon="iconTrash" class="w-4 h-4" />
              </button>
            </div>
          </div>
        </section>
      </div>
    </div>

    <!-- ==================== TAB 3: INLINE 2-PANE LIQUID GLASS TRACK PICKER ==================== -->
    <div
      v-else-if="activeTab === 'pick'"
      class="flex-1 min-h-0 px-8 pb-24 relative z-10 overflow-hidden dt-stage-pad-x"
      data-downloads-inline-picker
    >
      <div class="dt-stage-container max-w-[1360px] mx-auto h-full flex gap-4 min-h-0">
        <!-- Left Source Column (Queue + Playlists) -->
        <aside class="w-[240px] xl:w-[270px] shrink-0 h-full dt-glass-card rounded-[18px] p-2.5 flex flex-col min-h-0">
          <button
            type="button"
            class="w-full px-3 py-2.5 rounded-[12px] border-0 flex items-center gap-2.5 text-left cursor-pointer transition-colors shrink-0"
            :class="
              pickerSourceMode === 'queue'
                ? 'bg-[var(--dt-selected-row)] am-accent-text font-semibold'
                : 'bg-transparent text-[var(--text-primary)] hover:bg-[var(--dt-hover-row)]'
            "
            @click="selectPickerQueue"
          >
            <Icon :icon="iconMusic" class="w-4 h-4 shrink-0" />
            <span class="flex-1 text-[13px] truncate">當前播放佇列</span>
            <span class="text-[11px] tabular-nums opacity-70">{{ player.queue.length }}</span>
          </button>

          <div class="px-3 pt-3 pb-1.5 text-[10.5px] font-bold uppercase tracking-[0.06em] text-[var(--text-tertiary)]">
            我的播放清單 ({{ playlistsStore.playlists.length }})
          </div>

          <div class="flex-1 min-h-0 overflow-y-auto dt-scroll space-y-0.5 pr-0.5">
            <button
              v-for="pl in playlistsStore.playlists"
              :key="pl.id"
              type="button"
              class="w-full px-2.5 py-2 rounded-[11px] border-0 flex items-center gap-2.5 text-left cursor-pointer transition-colors"
              :class="
                pickerSourceMode === 'playlist' && selectedPlaylistId === pl.id
                  ? 'bg-[var(--dt-selected-row)] am-accent-text font-semibold'
                  : 'bg-transparent text-[var(--text-primary)] hover:bg-[var(--dt-hover-row)]'
              "
              @click="selectPickerPlaylist(pl)"
            >
              <div class="w-8 h-8 rounded-[8px] overflow-hidden bg-[var(--bg-subtle)] shrink-0">
                <DesktopSmartImage
                  :src="pl.coverUrl"
                  :alt="pl.name"
                  :seed="pl.id"
                  class="w-full h-full object-cover"
                />
              </div>
              <div class="flex-1 min-w-0">
                <div class="text-[12.5px] truncate">{{ pl.name }}</div>
                <div class="text-[10.5px] text-[var(--text-tertiary)] tabular-nums">{{ pl.trackCount }} 首</div>
              </div>
            </button>
            <div v-if="!playlistsStore.playlists.length" class="py-8 px-3 text-center text-[11.5px] text-[var(--text-tertiary)]">
              <Icon :icon="iconPlaylist" class="w-5 h-5 mx-auto mb-1.5 opacity-50" />
              登入後可從雲端播放清單批次挑歌
            </div>
          </div>
        </aside>

        <!-- Right High-Contrast Checklist Workbench -->
        <section class="flex-1 min-w-0 h-full dt-glass-card rounded-[18px] flex flex-col overflow-hidden">
          <!-- Picker Top Filter Toolbar -->
          <div class="px-4 py-3 border-b border-[var(--dt-hairline)] flex flex-wrap items-center justify-between gap-2.5 shrink-0">
            <div class="flex-1 min-w-[180px] max-w-[340px] h-8.5 px-3 rounded-full dt-glass-pill-control focus-within:border-[var(--accent)] flex items-center gap-2">
              <Icon :icon="iconSearch" class="w-3.5 h-3.5 text-[var(--text-tertiary)] shrink-0" />
              <input
                v-model="pickerSearchQuery"
                type="text"
                placeholder="在當前列表中篩選歌曲、歌手…"
                class="flex-1 min-w-0 bg-transparent border-0 outline-none text-[12px] text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)]"
              />
            </div>

            <div class="flex items-center gap-3 shrink-0">
              <label class="flex items-center gap-2 text-[12px] text-[var(--text-secondary)] cursor-pointer">
                <span>跳過已下載</span>
                <button
                  type="button"
                  role="switch"
                  :aria-checked="downloads.skipExisting"
                  class="dt-switch"
                  :class="downloads.skipExisting ? 'is-on' : ''"
                  @click="downloads.setSkipExisting(!downloads.skipExisting)"
                >
                  <span class="dt-switch-thumb" />
                </button>
              </label>

              <button
                type="button"
                class="dt-ghost-btn !h-7.5 !px-3 !rounded-full !text-[12px]"
                @click="toggleSelectAllPickerVisible"
              >
                {{
                  filteredPickerSongs.length > 0 && filteredPickerSongs.every((i) => pickerSelectedKeys.has(i.key))
                    ? '取消全選'
                    : `全選 (${filteredPickerSongs.length})`
                }}
              </button>
            </div>
          </div>

          <!-- Track Checklist -->
          <div class="flex-1 min-h-0 overflow-y-auto dt-scroll p-2 space-y-0.5">
            <div v-if="loadingPickerTracks" class="space-y-2 p-2">
              <div v-for="i in 6" :key="i" class="h-12 rounded-xl dt-skeleton-shimmer" />
            </div>

            <div
              v-else-if="!filteredPickerSongs.length"
              class="py-16 text-center text-[13px] text-[var(--text-tertiary)] space-y-1.5"
            >
              <Icon :icon="iconDisc" class="w-8 h-8 mx-auto opacity-45" />
              <div>當前來源暫無可挑選曲目</div>
            </div>

            <button
              v-for="item in filteredPickerSongs"
              v-else
              :key="item.key"
              type="button"
              class="w-full px-3 py-2 rounded-[11px] border-0 flex items-center gap-3 text-left cursor-pointer transition-colors"
              :class="
                pickerSelectedKeys.has(item.key)
                  ? 'bg-[var(--dt-selected-row)]'
                  : 'bg-transparent hover:bg-[var(--dt-hover-row)]'
              "
              @click="togglePickerSong(item.key)"
            >
              <span
                class="w-4.5 h-4.5 rounded-full border flex items-center justify-center shrink-0 transition-colors"
                :class="
                  pickerSelectedKeys.has(item.key)
                    ? 'bg-[var(--accent)] border-transparent text-[var(--accent-fg)]'
                    : 'border-[var(--dt-panel-border)] bg-transparent'
                "
              >
                <Icon v-if="pickerSelectedKeys.has(item.key)" :icon="iconCheck" class="w-3 h-3" />
              </span>

              <div class="w-9.5 h-9.5 rounded-[8px] overflow-hidden bg-[var(--bg-subtle)] shrink-0">
                <DesktopSmartImage
                  :src="item.song.coverUrl"
                  :alt="item.song.title"
                  :seed="item.key"
                  class="w-full h-full object-cover"
                />
              </div>

              <div class="flex-1 min-w-0">
                <div class="text-[13px] font-semibold text-[var(--text-primary)] truncate">
                  {{ item.song.title }}
                </div>
                <div class="text-[11.5px] text-[var(--text-secondary)] truncate">
                  {{ item.song.artist }}<template v-if="item.song.album"> · {{ item.song.album }}</template>
                </div>
              </div>

              <span
                v-if="downloads.isSongAlreadyDownloaded(item.song)"
                class="px-2 py-0.5 rounded-full text-[10.5px] font-semibold bg-emerald-500/14 text-emerald-500 shrink-0"
              >
                已下載
              </span>
            </button>
          </div>

          <!-- Inline Sticky Bottom Action Footer -->
          <div class="px-4 py-3 border-t border-[var(--dt-hairline)] bg-[var(--dt-glass-pill-bg)] flex flex-wrap items-center justify-between gap-3 shrink-0">
            <div class="text-[12px] text-[var(--text-secondary)] tabular-nums">
              已選 <strong class="text-[var(--text-primary)]">{{ pickerSelectedSummary.total }}</strong> 首
              <span v-if="pickerSelectedSummary.skippedDone > 0">
                （跳過已下載 {{ pickerSelectedSummary.skippedDone }} 首 · 實際 {{ pickerSelectedSummary.actual }} 首）
              </span>
            </div>

            <div class="flex items-center gap-2">
              <button
                type="button"
                class="dt-ghost-btn !h-8.5 !px-3.5 !rounded-full !text-[12px]"
                :disabled="pickerSelectedSummary.total === 0"
                @click="submitPickerEnqueue(true)"
              >
                <Icon :icon="iconPlayerPause" class="w-3.5 h-3.5" />
                <span>加入暫不開始</span>
              </button>
              <button
                type="button"
                class="dt-spring-press h-8.5 px-4.5 rounded-full border-0 bg-[var(--accent)] text-[var(--accent-fg)] text-[12.5px] font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-45"
                :disabled="pickerSelectedSummary.total === 0"
                @click="submitPickerEnqueue(false)"
              >
                <Icon :icon="iconDownload" class="w-4 h-4" />
                <span>開始下載 ({{ pickerSelectedSummary.actual }})</span>
              </button>
            </div>
          </div>
        </section>
      </div>
    </div>

    <!-- ==================== TAB 4: INLINE LIQUID GLASS DOWNLOAD POLICY SETTINGS ==================== -->
    <div
      v-else
      class="flex-1 min-h-0 overflow-y-auto dt-scroll px-8 pb-28 relative z-10 dt-stage-pad-x"
      data-downloads-inline-settings
    >
      <div class="dt-stage-container max-w-[1360px] mx-auto grid grid-cols-1 xl:grid-cols-2 gap-4">
        <!-- Card 1: Audio Quality, File Naming & Concurrency -->
        <section class="dt-glass-card rounded-[18px] divide-y divide-[var(--dt-hairline)]">
          <div class="px-5 py-3.5">
            <div class="text-[13.5px] font-bold text-[var(--text-primary)]">{{ t('desktop.downloads.groupEngine') }}</div>
            <div class="text-[11.5px] text-[var(--text-secondary)] mt-0.5">無損優先下載與多工併發排程策略</div>
          </div>

          <div class="px-5 py-3.5 flex flex-wrap items-center justify-between gap-3">
            <span class="text-[13px] font-medium text-[var(--text-primary)]">{{ t('desktop.downloads.prefQuality') }}</span>
            <DesktopSegmentedGlider
              :model-value="downloads.preferredQuality"
              :options="qualityOptions"
              :compact="true"
              data-downloads-quality-selector
              @update:model-value="(v) => downloads.setPreferredQuality(v as AudioQuality)"
            />
          </div>

          <div class="px-5 py-3.5 space-y-2.5">
            <div class="text-[13px] font-medium text-[var(--text-primary)]">{{ t('desktop.downloads.prefNameFormat') }}</div>
            <DesktopSegmentedGlider
              :model-value="downloads.fileNameFormat"
              :options="nameFormatOptions"
              :compact="true"
              :full-width="true"
              @update:model-value="(v) => downloads.setFileNameFormat(v as DownloadFileNameFormat)"
            />
          </div>

          <div class="px-5 py-3.5 flex flex-wrap items-center justify-between gap-3">
            <span class="text-[13px] font-medium text-[var(--text-primary)]">{{ t('desktop.downloads.prefConcurrency') }}</span>
            <DesktopSegmentedGlider
              :model-value="String(downloads.maxConcurrency)"
              :options="concurrencyOptions"
              :compact="true"
              @update:model-value="(v) => downloads.setMaxConcurrency(Number(v))"
            />
          </div>
        </section>

        <!-- Card 2: Metadata, Cover Art & Lyrics -->
        <section class="dt-glass-card rounded-[18px] divide-y divide-[var(--dt-hairline)]">
          <div class="px-5 py-3.5">
            <div class="text-[13.5px] font-bold text-[var(--text-primary)]">{{ t('desktop.downloads.groupMetadata') }}</div>
            <div class="text-[11.5px] text-[var(--text-secondary)] mt-0.5">自動寫入 ID3 / Vorbis 封面與雙語歌詞檔案</div>
          </div>

          <div class="px-5 py-3 flex items-center justify-between gap-3">
            <div>
              <div class="text-[13px] font-medium text-[var(--text-primary)]">{{ t('desktop.downloads.prefEmbedTags') }}</div>
              <div class="text-[11px] text-[var(--text-secondary)] mt-0.5">{{ t('desktop.downloads.prefEmbedTagsSub') }}</div>
            </div>
            <button
              type="button"
              role="switch"
              :aria-checked="downloads.embedTags"
              class="dt-switch shrink-0"
              :class="downloads.embedTags ? 'is-on' : ''"
              data-downloads-embed-tags-toggle
              @click="downloads.setEmbedTags(!downloads.embedTags)"
            >
              <span class="dt-switch-thumb" />
            </button>
          </div>

          <div class="px-5 py-3 flex items-center justify-between gap-3">
            <div>
              <div class="text-[13px] font-medium text-[var(--text-primary)]">{{ t('desktop.downloads.prefWriteLrc') }}</div>
              <div class="text-[11px] text-[var(--text-secondary)] mt-0.5">{{ t('desktop.downloads.prefWriteLrcSub') }}</div>
            </div>
            <button
              type="button"
              role="switch"
              :aria-checked="downloads.writeLrc"
              class="dt-switch shrink-0"
              :class="downloads.writeLrc ? 'is-on' : ''"
              data-downloads-write-lrc-toggle
              @click="downloads.setWriteLrc(!downloads.writeLrc)"
            >
              <span class="dt-switch-thumb" />
            </button>
          </div>

          <div class="px-5 py-3 flex items-center justify-between gap-3">
            <span class="text-[13px] font-medium text-[var(--text-primary)]">{{ t('desktop.downloads.prefBilingualLrc') }}</span>
            <button
              type="button"
              role="switch"
              :aria-checked="downloads.preferBilingualLrc"
              class="dt-switch shrink-0"
              :class="downloads.preferBilingualLrc ? 'is-on' : ''"
              @click="downloads.setPreferBilingualLrc(!downloads.preferBilingualLrc)"
            >
              <span class="dt-switch-thumb" />
            </button>
          </div>

          <div class="px-5 py-3 flex items-center justify-between gap-3">
            <div>
              <div class="text-[13px] font-medium text-[var(--text-primary)]">{{ t('desktop.downloads.prefUnblockFallback') }}</div>
              <div class="text-[11px] text-[var(--text-secondary)] mt-0.5">{{ t('desktop.downloads.prefUnblockFallbackSub') }}</div>
            </div>
            <button
              type="button"
              role="switch"
              :aria-checked="downloads.useUnblockFallback"
              class="dt-switch shrink-0"
              :class="downloads.useUnblockFallback ? 'is-on' : ''"
              @click="downloads.setUseUnblockFallback(!downloads.useUnblockFallback)"
            >
              <span class="dt-switch-thumb" />
            </button>
          </div>

          <div class="px-5 py-3 flex items-center justify-between gap-3">
            <span class="text-[13px] font-medium text-[var(--text-primary)]">按播放清單名稱自動建立子目錄</span>
            <button
              type="button"
              role="switch"
              :aria-checked="downloads.playlistSubfolder"
              class="dt-switch shrink-0"
              :class="downloads.playlistSubfolder ? 'is-on' : ''"
              @click="downloads.setPlaylistSubfolder(!downloads.playlistSubfolder)"
            >
              <span class="dt-switch-thumb" />
            </button>
          </div>
        </section>

        <!-- Card 3: Storage Folder & Local Library Sync -->
        <section class="xl:col-span-2 dt-glass-card rounded-[18px] p-5 flex flex-wrap items-center justify-between gap-4">
          <div class="min-w-0 space-y-1">
            <div class="text-[13.5px] font-bold text-[var(--text-primary)]">{{ t('desktop.downloads.groupStorage') }}</div>
            <div class="text-[12px] text-[var(--text-secondary)] break-all">
              {{ downloads.downloadDir || t('desktop.downloads.defaultDirHint') }}
            </div>
          </div>

          <div class="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              class="dt-ghost-btn !rounded-full"
              @click="downloads.pickDownloadDir()"
            >
              <Icon :icon="iconFolderPlus" class="w-4 h-4" />
              <span>{{ t('desktop.downloads.changeDir') }}</span>
            </button>
            <button
              type="button"
              class="dt-ghost-btn !rounded-full"
              @click="downloads.openDownloadDir()"
            >
              <Icon :icon="iconFolderOpen" class="w-4 h-4" />
              <span>{{ t('desktop.downloads.openDir') }}</span>
            </button>
            <button
              type="button"
              class="dt-spring-press h-8.5 px-4 rounded-full border-0 bg-[var(--accent)] text-[var(--accent-fg)] text-[12px] font-semibold inline-flex items-center gap-1.5 cursor-pointer"
              data-downloads-link-local-btn
              @click="downloads.linkDownloadDirToLocalLibrary()"
            >
              <Icon :icon="iconLink" class="w-4 h-4" />
              <span>{{ t('desktop.downloads.linkLocal') }}</span>
            </button>
          </div>
        </section>
      </div>
    </div>

    <!-- Floating Batch Management Pill -->
    <Transition name="dt-popover">
      <div
        v-if="batchManageMode && selectedTaskIds.size > 0 && (activeTab === 'active' || activeTab === 'done')"
        class="dt-popover fixed left-1/2 -translate-x-1/2 bottom-[104px] z-[90] px-4 py-2 rounded-full flex items-center gap-2.5 text-[12px]"
        data-downloads-batch-bar
      >
        <span class="font-bold am-accent-text tabular-nums">{{ selectedTaskIds.size }}</span>
        <span class="w-px h-3.5 bg-[var(--dt-hairline)]" />
        <button
          v-if="activeTab === 'active'"
          type="button"
          class="h-7 px-2.5 rounded-full border-0 bg-transparent hover:bg-[var(--dt-hover-row)] text-[var(--text-primary)] font-semibold cursor-pointer"
          @click="runBatchPause"
        >
          {{ t('desktop.downloads.pauseOne') }}
        </button>
        <button
          v-if="activeTab === 'active'"
          type="button"
          class="h-7 px-2.5 rounded-full border-0 bg-transparent hover:bg-[var(--dt-hover-row)] text-[var(--text-primary)] font-semibold cursor-pointer"
          @click="runBatchResume"
        >
          {{ t('desktop.downloads.resumeOne') }}
        </button>
        <button
          v-if="activeTab === 'active'"
          type="button"
          class="h-7 px-2.5 rounded-full border-0 bg-transparent hover:bg-[var(--dt-hover-row)] text-rose-500 font-semibold cursor-pointer"
          @click="runBatchCancel"
        >
          {{ t('common.cancel') }}
        </button>
        <button
          type="button"
          class="h-7 px-2.5 rounded-full border-0 bg-transparent hover:bg-[var(--dt-hover-row)] text-rose-500 font-semibold cursor-pointer"
          @click="runBatchRemove"
        >
          {{ t('common.delete') }}
        </button>
      </div>
    </Transition>

    <!-- Apple Confirmation Dialog -->
    <Teleport to="body">
      <Transition name="dt-popover">
        <div
          v-if="confirmDialog"
          class="fixed inset-0 z-[140] bg-black/42 backdrop-blur-xs flex items-center justify-center p-6 select-none"
          @mousedown.self="confirmDialog = null"
        >
          <div class="dt-popover w-full max-w-[380px] rounded-[16px] p-5 space-y-4">
            <div class="flex items-start gap-3">
              <span class="w-9 h-9 rounded-full bg-rose-500/14 text-rose-500 flex items-center justify-center shrink-0">
                <Icon :icon="iconDownload" class="w-4.5 h-4.5" />
              </span>
              <div>
                <h3 class="text-[15px] font-bold text-[var(--text-primary)] m-0">{{ confirmDialog.title }}</h3>
                <p class="text-[12.5px] text-[var(--text-secondary)] mt-1 mb-0 leading-relaxed">{{ confirmDialog.desc }}</p>
              </div>
            </div>
            <div class="flex items-center justify-end gap-2">
              <button
                type="button"
                class="h-8.5 px-4 rounded-full border border-[var(--dt-panel-border)] bg-transparent hover:bg-[var(--dt-hover-row)] text-[12.5px] font-semibold text-[var(--text-primary)] cursor-pointer"
                @click="confirmDialog = null"
              >
                {{ t('common.cancel') }}
              </button>
              <button
                type="button"
                class="h-8.5 px-4 rounded-full border-0 bg-rose-500 text-white text-[12.5px] font-semibold cursor-pointer"
                @click="executeConfirmDialog"
              >
                {{ t('common.done') }}
              </button>
            </div>
          </div>
        </div>
      </Transition>
    </Teleport>
  </div>
</template>
