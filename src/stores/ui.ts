import { defineStore } from 'pinia';
import { computed, ref, watch } from 'vue';
import type { SafeAreaInsets } from '@/native/echoSystem';
import type { PlaylistActionContext, Song, SongArtistRef } from '@/types/music';
import type { ReleaseUpdateInfo } from '@/services/update/updateService';
import type { DeviceFormFactor, UiFormFactorOverride } from '@/platform/runtime';
import { echoSystem } from '@/native/echoSystem';

export const useUiStore = defineStore('ui', () => {
  const nowPlayingOpen = ref(false);
  /** 迷你播放器矩形（迷你→全屏展開轉場起點，v2.8.2 定版）。 */
  const miniPlayerRect = ref<{ left: number; top: number; width: number; height: number } | null>(null);
  const nowPlayingMode = ref<'cover' | 'lyrics' | 'queue'>('cover');
  /** Explicit user-triggered true-fullscreen landscape playback mode (defaults OFF -> phone stays locked portrait). */
  const nowPlayingLandscape = ref(false);
  /** Optional one-shot landscape stage override requested when launching preview from a plugin. */
  const requestedLandscapeStage = ref<'studio' | 'mosaic' | 'coverflow' | null>(null);
  /** Plugin-unlocked full-screen portrait infinite cover mosaic wall (`melune-folia`). */
  const portraitCoverWallOpen = ref(false);
  const portraitCoverWallTab = ref<'playlists' | 'albums' | 'artists' | 'queue'>('albums');
  const audioEffectSheetOpen = ref(false);
  const connectSheetOpen = ref(false);
  const accountSheetOpen = ref(false);
  const accountSheetTab = ref<'profile' | 'plugins' | 'settings'>('profile');
  const loginModalOpen = ref(false);
  const actionSheetSong = ref<Song | null>(null);
  const actionSheetContext = ref<PlaylistActionContext | null>(null);
  const addToPlaylistSongs = ref<Song[] | null>(null);
  const unblockModalSong = ref<Song | null>(null);
  const lyricPosterSong = ref<Song | null>(null);
  const commentsSheetSong = ref<Song | null>(null);
  const commentsSheetTab = ref<'details' | 'comments'>('comments');
  const artistPickerCandidates = ref<SongArtistRef[] | null>(null);
  const updateReleaseInfo = ref<ReleaseUpdateInfo | null>(null);
  const availableUpdateVersion = ref('');
  const complianceModalOpen = ref(false);
  const complianceAccepted = ref(false);
  /** Detected native device form factor reported by Android LaunchFlags (defaults to 'phone'). */
  const detectedFormFactor = ref<DeviceFormFactor>('phone');
  /** Pending confirmation target when switching to Car / TV on non-matching hardware (prevents phone lockout). */
  const pendingFormFactorConfirm = ref<'car' | 'tv' | null>(null);
  /** Active 12-second auto-revert countdown after confirming a manual Car / TV switch on phone/tablet. */
  const formFactorRevertSeconds = ref(0);
  const formFactorRevertFrom = ref<UiFormFactorOverride>('auto');
  let formFactorRevertTimer: ReturnType<typeof setInterval> | null = null;
  let formFactorRevertCallback: ((restoreMode: UiFormFactorOverride) => void) | null = null;
  /** When true (e.g. playlist batch selection), AppShell smoothly hides MiniPlayer & TabBar for a bottom takeover dock. */
  const batchDockActive = ref(false);
  let batchExitHandler: (() => void) | null = null;
  /** Incrementing counter to smoothly replay the moonlit brand splash from Settings -> About. */
  const splashReplaySeq = ref(0);

  const toastMessage = ref('');
  let toastTimer: ReturnType<typeof setTimeout> | null = null;

  const insets = ref<SafeAreaInsets>({ top: 0, bottom: 0, left: 0, right: 0, imeBottom: 0 });

  const hasModalOverlay = computed(() =>
    Boolean(
      nowPlayingOpen.value ||
        audioEffectSheetOpen.value ||
        connectSheetOpen.value ||
        accountSheetOpen.value ||
        loginModalOpen.value ||
        actionSheetSong.value ||
        addToPlaylistSongs.value?.length ||
        unblockModalSong.value ||
        lyricPosterSong.value ||
        commentsSheetSong.value ||
        artistPickerCandidates.value ||
        updateReleaseInfo.value ||
        portraitCoverWallOpen.value ||
        complianceModalOpen.value ||
        Boolean(pendingFormFactorConfirm.value),
    ),
  );

  function applyInsetsToCss(val: SafeAreaInsets) {
    if (typeof document === 'undefined') return;
    const root = document.documentElement;
    root.style.setProperty('--safe-top', `${Math.max(0, val.top)}px`);
    root.style.setProperty('--safe-bottom', `${Math.max(0, val.bottom)}px`);
    root.style.setProperty('--safe-left', `${Math.max(0, val.left)}px`);
    root.style.setProperty('--safe-right', `${Math.max(0, val.right)}px`);
    root.style.setProperty('--ime-height', `${Math.max(0, val.imeBottom)}px`);
  }

  async function initSystemInsets() {
    const initial = await echoSystem.getInsets();
    insets.value = initial;
    applyInsetsToCss(initial);
    await echoSystem.onInsetsChange((next) => {
      insets.value = next;
      applyInsetsToCss(next);
    });
  }

  function showToast(msg: string, durationMs = 2400) {
    toastMessage.value = msg;
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      toastMessage.value = '';
    }, durationMs);
  }

  function openAccountSheet(tab: 'profile' | 'plugins' | 'settings' = 'profile') {
    echoSystem.haptic('light');
    accountSheetTab.value = tab;
    accountSheetOpen.value = true;
  }

  function openConnectSheet() {
    echoSystem.haptic('light');
    connectSheetOpen.value = true;
  }

  function openNowPlaying(mode: 'cover' | 'lyrics' | 'queue' = 'cover') {
    echoSystem.haptic('light');
    nowPlayingMode.value = mode;
    nowPlayingOpen.value = true;
  }

  function setNowPlayingLandscape(enabled: boolean) {
    const next = Boolean(enabled) && nowPlayingOpen.value;
    if (!next) {
      requestedLandscapeStage.value = null;
    }
    if (nowPlayingLandscape.value === next) {
      if (!next && !nowPlayingOpen.value) void echoSystem.setScreenOrientation('portrait');
      return;
    }
    echoSystem.haptic('selection');
    nowPlayingLandscape.value = next;
    // When NowPlaying is open, NowPlayingSheet choreographs native fluid curtain -> rotation -> GPU settle -> unveil.
    if (!nowPlayingOpen.value) {
      void echoSystem.setScreenOrientation('portrait', { useCurtain: true, autoDismissMs: 320 });
    }
  }

  function openNowPlayingLandscape(stageId?: 'studio' | 'mosaic' | 'coverflow') {
    portraitCoverWallOpen.value = false;
    requestedLandscapeStage.value = stageId ?? null;
    nowPlayingMode.value = 'cover';
    nowPlayingOpen.value = true;
    setNowPlayingLandscape(true);
  }

  function openPortraitCoverWall(tab: 'playlists' | 'albums' | 'artists' | 'queue' = 'albums') {
    echoSystem.haptic('light');
    portraitCoverWallTab.value = tab;
    portraitCoverWallOpen.value = true;
  }

  watch(
    nowPlayingOpen,
    (open) => {
      if (!open && nowPlayingLandscape.value) {
        nowPlayingLandscape.value = false;
        requestedLandscapeStage.value = null;
        void echoSystem.setScreenOrientation('portrait', { useCurtain: true, autoDismissMs: 320 });
      }
    },
    { flush: 'sync' },
  );

  function openSongComments(song: Song, tab: 'details' | 'comments' = 'comments') {
    echoSystem.haptic('light');
    commentsSheetTab.value = tab;
    commentsSheetSong.value = song;
  }

  function openSongActions(song: Song, context: PlaylistActionContext | null = null) {
    echoSystem.haptic('light');
    actionSheetContext.value = context;
    actionSheetSong.value = song;
  }

  function closeSongActions() {
    actionSheetSong.value = null;
    actionSheetContext.value = null;
  }

  function openAddToPlaylist(songOrSongs: Song | Song[]) {
    const list = Array.isArray(songOrSongs) ? songOrSongs.filter(Boolean) : [songOrSongs];
    if (!list.length) return;
    echoSystem.haptic('light');
    addToPlaylistSongs.value = list;
  }

  function setBatchDock(active: boolean, onExit?: (() => void) | null) {
    batchDockActive.value = active;
    batchExitHandler = active ? (onExit ?? null) : null;
  }

  function replaySplash() {
    echoSystem.haptic('light');
    accountSheetOpen.value = false;
    splashReplaySeq.value += 1;
  }

  function clearFormFactorRevertTimer() {
    if (formFactorRevertTimer) {
      clearInterval(formFactorRevertTimer);
      formFactorRevertTimer = null;
    }
    formFactorRevertSeconds.value = 0;
    formFactorRevertCallback = null;
  }

  function startFormFactorRevertCountdown(
    previousMode: UiFormFactorOverride,
    onRevert: (restoreMode: UiFormFactorOverride) => void,
    seconds = 12,
  ) {
    clearFormFactorRevertTimer();
    formFactorRevertFrom.value = previousMode === 'car' || previousMode === 'tv' ? 'auto' : previousMode;
    formFactorRevertSeconds.value = Math.max(3, Math.round(seconds));
    formFactorRevertCallback = onRevert;
    formFactorRevertTimer = setInterval(() => {
      if (formFactorRevertSeconds.value <= 1) {
        const cb = formFactorRevertCallback;
        const restore = formFactorRevertFrom.value;
        clearFormFactorRevertTimer();
        cb?.(restore);
      } else {
        formFactorRevertSeconds.value -= 1;
      }
    }, 1000);
  }

  function confirmKeepFormFactor() {
    echoSystem.haptic('success');
    clearFormFactorRevertTimer();
  }

  function revertFormFactorNow() {
    echoSystem.haptic('selection');
    const cb = formFactorRevertCallback;
    const restore = formFactorRevertFrom.value;
    clearFormFactorRevertTimer();
    cb?.(restore);
  }

  function closeTopOverlay(): boolean {
    if (pendingFormFactorConfirm.value) {
      pendingFormFactorConfirm.value = null;
      return true;
    }
    if (complianceModalOpen.value) {
      return true;
    }
    if (addToPlaylistSongs.value?.length) {
      addToPlaylistSongs.value = null;
      return true;
    }
    if (artistPickerCandidates.value) {
      artistPickerCandidates.value = null;
      return true;
    }
    if (updateReleaseInfo.value) {
      updateReleaseInfo.value = null;
      return true;
    }
    if (lyricPosterSong.value) {
      lyricPosterSong.value = null;
      return true;
    }
    if (commentsSheetSong.value) {
      commentsSheetSong.value = null;
      return true;
    }
    if (unblockModalSong.value) {
      unblockModalSong.value = null;
      return true;
    }
    if (actionSheetSong.value) {
      closeSongActions();
      return true;
    }
    if (connectSheetOpen.value) {
      connectSheetOpen.value = false;
      return true;
    }
    if (audioEffectSheetOpen.value) {
      audioEffectSheetOpen.value = false;
      return true;
    }
    if (loginModalOpen.value) {
      loginModalOpen.value = false;
      return true;
    }
    if (accountSheetOpen.value) {
      accountSheetOpen.value = false;
      return true;
    }
    if (portraitCoverWallOpen.value) {
      portraitCoverWallOpen.value = false;
      return true;
    }
    if (nowPlayingLandscape.value) {
      setNowPlayingLandscape(false);
      return true;
    }
    if (nowPlayingOpen.value) {
      nowPlayingOpen.value = false;
      return true;
    }
    if (batchDockActive.value) {
      const handler = batchExitHandler;
      setBatchDock(false);
      handler?.();
      return true;
    }
    return false;
  }

  return {
    nowPlayingOpen,
    miniPlayerRect,
    nowPlayingMode,
    nowPlayingLandscape,
    requestedLandscapeStage,
    portraitCoverWallOpen,
    portraitCoverWallTab,
    audioEffectSheetOpen,
    connectSheetOpen,
    accountSheetOpen,
    accountSheetTab,
    loginModalOpen,
    actionSheetSong,
    actionSheetContext,
    addToPlaylistSongs,
    unblockModalSong,
    lyricPosterSong,
    commentsSheetSong,
    commentsSheetTab,
    artistPickerCandidates,
    updateReleaseInfo,
    availableUpdateVersion,
    complianceModalOpen,
    complianceAccepted,
    detectedFormFactor,
    pendingFormFactorConfirm,
    formFactorRevertSeconds,
    formFactorRevertFrom,
    clearFormFactorRevertTimer,
    startFormFactorRevertCountdown,
    confirmKeepFormFactor,
    revertFormFactorNow,
    batchDockActive,
    splashReplaySeq,
    hasModalOverlay,
    toastMessage,
    insets,
    initSystemInsets,
    showToast,
    openAccountSheet,
    openConnectSheet,
    openNowPlaying,
    setNowPlayingLandscape,
    openNowPlayingLandscape,
    openPortraitCoverWall,
    openSongComments,
    openSongActions,
    closeSongActions,
    openAddToPlaylist,
    setBatchDock,
    replaySplash,
    closeTopOverlay,
  };
});
