import { Capacitor, registerPlugin, type PluginListenerHandle } from '@capacitor/core';
import {
  isDesktopRuntime,
  isDesktopUiMode,
  tauriConvertFileSrc,
  type DeviceFormFactor,
} from '@/platform/runtime';
import { tauriSystemBridge } from '@/platform/tauriBridges';

export interface SafeAreaInsets {
  top: number;
  bottom: number;
  left: number;
  right: number;
  imeBottom: number;
}

export interface AppLaunchFlags {
  openNowPlaying: boolean;
  pendingDeepLink?: string;
  pendingOpenPluginId?: string;
  playbackServiceActive?: boolean;
  versionName: string;
  versionCode: number;
  detectedFormFactor?: DeviceFormFactor;
  detectedFormFactorReason?: string;
  isUltraWide?: boolean;
}

export type HapticStyle = 'light' | 'medium' | 'heavy' | 'selection' | 'success';

/** Launcher icon artwork: hand-drawn (default) or 3D clay (alternate). */
export type LauncherIconVariant = 'hand' | 'clay';

export interface UpdateDownloadCandidate {
  url: string;
  label: string;
}

export interface UpdateDownloadProgressEvent {
  downloadedBytes: number;
  totalBytes: number;
  percent: number;
  done: boolean;
  speedBytesPerSec?: number;
  cancelled?: boolean;
  sourceLabel?: string;
  error?: string;
}

export interface SnapshotCacheStats {
  usedBytes: number;
  playlistCount: number;
}

export type DesktopLyricsStyle = 'glass' | 'clean';

export interface DesktopLyricsConfigPayload {
  enabled?: boolean;
  locked?: boolean;
  dualLine?: boolean;
  fontSize?: 'standard' | 'large' | 'xlarge';
  colorPreset?: 'dynamic' | 'white' | 'gold' | 'cyan';
  style?: DesktopLyricsStyle;
  showInForeground?: boolean;
}

export interface DesktopLyricsConfigResult {
  enabled: boolean;
  locked: boolean;
  dualLine: boolean;
  fontSize: 'standard' | 'large' | 'xlarge';
  colorPreset: 'dynamic' | 'white' | 'gold' | 'cyan';
  style?: DesktopLyricsStyle;
  showInForeground?: boolean;
  posY?: number;
  hasPermission?: boolean;
  needsOverlayPermission?: boolean;
}

export interface LocalAudioTrackInfo {
  id: string;
  mediaStoreId?: number;
  contentUri: string;
  title: string;
  artist: string;
  album: string;
  duration: number;
  sizeBytes: number;
  fileName: string;
  folder: string;
  relativePath?: string;
  mimeType: string;
  format: string;
  dateAdded: number;
  coverFilePath?: string;
  /** 480px list-thumb tier cache file (Android scanner, v2.8.1). */
  coverThumbFilePath?: string;
  /** Resolved thumb URL for list surfaces; large tier stays in coverUrl. */
  coverThumbUrl?: string;
  coverDataUrl?: string;
  coverUrl?: string;
  /** Actual file spec / purchase evidence when the scanner probed it. */
  codec?: string;
  bitDepth?: number;
  sampleRate?: number;
  bitrateKbps?: number;
  /** Motion-cover video URI (content:// or file path) from the album folder. */
  motionCover?: string;
  isItunesPurchase?: boolean;
  isAppleDigitalMaster?: boolean;
  isDolbyAtmos?: boolean;
  dolbyAtmosSpec?: string;
  /** CUE sheet virtual track window (v2.6); absent on ordinary files. */
  cueStartMs?: number;
  cueEndMs?: number;
  cueTrackNumber?: number;
  /** v2.7 標籤：碟號/曲號/ReplayGain/encoder。 */
  discNumber?: number;
  trackNumber?: number;
  replayGainTrackDb?: number;
  replayGainAlbumDb?: number;
  replayGainTrackPeak?: number;
  replayGainAlbumPeak?: number;
  encoder?: string;
}

// ---- v2.6 DLNA casting / external tag editor ----

export interface DlnaRenderer {
  id: string;
  name: string;
  manufacturer: string;
  modelName: string;
  descriptionUrl?: string;
  avTransportControlUrl?: string;
}

export interface DlnaDiscoverResult {
  ok: boolean;
  renderers: DlnaRenderer[];
  error?: string;
}

export interface DlnaCastOptions {
  rendererId: string;
  /** Local file path / content URI only; remote URLs are rejected native-side. */
  path: string;
  title: string;
  artist?: string;
  album?: string;
  durationMs?: number;
  mimeType?: string;
  fileName?: string;
}

export interface DlnaCastResult {
  ok: boolean;
  rendererId?: string;
  rendererName?: string;
  error?: string;
}

export type DlnaControlAction = 'play' | 'pause' | 'seek' | 'stop' | 'state';

export interface DlnaControlResult {
  ok: boolean;
  casting?: boolean;
  rendererId?: string;
  rendererName?: string;
  transportState?: string;
  positionMs?: number;
  durationMs?: number;
  error?: string;
}

export interface ExternalTagEditorResult {
  ok: boolean;
  error?: string;
}

/** Local lyrics read from the audio file itself / a sidecar .lrc next to it. */
export interface LocalLyricsResult {
  embeddedLyrics: string | null;
  sidecarLyrics: string | null;
  sidecarTtml: string | null;
}

export interface LocalAudioFolderInfo {
  name: string;
  path?: string;
  count: number;
  isRecordingLike?: boolean;
  isRecommendedMusic?: boolean;
}

export interface LocalAudioScanOptions {
  minDurationSec?: number;
  limit?: number;
  includeFolders?: string[];
  excludeFolders?: string[];
  excludeRecordings?: boolean;
  safTreeUris?: string[];
}

export interface PickedLocalFolderResult {
  cancelled: boolean;
  treeUri?: string;
  path?: string;
  label?: string;
}

export interface PickedLocalFilesResult {
  cancelled: boolean;
  paths: string[];
}

export interface UploadAudioProbeResult {
  path: string;
  fileName: string;
  ext: string;
  sizeBytes: number;
  md5: string;
  title: string;
  artist: string;
  album: string;
  durationMs: number;
  bitrateKbps: number;
  tooLarge: boolean;
  supported: boolean;
}

export interface FileSliceBase64Result {
  base64: string;
  bytesRead: number;
  eof: boolean;
}

export interface ScanUploadFolderResult {
  paths: string[];
  skippedTooLarge: number;
  skippedUnsupported: number;
}

export interface DownloadAudioFileOptions {
  taskId: string;
  url: string;
  headers?: Record<string, string>;
  baseFileName: string;
  ext: string;
  subfolder?: string;
  safTreeUri?: string;
  skipExisting?: boolean;
  embedTags?: boolean;
  title?: string;
  artist?: string;
  album?: string;
  coverUrl?: string;
  lyricsText?: string;
  writeLrc?: boolean;
  lrcContent?: string;
}

export interface DownloadAudioFileResult {
  skipped: boolean;
  savedPath: string;
  contentUri: string;
  bytesWritten: number;
  tagged: boolean;
  lrcWritten: boolean;
}

export interface AudioDownloadProgressEvent {
  taskId: string;
  receivedBytes: number;
  totalBytes: number;
  speedBytesPerSec: number;
  stage: 'downloading' | 'tagging';
}

export interface AudioMatchCaptureSnapshot {
  bytesCount: number;
  durationMs: number;
  level: number;
  pcmBase64: string;
  active: boolean;
}

export interface AudioMatchOrbStatePayload {
  phase: 'idle' | 'listening' | 'probing' | 'matched' | 'empty' | 'error';
  title?: string;
  artist?: string;
  hash?: string;
  durationMs?: number;
  message?: string;
}

export interface AudioMatchOrbActionEvent {
  action: 'start' | 'stop' | 'play' | 'favorite' | 'open_app' | 'dismiss';
  hash?: string;
}

export interface AudioMatchCaptureTickEvent {
  durationMs: number;
  level: number;
  active: boolean;
}

export type DeviceRomId =
  | 'coloros'
  | 'originos'
  | 'hyperos'
  | 'magicos'
  | 'flyme'
  | 'oneui'
  | 'harmony'
  | 'aosp';

export interface DeviceRomInfo {
  rom: DeviceRomId;
  romDisplayName: string;
  manufacturer: string;
  brand: string;
  model: string;
  sdkInt: number;
  batteryOptimizationIgnored: boolean;
}

export interface LocalAudioScanResult {
  granted: boolean;
  tracks: LocalAudioTrackInfo[];
  total: number;
  folders: LocalAudioFolderInfo[];
}

export interface EchoSystemPluginInterface {
  kvGet(options: { key: string }): Promise<{ value: string | null }>;
  kvSet(options: { key: string; value: string }): Promise<void>;
  kvDelete(options: { key: string }): Promise<void>;
  kvKeys(options: { prefix?: string }): Promise<{ keys: string[] }>;
  getSnapshotCacheStats(): Promise<SnapshotCacheStats>;
  clearSnapshotCache(): Promise<{ cleared: boolean }>;
  getInsets(): Promise<SafeAreaInsets>;
  setStatusBarStyle(options: { darkIcons: boolean }): Promise<void>;
  setStatusBarHidden(options: { hidden: boolean }): Promise<void>;
  notifyFirstFrameReady(): Promise<{ ok: boolean }>;
  setScreenOrientation(options: {
    mode: 'portrait' | 'landscape';
    fluidColors?: string[];
    useCurtain?: boolean;
    autoDismissMs?: number;
  }): Promise<{ rotated?: boolean; transitionId?: number }>;
  setKeepScreenOn(options: { enabled: boolean }): Promise<{ enabled: boolean }>;
  completeOrientationTransition(options?: { transitionId?: number }): Promise<{ dismissed?: boolean }>;
  checkLockScreenOverlayPermission(): Promise<{ granted: boolean }>;
  openLockScreenPermissionSettings(): Promise<{ opened: boolean }>;
  getDesktopLyricsConfig(): Promise<DesktopLyricsConfigResult>;
  setDesktopLyricsConfig(options: DesktopLyricsConfigPayload): Promise<DesktopLyricsConfigResult>;
  unlockDesktopLyrics(): Promise<{ unlocked: boolean }>;
  previewDesktopLyrics(options?: { durationMs?: number }): Promise<{ shown: boolean; needsOverlayPermission?: boolean }>;
  haptic(options: { style?: HapticStyle }): Promise<void>;
  setHapticsEnabled(options: { enabled: boolean }): Promise<void>;
  getLauncherIcon(): Promise<{ variant: LauncherIconVariant }>;
  setLauncherIcon(options: { variant: LauncherIconVariant }): Promise<{ variant: LauncherIconVariant }>;
  moveToBackground(): Promise<void>;
  exitApp(): Promise<void>;
  getLaunchFlags(): Promise<AppLaunchFlags>;
  checkNotificationPermission(): Promise<{ granted: boolean; systemEnabled: boolean; runtimeGranted: boolean }>;
  requestNotificationPermission(): Promise<{ granted: boolean }>;
  checkLocalAudioPermission(): Promise<{
    granted: boolean;
    videoGranted?: boolean;
    apiLevel?: number;
  }>;
  requestLocalAudioPermission(): Promise<{ granted: boolean }>;
  pickLocalAudioFolder(): Promise<PickedLocalFolderResult>;
  pickLocalAudioFiles(): Promise<PickedLocalFilesResult>;
  probeUploadAudioFile(options: { uri: string }): Promise<UploadAudioProbeResult>;
  readAudioFileSliceBase64(options: { uri: string; offset: number; length: number }): Promise<FileSliceBase64Result>;
  scanUploadFolderPaths(options: { treeUri: string }): Promise<ScanUploadFolderResult>;
  scanLocalAudio(options?: LocalAudioScanOptions): Promise<LocalAudioScanResult>;
  discoverDlnaRenderers(options: { timeoutMs: number }): Promise<DlnaDiscoverResult>;
  castDlna(options: DlnaCastOptions): Promise<DlnaCastResult>;
  controlDlna(options: { action: DlnaControlAction; positionMs?: number }): Promise<DlnaControlResult>;
  openExternalTagEditor(options: { uri: string; mimeType?: string }): Promise<ExternalTagEditorResult>;
  readLocalLyrics(options: { uri: string }): Promise<LocalLyricsResult>;
  extractLocalCover(options: { uri: string; sizeBytes?: number; format?: string }): Promise<{ coverFilePath: string; coverThumbFilePath: string }>;
  downloadAudioFile(options: DownloadAudioFileOptions): Promise<DownloadAudioFileResult>;
  cancelAudioDownload(options: { taskId: string }): Promise<{ cancelled: boolean }>;
  isIgnoringBatteryOptimizations(): Promise<{ ignored: boolean }>;
  openBatteryOptimizationSettings(): Promise<{ opened: boolean }>;
  openAppNotificationSettings(): Promise<{ opened: boolean }>;
  openAppDetailsSettings(): Promise<{ opened: boolean }>;
  getDeviceRomInfo(): Promise<DeviceRomInfo>;
  openOemBackgroundSettings(): Promise<{ opened: boolean; target?: string }>;
  openExternalUrl(options: { url: string }): Promise<{ opened: boolean }>;
  downloadAndInstallApk(options: {
    url?: string;
    candidates?: UpdateDownloadCandidate[];
    fileName?: string;
    expectedSha256?: string;
    expectedSizeBytes?: number;
  }): Promise<{
    started: boolean;
    needsInstallPermission?: boolean;
    message?: string;
  }>;
  cancelUpdateDownload(): Promise<{ cancelled: boolean }>;
  copyToClipboard(options: { text: string }): Promise<void>;
  isWeChatInstalled(): Promise<{ installed: boolean }>;
  launchKugouWithQr(options: { base64Image: string }): Promise<{
    launched: boolean;
    savedToGallery: boolean;
    appName?: string;
    message?: string;
  }>;
  launchWeChatScanWithQr(options: { base64Image: string }): Promise<{
    launched: boolean;
    savedToGallery: boolean;
    message?: string;
  }>;
  saveImageToGallery(options: { base64Image: string; fileName?: string }): Promise<{ saved: boolean }>;
  shareImage(options: { base64Image: string; title?: string }): Promise<{ launched: boolean; message?: string }>;
  shareQrToWeChat(options: { base64Image: string }): Promise<{ launched: boolean; message?: string }>;
  startAudioMatchCapture(options?: {
    maxDurationMs?: number;
    background?: boolean;
    floatingCapsule?: boolean;
  }): Promise<{
    granted: boolean;
    started?: boolean;
    sampleRate?: number;
    backgroundActive?: boolean;
    error?: string;
  }>;
  getAudioMatchSnapshot(options?: { includePcm?: boolean }): Promise<AudioMatchCaptureSnapshot>;
  stopAudioMatchCapture(): Promise<{ stopped: boolean }>;
  notifyAudioMatchResult(options: { title: string; artist?: string }): Promise<{ ok: boolean }>;
  setAudioMatchOrbVisible(options: { visible: boolean }): Promise<{ ok: boolean; visible: boolean; hasPermission: boolean }>;
  updateAudioMatchOrbState(options: AudioMatchOrbStatePayload): Promise<{ ok: boolean }>;
  startLanDiscovery(): Promise<{ started: boolean }>;
  stopLanDiscovery(): Promise<{ stopped: boolean }>;
  getDiscoveredLanPeers(): Promise<{
    peers: Array<{
      deviceId: string;
      deviceName: string;
      platform: string;
      hostIp: string;
      port: number;
      accountFp: string;
      paired: boolean;
      lastSeenMs: number;
    }>;
  }>;
  lanHttpRequest(options: {
    url: string;
    method?: string;
    headers?: Record<string, string>;
    body?: string;
    timeoutMs?: number;
  }): Promise<{ status: number; body: string; headers?: Record<string, string> }>;
  startLanHost(): Promise<Record<string, any>>;
  stopLanHost(): Promise<Record<string, any>>;
  getLanHostInfo(): Promise<Record<string, any>>;
  setLanHostAccountSecret(options: { secret: string }): Promise<Record<string, any>>;
  setLanHostDeviceName(options: { name: string }): Promise<Record<string, any>>;
  rotateLanHostPin(): Promise<Record<string, any>>;
  disconnectLanHostClient(options: { deviceId: string }): Promise<Record<string, any>>;
  updateLanHostSnapshot(options: { snapshot: Record<string, any> }): Promise<{ ok: boolean }>;
  syncLanHostLocalLibrary(options: { tracks: Array<Record<string, any>> }): Promise<Record<string, any>>;
  scanQrCode(): Promise<{ scanned: boolean; text: string; content?: string; cancelled: boolean; error?: string }>;
  addListener(
    eventName: 'connectHostEvent',
    listener: (ev: { type: string; data: Record<string, any> }) => void,
  ): Promise<PluginListenerHandle>;
  addListener(eventName: 'insetsChange', listener: (insets: SafeAreaInsets) => void): Promise<PluginListenerHandle>;
  addListener(eventName: 'hardwareBack', listener: () => void): Promise<PluginListenerHandle>;
  addListener(eventName: 'tvKey', listener: (ev: { key: string }) => void): Promise<PluginListenerHandle>;
  addListener(eventName: 'openNowPlayingIntent', listener: () => void): Promise<PluginListenerHandle>;
  addListener(eventName: 'openPluginIntent', listener: (ev: { pluginId: string }) => void): Promise<PluginListenerHandle>;
  addListener(eventName: 'deepLink', listener: (ev: { url: string }) => void): Promise<PluginListenerHandle>;
  addListener(
    eventName: 'updateDownloadProgress',
    listener: (ev: UpdateDownloadProgressEvent) => void,
  ): Promise<PluginListenerHandle>;
  addListener(
    eventName: 'audioDownloadProgress',
    listener: (ev: AudioDownloadProgressEvent) => void,
  ): Promise<PluginListenerHandle>;
  addListener(
    eventName: 'audioMatchOrbAction',
    listener: (ev: AudioMatchOrbActionEvent) => void,
  ): Promise<PluginListenerHandle>;
  addListener(
    eventName: 'audioMatchCaptureTick',
    listener: (ev: AudioMatchCaptureTickEvent) => void,
  ): Promise<PluginListenerHandle>;
}

const EchoSystemNative = registerPlugin<EchoSystemPluginInterface>('EchoSystem');

const STORAGE_PREFIX = 'puretone_kv:';

function getWebStorage(): Storage | null {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    return null;
  }
}

let hapticsEnabledState = true;

export const echoSystem = {
  getHapticsEnabled(): boolean {
    return hapticsEnabledState;
  },

  async setHapticsEnabled(enabled: boolean): Promise<void> {
    hapticsEnabledState = Boolean(enabled);
    if (Capacitor.isNativePlatform()) {
      await EchoSystemNative.setHapticsEnabled({ enabled: hapticsEnabledState }).catch(() => {});
    }
  },

  async kvGetJson<T>(key: string, fallback: T): Promise<T> {
    try {
      let raw: string | null = null;
      if (isDesktopRuntime()) {
        const res = await tauriSystemBridge.kvGet(key);
        raw = res?.value ?? null;
      } else if (Capacitor.isNativePlatform()) {
        const res = await EchoSystemNative.kvGet({ key });
        raw = res?.value ?? null;
      } else {
        raw = getWebStorage()?.getItem(STORAGE_PREFIX + key) ?? null;
      }
      if (!raw) return fallback;
      return JSON.parse(raw) as T;
    } catch {
      return fallback;
    }
  },

  async kvSetJson(key: string, value: unknown): Promise<void> {
    const serialized = JSON.stringify(value);
    if (isDesktopRuntime()) {
      await tauriSystemBridge.kvSet(key, serialized);
    } else if (Capacitor.isNativePlatform()) {
      await EchoSystemNative.kvSet({ key, value: serialized });
    } else {
      getWebStorage()?.setItem(STORAGE_PREFIX + key, serialized);
    }
  },

  async kvDelete(key: string): Promise<void> {
    if (isDesktopRuntime()) {
      await tauriSystemBridge.kvDelete(key);
    } else if (Capacitor.isNativePlatform()) {
      await EchoSystemNative.kvDelete({ key });
    } else {
      getWebStorage()?.removeItem(STORAGE_PREFIX + key);
    }
  },

  async kvKeys(prefix = ''): Promise<string[]> {
    const cleanPrefix = String(prefix || '');
    if (isDesktopRuntime()) {
      const res = await tauriSystemBridge.kvKeys(cleanPrefix).catch(() => ({ keys: [] }));
      return Array.isArray(res?.keys) ? res.keys : [];
    }
    if (Capacitor.isNativePlatform()) {
      const res = await EchoSystemNative.kvKeys({ prefix: cleanPrefix }).catch(() => ({ keys: [] }));
      return Array.isArray(res?.keys) ? res.keys : [];
    }
    const store = getWebStorage();
    if (!store) return [];
    const out: string[] = [];
    const fullPrefix = STORAGE_PREFIX + cleanPrefix;
    for (let i = 0; i < store.length; i += 1) {
      const rawKey = store.key(i);
      if (rawKey && rawKey.startsWith(fullPrefix)) {
        out.push(rawKey.slice(STORAGE_PREFIX.length));
      }
    }
    return out;
  },

  async kvDeleteByPrefix(prefix: string): Promise<number> {
    const cleanPrefix = String(prefix || '').trim();
    // Strict safety guard: only allow scoped plugin sandbox prefixes to prevent accidental wipe of accounts/settings
    if (!cleanPrefix || !cleanPrefix.startsWith('ext.data.') || !cleanPrefix.endsWith(':')) {
      throw new Error('僅允許按外掛隔離前綴（ext.data.<id>:）批次清理儲存');
    }
    const keys = await this.kvKeys(cleanPrefix);
    let deleted = 0;
    for (const k of keys) {
      if (k.startsWith(cleanPrefix)) {
        await this.kvDelete(k);
        deleted += 1;
      }
    }
    return deleted;
  },

  async getInsets(): Promise<SafeAreaInsets> {
    if (Capacitor.isNativePlatform()) {
      return EchoSystemNative.getInsets();
    }
    return { top: 0, bottom: 0, left: 0, right: 0, imeBottom: 0 };
  },

  async setStatusBarStyle(darkIcons: boolean): Promise<void> {
    if (isDesktopRuntime()) {
      await tauriSystemBridge.setWindowTheme(!darkIcons).catch(() => {});
      return;
    }
    if (Capacitor.isNativePlatform()) {
      await EchoSystemNative.setStatusBarStyle({ darkIcons }).catch(() => {});
    }
  },

  /** v2.8.1 播放頁隱藏狀態欄；橫屏舞台的系統列隱藏由原生層優先處理。 */
  async setStatusBarHidden(hidden: boolean): Promise<void> {
    if (Capacitor.isNativePlatform()) {
      await EchoSystemNative.setStatusBarHidden({ hidden: Boolean(hidden) }).catch(() => {});
    }
  },

  async notifyFirstFrameReady(): Promise<void> {
    if (Capacitor.isNativePlatform()) {
      await EchoSystemNative.notifyFirstFrameReady().catch(() => {});
    }
  },

  async setScreenOrientation(
    mode: 'portrait' | 'landscape',
    options?: { fluidColors?: string[]; useCurtain?: boolean; autoDismissMs?: number },
  ): Promise<{ rotated: boolean; transitionId: number }> {
    if (Capacitor.isNativePlatform()) {
      const res = await EchoSystemNative.setScreenOrientation({
        mode,
        fluidColors: options?.fluidColors,
        useCurtain: options?.useCurtain ?? true,
        autoDismissMs: options?.autoDismissMs,
      }).catch(() => ({ rotated: false, transitionId: 0 }));
      return {
        rotated: Boolean(res?.rotated),
        transitionId: Number(res?.transitionId || 0),
      };
    }
    return { rotated: false, transitionId: 0 };
  },

  async completeOrientationTransition(transitionId = 0): Promise<void> {
    if (Capacitor.isNativePlatform()) {
      await EchoSystemNative.completeOrientationTransition({ transitionId }).catch(() => {});
    }
  },

  async setKeepScreenOn(enabled: boolean): Promise<{ enabled: boolean }> {
    const flag = Boolean(enabled);
    if (Capacitor.isNativePlatform()) {
      const res = await EchoSystemNative.setKeepScreenOn({ enabled: flag }).catch(() => ({ enabled: false }));
      return { enabled: Boolean(res?.enabled) };
    }
    return { enabled: flag };
  },

  async checkLockScreenOverlayPermission(): Promise<boolean> {
    if (Capacitor.isNativePlatform()) {
      const res = await EchoSystemNative.checkLockScreenOverlayPermission().catch(() => ({ granted: false }));
      return Boolean(res?.granted);
    }
    return true;
  },

  async openLockScreenPermissionSettings(): Promise<boolean> {
    if (!Capacitor.isNativePlatform()) return false;
    const res = await EchoSystemNative.openLockScreenPermissionSettings().catch(() => ({ opened: false }));
    return Boolean(res?.opened);
  },

  async getDesktopLyricsConfig(): Promise<DesktopLyricsConfigResult> {
    if (Capacitor.isNativePlatform()) {
      return EchoSystemNative.getDesktopLyricsConfig().catch(() => ({
        enabled: false,
        locked: false,
        dualLine: true,
        fontSize: 'standard',
        colorPreset: 'dynamic',
        hasPermission: false,
      }));
    }
    return {
      enabled: false,
      locked: false,
      dualLine: true,
      fontSize: 'standard',
      colorPreset: 'dynamic',
      style: 'glass',
      showInForeground: false,
      hasPermission: true,
    };
  },

  async setDesktopLyricsConfig(options: DesktopLyricsConfigPayload): Promise<DesktopLyricsConfigResult> {
    if (Capacitor.isNativePlatform()) {
      return EchoSystemNative.setDesktopLyricsConfig(options).catch(() => ({
        enabled: Boolean(options.enabled),
        locked: Boolean(options.locked),
        dualLine: options.dualLine ?? true,
        fontSize: options.fontSize ?? 'standard',
        colorPreset: options.colorPreset ?? 'dynamic',
        style: options.style ?? 'glass',
        showInForeground: Boolean(options.showInForeground),
        needsOverlayPermission: false,
      }));
    }
    return {
      enabled: Boolean(options.enabled),
      locked: Boolean(options.locked),
      dualLine: options.dualLine ?? true,
      fontSize: options.fontSize ?? 'standard',
      colorPreset: options.colorPreset ?? 'dynamic',
      style: options.style ?? 'glass',
      showInForeground: Boolean(options.showInForeground),
      needsOverlayPermission: false,
    };
  },

  async unlockDesktopLyrics(): Promise<boolean> {
    if (!Capacitor.isNativePlatform()) return true;
    const res = await EchoSystemNative.unlockDesktopLyrics().catch(() => ({ unlocked: false }));
    return Boolean(res?.unlocked);
  },

  async previewDesktopLyrics(durationMs = 5000): Promise<{ shown: boolean; needsOverlayPermission: boolean }> {
    if (!Capacitor.isNativePlatform()) {
      return { shown: false, needsOverlayPermission: false };
    }
    const res = await EchoSystemNative.previewDesktopLyrics({ durationMs }).catch(() => ({
      shown: false,
      needsOverlayPermission: false,
    }));
    return {
      shown: Boolean(res?.shown),
      needsOverlayPermission: Boolean(res?.needsOverlayPermission),
    };
  },

  haptic(style: HapticStyle = 'light'): void {
    if (!hapticsEnabledState) return;
    if (Capacitor.isNativePlatform()) {
      void EchoSystemNative.haptic({ style }).catch(() => {});
    } else if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
      navigator.vibrate(style === 'heavy' ? 18 : style === 'medium' ? 10 : 6);
    }
  },

  /** Android alternate launcher icon; null when unsupported (web/desktop). */
  async getLauncherIcon(): Promise<LauncherIconVariant | null> {
    if (!Capacitor.isNativePlatform()) return null;
    try {
      const res = await EchoSystemNative.getLauncherIcon();
      return res.variant === 'clay' ? 'clay' : 'hand';
    } catch {
      return null;
    }
  },

  async setLauncherIcon(variant: LauncherIconVariant): Promise<LauncherIconVariant | null> {
    if (!Capacitor.isNativePlatform()) return null;
    try {
      const res = await EchoSystemNative.setLauncherIcon({ variant });
      return res.variant === 'clay' ? 'clay' : 'hand';
    } catch {
      return null;
    }
  },

  async moveToBackground(): Promise<void> {
    if (isDesktopRuntime()) {
      await tauriSystemBridge.windowAction('hideToTray').catch(() => {});
      return;
    }
    if (Capacitor.isNativePlatform()) {
      await EchoSystemNative.moveToBackground().catch(() => {});
    }
  },

  async exitApp(): Promise<void> {
    if (isDesktopRuntime()) {
      await tauriSystemBridge.exitApp().catch(() => {});
    } else if (Capacitor.isNativePlatform()) {
      await EchoSystemNative.exitApp().catch(() => {});
    } else if (typeof window !== 'undefined') {
      window.close();
    }
  },

  async getLaunchFlags(): Promise<AppLaunchFlags> {
    if (isDesktopRuntime()) {
      return tauriSystemBridge.getLaunchFlags().catch(() => ({
        openNowPlaying: false,
        pendingDeepLink: '',
        versionName: '2.8.3',
        versionCode: 74,
      }));
    }
    if (Capacitor.isNativePlatform()) {
      return EchoSystemNative.getLaunchFlags();
    }
    if (isDesktopUiMode()) {
      return { openNowPlaying: false, pendingDeepLink: '', versionName: '1.0.0', versionCode: 1 };
    }
    return { openNowPlaying: false, pendingDeepLink: '', versionName: '1.0.0', versionCode: 1 };
  },

  async checkNotificationPermission(): Promise<{ granted: boolean; systemEnabled: boolean; runtimeGranted: boolean }> {
    if (Capacitor.isNativePlatform()) {
      return EchoSystemNative.checkNotificationPermission().catch(() => ({
        granted: false,
        systemEnabled: false,
        runtimeGranted: false,
      }));
    }
    return { granted: true, systemEnabled: true, runtimeGranted: true };
  },

  async requestNotificationPermission(): Promise<boolean> {
    if (Capacitor.isNativePlatform()) {
      const res = await EchoSystemNative.requestNotificationPermission().catch(() => ({ granted: false }));
      return Boolean(res?.granted);
    }
    return true;
  },

  async checkLocalAudioPermission(): Promise<boolean> {
    if (isDesktopRuntime()) return true;
    if (Capacitor.isNativePlatform()) {
      const res = await EchoSystemNative.checkLocalAudioPermission().catch(() => ({ granted: false }));
      return Boolean(res?.granted);
    }
    return false;
  },

  /**
   * 音訊＋影片權限明細（v2.8.2）：專輯資料夾動態封面影片走
   * MediaStore Video 索引，需要 READ_MEDIA_VIDEO。舊安裝只授權
   * 音訊時，掃描永遠找不到影片、封面永遠靜態，而且舊流程只在
   * 音訊未授權時才請求權限，影片權限從來沒被問過。
   */
  async checkLocalMediaPermissions(): Promise<{
    audioGranted: boolean;
    videoGranted: boolean;
  }> {
    if (isDesktopRuntime()) return { audioGranted: true, videoGranted: true };
    if (Capacitor.isNativePlatform()) {
      const res = await EchoSystemNative.checkLocalAudioPermission().catch(
        () => ({ granted: false, videoGranted: false }),
      );
      return {
        audioGranted: Boolean(res?.granted),
        // 舊版原生沒回 videoGranted 時以音訊授權為準，不誤擋掃描。
        videoGranted:
          typeof res?.videoGranted === 'boolean'
            ? res.videoGranted
            : Boolean(res?.granted),
      };
    }
    return { audioGranted: false, videoGranted: false };
  },

  async requestLocalAudioPermission(): Promise<boolean> {
    if (isDesktopRuntime()) return true;
    if (Capacitor.isNativePlatform()) {
      const res = await EchoSystemNative.requestLocalAudioPermission().catch(() => ({ granted: false }));
      return Boolean(res?.granted);
    }
    return false;
  },

  async pickLocalAudioFolder(): Promise<PickedLocalFolderResult> {
    if (isDesktopRuntime()) {
      return tauriSystemBridge.pickLocalAudioFolder().catch((): PickedLocalFolderResult => ({ cancelled: true }));
    }
    if (Capacitor.isNativePlatform()) {
      const res = await EchoSystemNative.pickLocalAudioFolder().catch(
        (): PickedLocalFolderResult => ({ cancelled: true }),
      );
      return {
        cancelled: Boolean(res?.cancelled),
        treeUri: res?.treeUri,
        path: res?.path,
        label: res?.label,
      };
    }
    return { cancelled: true };
  },

  async pickLocalAudioFiles(): Promise<PickedLocalFilesResult> {
    if (isDesktopRuntime()) {
      return tauriSystemBridge
        .pickLocalAudioFiles()
        .catch((): PickedLocalFilesResult => ({ cancelled: true, paths: [] }));
    }
    if (Capacitor.isNativePlatform()) {
      const res = await EchoSystemNative.pickLocalAudioFiles().catch(
        (): PickedLocalFilesResult => ({ cancelled: true, paths: [] }),
      );
      return {
        cancelled: Boolean(res?.cancelled),
        paths: Array.isArray(res?.paths) ? res.paths : [],
      };
    }
    return { cancelled: true, paths: [] };
  },

  async probeUploadAudioFile(pathOrUri: string): Promise<UploadAudioProbeResult> {
    const clean = String(pathOrUri || '').trim();
    if (!clean) throw new Error('檔案路徑為空');
    if (isDesktopRuntime()) {
      return tauriSystemBridge.probeUploadAudioFile(clean);
    }
    if (Capacitor.isNativePlatform()) {
      return EchoSystemNative.probeUploadAudioFile({ uri: clean });
    }
    throw new Error('當前環境不支援原生檔案流探測');
  },

  async readAudioFileSliceBase64(pathOrUri: string, offset: number, length: number): Promise<FileSliceBase64Result> {
    const clean = String(pathOrUri || '').trim();
    if (!clean) throw new Error('檔案路徑為空');
    if (isDesktopRuntime()) {
      return tauriSystemBridge.readFileSliceBase64(clean, offset, length);
    }
    if (Capacitor.isNativePlatform()) {
      return EchoSystemNative.readAudioFileSliceBase64({ uri: clean, offset, length });
    }
    throw new Error('當前環境不支援原生切片讀取');
  },

  async scanUploadFolderPaths(folderPathOrTreeUri: string): Promise<ScanUploadFolderResult> {
    const clean = String(folderPathOrTreeUri || '').trim();
    if (!clean) return { paths: [], skippedTooLarge: 0, skippedUnsupported: 0 };
    if (isDesktopRuntime()) {
      return tauriSystemBridge.scanUploadFolderPaths(clean);
    }
    if (Capacitor.isNativePlatform()) {
      return EchoSystemNative.scanUploadFolderPaths({ treeUri: clean });
    }
    return { paths: [], skippedTooLarge: 0, skippedUnsupported: 0 };
  },

  async probeLocalAudioPaths(paths: string[]): Promise<LocalAudioTrackInfo[]> {
    if (!isDesktopRuntime() || !paths.length) return [];
    const raw = await tauriSystemBridge.probeLocalAudioPaths(paths).catch(() => []);
    return (Array.isArray(raw) ? raw : []).map((t) => ({
      ...t,
      coverUrl: t.coverDataUrl || t.coverUrl || (t.coverFilePath ? tauriConvertFileSrc(t.coverFilePath) : ''),
    }));
  },

  async importDroppedAudio(fileName: string, dataBase64: string): Promise<LocalAudioTrackInfo | null> {
    if (!isDesktopRuntime()) return null;
    try {
      const t = await tauriSystemBridge.importDroppedAudio(fileName, dataBase64);
      return {
        ...t,
        coverUrl: t.coverDataUrl || t.coverUrl || (t.coverFilePath ? tauriConvertFileSrc(t.coverFilePath) : ''),
      };
    } catch {
      return null;
    }
  },

  /**
   * Read lyrics belonging to a local audio file: embedded tag lyrics and/or
   * a sidecar .lrc. Desktop passes a filesystem path, Android a content/file
   * URI. Returns null when unsupported or on any native failure.
   */
  async readLocalLyrics(pathOrUri: string): Promise<LocalLyricsResult | null> {
    const target = String(pathOrUri || '').trim();
    if (!target) return null;
    try {
      const res = isDesktopRuntime()
        ? await tauriSystemBridge.readLocalLyrics(target)
        : Capacitor.isNativePlatform()
          ? await EchoSystemNative.readLocalLyrics({ uri: target })
          : null;
      if (!res) return null;
      return {
        embeddedLyrics: typeof res.embeddedLyrics === 'string' && res.embeddedLyrics.trim() ? res.embeddedLyrics : null,
        sidecarLyrics: typeof res.sidecarLyrics === 'string' && res.sidecarLyrics.trim() ? res.sidecarLyrics : null,
        sidecarTtml: typeof res.sidecarTtml === 'string' && res.sidecarTtml.trim() ? res.sidecarTtml : null,
      };
    } catch {
      return null;
    }
  },

  /** 即時提取本地歌曲內嵌封面，回傳可顯示 URL；無內嵌圖回空字串。 */
  async extractLocalCoverUrl(uri: string, sizeBytes = 0, format = ''): Promise<string> {
    const target = String(uri || '').trim();
    if (!target || !Capacitor.isNativePlatform()) return '';
    try {
      const res = await EchoSystemNative.extractLocalCover({ uri: target, sizeBytes, format });
      const path = res?.coverFilePath || res?.coverThumbFilePath || '';
      return path ? Capacitor.convertFileSrc(path) : '';
    } catch {
      return '';
    }
  },

  async readLocalCoverDataUrl(filePath: string): Promise<string | null> {
    if (!isDesktopRuntime() || !filePath?.trim()) return null;
    return tauriSystemBridge.readCoverDataUrl(filePath.trim()).catch(() => null);
  },

  async revealFileInFolder(filePath: string): Promise<boolean> {
    if (!isDesktopRuntime() || !filePath?.trim()) return false;
    const res = await tauriSystemBridge.revealInFolder(filePath.trim()).catch(() => ({ opened: false }));
    return Boolean(res?.opened);
  },

  async scanLocalAudio(options?: LocalAudioScanOptions): Promise<LocalAudioScanResult> {
    if (isDesktopRuntime()) {
      const res = await tauriSystemBridge.scanLocalAudio(options || {}).catch(() => ({
        granted: true,
        tracks: [],
        total: 0,
        folders: [],
      }));
      const rawTracks = Array.isArray(res?.tracks) ? res.tracks : [];
      const tracks = rawTracks.map((t: LocalAudioTrackInfo) => ({
        ...t,
        coverUrl: t.coverDataUrl || t.coverUrl || (t.coverFilePath ? tauriConvertFileSrc(t.coverFilePath) : ''),
      }));
      return {
        granted: Boolean(res?.granted),
        tracks,
        total: Number(res?.total || tracks.length || 0),
        folders: Array.isArray(res?.folders) ? res.folders : [],
      };
    }
    if (Capacitor.isNativePlatform()) {
      const res = await EchoSystemNative.scanLocalAudio(options || {}).catch(() => ({
        granted: false,
        tracks: [],
        total: 0,
        folders: [],
      }));
      const rawTracks = Array.isArray(res?.tracks) ? res.tracks : [];
      const tracks = rawTracks.map((t: LocalAudioTrackInfo) => ({
        ...t,
        // Large tier = original-resolution cache file (player/album);
        // thumb tier (480px) serves list rows so they neither decode
        // the full file nor upscale a small image on large cards.
        coverUrl: t.coverUrl || (t.coverFilePath ? Capacitor.convertFileSrc(t.coverFilePath) : ''),
        coverThumbUrl:
          t.coverThumbUrl ||
          (t.coverThumbFilePath ? Capacitor.convertFileSrc(t.coverThumbFilePath) : undefined),
      }));
      return {
        granted: Boolean(res?.granted),
        tracks,
        total: Number(res?.total || tracks.length || 0),
        folders: Array.isArray(res?.folders) ? res.folders : [],
      };
    }
    return { granted: false, tracks: [], total: 0, folders: [] };
  },

  async downloadAudioFile(options: DownloadAudioFileOptions): Promise<DownloadAudioFileResult> {
    if (isDesktopRuntime()) {
      return tauriSystemBridge.downloadAudioFile(options);
    }
    if (Capacitor.isNativePlatform()) {
      return EchoSystemNative.downloadAudioFile(options);
    }
    throw new Error('當前非客戶端環境，僅支援在客戶端中下載音訊到本機');
  },

  async cancelAudioDownload(taskId: string): Promise<{ cancelled: boolean }> {
    if (isDesktopRuntime()) {
      return tauriSystemBridge.cancelAudioDownload(taskId).catch(() => ({ cancelled: false }));
    }
    if (Capacitor.isNativePlatform()) {
      return EchoSystemNative.cancelAudioDownload({ taskId }).catch(() => ({ cancelled: false }));
    }
    return { cancelled: true };
  },

  async isIgnoringBatteryOptimizations(): Promise<boolean> {
    if (!Capacitor.isNativePlatform()) return true;
    const res = await EchoSystemNative.isIgnoringBatteryOptimizations().catch(() => ({ ignored: false }));
    return Boolean(res?.ignored);
  },

  async openBatteryOptimizationSettings(): Promise<boolean> {
    if (!Capacitor.isNativePlatform()) return false;
    const res = await EchoSystemNative.openBatteryOptimizationSettings().catch(() => ({ opened: false }));
    return Boolean(res?.opened);
  },

  async openAppNotificationSettings(): Promise<boolean> {
    if (!Capacitor.isNativePlatform()) return false;
    const res = await EchoSystemNative.openAppNotificationSettings().catch(() => ({ opened: false }));
    return Boolean(res?.opened);
  },

  async getSnapshotCacheStats(): Promise<SnapshotCacheStats> {
    if (isDesktopRuntime()) {
      return tauriSystemBridge.getSnapshotCacheStats().catch(() => ({ usedBytes: 0, playlistCount: 0 }));
    }
    if (Capacitor.isNativePlatform()) {
      return EchoSystemNative.getSnapshotCacheStats().catch(() => ({ usedBytes: 0, playlistCount: 0 }));
    }
    const store = getWebStorage();
    if (!store) return { usedBytes: 0, playlistCount: 0 };
    let usedBytes = 0;
    let playlistCount = 0;
    const prefixes = [
      `${STORAGE_PREFIX}playlist.snap.v1:`,
      `${STORAGE_PREFIX}playlists.list.v1:`,
      `${STORAGE_PREFIX}daily.recommend.v1:`,
      `${STORAGE_PREFIX}playlist.covers.`,
    ];
    for (let i = 0; i < store.length; i += 1) {
      const k = store.key(i);
      if (!k || !prefixes.some((p) => k.startsWith(p))) continue;
      const v = store.getItem(k) || '';
      usedBytes += v.length * 2;
      if (k.startsWith(`${STORAGE_PREFIX}playlist.snap.v1:`)) playlistCount += 1;
    }
    return { usedBytes, playlistCount };
  },

  async clearSnapshotCache(): Promise<boolean> {
    if (isDesktopRuntime()) {
      const res = await tauriSystemBridge.clearSnapshotCache().catch(() => ({ cleared: false }));
      return Boolean(res?.cleared);
    }
    if (Capacitor.isNativePlatform()) {
      const res = await EchoSystemNative.clearSnapshotCache().catch(() => ({ cleared: false }));
      return Boolean(res?.cleared);
    }
    const store = getWebStorage();
    if (!store) return true;
    const prefixes = [
      `${STORAGE_PREFIX}playlist.snap.v1:`,
      `${STORAGE_PREFIX}playlists.list.v1:`,
      `${STORAGE_PREFIX}daily.recommend.v1:`,
      `${STORAGE_PREFIX}playlist.covers.`,
    ];
    const toRemove: string[] = [];
    for (let i = 0; i < store.length; i += 1) {
      const k = store.key(i);
      if (k && prefixes.some((p) => k.startsWith(p))) toRemove.push(k);
    }
    for (const k of toRemove) store.removeItem(k);
    return true;
  },

  async openAppDetailsSettings(): Promise<boolean> {
    if (!Capacitor.isNativePlatform()) return false;
    const res = await EchoSystemNative.openAppDetailsSettings().catch(() => ({ opened: false }));
    return Boolean(res?.opened);
  },

  async openExternalUrl(url: string): Promise<boolean> {
    if (isDesktopRuntime()) {
      const res = await tauriSystemBridge.openExternalUrl(url).catch(() => ({ opened: false }));
      return Boolean(res?.opened);
    }
    if (Capacitor.isNativePlatform()) {
      const res = await EchoSystemNative.openExternalUrl({ url }).catch(() => ({ opened: false }));
      return Boolean(res?.opened);
    }
    if (typeof window !== 'undefined') {
      window.open(url, '_blank', 'noopener');
      return true;
    }
    return false;
  },

  async downloadAndInstallApk(
    urlOrOptions:
      | string
      | {
          url?: string;
          candidates?: UpdateDownloadCandidate[];
          fileName?: string;
          expectedSha256?: string;
          expectedSizeBytes?: number;
        },
    fileName?: string,
  ): Promise<{ started: boolean; needsInstallPermission?: boolean; message?: string }> {
    const opts =
      typeof urlOrOptions === 'string'
        ? { url: urlOrOptions, fileName }
        : urlOrOptions;
    const primaryUrl = opts.candidates?.[0]?.url || opts.url || '';
    if (!Capacitor.isNativePlatform()) {
      if (typeof window !== 'undefined' && primaryUrl) window.open(primaryUrl, '_blank', 'noopener');
      return { started: false, message: '已在瀏覽器開啟下載連結' };
    }
    return EchoSystemNative.downloadAndInstallApk(opts);
  },

  async cancelUpdateDownload(): Promise<{ cancelled: boolean }> {
    if (Capacitor.isNativePlatform()) {
      return EchoSystemNative.cancelUpdateDownload().catch(() => ({ cancelled: false }));
    }
    return { cancelled: false };
  },

  async onUpdateDownloadProgress(cb: (ev: UpdateDownloadProgressEvent) => void): Promise<() => void> {
    if (Capacitor.isNativePlatform()) {
      const h = await EchoSystemNative.addListener('updateDownloadProgress', cb);
      return () => void h.remove();
    }
    return () => {};
  },

  async copyToClipboard(text: string): Promise<void> {
    if (Capacitor.isNativePlatform()) {
      await EchoSystemNative.copyToClipboard({ text });
    } else if (typeof navigator !== 'undefined' && navigator.clipboard) {
      await navigator.clipboard.writeText(text).catch(() => {});
    }
  },

  async isWeChatInstalled(): Promise<boolean> {
    if (!Capacitor.isNativePlatform()) return false;
    const res = await EchoSystemNative.isWeChatInstalled().catch(() => ({ installed: false }));
    return Boolean(res?.installed);
  },

  async launchKugouWithQr(
    base64Image: string,
  ): Promise<{ launched: boolean; savedToGallery: boolean; appName?: string; message?: string }> {
    if (!Capacitor.isNativePlatform()) {
      return { launched: false, savedToGallery: false, message: '請使用手機端酷狗掃描二維碼登入' };
    }
    return EchoSystemNative.launchKugouWithQr({ base64Image });
  },

  async launchWeChatScanWithQr(
    base64Image: string,
  ): Promise<{ launched: boolean; savedToGallery: boolean; message?: string }> {
    if (!Capacitor.isNativePlatform()) {
      return { launched: false, savedToGallery: false, message: '僅支援在 Android 真機拉起微信' };
    }
    return EchoSystemNative.launchWeChatScanWithQr({ base64Image });
  },

  async saveImageToGallery(base64Image: string, fileName?: string): Promise<boolean> {
    if (isDesktopRuntime()) {
      const res = await tauriSystemBridge.saveImageToPictures(base64Image, fileName).catch(() => ({ saved: false }));
      return Boolean(res?.saved);
    }
    if (Capacitor.isNativePlatform()) {
      const res = await EchoSystemNative.saveImageToGallery({ base64Image, fileName }).catch(() => ({ saved: false }));
      return Boolean(res?.saved);
    }
    if (typeof document !== 'undefined') {
      const a = document.createElement('a');
      a.href = base64Image;
      a.download = fileName || `Mein_Poster_${Date.now()}.png`;
      a.click();
      return true;
    }
    return false;
  },

  async shareImage(base64Image: string, title = '分享歌詞海報'): Promise<{ launched: boolean; message?: string }> {
    if (Capacitor.isNativePlatform()) {
      return EchoSystemNative.shareImage({ base64Image, title }).catch(() => ({ launched: false, message: '分享失敗' }));
    }
    const ok = await this.saveImageToGallery(base64Image);
    return { launched: ok, message: ok ? '已儲存高畫質海報圖片' : '瀏覽器暫不支援系統分享' };
  },

  async shareQrToWeChat(base64Image: string): Promise<{ launched: boolean; message?: string }> {
    if (!Capacitor.isNativePlatform()) {
      return { launched: false, message: '僅支援在 Android 真機分享至微信' };
    }
    return EchoSystemNative.shareQrToWeChat({ base64Image });
  },

  async startAudioMatchCapture(
    options: number | { maxDurationMs?: number; background?: boolean; floatingCapsule?: boolean } = 12000,
  ): Promise<{
    granted: boolean;
    started?: boolean;
    sampleRate?: number;
    backgroundActive?: boolean;
    error?: string;
  }> {
    if (!Capacitor.isNativePlatform()) {
      return { granted: false, started: false, error: '僅支援在 Android 真機進行聽歌識曲錄音' };
    }
    const payload =
      typeof options === 'number'
        ? { maxDurationMs: options, background: false, floatingCapsule: false }
        : {
            maxDurationMs: options.maxDurationMs ?? 12000,
            background: Boolean(options.background),
            floatingCapsule: Boolean(options.floatingCapsule),
          };
    return EchoSystemNative.startAudioMatchCapture(payload)
      .then((res: any) => ({
        granted: Boolean(res?.granted ?? res?.permissionGranted),
        started: Boolean(res?.started),
        sampleRate: Number(res?.sampleRate || 8000),
        backgroundActive: Boolean(res?.backgroundActive),
        error: res?.error,
      }))
      .catch((err: any) => ({
        granted: false,
        started: false,
        error: err?.message || '無法啟動麥克風錄音',
      }));
  },

  async getAudioMatchSnapshot(includePcm = true): Promise<AudioMatchCaptureSnapshot> {
    if (!Capacitor.isNativePlatform()) {
      return { bytesCount: 0, durationMs: 0, level: 0, pcmBase64: '', active: false };
    }
    return EchoSystemNative.getAudioMatchSnapshot({ includePcm })
      .then((res: any) => ({
        bytesCount: Number(res?.bytesCount || 0),
        durationMs: Number(res?.durationMs || 0),
        level: Number(res?.level || 0),
        pcmBase64: String(res?.pcmBase64 || ''),
        active: Boolean(res?.active ?? res?.isRecording),
      }))
      .catch(() => ({
        bytesCount: 0,
        durationMs: 0,
        level: 0,
        pcmBase64: '',
        active: false,
      }));
  },

  async stopAudioMatchCapture(): Promise<{ stopped: boolean }> {
    if (!Capacitor.isNativePlatform()) {
      return { stopped: true };
    }
    return EchoSystemNative.stopAudioMatchCapture().catch(() => ({ stopped: true }));
  },

  async notifyAudioMatchResult(title: string, artist = ''): Promise<boolean> {
    if (!Capacitor.isNativePlatform() || !title.trim()) return false;
    const res = await EchoSystemNative.notifyAudioMatchResult({
      title: title.trim(),
      artist: artist.trim(),
    }).catch(() => ({ ok: false }));
    return Boolean(res?.ok);
  },

  async setAudioMatchOrbVisible(visible: boolean): Promise<{ ok: boolean; visible: boolean; hasPermission: boolean }> {
    if (!Capacitor.isNativePlatform()) {
      return { ok: false, visible: false, hasPermission: false };
    }
    return EchoSystemNative.setAudioMatchOrbVisible({ visible: Boolean(visible) }).catch(() => ({
      ok: false,
      visible: false,
      hasPermission: false,
    }));
  },

  async updateAudioMatchOrbState(payload: AudioMatchOrbStatePayload): Promise<boolean> {
    if (!Capacitor.isNativePlatform()) return false;
    const res = await EchoSystemNative.updateAudioMatchOrbState(payload).catch(() => ({ ok: false }));
    return Boolean(res?.ok);
  },

  async onAudioMatchOrbAction(cb: (ev: AudioMatchOrbActionEvent) => void): Promise<() => void> {
    if (Capacitor.isNativePlatform()) {
      const h = await EchoSystemNative.addListener('audioMatchOrbAction', cb);
      return () => void h.remove();
    }
    return () => {};
  },

  async onAudioMatchCaptureTick(cb: (ev: AudioMatchCaptureTickEvent) => void): Promise<() => void> {
    if (Capacitor.isNativePlatform()) {
      const h = await EchoSystemNative.addListener('audioMatchCaptureTick', cb);
      return () => void h.remove();
    }
    return () => {};
  },

  async onInsetsChange(cb: (insets: SafeAreaInsets) => void): Promise<() => void> {
    if (Capacitor.isNativePlatform()) {
      const h = await EchoSystemNative.addListener('insetsChange', cb);
      return () => void h.remove();
    }
    return () => {};
  },

  async onHardwareBack(cb: () => void): Promise<() => void> {
    if (Capacitor.isNativePlatform()) {
      const h = await EchoSystemNative.addListener('hardwareBack', cb);
      return () => void h.remove();
    }
    return () => {};
  },

  async onOpenNowPlayingIntent(cb: () => void): Promise<() => void> {
    if (Capacitor.isNativePlatform()) {
      const h = await EchoSystemNative.addListener('openNowPlayingIntent', cb);
      return () => void h.remove();
    }
    return () => {};
  },

  async onOpenPluginIntent(cb: (pluginId: string) => void): Promise<() => void> {
    if (Capacitor.isNativePlatform()) {
      const h = await EchoSystemNative.addListener('openPluginIntent', (ev) => {
        const pid = String(ev?.pluginId || '').trim();
        if (pid) cb(pid);
      });
      return () => void h.remove();
    }
    return () => {};
  },

  async onDeepLink(cb: (url: string) => void): Promise<() => void> {
    if (isDesktopRuntime()) {
      return tauriSystemBridge.onDeepLink((ev) => {
        if (ev?.url) cb(ev.url);
      });
    }
    if (Capacitor.isNativePlatform()) {
      const h = await EchoSystemNative.addListener('deepLink', (ev) => {
        if (ev?.url) cb(ev.url);
      });
      return () => void h.remove();
    }
    return () => {};
  },

  async onAudioDownloadProgress(cb: (ev: AudioDownloadProgressEvent) => void): Promise<() => void> {
    if (isDesktopRuntime()) {
      return tauriSystemBridge.onAudioDownloadProgress((ev) => {
        if (ev?.taskId) cb(ev);
      });
    }
    if (Capacitor.isNativePlatform()) {
      const h = await EchoSystemNative.addListener('audioDownloadProgress', (ev) => {
        if (ev?.taskId) cb(ev as AudioDownloadProgressEvent);
      });
      return () => void h.remove();
    }
    return () => {};
  },

  async getDeviceRomInfo(): Promise<DeviceRomInfo> {
    if (Capacitor.isNativePlatform()) {
      return EchoSystemNative.getDeviceRomInfo().catch(() => ({
        rom: 'aosp' as DeviceRomId,
        romDisplayName: 'Android 原生 / 其他系統',
        manufacturer: '',
        brand: '',
        model: '',
        sdkInt: 34,
        batteryOptimizationIgnored: false,
      }));
    }
    return {
      rom: 'aosp',
      romDisplayName: 'Web Preview',
      manufacturer: 'Web',
      brand: 'Web',
      model: 'Browser',
      sdkInt: 35,
      batteryOptimizationIgnored: true,
    };
  },

  async openOemBackgroundSettings(): Promise<{ opened: boolean; target?: string }> {
    if (Capacitor.isNativePlatform()) {
      return EchoSystemNative.openOemBackgroundSettings().catch(() => ({ opened: false }));
    }
    return { opened: false };
  },

  async startLanDiscovery(): Promise<{ started: boolean }> {
    if (Capacitor.isNativePlatform()) {
      return EchoSystemNative.startLanDiscovery().catch(() => ({ started: false }));
    }
    return { started: false };
  },

  async stopLanDiscovery(): Promise<{ stopped: boolean }> {
    if (Capacitor.isNativePlatform()) {
      return EchoSystemNative.stopLanDiscovery().catch(() => ({ stopped: false }));
    }
    return { stopped: true };
  },

  async getDiscoveredLanPeers(): Promise<
    Array<{
      deviceId: string;
      deviceName: string;
      platform: string;
      hostIp: string;
      port: number;
      accountFp: string;
      paired: boolean;
      lastSeenMs: number;
    }>
  > {
    if (Capacitor.isNativePlatform()) {
      const res = await EchoSystemNative.getDiscoveredLanPeers().catch(() => ({ peers: [] }));
      return Array.isArray(res?.peers) ? res.peers : [];
    }
    return [];
  },

  async lanHttpRequest(options: {
    url: string;
    method?: string;
    headers?: Record<string, string>;
    body?: string;
    timeoutMs?: number;
  }): Promise<{ status: number; body: string; headers: Record<string, string> }> {
    if (Capacitor.isNativePlatform()) {
      const res = await EchoSystemNative.lanHttpRequest(options);
      return {
        status: Number(res?.status || 0),
        body: String(res?.body || ''),
        headers: (res?.headers as Record<string, string>) || {},
      };
    }
    return { status: 0, body: '', headers: {} };
  },

  async startLanHost(): Promise<Record<string, any> | null> {
    if (Capacitor.isNativePlatform()) {
      return EchoSystemNative.startLanHost().catch(() => null);
    }
    return null;
  },

  async stopLanHost(): Promise<Record<string, any> | null> {
    if (Capacitor.isNativePlatform()) {
      return EchoSystemNative.stopLanHost().catch(() => null);
    }
    return null;
  },

  async getLanHostInfo(): Promise<Record<string, any> | null> {
    if (Capacitor.isNativePlatform()) {
      return EchoSystemNative.getLanHostInfo().catch(() => null);
    }
    return null;
  },

  async setLanHostAccountSecret(secret: string): Promise<Record<string, any> | null> {
    if (Capacitor.isNativePlatform()) {
      return EchoSystemNative.setLanHostAccountSecret({ secret }).catch(() => null);
    }
    return null;
  },

  async setLanHostDeviceName(name: string): Promise<Record<string, any> | null> {
    if (Capacitor.isNativePlatform()) {
      return EchoSystemNative.setLanHostDeviceName({ name }).catch(() => null);
    }
    return null;
  },

  async rotateLanHostPin(): Promise<Record<string, any> | null> {
    if (Capacitor.isNativePlatform()) {
      return EchoSystemNative.rotateLanHostPin().catch(() => null);
    }
    return null;
  },

  async disconnectLanHostClient(deviceId: string): Promise<Record<string, any> | null> {
    if (Capacitor.isNativePlatform()) {
      return EchoSystemNative.disconnectLanHostClient({ deviceId }).catch(() => null);
    }
    return null;
  },

  async updateLanHostSnapshot(snapshot: Record<string, any>): Promise<void> {
    if (Capacitor.isNativePlatform()) {
      await EchoSystemNative.updateLanHostSnapshot({ snapshot }).catch(() => {});
    }
  },

  async syncLanHostLocalLibrary(tracks: Array<Record<string, any>>): Promise<Record<string, any> | null> {
    if (Capacitor.isNativePlatform()) {
      return EchoSystemNative.syncLanHostLocalLibrary({ tracks }).catch(() => null);
    }
    return null;
  },

  async onConnectHostEvent(
    cb: (ev: { type: string; data: Record<string, any> }) => void,
  ): Promise<() => void> {
    if (Capacitor.isNativePlatform()) {
      const handle = await EchoSystemNative.addListener('connectHostEvent', cb);
      return () => {
        void handle.remove();
      };
    }
    return () => {};
  },

  async onTvKey(cb: (key: string) => void): Promise<() => void> {
    if (Capacitor.isNativePlatform()) {
      const handle = await EchoSystemNative.addListener('tvKey', (ev) => {
        if (ev?.key) cb(String(ev.key));
      });
      return () => {
        void handle.remove();
      };
    }
    return () => {};
  },

  async scanQrCode(): Promise<{ scanned: boolean; text: string; content: string; cancelled: boolean; error?: string }> {
    if (Capacitor.isNativePlatform()) {
      return EchoSystemNative.scanQrCode()
        .then((res) => ({
          scanned: Boolean(res?.scanned),
          text: String(res?.text || ''),
          content: String(res?.text || ''),
          cancelled: Boolean(res?.cancelled),
          error: res?.error,
        }))
        .catch(() => ({
          scanned: false,
          text: '',
          content: '',
          cancelled: true,
          error: '掃碼初始化失敗，請確認已開啟相機權限',
        }));
    }
    return { scanned: false, text: '', content: '', cancelled: true, error: '當前環境不支援相機掃碼' };
  },

  async saveBackupJsonFile(
    defaultName: string,
    content: string,
  ): Promise<{ saved: boolean; cancelled?: boolean; path?: string }> {
    const safeName = (defaultName || 'melune-backup.json').trim().endsWith('.json')
      ? (defaultName || 'melune-backup.json').trim()
      : `${(defaultName || 'melune-backup').trim()}.json`;
    if (isDesktopRuntime()) {
      const res = await tauriSystemBridge.saveTextFile(safeName, content);
      return {
        saved: Boolean(res?.saved),
        cancelled: !res?.saved,
        path: res?.path,
      };
    }
    if (typeof document !== 'undefined' && typeof URL !== 'undefined') {
      const blob = new Blob([content], { type: 'application/json;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = safeName;
      a.click();
      URL.revokeObjectURL(url);
      return { saved: true };
    }
    return { saved: false };
  },

  // ---- v2.6 DLNA casting / external tag editor (Android native only) ----

  async discoverDlnaRenderers(timeoutMs = 3500): Promise<DlnaDiscoverResult> {
    if (!Capacitor.isNativePlatform()) {
      return { ok: false, renderers: [], error: 'DLNA 投放僅支援 Android 原生環境' };
    }
    const cleanTimeout = Math.max(1000, Math.min(10000, Math.round(Number(timeoutMs) || 3500)));
    const res = await EchoSystemNative.discoverDlnaRenderers({ timeoutMs: cleanTimeout }).catch(
      (err: any) => ({ ok: false, renderers: [], error: err?.message || '搜尋投放裝置失敗' }),
    );
    return {
      ok: Boolean(res?.ok),
      renderers: Array.isArray(res?.renderers) ? res.renderers : [],
      error: res?.error,
    };
  },

  async castDlna(options: DlnaCastOptions): Promise<DlnaCastResult> {
    if (!Capacitor.isNativePlatform()) {
      return { ok: false, error: 'DLNA 投放僅支援 Android 原生環境' };
    }
    const path = String(options?.path || '').trim();
    if (!path || /^https?:\/\//i.test(path)) {
      return { ok: false, error: 'DLNA 投放僅支援本地檔案' };
    }
    return EchoSystemNative.castDlna({ ...options, path }).catch((err: any) => ({
      ok: false,
      error: err?.message || '投放失敗',
    }));
  },

  async controlDlna(action: DlnaControlAction, positionMs?: number): Promise<DlnaControlResult> {
    if (!Capacitor.isNativePlatform()) {
      return { ok: false, casting: false, error: 'DLNA 投放僅支援 Android 原生環境' };
    }
    return EchoSystemNative.controlDlna({
      action,
      positionMs:
        typeof positionMs === 'number' && Number.isFinite(positionMs)
          ? Math.max(0, Math.round(positionMs))
          : undefined,
    }).catch((err: any) => ({ ok: false, error: err?.message || '投放控制失敗' }));
  },

  async openExternalTagEditor(uri: string, mimeType?: string): Promise<ExternalTagEditorResult> {
    if (!Capacitor.isNativePlatform()) {
      return { ok: false, error: '外部標籤編輯器僅支援 Android 原生環境' };
    }
    const cleanUri = String(uri || '').trim();
    if (!cleanUri || /^https?:\/\//i.test(cleanUri)) {
      return { ok: false, error: '僅本地檔案可交給外部標籤編輯器' };
    }
    return EchoSystemNative.openExternalTagEditor({ uri: cleanUri, mimeType }).catch((err: any) => ({
      ok: false,
      error: err?.message || '無法開啟外部標籤編輯器',
    }));
  },
};

// ---------------------------------------------------------------------------
// Native motion cover (Android, v2.4)
//
// Apple animated covers are usually HEVC, which the Android WebView cannot
// decode. On Android the cover video is therefore played by a native
// Media3 ExoPlayer overlay (MotionCoverPlugin.kt) positioned exactly over
// the WebView cover rect; MotionCover.vue forwards the rect while it moves.
// Non-Android keeps the WebView <video> path. Local sources only — a motion
// cover must never trigger network traffic.
// ---------------------------------------------------------------------------

export interface MotionCoverBadgeRect {
  /** CSS px relative to the cover rect's top-left. */
  x: number;
  y: number;
  width: number;
  height: number;
  radius: number;
}

export interface MotionCoverShowOptions {
  /** Component instance id; hide/release from a stale owner are ignored. */
  owner: string;
  /** content:// URI, file:// URI, or bare absolute path. Never http(s). */
  src: string;
  /** Cover rect in CSS px relative to the WebView viewport. */
  x: number;
  y: number;
  width: number;
  height: number;
  cornerRadius: number;
  alpha: number;
  /** Play (true) or hold the current frame (false). */
  active: boolean;
  /** Show the overlay at all (false while obscured by heart/modal). */
  visible: boolean;
  dpr: number;
  /** Badge row rect to clip out of the overlay so it shows through. */
  badge?: MotionCoverBadgeRect | null;
  /**
   * Fullscreen backdrop mode (v2.5): the native video sits BEHIND the
   * WebView (which goes transparent) so it fills the whole screen like
   * Apple Music, with meta/controls/gradient scrim composited over it
   * in the WebView. No badge notch is needed in this mode.
   */
  backdrop?: boolean;
  /**
   * Aspect-fill (crop, subject centered) instead of aspect-fit.
   * Album-page top header is full-bleed; square frames stay fit.
   */
  fill?: boolean;
  /**
   * Cover palette colours (hex) for the native backdrop gradient
   * extension around the aspect-fit video (v2.6.3).
   */
  backdropColors?: string[];
  /** Owner-arbitration priority (now-playing 100 / album 60 / preview 40). */
  priority?: number;
}

export interface MotionCoverFirstFrameEvent {
  owner: string;
  src: string;
  /** Prepare-to-first-frame latency measured natively (loading metric). */
  firstFrameMs: number;
}

export interface MotionCoverErrorEvent {
  owner: string;
  src: string;
  message: string;
}

export interface MotionCoverState {
  supported: boolean;
  hasVideo: boolean;
  fileName?: string;
  sizeBytes?: number;
  owner?: string;
  desiredVisible?: boolean;
  desiredActive?: boolean;
  overlayVisible?: boolean;
  firstFrameRendered?: boolean;
  isPlaying?: boolean;
  playbackState?: number;
  playWhenReady?: boolean;
  backdrop?: boolean;
  rectWidth?: number;
  rectHeight?: number;
  videoAspect?: number;
  videoMime?: string;
  videoCodecs?: string;
  videoWidth?: number;
  videoHeight?: number;
  failed?: boolean;
  error?: string;
  /** Media3 error code name, when the last failure carried one. */
  errorCode?: string;
  /** Arbitration priority of the current owner (diagnostics). */
  priority?: number;
  /** Source scheme only (content/file) — never the full URI in diagnostics. */
  srcScheme?: string;
  /** Overlay rect origin in CSS px (diagnostics). */
  rectX?: number;
  rectY?: number;
  /** Whether a video track is actually selected in the player. */
  videoTrackSelected?: boolean;
  /** Player position / duration in ms (loop progress, diagnostics). */
  positionMs?: number;
  durationMs?: number;
  /** ExoPlayer 狀態名（IDLE／BUFFERING／READY／ENDED，診斷）。 */
  playbackStateName?: string;
  surfaceAvailable?: boolean;
  loadElapsedMs?: number;
  loadRetries?: number;
  /** 各表面 claim 登記摘要（owner·優先權·狀態，診斷）。 */
  claims?: string;
  takeoverLog?: string;
}

interface MotionCoverPluginInterface {
  show(options: MotionCoverShowOptions): Promise<void>;
  getState(): Promise<MotionCoverState>;
  hide(options: { owner: string }): Promise<void>;
  release(options: { owner: string }): Promise<void>;
  preload(options: { src: string }): Promise<void>;
  /** 下載抓取的動態封面 mp4 到 App 檔案目錄（v2.8.1 第 19 條）。 */
  downloadArtwork(options: {
    url: string;
    fileName: string;
  }): Promise<{ path: string; bytes: number }>;
  clearArtworkCache(): Promise<{ cleared: boolean; files: number }>;
  getArtworkCacheStats(): Promise<{ files: number; bytes: number }>;
  addListener(
    eventName: 'motionCoverError',
    listener: (ev: MotionCoverErrorEvent) => void,
  ): Promise<PluginListenerHandle>;
  addListener(
    eventName: 'motionCoverFirstFrame',
    listener: (ev: MotionCoverFirstFrameEvent) => void,
  ): Promise<PluginListenerHandle>;
}

const MotionCoverNative = registerPlugin<MotionCoverPluginInterface>('MotionCover');

/** True only where the native overlay exists (Android app). */
export function isNativeMotionCoverSupported(): boolean {
  return !isDesktopRuntime() && Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'android';
}

/**
 * Sources the native player may open: content:// (MediaStore / SAF grant,
 * streamed in place), file://, or a bare absolute path (legacy v2.3 cache
 * copies persisted in the library). Anything remote is rejected.
 */
export function isLocalMotionCoverNativeSrc(raw?: string | null): boolean {
  const clean = String(raw || '').trim();
  if (!clean) return false;
  if (/^content:\/\//i.test(clean)) return true;
  if (/^file:\/\//i.test(clean)) return true;
  if (/^\//.test(clean)) return true;
  return false;
}

/**
 * Whether a new overlay payload differs enough from the last sent one to
 * be worth a bridge call. Sub-pixel rect jitter during idle frames is
 * dropped; src/active/visible/badge changes always go through.
 */
export function motionCoverPayloadChanged(
  prev: MotionCoverShowOptions | null,
  next: MotionCoverShowOptions,
): boolean {
  if (!prev) return true;
  if (
    prev.owner !== next.owner ||
    prev.src !== next.src ||
    prev.active !== next.active ||
    prev.visible !== next.visible ||
    prev.dpr !== next.dpr ||
    Boolean(prev.backdrop) !== Boolean(next.backdrop) ||
    Boolean(prev.fill) !== Boolean(next.fill) ||
    (prev.priority ?? 0) !== (next.priority ?? 0) ||
    (prev.backdropColors ?? []).join(',') !== (next.backdropColors ?? []).join(',')
  ) {
    return true;
  }
  const rectMoved =
    Math.abs(prev.x - next.x) > 0.5 ||
    Math.abs(prev.y - next.y) > 0.5 ||
    Math.abs(prev.width - next.width) > 0.5 ||
    Math.abs(prev.height - next.height) > 0.5 ||
    Math.abs(prev.cornerRadius - next.cornerRadius) > 0.5 ||
    Math.abs(prev.alpha - next.alpha) > 0.01;
  if (rectMoved) return true;
  const a = prev.badge ?? null;
  const b = next.badge ?? null;
  if (!a || !b) return a !== b;
  return (
    Math.abs(a.x - b.x) > 0.5 ||
    Math.abs(a.y - b.y) > 0.5 ||
    Math.abs(a.width - b.width) > 0.5 ||
    Math.abs(a.height - b.height) > 0.5 ||
    Math.abs(a.radius - b.radius) > 0.5
  );
}

export const motionCoverNative = {
  isSupported: isNativeMotionCoverSupported,

  /** Diagnostic snapshot (v2.6.2 signal-path panel); null off-Android. */
  async getState(): Promise<MotionCoverState | null> {
    if (!isNativeMotionCoverSupported()) return null;
    try {
      return await MotionCoverNative.getState();
    } catch {
      return null;
    }
  },

  show(options: MotionCoverShowOptions): void {
    if (!isNativeMotionCoverSupported()) return;
    if (!isLocalMotionCoverNativeSrc(options.src)) return;
    void MotionCoverNative.show(options).catch(() => {});
  },

  hide(owner: string): void {
    if (!isNativeMotionCoverSupported()) return;
    void MotionCoverNative.hide({ owner }).catch(() => {});
  },

  release(owner: string): void {
    if (!isNativeMotionCoverSupported()) return;
    void MotionCoverNative.release({ owner }).catch(() => {});
  },

  /**
   * Warm the next track's motion cover in a second paused player so a
   * track switch swaps in an already-prepared decoder (v2.5 loading
   * optimisation). Local sources only, same gate as show().
   */
  preload(src: string): void {
    if (!isNativeMotionCoverSupported()) return;
    if (!isLocalMotionCoverNativeSrc(src)) return;
    void MotionCoverNative.preload({ src }).catch(() => {});
  },

  /**
   * 下載使用者主動抓取的動態封面 mp4 到 App 檔案目錄
   * （filesDir/animated-artwork），回傳本地路徑供之後離線播放。
   * 只接受 https 網址與 .mp4 檔名（原生側再驗一次）。
   */
  async downloadArtwork(
    url: string,
    fileName: string,
  ): Promise<{ path: string; bytes: number }> {
    if (!isNativeMotionCoverSupported()) throw new Error('unsupported');
    const res = await MotionCoverNative.downloadArtwork({ url, fileName });
    return { path: String(res?.path || ''), bytes: Number(res?.bytes || 0) };
  },

  async clearArtworkCache(): Promise<{ cleared: boolean; files: number }> {
    if (!isNativeMotionCoverSupported()) return { cleared: false, files: 0 };
    const res = await MotionCoverNative.clearArtworkCache();
    return { cleared: Boolean(res?.cleared), files: Number(res?.files || 0) };
  },

  async getArtworkCacheStats(): Promise<{ files: number; bytes: number } | null> {
    if (!isNativeMotionCoverSupported()) return null;
    const res = await MotionCoverNative.getArtworkCacheStats().catch(() => null);
    if (!res) return null;
    return { files: Number(res.files || 0), bytes: Number(res.bytes || 0) };
  },

  async onError(cb: (ev: MotionCoverErrorEvent) => void): Promise<() => void> {
    if (!isNativeMotionCoverSupported()) return () => {};
    const handle = await MotionCoverNative.addListener('motionCoverError', (ev) => {
      cb({
        owner: String(ev?.owner || ''),
        src: String(ev?.src || ''),
        message: String(ev?.message || ''),
      });
    }).catch(() => null);
    return () => {
      void handle?.remove().catch(() => {});
    };
  },

  async onFirstFrame(
    cb: (ev: MotionCoverFirstFrameEvent) => void,
  ): Promise<() => void> {
    if (!isNativeMotionCoverSupported()) return () => {};
    const handle = await MotionCoverNative.addListener('motionCoverFirstFrame', (ev) => {
      cb({
        owner: String(ev?.owner || ''),
        src: String(ev?.src || ''),
        firstFrameMs: Number(ev?.firstFrameMs || 0),
      });
    }).catch(() => null);
    return () => {
      void handle?.remove().catch(() => {});
    };
  },
};
