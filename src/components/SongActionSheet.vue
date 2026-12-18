<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { useRouter } from 'vue-router';
import { Icon } from '@iconify/vue';
import iconPlayerTrackNext from '@iconify/icons-tabler/player-track-next';
import iconHeart from '@iconify/icons-tabler/heart';
import iconHeartFilled from '@iconify/icons-tabler/heart-filled';
import iconSparkles from '@iconify/icons-tabler/sparkles';
import iconCopy from '@iconify/icons-tabler/copy';
import iconPlayerPlay from '@iconify/icons-tabler/player-play';
import iconMoon from '@iconify/icons-tabler/moon';
import iconPhoto from '@iconify/icons-tabler/photo';
import iconGauge from '@iconify/icons-tabler/gauge';
import iconX from '@iconify/icons-tabler/x';
import iconMusic from '@iconify/icons-tabler/music';
import iconUser from '@iconify/icons-tabler/user';
import iconDisc from '@iconify/icons-tabler/disc';
import iconMessageCircle from '@iconify/icons-tabler/message-circle';
import iconPlaylistAdd from '@iconify/icons-tabler/playlist-add';
import iconTrash from '@iconify/icons-tabler/trash';
import iconDownload from '@iconify/icons-tabler/download';
import iconClock from '@iconify/icons-tabler/clock';
import iconSun from '@iconify/icons-tabler/sun';
import iconChevronRight from '@iconify/icons-tabler/chevron-right';
import iconDevices from '@iconify/icons-tabler/devices';
import iconEyeOff from '@iconify/icons-tabler/eye-off';
import iconFolderOff from '@iconify/icons-tabler/folder-off';
import iconTag from '@iconify/icons-tabler/tag';
import iconMovie from '@iconify/icons-tabler/movie';
import type { SleepTimerMode } from '@/types/music';
import { usePlayerStore } from '@/stores/player';
import { usePlaylistsStore } from '@/stores/playlists';
import { usePluginsStore } from '@/stores/plugins';
import { useSettingsStore, type KeepScreenOnMode } from '@/stores/settings';
import { useUiStore } from '@/stores/ui';
import { useConnectStore } from '@/services/sync/meluneConnectService';
import { useI18n, type I18nKey } from '@/i18n';
import { getLocalFileUri, isLocalSong, visibleCoverUrlFor } from '@/services/playback/localOfflineGuard';
import ItunesMetaSheet from './ItunesMetaSheet.vue';
import { formatArtistDisplayName } from '@/services/itunes/itunesClient';
import { getItunesMetaOverride } from '@/services/itunes/itunesMeta';
import { folderOfPath, isHiddenTrack, normalizeLibraryPath, songKeyOf } from '@/utils/libraryManagement';
import { useDraggableSheet } from '@/composables/useDraggableSheet';
import { openAlbumFromSong, openArtistProfileFromSong } from '@/services/playback/artistNavigation';
import { echoSystem, motionCoverNative } from '@/native/echoSystem';
import { useAnimatedArtworkFetch } from '@/composables/useAnimatedArtworkFetch';
import {
  animatedArtworkVersion,
  ensureAnimatedArtworkLoaded,
  getAnimatedArtworkRecord,
} from '@/services/animatedArtwork/animatedArtwork';

const router = useRouter();
const player = usePlayerStore();
const playlistsStore = usePlaylistsStore();
const plugins = usePluginsStore();
const settings = useSettingsStore();
const ui = useUiStore();
const connect = useConnectStore();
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

const canPushNextToRemote = computed(
  () => Boolean(plugins.hasDeviceConnectCapability && connect.isHostOnline && connect.activeRemoteHost),
);

async function pushSongNextToRemote() {
  if (!song.value || !connect.activeRemoteHost) return;
  const s = song.value;
  const targetName = connect.activeRemoteHost.deviceName;
  echoSystem.haptic('medium');
  close();
  const ok = await connect.pushSongNextToRemoteHost(s);
  ui.showToast(ok ? `已推送《${s.title}》到「${targetName}」下一首播放` : connect.lastActionError || '推送失敗');
}

const song = computed(() => ui.actionSheetSong);
const playlistCtx = computed(() => ui.actionSheetContext);
const canRemoveFromPlaylist = computed(() =>
  Boolean(playlistCtx.value?.isOwner && playlistCtx.value.listId && song.value?.fileId),
);
const isFav = computed(() => Boolean(song.value?.hash && player.favoriteHashes.has(song.value.hash.toLowerCase())));
const isCurrentPlayingSong = computed(() => {
  const s = song.value;
  const cur = player.currentSong;
  if (!s || !cur) return false;
  if (s.id && cur.id && s.id === cur.id) return true;
  return Boolean(s.hash && cur.hash && s.hash.toLowerCase() === cur.hash.toLowerCase());
});
const songOffsetKey = computed(() => {
  const s = song.value;
  return s ? (s.hash ? s.hash.toLowerCase() : s.id) : '';
});
const currentLyricOffsetMs = computed(() => settings.getLyricOffset(songOffsetKey.value));
const lyricOffsetBadge = computed(() => {
  const ms = currentLyricOffsetMs.value;
  if (ms === 0) return '0.0s';
  const sec = (ms / 1000).toFixed(1);
  return ms > 0 ? `提前 +${sec}s` : `延後 ${sec}s`;
});

function nudgeLyricOffset(deltaMs: number) {
  const key = songOffsetKey.value;
  if (!key) return;
  echoSystem.haptic('selection');
  settings.adjustLyricOffset(key, deltaMs);
}

function resetLyricOffset() {
  const key = songOffsetKey.value;
  if (!key) return;
  echoSystem.haptic('light');
  settings.resetLyricOffset(key);
  ui.showToast(t('np.lyricOffsetReset'));
}

const dragSheet = useDraggableSheet({
  onDismiss: () => {
    ui.closeSongActions();
  },
});

watch(song, (next) => {
  if (next) dragSheet.reset();
});

const speedOptions = [0.75, 1, 1.25, 1.5];

const sleepOptions = computed<Array<{ id: SleepTimerMode; label: string }>>(() => [
  { id: 'off', label: t('song.sleepOff') },
  { id: '15', label: t('song.sleep15') },
  { id: '30', label: t('song.sleep30') },
  { id: '60', label: t('song.sleep60') },
  { id: 'track', label: t('song.sleepTrack') },
]);

const keepScreenOptions = computed<Array<{ id: KeepScreenOnMode; label: string }>>(() => [
  { id: 'off', label: t('settings.keepScreenOnOff') },
  { id: 'lyrics', label: t('settings.keepScreenOnLyrics') },
  { id: 'both', label: t('settings.keepScreenOnBoth') },
]);

function selectKeepScreenOnMode(mode: KeepScreenOnMode) {
  echoSystem.haptic('selection');
  settings.keepScreenOnMode = mode;
}

function close() {
  ui.closeSongActions();
}

// ---- v2.8.1 iTunes 補齊資料 / 套用高解析封面 ----
const itunesMetaTarget = ref<import('@/types/music').Song | null>(null);
const itunesMetaMode = ref<'meta' | 'cover'>('meta');
const displayCoverUrl = computed(() => {
  const s = song.value;
  if (!s) return '';
  return (
    getItunesMetaOverride(s)?.coverDataUrl ||
    visibleCoverUrlFor(s, settings.localOfflineModeEnabled)
  );
});
function openItunesMeta(mode: 'meta' | 'cover') {
  if (!song.value) return;
  echoSystem.haptic('light');
  itunesMetaTarget.value = song.value;
  itunesMetaMode.value = mode;
  close();
}

// ---- v2.8.1 第 19 條：抓 Apple Music 動態封面 ----
// 本地歌曲才顯示；已有本地動態影片或已抓過則顯示重新抓取。
// 只在使用者主動點擊時連線，抓到後存 App 快取、播放讀本地檔。
void ensureAnimatedArtworkLoaded();
const { fetchingArtwork, fetchAnimatedArtworkFor } = useAnimatedArtworkFetch();
const showFetchArtwork = computed(() => {
  const s = song.value;
  return Boolean(
    settings.animatedArtworkEnabled &&
      motionCoverNative.isSupported() &&
      s &&
      isLocalSong(s) &&
      s.artist &&
      s.album,
  );
});
const fetchArtworkLabel = computed(() => {
  void animatedArtworkVersion.value;
  const s = song.value;
  if (fetchingArtwork.value) return t('animatedArtwork.fetching');
  const hasArtwork = Boolean(
    s?.motionCover || (s && getAnimatedArtworkRecord(s.artist, s.album)),
  );
  return hasArtwork ? t('animatedArtwork.refetch') : t('animatedArtwork.fetch');
});
async function onFetchArtwork() {
  const s = song.value;
  if (!s) return;
  echoSystem.haptic('light');
  close();
  await fetchAnimatedArtworkFor(s.artist, s.album);
}

function openAddToPlaylist() {
  if (!song.value) return;
  const s = song.value;
  close();
  ui.openAddToPlaylist(s);
}

async function removeFromCurrentPlaylist() {
  const s = song.value;
  const ctx = playlistCtx.value;
  if (!s || !ctx?.isOwner || !ctx.listId || !s.fileId) return;
  echoSystem.haptic('medium');
  close();
  try {
    const removed = await playlistsStore.removeSongsFromPlaylist(
      { id: ctx.listId, listId: ctx.listId, isFavorite: ctx.isFavorite },
      [s],
    );
    if (removed > 0) {
      ctx.onTrackRemoved?.(s);
      ui.showToast(t('playlist.removedToast', { count: removed }));
    } else {
      ui.showToast(t('playlist.actionFailed'));
    }
  } catch (e: any) {
    ui.showToast(e?.message || t('playlist.actionFailed'), 3000);
  }
}

function playNow() {
  if (!song.value) return;
  const s = song.value;
  close();
  void player.playSong(s);
}

function playNext() {
  if (!song.value) return;
  player.addToQueueNext(song.value);
  close();
}

function addToQueueEnd() {
  if (!song.value) return;
  player.addToQueueEnd(song.value);
  close();
}

function toggleFav() {
  if (!song.value) return;
  const s = song.value;
  close();
  void player.toggleFavorite(s);
}

function openPoster() {
  if (!song.value) return;
  const s = song.value;
  close();
  ui.lyricPosterSong = s;
}

function openUnblock() {
  if (!song.value) return;
  const s = song.value;
  close();
  ui.unblockModalSong = s;
}

async function downloadCurrentSong() {
  if (!song.value || !plugins.hasMediaDownloader) return;
  const s = song.value;
  echoSystem.haptic('light');
  close();
  await plugins.enqueueMediaDownload([s]);
}

function openComments() {
  if (!song.value) return;
  const s = song.value;
  close();
  ui.openSongComments(s, 'comments');
}

async function openArtist() {
  if (!song.value) return;
  const s = song.value;
  close();
  await openArtistProfileFromSong(s, router, ui, {
    resolving: t('artist.resolving'),
    notFound: t('artist.notFound'),
  });
}

async function openAlbum() {
  if (!song.value) return;
  const s = song.value;
  close();
  await openAlbumFromSong(s, router, ui, t('album.empty'));
}

async function copyTitle() {
  if (!song.value) return;
  echoSystem.haptic('light');
  await echoSystem.copyToClipboard(`${song.value.title} - ${song.value.artist}`);
  close();
  ui.showToast(t('song.copiedMeta'));
}

// ---- v2.6 local library actions (hide song/folder, external tag editor) ----
const isLocal = computed(() => isLocalSong(song.value));
const localUri = computed(() => getLocalFileUri(song.value));

/**
 * Folder identity for hiding: the relative folder path attached when the
 * song was queued from the library panel, else the folder of a real file
 * path. A MediaStore content:// URI carries no folder, so hiding by folder
 * is unavailable for those songs (hiding the song itself still works).
 */
const localFolderKey = computed(() => {
  const s = song.value;
  if (!s) return '';
  const rel = normalizeLibraryPath(String((s as { relativePath?: string }).relativePath ?? ''));
  if (rel) return rel;
  const uri = localUri.value;
  if (uri.startsWith('/') || /^file:/i.test(uri) || /^[a-zA-Z]:[\\/]/.test(uri)) {
    return folderOfPath(uri);
  }
  return '';
});

function queueKeysForSong(): Set<string> {
  const s = song.value;
  const keys = new Set<string>();
  if (!s) return keys;
  for (const candidate of [songKeyOf(s), s.id, s.hash?.toLowerCase(), s.localFilePath, s.resolvedUrl]) {
    const clean = String(candidate ?? '').trim();
    if (clean) keys.add(clean);
  }
  return keys;
}

function hideCurrentSong() {
  const s = song.value;
  if (!s || !isLocal.value) return;
  const key = songKeyOf(s);
  if (!key) return;
  echoSystem.haptic('medium');
  settings.hideSong(key);
  player.removeSongsFromQueueByKeys(queueKeysForSong());
  close();
  ui.showToast(tt('libraryV26.hiddenSongToast', '已隱藏《{title}》', { title: s.title }));
}

function hideCurrentFolder() {
  const s = song.value;
  const folder = localFolderKey.value;
  if (!s || !isLocal.value || !folder) return;
  echoSystem.haptic('medium');
  settings.hideFolder(folder);
  const keys = queueKeysForSong();
  for (const queued of player.queue) {
    const rel = normalizeLibraryPath(
      String((queued as { relativePath?: string }).relativePath ?? ''),
    ).toLowerCase();
    const target = normalizeLibraryPath(folder).toLowerCase();
    if (
      (rel && (rel === target || rel.startsWith(`${target}/`))) ||
      isHiddenTrack(queued, { folders: [folder] })
    ) {
      keys.add(songKeyOf(queued));
      if (queued.id) keys.add(queued.id);
      if (queued.localFilePath) keys.add(queued.localFilePath);
    }
  }
  player.removeSongsFromQueueByKeys(keys);
  close();
  ui.showToast(tt('libraryV26.hiddenFolderToast', '已隱藏資料夾「{folder}」', { folder }));
}

const MIME_BY_EXT: Record<string, string> = {
  mp3: 'audio/mpeg',
  flac: 'audio/flac',
  m4a: 'audio/mp4',
  aac: 'audio/aac',
  ogg: 'audio/ogg',
  opus: 'audio/opus',
  wav: 'audio/wav',
  aiff: 'audio/aiff',
  aif: 'audio/aiff',
  alac: 'audio/mp4',
  dsf: 'audio/x-dsf',
  dff: 'audio/x-dff',
};

async function openExternalTagEditor() {
  const s = song.value;
  const uri = localUri.value;
  if (!s || !isLocal.value || !uri) return;
  echoSystem.haptic('light');
  close();
  const ext = String(s.localFileName ?? uri)
    .split('.')
    .pop()
    ?.toLowerCase() ?? '';
  try {
    const res = await echoSystem.openExternalTagEditor(uri, MIME_BY_EXT[ext]);
    if (!res?.ok) {
      ui.showToast(
        res?.error || tt('libraryV26.tagEditorFailed', '無法開啟外部標籤編輯器'),
        3600,
      );
    }
  } catch (e: any) {
    ui.showToast(e?.message || tt('libraryV26.tagEditorFailed', '無法開啟外部標籤編輯器'), 3600);
  }
}
</script>

<template>
  <Transition name="lg-modal" appear>
    <div v-if="song" class="fixed inset-0 z-[80] flex flex-col justify-end lg-scrim" @click="close">
      <div class="lg-sheet-slide" @click.stop>
        <div
          :ref="dragSheet.setSheetEl"
          class="lg-sheet-panel rounded-t-[28px] px-4 pt-2 pb-[calc(var(--safe-bottom)+18px)] space-y-3 max-h-[78vh] flex flex-col overflow-hidden"
          :style="dragSheet.sheetStyle.value"
          data-song-action-sheet
        >
          <!-- Drag Handle -->
          <div
            class="pt-1 pb-1.5 touch-none shrink-0"
            @touchstart="dragSheet.onHandleTouchStart"
            @touchmove="dragSheet.onHandleTouchMove"
            @touchend="dragSheet.onHandleTouchEnd"
            @touchcancel="dragSheet.onHandleTouchEnd"
          >
            <div class="w-11 h-1.5 rounded-full bg-[var(--text-tertiary)]/55 mx-auto" />
          </div>

          <div class="flex-1 am-scroll space-y-3 pb-1">
            <!-- Refined Track Hero Header -->
            <div class="flex items-center gap-3 px-1 pb-2.5 am-hairline-b">
              <div class="w-14 h-14 rounded-[13px] overflow-hidden bg-[var(--bg-subtle)] border border-[var(--hairline)] shrink-0 shadow-sm flex items-center justify-center">
                <img v-if="displayCoverUrl" :src="displayCoverUrl" class="w-full h-full object-cover" alt="" />
                <Icon v-else :icon="iconMusic" class="w-6 h-6 text-[var(--text-tertiary)]" />
              </div>
              <div class="min-w-0 flex-1">
                <div class="flex items-center gap-1.5">
                  <span class="text-[16px] font-bold truncate text-[var(--text-primary)]">{{ player.displayTextOf(song.title) }}</span>
                  <span
                    v-if="song.hashFlac"
                    class="px-1.5 py-0.5 rounded-[5px] bg-[var(--bg-subtle)] text-[9px] font-bold text-[var(--text-secondary)] shrink-0"
                  >
                    {{ t('song.lossless') }}
                  </span>
                </div>
                <div class="text-[13px] truncate text-[var(--text-secondary)] mt-0.5">
                  {{ formatArtistDisplayName(player.displayTextOf(song.artist), song.artistEnglishName) }}<template v-if="song.album"> · {{ player.displayTextOf(song.album) }}</template><template v-if="song.releaseDate"> · {{ song.releaseDate }}</template>
                </div>
              </div>
              <button
                type="button"
                class="w-8 h-8 rounded-full bg-[var(--bg-subtle)] border-0 flex items-center justify-center text-[var(--text-secondary)] am-tap shrink-0"
                :aria-label="t('common.close')"
                @click="close"
              >
                <Icon :icon="iconX" class="w-4 h-4" />
              </button>
            </div>

            <!-- 4-Tile Quick Action Grid (zero-overflow single-line labels!) -->
            <div class="grid grid-cols-4 gap-2">
              <button type="button" class="quick-tile am-tap" @click="playNext">
                <span class="quick-tile-icon bg-[#5856d6]/12 text-[#5856d6]">
                  <Icon :icon="iconPlayerTrackNext" class="w-5 h-5" />
                </span>
                <span class="quick-tile-label">{{ t('song.playNext') }}</span>
              </button>

              <button type="button" class="quick-tile am-tap" @click="toggleFav">
                <span
                  class="quick-tile-icon"
                  :class="isFav ? 'am-accent-bg text-[var(--accent-fg)]' : 'bg-[#ff375f]/12 text-[#ff375f]'"
                >
                  <Icon :icon="isFav ? iconHeartFilled : iconHeart" class="w-5 h-5" />
                </span>
                <span class="quick-tile-label">{{ isFav ? t('song.favorited') : t('song.favorite') }}</span>
              </button>

              <button type="button" class="quick-tile am-tap" @click="openPoster">
                <span class="quick-tile-icon bg-[#ff9500]/14 text-[#e08200]">
                  <Icon :icon="iconPhoto" class="w-5 h-5" />
                </span>
                <span class="quick-tile-label">{{ t('song.poster') }}</span>
              </button>

              <button type="button" class="quick-tile am-tap" @click="openUnblock">
                <span class="quick-tile-icon bg-[#34c759]/14 text-[#2fb350]">
                  <Icon :icon="iconSparkles" class="w-5 h-5" />
                </span>
                <span class="quick-tile-label">{{ t('song.unblock') }}</span>
              </button>

              <button
                v-if="plugins.hasMediaDownloader"
                type="button"
                class="quick-tile am-tap"
                data-song-action-download
                @click="downloadCurrentSong"
              >
                <span class="quick-tile-icon bg-[#0ea5e9]/14 text-[#0284c7]">
                  <Icon :icon="iconDownload" class="w-5 h-5" />
                </span>
                <span class="quick-tile-label">{{ t('song.download') }}</span>
              </button>
            </div>

            <!-- Playback Speed + Sleep Timer Dual Controls Card -->
            <div class="rounded-[20px] bg-[var(--bg-card)] border border-[var(--hairline)] px-4 py-3.5 shadow-xs space-y-3.5">
              <!-- Speed Row (Clean 0.75x / 1.0x / 1.25x / 1.5x — ZERO overflow!) -->
              <div>
                <div class="flex items-center justify-between mb-2">
                  <div class="flex items-center gap-2 text-[13px] font-semibold text-[var(--text-primary)]">
                    <span class="sas-row-icon bg-[#007aff]/12 text-[#007aff]">
                      <Icon :icon="iconGauge" class="w-3.5 h-3.5" />
                    </span>
                    <span>{{ t('song.speed') }}</span>
                  </div>
                  <span class="text-[12px] font-semibold am-accent-text tabular-nums">{{ player.playbackSpeed }}x</span>
                </div>
                <div class="grid grid-cols-4 gap-1.5">
                  <button
                    v-for="spd in speedOptions"
                    :key="spd"
                    type="button"
                    class="h-8 px-1 rounded-xl text-[12px] font-semibold border-0 am-tap transition-colors tabular-nums truncate"
                    :class="
                      player.playbackSpeed === spd
                        ? 'am-accent-bg text-[var(--accent-fg)] shadow-xs'
                        : 'bg-[var(--bg-subtle)] text-[var(--text-primary)]'
                    "
                    @click="player.setPlaybackSpeed(spd)"
                  >
                    {{ spd === 1 ? t('song.speedNormal') : `${spd}x` }}
                  </button>
                </div>
              </div>

              <div class="am-hairline-t pt-3">
                <div class="flex items-center justify-between mb-2">
                  <div class="flex items-center gap-2 text-[13px] font-semibold text-[var(--text-primary)]">
                    <span class="sas-row-icon bg-[#5856d6]/12 text-[#5856d6]">
                      <Icon :icon="iconMoon" class="w-3.5 h-3.5" />
                    </span>
                    <span>{{ t('song.sleepTimer') }}</span>
                  </div>
                  <span v-if="player.sleepTimerBadge" class="text-[12px] font-semibold am-accent-text tabular-nums">
                    {{ player.sleepTimerBadge }}
                  </span>
                </div>
                <div class="grid grid-cols-5 gap-1.5">
                  <button
                    v-for="opt in sleepOptions"
                    :key="opt.id"
                    type="button"
                    class="h-8 px-1 rounded-xl text-[11px] font-semibold border-0 am-tap transition-colors truncate"
                    :class="
                      player.sleepTimerMode === opt.id
                        ? 'am-accent-bg text-[var(--accent-fg)] shadow-xs'
                        : 'bg-[var(--bg-subtle)] text-[var(--text-primary)]'
                    "
                    @click="player.setSleepTimer(opt.id)"
                  >
                    {{ opt.label }}
                  </button>
                </div>
              </div>

              <div class="am-hairline-t pt-3" data-song-action-keep-screen>
                <div class="flex items-center justify-between mb-2">
                  <div class="flex items-center gap-2 text-[13px] font-semibold text-[var(--text-primary)]">
                    <span class="sas-row-icon bg-[#ff9500]/14 text-[#e08200]">
                      <Icon :icon="iconSun" class="w-3.5 h-3.5" />
                    </span>
                    <span>{{ t('song.keepScreenOn') }}</span>
                  </div>
                  <span v-if="settings.keepScreenOnMode !== 'off'" class="text-[11.5px] font-semibold am-accent-text">
                    {{ keepScreenOptions.find((o) => o.id === settings.keepScreenOnMode)?.label }}
                  </span>
                </div>
                <div class="grid grid-cols-3 gap-1.5">
                  <button
                    v-for="opt in keepScreenOptions"
                    :key="opt.id"
                    type="button"
                    class="h-8 px-1.5 rounded-xl text-[11.5px] font-semibold border-0 am-tap transition-colors truncate"
                    :class="
                      settings.keepScreenOnMode === opt.id
                        ? 'am-accent-bg text-[var(--accent-fg)] shadow-xs'
                        : 'bg-[var(--bg-subtle)] text-[var(--text-primary)]'
                    "
                    :data-keep-screen-opt="opt.id"
                    @click="selectKeepScreenOnMode(opt.id)"
                  >
                    {{ opt.label }}
                  </button>
                </div>
              </div>
            </div>

            <!-- Discover & Playlist Management Actions (Apple Settings Squircle Badges) -->
            <div class="rounded-[20px] bg-[var(--bg-card)] border border-[var(--hairline)] overflow-hidden divide-y divide-[var(--hairline)] shadow-xs">
              <button
                v-if="canPushNextToRemote"
                type="button"
                class="sheet-item am-tap"
                data-song-action-push-next-remote
                @click="pushSongNextToRemote"
              >
                <span class="flex items-center gap-2.5 min-w-0">
                  <span class="sas-row-icon bg-[#34c759]/14 text-[#2fb350]">
                    <Icon :icon="iconDevices" class="w-4 h-4" />
                  </span>
                  <span class="truncate font-semibold">推送到「{{ connect.activeRemoteHost?.deviceName }}」下一首</span>
                </span>
                <Icon :icon="iconChevronRight" class="w-4 h-4 text-[var(--text-tertiary)] shrink-0" />
              </button>
              <button type="button" class="sheet-item am-tap" data-song-action-queue-end @click="addToQueueEnd">
                <span class="flex items-center gap-2.5 min-w-0">
                  <span class="sas-row-icon bg-[#5856d6]/12 text-[#5856d6]">
                    <Icon :icon="iconPlayerTrackNext" class="w-4 h-4" />
                  </span>
                  <span class="truncate">{{ t('song.addToQueueEnd') }}</span>
                </span>
                <Icon :icon="iconChevronRight" class="w-4 h-4 text-[var(--text-tertiary)] shrink-0" />
              </button>
              <button type="button" class="sheet-item am-tap" @click="openAddToPlaylist">
                <span class="flex items-center gap-2.5 min-w-0">
                  <span class="sas-row-icon bg-[#ff2d55]/12 text-[#ff2d55]">
                    <Icon :icon="iconPlaylistAdd" class="w-4 h-4" />
                  </span>
                  <span class="truncate font-semibold am-accent-text">{{ t('song.addToPlaylist') }}</span>
                </span>
                <Icon :icon="iconChevronRight" class="w-4 h-4 text-[var(--text-tertiary)] shrink-0" />
              </button>
              <button type="button" class="sheet-item am-tap" @click="openComments">
                <span class="flex items-center gap-2.5 min-w-0">
                  <span class="sas-row-icon bg-[#0ea5e9]/12 text-[#0284c7]">
                    <Icon :icon="iconMessageCircle" class="w-4 h-4" />
                  </span>
                  <span class="truncate">{{ t('song.viewComments') }}</span>
                </span>
                <Icon :icon="iconChevronRight" class="w-4 h-4 text-[var(--text-tertiary)] shrink-0" />
              </button>
              <button type="button" class="sheet-item am-tap" @click="openArtist">
                <span class="flex items-center gap-2.5 min-w-0">
                  <span class="sas-row-icon bg-[#af52de]/12 text-[#af52de]">
                    <Icon :icon="iconUser" class="w-4 h-4" />
                  </span>
                  <span class="truncate">{{ t('song.viewArtist') }}</span>
                </span>
                <Icon :icon="iconChevronRight" class="w-4 h-4 text-[var(--text-tertiary)] shrink-0" />
              </button>
              <button v-if="song.album || song.albumId" type="button" class="sheet-item am-tap" @click="openAlbum">
                <span class="flex items-center gap-2.5 min-w-0">
                  <span class="sas-row-icon bg-[#ff9500]/12 text-[#e08200]">
                    <Icon :icon="iconDisc" class="w-4 h-4" />
                  </span>
                  <span class="truncate">{{ t('song.viewAlbum') }}</span>
                </span>
                <Icon :icon="iconChevronRight" class="w-4 h-4 text-[var(--text-tertiary)] shrink-0" />
              </button>
              <button type="button" class="sheet-item am-tap" @click="playNow">
                <span class="flex items-center gap-2.5 min-w-0">
                  <span class="sas-row-icon bg-[#34c759]/12 text-[#2fb350]">
                    <Icon :icon="iconPlayerPlay" class="w-4 h-4" />
                  </span>
                  <span class="truncate">{{ t('song.playNow') }}</span>
                </span>
                <Icon :icon="iconChevronRight" class="w-4 h-4 text-[var(--text-tertiary)] shrink-0" />
              </button>
              <button type="button" class="sheet-item am-tap" @click="copyTitle">
                <span class="flex items-center gap-2.5 min-w-0">
                  <span class="sas-row-icon bg-[#64748b]/12 text-[#64748b]">
                    <Icon :icon="iconCopy" class="w-4 h-4" />
                  </span>
                  <span class="truncate">{{ t('song.copyMeta') }}</span>
                </span>
                <Icon :icon="iconChevronRight" class="w-4 h-4 text-[var(--text-tertiary)] shrink-0" />
              </button>
              <button
                v-if="settings.itunesEnabled"
                type="button"
                class="sheet-item am-tap"
                data-song-action-itunes-meta
                @click="openItunesMeta('meta')"
              >
                <span class="flex items-center gap-2.5 min-w-0">
                  <span class="sas-row-icon bg-[#fa2d48]/12 text-[#fa2d48]">
                    <Icon :icon="iconSparkles" class="w-4 h-4" />
                  </span>
                  <span class="truncate">{{ t('itunes.completeMeta') }}</span>
                </span>
                <Icon :icon="iconChevronRight" class="w-4 h-4 text-[var(--text-tertiary)] shrink-0" />
              </button>
              <button
                v-if="settings.itunesEnabled"
                type="button"
                class="sheet-item am-tap"
                data-song-action-itunes-cover
                @click="openItunesMeta('cover')"
              >
                <span class="flex items-center gap-2.5 min-w-0">
                  <span class="sas-row-icon bg-[#fa2d48]/12 text-[#fa2d48]">
                    <Icon :icon="iconPhoto" class="w-4 h-4" />
                  </span>
                  <span class="truncate">{{ t('itunes.applyCover') }}</span>
                </span>
                <Icon :icon="iconChevronRight" class="w-4 h-4 text-[var(--text-tertiary)] shrink-0" />
              </button>
              <button
                v-if="showFetchArtwork"
                type="button"
                class="sheet-item am-tap disabled:opacity-50"
                :disabled="fetchingArtwork"
                data-song-action-animated-artwork
                @click="onFetchArtwork"
              >
                <span class="flex items-center gap-2.5 min-w-0">
                  <span class="sas-row-icon bg-[#fa2d48]/12 text-[#fa2d48]">
                    <Icon :icon="iconMovie" class="w-4 h-4" />
                  </span>
                  <span class="truncate">{{ fetchArtworkLabel }}</span>
                </span>
                <Icon :icon="iconChevronRight" class="w-4 h-4 text-[var(--text-tertiary)] shrink-0" />
              </button>
            </div>

            <!-- v2.6 Local Library Actions (local tracks only) -->
            <div
              v-if="isLocal"
              class="rounded-[20px] bg-[var(--bg-card)] border border-[var(--hairline)] overflow-hidden divide-y divide-[var(--hairline)] shadow-xs"
              data-song-action-library
            >
              <button type="button" class="sheet-item am-tap" data-song-action-hide-song @click="hideCurrentSong">
                <span class="flex items-center gap-2.5 min-w-0">
                  <span class="sas-row-icon bg-[#64748b]/12 text-[#64748b]">
                    <Icon :icon="iconEyeOff" class="w-4 h-4" />
                  </span>
                  <span class="truncate">{{ tt('libraryV26.hideSong', '隱藏歌曲') }}</span>
                </span>
                <Icon :icon="iconChevronRight" class="w-4 h-4 text-[var(--text-tertiary)] shrink-0" />
              </button>
              <button
                type="button"
                class="sheet-item am-tap disabled:opacity-45"
                :disabled="!localFolderKey"
                data-song-action-hide-folder
                @click="hideCurrentFolder"
              >
                <span class="flex items-center gap-2.5 min-w-0">
                  <span class="sas-row-icon bg-[#64748b]/12 text-[#64748b]">
                    <Icon :icon="iconFolderOff" class="w-4 h-4" />
                  </span>
                  <span class="min-w-0">
                    <span class="block truncate">{{ tt('libraryV26.hideFolder', '隱藏資料夾') }}</span>
                    <span v-if="localFolderKey" class="block truncate text-[11px] text-[var(--text-secondary)]">
                      {{ localFolderKey }}
                    </span>
                    <span v-else class="block truncate text-[11px] text-[var(--text-secondary)]">
                      {{ tt('libraryV26.hideFolderUnavailable', '此歌曲沒有可辨識的資料夾路徑') }}
                    </span>
                  </span>
                </span>
                <Icon :icon="iconChevronRight" class="w-4 h-4 text-[var(--text-tertiary)] shrink-0" />
              </button>
              <button
                type="button"
                class="sheet-item am-tap disabled:opacity-45"
                :disabled="!localUri"
                data-song-action-tag-editor
                @click="openExternalTagEditor"
              >
                <span class="flex items-center gap-2.5 min-w-0">
                  <span class="sas-row-icon bg-[#0d9488]/12 text-[#0d9488]">
                    <Icon :icon="iconTag" class="w-4 h-4" />
                  </span>
                  <span class="truncate">{{ tt('libraryV26.externalTagEditor', '外部標籤編輯器') }}</span>
                </span>
                <Icon :icon="iconChevronRight" class="w-4 h-4 text-[var(--text-tertiary)] shrink-0" />
              </button>
            </div>
            <div
              v-else
              class="rounded-[20px] bg-[var(--bg-card)] border border-[var(--hairline)] px-4 py-3 shadow-xs"
              data-song-action-library-disabled
            >
              <div class="flex items-center gap-2.5 opacity-55">
                <span class="sas-row-icon bg-[#64748b]/12 text-[#64748b]">
                  <Icon :icon="iconEyeOff" class="w-4 h-4" />
                </span>
                <span class="text-[13px] text-[var(--text-secondary)] leading-snug">
                  {{
                    tt(
                      'libraryV26.localOnlyActions',
                      '隱藏歌曲、隱藏資料夾與外部標籤編輯器僅適用於本地檔案。',
                    )
                  }}
                </span>
              </div>
            </div>

            <!-- Context-Aware Remove From Current Self-Created Playlist -->
            <div
              v-if="canRemoveFromPlaylist"
              class="rounded-[20px] bg-[var(--bg-card)] border border-[var(--hairline)] overflow-hidden shadow-xs"
            >
              <button
                type="button"
                class="sheet-item am-tap text-[#ff3b30]"
                @click="removeFromCurrentPlaylist"
              >
                <span class="flex items-center gap-2.5 min-w-0">
                  <span class="sas-row-icon bg-[#ff3b30]/12 text-[#ff3b30]">
                    <Icon :icon="iconTrash" class="w-4 h-4" />
                  </span>
                  <span class="truncate font-semibold text-[#ff3b30]">{{ t('song.removeFromPlaylist') }}</span>
                </span>
                <Icon :icon="iconChevronRight" class="w-4 h-4 text-[#ff3b30]/60 shrink-0" />
              </button>
            </div>

            <!-- Tucked Lyric Timing Offset Adjuster (Current Playing Song Only) -->
            <div
              v-if="isCurrentPlayingSong"
              data-action-lyric-offset
              class="rounded-[20px] bg-[var(--bg-card)] border border-[var(--hairline)] px-4 py-3.5 shadow-xs space-y-2.5"
            >
              <div class="flex items-center justify-between gap-2">
                <div class="flex items-center gap-2 text-[13px] font-semibold text-[var(--text-primary)]">
                  <span class="sas-row-icon bg-[#0ea5e9]/12 text-[#0284c7]">
                    <Icon :icon="iconClock" class="w-3.5 h-3.5" />
                  </span>
                  <span>{{ t('np.lyricOffset') }}</span>
                </div>
                <span
                  class="text-[12px] font-semibold tabular-nums"
                  :class="currentLyricOffsetMs !== 0 ? 'am-accent-text' : 'text-[var(--text-secondary)]'"
                >
                  {{ lyricOffsetBadge }}
                </span>
              </div>
              <div class="grid grid-cols-5 gap-1.5">
                <button
                  type="button"
                  class="h-8 rounded-xl bg-[var(--bg-subtle)] text-[11.5px] font-semibold text-[var(--text-primary)] border-0 tabular-nums am-tap"
                  @click="nudgeLyricOffset(-1000)"
                >
                  -1s
                </button>
                <button
                  type="button"
                  class="h-8 rounded-xl bg-[var(--bg-subtle)] text-[11.5px] font-semibold text-[var(--text-primary)] border-0 tabular-nums am-tap"
                  @click="nudgeLyricOffset(-500)"
                >
                  -0.5s
                </button>
                <button
                  type="button"
                  class="h-8 rounded-xl text-[11.5px] font-semibold border-0 am-tap"
                  :class="
                    currentLyricOffsetMs !== 0
                      ? 'am-accent-bg text-[var(--accent-fg)] shadow-xs'
                      : 'bg-[var(--bg-subtle)] text-[var(--text-secondary)]'
                  "
                  @click="resetLyricOffset"
                >
                  歸零
                </button>
                <button
                  type="button"
                  class="h-8 rounded-xl bg-[var(--bg-subtle)] text-[11.5px] font-semibold text-[var(--text-primary)] border-0 tabular-nums am-tap"
                  @click="nudgeLyricOffset(500)"
                >
                  +0.5s
                </button>
                <button
                  type="button"
                  class="h-8 rounded-xl bg-[var(--bg-subtle)] text-[11.5px] font-semibold text-[var(--text-primary)] border-0 tabular-nums am-tap"
                  @click="nudgeLyricOffset(1000)"
                >
                  +1s
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  </Transition>
  <ItunesMetaSheet
    :song="itunesMetaTarget"
    :mode="itunesMetaMode"
    @close="itunesMetaTarget = null"
  />
</template>

<style scoped>
.quick-tile {
  border: 0.5px solid var(--hairline);
  border-radius: 18px;
  background: var(--bg-card);
  padding: 11px 4px;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 6px;
  box-shadow: 0 2px 8px rgba(15, 23, 42, 0.04);
  min-width: 0;
}

.quick-tile-icon {
  width: 38px;
  height: 38px;
  border-radius: 12px;
  display: flex;
  align-items: center;
  justify-content: center;
}

.quick-tile-label {
  font-size: 11.5px;
  font-weight: 600;
  color: var(--text-primary);
  max-width: 100%;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.sas-row-icon {
  width: 28px;
  height: 28px;
  border-radius: 8px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}

.sheet-item {
  width: 100%;
  height: 49px;
  padding: 0 14px;
  background: transparent;
  border: 0;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  font-size: 14.5px;
  font-weight: 500;
  color: var(--text-primary);
}
</style>
