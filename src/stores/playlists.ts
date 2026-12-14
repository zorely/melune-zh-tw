import { defineStore } from 'pinia';
import { computed, ref } from 'vue';
import type { PlaylistSummary, Song } from '@/types/music';
import { kugouApi } from '@/services/kugou/kugouEngine';
import { echoSystem } from '@/native/echoSystem';
import {
  backfillMissingPlaylistCovers,
  getPlaylistCacheKey,
  recordPlaylistCoversFromSongs,
} from '@/services/playback/playlistCoverResolver';
import {
  deletePlaylistSnapshot,
  prependSongsToPlaylistSnapshot,
  readPlaylistSnapshot,
  removeSongsFromPlaylistSnapshot,
  stampPlaylistSnapshotVersion,
  writePlaylistSnapshot,
} from '@/services/playback/playlistSnapshotCache';
import { useAccountsStore } from './accounts';
import { usePlayerStore } from './player';

const PLAYLISTS_LIST_PREFIX = 'playlists.list.v1:';
const PENDING_GUARD_TTL_MS = 25_000;
const CLOUD_RECONCILE_DELAY_MS = 1800;

export interface PendingCreatedGuard {
  playlist: PlaylistSummary;
  expiresAt: number;
}

export interface PendingCountGuard {
  minCount?: number;
  maxCount?: number;
  fallbackCoverUrl?: string;
  expiresAt: number;
}

export interface PendingDeletedGuard {
  id: string;
  listId?: string;
  globalCollectionId?: string;
  expiresAt: number;
}

export interface PendingPlaylistGuards {
  created: PendingCreatedGuard[];
  counts: Record<string, PendingCountGuard>;
  deleted: PendingDeletedGuard[];
}

function collectPlaylistMatchKeys(
  pl: Pick<PlaylistSummary, 'id' | 'listId' | 'globalCollectionId'>,
): string[] {
  const keys: string[] = [];
  const push = (val?: string) => {
    const clean = String(val || '').trim();
    if (clean && !keys.includes(clean)) keys.push(clean);
  };
  push(pl.listId);
  push(pl.id);
  push(pl.globalCollectionId);
  return keys;
}

function matchesDeletedGuard(pl: PlaylistSummary, g: PendingDeletedGuard): boolean {
  if (g.listId && pl.listId && pl.listId === g.listId) return true;
  if (g.id && (pl.id === g.id || pl.listId === g.id)) return true;
  if (g.globalCollectionId && pl.globalCollectionId && pl.globalCollectionId === g.globalCollectionId) return true;
  return false;
}

function matchesCreatedPlaylist(cloudItem: PlaylistSummary, optimistic: PlaylistSummary): boolean {
  if (optimistic.listId && cloudItem.listId && cloudItem.listId === optimistic.listId) return true;
  if (
    optimistic.globalCollectionId &&
    cloudItem.globalCollectionId &&
    cloudItem.globalCollectionId === optimistic.globalCollectionId
  ) {
    return true;
  }
  if (optimistic.id && !optimistic.id.startsWith('local-') && cloudItem.id === optimistic.id) return true;
  if (
    !cloudItem.isFavorite &&
    cloudItem.isOwner !== false &&
    cloudItem.name.trim() === optimistic.name.trim()
  ) {
    return true;
  }
  return false;
}

function applyCountGuardsToItem(
  item: PlaylistSummary,
  counts: Record<string, PendingCountGuard>,
  now: number,
  extraKeys: string[] = [],
): PlaylistSummary {
  const keys = [...collectPlaylistMatchKeys(item)];
  for (const k of extraKeys) {
    if (k && !keys.includes(k)) keys.push(k);
  }
  let nextCount = item.trackCount;
  let nextCover = item.coverUrl;

  for (const key of keys) {
    const guard = counts[key];
    if (!guard || guard.expiresAt <= now) continue;
    if (typeof guard.minCount === 'number' && nextCount < guard.minCount) {
      nextCount = guard.minCount;
    }
    if (typeof guard.maxCount === 'number' && nextCount > guard.maxCount) {
      nextCount = guard.maxCount;
    }
    if (!nextCover && guard.fallbackCoverUrl) {
      nextCover = guard.fallbackCoverUrl;
    }
  }

  if (nextCount === item.trackCount && nextCover === item.coverUrl) {
    return item;
  }
  return {
    ...item,
    trackCount: nextCount,
    coverUrl: nextCover,
  };
}

/**
 * Pure merge helper protecting newly created playlists, optimistic track counts,
 * first-track cover backfills, and deleted playlists against KuGou `/user/playlist`
 * 1–3s CDN replication lag.
 */
export function mergeCloudPlaylistsWithPendingGuards(
  cloudList: readonly PlaylistSummary[],
  guards: PendingPlaylistGuards,
  now = Date.now(),
): PlaylistSummary[] {
  const activeDeleted = guards.deleted.filter((g) => g.expiresAt > now);
  const activeCreated = guards.created.filter((g) => g.expiresAt > now);

  // 1. Exclude recently deleted playlists so stale cloud responses never resurrect them
  const merged: PlaylistSummary[] = [];
  for (const raw of cloudList) {
    if (activeDeleted.some((g) => matchesDeletedGuard(raw, g))) {
      continue;
    }
    merged.push(applyCountGuardsToItem({ ...raw }, guards.counts, now));
  }

  // 2. Preserve recently created playlists until KuGou cloud catches up
  const missingCreated: PlaylistSummary[] = [];
  for (const entry of activeCreated) {
    const optimistic = entry.playlist;
    const optKeys = collectPlaylistMatchKeys(optimistic);
    const existingIdx = merged.findIndex((item) => matchesCreatedPlaylist(item, optimistic));
    if (existingIdx >= 0) {
      const updated = applyCountGuardsToItem(merged[existingIdx], guards.counts, now, optKeys);
      merged[existingIdx] = {
        ...updated,
        coverUrl: updated.coverUrl || optimistic.coverUrl,
        trackCount: Math.max(updated.trackCount, optimistic.trackCount),
      };
    } else {
      missingCreated.push(applyCountGuardsToItem({ ...optimistic }, guards.counts, now));
    }
  }

  if (missingCreated.length > 0) {
    const favIdx = merged.findIndex((p) => p.isFavorite);
    const insertAt = favIdx >= 0 ? favIdx + 1 : 0;
    merged.splice(insertAt, 0, ...missingCreated);
  }

  return merged;
}

/**
 * Mirrors an optimistic local snapshot saved under a temporary `listId` onto the real
 * cloud `globalCollectionId` key once `/user/playlist` reconcile resolves it, preventing
 * an empty-snapshot miss when reopening a freshly created playlist that already had songs added.
 */
export async function mirrorPlaylistSnapshotOnIdUpgrade(
  oldCacheKey: string,
  newCacheKey: string,
  cloudMeta?: { totalVer?: number; trackCount?: number },
): Promise<boolean> {
  const fromKey = String(oldCacheKey || '').trim();
  const toKey = String(newCacheKey || '').trim();
  if (!fromKey || !toKey || fromKey === toKey) return false;
  const oldSnap = await readPlaylistSnapshot(fromKey);
  if (!oldSnap || !oldSnap.songs.length) return false;
  const existingNew = await readPlaylistSnapshot(toKey);
  if (existingNew && existingNew.songs.length >= oldSnap.songs.length && existingNew.updatedAt >= oldSnap.updatedAt) {
    return false;
  }
  await writePlaylistSnapshot(
    toKey,
    oldSnap.songs,
    Math.max(oldSnap.totalCount, cloudMeta?.trackCount ?? 0),
    cloudMeta?.totalVer || oldSnap.totalVer,
  );
  return true;
}

export const usePlaylistsStore = defineStore('playlists', () => {
  const playlists = ref<PlaylistSummary[]>([]);
  const loading = ref(false);
  const loadedUserId = ref('');
  const lastSyncError = ref('');
  const playlistMutationSeq = ref(0);

  const guards: PendingPlaylistGuards = {
    created: [],
    counts: {},
    deleted: [],
  };
  const reconcileTimers = new Map<string, ReturnType<typeof setTimeout>>();

  const accounts = useAccountsStore();
  const player = usePlayerStore();

  const favoritePlaylist = computed(() => playlists.value.find((p) => p.isFavorite) || null);
  const createdPlaylists = computed(() =>
    playlists.value.filter((p) => !p.isFavorite && p.isOwner !== false),
  );
  const collectedPlaylists = computed(() =>
    playlists.value.filter((p) => !p.isFavorite && p.isOwner === false),
  );
  /** All playlists the user can add songs into ("我喜歡" first, then all self-created playlists). */
  const editablePlaylists = computed<PlaylistSummary[]>(() => {
    const out: PlaylistSummary[] = [];
    if (favoritePlaylist.value) out.push(favoritePlaylist.value);
    out.push(...createdPlaylists.value);
    return out;
  });

  function clearReconcileTimers() {
    for (const timer of reconcileTimers.values()) {
      clearTimeout(timer);
    }
    reconcileTimers.clear();
  }

  function pruneExpiredGuards(now = Date.now()) {
    guards.created = guards.created.filter((g) => g.expiresAt > now);
    guards.deleted = guards.deleted.filter((g) => g.expiresAt > now);
    for (const key of Object.keys(guards.counts)) {
      if (guards.counts[key].expiresAt <= now) {
        delete guards.counts[key];
      }
    }
  }

  function persistPlaylistsNow(uid?: string) {
    const activeUid = uid || loadedUserId.value || accounts.activeAccount?.userid || '';
    if (!activeUid) return;
    void echoSystem.kvSetJson(`${PLAYLISTS_LIST_PREFIX}${activeUid}`, playlists.value);
  }

  function scheduleCloudReconcile(
    key: string,
    opts?: { cacheKey?: string; targetListId?: string; playlistId?: string },
    delayMs = CLOUD_RECONCILE_DELAY_MS,
  ) {
    const existing = reconcileTimers.get(key);
    if (existing) clearTimeout(existing);
    const timer = setTimeout(() => {
      reconcileTimers.delete(key);
      void fetchPlaylists(true).then(async (freshList) => {
        if (!opts?.cacheKey) return;
        const fresh = freshList.find(
          (p) =>
            (opts.targetListId && p.listId === opts.targetListId) ||
            (opts.playlistId && p.id === opts.playlistId),
        );
        if (!fresh) return;
        const freshCacheKey = getPlaylistCacheKey(fresh);
        if (freshCacheKey && freshCacheKey !== opts.cacheKey) {
          await mirrorPlaylistSnapshotOnIdUpgrade(opts.cacheKey, freshCacheKey, {
            totalVer: fresh.totalVer,
            trackCount: fresh.trackCount,
          });
        }
        if (fresh.totalVer) {
          await stampPlaylistSnapshotVersion(freshCacheKey || opts.cacheKey, fresh.totalVer, fresh.trackCount);
        }
      });
    }, delayMs);
    reconcileTimers.set(key, timer);
  }

  function reset() {
    clearReconcileTimers();
    guards.created = [];
    guards.counts = {};
    guards.deleted = [];
    playlists.value = [];
    loadedUserId.value = '';
    lastSyncError.value = '';
  }

  function findById(globalOrListId: string): PlaylistSummary | null {
    const clean = String(globalOrListId || '').trim();
    if (!clean) return null;
    return (
      playlists.value.find(
        (p) => p.globalCollectionId === clean || p.listId === clean || p.id === clean,
      ) || null
    );
  }

  function isCollected(globalCollectionId: string): PlaylistSummary | null {
    const clean = String(globalCollectionId || '').trim();
    if (!clean) return null;
    return (
      playlists.value.find(
        (p) => p.globalCollectionId === clean || p.id === clean,
      ) || null
    );
  }

  async function fetchPlaylists(force = false): Promise<PlaylistSummary[]> {
    const uid = accounts.activeAccount?.userid || '';
    if (!accounts.isLoggedIn || !uid) {
      reset();
      return [];
    }

    if (loadedUserId.value && loadedUserId.value !== uid) {
      clearReconcileTimers();
      guards.created = [];
      guards.counts = {};
      guards.deleted = [];
    }

    // 1. Instant 0ms SQLite cache hydration on cold start / account switch (zero skeleton wait!)
    if (loadedUserId.value !== uid || playlists.value.length === 0) {
      const cached = await echoSystem.kvGetJson<PlaylistSummary[]>(`${PLAYLISTS_LIST_PREFIX}${uid}`, []);
      if (Array.isArray(cached) && cached.length > 0) {
        playlists.value = mergeCloudPlaylistsWithPendingGuards(cached, guards);
        loadedUserId.value = uid;
      }
    }

    if (!force && loadedUserId.value === uid && playlists.value.length > 0) {
      return playlists.value;
    }

    const hadLocal = playlists.value.length > 0;
    if (!hadLocal) loading.value = true;
    lastSyncError.value = '';
    try {
      const list = await kugouApi.getUserPlaylists();
      if (list.length > 0 || !hadLocal) {
        const now = Date.now();
        pruneExpiredGuards(now);
        const merged = mergeCloudPlaylistsWithPendingGuards(list, guards, now);
        playlists.value = merged;
        loadedUserId.value = uid;
        void echoSystem.kvSetJson(`${PLAYLISTS_LIST_PREFIX}${uid}`, merged);
        void backfillMissingPlaylistCovers(merged);
      }
      return playlists.value;
    } catch (err: any) {
      lastSyncError.value = String(err?.message || '').trim() || '雲端播放清單同步失敗，請稍後重試';
      // Offline / weak network: gracefully keep cached playlist list
      return playlists.value;
    } finally {
      loading.value = false;
    }
  }

  async function createPlaylist(options: { name: string; isPrivate?: boolean }): Promise<PlaylistSummary | null> {
    const cleanName = options.name.trim();
    if (!cleanName) return null;
    const res = await kugouApi.createPlaylist(cleanName, Boolean(options.isPrivate));
    if (!res.ok) {
      throw new Error(res.message || '建立播放清單失敗');
    }

    const now = Date.now();
    const uid = accounts.activeAccount?.userid || '';
    const optimisticId = res.listId || res.globalCollectionId || `local-${now}`;
    const optimistic: PlaylistSummary = {
      id: optimisticId,
      listId: res.listId || undefined,
      globalCollectionId: res.globalCollectionId || '',
      name: cleanName,
      coverUrl: '',
      trackCount: 0,
      creator: accounts.activeAccount?.nickname || '',
      description: '',
      isFavorite: false,
      isOwner: true,
      isPrivate: Boolean(options.isPrivate),
    };

    // 0ms optimistic insertion + 25s anti-wipe guard so stale KuGou /user/playlist never erases it
    guards.created = [
      { playlist: optimistic, expiresAt: now + PENDING_GUARD_TTL_MS },
      ...guards.created.filter((g) => g.expiresAt > now && !matchesCreatedPlaylist(optimistic, g.playlist)),
    ];
    playlists.value = mergeCloudPlaylistsWithPendingGuards(playlists.value, guards, now);
    if (uid) loadedUserId.value = uid;
    playlistMutationSeq.value += 1;
    persistPlaylistsNow(uid);

    if (res.listId) {
      // We already have a valid cloud listId -> return in 0ms and reconcile cloud metadata smoothly
      scheduleCloudReconcile(`create:${res.listId}`);
      return (
        playlists.value.find((p) => p.listId === res.listId || p.id === optimisticId) || optimistic
      );
    }

    // Rare fallback when /playlist/add omitted listId: fetch once to resolve real listId while guard preserves item
    const list = await fetchPlaylists(true);
    scheduleCloudReconcile(`create:${optimisticId}`);
    return (
      list.find((p) => !p.isFavorite && p.isOwner !== false && p.name === cleanName) || optimistic
    );
  }

  async function updatePlaylist(options: {
    listId: string;
    name: string;
    intro?: string;
    totalVer?: number;
  }): Promise<boolean> {
    const cleanName = options.name.trim();
    if (!options.listId || !cleanName) return false;
    const target = playlists.value.find((p) => p.listId === options.listId || p.id === options.listId);
    const res = await kugouApi.updatePlaylist({
      listId: options.listId,
      name: cleanName,
      intro: options.intro ?? target?.description ?? '',
      totalVer: options.totalVer ?? target?.totalVer ?? 0,
    });
    if (!res.ok) {
      throw new Error(res.message || '更新播放清單失敗');
    }
    if (target) {
      target.name = cleanName;
      if (options.intro !== undefined) target.description = options.intro;
    }
    for (const g of guards.created) {
      if (g.playlist.listId === options.listId || g.playlist.id === options.listId) {
        g.playlist.name = cleanName;
        if (options.intro !== undefined) g.playlist.description = options.intro;
      }
    }
    playlistMutationSeq.value += 1;
    persistPlaylistsNow();
    scheduleCloudReconcile(`update:${options.listId}`);
    return true;
  }

  async function deletePlaylist(pl: Pick<PlaylistSummary, 'id' | 'listId' | 'globalCollectionId'>): Promise<boolean> {
    const targetListId = pl.listId || pl.id;
    if (!targetListId) return false;
    const res = await kugouApi.deletePlaylist(targetListId);
    if (!res.ok) {
      throw new Error(res.message || '刪除播放清單失敗');
    }
    const now = Date.now();
    const deleteGuard: PendingDeletedGuard = {
      id: pl.id,
      listId: pl.listId || targetListId,
      globalCollectionId: pl.globalCollectionId || undefined,
      expiresAt: now + PENDING_GUARD_TTL_MS,
    };
    guards.deleted.push(deleteGuard);
    guards.created = guards.created.filter((g) => !matchesDeletedGuard(g.playlist, deleteGuard));
    for (const key of collectPlaylistMatchKeys(pl)) {
      delete guards.counts[key];
    }

    const cacheKey = getPlaylistCacheKey({
      id: pl.id,
      listId: pl.listId,
      globalCollectionId: pl.globalCollectionId,
    });
    playlists.value = playlists.value.filter(
      (item) => !matchesDeletedGuard(item, deleteGuard),
    );
    playlistMutationSeq.value += 1;
    persistPlaylistsNow();
    void deletePlaylistSnapshot(cacheKey);
    scheduleCloudReconcile(`delete:${targetListId}`);
    return true;
  }

  async function collectPlaylist(options: {
    name: string;
    globalCollectionId: string;
    createUserId?: string;
    createListId?: string;
  }): Promise<boolean> {
    const res = await kugouApi.collectPlaylist(options);
    if (!res.ok) {
      throw new Error(res.message || '收藏播放清單失敗');
    }
    playlistMutationSeq.value += 1;
    await fetchPlaylists(true);
    return true;
  }

  async function addSongsToPlaylist(playlist: PlaylistSummary, songs: Song[]): Promise<number> {
    const targetListId = playlist.listId || playlist.id;
    const validSongs = songs.filter((s) => Boolean(s?.hash));
    if (!targetListId || !validSongs.length) return 0;

    // Chunk at 30 songs per call so large batch additions never hit KuGou payload limits
    for (let i = 0; i < validSongs.length; i += 30) {
      const chunk = validSongs.slice(i, i + 30);
      await kugouApi.addTracksToPlaylist(targetListId, chunk);
    }

    const now = Date.now();
    const firstCover = validSongs.find((s) => Boolean(s.coverUrl))?.coverUrl || '';
    const found = playlists.value.find(
      (p) =>
        p.listId === targetListId ||
        p.id === playlist.id ||
        (playlist.globalCollectionId && p.globalCollectionId === playlist.globalCollectionId),
    );
    const baseCount = found ? found.trackCount : playlist.trackCount || 0;
    const nextCount = baseCount + validSongs.length;

    if (found) {
      found.trackCount = nextCount;
      if (!found.coverUrl && firstCover) {
        found.coverUrl = firstCover;
      }
    }
    // Keep any matching pendingCreated entry aligned too
    for (const g of guards.created) {
      if (g.playlist.listId === targetListId || g.playlist.id === playlist.id) {
        g.playlist.trackCount = Math.max(g.playlist.trackCount, nextCount);
        if (!g.playlist.coverUrl && firstCover) {
          g.playlist.coverUrl = firstCover;
        }
      }
    }

    // 25s minimum-count & cover guard so delayed KuGou cloud cache NEVER rolls trackCount back to 0!
    const guardKeys = collectPlaylistMatchKeys(found || playlist);
    if (!guardKeys.includes(targetListId)) guardKeys.push(targetListId);
    for (const key of guardKeys) {
      const prev = guards.counts[key];
      const prevMin = prev && prev.expiresAt > now ? prev.minCount ?? 0 : 0;
      guards.counts[key] = {
        minCount: Math.max(prevMin, nextCount),
        fallbackCoverUrl: firstCover || found?.coverUrl || prev?.fallbackCoverUrl || '',
        expiresAt: now + PENDING_GUARD_TTL_MS,
      };
    }

    const cacheKey = getPlaylistCacheKey(found || playlist);
    if (firstCover) {
      recordPlaylistCoversFromSongs(cacheKey, validSongs);
    }
    await prependSongsToPlaylistSnapshot(cacheKey, validSongs);
    if (playlist.isFavorite) {
      const nextFav = new Set(player.favoriteHashes);
      for (const s of validSongs) {
        if (s.hash) nextFav.add(s.hash.toLowerCase());
      }
      player.favoriteHashes = nextFav;
    }

    playlistMutationSeq.value += 1;
    persistPlaylistsNow();

    // Delayed cloud reconcile (1800ms) avoids KuGou's immediate stale CDN response
    scheduleCloudReconcile(`tracks:${targetListId}`, {
      cacheKey,
      targetListId,
      playlistId: playlist.id,
    });
    return validSongs.length;
  }

  async function removeSongsFromPlaylist(
    playlist: Pick<PlaylistSummary, 'id' | 'listId' | 'isFavorite'> & { globalCollectionId?: string },
    songs: Song[],
  ): Promise<number> {
    const targetListId = playlist.listId || playlist.id;
    const fileIds = songs.map((s) => Number(s.fileId || 0)).filter((fid) => Number.isFinite(fid) && fid > 0);
    if (!targetListId || !fileIds.length) return 0;

    for (let i = 0; i < fileIds.length; i += 50) {
      const chunk = fileIds.slice(i, i + 50);
      await kugouApi.removeTracksFromPlaylist(targetListId, chunk);
    }

    const now = Date.now();
    const found = playlists.value.find(
      (p) =>
        p.listId === targetListId ||
        p.id === playlist.id ||
        (playlist.globalCollectionId && p.globalCollectionId === playlist.globalCollectionId),
    );
    const nextCount = Math.max(0, (found?.trackCount ?? 0) - fileIds.length);
    if (found) {
      found.trackCount = nextCount;
    }

    const guardKeys = collectPlaylistMatchKeys({
      id: found?.id || playlist.id,
      listId: found?.listId || playlist.listId,
      globalCollectionId: found?.globalCollectionId || playlist.globalCollectionId || '',
    });
    if (!guardKeys.includes(targetListId)) guardKeys.push(targetListId);
    for (const key of guardKeys) {
      guards.counts[key] = {
        maxCount: nextCount,
        fallbackCoverUrl: found?.coverUrl || '',
        expiresAt: now + PENDING_GUARD_TTL_MS,
      };
    }

    const cacheKey = getPlaylistCacheKey({
      id: playlist.id,
      listId: playlist.listId,
      globalCollectionId: playlist.globalCollectionId || found?.globalCollectionId || '',
    });
    await removeSongsFromPlaylistSnapshot(cacheKey, songs);
    if (playlist.isFavorite) {
      const nextFav = new Set(player.favoriteHashes);
      for (const s of songs) {
        if (s.hash) nextFav.delete(s.hash.toLowerCase());
      }
      player.favoriteHashes = nextFav;
    }

    playlistMutationSeq.value += 1;
    persistPlaylistsNow();

    scheduleCloudReconcile(`tracks:${targetListId}`, {
      cacheKey,
      targetListId,
      playlistId: playlist.id,
    });
    return fileIds.length;
  }

  return {
    playlists,
    loading,
    lastSyncError,
    playlistMutationSeq,
    favoritePlaylist,
    createdPlaylists,
    collectedPlaylists,
    editablePlaylists,
    reset,
    findById,
    isCollected,
    fetchPlaylists,
    createPlaylist,
    updatePlaylist,
    deletePlaylist,
    collectPlaylist,
    addSongsToPlaylist,
    removeSongsFromPlaylist,
  };
});
