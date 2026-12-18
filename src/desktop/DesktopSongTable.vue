<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import AudioBadges from '@/components/AudioBadges.vue';
import { useRouter } from 'vue-router';
import { Icon } from '@iconify/vue';
import iconPlayerPlayFilled from '@iconify/icons-tabler/player-play-filled';
import iconHeart from '@iconify/icons-tabler/heart';
import iconHeartFilled from '@iconify/icons-tabler/heart-filled';
import iconDots from '@iconify/icons-tabler/dots';
import iconMusic from '@iconify/icons-tabler/music';
import iconChevronUp from '@iconify/icons-tabler/chevron-up';
import iconChevronDown from '@iconify/icons-tabler/chevron-down';
import iconCurrentLocation from '@iconify/icons-tabler/current-location';
import iconPlaylistAdd from '@iconify/icons-tabler/playlist-add';
import iconPlayerTrackNext from '@iconify/icons-tabler/player-track-next';
import iconMessageCircle from '@iconify/icons-tabler/message-circle';
import iconDownload from '@iconify/icons-tabler/download';
import iconX from '@iconify/icons-tabler/x';
import iconCheck from '@iconify/icons-tabler/check';
import iconChecks from '@iconify/icons-tabler/checks';
import iconTrash from '@iconify/icons-tabler/trash';
import iconDevices from '@iconify/icons-tabler/devices';
import type { PlaylistActionContext, Song } from '@/types/music';
import { openAlbumFromSong, openArtistProfileFromSong } from '@/services/playback/artistNavigation';
import { useConnectStore } from '@/services/sync/meluneConnectService';
import { usePlayerStore } from '@/stores/player';
import { usePlaylistsStore } from '@/stores/playlists';
import { usePluginsStore } from '@/stores/plugins';
import { useSettingsStore } from '@/stores/settings';
import { useUiStore } from '@/stores/ui';
import { useI18n } from '@/i18n';
import { useDesktopDownloadStore } from './desktopDownloadStore';
import { useDesktopStore } from './desktopState';
import {
  readTableSortPref,
  writeTableSortPref,
  type DesktopTableSortColumn,
  type DesktopTableSortDir,
} from './playlistUtils';
import { computeDesktopTableSelection, MELUNE_DRAG_MIME } from './useDesktopDragToPlaylist';
import { useDesktopVirtualList } from './useDesktopVirtualList';
import DesktopSmartImage from './components/DesktopSmartImage.vue';

type SortColumn = DesktopTableSortColumn;
type SortDir = DesktopTableSortDir;

const ROW_HEIGHT = 52;

const props = withDefaults(
  defineProps<{
    songs: Song[];
    playlistContext?: PlaylistActionContext | null;
    highlightedKey?: string;
    emptyText?: string;
    showRankMedal?: boolean;
    showLocateFab?: boolean;
    scrollContainer?: HTMLElement | null;
    sortPersistKey?: string;
  }>(),
  {
    playlistContext: null,
    highlightedKey: '',
    emptyText: '',
    showRankMedal: false,
    showLocateFab: true,
    scrollContainer: null,
    sortPersistKey: '',
  },
);

const emit = defineEmits<{
  play: [song: Song, index: number];
}>();

const router = useRouter();
const player = usePlayerStore();
const playlistsStore = usePlaylistsStore();
const plugins = usePluginsStore();
const connect = useConnectStore();
const settings = useSettingsStore();
const ui = useUiStore();
const desktop = useDesktopStore();
const desktopDownloads = useDesktopDownloadStore();
const { t } = useI18n();

const tableRootRef = ref<HTMLElement | null>(null);
const rowsAnchorRef = ref<HTMLElement | null>(null);
const externalScrollRef = computed(() => props.scrollContainer || null);

const batchMode = ref(false);
const batchRemoving = ref(false);
const selectedKeys = ref<Set<string>>(new Set());
const anchorKey = ref('');
const focusedIdx = ref(-1);
const pulseKey = ref('');
let pulseTimer: ReturnType<typeof setTimeout> | null = null;

const resolvedSortPersistKey = computed(
  () => props.sortPersistKey || props.playlistContext?.globalCollectionId || props.playlistContext?.listId || '',
);

const initialSortPref = readTableSortPref(resolvedSortPersistKey.value);
const sortColumn = ref<SortColumn>(initialSortPref.column);
const sortDir = ref<SortDir>(initialSortPref.dir);

watch(resolvedSortPersistKey, (nextKey) => {
  const pref = readTableSortPref(nextKey);
  sortColumn.value = pref.column;
  sortDir.value = pref.dir;
  selectedKeys.value = new Set();
  batchMode.value = false;
});

function toggleColumnSort(col: Exclude<SortColumn, 'default'>) {
  if (sortColumn.value !== col) {
    sortColumn.value = col;
    sortDir.value = 'asc';
  } else if (sortDir.value === 'asc') {
    sortDir.value = 'desc';
  } else {
    sortColumn.value = 'default';
    sortDir.value = 'asc';
  }
  writeTableSortPref(resolvedSortPersistKey.value, sortColumn.value, sortDir.value);
}

function resetSort() {
  sortColumn.value = 'default';
  sortDir.value = 'asc';
  writeTableSortPref(resolvedSortPersistKey.value, 'default', 'asc');
}

const displayedRows = computed(() => {
  const entries = props.songs.map((song, originalIndex) => ({ song, originalIndex }));
  if (sortColumn.value === 'default') return entries;
  const col = sortColumn.value;
  const mul = sortDir.value === 'asc' ? 1 : -1;
  return [...entries].sort((a, b) => {
    if (col === 'duration') {
      return ((a.song.duration || 0) - (b.song.duration || 0)) * mul;
    }
    const av = String(a.song[col] || '');
    const bv = String(b.song[col] || '');
    return av.localeCompare(bv, undefined, { numeric: true, sensitivity: 'base' }) * mul;
  });
});

const virtual = useDesktopVirtualList({
  items: displayedRows,
  itemHeight: ROW_HEIGHT,
  overscan: 10,
  containerRef: externalScrollRef,
  anchorRef: rowsAnchorRef,
});

function songRowKey(song: Song, originalIndex: number): string {
  return `${song.hash || song.id}_${originalIndex}`;
}

function songIdentityKey(song: Song): string {
  return (song.hash || song.id || '').toLowerCase();
}

const orderedKeys = computed(() =>
  displayedRows.value.map((entry) => songRowKey(entry.song, entry.originalIndex)),
);

const currentPlayingDisplayIndex = computed(() => {
  const cur = player.currentSong;
  if (!cur) return -1;
  const curHash = (cur.hash || '').toLowerCase();
  const curId = cur.id || '';
  return displayedRows.value.findIndex(({ song }) => {
    if (curHash && song.hash && song.hash.toLowerCase() === curHash) return true;
    return Boolean(curId && song.id === curId);
  });
});

function isCurrent(song: Song): boolean {
  const cur = player.currentSong;
  if (!cur) return false;
  return Boolean(
    (song.hash && cur.hash && song.hash.toLowerCase() === cur.hash.toLowerCase()) || cur.id === song.id,
  );
}

function isFavorite(song: Song): boolean {
  return Boolean(song.hash && player.favoriteHashes.has(song.hash.toLowerCase()));
}

function formatDuration(sec?: number): string {
  const s = Math.max(0, Math.floor(Number(sec || 0)));
  if (s <= 0) return '--:--';
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

function qualityTag(song: Song): string {
  if (song.hashHigh) return 'Hi-Res';
  if (song.hashFlac) return 'FLAC';
  if (song.hash320) return 'HQ';
  return '';
}

function getSelectedSongs(): Song[] {
  if (selectedKeys.value.size === 0) return [];
  const out: Song[] = [];
  for (const entry of displayedRows.value) {
    if (selectedKeys.value.has(songRowKey(entry.song, entry.originalIndex))) {
      out.push(entry.song);
    }
  }
  return out;
}

function getSelectedSongList(fallbackSong: Song, fallbackKey: string): Song[] {
  if (!selectedKeys.value.has(fallbackKey) || selectedKeys.value.size <= 1) {
    return [fallbackSong];
  }
  const out = getSelectedSongs();
  return out.length > 0 ? out : [fallbackSong];
}

const showSelectionCheckboxes = computed(() => batchMode.value || selectedKeys.value.size > 1);
const canBatchPushRemote = computed(
  () => Boolean(plugins.hasDeviceConnectCapability && connect.isHostOnline && connect.activeRemoteHost),
);
const canBatchRemoveFromPlaylist = computed(() =>
  Boolean(props.playlistContext?.isOwner && props.playlistContext?.listId),
);

function clearSelection() {
  selectedKeys.value = new Set();
  anchorKey.value = '';
  batchMode.value = false;
}

function toggleBatchMode() {
  if (batchMode.value) {
    clearSelection();
  } else {
    batchMode.value = true;
  }
}

function selectAllRows() {
  selectedKeys.value = new Set(orderedKeys.value);
  batchMode.value = true;
}

function invertSelection() {
  const next = new Set<string>();
  for (const k of orderedKeys.value) {
    if (!selectedKeys.value.has(k)) next.add(k);
  }
  selectedKeys.value = next;
  batchMode.value = true;
}

function toggleSingleRowCheckbox(key: string) {
  const next = new Set(selectedKeys.value);
  if (next.has(key)) next.delete(key);
  else next.add(key);
  selectedKeys.value = next;
  anchorKey.value = key;
  batchMode.value = true;
}

function batchPlayNext() {
  const list = getSelectedSongs();
  if (!list.length) return;
  for (let i = list.length - 1; i >= 0; i -= 1) {
    player.addToQueueNext(list[i]);
  }
  ui.showToast(`${t('desktop.table.batchPlayNext')} (${list.length})`);
  clearSelection();
}

function batchAddToPlaylist() {
  const list = getSelectedSongs();
  if (!list.length) return;
  ui.openAddToPlaylist(list);
}

function batchDownload() {
  const list = getSelectedSongs().filter((s) => Boolean(s.hash));
  if (!list.length) return;
  void desktopDownloads.enqueueSongs(list);
  clearSelection();
}

async function batchPushNextToRemote() {
  const list = getSelectedSongs();
  if (!list.length || !connect.activeRemoteHost) return;
  const targetName = connect.activeRemoteHost.deviceName;
  let pushed = 0;
  for (let i = list.length - 1; i >= 0; i -= 1) {
    const ok = await connect.pushSongNextToRemoteHost(list[i]);
    if (ok) pushed += 1;
  }
  if (pushed > 0) {
    ui.showToast(`已將 ${pushed} 首歌曲推至「${targetName}」下一首播放`);
    clearSelection();
  } else {
    ui.showToast(connect.lastActionError || '推送失敗');
  }
}

async function batchRemoveFromPlaylist() {
  const ctx = props.playlistContext;
  if (!ctx?.isOwner || !ctx.listId || batchRemoving.value) return;
  const removable = getSelectedSongs().filter((s) => Boolean(s.fileId));
  if (!removable.length) {
    ui.showToast('所選曲目暫無可移出的播放清單記錄');
    return;
  }
  batchRemoving.value = true;
  try {
    const removed = await playlistsStore.removeSongsFromPlaylist(
      { id: ctx.listId, listId: ctx.listId, isFavorite: ctx.isFavorite, globalCollectionId: ctx.globalCollectionId },
      removable,
    );
    if (removed > 0) {
      ctx.onTracksRemoved?.(removable);
      if (!ctx.onTracksRemoved && ctx.onTrackRemoved) {
        for (const s of removable) ctx.onTrackRemoved(s);
      }
      ui.showToast(t('playlist.removedToast', { count: removed }));
      clearSelection();
    }
  } catch (e: any) {
    ui.showToast(e?.message || t('playlist.actionFailed'));
  } finally {
    batchRemoving.value = false;
  }
}

function quickPlayNext(song: Song) {
  player.addToQueueNext(song);
  ui.showToast(t('desktop.context.addedNext'));
}

function quickAddToPlaylist(song: Song) {
  ui.openAddToPlaylist([song]);
}

function quickOpenComments(song: Song) {
  desktop.openCommentsForSong(song);
}

function quickDownload(song: Song) {
  if (!song.hash) return;
  void desktopDownloads.enqueueSongs([song]);
}

function triggerPlayRow(song: Song, originalIndex: number) {
  if (settings.desktopDoubleClickMode === 'insert-single') {
    void player.playSong(song);
    return;
  }
  emit('play', song, originalIndex);
}

function onRowClick(song: Song, originalIndex: number, displayIdx: number, e: MouseEvent) {
  focusedIdx.value = displayIdx;
  const key = songRowKey(song, originalIndex);
  if (batchMode.value && !e.shiftKey && !e.ctrlKey && !e.metaKey) {
    toggleSingleRowCheckbox(key);
    return;
  }
  const res = computeDesktopTableSelection({
    orderedIds: orderedKeys.value,
    currentSelected: selectedKeys.value,
    lastAnchorId: anchorKey.value,
    clickedId: key,
    shiftKey: e.shiftKey,
    metaOrCtrlKey: e.ctrlKey || e.metaKey,
  });
  selectedKeys.value = res.selected;
  anchorKey.value = res.nextAnchorId;
}

function onRowDoubleClick(song: Song, originalIndex: number) {
  triggerPlayRow(song, originalIndex);
}

function onRowContextMenu(song: Song, originalIndex: number, e: MouseEvent) {
  const key = songRowKey(song, originalIndex);
  const songs = getSelectedSongList(song, key);
  desktop.openContextMenu({
    x: e.clientX,
    y: e.clientY,
    song,
    songs,
    playlistContext: props.playlistContext ?? null,
  });
}

function onRowDragStart(song: Song, originalIndex: number, e: DragEvent) {
  const key = songRowKey(song, originalIndex);
  const songs = getSelectedSongList(song, key);
  desktop.beginDragSongs(songs);
  if (e.dataTransfer) {
    e.dataTransfer.effectAllowed = 'copy';
    e.dataTransfer.setData(MELUNE_DRAG_MIME, String(songs.length));
    e.dataTransfer.setData('text/plain', `${song.title} - ${song.artist}`);
  }
}

function onRowDragEnd() {
  desktop.endDragSongs();
}

function onTableKeydown(e: KeyboardEvent) {
  const total = displayedRows.value.length;
  if (total === 0) return;
  const mod = e.ctrlKey || e.metaKey;

  if (mod && e.key.toLowerCase() === 'a') {
    e.preventDefault();
    selectedKeys.value = new Set(orderedKeys.value);
    return;
  }
  if (e.key === 'ArrowDown') {
    e.preventDefault();
    const next = Math.min(total - 1, focusedIdx.value < 0 ? 0 : focusedIdx.value + 1);
    focusedIdx.value = next;
    const entry = displayedRows.value[next];
    if (entry) {
      const k = songRowKey(entry.song, entry.originalIndex);
      selectedKeys.value = new Set([k]);
      anchorKey.value = k;
      virtual.scrollToIndex(next, 'nearest', false);
    }
    return;
  }
  if (e.key === 'ArrowUp') {
    e.preventDefault();
    const prev = Math.max(0, focusedIdx.value <= 0 ? 0 : focusedIdx.value - 1);
    focusedIdx.value = prev;
    const entry = displayedRows.value[prev];
    if (entry) {
      const k = songRowKey(entry.song, entry.originalIndex);
      selectedKeys.value = new Set([k]);
      anchorKey.value = k;
      virtual.scrollToIndex(prev, 'nearest', false);
    }
    return;
  }
  if (e.key === 'Enter' && focusedIdx.value >= 0 && focusedIdx.value < total) {
    e.preventDefault();
    const entry = displayedRows.value[focusedIdx.value];
    if (entry) triggerPlayRow(entry.song, entry.originalIndex);
  }
}

/**
 * Pixel-exact virtualized locate for the currently playing song (works on 1,487+ and 20,000+ playlists!).
 */
function locateCurrentSong(silentIfMissing = false): boolean {
  const idx = currentPlayingDisplayIndex.value;
  if (idx < 0) {
    if (!silentIfMissing) {
      ui.showToast(t('desktop.table.locateNotFound'));
    }
    return false;
  }
  virtual.scrollToIndex(idx, 'center', true);
  const entry = displayedRows.value[idx];
  if (entry) {
    const key = songRowKey(entry.song, entry.originalIndex);
    pulseKey.value = key;
    focusedIdx.value = idx;
    if (pulseTimer) clearTimeout(pulseTimer);
    pulseTimer = setTimeout(() => {
      pulseKey.value = '';
    }, 1750);
  }
  return true;
}

watch(
  () => desktop.locateCurrentSeq,
  (seq) => {
    if (seq > 0 && displayedRows.value.length > 0) {
      locateCurrentSong(false);
    }
  },
);

watch(
  () => props.songs.length,
  () => {
    virtual.syncMetrics();
  },
);

defineExpose({
  locateCurrentSong,
  scrollToIndex: virtual.scrollToIndex,
  toggleBatchMode,
  clearSelection,
});
</script>

<template>
  <div
    ref="tableRootRef"
    class="px-6 pb-28 select-none outline-none relative"
    tabindex="0"
    data-desktop-song-table
    @keydown="onTableKeydown"
  >
    <!-- Floating Liquid Glass Multi-Select Batch Action Dock -->
    <Transition name="dt-popover">
      <div
        v-if="batchMode || selectedKeys.size > 1"
        class="dt-popover sticky top-2 z-20 mb-2 mx-auto w-fit max-w-full px-3.5 py-1.5 rounded-full flex items-center flex-wrap gap-1.5 text-[12px]"
        data-desktop-table-batch-bar
      >
        <span class="font-bold am-accent-text tabular-nums px-1">
          {{ t('desktop.table.batchSelected', { count: selectedKeys.size }) }}
        </span>
        <button
          type="button"
          class="h-6.5 px-2 rounded-full border-0 bg-[var(--bg-subtle)] hover:bg-[var(--dt-hover-row)] text-[11px] font-semibold text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
          data-batch-select-all
          @click="selectAllRows"
        >
          全選
        </button>
        <button
          type="button"
          class="h-6.5 px-2 rounded-full border-0 bg-[var(--bg-subtle)] hover:bg-[var(--dt-hover-row)] text-[11px] font-semibold text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
          data-batch-invert-select
          @click="invertSelection"
        >
          反選
        </button>
        <span class="w-px h-3.5 bg-[var(--hairline)] mx-0.5" />
        <button
          type="button"
          class="h-7 px-2.5 rounded-full border-0 bg-transparent hover:bg-[var(--dt-hover-row)] text-[var(--text-primary)] font-semibold inline-flex items-center gap-1 cursor-pointer disabled:opacity-40"
          :disabled="selectedKeys.size === 0"
          @click="batchPlayNext"
        >
          <Icon :icon="iconPlayerTrackNext" class="w-3.5 h-3.5 am-accent-text" />
          <span>{{ t('desktop.table.batchPlayNext') }}</span>
        </button>
        <button
          v-if="plugins.hasDesktopDownloadCapability"
          type="button"
          class="h-7 px-2.5 rounded-full border-0 bg-transparent hover:bg-[var(--dt-hover-row)] text-[var(--text-primary)] font-semibold inline-flex items-center gap-1 cursor-pointer disabled:opacity-40"
          :disabled="selectedKeys.size === 0"
          data-batch-download-btn
          @click="batchDownload"
        >
          <Icon :icon="iconDownload" class="w-3.5 h-3.5 am-accent-text" />
          <span>{{ t('desktop.table.batchDownload') }}</span>
        </button>
        <button
          type="button"
          class="h-7 px-2.5 rounded-full border-0 bg-transparent hover:bg-[var(--dt-hover-row)] text-[var(--text-primary)] font-semibold inline-flex items-center gap-1 cursor-pointer disabled:opacity-40"
          :disabled="selectedKeys.size === 0"
          @click="batchAddToPlaylist"
        >
          <Icon :icon="iconPlaylistAdd" class="w-3.5 h-3.5 am-accent-text" />
          <span>{{ t('desktop.table.batchAddToPlaylist') }}</span>
        </button>
        <button
          v-if="canBatchPushRemote"
          type="button"
          class="h-7 px-2.5 rounded-full border-0 bg-transparent hover:bg-[var(--dt-hover-row)] text-[var(--text-primary)] font-semibold inline-flex items-center gap-1 cursor-pointer disabled:opacity-40"
          :disabled="selectedKeys.size === 0"
          data-batch-push-remote-btn
          @click="batchPushNextToRemote"
        >
          <Icon :icon="iconDevices" class="w-3.5 h-3.5 am-accent-text" />
          <span>推給裝置</span>
        </button>
        <button
          v-if="canBatchRemoveFromPlaylist"
          type="button"
          class="h-7 px-2.5 rounded-full border-0 bg-transparent hover:bg-[#e5484d]/12 text-[#e5484d] font-semibold inline-flex items-center gap-1 cursor-pointer disabled:opacity-40"
          :disabled="selectedKeys.size === 0 || batchRemoving"
          data-batch-remove-btn
          @click="batchRemoveFromPlaylist"
        >
          <Icon :icon="iconTrash" class="w-3.5 h-3.5" />
          <span>{{ batchRemoving ? '移出中…' : '移出播放清單' }}</span>
        </button>
        <button
          type="button"
          class="w-6 h-6 rounded-full border-0 bg-[var(--bg-subtle)] hover:bg-[var(--dt-hover-row)] text-[var(--text-secondary)] flex items-center justify-center cursor-pointer"
          :title="t('desktop.table.batchClearSelection')"
          @click="clearSelection"
        >
          <Icon :icon="iconX" class="w-3.5 h-3.5" />
        </button>
      </div>
    </Transition>

    <!-- Sticky Sortable Column Header (macOS Apple Music Crisp Hairline Header + Batch Toggle) -->
    <div
      class="dt-table-grid sticky top-0 z-10 grid items-center gap-3 px-3 py-2 text-[11px] font-semibold uppercase tracking-[0.04em] text-[var(--text-tertiary)] border-b border-[var(--hairline)] bg-[var(--dt-canvas-solid)]/88 backdrop-blur-xl"
    >
      <div class="flex items-center justify-center gap-1">
        <button
          type="button"
          class="w-6 h-6 rounded-md border-0 bg-transparent hover:bg-[var(--dt-hover-row)] flex items-center justify-center cursor-pointer transition-colors"
          :class="showSelectionCheckboxes ? 'am-accent-text' : 'text-[var(--text-tertiary)] hover:text-[var(--text-primary)]'"
          :title="batchMode ? '退出批次多選' : '開啟批次多選（也可 Ctrl/Shift 點擊）'"
          data-desktop-table-batch-toggle
          @click="toggleBatchMode"
        >
          <Icon :icon="iconChecks" class="w-3.5 h-3.5" />
        </button>
        <button
          v-if="sortColumn !== 'default'"
          type="button"
          class="text-center border-0 bg-transparent p-0 cursor-pointer am-accent-text text-[11px] font-bold"
          :title="t('desktop.table.sortDefault')"
          @click="resetSort"
        >
          #
        </button>
      </div>

      <button
        type="button"
        class="flex items-center gap-1 border-0 bg-transparent p-0 text-left cursor-pointer hover:text-[var(--text-primary)] transition-colors"
        :class="sortColumn === 'title' ? 'am-accent-text' : 'text-[var(--text-tertiary)]'"
        @click="toggleColumnSort('title')"
      >
        <span>{{ t('desktop.table.colSong') }}</span>
        <Icon
          v-if="sortColumn === 'title'"
          :icon="sortDir === 'asc' ? iconChevronUp : iconChevronDown"
          class="w-3.5 h-3.5 shrink-0"
        />
      </button>

      <button
        type="button"
        class="flex items-center gap-1 border-0 bg-transparent p-0 text-left cursor-pointer hover:text-[var(--text-primary)] transition-colors"
        :class="sortColumn === 'artist' ? 'am-accent-text' : 'text-[var(--text-tertiary)]'"
        @click="toggleColumnSort('artist')"
      >
        <span>{{ t('desktop.table.colArtist') }}</span>
        <Icon
          v-if="sortColumn === 'artist'"
          :icon="sortDir === 'asc' ? iconChevronUp : iconChevronDown"
          class="w-3.5 h-3.5 shrink-0"
        />
      </button>

      <button
        type="button"
        class="dt-col-album flex items-center gap-1 border-0 bg-transparent p-0 text-left cursor-pointer hover:text-[var(--text-primary)] transition-colors"
        :class="sortColumn === 'album' ? 'am-accent-text' : 'text-[var(--text-tertiary)]'"
        @click="toggleColumnSort('album')"
      >
        <span>{{ t('desktop.table.colAlbum') }}</span>
        <Icon
          v-if="sortColumn === 'album'"
          :icon="sortDir === 'asc' ? iconChevronUp : iconChevronDown"
          class="w-3.5 h-3.5 shrink-0"
        />
      </button>

      <button
        type="button"
        class="flex items-center justify-end gap-1 pr-2 border-0 bg-transparent p-0 cursor-pointer hover:text-[var(--text-primary)] transition-colors"
        :class="sortColumn === 'duration' ? 'am-accent-text' : 'text-[var(--text-tertiary)]'"
        @click="toggleColumnSort('duration')"
      >
        <Icon
          v-if="sortColumn === 'duration'"
          :icon="sortDir === 'asc' ? iconChevronUp : iconChevronDown"
          class="w-3.5 h-3.5 shrink-0"
        />
        <span>{{ t('desktop.table.colDuration') }}</span>
      </button>
    </div>

    <div v-if="displayedRows.length === 0" class="py-16 text-center text-[13.5px] text-[var(--text-tertiary)]">
      {{ emptyText || t('desktop.table.empty') }}
    </div>

    <!-- Virtualized 5-Column Apple Music Desktop Rows (Constant ~26 DOM nodes even for 20,000 songs!) -->
    <div
      v-else
      ref="rowsAnchorRef"
      class="mt-1 relative"
      :style="{ height: `${virtual.totalHeight.value}px` }"
      data-desktop-virtual-rows
    >
      <div
        class="absolute left-0 right-0 top-0 will-change-transform"
        :style="{ transform: `translate3d(0, ${virtual.offsetY.value}px, 0)` }"
      >
        <div
          v-for="{ item: entry, index: displayIdx } in virtual.visibleEntries.value"
          :key="songRowKey(entry.song, entry.originalIndex)"
          :data-song-key="songIdentityKey(entry.song)"
          draggable="true"
          class="dt-table-grid group grid items-center gap-3 h-[54px] px-3 rounded-[9px] transition-colors cursor-default"
          :class="[
            pulseKey === songRowKey(entry.song, entry.originalIndex) ? 'dt-row-locate-pulse' : '',
            selectedKeys.has(songRowKey(entry.song, entry.originalIndex))
              ? 'bg-[var(--dt-selected-row)]'
              : isCurrent(entry.song)
                ? 'bg-[var(--dt-selected-row)]/72'
                : props.highlightedKey && props.highlightedKey === songIdentityKey(entry.song)
                  ? 'bg-[var(--dt-selected-row)]'
                  : displayIdx % 2 === 1
                    ? 'bg-[var(--bg-subtle)]/28 hover:bg-[var(--dt-hover-row)]'
                    : 'hover:bg-[var(--dt-hover-row)]',
            entry.song.isGray ? 'opacity-55' : '',
          ]"
          @click="onRowClick(entry.song, entry.originalIndex, displayIdx, $event)"
          @dblclick="onRowDoubleClick(entry.song, entry.originalIndex)"
          @contextmenu.prevent="onRowContextMenu(entry.song, entry.originalIndex, $event)"
          @dragstart="onRowDragStart(entry.song, entry.originalIndex, $event)"
          @dragend="onRowDragEnd"
        >
          <!-- # / Batch Checkbox / Medal / Hover Play Button / Active Equalizer -->
          <div class="flex items-center justify-center">
            <button
              v-if="showSelectionCheckboxes"
              type="button"
              class="w-4.5 h-4.5 rounded-[6px] border flex items-center justify-center cursor-pointer transition-colors"
              :class="
                selectedKeys.has(songRowKey(entry.song, entry.originalIndex))
                  ? 'border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-fg)]'
                  : 'border-[var(--hairline)] bg-[var(--bg-card)] text-transparent hover:border-[var(--accent)]'
              "
              aria-label="選擇歌曲"
              @click.stop="toggleSingleRowCheckbox(songRowKey(entry.song, entry.originalIndex))"
            >
              <Icon :icon="iconCheck" class="w-3 h-3" />
            </button>
            <template v-else>
            <button
              type="button"
              class="w-7 h-7 rounded-full border-0 bg-transparent hover:bg-[var(--accent)] hover:text-[var(--accent-fg)] text-[var(--text-primary)] hidden group-hover:flex items-center justify-center cursor-pointer transition-colors"
              :title="t('desktop.table.play')"
              @click.stop="triggerPlayRow(entry.song, entry.originalIndex)"
            >
              <Icon :icon="iconPlayerPlayFilled" class="w-3.5 h-3.5 translate-x-[0.5px]" />
            </button>

            <div class="group-hover:hidden flex items-center justify-center">
              <div v-if="isCurrent(entry.song)" class="flex items-end gap-[2px] h-3.5">
                <span class="eq-bar w-[2.5px] rounded-full bg-[var(--accent)]" :class="{ paused: !player.isPlaying }" />
                <span class="eq-bar w-[2.5px] rounded-full bg-[var(--accent)]" :class="{ paused: !player.isPlaying }" />
                <span class="eq-bar w-[2.5px] rounded-full bg-[var(--accent)]" :class="{ paused: !player.isPlaying }" />
              </div>
              <span
                v-else-if="showRankMedal && displayIdx < 3"
                class="w-6 h-6 rounded-full text-[11px] font-extrabold tabular-nums flex items-center justify-center shadow-xs"
                :class="
                  displayIdx === 0
                    ? 'bg-gradient-to-br from-[#fbbf24] to-[#f59e0b] text-white'
                    : displayIdx === 1
                      ? 'bg-gradient-to-br from-[#cbd5e1] to-[#94a3b8] text-white'
                      : 'bg-gradient-to-br from-[#fb923c] to-[#d97706] text-white'
                "
              >
                {{ displayIdx + 1 }}
              </span>
              <span v-else class="text-[12px] font-medium tabular-nums text-[var(--text-tertiary)]">
                {{ displayIdx + 1 }}
              </span>
            </div>
            </template>
          </div>

          <!-- Artwork + Song Title + Quality / VIP Badges -->
          <div class="flex items-center gap-3 min-w-0">
            <div class="w-9 h-9 rounded-[8px] overflow-hidden bg-[var(--bg-subtle)] shrink-0 shadow-xs">
              <DesktopSmartImage :src="entry.song.coverUrl" :alt="entry.song.title" />
            </div>

            <div class="title-badge-row" data-title-badge-row="desktop-list">
              <span
                class="title-badge-row__title text-[13.5px] font-semibold truncate"
                :class="isCurrent(entry.song) ? 'am-accent-text' : 'text-[var(--text-primary)]'"
              >
                {{ entry.song.title }}
              </span>

              <span
                v-if="qualityTag(entry.song)"
                class="px-1.5 py-[1px] rounded-[5px] text-[9.5px] font-bold shrink-0 leading-tight"
                :class="
                  qualityTag(entry.song) === 'Hi-Res' || qualityTag(entry.song) === 'FLAC'
                    ? 'bg-[var(--accent)]/12 am-accent-text'
                    : 'bg-[var(--bg-subtle)] text-[var(--text-secondary)]'
                "
              >
                {{ qualityTag(entry.song) }}
              </span>

              <span
                v-if="entry.song.isVip"
                class="px-1 py-[1px] rounded-[4px] bg-[#ff9f0a]/16 text-[#d97706] text-[9px] font-bold shrink-0 leading-tight"
              >
                VIP
              </span>
              <AudioBadges
                class="shrink-0"
                :spec="{ codec: entry.song.codec, bitDepth: entry.song.bitDepth, sampleRate: entry.song.sampleRate }"
                :song="entry.song"
                show-spec
              />
            </div>
          </div>

          <!-- Artist (Clickable -> Artist Profile) -->
          <div class="min-w-0">
            <button
              type="button"
              class="max-w-full truncate text-[12.5px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:underline border-0 bg-transparent p-0 text-left cursor-pointer"
              @click.stop="
                openArtistProfileFromSong(entry.song, router, ui, {
                  resolving: t('artist.resolving'),
                  notFound: t('artist.notFound'),
                })
              "
            >
              {{ entry.song.artist }}
            </button>
          </div>

          <!-- Album (Clickable -> Album View) -->
          <div class="dt-col-album min-w-0">
            <button
              v-if="entry.song.album"
              type="button"
              class="max-w-full truncate text-[12.5px] text-[var(--text-tertiary)] hover:text-[var(--text-primary)] hover:underline border-0 bg-transparent p-0 text-left cursor-pointer"
              @click.stop="
                openAlbumFromSong(entry.song, router, ui, t('album.empty'))
              "
            >
              {{ entry.song.album }}
            </button>
            <span v-else class="text-[12px] text-[var(--text-tertiary)]">—</span>
          </div>

          <!-- 6-Action High-Frequency Hover Toolbar (Favorite + Play Next + Add to Playlist + Comments + Download + More) + Duration -->
          <div class="flex items-center justify-end gap-0.5 pr-1">
            <button
              type="button"
              class="w-7 h-7 rounded-full border-0 bg-transparent hover:bg-[var(--bg-subtle)] flex items-center justify-center cursor-pointer transition-opacity"
              :class="isFavorite(entry.song) ? 'opacity-100' : 'opacity-0 group-hover:opacity-100'"
              :title="isFavorite(entry.song) ? t('desktop.dock.unlike') : t('desktop.dock.like')"
              data-row-quick-fav
              @click.stop="player.toggleFavorite(entry.song)"
            >
              <Icon
                :icon="isFavorite(entry.song) ? iconHeartFilled : iconHeart"
                class="w-4 h-4"
                :class="isFavorite(entry.song) ? 'text-[#ff2d55]' : 'text-[var(--text-secondary)]'"
              />
            </button>

            <button
              type="button"
              class="w-7 h-7 rounded-full border-0 bg-transparent hover:bg-[var(--bg-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity cursor-pointer"
              :title="t('desktop.context.playNext')"
              data-row-quick-play-next
              @click.stop="quickPlayNext(entry.song)"
            >
              <Icon :icon="iconPlayerTrackNext" class="w-4 h-4" />
            </button>

            <button
              type="button"
              class="dt-row-secondary-action w-7 h-7 rounded-full border-0 bg-transparent hover:bg-[var(--bg-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity cursor-pointer"
              :title="t('desktop.ctx.addToPlaylist')"
              data-row-quick-add-playlist
              @click.stop="quickAddToPlaylist(entry.song)"
            >
              <Icon :icon="iconPlaylistAdd" class="w-4 h-4" />
            </button>

            <button
              v-if="entry.song.hash"
              type="button"
              class="dt-row-secondary-action w-7 h-7 rounded-full border-0 bg-transparent hover:bg-[var(--bg-subtle)] text-[var(--text-secondary)] hover:am-accent-text flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity cursor-pointer"
              :title="t('desktop.ctx.comments')"
              data-row-quick-comments
              @click.stop="quickOpenComments(entry.song)"
            >
              <Icon :icon="iconMessageCircle" class="w-4 h-4" />
            </button>

            <button
              v-if="entry.song.hash"
              type="button"
              class="w-7 h-7 rounded-full border-0 bg-transparent hover:bg-[var(--bg-subtle)] text-[var(--text-secondary)] hover:am-accent-text flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity cursor-pointer"
              :title="t('desktop.context.download')"
              data-row-quick-download
              @click.stop="quickDownload(entry.song)"
            >
              <Icon :icon="iconDownload" class="w-4 h-4" />
            </button>

            <button
              type="button"
              class="w-7 h-7 rounded-full border-0 bg-transparent hover:bg-[var(--bg-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity cursor-pointer"
              :title="t('desktop.table.more')"
              data-row-quick-more
              @click.stop="onRowContextMenu(entry.song, entry.originalIndex, $event)"
            >
              <Icon :icon="iconDots" class="w-4 h-4" />
            </button>

            <span class="w-10 text-right text-[12px] font-medium tabular-nums text-[var(--text-tertiary)] shrink-0">
              {{ formatDuration(entry.song.duration) }}
            </span>
          </div>
        </div>
      </div>
    </div>

    <!-- Floating Liquid Glass Locate-Current-Song FAB (ALWAYS works via virtual list index!) -->
    <Transition name="dt-popover">
      <button
        v-if="showLocateFab && currentPlayingDisplayIndex >= 0"
        type="button"
        class="dt-popover dt-spring-press fixed right-7 bottom-[106px] z-20 w-10 h-10 rounded-full flex items-center justify-center am-accent-text hover:scale-105 active:scale-95 transition-transform cursor-pointer"
        :title="`${t('desktop.table.locateCurrent')} (Ctrl+L)`"
        data-desktop-locate-fab
        @click="locateCurrentSong(false)"
      >
        <Icon :icon="iconCurrentLocation" class="w-5 h-5" />
      </button>
    </Transition>
  </div>
</template>

<style scoped>
.dt-table-grid {
  grid-template-columns: 44px minmax(0, 2.2fr) minmax(0, 1fr) minmax(0, 1.05fr) 226px;
}

@container dtstage (max-width: 820px) {
  .dt-table-grid {
    grid-template-columns: 40px minmax(0, 2fr) minmax(0, 0.95fr) 216px;
  }

  .dt-col-album {
    display: none;
  }
}

@container dtstage (max-width: 600px) {
  .dt-table-grid {
    grid-template-columns: 36px minmax(0, 2.1fr) minmax(0, 0.9fr) 156px;
  }

  .dt-row-secondary-action {
    display: none !important;
  }
}
</style>
