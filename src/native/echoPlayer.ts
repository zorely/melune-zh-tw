import { Capacitor, registerPlugin, type PluginListenerHandle } from '@capacitor/core';
import { isDesktopRuntime } from '@/platform/runtime';
import { tauriPlayerBridge, type DesktopAudioOutputDevice } from '@/platform/tauriBridges';
import {
  EQ_BAND_FREQUENCIES,
  EQ_BAND_LABELS,
  EQ_PRESET_BANDS,
  type EqPresetId,
} from '@/constants/audioEq';
import type { V27Settings } from '@/services/v27/v27Core';
import type { RemoteFileEntry, SacdDiscInfo, V28Settings } from '@/services/v28/v28Core';

export type { DesktopAudioOutputDevice };

export interface PlayerTrackMetadata {
  title: string;
  artist: string;
  album: string;
  coverUrl?: string;
  durationMs?: number;
  // v2.7 ReplayGain tags + encoder (MQA detection)
  replayGainTrackDb?: number;
  replayGainAlbumDb?: number;
  replayGainTrackPeak?: number;
  replayGainAlbumPeak?: number;
  encoder?: string;
}

export interface VocalRemovalConfigPayload {
  enabled: boolean;
  strength?: number;
  lowCutHz?: number;
  highCutHz?: number;
  bassBoostDb?: number;
}

export interface PlayerStateSnapshot {
  isPlaying: boolean;
  isBuffering: boolean;
  currentTimeMs: number;
  durationMs: number;
  volume: number;
  speed: number;
  repeatOne: boolean;
  trackSeq: number;
  currentQueueIndex?: number;
  currentSongId?: string;
  hasNativeAppendedFmTracks?: boolean;
}

export interface PlayerTimeEvent {
  currentTimeMs: number;
  durationMs: number;
  isPlaying: boolean;
  trackSeq: number;
  sampledAt: number;
  energy?: number;
  spectrum?: number[];
}

export interface SpectrumUpdateEvent {
  /** 32 段對數頻帶（30Hz–16kHz），每段 0–255，來自 DSP tap FFT。 */
  spectrum: number[];
  /** 整體能量 0–1。 */
  energy: number;
}

export interface PlayerStateEvent {
  isPlaying: boolean;
  isBuffering: boolean;
  ended: boolean;
  trackSeq: number;
}

export interface PlayerErrorEvent {
  code: string;
  message: string;
  trackSeq: number;
}

export interface MediaCommandEvent {
  command:
    | 'play'
    | 'pause'
    | 'next'
    | 'previous'
    | 'seek'
    | 'toggleFavorite'
    | 'cyclePlayMode'
    | 'startPersonalFm'
    | 'playDailyRecommend'
    | 'playCloudDisk'
    | 'usbDeviceAttached'
    | 'usbExclusiveFallback'
    | `playIndex:${number}`;
  positionMs?: number;
}

export interface TrackAutoAdvancedEvent {
  queueIndex: number;
  trackSeq: number;
}

export type PlaybackRecoveryReason =
  | 'upcoming_dropped'
  | 'upcoming_refresh'
  | 'stream_error'
  | 'premature_eof'
  | 'short_trial_stream';

export interface PlaybackRecoveryEvent {
  reason: PlaybackRecoveryReason;
  positionMs: number;
  errorCode: string;
  message: string;
  trackSeq: number;
}

export interface UpcomingNativeTrack {
  mediaId?: string;
  queueIndex: number;
  url: string;
  headers?: Record<string, string>;
  metadata: PlayerTrackMetadata;
  cacheKey?: string;
  variantId?: string;
  audioTrackIndex?: number;
  resolvedAtMs?: number;
  songId?: string;
  hash?: string;
  albumId?: string;
  mixSongId?: number;
  /** CUE virtual-track window (v2.6); omit/negative = whole file. */
  cueStartMs?: number;
  cueEndMs?: number;
}

export interface NativePlaybackContextPayload {
  dfid?: string;
  mid: string;
  userid?: string;
  token?: string;
  vipToken?: string;
  vipType?: number;
  quality?: string;
  fmMode?: string;
  fmPoolId?: number;
  fmStationId?: string;
  fmStationType?: number;
}

export interface NativeCatalogTrackPayload {
  id: string;
  hash: string;
  hash320?: string;
  hashFlac?: string;
  hashHigh?: string;
  title: string;
  artist: string;
  album?: string;
  coverUrl?: string;
  durationMs?: number;
  albumId?: string;
  mixSongId?: number;
  resolvedUrl?: string;
  /** CUE virtual-track window (v2.6); omit/negative = whole file. */
  cueStartMs?: number;
  cueEndMs?: number;
  cueTrackNumber?: number;
}

export { EQ_BAND_FREQUENCIES, EQ_BAND_LABELS, EQ_PRESET_BANDS, type EqPresetId };

export interface LocalSpatialEffectItem {
  id: string;
  name: string;
  source: string;
  sizeBytes: number;
  addedAt: number;
}

export interface ImportedSpatialEffectResult {
  ok: boolean;
  cancelled?: boolean;
  id?: string;
  name?: string;
  source?: string;
  sizeBytes?: number;
  addedAt?: number;
  error?: string;
}

export type TransitionModeId = 'rhythm' | 'natural' | 'fade' | 'gapless' | 'off';
export type OutputGainDb = 0 | 2.5 | 4.5 | 6;

export interface TrackVariantStatus {
  activeVariantId: string;
  isVariantActive: boolean;
  audioTrackIndex: number;
  availableAudioTracks: number;
}

export interface TrackAcousticProfileResult {
  found: boolean;
  trackKey?: string;
  measuredLufs?: number;
  estimatedBpm?: number;
  introSoftEndMs?: number;
  outroSoftAtMs?: number;
  climaxStartMs?: number;
  climaxEndMs?: number;
}

export interface TransitionConfigPayload {
  mode: TransitionModeId;
  durationMs: number;
  beatSync: boolean;
  fadeInEnabled: boolean;
  fadeInMs: number;
  /** v1.0.1 crossfade 細則：自動／手動分開、gapless 互斥（原生鏡像決策）。 */
  crossfadeAutoEnabled?: boolean;
  crossfadeAutoDurationMs?: number;
  crossfadeManualEnabled?: boolean;
  crossfadeManualDurationMs?: number;
  gaplessEnabled?: boolean;
}

export interface LoudnessStatsEvent {
  measuredLufs: number;
  targetLufs: number;
  appliedGainDb: number;
  integratedLufs: number;
  levelingEnabled: boolean;
}

export interface OutputDeviceChangedEvent {
  deviceName: string;
  sampleRate: number;
  isAuto: boolean;
  fellBackToDefault: boolean;
  /** v1.0.1 per-output：Android 原生回報的裝置類型（speaker/wired/bluetooth/usb/hdmi/unknown）。 */
  kind?: string;
  /** Android AudioDeviceInfo.type；桌面版缺失。 */
  nativeType?: number;
  vendorId?: number;
  productId?: number;
}

/** v1.0.1 per-output：目前輸出裝置快照（原生查詢結果）。 */
export interface CurrentOutputDevice {
  ok: boolean;
  kind: string;
  deviceName: string;
  nativeType: number;
  vendorId: number;
  productId: number;
}

export interface AudioStreamSpecEvent {
  codec: string;
  sampleRate: number;
  /** File bit depth (0 = unknown). Never the output container depth. */
  bitDepth: number;
  bitrateKbps: number;
  channels: number;
  outputSampleRate: number;
  trackSeq: number;
  /**
   * Actual AudioTrack output container depth: 32 for float output, 16 for
   * 16-bit output, 0/absent when unknown. A 16-bit file in a float
   * container is not high-resolution; a 24-bit file with 16-bit output was
   * truncated by the device path and must be shown as such.
   */
  outputBitDepth?: number;
  outputIsFloat?: boolean;
  /** True only with E-AC-3 JOC evidence (audio/eac3-joc); plain E-AC-3 is false/absent. */
  isDolbyAtmos?: boolean;
}

export interface AudioCacheStats {
  usedBytes: number;
  maxBytes: number;
  maxMb: number;
}

export interface PlaybackFlightEvent {
  tsMs: number;
  tag: string;
  detail: string;
}

export interface ProcessExitReasonInfo {
  tsMs: number;
  reasonCode: number;
  reasonLabel: string;
  description: string;
  importance: number;
}

export interface PlaybackDiagnosticsLiveInfo {
  isScreenOn?: boolean;
  isAppInForeground?: boolean;
  dualDeckActive?: boolean;
  catalogSize?: number;
  queuedCount?: number;
  hasNativeSession?: boolean;
  playMode?: string;
  transitionMode?: string;
  isPlaying?: boolean;
}

export interface PlaybackDiagnosticsReport {
  events: PlaybackFlightEvent[];
  processExits: ProcessExitReasonInfo[];
  formattedText: string;
  live: PlaybackDiagnosticsLiveInfo;
}

// ---- v2.6 audio chain / USB DAC / lyric display types ----

/** Parametric EQ band shapes; names match the native JSON preset format. */
export type ParametricBandType = 'peaking' | 'low-shelf' | 'high-shelf' | 'low-pass' | 'high-pass';

export interface ParametricBand {
  type: ParametricBandType;
  /** 10 Hz .. 24 kHz (native clamps). */
  frequencyHz: number;
  /** -24 .. +24 dB (native clamps); ignored for low/high-pass. */
  gainDb: number;
  /** 0.1 .. 20 (native clamps). */
  q: number;
  enabled: boolean;
}

export interface ParametricEqPreset {
  name?: string;
  inputGainDb?: number;
  outputGainDb?: number;
  /** At most 32 bands (native truncates). Empty bands = parametric EQ off. */
  bands: ParametricBand[];
}

export interface CompressorConfig {
  enabled: boolean;
  /** -60 .. 0 dB. */
  thresholdDb: number;
  /** 1 .. 20. */
  ratio: number;
  /** 0.1 .. 500 ms. */
  attackMs: number;
  /** 10 .. 2000 ms. */
  releaseMs: number;
  /** -12 .. +24 dB. */
  makeupDb: number;
}

/** Algorithmic reverb presets; '' turns reverb off. */
export type ReverbPresetId = '' | 'room' | 'hall' | 'concert' | 'ktv' | 'theatre' | 'cathedral';

/** AudioTrack output container preference; native falls back to 'auto'. */
export type OutputMode = 'auto' | 'float' | 'int16' | 'lowLatency';

/** USB DAC volume strategy (native VolumeMode, lower-cased). */
export type UsbVolumeMode = 'hardware' | 'digital' | 'fixed_0db';

/** Status-bar lyric channel; 'auto' lets native pick per ROM. */
export type StatusBarLyricMode = 'auto' | 'off' | 'coloros' | 'superlyric' | 'floating';

export interface LyricDisplayModes {
  carBluetooth: boolean;
  notification: boolean;
  statusBarMode: StatusBarLyricMode;
}

export interface UsbAudioDeviceInfo {
  deviceId: number;
  deviceName: string;
  productName: string;
  manufacturerName: string;
  vendorId: number;
  productId: number;
  hasPermission: boolean;
  isUac2: boolean;
}

export interface UsbAudioState {
  ok: boolean;
  error?: string;
  /** Present on requestUsbAudioPermission results. */
  granted?: boolean;
  enabled: boolean;
  deviceName: string;
  productName: string;
  isUac2: boolean;
  hasPermission: boolean;
  streaming: boolean;
  sampleRate: number;
  channels: number;
  bitResolution: number;
  subslotBytes: number;
  altSetting: number;
  feedbackEndpoint: number;
  volumeMode: UsbVolumeMode | string;
  hardwareVolumeDb: number | null;
  digitalVolumePercent: number;
  submittedFrames: number;
  queuedFrames: number;
  underrunFrames: number;
  errorCount: number;
  feedbackFramesPerPacket: number;
  lastError: string;
  devices: UsbAudioDeviceInfo[];
}

export interface UsbAudioConfig {
  enabled: boolean;
  promptOnInsert: boolean;
  volumeMode: UsbVolumeMode;
  /** 0..100. */
  digitalVolumePercent: number;
  /** Omit/null = leave hardware volume untouched. */
  hardwareVolumeDb?: number | null;
}

/**
 * Honest end-to-end signal path snapshot from native (getSignalPath).
 * All fields optional except ok: non-Android / service-not-ready returns
 * ok:false with no fabricated values.
 */
export interface SignalPathSnapshot {
  ok: boolean;
  error?: string;
  sourceCodec?: string;
  sourceSampleRate?: number;
  sourceBitDepth?: number;
  sourceChannels?: number;
  sourceBitrateKbps?: number;
  isLocalSource?: boolean;
  /** -1 when the current track is not a CUE virtual track. */
  cueStartMs?: number;
  cueEndMs?: number;
  eqMode?: string;
  eqPreset?: string;
  parametricBandCount?: number;
  parametricActiveBands?: number;
  eqInputGainDb?: number;
  eqOutputGainDb?: number;
  compressorEnabled?: boolean;
  compressorGainReductionDb?: number;
  spatialActive?: boolean;
  spatialEffectId?: string;
  reverbId?: string;
  levelingEnabled?: boolean;
  outputGainDb?: number;
  pitchRatio?: number;
  speed?: number;
  ditherEnabled?: boolean;
  reverseEnabled?: boolean;
  outputMode?: OutputMode | string;
  outputSampleRate?: number;
  outputChannels?: number;
  /** 'float32' | 'int16' | '' (unknown). */
  outputEncoding?: string;
  usingUsbExclusive?: boolean;
  usbExclusiveEnabled?: boolean;
  outputDeviceName?: string;
  processedFrames?: number;
  // v2.7
  crossfeedEnabled?: boolean;
  crossfeedStrengthDb?: number;
  crossfeedCutoffHz?: number;
  balance?: number;
  monoEnabled?: boolean;
  replayGainMode?: string;
  replayGainAppliedDb?: number;
  loudnessPriority?: string;
  bitPerfectMode?: string;
  bitPerfectActive?: boolean;
  bitPerfectSupported?: boolean;
  mqaDetected?: boolean;
  mqaEvidence?: string;
  icyTitle?: string;
  downloadRateMbps?: number;
  wifiLinkSpeedMbps?: number;
  isWifi?: boolean;
}

export interface StreamStatsSnapshot {
  ok: boolean;
  error?: string;
  downloadRateMbps: number;
  wifiLinkSpeedMbps: number;
  isWifi: boolean;
  icyTitle: string;
}

export interface UpnpServerInfo {
  id: string;
  name: string;
  manufacturer: string;
  modelName: string;
  descriptionUrl: string;
  contentDirectoryControlUrl: string;
}

// ---- v2.8 階段二原生型別 ----

export interface V28RemoteBrowseResult {
  ok: boolean;
  entries: RemoteFileEntry[];
  error?: string;
}

export interface UpnpRendererState {
  ok: boolean;
  running: boolean;
  serviceName: string;
  rendererUrl: string;
  serverUrl: string;
  libraryTrackCount: number;
  error?: string;
}

export interface ChromecastDeviceInfo {
  id: string;
  name: string;
  modelName: string;
}

export interface ChromecastState {
  ok: boolean;
  connected: boolean;
  deviceId: string;
  deviceName: string;
  volumePercent: number;
  error?: string;
}

export interface HiResDirectProbe {
  ok: boolean;
  brand: string;
  model: string;
  brandMatched: boolean;
  modelMatched: boolean;
  policyFiles: string[];
  directOutputs: Array<{
    name: string;
    flags: string;
    samplingRates: number[];
    formats: string[];
    isDirect: boolean;
  }>;
  supportedRates: number[];
  error?: string;
}

export interface SacdListResult {
  ok: boolean;
  disc?: SacdDiscInfo;
  error?: string;
}

export interface SacdExtractResult {
  ok: boolean;
  fileUri: string;
  title: string;
  durationSec: number;
  error?: string;
}

/** Generic ok/error result for v2.6 setters. */
export interface NativeOkResult {
  ok: boolean;
  error?: string;
}

export interface EchoPlayerPluginInterface {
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
    resolvedAtMs?: number;
    songId?: string;
    hash?: string;
    albumId?: string;
    mixSongId?: number;
    cueStartMs?: number;
    cueEndMs?: number;
  }): Promise<void>;
  crossfadeToTrack(options: {
    url: string;
    headers?: Record<string, string>;
    metadata: PlayerTrackMetadata;
    autoPlay?: boolean;
    trackSeq: number;
    cacheKey?: string;
    queueIndex?: number;
    fadeDurationMs?: number;
    variantId?: string;
    audioTrackIndex?: number;
    resolvedAtMs?: number;
    songId?: string;
    hash?: string;
    albumId?: string;
    mixSongId?: number;
    cueStartMs?: number;
    cueEndMs?: number;
  }): Promise<void>;
  syncUpcomingTracks(options: { tracks: UpcomingNativeTrack[] }): Promise<void>;
  syncNativePlaybackContext(options: NativePlaybackContextPayload): Promise<void>;
  syncFullQueueCatalog(options: { tracks: NativeCatalogTrackPayload[]; currentIndex: number }): Promise<void>;
  syncCarBrowseCollections(options: {
    favorites: NativeCatalogTrackPayload[];
    localTracks: NativeCatalogTrackPayload[];
  }): Promise<void>;
  drainNativeAppendedFmTracks(): Promise<{ tracks: NativeCatalogTrackPayload[] }>;
  prepareNext(options: {
    url: string;
    headers?: Record<string, string>;
    metadata: PlayerTrackMetadata;
    cacheKey?: string;
    queueIndex?: number;
  }): Promise<void>;
  clearNext(): Promise<void>;
  play(): Promise<void>;
  pause(): Promise<void>;
  fadeOutAndPause(options: { durationMs?: number }): Promise<void>;
  setSleepTimer(options: { mode: string; durationMs: number }): Promise<void>;
  clearSleepTimer(): Promise<void>;
  getSleepTimerState(): Promise<{ mode: string; remainingMs: number }>;
  stop(): Promise<void>;
  seek(options: { positionMs: number }): Promise<void>;
  setVolume(options: { volume: number }): Promise<void>;
  setSpeed(options: { speed: number }): Promise<void>;
  setRepeatOne(options: { enabled: boolean }): Promise<void>;
  setFavoriteState(options: { favorite: boolean }): Promise<void>;
  setPlayModeState(options: { mode: string }): Promise<void>;
  setPlaybackPolicy(options: { autoSkipUnplayable: boolean; localOfflineMode: boolean }): Promise<void>;
  setLiveLyric(options: { line: string }): Promise<void>;
  setNativeLiveLyricSyncEnabled(options: { enabled: boolean }): Promise<void>;
  setDesktopLyricsLines(options: { current: string; next: string; translation?: string }): Promise<void>;
  setDesktopLyricsTimeline(options: {
    lines: Array<{
      startMs: number;
      endMs?: number;
      text: string;
      translation?: string;
      phonetic?: string;
      words?: Array<{ startMs: number; endMs: number; text: string }>;
    }>;
    offsetMs?: number;
    showTranslation?: boolean;
  }): Promise<void>;
  setEqPreset(options: { preset: EqPresetId }): Promise<void>;
  setEqBands(options: { bands: number[] }): Promise<void>;
  applySpatialEffect(options: {
    id: string;
    name: string;
    source: string;
    url?: string;
    urls?: string[];
    wetMix?: number;
  }): Promise<{ ok: boolean; id?: string; name?: string; error?: string }>;
  setSpatialEffectWetMix(options: { wetMix: number }): Promise<void>;
  clearSpatialEffect(): Promise<void>;
  listLocalSpatialEffects(): Promise<{ items: LocalSpatialEffectItem[] }>;
  deleteLocalSpatialEffect(options: { id: string }): Promise<{ ok: boolean }>;
  importLocalSpatialEffect(): Promise<ImportedSpatialEffectResult>;
  setOutputGainDb(options: { gainDb: number }): Promise<void>;
  setSpectrumTapEnabled(options: { enabled: boolean }): Promise<void>;
  setVocalRemovalConfig(options: VocalRemovalConfigPayload): Promise<void>;
  getTrackVariantStatus(): Promise<TrackVariantStatus>;
  swapTrackVariantStream(options: {
    url: string;
    headers?: Record<string, string>;
    variantId: string;
    audioTrackIndex?: number;
  }): Promise<{ ok: boolean; error?: string }>;
  selectVariantAudioTrack(options: { audioTrackIndex: number; variantId?: string }): Promise<{ ok: boolean }>;
  restoreOriginalTrackStream(): Promise<{ ok: boolean }>;
  setTransitionConfig(options: TransitionConfigPayload): Promise<void>;
  setTransitionFadeMs(options: { fadeMs: number }): Promise<void>;
  setLoudnessConfig(options: { enabled: boolean; targetLufs: number }): Promise<LoudnessStatsEvent>;
  getLoudnessStats(): Promise<LoudnessStatsEvent>;
  getAudioSpec(): Promise<AudioStreamSpecEvent | null>;
  getTrackAcousticProfile(options?: { trackKey?: string }): Promise<TrackAcousticProfileResult>;
  setVolumeLeveling(options: { enabled: boolean }): Promise<void>;
  updateMetadata(options: PlayerTrackMetadata): Promise<void>;
  getAudioCacheStats(): Promise<AudioCacheStats>;
  setAudioCacheMaxMb(options: { maxMb: number }): Promise<AudioCacheStats>;
  isTrackCached(options: { cacheKey: string }): Promise<{ cached: boolean }>;
  removeCachedTrack(options: { cacheKey: string }): Promise<{ removed: boolean }>;
  clearAudioCache(): Promise<{ cleared: boolean }>;
  getState(): Promise<PlayerStateSnapshot>;
  getPlaybackDiagnostics(): Promise<PlaybackDiagnosticsReport>;
  clearPlaybackDiagnostics(): Promise<{ cleared: boolean }>;
  setParametricEq(options: { preset: ParametricEqPreset }): Promise<{ ok: boolean; bandCount?: number; error?: string }>;
  setCompressorConfig(options: CompressorConfig): Promise<NativeOkResult>;
  setReverbPreset(options: { presetId: ReverbPresetId; wetMix: number }): Promise<NativeOkResult>;
  setPitchRatio(options: { ratio: number }): Promise<NativeOkResult>;
  setReverseEnabled(options: { enabled: boolean }): Promise<NativeOkResult>;
  setOutputMode(options: { mode: OutputMode }): Promise<NativeOkResult>;
  setDitherEnabled(options: { enabled: boolean }): Promise<NativeOkResult>;
  setLyricDisplayModes(options: LyricDisplayModes): Promise<NativeOkResult>;
  getSignalPath(): Promise<SignalPathSnapshot>;
  getUsbAudioState(): Promise<UsbAudioState>;
  requestUsbAudioPermission(): Promise<UsbAudioState>;
  setUsbAudioConfig(options: UsbAudioConfig): Promise<UsbAudioState>;
  setV27Config(options: { config: V27Settings }): Promise<NativeOkResult>;
  speakTts(options: {
    text: string;
    volumePercent: number;
    voiceName: string;
    ducking: boolean;
  }): Promise<NativeOkResult>;
  listTtsVoices(): Promise<{ ok: boolean; voices: string[]; error?: string }>;
  getStreamStats(): Promise<StreamStatsSnapshot>;
  discoverUpnpServers(options: {
    timeoutMs: number;
  }): Promise<{ ok: boolean; servers: UpnpServerInfo[]; error?: string }>;
  setV28Config(options: { config: V28Settings }): Promise<NativeOkResult>;
  browseSmb(options: { config: V28Settings['smb']; path: string }): Promise<V28RemoteBrowseResult>;
  browseFtp(options: { config: V28Settings['ftp']; path: string }): Promise<V28RemoteBrowseResult>;
  startUpnpRenderer(options: {
    serviceName: string;
    shareLibrary: boolean;
    library: Array<{
      title: string;
      artist: string;
      album: string;
      path: string;
      durationSec: number;
    }>;
  }): Promise<UpnpRendererState>;
  stopUpnpRenderer(): Promise<UpnpRendererState>;
  getUpnpRendererState(): Promise<UpnpRendererState>;
  castProcessedToUpnp(options: {
    rendererId: string;
    rendererName: string;
    avTransportControlUrl: string;
    sourceMode: string;
    format: string;
    forceDsdAsPcm: boolean;
    sampleRateCapHz: number;
    title: string;
    artist: string;
    album: string;
    durationMs: number;
    originalFilePath: string;
    originalMimeType: string;
  }): Promise<NativeOkResult & { streamUrl?: string }>;
  stopProcessedCast(): Promise<NativeOkResult>;
  discoverChromecast(): Promise<{
    ok: boolean;
    devices: ChromecastDeviceInfo[];
    error?: string;
  }>;
  startChromecast(options: {
    deviceId: string;
    sampleRateCapHz: number;
    useProcessedAudio: boolean;
    format: string;
    title: string;
    artist: string;
    album: string;
    durationMs: number;
    originalFilePath: string;
    originalMimeType: string;
  }): Promise<ChromecastState>;
  stopChromecast(): Promise<ChromecastState>;
  setChromecastVolume(options: { volumePercent: number }): Promise<ChromecastState>;
  getChromecastState(): Promise<ChromecastState>;
  probeHiResDirect(): Promise<HiResDirectProbe>;
  listSacdTracks(options: { path: string }): Promise<SacdListResult>;
  extractSacdTrack(options: {
    path: string;
    areaIndex: number;
    trackNumber: number;
  }): Promise<SacdExtractResult>;
  pickSacdIso(): Promise<{ ok: boolean; path: string; error?: string }>;
  checkRecordAudioPermission(): Promise<{ granted: boolean }>;
  requestRecordAudioPermission(): Promise<{ granted: boolean }>;
  getCurrentOutputDevice(): Promise<CurrentOutputDevice>;
  addListener(eventName: 'timeUpdate', listener: (ev: PlayerTimeEvent) => void): Promise<PluginListenerHandle>;
  addListener(eventName: 'stateChange', listener: (ev: PlayerStateEvent) => void): Promise<PluginListenerHandle>;
  addListener(eventName: 'playerError', listener: (ev: PlayerErrorEvent) => void): Promise<PluginListenerHandle>;
  addListener(eventName: 'mediaCommand', listener: (ev: MediaCommandEvent) => void): Promise<PluginListenerHandle>;
  addListener(
    eventName: 'trackAutoAdvanced',
    listener: (ev: TrackAutoAdvancedEvent) => void,
  ): Promise<PluginListenerHandle>;
  addListener(
    eventName: 'audioSpec',
    listener: (ev: AudioStreamSpecEvent) => void,
  ): Promise<PluginListenerHandle>;
  addListener(
    eventName: 'playbackRecovery',
    listener: (ev: PlaybackRecoveryEvent) => void,
  ): Promise<PluginListenerHandle>;
  addListener(
    eventName: 'loudnessStats',
    listener: (ev: LoudnessStatsEvent) => void,
  ): Promise<PluginListenerHandle>;
  addListener(
    eventName: 'spectrumUpdate',
    listener: (ev: SpectrumUpdateEvent) => void,
  ): Promise<PluginListenerHandle>;
  addListener(
    eventName: 'sleepTimerEnded',
    listener: (ev: { mode: string }) => void,
  ): Promise<PluginListenerHandle>;
  addListener(
    eventName: 'outputDeviceChanged',
    listener: (ev: OutputDeviceChangedEvent) => void,
  ): Promise<PluginListenerHandle>;
}

const EchoPlayerNative = registerPlugin<EchoPlayerPluginInterface>('EchoPlayer');

// Lightweight HTMLAudio fallback for browser preview & tests
class WebAudioFallback {
  private audio: HTMLAudioElement | null = typeof Audio !== 'undefined' ? new Audio() : null;
  private trackSeq = 0;
  private timeTimer: ReturnType<typeof setInterval> | null = null;
  private listeners = {
    timeUpdate: new Set<(ev: PlayerTimeEvent) => void>(),
    stateChange: new Set<(ev: PlayerStateEvent) => void>(),
    playerError: new Set<(ev: PlayerErrorEvent) => void>(),
    mediaCommand: new Set<(ev: MediaCommandEvent) => void>(),
  };

  constructor() {
    if (!this.audio) return;
    this.audio.preload = 'auto';
    this.audio.addEventListener('play', () => this.emitState(false));
    this.audio.addEventListener('pause', () => this.emitState(false));
    this.audio.addEventListener('waiting', () => this.emitState(false));
    this.audio.addEventListener('playing', () => this.emitState(false));
    this.audio.addEventListener('ended', () => {
      if (this.audio?.loop) return;
      this.emitState(true);
    });
    this.audio.addEventListener('error', () => {
      const ev: PlayerErrorEvent = {
        code: 'WEB_AUDIO_ERROR',
        message: this.audio?.error?.message || '音訊載入失敗',
        trackSeq: this.trackSeq,
      };
      this.listeners.playerError.forEach((fn) => fn(ev));
    });
    this.timeTimer = setInterval(() => {
      if (!this.audio || this.audio.paused) return;
      this.emitTime();
    }, 250);
  }

  private emitTime() {
    if (!this.audio) return;
    const ev: PlayerTimeEvent = {
      currentTimeMs: Math.round((this.audio.currentTime || 0) * 1000),
      durationMs: Math.round((Number.isFinite(this.audio.duration) ? this.audio.duration : 0) * 1000),
      isPlaying: !this.audio.paused,
      trackSeq: this.trackSeq,
      sampledAt: Date.now(),
      energy: !this.audio.paused ? 0.36 : 0,
    };
    this.listeners.timeUpdate.forEach((fn) => fn(ev));
  }

  private emitState(ended: boolean) {
    if (!this.audio) return;
    const ev: PlayerStateEvent = {
      isPlaying: !this.audio.paused && !ended,
      isBuffering: this.audio.readyState < 3 && !this.audio.paused,
      ended,
      trackSeq: this.trackSeq,
    };
    this.listeners.stateChange.forEach((fn) => fn(ev));
  }

  async load(options: {
    url: string;
    metadata: PlayerTrackMetadata;
    autoPlay?: boolean;
    trackSeq: number;
    startPositionMs?: number;
  }) {
    this.trackSeq = options.trackSeq;
    if (!this.audio) return;
    this.audio.src = options.url;
    this.audio.load();
    if (options.startPositionMs && options.startPositionMs > 0) {
      try {
        this.audio.currentTime = options.startPositionMs / 1000;
      } catch {
        // fallback once metadata loads
      }
    }
    this.updateMediaSession(options.metadata);
    if (options.autoPlay !== false) {
      await this.audio.play().catch(() => {});
    }
  }

  private updateMediaSession(meta: PlayerTrackMetadata) {
    if (typeof navigator === 'undefined' || !('mediaSession' in navigator)) return;
    try {
      navigator.mediaSession.metadata = new MediaMetadata({
        title: meta.title,
        artist: meta.artist,
        album: meta.album,
        artwork: meta.coverUrl ? [{ src: meta.coverUrl, sizes: '512x512', type: 'image/jpeg' }] : [],
      });
      navigator.mediaSession.setActionHandler('play', () =>
        this.listeners.mediaCommand.forEach((fn) => fn({ command: 'play' })),
      );
      navigator.mediaSession.setActionHandler('pause', () =>
        this.listeners.mediaCommand.forEach((fn) => fn({ command: 'pause' })),
      );
      navigator.mediaSession.setActionHandler('nexttrack', () =>
        this.listeners.mediaCommand.forEach((fn) => fn({ command: 'next' })),
      );
      navigator.mediaSession.setActionHandler('previoustrack', () =>
        this.listeners.mediaCommand.forEach((fn) => fn({ command: 'previous' })),
      );
    } catch {
      // ignore unsupported mediaSession
    }
  }

  async play() {
    await this.audio?.play().catch(() => {});
  }

  async pause() {
    this.audio?.pause();
  }

  async fadeOutAndPause(durationMs = 3000) {
    if (!this.audio) return;
    const startVol = this.audio.volume;
    const steps = 12;
    const interval = Math.max(20, Math.round(durationMs / steps));
    for (let i = 1; i <= steps; i += 1) {
      await new Promise((r) => setTimeout(r, interval));
      if (!this.audio) return;
      this.audio.volume = Math.max(0, startVol * (1 - i / steps));
    }
    this.audio.pause();
    this.audio.volume = startVol;
  }

  async stop() {
    if (!this.audio) return;
    this.audio.pause();
    this.audio.currentTime = 0;
  }

  async seek(positionMs: number) {
    if (!this.audio) return;
    this.audio.currentTime = Math.max(0, positionMs / 1000);
    this.emitTime();
  }

  async setVolume(volume: number) {
    if (!this.audio) return;
    this.audio.volume = Math.max(0, Math.min(1, volume));
  }

  async setSpeed(speed: number) {
    if (!this.audio) return;
    this.audio.playbackRate = Math.max(0.5, Math.min(2.0, speed));
  }

  async setRepeatOne(enabled: boolean) {
    if (!this.audio) return;
    this.audio.loop = enabled;
  }

  async updateMetadata(meta: PlayerTrackMetadata) {
    this.updateMediaSession(meta);
  }

  async getState(): Promise<PlayerStateSnapshot> {
    return {
      isPlaying: Boolean(this.audio && !this.audio.paused),
      isBuffering: false,
      currentTimeMs: Math.round((this.audio?.currentTime || 0) * 1000),
      durationMs: Math.round((Number.isFinite(this.audio?.duration) ? this.audio!.duration : 0) * 1000),
      volume: this.audio?.volume ?? 1,
      speed: this.audio?.playbackRate ?? 1,
      repeatOne: Boolean(this.audio?.loop),
      trackSeq: this.trackSeq,
    };
  }

  on<K extends keyof WebAudioFallback['listeners']>(
    event: K,
    cb: WebAudioFallback['listeners'][K] extends Set<infer T> ? T : never,
  ): () => void {
    const set = this.listeners[event] as Set<unknown>;
    set.add(cb);
    return () => set.delete(cb);
  }
}

let webFallback: WebAudioFallback | null = null;
function getWebFallback() {
  if (!webFallback) webFallback = new WebAudioFallback();
  return webFallback;
}

function withBridgeTimeout<T>(promise: Promise<T>, timeoutMs: number, errorMessage: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  return Promise.race<T>([
    promise,
    new Promise<T>((_, reject) => {
      timer = setTimeout(() => reject(new Error(errorMessage)), timeoutMs);
    }),
  ]).finally(() => {
    if (timer !== null) clearTimeout(timer);
  });
}

const V26_UNSUPPORTED_ERROR = '此功能僅支援 Android 原生播放器';

function emptyUsbAudioState(error?: string): UsbAudioState {
  return {
    ok: false,
    error,
    enabled: false,
    deviceName: '',
    productName: '',
    isUac2: false,
    hasPermission: false,
    streaming: false,
    sampleRate: 0,
    channels: 0,
    bitResolution: 0,
    subslotBytes: 0,
    altSetting: -1,
    feedbackEndpoint: -1,
    volumeMode: 'digital',
    hardwareVolumeDb: null,
    digitalVolumePercent: 70,
    submittedFrames: 0,
    queuedFrames: 0,
    underrunFrames: 0,
    errorCount: 0,
    feedbackFramesPerPacket: 0,
    lastError: '',
    devices: [],
  };
}

function clampFinite(value: number, min: number, max: number, fallback: number): number {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

let lastDesktopTransitionMode: TransitionConfigPayload['mode'] = 'rhythm';
let lastDesktopTargetLufs = -11;

export const echoPlayer = {
  async load(options: Parameters<EchoPlayerPluginInterface['load']>[0]) {
    if (isDesktopRuntime()) {
      return withBridgeTimeout(tauriPlayerBridge.load(options), 12000, '播放器載入超時，請重試');
    }
    if (Capacitor.isNativePlatform()) {
      return withBridgeTimeout(EchoPlayerNative.load(options), 12000, '播放器載入超時，請重試');
    }
    return getWebFallback().load(options);
  },
  async syncUpcomingTracks(tracks: UpcomingNativeTrack[]) {
    if (isDesktopRuntime()) {
      return tauriPlayerBridge.syncUpcomingTracks(tracks).catch(() => {});
    }
    if (Capacitor.isNativePlatform()) {
      return EchoPlayerNative.syncUpcomingTracks({ tracks }).catch(() => {});
    }
  },
  async syncNativePlaybackContext(payload: NativePlaybackContextPayload) {
    if (Capacitor.isNativePlatform()) {
      return EchoPlayerNative.syncNativePlaybackContext(payload).catch(() => {});
    }
  },
  async syncFullQueueCatalog(tracks: NativeCatalogTrackPayload[], currentIndex: number) {
    if (Capacitor.isNativePlatform()) {
      return EchoPlayerNative.syncFullQueueCatalog({ tracks, currentIndex }).catch(() => {});
    }
  },
  async syncCarBrowseCollections(
    favorites: NativeCatalogTrackPayload[],
    localTracks: NativeCatalogTrackPayload[],
  ) {
    if (Capacitor.isNativePlatform()) {
      return EchoPlayerNative.syncCarBrowseCollections({ favorites, localTracks }).catch(() => {});
    }
  },
  async drainNativeAppendedFmTracks(): Promise<NativeCatalogTrackPayload[]> {
    if (Capacitor.isNativePlatform()) {
      const res = await EchoPlayerNative.drainNativeAppendedFmTracks().catch(() => ({ tracks: [] }));
      return Array.isArray(res?.tracks) ? res.tracks : [];
    }
    return [];
  },
  async prepareNext(options: Parameters<EchoPlayerPluginInterface['prepareNext']>[0]) {
    if (Capacitor.isNativePlatform()) return EchoPlayerNative.prepareNext(options);
  },
  async clearNext() {
    if (isDesktopRuntime()) return tauriPlayerBridge.clearNext().catch(() => {});
    if (Capacitor.isNativePlatform()) return EchoPlayerNative.clearNext();
  },
  async play() {
    if (isDesktopRuntime()) return tauriPlayerBridge.play();
    if (Capacitor.isNativePlatform()) return EchoPlayerNative.play();
    return getWebFallback().play();
  },
  async pause() {
    if (isDesktopRuntime()) return tauriPlayerBridge.pause();
    if (Capacitor.isNativePlatform()) return EchoPlayerNative.pause();
    return getWebFallback().pause();
  },
  async fadeOutAndPause(durationMs = 3000) {
    if (isDesktopRuntime()) return tauriPlayerBridge.fadeOutAndPause(durationMs);
    if (Capacitor.isNativePlatform()) return EchoPlayerNative.fadeOutAndPause({ durationMs });
    return getWebFallback().fadeOutAndPause(durationMs);
  },
  async setSleepTimer(mode: 'off' | 'track' | 'countdown', durationMs = 0) {
    if (Capacitor.isNativePlatform()) {
      return EchoPlayerNative.setSleepTimer({ mode, durationMs }).catch(() => {});
    }
  },
  async clearSleepTimer() {
    if (Capacitor.isNativePlatform()) {
      return EchoPlayerNative.clearSleepTimer().catch(() => {});
    }
  },
  async getSleepTimerState(): Promise<{ mode: string; remainingMs: number }> {
    if (Capacitor.isNativePlatform()) {
      return EchoPlayerNative.getSleepTimerState().catch(() => ({ mode: 'off', remainingMs: 0 }));
    }
    return { mode: 'off', remainingMs: 0 };
  },
  async stop() {
    if (isDesktopRuntime()) return tauriPlayerBridge.stop();
    if (Capacitor.isNativePlatform()) return EchoPlayerNative.stop();
    return getWebFallback().stop();
  },
  async seek(positionMs: number) {
    if (isDesktopRuntime()) return tauriPlayerBridge.seek(positionMs);
    if (Capacitor.isNativePlatform()) return EchoPlayerNative.seek({ positionMs });
    return getWebFallback().seek(positionMs);
  },
  async setVolume(volume: number) {
    if (isDesktopRuntime()) return tauriPlayerBridge.setVolume(volume);
    if (Capacitor.isNativePlatform()) return EchoPlayerNative.setVolume({ volume });
    return getWebFallback().setVolume(volume);
  },
  async setSpeed(speed: number) {
    if (isDesktopRuntime()) return tauriPlayerBridge.setSpeed(speed);
    if (Capacitor.isNativePlatform()) return EchoPlayerNative.setSpeed({ speed });
    return getWebFallback().setSpeed(speed);
  },
  async setRepeatOne(enabled: boolean) {
    if (isDesktopRuntime()) return tauriPlayerBridge.setRepeatOne(enabled);
    if (Capacitor.isNativePlatform()) return EchoPlayerNative.setRepeatOne({ enabled });
    return getWebFallback().setRepeatOne(enabled);
  },
  async setFavoriteState(favorite: boolean) {
    if (Capacitor.isNativePlatform()) return EchoPlayerNative.setFavoriteState({ favorite }).catch(() => {});
  },
  async setPlayModeState(mode: string) {
    if (Capacitor.isNativePlatform()) return EchoPlayerNative.setPlayModeState({ mode }).catch(() => {});
  },
  async setPlaybackPolicy(policy: { autoSkipUnplayable: boolean; localOfflineMode: boolean }) {
    if (Capacitor.isNativePlatform()) {
      return EchoPlayerNative.setPlaybackPolicy({
        autoSkipUnplayable: Boolean(policy.autoSkipUnplayable),
        localOfflineMode: Boolean(policy.localOfflineMode),
      }).catch(() => {});
    }
  },
  async setLiveLyric(line: string) {
    if (Capacitor.isNativePlatform()) return EchoPlayerNative.setLiveLyric({ line }).catch(() => {});
  },
  async setNativeLiveLyricSyncEnabled(enabled: boolean) {
    if (Capacitor.isNativePlatform()) {
      return EchoPlayerNative.setNativeLiveLyricSyncEnabled({ enabled: Boolean(enabled) }).catch(() => {});
    }
  },
  async setDesktopLyricsLines(current: string, next: string, translation = '') {
    if (Capacitor.isNativePlatform()) {
      return EchoPlayerNative.setDesktopLyricsLines({ current, next, translation }).catch(() => {});
    }
  },
  async setDesktopLyricsTimeline(
    lines: Array<{
      startMs: number;
      endMs?: number;
      text: string;
      translation?: string;
      phonetic?: string;
      words?: Array<{ startMs: number; endMs: number; text: string }>;
    }>,
    offsetMs = 0,
    showTranslation = true,
  ) {
    if (Capacitor.isNativePlatform()) {
      return EchoPlayerNative.setDesktopLyricsTimeline({ lines, offsetMs, showTranslation }).catch(() => {});
    }
  },
  async setEqPreset(preset: EqPresetId) {
    if (isDesktopRuntime()) return tauriPlayerBridge.setEqPreset(preset).catch(() => {});
    if (Capacitor.isNativePlatform()) return EchoPlayerNative.setEqPreset({ preset }).catch(() => {});
  },
  async setEqBands(bands: number[]) {
    const clean = Array.from({ length: EQ_BAND_FREQUENCIES.length }, (_, idx) => {
      const val = Number(bands?.[idx] ?? 0);
      if (!Number.isFinite(val)) return 0;
      return Math.max(-12, Math.min(12, Math.round(val * 10) / 10));
    });
    if (isDesktopRuntime()) {
      return tauriPlayerBridge.setEqBands(clean).catch(() => {});
    }
    if (Capacitor.isNativePlatform()) {
      return EchoPlayerNative.setEqBands({ bands: clean }).catch(() => {});
    }
  },
  async applySpatialEffect(options: {
    id: string;
    name: string;
    source: 'artist' | 'headphone' | 'market' | 'local';
    url?: string;
    urls?: string[];
    wetMix?: number;
  }): Promise<{ ok: boolean; id?: string; name?: string; error?: string }> {
    const wetMix = Math.max(0, Math.min(1, Number(options.wetMix ?? 1)));
    if (isDesktopRuntime()) {
      const candidates = [
        ...(options.url ? [options.url] : []),
        ...(Array.isArray(options.urls) ? options.urls : []),
        ...(options.source === 'local' ? [options.id] : []),
      ].filter(Boolean);
      let lastErr = '空間音效脈衝地址不可用';
      for (const candidate of candidates) {
        try {
          const res = await withBridgeTimeout(
            tauriPlayerBridge.applySpatialEffect({
              id: options.id,
              name: options.name,
              urlOrPath: candidate,
              wetMix,
            }),
            22000,
            '空間音效脈衝載入超時，請檢查網路後重試',
          );
          if (res?.ok) {
            return { ok: true, id: res.activeId || options.id, name: res.activeName || options.name };
          }
        } catch (err: any) {
          lastErr = err?.message || String(err || lastErr);
        }
      }
      return { ok: false, error: lastErr };
    }
    if (Capacitor.isNativePlatform()) {
      return withBridgeTimeout(
        EchoPlayerNative.applySpatialEffect({ ...options, wetMix }),
        22000,
        '空間音效載入超時，請檢查網路後重試',
      ).catch((err: any) => ({
        ok: false,
        error: err?.message || '空間音效載入失敗',
      }));
    }
    return { ok: true, id: options.id, name: options.name };
  },
  async setSpatialEffectWetMix(wetMix: number) {
    const clean = Math.max(0, Math.min(1, Number(wetMix ?? 1)));
    if (isDesktopRuntime()) {
      return tauriPlayerBridge.setSpatialWetMix(clean).catch(() => {});
    }
    if (Capacitor.isNativePlatform()) {
      return EchoPlayerNative.setSpatialEffectWetMix({ wetMix: clean }).catch(() => {});
    }
  },
  async clearSpatialEffect() {
    if (isDesktopRuntime()) {
      return tauriPlayerBridge.clearSpatialEffect().catch(() => {});
    }
    if (Capacitor.isNativePlatform()) {
      return EchoPlayerNative.clearSpatialEffect().catch(() => {});
    }
  },
  async listLocalSpatialEffects(): Promise<LocalSpatialEffectItem[]> {
    if (isDesktopRuntime()) {
      const items = await tauriPlayerBridge.listLocalSpatialEffects().catch(() => []);
      return items.map((it) => ({
        id: it.id,
        name: it.name,
        source: 'local',
        sizeBytes: it.sizeBytes,
        addedAt: Date.now(),
      }));
    }
    if (Capacitor.isNativePlatform()) {
      const res = await EchoPlayerNative.listLocalSpatialEffects().catch(() => ({ items: [] }));
      return Array.isArray(res?.items) ? res.items : [];
    }
    return [];
  },
  async deleteLocalSpatialEffect(id: string): Promise<boolean> {
    if (!id) return false;
    if (isDesktopRuntime()) {
      return tauriPlayerBridge.deleteLocalSpatialEffect(id).catch(() => false);
    }
    if (Capacitor.isNativePlatform()) {
      const res = await EchoPlayerNative.deleteLocalSpatialEffect({ id }).catch(() => ({ ok: false }));
      return Boolean(res?.ok);
    }
    return true;
  },
  async importLocalSpatialEffect(): Promise<ImportedSpatialEffectResult> {
    if (isDesktopRuntime()) {
      try {
        const entry = await tauriPlayerBridge.importLocalSpatialEffect();
        if (!entry) {
          return { ok: false, cancelled: true };
        }
        return {
          ok: true,
          cancelled: false,
          id: entry.id,
          name: entry.name,
          source: 'local',
          sizeBytes: entry.sizeBytes,
          addedAt: Date.now(),
        };
      } catch (err: any) {
        return {
          ok: false,
          cancelled: false,
          error: err?.message || '匯入 .irs/.wav 脈衝檔案失敗',
        };
      }
    }
    if (Capacitor.isNativePlatform()) {
      return EchoPlayerNative.importLocalSpatialEffect().catch((err: any) => ({
        ok: false,
        cancelled: false,
        error: err?.message || '匯入失敗',
      }));
    }
    return { ok: false, cancelled: false, error: '當前環境不支援本地匯入 .irs/.wav 脈衝檔案' };
  },
  async setVocalRemovalConfig(options: VocalRemovalConfigPayload) {
    if (Capacitor.isNativePlatform()) return EchoPlayerNative.setVocalRemovalConfig(options).catch(() => {});
  },
  async crossfadeToTrack(options: Parameters<EchoPlayerPluginInterface['crossfadeToTrack']>[0]) {
    if (isDesktopRuntime()) {
      return withBridgeTimeout(tauriPlayerBridge.crossfadeLoad(options), 12000, '切換曲目超時，請重試');
    }
    if (Capacitor.isNativePlatform()) {
      return withBridgeTimeout(EchoPlayerNative.crossfadeToTrack(options), 12000, '切換曲目超時，請重試');
    }
    return getWebFallback().load(options);
  },
  async setTransitionConfig(options: TransitionConfigPayload) {
    lastDesktopTransitionMode = options.mode || lastDesktopTransitionMode;
    if (isDesktopRuntime()) {
      return tauriPlayerBridge.setTransitionConfig(options.mode, options.durationMs).catch(() => {});
    }
    if (Capacitor.isNativePlatform()) return EchoPlayerNative.setTransitionConfig(options).catch(() => {});
  },
  async setTransitionFadeMs(fadeMs: number) {
    if (isDesktopRuntime()) {
      return tauriPlayerBridge.setTransitionConfig(lastDesktopTransitionMode, fadeMs).catch(() => {});
    }
    if (Capacitor.isNativePlatform()) return EchoPlayerNative.setTransitionFadeMs({ fadeMs }).catch(() => {});
  },
  async setLoudnessConfig(options: { enabled: boolean; targetLufs: number }): Promise<LoudnessStatsEvent> {
    if (Number.isFinite(options.targetLufs)) {
      lastDesktopTargetLufs = options.targetLufs;
    }
    if (isDesktopRuntime()) {
      await tauriPlayerBridge.setLoudnessConfig(options.enabled, options.targetLufs).catch(() => {});
      const st = await tauriPlayerBridge.getLoudnessStats().catch(() => ({
        enabled: options.enabled,
        targetLufs: options.targetLufs,
        measuredLufs: options.targetLufs,
        appliedGainDb: 0,
      }));
      return {
        measuredLufs: st.measuredLufs,
        targetLufs: st.targetLufs,
        appliedGainDb: st.appliedGainDb,
        integratedLufs: st.measuredLufs,
        levelingEnabled: st.enabled,
      };
    }
    if (Capacitor.isNativePlatform()) {
      return EchoPlayerNative.setLoudnessConfig(options).catch(() => ({
        measuredLufs: options.targetLufs,
        targetLufs: options.targetLufs,
        appliedGainDb: 0,
        integratedLufs: -70,
        levelingEnabled: options.enabled,
      }));
    }
    return {
      measuredLufs: options.targetLufs,
      targetLufs: options.targetLufs,
      appliedGainDb: 0,
      integratedLufs: -70,
      levelingEnabled: options.enabled,
    };
  },
  async getLoudnessStats(): Promise<LoudnessStatsEvent> {
    if (isDesktopRuntime()) {
      const st = await tauriPlayerBridge.getLoudnessStats().catch(() => ({
        enabled: false,
        targetLufs: -14,
        measuredLufs: -14,
        appliedGainDb: 0,
      }));
      return {
        measuredLufs: st.measuredLufs,
        targetLufs: st.targetLufs,
        appliedGainDb: st.appliedGainDb,
        integratedLufs: st.measuredLufs,
        levelingEnabled: st.enabled,
      };
    }
    if (Capacitor.isNativePlatform()) {
      return EchoPlayerNative.getLoudnessStats().catch(() => ({
        measuredLufs: -14,
        targetLufs: -14,
        appliedGainDb: 0,
        integratedLufs: -70,
        levelingEnabled: false,
      }));
    }
    return {
      measuredLufs: -14,
      targetLufs: -14,
      appliedGainDb: 0,
      integratedLufs: -70,
      levelingEnabled: false,
    };
  },
  async setVolumeLeveling(enabled: boolean) {
    if (isDesktopRuntime()) {
      return tauriPlayerBridge.setLoudnessConfig(enabled, lastDesktopTargetLufs).catch(() => {});
    }
    if (Capacitor.isNativePlatform()) return EchoPlayerNative.setVolumeLeveling({ enabled }).catch(() => {});
  },
  async getAudioSpec(): Promise<AudioStreamSpecEvent | null> {
    if (isDesktopRuntime()) {
      return tauriPlayerBridge.getAudioSpec().catch(() => null);
    }
    if (Capacitor.isNativePlatform()) {
      const res = await EchoPlayerNative.getAudioSpec().catch(() => null);
      return res && res.codec ? res : null;
    }
    return null;
  },
  async updateMetadata(metadata: PlayerTrackMetadata) {
    if (isDesktopRuntime()) return tauriPlayerBridge.updateMetadata(metadata).catch(() => {});
    if (Capacitor.isNativePlatform()) return EchoPlayerNative.updateMetadata(metadata);
    return getWebFallback().updateMetadata(metadata);
  },
  async getAudioCacheStats(): Promise<AudioCacheStats> {
    if (isDesktopRuntime()) {
      return tauriPlayerBridge.getAudioCacheStats().catch(() => ({
        usedBytes: 0,
        maxBytes: 2048 * 1024 * 1024,
        maxMb: 2048,
      }));
    }
    if (Capacitor.isNativePlatform()) {
      return EchoPlayerNative.getAudioCacheStats().catch(() => ({
        usedBytes: 0,
        maxBytes: 2048 * 1024 * 1024,
        maxMb: 2048,
      }));
    }
    return { usedBytes: 0, maxBytes: 2048 * 1024 * 1024, maxMb: 2048 };
  },
  async setAudioCacheMaxMb(maxMb: number): Promise<AudioCacheStats> {
    const clean = maxMb === 0 || maxMb === 500 || maxMb === 1024 || maxMb === 2048 || maxMb === 4096 ? maxMb : 2048;
    const maxBytes = clean <= 0 ? 0 : clean * 1024 * 1024;
    if (isDesktopRuntime()) {
      return tauriPlayerBridge.setAudioCacheMaxMb(clean).catch(() => ({
        usedBytes: 0,
        maxBytes,
        maxMb: clean,
      }));
    }
    if (Capacitor.isNativePlatform()) {
      return EchoPlayerNative.setAudioCacheMaxMb({ maxMb: clean }).catch(() => ({
        usedBytes: 0,
        maxBytes,
        maxMb: clean,
      }));
    }
    return { usedBytes: 0, maxBytes, maxMb: clean };
  },
  async isTrackCached(cacheKey: string): Promise<boolean> {
    if (!cacheKey) return false;
    if (isDesktopRuntime()) {
      const res = await tauriPlayerBridge.isTrackCached(cacheKey).catch(() => ({ cached: false }));
      return Boolean(res?.cached);
    }
    if (!Capacitor.isNativePlatform()) return false;
    const res = await EchoPlayerNative.isTrackCached({ cacheKey }).catch(() => ({ cached: false }));
    return Boolean(res?.cached);
  },
  async removeCachedTrack(cacheKey: string): Promise<boolean> {
    if (!cacheKey) return false;
    if (isDesktopRuntime()) {
      const res = await tauriPlayerBridge.removeCachedTrack(cacheKey).catch(() => ({ removed: false }));
      return Boolean(res?.removed);
    }
    if (!Capacitor.isNativePlatform()) return false;
    const res = await EchoPlayerNative.removeCachedTrack({ cacheKey }).catch(() => ({ removed: false }));
    return Boolean(res?.removed);
  },
  async clearAudioCache(): Promise<boolean> {
    if (isDesktopRuntime()) {
      const res = await tauriPlayerBridge.clearAudioCache().catch(() => ({ cleared: false }));
      return Boolean(res?.cleared);
    }
    if (Capacitor.isNativePlatform()) {
      const res = await EchoPlayerNative.clearAudioCache().catch(() => ({ cleared: false }));
      return Boolean(res?.cleared);
    }
    return true;
  },
  async listAudioOutputDevices(): Promise<DesktopAudioOutputDevice[]> {
    if (isDesktopRuntime()) {
      return tauriPlayerBridge.listAudioDevices().catch(() => []);
    }
    return [];
  },
  async setAudioOutputDevice(deviceId: string): Promise<boolean> {
    if (isDesktopRuntime()) {
      const res = await tauriPlayerBridge.setAudioDevice(deviceId).catch(() => ({ ok: false }));
      return Boolean(res?.ok);
    }
    return false;
  },
  async getState(): Promise<PlayerStateSnapshot> {
    if (isDesktopRuntime()) return tauriPlayerBridge.getState();
    if (Capacitor.isNativePlatform()) return EchoPlayerNative.getState();
    return getWebFallback().getState();
  },
  async getPlaybackDiagnostics(): Promise<PlaybackDiagnosticsReport> {
    if (Capacitor.isNativePlatform()) {
      return EchoPlayerNative.getPlaybackDiagnostics().catch(() => ({
        events: [],
        processExits: [],
        formattedText: '',
        live: { isPlaying: false },
      }));
    }
    return {
      events: [],
      processExits: [],
      formattedText: '僅 Android 原生播放器支援記錄後臺保活診斷日誌',
      live: { isPlaying: false },
    };
  },
  async clearPlaybackDiagnostics(): Promise<boolean> {
    if (Capacitor.isNativePlatform()) {
      const res = await EchoPlayerNative.clearPlaybackDiagnostics().catch(() => ({ cleared: false }));
      return Boolean(res?.cleared);
    }
    return true;
  },
  async onTimeUpdate(cb: (ev: PlayerTimeEvent) => void): Promise<() => void> {
    if (isDesktopRuntime()) {
      return tauriPlayerBridge.onTimeUpdate(cb);
    }
    if (Capacitor.isNativePlatform()) {
      const h = await EchoPlayerNative.addListener('timeUpdate', cb);
      return () => void h.remove();
    }
    return getWebFallback().on('timeUpdate', cb);
  },
  async onStateChange(cb: (ev: PlayerStateEvent) => void): Promise<() => void> {
    if (isDesktopRuntime()) {
      return tauriPlayerBridge.onStateChange(cb);
    }
    if (Capacitor.isNativePlatform()) {
      const h = await EchoPlayerNative.addListener('stateChange', cb);
      return () => void h.remove();
    }
    return getWebFallback().on('stateChange', cb);
  },
  async onError(cb: (ev: PlayerErrorEvent) => void): Promise<() => void> {
    if (isDesktopRuntime()) {
      return tauriPlayerBridge.onError(cb);
    }
    if (Capacitor.isNativePlatform()) {
      const h = await EchoPlayerNative.addListener('playerError', cb);
      return () => void h.remove();
    }
    return getWebFallback().on('playerError', cb);
  },
  async onMediaCommand(cb: (ev: MediaCommandEvent) => void): Promise<() => void> {
    if (isDesktopRuntime()) {
      return tauriPlayerBridge.onMediaCommand(cb);
    }
    if (Capacitor.isNativePlatform()) {
      const h = await EchoPlayerNative.addListener('mediaCommand', cb);
      return () => void h.remove();
    }
    return getWebFallback().on('mediaCommand', cb);
  },
  async onTrackAutoAdvanced(cb: (ev: TrackAutoAdvancedEvent) => void): Promise<() => void> {
    if (isDesktopRuntime()) {
      return tauriPlayerBridge.onTrackAutoAdvanced(cb);
    }
    if (Capacitor.isNativePlatform()) {
      const h = await EchoPlayerNative.addListener('trackAutoAdvanced', cb);
      return () => void h.remove();
    }
    return () => {};
  },
  async onPlaybackRecovery(cb: (ev: PlaybackRecoveryEvent) => void): Promise<() => void> {
    if (isDesktopRuntime()) {
      return tauriPlayerBridge.onPlaybackRecovery(cb);
    }
    if (Capacitor.isNativePlatform()) {
      const h = await EchoPlayerNative.addListener('playbackRecovery', cb);
      return () => void h.remove();
    }
    return () => {};
  },
  async onLoudnessStats(cb: (ev: LoudnessStatsEvent) => void): Promise<() => void> {
    if (isDesktopRuntime()) {
      return tauriPlayerBridge.onLoudnessStats(cb);
    }
    if (Capacitor.isNativePlatform()) {
      const h = await EchoPlayerNative.addListener('loudnessStats', cb);
      return () => void h.remove();
    }
    return () => {};
  },
  async onSpectrum(cb: (ev: SpectrumUpdateEvent) => void): Promise<() => void> {
    // 桌面頻譜走 timeUpdate 的 spectrum 欄位；Android 走專用事件。
    if (Capacitor.isNativePlatform()) {
      const h = await EchoPlayerNative.addListener('spectrumUpdate', cb);
      return () => void h.remove();
    }
    return () => {};
  },
  async setSpectrumTapEnabled(enabled: boolean) {
    if (Capacitor.isNativePlatform()) {
      return EchoPlayerNative.setSpectrumTapEnabled({ enabled }).catch(() => {});
    }
  },
  async onSleepTimerEnded(cb: (ev: { mode: string }) => void): Promise<() => void> {
    if (Capacitor.isNativePlatform()) {
      const h = await EchoPlayerNative.addListener('sleepTimerEnded', cb);
      return () => void h.remove();
    }
    return () => {};
  },
  async onAudioSpec(cb: (ev: AudioStreamSpecEvent) => void): Promise<() => void> {
    if (isDesktopRuntime()) {
      return tauriPlayerBridge.onAudioSpec(cb);
    }
    if (Capacitor.isNativePlatform()) {
      const h = await EchoPlayerNative.addListener('audioSpec', cb);
      return () => void h.remove();
    }
    return () => {};
  },
  async onOutputDeviceChanged(cb: (ev: OutputDeviceChangedEvent) => void): Promise<() => void> {
    if (isDesktopRuntime()) {
      return tauriPlayerBridge.onOutputDeviceChanged(cb);
    }
    if (Capacitor.isNativePlatform()) {
      const h = await EchoPlayerNative.addListener('outputDeviceChanged', cb);
      return () => void h.remove();
    }
    return () => {};
  },
  async getCurrentOutputDevice(): Promise<CurrentOutputDevice> {
    const unknownDevice: CurrentOutputDevice = {
      ok: false,
      kind: 'unknown',
      deviceName: '',
      nativeType: -1,
      vendorId: 0,
      productId: 0,
    };
    if (isDesktopRuntime()) {
      const devices = await tauriPlayerBridge.listAudioDevices().catch(() => []);
      const current = devices.find((d) => d.isSelected) ?? devices.find((d) => d.isDefault);
      if (!current) return unknownDevice;
      return { ...unknownDevice, ok: true, deviceName: current.name || '' };
    }
    if (Capacitor.isNativePlatform()) {
      return EchoPlayerNative.getCurrentOutputDevice().catch(() => unknownDevice);
    }
    return unknownDevice;
  },
  async setOutputGainDb(gainDb: number) {
    if (isDesktopRuntime()) {
      return tauriPlayerBridge.setOutputGainDb(gainDb).catch(() => {});
    }
    if (Capacitor.isNativePlatform()) {
      return EchoPlayerNative.setOutputGainDb({ gainDb }).catch(() => {});
    }
  },
  async getTrackAcousticProfile(options?: { trackKey?: string }): Promise<TrackAcousticProfileResult> {
    if (Capacitor.isNativePlatform()) {
      return EchoPlayerNative.getTrackAcousticProfile(options || {}).catch(() => ({ found: false }));
    }
    return { found: false };
  },
  async getTrackVariantStatus(): Promise<TrackVariantStatus> {
    if (Capacitor.isNativePlatform()) {
      return EchoPlayerNative.getTrackVariantStatus().catch(() => ({
        activeVariantId: '',
        isVariantActive: false,
        audioTrackIndex: -1,
        availableAudioTracks: 0,
      }));
    }
    return {
      activeVariantId: '',
      isVariantActive: false,
      audioTrackIndex: -1,
      availableAudioTracks: 0,
    };
  },
  async swapTrackVariantStream(options: {
    url: string;
    headers?: Record<string, string>;
    variantId: string;
    audioTrackIndex?: number;
  }): Promise<{ ok: boolean; error?: string }> {
    if (Capacitor.isNativePlatform()) {
      return withBridgeTimeout(
        EchoPlayerNative.swapTrackVariantStream(options),
        12000,
        '音軌切換超時，請檢查網路後重試',
      ).catch((err: any) => ({
        ok: false,
        error: err?.message || '音軌切換失敗',
      }));
    }
    return { ok: false, error: '當前預覽環境暫不支援雲端音軌熱切' };
  },
  async selectVariantAudioTrack(options: { audioTrackIndex: number; variantId?: string }): Promise<boolean> {
    if (Capacitor.isNativePlatform()) {
      const r = await withBridgeTimeout(
        EchoPlayerNative.selectVariantAudioTrack(options),
        8000,
        '音軌選擇超時',
      ).catch(() => ({ ok: false }));
      return Boolean(r?.ok);
    }
    return false;
  },
  async restoreOriginalTrackStream(): Promise<boolean> {
    if (Capacitor.isNativePlatform()) {
      const r = await withBridgeTimeout(
        EchoPlayerNative.restoreOriginalTrackStream(),
        10000,
        '恢復原聲超時',
      ).catch(() => ({ ok: false }));
      return Boolean(r?.ok);
    }
    return false;
  },

  // ---- v2.6 audio chain / USB DAC (Android native only; honest fallback) ----

  async setParametricEq(preset: ParametricEqPreset): Promise<{ ok: boolean; bandCount?: number; error?: string }> {
    if (!Capacitor.isNativePlatform()) return { ok: false, error: V26_UNSUPPORTED_ERROR };
    const bands = (Array.isArray(preset?.bands) ? preset.bands : []).slice(0, 32).map((band) => ({
      type: band.type,
      frequencyHz: clampFinite(band.frequencyHz, 10, 24000, 1000),
      gainDb: clampFinite(band.gainDb, -24, 24, 0),
      q: clampFinite(band.q, 0.1, 20, 1.414),
      enabled: band.enabled !== false,
    }));
    return EchoPlayerNative.setParametricEq({
      preset: {
        name: String(preset?.name || '').slice(0, 80),
        inputGainDb: clampFinite(preset?.inputGainDb ?? 0, -24, 24, 0),
        outputGainDb: clampFinite(preset?.outputGainDb ?? 0, -24, 24, 0),
        bands,
      },
    }).catch((err: any) => ({ ok: false, error: err?.message || '參數 EQ 設定失敗' }));
  },

  async setCompressorConfig(config: CompressorConfig): Promise<NativeOkResult> {
    if (!Capacitor.isNativePlatform()) return { ok: false, error: V26_UNSUPPORTED_ERROR };
    return EchoPlayerNative.setCompressorConfig({
      enabled: Boolean(config?.enabled),
      thresholdDb: clampFinite(config?.thresholdDb, -60, 0, -18),
      ratio: clampFinite(config?.ratio, 1, 20, 3),
      attackMs: clampFinite(config?.attackMs, 0.1, 500, 10),
      releaseMs: clampFinite(config?.releaseMs, 10, 2000, 180),
      makeupDb: clampFinite(config?.makeupDb, -12, 24, 0),
    }).catch((err: any) => ({ ok: false, error: err?.message || '壓縮器設定失敗' }));
  },

  async setReverbPreset(presetId: ReverbPresetId, wetMix = 0.35): Promise<NativeOkResult> {
    if (!Capacitor.isNativePlatform()) return { ok: false, error: V26_UNSUPPORTED_ERROR };
    return EchoPlayerNative.setReverbPreset({
      presetId,
      wetMix: clampFinite(wetMix, 0, 1, 0.35),
    }).catch((err: any) => ({ ok: false, error: err?.message || '混響設定失敗' }));
  },

  async setPitchRatio(ratio: number): Promise<NativeOkResult> {
    if (!Capacitor.isNativePlatform()) return { ok: false, error: V26_UNSUPPORTED_ERROR };
    return EchoPlayerNative.setPitchRatio({ ratio: clampFinite(ratio, 0.5, 2, 1) }).catch(
      (err: any) => ({ ok: false, error: err?.message || '音高設定失敗' }),
    );
  },

  async setReverseEnabled(enabled: boolean): Promise<NativeOkResult> {
    if (!Capacitor.isNativePlatform()) return { ok: false, error: V26_UNSUPPORTED_ERROR };
    return EchoPlayerNative.setReverseEnabled({ enabled: Boolean(enabled) }).catch((err: any) => ({
      ok: false,
      error: err?.message || '倒放設定失敗',
    }));
  },

  async setOutputMode(mode: OutputMode): Promise<NativeOkResult> {
    if (!Capacitor.isNativePlatform()) return { ok: false, error: V26_UNSUPPORTED_ERROR };
    const clean: OutputMode =
      mode === 'float' || mode === 'int16' || mode === 'lowLatency' ? mode : 'auto';
    return EchoPlayerNative.setOutputMode({ mode: clean }).catch((err: any) => ({
      ok: false,
      error: err?.message || '輸出模式設定失敗',
    }));
  },

  async setDitherEnabled(enabled: boolean): Promise<NativeOkResult> {
    if (!Capacitor.isNativePlatform()) return { ok: false, error: V26_UNSUPPORTED_ERROR };
    return EchoPlayerNative.setDitherEnabled({ enabled: Boolean(enabled) }).catch((err: any) => ({
      ok: false,
      error: err?.message || '抖動設定失敗',
    }));
  },

  async setLyricDisplayModes(modes: LyricDisplayModes): Promise<NativeOkResult> {
    if (!Capacitor.isNativePlatform()) return { ok: false, error: V26_UNSUPPORTED_ERROR };
    const statusBarMode: StatusBarLyricMode =
      modes?.statusBarMode === 'off' ||
      modes?.statusBarMode === 'coloros' ||
      modes?.statusBarMode === 'superlyric' ||
      modes?.statusBarMode === 'floating'
        ? modes.statusBarMode
        : 'auto';
    return EchoPlayerNative.setLyricDisplayModes({
      carBluetooth: Boolean(modes?.carBluetooth),
      notification: Boolean(modes?.notification),
      statusBarMode,
    }).catch((err: any) => ({ ok: false, error: err?.message || '歌詞顯示設定失敗' }));
  },

  async getSignalPath(): Promise<SignalPathSnapshot> {
    if (!Capacitor.isNativePlatform()) return { ok: false, error: V26_UNSUPPORTED_ERROR };
    return EchoPlayerNative.getSignalPath().catch((err: any) => ({
      ok: false,
      error: err?.message || '無法取得訊號路徑',
    }));
  },

  async getUsbAudioState(): Promise<UsbAudioState> {
    if (!Capacitor.isNativePlatform()) return emptyUsbAudioState(V26_UNSUPPORTED_ERROR);
    return EchoPlayerNative.getUsbAudioState().catch((err: any) =>
      emptyUsbAudioState(err?.message || '無法取得 USB 音訊狀態'),
    );
  },

  async requestUsbAudioPermission(): Promise<UsbAudioState> {
    if (!Capacitor.isNativePlatform()) {
      return { ...emptyUsbAudioState(V26_UNSUPPORTED_ERROR), granted: false };
    }
    return EchoPlayerNative.requestUsbAudioPermission().catch((err: any) => ({
      ...emptyUsbAudioState(err?.message || 'USB 裝置授權失敗'),
      granted: false,
    }));
  },

  async setUsbAudioConfig(config: UsbAudioConfig): Promise<UsbAudioState> {
    if (!Capacitor.isNativePlatform()) return emptyUsbAudioState(V26_UNSUPPORTED_ERROR);
    const volumeMode: UsbVolumeMode =
      config?.volumeMode === 'hardware' || config?.volumeMode === 'fixed_0db'
        ? config.volumeMode
        : 'digital';
    return EchoPlayerNative.setUsbAudioConfig({
      enabled: Boolean(config?.enabled),
      promptOnInsert: Boolean(config?.promptOnInsert),
      volumeMode,
      digitalVolumePercent: Math.round(clampFinite(config?.digitalVolumePercent, 0, 100, 70)),
      hardwareVolumeDb:
        config?.hardwareVolumeDb === null || config?.hardwareVolumeDb === undefined
          ? undefined
          : clampFinite(config.hardwareVolumeDb, -60, 0, 0),
    }).catch((err: any) => emptyUsbAudioState(err?.message || 'USB 音訊設定失敗'));
  },

  async setV27Config(config: V27Settings): Promise<NativeOkResult> {
    if (!Capacitor.isNativePlatform()) return { ok: false, error: V26_UNSUPPORTED_ERROR };
    return EchoPlayerNative.setV27Config({ config }).catch((err: any) => ({
      ok: false,
      error: err?.message || 'v2.7 設定失敗',
    }));
  },

  async speakTts(options: {
    text: string;
    volumePercent: number;
    voiceName: string;
    ducking: boolean;
  }): Promise<NativeOkResult> {
    if (!Capacitor.isNativePlatform()) return { ok: false, error: V26_UNSUPPORTED_ERROR };
    return EchoPlayerNative.speakTts(options).catch((err: any) => ({
      ok: false,
      error: err?.message || '語音播報失敗',
    }));
  },

  async listTtsVoices(): Promise<{ ok: boolean; voices: string[]; error?: string }> {
    if (!Capacitor.isNativePlatform()) return { ok: false, voices: [], error: V26_UNSUPPORTED_ERROR };
    return EchoPlayerNative.listTtsVoices().catch((err: any) => ({
      ok: false,
      voices: [],
      error: err?.message || '無法取得語音清單',
    }));
  },

  async getStreamStats(): Promise<StreamStatsSnapshot> {
    const empty: StreamStatsSnapshot = {
      ok: false,
      downloadRateMbps: 0,
      wifiLinkSpeedMbps: 0,
      isWifi: false,
      icyTitle: '',
    };
    if (!Capacitor.isNativePlatform()) return { ...empty, error: V26_UNSUPPORTED_ERROR };
    return EchoPlayerNative.getStreamStats().catch((err: any) => ({
      ...empty,
      error: err?.message || '無法取得串流狀態',
    }));
  },

  async discoverUpnpServers(
    timeoutMs = 4000,
  ): Promise<{ ok: boolean; servers: UpnpServerInfo[]; error?: string }> {
    if (!Capacitor.isNativePlatform()) {
      return { ok: false, servers: [], error: 'UPnP 瀏覽僅支援 Android 原生環境' };
    }
    const cleanTimeout = Math.max(1000, Math.min(10000, Math.round(Number(timeoutMs) || 4000)));
    return EchoPlayerNative.discoverUpnpServers({ timeoutMs: cleanTimeout }).catch(
      (err: any) => ({ ok: false, servers: [], error: err?.message || '搜尋 UPnP 伺服器失敗' }),
    );
  },

  async setV28Config(config: V28Settings): Promise<NativeOkResult> {
    if (!Capacitor.isNativePlatform()) return { ok: false, error: V26_UNSUPPORTED_ERROR };
    return EchoPlayerNative.setV28Config({ config }).catch((err: any) => ({
      ok: false,
      error: err?.message || 'v2.8 設定失敗',
    }));
  },

  async browseSmb(
    config: V28Settings['smb'],
    path: string,
  ): Promise<V28RemoteBrowseResult> {
    if (!Capacitor.isNativePlatform()) {
      return { ok: false, entries: [], error: 'SMB 瀏覽僅支援 Android 原生環境' };
    }
    return EchoPlayerNative.browseSmb({ config, path }).catch((err: any) => ({
      ok: false,
      entries: [],
      error: err?.message || 'SMB 瀏覽失敗',
    }));
  },

  async browseFtp(
    config: V28Settings['ftp'],
    path: string,
  ): Promise<V28RemoteBrowseResult> {
    if (!Capacitor.isNativePlatform()) {
      return { ok: false, entries: [], error: 'FTP 瀏覽僅支援 Android 原生環境' };
    }
    return EchoPlayerNative.browseFtp({ config, path }).catch((err: any) => ({
      ok: false,
      entries: [],
      error: err?.message || 'FTP 瀏覽失敗',
    }));
  },

  async startUpnpRenderer(options: {
    serviceName: string;
    shareLibrary: boolean;
    library: Array<{
      title: string;
      artist: string;
      album: string;
      path: string;
      durationSec: number;
    }>;
  }): Promise<UpnpRendererState> {
    const empty: UpnpRendererState = {
      ok: false,
      running: false,
      serviceName: options.serviceName,
      rendererUrl: '',
      serverUrl: '',
      libraryTrackCount: 0,
    };
    if (!Capacitor.isNativePlatform()) return { ...empty, error: V26_UNSUPPORTED_ERROR };
    return EchoPlayerNative.startUpnpRenderer(options).catch((err: any) => ({
      ...empty,
      error: err?.message || 'UPnP 服務啟動失敗',
    }));
  },

  async stopUpnpRenderer(): Promise<UpnpRendererState> {
    const empty: UpnpRendererState = {
      ok: false,
      running: false,
      serviceName: '',
      rendererUrl: '',
      serverUrl: '',
      libraryTrackCount: 0,
    };
    if (!Capacitor.isNativePlatform()) return { ...empty, error: V26_UNSUPPORTED_ERROR };
    return EchoPlayerNative.stopUpnpRenderer().catch((err: any) => ({
      ...empty,
      error: err?.message || 'UPnP 服務停止失敗',
    }));
  },

  async getUpnpRendererState(): Promise<UpnpRendererState> {
    const empty: UpnpRendererState = {
      ok: false,
      running: false,
      serviceName: '',
      rendererUrl: '',
      serverUrl: '',
      libraryTrackCount: 0,
    };
    if (!Capacitor.isNativePlatform()) return { ...empty, error: V26_UNSUPPORTED_ERROR };
    return EchoPlayerNative.getUpnpRendererState().catch((err: any) => ({
      ...empty,
      error: err?.message || '無法取得 UPnP 服務狀態',
    }));
  },

  async castProcessedToUpnp(options: {
    rendererId: string;
    rendererName: string;
    avTransportControlUrl: string;
    sourceMode: string;
    format: string;
    forceDsdAsPcm: boolean;
    sampleRateCapHz: number;
    title: string;
    artist: string;
    album: string;
    durationMs: number;
    originalFilePath: string;
    originalMimeType: string;
  }): Promise<NativeOkResult & { streamUrl?: string }> {
    if (!Capacitor.isNativePlatform()) return { ok: false, error: V26_UNSUPPORTED_ERROR };
    return EchoPlayerNative.castProcessedToUpnp(options).catch((err: any) => ({
      ok: false,
      error: err?.message || '投放失敗',
    }));
  },

  async stopProcessedCast(): Promise<NativeOkResult> {
    if (!Capacitor.isNativePlatform()) return { ok: false, error: V26_UNSUPPORTED_ERROR };
    return EchoPlayerNative.stopProcessedCast().catch((err: any) => ({
      ok: false,
      error: err?.message || '停止投放失敗',
    }));
  },

  async discoverChromecast(): Promise<{
    ok: boolean;
    devices: ChromecastDeviceInfo[];
    error?: string;
  }> {
    if (!Capacitor.isNativePlatform()) {
      return { ok: false, devices: [], error: 'Chromecast 僅支援 Android 原生環境' };
    }
    return EchoPlayerNative.discoverChromecast().catch((err: any) => ({
      ok: false,
      devices: [],
      error: err?.message || '搜尋 Chromecast 失敗',
    }));
  },

  async startChromecast(options: {
    deviceId: string;
    sampleRateCapHz: number;
    useProcessedAudio: boolean;
    format: string;
    title: string;
    artist: string;
    album: string;
    durationMs: number;
    originalFilePath: string;
    originalMimeType: string;
  }): Promise<ChromecastState> {
    const empty: ChromecastState = {
      ok: false,
      connected: false,
      deviceId: options.deviceId,
      deviceName: '',
      volumePercent: 0,
    };
    if (!Capacitor.isNativePlatform()) return { ...empty, error: V26_UNSUPPORTED_ERROR };
    return EchoPlayerNative.startChromecast(options).catch((err: any) => ({
      ...empty,
      error: err?.message || 'Chromecast 連接失敗',
    }));
  },

  async stopChromecast(): Promise<ChromecastState> {
    const empty: ChromecastState = {
      ok: false,
      connected: false,
      deviceId: '',
      deviceName: '',
      volumePercent: 0,
    };
    if (!Capacitor.isNativePlatform()) return { ...empty, error: V26_UNSUPPORTED_ERROR };
    return EchoPlayerNative.stopChromecast().catch((err: any) => ({
      ...empty,
      error: err?.message || 'Chromecast 停止失敗',
    }));
  },

  async setChromecastVolume(volumePercent: number): Promise<ChromecastState> {
    const empty: ChromecastState = {
      ok: false,
      connected: false,
      deviceId: '',
      deviceName: '',
      volumePercent,
    };
    if (!Capacitor.isNativePlatform()) return { ...empty, error: V26_UNSUPPORTED_ERROR };
    return EchoPlayerNative.setChromecastVolume({ volumePercent }).catch((err: any) => ({
      ...empty,
      error: err?.message || 'Chromecast 音量設定失敗',
    }));
  },

  async getChromecastState(): Promise<ChromecastState> {
    const empty: ChromecastState = {
      ok: false,
      connected: false,
      deviceId: '',
      deviceName: '',
      volumePercent: 0,
    };
    if (!Capacitor.isNativePlatform()) return { ...empty, error: V26_UNSUPPORTED_ERROR };
    return EchoPlayerNative.getChromecastState().catch((err: any) => ({
      ...empty,
      error: err?.message || '無法取得 Chromecast 狀態',
    }));
  },

  async probeHiResDirect(): Promise<HiResDirectProbe> {
    const empty: HiResDirectProbe = {
      ok: false,
      brand: '',
      model: '',
      brandMatched: false,
      modelMatched: false,
      policyFiles: [],
      directOutputs: [],
      supportedRates: [],
    };
    if (!Capacitor.isNativePlatform()) return { ...empty, error: V26_UNSUPPORTED_ERROR };
    return EchoPlayerNative.probeHiResDirect().catch((err: any) => ({
      ...empty,
      error: err?.message || 'HiRes Direct 偵測失敗',
    }));
  },

  async listSacdTracks(path: string): Promise<SacdListResult> {
    if (!Capacitor.isNativePlatform()) {
      return { ok: false, error: 'SACD ISO 僅支援 Android 原生環境' };
    }
    return EchoPlayerNative.listSacdTracks({ path }).catch((err: any) => ({
      ok: false,
      error: err?.message || 'SACD ISO 解析失敗',
    }));
  },

  async extractSacdTrack(
    path: string,
    areaIndex: number,
    trackNumber: number,
  ): Promise<SacdExtractResult> {
    const empty: SacdExtractResult = { ok: false, fileUri: '', title: '', durationSec: 0 };
    if (!Capacitor.isNativePlatform()) return { ...empty, error: V26_UNSUPPORTED_ERROR };
    return EchoPlayerNative.extractSacdTrack({ path, areaIndex, trackNumber }).catch(
      (err: any) => ({ ...empty, error: err?.message || 'SACD 曲目擷取失敗' }),
    );
  },

  async pickSacdIso(): Promise<{ ok: boolean; path: string; error?: string }> {
    if (!Capacitor.isNativePlatform()) {
      return { ok: false, path: '', error: 'SACD ISO 僅支援 Android 原生環境' };
    }
    return EchoPlayerNative.pickSacdIso().catch((err: any) => ({
      ok: false,
      path: '',
      error: err?.message || '無法開啟檔案選擇器',
    }));
  },

  async checkRecordAudioPermission(): Promise<boolean> {
    if (!Capacitor.isNativePlatform()) return false;
    const res = await EchoPlayerNative.checkRecordAudioPermission().catch(() => ({
      granted: false,
    }));
    return Boolean(res?.granted);
  },

  async requestRecordAudioPermission(): Promise<boolean> {
    if (!Capacitor.isNativePlatform()) return false;
    const res = await EchoPlayerNative.requestRecordAudioPermission().catch(() => ({
      granted: false,
    }));
    return Boolean(res?.granted);
  },
};
