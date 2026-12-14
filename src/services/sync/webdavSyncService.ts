import { nativeHttpRequest } from '@/native/echoHttp';
import { echoSystem } from '@/native/echoSystem';
import type { Song } from '@/types/music';

const WEBDAV_CONFIG_KEY = 'sync.webdav.config.v1';
const WEBDAV_FILE_NAME = 'melune-sync-v1.json';

export type WebDavPresetId = 'jianguoyun' | 'alist' | 'nextcloud' | 'custom';

export interface WebDavConfig {
  enabled: boolean;
  preset: WebDavPresetId;
  endpointUrl: string;
  username: string;
  password: string;
  autoSyncOnLaunch: boolean;
  lastSyncAt: number;
  lastSyncSummary: string;
}

export const DEFAULT_WEBDAV_CONFIG: WebDavConfig = {
  enabled: false,
  preset: 'jianguoyun',
  endpointUrl: 'https://dav.jianguoyun.com/dav/MIYIN/',
  username: '',
  password: '',
  autoSyncOnLaunch: true,
  lastSyncAt: 0,
  lastSyncSummary: '',
};

export const WEBDAV_PRESETS: ReadonlyArray<{
  id: WebDavPresetId;
  label: string;
  placeholderUrl: string;
  hint: string;
}> = [
  {
    id: 'jianguoyun',
    label: '堅果雲',
    placeholderUrl: 'https://dav.jianguoyun.com/dav/MIYIN/',
    hint: '在堅果雲網頁版「安全選項 -> 第三方應用管理」新增應用密碼即可',
  },
  {
    id: 'alist',
    label: 'Alist / OpenList',
    placeholderUrl: 'https://your-alist.example.com/dav/MIYIN/',
    hint: '填您的 Alist WebDAV 地址與帳號密碼，支援全平台免費跨網同步',
  },
  {
    id: 'nextcloud',
    label: 'Nextcloud / NAS',
    placeholderUrl: 'https://your-nas.example.com/remote.php/dav/files/user/MIYIN/',
    hint: '相容群暉 / 威聯通 / Nextcloud / OwnCloud 標準 WebDAV 介面',
  },
  {
    id: 'custom',
    label: '自定義 WebDAV',
    placeholderUrl: 'https://dav.example.com/MIYIN/',
    hint: '任意標準 WebDAV HTTPS 目錄，資料完全儲存在您的自有云盤',
  },
];

export interface DeviceStatsShard {
  deviceId: string;
  platform: 'windows' | 'macos' | 'android' | 'web' | string;
  totalListeningSec: number;
  totalPlays?: number;
  dailySeconds: Record<string, number>;
  dailyPlays?: Record<string, number>;
  songPlayCounts: Record<string, { title: string; artist: string; coverUrl?: string; count: number; lastPlayedAt?: number }>;
  updatedAt: number;
}

export interface SyncedRecentPlayItem {
  song: Song;
  playedAt: number;
}

export interface SyncedLyricOffsetItem {
  offsetMs: number;
  updatedAt: number;
}

export interface MeluneSyncEnvelope {
  schemaVersion: 1;
  updatedAt: number;
  deviceShards: Record<string, DeviceStatsShard>;
  recentPlays?: SyncedRecentPlayItem[];
  lyricOffsets?: Record<string, SyncedLyricOffsetItem>;
  preferences?: {
    updatedAt: number;
    eqPreset?: string;
    eqBands?: number[];
    transitionMode?: string;
    transitionDurationMs?: number;
    quality?: string;
    liquidGlassPreset?: string;
    volumeLeveling?: boolean;
    appearance?: string;
    accentMode?: string;
    desktopHiddenSidebarItems?: string[];
  };
}

function normalizeBaseUrl(raw: string): string {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return '';
  return trimmed.endsWith('/') ? trimmed : `${trimmed}/`;
}

function encodeBasicAuth(user: string, pass: string): string {
  const raw = `${user}:${pass}`;
  try {
    const bytes = new TextEncoder().encode(raw);
    let bin = '';
    for (const b of bytes) bin += String.fromCharCode(b);
    return `Basic ${btoa(bin)}`;
  } catch {
    return `Basic ${btoa(unescape(encodeURIComponent(raw)))}`;
  }
}

export async function loadWebDavConfig(): Promise<WebDavConfig> {
  const saved = await echoSystem.kvGetJson<Partial<WebDavConfig>>(WEBDAV_CONFIG_KEY, {});
  return {
    ...DEFAULT_WEBDAV_CONFIG,
    ...(saved || {}),
  };
}

export async function saveWebDavConfig(cfg: WebDavConfig): Promise<void> {
  await echoSystem.kvSetJson(WEBDAV_CONFIG_KEY, cfg);
}

/**
 * Deterministic CRDT merge across multiple devices (Phone + PC):
 * - Each device writes to its own `deviceShards[deviceId]` so listening seconds across Phone & PC
 *   ALWAYS accumulate losslessly and never overwrite one another!
 * - Within the same deviceId, the newer `updatedAt` wins (monotonically non-decreasing seconds).
 * - Preferences use last-writer-wins by `updatedAt`.
 */
export function mergeSyncEnvelopes(
  local: MeluneSyncEnvelope,
  remote: MeluneSyncEnvelope | null,
): MeluneSyncEnvelope {
  if (!remote || remote.schemaVersion !== 1) {
    return {
      schemaVersion: 1,
      updatedAt: Math.max(Date.now(), local.updatedAt || 0),
      deviceShards: { ...(local.deviceShards || {}) },
      recentPlays: Array.isArray(local.recentPlays) ? local.recentPlays.slice(0, 100) : undefined,
      lyricOffsets: local.lyricOffsets ? { ...local.lyricOffsets } : undefined,
      preferences: local.preferences,
    };
  }

  const mergedShards: Record<string, DeviceStatsShard> = {};
  const allDeviceIds = new Set([
    ...Object.keys(remote.deviceShards || {}),
    ...Object.keys(local.deviceShards || {}),
  ]);

  for (const devId of allDeviceIds) {
    const ls = local.deviceShards?.[devId];
    const rs = remote.deviceShards?.[devId];
    if (ls && !rs) {
      mergedShards[devId] = ls;
    } else if (!ls && rs) {
      mergedShards[devId] = rs;
    } else if (ls && rs) {
      const daily: Record<string, number> = { ...(rs.dailySeconds || {}) };
      for (const [day, sec] of Object.entries(ls.dailySeconds || {})) {
        daily[day] = Math.max(daily[day] || 0, sec || 0);
      }
      const dailyPlays: Record<string, number> = { ...(rs.dailyPlays || {}) };
      for (const [day, plays] of Object.entries(ls.dailyPlays || {})) {
        dailyPlays[day] = Math.max(dailyPlays[day] || 0, plays || 0);
      }
      const songs: DeviceStatsShard['songPlayCounts'] = { ...(rs.songPlayCounts || {}) };
      for (const [k, item] of Object.entries(ls.songPlayCounts || {})) {
        const prev = songs[k];
        if (!prev || item.count >= prev.count) {
          songs[k] = { ...item };
        }
      }
      mergedShards[devId] = {
        deviceId: devId,
        platform: ls.updatedAt >= rs.updatedAt ? ls.platform : rs.platform,
        totalListeningSec: Math.max(ls.totalListeningSec || 0, rs.totalListeningSec || 0),
        totalPlays: Math.max(ls.totalPlays || 0, rs.totalPlays || 0),
        dailySeconds: daily,
        dailyPlays,
        songPlayCounts: songs,
        updatedAt: Math.max(ls.updatedAt || 0, rs.updatedAt || 0),
      };
    }
  }

  const localPrefTime = local.preferences?.updatedAt || 0;
  const remotePrefTime = remote.preferences?.updatedAt || 0;
  const winnerPrefs =
    remotePrefTime > localPrefTime ? remote.preferences : local.preferences || remote.preferences;
  const fallbackPrefs = remotePrefTime > localPrefTime ? local.preferences : remote.preferences;
  const mergedPrefs = winnerPrefs
    ? {
        ...winnerPrefs,
        desktopHiddenSidebarItems:
          winnerPrefs.desktopHiddenSidebarItems ?? fallbackPrefs?.desktopHiddenSidebarItems,
      }
    : undefined;

  // Merge recentPlays deterministically by hash/id keeping newest playedAt (top 100)
  const recentMap = new Map<string, SyncedRecentPlayItem>();
  for (const list of [remote.recentPlays || [], local.recentPlays || []]) {
    for (const item of list) {
      if (!item?.song) continue;
      const key = String(item.song.hash || item.song.id || '').trim().toLowerCase();
      if (!key) continue;
      const prev = recentMap.get(key);
      if (!prev || (Number(item.playedAt) || 0) >= (Number(prev.playedAt) || 0)) {
        recentMap.set(key, { song: item.song, playedAt: Number(item.playedAt) || 0 });
      }
    }
  }
  const mergedRecent = Array.from(recentMap.values())
    .sort((a, b) => b.playedAt - a.playedAt)
    .slice(0, 100);

  // Merge per-song lyricOffsets by latest updatedAt
  const mergedOffsets: Record<string, SyncedLyricOffsetItem> = {
    ...(remote.lyricOffsets || {}),
  };
  for (const [k, item] of Object.entries(local.lyricOffsets || {})) {
    const prev = mergedOffsets[k];
    if (!prev || (Number(item.updatedAt) || 0) >= (Number(prev.updatedAt) || 0)) {
      mergedOffsets[k] = {
        offsetMs: Number(item.offsetMs) || 0,
        updatedAt: Number(item.updatedAt) || 0,
      };
    }
  }

  return {
    schemaVersion: 1,
    updatedAt: Math.max(Date.now(), local.updatedAt || 0, remote.updatedAt || 0),
    deviceShards: mergedShards,
    recentPlays: mergedRecent.length ? mergedRecent : undefined,
    lyricOffsets: Object.keys(mergedOffsets).length ? mergedOffsets : undefined,
    preferences: mergedPrefs,
  };
}

export function aggregateMergedListeningSec(env: MeluneSyncEnvelope): {
  totalSeconds: number;
  deviceCount: number;
  dailyTotals: Record<string, number>;
} {
  let totalSeconds = 0;
  const dailyTotals: Record<string, number> = {};
  const shards = Object.values(env.deviceShards || {});
  for (const shard of shards) {
    totalSeconds += Math.max(0, Number(shard.totalListeningSec || 0));
    for (const [day, sec] of Object.entries(shard.dailySeconds || {})) {
      dailyTotals[day] = (dailyTotals[day] || 0) + Math.max(0, Number(sec || 0));
    }
  }
  return { totalSeconds, deviceCount: shards.length, dailyTotals };
}

export async function testWebDavConnection(
  cfg: Pick<WebDavConfig, 'endpointUrl' | 'username' | 'password'>,
): Promise<{ ok: boolean; message: string }> {
  const baseUrl = normalizeBaseUrl(cfg.endpointUrl);
  if (!baseUrl || !/^https?:\/\//i.test(baseUrl)) {
    return { ok: false, message: '請輸入有效的 WebDAV 地址 (https://...)' };
  }
  const auth = encodeBasicAuth(cfg.username, cfg.password);
  try {
    const res = await nativeHttpRequest({
      method: 'PROPFIND',
      url: baseUrl,
      headers: {
        Authorization: auth,
        Depth: '0',
      },
      callTimeoutMs: 12000,
    });
    if (res.status >= 200 && res.status < 300) {
      return { ok: true, message: 'WebDAV 連線成功，目錄可讀寫' };
    }
    if (res.status === 404) {
      const mk = await nativeHttpRequest({
        method: 'MKCOL',
        url: baseUrl,
        headers: { Authorization: auth },
        callTimeoutMs: 12000,
      });
      if (mk.status >= 200 && mk.status < 300) {
        return { ok: true, message: '連線成功，已自動建立 MIYIN 同步目錄' };
      }
      return { ok: false, message: `目錄不存在且自動建立失敗 (HTTP ${mk.status})` };
    }
    if (res.status === 401 || res.status === 403) {
      return { ok: false, message: '認證失敗：請檢查帳號與應用專用密碼' };
    }
    return { ok: false, message: `伺服器返回狀態碼 HTTP ${res.status}` };
  } catch (err: any) {
    return { ok: false, message: err?.message || '無法連線 WebDAV 伺服器' };
  }
}

export async function syncWebDavBidirectional(
  cfg: WebDavConfig,
  localEnvelope: MeluneSyncEnvelope,
): Promise<{
  ok: boolean;
  merged?: MeluneSyncEnvelope;
  message: string;
}> {
  const baseUrl = normalizeBaseUrl(cfg.endpointUrl);
  if (!baseUrl) {
    return { ok: false, message: '尚未配置 WebDAV 伺服器地址' };
  }
  const auth = encodeBasicAuth(cfg.username, cfg.password);
  const fileUrl = `${baseUrl}${WEBDAV_FILE_NAME}`;

  try {
    // 1. Ensure remote folder exists
    const probe = await nativeHttpRequest({
      method: 'PROPFIND',
      url: baseUrl,
      headers: { Authorization: auth, Depth: '0' },
      callTimeoutMs: 12000,
    });
    if (probe.status === 404) {
      await nativeHttpRequest({
        method: 'MKCOL',
        url: baseUrl,
        headers: { Authorization: auth },
        callTimeoutMs: 12000,
      });
    } else if (probe.status === 401 || probe.status === 403) {
      return { ok: false, message: 'WebDAV 認證失敗，請檢查應用密碼' };
    }

    // 2. Pull existing remote envelope if present
    let remote: MeluneSyncEnvelope | null = null;
    const getRes = await nativeHttpRequest({
      method: 'GET',
      url: fileUrl,
      headers: { Authorization: auth },
      callTimeoutMs: 15000,
    });
    if (getRes.status >= 200 && getRes.status < 300 && getRes.body) {
      try {
        const parsed = JSON.parse(getRes.body);
        if (parsed && parsed.schemaVersion === 1) {
          remote = parsed as MeluneSyncEnvelope;
        }
      } catch {
        // corrupt remote file -> overwrite cleanly with local
      }
    }

    // 3. Deterministic CRDT merge
    const merged = mergeSyncEnvelopes(localEnvelope, remote);

    // 4. Push merged snapshot back to WebDAV
    const putRes = await nativeHttpRequest({
      method: 'PUT',
      url: fileUrl,
      headers: {
        Authorization: auth,
        'Content-Type': 'application/json; charset=utf-8',
      },
      body: JSON.stringify(merged, null, 2),
      callTimeoutMs: 18000,
    });

    if (putRes.status < 200 || putRes.status >= 300) {
      return { ok: false, message: `上傳同步資料失敗 (HTTP ${putRes.status})` };
    }

    const agg = aggregateMergedListeningSec(merged);
    const mins = Math.round(agg.totalSeconds / 60);
    return {
      ok: true,
      merged,
      message: `已雙向合併 ${agg.deviceCount} 臺裝置 · 累計 ${mins} 分鐘聽歌檔案`,
    };
  } catch (err: any) {
    return { ok: false, message: err?.message || 'WebDAV 同步遇到網路異常' };
  }
}
