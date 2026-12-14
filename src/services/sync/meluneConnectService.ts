import { defineStore } from 'pinia';
import { computed, ref } from 'vue';
import type { PlayMode, Song } from '@/types/music';
import { isDesktopRuntime } from '@/platform/runtime';
import {
  tauriConnectBridge,
  type ConnectClientPlaybackHint,
  type ConnectNasTrackInput,
  type ConnectNasTrackMeta,
  type ConnectPeerInfo,
  type ConnectPlaybackSnapshotPayload,
  type ConnectServerInfo,
  type ConnectTrackReceivedEvent,
} from '@/platform/tauriBridges';
import type { LocalAudioTrackInfo } from '@/native/echoSystem';
import { Capacitor } from '@capacitor/core';
import { nativeHttpRequest } from '@/native/echoHttp';
import { echoSystem } from '@/native/echoSystem';

async function connectLanFetch(options: {
  method: 'GET' | 'POST' | 'PUT' | 'DELETE';
  url: string;
  headers?: Record<string, string>;
  body?: string;
  callTimeoutMs?: number;
}): Promise<{ status: number; body: string }> {
  if (Capacitor.isNativePlatform()) {
    const res = await echoSystem.lanHttpRequest({
      method: options.method,
      url: options.url,
      headers: options.headers,
      body: options.body,
      timeoutMs: options.callTimeoutMs || 5000,
    });
    return { status: res.status, body: res.body };
  }
  if (isDesktopRuntime()) {
    const res = await tauriConnectBridge.lanHttpRequest({
      method: options.method,
      url: options.url,
      headers: options.headers,
      body: options.body,
      timeoutMs: options.callTimeoutMs || 5000,
    });
    return { status: res.status, body: res.body || '' };
  }
  const res = await nativeHttpRequest(options);
  return { status: res.status, body: res.body || '' };
}

export function formatDevicePlatformLabel(platform?: string): string {
  const p = String(platform || '').toLowerCase();
  if (p === 'windows' || p === 'macos' || p === 'desktop' || p === 'linux') return '电脑';
  if (p === 'android-tablet' || p === 'tablet' || p === 'ipad') return '平板';
  if (p === 'android-phone' || p === 'android' || p === 'ios' || p === 'phone') return '手机';
  return '设备';
}

export function getLocalClientPlatform(): string {
  if (isDesktopRuntime()) return 'desktop';
  if (typeof window !== 'undefined' && Math.min(window.innerWidth || 0, window.innerHeight || 0) >= 600) {
    return 'android-tablet';
  }
  return 'android-phone';
}

export function getDefaultLocalClientName(): string {
  const plat = getLocalClientPlatform();
  if (plat === 'desktop') return '迷音电脑端';
  if (plat === 'android-tablet') return '迷音平板端';
  return '迷音手机端';
}

export const PAUSE_CONTINUE_WINDOW_MS = 15 * 60 * 1000;

export interface ContinuePlayingPrompt {
  deviceId: string;
  deviceName: string;
  platform: string;
  title: string;
  artist: string;
  coverUrl: string;
  positionMs: number;
  durationMs: number;
  remoteState: 'playing' | 'paused';
  pausedAtMs?: number;
  hostIp?: string;
  port?: number;
}

export function encodeClientPlaybackHintBase64(hint: ConnectClientPlaybackHint): string {
  try {
    const json = JSON.stringify(hint);
    if (typeof TextEncoder !== 'undefined' && typeof btoa === 'function') {
      const bytes = new TextEncoder().encode(json);
      let bin = '';
      for (let i = 0; i < bytes.length; i += 1) {
        bin += String.fromCharCode(bytes[i]);
      }
      return btoa(bin);
    }
    if (typeof Buffer !== 'undefined') {
      return Buffer.from(json, 'utf8').toString('base64');
    }
  } catch {
    // non-fatal
  }
  return '';
}

/**
 * Merges PC UDP-discovered peers AND TCP-connected mobile/tablet clients that advertised
 * a valid reverse host port (`port > 0`), eliminating single-point dependence on UDP broadcasts.
 */
export function collectDesktopDiscoverablePeers(info: Pick<ConnectServerInfo, 'deviceId' | 'peers' | 'connectedClients'>): ConnectPeerInfo[] {
  const merged: ConnectPeerInfo[] = [];
  const seenIds = new Set<string>();
  const selfId = String(info.deviceId || '').trim();
  const pushPeer = (p: ConnectPeerInfo) => {
    const id = String(p?.deviceId || '').trim();
    if (!id || (selfId && id === selfId)) return;
    if (!p.hostIp || !p.port || p.port <= 0) return;
    if (seenIds.has(id)) return;
    seenIds.add(id);
    merged.push(p);
  };
  for (const p of info.peers || []) {
    pushPeer(p);
  }
  for (const c of info.connectedClients || []) {
    if (c.online !== false) {
      pushPeer(c);
    }
  }
  return merged;
}

export interface ConnectActivityEntry {
  id: string;
  kind: 'push' | 'pull' | 'insert_next' | 'transfer' | 'connect' | 'disconnect';
  title: string;
  subtitle: string;
  deviceName: string;
  at: number;
}

export type SelectableConnectPeer = (PairedConnectHost | ConnectPeerInfo) & {
  isPaired: boolean;
  isLiveDiscovered?: boolean;
};

/**
 * Deduplicates paired & discovered LAN peers across `deviceId`, `hostIp:port`, and legacy random-ID
 * duplicates sharing the same device name & platform, preferring live discovered entries while
 * retaining paired token/status metadata.
 */
export function dedupeConnectPeers(
  pairedList: readonly PairedConnectHost[],
  discoveredList: readonly ConnectPeerInfo[],
  selfDeviceId = '',
): SelectableConnectPeer[] {
  const results: SelectableConnectPeer[] = [];
  const normKey = (name?: string, plat?: string) =>
    `${String(name || '').trim().toLowerCase()}::${formatDevicePlatformLabel(plat)}`;
  const addrKey = (ip?: string, port?: number) => {
    const cleanIp = String(ip || '').trim();
    const p = Number(port || 0);
    return cleanIp && p > 0 ? `${cleanIp}:${p}` : '';
  };

  const findExistingIndex = (cand: {
    deviceId?: string;
    hostIp?: string;
    port?: number;
    deviceName?: string;
    platform?: string;
  }): number => {
    const cid = String(cand.deviceId || '').trim();
    const cAddr = addrKey(cand.hostIp, cand.port);
    const cName = normKey(cand.deviceName, cand.platform);
    return results.findIndex((item) => {
      if (cid && item.deviceId === cid) return true;
      const iAddr = addrKey(item.hostIp, item.port);
      if (cAddr && iAddr && cAddr === iAddr) return true;
      if (cand.deviceName?.trim() && item.deviceName?.trim() && cName === normKey(item.deviceName, item.platform)) {
        return true;
      }
      return false;
    });
  };

  // Seed discovered (live) peers first so their fresh deviceId & IP take priority
  for (const d of discoveredList) {
    if (!d?.deviceId || (selfDeviceId && d.deviceId === selfDeviceId)) continue;
    const idx = findExistingIndex(d);
    if (idx >= 0) {
      results[idx] = { ...results[idx], ...d, isPaired: results[idx].isPaired, isLiveDiscovered: true };
    } else {
      results.push({ ...d, isPaired: false, isLiveDiscovered: true });
    }
  }

  // Merge paired hosts (retaining paired flag + token if live entry matched, or appending offline paired host)
  for (const h of pairedList) {
    if (!h?.deviceId || (selfDeviceId && h.deviceId === selfDeviceId)) continue;
    const idx = findExistingIndex(h);
    if (idx >= 0) {
      const live = results[idx];
      results[idx] = {
        ...h,
        ...live,
        // Keep the live discovered deviceId/hostIp/port when online so stale pre-v2.8.1 IDs collapse cleanly
        deviceId: live.deviceId || h.deviceId,
        hostIp: live.hostIp || h.hostIp,
        port: live.port || h.port,
        isPaired: true,
        isLiveDiscovered: live.isLiveDiscovered,
      };
    } else {
      results.push({ ...h, isPaired: true, isLiveDiscovered: false });
    }
  }

  return results;
}
import {
  DEFAULT_WEBDAV_CONFIG,
  loadWebDavConfig,
  saveWebDavConfig,
  syncWebDavBidirectional,
  testWebDavConnection,
  type MeluneSyncEnvelope,
  type WebDavConfig,
} from './webdavSyncService';

const PAIRED_HOSTS_KEY = 'connect.pairedHosts.v1';
const LOCAL_DEVICE_ID_KEY = 'connect.localDeviceId.v1';

export interface PairedConnectHost {
  deviceId: string;
  deviceName: string;
  platform: string;
  hostIp: string;
  port: number;
  token: string;
  accountFp?: string;
  lastSeenAt: number;
  autoMatched?: boolean;
}

export type ConnectConnectionState =
  | 'disconnected'
  | 'connecting'
  | 'connected'
  | 'reconnecting'
  | 'auth_expired'
  | 'pc_disabled'
  | 'offline';

export interface ConnectDisconnectNotice {
  deviceName: string;
  reason: 'auth_expired' | 'pc_disabled' | 'offline' | 'manual' | 'plugin_disabled';
  message: string;
  seq: number;
}

export interface RemoteHostStatus {
  deviceId: string;
  deviceName: string;
  playback: ConnectPlaybackSnapshotPayload;
}

export interface ParsedPairingQrPayload {
  hostIp: string;
  port: number;
  pin: string;
}

/**
 * Parses QR code strings generated by MELUNE PC Connect:
 * - melune://connect?ip=192.168.x.x&port=43828&pin=123456
 * - http://192.168.x.x:43828/?pin=123456
 * - JSON {"ip":"...","port":43828,"pin":"123456"}
 */
export function parsePairingQrPayload(raw: string): ParsedPairingQrPayload | null {
  const text = String(raw || '').trim();
  if (!text) return null;

  // 1. JSON payload
  if (text.startsWith('{') && text.endsWith('}')) {
    try {
      const obj = JSON.parse(text);
      const ip = String(obj.ip || obj.hostIp || obj.host || '').trim();
      const port = Number(obj.port || 43828);
      const pin = String(obj.pin || '').replace(/\D+/g, '');
      if (ip && pin.length >= 4 && Number.isFinite(port) && port > 0 && port <= 65535) {
        return { hostIp: ip, port, pin };
      }
    } catch {
      return null;
    }
  }

  // 2. melune://connect?ip=...&port=...&pin=... OR http(s)://ip:port/?pin=...
  try {
    const normalized = text.startsWith('melune://') ? text.replace(/^melune:\/\//i, 'http://') : text;
    const u = new URL(normalized);
    const pin = String(u.searchParams.get('pin') || '').replace(/\D+/g, '');
    const ipParam = String(u.searchParams.get('ip') || u.searchParams.get('host') || '').trim();
    const hostIp = ipParam || (u.hostname && u.hostname !== 'connect' ? u.hostname : '');
    const portRaw = u.searchParams.get('port') || u.port || '43828';
    const port = Number(portRaw);
    if (hostIp && pin.length >= 4 && Number.isFinite(port) && port > 0 && port <= 65535) {
      return { hostIp, port, pin };
    }
  } catch {
    // Fallback regex for bare host:port?pin=
    const m = /([0-9]{1,3}(?:\.[0-9]{1,3}){3})(?::(\d{2,5}))?.*?(?:pin=|\b)(\d{6})\b/i.exec(text);
    if (m) {
      return { hostIp: m[1], port: Number(m[2] || 43828), pin: m[3] };
    }
  }
  return null;
}

export interface HandoffSuggestionBanner {
  title: string;
  artist: string;
  coverUrl?: string;
  fromDeviceName: string;
  queue: Song[];
  currentIndex: number;
  positionMs: number;
  playMode?: PlayMode;
  createdAt: number;
}

export function deriveAccountConnectSecret(userid?: string | number | null): string {
  const clean = String(userid || '').trim();
  if (!clean) return '';
  return `user-${clean}:melune-connect-v1`;
}

async function hmacSha256Hex(secret: string, message: string): Promise<string> {
  const enc = new TextEncoder();
  const subtle = typeof globalThis !== 'undefined' ? globalThis.crypto?.subtle : undefined;
  if (subtle) {
    const key = await subtle.importKey(
      'raw',
      enc.encode(secret),
      { name: 'HMAC', hash: 'SHA-256' },
      false,
      ['sign'],
    );
    const sig = await subtle.sign('HMAC', key, enc.encode(message));
    return Array.from(new Uint8Array(sig))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
  }
  return '';
}

async function sha256Fingerprint24(secret: string): Promise<string> {
  if (!secret) return '';
  const subtle = typeof globalThis !== 'undefined' ? globalThis.crypto?.subtle : undefined;
  if (!subtle) return '';
  const digest = await subtle.digest('SHA-256', new TextEncoder().encode(`melune-fp-v1:${secret}`));
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('')
    .slice(0, 24);
}

export const useConnectStore = defineStore('meluneConnect', () => {
  // PC Host Server Info
  const hostInfo = ref<ConnectServerInfo>({
    running: false,
    discoveryEnabled: false,
    deviceId: '',
    deviceName: 'MELUNE PC',
    hostIp: '127.0.0.1',
    port: 43828,
    pin: '',
    pairingUrl: '',
    accountFp: '',
    peers: [],
    connectedClients: [],
    nasTrackCount: 0,
    nasLosslessCount: 0,
  });

  // Mobile Client-Side Remote PC Lossless NAS Catalog
  const nasTracks = ref<ConnectNasTrackMeta[]>([]);
  const nasTotal = ref(0);
  const nasTotalSizeBytes = ref(0);
  const nasLosslessCount = ref(0);
  const nasLoading = ref(false);
  const nasError = ref('');
  const nasCoverMap = ref<Record<string, string>>({});
  const nasCoverInFlight = new Set<string>();

  // Mobile / Client-Side Discovered & Paired PC Hosts
  const localClientDeviceId = ref('');
  const discoveredHosts = ref<ConnectPeerInfo[]>([]);
  const pairedHosts = ref<PairedConnectHost[]>([]);
  const activeRemoteHost = ref<PairedConnectHost | null>(null);
  const remoteStatus = ref<RemoteHostStatus | null>(null);
  const connectionState = ref<ConnectConnectionState>('disconnected');
  const connectionNotice = ref('');
  const lastActionError = ref('');
  const lastVerifiedAt = ref(0);
  const lastDisconnectNotice = ref<ConnectDisconnectNotice | null>(null);
  const receivedTracks = ref<ConnectTrackReceivedEvent[]>([]);
  const lastHandoffNotice = ref('');
  const handoffSuggestion = ref<HandoffSuggestionBanner | null>(null);
  const continuePlayingPrompt = ref<ContinuePlayingPrompt | null>(null);
  const activityLog = ref<ConnectActivityEntry[]>([]);
  const transferringTrack = ref(false);
  const dismissedContinueKeys = new Set<string>();
  // Tracks observed remote pause timestamps for legacy hosts that don't yet emit `pausedAtMs`
  const observedRemotePauseAt = new Map<string, { trackKey: string; pausedAtMs: number; wasPlaying: boolean }>();
  let localIsPlayingGetter: (() => boolean) | null = null;
  let localTrackKeyGetter: (() => string) | null = null;
  let localPositionMsGetter: (() => number) | null = null;
  let localPlaybackHintGetter: (() => ConnectClientPlaybackHint | null) | null = null;
  let continuePromptEnabledGetter: (() => boolean) | null = null;
  let exclusivePlaybackEnabledGetter: (() => boolean) | null = null;
  let lastExclusivePauseAt = 0;
  let handoffSuggestionTimer: ReturnType<typeof setTimeout> | null = null;
  let pcServiceActive = false;
  let androidHostActive = false;
  let androidHostUnlisten: (() => void) | null = null;
  let androidHostPollTimer: ReturnType<typeof setInterval> | null = null;
  let consecutivePollFailures = 0;
  let disconnectNoticeSeq = 0;
  let savedUserIdGetter: (() => string | number | null | undefined) | null = null;

  function recordActivity(entry: Omit<ConnectActivityEntry, 'id' | 'at'>) {
    activityLog.value = [
      {
        ...entry,
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        at: Date.now(),
      },
      ...activityLog.value,
    ].slice(0, 20);
  }

  const uniqueSelectablePeers = computed<SelectableConnectPeer[]>(() =>
    dedupeConnectPeers(pairedHosts.value, discoveredHosts.value, hostInfo.value.deviceId),
  );

  const parsedRemoteQueue = computed<Song[]>(() => {
    const raw = remoteStatus.value?.playback?.queueJson;
    if (!raw) return [];
    try {
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? (parsed as Song[]) : [];
    } catch {
      return [];
    }
  });

  // Cross-Network WebDAV Bidirectional Sync state
  const webdavConfig = ref<WebDavConfig>({ ...DEFAULT_WEBDAV_CONFIG });
  const webdavSyncing = ref(false);
  const webdavTesting = ref(false);

  const isHostOnline = computed(
    () => Boolean(activeRemoteHost.value) && connectionState.value === 'connected',
  );

  const hasLivePeers = computed(
    () =>
      hostInfo.value.connectedClients.some((c) => c.online !== false) ||
      hostInfo.value.peers.length > 0 ||
      discoveredHosts.value.length > 0 ||
      isHostOnline.value,
  );

  function transitionConnectionState(
    next: ConnectConnectionState,
    notice = '',
    disconnectReason?: ConnectDisconnectNotice['reason'],
  ) {
    const prev = connectionState.value;
    connectionState.value = next;
    connectionNotice.value = notice;
    if (
      prev === 'connected' &&
      (next === 'offline' || next === 'auth_expired' || next === 'pc_disabled' || next === 'disconnected') &&
      disconnectReason
    ) {
      const hostName = activeRemoteHost.value?.deviceName || '迷音 PC';
      disconnectNoticeSeq += 1;
      lastDisconnectNotice.value = {
        deviceName: hostName,
        reason: disconnectReason,
        message: notice || `与「${hostName}」的连接已断开`,
        seq: disconnectNoticeSeq,
      };
    }
  }

  let pcListenersBound = false;
  let hostPollTimer: ReturnType<typeof setInterval> | null = null;
  let remotePollTimer: ReturnType<typeof setInterval> | null = null;

  async function ensureLocalDeviceId(): Promise<string> {
    if (localClientDeviceId.value) return localClientDeviceId.value;
    const saved = await echoSystem.kvGetJson<string>(LOCAL_DEVICE_ID_KEY, '');
    if (saved) {
      localClientDeviceId.value = saved;
      return saved;
    }
    const prefix = isDesktopRuntime() ? 'pc' : 'mobile';
    const generated = `${prefix}-${Math.random().toString(36).slice(2, 10)}${Date.now().toString(36).slice(-4)}`;
    localClientDeviceId.value = generated;
    await echoSystem.kvSetJson(LOCAL_DEVICE_ID_KEY, generated);
    return generated;
  }

  async function hydrateConfig() {
    await ensureLocalDeviceId();
    const [savedHosts, savedDav] = await Promise.all([
      echoSystem.kvGetJson<PairedConnectHost[]>(PAIRED_HOSTS_KEY, []),
      loadWebDavConfig(),
    ]);
    if (Array.isArray(savedHosts)) {
      // Collapse any legacy duplicate paired entries sharing hostIp:port or deviceName+platform
      const sorted = [...savedHosts].sort((a, b) => Number(b.lastSeenAt || 0) - Number(a.lastSeenAt || 0));
      const deduped: PairedConnectHost[] = [];
      for (const item of sorted) {
        if (!item?.deviceId) continue;
        const dup = deduped.some(
          (e) =>
            e.deviceId === item.deviceId ||
            (e.hostIp && item.hostIp && e.hostIp === item.hostIp && e.port === item.port) ||
            (e.deviceName &&
              item.deviceName &&
              e.deviceName.trim().toLowerCase() === item.deviceName.trim().toLowerCase() &&
              formatDevicePlatformLabel(e.platform) === formatDevicePlatformLabel(item.platform)),
        );
        if (!dup) deduped.push(item);
      }
      pairedHosts.value = deduped;
      if (deduped.length !== savedHosts.length) {
        void persistPairedHosts();
      }
    }
    webdavConfig.value = savedDav;
  }

  async function persistPairedHosts() {
    await echoSystem.kvSetJson(PAIRED_HOSTS_KEY, pairedHosts.value.slice(0, 8));
  }

  function configureSmartBehavior(opts: {
    isLocalPlaying?: () => boolean;
    getLocalTrackKey?: () => string;
    getLocalPositionMs?: () => number;
    getLocalPlaybackHint?: () => ConnectClientPlaybackHint | null;
    isContinuePromptEnabled?: () => boolean;
    isExclusivePlaybackEnabled?: () => boolean;
    getUserId?: () => string | number | null | undefined;
  }) {
    if (opts.isLocalPlaying) localIsPlayingGetter = opts.isLocalPlaying;
    if (opts.getLocalTrackKey) localTrackKeyGetter = opts.getLocalTrackKey;
    if (opts.getLocalPositionMs) localPositionMsGetter = opts.getLocalPositionMs;
    if (opts.getLocalPlaybackHint) localPlaybackHintGetter = opts.getLocalPlaybackHint;
    if (opts.isContinuePromptEnabled) continuePromptEnabledGetter = opts.isContinuePromptEnabled;
    if (opts.isExclusivePlaybackEnabled) exclusivePlaybackEnabledGetter = opts.isExclusivePlaybackEnabled;
    if (opts.getUserId) savedUserIdGetter = opts.getUserId;
  }

  function buildClientReversePresenceHeaders(includeReversePin = false): Record<string, string> {
    const out: Record<string, string> = {};
    const h = hostInfo.value;
    if (h.running && h.port > 0) {
      out['X-Melune-Host-Port'] = String(h.port);
      if (h.deviceId) out['X-Melune-Host-Device-Id'] = h.deviceId;
      if (h.deviceName) out['X-Melune-Host-Device-Name'] = encodeURIComponent(h.deviceName);
      out['X-Melune-Host-Platform'] = getLocalClientPlatform();
      if (h.accountFp) out['X-Melune-Account-Fp'] = h.accountFp;
      if (includeReversePin && h.pin) {
        out['X-Melune-Host-Pin'] = h.pin;
      }
    }
    if (localPlaybackHintGetter) {
      const hint = localPlaybackHintGetter();
      if (hint) {
        const b64 = encodeClientPlaybackHintBase64(hint);
        if (b64) out['X-Melune-Client-Playback'] = b64;
      }
    }
    return out;
  }

  function buildContinueDismissKey(
    deviceId: string,
    title: string,
    artist: string,
    remoteState: 'playing' | 'paused',
    pausedAtMs?: number,
  ): string {
    const pauseBucket = remoteState === 'paused' ? Math.floor((pausedAtMs || 0) / 10_000) : 'play';
    return `${deviceId}:${title}:${artist}:${remoteState}:${pauseBucket}`;
  }

  function evaluateContinuePlayingPrompt(localPlayingOverride?: boolean) {
    const enabled = continuePromptEnabledGetter ? continuePromptEnabledGetter() : true;
    const localPlaying = localPlayingOverride ?? (localIsPlayingGetter ? localIsPlayingGetter() : false);
    if (!enabled || localPlaying) {
      continuePlayingPrompt.value = null;
      return;
    }

    // Resolve candidate playback source:
    // 1. Primary: actively polled remote host (Mobile <-> PC / Tablet)
    // 2. Fallback on Desktop: online connected client's piggybacked playback hint (works even if PC->Phone inbound port is blocked!)
    let sourceDeviceId = '';
    let sourceDeviceName = '';
    let sourcePlatform = 'windows';
    let sourceHostIp = '';
    let sourcePort = 0;
    let pb: {
      title?: string;
      artist?: string;
      coverUrl?: string;
      isPlaying?: boolean;
      positionMs?: number;
      durationMs?: number;
      pausedAtMs?: number;
      updatedAtMs?: number;
    } | null = null;

    const host = activeRemoteHost.value;
    if (host && connectionState.value === 'connected' && remoteStatus.value?.playback?.title?.trim()) {
      sourceDeviceId = host.deviceId;
      sourceDeviceName = remoteStatus.value?.deviceName || host.deviceName;
      sourcePlatform = host.platform || 'windows';
      sourceHostIp = host.hostIp;
      sourcePort = host.port;
      pb = remoteStatus.value.playback;
    } else {
      const onlineWithHint = (hostInfo.value.connectedClients || []).find(
        (c) => c.online !== false && Boolean(c.playbackHint?.title?.trim()),
      );
      if (onlineWithHint?.playbackHint) {
        sourceDeviceId = onlineWithHint.deviceId;
        sourceDeviceName = onlineWithHint.deviceName;
        sourcePlatform = onlineWithHint.platform || (isDesktopRuntime() ? 'android-phone' : 'windows');
        sourceHostIp = onlineWithHint.hostIp;
        sourcePort = onlineWithHint.port;
        pb = onlineWithHint.playbackHint;
      }
    }

    if (!pb || !pb.title?.trim() || !sourceDeviceId) {
      continuePlayingPrompt.value = null;
      return;
    }

    const now = Date.now();
    const remoteTrackKey = `${pb.title.trim().toLowerCase()}::${String(pb.artist || '').trim().toLowerCase()}`;
    const prevObs = observedRemotePauseAt.get(sourceDeviceId);
    let effectivePausedAt = Number(pb.pausedAtMs || 0);

    if (pb.isPlaying) {
      observedRemotePauseAt.set(sourceDeviceId, { trackKey: remoteTrackKey, pausedAtMs: 0, wasPlaying: true });
    } else {
      if (effectivePausedAt <= 0) {
        if (prevObs && prevObs.wasPlaying) {
          effectivePausedAt = now;
        } else if (prevObs && prevObs.trackKey === remoteTrackKey && prevObs.pausedAtMs > 0) {
          effectivePausedAt = prevObs.pausedAtMs;
        } else if (Number(pb.updatedAtMs || 0) > 0 && now - Number(pb.updatedAtMs) <= PAUSE_CONTINUE_WINDOW_MS) {
          effectivePausedAt = Number(pb.updatedAtMs);
        }
      }
      observedRemotePauseAt.set(sourceDeviceId, {
        trackKey: remoteTrackKey,
        pausedAtMs: effectivePausedAt,
        wasPlaying: false,
      });
    }

    // Trigger when remote is PLAYING OR recently PAUSED within 15 minutes
    const isRecentlyPaused =
      !pb.isPlaying &&
      effectivePausedAt > 0 &&
      now - effectivePausedAt <= PAUSE_CONTINUE_WINDOW_MS &&
      (Number(pb.durationMs || 0) > 0 || Number(pb.positionMs || 0) > 0);

    if (!pb.isPlaying && !isRecentlyPaused) {
      continuePlayingPrompt.value = null;
      return;
    }

    // If both devices are paused on the exact same song within 3s of each other, avoid redundant nagging
    if (!pb.isPlaying && localTrackKeyGetter) {
      const localKey = localTrackKeyGetter();
      const localPos = localPositionMsGetter ? localPositionMsGetter() : -1;
      if (localKey && localKey === remoteTrackKey && localPos >= 0 && Math.abs(localPos - Number(pb.positionMs || 0)) < 3000) {
        continuePlayingPrompt.value = null;
        return;
      }
    }

    const remoteState: 'playing' | 'paused' = pb.isPlaying ? 'playing' : 'paused';
    const key = buildContinueDismissKey(sourceDeviceId, pb.title, pb.artist || '', remoteState, effectivePausedAt);
    if (dismissedContinueKeys.has(key)) {
      continuePlayingPrompt.value = null;
      return;
    }
    continuePlayingPrompt.value = {
      deviceId: sourceDeviceId,
      deviceName: sourceDeviceName,
      platform: sourcePlatform,
      title: pb.title,
      artist: pb.artist || '',
      coverUrl: pb.coverUrl || '',
      positionMs: Number(pb.positionMs || 0),
      durationMs: Number(pb.durationMs || 0),
      remoteState,
      pausedAtMs: effectivePausedAt || undefined,
      hostIp: sourceHostIp || undefined,
      port: sourcePort || undefined,
    };
  }

  function dismissContinuePlayingPrompt() {
    const cur = continuePlayingPrompt.value;
    if (cur) {
      dismissedContinueKeys.add(
        buildContinueDismissKey(cur.deviceId, cur.title, cur.artist, cur.remoteState, cur.pausedAtMs),
      );
    }
    continuePlayingPrompt.value = null;
  }

  async function notifyLocalPlaybackStarted(): Promise<boolean> {
    continuePlayingPrompt.value = null;
    const enabled = exclusivePlaybackEnabledGetter ? exclusivePlaybackEnabledGetter() : true;
    if (!enabled) return false;
    if (!activeRemoteHost.value || connectionState.value !== 'connected') return false;
    if (!remoteStatus.value?.playback?.isPlaying) return false;
    const now = Date.now();
    if (now - lastExclusivePauseAt < 2000) return false;
    lastExclusivePauseAt = now;
    const ok = await sendRemoteControl('pause', undefined, { skipImmediatePoll: true });
    if (ok && remoteStatus.value?.playback) {
      remoteStatus.value = {
        ...remoteStatus.value,
        playback: { ...remoteStatus.value.playback, isPlaying: false },
      };
    }
    return ok;
  }

  async function refreshPcHostInfo() {
    if (isDesktopRuntime()) {
      try {
        hostInfo.value = await tauriConnectBridge.getInfo();
        evaluateContinuePlayingPrompt();
      } catch {
        // non-fatal
      }
      return;
    }
    if (Capacitor.isNativePlatform() && androidHostActive) {
      const info = await echoSystem.getLanHostInfo();
      if (info) {
        hostInfo.value = { ...hostInfo.value, ...(info as Partial<ConnectServerInfo>) };
      }
    }
  }

  async function syncAccountFingerprintToPc(userid?: string | number | null) {
    const secret = deriveAccountConnectSecret(userid);
    if (isDesktopRuntime()) {
      await tauriConnectBridge.setAccountSecret(secret).catch(() => {});
      await refreshPcHostInfo();
      return;
    }
    if (Capacitor.isNativePlatform()) {
      const info = await echoSystem.setLanHostAccountSecret(secret);
      if (info) hostInfo.value = { ...hostInfo.value, ...(info as Partial<ConnectServerInfo>) };
    }
  }

  async function setDiscoveryEnabled(enabled: boolean) {
    if (isDesktopRuntime()) {
      hostInfo.value = await tauriConnectBridge.setDiscovery(enabled).catch(() => hostInfo.value);
      return;
    }
    if (Capacitor.isNativePlatform()) {
      const info = enabled ? await echoSystem.startLanHost() : await echoSystem.stopLanHost();
      if (info) hostInfo.value = { ...hostInfo.value, ...(info as Partial<ConnectServerInfo>) };
    }
  }

  async function setDeviceName(name: string) {
    if (isDesktopRuntime()) {
      hostInfo.value = await tauriConnectBridge.setDeviceName(name).catch(() => hostInfo.value);
      return;
    }
    if (Capacitor.isNativePlatform()) {
      const info = await echoSystem.setLanHostDeviceName(name);
      if (info) hostInfo.value = { ...hostInfo.value, ...(info as Partial<ConnectServerInfo>) };
    }
  }

  async function rotatePin() {
    if (isDesktopRuntime()) {
      hostInfo.value = await tauriConnectBridge.rotatePin().catch(() => hostInfo.value);
      return;
    }
    if (Capacitor.isNativePlatform()) {
      const info = await echoSystem.rotateLanHostPin();
      if (info) hostInfo.value = { ...hostInfo.value, ...(info as Partial<ConnectServerInfo>) };
    }
  }

  async function disconnectPcClient(deviceId: string) {
    if (!deviceId) return;
    if (isDesktopRuntime()) {
      hostInfo.value = await tauriConnectBridge.disconnectClient(deviceId).catch(() => hostInfo.value);
      return;
    }
    if (Capacitor.isNativePlatform()) {
      const info = await echoSystem.disconnectLanHostClient(deviceId);
      if (info) hostInfo.value = { ...hostInfo.value, ...(info as Partial<ConnectServerInfo>) };
    }
  }

  async function pushPcPlaybackSnapshot(snapshot: ConnectPlaybackSnapshotPayload) {
    if (isDesktopRuntime()) {
      await tauriConnectBridge.updateSnapshot(snapshot).catch(() => {});
      return;
    }
    if (Capacitor.isNativePlatform() && androidHostActive) {
      await echoSystem.updateLanHostSnapshot(snapshot as unknown as Record<string, any>);
    }
  }

  async function syncAndroidLocalLibraryToHost(explicitTracks?: LocalAudioTrackInfo[]) {
    if (!Capacitor.isNativePlatform() || !androidHostActive) return;
    try {
      let sourceTracks = explicitTracks;
      if (!sourceTracks) {
        const scanRes = await echoSystem.scanLocalAudio({
          minDurationSec: 5,
          limit: 2000,
          excludeRecordings: true,
        });
        sourceTracks = scanRes.tracks || [];
      }
      const payload = sourceTracks
        .filter((t) => Boolean(t.id && (t.contentUri || t.relativePath)))
        .map((t) => ({
          id: t.id,
          path: t.contentUri || t.relativePath,
          title: t.title || t.fileName || '未知歌曲',
          artist: t.artist || '本地音乐',
          album: t.album || t.folder || hostInfo.value.deviceName || '移动本地曲库',
          duration: Math.max(0, Math.round(t.duration || 0)),
          sizeBytes: Math.max(0, Math.round(t.sizeBytes || 0)),
          format: String(t.format || 'AUDIO').toUpperCase(),
          mimeType: t.mimeType || 'application/octet-stream',
          folder: t.folder || '',
          coverDataUrl: t.coverDataUrl || null,
        }));
      const info = await echoSystem.syncLanHostLocalLibrary(payload);
      if (info) hostInfo.value = { ...hostInfo.value, ...(info as Partial<ConnectServerInfo>) };
    } catch {
      // non-fatal
    }
  }

  async function bindAndroidConnectHost(handlers: {
    onRemoteCommand: (command: string, value: unknown, fromName: string) => void;
    onHandoffIncoming: (payload: {
      queue: Song[];
      currentIndex: number;
      positionMs: number;
      isPlaying: boolean;
      playMode?: PlayMode;
    }, fromName: string) => void;
    onHandoffPulled: (toName: string) => void;
    onQueueInsertNext?: (song: Song, fromName: string) => void;
    onStatsMerge?: (payload: Record<string, any>, fromName: string) => void;
    onTrackReceived?: (ev: ConnectTrackReceivedEvent & { autoPlay?: boolean }) => void;
    onPeerConnected?: (peer: ConnectPeerInfo) => void;
    onPeerDisconnected?: (ev: { deviceId: string; deviceName: string; reason?: string }) => void;
  }) {
    if (!Capacitor.isNativePlatform()) return;
    androidHostActive = true;
    const started = await echoSystem.startLanHost();
    if (started) {
      hostInfo.value = { ...hostInfo.value, ...(started as Partial<ConnectServerInfo>) };
    }
    if (androidHostUnlisten) {
      androidHostUnlisten();
      androidHostUnlisten = null;
    }
    androidHostUnlisten = await echoSystem.onConnectHostEvent((ev) => {
      if (!androidHostActive) return;
      const d = ev.data || {};
      if (ev.type === 'remote-command') {
        handlers.onRemoteCommand(String(d.command || ''), d.value, String(d.fromDeviceName || '远端设备'));
      } else if (ev.type === 'handoff-incoming') {
        const p = (d.payload || {}) as Record<string, any>;
        const queue = Array.isArray(p.queue) ? (p.queue as Song[]) : [];
        const idx = Math.max(0, Number(p.currentIndex ?? 0));
        handlers.onHandoffIncoming(
          {
            queue,
            currentIndex: idx,
            positionMs: Number(p.positionMs ?? 0),
            isPlaying: p.isPlaying !== false,
            playMode: p.playMode as PlayMode | undefined,
          },
          String(d.fromDeviceName || '远端设备'),
        );
      } else if (ev.type === 'handoff-pulled') {
        handlers.onHandoffPulled(String(d.toDeviceName || '远端设备'));
      } else if (ev.type === 'queue-insert-next') {
        const p = (d.payload || {}) as Record<string, any>;
        if (p.song && typeof p.song === 'object') {
          handlers.onQueueInsertNext?.(p.song as Song, String(d.fromDeviceName || '远端设备'));
        }
      } else if (ev.type === 'stats-merge') {
        handlers.onStatsMerge?.((d.payload || {}) as Record<string, any>, String(d.fromDeviceName || '远端设备'));
      } else if (ev.type === 'track-received') {
        const rec = {
          fileName: String(d.fileName || ''),
          path: String(d.path || ''),
          sizeBytes: Number(d.sizeBytes || 0),
          fromDeviceName: String(d.fromDeviceName || '迷音电脑端'),
          autoPlay: Boolean(d.autoPlay),
        };
        receivedTracks.value = [rec, ...receivedTracks.value].slice(0, 20);
        recordActivity({
          kind: 'transfer',
          title: `收到无线无损曲目`,
          subtitle: rec.fileName,
          deviceName: rec.fromDeviceName,
        });
        handlers.onTrackReceived?.(rec);
      } else if (ev.type === 'peer-connected') {
        void refreshPcHostInfo();
        recordActivity({
          kind: 'connect',
          title: '设备已连接本机',
          subtitle: String(d.hostIp || ''),
          deviceName: String(d.deviceName || '迷音设备'),
        });
        handlers.onPeerConnected?.(d as unknown as ConnectPeerInfo);
      } else if (ev.type === 'peer-disconnected') {
        void refreshPcHostInfo();
        recordActivity({
          kind: 'disconnect',
          title: '设备已断开',
          subtitle: String(d.reason || ''),
          deviceName: String(d.deviceName || '远端设备'),
        });
        handlers.onPeerDisconnected?.({
          deviceId: String(d.deviceId || ''),
          deviceName: String(d.deviceName || '远端设备'),
          reason: String(d.reason || ''),
        });
      }
    });
    if (androidHostPollTimer) clearInterval(androidHostPollTimer);
    androidHostPollTimer = setInterval(() => {
      if (androidHostActive) void refreshPcHostInfo();
    }, 4500);
    void syncAndroidLocalLibraryToHost();
  }

  async function deactivateAndroidConnectHost() {
    androidHostActive = false;
    if (androidHostPollTimer) {
      clearInterval(androidHostPollTimer);
      androidHostPollTimer = null;
    }
    if (androidHostUnlisten) {
      androidHostUnlisten();
      androidHostUnlisten = null;
    }
    if (Capacitor.isNativePlatform()) {
      const info = await echoSystem.stopLanHost();
      if (info) hostInfo.value = { ...hostInfo.value, ...(info as Partial<ConnectServerInfo>) };
    }
  }

  async function syncPcLocalLibraryToNas(explicitTracks?: LocalAudioTrackInfo[]) {
    if (!isDesktopRuntime()) return;
    try {
      let sourceTracks = explicitTracks;
      if (!sourceTracks) {
        const savedFolders = await echoSystem.kvGetJson<string[]>('desktop.localFolders.v1', []).catch(() => []);
        const scanRes = await echoSystem.scanLocalAudio({
          minDurationSec: 5,
          limit: 4000,
          excludeRecordings: true,
          safTreeUris: Array.isArray(savedFolders) && savedFolders.length ? savedFolders : undefined,
        });
        sourceTracks = scanRes.tracks || [];
      }
      const payload: ConnectNasTrackInput[] = sourceTracks
        .filter((t) => Boolean(t.id && (t.relativePath || t.contentUri)))
        .map((t) => ({
          id: t.id,
          path: t.relativePath || t.contentUri,
          title: t.title || t.fileName || '未知歌曲',
          artist: t.artist || '本地音乐',
          album: t.album || t.folder || 'PC 本地曲库',
          duration: Math.max(0, Math.round(t.duration || 0)),
          sizeBytes: Math.max(0, Math.round(t.sizeBytes || 0)),
          format: String(t.format || 'AUDIO').toUpperCase(),
          mimeType: t.mimeType || 'application/octet-stream',
          folder: t.folder || '',
          coverFilePath: t.coverFilePath || null,
          coverDataUrl: t.coverDataUrl || null,
        }));
      hostInfo.value = await tauriConnectBridge.syncLocalLibrary(payload);
    } catch {
      // non-fatal
    }
  }

  function showHandoffSuggestion(banner: Omit<HandoffSuggestionBanner, 'createdAt'>) {
    if (handoffSuggestionTimer) {
      clearTimeout(handoffSuggestionTimer);
      handoffSuggestionTimer = null;
    }
    handoffSuggestion.value = { ...banner, createdAt: Date.now() };
    handoffSuggestionTimer = setTimeout(() => {
      handoffSuggestion.value = null;
      handoffSuggestionTimer = null;
    }, 6500);
  }

  function dismissHandoffSuggestion() {
    if (handoffSuggestionTimer) {
      clearTimeout(handoffSuggestionTimer);
      handoffSuggestionTimer = null;
    }
    handoffSuggestion.value = null;
  }

  async function bindPcConnectHost(handlers: {
    onRemoteCommand: (command: string, value: unknown, fromName: string) => void;
    onHandoffIncoming: (payload: {
      queue: Song[];
      currentIndex: number;
      positionMs: number;
      isPlaying: boolean;
      playMode?: PlayMode;
    }, fromName: string) => void;
    onHandoffPulled: (toName: string) => void;
    onQueueInsertNext?: (song: Song, fromName: string) => void;
    onStatsMerge?: (payload: Record<string, any>, fromName: string) => void;
    onTrackReceived?: (ev: ConnectTrackReceivedEvent) => void;
    onPeerConnected?: (peer: ConnectPeerInfo) => void;
    onPeerDisconnected?: (ev: { deviceId: string; deviceName: string; reason?: string }) => void;
  }) {
    if (!isDesktopRuntime()) return;
    pcServiceActive = true;
    await setDiscoveryEnabled(true);
    await refreshPcHostInfo();

    if (!pcListenersBound) {
      pcListenersBound = true;
      await tauriConnectBridge.onRemoteCommand((ev) => {
        if (!pcServiceActive) return;
        handlers.onRemoteCommand(ev.command, ev.value, ev.fromDeviceName);
      });
      await tauriConnectBridge.onHandoffIncoming((ev) => {
        if (!pcServiceActive) return;
        const p = ev.payload || {};
        const queue = Array.isArray(p.queue) ? (p.queue as Song[]) : [];
        const idx = Math.max(0, Number(p.currentIndex ?? 0));
        const activeSong = queue[idx] || queue[0];
        if (activeSong) {
          showHandoffSuggestion({
            title: activeSong.title,
            artist: activeSong.artist,
            coverUrl: activeSong.coverUrl,
            fromDeviceName: ev.fromDeviceName || '迷音手机端',
            queue,
            currentIndex: idx,
            positionMs: Number(p.positionMs ?? 0),
            playMode: p.playMode as PlayMode | undefined,
          });
        }
        handlers.onHandoffIncoming(
          {
            queue,
            currentIndex: idx,
            positionMs: Number(p.positionMs ?? 0),
            isPlaying: p.isPlaying !== false,
            playMode: p.playMode as PlayMode | undefined,
          },
          ev.fromDeviceName,
        );
        lastHandoffNotice.value = `已从「${ev.fromDeviceName}」无缝接力播放`;
        recordActivity({
          kind: 'pull',
          title: `收到接力播放`,
          subtitle: activeSong ? `${activeSong.title} · ${activeSong.artist}` : `${queue.length} 首队列`,
          deviceName: ev.fromDeviceName || '迷音设备',
        });
      });
      await tauriConnectBridge.onHandoffPulled((ev) => {
        if (!pcServiceActive) return;
        handlers.onHandoffPulled(ev.toDeviceName);
        lastHandoffNotice.value = `已流转至「${ev.toDeviceName}」继续播放`;
        recordActivity({
          kind: 'push',
          title: '播放已流转出去',
          subtitle: `继续在「${ev.toDeviceName}」播放`,
          deviceName: ev.toDeviceName || '迷音设备',
        });
      });
      await tauriConnectBridge.onQueueInsertNext((ev) => {
        if (!pcServiceActive) return;
        const p = (ev.payload || {}) as Record<string, any>;
        if (p.song && typeof p.song === 'object') {
          const s = p.song as Song;
          recordActivity({
            kind: 'insert_next',
            title: '对方插播下一首',
            subtitle: `${s.title} · ${s.artist}`,
            deviceName: ev.fromDeviceName || '迷音设备',
          });
          handlers.onQueueInsertNext?.(s, ev.fromDeviceName || '迷音设备');
        }
      });
      await tauriConnectBridge.onStatsMerge((ev) => {
        if (!pcServiceActive) return;
        handlers.onStatsMerge?.(ev.payload, ev.fromDeviceName);
      });
      await tauriConnectBridge.onTrackReceived((ev) => {
        if (!pcServiceActive) return;
        receivedTracks.value = [ev, ...receivedTracks.value].slice(0, 20);
        recordActivity({
          kind: 'transfer',
          title: '收到无线无损曲目',
          subtitle: ev.fileName,
          deviceName: ev.fromDeviceName || '迷音设备',
        });
        handlers.onTrackReceived?.(ev);
      });
      await tauriConnectBridge.onPeerConnected((peer) => {
        if (!pcServiceActive) return;
        void refreshPcHostInfo();
        recordActivity({
          kind: 'connect',
          title: '设备已连接本机',
          subtitle: peer.hostIp || '',
          deviceName: peer.deviceName || '迷音设备',
        });
        handlers.onPeerConnected?.(peer);
      });
      await tauriConnectBridge.onPeerDisconnected((ev) => {
        if (!pcServiceActive) return;
        void refreshPcHostInfo();
        recordActivity({
          kind: 'disconnect',
          title: '设备已断开',
          subtitle: ev.reason || '',
          deviceName: ev.deviceName || '迷音设备',
        });
        handlers.onPeerDisconnected?.(ev);
      });
    }

    if (hostPollTimer) clearInterval(hostPollTimer);
    void scanLanHostsOnce(savedUserIdGetter?.());
    hostPollTimer = setInterval(() => {
      if (pcServiceActive) {
        void refreshPcHostInfo().then(() => {
          void scanLanHostsOnce(savedUserIdGetter?.());
          if (activeRemoteHost.value && connectionState.value === 'connected') {
            void pollActiveRemoteStatus();
          }
        });
      }
    }, 2400);
  }

  async function deactivatePcConnectHost() {
    pcServiceActive = false;
    dismissHandoffSuggestion();
    if (hostPollTimer) {
      clearInterval(hostPollTimer);
      hostPollTimer = null;
    }
    if (isDesktopRuntime()) {
      await setDiscoveryEnabled(false);
    }
  }

  // ==================== CLIENT / MOBILE SIDE ZERO-FRICTION AUTO-PAIR & HANDOFF ====================

  async function trySilentAutoConnectPeer(
    peer: ConnectPeerInfo,
    userid?: string | number | null,
    clientDeviceName = getDefaultLocalClientName(),
  ): Promise<PairedConnectHost | null> {
    const base = `http://${peer.hostIp}:${peer.port}`;

    // 1. Check already-paired token first
    const existing = pairedHosts.value.find(
      (h) => h.deviceId === peer.deviceId || (h.hostIp === peer.hostIp && h.port === peer.port),
    );
    if (existing?.token) {
      const check = await connectLanFetch({
        method: 'GET',
        url: `${base}/api/v1/status`,
        headers: { Authorization: `Bearer ${existing.token}` },
        callTimeoutMs: 4000,
      }).catch(() => null);
      if (check && check.status === 200) {
        existing.hostIp = peer.hostIp;
        existing.port = peer.port;
        existing.deviceName = peer.deviceName;
        existing.lastSeenAt = Date.now();
        await persistPairedHosts();
        return existing;
      }
    }

    // 2. Zero-scan same-account HMAC auto-handshake!
    const secret = deriveAccountConnectSecret(userid);
    if (secret && peer.accountFp) {
      const myFp = await sha256Fingerprint24(secret);
      if (myFp && myFp === peer.accountFp) {
        const chalRes = await connectLanFetch({
          method: 'GET',
          url: `${base}/api/v1/challenge`,
          callTimeoutMs: 4000,
        }).catch(() => null);
        if (chalRes && chalRes.status === 200) {
          const chal = JSON.parse(chalRes.body || '{}');
          const nonce = String(chal.nonce || '');
          if (nonce) {
            const cid = await ensureLocalDeviceId();
            const proof = await hmacSha256Hex(secret, `${nonce}:${cid}`);
            if (proof) {
              const revHeaders = buildClientReversePresenceHeaders(true);
              const authRes = await connectLanFetch({
                method: 'POST',
                url: `${base}/api/v1/auth/auto`,
                headers: { 'Content-Type': 'application/json', ...revHeaders },
                body: JSON.stringify({
                  nonce,
                  clientDeviceId: cid,
                  clientDeviceName,
                  platform: getLocalClientPlatform(),
                  proof,
                  clientHostPort: !isDesktopRuntime() && hostInfo.value.running ? hostInfo.value.port : 0,
                  clientHostDeviceId: !isDesktopRuntime() ? hostInfo.value.deviceId : '',
                  clientAccountFp: !isDesktopRuntime() ? hostInfo.value.accountFp : '',
                }),
                callTimeoutMs: 5000,
              }).catch(() => null);

              if (authRes && authRes.status === 200) {
                const authJson = JSON.parse(authRes.body || '{}');
                if (authJson.ok && authJson.token) {
                  const paired: PairedConnectHost = {
                    deviceId: String(authJson.deviceId || peer.deviceId),
                    deviceName: String(authJson.deviceName || peer.deviceName),
                    platform: peer.platform || 'windows',
                    hostIp: peer.hostIp,
                    port: peer.port,
                    token: String(authJson.token),
                    accountFp: peer.accountFp,
                    lastSeenAt: Date.now(),
                    autoMatched: true,
                  };
                  upsertPairedHost(paired);
                  await persistPairedHosts();
                  return paired;
                }
              }
            }
          }
        }
      }
    }

    // 3. Trusted reverse-channel auto-pair for already QR/PIN-paired peers (works even across different/guest accounts!)
    const reversePin = String(peer.reversePin || '').trim();
    if (isDesktopRuntime() && reversePin.length >= 4 && peer.hostIp && peer.port > 0) {
      const cid = await ensureLocalDeviceId();
      const pairRes = await connectLanFetch({
        method: 'POST',
        url: `${base}/api/v1/auth/pair`,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          pin: reversePin,
          clientDeviceId: cid,
          clientDeviceName,
          platform: getLocalClientPlatform(),
        }),
        callTimeoutMs: 5000,
      }).catch(() => null);
      if (pairRes && pairRes.status === 200) {
        const pairJson = JSON.parse(pairRes.body || '{}');
        if (pairJson.ok && pairJson.token) {
          const paired: PairedConnectHost = {
            deviceId: String(pairJson.deviceId || peer.deviceId),
            deviceName: String(pairJson.deviceName || peer.deviceName),
            platform: String(pairJson.platform || peer.platform || 'android-phone'),
            hostIp: peer.hostIp,
            port: peer.port,
            token: String(pairJson.token),
            accountFp: peer.accountFp,
            lastSeenAt: Date.now(),
            autoMatched: true,
          };
          upsertPairedHost(paired);
          await persistPairedHosts();
          return paired;
        }
      }
    }

    return null;
  }

  async function pairWithHostByPin(options: {
    hostIp: string;
    port: number;
    pin: string;
    clientDeviceName?: string;
  }): Promise<{ ok: boolean; host?: PairedConnectHost; error?: string }> {
    const cleanIp = options.hostIp.trim();
    const port = Number(options.port || 43828);
    const pin = options.pin.trim();
    if (!cleanIp || !pin) {
      return { ok: false, error: '请输入电脑局域网 IP 和 6 位配对码' };
    }
    const cid = await ensureLocalDeviceId();
    try {
      const revHeaders = buildClientReversePresenceHeaders(true);
      const res = await connectLanFetch({
        method: 'POST',
        url: `http://${cleanIp}:${port}/api/v1/auth/pair`,
        headers: { 'Content-Type': 'application/json', ...revHeaders },
        body: JSON.stringify({
          pin,
          clientDeviceId: cid,
          clientDeviceName: options.clientDeviceName || getDefaultLocalClientName(),
          platform: getLocalClientPlatform(),
          clientHostPort: !isDesktopRuntime() && hostInfo.value.running ? hostInfo.value.port : 0,
          clientHostDeviceId: !isDesktopRuntime() ? hostInfo.value.deviceId : '',
          clientAccountFp: !isDesktopRuntime() ? hostInfo.value.accountFp : '',
        }),
        callTimeoutMs: 6000,
      });
      const data = JSON.parse(res.body || '{}');
      if (res.status !== 200 || !data.ok || !data.token) {
        return { ok: false, error: data.error || '配对码不正确或电脑未开启接力服务' };
      }
      const host: PairedConnectHost = {
        deviceId: String(data.deviceId || `peer-${cleanIp}`),
        deviceName: String(data.deviceName || `MELUNE (${cleanIp})`),
        platform: String(data.platform || 'windows'),
        hostIp: cleanIp,
        port,
        token: String(data.token),
        lastSeenAt: Date.now(),
        autoMatched: false,
      };
      upsertPairedHost(host);
      await persistPairedHosts();
      activeRemoteHost.value = host;
      consecutivePollFailures = 0;
      lastVerifiedAt.value = Date.now();
      transitionConnectionState('connected', '');
      void pollActiveRemoteStatus();
      return { ok: true, host };
    } catch (err: any) {
      return { ok: false, error: err?.message || '无法连接到电脑，请确认处于同一 Wi-Fi' };
    }
  }

  async function trySilentAutoAuthByAddress(
    hostIp: string,
    port: number,
    userid?: string | number | null,
    clientDeviceName = getDefaultLocalClientName(),
  ): Promise<PairedConnectHost | null> {
    const uid = userid ?? savedUserIdGetter?.();
    const secret = deriveAccountConnectSecret(uid);
    if (!secret) return null;
    const base = `http://${hostIp}:${port}`;
    const chalRes = await connectLanFetch({
      method: 'GET',
      url: `${base}/api/v1/challenge`,
      callTimeoutMs: 4000,
    }).catch(() => null);
    if (!chalRes || chalRes.status !== 200) return null;
    const chal = JSON.parse(chalRes.body || '{}');
    const nonce = String(chal.nonce || '');
    const remoteFp = String(chal.accountFp || '');
    if (!nonce || !remoteFp) return null;
    const myFp = await sha256Fingerprint24(secret);
    if (!myFp || myFp !== remoteFp) return null;

    const cid = await ensureLocalDeviceId();
    const proof = await hmacSha256Hex(secret, `${nonce}:${cid}`);
    if (!proof) return null;

    const revHeaders = buildClientReversePresenceHeaders(true);
    const localHost = hostInfo.value;
    const authRes = await connectLanFetch({
      method: 'POST',
      url: `${base}/api/v1/auth/auto`,
      headers: { 'Content-Type': 'application/json', ...revHeaders },
      body: JSON.stringify({
        nonce,
        clientDeviceId: cid,
        clientDeviceName,
        platform: getLocalClientPlatform(),
        proof,
        ...(localHost.running && localHost.port > 0
          ? {
              clientHostPort: localHost.port,
              clientHostDeviceId: localHost.deviceId,
              clientAccountFp: localHost.accountFp,
            }
          : {}),
      }),
      callTimeoutMs: 5000,
    }).catch(() => null);
    if (!authRes || authRes.status !== 200) return null;
    const authJson = JSON.parse(authRes.body || '{}');
    if (!authJson.ok || !authJson.token) return null;

    const paired: PairedConnectHost = {
      deviceId: String(authJson.deviceId || chal.deviceId || `pc-${hostIp}`),
      deviceName: String(authJson.deviceName || chal.deviceName || `MELUNE PC (${hostIp})`),
      platform: String(chal.platform || 'windows'),
      hostIp,
      port,
      token: String(authJson.token),
      accountFp: remoteFp,
      lastSeenAt: Date.now(),
      autoMatched: true,
    };
    upsertPairedHost(paired);
    await persistPairedHosts();
    return paired;
  }

  async function verifyOrReconnectActiveHost(
    userid?: string | number | null,
    options: { silentFailureThreshold?: number } = {},
  ): Promise<boolean> {
    const host = activeRemoteHost.value;
    if (!host) {
      transitionConnectionState('disconnected', '');
      return false;
    }
    const failThreshold = Math.max(1, options.silentFailureThreshold ?? 1);
    const uid = userid ?? savedUserIdGetter?.();
    try {
      const revHeaders = buildClientReversePresenceHeaders(true);
      const res = await connectLanFetch({
        method: 'GET',
        url: `http://${host.hostIp}:${host.port}/api/v1/status`,
        headers: { Authorization: `Bearer ${host.token}`, ...revHeaders },
        callTimeoutMs: 4200,
      });
      if (res.status === 200) {
        const data = JSON.parse(res.body || '{}');
        if (data.ok && data.playback) {
          remoteStatus.value = {
            deviceId: String(data.deviceId || host.deviceId),
            deviceName: String(data.deviceName || host.deviceName),
            playback: data.playback as ConnectPlaybackSnapshotPayload,
          };
          consecutivePollFailures = 0;
          lastVerifiedAt.value = Date.now();
          if (data.deviceName && host.deviceName !== data.deviceName) {
            host.deviceName = String(data.deviceName);
          }
          if (data.platform && host.platform !== data.platform) {
            host.platform = String(data.platform);
          }
          transitionConnectionState('connected', '');
          evaluateContinuePlayingPrompt();
          return true;
        }
      }
      if (res.status === 401) {
        // Attempt transparent same-account HMAC re-handshake before reporting expired token
        const refreshed = await trySilentAutoAuthByAddress(host.hostIp, host.port, uid).catch(() => null);
        if (refreshed) {
          activeRemoteHost.value = refreshed;
          consecutivePollFailures = 0;
          lastVerifiedAt.value = Date.now();
          transitionConnectionState('connected', '');
          void pollActiveRemoteStatus();
          return true;
        }
        remoteStatus.value = null;
        transitionConnectionState(
          'auth_expired',
          '配对令牌已失效，请重新扫码配对',
          'auth_expired',
        );
        return false;
      }
      if (res.status === 503) {
        remoteStatus.value = null;
        transitionConnectionState(
          'pc_disabled',
          '电脑端已停用「迷音接力」插件或关闭发现服务',
          'pc_disabled',
        );
        return false;
      }
    } catch {
      // network unreachable / refused / timeout
    }

    consecutivePollFailures += 1;
    if (consecutivePollFailures < failThreshold && connectionState.value === 'connected') {
      transitionConnectionState('reconnecting', '连接波动，正在尝试重新连接电脑…');
      return false;
    }
    remoteStatus.value = null;
    transitionConnectionState(
      'offline',
      `与「${host.deviceName}」连接已断开，请确认电脑端已启动且处于同一 Wi-Fi`,
      'offline',
    );
    return false;
  }

  async function disconnectActiveHost(forget = false): Promise<void> {
    const host = activeRemoteHost.value;
    if (host) {
      await connectLanFetch({
        method: 'POST',
        url: `http://${host.hostIp}:${host.port}/api/v1/auth/disconnect`,
        headers: { Authorization: `Bearer ${host.token}` },
        callTimeoutMs: 2500,
      }).catch(() => {});
      if (forget) {
        pairedHosts.value = pairedHosts.value.filter(
          (h) => h.deviceId !== host.deviceId && !(h.hostIp === host.hostIp && h.port === host.port),
        );
        await persistPairedHosts();
      }
    }
    stopRemoteStatusPolling();
    activeRemoteHost.value = null;
    remoteStatus.value = null;
    nasTracks.value = [];
    nasTotal.value = 0;
    nasError.value = '';
    consecutivePollFailures = 0;
    transitionConnectionState('disconnected', '', 'manual');
  }

  function upsertPairedHost(host: PairedConnectHost) {
    const cleanName = host.deviceName.trim().toLowerCase();
    const platLabel = formatDevicePlatformLabel(host.platform);
    // Remove ALL matching legacy/duplicate entries by deviceId, hostIp:port, or identical deviceName+platform
    const filtered = pairedHosts.value.filter(
      (h) =>
        h.deviceId !== host.deviceId &&
        !(h.hostIp && host.hostIp && h.hostIp === host.hostIp && h.port === host.port) &&
        !(
          cleanName &&
          h.deviceName.trim().toLowerCase() === cleanName &&
          formatDevicePlatformLabel(h.platform) === platLabel
        ),
    );
    pairedHosts.value = [host, ...filtered];
  }

  async function scanLanHostsOnce(userid?: string | number | null) {
    const uid = userid ?? savedUserIdGetter?.();
    const selfId = hostInfo.value.deviceId;
    const rawPeers = isDesktopRuntime()
      ? collectDesktopDiscoverablePeers(hostInfo.value)
      : await echoSystem.getDiscoveredLanPeers().catch(() => []);
    const peers = rawPeers.filter((p) => p.deviceId && p.deviceId !== selfId);
    discoveredHosts.value = peers;
    let promoted = false;
    for (const p of peers) {
      const auto = await trySilentAutoConnectPeer(p, uid).catch(() => null);
      if (auto) {
        const shouldAdopt =
          !activeRemoteHost.value ||
          connectionState.value !== 'connected' ||
          activeRemoteHost.value.hostIp === auto.hostIp;
        if (shouldAdopt) {
          activeRemoteHost.value = auto;
          consecutivePollFailures = 0;
          lastVerifiedAt.value = Date.now();
          transitionConnectionState('connected', '');
          promoted = true;
          void pollActiveRemoteStatus();
          break;
        }
      }
    }
    if (!promoted && activeRemoteHost.value && connectionState.value !== 'connected') {
      await verifyOrReconnectActiveHost(uid, { silentFailureThreshold: 1 });
    }
  }

  async function selectTargetHost(
    target: PairedConnectHost | ConnectPeerInfo,
    userid?: string | number | null,
  ): Promise<boolean> {
    const uid = userid ?? savedUserIdGetter?.();
    const existing = pairedHosts.value.find(
      (h) => h.deviceId === target.deviceId || (h.hostIp === target.hostIp && h.port === target.port),
    );
    let chosen: PairedConnectHost | null = existing || null;
    if (!chosen) {
      chosen = await trySilentAutoConnectPeer(target as ConnectPeerInfo, uid).catch(() => null);
    }
    if (!chosen) {
      lastActionError.value = `请先与「${target.deviceName}」完成一次配对或登录同一账号`;
      return false;
    }
    activeRemoteHost.value = chosen;
    nasTracks.value = [];
    nasTotal.value = 0;
    nasError.value = '';
    consecutivePollFailures = 0;
    transitionConnectionState('connecting', `正在切换到「${chosen.deviceName}」…`);
    const ok = await verifyOrReconnectActiveHost(uid, { silentFailureThreshold: 1 });
    if (ok) startRemoteStatusPolling();
    return ok;
  }

  async function pushSongNextToRemoteHost(song: Song): Promise<boolean> {
    let host = activeRemoteHost.value;
    if (!host) {
      lastActionError.value = '尚未连接任何远端设备';
      return false;
    }
    lastActionError.value = '';
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        const res = await connectLanFetch({
          method: 'POST',
          url: `http://${host.hostIp}:${host.port}/api/v1/queue/insert-next`,
          headers: {
            Authorization: `Bearer ${host.token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ song }),
          callTimeoutMs: 6000,
        });
        if (res.status === 200) {
          consecutivePollFailures = 0;
          lastVerifiedAt.value = Date.now();
          transitionConnectionState('connected', '');
          recordActivity({
            kind: 'insert_next',
            title: '推送下一首',
            subtitle: `${song.title} · ${song.artist}`,
            deviceName: host.deviceName,
          });
          return true;
        }
        if (res.status === 401 && attempt === 0) {
          const recovered = await verifyOrReconnectActiveHost(savedUserIdGetter?.());
          if (recovered && activeRemoteHost.value) {
            host = activeRemoteHost.value;
            continue;
          }
        }
        lastActionError.value = `推送到下一首失败 (HTTP ${res.status})`;
        return false;
      } catch {
        lastActionError.value = `无法连接到「${host.deviceName}」`;
        return false;
      }
    }
    return false;
  }

  async function pollActiveRemoteStatus(): Promise<RemoteHostStatus | null> {
    if (!activeRemoteHost.value) return null;
    const ok = await verifyOrReconnectActiveHost(savedUserIdGetter?.(), { silentFailureThreshold: 2 });
    return ok ? remoteStatus.value : null;
  }

  function startRemoteStatusPolling() {
    if (remotePollTimer) clearInterval(remotePollTimer);
    void pollActiveRemoteStatus();
    remotePollTimer = setInterval(() => {
      if (activeRemoteHost.value) {
        void pollActiveRemoteStatus();
      }
    }, 1800);
  }

  function stopRemoteStatusPolling() {
    if (remotePollTimer) {
      clearInterval(remotePollTimer);
      remotePollTimer = null;
    }
  }

  async function sendRemoteControl(
    command: string,
    value?: unknown,
    options?: { skipImmediatePoll?: boolean },
  ): Promise<boolean> {
    let host = activeRemoteHost.value;
    if (!host) return false;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        const res = await connectLanFetch({
          method: 'POST',
          url: `http://${host.hostIp}:${host.port}/api/v1/control`,
          headers: {
            Authorization: `Bearer ${host.token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ command, value }),
          callTimeoutMs: 4500,
        });
        if (res.status === 200) {
          consecutivePollFailures = 0;
          lastVerifiedAt.value = Date.now();
          if (connectionState.value !== 'connected') {
            transitionConnectionState('connected', '');
          }
          if (!options?.skipImmediatePoll) {
            setTimeout(() => void pollActiveRemoteStatus(), 200);
          }
          return true;
        }
        if (res.status === 401 && attempt === 0) {
          const recovered = await verifyOrReconnectActiveHost(savedUserIdGetter?.());
          if (recovered && activeRemoteHost.value) {
            host = activeRemoteHost.value;
            continue;
          }
        }
        if (res.status === 401) {
          lastActionError.value = '配对令牌已失效，请重新扫码配对';
          transitionConnectionState('auth_expired', lastActionError.value, 'auth_expired');
        } else if (res.status === 503) {
          lastActionError.value = '电脑端未开启「迷音接力」插件';
          transitionConnectionState('pc_disabled', lastActionError.value, 'pc_disabled');
        }
        return false;
      } catch {
        lastActionError.value = `无法连接到「${host.deviceName}」，请确认电脑已启动且处于同一 Wi-Fi`;
        if (attempt === 0) {
          await verifyOrReconnectActiveHost(savedUserIdGetter?.(), { silentFailureThreshold: 1 });
        }
        return false;
      }
    }
    return false;
  }

  async function pushHandoffToRemoteHost(payload: {
    queue: Song[];
    currentIndex: number;
    positionMs: number;
    isPlaying: boolean;
    playMode: PlayMode;
  }): Promise<boolean> {
    let host = activeRemoteHost.value;
    if (!host) {
      lastActionError.value = '尚未连接任何电脑设备';
      return false;
    }
    lastActionError.value = '';
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        const res = await connectLanFetch({
          method: 'POST',
          url: `http://${host.hostIp}:${host.port}/api/v1/handoff/push`,
          headers: {
            Authorization: `Bearer ${host.token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            queue: payload.queue.slice(0, 150),
            currentIndex: payload.currentIndex,
            positionMs: payload.positionMs,
            isPlaying: payload.isPlaying,
            playMode: payload.playMode,
          }),
          callTimeoutMs: 8000,
        });
        if (res.status === 200) {
          consecutivePollFailures = 0;
          lastVerifiedAt.value = Date.now();
          transitionConnectionState('connected', '');
          const curSong = payload.queue[payload.currentIndex] || payload.queue[0];
          recordActivity({
            kind: 'push',
            title: '推送队列接力',
            subtitle: curSong ? `${curSong.title} · ${curSong.artist}` : `${payload.queue.length} 首队列`,
            deviceName: host.deviceName,
          });
          setTimeout(() => void pollActiveRemoteStatus(), 250);
          return true;
        }
        if (res.status === 401 && attempt === 0) {
          const recovered = await verifyOrReconnectActiveHost(savedUserIdGetter?.());
          if (recovered && activeRemoteHost.value) {
            host = activeRemoteHost.value;
            continue;
          }
        }
        if (res.status === 401) {
          lastActionError.value = '配对令牌已失效，请重新扫码配对';
          transitionConnectionState('auth_expired', lastActionError.value, 'auth_expired');
        } else if (res.status === 503) {
          lastActionError.value = '电脑端已停用「迷音接力」插件';
          transitionConnectionState('pc_disabled', lastActionError.value, 'pc_disabled');
        } else {
          lastActionError.value = `推送失败 (HTTP ${res.status})`;
        }
        return false;
      } catch {
        lastActionError.value = `电脑「${host.deviceName}」已离线或不在同一 Wi-Fi`;
        transitionConnectionState('offline', lastActionError.value, 'offline');
        return false;
      }
    }
    return false;
  }

  async function pullHandoffFromRemoteHost(options?: { forceAutoPlay?: boolean }): Promise<{
    ok: boolean;
    queue: Song[];
    currentIndex: number;
    positionMs: number;
    isPlaying: boolean;
    playMode: PlayMode;
    error?: string;
  }> {
    let host = activeRemoteHost.value;
    if (!host) {
      return { ok: false, queue: [], currentIndex: 0, positionMs: 0, isPlaying: false, playMode: 'sequence', error: '尚未连接任何设备' };
    }
    lastActionError.value = '';
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        const res = await connectLanFetch({
          method: 'GET',
          url: `http://${host.hostIp}:${host.port}/api/v1/handoff/pull`,
          headers: { Authorization: `Bearer ${host.token}` },
          callTimeoutMs: 7000,
        });
        if (res.status === 200) {
          const data = JSON.parse(res.body || '{}');
          const pb = data.playback || {};
          let queue: Song[] = [];
          try {
            queue = JSON.parse(pb.queueJson || '[]');
          } catch {
            queue = [];
          }
          consecutivePollFailures = 0;
          lastVerifiedAt.value = Date.now();
          transitionConnectionState('connected', '');
          const targetIdx = Math.max(0, Number(pb.currentIndex ?? 0));
          const pulledSong = queue[targetIdx] || queue[0];
          if (queue.length > 0) {
            recordActivity({
              kind: 'pull',
              title: '拉回队列续播',
              subtitle: pulledSong ? `${pulledSong.title} · ${pulledSong.artist}` : `${queue.length} 首队列`,
              deviceName: host.deviceName,
            });
          }
          return {
            ok: queue.length > 0,
            queue,
            currentIndex: targetIdx,
            positionMs: Math.max(0, Number(pb.positionMs ?? 0)),
            isPlaying: options?.forceAutoPlay ? true : pb.isPlaying !== false,
            playMode: (pb.playMode as PlayMode) || 'sequence',
            error: queue.length > 0 ? undefined : '对方当前暂无可拉回的播放队列',
          };
        }
        if (res.status === 401 && attempt === 0) {
          const recovered = await verifyOrReconnectActiveHost(savedUserIdGetter?.());
          if (recovered && activeRemoteHost.value) {
            host = activeRemoteHost.value;
            continue;
          }
        }
        if (res.status === 401) {
          lastActionError.value = '配对令牌已失效，请重新扫码配对';
          transitionConnectionState('auth_expired', lastActionError.value, 'auth_expired');
        } else if (res.status === 503) {
          lastActionError.value = '电脑端已停用「迷音接力」插件';
          transitionConnectionState('pc_disabled', lastActionError.value, 'pc_disabled');
        } else {
          lastActionError.value = `拉取队列失败 (HTTP ${res.status})`;
        }
        return { ok: false, queue: [], currentIndex: 0, positionMs: 0, isPlaying: false, playMode: 'sequence', error: lastActionError.value };
      } catch {
        lastActionError.value = `电脑「${host.deviceName}」已离线或不在同一 Wi-Fi`;
        transitionConnectionState('offline', lastActionError.value, 'offline');
        return { ok: false, queue: [], currentIndex: 0, positionMs: 0, isPlaying: false, playMode: 'sequence', error: lastActionError.value };
      }
    }
    return { ok: false, queue: [], currentIndex: 0, positionMs: 0, isPlaying: false, playMode: 'sequence', error: lastActionError.value || '拉取失败' };
  }

  async function sendLocalTrackToActiveHost(options: {
    filePath: string;
    fileName: string;
    autoPlay?: boolean;
  }): Promise<{ ok: boolean; message: string }> {
    if (!isDesktopRuntime()) {
      return { ok: false, message: '无线传歌目前仅支持从 PC 推送至手机/平板' };
    }
    let host = activeRemoteHost.value;
    if (!host) {
      return { ok: false, message: '请先在「迷音接力」中连接手机或平板' };
    }
    transferringTrack.value = true;
    try {
      for (let attempt = 0; attempt < 2; attempt += 1) {
        try {
          const res = await tauriConnectBridge.sendLocalTrack({
            filePath: options.filePath,
            fileName: options.fileName,
            hostIp: host.hostIp,
            port: host.port,
            token: host.token,
            autoPlay: Boolean(options.autoPlay),
          });
          if (res?.ok) {
            recordActivity({
              kind: 'transfer',
              title: options.autoPlay ? '无线传歌并直播' : '无线传歌至对方曲库',
              subtitle: res.fileName || options.fileName,
              deviceName: host.deviceName,
            });
            return { ok: true, message: `已将「${res.fileName || options.fileName}」无线传至「${host.deviceName}」` };
          }
        } catch (err: any) {
          const msg = String(err?.message || err || '');
          if (msg.includes('401') && attempt === 0) {
            const recovered = await verifyOrReconnectActiveHost(savedUserIdGetter?.());
            if (recovered && activeRemoteHost.value) {
              host = activeRemoteHost.value;
              continue;
            }
          }
          return { ok: false, message: msg || '无线传歌失败，请确认手机/平板处于同一 Wi-Fi' };
        }
      }
      return { ok: false, message: '无线传歌失败' };
    } finally {
      transferringTrack.value = false;
    }
  }

  // ==================== MOBILE FOREGROUND ZERO-FRICTION SYNERGY ====================
  let mobileSynergyTimer: ReturnType<typeof setInterval> | null = null;
  let mobileFocusRefreshHandler: (() => void) | null = null;

  async function startMobileAutoSynergy(getUserId: () => string | number | null | undefined) {
    if (isDesktopRuntime()) return;
    savedUserIdGetter = getUserId;
    await hydrateConfig();
    if (!activeRemoteHost.value && pairedHosts.value.length > 0) {
      activeRemoteHost.value = pairedHosts.value[0];
      transitionConnectionState('connecting', '正在重新连接上次配对的设备…');
    }
    await echoSystem.startLanDiscovery().catch(() => {});
    if (activeRemoteHost.value) {
      void verifyOrReconnectActiveHost(getUserId(), { silentFailureThreshold: 1 });
    }
    void scanLanHostsOnce(getUserId());
    if (mobileSynergyTimer) clearInterval(mobileSynergyTimer);
    mobileSynergyTimer = setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      void scanLanHostsOnce(getUserId());
      if (activeRemoteHost.value && connectionState.value === 'connected') {
        void pollActiveRemoteStatus();
      }
    }, 2400);
    if (typeof document !== 'undefined' && !mobileFocusRefreshHandler) {
      mobileFocusRefreshHandler = () => {
        if (!document.hidden) {
          void scanLanHostsOnce(getUserId());
          if (activeRemoteHost.value) {
            void pollActiveRemoteStatus();
          }
        }
      };
      document.addEventListener('visibilitychange', mobileFocusRefreshHandler);
      window.addEventListener('focus', mobileFocusRefreshHandler);
    }
  }

  function stopMobileAutoSynergy(options?: { pluginDisabled?: boolean }) {
    if (mobileSynergyTimer) {
      clearInterval(mobileSynergyTimer);
      mobileSynergyTimer = null;
    }
    if (mobileFocusRefreshHandler && typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', mobileFocusRefreshHandler);
      window.removeEventListener('focus', mobileFocusRefreshHandler);
      mobileFocusRefreshHandler = null;
    }
    stopRemoteStatusPolling();
    void echoSystem.stopLanDiscovery().catch(() => {});
    if (options?.pluginDisabled) {
      const host = activeRemoteHost.value;
      if (host) {
        void connectLanFetch({
          method: 'POST',
          url: `http://${host.hostIp}:${host.port}/api/v1/auth/disconnect`,
          headers: { Authorization: `Bearer ${host.token}` },
          callTimeoutMs: 2000,
        }).catch(() => {});
      }
      activeRemoteHost.value = null;
      remoteStatus.value = null;
      transitionConnectionState('disconnected', '「迷音接力」插件已停用，已断开多端连接', 'plugin_disabled');
    }
  }

  async function syncStatsOverLan(payload: {
    envelope?: MeluneSyncEnvelope;
    deviceId: string;
    totalSeconds: number;
    daily: Record<string, { seconds: number; plays: number }>;
    recentPlays?: Song[];
  }): Promise<{ ok: boolean; message: string; remoteStatsJson?: string }> {
    let host = activeRemoteHost.value;
    if (!host) return { ok: false, message: '尚未连接任何电脑设备' };
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        const res = await connectLanFetch({
          method: 'POST',
          url: `http://${host.hostIp}:${host.port}/api/v1/sync/stats`,
          headers: {
            Authorization: `Bearer ${host.token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(payload),
          callTimeoutMs: 6500,
        });
        if (res.status === 200) {
          let remoteStatsJson = '';
          try {
            const parsed = JSON.parse(res.body || '{}');
            if (typeof parsed.statsJson === 'string') {
              remoteStatsJson = parsed.statsJson;
            }
          } catch {
            // ignore
          }
          consecutivePollFailures = 0;
          lastVerifiedAt.value = Date.now();
          transitionConnectionState('connected', '');
          return {
            ok: true,
            message: `已与「${host.deviceName}」完成听歌档案双向累加同步`,
            remoteStatsJson,
          };
        }
        if (res.status === 401 && attempt === 0) {
          const recovered = await verifyOrReconnectActiveHost(savedUserIdGetter?.());
          if (recovered && activeRemoteHost.value) {
            host = activeRemoteHost.value;
            continue;
          }
        }
        if (res.status === 401) {
          transitionConnectionState('auth_expired', '配对令牌已失效，请重新扫码配对', 'auth_expired');
          return { ok: false, message: '配对令牌已失效，请重新扫码配对' };
        }
        if (res.status === 503) {
          transitionConnectionState('pc_disabled', '电脑端已停用「迷音接力」插件', 'pc_disabled');
          return { ok: false, message: '电脑端已停用「迷音接力」插件' };
        }
        return { ok: false, message: `同步失败 (HTTP ${res.status})` };
      } catch (err: any) {
        transitionConnectionState('offline', `电脑「${host.deviceName}」已离线`, 'offline');
        return { ok: false, message: err?.message || '局域网档案同步失败，请确认电脑已启动' };
      }
    }
    return { ok: false, message: '局域网档案同步失败' };
  }

  async function pairByQrContent(
    rawQr: string,
    clientDeviceName = '迷音手机端',
  ): Promise<{ ok: boolean; host?: PairedConnectHost; error?: string }> {
    const parsed = parsePairingQrPayload(rawQr);
    if (!parsed) {
      return { ok: false, error: '无法识别该二维码，请扫描电脑端「迷音接力」配对二维码' };
    }
    return pairWithHostByPin({
      hostIp: parsed.hostIp,
      port: parsed.port,
      pin: parsed.pin,
      clientDeviceName,
    });
  }

  async function fetchRemoteNasLibrary(keyword = ''): Promise<ConnectNasTrackMeta[]> {
    let host = activeRemoteHost.value;
    if (!host) {
      nasTracks.value = [];
      nasTotal.value = 0;
      nasTotalSizeBytes.value = 0;
      nasLosslessCount.value = 0;
      return [];
    }
    nasLoading.value = true;
    nasError.value = '';
    try {
      const q = encodeURIComponent(keyword.trim());
      for (let attempt = 0; attempt < 2; attempt += 1) {
        const res = await connectLanFetch({
          method: 'GET',
          url: `http://${host.hostIp}:${host.port}/api/v1/library/local?q=${q}&offset=0&limit=400`,
          headers: { Authorization: `Bearer ${host.token}` },
          callTimeoutMs: 7500,
        });
        if (res.status === 200) {
          const data = JSON.parse(res.body || '{}');
          if (data.ok && Array.isArray(data.tracks)) {
            nasTracks.value = data.tracks as ConnectNasTrackMeta[];
            nasTotal.value = Number(data.total || data.tracks.length);
            nasTotalSizeBytes.value = Number(data.totalSizeBytes || 0);
            nasLosslessCount.value = Number(data.losslessCount || 0);
            consecutivePollFailures = 0;
            lastVerifiedAt.value = Date.now();
            transitionConnectionState('connected', '');
            return nasTracks.value;
          }
        }
        if (res.status === 401 && attempt === 0) {
          const recovered = await verifyOrReconnectActiveHost(savedUserIdGetter?.());
          if (recovered && activeRemoteHost.value) {
            host = activeRemoteHost.value;
            continue;
          }
        }
        if (res.status === 401) {
          nasError.value = '配对令牌已失效，请重新扫码配对';
          transitionConnectionState('auth_expired', nasError.value, 'auth_expired');
        } else if (res.status === 503) {
          nasError.value = '电脑端已停用「迷音接力」插件，请在电脑端重新开启';
          transitionConnectionState('pc_disabled', nasError.value, 'pc_disabled');
        } else {
          nasError.value = `读取电脑曲库失败 (HTTP ${res.status})`;
        }
        return [];
      }
    } catch (err: any) {
      nasError.value = err?.message || '无法连接电脑曲库，请确认电脑已启动并处于同一 Wi-Fi';
      transitionConnectionState('offline', nasError.value, 'offline');
    } finally {
      nasLoading.value = false;
    }
    return [];
  }

  async function fetchRemoteNasCover(trackId: string): Promise<string> {
    const cleanId = String(trackId || '').trim();
    if (!cleanId) return '';
    if (nasCoverMap.value[cleanId]) return nasCoverMap.value[cleanId];
    const host = activeRemoteHost.value;
    if (!host || nasCoverInFlight.has(cleanId)) return '';
    nasCoverInFlight.add(cleanId);
    try {
      const res = await connectLanFetch({
        method: 'GET',
        url: `http://${host.hostIp}:${host.port}/api/v1/library/cover?id=${encodeURIComponent(cleanId)}`,
        headers: { Authorization: `Bearer ${host.token}` },
        callTimeoutMs: 5000,
      });
      if (res.status === 200) {
        const data = JSON.parse(res.body || '{}');
        const url = String(data.dataUrl || '').trim();
        if (url.startsWith('data:image/')) {
          const keys = Object.keys(nasCoverMap.value);
          if (keys.length > 160) {
            const nextMap = { ...nasCoverMap.value };
            for (const k of keys.slice(0, 40)) delete nextMap[k];
            nextMap[cleanId] = url;
            nasCoverMap.value = nextMap;
          } else {
            nasCoverMap.value = { ...nasCoverMap.value, [cleanId]: url };
          }
          return url;
        }
      }
    } catch {
      // non-fatal
    } finally {
      nasCoverInFlight.delete(cleanId);
    }
    return '';
  }

  function buildNasPlayableSong(track: ConnectNasTrackMeta): Song | null {
    const host = activeRemoteHost.value;
    if (!host) return null;
    const fmt = String(track.format || 'AUDIO').toUpperCase();
    const isDsd = fmt === 'DSF' || fmt === 'DFF' || fmt === 'DSD';
    const isLossless = isDsd || fmt === 'FLAC' || fmt === 'WAV' || fmt === 'ALAC' || fmt === 'AIFF';
    const streamUrl = `http://${host.hostIp}:${host.port}/api/v1/stream/local?id=${encodeURIComponent(track.id)}&token=${encodeURIComponent(host.token)}`;
    const platLabel = formatDevicePlatformLabel(host.platform);
    return {
      id: `nas_${host.deviceId}_${track.id}`,
      hash: '',
      title: track.title || '未知歌曲',
      artist: track.artist || `${platLabel}本地曲库`,
      album: track.album || host.deviceName,
      duration: Math.max(0, Math.round(track.duration || 0)),
      coverUrl: nasCoverMap.value[track.id] || '',
      resolvedUrl: streamUrl,
      resolvedQuality: isDsd ? 'high' : isLossless ? 'flac' : '320',
      sourceTag: `${platLabel}无损 NAS · ${fmt}`,
    };
  }

  // ==================== WEBDAV ACTIONS ====================

  async function updateWebDavConfig(patch: Partial<WebDavConfig>) {
    webdavConfig.value = { ...webdavConfig.value, ...patch };
    await saveWebDavConfig(webdavConfig.value);
  }

  async function testWebDav() {
    webdavTesting.value = true;
    try {
      return await testWebDavConnection(webdavConfig.value);
    } finally {
      webdavTesting.value = false;
    }
  }

  async function runWebDavSync(localEnvelope: MeluneSyncEnvelope) {
    if (webdavSyncing.value) return { ok: false, message: '同步正在进行中' };
    webdavSyncing.value = true;
    try {
      const res = await syncWebDavBidirectional(webdavConfig.value, localEnvelope);
      if (res.ok) {
        webdavConfig.value = {
          ...webdavConfig.value,
          lastSyncAt: Date.now(),
          lastSyncSummary: res.message,
        };
        await saveWebDavConfig(webdavConfig.value);
      }
      return res;
    } finally {
      webdavSyncing.value = false;
    }
  }

  return {
    hostInfo,
    localClientDeviceId,
    discoveredHosts,
    pairedHosts,
    activeRemoteHost,
    remoteStatus,
    connectionState,
    connectionNotice,
    lastActionError,
    lastVerifiedAt,
    lastDisconnectNotice,
    isHostOnline,
    receivedTracks,
    lastHandoffNotice,
    handoffSuggestion,
    continuePlayingPrompt,
    activityLog,
    transferringTrack,
    uniqueSelectablePeers,
    parsedRemoteQueue,
    webdavConfig,
    webdavSyncing,
    webdavTesting,
    hasLivePeers,
    nasTracks,
    nasTotal,
    nasTotalSizeBytes,
    nasLosslessCount,
    nasLoading,
    nasError,
    nasCoverMap,
    ensureLocalDeviceId,
    hydrateConfig,
    refreshPcHostInfo,
    syncAccountFingerprintToPc,
    setDiscoveryEnabled,
    setDeviceName,
    rotatePin,
    disconnectPcClient,
    pushPcPlaybackSnapshot,
    syncPcLocalLibraryToNas,
    syncAndroidLocalLibraryToHost,
    fetchRemoteNasLibrary,
    fetchRemoteNasCover,
    buildNasPlayableSong,
    showHandoffSuggestion,
    dismissHandoffSuggestion,
    configureSmartBehavior,
    evaluateContinuePlayingPrompt,
    dismissContinuePlayingPrompt,
    notifyLocalPlaybackStarted,
    bindPcConnectHost,
    bindAndroidConnectHost,
    deactivatePcConnectHost,
    deactivateAndroidConnectHost,
    selectTargetHost,
    pushSongNextToRemoteHost,
    trySilentAutoConnectPeer,
    verifyOrReconnectActiveHost,
    disconnectActiveHost,
    pairWithHostByPin,
    pairByQrContent,
    syncStatsOverLan,
    scanLanHostsOnce,
    pollActiveRemoteStatus,
    startRemoteStatusPolling,
    stopRemoteStatusPolling,
    startMobileAutoSynergy,
    stopMobileAutoSynergy,
    sendRemoteControl,
    pushHandoffToRemoteHost,
    pullHandoffFromRemoteHost,
    sendLocalTrackToActiveHost,
    updateWebDavConfig,
    testWebDav,
    runWebDavSync,
  };
});
