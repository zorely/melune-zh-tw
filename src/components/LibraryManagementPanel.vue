<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { Icon } from '@iconify/vue';
import iconChartBar from '@iconify/icons-tabler/chart-bar';
import iconEye from '@iconify/icons-tabler/eye';
import iconEyeOff from '@iconify/icons-tabler/eye-off';
import iconFileExport from '@iconify/icons-tabler/file-export';
import iconFileImport from '@iconify/icons-tabler/file-import';
import iconFolderOff from '@iconify/icons-tabler/folder-off';
import iconPlayerPlay from '@iconify/icons-tabler/player-play';
import iconRefresh from '@iconify/icons-tabler/refresh';
import iconSearch from '@iconify/icons-tabler/search';
import iconTrash from '@iconify/icons-tabler/trash';
import { echoSystem, type LocalAudioTrackInfo } from '@/native/echoSystem';
import { usePlayerStore } from '@/stores/player';
import { useSettingsStore } from '@/stores/settings';
import { useUiStore } from '@/stores/ui';
import { useI18n, type I18nKey } from '@/i18n';
import { localTrackToSong } from '@/desktop/localAudioHelper';
import { isDesktopRuntime } from '@/platform/runtime';
import { tauriSystemBridge } from '@/platform/tauriBridges';
import type { Song } from '@/types/music';
import {
  createHiddenTrackIndex,
  filterLibraryTracks,
  isHiddenTrack,
  normalizeLibraryPath,
  parseM3u,
  serializeM3u,
  songKeyOf,
  type LibraryTrackLike,
} from '@/utils/libraryManagement';
import AnnualReportPanel from './AnnualReportPanel.vue';
import {
  albumSortKey,
  artistSortKey,
  compareDiscTrack,
  compareFileNameNumeric,
} from '@/services/v27/v27Core';

/** Scan result track; CUE fields are provided by the v2.6 scanner. */
type LibraryTrack = LocalAudioTrackInfo & {
  cueStartMs?: number;
  cueEndMs?: number;
  cueTrackNumber?: number;
};

const settings = useSettingsStore();
const player = usePlayerStore();
const ui = useUiStore();
const { t } = useI18n();

/** libraryV26.* keys with a zh-TW fallback until messages.ts carries them. */
function tt(key: string, fallback: string, params?: Record<string, string | number>): string {
  const text = t(key as I18nKey, params);
  if (text !== key) return text;
  let out = fallback;
  for (const [k, v] of Object.entries(params ?? {})) {
    out = out.replace(new RegExp(`\\{${k}\\}`, 'g'), String(v));
  }
  return out;
}

const tracks = ref<LibraryTrack[]>([]);
const scanning = ref(false);
const hasScanned = ref(false);
const permissionDenied = ref(false);
const searchText = ref('');
const showAnnualReport = ref(false);
const importResultText = ref('');
const fileInputRef = ref<HTMLInputElement | null>(null);

const MAX_RENDERED_ROWS = 300;

const hiddenSongKeys = computed<string[]>(() =>
  settings.hiddenSongKeys ?? [],
);
const hiddenFolders = computed<string[]>(() =>
  settings.hiddenFolders ?? [],
);
const filterUnder60Sec = computed<boolean>(() => Boolean(settings.filterUnder60Sec));

const hiddenIndex = computed(() =>
  createHiddenTrackIndex({ songKeys: hiddenSongKeys.value, folders: hiddenFolders.value }),
);

/** Folder identity of a scanned track: relative folder path, else display folder. */
function folderKeyOf(track: LibraryTrack): string {
  const rel = normalizeLibraryPath(track.relativePath ?? '');
  if (rel) return rel;
  return String(track.folder ?? '').trim();
}

function trackLike(track: LibraryTrack): LibraryTrackLike {
  return {
    id: track.id,
    title: track.title,
    artist: track.artist,
    album: track.album,
    duration: track.duration,
    localFilePath: track.contentUri,
    localFileName: track.fileName,
    path: track.relativePath ? `${track.relativePath}/${track.fileName}` : track.fileName,
  };
}

function keyOfTrack(track: LibraryTrack): string {
  return songKeyOf(trackLike(track));
}

function isFolderHidden(folder: string): boolean {
  const target = normalizeLibraryPath(folder).toLowerCase();
  if (!target) return false;
  return hiddenFolders.value.some((raw) => {
    const hidden = normalizeLibraryPath(raw).toLowerCase();
    return hidden !== '' && (target === hidden || target.startsWith(`${hidden}/`));
  });
}

function isTrackHidden(track: LibraryTrack): boolean {
  if (isFolderHidden(folderKeyOf(track))) return true;
  return isHiddenTrack(trackLike(track), hiddenIndex.value);
}

/** Visible = not hidden, and (when the toggle is on) not under 60 seconds. */
const visibleTracks = computed<LibraryTrack[]>(() => {
  const notHidden = tracks.value.filter((track) => !isTrackHidden(track));
  return filterLibraryTracks(notHidden, {
    hideShortTracks: filterUnder60Sec.value,
    minDurationSec: 60,
  });
});

const displayedTracks = computed<LibraryTrack[]>(() => {
  const q = searchText.value.trim().toLowerCase();
  const filtered = !q
    ? visibleTracks.value
    : visibleTracks.value.filter((track) =>
        [track.title, track.artist, track.album, track.fileName, track.folder, track.relativePath ?? '']
          .join('\n')
          .toLowerCase()
          .includes(q),
      );
  // v2.7 曲庫排序：藝人（可忽略 The）→ 專輯（可忽略 A）→ 碟號/曲號 → 檔案數字排序。
  // 多碟同專輯因此相鄰合併呈現，曲目依碟號排序。
  const lib = settings.v27.library;
  return [...filtered].sort((a, b) => {
    const artistCmp = artistSortKey(a.artist, lib.ignoreTheForArtist).localeCompare(
      artistSortKey(b.artist, lib.ignoreTheForArtist),
      undefined,
      { sensitivity: 'base' },
    );
    if (artistCmp !== 0) return artistCmp;
    const albumCmp = albumSortKey(a.album, lib.ignoreAForAlbum).localeCompare(
      albumSortKey(b.album, lib.ignoreAForAlbum),
      undefined,
      { sensitivity: 'base' },
    );
    if (albumCmp !== 0) return albumCmp;
    const discCmp = compareDiscTrack(
      { ...a, localFileName: a.fileName },
      { ...b, localFileName: b.fileName },
      lib.fileNumericSort,
    );
    if (discCmp !== 0) return discCmp;
    return compareFileNameNumeric(a.fileName, b.fileName, lib.fileNumericSort);
  });
});

const renderedTracks = computed(() => displayedTracks.value.slice(0, MAX_RENDERED_ROWS));

const hiddenSongRows = computed(() =>
  hiddenSongKeys.value.map((key) => {
    const match = tracks.value.find((track) => keyOfTrack(track) === key || track.id === key);
    return {
      key,
      label: match ? `${match.title || match.fileName} · ${match.artist || ''}`.trim() : key,
    };
  }),
);

function formatDuration(sec: number): string {
  const total = Math.max(0, Math.round(Number(sec) || 0));
  if (total <= 0) return '--:--';
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const mm = h > 0 ? String(m).padStart(2, '0') : String(m);
  return `${h > 0 ? `${h}:` : ''}${mm}:${String(s).padStart(2, '0')}`;
}

function isCueTrack(track: LibraryTrack): boolean {
  return (
    typeof track.cueStartMs === 'number' ||
    typeof track.cueEndMs === 'number' ||
    typeof track.cueTrackNumber === 'number'
  );
}

async function scanLibrary() {
  if (scanning.value) return;
  scanning.value = true;
  permissionDenied.value = false;
  try {
    // 動態封面影片走 MediaStore Video 索引，需要影片權限。
    // 舊安裝只授權音訊時，舊流程從來不請求影片權限，掃描永遠
    // 找不到專輯資料夾影片。音訊已授權但影片未授權時補問一次
    // （拒絕後不再每次進曲庫都彈；設定頁診斷可手動再請求）。
    const perms = await echoSystem
      .checkLocalMediaPermissions()
      .catch(() => ({ audioGranted: false, videoGranted: false }));
    if (!perms.audioGranted) {
      await echoSystem.requestLocalAudioPermission().catch(() => false);
    } else if (!perms.videoGranted) {
      let asked = false;
      try {
        asked = localStorage.getItem('melune.motionCover.videoPermissionAsked') === '1';
        if (!asked) {
          localStorage.setItem('melune.motionCover.videoPermissionAsked', '1');
        }
      } catch {
        asked = false;
      }
      if (!asked) {
        await echoSystem.requestLocalAudioPermission().catch(() => false);
      }
    }
    const res = await echoSystem.scanLocalAudio({
      minDurationSec: 0,
      limit: 4000,
      excludeRecordings: true,
    });
    tracks.value = (res.tracks ?? []) as LibraryTrack[];
    hasScanned.value = true;
    permissionDenied.value = res.granted === false && tracks.value.length === 0;
  } catch (e: any) {
    hasScanned.value = true;
    ui.showToast(e?.message || tt('libraryV26.scanFailed', '掃描本地曲庫失敗'), 3200);
  } finally {
    scanning.value = false;
  }
}

onMounted(() => {
  void scanLibrary();
});

/** Song for the queue; relativePath rides along so the action sheet can hide its folder. */
function toQueueSong(track: LibraryTrack): Song {
  const song = localTrackToSong(track) as Song & { relativePath?: string };
  if (track.relativePath) song.relativePath = track.relativePath;
  return song;
}

/**
 * Remove matching songs from the player queue via the v2.6
 * removeSongsFromQueueByKeys contract (keys are songKeyOf/id/hash/path forms).
 */
function removeFromQueue(trackKeys: string[], queuePredicate: (song: Song) => boolean) {
  const keys = new Set<string>(trackKeys.filter(Boolean));
  for (const song of player.queue) {
    if (queuePredicate(song)) {
      keys.add(songKeyOf(song));
      if (song.id) keys.add(song.id);
      if (song.hash) keys.add(song.hash.toLowerCase());
      if (song.localFilePath) keys.add(song.localFilePath);
    }
  }
  if (keys.size === 0) return;
  player.removeSongsFromQueueByKeys(keys);
}

function hideSong(track: LibraryTrack) {
  const key = keyOfTrack(track);
  if (!key) return;
  echoSystem.haptic('selection');
  settings.hideSong(key);
  removeFromQueue([key, track.id, track.contentUri], (song) => song.id === track.id);
  ui.showToast(
    tt('libraryV26.hiddenSongToast', '已隱藏《{title}》', { title: track.title || track.fileName }),
  );
}

function hideFolder(track: LibraryTrack) {
  const folder = folderKeyOf(track);
  if (!folder) return;
  echoSystem.haptic('selection');
  settings.hideFolder(folder);
  const folderTrackKeys = tracks.value
    .filter((item) => {
      const itemFolder = folderKeyOf(item).toLowerCase();
      const target = folder.toLowerCase();
      return itemFolder === target || itemFolder.startsWith(`${target}/`);
    })
    .flatMap((item) => [keyOfTrack(item), item.id, item.contentUri]);
  removeFromQueue(folderTrackKeys, (song) => {
    const rel = String((song as Song & { relativePath?: string }).relativePath ?? '');
    const songFolder = normalizeLibraryPath(rel).toLowerCase();
    const target = normalizeLibraryPath(folder).toLowerCase();
    if (songFolder && (songFolder === target || songFolder.startsWith(`${target}/`))) return true;
    return isHiddenTrack(song, { folders: [folder] });
  });
  ui.showToast(tt('libraryV26.hiddenFolderToast', '已隱藏資料夾「{folder}」', { folder }));
}

function unhideSong(key: string) {
  echoSystem.haptic('selection');
  settings.unhideSong(key);
  ui.showToast(tt('libraryV26.restoredToast', '已恢復顯示'));
}

function unhideFolder(folder: string) {
  echoSystem.haptic('selection');
  settings.unhideFolder(folder);
  ui.showToast(tt('libraryV26.restoredToast', '已恢復顯示'));
}

function clearHidden() {
  echoSystem.haptic('medium');
  settings.clearHidden();
  ui.showToast(tt('libraryV26.clearedHiddenToast', '已恢復全部隱藏的歌曲與資料夾'));
}

function onToggleFilterUnder60(event: Event) {
  const enabled = (event.target as HTMLInputElement).checked;
  echoSystem.haptic('selection');
  settings.setFilterUnder60Sec(enabled);
}

function playTrack(track: LibraryTrack) {
  const list = displayedTracks.value;
  const index = list.findIndex((item) => item.id === track.id);
  if (index < 0) return;
  echoSystem.haptic('light');
  void player.playQueue(list.map(toQueueSong), index);
}

function exportPathOf(track: LibraryTrack): string {
  if (track.relativePath) return `${track.relativePath.replace(/\/+$/, '')}/${track.fileName}`;
  return track.contentUri || track.fileName;
}

async function exportM3u() {
  const list = visibleTracks.value;
  if (list.length === 0) {
    ui.showToast(tt('libraryV26.m3uNoTracks', '目前沒有可匯出的歌曲'));
    return;
  }
  const text = serializeM3u(
    list.map((track) => ({
      title: track.title,
      artist: track.artist,
      album: track.album,
      duration: track.duration,
      localFilePath: exportPathOf(track),
      localFileName: track.fileName,
    })),
    { bom: true },
  );
  const stamp = new Date();
  const ymd = `${stamp.getFullYear()}${String(stamp.getMonth() + 1).padStart(2, '0')}${String(
    stamp.getDate(),
  ).padStart(2, '0')}`;
  const fileName = `miyin-library-${ymd}.m3u8`;
  try {
    if (isDesktopRuntime()) {
      const res = await tauriSystemBridge.saveTextFile(fileName, text);
      if (!res?.saved) return; // user cancelled the save dialog
    } else {
      const blob = new Blob([text], { type: 'audio/x-mpegurl;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = fileName;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    }
    ui.showToast(tt('libraryV26.exportDone', '已匯出 {count} 首到 {file}', {
      count: list.length,
      file: fileName,
    }));
  } catch (e: any) {
    ui.showToast(e?.message || tt('libraryV26.m3uExportFailed', '匯出 M3U8 失敗'), 3200);
  }
}

function pickImportFile() {
  fileInputRef.value?.click();
}

async function onImportFileChange(event: Event) {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = '';
  if (!file) return;
  try {
    const text = await file.text();
    const entries = parseM3u(text);
    if (entries.length === 0) {
      importResultText.value = tt('libraryV26.importEmpty', '播放清單裡沒有可匯入的條目');
      ui.showToast(importResultText.value);
      return;
    }
    if (!hasScanned.value || tracks.value.length === 0) {
      await scanLibrary();
    }
    // Match by full relative path first, then by file name.
    const byPath = new Map<string, LibraryTrack>();
    const byFileName = new Map<string, LibraryTrack>();
    for (const track of tracks.value) {
      const candidates = [
        track.relativePath ? `${track.relativePath}/${track.fileName}` : '',
        track.folder ? `${track.folder}/${track.fileName}` : '',
        track.contentUri,
      ];
      for (const candidate of candidates) {
        const normalized = normalizeLibraryPath(candidate).toLowerCase();
        if (normalized && !byPath.has(normalized)) byPath.set(normalized, track);
      }
      const nameKey = track.fileName.trim().toLowerCase();
      if (nameKey && !byFileName.has(nameKey)) byFileName.set(nameKey, track);
    }
    const matched: LibraryTrack[] = [];
    const seenIds = new Set<string>();
    let missing = 0;
    for (const entry of entries) {
      const entryPath = normalizeLibraryPath(entry.resolvedPath || entry.path).toLowerCase();
      const entryName = entryPath.split('/').pop() ?? '';
      const hit = byPath.get(entryPath) ?? (entryName ? byFileName.get(entryName) : undefined);
      if (!hit) {
        missing += 1;
        continue;
      }
      if (!seenIds.has(hit.id)) {
        seenIds.add(hit.id);
        matched.push(hit);
      }
    }
    const playable = filterLibraryTracks(
      matched.filter((track) => !isTrackHidden(track)),
      { hideShortTracks: filterUnder60Sec.value, minDurationSec: 60 },
    );
    const filteredOut = matched.length - playable.length;
    if (playable.length > 0) {
      void player.playQueue(playable.map(toQueueSong), 0);
    }
    importResultText.value =
      tt('libraryV26.importResult', '匯入完成：成功 {ok} 首，未找到 {missing} 首', {
        ok: playable.length,
        missing,
      }) +
      (filteredOut > 0
        ? `（${tt('libraryV26.importFiltered', '另有 {count} 首因隱藏或短曲目過濾未入列', {
            count: filteredOut,
          })}）`
        : '');
    ui.showToast(importResultText.value, 3600);
  } catch (e: any) {
    importResultText.value = e?.message || tt('libraryV26.m3uImportFailed', '匯入播放清單失敗');
    ui.showToast(importResultText.value, 3200);
  }
}
</script>

<template>
  <div class="px-4 pb-4 pt-1 space-y-3" data-library-management-panel>
    <p class="text-[11px] text-[var(--text-secondary)] leading-snug">
      {{ tt('libraryV26.sub', '掃描本機曲庫，隱藏不想看到的歌曲或資料夾；隱藏只影響顯示與播放佇列，不會刪除檔案。') }}
    </p>

    <!-- Scan + summary -->
    <div class="flex items-center gap-2">
      <button
        type="button"
        class="h-9 px-3.5 rounded-xl am-accent-bg text-[var(--accent-fg)] text-[12.5px] font-semibold border-0 inline-flex items-center gap-1.5 am-tap disabled:opacity-50"
        :disabled="scanning"
        data-library-scan
        @click="scanLibrary"
      >
        <Icon :icon="iconRefresh" class="w-4 h-4" :class="{ 'animate-spin': scanning }" />
        <span>
          {{
            scanning
              ? tt('libraryV26.scanning', '掃描中…')
              : hasScanned
                ? tt('libraryV26.rescan', '重新掃描')
                : tt('libraryV26.scan', '掃描本地曲庫')
          }}
        </span>
      </button>
      <span v-if="hasScanned" class="text-[11.5px] text-[var(--text-secondary)] tabular-nums">
        {{
          tt('libraryV26.summary', '共 {total} 首，目前顯示 {visible} 首', {
            total: tracks.length,
            visible: visibleTracks.length,
          })
        }}
      </span>
    </div>

    <p v-if="permissionDenied" class="text-[11.5px] leading-snug text-[#ff3b30]">
      {{ tt('libraryV26.permissionDenied', '尚未取得本地音樂權限，請授權後重新掃描。') }}
    </p>

    <!-- Filter under 60s -->
    <label class="flex items-center justify-between gap-3 cursor-pointer" data-library-filter-60>
      <span class="min-w-0">
        <span class="block text-[13.5px] font-medium text-[var(--text-primary)] leading-snug">
          {{ tt('libraryV26.filterUnder60Sec', '過濾 60 秒以下的短曲目') }}
        </span>
        <span class="block text-[11px] text-[var(--text-secondary)] leading-snug mt-0.5">
          {{ tt('libraryV26.filterUnder60Sub', '開啟後，清單與入列播放都會略過短於 60 秒的曲目。') }}
        </span>
      </span>
      <input
        type="checkbox"
        class="ios-switch shrink-0"
        :checked="filterUnder60Sec"
        @change="onToggleFilterUnder60"
      />
    </label>

    <!-- Search -->
    <div class="relative">
      <Icon
        :icon="iconSearch"
        class="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-[var(--text-tertiary)] pointer-events-none"
      />
      <input
        v-model="searchText"
        type="search"
        class="w-full h-10 rounded-xl bg-[var(--bg-subtle)] pl-9 pr-3 text-[13px] text-[var(--text-primary)] border-0 outline-none"
        :placeholder="tt('libraryV26.searchPlaceholder', '搜尋歌名、歌手、專輯或資料夾')"
        data-library-search
      />
    </div>

    <!-- Track list -->
    <div
      v-if="hasScanned && displayedTracks.length === 0"
      class="rounded-2xl bg-[var(--bg-subtle)] px-4 py-5 text-center text-[12.5px] text-[var(--text-secondary)]"
    >
      {{
        tracks.length === 0
          ? tt('libraryV26.emptyLibrary', '還沒有掃描到本地歌曲。')
          : tt('libraryV26.noSearchResult', '沒有符合目前條件的歌曲。')
      }}
    </div>
    <div v-else-if="displayedTracks.length > 0" class="space-y-1" data-library-track-list>
      <div
        v-for="track in renderedTracks"
        :key="track.id"
        class="flex items-center gap-1 rounded-2xl bg-[var(--bg-subtle)] pl-3 pr-1.5 py-2"
      >
        <button
          type="button"
          class="flex-1 min-w-0 text-left bg-transparent border-0 p-0 am-tap"
          :aria-label="tt('libraryV26.playTrack', '播放 {title}', { title: track.title || track.fileName })"
          @click="playTrack(track)"
        >
          <span class="flex items-center gap-1.5 min-w-0">
            <Icon :icon="iconPlayerPlay" class="w-3.5 h-3.5 shrink-0 am-accent-text" />
            <span class="truncate text-[13.5px] font-semibold text-[var(--text-primary)]">
              {{ track.title || track.fileName }}
            </span>
            <span
              v-if="isCueTrack(track)"
              class="px-1.5 py-0.5 rounded-[5px] bg-[var(--bg-card)] text-[9px] font-bold text-[var(--text-secondary)] shrink-0"
            >
              {{ tt('libraryV26.cueBadge', 'CUE 虛擬曲') }}
            </span>
          </span>
          <span class="block truncate text-[11px] text-[var(--text-secondary)] mt-0.5 tabular-nums">
            {{ track.artist || tt('libraryV26.unknownArtist', '未知歌手') }}
            · {{ (track.format || '').toUpperCase() || 'AUDIO' }}
            · {{ formatDuration(track.duration) }}
            <template v-if="folderKeyOf(track)"> · {{ folderKeyOf(track) }}</template>
          </span>
        </button>
        <button
          type="button"
          class="w-8 h-8 rounded-full bg-transparent border-0 flex items-center justify-center text-[var(--text-secondary)] am-tap shrink-0"
          :aria-label="tt('libraryV26.hideSong', '隱藏歌曲')"
          :title="tt('libraryV26.hideSong', '隱藏歌曲')"
          @click="hideSong(track)"
        >
          <Icon :icon="iconEyeOff" class="w-4 h-4" />
        </button>
        <button
          type="button"
          class="w-8 h-8 rounded-full bg-transparent border-0 flex items-center justify-center text-[var(--text-secondary)] am-tap shrink-0 disabled:opacity-35"
          :disabled="!folderKeyOf(track)"
          :aria-label="tt('libraryV26.hideFolder', '隱藏資料夾')"
          :title="tt('libraryV26.hideFolder', '隱藏資料夾')"
          @click="hideFolder(track)"
        >
          <Icon :icon="iconFolderOff" class="w-4 h-4" />
        </button>
      </div>
      <p
        v-if="displayedTracks.length > renderedTracks.length"
        class="text-center text-[11px] text-[var(--text-tertiary)] pt-1 tabular-nums"
      >
        {{
          tt('libraryV26.showingFirst', '僅顯示前 {shown} 首，共 {total} 首，可用搜尋縮小範圍。', {
            shown: renderedTracks.length,
            total: displayedTracks.length,
          })
        }}
      </p>
    </div>

    <!-- M3U export / import + annual report entry -->
    <div class="grid grid-cols-3 gap-2">
      <button
        type="button"
        class="h-9 px-2 rounded-xl bg-[var(--bg-subtle)] text-[12px] font-semibold am-accent-text border-0 inline-flex items-center justify-center gap-1 am-tap truncate"
        data-library-export-m3u
        @click="exportM3u"
      >
        <Icon :icon="iconFileExport" class="w-3.5 h-3.5 shrink-0" />
        <span class="truncate">{{ tt('libraryV26.m3uExport', '匯出 M3U8') }}</span>
      </button>
      <button
        type="button"
        class="h-9 px-2 rounded-xl bg-[var(--bg-subtle)] text-[12px] font-semibold am-accent-text border-0 inline-flex items-center justify-center gap-1 am-tap truncate"
        data-library-import-m3u
        @click="pickImportFile"
      >
        <Icon :icon="iconFileImport" class="w-3.5 h-3.5 shrink-0" />
        <span class="truncate">{{ tt('libraryV26.m3uImport', '匯入播放清單') }}</span>
      </button>
      <button
        type="button"
        class="h-9 px-2 rounded-xl text-[12px] font-semibold border-0 inline-flex items-center justify-center gap-1 am-tap truncate"
        :class="
          showAnnualReport
            ? 'am-accent-bg text-[var(--accent-fg)]'
            : 'bg-[var(--bg-subtle)] am-accent-text'
        "
        data-library-annual-report-entry
        @click="echoSystem.haptic('selection'); showAnnualReport = !showAnnualReport"
      >
        <Icon :icon="iconChartBar" class="w-3.5 h-3.5 shrink-0" />
        <span class="truncate">{{ tt('libraryV26.annualReport', '年度報告') }}</span>
      </button>
    </div>
    <input
      ref="fileInputRef"
      type="file"
      accept=".m3u,.m3u8,audio/x-mpegurl,text/plain"
      class="hidden"
      data-library-import-input
      @change="onImportFileChange"
    />
    <p v-if="importResultText" class="text-[11.5px] text-[var(--text-secondary)] leading-snug">
      {{ importResultText }}
    </p>

    <AnnualReportPanel v-if="showAnnualReport" />

    <!-- Hidden songs / folders -->
    <div class="rounded-2xl bg-[var(--bg-subtle)] px-3.5 py-3 space-y-2.5" data-library-hidden-section>
      <div class="flex items-center justify-between gap-2">
        <span class="text-[13px] font-semibold text-[var(--text-primary)]">
          {{ tt('libraryV26.hiddenSection', '已隱藏') }}
        </span>
        <button
          v-if="hiddenSongRows.length > 0 || hiddenFolders.length > 0"
          type="button"
          class="h-7 px-2.5 rounded-lg bg-[var(--bg-card)] text-[11.5px] font-semibold text-[#ff3b30] border-0 inline-flex items-center gap-1 am-tap"
          data-library-clear-hidden
          @click="clearHidden"
        >
          <Icon :icon="iconTrash" class="w-3.5 h-3.5" />
          <span>{{ tt('libraryV26.clearHidden', '全部恢復') }}</span>
        </button>
      </div>

      <p
        v-if="hiddenSongRows.length === 0 && hiddenFolders.length === 0"
        class="text-[11.5px] text-[var(--text-secondary)]"
      >
        {{ tt('libraryV26.noHidden', '目前沒有隱藏的歌曲或資料夾。') }}
      </p>

      <template v-if="hiddenSongRows.length > 0">
        <div class="text-[11px] font-semibold text-[var(--text-secondary)]">
          {{ tt('libraryV26.hiddenSongs', '隱藏的歌曲') }}
        </div>
        <div
          v-for="row in hiddenSongRows"
          :key="row.key"
          class="flex items-center gap-2 rounded-xl bg-[var(--bg-card)] pl-3 pr-1.5 py-1.5"
        >
          <span class="flex-1 min-w-0 truncate text-[12.5px] text-[var(--text-primary)]">{{ row.label }}</span>
          <button
            type="button"
            class="h-7 px-2.5 rounded-lg bg-[var(--bg-subtle)] text-[11.5px] font-semibold am-accent-text border-0 inline-flex items-center gap-1 am-tap shrink-0"
            @click="unhideSong(row.key)"
          >
            <Icon :icon="iconEye" class="w-3.5 h-3.5" />
            <span>{{ tt('libraryV26.unhideSong', '恢復') }}</span>
          </button>
        </div>
      </template>

      <template v-if="hiddenFolders.length > 0">
        <div class="text-[11px] font-semibold text-[var(--text-secondary)]">
          {{ tt('libraryV26.hiddenFolders', '隱藏的資料夾') }}
        </div>
        <div
          v-for="folder in hiddenFolders"
          :key="folder"
          class="flex items-center gap-2 rounded-xl bg-[var(--bg-card)] pl-3 pr-1.5 py-1.5"
        >
          <span class="flex-1 min-w-0 truncate text-[12.5px] text-[var(--text-primary)]">{{ folder }}</span>
          <button
            type="button"
            class="h-7 px-2.5 rounded-lg bg-[var(--bg-subtle)] text-[11.5px] font-semibold am-accent-text border-0 inline-flex items-center gap-1 am-tap shrink-0"
            @click="unhideFolder(folder)"
          >
            <Icon :icon="iconEye" class="w-3.5 h-3.5" />
            <span>{{ tt('libraryV26.unhideFolder', '恢復') }}</span>
          </button>
        </div>
      </template>
    </div>
  </div>
</template>
