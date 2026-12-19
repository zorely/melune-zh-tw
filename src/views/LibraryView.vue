<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';
import { useRouter } from 'vue-router';
import { Icon } from '@iconify/vue';
import iconHeartFilled from '@iconify/icons-tabler/heart-filled';
import iconClock from '@iconify/icons-tabler/clock';
import iconCloud from '@iconify/icons-tabler/cloud';
import iconMusic from '@iconify/icons-tabler/music';
import iconChevronRight from '@iconify/icons-tabler/chevron-right';
import iconPlayerPlayFilled from '@iconify/icons-tabler/player-play-filled';
import iconPlus from '@iconify/icons-tabler/plus';
import iconDots from '@iconify/icons-tabler/dots';
import iconLock from '@iconify/icons-tabler/lock';
import iconEdit from '@iconify/icons-tabler/edit';
import iconTrash from '@iconify/icons-tabler/trash';
import iconX from '@iconify/icons-tabler/x';
import type { PlaylistSummary } from '@/types/music';
import { kugouApi } from '@/services/kugou/kugouEngine';
import { getPlaylistCacheKey, getResolvedPlaylistCovers } from '@/services/playback/playlistCoverResolver';
import {
  readPlaylistSnapshot,
  resolveFavoriteQuickPlaySongs,
  shouldSyncPlaylistSnapshot,
  writePlaylistSnapshot,
} from '@/services/playback/playlistSnapshotCache';
import { pluginVisualSurfaceStyle, resolvePluginVisual } from '@/services/plugins/pluginUiMeta';
import { useAccountsStore } from '@/stores/accounts';
import { usePlayerStore } from '@/stores/player';
import { usePlaylistsStore } from '@/stores/playlists';
import { usePluginsStore } from '@/stores/plugins';
import { useUiStore } from '@/stores/ui';
import { useI18n } from '@/i18n';
import { useCollapsingTitle } from '@/composables/useCollapsingTitle';
import { echoSystem } from '@/native/echoSystem';
import AvatarButton from '@/components/AvatarButton.vue';
import PlaylistCover from '@/components/PlaylistCover.vue';
import AlbumStackView from '@/components/AlbumStackView.vue';
import AlbumShelfView, { type AlbumShelfItem } from '@/components/AlbumShelfView.vue';
import AlbumDisplayToggle from '@/components/AlbumDisplayToggle.vue';
import { useSettingsStore } from '@/stores/settings';

const router = useRouter();
const accounts = useAccountsStore();
const player = usePlayerStore();
const playlistsStore = usePlaylistsStore();
const pluginsStore = usePluginsStore();
const ui = useUiStore();
const { t } = useI18n();
const settings = useSettingsStore();
const { scrollContainerRef, largeTitleOpacity, compactTitleOpacity, headerGlassActive, onScroll } = useCollapsingTitle();

const favoritePlaylist = computed(() => playlistsStore.favoritePlaylist);
const createdPlaylists = computed(() => playlistsStore.createdPlaylists);
const collectedPlaylists = computed(() => playlistsStore.collectedPlaylists);
const recentHeroCover = computed(() => player.recentPlays[0]?.coverUrl || '');

function pluginBadgeClass(tone?: 'muted' | 'accent' | 'success' | 'warning'): string {
  if (tone === 'success') return 'pt-tone-success';
  if (tone === 'warning') return 'pt-tone-warning';
  if (tone === 'accent') return 'bg-[rgba(250,45,72,0.12)] am-accent-text';
  return 'bg-[var(--bg-subtle)] text-[var(--text-secondary)]';
}

async function handleFavoriteCardClick() {
  echoSystem.haptic('light');
  if (!accounts.isLoggedIn || accounts.sessionExpired) {
    if (player.localFavorites.length > 0) {
      void router.push({
        path: '/playlist/local-favorites',
        query: { name: t('library.favorites'), favorite: '1', owner: '1' },
      });
      return;
    }
    ui.loginModalOpen = true;
    return;
  }
  if (favoritePlaylist.value) {
    openPlaylist(favoritePlaylist.value);
    return;
  }
  const list = await playlistsStore.fetchPlaylists(true);
  const fav = list.find((p) => p.isFavorite) || playlistsStore.favoritePlaylist;
  if (fav) {
    openPlaylist(fav);
  } else if (accounts.sessionExpired) {
    ui.showToast(t('library.sessionExpired'));
    ui.loginModalOpen = true;
  } else if (player.localFavorites.length > 0) {
    void router.push({
      path: '/playlist/local-favorites',
      query: { name: t('library.favorites'), favorite: '1', owner: '1' },
    });
  } else {
    ui.showToast(playlistsStore.lastSyncError || t('library.favoriteSyncFailed'), 3200);
  }
}

async function playFavoritesQuick() {
  echoSystem.haptic('light');
  if (!accounts.isLoggedIn || accounts.sessionExpired) {
    ui.loginModalOpen = true;
    return;
  }
  let fav = favoritePlaylist.value;
  if (!fav) {
    const list = await playlistsStore.fetchPlaylists(true);
    fav = list.find((p) => p.isFavorite) || playlistsStore.favoritePlaylist;
  }
  if (!fav) {
    ui.showToast(accounts.sessionExpired ? t('library.sessionExpired') : t('library.favoriteLoadFailed'));
    if (accounts.sessionExpired) ui.loginModalOpen = true;
    return;
  }
  const cacheKey = getPlaylistCacheKey(fav);
  const snap = await readPlaylistSnapshot(cacheKey).catch(() => null);
  const cloudMeta = {
    totalVer: fav.totalVer,
    trackCount: fav.trackCount,
  };
  if (snap?.songs?.length && !shouldSyncPlaylistSnapshot(snap, cloudMeta)) {
    void player.playQueue(resolveFavoriteQuickPlaySongs(snap.songs), 0);
    return;
  }
  try {
    const res = await kugouApi.fetchAllPlaylistTracks({
      globalCollectionId: fav.globalCollectionId,
      listId: fav.listId,
      expectedCount: fav.trackCount,
    });
    if (res.songs.length) {
      void writePlaylistSnapshot(cacheKey, res.songs, res.total, fav.totalVer);
      void player.playQueue(resolveFavoriteQuickPlaySongs(res.songs), 0);
      return;
    }
  } catch {
    // fallback to stale snapshot if offline, or open playlist view
  }
  if (snap?.songs?.length) {
    void player.playQueue(resolveFavoriteQuickPlaySongs(snap.songs), 0);
    return;
  }
  openPlaylist(fav);
}

function playRecentQuick() {
  echoSystem.haptic('light');
  if (player.recentPlays.length) {
    void player.playQueue([...player.recentPlays], 0);
    return;
  }
  void router.push('/recent');
}

// Create / Edit Playlist modal state
const editorOpen = ref(false);
const editorMode = ref<'create' | 'edit'>('create');
const editingPlaylist = ref<PlaylistSummary | null>(null);
const editorName = ref('');
const editorIntro = ref('');
const editorPrivate = ref(false);
const editorSubmitting = ref(false);

// Per-playlist manage sheet state
const managingPlaylist = ref<PlaylistSummary | null>(null);
const confirmingDelete = ref(false);
const deleting = ref(false);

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

// Shelf/stack items for playlist sections, sharing the album display mode.
// Manage actions (rename/uncollect) stay on the grid cards; switch back to
// grid to manage a playlist.
function playlistShelfItems(list: PlaylistSummary[]): AlbumShelfItem[] {
  return list.map((pl) => ({
    id: pl.globalCollectionId || pl.id,
    name: pl.name,
    subtitle: t('common.songsCount', { count: pl.trackCount }),
    coverUrl: getResolvedPlaylistCovers(getPlaylistCacheKey(pl), pl.coverUrl)[0] || pl.coverUrl || '',
  }));
}
function openPlaylistShelfItem(list: PlaylistSummary[], item: AlbumShelfItem) {
  const pl = list.find((p) => (p.globalCollectionId || p.id) === item.id);
  if (pl) openPlaylist(pl);
}

function openCreateModal() {
  echoSystem.haptic('light');
  editorMode.value = 'create';
  editingPlaylist.value = null;
  editorName.value = '';
  editorIntro.value = '';
  editorPrivate.value = false;
  editorOpen.value = true;
}

function openManageSheet(pl: PlaylistSummary) {
  echoSystem.haptic('light');
  confirmingDelete.value = false;
  managingPlaylist.value = pl;
}

function openEditFromManage() {
  const pl = managingPlaylist.value;
  if (!pl) return;
  managingPlaylist.value = null;
  editorMode.value = 'edit';
  editingPlaylist.value = pl;
  editorName.value = pl.name;
  editorIntro.value = pl.description || '';
  editorPrivate.value = Boolean(pl.isPrivate);
  editorOpen.value = true;
}

async function submitEditor() {
  const cleanName = editorName.value.trim();
  if (!cleanName || editorSubmitting.value) return;
  echoSystem.haptic('medium');
  editorSubmitting.value = true;
  try {
    if (editorMode.value === 'create') {
      await playlistsStore.createPlaylist({
        name: cleanName,
        isPrivate: editorPrivate.value,
      });
      echoSystem.haptic('success');
      ui.showToast(t('playlist.createdToast', { name: cleanName }));
      editorOpen.value = false;
    } else if (editingPlaylist.value) {
      const target = editingPlaylist.value;
      await playlistsStore.updatePlaylist({
        listId: target.listId || target.id,
        name: cleanName,
        intro: editorIntro.value.trim(),
        totalVer: target.totalVer,
      });
      echoSystem.haptic('success');
      ui.showToast(t('playlist.updatedToast'));
      editorOpen.value = false;
    }
  } catch (e: any) {
    ui.showToast(e?.message || t('playlist.actionFailed'), 3000);
  } finally {
    editorSubmitting.value = false;
  }
}

async function confirmDeletePlaylist() {
  const pl = managingPlaylist.value;
  if (!pl || deleting.value) return;
  echoSystem.haptic('medium');
  deleting.value = true;
  try {
    await playlistsStore.deletePlaylist(pl);
    echoSystem.haptic('success');
    const toastKey = pl.isOwner === false ? 'playlist.uncollectedToast' : 'playlist.deletedToast';
    ui.showToast(t(toastKey, { name: pl.name }));
    managingPlaylist.value = null;
    confirmingDelete.value = false;
  } catch (e: any) {
    ui.showToast(e?.message || t('playlist.actionFailed'), 3000);
  } finally {
    deleting.value = false;
  }
}

onMounted(() => void playlistsStore.fetchPlaylists(true));
watch(() => accounts.activeAccount?.userid, () => void playlistsStore.fetchPlaylists(true));
</script>

<template>
  <div class="h-full flex flex-col relative">
    <!-- Zero-Overlap Collapsing Sticky Header -->
    <header class="sticky-bar" :class="{ 'sticky-glass': headerGlassActive }">
      <div class="flex items-center justify-between h-11 px-5">
        <span
          class="text-[17px] font-bold tracking-tight text-[var(--text-primary)] pointer-events-none"
          :style="{ opacity: compactTitleOpacity }"
        >
          {{ t('library.title') }}
        </span>
        <AvatarButton class="md:hidden" />
      </div>
    </header>

    <div ref="scrollContainerRef" class="flex-1 am-scroll pb-48 md:pb-24" @scroll.passive="onScroll">
      <div class="px-5 md:px-7 pt-[calc(var(--safe-top)+48px)] pb-3 max-w-[1380px] mx-auto w-full">
        <h1
          class="text-[34px] font-bold tracking-[-0.025em] leading-none text-[var(--text-primary)]"
          :style="{ opacity: largeTitleOpacity }"
        >
          {{ t('library.title') }}
        </h1>
      </div>

      <!-- 2-Column Liquid Glass Quick Access Cards (Expands cleanly across full Tablet canvas!) -->
      <section class="px-5 md:px-7 mt-1 max-w-[1380px] mx-auto w-full" data-library-quick-cards>
        <div class="grid grid-cols-2 md:grid-cols-3 gap-3 md:gap-4">
          <!-- Card 1: Liked Songs -->
          <div
            class="lib-quick-card quick-fav am-tap"
            role="button"
            tabindex="0"
            data-library-favorites-card
            @click="handleFavoriteCardClick"
          >
            <img
              v-if="favoritePlaylist?.coverUrl"
              :src="favoritePlaylist.coverUrl"
              alt=""
              class="quick-card-bg"
            />
            <div class="quick-card-scrim scrim-fav" />
            <div class="quick-card-body">
              <div class="w-8 h-8 rounded-full bg-white/20 flex items-center justify-center text-white">
                <Icon :icon="iconHeartFilled" class="w-4.5 h-4.5" />
              </div>
              <div class="mt-auto flex items-end justify-between gap-2">
                <div class="min-w-0">
                  <div class="text-[16px] font-bold text-white leading-tight truncate">
                    {{ t('library.favorites') }}
                  </div>
                  <div class="text-[11.5px] text-white/80 tabular-nums mt-0.5 truncate">
                    {{
                      favoritePlaylist
                        ? t('common.songsCount', { count: favoritePlaylist.trackCount + player.localFavorites.length })
                        : player.localFavorites.length > 0
                          ? `本地喜歡 ${player.localFavorites.length} 首`
                          : accounts.sessionExpired
                            ? '登入已過期，點擊重登'
                            : accounts.isLoggedIn
                              ? playlistsStore.loading
                                ? '正在同步播放清單…'
                                : playlistsStore.lastSyncError
                                  ? '同步失敗，點擊重試'
                                  : '點擊同步我喜歡'
                              : t('home.loginNow')
                    }}
                  </div>
                </div>
                <button
                  type="button"
                  class="quick-play-btn lg-fluid-btn am-tap shrink-0"
                  :aria-label="t('common.play')"
                  @click.stop="playFavoritesQuick"
                >
                  <Icon :icon="iconPlayerPlayFilled" class="w-3.5 h-3.5 translate-x-[0.5px] text-white" />
                </button>
              </div>
            </div>
          </div>

          <!-- Card 2: Recently Played -->
          <div
            class="lib-quick-card quick-recent am-tap"
            role="button"
            tabindex="0"
            @click="router.push('/recent')"
          >
            <img
              v-if="recentHeroCover"
              :src="recentHeroCover"
              alt=""
              class="quick-card-bg"
            />
            <div class="quick-card-scrim scrim-recent" />
            <div class="quick-card-body">
              <div class="w-8 h-8 rounded-full bg-white/20 flex items-center justify-center text-white">
                <Icon :icon="iconClock" class="w-4.5 h-4.5" />
              </div>
              <div class="mt-auto flex items-end justify-between gap-2">
                <div class="min-w-0">
                  <div class="text-[16px] font-bold text-white leading-tight truncate">
                    {{ t('library.recent') }}
                  </div>
                  <div class="text-[11.5px] text-white/80 tabular-nums mt-0.5 truncate">
                    {{ t('common.songsCount', { count: player.recentPlays.length }) }}
                  </div>
                </div>
                <button
                  type="button"
                  class="quick-play-btn lg-fluid-btn am-tap shrink-0"
                  :aria-label="t('common.play')"
                  @click.stop="playRecentQuick"
                >
                  <Icon :icon="iconPlayerPlayFilled" class="w-3.5 h-3.5 translate-x-[0.5px] text-white" />
                </button>
              </div>
            </div>
          </div>
        <!-- Apple Music Hairline Grouped Entry: Cloud Disk (Mobile full-width below; Tablet 3rd Hero Tile!) -->
        <button
          type="button"
          class="col-span-2 md:col-span-1 mt-0 w-full rounded-[18px] bg-[var(--bg-card)] border border-[var(--hairline)] px-4 py-3 md:py-4 flex md:flex-col items-center md:items-start justify-between gap-3 text-left shadow-xs am-tap"
          data-library-cloud-entry
          @click="echoSystem.haptic('light'); router.push('/cloud')"
        >
          <div class="flex md:flex-col items-center md:items-start gap-3 md:gap-2 min-w-0 flex-1">
            <span class="w-9 h-9 rounded-xl bg-[#007aff]/12 text-[#007aff] dark:bg-[#0a84ff]/16 dark:text-[#0a84ff] flex items-center justify-center shrink-0">
              <Icon :icon="iconCloud" class="w-5 h-5" />
            </span>
            <div class="min-w-0 md:mt-auto">
              <div class="text-[15px] font-semibold text-[var(--text-primary)] leading-tight truncate">
                {{ t('library.myCloudDrive') }}
              </div>
              <div class="text-[12px] text-[var(--text-secondary)] mt-0.5 truncate">
                {{ accounts.isLoggedIn ? '酷狗私有云曲庫 · 跨端同步流式播放' : '登入後同步你的酷狗雲端硬碟曲目' }}
              </div>
            </div>
          </div>
          <Icon :icon="iconChevronRight" class="w-4.5 h-4.5 text-[var(--text-tertiary)] shrink-0 md:hidden" />
        </button>
        </div>
      </section>

      <!-- 本地音樂內建曲庫固定入口（永遠顯示）＋擴充膠囊 -->
      <section class="mt-3" data-library-plugin-capsules>
        <div class="am-hscroll flex items-center gap-2.5 px-5 pb-0.5">
          <button
            type="button"
            class="h-11 pl-2 pr-3.5 rounded-full bg-[var(--bg-card)] border border-[var(--hairline)] shadow-xs inline-flex items-center gap-2 shrink-0 am-tap"
            data-library-local-music-entry
            @click="echoSystem.haptic('light'); router.push('/local-music')"
          >
            <span class="w-7.5 h-7.5 rounded-full flex items-center justify-center text-white shrink-0 am-accent-bg">
              <Icon :icon="iconMusic" class="w-4 h-4" />
            </span>
            <span class="text-[13.5px] font-semibold text-[var(--text-primary)] whitespace-nowrap">
              本地音樂
            </span>
          </button>
          <button
            v-for="item in pluginsStore.libraryPanelPlugins"
            :key="item.manifest.id"
            type="button"
            class="h-11 pl-2 pr-3.5 rounded-full bg-[var(--bg-card)] border border-[var(--hairline)] shadow-xs inline-flex items-center gap-2 shrink-0 am-tap"
            :data-library-plugin-capsule="item.manifest.id"
            @click="echoSystem.haptic('light'); pluginsStore.openPlugin(item.manifest.id)"
          >
            <span
              class="w-7.5 h-7.5 rounded-full flex items-center justify-center text-white shrink-0"
              :style="pluginVisualSurfaceStyle(resolvePluginVisual(item.manifest))"
            >
              <Icon :icon="resolvePluginVisual(item.manifest).icon" class="w-4 h-4" />
            </span>
            <span class="text-[13.5px] font-semibold text-[var(--text-primary)] whitespace-nowrap">
              {{ item.manifest.name }}
            </span>
            <span
              v-if="pluginsStore.getBadge(item.manifest.id)"
              class="px-2 py-0.5 rounded-full text-[10.5px] font-semibold whitespace-nowrap tabular-nums"
              :class="pluginBadgeClass(pluginsStore.getBadge(item.manifest.id)?.tone)"
            >
              {{ pluginsStore.getBadge(item.manifest.id)?.text }}
            </span>
          </button>
        </div>
      </section>

      <div v-if="!accounts.isLoggedIn" class="px-5 py-12 text-center">
        <p class="text-[15px] text-[var(--text-secondary)]">{{ t('library.loginPrompt') }}</p>
        <button
          type="button"
          class="mt-4 px-6 h-10 rounded-full am-accent-bg text-[var(--accent-fg)] text-[15px] font-semibold border-0 am-tap"
          @click="ui.loginModalOpen = true"
        >
          {{ t('home.loginNow') }}
        </button>
      </div>

      <template v-else>
        <!-- Created Playlists Section with + New Playlist Button -->
        <section class="px-5 md:px-7 mt-6 max-w-[1380px] mx-auto w-full">
          <div class="flex items-center justify-between gap-2 mb-3.5">
            <h2 class="text-[21px] font-bold tracking-tight text-[var(--text-primary)] m-0">
              {{ t('playlist.createdSection') }}
            </h2>
            <div class="flex items-center gap-2 shrink-0">
              <AlbumDisplayToggle />
            <button
              type="button"
              class="h-8 px-3 rounded-full bg-[var(--bg-subtle)] am-accent-text text-[12.5px] font-semibold border-0 inline-flex items-center gap-1 am-tap shrink-0"
              @click="openCreateModal"
            >
              <Icon :icon="iconPlus" class="w-3.5 h-3.5" />
              <span>{{ t('playlist.newBtn') }}</span>
            </button>
            </div>
          </div>

          <div v-if="playlistsStore.loading && !playlistsStore.playlists.length" class="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-4">
            <div v-for="i in 5" :key="i">
              <div class="aspect-square rounded-[14px] bg-[var(--bg-subtle)] animate-pulse" />
              <div class="h-3.5 w-24 rounded bg-[var(--bg-subtle)] mt-2 animate-pulse" />
            </div>
          </div>

          <AlbumStackView
            v-else-if="createdPlaylists.length && settings.albumDisplayMode === 'stack'"
            :items="playlistShelfItems(createdPlaylists).map((p) => ({ id: p.id, name: p.name, artist: p.subtitle || '', coverUrl: p.coverUrl }))"
            @select="(item) => openPlaylistShelfItem(createdPlaylists, item)"
          />
          <AlbumShelfView
            v-else-if="createdPlaylists.length && settings.albumDisplayMode === 'shelf'"
            :items="playlistShelfItems(createdPlaylists)"
            @select="(item) => openPlaylistShelfItem(createdPlaylists, item)"
          />
          <div v-else-if="createdPlaylists.length" class="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-x-4 gap-y-5">
            <div
              v-for="pl in createdPlaylists"
              :key="pl.id"
              class="cursor-pointer min-w-0"
              @click="openPlaylist(pl)"
            >
              <div class="relative aspect-square rounded-[16px] overflow-hidden border border-[var(--hairline)] shadow-md am-tap">
                <PlaylistCover
                  :playlist-key="getPlaylistCacheKey(pl)"
                  :cover-url="pl.coverUrl"
                  :alt="pl.name"
                />
                <span
                  v-if="pl.isPrivate"
                  class="absolute top-2 left-2 px-1.5 py-0.5 rounded-full bg-black/62 border border-white/15 text-white text-[10px] font-semibold inline-flex items-center gap-0.5"
                >
                  <Icon :icon="iconLock" class="w-3 h-3" />
                  <span>{{ t('playlist.privateBadge') }}</span>
                </span>
                <button
                  type="button"
                  class="absolute top-2 right-2 w-7 h-7 rounded-full bg-black/62 border border-white/15 text-white flex items-center justify-center am-tap"
                  :aria-label="t('playlist.renameBtn')"
                  @click.stop="openManageSheet(pl)"
                >
                  <Icon :icon="iconDots" class="w-4 h-4" />
                </button>
              </div>
              <div class="text-[14.5px] font-semibold text-[var(--text-primary)] truncate mt-2 leading-snug">
                {{ pl.name }}
              </div>
              <div class="text-[12.5px] text-[var(--text-secondary)] truncate tabular-nums">
                {{ t('common.songsCount', { count: pl.trackCount }) }}
              </div>
            </div>
          </div>

          <div
            v-else
            class="rounded-[20px] bg-[var(--bg-card)] border border-[var(--hairline)] px-4 py-6 text-center text-[13.5px] text-[var(--text-secondary)] shadow-xs"
          >
            {{ t('playlist.createTitle') }}
          </div>
        </section>

        <!-- Collected Playlists Section (shown only when non-empty) -->
        <section v-if="collectedPlaylists.length" class="px-5 md:px-7 mt-8 max-w-[1380px] mx-auto w-full">
          <h2 class="text-[21px] font-bold tracking-tight text-[var(--text-primary)] mb-3.5">
            {{ t('playlist.collectedSection') }}
          </h2>
          <AlbumStackView
            v-if="settings.albumDisplayMode === 'stack'"
            :items="playlistShelfItems(collectedPlaylists).map((p) => ({ id: p.id, name: p.name, artist: p.subtitle || '', coverUrl: p.coverUrl }))"
            @select="(item) => openPlaylistShelfItem(collectedPlaylists, item)"
          />
          <AlbumShelfView
            v-else-if="settings.albumDisplayMode === 'shelf'"
            :items="playlistShelfItems(collectedPlaylists)"
            @select="(item) => openPlaylistShelfItem(collectedPlaylists, item)"
          />
          <div v-else class="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-x-4 gap-y-5">
            <div
              v-for="pl in collectedPlaylists"
              :key="pl.id"
              class="cursor-pointer min-w-0"
              @click="openPlaylist(pl)"
            >
              <div class="relative aspect-square rounded-[16px] overflow-hidden border border-[var(--hairline)] shadow-md am-tap">
                <PlaylistCover
                  :playlist-key="getPlaylistCacheKey(pl)"
                  :cover-url="pl.coverUrl"
                  :alt="pl.name"
                />
                <button
                  type="button"
                  class="absolute top-2 right-2 w-7 h-7 rounded-full bg-black/62 border border-white/15 text-white flex items-center justify-center am-tap"
                  :aria-label="t('playlist.uncollectBtn')"
                  @click.stop="openManageSheet(pl)"
                >
                  <Icon :icon="iconDots" class="w-4 h-4" />
                </button>
              </div>
              <div class="text-[14.5px] font-semibold text-[var(--text-primary)] truncate mt-2 leading-snug">
                {{ pl.name }}
              </div>
              <div class="text-[12.5px] text-[var(--text-secondary)] truncate tabular-nums">
                {{ t('common.songsCount', { count: pl.trackCount }) }}
              </div>
            </div>
          </div>
        </section>
      </template>
    </div>

    <!-- Create / Edit Playlist Liquid Glass Bottom Sheet -->
    <Transition name="lg-modal" appear>
      <div
        v-if="editorOpen"
        class="fixed inset-0 z-[95] flex flex-col justify-end lg-scrim"
        data-playlist-editor-sheet
        @click="!editorSubmitting && (editorOpen = false)"
      >
        <div class="lg-sheet-slide" @click.stop>
          <div class="lg-sheet-panel rounded-t-[28px] px-5 pt-3 pb-[calc(max(var(--safe-bottom),var(--ime-height))+20px)] space-y-4">
            <div class="w-11 h-1.5 rounded-full bg-[var(--text-tertiary)]/55 mx-auto" />

            <div class="flex items-center justify-between gap-2 pb-1 am-hairline-b">
              <h3 class="text-[18px] font-bold tracking-tight text-[var(--text-primary)] m-0">
                {{ editorMode === 'create' ? t('playlist.newBtn') : t('playlist.editTitle') }}
              </h3>
              <button
                type="button"
                class="w-8 h-8 rounded-full bg-[var(--bg-subtle)] border-0 flex items-center justify-center text-[var(--text-secondary)] am-tap shrink-0"
                :aria-label="t('common.close')"
                @click="!editorSubmitting && (editorOpen = false)"
              >
                <Icon :icon="iconX" class="w-4 h-4" />
              </button>
            </div>

            <form class="space-y-3.5" @submit.prevent="submitEditor">
              <input
                v-model="editorName"
                type="text"
                maxlength="40"
                :placeholder="t('playlist.namePlaceholder')"
                class="w-full h-11.5 px-4 rounded-2xl bg-[var(--bg-subtle)] text-[15px] text-[var(--text-primary)] border-0 outline-none"
              />

              <textarea
                v-if="editorMode === 'edit'"
                v-model="editorIntro"
                rows="3"
                maxlength="200"
                :placeholder="t('playlist.introPlaceholder')"
                class="w-full p-3.5 rounded-2xl bg-[var(--bg-subtle)] text-[13.5px] text-[var(--text-primary)] border-0 outline-none resize-none"
              />

              <label
                v-if="editorMode === 'create'"
                class="flex items-center justify-between gap-3 rounded-[20px] bg-[var(--bg-card)] px-4 py-3 cursor-pointer select-none shadow-xs"
              >
                <div class="min-w-0">
                  <div class="text-[14.5px] font-semibold text-[var(--text-primary)]">{{ t('playlist.privateToggle') }}</div>
                  <div class="text-[11.5px] text-[var(--text-secondary)] mt-0.5">{{ t('playlist.privateSub') }}</div>
                </div>
                <input v-model="editorPrivate" type="checkbox" class="ios-switch shrink-0" />
              </label>

              <div class="grid grid-cols-2 gap-2.5 pt-1">
                <button
                  type="button"
                  class="h-11 rounded-full bg-[var(--bg-subtle)] text-[var(--text-primary)] text-[14.5px] font-semibold border-0 am-tap"
                  :disabled="editorSubmitting"
                  @click="editorOpen = false"
                >
                  {{ t('common.cancel') }}
                </button>
                <button
                  type="submit"
                  class="h-11 rounded-full am-accent-bg text-[var(--accent-fg)] text-[14.5px] font-semibold border-0 am-tap disabled:opacity-45 shadow-xs"
                  :disabled="editorSubmitting || !editorName.trim()"
                >
                  {{
                    editorSubmitting
                      ? t('common.loading')
                      : editorMode === 'create'
                        ? t('playlist.createConfirm')
                        : t('playlist.saveConfirm')
                  }}
                </button>
              </div>
            </form>
          </div>
        </div>
      </div>
    </Transition>

    <!-- Per-Playlist Manage Bottom Sheet -->
    <Transition name="lg-modal" appear>
      <div
        v-if="managingPlaylist"
        class="fixed inset-0 z-[94] flex flex-col justify-end lg-scrim"
        @click="!deleting && (managingPlaylist = null)"
      >
        <div class="lg-sheet-slide" @click.stop>
          <div class="lg-sheet-panel rounded-t-[28px] px-4 pt-3 pb-[calc(var(--safe-bottom)+18px)] space-y-3">
            <div class="w-11 h-1.5 rounded-full bg-[var(--text-tertiary)]/55 mx-auto" />

            <div class="flex items-center gap-3 px-1 pb-2 am-hairline-b">
              <div class="w-12 h-12 rounded-[10px] overflow-hidden shadow-xs shrink-0">
                <PlaylistCover
                  :playlist-key="getPlaylistCacheKey(managingPlaylist)"
                  :cover-url="managingPlaylist.coverUrl"
                  :alt="managingPlaylist.name"
                />
              </div>
              <div class="min-w-0 flex-1">
                <div class="text-[15.5px] font-bold text-[var(--text-primary)] truncate">
                  {{ managingPlaylist.name }}
                </div>
                <div class="text-[12px] text-[var(--text-secondary)] tabular-nums mt-0.5">
                  {{ t('common.songsCount', { count: managingPlaylist.trackCount }) }}
                </div>
              </div>
              <button
                type="button"
                class="w-8 h-8 rounded-full bg-[var(--bg-subtle)] border-0 flex items-center justify-center text-[var(--text-secondary)] am-tap shrink-0"
                @click="!deleting && (managingPlaylist = null)"
              >
                <Icon :icon="iconX" class="w-4 h-4" />
              </button>
            </div>

            <div v-if="!confirmingDelete" class="rounded-[20px] bg-[var(--bg-card)] overflow-hidden divide-y divide-[var(--hairline)] shadow-xs">
              <button
                v-if="managingPlaylist.isOwner !== false"
                type="button"
                class="manage-item am-tap"
                @click="openEditFromManage"
              >
                <span>{{ t('playlist.renameBtn') }}</span>
                <Icon :icon="iconEdit" class="w-5 h-5 text-[var(--text-secondary)]" />
              </button>
              <button
                type="button"
                class="manage-item am-tap text-[#ff3b30]"
                @click="echoSystem.haptic('selection'); confirmingDelete = true"
              >
                <span class="font-semibold text-[#ff3b30]">
                  {{ managingPlaylist.isOwner === false ? t('playlist.uncollectBtn') : t('playlist.deleteBtn') }}
                </span>
                <Icon :icon="iconTrash" class="w-5 h-5 text-[#ff3b30]" />
              </button>
            </div>

            <!-- Inline Delete / Uncollect Confirmation -->
            <div v-else class="rounded-[20px] bg-[var(--bg-card)] p-4 space-y-3 shadow-xs">
              <p class="text-[13.5px] text-[var(--text-primary)] leading-relaxed m-0">
                {{
                  managingPlaylist.isOwner === false
                    ? t('playlist.uncollectConfirm', { name: managingPlaylist.name })
                    : t('playlist.deleteConfirm', { name: managingPlaylist.name })
                }}
              </p>
              <div class="grid grid-cols-2 gap-2.5">
                <button
                  type="button"
                  class="h-10 rounded-xl bg-[var(--bg-subtle)] text-[var(--text-primary)] text-[14px] font-semibold border-0 am-tap"
                  :disabled="deleting"
                  @click="confirmingDelete = false"
                >
                  {{ t('common.cancel') }}
                </button>
                <button
                  type="button"
                  class="h-10 rounded-xl bg-[#ff3b30] text-white text-[14px] font-semibold border-0 am-tap disabled:opacity-50"
                  :disabled="deleting"
                  @click="confirmDeletePlaylist"
                >
                  {{
                    deleting
                      ? t('common.loading')
                      : managingPlaylist.isOwner === false
                        ? t('playlist.uncollectBtn')
                        : t('playlist.deleteBtn')
                  }}
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>
    </Transition>
  </div>
</template>

<style scoped>
.lib-quick-card {
  position: relative;
  height: 112px;
  border-radius: 22px;
  overflow: hidden;
  cursor: pointer;
  box-shadow: 0 10px 24px rgba(15, 23, 42, 0.12), inset 0 1px 0 rgba(255, 255, 255, 0.24);
}

.dark .lib-quick-card {
  box-shadow: 0 12px 26px rgba(0, 0, 0, 0.42), inset 0 1px 0 rgba(255, 255, 255, 0.14);
}

.quick-fav {
  background: linear-gradient(145deg, #fa243c 0%, #c81d48 58%, #541028 100%);
}

.quick-recent {
  background: linear-gradient(145deg, #3456be 0%, #1e3170 58%, #0f1733 100%);
}

.quick-card-bg {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  object-fit: cover;
  transform: scale(1.1);
  filter: blur(2px) saturate(1.18);
}

.quick-card-scrim {
  position: absolute;
  inset: 0;
}

.scrim-fav {
  background: linear-gradient(180deg, rgba(250, 36, 60, 0.36) 0%, rgba(45, 10, 24, 0.80) 100%);
}

.scrim-recent {
  background: linear-gradient(180deg, rgba(52, 86, 190, 0.38) 0%, rgba(12, 18, 40, 0.82) 100%);
}

.quick-card-body {
  position: relative;
  z-index: 1;
  height: 100%;
  padding: 12px;
  display: flex;
  flex-direction: column;
}

.quick-play-btn {
  width: 32px;
  height: 32px;
  border-radius: 50%;
  border: 0;
  display: flex;
  align-items: center;
  justify-content: center;
}

.manage-item {
  width: 100%;
  height: 50px;
  padding: 0 16px;
  background: transparent;
  border: 0;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  font-size: 15px;
  font-weight: 500;
  color: var(--text-primary);
}
</style>
