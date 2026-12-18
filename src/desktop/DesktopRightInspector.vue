<script setup lang="ts">
import { computed, onUnmounted, ref, watch } from 'vue';
import { isHiResSpec } from '@/services/playback/hiResBadge';
import { useRouter } from 'vue-router';
import { Icon } from '@iconify/vue';
import iconX from '@iconify/icons-tabler/x';
import iconTrash from '@iconify/icons-tabler/trash';
import iconGripVertical from '@iconify/icons-tabler/grip-vertical';
import iconThumbUp from '@iconify/icons-tabler/thumb-up';
import iconMusic from '@iconify/icons-tabler/music';
import iconMessageQuote from '@iconify/icons-tabler/blockquote';
import iconSearch from '@iconify/icons-tabler/search';
import iconCurrentLocation from '@iconify/icons-tabler/current-location';
import iconRefresh from '@iconify/icons-tabler/refresh';
import iconMessage from '@iconify/icons-tabler/message';
import iconSend from '@iconify/icons-tabler/send';
import iconSparkles from '@iconify/icons-tabler/sparkles';
import iconPlayerPlayFilled from '@iconify/icons-tabler/player-play-filled';
import iconPlayerTrackNext from '@iconify/icons-tabler/player-track-next';
import iconArrowsMaximize from '@iconify/icons-tabler/arrows-maximize';
import iconHeart from '@iconify/icons-tabler/heart';
import iconHeartFilled from '@iconify/icons-tabler/heart-filled';
import iconPhoto from '@iconify/icons-tabler/photo';
import type { Song, SongComment } from '@/types/music';
import { kugouApi } from '@/services/kugou/kugouEngine';
import { formatCommentTime, parseFloorReplyContent, replaceKugouEmoticons } from '@/utils/commentFormat';
import { openAlbumFromSong, openArtistProfileFromSong } from '@/services/playback/artistNavigation';
import { useAccountsStore } from '@/stores/accounts';
import { usePlayerStore } from '@/stores/player';
import { useSettingsStore } from '@/stores/settings';
import { useUiStore } from '@/stores/ui';
import { useI18n } from '@/i18n';
import KrcLyricsView from '@/components/KrcLyricsView.vue';
import QueueRulesPanel from '@/components/QueueRulesPanel.vue';
import DesktopSegmentedGlider from './components/DesktopSegmentedGlider.vue';
import { useDesktopStore, type DesktopInspectorTab } from './desktopState';
import { useDesktopVirtualList } from './useDesktopVirtualList';
import { computePointerReorderTarget } from './useDesktopQueueReorder';

const QUEUE_ROW_HEIGHT = 54;

const router = useRouter();
const accounts = useAccountsStore();
const player = usePlayerStore();
const settings = useSettingsStore();
const ui = useUiStore();
const desktop = useDesktopStore();
const { t } = useI18n();

const tabs = computed<Array<{ id: DesktopInspectorTab; label: string }>>(() => [
  { id: 'lyrics', label: t('desktop.inspector.tabLyrics') },
  { id: 'queue', label: t('desktop.inspector.tabQueue') },
  { id: 'comments', label: t('desktop.inspector.tabComments') },
  { id: 'similar', label: t('desktop.inspector.tabSimilar') },
]);

const currentTrackQualityBadge = computed(() => {
  const s = player.currentSong;
  if (!s) return '';
  const spec = player.activeAudioSpec;
  if (spec?.codec) {
    const codec = spec.codec.toUpperCase();
    if (codec.startsWith('DSD')) return codec;
    if (isHiResSpec(spec)) return 'Hi-Res';
    if (codec === 'FLAC' || codec === 'WAV' || codec === 'ALAC') return codec;
    if ((spec.bitrateKbps || 0) >= 280) return '320k';
    return codec;
  }
  const q = s.resolvedQuality || settings.quality;
  if (q === 'high') return 'Hi-Res';
  if (q === 'flac') return 'FLAC';
  if (q === '320') return '320k';
  return 'HQ';
});

const currentTrackKey = computed(() => {
  const s = player.currentSong;
  return s ? (s.hash ? s.hash.toLowerCase() : s.id) : '';
});

const currentLyricOffsetMs = computed(() => settings.getLyricOffset(currentTrackKey.value));
const formattedOffset = computed(() => {
  const sec = currentLyricOffsetMs.value / 1000;
  if (Math.abs(sec) < 0.05) return '0.0s';
  return `${sec > 0 ? '+' : ''}${sec.toFixed(1)}s`;
});

// ==================== TAB 2: VIRTUALIZED POINTER-DRAG QUEUE ====================
const queueScrollRef = ref<HTMLElement | null>(null);
const queueFilter = ref('');

const filteredQueueEntries = computed(() => {
  const q = queueFilter.value.trim().toLowerCase();
  const list = player.queue;
  const out: Array<{ song: Song; queueIndex: number }> = [];
  for (let i = 0; i < list.length; i += 1) {
    const song = list[i];
    if (!q || song.title.toLowerCase().includes(q) || song.artist.toLowerCase().includes(q)) {
      out.push({ song, queueIndex: i });
    }
  }
  return out;
});

const isFilteringQueue = computed(() => queueFilter.value.trim().length > 0);

const queueVirtual = useDesktopVirtualList({
  items: filteredQueueEntries,
  itemHeight: QUEUE_ROW_HEIGHT,
  overscan: 8,
  containerRef: queueScrollRef,
});

function locateCurrentInQueue() {
  const idx = filteredQueueEntries.value.findIndex((e) => e.queueIndex === player.currentIndex);
  if (idx >= 0) {
    queueVirtual.scrollToIndex(idx, 'center', true);
  }
}

watch(
  () => [desktop.inspectorOpen, desktop.inspectorTab] as const,
  ([open, tab]) => {
    if (open && tab === 'queue') {
      queueVirtual.syncMetrics();
    }
  },
);

// Smooth 175Hz Pointer-Event Queue Reorder (works reliably under Tauri WebView2!)
const draggingState = ref<{
  active: boolean;
  fromIndex: number;
  targetIndex: number;
  indicatorSlot: number;
  song: Song | null;
  ghostLeft: number;
  ghostTop: number;
  ghostWidth: number;
}>({
  active: false,
  fromIndex: -1,
  targetIndex: -1,
  indicatorSlot: -1,
  song: null,
  ghostLeft: 0,
  ghostTop: 0,
  ghostWidth: 320,
});

let dragPendingFrom = -1;
let dragPendingSong: Song | null = null;
let dragStartY = 0;
let dragRowOffsetY = 24;
let dragContainerLeft = 0;
let dragContainerWidth = 320;
let autoScrollRaf = 0;
let lastPointerY = 0;

function stopQueueAutoScroll() {
  if (autoScrollRaf) {
    cancelAnimationFrame(autoScrollRaf);
    autoScrollRaf = 0;
  }
}

function updateDragGeometry(clientY: number) {
  const scroller = queueScrollRef.value;
  if (!scroller) return;
  const rect = scroller.getBoundingClientRect();
  const res = computePointerReorderTarget({
    fromIndex: dragPendingFrom,
    pointerY: clientY,
    containerTop: rect.top,
    scrollTop: scroller.scrollTop,
    rowHeight: QUEUE_ROW_HEIGHT,
    totalCount: player.queue.length,
  });
  draggingState.value = {
    active: true,
    fromIndex: dragPendingFrom,
    targetIndex: res.targetIndex,
    indicatorSlot: res.indicatorSlot,
    song: dragPendingSong,
    ghostLeft: dragContainerLeft,
    ghostTop: Math.max(rect.top - 10, Math.min(rect.bottom - QUEUE_ROW_HEIGHT + 10, clientY - dragRowOffsetY)),
    ghostWidth: dragContainerWidth,
  };
}

function stepQueueAutoScroll() {
  autoScrollRaf = 0;
  if (!draggingState.value.active || !queueScrollRef.value) return;
  const scroller = queueScrollRef.value;
  const rect = scroller.getBoundingClientRect();
  let delta = 0;
  const edge = 46;
  if (lastPointerY < rect.top + edge) {
    delta = -Math.max(4, Math.round(((rect.top + edge - lastPointerY) / edge) * 14));
  } else if (lastPointerY > rect.bottom - edge) {
    delta = Math.max(4, Math.round(((lastPointerY - (rect.bottom - edge)) / edge) * 14));
  }
  if (delta !== 0) {
    scroller.scrollTop += delta;
    updateDragGeometry(lastPointerY);
    autoScrollRaf = requestAnimationFrame(stepQueueAutoScroll);
  }
}

function onQueueHandlePointerDown(queueIndex: number, song: Song, e: PointerEvent) {
  if (isFilteringQueue.value || (e.button !== 0 && e.pointerType === 'mouse')) return;
  e.preventDefault();
  e.stopPropagation();

  const rowEl = (e.currentTarget as HTMLElement | null)?.closest('[data-queue-row]') as HTMLElement | null;
  const scroller = queueScrollRef.value;
  if (!scroller) return;
  const rowRect = rowEl?.getBoundingClientRect();
  const scRect = scroller.getBoundingClientRect();

  dragPendingFrom = queueIndex;
  dragPendingSong = song;
  dragStartY = e.clientY;
  lastPointerY = e.clientY;
  dragRowOffsetY = rowRect ? Math.max(8, Math.min(QUEUE_ROW_HEIGHT - 8, e.clientY - rowRect.top)) : 24;
  dragContainerLeft = scRect.left + 8;
  dragContainerWidth = Math.max(200, scRect.width - 16);

  window.addEventListener('pointermove', onWindowPointerMove, { passive: false });
  window.addEventListener('pointerup', onWindowPointerUp);
  window.addEventListener('pointercancel', onWindowPointerUp);
}

function onWindowPointerMove(e: PointerEvent) {
  if (dragPendingFrom < 0) return;
  lastPointerY = e.clientY;
  if (!draggingState.value.active && Math.abs(e.clientY - dragStartY) < 4) {
    return;
  }
  e.preventDefault();
  updateDragGeometry(e.clientY);
  if (!autoScrollRaf) {
    autoScrollRaf = requestAnimationFrame(stepQueueAutoScroll);
  }
}

function onWindowPointerUp() {
  window.removeEventListener('pointermove', onWindowPointerMove);
  window.removeEventListener('pointerup', onWindowPointerUp);
  window.removeEventListener('pointercancel', onWindowPointerUp);
  stopQueueAutoScroll();

  if (draggingState.value.active) {
    const from = draggingState.value.fromIndex;
    const to = draggingState.value.targetIndex;
    if (from >= 0 && to >= 0 && from !== to) {
      player.reorderQueueItem(from, to);
    }
  }
  dragPendingFrom = -1;
  dragPendingSong = null;
  draggingState.value = {
    active: false,
    fromIndex: -1,
    targetIndex: -1,
    indicatorSlot: -1,
    song: null,
    ghostLeft: 0,
    ghostTop: 0,
    ghostWidth: 320,
  };
}

// ==================== TAB 3: FIXED COMMENTS WITH MIXSONGID RESOLUTION & THREAD REPLIES ====================
interface FloorReplyState {
  open: boolean;
  loading: boolean;
  replies: SongComment[];
}

const commentsLoading = ref(false);
const commentsLoadingMore = ref(false);
const commentsError = ref(false);
const commentsMode = ref<'hot' | 'newest'>('hot');
const commentsList = ref<SongComment[]>([]);
const commentsPage = ref(1);
const commentsHasMore = ref(false);
const commentsTotal = ref(0);
const commentsSpecialId = ref('');
const floorReplies = ref<Record<string, FloorReplyState>>({});
const commentDraft = ref('');
const commentSending = ref(false);
const replyInputOpen = ref<Record<string, boolean>>({});
const replyDrafts = ref<Record<string, string>>({});
const replySending = ref<Record<string, boolean>>({});
const relatedLoading = ref(false);
const relatedError = ref(false);
const relatedSongs = ref<Song[]>([]);

let activeMixSongId = 0;
let commentsReqSeq = 0;
let relatedReqSeq = 0;

const similarSeed = computed<Song | null>(() => desktop.similarSeedSong || player.currentSong);
const activeCommentsSong = computed<Song | null>(() => desktop.commentsTargetSong || player.currentSong);
const isViewingExternalCommentsSong = computed(() => {
  const target = desktop.commentsTargetSong;
  const cur = player.currentSong;
  if (!target) return false;
  if (!cur) return true;
  const sameHash = Boolean(target.hash && cur.hash && target.hash.toLowerCase() === cur.hash.toLowerCase());
  return !sameHash && target.id !== cur.id;
});
const likedCommentIds = ref<Set<string>>(new Set());

function toggleCommentLike(c: SongComment) {
  const next = new Set(likedCommentIds.value);
  if (next.has(c.id)) {
    next.delete(c.id);
  } else {
    next.add(c.id);
  }
  likedCommentIds.value = next;
}

function displayedLikeCount(c: SongComment): number {
  const base = Number(c.likeCount || 0);
  return likedCommentIds.value.has(c.id) ? base + 1 : base;
}

function formatCompactLikes(n: number): string {
  if (n >= 10000) return `${(n / 10000).toFixed(1).replace(/\.0$/, '')}w`;
  return String(n);
}

async function resolveMixSongIdForSong(song: Song): Promise<number | null> {
  if (song.mixSongId && song.mixSongId > 0) return song.mixSongId;
  const kw = `${song.title} ${song.artist}`.trim();
  if (!kw) return null;
  const found = await kugouApi.searchSongs(kw, 1, 6).catch(() => ({ songs: [], total: 0 }));
  const matched =
    found.songs.find((item) => item.hash && song.hash && item.hash.toLowerCase() === song.hash.toLowerCase()) ||
    found.songs[0];
  return matched?.mixSongId ?? null;
}

async function loadCurrentSongComments(reset = true) {
  const song = activeCommentsSong.value;
  if (!song) {
    commentsList.value = [];
    commentsHasMore.value = false;
    commentsError.value = false;
    return;
  }

  const seq = ++commentsReqSeq;
  if (reset) {
    commentsPage.value = 1;
    commentsLoading.value = true;
    commentsError.value = false;
    floorReplies.value = {};
  } else {
    if (commentsLoadingMore.value || !commentsHasMore.value) return;
    commentsLoadingMore.value = true;
    commentsPage.value += 1;
  }

  try {
    if (reset || !activeMixSongId) {
      const resolved = await resolveMixSongIdForSong(song);
      if (seq !== commentsReqSeq) return;
      if (!resolved) {
        activeMixSongId = 0;
        commentsList.value = [];
        commentsHasMore.value = false;
        commentsTotal.value = 0;
        return;
      }
      activeMixSongId = resolved;
    }

    let pageRes = await kugouApi
      .getSongCommentsRanked(activeMixSongId, commentsMode.value, commentsPage.value, 25)
      .catch(() => null);

    // Graceful fallback if ranked endpoint returned null/empty on page 1
    if (reset && (!pageRes || (!pageRes.comments.length && commentsMode.value === 'hot'))) {
      const fallback = await kugouApi.getSongComments(activeMixSongId, 1, 25).catch(() => null);
      if (fallback && fallback.comments.length) {
        pageRes = {
          ...fallback,
          comments:
            commentsMode.value === 'hot'
              ? [...fallback.comments].sort((a, b) => b.likeCount - a.likeCount)
              : fallback.comments,
        };
      }
    }

    if (seq !== commentsReqSeq) return;
    if (!pageRes) {
      commentsError.value = reset && commentsList.value.length === 0;
      commentsHasMore.value = false;
      return;
    }

    if (pageRes.specialId) commentsSpecialId.value = pageRes.specialId;
    if (pageRes.total > 0) commentsTotal.value = pageRes.total;
    commentsHasMore.value = pageRes.hasMore;

    if (reset) {
      commentsList.value = pageRes.comments;
    } else {
      const seen = new Set(commentsList.value.map((c) => c.id));
      commentsList.value = [...commentsList.value, ...pageRes.comments.filter((c) => !seen.has(c.id))];
    }
  } catch {
    if (seq === commentsReqSeq) {
      if (reset) commentsError.value = true;
      commentsHasMore.value = false;
    }
  } finally {
    if (seq === commentsReqSeq) {
      commentsLoading.value = false;
      commentsLoadingMore.value = false;
    }
  }
}

async function toggleFloorReplies(cmt: SongComment) {
  const cur = floorReplies.value[cmt.id];
  if (cur?.open) {
    floorReplies.value = { ...floorReplies.value, [cmt.id]: { ...cur, open: false } };
    return;
  }
  if (cur && cur.replies.length > 0) {
    floorReplies.value = { ...floorReplies.value, [cmt.id]: { ...cur, open: true } };
    return;
  }
  const spId = cmt.specialId || commentsSpecialId.value;
  if (!spId) return;

  floorReplies.value = {
    ...floorReplies.value,
    [cmt.id]: { open: true, loading: true, replies: [] },
  };
  try {
    const res = await kugouApi.getCommentFloorReplies({
      specialId: spId,
      tid: cmt.tid,
      mixSongId: activeMixSongId || undefined,
      page: 1,
      pagesize: 15,
    });
    floorReplies.value = {
      ...floorReplies.value,
      [cmt.id]: { open: true, loading: false, replies: res.replies },
    };
  } catch {
    floorReplies.value = {
      ...floorReplies.value,
      [cmt.id]: { open: true, loading: false, replies: [] },
    };
  }
}

function switchCommentsMode(next: 'hot' | 'newest') {
  if (commentsMode.value === next) return;
  commentsMode.value = next;
  void loadCurrentSongComments(true);
}

async function submitNewComment() {
  const song = activeCommentsSong.value;
  if (!song || commentSending.value) return;
  if (!accounts.isLoggedIn) {
    ui.loginModalOpen = true;
    return;
  }
  const text = commentDraft.value.trim();
  if (!text) return;
  commentSending.value = true;
  try {
    const mixId = activeMixSongId || (await resolveMixSongIdForSong(song)) || 0;
    const res = await kugouApi.sendSongComment({
      mixSongId: mixId || undefined,
      specialId: commentsSpecialId.value || undefined,
      songName: song.title,
      content: text,
    });
    if (res.ok) {
      commentDraft.value = '';
      commentsMode.value = 'newest';
      ui.showToast(t('desktop.comments.sentToast'));
      await loadCurrentSongComments(true);
    } else {
      ui.showToast(res.message || t('playlist.actionFailed'));
    }
  } catch {
    ui.showToast(t('playlist.actionFailed'));
  } finally {
    commentSending.value = false;
  }
}

async function submitFloorReply(cmt: SongComment) {
  if (replySending.value[cmt.id]) return;
  if (!accounts.isLoggedIn) {
    ui.loginModalOpen = true;
    return;
  }
  const text = (replyDrafts.value[cmt.id] || '').trim();
  const spId = cmt.specialId || commentsSpecialId.value;
  if (!text || !spId) return;
  replySending.value = { ...replySending.value, [cmt.id]: true };
  try {
    const res = await kugouApi.sendFloorReply({
      specialId: spId,
      tid: cmt.tid,
      songName: activeCommentsSong.value?.title,
      content: text,
      replyUserName: cmt.userName,
      replyContent: cmt.content,
    });
    if (res.ok) {
      replyDrafts.value = { ...replyDrafts.value, [cmt.id]: '' };
      replyInputOpen.value = { ...replyInputOpen.value, [cmt.id]: false };
      ui.showToast(t('desktop.comments.sentToast'));
      await toggleFloorReplies({ ...cmt, replyCount: Math.max(1, cmt.replyCount) });
    } else {
      ui.showToast(res.message || t('playlist.actionFailed'));
    }
  } catch {
    ui.showToast(t('playlist.actionFailed'));
  } finally {
    replySending.value = { ...replySending.value, [cmt.id]: false };
  }
}

async function loadSimilarSongs(force = false) {
  const seed = similarSeed.value;
  if (!seed) {
    relatedSongs.value = [];
    relatedError.value = false;
    return;
  }
  if (!force && relatedSongs.value.length > 0 && !relatedLoading.value) return;
  const seq = ++relatedReqSeq;
  relatedLoading.value = true;
  relatedError.value = false;
  try {
    const mixId = seed.mixSongId || (await resolveMixSongIdForSong(seed)) || 0;
    if (seq !== relatedReqSeq) return;
    relatedSongs.value = mixId ? await kugouApi.getRelatedSongs(mixId, 1, 25) : [];
  } catch {
    if (seq === relatedReqSeq) {
      relatedSongs.value = [];
      relatedError.value = true;
    }
  } finally {
    if (seq === relatedReqSeq) {
      relatedLoading.value = false;
    }
  }
}

function openSimilarWidescreen() {
  if (similarSeed.value) {
    desktop.similarSeedSong = similarSeed.value;
  }
  void router.push('/desktop/similar');
}

function playAllSimilarSongs() {
  if (!relatedSongs.value.length) return;
  void player.playQueue(relatedSongs.value, 0);
}

function isSongFavorited(song: Song): boolean {
  return Boolean(song.hash && player.favoriteHashes.has(song.hash.toLowerCase()));
}

function openLyricPosterFromInspector() {
  if (!player.currentSong) return;
  ui.lyricPosterSong = player.currentSong;
}

watch(
  () => [
    desktop.inspectorOpen,
    desktop.inspectorTab,
    activeCommentsSong.value?.hash || activeCommentsSong.value?.id || '',
    similarSeed.value?.hash || similarSeed.value?.id || '',
  ] as const,
  ([open, tab, songId, seedId], prev) => {
    const prevSongId = prev?.[2];
    const prevSeedId = prev?.[3];
    if (songId !== prevSongId) {
      activeMixSongId = activeCommentsSong.value?.mixSongId || 0;
      commentsList.value = [];
      commentsTotal.value = 0;
      commentsSpecialId.value = '';
      floorReplies.value = {};
    }
    if (seedId !== prevSeedId) {
      relatedSongs.value = [];
      relatedError.value = false;
    }
    if (open && tab === 'comments') {
      if (songId !== prevSongId || (!commentsList.value.length && !commentsLoading.value)) {
        void loadCurrentSongComments(true);
      }
    }
    if (open && tab === 'similar') {
      if (seedId !== prevSeedId || (!relatedSongs.value.length && !relatedLoading.value)) {
        void loadSimilarSongs(true);
      }
    }
  },
  { immediate: true },
);

function getParsedFloorReply(parent: SongComment, reply: SongComment) {
  return parseFloorReplyContent(reply.content, {
    pid: reply.pid,
    parentUserName: parent.userName,
    parentContent: parent.content,
    explicitReplyTo: reply.replyToUser,
  });
}

onUnmounted(() => {
  window.removeEventListener('pointermove', onWindowPointerMove);
  window.removeEventListener('pointerup', onWindowPointerUp);
  window.removeEventListener('pointercancel', onWindowPointerUp);
  stopQueueAutoScroll();
});
</script>

<template>
  <Transition name="dt-inspector">
    <aside
      v-if="desktop.inspectorOpen"
      class="dt-inspector-panel w-[300px] xl:w-[320px] 2xl:w-[348px] h-full flex flex-col shrink-0 overflow-hidden select-none"
      data-desktop-inspector
    >
      <!-- Top Segmented Switcher -->
      <div class="px-3 pt-3 pb-2.5 flex items-center gap-2 border-b border-[var(--dt-hairline)] shrink-0">
        <DesktopSegmentedGlider
          :model-value="desktop.inspectorTab"
          :options="tabs"
          :compact="true"
          :full-width="true"
          class="flex-1 min-w-0"
          @update:model-value="(val) => (desktop.inspectorTab = val as DesktopInspectorTab)"
        />

        <button
          type="button"
          class="w-7.5 h-7.5 rounded-full border-0 bg-transparent hover:bg-[var(--dt-hover-row)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] flex items-center justify-center cursor-pointer shrink-0 transition-colors"
          :aria-label="t('desktop.inspector.close')"
          @click="desktop.closeInspector()"
        >
          <Icon :icon="iconX" class="w-4 h-4" />
        </button>
      </div>

      <!-- Apple Music Editorial Now Playing Visual Showcase -->
      <div
        v-if="player.currentSong"
        class="mx-3 mt-3 mb-1.5 p-3 rounded-[14px] bg-[var(--dt-glass-card-bg)] border border-[var(--dt-panel-border)] shrink-0"
        data-inspector-now-playing-card
      >
        <div class="flex items-center gap-3">
          <button
            type="button"
            class="group relative w-[64px] h-[64px] rounded-[11px] overflow-hidden bg-[var(--bg-subtle)] border border-[var(--dt-hairline)] p-0 shrink-0 cursor-pointer shadow-[0_6px_18px_rgba(0,0,0,0.22)]"
            :title="t('desktop.dock.expandStage')"
            @click="desktop.openImmersive()"
          >
            <img v-if="player.currentSong.coverUrl" :src="player.currentSong.coverUrl" alt="" referrerpolicy="no-referrer" class="w-full h-full object-cover transition-transform duration-150 group-hover:scale-105" />
            <div v-else class="w-full h-full flex items-center justify-center text-[var(--text-tertiary)]">
              <Icon :icon="iconMusic" class="w-5 h-5" />
            </div>
            <span class="absolute inset-0 bg-black/42 text-white flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity">
              <Icon :icon="iconArrowsMaximize" class="w-4 h-4" />
            </span>
          </button>

          <div class="flex-1 min-w-0">
            <div class="flex items-center gap-1.5 min-w-0">
              <span class="text-[13.5px] font-bold text-[var(--text-primary)] truncate leading-snug">
                {{ player.currentSong.title }}
              </span>
              <span
                v-if="currentTrackQualityBadge"
                class="px-1.5 py-[1px] rounded text-[9px] font-bold bg-[var(--accent)]/14 am-accent-text shrink-0 leading-tight"
              >
                {{ currentTrackQualityBadge }}
              </span>
            </div>
            <div class="flex items-center gap-1 text-[11.5px] text-[var(--text-secondary)] truncate mt-1">
              <button
                type="button"
                class="border-0 bg-transparent p-0 text-[11.5px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:underline truncate cursor-pointer"
                @click="
                  openArtistProfileFromSong(player.currentSong, router, ui, {
                    resolving: t('artist.resolving'),
                    notFound: t('artist.notFound'),
                  })
                "
              >
                {{ player.currentSong.artist }}
              </button>
              <template v-if="player.currentSong.album">
                <span class="opacity-45 shrink-0">·</span>
                <button
                  type="button"
                  class="border-0 bg-transparent p-0 text-[11.5px] text-[var(--text-tertiary)] hover:text-[var(--text-primary)] hover:underline truncate cursor-pointer"
                  @click="openAlbumFromSong(player.currentSong, router, ui, t('album.empty'))"
                >
                  {{ player.currentSong.album }}
                </button>
              </template>
            </div>
          </div>

          <button
            type="button"
            class="w-8 h-8 rounded-full border-0 bg-transparent hover:bg-[var(--dt-hover-row)] flex items-center justify-center cursor-pointer shrink-0 transition-colors"
            :title="player.isCurrentFavorite ? t('desktop.dock.unlike') : t('desktop.dock.like')"
            @click="player.toggleFavorite(player.currentSong)"
          >
            <Icon
              :icon="player.isCurrentFavorite ? iconHeartFilled : iconHeart"
              class="w-4 h-4"
              :class="player.isCurrentFavorite ? 'text-[#ff2d55]' : 'text-[var(--text-secondary)]'"
            />
          </button>
        </div>
      </div>

      <!-- Tab 1: Live Synced Lyrics (Clean bottom space since Dock stays inside Center Stage!) -->
      <div v-if="desktop.inspectorTab === 'lyrics'" class="flex-1 min-h-0 flex flex-col relative">
        <div
          v-if="player.currentSong"
          class="px-3 py-2 flex items-center justify-between gap-2 border-b border-[var(--hairline)] shrink-0"
        >
          <div class="flex items-center gap-1">
            <span class="text-[11px] text-[var(--text-tertiary)] mr-0.5">{{ t('desktop.inspector.lyricOffset') }}</span>
            <button
              type="button"
              class="h-6 px-1.5 rounded-md border border-[var(--hairline)] bg-[var(--bg-subtle)] hover:bg-[var(--dt-hover-row)] text-[11px] font-semibold text-[var(--text-secondary)] cursor-pointer tabular-nums"
              @click="settings.adjustLyricOffset(currentTrackKey, -500)"
            >
              -0.5s
            </button>
            <button
              type="button"
              class="h-6 px-2 rounded-md border-0 bg-transparent hover:bg-[var(--dt-hover-row)] text-[11px] font-bold tabular-nums cursor-pointer"
              :class="currentLyricOffsetMs !== 0 ? 'am-accent-text' : 'text-[var(--text-tertiary)]'"
              :title="t('desktop.inspector.lyricOffsetReset')"
              @click="settings.resetLyricOffset(currentTrackKey)"
            >
              {{ formattedOffset }}
            </button>
            <button
              type="button"
              class="h-6 px-1.5 rounded-md border border-[var(--hairline)] bg-[var(--bg-subtle)] hover:bg-[var(--dt-hover-row)] text-[11px] font-semibold text-[var(--text-secondary)] cursor-pointer tabular-nums"
              @click="settings.adjustLyricOffset(currentTrackKey, 500)"
            >
              +0.5s
            </button>
          </div>

          <div class="flex items-center gap-1">
            <button
              v-if="player.lyrics.hasRomanization"
              type="button"
              class="h-6 px-2 rounded-md border text-[11px] font-bold cursor-pointer transition-colors"
              :class="
                settings.showRomanization
                  ? 'bg-[var(--dt-selected-row)] am-accent-text border-[var(--accent)]/30'
                  : 'bg-transparent text-[var(--text-tertiary)] border-[var(--hairline)]'
              "
              title="音譯 / 羅馬音"
              data-inspector-romanization-btn
              @click="settings.showRomanization = !settings.showRomanization"
            >
              音
            </button>
            <button
              type="button"
              class="h-6 px-2 rounded-md border text-[11px] font-bold cursor-pointer transition-colors"
              :class="
                settings.showTranslation
                  ? 'bg-[var(--dt-selected-row)] am-accent-text border-[var(--accent)]/30'
                  : 'bg-transparent text-[var(--text-tertiary)] border-[var(--hairline)]'
              "
              @click="settings.showTranslation = !settings.showTranslation"
            >
              {{ t('desktop.inspector.translation') }}
            </button>
            <button
              type="button"
              class="h-6 px-2 rounded-md border text-[11px] font-bold cursor-pointer transition-colors"
              :class="
                settings.lyricsToTraditional
                  ? 'bg-[var(--dt-selected-row)] am-accent-text border-[var(--accent)]/30'
                  : 'bg-transparent text-[var(--text-tertiary)] border-[var(--hairline)]'
              "
              :title="t('np.lyricsToTraditional')"
              :aria-label="t('np.lyricsToTraditional')"
              :aria-pressed="settings.lyricsToTraditional"
              data-inspector-traditional-btn
              @click="settings.lyricsToTraditional = !settings.lyricsToTraditional"
            >
              繁
            </button>
            <button
              type="button"
              class="h-6 w-6 rounded-md border flex items-center justify-center cursor-pointer transition-colors"
              :class="
                desktop.desktopLyricsState.visible
                  ? 'bg-[var(--dt-selected-row)] am-accent-text border-[var(--accent)]/30'
                  : 'bg-transparent text-[var(--text-tertiary)] border-[var(--hairline)] hover:text-[var(--text-primary)]'
              "
              :title="t('desktop.dock.floatingLyrics')"
              @click="desktop.toggleDesktopLyrics()"
            >
              <Icon :icon="iconMessageQuote" class="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              class="h-6 w-6 rounded-md border border-[var(--hairline)] bg-transparent text-[var(--text-tertiary)] hover:text-[var(--text-primary)] hover:border-[var(--accent)]/40 flex items-center justify-center cursor-pointer transition-colors"
              :title="t('desktop.stage.lyricPoster')"
              data-inspector-lyric-poster-btn
              @click="openLyricPosterFromInspector"
            >
              <Icon :icon="iconPhoto" class="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        <div
          v-if="!player.currentSong"
          class="flex-1 flex flex-col items-center justify-center gap-3 text-[var(--text-tertiary)] px-6 text-center"
        >
          <div class="w-20 h-20 rounded-[16px] bg-[var(--dt-glass-card-bg)] border border-[var(--dt-panel-border)] flex items-center justify-center shadow-xs">
            <Icon :icon="iconMusic" class="w-8 h-8 opacity-45" />
          </div>
          <div class="space-y-1">
            <div class="text-[13.5px] font-semibold text-[var(--text-primary)]">等待播放</div>
            <p class="text-[12px] m-0 leading-relaxed">{{ t('desktop.inspector.emptyLyrics') }}</p>
          </div>
          <button
            type="button"
            class="mt-1 h-8 px-4 rounded-full border-0 bg-[var(--accent)] text-[var(--accent-fg)] text-[12px] font-semibold cursor-pointer hover:brightness-108 transition-all"
            @click="player.playPersonalFm()"
          >
            開啟私人 FM 漫遊
          </button>
        </div>
        <div v-else class="flex-1 min-h-0 px-2 pb-3">
          <KrcLyricsView
            :active="desktop.inspectorOpen && desktop.inspectorTab === 'lyrics'"
            :compact="true"
            :theme="settings.isDark ? 'dark' : 'light'"
          />
        </div>
      </div>

      <!-- Tab 2: Virtualized Pointer-Draggable Up Next Queue -->
      <div v-else-if="desktop.inspectorTab === 'queue'" class="flex-1 min-h-0 flex flex-col">
        <div class="px-3 pt-2.5 pb-2 space-y-2 border-b border-[var(--hairline)] shrink-0">
          <div class="flex items-center justify-between text-[11.5px] text-[var(--text-tertiary)]">
            <span class="font-semibold tabular-nums">
              {{ t('desktop.inspector.queueSummary', { count: player.queue.length }) }}
            </span>
            <div class="flex items-center gap-2">
              <button
                v-if="player.queue.length > 0 && player.currentIndex >= 0"
                type="button"
                class="border-0 bg-transparent text-[var(--text-secondary)] hover:am-accent-text text-[11.5px] font-medium inline-flex items-center gap-1 cursor-pointer"
                @click="locateCurrentInQueue"
              >
                <Icon :icon="iconCurrentLocation" class="w-3.5 h-3.5" />
                <span>{{ t('desktop.queue.locateCurrent') }}</span>
              </button>
              <button
                v-if="player.queue.length > 0"
                type="button"
                class="border-0 bg-transparent text-[var(--text-secondary)] hover:text-[#ff3b30] text-[11.5px] font-medium inline-flex items-center gap-1 cursor-pointer"
                @click="player.clearQueue()"
              >
                <Icon :icon="iconTrash" class="w-3.5 h-3.5" />
                <span>{{ t('desktop.queue.clearQueue') }}</span>
              </button>
            </div>
          </div>

          <QueueRulesPanel class="text-[var(--text-primary)]" />

          <div
            v-if="player.queue.length > 6"
            class="h-8 px-2.5 rounded-[10px] bg-[var(--bg-subtle)] border border-[var(--hairline)] flex items-center gap-2 focus-within:border-[var(--accent)]"
          >
            <Icon :icon="iconSearch" class="w-3.5 h-3.5 text-[var(--text-tertiary)] shrink-0" />
            <input
              v-model="queueFilter"
              type="text"
              :placeholder="t('desktop.queue.searchPlaceholder')"
              class="flex-1 min-w-0 bg-transparent border-0 outline-none text-[12px] text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)]"
            />
            <button
              v-if="queueFilter"
              type="button"
              class="w-4 h-4 rounded-full border-0 bg-transparent text-[var(--text-tertiary)] cursor-pointer"
              @click="queueFilter = ''"
            >
              <Icon :icon="iconX" class="w-3 h-3" />
            </button>
          </div>
        </div>

        <div v-if="player.queue.length === 0" class="flex-1 flex items-center justify-center text-[13px] text-[var(--text-tertiary)]">
          {{ t('desktop.inspector.queueEmpty') }}
        </div>

        <div
          v-else
          ref="queueScrollRef"
          class="flex-1 min-h-0 overflow-y-auto dt-scroll pl-2 pr-3 py-1.5 relative"
          data-desktop-queue-list
        >
          <div class="relative" :style="{ height: `${queueVirtual.totalHeight.value}px` }">
            <!-- Drop Indicator Line -->
            <div
              v-if="draggingState.active && draggingState.indicatorSlot >= 0"
              class="absolute left-2 right-2 h-[2.5px] rounded-full bg-[var(--accent)] shadow-[0_0_8px_var(--accent)] z-20 pointer-events-none"
              :style="{ top: `${draggingState.indicatorSlot * QUEUE_ROW_HEIGHT - 1}px` }"
              data-queue-drop-indicator
            />

            <div
              class="absolute left-0 right-0 top-0 will-change-transform"
              :style="{ transform: `translate3d(0, ${queueVirtual.offsetY.value}px, 0)` }"
            >
              <div
                v-for="{ item: entry } in queueVirtual.visibleEntries.value"
                :key="`${entry.song.hash || entry.song.id}_${entry.queueIndex}`"
                data-queue-row
                class="group h-[54px] px-2 rounded-[12px] flex items-center gap-2.5 cursor-pointer transition-colors"
                :class="[
                  entry.queueIndex === player.currentIndex
                    ? 'bg-[var(--dt-selected-row)]'
                    : 'hover:bg-[var(--dt-hover-row)]',
                  draggingState.active && draggingState.fromIndex === entry.queueIndex ? 'opacity-30' : '',
                ]"
                @dblclick="player.playQueue(player.queue, entry.queueIndex)"
              >
                <button
                  v-if="!isFilteringQueue"
                  type="button"
                  class="w-5 h-7 border-0 bg-transparent p-0 flex items-center justify-center text-[var(--text-tertiary)] opacity-55 group-hover:opacity-100 cursor-grab active:cursor-grabbing shrink-0 touch-none"
                  :title="t('desktop.queue.dragHint')"
                  data-queue-drag-handle
                  @pointerdown="onQueueHandlePointerDown(entry.queueIndex, entry.song, $event)"
                >
                  <Icon :icon="iconGripVertical" class="w-4 h-4 pointer-events-none" />
                </button>

                <img
                  v-if="entry.song.coverUrl"
                  :src="entry.song.coverUrl"
                  alt=""
                  loading="lazy"
                  class="w-9 h-9 rounded-[8px] object-cover shrink-0 bg-[var(--bg-subtle)]"
                />
                <div v-else class="w-9 h-9 rounded-[8px] bg-[var(--bg-subtle)] flex items-center justify-center shrink-0">
                  <Icon :icon="iconMusic" class="w-4 h-4 text-[var(--text-tertiary)]" />
                </div>

                <div class="flex-1 min-w-0" @click="player.playQueue(player.queue, entry.queueIndex)">
                  <div
                    class="text-[12.5px] font-medium truncate"
                    :class="entry.queueIndex === player.currentIndex ? 'am-accent-text font-semibold' : 'text-[var(--text-primary)]'"
                  >
                    {{ entry.song.title }}
                  </div>
                  <div class="text-[11px] text-[var(--text-tertiary)] truncate">
                    {{ entry.song.artist }}
                    <span
                      v-if="entry.song.queueInsert"
                      class="ml-1 px-1.5 py-px rounded-full bg-[var(--bg-subtle)] text-[var(--text-secondary)] text-[9.5px] font-semibold align-middle"
                    >{{ t('np.insertBadge') }}</span>
                  </div>
                </div>

                <button
                  type="button"
                  class="w-6 h-6 rounded-md border-0 bg-transparent opacity-0 group-hover:opacity-100 hover:bg-[var(--bg-subtle)] text-[var(--text-tertiary)] hover:text-[#ff3b30] flex items-center justify-center cursor-pointer shrink-0 transition-opacity"
                  :title="t('desktop.inspector.queueRemove')"
                  @click.stop="player.removeFromQueue(entry.queueIndex)"
                >
                  <Icon :icon="iconX" class="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          </div>
        </div>

        <!-- Pointer Drag Floating Liquid Glass Ghost Row -->
        <Teleport to="body">
          <div
            v-if="draggingState.active && draggingState.song"
            class="dt-popover fixed z-[160] h-[52px] px-3 rounded-[14px] flex items-center gap-2.5 pointer-events-none select-none shadow-2xl"
            :style="{
              left: `${draggingState.ghostLeft}px`,
              top: `${draggingState.ghostTop}px`,
              width: `${draggingState.ghostWidth}px`,
            }"
            data-queue-drag-ghost
          >
            <Icon :icon="iconGripVertical" class="w-4 h-4 am-accent-text shrink-0" />
            <img
              v-if="draggingState.song.coverUrl"
              :src="draggingState.song.coverUrl"
              alt=""
              class="w-8 h-8 rounded-lg object-cover shrink-0"
            />
            <div class="flex-1 min-w-0">
              <div class="text-[12.5px] font-semibold text-[var(--text-primary)] truncate">
                {{ draggingState.song.title }}
              </div>
              <div class="text-[11px] text-[var(--text-secondary)] truncate">
                {{ draggingState.song.artist }}
              </div>
            </div>
          </div>
        </Teleport>
      </div>

      <!-- Tab 3: Live Song Comments (Auto-Resolve mixSongId + Hot/Newest + Inline Replies) -->
      <div v-else-if="desktop.inspectorTab === 'comments'" class="flex-1 min-h-0 flex flex-col">
        <div class="px-3.5 py-2.5 flex items-center justify-between border-b border-[var(--hairline)] shrink-0">
          <div class="dt-seg-group inline-flex p-0.5 rounded-full">
            <button
              type="button"
              class="px-3 py-1 rounded-full border-0 text-[11.5px] font-semibold cursor-pointer transition-all"
              :class="commentsMode === 'hot' ? 'dt-seg-active am-accent-text' : 'bg-transparent text-[var(--text-secondary)]'"
              @click="switchCommentsMode('hot')"
            >
              {{ t('desktop.comments.hot') }}
            </button>
            <button
              type="button"
              class="px-3 py-1 rounded-full border-0 text-[11.5px] font-semibold cursor-pointer transition-all"
              :class="commentsMode === 'newest' ? 'dt-seg-active am-accent-text' : 'bg-transparent text-[var(--text-secondary)]'"
              @click="switchCommentsMode('newest')"
            >
              {{ t('desktop.comments.newest') }}
            </button>
          </div>

          <div class="flex items-center gap-2 shrink-0">
            <span v-if="commentsTotal > 0" class="text-[11px] text-[var(--text-tertiary)] tabular-nums">
              {{ commentsTotal }}
            </span>
          </div>
        </div>

        <!-- External Song Comments Banner (when opened from SongTable / ContextMenu!) -->
        <div
          v-if="isViewingExternalCommentsSong && activeCommentsSong"
          class="mx-3.5 mt-2.5 px-3 py-2 rounded-[12px] bg-[var(--bg-subtle)]/75 border border-[var(--hairline)] flex items-center justify-between gap-2 shrink-0"
          data-inspector-external-comments-banner
        >
          <div class="min-w-0">
            <div class="text-[11.5px] font-semibold text-[var(--text-primary)] truncate">
              正在查看：{{ activeCommentsSong.title }}
            </div>
            <div class="text-[10.5px] text-[var(--text-tertiary)] truncate">
              {{ activeCommentsSong.artist }}
            </div>
          </div>
          <button
            v-if="player.currentSong"
            type="button"
            class="h-6.5 px-2.5 rounded-full border-0 bg-[var(--bg-card)] hover:bg-[var(--dt-hover-row)] text-[11px] font-semibold am-accent-text cursor-pointer shrink-0 shadow-2xs"
            @click="desktop.resetCommentsTarget()"
          >
            回到當前播放
          </button>
        </div>

        <!-- Comment Compose Input -->
        <form
          v-if="activeCommentsSong"
          class="px-3.5 py-2.5 border-b border-[var(--hairline)] flex items-center gap-2 shrink-0"
          data-inspector-comment-compose
          @submit.prevent="submitNewComment"
        >
          <input
            v-model="commentDraft"
            type="text"
            :placeholder="t('desktop.comments.composePlaceholder')"
            class="flex-1 min-w-0 h-8 px-3 rounded-full bg-[var(--bg-subtle)] border border-[var(--hairline)] focus:border-[var(--accent)] text-[12px] text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)] outline-none"
          />
          <button
            type="submit"
            :disabled="commentSending || !commentDraft.trim()"
            class="dt-spring-press w-8 h-8 rounded-full border-0 bg-[var(--accent)] text-[var(--accent-fg)] flex items-center justify-center cursor-pointer disabled:opacity-45 shrink-0"
            :title="t('desktop.comments.send')"
          >
            <Icon :icon="iconSend" class="w-3.5 h-3.5" />
          </button>
        </form>

        <div v-if="!activeCommentsSong" class="flex-1 flex items-center justify-center text-[13px] text-[var(--text-tertiary)]">
          {{ t('desktop.inspector.commentsEmptySong') }}
        </div>
        <div v-else-if="commentsLoading" class="flex-1 p-3.5 space-y-2.5">
          <div v-for="i in 5" :key="i" class="h-20 rounded-2xl bg-[var(--bg-subtle)] animate-pulse" />
        </div>
        <div v-else-if="commentsError" class="flex-1 flex flex-col items-center justify-center gap-2.5 px-6 text-center">
          <p class="text-[12.5px] text-[var(--text-secondary)] m-0">{{ t('desktop.comments.loadError') }}</p>
          <button
            type="button"
            class="h-8 px-4 rounded-full border-0 bg-[var(--accent)] text-[var(--accent-fg)] text-[12px] font-semibold inline-flex items-center gap-1.5 cursor-pointer"
            @click="loadCurrentSongComments(true)"
          >
            <Icon :icon="iconRefresh" class="w-3.5 h-3.5" />
            <span>{{ t('desktop.comments.retry') }}</span>
          </button>
        </div>
        <div v-else-if="commentsList.length === 0" class="flex-1 flex items-center justify-center text-[12.5px] text-[var(--text-tertiary)]">
          {{ t('desktop.inspector.commentsEmpty') }}
        </div>
        <!-- Apple Music Refined Comments Stream with Safe Right Clearance (ZERO edge clipping!) -->
        <div
          v-else
          class="flex-1 dt-scroll pl-3.5 pr-4.5 py-2.5 pb-16 space-y-2.5"
          data-desktop-comments-stream
        >
          <article
            v-for="(c, cIdx) in commentsList"
            :key="c.id"
            class="rounded-[15px] px-3 py-3 bg-[var(--bg-card)]/62 border border-[var(--hairline)]/60 hover:bg-[var(--bg-card)]/90 transition-colors"
            data-desktop-comment-card
          >
            <div class="flex items-center gap-2 mb-2">
              <img
                v-if="c.userAvatar"
                :src="c.userAvatar"
                alt=""
                class="w-7 h-7 rounded-full object-cover shrink-0 bg-[var(--bg-subtle)] ring-1 ring-[var(--hairline)]"
              />
              <div
                v-else
                class="w-7 h-7 rounded-full bg-[var(--bg-subtle)] text-[var(--text-secondary)] text-[11px] font-bold flex items-center justify-center shrink-0"
              >
                {{ (c.userName || '?').slice(0, 1) }}
              </div>
              <div class="min-w-0 flex-1 flex items-center gap-1.5">
                <span class="text-[12.5px] font-semibold text-[var(--text-primary)] truncate">
                  {{ c.userName }}
                </span>
                <span
                  v-if="commentsMode === 'hot' && cIdx < 3"
                  class="px-1.5 py-[1px] rounded-full text-[9.5px] font-bold bg-[var(--accent)]/14 am-accent-text shrink-0 leading-tight"
                >
                  熱評
                </span>
              </div>
              <button
                type="button"
                class="h-6 px-2 rounded-full border-0 text-[11px] font-medium flex items-center gap-1 shrink-0 tabular-nums cursor-pointer transition-colors"
                :class="
                  likedCommentIds.has(c.id)
                    ? 'bg-[var(--accent)]/14 am-accent-text font-semibold'
                    : 'bg-transparent hover:bg-[var(--bg-subtle)] text-[var(--text-tertiary)] hover:text-[var(--text-primary)]'
                "
                @click="toggleCommentLike(c)"
              >
                <Icon :icon="iconThumbUp" class="w-3.5 h-3.5 shrink-0" />
                <span>{{ formatCompactLikes(displayedLikeCount(c)) }}</span>
              </button>
            </div>

            <p class="text-[13px] leading-[1.62] text-[var(--text-primary)] whitespace-pre-wrap break-words m-0 pl-9">
              {{ replaceKugouEmoticons(c.content) }}
            </p>

            <div class="mt-2.5 pl-9 flex items-center justify-between gap-2 text-[10.5px] text-[var(--text-tertiary)]">
              <span class="tabular-nums">{{ formatCommentTime(c.addTime) }}</span>
              <div class="flex items-center gap-3 shrink-0">
                <button
                  type="button"
                  class="border-0 bg-transparent p-0 text-[11px] font-semibold text-[var(--text-secondary)] hover:am-accent-text cursor-pointer"
                  @click="replyInputOpen = { ...replyInputOpen, [c.id]: !replyInputOpen[c.id] }"
                >
                  {{ t('desktop.comments.replyBtn') }}
                </button>
                <button
                  v-if="c.replyCount > 0"
                  type="button"
                  class="border-0 bg-transparent p-0 text-[11px] font-semibold am-accent-text hover:underline inline-flex items-center gap-1 cursor-pointer"
                  @click="toggleFloorReplies(c)"
                >
                  <Icon :icon="iconMessage" class="w-3 h-3" />
                  <span>
                    {{
                      floorReplies[c.id]?.open
                        ? t('desktop.comments.collapseReplies')
                        : t('desktop.comments.repliesCount', { count: c.replyCount })
                    }}
                  </span>
                </button>
              </div>
            </div>

            <!-- Inline Reply Input -->
            <form
              v-if="replyInputOpen[c.id]"
              class="mt-2.5 pl-9 flex items-center gap-1.5"
              @submit.prevent="submitFloorReply(c)"
            >
              <input
                :value="replyDrafts[c.id] || ''"
                type="text"
                :placeholder="t('desktop.comments.replyPlaceholder', { user: c.userName })"
                class="flex-1 min-w-0 h-7.5 px-3 rounded-full bg-[var(--bg-subtle)] border border-[var(--hairline)] focus:border-[var(--accent)] text-[11.5px] text-[var(--text-primary)] outline-none"
                @input="replyDrafts = { ...replyDrafts, [c.id]: ($event.target as HTMLInputElement).value }"
              />
              <button
                type="submit"
                :disabled="replySending[c.id] || !(replyDrafts[c.id] || '').trim()"
                class="h-7.5 px-3 rounded-full border-0 bg-[var(--accent)] text-[var(--accent-fg)] text-[11px] font-semibold cursor-pointer disabled:opacity-45 shrink-0"
              >
                {{ t('desktop.comments.send') }}
              </button>
            </form>

            <!-- Soft Rounded Apple Thread Bubble Card for Floor Replies -->
            <div
              v-if="floorReplies[c.id]?.open"
              class="mt-2.5 ml-9 rounded-[13px] bg-[var(--bg-subtle)]/58 border border-[var(--hairline)]/65 px-3 py-2.5 space-y-2.5"
              data-desktop-floor-replies
            >
              <div v-if="floorReplies[c.id].loading" class="text-[11px] text-[var(--text-tertiary)]">
                {{ t('desktop.comments.loadingReplies') }}
              </div>
              <div
                v-else-if="floorReplies[c.id].replies.length === 0"
                class="text-[11px] text-[var(--text-tertiary)]"
              >
                {{ t('desktop.inspector.commentsEmpty') }}
              </div>
              <div
                v-for="r in floorReplies[c.id].replies"
                :key="r.id"
                class="text-[12px] space-y-1 pb-2 last:pb-0 border-b border-[var(--hairline)]/45 last:border-b-0"
              >
                <div class="flex items-center gap-1.5 min-w-0">
                  <img
                    v-if="r.userAvatar"
                    :src="r.userAvatar"
                    alt=""
                    class="w-4.5 h-4.5 rounded-full object-cover shrink-0 bg-[var(--bg-card)]"
                  />
                  <span
                    v-else
                    class="w-4.5 h-4.5 rounded-full bg-[var(--bg-card)] text-[var(--text-secondary)] text-[9.5px] font-bold flex items-center justify-center shrink-0"
                  >
                    {{ (r.userName || '?').slice(0, 1) }}
                  </span>
                  <span class="font-semibold text-[11.5px] text-[var(--text-secondary)] truncate">
                    {{ r.userName }}
                  </span>
                  <span
                    v-if="getParsedFloorReply(c, r).replyToUser"
                    class="text-[10.5px] am-accent-text font-medium truncate shrink"
                  >
                    {{ t('desktop.comments.replyTo', { user: getParsedFloorReply(c, r).replyToUser || '' }) }}
                  </span>
                  <span class="font-normal text-[10px] text-[var(--text-tertiary)] ml-auto pl-2 shrink-0 tabular-nums">
                    {{ formatCommentTime(r.addTime) }}
                  </span>
                </div>
                <div class="text-[12px] text-[var(--text-primary)] leading-[1.55] break-words pl-6">
                  {{ getParsedFloorReply(c, r).body }}
                </div>
                <div
                  v-if="getParsedFloorReply(c, r).quotedSnippet"
                  class="ml-6 px-2.5 py-1 rounded-lg bg-[var(--bg-card)]/70 text-[10.5px] text-[var(--text-tertiary)] line-clamp-1"
                >
                  {{ getParsedFloorReply(c, r).quotedSnippet }}
                </div>
              </div>
            </div>
          </article>

          <div v-if="commentsHasMore" class="pt-1 pb-3 text-center">
            <button
              type="button"
              class="dt-liquid-pill h-8 px-4 rounded-full text-[11.5px] font-semibold text-[var(--text-primary)] hover:border-[var(--accent)] cursor-pointer disabled:opacity-50"
              :disabled="commentsLoadingMore"
              @click="loadCurrentSongComments(false)"
            >
              {{ commentsLoadingMore ? t('common.loading') : t('desktop.comments.loadMore') }}
            </button>
          </div>
        </div>
      </div>

      <!-- Tab 4: Full-Height Spacious Similar Songs Discovery -->
      <div v-else class="flex-1 min-h-0 flex flex-col" data-inspector-similar-tab>
        <div
          v-if="similarSeed"
          class="px-3.5 py-3 border-b border-[var(--hairline)] space-y-2.5 shrink-0"
        >
          <div class="flex items-center gap-2.5">
            <img
              v-if="similarSeed.coverUrl"
              :src="similarSeed.coverUrl"
              alt=""
              class="w-10 h-10 rounded-[10px] object-cover shrink-0 bg-[var(--bg-subtle)] shadow-sm"
            />
            <div v-else class="w-10 h-10 rounded-[10px] bg-[var(--bg-subtle)] flex items-center justify-center shrink-0">
              <Icon :icon="iconSparkles" class="w-4 h-4 am-accent-text" />
            </div>
            <div class="flex-1 min-w-0">
              <div class="text-[10.5px] font-semibold uppercase tracking-wider text-[var(--text-tertiary)]">
                {{ t('desktop.similar.basedOn') }}
              </div>
              <div class="text-[13px] font-bold text-[var(--text-primary)] truncate">
                {{ similarSeed.title }}
              </div>
              <div class="text-[11px] text-[var(--text-secondary)] truncate">
                {{ similarSeed.artist }}
              </div>
            </div>
          </div>

          <div class="flex items-center gap-2">
            <button
              type="button"
              :disabled="!relatedSongs.length"
              class="dt-spring-press flex-1 h-8 px-3 rounded-full border-0 bg-[var(--accent)] text-[var(--accent-fg)] text-[12px] font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-45 shadow-sm"
              @click="playAllSimilarSongs"
            >
              <Icon :icon="iconPlayerPlayFilled" class="w-3.5 h-3.5" />
              <span>{{ t('desktop.similar.playAll') }}</span>
            </button>
            <button
              type="button"
              class="dt-spring-press h-8 px-3 rounded-full border border-[var(--hairline)] bg-[var(--bg-subtle)] hover:border-[var(--accent)]/45 text-[11.5px] font-semibold text-[var(--text-primary)] inline-flex items-center gap-1.5 cursor-pointer transition-colors"
              data-inspector-expand-similar-btn
              @click="openSimilarWidescreen"
            >
              <Icon :icon="iconArrowsMaximize" class="w-3.5 h-3.5 am-accent-text" />
              <span>{{ t('desktop.similar.expandWide') }}</span>
            </button>
          </div>
        </div>

        <div
          v-if="!similarSeed"
          class="flex-1 flex flex-col items-center justify-center gap-2 px-6 text-center text-[var(--text-tertiary)]"
        >
          <Icon :icon="iconSparkles" class="w-8 h-8 opacity-45" />
          <p class="text-[13px] m-0">{{ t('desktop.similar.emptySeed') }}</p>
        </div>

        <div v-else-if="relatedLoading" class="flex-1 p-3 space-y-2">
          <div v-for="i in 7" :key="i" class="h-13 rounded-2xl dt-skeleton-shimmer" />
        </div>

        <div v-else-if="relatedError" class="flex-1 flex flex-col items-center justify-center gap-2.5 px-6 text-center">
          <p class="text-[12.5px] text-[var(--text-secondary)] m-0">{{ t('desktop.similar.loadError') }}</p>
          <button
            type="button"
            class="h-8 px-4 rounded-full border-0 bg-[var(--accent)] text-[var(--accent-fg)] text-[12px] font-semibold inline-flex items-center gap-1.5 cursor-pointer"
            @click="loadSimilarSongs(true)"
          >
            <Icon :icon="iconRefresh" class="w-3.5 h-3.5" />
            <span>{{ t('desktop.comments.retry') }}</span>
          </button>
        </div>

        <div v-else-if="!relatedSongs.length" class="flex-1 flex flex-col items-center justify-center gap-2 px-6 text-center text-[var(--text-tertiary)]">
          <p class="text-[12.5px] m-0">{{ t('desktop.similar.emptyResult') }}</p>
        </div>

        <div v-else class="flex-1 min-h-0 overflow-y-auto dt-scroll px-2.5 py-2 pb-16 space-y-1">
          <div
            v-for="(rs, idx) in relatedSongs"
            :key="rs.id || rs.hash || idx"
            class="group p-2 rounded-[13px] flex items-center gap-2.5 hover:bg-[var(--dt-hover-row)] cursor-pointer transition-colors"
            data-inspector-similar-row
            @click="player.playQueue(relatedSongs, idx)"
            @contextmenu.prevent="desktop.openContextMenu({ x: $event.clientX, y: $event.clientY, song: rs })"
          >
            <div class="relative w-10 h-10 rounded-[9px] overflow-hidden bg-[var(--bg-subtle)] shrink-0">
              <img v-if="rs.coverUrl" :src="rs.coverUrl" alt="" loading="lazy" class="w-full h-full object-cover" />
              <div v-else class="w-full h-full flex items-center justify-center text-[var(--text-tertiary)]">
                <Icon :icon="iconMusic" class="w-4 h-4" />
              </div>
              <div class="absolute inset-0 bg-black/40 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center text-white">
                <Icon :icon="iconPlayerPlayFilled" class="w-4 h-4" />
              </div>
            </div>

            <div class="flex-1 min-w-0">
              <div class="text-[12.5px] font-semibold text-[var(--text-primary)] truncate">
                {{ rs.title }}
              </div>
              <div class="text-[11px] text-[var(--text-secondary)] truncate mt-0.5">
                {{ rs.artist }}<span v-if="rs.album"> · {{ rs.album }}</span>
              </div>
            </div>

            <div class="flex items-center gap-0.5 opacity-0 group-hover:opacity-100 transition-opacity shrink-0">
              <button
                type="button"
                class="w-7 h-7 rounded-full border-0 bg-transparent hover:bg-[var(--bg-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] flex items-center justify-center cursor-pointer"
                :title="t('desktop.ctx.playNext')"
                @click.stop="
                  player.addToQueueNext(rs);
                  ui.showToast(t('desktop.ctx.playNext'));
                "
              >
                <Icon :icon="iconPlayerTrackNext" class="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                class="w-7 h-7 rounded-full border-0 bg-transparent hover:bg-[var(--bg-subtle)] flex items-center justify-center cursor-pointer"
                :title="isSongFavorited(rs) ? t('desktop.dock.unlike') : t('desktop.dock.like')"
                @click.stop="player.toggleFavorite(rs)"
              >
                <Icon
                  :icon="isSongFavorited(rs) ? iconHeartFilled : iconHeart"
                  class="w-3.5 h-3.5"
                  :class="isSongFavorited(rs) ? 'text-[#ff2d55]' : 'text-[var(--text-secondary)]'"
                />
              </button>
            </div>
          </div>
        </div>
      </div>
    </aside>
  </Transition>
</template>
