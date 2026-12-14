<script setup lang="ts">
import { computed, onMounted, onUnmounted } from 'vue';
import { useRouter } from 'vue-router';
import { Icon } from '@iconify/vue';
import iconPlayerPlayFilled from '@iconify/icons-tabler/player-play-filled';
import iconPlayerTrackNext from '@iconify/icons-tabler/player-track-next';
import iconHeart from '@iconify/icons-tabler/heart';
import iconHeartFilled from '@iconify/icons-tabler/heart-filled';
import iconPlaylistAdd from '@iconify/icons-tabler/playlist-add';
import iconMessageCircle from '@iconify/icons-tabler/message-circle';
import iconWand from '@iconify/icons-tabler/wand';
import iconUser from '@iconify/icons-tabler/user';
import iconDisc from '@iconify/icons-tabler/disc';
import iconDownload from '@iconify/icons-tabler/download';
import iconCopy from '@iconify/icons-tabler/copy';
import iconTrash from '@iconify/icons-tabler/trash';
import iconSparkles from '@iconify/icons-tabler/sparkles';
import iconPhoto from '@iconify/icons-tabler/photo';
import iconWaveSine from '@iconify/icons-tabler/wave-sine';
import iconDevices from '@iconify/icons-tabler/devices';
import iconSend from '@iconify/icons-tabler/send';
import { openAlbumFromSong, openArtistProfileFromSong } from '@/services/playback/artistNavigation';
import { useConnectStore } from '@/services/sync/meluneConnectService';
import { usePlayerStore } from '@/stores/player';
import { usePlaylistsStore } from '@/stores/playlists';
import { usePluginsStore } from '@/stores/plugins';
import { useUiStore } from '@/stores/ui';
import { useI18n } from '@/i18n';
import { echoSystem } from '@/native/echoSystem';
import { useDesktopStore } from './desktopState';
import { useDesktopDownloadStore } from './desktopDownloadStore';

const router = useRouter();
const player = usePlayerStore();
const playlistsStore = usePlaylistsStore();
const plugins = usePluginsStore();
const ui = useUiStore();
const desktop = useDesktopStore();
const desktopDownloads = useDesktopDownloadStore();
const connect = useConnectStore();
const { t } = useI18n();

const canPushNextToRemote = computed(
  () => Boolean(!isBatch.value && plugins.hasDeviceConnectCapability && connect.isHostOnline && connect.activeRemoteHost),
);

const canWirelessSendLocal = computed(
  () =>
    Boolean(
      !isBatch.value &&
        song.value?.localFilePath &&
        plugins.hasDeviceConnectCapability &&
        connect.isHostOnline &&
        connect.activeRemoteHost,
    ),
);

async function pushSongNextToRemote() {
  if (!song.value || !connect.activeRemoteHost) return;
  const s = song.value;
  const targetName = connect.activeRemoteHost.deviceName;
  close();
  const ok = await connect.pushSongNextToRemoteHost(s);
  ui.showToast(ok ? `已推送《${s.title}》到「${targetName}」下一首播放` : connect.lastActionError || '推送失敗');
}

async function wirelessSendLocalToRemote() {
  if (!song.value?.localFilePath || !connect.activeRemoteHost) return;
  const s = song.value;
  close();
  ui.showToast(`正在無線傳歌「${s.title}」…`);
  const res = await connect.sendLocalTrackToActiveHost({
    filePath: s.localFilePath!,
    fileName: s.localFileName || `${s.title}.flac`,
    autoPlay: true,
  });
  ui.showToast(res.message, 3200);
}

const song = computed(() => desktop.contextMenu.song);
const selectedSongs = computed(() => desktop.contextMenu.songs);
const isBatch = computed(() => selectedSongs.value.length > 1);
const playlistCtx = computed(() => desktop.contextMenu.playlistContext);

const isFav = computed(() =>
  Boolean(song.value?.hash && player.favoriteHashes.has(song.value.hash.toLowerCase())),
);

const canRemoveFromPlaylist = computed(() => {
  if (!playlistCtx.value?.isOwner || !playlistCtx.value?.listId) return false;
  if (isBatch.value) return selectedSongs.value.some((s) => Boolean(s.fileId));
  return Boolean(song.value?.fileId);
});

const menuStyle = computed(() => {
  const vw = typeof window !== 'undefined' ? window.innerWidth : 1280;
  const vh = typeof window !== 'undefined' ? window.innerHeight : 800;
  const menuW = 224;
  const estimatedH = isBatch.value ? 186 : canRemoveFromPlaylist.value ? 444 : 406;
  const left = Math.max(12, Math.min(desktop.contextMenu.x, vw - menuW - 12));
  const top = Math.max(12, Math.min(desktop.contextMenu.y, vh - estimatedH - 12));
  return { left: `${left}px`, top: `${top}px`, width: `${menuW}px` };
});

function close() {
  desktop.closeContextMenu();
}

function playNow() {
  if (!song.value) return;
  void player.playSong(song.value);
  close();
}

function playNext() {
  for (const s of [...selectedSongs.value].reverse()) {
    player.addToQueueNext(s);
  }
  ui.showToast(t('desktop.ctx.playNext'));
  close();
}

function toggleFav() {
  if (!song.value) return;
  void player.toggleFavorite(song.value);
  close();
}

function addToPlaylist() {
  if (selectedSongs.value.length === 0) return;
  ui.openAddToPlaylist(selectedSongs.value);
  close();
}

async function removeFromPlaylist() {
  const targets = (isBatch.value ? selectedSongs.value : song.value ? [song.value] : []).filter((s) => Boolean(s.fileId));
  const ctx = playlistCtx.value;
  if (!targets.length || !ctx?.isOwner || !ctx.listId) return;
  close();
  try {
    const removed = await playlistsStore.removeSongsFromPlaylist(
      { id: ctx.listId, listId: ctx.listId, isFavorite: ctx.isFavorite, globalCollectionId: ctx.globalCollectionId },
      targets,
    );
    if (removed > 0) {
      if (ctx.onTracksRemoved) {
        ctx.onTracksRemoved(targets);
      } else {
        for (const tSong of targets) ctx.onTrackRemoved?.(tSong);
      }
      ui.showToast(t('playlist.removedToast', { count: removed }));
    }
  } catch (e: any) {
    ui.showToast(e?.message || t('playlist.actionFailed'));
  }
}

function openComments() {
  if (!song.value) return;
  desktop.openCommentsForSong(song.value);
  close();
}

function openUnblock() {
  if (!song.value) return;
  ui.unblockModalSong = song.value;
  close();
}

function goArtist() {
  if (!song.value) return;
  void openArtistProfileFromSong(song.value, router, ui, {
    resolving: t('artist.resolving'),
    notFound: t('artist.notFound'),
  });
  close();
}

function goAlbum() {
  if (!song.value) return;
  void openAlbumFromSong(song.value, router, ui);
  close();
}

function openSimilarFromContext() {
  const target = song.value;
  close();
  if (!target) return;
  desktop.openSimilarForSong(target);
}

function openLyricPoster() {
  const target = song.value;
  close();
  if (!target) return;
  ui.lyricPosterSong = target;
}

function openTrackDiagnostics() {
  close();
  desktop.openDiagnosticsModal();
}

function triggerDownload() {
  if (!song.value) return;
  void desktopDownloads.enqueueSongs(selectedSongs.value);
  close();
}

function copyTitle() {
  if (!song.value) return;
  void echoSystem.copyToClipboard(`${song.value.title} - ${song.value.artist}`);
  ui.showToast(t('song.copiedMeta'));
  close();
}

function onGlobalMouseDown(e: MouseEvent) {
  if (!desktop.contextMenu.open) return;
  const target = e.target as HTMLElement | null;
  if (!target?.closest('[data-desktop-context-menu]')) {
    close();
  }
}

onMounted(() => {
  window.addEventListener('mousedown', onGlobalMouseDown);
  window.addEventListener('scroll', close, true);
});

onUnmounted(() => {
  window.removeEventListener('mousedown', onGlobalMouseDown);
  window.removeEventListener('scroll', close, true);
});
</script>

<template>
  <Transition name="dt-popover">
    <div
      v-if="desktop.contextMenu.open && song"
      data-desktop-context-menu
      class="dt-popover fixed z-[140] rounded-[16px] p-1.5 select-none"
      :style="menuStyle"
      @contextmenu.prevent
    >
      <div class="px-2.5 py-1.5 border-b border-[var(--hairline)] mb-1">
        <div class="text-[12px] font-semibold text-[var(--text-primary)] truncate">
          {{ isBatch ? t('desktop.ctx.selectedCount', { count: selectedSongs.length }) : song.title }}
        </div>
        <div v-if="!isBatch" class="text-[11px] text-[var(--text-tertiary)] truncate">
          {{ song.artist }}
        </div>
      </div>

      <button
        v-if="!isBatch"
        type="button"
        class="w-full h-8 px-2.5 rounded-lg border-0 bg-transparent hover:bg-[var(--dt-hover-row)] flex items-center gap-2.5 text-[12.5px] font-medium text-[var(--text-primary)] cursor-pointer transition-colors"
        @click="playNow"
      >
        <Icon :icon="iconPlayerPlayFilled" class="w-4 h-4 am-accent-text" />
        <span>{{ t('desktop.ctx.playNow') }}</span>
      </button>

      <button
        type="button"
        class="w-full h-8 px-2.5 rounded-lg border-0 bg-transparent hover:bg-[var(--dt-hover-row)] flex items-center gap-2.5 text-[12.5px] font-medium text-[var(--text-primary)] cursor-pointer transition-colors"
        @click="playNext"
      >
        <Icon :icon="iconPlayerTrackNext" class="w-4 h-4 text-[var(--text-secondary)]" />
        <span>{{ t('desktop.ctx.playNext') }}</span>
      </button>

      <button
        v-if="canPushNextToRemote"
        type="button"
        class="w-full h-8 px-2.5 rounded-lg border-0 bg-transparent hover:bg-[var(--dt-hover-row)] flex items-center gap-2.5 text-[12.5px] font-medium text-[var(--text-primary)] cursor-pointer transition-colors"
        data-desktop-ctx-push-next-remote
        @click="pushSongNextToRemote"
      >
        <Icon :icon="iconDevices" class="w-4 h-4 am-accent-text shrink-0" />
        <span class="truncate">推給「{{ connect.activeRemoteHost?.deviceName }}」下一首</span>
      </button>

      <button
        v-if="canWirelessSendLocal"
        type="button"
        class="w-full h-8 px-2.5 rounded-lg border-0 bg-transparent hover:bg-[var(--dt-hover-row)] flex items-center gap-2.5 text-[12.5px] font-medium text-[var(--text-primary)] cursor-pointer transition-colors"
        data-desktop-ctx-wireless-send
        @click="wirelessSendLocalToRemote"
      >
        <Icon :icon="iconSend" class="w-4 h-4 am-accent-text shrink-0" />
        <span class="truncate">無線傳歌至「{{ connect.activeRemoteHost?.deviceName }}」</span>
      </button>

      <button
        v-if="!isBatch"
        type="button"
        class="w-full h-8 px-2.5 rounded-lg border-0 bg-transparent hover:bg-[var(--dt-hover-row)] flex items-center gap-2.5 text-[12.5px] font-medium text-[var(--text-primary)] cursor-pointer transition-colors"
        @click="toggleFav"
      >
        <Icon :icon="isFav ? iconHeartFilled : iconHeart" class="w-4 h-4" :class="isFav ? 'text-[#ff2d55]' : 'text-[var(--text-secondary)]'" />
        <span>{{ isFav ? t('desktop.dock.unlike') : t('desktop.dock.like') }}</span>
      </button>

      <button
        type="button"
        class="w-full h-8 px-2.5 rounded-lg border-0 bg-transparent hover:bg-[var(--dt-hover-row)] flex items-center gap-2.5 text-[12.5px] font-medium text-[var(--text-primary)] cursor-pointer transition-colors"
        @click="addToPlaylist"
      >
        <Icon :icon="iconPlaylistAdd" class="w-4 h-4 text-[var(--text-secondary)]" />
        <span>{{ t('desktop.ctx.addToPlaylist') }}</span>
      </button>

      <div class="my-1 border-t border-[var(--hairline)]" />

      <button
        v-if="!isBatch"
        type="button"
        class="w-full h-8 px-2.5 rounded-lg border-0 bg-transparent hover:bg-[var(--dt-hover-row)] flex items-center gap-2.5 text-[12.5px] font-medium text-[var(--text-primary)] cursor-pointer transition-colors"
        @click="openComments"
      >
        <Icon :icon="iconMessageCircle" class="w-4 h-4 text-[var(--text-secondary)]" />
        <span>{{ t('desktop.ctx.comments') }}</span>
      </button>

      <button
        v-if="!isBatch"
        type="button"
        class="w-full h-8 px-2.5 rounded-lg border-0 bg-transparent hover:bg-[var(--dt-hover-row)] flex items-center gap-2.5 text-[12.5px] font-medium text-[var(--text-primary)] cursor-pointer transition-colors"
        @click="openUnblock"
      >
        <Icon :icon="iconWand" class="w-4 h-4 text-[var(--text-secondary)]" />
        <span>{{ t('desktop.ctx.unblock') }}</span>
      </button>

      <button
        v-if="!isBatch"
        type="button"
        class="w-full h-8 px-2.5 rounded-lg border-0 bg-transparent hover:bg-[var(--dt-hover-row)] flex items-center gap-2.5 text-[12.5px] font-medium text-[var(--text-primary)] cursor-pointer transition-colors"
        @click="openSimilarFromContext"
      >
        <Icon :icon="iconSparkles" class="w-4 h-4 text-[var(--text-secondary)]" />
        <span>{{ t('desktop.ctx.playSimilar') }}</span>
      </button>

      <button
        v-if="!isBatch"
        type="button"
        class="w-full h-8 px-2.5 rounded-lg border-0 bg-transparent hover:bg-[var(--dt-hover-row)] flex items-center gap-2.5 text-[12.5px] font-medium text-[var(--text-primary)] cursor-pointer transition-colors"
        @click="openLyricPoster"
      >
        <Icon :icon="iconPhoto" class="w-4 h-4 text-[var(--text-secondary)]" />
        <span>{{ t('desktop.stage.lyricPoster') }}</span>
      </button>

      <button
        v-if="!isBatch"
        type="button"
        class="w-full h-8 px-2.5 rounded-lg border-0 bg-transparent hover:bg-[var(--dt-hover-row)] flex items-center gap-2.5 text-[12.5px] font-medium text-[var(--text-primary)] cursor-pointer transition-colors"
        @click="openTrackDiagnostics"
      >
        <Icon :icon="iconWaveSine" class="w-4 h-4 text-[var(--text-secondary)]" />
        <span>音軌規格與 DSP 診斷</span>
      </button>

      <button
        v-if="!isBatch"
        type="button"
        class="w-full h-8 px-2.5 rounded-lg border-0 bg-transparent hover:bg-[var(--dt-hover-row)] flex items-center gap-2.5 text-[12.5px] font-medium text-[var(--text-primary)] cursor-pointer transition-colors"
        @click="goArtist"
      >
        <Icon :icon="iconUser" class="w-4 h-4 text-[var(--text-secondary)]" />
        <span>{{ t('desktop.ctx.openArtist') }}</span>
      </button>

      <button
        v-if="!isBatch && song.albumId"
        type="button"
        class="w-full h-8 px-2.5 rounded-lg border-0 bg-transparent hover:bg-[var(--dt-hover-row)] flex items-center gap-2.5 text-[12.5px] font-medium text-[var(--text-primary)] cursor-pointer transition-colors"
        @click="goAlbum"
      >
        <Icon :icon="iconDisc" class="w-4 h-4 text-[var(--text-secondary)]" />
        <span>{{ t('desktop.ctx.openAlbum') }}</span>
      </button>

      <button
        v-if="plugins.hasDesktopDownloadCapability"
        type="button"
        class="w-full h-8 px-2.5 rounded-lg border-0 bg-transparent hover:bg-[var(--dt-hover-row)] flex items-center gap-2.5 text-[12.5px] font-medium text-[var(--text-primary)] cursor-pointer transition-colors"
        data-desktop-ctx-download
        @click="triggerDownload"
      >
        <Icon :icon="iconDownload" class="w-4 h-4 text-[var(--text-secondary)]" />
        <span>{{ isBatch ? `${t('desktop.ctx.download')} (${selectedSongs.length})` : t('desktop.ctx.download') }}</span>
      </button>

      <button
        v-if="!isBatch"
        type="button"
        class="w-full h-8 px-2.5 rounded-lg border-0 bg-transparent hover:bg-[var(--dt-hover-row)] flex items-center gap-2.5 text-[12.5px] font-medium text-[var(--text-primary)] cursor-pointer transition-colors"
        @click="copyTitle"
      >
        <Icon :icon="iconCopy" class="w-4 h-4 text-[var(--text-secondary)]" />
        <span>{{ t('desktop.ctx.copyInfo') }}</span>
      </button>

      <button
        v-if="canRemoveFromPlaylist"
        type="button"
        class="w-full h-8 px-2.5 rounded-lg border-0 bg-transparent hover:bg-[#e5484d]/12 flex items-center gap-2.5 text-[12.5px] font-medium text-[#e5484d] cursor-pointer transition-colors mt-0.5"
        @click="removeFromPlaylist"
      >
        <Icon :icon="iconTrash" class="w-4 h-4" />
        <span>{{ isBatch ? `${t('desktop.ctx.removeFromPlaylist')} (${selectedSongs.length})` : t('desktop.ctx.removeFromPlaylist') }}</span>
      </button>
    </div>
  </Transition>
</template>
