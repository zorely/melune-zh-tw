<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { Icon } from '@iconify/vue';
import iconHome from '@iconify/icons-tabler/home';
import iconSparkles from '@iconify/icons-tabler/sparkles';
import iconRadio from '@iconify/icons-tabler/radio';
import iconTrophy from '@iconify/icons-tabler/trophy';
import iconDisc from '@iconify/icons-tabler/disc';
import iconBooks from '@iconify/icons-tabler/books';
import iconClock from '@iconify/icons-tabler/clock';
import iconChartBar from '@iconify/icons-tabler/chart-bar';
import iconCloud from '@iconify/icons-tabler/cloud';
import iconFileMusic from '@iconify/icons-tabler/file-music';
import iconLink from '@iconify/icons-tabler/link';
import iconPuzzle from '@iconify/icons-tabler/puzzle';
import iconSettings from '@iconify/icons-tabler/settings';
import iconHeartFilled from '@iconify/icons-tabler/heart-filled';
import iconPlaylist from '@iconify/icons-tabler/playlist';
import iconPlus from '@iconify/icons-tabler/plus';
import iconRefresh from '@iconify/icons-tabler/refresh';
import iconArrowsSort from '@iconify/icons-tabler/arrows-sort';
import iconPlayerPlayFilled from '@iconify/icons-tabler/player-play-filled';
import iconArrowsShuffle from '@iconify/icons-tabler/arrows-shuffle';
import iconTrash from '@iconify/icons-tabler/trash';
import type { PlaylistSummary } from '@/types/music';
import { kugouApi } from '@/services/kugou/kugouEngine';
import { getPlaylistCacheKey } from '@/services/playback/playlistCoverResolver';
import {
  readPlaylistSnapshot,
  readPlaylistSortPref,
  resolveFavoriteQuickPlaySongs,
  sortPlaylistSongs,
} from '@/services/playback/playlistSnapshotCache';
import { usePlaylistsStore } from '@/stores/playlists';
import { usePlayerStore } from '@/stores/player';
import { useAccountsStore } from '@/stores/accounts';
import { usePluginsStore } from '@/stores/plugins';
import { useSettingsStore } from '@/stores/settings';
import { useUiStore } from '@/stores/ui';
import { useI18n } from '@/i18n';
import { resolvePluginVisual } from '@/services/plugins/pluginUiMeta';
import PlaylistCover from '@/components/PlaylistCover.vue';
import DesktopCreatePlaylistPopover, { type AnchorBox } from './components/DesktopCreatePlaylistPopover.vue';
import { getDesktopVisibleInstalledPlugins } from './desktopPlugins';
import { useDesktopStore } from './desktopState';
import { useDesktopDownloadStore } from './desktopDownloadStore';
import { useConnectStore } from '@/services/sync/meluneConnectService';
import {
  canDropSongsIntoPlaylist,
  filterDropSongsForCloudPlaylist,
  MELUNE_DRAG_MIME,
} from './useDesktopDragToPlaylist';

const route = useRoute();
const router = useRouter();
const playlistsStore = usePlaylistsStore();
const player = usePlayerStore();
const accounts = useAccountsStore();
const plugins = usePluginsStore();
const settings = useSettingsStore();
const ui = useUiStore();
const desktop = useDesktopStore();
const downloads = useDesktopDownloadStore();
const connect = useConnectStore();
const { t } = useI18n();

type SidebarPlaylistTab = 'created' | 'collected';
type SidebarSortMode = 'default' | 'count' | 'name';

const activePlaylistTab = ref<SidebarPlaylistTab>('created');
const sortMode = ref<SidebarSortMode>('default');
const refreshingPlaylists = ref(false);
const creatingPlaylist = ref(false);
const sidebarScrollRef = ref<HTMLElement | null>(null);
let sidebarWheelRaf = 0;
let sidebarTargetScrollTop = 0;

function onSidebarWheel(e: WheelEvent) {
  const el = sidebarScrollRef.value;
  if (!el) return;
  const maxScroll = Math.max(0, el.scrollHeight - el.clientHeight);
  if (maxScroll <= 0) return;

  let deltaY = e.deltaY;
  if (e.deltaMode === 1) deltaY *= 32;
  else if (e.deltaMode === 2) deltaY *= el.clientHeight * 0.85;
  if (!Number.isFinite(deltaY) || deltaY === 0) return;

  e.preventDefault();
  if (!sidebarWheelRaf) {
    sidebarTargetScrollTop = el.scrollTop;
  }
  sidebarTargetScrollTop = Math.max(0, Math.min(maxScroll, sidebarTargetScrollTop + deltaY));

  // Fine high-frequency trackpad gestures apply directly; stepped mouse wheels glide smoothly
  if (Math.abs(deltaY) < 28) {
    el.scrollTop = sidebarTargetScrollTop;
    return;
  }
  if (sidebarWheelRaf) return;
  const step = () => {
    const host = sidebarScrollRef.value;
    if (!host) {
      sidebarWheelRaf = 0;
      return;
    }
    const diff = sidebarTargetScrollTop - host.scrollTop;
    if (Math.abs(diff) <= 0.75) {
      host.scrollTop = sidebarTargetScrollTop;
      sidebarWheelRaf = 0;
      return;
    }
    host.scrollTop += diff * 0.32;
    sidebarWheelRaf = requestAnimationFrame(step);
  };
  sidebarWheelRaf = requestAnimationFrame(step);
}

// Right-click context menu for sidebar playlists
const playlistMenu = ref<{
  open: boolean;
  x: number;
  y: number;
  playlist: PlaylistSummary | null;
}>({ open: false, x: 0, y: 0, playlist: null });

const discoverNav = computed(() =>
  [
    { id: 'home', path: '/home', label: t('desktop.nav.home'), icon: iconHome },
    { id: 'daily', path: '/daily', label: t('desktop.nav.daily'), icon: iconSparkles },
    { id: 'fm', path: '/fm', label: t('desktop.nav.fm'), icon: iconRadio },
    { id: 'rankings', path: '/rankings', label: t('desktop.nav.rankings'), icon: iconTrophy },
    { id: 'new-songs', path: '/new-songs', label: t('desktop.nav.newSongs'), icon: iconDisc },
  ].filter((item) => settings.isDesktopSidebarItemVisible(item.id)),
);

const libraryNav = computed(() =>
  [
    { id: 'library', path: '/library', label: t('desktop.nav.library'), icon: iconBooks },
    { id: 'local', path: '/desktop/local', label: t('desktop.nav.local'), icon: iconFileMusic },
    { id: 'cloud', path: '/desktop/cloud', label: t('desktop.nav.cloud'), icon: iconCloud },
    { id: 'recent', path: '/recent', label: t('desktop.nav.recent'), icon: iconClock },
    { id: 'replay', path: '/desktop/replay', label: t('desktop.nav.replay'), icon: iconChartBar },
  ].filter((item) => settings.isDesktopSidebarItemVisible(item.id)),
);

const pinnedExtensionNav = computed(() => {
  if (plugins.safeMode) return [];
  return getDesktopVisibleInstalledPlugins(plugins.installed)
    .filter((item) => item.enabled && settings.isDesktopPluginPinnedToSidebar(item.manifest))
    .map((item) => {
      const id = item.manifest.id;
      const workbenchRoute = plugins.getPluginWorkbenchRoute(id);
      const isDownloader = plugins.hasPluginCapability(id, 'media.download');
      const isConnect = plugins.hasPluginCapability(id, 'device.connect');
      return {
        id,
        label: item.manifest.name,
        icon: resolvePluginVisual(item.manifest).icon,
        routePath: workbenchRoute || `/desktop/plugins`,
        isDirectWorkbench: Boolean(workbenchRoute),
        badge: isDownloader ? downloads.activeCount : 0,
        liveDot: isConnect && connect.hasLivePeers,
      };
    });
});

function openPinnedExtension(item: { id: string; routePath: string; isDirectWorkbench: boolean }) {
  if (item.isDirectWorkbench) {
    void router.push(item.routePath);
    return;
  }
  void router.push({ path: '/desktop/plugins', query: { select: item.id } });
}

function isPinnedExtensionActive(item: { id: string; routePath: string; isDirectWorkbench: boolean }): boolean {
  if (item.isDirectWorkbench) {
    return route.path === item.routePath;
  }
  return route.path === '/desktop/plugins' && String(route.query.select || '') === item.id;
}

const footerNav = computed(() => [
  { id: 'plugins', path: '/desktop/plugins', label: t('desktop.nav.plugins'), icon: iconPuzzle },
  { id: 'settings', path: '/desktop/settings', label: t('desktop.nav.settings'), icon: iconSettings },
]);

function sortList(items: PlaylistSummary[]): PlaylistSummary[] {
  if (sortMode.value === 'default') return items;
  const copy = [...items];
  if (sortMode.value === 'count') {
    copy.sort((a, b) => (b.trackCount || 0) - (a.trackCount || 0));
  } else {
    copy.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }));
  }
  return copy;
}

// EchoMusic-style pinned top playlists in "自建播放清單" (預設收藏 + 我喜歡) separated by hairline divider
const pinnedCreatedPlaylists = computed<PlaylistSummary[]>(() => {
  const out: PlaylistSummary[] = [];
  for (const pl of playlistsStore.createdPlaylists) {
    if (pl.isFavorite || pl.name === '預設收藏') {
      out.push(pl);
    }
  }
  // Ensure favorite is included even if stored separately
  if (playlistsStore.favoritePlaylist && !out.some((p) => p.id === playlistsStore.favoritePlaylist?.id)) {
    out.unshift(playlistsStore.favoritePlaylist);
  }
  return out;
});

const otherCreatedPlaylists = computed<PlaylistSummary[]>(() => {
  const pinnedIds = new Set(pinnedCreatedPlaylists.value.map((p) => p.id));
  const rest = playlistsStore.createdPlaylists.filter((p) => !pinnedIds.has(p.id));
  return sortList(rest);
});

const collectedPlaylistsSorted = computed<PlaylistSummary[]>(() => sortList(playlistsStore.collectedPlaylists));

const sortTooltip = computed(() => {
  if (sortMode.value === 'count') return `${t('desktop.sidebar.sortPlaylists')} · ${t('desktop.sidebar.sortCount')}`;
  if (sortMode.value === 'name') return `${t('desktop.sidebar.sortPlaylists')} · ${t('desktop.sidebar.sortName')}`;
  return `${t('desktop.sidebar.sortPlaylists')} · ${t('desktop.sidebar.sortDefault')}`;
});

function cycleSortMode() {
  const order: SidebarSortMode[] = ['default', 'count', 'name'];
  const next = order[(order.indexOf(sortMode.value) + 1) % order.length];
  sortMode.value = next;
}

async function refreshPlaylistsFromCloud() {
  if (!accounts.isLoggedIn) {
    ui.loginModalOpen = true;
    return;
  }
  if (refreshingPlaylists.value) return;
  refreshingPlaylists.value = true;
  try {
    await playlistsStore.fetchPlaylists(true);
    ui.showToast(t('common.done'));
  } finally {
    refreshingPlaylists.value = false;
  }
}

function isRouteActive(path: string): boolean {
  return route.path === path;
}

function isPlaylistActive(pl: PlaylistSummary): boolean {
  const target = encodeURIComponent(pl.globalCollectionId || pl.id);
  return route.path === `/playlist/${target}`;
}

function openPlaylist(pl: PlaylistSummary) {
  void router.push({
    path: `/playlist/${encodeURIComponent(pl.globalCollectionId || pl.id)}`,
    query: {
      name: pl.name,
      cover: pl.coverUrl,
      count: String(pl.trackCount),
      listId: pl.listId || '',
      favorite: pl.isFavorite ? '1' : '0',
      owner: pl.isOwner === false ? '0' : '1',
      intro: pl.description || '',
      createUserId: pl.createUserId || '',
      createListId: pl.createListId || '',
    },
  });
}

async function quickPlayPlaylist(pl: PlaylistSummary, shuffle = false) {
  playlistMenu.value.open = false;
  const cacheKey = getPlaylistCacheKey(pl);
  const snap = await readPlaylistSnapshot(cacheKey).catch(() => null);
  let tracks = snap?.songs || [];
  if (!tracks.length) {
    const res = await kugouApi
      .getPlaylistTracksPaged({
        globalCollectionId: pl.globalCollectionId || pl.id,
        listId: pl.listId,
        page: 1,
        pagesize: 100,
      })
      .catch(() => ({ songs: [] }));
    tracks = res.songs;
  }
  if (tracks.length) {
    const ordered = pl.isFavorite
      ? resolveFavoriteQuickPlaySongs(tracks)
      : sortPlaylistSongs(tracks, await readPlaylistSortPref(cacheKey, false));
    const idx = shuffle ? Math.floor(Math.random() * ordered.length) : 0;
    void player.playQueue(ordered, idx, shuffle ? 'shuffle' : 'sequence');
  } else {
    openPlaylist(pl);
  }
}

async function handleDeletePlaylistFromMenu(pl: PlaylistSummary) {
  playlistMenu.value.open = false;
  if (pl.isFavorite) return;
  try {
    await playlistsStore.deletePlaylist(pl);
    const key = pl.isOwner === false ? 'playlist.uncollectedToast' : 'playlist.deletedToast';
    ui.showToast(t(key, { name: pl.name }));
  } catch (e: any) {
    ui.showToast(e?.message || t('playlist.actionFailed'));
  }
}

function onPlaylistContextMenu(e: MouseEvent, pl: PlaylistSummary) {
  e.preventDefault();
  desktop.closeContextMenu();
  const menuW = 196;
  const menuH = 180;
  const x = Math.min(e.clientX, Math.max(8, window.innerWidth - menuW - 12));
  const y = Math.min(e.clientY, Math.max(8, window.innerHeight - menuH - 12));
  playlistMenu.value = { open: true, x, y, playlist: pl };
}

function closePlaylistMenu() {
  if (playlistMenu.value.open) {
    playlistMenu.value.open = false;
  }
}

const createAnchorRect = ref<AnchorBox | null>(null);

function toggleCreatePlaylistPopover(ev: MouseEvent) {
  if (creatingPlaylist.value) {
    creatingPlaylist.value = false;
    return;
  }
  const el = ev.currentTarget as HTMLElement | null;
  if (el) {
    const r = el.getBoundingClientRect();
    createAnchorRect.value = { top: r.top, left: r.left, right: r.right, bottom: r.bottom, width: r.width, height: r.height };
  } else {
    createAnchorRect.value = null;
  }
  creatingPlaylist.value = true;
}

function onSidebarPlaylistCreated(created: PlaylistSummary) {
  activePlaylistTab.value = 'created';
  openPlaylist(created);
}

function onPlaylistDragOver(e: DragEvent, pl: PlaylistSummary) {
  if (!canDropSongsIntoPlaylist(pl, desktop.draggingSongs)) return;
  e.preventDefault();
  if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
  desktop.dragHoverPlaylistId = pl.id;
}

function onPlaylistDragLeave(pl: PlaylistSummary) {
  if (desktop.dragHoverPlaylistId === pl.id) {
    desktop.dragHoverPlaylistId = '';
  }
}

async function onPlaylistDrop(e: DragEvent, pl: PlaylistSummary) {
  e.preventDefault();
  const dropped = desktop.draggingSongs.length > 0 ? [...desktop.draggingSongs] : [];
  desktop.endDragSongs();

  if (dropped.length === 0 && e.dataTransfer?.types.includes(MELUNE_DRAG_MIME)) {
    return;
  }
  if (!canDropSongsIntoPlaylist(pl, dropped)) {
    ui.showToast(t('desktop.sidebar.dropOnlyOwned'));
    return;
  }
  const cloudSongs = filterDropSongsForCloudPlaylist(dropped);
  if (cloudSongs.length === 0) {
    ui.showToast(t('desktop.sidebar.dropNoLocal'));
    return;
  }
  try {
    await playlistsStore.addSongsToPlaylist(pl, cloudSongs);
    ui.showToast(t('desktop.sidebar.dropAdded', { count: cloudSongs.length, name: pl.name }));
  } catch (err: any) {
    ui.showToast(err?.message || t('desktop.sidebar.dropFailed'));
  }
}

onMounted(() => {
  window.addEventListener('mousedown', closePlaylistMenu);
});

onUnmounted(() => {
  window.removeEventListener('mousedown', closePlaylistMenu);
  if (sidebarWheelRaf) {
    cancelAnimationFrame(sidebarWheelRaf);
    sidebarWheelRaf = 0;
  }
});
</script>

<template>
  <aside
    class="dt-floating-panel h-full flex flex-col shrink-0 transition-[width] duration-[260ms] ease-[cubic-bezier(0.22,1,0.36,1)] overflow-hidden select-none"
    :class="desktop.sidebarCollapsed ? 'w-[64px]' : 'w-[220px]'"
    :style="{ width: desktop.sidebarCollapsed ? '64px' : '220px' }"
    data-desktop-sidebar
  >
    <div
      ref="sidebarScrollRef"
      class="flex-1 min-h-0 overflow-hidden dt-no-scrollbar px-2.5 pt-2.5 pb-3 space-y-5"
      data-sidebar-wheel-scroll
      @wheel="onSidebarWheel"
    >
      <!-- Discover -->
      <div>
        <div
          v-if="!desktop.sidebarCollapsed"
          class="px-2.5 pb-1.5 text-[10.5px] font-semibold uppercase tracking-[0.06em] text-[var(--text-tertiary)]"
        >
          {{ t('desktop.nav.discover') }}
        </div>
        <div class="space-y-0.5">
          <button
            v-for="item in discoverNav"
            :key="item.id"
            type="button"
            class="w-full h-8.5 px-2.5 rounded-lg border-0 flex items-center gap-2.5 text-[13px] font-medium transition-colors cursor-pointer"
            :class="[
              desktop.sidebarCollapsed ? 'justify-center px-0' : '',
              isRouteActive(item.path)
                ? 'dt-nav-active'
                : 'bg-transparent text-[var(--text-primary)] hover:bg-[var(--dt-hover-row)]',
            ]"
            :title="desktop.sidebarCollapsed ? item.label : undefined"
            @click="router.push(item.path)"
          >
            <Icon :icon="item.icon" class="w-[17px] h-[17px] shrink-0" />
            <span v-if="!desktop.sidebarCollapsed" class="truncate">{{ item.label }}</span>
          </button>
        </div>
      </div>

      <!-- My Music -->
      <div v-if="libraryNav.length">
        <div
          v-if="!desktop.sidebarCollapsed"
          class="px-2.5 pb-1.5 text-[10.5px] font-semibold uppercase tracking-[0.06em] text-[var(--text-tertiary)]"
        >
          {{ t('desktop.nav.librarySection') }}
        </div>
        <div class="space-y-0.5">
          <button
            v-for="item in libraryNav"
            :key="item.id"
            type="button"
            class="w-full h-8.5 px-2.5 rounded-lg border-0 flex items-center gap-2.5 text-[13px] font-medium transition-colors cursor-pointer"
            :class="[
              desktop.sidebarCollapsed ? 'justify-center px-0' : '',
              isRouteActive(item.path)
                ? 'dt-nav-active'
                : 'bg-transparent text-[var(--text-primary)] hover:bg-[var(--dt-hover-row)]',
            ]"
            :title="desktop.sidebarCollapsed ? item.label : undefined"
            @click="router.push(item.path)"
          >
            <Icon :icon="item.icon" class="w-[17px] h-[17px] shrink-0" />
            <span v-if="!desktop.sidebarCollapsed" class="truncate flex-1 text-left">{{ item.label }}</span>
          </button>
        </div>
      </div>

      <!-- Pinned PC Extensions (Dynamic, Plugin-Driven — Zero Core Clutter when empty!) -->
      <div v-if="pinnedExtensionNav.length" data-sidebar-extensions-section>
        <div
          v-if="!desktop.sidebarCollapsed"
          class="px-2.5 pb-1.5 text-[10.5px] font-semibold uppercase tracking-[0.06em] text-[var(--text-tertiary)]"
        >
          擴充套件工具
        </div>
        <div class="space-y-0.5">
          <button
            v-for="ext in pinnedExtensionNav"
            :key="ext.id"
            type="button"
            class="w-full h-8.5 px-2.5 rounded-lg border-0 flex items-center gap-2.5 text-[13px] font-medium transition-colors cursor-pointer"
            :class="[
              desktop.sidebarCollapsed ? 'justify-center px-0' : '',
              isPinnedExtensionActive(ext)
                ? 'dt-nav-active'
                : 'bg-transparent text-[var(--text-primary)] hover:bg-[var(--dt-hover-row)]',
            ]"
            :title="desktop.sidebarCollapsed ? ext.label : undefined"
            data-sidebar-pinned-plugin
            @click="openPinnedExtension(ext)"
          >
            <Icon :icon="ext.icon" class="w-[17px] h-[17px] shrink-0" />
            <span v-if="!desktop.sidebarCollapsed" class="truncate flex-1 text-left">{{ ext.label }}</span>
            <span
              v-if="!desktop.sidebarCollapsed && ext.badge > 0"
              class="px-1.5 py-0.5 rounded-full bg-[var(--accent)] text-[var(--accent-fg)] text-[10px] font-bold tabular-nums leading-none shrink-0"
            >
              {{ ext.badge }}
            </span>
            <span
              v-else-if="ext.liveDot"
              class="w-2 h-2 rounded-full bg-[#34c759] shrink-0"
              title="區域網發現已就緒"
            />
          </button>
        </div>
      </div>

      <!-- EchoMusic Dual-Category Playlists (Section Toolbar + Full-Width Tab Switcher) -->
      <div v-if="!desktop.sidebarCollapsed && settings.isDesktopSidebarItemVisible('playlists')" data-sidebar-playlists-section>
        <div class="px-2 pb-1.5 flex items-center justify-between gap-1">
          <span class="text-[10.5px] font-semibold uppercase tracking-[0.08em] text-[var(--text-tertiary)] select-none">
            {{ t('desktop.nav.playlists') }}
          </span>

          <div class="flex items-center gap-0.5 shrink-0">
            <button
              type="button"
              class="w-5.5 h-5.5 rounded-md border-0 bg-transparent hover:bg-[var(--dt-hover-row)] flex items-center justify-center cursor-pointer transition-colors"
              :class="sortMode !== 'default' ? 'am-accent-text' : 'text-[var(--text-tertiary)] hover:text-[var(--text-primary)]'"
              :title="sortTooltip"
              @click="cycleSortMode"
            >
              <Icon :icon="iconArrowsSort" class="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              class="w-5.5 h-5.5 rounded-md border-0 bg-transparent hover:bg-[var(--dt-hover-row)] text-[var(--text-tertiary)] hover:text-[var(--text-primary)] flex items-center justify-center cursor-pointer transition-colors"
              :title="t('desktop.sidebar.refreshPlaylists')"
              :disabled="refreshingPlaylists"
              @click="refreshPlaylistsFromCloud"
            >
              <Icon :icon="iconRefresh" class="w-3.5 h-3.5" :class="{ 'animate-spin': refreshingPlaylists }" />
            </button>
            <button
              type="button"
              class="w-5.5 h-5.5 rounded-md border-0 bg-transparent hover:bg-[var(--dt-hover-row)] text-[var(--text-tertiary)] hover:text-[var(--text-primary)] flex items-center justify-center cursor-pointer transition-colors"
              :title="t('desktop.import.title')"
              data-sidebar-import-playlist-btn
              @click="desktop.openImportModal()"
            >
              <Icon :icon="iconLink" class="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              class="w-5.5 h-5.5 rounded-md border-0 bg-transparent hover:bg-[var(--dt-hover-row)] text-[var(--text-tertiary)] hover:text-[var(--text-primary)] flex items-center justify-center cursor-pointer transition-colors"
              :title="t('desktop.sidebar.newPlaylist')"
              data-sidebar-new-playlist-btn
              @mousedown.stop
              @click="toggleCreatePlaylistPopover($event)"
            >
              <Icon :icon="iconPlus" class="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        <div class="px-1.5 pb-2">
          <div class="grid grid-cols-2 gap-1 p-0.5 rounded-lg bg-[var(--dt-hover-row)]">
            <button
              type="button"
              class="h-6.5 px-1.5 rounded-[6px] border-0 text-[11.5px] font-semibold cursor-pointer transition-all whitespace-nowrap"
              :class="
                activePlaylistTab === 'created'
                  ? 'bg-[var(--bg-card)] text-[var(--text-primary)] shadow-2xs'
                  : 'bg-transparent text-[var(--text-tertiary)] hover:text-[var(--text-primary)]'
              "
              data-sidebar-tab-created
              @click="activePlaylistTab = 'created'"
            >
              {{ t('desktop.sidebar.createdTab') }}
            </button>
            <button
              type="button"
              class="h-6.5 px-1.5 rounded-[6px] border-0 text-[11.5px] font-semibold cursor-pointer transition-all whitespace-nowrap"
              :class="
                activePlaylistTab === 'collected'
                  ? 'bg-[var(--bg-card)] text-[var(--text-primary)] shadow-2xs'
                  : 'bg-transparent text-[var(--text-tertiary)] hover:text-[var(--text-primary)]'
              "
              data-sidebar-tab-collected
              @click="activePlaylistTab = 'collected'"
            >
              {{ t('desktop.sidebar.collectedTab') }}
            </button>
          </div>
        </div>

        <!-- Shared Non-Blocking macOS Anchored Create Playlist Popover -->
        <DesktopCreatePlaylistPopover
          :open="creatingPlaylist"
          :anchor-rect="createAnchorRect"
          align="left"
          @close="creatingPlaylist = false"
          @created="onSidebarPlaylistCreated"
        />

        <!-- Created Tab (Pinned Favorites/Default + Hairline Divider + Created Playlists) -->
        <template v-if="activePlaylistTab === 'created'">
          <div
            v-if="pinnedCreatedPlaylists.length === 0 && otherCreatedPlaylists.length === 0"
            class="px-2.5 py-2 text-[12px] text-[var(--text-tertiary)]"
          >
            {{ accounts.isLoggedIn ? t('desktop.sidebar.emptyPlaylists') : t('desktop.sidebar.loginSyncHint') }}
          </div>

          <div v-else class="space-y-0.5">
            <button
              v-for="pl in pinnedCreatedPlaylists"
              :key="pl.id"
              type="button"
              class="w-full h-10 px-2 rounded-[11px] border-0 flex items-center gap-2.5 text-left transition-all cursor-pointer relative"
              :class="[
                isPlaylistActive(pl)
                  ? 'dt-nav-active'
                  : 'bg-transparent text-[var(--text-primary)] hover:bg-[var(--dt-hover-row)]',
                desktop.dragHoverPlaylistId === pl.id ? 'dt-drop-target-active scale-[1.01]' : '',
              ]"
              :title="pl.name"
              @click="openPlaylist(pl)"
              @contextmenu="onPlaylistContextMenu($event, pl)"
              @dragover="onPlaylistDragOver($event, pl)"
              @dragleave="onPlaylistDragLeave(pl)"
              @drop="onPlaylistDrop($event, pl)"
            >
              <div
                v-if="pl.isFavorite"
                class="w-7 h-7 rounded-[7px] bg-gradient-to-br from-[#ff3b5c] to-[#ff6b81] text-white flex items-center justify-center shrink-0 shadow-xs"
              >
                <Icon :icon="iconHeartFilled" class="w-3.5 h-3.5" />
              </div>
              <div
                v-else-if="pl.coverUrl"
                class="w-7 h-7 rounded-[7px] shrink-0 overflow-hidden border border-[var(--hairline)] bg-[var(--bg-subtle)] shadow-xs"
                data-sidebar-playlist-cover
              >
                <PlaylistCover
                  :playlist-key="pl.globalCollectionId || pl.id"
                  :cover-url="pl.coverUrl"
                  :alt="pl.name"
                />
              </div>
              <div
                v-else
                class="w-7 h-7 rounded-[7px] bg-[var(--bg-subtle)] text-[var(--text-tertiary)] flex items-center justify-center shrink-0"
              >
                <Icon :icon="iconPlaylist" class="w-3.5 h-3.5" />
              </div>
              <span class="text-[13px] truncate flex-1">{{ pl.name }}</span>
              <span class="text-[10.5px] text-[var(--text-tertiary)] tabular-nums shrink-0">{{ pl.trackCount }}</span>
            </button>

            <div
              v-if="pinnedCreatedPlaylists.length > 0 && otherCreatedPlaylists.length > 0"
              class="my-2 mx-2 border-t border-[var(--hairline)]"
            />

            <button
              v-for="pl in otherCreatedPlaylists"
              :key="pl.id"
              type="button"
              class="w-full h-10 px-2 rounded-[11px] border-0 flex items-center gap-2.5 text-left transition-all cursor-pointer relative"
              :class="[
                isPlaylistActive(pl)
                  ? 'dt-nav-active'
                  : 'bg-transparent text-[var(--text-secondary)] hover:bg-[var(--dt-hover-row)] hover:text-[var(--text-primary)]',
                desktop.dragHoverPlaylistId === pl.id ? 'dt-drop-target-active scale-[1.01]' : '',
              ]"
              :title="pl.name"
              @click="openPlaylist(pl)"
              @contextmenu="onPlaylistContextMenu($event, pl)"
              @dragover="onPlaylistDragOver($event, pl)"
              @dragleave="onPlaylistDragLeave(pl)"
              @drop="onPlaylistDrop($event, pl)"
            >
              <div
                v-if="pl.coverUrl"
                class="w-7 h-7 rounded-[7px] shrink-0 overflow-hidden border border-[var(--hairline)] bg-[var(--bg-subtle)] shadow-xs"
                data-sidebar-playlist-cover
              >
                <PlaylistCover
                  :playlist-key="pl.globalCollectionId || pl.id"
                  :cover-url="pl.coverUrl"
                  :alt="pl.name"
                />
              </div>
              <div
                v-else
                class="w-7 h-7 rounded-[7px] bg-[var(--bg-subtle)] text-[var(--text-tertiary)] flex items-center justify-center shrink-0"
              >
                <Icon :icon="iconPlaylist" class="w-3.5 h-3.5" />
              </div>
              <span class="text-[12.5px] truncate flex-1">{{ pl.name }}</span>
              <span class="text-[10.5px] text-[var(--text-tertiary)] tabular-nums shrink-0">{{ pl.trackCount }}</span>
            </button>
          </div>
        </template>

        <!-- Collected Tab (收藏歌单) -->
        <template v-else>
          <div
            v-if="collectedPlaylistsSorted.length === 0"
            class="px-2.5 py-2 text-[12px] text-[var(--text-tertiary)]"
          >
            {{ accounts.isLoggedIn ? t('desktop.sidebar.emptyPlaylists') : t('desktop.sidebar.loginSyncHint') }}
          </div>

          <div v-else class="space-y-0.5">
            <button
              v-for="pl in collectedPlaylistsSorted"
              :key="pl.id"
              type="button"
              class="w-full h-10 px-2 rounded-[11px] border-0 flex items-center gap-2.5 text-left transition-all cursor-pointer relative"
              :class="
                isPlaylistActive(pl)
                  ? 'dt-nav-active'
                  : 'bg-transparent text-[var(--text-secondary)] hover:bg-[var(--dt-hover-row)] hover:text-[var(--text-primary)]'
              "
              :title="pl.name"
              @click="openPlaylist(pl)"
              @contextmenu="onPlaylistContextMenu($event, pl)"
            >
              <div
                v-if="pl.coverUrl"
                class="w-7 h-7 rounded-[7px] shrink-0 overflow-hidden border border-[var(--hairline)] bg-[var(--bg-subtle)] shadow-xs"
                data-sidebar-playlist-cover
              >
                <PlaylistCover
                  :playlist-key="pl.globalCollectionId || pl.id"
                  :cover-url="pl.coverUrl"
                  :alt="pl.name"
                />
              </div>
              <div
                v-else
                class="w-7 h-7 rounded-[7px] bg-[var(--bg-subtle)] text-[var(--text-tertiary)] flex items-center justify-center shrink-0"
              >
                <Icon :icon="iconPlaylist" class="w-3.5 h-3.5" />
              </div>
              <span class="text-[12.5px] truncate flex-1">{{ pl.name }}</span>
              <span class="text-[10.5px] text-[var(--text-tertiary)] tabular-nums shrink-0">{{ pl.trackCount }}</span>
            </button>
          </div>
        </template>
      </div>
    </div>

    <!-- Pinned Sidebar Footer Utilities (Extensions & System Settings) -->
    <div
      class="shrink-0 px-2.5 py-2 border-t border-[var(--dt-hairline)] flex gap-1"
      :class="desktop.sidebarCollapsed ? 'flex-col items-center' : 'items-center'"
      data-sidebar-footer-nav
    >
      <button
        v-for="item in footerNav"
        :key="item.id"
        type="button"
        class="h-8 rounded-lg border-0 flex items-center justify-center gap-1.5 text-[12px] font-medium transition-colors cursor-pointer"
        :class="[
          desktop.sidebarCollapsed ? 'w-9 px-0' : 'flex-1 px-2',
          isRouteActive(item.path)
            ? 'bg-[var(--dt-selected-row)] am-accent-text font-semibold'
            : 'bg-transparent text-[var(--text-secondary)] hover:bg-[var(--dt-hover-row)] hover:text-[var(--text-primary)]',
        ]"
        :title="item.label"
        @click="router.push(item.path)"
      >
        <Icon :icon="item.icon" class="w-4 h-4 shrink-0" />
        <span v-if="!desktop.sidebarCollapsed" class="truncate">{{ item.label }}</span>
        <span
          v-if="item.id === 'settings' && ui.availableUpdateVersion"
          class="w-2 h-2 rounded-full bg-[#ff3b30] shrink-0"
          :title="`發現新版本 v${ui.availableUpdateVersion}`"
          data-sidebar-update-dot
        />
      </button>
    </div>

    <!-- Sidebar Playlist Right-Click Liquid Glass Context Menu -->
    <Teleport to="body">
      <Transition name="dt-popover">
        <div
          v-if="playlistMenu.open && playlistMenu.playlist"
          class="dt-popover fixed z-[140] w-[196px] rounded-[16px] p-1.5 select-none space-y-0.5"
          :style="{ left: `${playlistMenu.x}px`, top: `${playlistMenu.y}px` }"
          @mousedown.stop
          @contextmenu.prevent
        >
          <div class="px-2.5 py-1.5 text-[11px] font-bold text-[var(--text-tertiary)] truncate border-b border-[var(--hairline)] mb-1">
            {{ playlistMenu.playlist.name }}
          </div>
          <button
            type="button"
            class="w-full h-8 px-2.5 rounded-[10px] border-0 bg-transparent hover:bg-[var(--dt-hover-row)] text-[12.5px] font-medium text-[var(--text-primary)] flex items-center gap-2 cursor-pointer"
            @click="quickPlayPlaylist(playlistMenu.playlist, false)"
          >
            <Icon :icon="iconPlayerPlayFilled" class="w-3.5 h-3.5 am-accent-text" />
            <span>{{ t('desktop.sidebar.ctxPlay') }}</span>
          </button>
          <button
            type="button"
            class="w-full h-8 px-2.5 rounded-[10px] border-0 bg-transparent hover:bg-[var(--dt-hover-row)] text-[12.5px] font-medium text-[var(--text-primary)] flex items-center gap-2 cursor-pointer"
            @click="quickPlayPlaylist(playlistMenu.playlist, true)"
          >
            <Icon :icon="iconArrowsShuffle" class="w-3.5 h-3.5 text-[var(--text-secondary)]" />
            <span>{{ t('desktop.sidebar.ctxShuffle') }}</span>
          </button>
          <button
            type="button"
            class="w-full h-8 px-2.5 rounded-[10px] border-0 bg-transparent hover:bg-[var(--dt-hover-row)] text-[12.5px] font-medium text-[var(--text-primary)] flex items-center gap-2 cursor-pointer"
            @click="playlistMenu.open = false; refreshPlaylistsFromCloud()"
          >
            <Icon :icon="iconRefresh" class="w-3.5 h-3.5 text-[var(--text-secondary)]" />
            <span>{{ t('desktop.sidebar.ctxRefresh') }}</span>
          </button>
          <button
            v-if="!playlistMenu.playlist.isFavorite"
            type="button"
            class="w-full h-8 px-2.5 rounded-[10px] border-0 bg-transparent hover:bg-[#ff3b30]/12 text-[12.5px] font-medium text-[#ff3b30] flex items-center gap-2 cursor-pointer"
            @click="handleDeletePlaylistFromMenu(playlistMenu.playlist)"
          >
            <Icon :icon="iconTrash" class="w-3.5 h-3.5" />
            <span>
              {{ playlistMenu.playlist.isOwner === false ? t('desktop.sidebar.ctxUncollect') : t('desktop.sidebar.ctxDelete') }}
            </span>
          </button>
        </div>
      </Transition>
    </Teleport>
  </aside>
</template>
