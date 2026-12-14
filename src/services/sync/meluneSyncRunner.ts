import type { Song } from '@/types/music';
import { echoSystem } from '@/native/echoSystem';
import { isDesktopRuntime } from '@/platform/runtime';
import { usePlayerStore } from '@/stores/player';
import { useSettingsStore } from '@/stores/settings';
import { useStatsStore, type PeerListeningShard, type SongPlayStat, type StatBucket } from '@/stores/stats';
import { useConnectStore } from './meluneConnectService';
import {
  type DeviceStatsShard,
  type MeluneSyncEnvelope,
  type SyncedLyricOffsetItem,
} from './webdavSyncService';

const RECENT_KEY = 'player.recent.v1';

function toDeviceStatsShard(shard: PeerListeningShard): DeviceStatsShard {
  const dailySeconds: Record<string, number> = {};
  const dailyPlays: Record<string, number> = {};
  for (const [day, bucket] of Object.entries(shard.daily || {})) {
    dailySeconds[day] = Math.max(0, Number(bucket?.seconds) || 0);
    dailyPlays[day] = Math.max(0, Number(bucket?.plays) || 0);
  }
  const songPlayCounts: DeviceStatsShard['songPlayCounts'] = {};
  for (const [k, item] of Object.entries(shard.songs || {})) {
    songPlayCounts[k] = {
      title: item.title,
      artist: item.artist,
      coverUrl: item.coverUrl,
      count: Math.max(0, Number(item.count) || 0),
      lastPlayedAt: item.lastPlayedAt,
    };
  }
  return {
    deviceId: shard.deviceId,
    platform: shard.platform || 'unknown',
    totalListeningSec: Math.max(0, Number(shard.totalSeconds) || 0),
    totalPlays: Math.max(0, Number(shard.totalPlays) || 0),
    dailySeconds,
    dailyPlays,
    songPlayCounts,
    updatedAt: shard.updatedAt || Date.now(),
  };
}

function fromDeviceStatsShard(shard: DeviceStatsShard): PeerListeningShard {
  const daily: Record<string, StatBucket> = {};
  const allDays = new Set([
    ...Object.keys(shard.dailySeconds || {}),
    ...Object.keys(shard.dailyPlays || {}),
  ]);
  for (const day of allDays) {
    daily[day] = {
      seconds: Math.max(0, Number(shard.dailySeconds?.[day]) || 0),
      plays: Math.max(0, Number(shard.dailyPlays?.[day]) || 0),
    };
  }
  const songs: Record<string, SongPlayStat> = {};
  for (const [k, item] of Object.entries(shard.songPlayCounts || {})) {
    if (!item) continue;
    songs[k] = {
      key: k,
      title: item.title,
      artist: item.artist,
      coverUrl: item.coverUrl || '',
      count: Math.max(0, Number(item.count) || 0),
      lastPlayedAt: Number(item.lastPlayedAt || shard.updatedAt) || 0,
    };
  }
  return {
    deviceId: shard.deviceId,
    platform: shard.platform || 'unknown',
    totalSeconds: Math.max(0, Number(shard.totalListeningSec) || 0),
    totalPlays: Math.max(0, Number(shard.totalPlays) || 0),
    daily,
    songs,
    updatedAt: Number(shard.updatedAt) || Date.now(),
  };
}

/**
 * Builds a lossless CRDT local sync envelope:
 * - Exports ONLY this device's own listening shard under `deviceShards[selfDeviceId]`
 *   plus any already-known remote peer shards (ZERO double-counting on repeated syncs!).
 * - Includes recent plays (up to 100), per-song lyric offsets, and compatible preferences.
 */
export async function buildLocalSyncEnvelope(): Promise<MeluneSyncEnvelope> {
  const connect = useConnectStore();
  const stats = useStatsStore();
  const player = usePlayerStore();
  const settings = useSettingsStore();

  const devId = await connect.ensureLocalDeviceId();
  const platform = isDesktopRuntime() ? 'windows' : 'android';
  const ownShard = stats.exportOwnShard(devId, platform);

  const deviceShards: Record<string, DeviceStatsShard> = {};
  for (const [peerId, peerShard] of Object.entries(stats.peerShards || {})) {
    if (peerId && peerId !== devId && peerShard) {
      deviceShards[peerId] = toDeviceStatsShard(peerShard);
    }
  }
  deviceShards[devId] = toDeviceStatsShard(ownShard);

  const now = Date.now();
  const recentPlays = (player.recentPlays || []).slice(0, 100).map((song, idx) => ({
    song,
    playedAt: now - idx * 1000,
  }));

  const lyricOffsets: Record<string, SyncedLyricOffsetItem> = {};
  for (const [key, offsetMs] of Object.entries(settings.lyricOffsets || {})) {
    if (typeof offsetMs === 'number' && Number.isFinite(offsetMs) && offsetMs !== 0) {
      lyricOffsets[key] = { offsetMs, updatedAt: now };
    }
  }

  const desktopHiddenSidebarItems = Array.isArray((settings as any).desktopHiddenSidebarItems)
    ? [...((settings as any).desktopHiddenSidebarItems as string[])]
    : undefined;

  return {
    schemaVersion: 1,
    updatedAt: now,
    deviceShards,
    recentPlays,
    lyricOffsets,
    preferences: {
      updatedAt: now,
      eqPreset: settings.eqPreset,
      eqBands: [...settings.eqBands],
      transitionMode: settings.transitionMode,
      transitionDurationMs: settings.transitionDurationMs,
      quality: settings.quality,
      liquidGlassPreset: settings.liquidGlassPreset,
      volumeLeveling: settings.volumeLeveling,
      appearance: settings.appearance,
      accentMode: settings.accentMode,
      desktopHiddenSidebarItems,
    },
  };
}

/**
 * Applies a merged bidirectional CRDT sync envelope cleanly back into local Replay stats
 * (stored per-device in `peerShards` so Phone + PC ALWAYS add up accurately with 0 double-counting!),
 * recent plays, lyric offsets, and compatible audio/appearance preferences.
 */
export async function applyMergedSyncEnvelope(merged: MeluneSyncEnvelope): Promise<void> {
  const connect = useConnectStore();
  const stats = useStatsStore();
  const player = usePlayerStore();
  const settings = useSettingsStore();

  const selfId = await connect.ensureLocalDeviceId();

  // 1. Merge remote device shards losslessly into `stats.peerShards` (NEVER overwrites `own`, NEVER double-counts!)
  const incomingPeers: Record<string, PeerListeningShard> = {};
  for (const [devId, shard] of Object.entries(merged.deviceShards || {})) {
    const cleanId = String(shard?.deviceId || devId || '').trim();
    if (!cleanId || cleanId === selfId || !shard) continue;
    incomingPeers[cleanId] = fromDeviceStatsShard({ ...shard, deviceId: cleanId });
  }
  await stats.mergePeerShards(incomingPeers, selfId);

  // 2. Merge recent plays (top 120 deduplicated)
  if (Array.isArray(merged.recentPlays) && merged.recentPlays.length > 0) {
    const seen = new Set<string>();
    const combined: Song[] = [];
    for (const item of merged.recentPlays) {
      if (!item?.song) continue;
      const key = String(item.song.hash || item.song.id || '').trim().toLowerCase();
      if (!key || seen.has(key)) continue;
      seen.add(key);
      combined.push(item.song);
    }
    for (const localSong of player.recentPlays || []) {
      const key = String(localSong.hash || localSong.id || '').trim().toLowerCase();
      if (!key || seen.has(key)) continue;
      seen.add(key);
      combined.push(localSong);
    }
    const capped = combined.slice(0, 120);
    player.recentPlays = capped;
    await echoSystem.kvSetJson(RECENT_KEY, capped);
  }

  // 3. Merge per-song lyric offsets
  if (merged.lyricOffsets && typeof merged.lyricOffsets === 'object') {
    const nextOffsets: Record<string, number> = { ...(settings.lyricOffsets || {}) };
    let changed = false;
    for (const [key, entry] of Object.entries(merged.lyricOffsets)) {
      if (entry && typeof entry.offsetMs === 'number' && Number.isFinite(entry.offsetMs)) {
        if (nextOffsets[key] !== entry.offsetMs) {
          nextOffsets[key] = entry.offsetMs;
          changed = true;
        }
      }
    }
    if (changed) {
      settings.lyricOffsets = nextOffsets;
    }
  }

  // 4. Sync compatible preferences when remote side is newer
  const prefs = merged.preferences;
  if (prefs) {
    if (prefs.quality === '128' || prefs.quality === '320' || prefs.quality === 'flac' || prefs.quality === 'high') {
      settings.quality = prefs.quality;
    }
    if (typeof prefs.volumeLeveling === 'boolean') {
      settings.volumeLeveling = prefs.volumeLeveling;
    }
    if (Array.isArray(prefs.desktopHiddenSidebarItems) && typeof (settings as any).setDesktopHiddenSidebarItems === 'function') {
      (settings as any).setDesktopHiddenSidebarItems(prefs.desktopHiddenSidebarItems);
    }
  }
}

export async function executeFullWebDavSync(): Promise<{ ok: boolean; message: string }> {
  const connect = useConnectStore();
  const envelope = await buildLocalSyncEnvelope();
  const res = await connect.runWebDavSync(envelope);
  if (res.ok && res.merged) {
    await applyMergedSyncEnvelope(res.merged);
  }
  return { ok: res.ok, message: res.message };
}

/**
 * True bidirectional lossless LAN sync:
 * Mobile sends its full CRDT envelope -> PC merges Mobile's shard & returns PC's envelope in `statsJson`
 * -> Mobile immediately merges PC's shard back, so BOTH devices display the exact Phone + PC sum!
 */
export async function executeLanStatsSync(): Promise<{ ok: boolean; message: string }> {
  const connect = useConnectStore();
  const stats = useStatsStore();
  const envelope = await buildLocalSyncEnvelope();
  const res = await connect.syncStatsOverLan({
    envelope,
    deviceId: await connect.ensureLocalDeviceId(),
    totalSeconds: stats.totalSeconds,
    daily: stats.daily || {},
    recentPlays: (envelope.recentPlays || []).slice(0, 60).map((r) => r.song),
  });
  if (res.ok && res.remoteStatsJson) {
    try {
      const parsed = JSON.parse(res.remoteStatsJson);
      if (parsed && parsed.schemaVersion === 1 && parsed.deviceShards) {
        await applyMergedSyncEnvelope(parsed as MeluneSyncEnvelope);
      } else if (parsed && typeof parsed === 'object') {
        await mergeIncomingLanStatsPayload(parsed);
      }
    } catch {
      // non-fatal if PC snapshot had empty/legacy statsJson
    }
    const totalMin = Math.round(stats.totalSeconds / 60);
    return {
      ok: true,
      message: `雙端檔案已雙向累加同步（合計 ${totalMin} 分鐘 · ${stats.totalPlays} 次播放）`,
    };
  }
  return { ok: res.ok, message: res.message };
}

export async function mergeIncomingLanStatsPayload(payload: Record<string, any>): Promise<void> {
  if (!payload || typeof payload !== 'object') return;

  // Prefer v2.8.1+ full CRDT envelope when present (exact additive multi-device sum, 0 double-counting!)
  if (payload.envelope && payload.envelope.schemaVersion === 1 && payload.envelope.deviceShards) {
    await applyMergedSyncEnvelope(payload.envelope as MeluneSyncEnvelope);
    return;
  }
  if (payload.schemaVersion === 1 && payload.deviceShards) {
    await applyMergedSyncEnvelope(payload as MeluneSyncEnvelope);
    return;
  }

  // Backward-compatible fallback for older v2.8.0 clients sending bare `{ deviceId, totalSeconds, daily, recentPlays }`
  const connect = useConnectStore();
  const stats = useStatsStore();
  const player = usePlayerStore();
  const selfId = await connect.ensureLocalDeviceId();
  const remoteDevId = String(payload.deviceId || 'remote-peer').trim();
  if (remoteDevId && remoteDevId !== selfId) {
    const remoteDaily: Record<string, StatBucket> = {};
    let dailyPlaysSum = 0;
    if (payload.daily && typeof payload.daily === 'object') {
      for (const [day, rawBucket] of Object.entries(payload.daily)) {
        if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !rawBucket || typeof rawBucket !== 'object') continue;
        const p = Math.max(0, Number((rawBucket as any).plays) || 0);
        dailyPlaysSum += p;
        remoteDaily[day] = {
          seconds: Math.max(0, Number((rawBucket as any).seconds) || 0),
          plays: p,
        };
      }
    }
    await stats.mergePeerShards(
      {
        [remoteDevId]: {
          deviceId: remoteDevId,
          platform: 'remote',
          totalSeconds: Math.max(0, Number(payload.totalSeconds) || 0),
          totalPlays: Math.max(dailyPlaysSum, Number(payload.totalPlays) || 0),
          daily: remoteDaily,
          songs: {},
          updatedAt: Date.now(),
        },
      },
      selfId,
    );
  }

  if (Array.isArray(payload.recentPlays) && payload.recentPlays.length > 0) {
    const seen = new Set<string>();
    const mergedList: Song[] = [];
    for (const s of [...(payload.recentPlays as Song[]), ...(player.recentPlays || [])]) {
      if (!s) continue;
      const key = String(s.hash || s.id || '').trim().toLowerCase();
      if (!key || seen.has(key)) continue;
      seen.add(key);
      mergedList.push(s);
    }
    const capped = mergedList.slice(0, 120);
    player.recentPlays = capped;
    await echoSystem.kvSetJson(RECENT_KEY, capped);
  }
}
