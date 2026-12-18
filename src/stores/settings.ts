import { defineStore } from 'pinia';
import { computed, nextTick, ref, watch } from 'vue';
import type { AudioQuality, ItunesCountry, PlaylistSortMode } from '@/types/music';
import { echoSystem } from '@/native/echoSystem';
import {
  EQ_BAND_FREQUENCIES,
  EQ_PRESET_BANDS,
  type EqPresetId,
} from '@/constants/audioEq';
import {
  sanitizeSongEffectId,
  type SongEffectId,
} from '@/constants/songEffects';
import {
  echoPlayer,
  type OutputGainDb,
  type TransitionModeId,
} from '@/native/echoPlayer';
import {
  isDesktopRuntime,
  isDesktopUiMode,
  sanitizeUiFormFactorMode,
  type UiFormFactorOverride,
} from '@/platform/runtime';
import { tauriSystemBridge } from '@/platform/tauriBridges';
import { applyLocaleToDocument, resolveEffectiveLocale } from '@/i18n';
import {
  applyLiquidGlassToDocument,
  DEFAULT_LIQUID_GLASS_INTENSITY,
  DEFAULT_LIQUID_GLASS_PRESET,
  presetToLegacyIntensity,
  sanitizeLiquidGlassIntensity,
  sanitizeLiquidGlassPreset,
  type LiquidGlassPreset,
} from '@/utils/liquidGlassTheme';
import {
  sanitizeSpectrumBarsDensity,
  sanitizeSpectrumBarsHeight,
  type SpectrumBarsDensity,
  type SpectrumBarsHeight,
} from '@/utils/spectrumBars';
import {
  DEFAULT_V27_SETTINGS,
  sanitizeV27Settings,
  type V27Settings,
} from '@/services/v27/v27Core';
import {
  DEFAULT_V28_SETTINGS,
  sanitizeV28Settings,
  type V28Settings,
} from '@/services/v28/v28Core';
import {
  sanitizeKeepScreenOnMode,
  type KeepScreenOnMode,
} from '@/utils/keepScreenOnPolicy';
import {
  lyricPxToTier,
  sanitizeFluidThemeMode,
  sanitizeLyricFontPx,
  type FluidThemeMode,
} from '@/utils/playerUi';
import {
  buildOutputDeviceIdentity,
  cloneOutputProfileSettings,
  findOutputProfile,
  removeOutputProfile,
  renameOutputProfile,
  resolveOutputDeviceSwitch,
  sanitizeOutputProfiles,
  upsertOutputProfile,
  type OutputDeviceIdentity,
  type OutputProfile,
  type OutputProfileSettings,
} from '@/services/output/outputProfiles';
import {
  crossfadeSettingsFromLegacyTransition,
  sanitizeAutoCrossfadeMs,
  sanitizeCrossfadeSettings,
  type CrossfadeSettings,
} from '@/services/playback/crossfadePolicy';

export type { CrossfadeSettings, OutputDeviceIdentity, OutputProfile, OutputProfileSettings };

export {
  DEFAULT_LIQUID_GLASS_INTENSITY,
  DEFAULT_LIQUID_GLASS_PRESET,
  presetToLegacyIntensity,
  sanitizeLiquidGlassIntensity,
  sanitizeLiquidGlassPreset,
  sanitizeKeepScreenOnMode,
  type KeepScreenOnMode,
  type LiquidGlassPreset,
};

export type AppearanceMode = 'system' | 'light' | 'dark';
export type AccentThemeMode = 'dynamic' | 'classic-red' | 'apple-red';
export type DesktopDoubleClickMode = 'play-all' | 'insert-single';
export type DesktopFontPreset = 'system' | 'pingfang' | 'source-han' | 'harmony' | 'lxgw';
export type AppLocale = 'system' | 'zh-CN' | 'zh-TW' | 'en';
export type LyricFontSize = 'standard' | 'large' | 'xlarge';
export type { FluidThemeMode };
export type LyricRenderMode = 'karaoke' | 'line';
export type TrackTransitionFadeMs = 0 | 1500 | 3000 | 5000;
export type { OutputGainDb, TransitionModeId };
export type { V27Settings };
export type UpdateMirrorMode = 'auto' | 'direct';
export type UpdateChannel = 'stable' | 'beta';
export type DesktopLyricsColorPreset = 'dynamic' | 'white' | 'gold' | 'cyan';
export type DesktopLyricsStyle = 'glass' | 'clean';
export type LandscapeStageMode = 'studio' | 'mosaic' | 'coverflow';
export type AudioCacheLimitMb = 500 | 1024 | 2048 | 4096 | 0;

export type SpatialEffectSource = 'artist' | 'headphone' | 'market' | 'local' | '';
export type { SongEffectId };

/** v2.6：圖形 EQ 與參數 EQ 二選一，互不覆寫對方設定。 */
export type EqMode = 'graphic' | 'parametric';
export type ParametricEqBandType =
  | 'peaking'
  | 'low-shelf'
  | 'high-shelf'
  | 'low-pass'
  | 'high-pass';
export interface ParametricEqBand {
  type: ParametricEqBandType;
  frequencyHz: number;
  gainDb: number;
  q: number;
  enabled: boolean;
}
export interface ParametricEqPreset {
  name: string;
  inputGainDb: number;
  outputGainDb: number;
  bands: ParametricEqBand[];
}
export interface CompressorConfig {
  enabled: boolean;
  thresholdDb: number;
  ratio: number;
  attackMs: number;
  releaseMs: number;
  makeupDb: number;
}
export type OutputMode = 'auto' | 'float' | 'int16' | 'lowLatency';
export type UsbVolumeMode = 'hardware' | 'digital' | 'fixed_0db';
export type StatusBarLyricMode = 'auto' | 'off' | 'floating' | 'coloros' | 'superlyric';
export interface LyricDisplayModes {
  carBluetooth: boolean;
  notification: boolean;
  statusBarMode: StatusBarLyricMode;
}
export interface UsbAudioOptions {
  promptOnInsert: boolean;
  volumeMode: UsbVolumeMode;
  digitalVolumePercent: number;
  hardwareVolumeDb: number;
}

export interface PersistedSettings {
  appearance: AppearanceMode;
  accentMode: AccentThemeMode;
  liquidGlassPreset: LiquidGlassPreset;
  liquidGlassIntensity: number;
  liquidGlassCrystalMigratedV1?: boolean;
  locale: AppLocale;
  lyricFontSize: LyricFontSize;
  lyricRenderMode: LyricRenderMode;
  quality: AudioQuality;
  songEffectId: SongEffectId;
  eqPreset: EqPresetId;
  eqBands: number[];
  spatialEffectId: string;
  spatialEffectName: string;
  spatialEffectSource: SpatialEffectSource;
  spatialEffectUrl: string;
  spatialEffectWetMix: number;
  transitionFadeMs: TrackTransitionFadeMs;
  transitionMode: TransitionModeId;
  transitionDurationMs: number;
  transitionBeatSync: boolean;
  playbackFadeInEnabled: boolean;
  playbackFadeInMs: number;
  volumeLeveling: boolean;
  volumeTargetLufs: number;
  outputGainDb: OutputGainDb;
  sleepComfortEnabled: boolean;
  lyricOffsets: Record<string, number>;
  showTranslation: boolean;
  lyricsToTraditional: boolean;
  albumDisplayMode: 'grid' | 'stack' | 'shelf';
  showRomanization?: boolean;
  showCoverLyricsPreview: boolean;
  coverLyricsFontSize?: LyricFontSize;
  showLockScreenLyrics: boolean;
  defaultPlaylistSort?: PlaylistSortMode;
  keepScreenOnMode: KeepScreenOnMode;
  desktopLyricsEnabled: boolean;
  desktopLyricsDualLine: boolean;
  desktopLyricsFontSize: LyricFontSize;
  desktopLyricsColor: DesktopLyricsColorPreset;
  desktopLyricsStyle: DesktopLyricsStyle;
  desktopLyricsShowInApp: boolean;
  landscapeDefaultMode: LandscapeStageMode;
  hapticsEnabled: boolean;
  autoCheckUpdate: boolean;
  audioCacheMaxMb: AudioCacheLimitMb;
  updateMirrorMode: UpdateMirrorMode;
  updateChannel: UpdateChannel;
  customUpdateMirror: string;
  desktopAmbientTint?: boolean;
  desktopCloseToTray?: boolean;
  desktopUiScale?: number;
  desktopDoubleClickMode?: DesktopDoubleClickMode;
  desktopShowTitlebarFullscreen?: boolean;
  desktopShowSearchHotwords?: boolean;
  desktopFontFamily?: DesktopFontPreset;
  desktopGlobalShortcuts?: boolean;
  desktopSpectrumEnabled?: boolean;
  desktopImmersiveMotion?: boolean;
  desktopCustomShortcuts?: Record<string, string>;
  desktopHiddenSidebarItems?: string[];
  desktopPinnedPluginIds?: string[];
  desktopUnpinnedPluginIds?: string[];
  connectAllowControlled?: boolean;
  connectPhoneHostMigratedV285?: boolean;
  connectExclusivePlayback?: boolean;
  connectContinuePromptEnabled?: boolean;
  enableSplashAnimation?: boolean;
  mobileHiddenTabs?: string[];
  uiFormFactorMode?: UiFormFactorOverride;
  carAutoResumeOnLaunch?: boolean;
  audioSourcePriority?: string[];
  /** Auto-skip only confirmed-unplayable tracks (never network/local errors). Default on. */
  autoSkipUnplayableEnabled?: boolean;
  /** Local playback zero-network: no online lyrics/cover/matching. Default on. */
  localOfflineModeEnabled?: boolean;
  /** Local motion cover video on the playing page. Default on. */
  motionCoverEnabled?: boolean;
  /** 播放頁頻譜 bars 視覺化層。預設關。 */
  spectrumBarsEnabled?: boolean;
  /** 頻譜 bars 密度（根數）。 */
  spectrumBarsDensity?: SpectrumBarsDensity;
  /** 頻譜 bars 高度。 */
  spectrumBarsHeight?: SpectrumBarsHeight;
  /** 頻譜 bars 左右鏡像（低頻置中）。 */
  spectrumBarsMirror?: boolean;
  /** HR badge style: gold (default) / silver / outline. */
  hrBadgeStyle?: 'gold' | 'silver' | 'outline';
  /** Main-interface wallpaper: blurred current cover behind the shell. */
  coverWallpaperEnabled?: boolean;
  /** iTunes 搜尋 / 補齊資料（v2.8.1）。預設開；只在使用者主動搜尋或補齊時連線。 */
  itunesEnabled?: boolean;
  /** iTunes 商店地區（v2.8.1），預設 TW。 */
  itunesCountry?: ItunesCountry;
  /** Apple Music 動態封面抓取（v2.8.1 第 19 條）。預設開；只在使用者主動抓取時連線。 */
  animatedArtworkEnabled?: boolean;
  // ---- v2.8.1 播放介面 ----
  /** 歌詞字級數值（px，16–36）；缺失時由舊 lyricFontSize 分級換算。 */
  lyricFontSizePx?: number;
  /** 歌詞置中對齊。 */
  lyricCentered?: boolean;
  /** 流光主題：淺色 / 深色 / 跟隨介面。 */
  fluidThemeMode?: FluidThemeMode;
  /** 動態流光開關（關閉時靜態流光漸層）。 */
  fluidDynamicEnabled?: boolean;
  /** 播放頁隱藏狀態欄。 */
  hideStatusBarInPlayer?: boolean;
  // ---- v2.6 音訊鏈 / 曲庫 / 歌詞顯示 ----
  eqMode: EqMode;
  parametricEqPreset: ParametricEqPreset | null;
  parametricEqPresets: ParametricEqPreset[];
  compressorConfig: CompressorConfig;
  /** '' = 關閉混響。 */
  reverbPresetId: string;
  reverbWetMix: number;
  pitchRatio: number;
  reverseEnabled: boolean;
  outputMode: OutputMode;
  ditherEnabled: boolean;
  usbExclusiveEnabled: boolean;
  usbPromptOnInsert: boolean;
  usbVolumeMode: UsbVolumeMode;
  usbDigitalVolumePercent: number;
  usbHardwareVolumeDb: number;
  hiddenSongKeys: string[];
  hiddenFolders: string[];
  filterUnder60Sec: boolean;
  carBluetoothLyricsEnabled: boolean;
  notificationLyricsEnabled: boolean;
  statusBarLyricMode: StatusBarLyricMode;
  /** v2.7 階段一設定總包（USB/DSP/RG/曲庫/Last.fm/TTS/電台/網路）。 */
  v27: V27Settings;
  /** v2.8 階段二設定總包（串流來源/投放/DoP/耳機模擬/HiRes Direct/電台目錄）。 */
  v28: V28Settings;
  /** v1.0.1 crossfade 細則（自動／手動分開、gapless 互斥）。舊資料缺失時由 transitionMode 遷移。 */
  crossfade?: CrossfadeSettings;
  /** v1.0.1 per-output 設定檔（每輸出裝置獨立音效設定）。 */
  outputProfiles?: OutputProfile[];
  /** v1.0.1 per-output 設定檔總開關（關閉時不自動套用、也不自動記錄）。 */
  outputProfilesEnabled?: boolean;
}

const STORAGE_KEY = 'settings.v1';

const DEFAULTS: PersistedSettings = {
  appearance: 'system',
  accentMode: 'dynamic',
  liquidGlassPreset: DEFAULT_LIQUID_GLASS_PRESET,
  liquidGlassIntensity: DEFAULT_LIQUID_GLASS_INTENSITY,
  locale: 'zh-TW', // Melune 台灣正體版：預設正體中文（台灣）
  lyricFontSize: 'standard',
  lyricRenderMode: 'karaoke',
  quality: 'flac',
  songEffectId: 'off',
  eqPreset: 'flat',
  eqBands: Array.from({ length: EQ_BAND_FREQUENCIES.length }, () => 0),
  spatialEffectId: '',
  spatialEffectName: '',
  spatialEffectSource: '',
  spatialEffectUrl: '',
  spatialEffectWetMix: 1,
  transitionFadeMs: 1500,
  transitionMode: 'rhythm',
  transitionDurationMs: 4500,
  transitionBeatSync: false,
  playbackFadeInEnabled: true,
  playbackFadeInMs: 1600,
  volumeLeveling: false,
  volumeTargetLufs: -11,
  outputGainDb: 2.5,
  sleepComfortEnabled: true,
  lyricOffsets: {},
  showTranslation: true,
  lyricsToTraditional: true,
  albumDisplayMode: 'grid',
  showRomanization: true,
  showCoverLyricsPreview: true,
  coverLyricsFontSize: 'large',
  showLockScreenLyrics: false,
  defaultPlaylistSort: 'default',
  keepScreenOnMode: 'off',
  desktopLyricsEnabled: false,
  desktopLyricsDualLine: true,
  desktopLyricsFontSize: 'standard',
  desktopLyricsColor: 'dynamic',
  desktopLyricsStyle: 'glass',
  desktopLyricsShowInApp: false,
  landscapeDefaultMode: 'studio',
  hapticsEnabled: true,
  autoCheckUpdate: false, // Melune 台灣正體版：預設關閉，避免上游簡體版更新覆蓋繁體版
  audioCacheMaxMb: 2048,
  updateMirrorMode: 'auto',
  updateChannel: 'stable',
  customUpdateMirror: '',
  desktopAmbientTint: true,
  desktopCloseToTray: true,
  desktopUiScale: 100,
  desktopDoubleClickMode: 'play-all',
  desktopShowTitlebarFullscreen: false,
  desktopShowSearchHotwords: true,
  desktopFontFamily: 'system',
  desktopGlobalShortcuts: true,
  desktopSpectrumEnabled: true,
  desktopImmersiveMotion: true,
  desktopCustomShortcuts: {},
  desktopHiddenSidebarItems: [],
  desktopPinnedPluginIds: [],
  desktopUnpinnedPluginIds: [],
  enableSplashAnimation: false,
  mobileHiddenTabs: [],
  uiFormFactorMode: 'auto',
  carAutoResumeOnLaunch: true,
  audioSourcePriority: ['kugou'],
  autoSkipUnplayableEnabled: true,
  localOfflineModeEnabled: true,
  motionCoverEnabled: true,
  spectrumBarsEnabled: false,
  spectrumBarsDensity: 'standard',
  spectrumBarsHeight: 'standard',
  spectrumBarsMirror: false,
  hrBadgeStyle: 'gold',
  coverWallpaperEnabled: false,
  itunesEnabled: true,
  itunesCountry: 'TW',
  animatedArtworkEnabled: true,
  lyricFontSizePx: 24,
  lyricCentered: false,
  fluidThemeMode: 'dark',
  fluidDynamicEnabled: true,
  hideStatusBarInPlayer: false,
  eqMode: 'graphic',
  parametricEqPreset: null,
  parametricEqPresets: [],
  compressorConfig: {
    enabled: false,
    thresholdDb: -18,
    ratio: 3,
    attackMs: 10,
    releaseMs: 180,
    makeupDb: 0,
  },
  reverbPresetId: '',
  reverbWetMix: 0.35,
  pitchRatio: 1,
  reverseEnabled: false,
  outputMode: 'auto',
  ditherEnabled: false,
  usbExclusiveEnabled: false,
  usbPromptOnInsert: true,
  usbVolumeMode: 'digital',
  usbDigitalVolumePercent: 70,
  usbHardwareVolumeDb: -20,
  hiddenSongKeys: [],
  hiddenFolders: [],
  filterUnder60Sec: false,
  carBluetoothLyricsEnabled: false,
  notificationLyricsEnabled: false,
  statusBarLyricMode: 'auto',
  v27: structuredClone(DEFAULT_V27_SETTINGS),
  v28: structuredClone(DEFAULT_V28_SETTINGS),
};

export function sanitizeAudioSourcePriority(raw: unknown): string[] {
  const out: string[] = [];
  if (Array.isArray(raw)) {
    for (const item of raw) {
      const id = String(item || '').trim();
      if (id && !out.includes(id)) out.push(id);
    }
  }
  if (!out.includes('kugou')) out.unshift('kugou');
  return out;
}

export function sanitizeDesktopUiScale(raw: unknown): number {
  const n = Math.round(Number(raw) / 5) * 5;
  if (!Number.isFinite(n)) return 100;
  return Math.max(80, Math.min(130, n));
}

export function sanitizeDesktopFontFamily(raw: unknown): DesktopFontPreset {
  if (raw === 'pingfang' || raw === 'source-han' || raw === 'harmony' || raw === 'lxgw') return raw;
  return 'system';
}

export function sanitizeDesktopDoubleClickMode(raw: unknown): DesktopDoubleClickMode {
  return raw === 'insert-single' ? 'insert-single' : 'play-all';
}

const DESKTOP_FONT_STACKS: Record<DesktopFontPreset, string> = {
  system:
    '-apple-system, BlinkMacSystemFont, "SF Pro Display", "PingFang SC", "Segoe UI Variable", "Microsoft YaHei UI", sans-serif',
  pingfang: '"SF Pro Display", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei UI", sans-serif',
  'source-han': '"Noto Sans CJK SC", "Source Han Sans SC", "Microsoft YaHei UI", sans-serif',
  harmony: '"HarmonyOS Sans SC", "MiSans", "Microsoft YaHei UI", sans-serif',
  lxgw: '"LXGW WenKai", "Kaiti SC", "STKaiti", "Microsoft YaHei UI", sans-serif',
};

function sanitizeQuality(raw: unknown): AudioQuality {
  if (raw === '128' || raw === '320' || raw === 'flac' || raw === 'high') return raw;
  return DEFAULTS.quality;
}

function sanitizeFadeMs(raw: unknown): TrackTransitionFadeMs {
  const n = Number(raw);
  if (n === 0 || n === 1500 || n === 3000 || n === 5000) return n;
  return DEFAULTS.transitionFadeMs;
}

export function sanitizeTransitionMode(raw: unknown): TransitionModeId {
  if (raw === 'rhythm' || raw === 'natural' || raw === 'fade' || raw === 'gapless' || raw === 'off') {
    return raw;
  }
  return DEFAULTS.transitionMode;
}

export function sanitizeTransitionDurationMs(raw: unknown): number {
  const n = Math.round(Number(raw));
  if (!Number.isFinite(n)) return DEFAULTS.transitionDurationMs;
  if (n <= 0) return 0;
  return Math.max(1500, Math.min(10000, n));
}

export function sanitizeFadeInMs(raw: unknown): number {
  const n = Math.round(Number(raw) / 100) * 100;
  if (!Number.isFinite(n)) return DEFAULTS.playbackFadeInMs;
  return Math.max(200, Math.min(3000, n));
}

export function sanitizeTargetLufs(raw: unknown): number {
  const n = Math.round(Number(raw));
  if (!Number.isFinite(n)) return DEFAULTS.volumeTargetLufs;
  return Math.max(-24, Math.min(-8, n));
}

export function sanitizeOutputGainDb(raw: unknown): OutputGainDb {
  const n = Number(raw);
  if (n === 0 || n === 2.5 || n === 4.5 || n === 6) return n;
  return DEFAULTS.outputGainDb;
}

function sanitizeMirrorMode(raw: unknown): UpdateMirrorMode {
  return raw === 'direct' ? 'direct' : 'auto';
}

function sanitizeUpdateChannel(raw: unknown): UpdateChannel {
  return raw === 'beta' ? 'beta' : 'stable';
}

function sanitizeDesktopLyricsColor(raw: unknown): DesktopLyricsColorPreset {
  if (raw === 'white' || raw === 'gold' || raw === 'cyan' || raw === 'dynamic') return raw;
  return DEFAULTS.desktopLyricsColor;
}

function sanitizeDesktopLyricsStyle(raw: unknown): DesktopLyricsStyle {
  return raw === 'clean' ? 'clean' : 'glass';
}

function sanitizeLyricFontSize(raw: unknown): LyricFontSize {
  if (raw === 'large' || raw === 'xlarge' || raw === 'standard') return raw;
  return DEFAULTS.lyricFontSize;
}

export function sanitizeDefaultPlaylistSort(raw: unknown): PlaylistSortMode {
  if (raw === 'newest' || raw === 'oldest' || raw === 'title' || raw === 'artist' || raw === 'default') {
    return raw;
  }
  return 'default';
}

function sanitizeLandscapeMode(raw: unknown): LandscapeStageMode {
  if (raw === 'mosaic' || raw === 'coverflow' || raw === 'studio') return raw;
  return DEFAULTS.landscapeDefaultMode;
}

function sanitizeLyricRenderMode(raw: unknown): LyricRenderMode {
  if (raw === 'line') return 'line';
  return 'karaoke';
}

export function sanitizeAudioCacheLimitMb(raw: unknown): AudioCacheLimitMb {
  const n = Number(raw);
  if (n === 0 || n === 500 || n === 1024 || n === 2048 || n === 4096) return n;
  return DEFAULTS.audioCacheMaxMb;
}

const VALID_EQ_PRESETS = new Set<string>([
  'flat',
  'pop',
  'rock',
  'classical',
  'jazz',
  'electronic',
  'metal',
  'folk',
  'vocal',
  'bass',
  'night',
  'live',
  'custom',
]);

export function sanitizeEqPreset(raw: unknown): EqPresetId {
  const s = String(raw || '').trim().toLowerCase();
  return (VALID_EQ_PRESETS.has(s) ? s : DEFAULTS.eqPreset) as EqPresetId;
}

export function sanitizeEqBands(raw: unknown, fallbackPreset: EqPresetId = 'flat'): number[] {
  if (Array.isArray(raw) && raw.length === EQ_BAND_FREQUENCIES.length) {
    return raw.map((v) => {
      const n = Number(v);
      if (!Number.isFinite(n)) return 0;
      return Math.max(-12, Math.min(12, Math.round(n * 10) / 10));
    });
  }
  const base = fallbackPreset === 'custom' ? EQ_PRESET_BANDS.flat : EQ_PRESET_BANDS[fallbackPreset] || EQ_PRESET_BANDS.flat;
  return [...base];
}

export function sanitizeSpatialSource(raw: unknown): SpatialEffectSource {
  if (raw === 'artist' || raw === 'headphone' || raw === 'market' || raw === 'local') return raw;
  return '';
}

export function sanitizeWetMix(raw: unknown): number {
  const n = Number(raw);
  if (!Number.isFinite(n)) return DEFAULTS.spatialEffectWetMix;
  return Math.max(0, Math.min(1, Math.round(n * 100) / 100));
}

// ---- v2.6 sanitizers（範圍與原生層一致，壞資料一律退回預設） ----
function clampFinite(raw: unknown, min: number, max: number, fallback: number): number {
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

export function sanitizeEqMode(raw: unknown): EqMode {
  return raw === 'parametric' ? 'parametric' : 'graphic';
}

const PARAMETRIC_BAND_TYPES = new Set<string>([
  'peaking',
  'low-shelf',
  'high-shelf',
  'low-pass',
  'high-pass',
]);

export function sanitizeParametricEqBand(raw: unknown): ParametricEqBand | null {
  if (!raw || typeof raw !== 'object') return null;
  const b = raw as Partial<ParametricEqBand>;
  const type = PARAMETRIC_BAND_TYPES.has(String(b.type))
    ? (b.type as ParametricEqBandType)
    : 'peaking';
  return {
    type,
    frequencyHz: clampFinite(b.frequencyHz, 10, 24000, 1000),
    gainDb: clampFinite(b.gainDb, -24, 24, 0),
    q: clampFinite(b.q, 0.1, 20, 1.414),
    enabled: b.enabled !== false,
  };
}

export function sanitizeParametricEqPreset(raw: unknown): ParametricEqPreset | null {
  if (!raw || typeof raw !== 'object') return null;
  const p = raw as Partial<ParametricEqPreset>;
  const bands = (Array.isArray(p.bands) ? p.bands : [])
    .map(sanitizeParametricEqBand)
    .filter((b): b is ParametricEqBand => b !== null)
    .slice(0, 32);
  return {
    name: typeof p.name === 'string' ? p.name.trim().slice(0, 80) : '',
    inputGainDb: clampFinite(p.inputGainDb, -24, 24, 0),
    outputGainDb: clampFinite(p.outputGainDb, -24, 24, 0),
    bands,
  };
}

export function cloneParametricEqPreset(
  preset: ParametricEqPreset | null,
): ParametricEqPreset | null {
  const clean = sanitizeParametricEqPreset(preset);
  return clean ? { ...clean, bands: clean.bands.map((b) => ({ ...b })) } : null;
}

export function sanitizeParametricEqPresets(raw: unknown): ParametricEqPreset[] {
  if (!Array.isArray(raw)) return [];
  const out: ParametricEqPreset[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    const clean = sanitizeParametricEqPreset(item);
    if (!clean || !clean.name || seen.has(clean.name)) continue;
    seen.add(clean.name);
    out.push(clean);
    if (out.length >= 100) break;
  }
  return out;
}

export function sanitizeCompressorConfig(raw: unknown): CompressorConfig {
  const c = (raw && typeof raw === 'object' ? raw : {}) as Partial<CompressorConfig>;
  const d = DEFAULTS.compressorConfig;
  return {
    enabled: c.enabled === true,
    thresholdDb: clampFinite(c.thresholdDb, -60, 0, d.thresholdDb),
    ratio: clampFinite(c.ratio, 1, 20, d.ratio),
    attackMs: clampFinite(c.attackMs, 0.1, 500, d.attackMs),
    releaseMs: clampFinite(c.releaseMs, 10, 2000, d.releaseMs),
    makeupDb: clampFinite(c.makeupDb, -12, 24, d.makeupDb),
  };
}

export function sanitizeReverbPresetId(raw: unknown): string {
  return typeof raw === 'string' ? raw.trim().slice(0, 40) : '';
}

export function sanitizeReverbWetMix(raw: unknown): number {
  const n = Number(raw);
  if (!Number.isFinite(n)) return DEFAULTS.reverbWetMix;
  return Math.max(0, Math.min(1, Math.round(n * 100) / 100));
}

export function sanitizePitchRatio(raw: unknown): number {
  const n = clampFinite(raw, 0.5, 2, 1);
  return Math.round(n * 1000) / 1000;
}

export function sanitizeOutputMode(raw: unknown): OutputMode {
  return raw === 'float' || raw === 'int16' || raw === 'lowLatency' ? raw : 'auto';
}

export function sanitizeUsbVolumeMode(raw: unknown): UsbVolumeMode {
  return raw === 'hardware' || raw === 'fixed_0db' ? raw : 'digital';
}

export function sanitizeUsbDigitalVolumePercent(raw: unknown): number {
  return Math.round(clampFinite(raw, 0, 100, DEFAULTS.usbDigitalVolumePercent));
}

export function sanitizeUsbHardwareVolumeDb(raw: unknown): number {
  return clampFinite(raw, -60, 0, DEFAULTS.usbHardwareVolumeDb);
}

export function sanitizeStatusBarLyricMode(raw: unknown): StatusBarLyricMode {
  return raw === 'off' || raw === 'floating' || raw === 'coloros' || raw === 'superlyric'
    ? raw
    : 'auto';
}

export function sanitizeStringList(raw: unknown, max = 2000): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    const v = typeof item === 'string' ? item.trim() : '';
    if (!v || seen.has(v)) continue;
    seen.add(v);
    out.push(v);
    if (out.length >= max) break;
  }
  return out;
}

/**
 * v2.6 原生 bridge 契約（由原生 agent 在 echoPlayer 上實作）。
 * 這裡以結構型別存取：bridge 尚未落地 / 桌面與網頁版缺方法時安全略過，
 * 不影響設定持久化；setReverseEnabled 缺方法視為不支援並回滾。
 */
export interface V26NativeBridge {
  setParametricEq?(preset: ParametricEqPreset): Promise<unknown>;
  setCompressorConfig?(config: CompressorConfig): Promise<unknown>;
  setReverbPreset?(presetId: string, wetMix: number): Promise<unknown>;
  setPitchRatio?(ratio: number): Promise<unknown>;
  setReverseEnabled?(enabled: boolean): Promise<{ ok: boolean; error?: string }>;
  setOutputMode?(mode: OutputMode): Promise<unknown>;
  setDitherEnabled?(enabled: boolean): Promise<unknown>;
  setLyricDisplayModes?(modes: LyricDisplayModes): Promise<unknown>;
  setUsbAudioConfig?(
    config: { enabled: boolean } & UsbAudioOptions,
  ): Promise<unknown>;
  getUsbAudioState?(): Promise<unknown>;
  requestUsbAudioPermission?(): Promise<unknown>;
  getSignalPath?(): Promise<unknown>;
  setV27Config?(config: V27Settings): Promise<unknown>;
  setV28Config?(config: V28Settings): Promise<unknown>;
}

function v26Native(): V26NativeBridge {
  return echoPlayer as unknown as V26NativeBridge;
}

function pushV26(call: () => Promise<unknown> | unknown): void {
  try {
    void Promise.resolve(call()).catch(() => {});
  } catch {
    // bridge 缺失或同步拋錯：設定已持久化，不讓 UI 崩潰
  }
}

const EMPTY_PARAMETRIC_PRESET: ParametricEqPreset = {
  name: '',
  inputGainDb: 0,
  outputGainDb: 0,
  bands: [],
};

export const useSettingsStore = defineStore('settings', () => {
  const appearance = ref<AppearanceMode>(DEFAULTS.appearance);
  const accentMode = ref<AccentThemeMode>(DEFAULTS.accentMode);
  const liquidGlassPreset = ref<LiquidGlassPreset>(DEFAULTS.liquidGlassPreset);
  const liquidGlassIntensity = ref<number>(DEFAULTS.liquidGlassIntensity);
  const locale = ref<AppLocale>(DEFAULTS.locale);
  const lyricFontSize = ref<LyricFontSize>(DEFAULTS.lyricFontSize);
  const lyricRenderMode = ref<LyricRenderMode>(DEFAULTS.lyricRenderMode);
  const quality = ref<AudioQuality>(DEFAULTS.quality);
  const songEffectId = ref<SongEffectId>(DEFAULTS.songEffectId);
  const eqPreset = ref<EqPresetId>(DEFAULTS.eqPreset);
  const eqBands = ref<number[]>([...DEFAULTS.eqBands]);
  const spatialEffectId = ref<string>(DEFAULTS.spatialEffectId);
  const spatialEffectName = ref<string>(DEFAULTS.spatialEffectName);
  const spatialEffectSource = ref<SpatialEffectSource>(DEFAULTS.spatialEffectSource);
  const spatialEffectUrl = ref<string>(DEFAULTS.spatialEffectUrl);
  const spatialEffectWetMix = ref<number>(DEFAULTS.spatialEffectWetMix);
  const transitionFadeMs = ref<TrackTransitionFadeMs>(DEFAULTS.transitionFadeMs);
  const transitionMode = ref<TransitionModeId>(DEFAULTS.transitionMode);
  const transitionDurationMs = ref<number>(DEFAULTS.transitionDurationMs);
  const transitionBeatSync = ref<boolean>(DEFAULTS.transitionBeatSync);
  const playbackFadeInEnabled = ref<boolean>(DEFAULTS.playbackFadeInEnabled);
  const playbackFadeInMs = ref<number>(DEFAULTS.playbackFadeInMs);
  const volumeLeveling = ref<boolean>(DEFAULTS.volumeLeveling);
  const volumeTargetLufs = ref<number>(DEFAULTS.volumeTargetLufs);
  const outputGainDb = ref<OutputGainDb>(DEFAULTS.outputGainDb);
  const sleepComfortEnabled = ref<boolean>(DEFAULTS.sleepComfortEnabled);
  const lyricOffsets = ref<Record<string, number>>({});
  const showTranslation = ref<boolean>(DEFAULTS.showTranslation);
  const lyricsToTraditional = ref<boolean>(DEFAULTS.lyricsToTraditional);
  const albumDisplayMode = ref<'grid' | 'stack' | 'shelf'>(DEFAULTS.albumDisplayMode);
  const showRomanization = ref<boolean>(DEFAULTS.showRomanization ?? true);
  const showCoverLyricsPreview = ref<boolean>(DEFAULTS.showCoverLyricsPreview);
  const coverLyricsFontSize = ref<LyricFontSize>(DEFAULTS.coverLyricsFontSize ?? 'large');
  const showLockScreenLyrics = ref<boolean>(DEFAULTS.showLockScreenLyrics);
  const defaultPlaylistSort = ref<PlaylistSortMode>(DEFAULTS.defaultPlaylistSort ?? 'default');
  const keepScreenOnMode = ref<KeepScreenOnMode>(DEFAULTS.keepScreenOnMode);
  const desktopLyricsEnabled = ref<boolean>(DEFAULTS.desktopLyricsEnabled);
  const desktopLyricsDualLine = ref<boolean>(DEFAULTS.desktopLyricsDualLine);
  const desktopLyricsFontSize = ref<LyricFontSize>(DEFAULTS.desktopLyricsFontSize);
  const desktopLyricsColor = ref<DesktopLyricsColorPreset>(DEFAULTS.desktopLyricsColor);
  const desktopLyricsStyle = ref<DesktopLyricsStyle>(DEFAULTS.desktopLyricsStyle);
  const desktopLyricsShowInApp = ref<boolean>(DEFAULTS.desktopLyricsShowInApp);
  const landscapeDefaultMode = ref<LandscapeStageMode>(DEFAULTS.landscapeDefaultMode);
  const desktopAmbientTint = ref<boolean>(DEFAULTS.desktopAmbientTint ?? true);
  const desktopCloseToTray = ref<boolean>(DEFAULTS.desktopCloseToTray ?? true);
  const desktopUiScale = ref<number>(DEFAULTS.desktopUiScale ?? 100);
  const desktopDoubleClickMode = ref<DesktopDoubleClickMode>(DEFAULTS.desktopDoubleClickMode ?? 'play-all');
  const desktopShowTitlebarFullscreen = ref<boolean>(DEFAULTS.desktopShowTitlebarFullscreen ?? false);
  const desktopShowSearchHotwords = ref<boolean>(DEFAULTS.desktopShowSearchHotwords ?? true);
  const desktopFontFamily = ref<DesktopFontPreset>(DEFAULTS.desktopFontFamily ?? 'system');
  const desktopGlobalShortcuts = ref<boolean>(DEFAULTS.desktopGlobalShortcuts ?? true);
  const desktopSpectrumEnabled = ref<boolean>(DEFAULTS.desktopSpectrumEnabled ?? true);
  const desktopImmersiveMotion = ref<boolean>(DEFAULTS.desktopImmersiveMotion ?? true);
  const desktopCustomShortcuts = ref<Record<string, string>>({});
  const desktopHiddenSidebarItems = ref<string[]>([]);
  const desktopPinnedPluginIds = ref<string[]>([]);
  const desktopUnpinnedPluginIds = ref<string[]>([]);
  const defaultConnectAllowControlled = true;
  const connectAllowControlled = ref<boolean>(defaultConnectAllowControlled);
  const connectPhoneHostMigratedV285 = ref<boolean>(true);
  const connectExclusivePlayback = ref<boolean>(true);
  const connectContinuePromptEnabled = ref<boolean>(true);
  const enableSplashAnimation = ref<boolean>(DEFAULTS.enableSplashAnimation ?? false);
  const mobileHiddenTabs = ref<string[]>([]);
  const uiFormFactorMode = ref<UiFormFactorOverride>(DEFAULTS.uiFormFactorMode ?? 'auto');
  const carAutoResumeOnLaunch = ref<boolean>(DEFAULTS.carAutoResumeOnLaunch ?? true);
  const audioSourcePriority = ref<string[]>(['kugou']);
  const autoSkipUnplayableEnabled = ref<boolean>(true);
  const localOfflineModeEnabled = ref<boolean>(true);
  const motionCoverEnabled = ref<boolean>(true);
  const spectrumBarsEnabled = ref<boolean>(false);
  const spectrumBarsDensity = ref<SpectrumBarsDensity>('standard');
  const spectrumBarsHeight = ref<SpectrumBarsHeight>('standard');
  const spectrumBarsMirror = ref<boolean>(false);
  const hrBadgeStyle = ref<'gold' | 'silver' | 'outline'>('gold');
  const coverWallpaperEnabled = ref<boolean>(false);
  const itunesEnabled = ref<boolean>(true);
  const itunesCountry = ref<ItunesCountry>('TW');
  const animatedArtworkEnabled = ref<boolean>(true);
  // v2.8.1 播放介面
  const lyricFontSizePx = ref<number>(DEFAULTS.lyricFontSizePx ?? 24);
  const lyricCentered = ref<boolean>(false);
  const fluidThemeMode = ref<FluidThemeMode>('dark');
  const fluidDynamicEnabled = ref<boolean>(true);
  const hideStatusBarInPlayer = ref<boolean>(false);
  // 滑桿改 px 時同步舊分級欄位（TV / 桌面仍吃分級），避免 watch 互相覆寫。
  let suppressLyricTierSync = false;
  function setLyricFontSizePx(px: number) {
    const clean = sanitizeLyricFontPx(px, lyricFontSize.value);
    lyricFontSizePx.value = clean;
    const tier = lyricPxToTier(clean);
    if (lyricFontSize.value !== tier) {
      suppressLyricTierSync = true;
      lyricFontSize.value = tier;
      void nextTick(() => {
        suppressLyricTierSync = false;
      });
    }
  }
  watch(lyricFontSize, (tier) => {
    if (suppressLyricTierSync) return;
    // px 已落在該分級範圍內（滑桿微調 / hydrate 還原）就不覆寫，
    // 只有分級被外部（舊分段控制、TV）改到不同檔位才換算。
    if (lyricPxToTier(lyricFontSizePx.value) === tier) return;
    lyricFontSizePx.value = sanitizeLyricFontPx(undefined, tier);
  });
  // v2.6
  const eqMode = ref<EqMode>(DEFAULTS.eqMode);
  const parametricEqPreset = ref<ParametricEqPreset | null>(null);
  const parametricEqPresets = ref<ParametricEqPreset[]>([]);
  const compressorConfig = ref<CompressorConfig>({ ...DEFAULTS.compressorConfig });
  const reverbPresetId = ref<string>(DEFAULTS.reverbPresetId);
  const reverbWetMix = ref<number>(DEFAULTS.reverbWetMix);
  const pitchRatio = ref<number>(DEFAULTS.pitchRatio);
  const reverseEnabled = ref<boolean>(DEFAULTS.reverseEnabled);
  const outputMode = ref<OutputMode>(DEFAULTS.outputMode);
  const ditherEnabled = ref<boolean>(DEFAULTS.ditherEnabled);
  const usbExclusiveEnabled = ref<boolean>(DEFAULTS.usbExclusiveEnabled);
  const usbPromptOnInsert = ref<boolean>(DEFAULTS.usbPromptOnInsert);
  const usbVolumeMode = ref<UsbVolumeMode>(DEFAULTS.usbVolumeMode);
  const usbDigitalVolumePercent = ref<number>(DEFAULTS.usbDigitalVolumePercent);
  const usbHardwareVolumeDb = ref<number>(DEFAULTS.usbHardwareVolumeDb);
  const hiddenSongKeys = ref<string[]>([]);
  const hiddenFolders = ref<string[]>([]);
  const filterUnder60Sec = ref<boolean>(DEFAULTS.filterUnder60Sec);
  const carBluetoothLyricsEnabled = ref<boolean>(DEFAULTS.carBluetoothLyricsEnabled);
  const notificationLyricsEnabled = ref<boolean>(DEFAULTS.notificationLyricsEnabled);
  const statusBarLyricMode = ref<StatusBarLyricMode>(DEFAULTS.statusBarLyricMode);
  const v27 = ref<V27Settings>(structuredClone(DEFAULT_V27_SETTINGS));
  const v28 = ref<V28Settings>(structuredClone(DEFAULT_V28_SETTINGS));
  // v1.0.1 crossfade 細則 + per-output 設定檔
  const crossfade = ref<CrossfadeSettings>(
    crossfadeSettingsFromLegacyTransition(DEFAULTS.transitionMode, DEFAULTS.transitionDurationMs),
  );
  const outputProfiles = ref<OutputProfile[]>([]);
  const outputProfilesEnabled = ref<boolean>(true);
  const currentOutputDevice = ref<OutputDeviceIdentity>(buildOutputDeviceIdentity(null));
  /** 目前裝置是否已由原生偵測確認（未確認前不記錄設定檔，避免寫進未知檔）。 */
  const currentOutputDeviceKnown = ref<boolean>(false);

  function getEffectiveAudioSourceOrder(activePluginIds: string[]): string[] {
    const activeSet = new Set(activePluginIds.map((x) => String(x || '').trim()).filter(Boolean));
    const ordered: string[] = [];
    for (const id of sanitizeAudioSourcePriority(audioSourcePriority.value)) {
      if (id === 'kugou' || activeSet.has(id)) {
        if (!ordered.includes(id)) ordered.push(id);
      }
    }
    if (!ordered.includes('kugou')) ordered.unshift('kugou');
    for (const pid of activeSet) {
      if (!ordered.includes(pid)) ordered.push(pid);
    }
    return ordered;
  }

  function moveAudioSourcePriority(id: string, delta: -1 | 1, activePluginIds: string[]) {
    const list = getEffectiveAudioSourceOrder(activePluginIds);
    const idx = list.indexOf(id);
    if (idx < 0) return;
    const nextIdx = idx + delta;
    if (nextIdx < 0 || nextIdx >= list.length) return;
    const copy = list.slice();
    const [moved] = copy.splice(idx, 1);
    copy.splice(nextIdx, 0, moved);
    audioSourcePriority.value = sanitizeAudioSourcePriority(copy);
  }

  function promoteAudioSourceToTop(id: string, activePluginIds: string[]) {
    const list = getEffectiveAudioSourceOrder(activePluginIds);
    if (!list.includes(id)) return;
    audioSourcePriority.value = sanitizeAudioSourcePriority([id, ...list.filter((x) => x !== id)]);
  }

  function resetAudioSourcePriority() {
    audioSourcePriority.value = ['kugou'];
  }

  function applyDesktopVisualPrefs() {
    if (typeof document === 'undefined' || !isDesktopUiMode()) return;
    const root = document.documentElement;
    const scalePct = sanitizeDesktopUiScale(desktopUiScale.value);
    root.style.setProperty('--dt-ui-scale', String(scalePct / 100));
    (root.style as unknown as Record<string, string>).zoom = scalePct === 100 ? '' : `${scalePct}%`;
    const fontStack = DESKTOP_FONT_STACKS[sanitizeDesktopFontFamily(desktopFontFamily.value)];
    root.style.setProperty('--dt-font-sans', fontStack);
  }
  const hapticsEnabled = ref<boolean>(DEFAULTS.hapticsEnabled);
  const autoCheckUpdate = ref<boolean>(DEFAULTS.autoCheckUpdate);
  const audioCacheMaxMb = ref<AudioCacheLimitMb>(DEFAULTS.audioCacheMaxMb);
  const updateMirrorMode = ref<UpdateMirrorMode>(DEFAULTS.updateMirrorMode);
  const updateChannel = ref<UpdateChannel>(DEFAULTS.updateChannel);
  const customUpdateMirror = ref<string>(DEFAULTS.customUpdateMirror);

  const systemPrefersDark = ref<boolean>(
    typeof window !== 'undefined' && window.matchMedia?.('(prefers-color-scheme: dark)').matches,
  );

  if (typeof window !== 'undefined' && window.matchMedia) {
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    mq.addEventListener?.('change', (ev) => {
      systemPrefersDark.value = ev.matches;
    });
  }

  const isDark = computed(() => {
    if (appearance.value === 'dark') return true;
    if (appearance.value === 'light') return false;
    return systemPrefersDark.value;
  });

  function applyThemeClass(forceDarkStatusBar = false) {
    if (typeof document === 'undefined') return;
    document.documentElement.classList.toggle('dark', isDark.value);
    document.documentElement.style.colorScheme = isDark.value ? 'dark' : 'light';
    document.documentElement.style.backgroundColor = isDark.value ? '#000000' : '#ffffff';
    try {
      localStorage.setItem('melune.theme.fast', appearance.value);
    } catch {
      // ignore storage quota errors
    }
    void echoSystem.setStatusBarStyle(!isDark.value && !forceDarkStatusBar);
  }

  watch(isDark, () => applyThemeClass(), { immediate: true });
  watch(
    [isDark, liquidGlassPreset],
    () => {
      const cleanPreset = sanitizeLiquidGlassPreset(liquidGlassPreset.value);
      if (cleanPreset !== liquidGlassPreset.value) {
        liquidGlassPreset.value = cleanPreset;
      }
      liquidGlassIntensity.value = presetToLegacyIntensity(cleanPreset);
      applyLiquidGlassToDocument(cleanPreset, isDark.value);
    },
    { immediate: true },
  );
  watch(
    locale,
    (loc) => {
      applyLocaleToDocument(resolveEffectiveLocale(loc));
    },
    { immediate: true },
  );
  function pushPlaybackPolicyToNative() {
    void echoPlayer.setPlaybackPolicy?.({
      autoSkipUnplayable: autoSkipUnplayableEnabled.value,
      localOfflineMode: localOfflineModeEnabled.value,
    });
  }
  watch([autoSkipUnplayableEnabled, localOfflineModeEnabled], () => {
    pushPlaybackPolicyToNative();
  });

  function pushTransitionConfigToNative() {
    if (typeof echoPlayer.setTransitionConfig === 'function') {
      void echoPlayer.setTransitionConfig({
        mode: transitionMode.value,
        durationMs: transitionDurationMs.value,
        beatSync: transitionBeatSync.value,
        fadeInEnabled: playbackFadeInEnabled.value,
        fadeInMs: sanitizeFadeInMs(playbackFadeInMs.value),
        crossfadeAutoEnabled: crossfade.value.autoEnabled,
        crossfadeAutoDurationMs: crossfade.value.autoDurationMs,
        crossfadeManualEnabled: crossfade.value.manualEnabled,
        crossfadeManualDurationMs: crossfade.value.manualDurationMs,
        gaplessEnabled: crossfade.value.gaplessEnabled,
      });
    } else {
      void echoPlayer.setTransitionFadeMs?.(transitionDurationMs.value);
    }
  }

  // v1.0.1：crossfade 細則與舊 transitionMode 雙向同步（舊欄位保留給
  // 原生自動轉場風格、桌面與診斷顯示；細則為自動／手動／gapless 的權威來源）。
  let syncingTransitionLegacy = false;
  function syncLegacyTransitionFromCrossfade() {
    syncingTransitionLegacy = true;
    try {
      if (crossfade.value.gaplessEnabled) {
        transitionMode.value = 'gapless';
      } else if (crossfade.value.autoEnabled) {
        if (transitionMode.value === 'off' || transitionMode.value === 'gapless') {
          transitionMode.value = 'rhythm';
        }
      } else {
        transitionMode.value = 'off';
      }
      transitionDurationMs.value = crossfade.value.autoDurationMs;
    } finally {
      syncingTransitionLegacy = false;
    }
  }

  function setCrossfadeSettings(partial: Partial<CrossfadeSettings>) {
    if (!partial || typeof partial !== 'object') return;
    const merged: CrossfadeSettings = { ...crossfade.value, ...partial };
    // 使用者明確開啟自動 crossfade 時，gapless 必須讓位（互斥不靜默失效，
    // UI 會顯示目前生效的是哪一個）；反之開啟 gapless 時自動 crossfade 關閉。
    if (partial.autoEnabled === true && partial.gaplessEnabled === undefined) {
      merged.gaplessEnabled = false;
    }
    if (partial.gaplessEnabled === true && partial.autoEnabled === undefined) {
      merged.autoEnabled = false;
    }
    crossfade.value = sanitizeCrossfadeSettings(merged);
    syncLegacyTransitionFromCrossfade();
    pushTransitionConfigToNative();
  }

  function pushLoudnessConfigToNative() {
    if (typeof echoPlayer.setLoudnessConfig === 'function') {
      void echoPlayer.setLoudnessConfig({
        enabled: volumeLeveling.value,
        targetLufs: sanitizeTargetLufs(volumeTargetLufs.value),
      });
    } else {
      void echoPlayer.setVolumeLeveling?.(volumeLeveling.value);
    }
  }

  function syncEqToNative() {
    if (eqMode.value === 'parametric') {
      // 參數模式只推參數預設，絕不覆寫圖形 eqBands / eqPreset。
      const preset = cloneParametricEqPreset(parametricEqPreset.value) ?? {
        ...EMPTY_PARAMETRIC_PRESET,
        bands: [],
      };
      pushV26(() => v26Native().setParametricEq?.(preset));
      return;
    }
    // 圖形模式先清掉原生參數 EQ（空預設 = 平直），再推圖形設定。
    pushV26(() =>
      v26Native().setParametricEq?.({ ...EMPTY_PARAMETRIC_PRESET, bands: [] }),
    );
    if (eqPreset.value === 'custom') {
      void echoPlayer.setEqBands?.(eqBands.value);
    } else {
      void echoPlayer.setEqPreset(eqPreset.value);
    }
  }

  function applyEqPreset(preset: Exclude<EqPresetId, 'custom'>) {
    const clean = sanitizeEqPreset(preset) as Exclude<EqPresetId, 'custom'>;
    eqMode.value = 'graphic';
    eqPreset.value = clean;
    eqBands.value = [...(EQ_PRESET_BANDS[clean] || EQ_PRESET_BANDS.flat)];
    syncEqToNative();
  }

  function setEqBandGain(index: number, gainDb: number) {
    if (index < 0 || index >= EQ_BAND_FREQUENCIES.length) return;
    const clamped = Math.max(-12, Math.min(12, Math.round(Number(gainDb) * 10) / 10));
    const next = [...eqBands.value];
    next[index] = Number.isFinite(clamped) ? clamped : 0;
    eqBands.value = next;
    eqPreset.value = 'custom';
    if (eqMode.value !== 'graphic') {
      eqMode.value = 'graphic';
      pushV26(() =>
        v26Native().setParametricEq?.({ ...EMPTY_PARAMETRIC_PRESET, bands: [] }),
      );
    }
    void echoPlayer.setEqBands?.(next);
  }

  function resetEq() {
    applyEqPreset('flat');
  }

  function setSpatialEffectState(payload: {
    id: string;
    name: string;
    source: 'artist' | 'headphone' | 'market' | 'local';
    url?: string;
  }) {
    // 空間音效與混響共用卷積路徑，互斥：啟用空間音效即關混響。
    if (payload.id && reverbPresetId.value) {
      reverbPresetId.value = '';
      pushReverbToNative();
    }
    spatialEffectId.value = payload.id;
    spatialEffectName.value = payload.name;
    spatialEffectSource.value = payload.source;
    spatialEffectUrl.value = payload.url || '';
  }

  function clearSpatialEffectState() {
    spatialEffectId.value = '';
    spatialEffectName.value = '';
    spatialEffectSource.value = '';
    spatialEffectUrl.value = '';
    void echoPlayer.clearSpatialEffect?.();
  }


  // ---- v2.6 音訊鏈 / USB / 曲庫 / 歌詞顯示 ----
  // 方法與 watcher 都可能推送同一份設定，以簽名去重避免原生重複 configure。
  const v26PushedSig = new Map<string, string>();
  function pushV26Once(key: string, payload: unknown, call: () => Promise<unknown> | unknown) {
    const sig = JSON.stringify(payload);
    if (v26PushedSig.get(key) === sig) return;
    v26PushedSig.set(key, sig);
    pushV26(call);
  }

  function setEqMode(mode: EqMode) {
    eqMode.value = sanitizeEqMode(mode);
    syncEqToNative();
  }

  function applyParametricEqPreset(
    preset: ParametricEqPreset,
    opts: { saveAsCurrent?: boolean } = {},
  ): ParametricEqPreset | null {
    const clean = cloneParametricEqPreset(preset);
    if (!clean) return null;
    eqMode.value = 'parametric';
    if (opts.saveAsCurrent !== false) {
      parametricEqPreset.value = clean;
    }
    // saveAsCurrent=false 為預覽：只推原生，不覆寫已存的目前預設。
    pushV26(() => v26Native().setParametricEq?.(cloneParametricEqPreset(clean) ?? clean));
    return clean;
  }

  function saveParametricEqPreset(name?: string): ParametricEqPreset | null {
    const current = cloneParametricEqPreset(parametricEqPreset.value);
    if (!current) return null;
    const cleanName =
      (typeof name === 'string' ? name.trim() : '') ||
      current.name ||
      `Preset ${parametricEqPresets.value.length + 1}`;
    const saved: ParametricEqPreset = { ...current, name: cleanName.slice(0, 80) };
    parametricEqPreset.value = cloneParametricEqPreset(saved);
    parametricEqPresets.value = sanitizeParametricEqPresets([
      saved,
      ...parametricEqPresets.value.filter((p) => p.name !== saved.name),
    ]);
    return cloneParametricEqPreset(saved);
  }

  function deleteParametricEqPreset(name: string): boolean {
    const clean = typeof name === 'string' ? name.trim() : '';
    if (!clean) return false;
    const before = parametricEqPresets.value.length;
    parametricEqPresets.value = parametricEqPresets.value.filter((p) => p.name !== clean);
    return parametricEqPresets.value.length !== before;
  }

  function pushCompressorToNative() {
    const config = sanitizeCompressorConfig(compressorConfig.value);
    pushV26Once('compressor', config, () => v26Native().setCompressorConfig?.(config));
  }

  function setCompressorConfig(partial: Partial<CompressorConfig>) {
    compressorConfig.value = sanitizeCompressorConfig({
      ...compressorConfig.value,
      ...(partial ?? {}),
    });
    pushCompressorToNative();
  }

  function pushReverbToNative() {
    const payload = {
      presetId: sanitizeReverbPresetId(reverbPresetId.value),
      wetMix: sanitizeReverbWetMix(reverbWetMix.value),
    };
    pushV26Once('reverb', payload, () =>
      v26Native().setReverbPreset?.(payload.presetId, payload.wetMix),
    );
  }

  function setReverbPreset(id: string, wetMix?: number) {
    const cleanId = sanitizeReverbPresetId(id);
    if (wetMix !== undefined) reverbWetMix.value = sanitizeReverbWetMix(wetMix);
    reverbPresetId.value = cleanId;
    if (cleanId && spatialEffectId.value) {
      // 混響與空間音效互斥：啟用混響即清空間音效。
      spatialEffectId.value = '';
      spatialEffectName.value = '';
      spatialEffectSource.value = '';
      spatialEffectUrl.value = '';
      void echoPlayer.clearSpatialEffect?.();
    }
    pushReverbToNative();
  }

  function setPitchRatio(ratio: number) {
    pitchRatio.value = sanitizePitchRatio(ratio);
    const clean = pitchRatio.value;
    pushV26Once('pitch', clean, () => v26Native().setPitchRatio?.(clean));
  }

  async function setReverseEnabled(
    enabled: boolean,
  ): Promise<{ ok: boolean; error?: string }> {
    const prev = reverseEnabled.value;
    const next = Boolean(enabled);
    reverseEnabled.value = next;
    const bridge = v26Native();
    if (typeof bridge.setReverseEnabled !== 'function') {
      reverseEnabled.value = prev;
      return { ok: false, error: 'unsupported' };
    }
    try {
      const res = await bridge.setReverseEnabled(next);
      if (!res || res.ok !== true) {
        reverseEnabled.value = prev;
        return { ok: false, error: res?.error || 'reverse_failed' };
      }
      return { ok: true };
    } catch (err) {
      reverseEnabled.value = prev;
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }

  function setOutputMode(mode: OutputMode) {
    outputMode.value = sanitizeOutputMode(mode);
    const clean = outputMode.value;
    pushV26Once('outputMode', clean, () => v26Native().setOutputMode?.(clean));
  }

  function setDitherEnabled(enabled: boolean) {
    ditherEnabled.value = Boolean(enabled);
    const clean = ditherEnabled.value;
    pushV26Once('dither', clean, () => v26Native().setDitherEnabled?.(clean));
  }

  function usbAudioConfigPayload(): { enabled: boolean } & UsbAudioOptions {
    return {
      enabled: usbExclusiveEnabled.value,
      promptOnInsert: usbPromptOnInsert.value,
      volumeMode: sanitizeUsbVolumeMode(usbVolumeMode.value),
      digitalVolumePercent: sanitizeUsbDigitalVolumePercent(usbDigitalVolumePercent.value),
      hardwareVolumeDb: sanitizeUsbHardwareVolumeDb(usbHardwareVolumeDb.value),
    };
  }

  function pushUsbAudioConfigToNative() {
    const payload = usbAudioConfigPayload();
    pushV26Once('usb', payload, () => v26Native().setUsbAudioConfig?.(payload));
  }

  function setUsbExclusiveEnabled(enabled: boolean, opts: { fromNative?: boolean } = {}) {
    usbExclusiveEnabled.value = Boolean(enabled);
    if (opts.fromNative) {
      // 原生 fallback 回報：只同步狀態並標記已推送，避免再推一次造成重複 configure。
      v26PushedSig.set('usb', JSON.stringify(usbAudioConfigPayload()));
      return;
    }
    pushUsbAudioConfigToNative();
  }

  function setUsbAudioOptions(
    partial: Partial<UsbAudioOptions & { enabled: boolean }>,
  ) {
    if (!partial || typeof partial !== 'object') return;
    if (typeof partial.promptOnInsert === 'boolean') {
      usbPromptOnInsert.value = partial.promptOnInsert;
    }
    if (partial.volumeMode !== undefined) usbVolumeMode.value = sanitizeUsbVolumeMode(partial.volumeMode);
    if (partial.digitalVolumePercent !== undefined) {
      usbDigitalVolumePercent.value = sanitizeUsbDigitalVolumePercent(partial.digitalVolumePercent);
    }
    if (partial.hardwareVolumeDb !== undefined) {
      usbHardwareVolumeDb.value = sanitizeUsbHardwareVolumeDb(partial.hardwareVolumeDb);
    }
    if (typeof partial.enabled === 'boolean') usbExclusiveEnabled.value = partial.enabled;
    pushUsbAudioConfigToNative();
  }

  async function getUsbAudioState(): Promise<unknown> {
    try {
      return (await v26Native().getUsbAudioState?.()) ?? null;
    } catch {
      return null;
    }
  }

  async function requestUsbAudioPermission(): Promise<unknown> {
    try {
      return (await v26Native().requestUsbAudioPermission?.()) ?? null;
    } catch {
      return null;
    }
  }

  async function getSignalPath(): Promise<unknown> {
    try {
      return (await v26Native().getSignalPath?.()) ?? null;
    } catch {
      return null;
    }
  }

  /** v2.7：把整包設定推給原生（USB/DSP/RG/網路緩衝/編碼等）。 */
  function pushV27ConfigToNative() {
    const payload = sanitizeV27Settings(v27.value);
    pushV26Once('v27', payload, () => v26Native().setV27Config?.(payload));
  }

  /** v2.7：局部更新設定（深層合併一層），自動清洗、持久化並推原生。 */
  function patchV27(partial: Partial<V27Settings>) {
    if (!partial || typeof partial !== 'object') return;
    const merged: Record<string, unknown> = { ...v27.value };
    for (const [key, value] of Object.entries(partial)) {
      const current = (v27.value as unknown as Record<string, unknown>)[key];
      if (
        value && typeof value === 'object' && !Array.isArray(value) &&
        current && typeof current === 'object' && !Array.isArray(current)
      ) {
        merged[key] = { ...(current as object), ...(value as object) };
      } else {
        merged[key] = value;
      }
    }
    v27.value = sanitizeV27Settings(merged);
    pushV27ConfigToNative();
  }

  function resetV27() {
    v27.value = structuredClone(DEFAULT_V27_SETTINGS);
    pushV27ConfigToNative();
  }

  /** v2.8：把整包設定推給原生（投放/DSD/HiRes Direct 等）。 */
  function pushV28ConfigToNative() {
    const payload = sanitizeV28Settings(v28.value);
    pushV26Once('v28', payload, () => v26Native().setV28Config?.(payload));
  }

  /** v2.8：局部更新設定（深層合併一層），自動清洗、持久化並推原生。 */
  function patchV28(partial: Partial<V28Settings>) {
    if (!partial || typeof partial !== 'object') return;
    const merged: Record<string, unknown> = { ...v28.value };
    for (const [key, value] of Object.entries(partial)) {
      const current = (v28.value as unknown as Record<string, unknown>)[key];
      if (
        value && typeof value === 'object' && !Array.isArray(value) &&
        current && typeof current === 'object' && !Array.isArray(current)
      ) {
        merged[key] = { ...(current as object), ...(value as object) };
      } else {
        merged[key] = value;
      }
    }
    v28.value = sanitizeV28Settings(merged);
    pushV28ConfigToNative();
  }

  function resetV28() {
    v28.value = structuredClone(DEFAULT_V28_SETTINGS);
    pushV28ConfigToNative();
  }

  function hideSong(key: string) {
    const clean = typeof key === 'string' ? key.trim() : '';
    if (!clean || hiddenSongKeys.value.includes(clean)) return;
    hiddenSongKeys.value = sanitizeStringList([...hiddenSongKeys.value, clean]);
  }

  function unhideSong(key: string) {
    const clean = typeof key === 'string' ? key.trim() : '';
    hiddenSongKeys.value = hiddenSongKeys.value.filter((k) => k !== clean);
  }

  function hideFolder(folder: string) {
    const clean = typeof folder === 'string' ? folder.trim() : '';
    if (!clean || hiddenFolders.value.includes(clean)) return;
    hiddenFolders.value = sanitizeStringList([...hiddenFolders.value, clean]);
  }

  function unhideFolder(folder: string) {
    const clean = typeof folder === 'string' ? folder.trim() : '';
    hiddenFolders.value = hiddenFolders.value.filter((f) => f !== clean);
  }

  function clearHidden(scope: 'songs' | 'folders' | 'all' = 'all') {
    if (scope === 'songs' || scope === 'all') hiddenSongKeys.value = [];
    if (scope === 'folders' || scope === 'all') hiddenFolders.value = [];
  }

  function setFilterUnder60Sec(enabled: boolean) {
    filterUnder60Sec.value = Boolean(enabled);
  }

  let suppressLyricLegacySync = false;
  function pushLyricDisplayModesToNative() {
    const modes: LyricDisplayModes = {
      carBluetooth: carBluetoothLyricsEnabled.value,
      notification: notificationLyricsEnabled.value,
      statusBarMode: sanitizeStatusBarLyricMode(statusBarLyricMode.value),
    };
    pushV26Once('lyricModes', modes, () => v26Native().setLyricDisplayModes?.(modes));
  }

  function setLyricDisplayModes(partial: Partial<LyricDisplayModes>) {
    if (!partial || typeof partial !== 'object') return;
    if (typeof partial.carBluetooth === 'boolean') {
      carBluetoothLyricsEnabled.value = partial.carBluetooth;
    }
    if (typeof partial.notification === 'boolean') {
      notificationLyricsEnabled.value = partial.notification;
    }
    if (partial.statusBarMode !== undefined) {
      statusBarLyricMode.value = sanitizeStatusBarLyricMode(partial.statusBarMode);
      if (statusBarLyricMode.value === 'floating') desktopLyricsEnabled.value = true;
      if (statusBarLyricMode.value === 'off') desktopLyricsEnabled.value = false;
    }
    // 舊欄位保持同步（鎖定畫面即時歌詞同步仍看它），但不要反向覆寫新欄位。
    suppressLyricLegacySync = true;
    showLockScreenLyrics.value =
      carBluetoothLyricsEnabled.value || notificationLyricsEnabled.value;
    void nextTick(() => {
      suppressLyricLegacySync = false;
    });
    pushLyricDisplayModesToNative();
  }

  // ---- v1.0.1 per-output 設定檔 ----
  // 目前音效設定即「目前裝置」的即時狀態：編輯時自動記錄到目前裝置設定檔，
  // 切換裝置時先記錄舊裝置、再套用新裝置設定檔。新裝置首次出現以目前
  // 設定建檔（不改變聲音）；未知裝置用預設檔（unknown:default），不崩潰。
  let applyingOutputProfile = false;
  let outputProfileCaptureSuppressedKey = '';

  function captureCurrentOutputProfileSettings(): OutputProfileSettings {
    return cloneOutputProfileSettings({
      eqMode: eqMode.value,
      eqPreset: eqPreset.value,
      eqBands: [...eqBands.value],
      parametricEqPreset: cloneParametricEqPreset(parametricEqPreset.value),
      outputGainDb: outputGainDb.value,
      volumeLeveling: volumeLeveling.value,
      volumeTargetLufs: volumeTargetLufs.value,
      outputMode: outputMode.value,
      ditherEnabled: ditherEnabled.value,
      compressorConfig: { ...compressorConfig.value },
      reverbPresetId: reverbPresetId.value,
      reverbWetMix: reverbWetMix.value,
      crossfeedEnabled: v27.value.dsp.crossfeedEnabled,
      crossfeedStrengthDb: v27.value.dsp.crossfeedStrengthDb,
      crossfeedCutoffHz: v27.value.dsp.crossfeedCutoffHz,
      balance: v27.value.dsp.balance,
      monoEnabled: v27.value.dsp.monoEnabled,
      usbVolumeMode: usbVolumeMode.value,
      usbDigitalVolumePercent: usbDigitalVolumePercent.value,
      usbHardwareVolumeDb: usbHardwareVolumeDb.value,
    });
  }

  function applyOutputProfileSettings(
    rawSettings: OutputProfileSettings,
    kind: OutputDeviceIdentity['kind'],
  ) {
    const s = cloneOutputProfileSettings(rawSettings);
    applyingOutputProfile = true;
    try {
      eqMode.value = s.eqMode;
      eqPreset.value = s.eqPreset;
      eqBands.value = [...s.eqBands];
      parametricEqPreset.value = cloneParametricEqPreset(s.parametricEqPreset);
      outputGainDb.value = sanitizeOutputGainDb(s.outputGainDb);
      volumeLeveling.value = s.volumeLeveling;
      volumeTargetLufs.value = sanitizeTargetLufs(s.volumeTargetLufs);
      outputMode.value = sanitizeOutputMode(s.outputMode);
      ditherEnabled.value = s.ditherEnabled;
      compressorConfig.value = sanitizeCompressorConfig(s.compressorConfig);
      reverbPresetId.value = sanitizeReverbPresetId(s.reverbPresetId);
      reverbWetMix.value = sanitizeReverbWetMix(s.reverbWetMix);
      // 混響與空間音效互斥：套用含混響的設定檔時清掉空間音效（與手動開啟一致）。
      if (reverbPresetId.value && spatialEffectId.value) {
        spatialEffectId.value = '';
        spatialEffectName.value = '';
        spatialEffectSource.value = '';
        spatialEffectUrl.value = '';
        void echoPlayer.clearSpatialEffect?.();
      }
      v27.value = sanitizeV27Settings({
        ...v27.value,
        dsp: {
          crossfeedEnabled: s.crossfeedEnabled,
          crossfeedStrengthDb: s.crossfeedStrengthDb,
          crossfeedCutoffHz: s.crossfeedCutoffHz,
          balance: s.balance,
          monoEnabled: s.monoEnabled,
        },
      });
      // USB 音量只在 USB 裝置套用，避免切到喇叭／藍牙時改掉 DAC 的保存值。
      if (kind === 'usb') {
        usbVolumeMode.value = sanitizeUsbVolumeMode(s.usbVolumeMode);
        usbDigitalVolumePercent.value = sanitizeUsbDigitalVolumePercent(
          s.usbDigitalVolumePercent,
        );
        usbHardwareVolumeDb.value = sanitizeUsbHardwareVolumeDb(s.usbHardwareVolumeDb);
      }
    } finally {
      applyingOutputProfile = false;
    }
    // 推送整條音訊鏈（簽名去重會擋下未變動的通道）。
    syncEqToNative();
    pushCompressorToNative();
    pushReverbToNative();
    pushLoudnessConfigToNative();
    void echoPlayer.setOutputGainDb?.(sanitizeOutputGainDb(outputGainDb.value));
    const cleanOutput = sanitizeOutputMode(outputMode.value);
    pushV26Once('outputMode', cleanOutput, () => v26Native().setOutputMode?.(cleanOutput));
    pushV26Once('dither', ditherEnabled.value, () =>
      v26Native().setDitherEnabled?.(ditherEnabled.value),
    );
    pushV27ConfigToNative();
    if (kind === 'usb') pushUsbAudioConfigToNative();
  }

  /** 把目前音效設定記錄到目前裝置設定檔（編輯時自動呼叫）。 */
  function recordCurrentOutputProfile() {
    if (!hydrated || applyingOutputProfile) return;
    if (!outputProfilesEnabled.value || !currentOutputDeviceKnown.value) return;
    if (outputProfileCaptureSuppressedKey === currentOutputDevice.value.key) return;
    outputProfiles.value = upsertOutputProfile(
      outputProfiles.value,
      currentOutputDevice.value,
      captureCurrentOutputProfileSettings(),
      Date.now(),
    );
  }

  /**
   * 切換到指定輸出裝置：先記錄舊裝置，再套用新裝置設定檔。
   * 同一裝置重複回報只更新名稱，不重新套用（避免播放中被設定檔覆寫編輯）。
   */
  function handleOutputDeviceChanged(identity: OutputDeviceIdentity) {
    const previous = currentOutputDevice.value;
    const wasKnown = currentOutputDeviceKnown.value;
    currentOutputDevice.value = identity;
    currentOutputDeviceKnown.value = true;
    if (wasKnown && previous.key === identity.key) return;
    if (!outputProfilesEnabled.value) return;
    if (wasKnown && outputProfileCaptureSuppressedKey !== previous.key) {
      outputProfiles.value = upsertOutputProfile(
        outputProfiles.value,
        previous,
        captureCurrentOutputProfileSettings(),
        Date.now(),
      );
    }
    outputProfileCaptureSuppressedKey = '';
    const result = resolveOutputDeviceSwitch(
      outputProfiles.value,
      identity,
      captureCurrentOutputProfileSettings(),
      Date.now(),
    );
    outputProfiles.value = result.profiles;
    if (result.applySettings) {
      applyOutputProfileSettings(result.applySettings, identity.kind);
    }
  }

  /** 向原生查詢目前輸出裝置並套用對應設定檔（啟動與手動重新偵測用）。 */
  async function refreshCurrentOutputDevice(): Promise<OutputDeviceIdentity> {
    try {
      const res = await echoPlayer.getCurrentOutputDevice();
      const identity = buildOutputDeviceIdentity({
        kind: res?.kind,
        name: res?.deviceName,
        nativeType: res?.nativeType,
        vendorId: res?.vendorId,
        productId: res?.productId,
      });
      handleOutputDeviceChanged(identity);
      return identity;
    } catch {
      const identity = buildOutputDeviceIdentity(null);
      handleOutputDeviceChanged(identity);
      return identity;
    }
  }

  function setOutputProfilesEnabled(enabled: boolean) {
    outputProfilesEnabled.value = Boolean(enabled);
    if (outputProfilesEnabled.value) {
      // 重新開啟：以目前裝置設定檔為準套用一次（無設定檔則以目前設定建檔）。
      outputProfileCaptureSuppressedKey = '';
      if (currentOutputDeviceKnown.value) {
        const result = resolveOutputDeviceSwitch(
          outputProfiles.value,
          currentOutputDevice.value,
          captureCurrentOutputProfileSettings(),
          Date.now(),
        );
        outputProfiles.value = result.profiles;
        if (result.applySettings) {
          applyOutputProfileSettings(result.applySettings, currentOutputDevice.value.kind);
        }
      } else {
        void refreshCurrentOutputDevice();
      }
    }
  }

  /** 以目前音效設定覆寫指定設定檔（設定頁「編輯」）。 */
  function overwriteOutputProfileWithCurrent(key: string): boolean {
    const existing = findOutputProfile(outputProfiles.value, key);
    if (!existing) return false;
    outputProfiles.value = upsertOutputProfile(
      outputProfiles.value,
      { key: existing.key, kind: existing.kind, name: existing.deviceName, nativeType: -1 },
      captureCurrentOutputProfileSettings(),
      Date.now(),
    );
    if (key === currentOutputDevice.value.key) {
      outputProfileCaptureSuppressedKey = '';
    }
    return true;
  }

  /** 把指定設定檔套用到目前裝置（之後的編輯會記錄到目前裝置設定檔）。 */
  function applyOutputProfileToCurrentDevice(key: string): boolean {
    const existing = findOutputProfile(outputProfiles.value, key);
    if (!existing) return false;
    applyOutputProfileSettings(existing.settings, currentOutputDevice.value.kind);
    recordCurrentOutputProfile();
    return true;
  }

  function deleteOutputProfile(key: string): boolean {
    const before = outputProfiles.value.length;
    outputProfiles.value = removeOutputProfile(outputProfiles.value, key);
    if (outputProfiles.value.length === before) return false;
    // 刪除目前裝置設定檔後，本次停留期間不自動重建；切換裝置後才重新記錄。
    if (key === currentOutputDevice.value.key) {
      outputProfileCaptureSuppressedKey = key;
    }
    return true;
  }

  function renameOutputProfileByKey(key: string, displayName: string) {
    outputProfiles.value = renameOutputProfile(outputProfiles.value, key, displayName);
  }

  /** hydrate / import 後把整條 v2.6 音訊鏈推給原生（各通道簽名去重）。 */
  function pushV26AudioChainToNative() {
    // hydrate / import 明確要求整鏈推送（原生服務可能已重啟），先清去重簽名。
    v26PushedSig.clear();
    syncEqToNative();
    pushCompressorToNative();
    pushReverbToNative();
    const cleanPitch = sanitizePitchRatio(pitchRatio.value);
    pushV26Once('pitch', cleanPitch, () => v26Native().setPitchRatio?.(cleanPitch));
    const cleanOutput = sanitizeOutputMode(outputMode.value);
    pushV26Once('outputMode', cleanOutput, () => v26Native().setOutputMode?.(cleanOutput));
    pushV26Once('dither', ditherEnabled.value, () =>
      v26Native().setDitherEnabled?.(ditherEnabled.value),
    );
    pushUsbAudioConfigToNative();
    pushV27ConfigToNative();
    pushV28ConfigToNative();
    pushLyricDisplayModesToNative();
    if (reverseEnabled.value) {
      // 倒放需原生確認；失敗時 setReverseEnabled 會回滾並持久化關閉狀態。
      void setReverseEnabled(true);
    }
  }

  watch(eqPreset, (preset) => {
    // 參數模式下圖形 preset 變動不推原生、不覆寫 eqBands；hydrate 期間亦不誤觸。
    if (!hydrated || eqMode.value === 'parametric') return;
    if (preset === 'custom') {
      void echoPlayer.setEqBands?.(eqBands.value);
    } else {
      eqBands.value = [...(EQ_PRESET_BANDS[preset] || EQ_PRESET_BANDS.flat)];
      void echoPlayer.setEqPreset(preset);
    }
  });
  watch(spatialEffectWetMix, (wetMix) => {
    if (!hydrated || !spatialEffectId.value) return;
    void echoPlayer.setSpatialEffectWetMix?.(sanitizeWetMix(wetMix));
  });
  watch(transitionFadeMs, (ms) => {
    if (ms === 0 && transitionMode.value !== 'off') {
      transitionMode.value = 'off';
    } else if (ms > 0) {
      transitionDurationMs.value = ms;
    }
    void echoPlayer.setTransitionFadeMs(ms);
  });
  watch([transitionMode, transitionDurationMs, transitionBeatSync, playbackFadeInEnabled, playbackFadeInMs, crossfade], () => {
    pushTransitionConfigToNative();
  }, { deep: true });
  // 舊 UI（桌面彈窗／TV）直接改 transitionMode／duration 時，同步回 crossfade 細則，
  // 手動切歌設定不受影響。
  watch([transitionMode, transitionDurationMs], () => {
    if (!hydrated || syncingTransitionLegacy) return;
    const mode = transitionMode.value;
    const next: CrossfadeSettings = { ...crossfade.value };
    if (mode === 'gapless') {
      next.gaplessEnabled = true;
      next.autoEnabled = false;
    } else if (mode === 'off') {
      next.autoEnabled = false;
      next.gaplessEnabled = false;
    } else {
      next.autoEnabled = true;
      next.gaplessEnabled = false;
      if (transitionDurationMs.value > 0) {
        next.autoDurationMs = sanitizeAutoCrossfadeMs(transitionDurationMs.value);
      }
    }
    const clean = sanitizeCrossfadeSettings(next);
    if (JSON.stringify(clean) !== JSON.stringify(crossfade.value)) {
      crossfade.value = clean;
    }
  });
  watch([volumeLeveling, volumeTargetLufs], () => {
    pushLoudnessConfigToNative();
  });
  watch(outputGainDb, (gainDb) => {
    void echoPlayer.setOutputGainDb?.(sanitizeOutputGainDb(gainDb));
  });
  watch(showLockScreenLyrics, (enabled) => {
    void echoPlayer.setNativeLiveLyricSyncEnabled?.(enabled);
    if (!enabled) void echoPlayer.setLiveLyric('');
    // 舊 UI 直接切換鎖定畫面歌詞時，同步到 v2.6 車載藍牙 / 通知兩個開關。
    if (hydrated && !suppressLyricLegacySync) {
      const anyOn = carBluetoothLyricsEnabled.value || notificationLyricsEnabled.value;
      if (enabled && !anyOn) {
        carBluetoothLyricsEnabled.value = true;
        notificationLyricsEnabled.value = true;
        pushLyricDisplayModesToNative();
      } else if (!enabled && anyOn) {
        carBluetoothLyricsEnabled.value = false;
        notificationLyricsEnabled.value = false;
        pushLyricDisplayModesToNative();
      }
    }
  });
  // v2.6：直接改 ref（滑桿綁定等）也要推原生；與方法推送以簽名去重。
  watch(
    parametricEqPreset,
    () => {
      if (!hydrated || eqMode.value !== 'parametric') return;
      syncEqToNative();
    },
    { deep: true },
  );
  watch(
    compressorConfig,
    () => {
      if (hydrated) pushCompressorToNative();
    },
    { deep: true },
  );
  watch([reverbPresetId, reverbWetMix], () => {
    if (hydrated) pushReverbToNative();
  });
  watch(pitchRatio, (ratio) => {
    if (!hydrated) return;
    const clean = sanitizePitchRatio(ratio);
    pushV26Once('pitch', clean, () => v26Native().setPitchRatio?.(clean));
  });
  watch(outputMode, (mode) => {
    if (!hydrated) return;
    const clean = sanitizeOutputMode(mode);
    pushV26Once('outputMode', clean, () => v26Native().setOutputMode?.(clean));
  });
  watch(ditherEnabled, (enabled) => {
    if (!hydrated) return;
    pushV26Once('dither', Boolean(enabled), () =>
      v26Native().setDitherEnabled?.(Boolean(enabled)),
    );
  });
  watch(
    [usbExclusiveEnabled, usbPromptOnInsert, usbVolumeMode, usbDigitalVolumePercent, usbHardwareVolumeDb],
    () => {
      if (hydrated) pushUsbAudioConfigToNative();
    },
  );
  watch([carBluetoothLyricsEnabled, notificationLyricsEnabled, statusBarLyricMode], () => {
    if (hydrated) pushLyricDisplayModesToNative();
  });
  // v1.0.1 per-output：音效編輯自動記錄到目前裝置設定檔。
  watch(
    [
      eqMode,
      eqPreset,
      eqBands,
      parametricEqPreset,
      outputGainDb,
      volumeLeveling,
      volumeTargetLufs,
      outputMode,
      ditherEnabled,
      compressorConfig,
      reverbPresetId,
      reverbWetMix,
      () => v27.value.dsp,
      usbVolumeMode,
      usbDigitalVolumePercent,
      usbHardwareVolumeDb,
    ],
    () => {
      recordCurrentOutputProfile();
    },
    { deep: true },
  );
  watch(
    hapticsEnabled,
    (enabled) => {
      void echoSystem.setHapticsEnabled?.(enabled);
    },
    { immediate: true },
  );
  watch(audioCacheMaxMb, (mb) => {
    void echoPlayer.setAudioCacheMaxMb(sanitizeAudioCacheLimitMb(mb));
  });

  function getLyricOffset(trackKey: string): number {
    if (!trackKey) return 0;
    return Number(lyricOffsets.value[trackKey] || 0);
  }

  function adjustLyricOffset(trackKey: string, deltaMs: number): number {
    if (!trackKey) return 0;
    const prev = getLyricOffset(trackKey);
    const next = Math.max(-10000, Math.min(10000, Math.round((prev + deltaMs) / 100) * 100));
    const copy = { ...lyricOffsets.value };
    if (next === 0) {
      delete copy[trackKey];
    } else {
      copy[trackKey] = next;
    }
    const keys = Object.keys(copy);
    if (keys.length > 200) {
      for (const k of keys.slice(0, keys.length - 200)) {
        delete copy[k];
      }
    }
    lyricOffsets.value = copy;
    return next;
  }

  function resetLyricOffset(trackKey: string): void {
    if (!trackKey || lyricOffsets.value[trackKey] === undefined) return;
    const copy = { ...lyricOffsets.value };
    delete copy[trackKey];
    lyricOffsets.value = copy;
  }

  let hydrated = false;
  let liquidGlassCrystalMigratedV1 = false;
  let outputDeviceListenerStarted = false;

  async function hydrate() {
    const saved = await echoSystem.kvGetJson<Partial<PersistedSettings>>(STORAGE_KEY, {});
    appearance.value = saved.appearance ?? DEFAULTS.appearance;
    accentMode.value = saved.accentMode ?? DEFAULTS.accentMode;
    let resolvedGlass = sanitizeLiquidGlassPreset(
      saved.liquidGlassPreset !== undefined ? saved.liquidGlassPreset : saved.liquidGlassIntensity,
    );
    const alreadyMigrated = saved.liquidGlassCrystalMigratedV1 === true;
    const shouldMigrateLegacyDefault =
      !alreadyMigrated &&
      (saved.liquidGlassPreset === undefined || saved.liquidGlassPreset === 'liquid') &&
      (saved.liquidGlassIntensity === undefined || Number(saved.liquidGlassIntensity) === 65);
    if (shouldMigrateLegacyDefault) {
      resolvedGlass = 'crystal';
    }
    liquidGlassCrystalMigratedV1 = true;
    liquidGlassPreset.value = resolvedGlass;
    liquidGlassIntensity.value = presetToLegacyIntensity(liquidGlassPreset.value);
    locale.value = saved.locale ?? DEFAULTS.locale;
    lyricFontSize.value = saved.lyricFontSize ?? DEFAULTS.lyricFontSize;
    lyricRenderMode.value = sanitizeLyricRenderMode(saved.lyricRenderMode);
    quality.value = sanitizeQuality(saved.quality);
    // Always cold-start in original vocal mix ('off') so a previous track's accompaniment session
    // never traps subsequent launches in track 0 accompaniment.
    songEffectId.value = 'off';
    eqPreset.value = sanitizeEqPreset(saved.eqPreset);
    eqBands.value = sanitizeEqBands(saved.eqBands, eqPreset.value);
    spatialEffectId.value = typeof saved.spatialEffectId === 'string' ? saved.spatialEffectId.trim() : '';
    spatialEffectName.value = typeof saved.spatialEffectName === 'string' ? saved.spatialEffectName.trim() : '';
    spatialEffectSource.value = sanitizeSpatialSource(saved.spatialEffectSource);
    spatialEffectUrl.value = typeof saved.spatialEffectUrl === 'string' ? saved.spatialEffectUrl.trim() : '';
    spatialEffectWetMix.value = sanitizeWetMix(saved.spatialEffectWetMix);
    transitionFadeMs.value = sanitizeFadeMs(saved.transitionFadeMs);
    if (saved.transitionMode !== undefined) {
      transitionMode.value = sanitizeTransitionMode(saved.transitionMode);
      transitionDurationMs.value = sanitizeTransitionDurationMs(saved.transitionDurationMs);
    } else if (saved.transitionFadeMs !== undefined) {
      transitionMode.value = transitionFadeMs.value === 0 ? 'off' : 'rhythm';
      transitionDurationMs.value = transitionFadeMs.value === 0 ? 0 : Math.max(2500, transitionFadeMs.value);
    } else {
      transitionMode.value = DEFAULTS.transitionMode;
      transitionDurationMs.value = DEFAULTS.transitionDurationMs;
    }
    transitionBeatSync.value = saved.transitionBeatSync ?? DEFAULTS.transitionBeatSync;
    playbackFadeInEnabled.value = saved.playbackFadeInEnabled ?? DEFAULTS.playbackFadeInEnabled;
    playbackFadeInMs.value = sanitizeFadeInMs(saved.playbackFadeInMs);
    volumeLeveling.value = saved.volumeLeveling ?? DEFAULTS.volumeLeveling;
    volumeTargetLufs.value = sanitizeTargetLufs(saved.volumeTargetLufs);
    outputGainDb.value = sanitizeOutputGainDb(saved.outputGainDb);
    sleepComfortEnabled.value = saved.sleepComfortEnabled ?? DEFAULTS.sleepComfortEnabled;
    lyricOffsets.value =
      saved.lyricOffsets && typeof saved.lyricOffsets === 'object' ? { ...saved.lyricOffsets } : {};
    showTranslation.value = saved.showTranslation ?? DEFAULTS.showTranslation;
    lyricsToTraditional.value =
      typeof saved.lyricsToTraditional === 'boolean' ? saved.lyricsToTraditional : DEFAULTS.lyricsToTraditional;
    albumDisplayMode.value =
      saved.albumDisplayMode === 'stack' || saved.albumDisplayMode === 'shelf'
        ? saved.albumDisplayMode
        : 'grid';
    showRomanization.value =
      typeof saved.showRomanization === 'boolean' ? saved.showRomanization : (DEFAULTS.showRomanization ?? true);
    showCoverLyricsPreview.value = saved.showCoverLyricsPreview ?? DEFAULTS.showCoverLyricsPreview;
    coverLyricsFontSize.value =
      saved.coverLyricsFontSize !== undefined
        ? sanitizeLyricFontSize(saved.coverLyricsFontSize)
        : (DEFAULTS.coverLyricsFontSize ?? 'large');
    showLockScreenLyrics.value = saved.showLockScreenLyrics ?? DEFAULTS.showLockScreenLyrics;
    defaultPlaylistSort.value = sanitizeDefaultPlaylistSort(saved.defaultPlaylistSort);
    keepScreenOnMode.value = sanitizeKeepScreenOnMode(saved.keepScreenOnMode);
    desktopLyricsEnabled.value = saved.desktopLyricsEnabled ?? DEFAULTS.desktopLyricsEnabled;
    desktopLyricsDualLine.value = saved.desktopLyricsDualLine ?? DEFAULTS.desktopLyricsDualLine;
    desktopLyricsFontSize.value = sanitizeLyricFontSize(saved.desktopLyricsFontSize);
    desktopLyricsColor.value = sanitizeDesktopLyricsColor(saved.desktopLyricsColor);
    desktopLyricsStyle.value = sanitizeDesktopLyricsStyle(saved.desktopLyricsStyle);
    desktopLyricsShowInApp.value = saved.desktopLyricsShowInApp ?? DEFAULTS.desktopLyricsShowInApp;
    landscapeDefaultMode.value = sanitizeLandscapeMode(saved.landscapeDefaultMode);
    hapticsEnabled.value = typeof saved.hapticsEnabled === 'boolean' ? saved.hapticsEnabled : DEFAULTS.hapticsEnabled;
    autoCheckUpdate.value = saved.autoCheckUpdate ?? DEFAULTS.autoCheckUpdate;
    audioCacheMaxMb.value = sanitizeAudioCacheLimitMb(saved.audioCacheMaxMb);
    updateMirrorMode.value = sanitizeMirrorMode(saved.updateMirrorMode);
    updateChannel.value = sanitizeUpdateChannel(saved.updateChannel);
    customUpdateMirror.value = typeof saved.customUpdateMirror === 'string' ? saved.customUpdateMirror.trim() : '';
    desktopAmbientTint.value =
      typeof saved.desktopAmbientTint === 'boolean' ? saved.desktopAmbientTint : (DEFAULTS.desktopAmbientTint ?? true);
    desktopCloseToTray.value =
      typeof saved.desktopCloseToTray === 'boolean' ? saved.desktopCloseToTray : (DEFAULTS.desktopCloseToTray ?? true);
    desktopUiScale.value = sanitizeDesktopUiScale(saved.desktopUiScale ?? DEFAULTS.desktopUiScale);
    desktopDoubleClickMode.value = sanitizeDesktopDoubleClickMode(saved.desktopDoubleClickMode);
    desktopShowTitlebarFullscreen.value =
      typeof saved.desktopShowTitlebarFullscreen === 'boolean' ? saved.desktopShowTitlebarFullscreen : false;
    desktopShowSearchHotwords.value =
      typeof saved.desktopShowSearchHotwords === 'boolean' ? saved.desktopShowSearchHotwords : true;
    desktopFontFamily.value = sanitizeDesktopFontFamily(saved.desktopFontFamily);
    desktopGlobalShortcuts.value =
      typeof saved.desktopGlobalShortcuts === 'boolean' ? saved.desktopGlobalShortcuts : true;
    desktopSpectrumEnabled.value =
      typeof saved.desktopSpectrumEnabled === 'boolean' ? saved.desktopSpectrumEnabled : true;
    desktopImmersiveMotion.value =
      typeof saved.desktopImmersiveMotion === 'boolean' ? saved.desktopImmersiveMotion : true;
    desktopCustomShortcuts.value =
      saved.desktopCustomShortcuts && typeof saved.desktopCustomShortcuts === 'object'
        ? Object.fromEntries(
            Object.entries(saved.desktopCustomShortcuts).filter(
              ([k, v]) => typeof k === 'string' && typeof v === 'string' && v.trim().length > 0,
            ),
          )
        : {};
    const alreadyMigratedPhoneHostV285 = saved.connectPhoneHostMigratedV285 === true;
    connectPhoneHostMigratedV285.value = true;
    connectAllowControlled.value =
      !alreadyMigratedPhoneHostV285 && !isDesktopRuntime()
        ? true
        : typeof saved.connectAllowControlled === 'boolean'
          ? saved.connectAllowControlled
          : defaultConnectAllowControlled;
    connectExclusivePlayback.value =
      typeof saved.connectExclusivePlayback === 'boolean' ? saved.connectExclusivePlayback : true;
    connectContinuePromptEnabled.value =
      typeof saved.connectContinuePromptEnabled === 'boolean' ? saved.connectContinuePromptEnabled : true;
    enableSplashAnimation.value =
      typeof saved.enableSplashAnimation === 'boolean'
        ? saved.enableSplashAnimation
        : (DEFAULTS.enableSplashAnimation ?? false);
    mobileHiddenTabs.value = [];
    uiFormFactorMode.value = sanitizeUiFormFactorMode(saved.uiFormFactorMode);
    carAutoResumeOnLaunch.value =
      typeof saved.carAutoResumeOnLaunch === 'boolean' ? saved.carAutoResumeOnLaunch : true;
    audioSourcePriority.value = sanitizeAudioSourcePriority(saved.audioSourcePriority);
    autoSkipUnplayableEnabled.value =
      typeof saved.autoSkipUnplayableEnabled === 'boolean' ? saved.autoSkipUnplayableEnabled : true;
    localOfflineModeEnabled.value =
      typeof saved.localOfflineModeEnabled === 'boolean' ? saved.localOfflineModeEnabled : true;
    motionCoverEnabled.value =
      typeof saved.motionCoverEnabled === 'boolean' ? saved.motionCoverEnabled : true;
    spectrumBarsEnabled.value = saved.spectrumBarsEnabled === true;
    spectrumBarsDensity.value = sanitizeSpectrumBarsDensity(saved.spectrumBarsDensity);
    spectrumBarsHeight.value = sanitizeSpectrumBarsHeight(saved.spectrumBarsHeight);
    spectrumBarsMirror.value = saved.spectrumBarsMirror === true;
    hrBadgeStyle.value =
      saved.hrBadgeStyle === 'silver' || saved.hrBadgeStyle === 'outline' ? saved.hrBadgeStyle : 'gold';
    coverWallpaperEnabled.value =
      typeof saved.coverWallpaperEnabled === 'boolean' ? saved.coverWallpaperEnabled : false;
    itunesEnabled.value =
      typeof saved.itunesEnabled === 'boolean' ? saved.itunesEnabled : true;
    itunesCountry.value =
      saved.itunesCountry === 'HK' || saved.itunesCountry === 'US' || saved.itunesCountry === 'JP'
        ? saved.itunesCountry
        : 'TW';
    animatedArtworkEnabled.value =
      typeof saved.animatedArtworkEnabled === 'boolean' ? saved.animatedArtworkEnabled : true;
    // v2.8.1：數值字級優先，舊設定只有分級時換算（standard 24 / large 28 / xlarge 32）。
    lyricFontSizePx.value = sanitizeLyricFontPx(saved.lyricFontSizePx, lyricFontSize.value);
    lyricCentered.value = saved.lyricCentered === true;
    fluidThemeMode.value = sanitizeFluidThemeMode(saved.fluidThemeMode);
    fluidDynamicEnabled.value =
      typeof saved.fluidDynamicEnabled === 'boolean' ? saved.fluidDynamicEnabled : true;
    hideStatusBarInPlayer.value = saved.hideStatusBarInPlayer === true;
    // v2.6（舊設定缺欄位時全走預設；eqMode 缺失 = graphic 遷移）
    eqMode.value = sanitizeEqMode(saved.eqMode);
    parametricEqPreset.value = cloneParametricEqPreset(
      sanitizeParametricEqPreset(saved.parametricEqPreset),
    );
    parametricEqPresets.value = sanitizeParametricEqPresets(saved.parametricEqPresets);
    compressorConfig.value = sanitizeCompressorConfig(saved.compressorConfig);
    reverbPresetId.value = sanitizeReverbPresetId(saved.reverbPresetId);
    reverbWetMix.value = sanitizeReverbWetMix(saved.reverbWetMix);
    pitchRatio.value = sanitizePitchRatio(saved.pitchRatio);
    reverseEnabled.value = saved.reverseEnabled === true;
    outputMode.value = sanitizeOutputMode(saved.outputMode);
    ditherEnabled.value = saved.ditherEnabled === true;
    usbExclusiveEnabled.value = saved.usbExclusiveEnabled === true;
    usbPromptOnInsert.value =
      typeof saved.usbPromptOnInsert === 'boolean'
        ? saved.usbPromptOnInsert
        : DEFAULTS.usbPromptOnInsert;
    usbVolumeMode.value = sanitizeUsbVolumeMode(saved.usbVolumeMode);
    usbDigitalVolumePercent.value = sanitizeUsbDigitalVolumePercent(
      saved.usbDigitalVolumePercent,
    );
    usbHardwareVolumeDb.value = sanitizeUsbHardwareVolumeDb(saved.usbHardwareVolumeDb);
    hiddenSongKeys.value = sanitizeStringList(saved.hiddenSongKeys);
    hiddenFolders.value = sanitizeStringList(saved.hiddenFolders);
    filterUnder60Sec.value = saved.filterUnder60Sec === true;
    // 舊 showLockScreenLyrics 遷移：新欄位缺失且舊值為 true 時，車載與通知皆開。
    suppressLyricLegacySync = true;
    carBluetoothLyricsEnabled.value =
      typeof saved.carBluetoothLyricsEnabled === 'boolean'
        ? saved.carBluetoothLyricsEnabled
        : showLockScreenLyrics.value;
    notificationLyricsEnabled.value =
      typeof saved.notificationLyricsEnabled === 'boolean'
        ? saved.notificationLyricsEnabled
        : showLockScreenLyrics.value;
    statusBarLyricMode.value = sanitizeStatusBarLyricMode(saved.statusBarLyricMode);
    v27.value = sanitizeV27Settings(saved.v27);
    v28.value = sanitizeV28Settings(saved.v28);
    // v1.0.1：crossfade 細則缺失時由舊 transitionMode 遷移，保留既有聽感。
    crossfade.value =
      saved.crossfade !== undefined
        ? sanitizeCrossfadeSettings(saved.crossfade)
        : crossfadeSettingsFromLegacyTransition(transitionMode.value, transitionDurationMs.value);
    syncLegacyTransitionFromCrossfade();
    outputProfiles.value = sanitizeOutputProfiles(saved.outputProfiles);
    outputProfilesEnabled.value =
      typeof saved.outputProfilesEnabled === 'boolean' ? saved.outputProfilesEnabled : true;
    showLockScreenLyrics.value =
      carBluetoothLyricsEnabled.value || notificationLyricsEnabled.value;
    void nextTick(() => {
      suppressLyricLegacySync = false;
    });
    // 混響與空間音效互斥：舊資料兩者皆有時保留既有空間音效。
    if (reverbPresetId.value && spatialEffectId.value) reverbPresetId.value = '';
    if (isDesktopRuntime()) {
      void tauriSystemBridge.setCloseToTray(desktopCloseToTray.value).catch(() => {});
    }
    hydrated = true;
    if (shouldMigrateLegacyDefault || !alreadyMigrated || !alreadyMigratedPhoneHostV285) {
      void persist();
    }
    applyThemeClass();
    applyLiquidGlassToDocument(liquidGlassPreset.value, isDark.value);
    applyDesktopVisualPrefs();
    applyLocaleToDocument(resolveEffectiveLocale(locale.value));
    void echoSystem.setHapticsEnabled?.(hapticsEnabled.value);
    pushV26AudioChainToNative();
    if (spatialEffectId.value && spatialEffectSource.value) {
      void echoPlayer.applySpatialEffect?.({
        id: spatialEffectId.value,
        name: spatialEffectName.value || spatialEffectId.value,
        source: spatialEffectSource.value,
        url: spatialEffectUrl.value || undefined,
        wetMix: spatialEffectWetMix.value,
      });
    }
    pushTransitionConfigToNative();
    pushPlaybackPolicyToNative();
    pushLoudnessConfigToNative();
    void echoPlayer.setOutputGainDb?.(sanitizeOutputGainDb(outputGainDb.value));
    void echoPlayer.setNativeLiveLyricSyncEnabled?.(showLockScreenLyrics.value);
    void echoPlayer.setAudioCacheMaxMb(audioCacheMaxMb.value);
    void echoSystem.setDesktopLyricsConfig?.({
      enabled: desktopLyricsEnabled.value,
      dualLine: desktopLyricsDualLine.value,
      fontSize: desktopLyricsFontSize.value,
      colorPreset: desktopLyricsColor.value,
      style: desktopLyricsStyle.value,
      showInForeground: desktopLyricsShowInApp.value,
    });
    // v1.0.1 per-output：偵測目前裝置並套用設定檔，之後訂閱裝置切換事件。
    if (!outputDeviceListenerStarted) {
      outputDeviceListenerStarted = true;
      void echoPlayer
        .onOutputDeviceChanged?.((ev) => {
          handleOutputDeviceChanged(
            buildOutputDeviceIdentity({
              kind: ev?.kind,
              name: ev?.deviceName,
              nativeType: ev?.nativeType,
              vendorId: ev?.vendorId,
              productId: ev?.productId,
            }),
          );
        })
        .catch(() => {});
    }
    void refreshCurrentOutputDevice();
  }

  async function persist() {
    if (!hydrated) return;
    await echoSystem.kvSetJson(STORAGE_KEY, exportSnapshot());
  }

  watch(
    [
      appearance,
      accentMode,
      liquidGlassPreset,
      liquidGlassIntensity,
      locale,
      lyricFontSize,
      lyricRenderMode,
      quality,
      songEffectId,
      eqPreset,
      eqBands,
      spatialEffectId,
      spatialEffectName,
      spatialEffectSource,
      spatialEffectUrl,
      spatialEffectWetMix,
      transitionFadeMs,
      transitionMode,
      transitionDurationMs,
      transitionBeatSync,
      playbackFadeInEnabled,
      playbackFadeInMs,
      volumeLeveling,
      volumeTargetLufs,
      outputGainDb,
      sleepComfortEnabled,
      lyricOffsets,
      showTranslation,
      lyricsToTraditional,
      albumDisplayMode,
      showRomanization,
      showCoverLyricsPreview,
      coverLyricsFontSize,
      showLockScreenLyrics,
      defaultPlaylistSort,
      keepScreenOnMode,
      desktopLyricsEnabled,
      desktopLyricsDualLine,
      desktopLyricsFontSize,
      desktopLyricsColor,
      desktopLyricsStyle,
      desktopLyricsShowInApp,
      landscapeDefaultMode,
      hapticsEnabled,
      autoCheckUpdate,
      audioCacheMaxMb,
      updateMirrorMode,
      updateChannel,
      customUpdateMirror,
      desktopUiScale,
      desktopDoubleClickMode,
      desktopShowTitlebarFullscreen,
      desktopShowSearchHotwords,
      desktopFontFamily,
      desktopGlobalShortcuts,
      desktopSpectrumEnabled,
      desktopImmersiveMotion,
      desktopCustomShortcuts,
      connectAllowControlled,
      connectExclusivePlayback,
      connectContinuePromptEnabled,
      enableSplashAnimation,
      mobileHiddenTabs,
      uiFormFactorMode,
      carAutoResumeOnLaunch,
      audioSourcePriority,
      autoSkipUnplayableEnabled,
      localOfflineModeEnabled,
      motionCoverEnabled,
      spectrumBarsEnabled,
      spectrumBarsDensity,
      spectrumBarsHeight,
      spectrumBarsMirror,
      hrBadgeStyle,
      coverWallpaperEnabled,
      itunesEnabled,
      itunesCountry,
      animatedArtworkEnabled,
      lyricFontSizePx,
      lyricCentered,
      fluidThemeMode,
      fluidDynamicEnabled,
      hideStatusBarInPlayer,
      eqMode,
      parametricEqPreset,
      parametricEqPresets,
      compressorConfig,
      reverbPresetId,
      reverbWetMix,
      pitchRatio,
      reverseEnabled,
      outputMode,
      ditherEnabled,
      usbExclusiveEnabled,
      usbPromptOnInsert,
      usbVolumeMode,
      usbDigitalVolumePercent,
      usbHardwareVolumeDb,
      hiddenSongKeys,
      hiddenFolders,
      filterUnder60Sec,
      carBluetoothLyricsEnabled,
      notificationLyricsEnabled,
      statusBarLyricMode,
      v27,
      v28,
      crossfade,
      outputProfiles,
      outputProfilesEnabled,
    ],
    () => {
      applyDesktopVisualPrefs();
      void persist();
    },
    { deep: true },
  );

  watch(
    [
      desktopLyricsEnabled,
      desktopLyricsDualLine,
      desktopLyricsFontSize,
      desktopLyricsColor,
      desktopLyricsStyle,
      desktopLyricsShowInApp,
    ],
    () => {
      if (!hydrated) return;
      void echoSystem.setDesktopLyricsConfig?.({
        enabled: desktopLyricsEnabled.value,
        dualLine: desktopLyricsDualLine.value,
        fontSize: desktopLyricsFontSize.value,
        colorPreset: desktopLyricsColor.value,
        style: desktopLyricsStyle.value,
        showInForeground: desktopLyricsShowInApp.value,
      });
    },
  );

  function exportSnapshot(): PersistedSettings {
    function isMobileTabVisible(_tabId: string): boolean {
    // Keep all 3 Apple Music core tabs permanently accessible (Home / Library / Search)
    return true;
  }

  function toggleMobileTab(_tabId: string) {
    mobileHiddenTabs.value = [];
  }

  function resetMobileTabs() {
    mobileHiddenTabs.value = [];
  }

  return {
      appearance: appearance.value,
      accentMode: accentMode.value,
      liquidGlassPreset: sanitizeLiquidGlassPreset(liquidGlassPreset.value),
      liquidGlassIntensity: presetToLegacyIntensity(sanitizeLiquidGlassPreset(liquidGlassPreset.value)),
      liquidGlassCrystalMigratedV1,
      locale: locale.value,
      lyricFontSize: lyricFontSize.value,
      lyricRenderMode: lyricRenderMode.value,
      quality: quality.value,
      songEffectId: sanitizeSongEffectId(songEffectId.value),
      eqPreset: eqPreset.value,
      eqBands: [...eqBands.value],
      spatialEffectId: spatialEffectId.value,
      spatialEffectName: spatialEffectName.value,
      spatialEffectSource: spatialEffectSource.value,
      spatialEffectUrl: spatialEffectUrl.value,
      spatialEffectWetMix: sanitizeWetMix(spatialEffectWetMix.value),
      transitionFadeMs: transitionFadeMs.value,
      transitionMode: transitionMode.value,
      transitionDurationMs: sanitizeTransitionDurationMs(transitionDurationMs.value),
      transitionBeatSync: transitionBeatSync.value,
      playbackFadeInEnabled: playbackFadeInEnabled.value,
      playbackFadeInMs: sanitizeFadeInMs(playbackFadeInMs.value),
      volumeLeveling: volumeLeveling.value,
      volumeTargetLufs: sanitizeTargetLufs(volumeTargetLufs.value),
      outputGainDb: sanitizeOutputGainDb(outputGainDb.value),
      sleepComfortEnabled: sleepComfortEnabled.value,
      lyricOffsets: { ...lyricOffsets.value },
      showTranslation: showTranslation.value,
      lyricsToTraditional: lyricsToTraditional.value,
      albumDisplayMode: albumDisplayMode.value,
      showRomanization: showRomanization.value,
      showCoverLyricsPreview: showCoverLyricsPreview.value,
      coverLyricsFontSize: coverLyricsFontSize.value,
      showLockScreenLyrics: showLockScreenLyrics.value,
      defaultPlaylistSort: sanitizeDefaultPlaylistSort(defaultPlaylistSort.value),
      keepScreenOnMode: sanitizeKeepScreenOnMode(keepScreenOnMode.value),
      desktopLyricsEnabled: desktopLyricsEnabled.value,
      desktopLyricsDualLine: desktopLyricsDualLine.value,
      desktopLyricsFontSize: desktopLyricsFontSize.value,
      desktopLyricsColor: desktopLyricsColor.value,
      desktopLyricsStyle: desktopLyricsStyle.value,
      desktopLyricsShowInApp: desktopLyricsShowInApp.value,
      landscapeDefaultMode: landscapeDefaultMode.value,
      hapticsEnabled: hapticsEnabled.value,
      autoCheckUpdate: autoCheckUpdate.value,
      audioCacheMaxMb: sanitizeAudioCacheLimitMb(audioCacheMaxMb.value),
      updateMirrorMode: updateMirrorMode.value,
      updateChannel: updateChannel.value,
      customUpdateMirror: customUpdateMirror.value.trim(),
      desktopAmbientTint: desktopAmbientTint.value,
      desktopCloseToTray: desktopCloseToTray.value,
      desktopUiScale: sanitizeDesktopUiScale(desktopUiScale.value),
      desktopDoubleClickMode: sanitizeDesktopDoubleClickMode(desktopDoubleClickMode.value),
      desktopShowTitlebarFullscreen: desktopShowTitlebarFullscreen.value,
      desktopShowSearchHotwords: desktopShowSearchHotwords.value,
      desktopFontFamily: sanitizeDesktopFontFamily(desktopFontFamily.value),
      desktopGlobalShortcuts: desktopGlobalShortcuts.value,
      desktopSpectrumEnabled: desktopSpectrumEnabled.value,
      desktopImmersiveMotion: desktopImmersiveMotion.value,
      desktopCustomShortcuts: { ...desktopCustomShortcuts.value },
      desktopHiddenSidebarItems: [...desktopHiddenSidebarItems.value],
      desktopPinnedPluginIds: [...desktopPinnedPluginIds.value],
      desktopUnpinnedPluginIds: [...desktopUnpinnedPluginIds.value],
      connectAllowControlled: connectAllowControlled.value,
      connectPhoneHostMigratedV285: connectPhoneHostMigratedV285.value,
      connectExclusivePlayback: connectExclusivePlayback.value,
      connectContinuePromptEnabled: connectContinuePromptEnabled.value,
      enableSplashAnimation: enableSplashAnimation.value,
      mobileHiddenTabs: [],
      uiFormFactorMode: sanitizeUiFormFactorMode(uiFormFactorMode.value),
      carAutoResumeOnLaunch: carAutoResumeOnLaunch.value,
      audioSourcePriority: sanitizeAudioSourcePriority(audioSourcePriority.value),
      autoSkipUnplayableEnabled: autoSkipUnplayableEnabled.value,
      localOfflineModeEnabled: localOfflineModeEnabled.value,
      motionCoverEnabled: motionCoverEnabled.value,
      spectrumBarsEnabled: spectrumBarsEnabled.value,
      spectrumBarsDensity: sanitizeSpectrumBarsDensity(spectrumBarsDensity.value),
      spectrumBarsHeight: sanitizeSpectrumBarsHeight(spectrumBarsHeight.value),
      spectrumBarsMirror: spectrumBarsMirror.value,
      hrBadgeStyle: hrBadgeStyle.value,
      coverWallpaperEnabled: coverWallpaperEnabled.value,
      itunesEnabled: itunesEnabled.value,
      itunesCountry: itunesCountry.value,
      animatedArtworkEnabled: animatedArtworkEnabled.value,
      lyricFontSizePx: sanitizeLyricFontPx(lyricFontSizePx.value, lyricFontSize.value),
      lyricCentered: lyricCentered.value,
      fluidThemeMode: sanitizeFluidThemeMode(fluidThemeMode.value),
      fluidDynamicEnabled: fluidDynamicEnabled.value,
      hideStatusBarInPlayer: hideStatusBarInPlayer.value,
      eqMode: sanitizeEqMode(eqMode.value),
      parametricEqPreset: cloneParametricEqPreset(parametricEqPreset.value),
      parametricEqPresets: sanitizeParametricEqPresets(parametricEqPresets.value),
      compressorConfig: sanitizeCompressorConfig(compressorConfig.value),
      reverbPresetId: sanitizeReverbPresetId(reverbPresetId.value),
      reverbWetMix: sanitizeReverbWetMix(reverbWetMix.value),
      pitchRatio: sanitizePitchRatio(pitchRatio.value),
      reverseEnabled: reverseEnabled.value,
      outputMode: sanitizeOutputMode(outputMode.value),
      ditherEnabled: ditherEnabled.value,
      usbExclusiveEnabled: usbExclusiveEnabled.value,
      usbPromptOnInsert: usbPromptOnInsert.value,
      usbVolumeMode: sanitizeUsbVolumeMode(usbVolumeMode.value),
      usbDigitalVolumePercent: sanitizeUsbDigitalVolumePercent(usbDigitalVolumePercent.value),
      usbHardwareVolumeDb: sanitizeUsbHardwareVolumeDb(usbHardwareVolumeDb.value),
      hiddenSongKeys: sanitizeStringList(hiddenSongKeys.value),
      hiddenFolders: sanitizeStringList(hiddenFolders.value),
      filterUnder60Sec: filterUnder60Sec.value,
      carBluetoothLyricsEnabled: carBluetoothLyricsEnabled.value,
      notificationLyricsEnabled: notificationLyricsEnabled.value,
      statusBarLyricMode: sanitizeStatusBarLyricMode(statusBarLyricMode.value),
      v27: sanitizeV27Settings(v27.value),
      v28: sanitizeV28Settings(v28.value),
      crossfade: sanitizeCrossfadeSettings(crossfade.value),
      outputProfiles: sanitizeOutputProfiles(outputProfiles.value),
      outputProfilesEnabled: outputProfilesEnabled.value,
    };
  }

  async function importSnapshot(saved: Partial<PersistedSettings>) {
    if (saved.appearance) appearance.value = saved.appearance;
    if (saved.accentMode) accentMode.value = saved.accentMode;
    if (saved.liquidGlassPreset !== undefined) {
      liquidGlassPreset.value = sanitizeLiquidGlassPreset(saved.liquidGlassPreset);
      liquidGlassIntensity.value = presetToLegacyIntensity(liquidGlassPreset.value);
    } else if (saved.liquidGlassIntensity !== undefined) {
      liquidGlassPreset.value = sanitizeLiquidGlassPreset(saved.liquidGlassIntensity);
      liquidGlassIntensity.value = presetToLegacyIntensity(liquidGlassPreset.value);
    }
    if (saved.locale) locale.value = saved.locale;
    if (saved.lyricFontSize) lyricFontSize.value = saved.lyricFontSize;
    if (saved.lyricRenderMode) lyricRenderMode.value = sanitizeLyricRenderMode(saved.lyricRenderMode);
    if (saved.quality) quality.value = sanitizeQuality(saved.quality);
    if (saved.songEffectId !== undefined) songEffectId.value = sanitizeSongEffectId(saved.songEffectId);
    if (saved.eqPreset) eqPreset.value = sanitizeEqPreset(saved.eqPreset);
    if (saved.eqBands !== undefined || saved.eqPreset) {
      eqBands.value = sanitizeEqBands(saved.eqBands, eqPreset.value);
    }
    if (typeof saved.spatialEffectId === 'string') spatialEffectId.value = saved.spatialEffectId.trim();
    if (typeof saved.spatialEffectName === 'string') spatialEffectName.value = saved.spatialEffectName.trim();
    if (saved.spatialEffectSource !== undefined) {
      spatialEffectSource.value = sanitizeSpatialSource(saved.spatialEffectSource);
    }
    if (typeof saved.spatialEffectUrl === 'string') spatialEffectUrl.value = saved.spatialEffectUrl.trim();
    if (saved.spatialEffectWetMix !== undefined) spatialEffectWetMix.value = sanitizeWetMix(saved.spatialEffectWetMix);
    if (saved.transitionFadeMs !== undefined) transitionFadeMs.value = sanitizeFadeMs(saved.transitionFadeMs);
    if (saved.transitionMode !== undefined) {
      transitionMode.value = sanitizeTransitionMode(saved.transitionMode);
    } else if (saved.transitionFadeMs !== undefined) {
      transitionMode.value = transitionFadeMs.value === 0 ? 'off' : 'rhythm';
    }
    if (saved.transitionDurationMs !== undefined) {
      transitionDurationMs.value = sanitizeTransitionDurationMs(saved.transitionDurationMs);
    }
    if (typeof saved.transitionBeatSync === 'boolean') transitionBeatSync.value = saved.transitionBeatSync;
    if (typeof saved.playbackFadeInEnabled === 'boolean') playbackFadeInEnabled.value = saved.playbackFadeInEnabled;
    if (saved.playbackFadeInMs !== undefined) playbackFadeInMs.value = sanitizeFadeInMs(saved.playbackFadeInMs);
    if (typeof saved.volumeLeveling === 'boolean') volumeLeveling.value = saved.volumeLeveling;
    if (saved.volumeTargetLufs !== undefined) volumeTargetLufs.value = sanitizeTargetLufs(saved.volumeTargetLufs);
    if (saved.outputGainDb !== undefined) outputGainDb.value = sanitizeOutputGainDb(saved.outputGainDb);
    if (typeof saved.sleepComfortEnabled === 'boolean') sleepComfortEnabled.value = saved.sleepComfortEnabled;
    if (saved.lyricOffsets && typeof saved.lyricOffsets === 'object') {
      lyricOffsets.value = { ...saved.lyricOffsets };
    }
    if (typeof saved.showTranslation === 'boolean') showTranslation.value = saved.showTranslation;
    if (typeof saved.lyricsToTraditional === 'boolean') lyricsToTraditional.value = saved.lyricsToTraditional;
    if (saved.albumDisplayMode === 'stack' || saved.albumDisplayMode === 'shelf' || saved.albumDisplayMode === 'grid') albumDisplayMode.value = saved.albumDisplayMode;
    if (typeof saved.showRomanization === 'boolean') showRomanization.value = saved.showRomanization;
    if (typeof saved.showCoverLyricsPreview === 'boolean') showCoverLyricsPreview.value = saved.showCoverLyricsPreview;
    if (saved.coverLyricsFontSize !== undefined) {
      coverLyricsFontSize.value = sanitizeLyricFontSize(saved.coverLyricsFontSize);
    }
    if (typeof saved.showLockScreenLyrics === 'boolean') showLockScreenLyrics.value = saved.showLockScreenLyrics;
    if (saved.defaultPlaylistSort !== undefined) {
      defaultPlaylistSort.value = sanitizeDefaultPlaylistSort(saved.defaultPlaylistSort);
    }
    if (saved.keepScreenOnMode !== undefined) {
      keepScreenOnMode.value = sanitizeKeepScreenOnMode(saved.keepScreenOnMode);
    }
    if (typeof saved.desktopLyricsEnabled === 'boolean') desktopLyricsEnabled.value = saved.desktopLyricsEnabled;
    if (typeof saved.desktopLyricsDualLine === 'boolean') desktopLyricsDualLine.value = saved.desktopLyricsDualLine;
    if (saved.desktopLyricsFontSize !== undefined) {
      desktopLyricsFontSize.value = sanitizeLyricFontSize(saved.desktopLyricsFontSize);
    }
    if (saved.desktopLyricsColor !== undefined) {
      desktopLyricsColor.value = sanitizeDesktopLyricsColor(saved.desktopLyricsColor);
    }
    if (saved.desktopLyricsStyle !== undefined) {
      desktopLyricsStyle.value = sanitizeDesktopLyricsStyle(saved.desktopLyricsStyle);
    }
    if (typeof saved.desktopLyricsShowInApp === 'boolean') {
      desktopLyricsShowInApp.value = saved.desktopLyricsShowInApp;
    }
    if (typeof saved.desktopAmbientTint === 'boolean') {
      desktopAmbientTint.value = saved.desktopAmbientTint;
    }
    if (typeof saved.desktopCloseToTray === 'boolean') {
      desktopCloseToTray.value = saved.desktopCloseToTray;
      if (isDesktopRuntime()) {
        void tauriSystemBridge.setCloseToTray(desktopCloseToTray.value).catch(() => {});
      }
    }
    if (saved.desktopUiScale !== undefined) desktopUiScale.value = sanitizeDesktopUiScale(saved.desktopUiScale);
    if (saved.desktopDoubleClickMode !== undefined) {
      desktopDoubleClickMode.value = sanitizeDesktopDoubleClickMode(saved.desktopDoubleClickMode);
    }
    if (typeof saved.desktopShowTitlebarFullscreen === 'boolean') {
      desktopShowTitlebarFullscreen.value = saved.desktopShowTitlebarFullscreen;
    }
    if (typeof saved.desktopShowSearchHotwords === 'boolean') {
      desktopShowSearchHotwords.value = saved.desktopShowSearchHotwords;
    }
    if (saved.desktopFontFamily !== undefined) {
      desktopFontFamily.value = sanitizeDesktopFontFamily(saved.desktopFontFamily);
    }
    if (typeof saved.desktopGlobalShortcuts === 'boolean') {
      desktopGlobalShortcuts.value = saved.desktopGlobalShortcuts;
    }
    if (typeof saved.desktopSpectrumEnabled === 'boolean') {
      desktopSpectrumEnabled.value = saved.desktopSpectrumEnabled;
    }
    if (typeof saved.desktopImmersiveMotion === 'boolean') {
      desktopImmersiveMotion.value = saved.desktopImmersiveMotion;
    }
    if (saved.desktopCustomShortcuts && typeof saved.desktopCustomShortcuts === 'object') {
      desktopCustomShortcuts.value = Object.fromEntries(
        Object.entries(saved.desktopCustomShortcuts).filter(
          ([k, v]) => typeof k === 'string' && typeof v === 'string' && v.trim().length > 0,
        ),
      );
    }
    if (Array.isArray(saved.desktopHiddenSidebarItems)) {
      desktopHiddenSidebarItems.value = Array.from(
        new Set(
          saved.desktopHiddenSidebarItems
            .map((id) => String(id || '').trim())
            .filter((id) => Boolean(id) && id !== 'home' && id !== 'library'),
        ),
      );
    }
    if (Array.isArray(saved.desktopPinnedPluginIds)) {
      desktopPinnedPluginIds.value = Array.from(
        new Set(saved.desktopPinnedPluginIds.map((id) => String(id || '').trim()).filter(Boolean)),
      );
    }
    if (Array.isArray(saved.desktopUnpinnedPluginIds)) {
      desktopUnpinnedPluginIds.value = Array.from(
        new Set(saved.desktopUnpinnedPluginIds.map((id) => String(id || '').trim()).filter(Boolean)),
      );
    }
    if (saved.landscapeDefaultMode !== undefined) {
      landscapeDefaultMode.value = sanitizeLandscapeMode(saved.landscapeDefaultMode);
    }
    if (typeof saved.hapticsEnabled === 'boolean') hapticsEnabled.value = saved.hapticsEnabled;
    if (typeof saved.autoCheckUpdate === 'boolean') autoCheckUpdate.value = saved.autoCheckUpdate;
    if (saved.audioCacheMaxMb !== undefined) {
      audioCacheMaxMb.value = sanitizeAudioCacheLimitMb(saved.audioCacheMaxMb);
    }
    if (saved.updateMirrorMode !== undefined) updateMirrorMode.value = sanitizeMirrorMode(saved.updateMirrorMode);
    if (saved.updateChannel !== undefined) updateChannel.value = sanitizeUpdateChannel(saved.updateChannel);
    if (typeof saved.customUpdateMirror === 'string') customUpdateMirror.value = saved.customUpdateMirror.trim();
    if (typeof saved.connectAllowControlled === 'boolean') {
      connectAllowControlled.value = saved.connectAllowControlled;
    }
    if (typeof saved.connectExclusivePlayback === 'boolean') {
      connectExclusivePlayback.value = saved.connectExclusivePlayback;
    }
    if (typeof saved.connectContinuePromptEnabled === 'boolean') {
      connectContinuePromptEnabled.value = saved.connectContinuePromptEnabled;
    }
    if (typeof saved.enableSplashAnimation === 'boolean') {
      enableSplashAnimation.value = saved.enableSplashAnimation;
    }
    if (saved.uiFormFactorMode !== undefined) {
      uiFormFactorMode.value = sanitizeUiFormFactorMode(saved.uiFormFactorMode);
    }
    if (typeof saved.carAutoResumeOnLaunch === 'boolean') {
      carAutoResumeOnLaunch.value = saved.carAutoResumeOnLaunch;
    }
    if (Array.isArray(saved.audioSourcePriority)) {
      audioSourcePriority.value = sanitizeAudioSourcePriority(saved.audioSourcePriority);
    }
    if (typeof saved.autoSkipUnplayableEnabled === 'boolean') {
      autoSkipUnplayableEnabled.value = saved.autoSkipUnplayableEnabled;
    }
    if (typeof saved.localOfflineModeEnabled === 'boolean') {
      localOfflineModeEnabled.value = saved.localOfflineModeEnabled;
    }
    if (typeof saved.motionCoverEnabled === 'boolean') {
      motionCoverEnabled.value = saved.motionCoverEnabled;
    }
    if (typeof saved.spectrumBarsEnabled === 'boolean') {
      spectrumBarsEnabled.value = saved.spectrumBarsEnabled;
    }
    if (saved.spectrumBarsDensity !== undefined) {
      spectrumBarsDensity.value = sanitizeSpectrumBarsDensity(saved.spectrumBarsDensity);
    }
    if (saved.spectrumBarsHeight !== undefined) {
      spectrumBarsHeight.value = sanitizeSpectrumBarsHeight(saved.spectrumBarsHeight);
    }
    if (typeof saved.spectrumBarsMirror === 'boolean') {
      spectrumBarsMirror.value = saved.spectrumBarsMirror;
    }
    if (saved.hrBadgeStyle === 'gold' || saved.hrBadgeStyle === 'silver' || saved.hrBadgeStyle === 'outline') {
      hrBadgeStyle.value = saved.hrBadgeStyle;
    }
    if (typeof saved.coverWallpaperEnabled === 'boolean') {
      coverWallpaperEnabled.value = saved.coverWallpaperEnabled;
    }
    if (typeof saved.itunesEnabled === 'boolean') {
      itunesEnabled.value = saved.itunesEnabled;
    }
    if (
      saved.itunesCountry === 'TW' ||
      saved.itunesCountry === 'HK' ||
      saved.itunesCountry === 'US' ||
      saved.itunesCountry === 'JP'
    ) {
      itunesCountry.value = saved.itunesCountry;
    }
    if (typeof saved.animatedArtworkEnabled === 'boolean') {
      animatedArtworkEnabled.value = saved.animatedArtworkEnabled;
    }
    if (saved.lyricFontSizePx !== undefined || saved.lyricFontSize !== undefined) {
      lyricFontSizePx.value = sanitizeLyricFontPx(saved.lyricFontSizePx, lyricFontSize.value);
    }
    if (typeof saved.lyricCentered === 'boolean') lyricCentered.value = saved.lyricCentered;
    if (saved.fluidThemeMode !== undefined) {
      fluidThemeMode.value = sanitizeFluidThemeMode(saved.fluidThemeMode);
    }
    if (typeof saved.fluidDynamicEnabled === 'boolean') {
      fluidDynamicEnabled.value = saved.fluidDynamicEnabled;
    }
    if (typeof saved.hideStatusBarInPlayer === 'boolean') {
      hideStatusBarInPlayer.value = saved.hideStatusBarInPlayer;
    }
    // v2.6：只覆寫有提供的欄位，舊備份匯入不清空現有 v2.6 設定。
    if (saved.eqMode !== undefined) eqMode.value = sanitizeEqMode(saved.eqMode);
    if (saved.parametricEqPreset !== undefined) {
      parametricEqPreset.value = cloneParametricEqPreset(
        sanitizeParametricEqPreset(saved.parametricEqPreset),
      );
    }
    if (saved.parametricEqPresets !== undefined) {
      parametricEqPresets.value = sanitizeParametricEqPresets(saved.parametricEqPresets);
    }
    if (saved.compressorConfig !== undefined) {
      compressorConfig.value = sanitizeCompressorConfig(saved.compressorConfig);
    }
    if (saved.reverbPresetId !== undefined) {
      reverbPresetId.value = sanitizeReverbPresetId(saved.reverbPresetId);
    }
    if (saved.reverbWetMix !== undefined) reverbWetMix.value = sanitizeReverbWetMix(saved.reverbWetMix);
    if (saved.pitchRatio !== undefined) pitchRatio.value = sanitizePitchRatio(saved.pitchRatio);
    if (typeof saved.reverseEnabled === 'boolean') reverseEnabled.value = saved.reverseEnabled;
    if (saved.outputMode !== undefined) outputMode.value = sanitizeOutputMode(saved.outputMode);
    if (typeof saved.ditherEnabled === 'boolean') ditherEnabled.value = saved.ditherEnabled;
    if (typeof saved.usbExclusiveEnabled === 'boolean') {
      usbExclusiveEnabled.value = saved.usbExclusiveEnabled;
    }
    if (typeof saved.usbPromptOnInsert === 'boolean') {
      usbPromptOnInsert.value = saved.usbPromptOnInsert;
    }
    if (saved.usbVolumeMode !== undefined) usbVolumeMode.value = sanitizeUsbVolumeMode(saved.usbVolumeMode);
    if (saved.usbDigitalVolumePercent !== undefined) {
      usbDigitalVolumePercent.value = sanitizeUsbDigitalVolumePercent(saved.usbDigitalVolumePercent);
    }
    if (saved.usbHardwareVolumeDb !== undefined) {
      usbHardwareVolumeDb.value = sanitizeUsbHardwareVolumeDb(saved.usbHardwareVolumeDb);
    }
    if (saved.hiddenSongKeys !== undefined) hiddenSongKeys.value = sanitizeStringList(saved.hiddenSongKeys);
    if (saved.hiddenFolders !== undefined) hiddenFolders.value = sanitizeStringList(saved.hiddenFolders);
    if (typeof saved.filterUnder60Sec === 'boolean') filterUnder60Sec.value = saved.filterUnder60Sec;
    suppressLyricLegacySync = true;
    if (typeof saved.carBluetoothLyricsEnabled === 'boolean') {
      carBluetoothLyricsEnabled.value = saved.carBluetoothLyricsEnabled;
    } else if (typeof saved.showLockScreenLyrics === 'boolean') {
      carBluetoothLyricsEnabled.value = saved.showLockScreenLyrics;
    }
    if (typeof saved.notificationLyricsEnabled === 'boolean') {
      notificationLyricsEnabled.value = saved.notificationLyricsEnabled;
    } else if (typeof saved.showLockScreenLyrics === 'boolean') {
      notificationLyricsEnabled.value = saved.showLockScreenLyrics;
    }
    if (saved.statusBarLyricMode !== undefined) {
      statusBarLyricMode.value = sanitizeStatusBarLyricMode(saved.statusBarLyricMode);
    }
    if (saved.v27 !== undefined) v27.value = sanitizeV27Settings(saved.v27);
    if (saved.v28 !== undefined) v28.value = sanitizeV28Settings(saved.v28);
    if (saved.crossfade !== undefined) {
      crossfade.value = sanitizeCrossfadeSettings(saved.crossfade);
      syncLegacyTransitionFromCrossfade();
    } else if (saved.transitionMode !== undefined || saved.transitionDurationMs !== undefined) {
      crossfade.value = crossfadeSettingsFromLegacyTransition(
        transitionMode.value,
        transitionDurationMs.value,
      );
    }
    if (saved.outputProfiles !== undefined) {
      outputProfiles.value = sanitizeOutputProfiles(saved.outputProfiles);
    }
    if (typeof saved.outputProfilesEnabled === 'boolean') {
      outputProfilesEnabled.value = saved.outputProfilesEnabled;
    }
    showLockScreenLyrics.value =
      carBluetoothLyricsEnabled.value || notificationLyricsEnabled.value;
    void nextTick(() => {
      suppressLyricLegacySync = false;
    });
    if (reverbPresetId.value && spatialEffectId.value) reverbPresetId.value = '';
    mobileHiddenTabs.value = [];
    applyThemeClass();
    applyLiquidGlassToDocument(liquidGlassPreset.value, isDark.value);
    applyLocaleToDocument(resolveEffectiveLocale(locale.value));
    applyDesktopVisualPrefs();
    void echoSystem.setHapticsEnabled?.(hapticsEnabled.value);
    pushV26AudioChainToNative();
    if (spatialEffectId.value && spatialEffectSource.value) {
      void echoPlayer.applySpatialEffect?.({
        id: spatialEffectId.value,
        name: spatialEffectName.value || spatialEffectId.value,
        source: spatialEffectSource.value,
        url: spatialEffectUrl.value || undefined,
        wetMix: spatialEffectWetMix.value,
      });
    } else {
      void echoPlayer.clearSpatialEffect?.();
    }
    pushTransitionConfigToNative();
    pushPlaybackPolicyToNative();
    pushLoudnessConfigToNative();
    void echoPlayer.setOutputGainDb?.(sanitizeOutputGainDb(outputGainDb.value));
    void echoPlayer.setNativeLiveLyricSyncEnabled?.(showLockScreenLyrics.value);
    void echoPlayer.setAudioCacheMaxMb(audioCacheMaxMb.value);
    void echoSystem.setDesktopLyricsConfig?.({
      enabled: desktopLyricsEnabled.value,
      dualLine: desktopLyricsDualLine.value,
      fontSize: desktopLyricsFontSize.value,
      colorPreset: desktopLyricsColor.value,
      style: desktopLyricsStyle.value,
      showInForeground: desktopLyricsShowInApp.value,
    });
    await echoSystem.kvSetJson(STORAGE_KEY, exportSnapshot());
  }

  function setDesktopAmbientTint(enabled: boolean) {
    desktopAmbientTint.value = Boolean(enabled);
    void echoSystem.kvSetJson(STORAGE_KEY, exportSnapshot());
  }

  function setDesktopCloseToTray(enabled: boolean) {
    desktopCloseToTray.value = Boolean(enabled);
    if (isDesktopRuntime()) {
      void tauriSystemBridge.setCloseToTray(desktopCloseToTray.value).catch(() => {});
    }
    void echoSystem.kvSetJson(STORAGE_KEY, exportSnapshot());
  }

  function setDesktopUiScale(nextScale: number) {
    desktopUiScale.value = sanitizeDesktopUiScale(nextScale);
    applyDesktopVisualPrefs();
    void echoSystem.kvSetJson(STORAGE_KEY, exportSnapshot());
  }

  function stepDesktopUiScale(delta: number) {
    setDesktopUiScale(desktopUiScale.value + delta);
  }

  function resetDesktopUiScale() {
    setDesktopUiScale(100);
  }

  function setDesktopShortcut(actionId: string, combo: string) {
    const cleanId = String(actionId || '').trim();
    const cleanCombo = String(combo || '').trim();
    if (!cleanId) return;
    const next = { ...desktopCustomShortcuts.value };
    if (!cleanCombo) {
      delete next[cleanId];
    } else {
      next[cleanId] = cleanCombo;
    }
    desktopCustomShortcuts.value = next;
    void echoSystem.kvSetJson(STORAGE_KEY, exportSnapshot());
  }

  function resetDesktopShortcuts() {
    desktopCustomShortcuts.value = {};
    void echoSystem.kvSetJson(STORAGE_KEY, exportSnapshot());
  }

  function isDesktopSidebarItemVisible(itemId: string): boolean {
    const clean = String(itemId || '').trim();
    if (!clean || clean === 'home' || clean === 'library') return true;
    return !desktopHiddenSidebarItems.value.includes(clean);
  }

  function toggleDesktopSidebarItem(itemId: string) {
    const clean = String(itemId || '').trim();
    if (!clean || clean === 'home' || clean === 'library') return;
    if (desktopHiddenSidebarItems.value.includes(clean)) {
      desktopHiddenSidebarItems.value = desktopHiddenSidebarItems.value.filter((id) => id !== clean);
    } else {
      desktopHiddenSidebarItems.value = [...desktopHiddenSidebarItems.value, clean];
    }
    void echoSystem.kvSetJson(STORAGE_KEY, exportSnapshot());
  }

  function setDesktopHiddenSidebarItems(ids: string[]) {
    desktopHiddenSidebarItems.value = Array.from(
      new Set(ids.map((id) => String(id || '').trim()).filter((id) => Boolean(id) && id !== 'home' && id !== 'library')),
    );
    void echoSystem.kvSetJson(STORAGE_KEY, exportSnapshot());
  }

  function resetDesktopSidebarItems() {
    desktopHiddenSidebarItems.value = [];
    desktopPinnedPluginIds.value = [];
    desktopUnpinnedPluginIds.value = [];
    void echoSystem.kvSetJson(STORAGE_KEY, exportSnapshot());
  }

  function isDesktopPluginPinnedToSidebar(manifest: { id: string; presentation?: string }): boolean {
    const id = String(manifest?.id || '').trim();
    if (!id) return false;
    if (desktopUnpinnedPluginIds.value.includes(id)) return false;
    if (desktopPinnedPluginIds.value.includes(id)) return true;
    return manifest.presentation === 'page';
  }

  function toggleDesktopPluginSidebarPin(manifest: { id: string; presentation?: string }) {
    const id = String(manifest?.id || '').trim();
    if (!id) return;
    const currentlyPinned = isDesktopPluginPinnedToSidebar(manifest);
    if (currentlyPinned) {
      desktopPinnedPluginIds.value = desktopPinnedPluginIds.value.filter((x) => x !== id);
      if (!desktopUnpinnedPluginIds.value.includes(id)) {
        desktopUnpinnedPluginIds.value = [...desktopUnpinnedPluginIds.value, id];
      }
    } else {
      desktopUnpinnedPluginIds.value = desktopUnpinnedPluginIds.value.filter((x) => x !== id);
      if (!desktopPinnedPluginIds.value.includes(id)) {
        desktopPinnedPluginIds.value = [...desktopPinnedPluginIds.value, id];
      }
    }
    void echoSystem.kvSetJson(STORAGE_KEY, exportSnapshot());
  }

  function isMobileTabVisible(_tabId: string): boolean {
    // Keep all 3 Apple Music core tabs permanently accessible (Home / Library / Search)
    return true;
  }

  function toggleMobileTab(_tabId: string) {
    mobileHiddenTabs.value = [];
  }

  function resetMobileTabs() {
    mobileHiddenTabs.value = [];
  }

  return {
    appearance,
    accentMode,
    liquidGlassPreset,
    liquidGlassIntensity,
    locale,
    lyricFontSize,
    lyricRenderMode,
    quality,
    songEffectId,
    eqPreset,
    eqBands,
    spatialEffectId,
    spatialEffectName,
    spatialEffectSource,
    spatialEffectUrl,
    spatialEffectWetMix,
    applyEqPreset,
    setEqBandGain,
    resetEq,
    syncEqToNative,
    setSpatialEffectState,
    clearSpatialEffectState,
    transitionFadeMs,
    transitionMode,
    transitionDurationMs,
    transitionBeatSync,
    crossfade,
    setCrossfadeSettings,
    outputProfiles,
    outputProfilesEnabled,
    currentOutputDevice,
    currentOutputDeviceKnown,
    setOutputProfilesEnabled,
    refreshCurrentOutputDevice,
    handleOutputDeviceChanged,
    overwriteOutputProfileWithCurrent,
    applyOutputProfileToCurrentDevice,
    deleteOutputProfile,
    renameOutputProfileByKey,
    captureCurrentOutputProfileSettings,
    playbackFadeInEnabled,
    playbackFadeInMs,
    volumeLeveling,
    volumeTargetLufs,
    outputGainDb,
    sleepComfortEnabled,
    pushTransitionConfigToNative,
    pushLoudnessConfigToNative,
    lyricOffsets,
    showTranslation,
    lyricsToTraditional,
    albumDisplayMode,
    showRomanization,
    showCoverLyricsPreview,
    coverLyricsFontSize,
    showLockScreenLyrics,
    defaultPlaylistSort,
    keepScreenOnMode,
    desktopLyricsEnabled,
    desktopLyricsDualLine,
    desktopLyricsFontSize,
    desktopLyricsColor,
    desktopLyricsStyle,
    desktopLyricsShowInApp,
    landscapeDefaultMode,
    hapticsEnabled,
    autoCheckUpdate,
    audioCacheMaxMb,
    updateMirrorMode,
    updateChannel,
    customUpdateMirror,
    desktopAmbientTint,
    desktopCloseToTray,
    desktopUiScale,
    desktopDoubleClickMode,
    desktopShowTitlebarFullscreen,
    desktopShowSearchHotwords,
    desktopFontFamily,
    desktopGlobalShortcuts,
    desktopSpectrumEnabled,
    desktopImmersiveMotion,
    desktopCustomShortcuts,
    desktopHiddenSidebarItems,
    desktopPinnedPluginIds,
    desktopUnpinnedPluginIds,
    connectAllowControlled,
    connectExclusivePlayback,
    connectContinuePromptEnabled,
    enableSplashAnimation,
    mobileHiddenTabs,
    uiFormFactorMode,
    carAutoResumeOnLaunch,
    audioSourcePriority,
    autoSkipUnplayableEnabled,
    localOfflineModeEnabled,
    motionCoverEnabled,
    spectrumBarsEnabled,
    spectrumBarsDensity,
    spectrumBarsHeight,
    spectrumBarsMirror,
    hrBadgeStyle,
    coverWallpaperEnabled,
    itunesEnabled,
    itunesCountry,
    animatedArtworkEnabled,
    lyricFontSizePx,
    lyricCentered,
    fluidThemeMode,
    fluidDynamicEnabled,
    hideStatusBarInPlayer,
    setLyricFontSizePx,
    eqMode,
    parametricEqPreset,
    parametricEqPresets,
    compressorConfig,
    reverbPresetId,
    reverbWetMix,
    pitchRatio,
    reverseEnabled,
    outputMode,
    ditherEnabled,
    usbExclusiveEnabled,
    usbPromptOnInsert,
    usbVolumeMode,
    usbDigitalVolumePercent,
    usbHardwareVolumeDb,
    hiddenSongKeys,
    hiddenFolders,
    filterUnder60Sec,
    carBluetoothLyricsEnabled,
    notificationLyricsEnabled,
    statusBarLyricMode,
    v27,
    patchV27,
    resetV27,
    pushV27ConfigToNative,
    v28,
    patchV28,
    resetV28,
    pushV28ConfigToNative,
    setEqMode,
    applyParametricEqPreset,
    saveParametricEqPreset,
    deleteParametricEqPreset,
    setCompressorConfig,
    setReverbPreset,
    setPitchRatio,
    setReverseEnabled,
    setOutputMode,
    setDitherEnabled,
    setUsbExclusiveEnabled,
    setUsbAudioOptions,
    pushUsbAudioConfigToNative,
    getUsbAudioState,
    requestUsbAudioPermission,
    getSignalPath,
    hideSong,
    unhideSong,
    hideFolder,
    unhideFolder,
    clearHidden,
    setFilterUnder60Sec,
    setLyricDisplayModes,
    pushV26AudioChainToNative,
    pushPlaybackPolicyToNative,
    getEffectiveAudioSourceOrder,
    moveAudioSourcePriority,
    promoteAudioSourceToTop,
    resetAudioSourcePriority,
    isMobileTabVisible,
    toggleMobileTab,
    resetMobileTabs,
    setDesktopAmbientTint,
    setDesktopCloseToTray,
    setDesktopUiScale,
    stepDesktopUiScale,
    resetDesktopUiScale,
    setDesktopShortcut,
    resetDesktopShortcuts,
    isDesktopSidebarItemVisible,
    toggleDesktopSidebarItem,
    setDesktopHiddenSidebarItems,
    resetDesktopSidebarItems,
    isDesktopPluginPinnedToSidebar,
    toggleDesktopPluginSidebarPin,
    applyDesktopVisualPrefs,
    isDark,
    applyThemeClass,
    getLyricOffset,
    adjustLyricOffset,
    resetLyricOffset,
    hydrate,
    exportSnapshot,
    importSnapshot,
  };
});
