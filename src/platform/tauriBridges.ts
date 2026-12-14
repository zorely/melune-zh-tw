import { tauriInvoke, tauriListen } from './runtime';
import type { NativeHttpRequestOptions, NativeHttpResponse } from '@/native/echoHttp';
import type {
  AudioCacheStats,
  AudioStreamSpecEvent,
  EqPresetId,
  LoudnessStatsEvent,
  MediaCommandEvent,
  PlaybackRecoveryEvent,
  PlayerErrorEvent,
  PlayerStateEvent,
  PlayerStateSnapshot,
  PlayerTimeEvent,
  PlayerTrackMetadata,
  TrackAutoAdvancedEvent,
  UpcomingNativeTrack,
} from '@/native/echoPlayer';
import type {
  AppLaunchFlags,
  AudioDownloadProgressEvent,
  DownloadAudioFileOptions,
  DownloadAudioFileResult,
  FileSliceBase64Result,
  LocalAudioScanOptions,
  LocalAudioScanResult,
  LocalAudioTrackInfo,
  LocalLyricsResult,
  PickedLocalFilesResult,
  PickedLocalFolderResult,
  ScanUploadFolderResult,
  SnapshotCacheStats,
  UploadAudioProbeResult,
} from '@/native/echoSystem';

export interface DesktopAudioOutputDevice {
  id: string;
  name: string;
  isDefault: boolean;
  isSelected: boolean;
}

export interface DesktopLocalSpatialEntry {
  id: string;
  name: string;
  path: string;
  sizeBytes: number;
}

export interface DesktopSpatialApplyResult {
  ok: boolean;
  activeId?: string | null;
  activeName?: string | null;
  wetMix: number;
}

export interface DesktopInstallModeInfo {
  mode: 'installed' | 'portable' | string;
  exePath: string;
  installDir: string;
  canSelfInstall: boolean;
}

export interface DesktopUpdateProgressEvent {
  stage: 'downloading' | 'verifying' | 'ready' | 'error' | 'cancelled' | string;
  version: string;
  downloadedBytes: number;
  totalBytes: number;
  percent: number;
  speedBytesPerSec: number;
  activeMirrorLabel: string;
  filePath?: string | null;
  sha256?: string | null;
  verified: boolean;
  message?: string | null;
}

export interface DesktopUpdateDownloadResult {
  ok: boolean;
  filePath?: string | null;
  sha256?: string | null;
  verified: boolean;
  mirrorLabel?: string | null;
  error?: string | null;
}

export interface DesktopUpdateInstallResult {
  launched: boolean;
  mode: string;
  message: string;
}

export interface ConnectClientPlaybackHint {
  title: string;
  artist: string;
  coverUrl?: string;
  isPlaying: boolean;
  positionMs: number;
  durationMs: number;
  pausedAtMs?: number;
  updatedAtMs?: number;
}

export interface ConnectPeerInfo {
  deviceId: string;
  deviceName: string;
  platform: string;
  hostIp: string;
  port: number;
  accountFp: string;
  paired: boolean;
  lastSeenMs: number;
  online?: boolean;
  playbackHint?: ConnectClientPlaybackHint | null;
  reversePin?: string | null;
}

export interface ConnectNasTrackInput {
  id: string;
  path: string;
  title: string;
  artist: string;
  album: string;
  duration: number;
  sizeBytes: number;
  format: string;
  mimeType: string;
  folder?: string;
  coverFilePath?: string | null;
  coverDataUrl?: string | null;
}

export interface ConnectNasTrackMeta {
  id: string;
  title: string;
  artist: string;
  album: string;
  duration: number;
  sizeBytes: number;
  format: string;
  mimeType: string;
  folder: string;
  hasCover: boolean;
}

export interface ConnectServerInfo {
  running: boolean;
  discoveryEnabled: boolean;
  deviceId: string;
  deviceName: string;
  hostIp: string;
  port: number;
  pin: string;
  pairingUrl: string;
  accountFp: string;
  peers: ConnectPeerInfo[];
  connectedClients: ConnectPeerInfo[];
  nasTrackCount?: number;
  nasLosslessCount?: number;
}

export interface ConnectPlaybackSnapshotPayload {
  title: string;
  artist: string;
  album: string;
  coverUrl: string;
  isPlaying: boolean;
  positionMs: number;
  durationMs: number;
  volume: number;
  playMode: string;
  isFavorite: boolean;
  lyricLine: string;
  nextLyricLine: string;
  qualityLabel: string;
  queueJson: string;
  currentIndex: number;
  statsJson: string;
  pausedAtMs?: number;
  updatedAtMs?: number;
}

export interface ConnectRemoteCommandEvent {
  command: string;
  value?: unknown;
  fromDeviceId: string;
  fromDeviceName: string;
}

export interface ConnectHandoffEvent {
  payload: Record<string, any>;
  fromDeviceId: string;
  fromDeviceName: string;
}

export interface ConnectTrackReceivedEvent {
  fileName: string;
  path: string;
  sizeBytes: number;
  fromDeviceName: string;
  autoPlay?: boolean;
}

export type DesktopWindowAction = 'minimize' | 'toggleMaximize' | 'close' | 'hideToTray' | 'toggleFullscreen';

export interface OutputDeviceChangedEvent {
  deviceName: string;
  sampleRate: number;
  isAuto: boolean;
  fellBackToDefault: boolean;
}

export interface DesktopWindowState {
  maximized: boolean;
  fullscreen: boolean;
  miniMode?: boolean;
  platform: 'windows' | 'macos' | 'linux' | string;
}

export interface DesktopLyricsWindowState {
  visible: boolean;
  locked: boolean;
}

export interface DesktopLyricsSyncPayload {
  title: string;
  artist: string;
  currentLine: string;
  nextLine: string;
  translation: string;
  lineProgress: number;
  isPlaying: boolean;
  locked: boolean;
  dualLine: boolean;
  fontSize: 'standard' | 'large' | 'xlarge';
  colorPreset: 'dynamic' | 'white' | 'gold' | 'cyan';
  accentColor: string;
  lyricOffsetMs?: number;
}

export interface TrayMenuSyncPayload {
  title: string;
  artist: string;
  coverUrl: string;
  isPlaying: boolean;
  isFavorite: boolean;
  progress: number;
  volume: number;
  muted: boolean;
  miniMode: boolean;
  lyricsVisible: boolean;
  lyricsLocked: boolean;
  dark: boolean;
  accentColor: string;
}

export interface TrayCommandEvent {
  action: string;
  value?: number;
}

export const tauriHttpBridge = {
  request(options: NativeHttpRequestOptions): Promise<NativeHttpResponse> {
    return tauriInvoke<NativeHttpResponse>('echo_http_request', { options });
  },
  cancel(requestId: string): Promise<void> {
    return tauriInvoke<void>('echo_http_cancel', { requestId });
  },
  proxyImageDataUrl(url: string): Promise<string> {
    return tauriInvoke<string>('echo_sys_proxy_image', { url });
  },
};

export const tauriPlayerBridge = {
  load(options: {
    url: string;
    headers?: Record<string, string>;
    metadata: PlayerTrackMetadata;
    autoPlay?: boolean;
    trackSeq: number;
    cacheKey?: string;
    queueIndex?: number;
    startPositionMs?: number;
    isRecovery?: boolean;
    variantId?: string;
    audioTrackIndex?: number;
    crossfadeMs?: number;
  }): Promise<void> {
    return tauriInvoke<void>('echo_player_load', { options });
  },
  crossfadeLoad(options: {
    url: string;
    headers?: Record<string, string>;
    metadata: PlayerTrackMetadata;
    autoPlay?: boolean;
    trackSeq: number;
    cacheKey?: string;
    queueIndex?: number;
    startPositionMs?: number;
    isRecovery?: boolean;
    variantId?: string;
    audioTrackIndex?: number;
    crossfadeMs?: number;
  }): Promise<void> {
    return tauriInvoke<void>('echo_player_crossfade_load', { options });
  },
  syncUpcomingTracks(tracks: UpcomingNativeTrack[]): Promise<void> {
    return tauriInvoke<void>('echo_player_sync_upcoming', {
      tracks: tracks.map((t) => ({
        mediaId: t.mediaId,
        queueIndex: t.queueIndex,
        url: t.url,
        headers: t.headers,
        metadata: t.metadata,
        cacheKey: t.cacheKey,
        audioTrackIndex: t.audioTrackIndex,
      })),
    });
  },
  clearNext(): Promise<void> {
    return tauriInvoke<void>('echo_player_clear_next');
  },
  play(): Promise<void> {
    return tauriInvoke<void>('echo_player_play');
  },
  pause(): Promise<void> {
    return tauriInvoke<void>('echo_player_pause');
  },
  fadeOutAndPause(durationMs: number): Promise<void> {
    return tauriInvoke<void>('echo_player_fade_out_pause', { durationMs });
  },
  stop(): Promise<void> {
    return tauriInvoke<void>('echo_player_stop');
  },
  seek(positionMs: number): Promise<void> {
    return tauriInvoke<void>('echo_player_seek', { positionMs });
  },
  setVolume(volume: number): Promise<void> {
    return tauriInvoke<void>('echo_player_set_volume', { volume });
  },
  setSpeed(speed: number): Promise<void> {
    return tauriInvoke<void>('echo_player_set_speed', { speed });
  },
  setRepeatOne(enabled: boolean): Promise<void> {
    return tauriInvoke<void>('echo_player_set_repeat_one', { enabled });
  },
  setTransitionConfig(mode: string, fadeMs?: number): Promise<void> {
    return tauriInvoke<void>('echo_player_set_transition_config', { mode, fadeMs });
  },
  setLoudnessConfig(
    enabled: boolean,
    targetLufs = -14,
    maxBoostDb = 6,
    maxCutDb = -12,
  ): Promise<void> {
    return tauriInvoke<void>('echo_player_set_loudness_config', {
      enabled,
      targetLufs,
      maxBoostDb,
      maxCutDb,
    });
  },
  getLoudnessStats(): Promise<{
    enabled: boolean;
    targetLufs: number;
    measuredLufs: number;
    appliedGainDb: number;
  }> {
    return tauriInvoke('echo_player_get_loudness_stats');
  },
  getAudioSpec(): Promise<AudioStreamSpecEvent> {
    return tauriInvoke<AudioStreamSpecEvent>('echo_player_get_audio_spec');
  },
  setEqPreset(preset: EqPresetId): Promise<void> {
    return tauriInvoke<void>('echo_player_set_eq_preset', { preset });
  },
  setEqBands(bands: number[]): Promise<void> {
    return tauriInvoke<void>('echo_player_set_eq_bands', { bands });
  },
  setOutputGainDb(gainDb: number): Promise<void> {
    return tauriInvoke<void>('echo_player_set_output_gain', { gainDb });
  },
  applySpatialEffect(options: {
    id: string;
    name: string;
    urlOrPath: string;
    wetMix?: number;
  }): Promise<DesktopSpatialApplyResult> {
    return tauriInvoke<DesktopSpatialApplyResult>('echo_player_apply_spatial_effect', options);
  },
  setSpatialWetMix(wetMix: number): Promise<void> {
    return tauriInvoke<void>('echo_player_set_spatial_wet_mix', { wetMix });
  },
  clearSpatialEffect(): Promise<void> {
    return tauriInvoke<void>('echo_player_clear_spatial_effect');
  },
  listLocalSpatialEffects(): Promise<DesktopLocalSpatialEntry[]> {
    return tauriInvoke<DesktopLocalSpatialEntry[]>('echo_player_list_local_spatial_effects');
  },
  importLocalSpatialEffect(): Promise<DesktopLocalSpatialEntry | null> {
    return tauriInvoke<DesktopLocalSpatialEntry | null>('echo_player_import_local_spatial_effect');
  },
  deleteLocalSpatialEffect(id: string): Promise<boolean> {
    return tauriInvoke<boolean>('echo_player_delete_local_spatial_effect', { id });
  },
  updateMetadata(metadata: PlayerTrackMetadata): Promise<void> {
    return tauriInvoke<void>('echo_player_update_metadata', { metadata });
  },
  getState(): Promise<PlayerStateSnapshot> {
    return tauriInvoke<PlayerStateSnapshot>('echo_player_get_state');
  },
  getAudioCacheStats(): Promise<AudioCacheStats> {
    return tauriInvoke<AudioCacheStats>('echo_player_cache_stats');
  },
  setAudioCacheMaxMb(maxMb: number): Promise<AudioCacheStats> {
    return tauriInvoke<AudioCacheStats>('echo_player_set_cache_max_mb', { maxMb });
  },
  isTrackCached(cacheKey: string): Promise<{ cached: boolean }> {
    return tauriInvoke<{ cached: boolean }>('echo_player_is_cached', { cacheKey });
  },
  removeCachedTrack(cacheKey: string): Promise<{ removed: boolean }> {
    return tauriInvoke<{ removed: boolean }>('echo_player_remove_cached', { cacheKey });
  },
  clearAudioCache(): Promise<{ cleared: boolean }> {
    return tauriInvoke<{ cleared: boolean }>('echo_player_clear_cache');
  },
  listAudioDevices(): Promise<DesktopAudioOutputDevice[]> {
    return tauriInvoke<DesktopAudioOutputDevice[]>('echo_player_list_devices');
  },
  setAudioDevice(deviceId: string): Promise<{ ok: boolean }> {
    return tauriInvoke<{ ok: boolean }>('echo_player_set_device', { deviceId });
  },
  onTimeUpdate(cb: (ev: PlayerTimeEvent) => void): Promise<() => void> {
    return tauriListen<PlayerTimeEvent>('echo-player://time-update', cb);
  },
  onStateChange(cb: (ev: PlayerStateEvent) => void): Promise<() => void> {
    return tauriListen<PlayerStateEvent>('echo-player://state-change', cb);
  },
  onError(cb: (ev: PlayerErrorEvent) => void): Promise<() => void> {
    return tauriListen<PlayerErrorEvent>('echo-player://error', cb);
  },
  onMediaCommand(cb: (ev: MediaCommandEvent) => void): Promise<() => void> {
    return tauriListen<MediaCommandEvent>('echo-player://media-command', cb);
  },
  onPlaybackRecovery(cb: (ev: PlaybackRecoveryEvent) => void): Promise<() => void> {
    return tauriListen<PlaybackRecoveryEvent>('echo-player://playback-recovery', cb);
  },
  onTrackAutoAdvanced(cb: (ev: TrackAutoAdvancedEvent) => void): Promise<() => void> {
    return tauriListen<TrackAutoAdvancedEvent>('echo-player://track-auto-advanced', cb);
  },
  onLoudnessStats(cb: (ev: LoudnessStatsEvent) => void): Promise<() => void> {
    return tauriListen<{
      enabled: boolean;
      targetLufs: number;
      measuredLufs: number;
      appliedGainDb: number;
    }>('echo-player://loudness-stats', (raw) => {
      cb({
        measuredLufs: raw.measuredLufs,
        targetLufs: raw.targetLufs,
        appliedGainDb: raw.appliedGainDb,
        integratedLufs: raw.measuredLufs,
        levelingEnabled: raw.enabled,
      });
    });
  },
  onAudioSpec(cb: (ev: AudioStreamSpecEvent) => void): Promise<() => void> {
    return tauriListen<AudioStreamSpecEvent>('echo-player://audio-spec', cb);
  },
  onOutputDeviceChanged(cb: (ev: OutputDeviceChangedEvent) => void): Promise<() => void> {
    return tauriListen<OutputDeviceChangedEvent>('echo-player://output-device-changed', cb);
  },
};

export const tauriConnectBridge = {
  getInfo(): Promise<ConnectServerInfo> {
    return tauriInvoke<ConnectServerInfo>('echo_connect_get_info');
  },
  setAccountSecret(secret: string): Promise<void> {
    return tauriInvoke<void>('echo_connect_set_account_secret', { secret });
  },
  setDiscovery(enabled: boolean): Promise<ConnectServerInfo> {
    return tauriInvoke<ConnectServerInfo>('echo_connect_set_discovery', { enabled });
  },
  setDeviceName(name: string): Promise<ConnectServerInfo> {
    return tauriInvoke<ConnectServerInfo>('echo_connect_set_device_name', { name });
  },
  rotatePin(): Promise<ConnectServerInfo> {
    return tauriInvoke<ConnectServerInfo>('echo_connect_rotate_pin');
  },
  updateSnapshot(snapshot: ConnectPlaybackSnapshotPayload): Promise<void> {
    return tauriInvoke<void>('echo_connect_update_snapshot', { snapshot });
  },
  syncLocalLibrary(tracks: ConnectNasTrackInput[]): Promise<ConnectServerInfo> {
    return tauriInvoke<ConnectServerInfo>('echo_connect_sync_local_library', { tracks });
  },
  disconnectClient(deviceId: string): Promise<ConnectServerInfo> {
    return tauriInvoke<ConnectServerInfo>('echo_connect_disconnect_client', { deviceId });
  },
  sendLocalTrack(options: {
    filePath: string;
    fileName: string;
    hostIp: string;
    port: number;
    token: string;
    autoPlay?: boolean;
  }): Promise<{ ok: boolean; fileName: string; path?: string; sizeBytes?: number }> {
    return tauriInvoke('echo_connect_send_local_track', {
      filePath: options.filePath,
      fileName: options.fileName,
      hostIp: options.hostIp,
      port: options.port,
      token: options.token,
      autoPlay: Boolean(options.autoPlay),
    });
  },
  lanHttpRequest(options: {
    method: string;
    url: string;
    headers?: Record<string, string>;
    body?: string;
    timeoutMs?: number;
  }): Promise<NativeHttpResponse> {
    return tauriInvoke<NativeHttpResponse>('echo_connect_lan_http_request', {
      method: options.method,
      url: options.url,
      headers: options.headers ?? null,
      body: options.body ?? null,
      timeoutMs: options.timeoutMs ?? 5000,
    });
  },
  onRemoteCommand(cb: (ev: ConnectRemoteCommandEvent) => void): Promise<() => void> {
    return tauriListen<ConnectRemoteCommandEvent>('echo-connect://remote-command', cb);
  },
  onHandoffIncoming(cb: (ev: ConnectHandoffEvent) => void): Promise<() => void> {
    return tauriListen<ConnectHandoffEvent>('echo-connect://handoff-incoming', cb);
  },
  onQueueInsertNext(cb: (ev: ConnectHandoffEvent) => void): Promise<() => void> {
    return tauriListen<ConnectHandoffEvent>('echo-connect://queue-insert-next', cb);
  },
  onHandoffPulled(cb: (ev: { toDeviceId: string; toDeviceName: string }) => void): Promise<() => void> {
    return tauriListen('echo-connect://handoff-pulled', cb);
  },
  onStatsMerge(cb: (ev: ConnectHandoffEvent) => void): Promise<() => void> {
    return tauriListen<ConnectHandoffEvent>('echo-connect://stats-merge', cb);
  },
  onTrackReceived(cb: (ev: ConnectTrackReceivedEvent) => void): Promise<() => void> {
    return tauriListen<ConnectTrackReceivedEvent>('echo-connect://track-received', cb);
  },
  onPeerConnected(cb: (ev: ConnectPeerInfo) => void): Promise<() => void> {
    return tauriListen<ConnectPeerInfo>('echo-connect://peer-connected', cb);
  },
  onPeerDisconnected(cb: (ev: { deviceId: string; deviceName: string; reason?: string }) => void): Promise<() => void> {
    return tauriListen<{ deviceId: string; deviceName: string; reason?: string }>('echo-connect://peer-disconnected', cb);
  },
};

export const tauriSystemBridge = {
  kvGet(key: string): Promise<{ value: string | null }> {
    return tauriInvoke<{ value: string | null }>('echo_sys_kv_get', { key });
  },
  kvSet(key: string, value: string): Promise<void> {
    return tauriInvoke<void>('echo_sys_kv_set', { key, value });
  },
  kvDelete(key: string): Promise<void> {
    return tauriInvoke<void>('echo_sys_kv_delete', { key });
  },
  kvKeys(prefix: string): Promise<{ keys: string[] }> {
    return tauriInvoke<{ keys: string[] }>('echo_sys_kv_keys', { prefix });
  },
  getSnapshotCacheStats(): Promise<SnapshotCacheStats> {
    return tauriInvoke<SnapshotCacheStats>('echo_sys_snapshot_stats');
  },
  clearSnapshotCache(): Promise<{ cleared: boolean }> {
    return tauriInvoke<{ cleared: boolean }>('echo_sys_snapshot_clear');
  },
  getLaunchFlags(): Promise<AppLaunchFlags> {
    return tauriInvoke<AppLaunchFlags>('echo_sys_launch_flags');
  },
  getInstallMode(): Promise<DesktopInstallModeInfo> {
    return tauriInvoke<DesktopInstallModeInfo>('echo_sys_get_install_mode');
  },
  downloadDesktopUpdate(options: {
    version: string;
    fileName: string;
    expectedSha256?: string;
    candidates: Array<{ url: string; label: string }>;
  }): Promise<DesktopUpdateDownloadResult> {
    return tauriInvoke<DesktopUpdateDownloadResult>('echo_sys_download_desktop_update', { options });
  },
  cancelDesktopUpdate(): Promise<boolean> {
    return tauriInvoke<boolean>('echo_sys_cancel_desktop_update');
  },
  installDesktopUpdate(filePath?: string, silent = false): Promise<DesktopUpdateInstallResult> {
    return tauriInvoke<DesktopUpdateInstallResult>('echo_sys_install_desktop_update', {
      filePath: filePath || null,
      silent,
    });
  },
  onDesktopUpdateProgress(cb: (ev: DesktopUpdateProgressEvent) => void): Promise<() => void> {
    return tauriListen<DesktopUpdateProgressEvent>('echo-system://desktop-update-progress', cb);
  },
  pickLocalAudioFolder(): Promise<PickedLocalFolderResult> {
    return tauriInvoke<PickedLocalFolderResult>('echo_sys_pick_audio_folder');
  },
  pickLocalAudioFiles(): Promise<PickedLocalFilesResult> {
    return tauriInvoke<PickedLocalFilesResult>('echo_sys_pick_audio_files');
  },
  probeLocalAudioPaths(paths: string[]): Promise<LocalAudioTrackInfo[]> {
    return tauriInvoke<LocalAudioTrackInfo[]>('echo_sys_probe_local_audio_paths', { paths });
  },
  importDroppedAudio(fileName: string, dataBase64: string): Promise<LocalAudioTrackInfo> {
    return tauriInvoke<LocalAudioTrackInfo>('echo_sys_import_dropped_audio', { fileName, dataBase64 });
  },
  scanLocalAudio(options: LocalAudioScanOptions): Promise<LocalAudioScanResult> {
    return tauriInvoke<LocalAudioScanResult>('echo_sys_scan_local_audio', { options });
  },
  readCoverDataUrl(path: string): Promise<string | null> {
    return tauriInvoke<string | null>('echo_sys_read_cover_data_url', { path });
  },
  readLocalLyrics(path: string): Promise<LocalLyricsResult> {
    return tauriInvoke<LocalLyricsResult>('echo_sys_read_local_lyrics', { path });
  },
  downloadAudioFile(options: DownloadAudioFileOptions): Promise<DownloadAudioFileResult> {
    return tauriInvoke<DownloadAudioFileResult>('echo_sys_download_audio', { options });
  },
  cancelAudioDownload(taskId: string): Promise<{ cancelled: boolean }> {
    return tauriInvoke<{ cancelled: boolean }>('echo_sys_cancel_download', { taskId });
  },
  probeUploadAudioFile(path: string): Promise<UploadAudioProbeResult> {
    return tauriInvoke<UploadAudioProbeResult>('echo_sys_probe_upload_file', { path });
  },
  readFileSliceBase64(path: string, offset: number, length: number): Promise<FileSliceBase64Result> {
    return tauriInvoke<FileSliceBase64Result>('echo_sys_read_file_slice_base64', { path, offset, length });
  },
  scanUploadFolderPaths(folderPath: string): Promise<ScanUploadFolderResult> {
    return tauriInvoke<ScanUploadFolderResult>('echo_sys_scan_folder_upload_paths', { folderPath });
  },
  saveImageToPictures(base64Image: string, fileName?: string): Promise<{ saved: boolean; path?: string }> {
    return tauriInvoke<{ saved: boolean; path?: string }>('echo_sys_save_image', { base64Image, fileName });
  },
  saveTextFile(defaultName: string, content: string): Promise<{ saved: boolean; path?: string }> {
    return tauriInvoke<{ saved: boolean; path?: string }>('echo_sys_save_text_file', { defaultName, content });
  },
  openExternalUrl(url: string): Promise<{ opened: boolean }> {
    return tauriInvoke<{ opened: boolean }>('echo_sys_open_external', { url });
  },
  openFolder(path?: string): Promise<{ opened: boolean }> {
    return tauriInvoke<{ opened: boolean }>('echo_sys_open_folder', { path: path || '' });
  },
  revealInFolder(path: string): Promise<{ opened: boolean }> {
    return tauriInvoke<{ opened: boolean }>('echo_sys_reveal_in_folder', { path });
  },
  openAudioCacheDir(): Promise<{ opened: boolean }> {
    return tauriInvoke<{ opened: boolean }>('echo_sys_open_audio_cache_dir');
  },
  windowAction(action: DesktopWindowAction): Promise<DesktopWindowState> {
    return tauriInvoke<DesktopWindowState>('echo_sys_window_action', { action });
  },
  getWindowState(): Promise<DesktopWindowState> {
    return tauriInvoke<DesktopWindowState>('echo_sys_window_state');
  },
  setMiniMode(enabled: boolean): Promise<DesktopWindowState> {
    return tauriInvoke<DesktopWindowState>('echo_sys_set_mini_mode', { enabled });
  },
  setMiniWindowHeight(height: number): Promise<void> {
    return tauriInvoke<void>('echo_sys_set_mini_size', { height });
  },
  setMiniAlwaysOnTop(enabled: boolean): Promise<boolean> {
    return tauriInvoke<boolean>('echo_sys_set_mini_always_on_top', { enabled });
  },
  toggleDesktopLyrics(visible: boolean): Promise<DesktopLyricsWindowState> {
    return tauriInvoke<DesktopLyricsWindowState>('echo_sys_desktop_lyrics_toggle', { visible });
  },
  setDesktopLyricsLocked(locked: boolean): Promise<DesktopLyricsWindowState> {
    return tauriInvoke<DesktopLyricsWindowState>('echo_sys_desktop_lyrics_set_locked', { locked });
  },
  resetDesktopLyricsPosition(): Promise<DesktopLyricsWindowState> {
    return tauriInvoke<DesktopLyricsWindowState>('echo_sys_desktop_lyrics_reset_pos');
  },
  getDesktopLyricsState(): Promise<DesktopLyricsWindowState> {
    return tauriInvoke<DesktopLyricsWindowState>('echo_sys_desktop_lyrics_state');
  },
  syncDesktopLyrics(payload: DesktopLyricsSyncPayload): Promise<void> {
    return tauriInvoke<void>('echo_sys_desktop_lyrics_sync', { payload });
  },
  syncTrayState(payload: TrayMenuSyncPayload): Promise<void> {
    return tauriInvoke<void>('echo_sys_sync_tray_state', { payload });
  },
  getTrayState(): Promise<TrayMenuSyncPayload> {
    return tauriInvoke<TrayMenuSyncPayload>('echo_sys_get_tray_state');
  },
  hideTrayMenu(): Promise<void> {
    return tauriInvoke<void>('echo_sys_hide_tray_menu');
  },
  trayAction(action: string, value?: number): Promise<void> {
    return tauriInvoke<void>('echo_sys_tray_action', { action, value: value ?? null });
  },
  setWindowTheme(dark: boolean): Promise<void> {
    return tauriInvoke<void>('echo_sys_set_theme', { dark });
  },
  setCloseToTray(enabled: boolean): Promise<void> {
    return tauriInvoke<void>('echo_sys_set_close_to_tray', { enabled });
  },
  exitApp(): Promise<void> {
    return tauriInvoke<void>('echo_sys_exit_app');
  },
  onDeepLink(cb: (ev: { url: string }) => void): Promise<() => void> {
    return tauriListen<{ url: string }>('echo-sys://deep-link', cb);
  },
  onAudioDownloadProgress(cb: (ev: AudioDownloadProgressEvent) => void): Promise<() => void> {
    return tauriListen<AudioDownloadProgressEvent>('echo-sys://audio-download-progress', cb);
  },
  onWindowStateChange(cb: (ev: DesktopWindowState) => void): Promise<() => void> {
    return tauriListen<DesktopWindowState>('echo-sys://window-state', cb);
  },
  onDesktopLyricsStateChange(cb: (ev: DesktopLyricsWindowState) => void): Promise<() => void> {
    return tauriListen<DesktopLyricsWindowState>('echo-sys://desktop-lyrics-state', cb);
  },
  onDesktopLyricsSync(cb: (ev: DesktopLyricsSyncPayload) => void): Promise<() => void> {
    return tauriListen<DesktopLyricsSyncPayload>('echo-desktop-lyrics://sync', cb);
  },
  onMinimizedToTrayHint(cb: (ev: { closeToTray: boolean }) => void): Promise<() => void> {
    return tauriListen<{ closeToTray: boolean }>('echo-sys://minimized-to-tray-hint', cb);
  },
  onTrayState(cb: (ev: TrayMenuSyncPayload) => void): Promise<() => void> {
    return tauriListen<TrayMenuSyncPayload>('echo-sys://tray-menu-state', cb);
  },
  onTrayCommand(cb: (ev: TrayCommandEvent) => void): Promise<() => void> {
    return tauriListen<TrayCommandEvent>('echo-sys://tray-command', cb);
  },
};
