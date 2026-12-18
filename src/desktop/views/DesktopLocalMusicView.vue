<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue';
import { Icon } from '@iconify/vue';
import iconFolderPlus from '@iconify/icons-tabler/folder-plus';
import iconFileMusic from '@iconify/icons-tabler/file-music';
import iconRefresh from '@iconify/icons-tabler/refresh';
import iconPlayerPlayFilled from '@iconify/icons-tabler/player-play-filled';
import iconArrowsShuffle from '@iconify/icons-tabler/arrows-shuffle';
import iconSearch from '@iconify/icons-tabler/search';
import iconX from '@iconify/icons-tabler/x';
import iconFolder from '@iconify/icons-tabler/folder';
import iconFolderOpen from '@iconify/icons-tabler/folder-open';
import iconUpload from '@iconify/icons-tabler/upload';
import iconSparkles from '@iconify/icons-tabler/sparkles';
import iconDisc from '@iconify/icons-tabler/disc';
import iconUser from '@iconify/icons-tabler/user';
import iconChevronLeft from '@iconify/icons-tabler/chevron-left';
import type { LocalAudioFolderInfo, LocalAudioTrackInfo } from '@/native/echoSystem';
import { echoSystem } from '@/native/echoSystem';
import { isDesktopRuntime } from '@/platform/runtime';
import { usePlayerStore } from '@/stores/player';
import { useUiStore } from '@/stores/ui';
import { useI18n } from '@/i18n';
import { useConnectStore } from '@/services/sync/meluneConnectService';
import DesktopSongTable from '../DesktopSongTable.vue';
import AlbumStackView from '@/components/AlbumStackView.vue';
import AlbumShelfView from '@/components/AlbumShelfView.vue';
import AlbumDisplayToggle from '@/components/AlbumDisplayToggle.vue';
import HrBadge from '@/components/HrBadge.vue';
import DolbyAtmosBadge from '@/components/DolbyAtmosBadge.vue';
import { albumIsDolbyAtmos, albumIsHr } from '@/utils/albumBadges';
import { useSettingsStore } from '@/stores/settings';
import DesktopSegmentedGlider from '../components/DesktopSegmentedGlider.vue';
import {
  hydrateLocalTrackCovers,
  normalizeAlbumBucket,
  normalizeArtistBucket,
  type CoverHydrationProgress,
} from '../desktopCoverHydrator';
import { formatFileSize, importDroppedAudioFiles, localTrackToSong } from '../localAudioHelper';

const FOLDERS_KV_KEY = 'desktop.localFolders.v1';

const player = usePlayerStore();
const connect = useConnectStore();
const ui = useUiStore();
const { t } = useI18n();
const settings = useSettingsStore();

type LocalViewMode = 'songs' | 'albums' | 'artists' | 'folders';

const scanning = ref(false);
const hasScanned = ref(false);
const matchingCovers = ref(false);
const coverProgress = ref<CoverHydrationProgress>({ done: 0, total: 0, matched: 0 });
const customFolders = ref<string[]>([]);
const tracks = ref<LocalAudioTrackInfo[]>([]);
const discoveredFolders = ref<LocalAudioFolderInfo[]>([]);
const viewMode = ref<LocalViewMode>('songs');
const drillGroup = ref<{ kind: 'album' | 'artist' | 'folder'; name: string } | null>(null);
const activeFormat = ref<string>('all');
const keyword = ref('');
const zoneDragOver = ref(false);

let hydrationAbort = { aborted: false };

const viewModeOptions = computed(() => [
  { id: 'songs', label: t('desktop.local.viewSongs') },
  { id: 'albums', label: t('desktop.local.viewAlbums') },
  { id: 'artists', label: t('desktop.local.viewArtists') },
  { id: 'folders', label: t('desktop.local.viewFolders') },
]);

const availableFormats = computed<string[]>(() => {
  const set = new Set<string>();
  for (const tr of tracks.value) {
    if (tr.format) set.add(tr.format.toUpperCase());
  }
  return Array.from(set).sort();
});

const missingCoverCount = computed(() =>
  tracks.value.filter((tr) => !(tr.coverDataUrl || tr.coverUrl)).length,
);

const filteredTracks = computed<LocalAudioTrackInfo[]>(() => {
  const q = keyword.value.trim().toLowerCase();
  const group = drillGroup.value;
  return tracks.value.filter((tr) => {
    if (group) {
      if (group.kind === 'folder' && tr.folder !== group.name) return false;
      if (group.kind === 'album') {
        const albumName = normalizeAlbumBucket(tr.album) || t('desktop.local.unknownAlbum');
        if (albumName !== group.name) return false;
      }
      if (group.kind === 'artist') {
        const artistName = normalizeArtistBucket(tr.artist) || t('desktop.local.unknownArtist');
        if (artistName !== group.name) return false;
      }
    }
    if (activeFormat.value !== 'all' && tr.format.toUpperCase() !== activeFormat.value) return false;
    if (!q) return true;
    return (
      tr.title.toLowerCase().includes(q) ||
      tr.artist.toLowerCase().includes(q) ||
      tr.album.toLowerCase().includes(q) ||
      tr.fileName.toLowerCase().includes(q)
    );
  });
});

const tableSongs = computed(() => filteredTracks.value.map(localTrackToSong));

const totalSizeText = computed(() => {
  let sum = 0;
  for (const tr of filteredTracks.value) sum += Number(tr.sizeBytes || 0);
  return formatFileSize(sum);
});

interface LocalGroupCard {
  name: string;
  subtitle: string;
  count: number;
  coverUrl: string;
  path?: string;
  tracks: LocalAudioTrackInfo[];
}

const albumGroups = computed<LocalGroupCard[]>(() => {
  const map = new Map<string, LocalGroupCard>();
  const q = keyword.value.trim().toLowerCase();
  for (const tr of tracks.value) {
    const albumName = normalizeAlbumBucket(tr.album) || t('desktop.local.unknownAlbum');
    if (q && !albumName.toLowerCase().includes(q) && !tr.artist.toLowerCase().includes(q)) continue;
    let bucket = map.get(albumName);
    if (!bucket) {
      bucket = {
        name: albumName,
        subtitle: normalizeArtistBucket(tr.artist) || t('desktop.local.unknownArtist'),
        count: 0,
        coverUrl: '',
        tracks: [],
      };
      map.set(albumName, bucket);
    }
    bucket.count += 1;
    bucket.tracks.push(tr);
    if (!bucket.coverUrl) {
      bucket.coverUrl = tr.coverDataUrl || tr.coverUrl || '';
    }
  }
  return Array.from(map.values()).sort((a, b) => b.count - a.count);
});

const artistGroups = computed<LocalGroupCard[]>(() => {
  const map = new Map<string, LocalGroupCard>();
  const q = keyword.value.trim().toLowerCase();
  for (const tr of tracks.value) {
    const artistName = normalizeArtistBucket(tr.artist) || t('desktop.local.unknownArtist');
    if (q && !artistName.toLowerCase().includes(q)) continue;
    let bucket = map.get(artistName);
    if (!bucket) {
      bucket = {
        name: artistName,
        subtitle: '',
        count: 0,
        coverUrl: '',
        tracks: [],
      };
      map.set(artistName, bucket);
    }
    bucket.count += 1;
    bucket.tracks.push(tr);
    if (!bucket.coverUrl) {
      bucket.coverUrl = tr.coverDataUrl || tr.coverUrl || '';
    }
  }
  return Array.from(map.values()).sort((a, b) => b.count - a.count);
});

const folderGroups = computed<LocalGroupCard[]>(() => {
  const map = new Map<string, LocalGroupCard>();
  const q = keyword.value.trim().toLowerCase();
  for (const tr of tracks.value) {
    const folderName = tr.folder || 'Local';
    if (q && !folderName.toLowerCase().includes(q)) continue;
    let bucket = map.get(folderName);
    if (!bucket) {
      const folderMeta = discoveredFolders.value.find((f) => f.name === folderName);
      bucket = {
        name: folderName,
        subtitle: folderMeta?.path || tr.relativePath || '',
        count: 0,
        coverUrl: '',
        path: folderMeta?.path || '',
        tracks: [],
      };
      map.set(folderName, bucket);
    }
    bucket.count += 1;
    bucket.tracks.push(tr);
    if (!bucket.coverUrl) {
      bucket.coverUrl = tr.coverDataUrl || tr.coverUrl || '';
    }
  }
  return Array.from(map.values()).sort((a, b) => b.count - a.count);
});

function patchTrackCover(trackId: string, coverUrl: string) {
  const idx = tracks.value.findIndex((t) => t.id === trackId);
  if (idx >= 0) {
    tracks.value[idx] = {
      ...tracks.value[idx],
      coverUrl,
    };
  }
}

async function runCoverHydration(allowOnline: boolean) {
  if (!tracks.value.length) return;
  hydrationAbort.aborted = true;
  const sig = { aborted: false };
  hydrationAbort = sig;
  if (allowOnline) {
    matchingCovers.value = true;
  }
  try {
    const res = await hydrateLocalTrackCovers(tracks.value, patchTrackCover, {
      allowOnline,
      maxOnlineLookups: allowOnline ? 80 : 0,
      signal: sig,
      onProgress: (p) => {
        coverProgress.value = p;
      },
    });
    if (allowOnline && !sig.aborted) {
      ui.showToast(
        res.matched > 0
          ? t('desktop.local.coverMatchedToast', { count: res.matched })
          : t('desktop.local.coverAllReady'),
      );
    }
  } finally {
    if (hydrationAbort === sig) {
      matchingCovers.value = false;
    }
  }
}

async function persistFolders() {
  await echoSystem.kvSetJson(FOLDERS_KV_KEY, customFolders.value).catch(() => {});
}

async function scanLibrary() {
  scanning.value = true;
  try {
    const res = await echoSystem.scanLocalAudio({
      minDurationSec: 5,
      limit: 4000,
      excludeRecordings: true,
      safTreeUris: customFolders.value.length ? customFolders.value : undefined,
    });
    tracks.value = res.tracks || [];
    discoveredFolders.value = res.folders || [];
    hasScanned.value = true;
    // Sync scanned local library immediately to PC Lossless NAS gateway for Mobile streaming
    void connect.syncPcLocalLibraryToNas(tracks.value);
    // Hydrate offline/cached covers; online cover matching only when local offline mode is off (explicit button always allowed)
    void runCoverHydration(!settings.localOfflineModeEnabled);
  } finally {
    scanning.value = false;
  }
}

async function addFolder() {
  if (!isDesktopRuntime()) {
    ui.showToast(t('desktop.local.desktopOnlyHint'));
    return;
  }
  const picked = await echoSystem.pickLocalAudioFolder();
  if (picked.cancelled || !picked.path) return;
  if (!customFolders.value.includes(picked.path)) {
    customFolders.value = [...customFolders.value, picked.path];
    await persistFolders();
  }
  await scanLibrary();
  ui.showToast(t('desktop.local.folderAdded', { name: picked.label || picked.path }));
}

async function removeCustomFolder(folderPath: string) {
  customFolders.value = customFolders.value.filter((p) => p !== folderPath);
  await persistFolders();
  await scanLibrary();
}

async function importAudioFiles() {
  if (!isDesktopRuntime()) {
    ui.showToast(t('desktop.local.desktopOnlyHint'));
    return;
  }
  const picked = await echoSystem.pickLocalAudioFiles();
  if (picked.cancelled || !picked.paths.length) return;
  scanning.value = true;
  try {
    const probed = await echoSystem.probeLocalAudioPaths(picked.paths);
    if (!probed.length) {
      ui.showToast(t('desktop.local.noValidAudio'));
      return;
    }
    const existingIds = new Set(tracks.value.map((x) => x.id));
    tracks.value = [...probed.filter((x) => !existingIds.has(x.id)), ...tracks.value];
    hasScanned.value = true;
    const songs = probed.map(localTrackToSong);
    void player.playQueue(songs, 0);
    ui.showToast(t('desktop.local.importedAndPlayed', { count: songs.length }));
    void runCoverHydration(!settings.localOfflineModeEnabled);
  } finally {
    scanning.value = false;
  }
}

async function onDropZoneDrop(e: DragEvent) {
  zoneDragOver.value = false;
  const files = Array.from(e.dataTransfer?.files || []);
  if (!files.length) return;
  const { songs, tracks: droppedTracks } = await importDroppedAudioFiles(files);
  if (!songs.length) {
    ui.showToast(t('desktop.local.noValidAudio'));
    return;
  }
  const existingIds = new Set(tracks.value.map((x) => x.id));
  tracks.value = [...droppedTracks.filter((x) => !existingIds.has(x.id)), ...tracks.value];
  hasScanned.value = true;
  void player.playQueue(songs, 0);
  ui.showToast(t('desktop.local.importedAndPlayed', { count: songs.length }));
  void runCoverHydration(!settings.localOfflineModeEnabled);
}

function playAll(shuffle = false) {
  if (!tableSongs.value.length) return;
  const startIdx = shuffle ? Math.floor(Math.random() * tableSongs.value.length) : 0;
  void player.playQueue(tableSongs.value, startIdx, shuffle ? 'shuffle' : 'sequence');
}

function playGroupTracks(group: LocalGroupCard) {
  const songs = group.tracks.map(localTrackToSong);
  if (songs.length) {
    void player.playQueue(songs, 0);
  }
}

function openGroup(kind: 'album' | 'artist' | 'folder', name: string) {
  drillGroup.value = { kind, name };
}

function onSwitchViewMode(mode: string) {
  viewMode.value = mode as LocalViewMode;
  drillGroup.value = null;
}

onMounted(async () => {
  const saved = await echoSystem.kvGetJson<string[]>(FOLDERS_KV_KEY, []).catch(() => []);
  if (Array.isArray(saved)) {
    customFolders.value = saved.filter((s) => typeof s === 'string' && s.trim().length > 0);
  }
  if (isDesktopRuntime()) {
    await scanLibrary();
  }
});

onUnmounted(() => {
  hydrationAbort.aborted = true;
});
</script>

<template>
  <div
    class="h-full overflow-y-auto dt-scroll px-8 pt-6 pb-28 select-none dt-stage-pad relative"
    data-desktop-local-music-view
  >
    <div class="dt-ambient-top-glow" aria-hidden="true" />
    <div class="dt-stage-container max-w-[1320px] mx-auto space-y-5 relative z-10">
      <!-- Frameless Editorial Header -->
      <header class="dt-page-header">
        <div class="min-w-0">
          <h1 class="dt-apple-title">{{ t('desktop.local.title') }}</h1>
          <p class="text-[13px] text-[var(--text-secondary)] mt-1.5 mb-0 break-keep">
            {{
              t('desktop.local.subtitle', {
                count: filteredTracks.length,
                size: totalSizeText,
              })
            }}
          </p>
        </div>

        <div class="flex items-center flex-wrap gap-1.5 shrink-0">
          <button
            type="button"
            :disabled="!tableSongs.length"
            class="dt-spring-press h-8.5 px-4 rounded-lg border-0 bg-[var(--accent)] text-[var(--accent-fg)] text-[12.5px] font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-40"
            @click="playAll(false)"
          >
            <Icon :icon="iconPlayerPlayFilled" class="w-3.5 h-3.5" />
            <span>{{ t('desktop.hero.playAll') }}</span>
          </button>

          <button type="button" :disabled="!tableSongs.length" class="dt-ghost-btn" @click="playAll(true)">
            <Icon :icon="iconArrowsShuffle" class="w-4 h-4" />
            <span>{{ t('desktop.hero.shuffle') }}</span>
          </button>

          <button
            v-if="tracks.length && (missingCoverCount > 0 || matchingCovers)"
            type="button"
            :disabled="matchingCovers"
            class="dt-ghost-btn"
            data-local-match-covers-btn
            @click="runCoverHydration(true)"
          >
            <Icon :icon="iconSparkles" class="w-4 h-4 am-accent-text" :class="matchingCovers ? 'animate-pulse' : ''" />
            <span>
              {{
                matchingCovers && coverProgress.total > 0
                  ? t('desktop.local.matchingCoversProgress', { done: coverProgress.done, total: coverProgress.total })
                  : t('desktop.local.matchCovers')
              }}
            </span>
          </button>

          <button type="button" class="dt-ghost-btn" data-local-add-folder-btn @click="addFolder">
            <Icon :icon="iconFolderPlus" class="w-4 h-4" />
            <span>{{ t('desktop.local.addFolder') }}</span>
          </button>

          <button type="button" class="dt-ghost-btn" data-local-import-files-btn @click="importAudioFiles">
            <Icon :icon="iconFileMusic" class="w-4 h-4" />
            <span>{{ t('desktop.local.importFiles') }}</span>
          </button>

          <button
            type="button"
            :disabled="scanning"
            class="dt-ghost-btn"
            data-local-rescan-btn
            @click="scanLibrary"
          >
            <Icon :icon="iconRefresh" class="w-4 h-4" :class="scanning ? 'animate-spin' : ''" />
            <span>{{ t('desktop.local.rescan') }}</span>
          </button>
        </div>
      </header>

      <!-- 4-View Switcher (Songs | Albums | Artists | Folders) + Format Chips + Search -->
      <section class="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div class="flex items-center flex-wrap gap-2">
          <DesktopSegmentedGlider
            :model-value="viewMode"
            :options="viewModeOptions"
            data-local-view-switcher
            @update:model-value="onSwitchViewMode"
          />

          <template v-if="viewMode === 'songs' || drillGroup">
            <button
              v-for="fmt in availableFormats"
              :key="fmt"
              type="button"
              class="h-7 px-2.5 rounded-lg border-0 text-[11.5px] font-semibold tracking-wide cursor-pointer transition-colors"
              :class="
                activeFormat === fmt
                  ? 'bg-[var(--dt-selected-row)] am-accent-text'
                  : 'bg-transparent text-[var(--text-secondary)] hover:bg-[var(--dt-hover-row)] hover:text-[var(--text-primary)]'
              "
              @click="activeFormat = activeFormat === fmt ? 'all' : fmt"
            >
              {{ fmt }}
            </button>
          </template>
        </div>

        <div
          class="h-8.5 w-full lg:w-[236px] px-3 rounded-lg bg-[var(--dt-glass-pill-bg)] border border-[var(--dt-panel-border)] focus-within:border-[var(--accent)] flex items-center gap-2 shrink-0 transition-colors"
        >
          <Icon :icon="iconSearch" class="w-3.5 h-3.5 text-[var(--text-tertiary)] shrink-0" />
          <input
            v-model="keyword"
            type="text"
            :placeholder="t('desktop.local.searchPlaceholder')"
            class="flex-1 min-w-0 bg-transparent border-0 outline-none text-[12.5px] text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)]"
          />
          <button
            v-if="keyword"
            type="button"
            class="w-4 h-4 rounded-full border-0 bg-transparent text-[var(--text-tertiary)] flex items-center justify-center cursor-pointer"
            @click="keyword = ''"
          >
            <Icon :icon="iconX" class="w-3 h-3" />
          </button>
        </div>
      </section>

      <!-- Active Drill-Down Breadcrumb -->
      <div
        v-if="drillGroup"
        class="flex items-center justify-between gap-3 px-3.5 py-2.5 rounded-[12px] bg-[var(--dt-glass-card-bg)] border border-[var(--dt-panel-border)]"
      >
        <button
          type="button"
          class="border-0 bg-transparent p-0 text-[12.5px] font-semibold am-accent-text inline-flex items-center gap-1 cursor-pointer"
          @click="drillGroup = null"
        >
          <Icon :icon="iconChevronLeft" class="w-4 h-4" />
          <span>{{ t('common.back') }}</span>
        </button>
        <div class="text-[13px] font-semibold text-[var(--text-primary)] truncate">
          {{ drillGroup.name }} · {{ filteredTracks.length }}
        </div>
      </div>

      <!-- Monitored Folder Chips -->
      <div v-if="customFolders.length" class="flex items-center flex-wrap gap-1.5">
        <span class="text-[11px] font-medium text-[var(--text-tertiary)] mr-1">
          {{ t('desktop.local.scanDirs') }}:
        </span>
        <span
          v-for="dir in customFolders"
          :key="dir"
          class="h-6.5 pl-2.5 pr-1.5 rounded-lg bg-[var(--dt-glass-pill-bg)] border border-[var(--dt-hairline)] text-[11px] text-[var(--text-secondary)] inline-flex items-center gap-1.5 max-w-[300px]"
        >
          <span class="truncate">{{ dir }}</span>
          <button
            type="button"
            class="w-4 h-4 rounded-full border-0 bg-transparent hover:bg-[var(--dt-hover-row)] text-[var(--text-tertiary)] flex items-center justify-center cursor-pointer"
            @click="removeCustomFolder(dir)"
          >
            <Icon :icon="iconX" class="w-3 h-3" />
          </button>
        </span>
      </div>

      <!-- Scanning Skeleton -->
      <section v-if="scanning && !tracks.length" class="space-y-2">
        <div v-for="i in 7" :key="i" class="h-[52px] rounded-xl dt-skeleton-shimmer" />
      </section>

      <!-- Calm Drag-and-Drop Empty State -->
      <section
        v-else-if="!tracks.length"
        class="py-18 px-6 rounded-[14px] border border-dashed border-[var(--dt-panel-border)] bg-[var(--dt-glass-card-bg)] transition-colors flex flex-col items-center justify-center gap-3 text-center"
        :class="zoneDragOver ? '!bg-[var(--dt-selected-row)] !border-[var(--accent)]' : ''"
        data-local-drop-card
        @dragover.prevent="zoneDragOver = true"
        @dragleave="zoneDragOver = false"
        @drop.prevent="onDropZoneDrop"
      >
        <div class="w-13 h-13 rounded-2xl bg-[var(--dt-glass-pill-bg)] flex items-center justify-center am-accent-text">
          <Icon :icon="iconUpload" class="w-6.5 h-6.5" />
        </div>
        <div class="text-[16px] font-semibold text-[var(--text-primary)]">
          {{ hasScanned ? t('desktop.local.emptyTitle') : t('desktop.local.welcomeTitle') }}
        </div>
        <p class="text-[13px] text-[var(--text-secondary)] m-0 max-w-[440px] leading-relaxed">
          {{ t('desktop.local.emptyDesc') }}
        </p>
        <div class="pt-2 flex items-center gap-2">
          <button
            type="button"
            class="dt-spring-press h-9 px-4.5 rounded-lg border-0 bg-[var(--accent)] text-[var(--accent-fg)] text-[13px] font-semibold inline-flex items-center gap-1.5 cursor-pointer"
            @click="addFolder"
          >
            <Icon :icon="iconFolderPlus" class="w-4 h-4" />
            <span>{{ t('desktop.local.addFolder') }}</span>
          </button>
          <button type="button" class="dt-ghost-btn" @click="importAudioFiles">
            <Icon :icon="iconFileMusic" class="w-4 h-4" />
            <span>{{ t('desktop.local.importFiles') }}</span>
          </button>
        </div>
      </section>

      <!-- View 2: Albums Cover Grid -->
      <section v-else-if="viewMode === 'albums' && !drillGroup" data-local-albums-grid>
        <div class="flex justify-end pb-3"><AlbumDisplayToggle /></div>
        <AlbumStackView
          v-if="settings.albumDisplayMode === 'stack'"
          :items="albumGroups.map((a) => ({ id: a.name, name: a.name, artist: a.subtitle, coverUrl: a.coverUrl, isHr: albumIsHr(a.tracks), isDolbyAtmos: albumIsDolbyAtmos(a.tracks), motionCover: settings.motionCoverEnabled ? a.tracks.find((tr) => tr.motionCover)?.motionCover : undefined }))"
          @select="(item) => openGroup('album', item.id)"
        />
        <AlbumShelfView
          v-else-if="settings.albumDisplayMode === 'shelf'"
          :items="albumGroups.map((a) => ({ id: a.name, name: a.name, subtitle: a.subtitle, coverUrl: a.coverUrl, isHr: albumIsHr(a.tracks), isDolbyAtmos: albumIsDolbyAtmos(a.tracks), motionCover: settings.motionCoverEnabled ? a.tracks.find((tr) => tr.motionCover)?.motionCover : undefined }))"
          @select="(item) => openGroup('album', item.id)"
        />
        <div v-else class="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-5 gap-4">
        <div
          v-for="alb in albumGroups"
          :key="alb.name"
          class="dt-card-lift group p-3 rounded-[12px] bg-[var(--dt-glass-card-bg)] border border-[var(--dt-panel-border)] cursor-pointer"
          @click="openGroup('album', alb.name)"
        >
          <div class="relative aspect-square rounded-[10px] overflow-hidden bg-[var(--bg-subtle)] border border-[var(--dt-hairline)] mb-2.5">
            <img v-if="alb.coverUrl" :src="alb.coverUrl" alt="" loading="lazy" class="w-full h-full object-cover" />
            <div v-else class="w-full h-full flex items-center justify-center text-[var(--text-tertiary)]">
              <Icon :icon="iconDisc" class="w-10 h-10 opacity-45" />
            </div>
            <button
              type="button"
              class="dt-spring-press absolute right-2.5 bottom-2.5 w-9 h-9 rounded-full border-0 bg-[var(--accent)] text-[var(--accent-fg)] shadow-md flex items-center justify-center opacity-0 translate-y-1 group-hover:opacity-100 group-hover:translate-y-0 transition-all cursor-pointer"
              @click.stop="playGroupTracks(alb)"
            >
              <Icon :icon="iconPlayerPlayFilled" class="w-4 h-4 translate-x-[0.5px]" />
            </button>
          </div>
          <div class="title-badge-row" data-title-badge-row="desktop-album">
            <span class="title-badge-row__title text-[13px] font-semibold text-[var(--text-primary)] truncate">{{ alb.name }}</span>
            <DolbyAtmosBadge v-if="albumIsDolbyAtmos(alb.tracks)" data-album-grid-atmos-badge />
            <HrBadge v-if="albumIsHr(alb.tracks)" data-album-grid-hr-badge />
          </div>
          <div class="text-[11.5px] text-[var(--text-secondary)] truncate mt-0.5">
            {{ alb.subtitle }} · {{ t('common.totalSongs', { count: alb.count }) }}
          </div>
        </div>
        </div>
      </section>

      <!-- View 3: Artists Avatar Grid -->
      <section
        v-else-if="viewMode === 'artists' && !drillGroup"
        class="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-5 gap-4"
        data-local-artists-grid
      >
        <div
          v-for="art in artistGroups"
          :key="art.name"
          class="dt-card-lift group p-4 rounded-[12px] bg-[var(--dt-glass-card-bg)] border border-[var(--dt-panel-border)] text-center cursor-pointer"
          @click="openGroup('artist', art.name)"
        >
          <div class="relative w-24 h-24 mx-auto rounded-full overflow-hidden bg-[var(--bg-subtle)] border border-[var(--dt-hairline)] mb-3">
            <img v-if="art.coverUrl" :src="art.coverUrl" alt="" loading="lazy" class="w-full h-full object-cover" />
            <div v-else class="w-full h-full flex items-center justify-center text-[var(--text-tertiary)]">
              <Icon :icon="iconUser" class="w-9 h-9 opacity-45" />
            </div>
          </div>
          <div class="text-[13.5px] font-semibold text-[var(--text-primary)] truncate">{{ art.name }}</div>
          <div class="text-[11.5px] text-[var(--text-secondary)] mt-0.5 tabular-nums">
            {{ t('common.totalSongs', { count: art.count }) }}
          </div>
        </div>
      </section>

      <!-- View 4: Folders List -->
      <section
        v-else-if="viewMode === 'folders' && !drillGroup"
        class="grid grid-cols-1 md:grid-cols-2 gap-3"
        data-local-folders-grid
      >
        <div
          v-for="fld in folderGroups"
          :key="fld.name"
          class="dt-card-lift group p-3.5 rounded-[12px] bg-[var(--dt-glass-card-bg)] border border-[var(--dt-panel-border)] flex items-center gap-3.5 cursor-pointer"
          @click="openGroup('folder', fld.name)"
        >
          <div class="w-12 h-12 rounded-[10px] overflow-hidden bg-[var(--dt-glass-pill-bg)] border border-[var(--dt-hairline)] flex items-center justify-center shrink-0">
            <img v-if="fld.coverUrl" :src="fld.coverUrl" alt="" class="w-full h-full object-cover" />
            <Icon v-else :icon="iconFolder" class="w-5.5 h-5.5 am-accent-text" />
          </div>
          <div class="flex-1 min-w-0">
            <div class="text-[13.5px] font-semibold text-[var(--text-primary)] truncate">{{ fld.name }}</div>
            <div class="text-[11.5px] text-[var(--text-secondary)] truncate mt-0.5">
              {{ t('common.totalSongs', { count: fld.count }) }}
              <span v-if="fld.subtitle" class="opacity-70"> · {{ fld.subtitle }}</span>
            </div>
          </div>
          <button
            v-if="fld.path"
            type="button"
            class="w-8 h-8 rounded-lg border-0 bg-transparent hover:bg-[var(--dt-hover-row)] text-[var(--text-secondary)] flex items-center justify-center cursor-pointer"
            :title="t('desktop.downloads.openDir')"
            @click.stop="echoSystem.revealFileInFolder(fld.path)"
          >
            <Icon :icon="iconFolderOpen" class="w-4 h-4" />
          </button>
          <button
            type="button"
            class="w-8 h-8 rounded-full border-0 bg-[var(--accent)] text-[var(--accent-fg)] flex items-center justify-center cursor-pointer shrink-0"
            @click.stop="playGroupTracks(fld)"
          >
            <Icon :icon="iconPlayerPlayFilled" class="w-3.5 h-3.5 translate-x-[0.5px]" />
          </button>
        </div>
      </section>

      <!-- View 1: All Songs / Drilled Group Table -->
      <section v-else class="-mx-3">
        <DesktopSongTable
          :songs="tableSongs"
          :empty-text="t('desktop.local.noMatch')"
          @play="(_, idx) => player.playQueue(tableSongs, idx)"
        />
      </section>
    </div>
  </div>
</template>
