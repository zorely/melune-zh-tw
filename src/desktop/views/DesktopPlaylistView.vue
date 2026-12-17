<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue';
import { useRoute } from 'vue-router';
import { Icon } from '@iconify/vue';
import iconSearch from '@iconify/icons-tabler/search';
import iconX from '@iconify/icons-tabler/x';
import iconCurrentLocation from '@iconify/icons-tabler/current-location';
import iconFileExport from '@iconify/icons-tabler/file-export';
import iconChecks from '@iconify/icons-tabler/checks';
import iconTrash from '@iconify/icons-tabler/trash';
import { tauriSystemBridge } from '@/platform/tauriBridges';
import { isDesktopRuntime } from '@/platform/runtime';
import type { PlaylistActionContext, PlaylistSortMode, Song } from '@/types/music';
import { kugouApi } from '@/services/kugou/kugouEngine';
import {
  getPlaylistCacheKey,
  getResolvedPlaylistCovers,
  recordPlaylistCoversFromSongs,
} from '@/services/playback/playlistCoverResolver';
import {
  readPlaylistSnapshot,
  readPlaylistSortPref,
  shouldSyncPlaylistSnapshot,
  sortPlaylistSongs,
  writePlaylistSnapshot,
  writePlaylistSortPref,
} from '@/services/playback/playlistSnapshotCache';
import { useAccountsStore } from '@/stores/accounts';
import { usePlayerStore } from '@/stores/player';
import { usePlaylistsStore } from '@/stores/playlists';
import { useSettingsStore } from '@/stores/settings';
import { useUiStore } from '@/stores/ui';
import { useI18n } from '@/i18n';
import DesktopPlaylistHero from '../DesktopPlaylistHero.vue';
import DesktopSongTable from '../DesktopSongTable.vue';
import { useDesktopDownloadStore } from '../desktopDownloadStore';
import { useDesktopStore } from '../desktopState';
import { findPlaylistDuplicates } from '../playlistUtils';
import { useCoverTheme } from '@/composables/useCoverTheme';
import { convertToTraditionalChars, ensureZhConvertLoaded, zhConvertVersion } from '@/utils/zhConvert';

defineOptions({ name: 'DesktopPlaylistView' });

const route = useRoute();
const accounts = useAccountsStore();
const player = usePlayerStore();
const playlistsStore = usePlaylistsStore();
const settings = useSettingsStore();
const desktopDownloads = useDesktopDownloadStore();
const ui = useUiStore();
const desktop = useDesktopStore();
const { t } = useI18n();

const scrollRef = ref<HTMLElement | null>(null);
const filterInputRef = ref<HTMLInputElement | null>(null);
const tableRef = ref<InstanceType<typeof DesktopSongTable> | null>(null);

const id = computed(() => decodeURIComponent(String(route.params.id || '')));
const queryName = computed(() => String(route.query.name || '播放清單'));
const queryCover = computed(() => String(route.query.cover || ''));
const queryListId = computed(() => String(route.query.listId || ''));
const queryIsFavorite = computed(() => route.query.favorite === '1');
const queryOwner = computed(() => route.query.owner !== '0');
const queryIntro = computed(() => String(route.query.intro || ''));
const expectedCount = computed(() => Number(route.query.count || 0));

const storePlaylist = computed(() => {
  return (
    playlistsStore.playlists.find(
      (p) =>
        p.globalCollectionId === id.value ||
        p.id === id.value ||
        (queryListId.value && p.listId === queryListId.value),
    ) || null
  );
});

const name = computed(() => storePlaylist.value?.name || queryName.value);
const listId = computed(() => storePlaylist.value?.listId || queryListId.value);
const isFavorite = computed(() => Boolean(storePlaylist.value?.isFavorite || queryIsFavorite.value));
const isOwner = computed(() => (storePlaylist.value ? storePlaylist.value.isOwner !== false : queryOwner.value));
const description = computed(() => storePlaylist.value?.description || queryIntro.value);
const cacheKey = computed(() =>
  getPlaylistCacheKey({
    id: storePlaylist.value?.id || id.value,
    globalCollectionId: storePlaylist.value?.globalCollectionId || id.value,
    listId: listId.value,
  }),
);

const songs = ref<Song[]>([]);
const totalCount = ref(0);
const loading = ref(true);
const syncing = ref(false);
const syncProgressCount = ref(0);
const sortMode = ref<PlaylistSortMode>(isFavorite.value ? 'newest' : settings.defaultPlaylistSort || 'default');
const searchQuery = ref('');
const dedupeModalOpen = ref(false);
const deduping = ref(false);

let abortSignal = { aborted: false };

const duplicateReport = computed(() => findPlaylistDuplicates(songs.value));

function applyRemovedTracksLocally(removedSongs: Song[]) {
  if (!removedSongs.length) return;
  const removedFileIds = new Set(removedSongs.map((s) => Number(s.fileId || 0)).filter((n) => n > 0));
  const removedRefs = new Set(removedSongs);
  songs.value = songs.value.filter((s) => {
    if (removedRefs.has(s)) return false;
    if (s.fileId && removedFileIds.has(Number(s.fileId))) return false;
    return true;
  });
  totalCount.value = Math.max(0, songs.value.length);
  void writePlaylistSnapshot(cacheKey.value, songs.value, totalCount.value, storePlaylist.value?.totalVer);
}

const playlistContext = computed<PlaylistActionContext | null>(() => {
  if (!isOwner.value && !isFavorite.value) return null;
  return {
    listId: listId.value || id.value,
    globalCollectionId: id.value,
    name: name.value,
    isOwner: isOwner.value,
    isFavorite: isFavorite.value,
    onTrackRemoved(removedSong) {
      applyRemovedTracksLocally([removedSong]);
    },
    onTracksRemoved(removedSongs) {
      applyRemovedTracksLocally(removedSongs);
    },
  };
});

async function handleRemoveAllDuplicates() {
  const dupes = duplicateReport.value.duplicateSongs.filter((s) => Boolean(s.fileId));
  if (!dupes.length || !isOwner.value || !(listId.value || id.value) || deduping.value) return;
  deduping.value = true;
  try {
    const removed = await playlistsStore.removeSongsFromPlaylist(
      {
        id: listId.value || id.value,
        listId: listId.value || id.value,
        isFavorite: isFavorite.value,
        globalCollectionId: id.value,
      },
      dupes,
    );
    if (removed > 0) {
      applyRemovedTracksLocally(dupes);
      ui.showToast(`已清理 ${removed} 首重複歌曲`);
      dedupeModalOpen.value = false;
    } else {
      ui.showToast('未發現可清理的重複曲目');
    }
  } catch (e: any) {
    ui.showToast(e?.message || '去重失敗，請稍後重試');
  } finally {
    deduping.value = false;
  }
}

const heroCover = computed(
  () => getResolvedPlaylistCovers(cacheKey.value, storePlaylist.value?.coverUrl || queryCover.value || '')[0] || '',
);

const fallbackCovers = computed(() =>
  songs.value
    .map((s) => s.coverUrl)
    .filter((u): u is string => Boolean(u))
    .slice(0, 4),
);

const themeCover = computed(() => heroCover.value || fallbackCovers.value[0] || '');
const { themeStyle } = useCoverTheme(themeCover);
const displayName = computed(() => {
  void zhConvertVersion.value;
  return convertToTraditionalChars(name.value);
});

const sortLabel = computed(() => {
  if (sortMode.value === 'default') return t('sort.default');
  if (sortMode.value === 'oldest') return t('desktop.playlist.sortOldest');
  if (sortMode.value === 'title') return t('desktop.playlist.sortTitle');
  if (sortMode.value === 'artist') return t('sort.artist');
  return t('desktop.playlist.sortNewest');
});

const availableSortModes = computed<PlaylistSortMode[]>(() =>
  isFavorite.value ? ['newest', 'oldest', 'title', 'artist'] : ['default', 'newest', 'title', 'artist'],
);

const sortedSongs = computed<Song[]>(() => sortPlaylistSongs(songs.value, sortMode.value));

const filteredSongs = computed<Song[]>(() => {
  const kw = searchQuery.value.trim().toLowerCase();
  if (!kw) return sortedSongs.value;
  return sortedSongs.value.filter(
    (s) =>
      s.title.toLowerCase().includes(kw) ||
      s.artist.toLowerCase().includes(kw) ||
      s.album.toLowerCase().includes(kw),
  );
});

const subtitleMeta = computed(() => {
  const count = Math.max(songs.value.length, totalCount.value, expectedCount.value);
  const totalSec = songs.value.reduce((acc, s) => acc + Math.max(0, Number(s.duration || 0)), 0);
  const parts: string[] = [];
  if (syncing.value && syncProgressCount.value > 0) {
    parts.push(`${t('common.loading')} ${syncProgressCount.value}/${count}`);
  } else if (totalSec > 0) {
    const hrs = Math.floor(totalSec / 3600);
    const mins = Math.floor((totalSec % 3600) / 60);
    parts.push(hrs > 0 ? `${hrs}h ${mins}m` : `${mins} min`);
  }
  return parts.join(' · ');
});

function cycleSortMode() {
  const order = availableSortModes.value;
  const next = order[(order.indexOf(sortMode.value) + 1) % order.length];
  sortMode.value = next;
  void writePlaylistSortPref(cacheKey.value, next);
}

function playSongAt(index: number) {
  const list = filteredSongs.value;
  if (!list.length) return;
  void player.playQueue(list, Math.max(0, Math.min(list.length - 1, index)));
}

function shufflePlay() {
  const list = filteredSongs.value;
  if (!list.length) return;
  const idx = Math.floor(Math.random() * list.length);
  void player.playQueue(list, idx, 'shuffle');
}

function focusFilterInput() {
  void nextTick(() => {
    filterInputRef.value?.focus();
    filterInputRef.value?.select();
  });
}

function triggerLocateCurrent() {
  tableRef.value?.locateCurrentSong(false);
}

let albumEnrichRunning = false;

async function enrichMissingAlbumsInBackground(targetSongs: Song[], key: string, sig: { aborted: boolean }) {
  if (albumEnrichRunning || sig.aborted) return;
  const missingCount = targetSongs.filter((s) => !s.album && Boolean(s.hash)).length;
  if (missingCount === 0) return;

  albumEnrichRunning = true;
  let dirty = false;
  try {
    // Prioritize visible / currently sorted order so top rows fill in within ~300ms
    const prioritized = [...filteredSongs.value.filter((s) => !s.album && s.hash)];
    const seen = new Set(prioritized.map((s) => (s.hash || '').toLowerCase()));
    for (const s of targetSongs) {
      const h = (s.hash || '').toLowerCase();
      if (!s.album && h && !seen.has(h)) {
        seen.add(h);
        prioritized.push(s);
      }
    }

    await kugouApi.enrichSongsAlbumMetadata(prioritized, {
      signal: sig,
      batchSize: 45,
      maxTracks: 1500,
      onBatch(updates) {
        if (sig.aborted || updates.size === 0) return;
        let changed = false;
        const nextSongs = songs.value.map((s) => {
          if (s.album || !s.hash) return s;
          const hit = updates.get(s.hash.toLowerCase());
          if (!hit || (!hit.album && !hit.albumId)) return s;
          changed = true;
          return {
            ...s,
            album: hit.album || s.album,
            albumId: s.albumId || hit.albumId,
          };
        });
        if (changed) {
          songs.value = nextSongs;
          dirty = true;
        }
      },
    });

    if (dirty && !sig.aborted && songs.value.length > 0) {
      void writePlaylistSnapshot(key, songs.value, totalCount.value || songs.value.length, storePlaylist.value?.totalVer);
    }
  } finally {
    albumEnrichRunning = false;
  }
}

async function syncFromCloud(manual = false) {
  if (syncing.value) return;
  const key = cacheKey.value;
  const hadLocal = songs.value.length > 0;
  const sig = abortSignal;
  syncing.value = true;
  syncProgressCount.value = 0;
  try {
    if (manual && accounts.isLoggedIn) {
      await playlistsStore.fetchPlaylists(true).catch(() => {});
    }
    const cloudCount = Math.max(storePlaylist.value?.trackCount || 0, expectedCount.value, totalCount.value);
    const result = await kugouApi.fetchAllPlaylistTracks({
      globalCollectionId: id.value,
      listId: listId.value || undefined,
      expectedCount: cloudCount,
      signal: sig,
      onProgress(batch, total, done) {
        if (sig.aborted) return;
        syncProgressCount.value = batch.length;
        if (total > totalCount.value) totalCount.value = total;
        if (!hadLocal) {
          songs.value = batch;
          loading.value = false;
        }
        if (batch.length >= 4 || done) {
          recordPlaylistCoversFromSongs(key, batch);
        }
      },
    });
    if (!sig.aborted && result.songs.length > 0) {
      songs.value = result.songs;
      totalCount.value = result.total;
      recordPlaylistCoversFromSongs(key, result.songs);
      void writePlaylistSnapshot(key, result.songs, result.total, storePlaylist.value?.totalVer);
      if (isFavorite.value && listId.value) {
        void player.syncFavoritesFromPlaylist(listId.value, result.songs, id.value);
      }
      if (manual) {
        ui.showToast(t('playlist.syncedToast', { count: result.songs.length }));
      }
      void enrichMissingAlbumsInBackground(result.songs, key, sig);
    }
  } catch {
    if (manual) {
      ui.showToast(t('playlist.actionFailed'));
    }
  } finally {
    loading.value = false;
    syncing.value = false;
  }
}

async function bootstrapPlaylist() {
  abortSignal.aborted = true;
  abortSignal = { aborted: false };
  songs.value = [];
  totalCount.value = expectedCount.value;
  searchQuery.value = '';
  loading.value = true;
  syncing.value = false;

  if (accounts.isLoggedIn && !playlistsStore.playlists.length) {
    await playlistsStore.fetchPlaylists(false);
  }
  const key = cacheKey.value;
  sortMode.value = await readPlaylistSortPref(key, isFavorite.value, settings.defaultPlaylistSort);
  const snap = await readPlaylistSnapshot(key);
  if (snap && snap.songs.length > 0) {
    songs.value = snap.songs;
    totalCount.value = Math.max(snap.totalCount, expectedCount.value);
    loading.value = false;
    recordPlaylistCoversFromSongs(key, snap.songs);
    if (isFavorite.value && listId.value) {
      void player.syncFavoritesFromPlaylist(listId.value, snap.songs, id.value);
    }
  }

  const cloudMeta = {
    totalVer: storePlaylist.value?.totalVer,
    trackCount: Math.max(storePlaylist.value?.trackCount || 0, expectedCount.value),
  };
  // Auto-refresh once if legacy cached snapshot tracks are missing durations OR albums (pre-albuminfo fix)
  const sampleSlice = songs.value.slice(0, 12);
  const missingDurations =
    sampleSlice.length > 0 && sampleSlice.every((s) => !s.duration || s.duration <= 0);
  const missingAlbums =
    sampleSlice.length > 0 && sampleSlice.some((s) => Boolean(s.hash)) && sampleSlice.every((s) => !s.album);
  if (shouldSyncPlaylistSnapshot(snap, cloudMeta) || missingDurations || missingAlbums) {
    await syncFromCloud(false);
  } else {
    loading.value = false;
    void enrichMissingAlbumsInBackground(songs.value, key, abortSignal);
  }
}

async function exportPlaylistJson() {
  if (!filteredSongs.value.length) return;
  const payload = JSON.stringify(
    {
      format: 'melune-playlist-v1',
      exportedAt: new Date().toISOString(),
      name: name.value,
      description: description.value,
      trackCount: filteredSongs.value.length,
      songs: filteredSongs.value.map((s) => ({
        title: s.title,
        artist: s.artist,
        album: s.album,
        hash: s.hash,
        duration: s.duration,
      })),
    },
    null,
    2,
  );
  if (isDesktopRuntime()) {
    const res = await tauriSystemBridge.saveTextFile(`${name.value || 'playlist'}.json`, payload).catch(() => null);
    if (res?.saved) ui.showToast('播放清單已匯出為 JSON 檔案');
  } else {
    const blob = new Blob([payload], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `${name.value || 'playlist'}.json`;
    a.click();
    ui.showToast('播放清單已匯出');
  }
}

watch(
  () => desktop.pageFilterFocusSeq,
  (seq) => {
    if (seq > 0) focusFilterInput();
  },
);

watch(id, () => void bootstrapPlaylist());

onMounted(() => { void ensureZhConvertLoaded(); void bootstrapPlaylist(); });
onUnmounted(() => {
  abortSignal.aborted = true;
});
</script>

<template>
  <div ref="scrollRef" class="h-full overflow-y-auto dt-scroll select-none relative detail-themed" :style="themeStyle" data-desktop-playlist-view>
    <!-- Ambient Top Cover Aura -->
    <div v-if="heroCover" class="absolute inset-x-0 top-0 h-[280px] overflow-hidden pointer-events-none z-0">
      <img :src="heroCover" alt="" referrerpolicy="no-referrer" class="w-full h-full object-cover scale-125 blur-3xl opacity-[0.14]" />
      <div
        class="absolute inset-0"
        style="background: linear-gradient(180deg, transparent 0%, var(--dt-canvas-solid) 95%);"
      />
    </div>

    <div class="dt-stage-container relative z-10">
      <DesktopPlaylistHero
        :playlist-key="cacheKey"
        :title="displayName"
        :subtitle="subtitleMeta"
        :description="description"
        :cover-url="heroCover"
        :fallback-covers="fallbackCovers"
        :badge-text="isFavorite ? t('library.favorites') : t('desktop.nav.playlists')"
        :track-count="filteredSongs.length"
        :syncing="syncing"
        :sort-label="sortLabel"
        :show-sort="true"
        :show-sync="true"
        :show-download-all="filteredSongs.length > 0"
        @play-all="filteredSongs.length && playSongAt(0)"
        @shuffle-all="shufflePlay"
        @cycle-sort="cycleSortMode"
        @manual-sync="syncFromCloud(true)"
        @download-all="desktopDownloads.enqueueSongs(filteredSongs)"
      />

      <!-- Native PC Inline Filter + Locate Current Toolbar -->
      <div class="px-8 pb-3 flex flex-wrap items-center justify-between gap-3">
        <div
          class="dt-liquid-pill h-9 w-[320px] max-w-full px-3 rounded-full flex items-center gap-2 focus-within:border-[var(--accent)] transition-colors"
        >
          <Icon :icon="iconSearch" class="w-3.5 h-3.5 text-[var(--text-tertiary)] shrink-0" />
          <input
            ref="filterInputRef"
            v-model="searchQuery"
            type="text"
            placeholder="搜尋歌名、歌手或專輯…"
            class="flex-1 min-w-0 bg-transparent border-0 outline-none text-[12.5px] text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)]"
          />
          <button
            v-if="searchQuery"
            type="button"
            class="w-4.5 h-4.5 rounded-full border-0 bg-[var(--bg-subtle)] text-[var(--text-secondary)] flex items-center justify-center cursor-pointer"
            @click="searchQuery = ''"
          >
            <Icon :icon="iconX" class="w-3 h-3" />
          </button>
          <kbd
            v-else
            class="px-1.5 py-0.5 rounded text-[9.5px] font-semibold text-[var(--text-tertiary)] bg-[var(--bg-subtle)] leading-none"
          >
            Ctrl F
          </kbd>
        </div>

        <div class="flex items-center gap-2 shrink-0 flex-wrap">
          <button
            v-if="songs.length > 1"
            type="button"
            class="dt-liquid-pill h-9 px-3.5 rounded-full text-[12px] font-semibold inline-flex items-center gap-1.5 cursor-pointer transition-colors"
            :class="
              duplicateReport.duplicateSongs.length > 0
                ? 'text-[var(--text-primary)] border-[var(--accent)]/45 hover:border-[var(--accent)]'
                : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
            "
            title="掃描播放清單中的重複曲目並一鍵去重"
            data-desktop-playlist-dedupe-btn
            @click="dedupeModalOpen = true"
          >
            <Icon :icon="iconChecks" class="w-4 h-4" :class="duplicateReport.duplicateSongs.length > 0 ? 'am-accent-text' : ''" />
            <span>{{ duplicateReport.duplicateSongs.length > 0 ? `查重 (${duplicateReport.duplicateSongs.length})` : '播放清單查重' }}</span>
          </button>

          <button
            v-if="filteredSongs.length > 0"
            type="button"
            class="dt-liquid-pill h-9 px-3.5 rounded-full text-[12px] font-semibold text-[var(--text-primary)] hover:border-[var(--accent)] inline-flex items-center gap-1.5 cursor-pointer transition-colors"
            title="匯出播放清單曲目 JSON"
            @click="exportPlaylistJson"
          >
            <Icon :icon="iconFileExport" class="w-4 h-4 text-[var(--text-secondary)]" />
            <span>匯出播放清單</span>
          </button>

          <button
            type="button"
            class="dt-liquid-pill h-9 px-3.5 rounded-full text-[12px] font-semibold text-[var(--text-primary)] hover:border-[var(--accent)] inline-flex items-center gap-1.5 cursor-pointer transition-colors"
            :title="`${t('desktop.table.locateCurrent')} (Ctrl+L)`"
            data-desktop-playlist-locate-btn
            @click="triggerLocateCurrent"
          >
            <Icon :icon="iconCurrentLocation" class="w-4 h-4 am-accent-text" />
            <span>{{ t('desktop.table.locateCurrent') }}</span>
          </button>
        </div>
      </div>

      <div v-if="loading && !songs.length" class="px-8 space-y-2 pb-28 dt-stage-pad">
        <div v-for="i in 10" :key="i" class="h-[52px] rounded-[12px] dt-skeleton-shimmer" />
      </div>

      <DesktopSongTable
        v-else
        ref="tableRef"
        :songs="filteredSongs"
        :playlist-context="playlistContext"
        :sort-persist-key="cacheKey"
        :scroll-container="scrollRef"
        :empty-text="searchQuery.trim() ? t('playlist.notFound', { query: searchQuery }) : t('desktop.table.empty')"
        @play="(_, idx) => playSongAt(idx)"
      />
    </div>

    <!-- Playlist Duplicate Finder & One-Click Remover Sheet -->
    <Transition name="dt-popover">
      <div
        v-if="dedupeModalOpen"
        class="fixed inset-0 z-[130] bg-black/40 backdrop-blur-sm flex items-center justify-center p-6"
        data-desktop-playlist-dedupe-modal
        @click.self="dedupeModalOpen = false"
      >
        <div class="dt-popover w-[480px] max-w-full max-h-[75vh] rounded-[22px] p-5 flex flex-col gap-3.5">
          <div class="flex items-center justify-between gap-2">
            <div>
              <h3 class="m-0 text-[16px] font-bold text-[var(--text-primary)]">播放清單重複曲目掃描</h3>
              <p class="m-0 mt-0.5 text-[12px] text-[var(--text-secondary)]">
                {{
                  duplicateReport.groups.length > 0
                    ? `發現 ${duplicateReport.groups.length} 組重複，共 ${duplicateReport.duplicateSongs.length} 首多餘副本（自動保留最高音質版本）`
                    : '太乾淨了！當前播放清單未發現重複曲目'
                }}
              </p>
            </div>
            <button
              type="button"
              class="w-7.5 h-7.5 rounded-full border-0 bg-[var(--bg-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] flex items-center justify-center cursor-pointer"
              @click="dedupeModalOpen = false"
            >
              <Icon :icon="iconX" class="w-4 h-4" />
            </button>
          </div>

          <div v-if="duplicateReport.groups.length > 0" class="flex-1 min-h-0 overflow-y-auto dt-scroll space-y-2 pr-1">
            <div
              v-for="group in duplicateReport.groups"
              :key="group.key"
              class="px-3.5 py-2.5 rounded-[14px] bg-[var(--bg-subtle)]/75 flex items-center justify-between gap-3"
            >
              <div class="min-w-0">
                <div class="text-[13px] font-semibold text-[var(--text-primary)] truncate">
                  {{ group.keep.title }}
                </div>
                <div class="text-[11.5px] text-[var(--text-secondary)] truncate mt-0.5">
                  {{ group.keep.artist }}<span v-if="group.keep.album"> · {{ group.keep.album }}</span>
                </div>
              </div>
              <span class="px-2 py-0.5 rounded-full text-[11px] font-bold pt-tone-warning shrink-0 tabular-nums">
                重複 ×{{ group.duplicates.length + 1 }}
              </span>
            </div>
          </div>

          <div class="flex items-center justify-end gap-2 pt-1">
            <button
              type="button"
              class="h-9 px-4 rounded-full border-0 bg-[var(--bg-subtle)] text-[var(--text-primary)] text-[12.5px] font-semibold cursor-pointer"
              @click="dedupeModalOpen = false"
            >
              關閉
            </button>
            <button
              v-if="duplicateReport.duplicateSongs.length > 0 && isOwner"
              type="button"
              class="h-9 px-4 rounded-full border-0 bg-[#e5484d] text-white text-[12.5px] font-semibold inline-flex items-center gap-1.5 cursor-pointer dt-spring-press disabled:opacity-50"
              :disabled="deduping"
              data-desktop-playlist-dedupe-confirm
              @click="handleRemoveAllDuplicates"
            >
              <Icon :icon="iconTrash" class="w-4 h-4" />
              <span>{{ deduping ? '正在清理…' : `一鍵移除 ${duplicateReport.duplicateSongs.length} 首重複` }}</span>
            </button>
          </div>
        </div>
      </div>
    </Transition>
  </div>
</template>
