<script setup lang="ts">
/**
 * v2.6 audio panels: parametric EQ editor + AutoEQ (eq section) and
 * signal path / output / compressor / reverb / speed-pitch / reverse /
 * USB DAC / DLNA / lyric modes (engine section).
 *
 * The v2.6 store + native contract is landed by sibling work; every call
 * goes through the small typed adapters below with runtime guards so a
 * missing method degrades to a direct field write instead of crashing,
 * and unknown native values render as "—" rather than invented numbers.
 */
import { computed, onMounted, ref, watch } from 'vue';
import { Icon } from '@iconify/vue';
import iconCheck from '@iconify/icons-tabler/check';
import iconCopy from '@iconify/icons-tabler/copy';
import iconDownload from '@iconify/icons-tabler/download';
import iconPlus from '@iconify/icons-tabler/plus';
import iconRefresh from '@iconify/icons-tabler/refresh';
import iconSearch from '@iconify/icons-tabler/search';
import iconTrash from '@iconify/icons-tabler/trash';
import iconUpload from '@iconify/icons-tabler/upload';
import { echoPlayer } from '@/native/echoPlayer';
import { echoSystem, motionCoverNative, type MotionCoverState } from '@/native/echoSystem';
import { useSettingsStore } from '@/stores/settings';
import { usePlayerStore } from '@/stores/player';
import { useUiStore } from '@/stores/ui';
import { useI18n } from '@/i18n';
import { isLocalSong } from '@/services/playback/localOfflineGuard';
import {
  loadAutoEqCatalog,
  searchAutoEqCatalog,
  type AutoEqEntry,
  type AutoEqType,
} from '@/utils/autoEqCatalog';
import SegmentedControl, { type SegmentedOption } from './SegmentedControl.vue';

const props = defineProps<{ section: 'eq' | 'engine' }>();

const settings = useSettingsStore();
const player = usePlayerStore();
const ui = useUiStore();
const { t } = useI18n();

/** audioV26.* keys are added by the settings/i18n work; cast until they land. */
function tt(key: string, params?: Record<string, string | number>): string {
  return t(key as never, params);
}

// ---------------------------------------------------------------------------
// v2.6 contract adapters (see task contract; shapes mirror the Kotlin side)
// ---------------------------------------------------------------------------

type BandType = 'peaking' | 'low-shelf' | 'high-shelf' | 'low-pass' | 'high-pass';
type EqMode = 'graphic' | 'parametric';
type OutputMode = 'auto' | 'float' | 'int16' | 'lowLatency';
type UsbVolumeMode = 'digital' | 'hardware' | 'fixed_0db';
type StatusBarLyricMode = 'auto' | 'off' | 'floating' | 'coloros' | 'superlyric';

interface V26Band {
  type: BandType;
  frequencyHz: number;
  gainDb: number;
  q: number;
  enabled: boolean;
}

interface V26Preset {
  name: string;
  inputGainDb: number;
  outputGainDb: number;
  bands: V26Band[];
}

interface V26Compressor {
  enabled: boolean;
  thresholdDb: number;
  ratio: number;
  attackMs: number;
  releaseMs: number;
  makeupDb: number;
}

type AnyFn = (...args: never[]) => unknown;

interface V26Settings {
  eqMode?: EqMode;
  parametricEqPreset?: V26Preset;
  parametricEqPresets?: V26Preset[];
  compressorConfig?: V26Compressor;
  reverbPresetId?: string;
  reverbWetMix?: number;
  pitchRatio?: number;
  reverseEnabled?: boolean;
  outputMode?: OutputMode;
  ditherEnabled?: boolean;
  usbExclusiveEnabled?: boolean;
  usbPromptOnInsert?: boolean;
  usbVolumeMode?: string;
  usbDigitalVolumePercent?: number;
  usbHardwareVolumeDb?: number;
  carBluetoothLyricsEnabled?: boolean;
  notificationLyricsEnabled?: boolean;
  statusBarLyricMode?: StatusBarLyricMode;
  spatialEffectId?: string;
  setEqMode?: AnyFn;
  applyParametricEqPreset?: AnyFn;
  saveParametricEqPreset?: AnyFn;
  deleteParametricEqPreset?: AnyFn;
  setCompressorConfig?: AnyFn;
  setReverbPreset?: AnyFn;
  setPitchRatio?: AnyFn;
  setReverseEnabled?: AnyFn;
  setOutputMode?: AnyFn;
  setDitherEnabled?: AnyFn;
  setUsbExclusiveEnabled?: AnyFn;
  setUsbAudioOptions?: AnyFn;
  setLyricDisplayModes?: AnyFn;
}

interface DlnaRenderer {
  id: string;
  name: string;
  manufacturer?: string;
  modelName?: string;
}

interface V26Player {
  pitchRatio?: number;
  setPlaybackPitch?: AnyFn;
  resetSpeedAndPitch?: AnyFn;
  dlnaCasting?: boolean | { rendererId?: string; rendererName?: string; name?: string } | null;
  castCurrentToDlna?: AnyFn;
  stopDlnaCast?: AnyFn;
}

interface V26NativePlayer {
  getSignalPath?: () => Promise<Record<string, unknown>>;
  getUsbAudioState?: () => Promise<Record<string, unknown>>;
  requestUsbAudioPermission?: () => Promise<Record<string, unknown>>;
}

interface V26NativeSystem {
  discoverDlnaRenderers?: () => Promise<unknown>;
  controlDlna?: AnyFn;
}

const v26 = settings as unknown as V26Settings;
const pv26 = player as unknown as V26Player;
const nativePlayer = echoPlayer as unknown as V26NativePlayer;
const nativeSystem = echoSystem as unknown as V26NativeSystem;

function call(fn: AnyFn | undefined, ...args: unknown[]): unknown {
  if (typeof fn !== 'function') return undefined;
  try {
    return (fn as (...a: unknown[]) => unknown)(...args);
  } catch {
    return undefined;
  }
}

async function callAsync(fn: AnyFn | undefined, ...args: unknown[]): Promise<unknown> {
  if (typeof fn !== 'function') return undefined;
  try {
    return await (fn as (...a: unknown[]) => Promise<unknown>)(...args);
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

function resultError(res: unknown): string | null {
  if (res && typeof res === 'object') {
    const r = res as Record<string, unknown>;
    if (r.ok === false) return typeof r.error === 'string' && r.error ? r.error : tt('audioV26.operationFailed');
  }
  return null;
}

const clamp = (n: number, min: number, max: number) =>
  Math.min(max, Math.max(min, Number.isFinite(n) ? n : min));
const round2 = (n: number) => Math.round(n * 100) / 100;

// ---------------------------------------------------------------------------
// Parametric EQ editor
// ---------------------------------------------------------------------------

const MAX_BANDS = 32;
const BAND_TYPES: BandType[] = ['peaking', 'low-shelf', 'high-shelf', 'low-pass', 'high-pass'];

function sanitizeBand(raw: Partial<V26Band> | null | undefined): V26Band {
  const type = BAND_TYPES.includes(raw?.type as BandType) ? (raw?.type as BandType) : 'peaking';
  return {
    type,
    frequencyHz: clamp(Number(raw?.frequencyHz) || 1000, 10, 24000),
    gainDb: clamp(Number(raw?.gainDb) || 0, -24, 24),
    q: clamp(Number(raw?.q) || 1.414, 0.1, 20),
    enabled: raw?.enabled !== false,
  };
}

function sanitizePreset(raw: Partial<V26Preset> | null | undefined): V26Preset {
  return {
    name: typeof raw?.name === 'string' ? raw.name.slice(0, 80) : '',
    inputGainDb: clamp(Number(raw?.inputGainDb) || 0, -24, 24),
    outputGainDb: clamp(Number(raw?.outputGainDb) || 0, -24, 24),
    bands: (Array.isArray(raw?.bands) ? raw.bands : []).slice(0, MAX_BANDS).map(sanitizeBand),
  };
}

const clonePreset = (p: V26Preset): V26Preset => sanitizePreset(JSON.parse(JSON.stringify(p)) as V26Preset);

const draft = ref<V26Preset>(sanitizePreset(v26.parametricEqPreset));
const presetNameInput = ref('');
const importText = ref('');
const importError = ref('');
const showImport = ref(false);
let pushTimer: ReturnType<typeof setTimeout> | null = null;
let pushingDraft = false;

function pushDraft(immediate = false) {
  const apply = () => {
    pushingDraft = true;
    const preset = clonePreset(draft.value);
    v26.parametricEqPreset = preset;
    call(v26.applyParametricEqPreset, clonePreset(preset));
    // If apply-by-object was interpreted differently and clobbered the
    // field, restore the editor state as the source of truth.
    if (JSON.stringify(sanitizePreset(v26.parametricEqPreset)) !== JSON.stringify(preset)) {
      v26.parametricEqPreset = preset;
    }
    pushingDraft = false;
  };
  if (immediate) {
    if (pushTimer) clearTimeout(pushTimer);
    apply();
    return;
  }
  if (pushTimer) clearTimeout(pushTimer);
  pushTimer = setTimeout(apply, 180);
}

watch(
  () => v26.parametricEqPreset,
  (next) => {
    if (pushingDraft || !next) return;
    const clean = sanitizePreset(next);
    if (JSON.stringify(clean) !== JSON.stringify(draft.value)) draft.value = clean;
  },
  { deep: true },
);

function applyPreset(preset: V26Preset, announceName?: string) {
  draft.value = clonePreset(preset);
  pushDraft(true);
  if (announceName) ui.showToast(tt('audioV26.presetApplied', { name: announceName }));
}

function addBand() {
  if (draft.value.bands.length >= MAX_BANDS) return;
  draft.value.bands.push({ type: 'peaking', frequencyHz: 1000, gainDb: 0, q: 1.414, enabled: true });
  pushDraft(true);
}

function removeBand(idx: number) {
  draft.value.bands.splice(idx, 1);
  pushDraft(true);
}

function onBandField(idx: number, field: 'frequencyHz' | 'gainDb' | 'q', raw: string) {
  const band = draft.value.bands[idx];
  if (!band) return;
  const n = Number(raw);
  if (!Number.isFinite(n)) return;
  band[field] =
    field === 'frequencyHz' ? clamp(n, 10, 24000) : field === 'gainDb' ? clamp(n, -24, 24) : clamp(n, 0.1, 20);
  pushDraft();
}

/** Log-scale slider <-> value helpers (frequency / Q / attack / release). */
function logSliderValue(value: number, min: number, max: number): number {
  const v = clamp(value, min, max);
  return Math.round(((Math.log10(v) - Math.log10(min)) / (Math.log10(max) - Math.log10(min))) * 1000);
}
function logSliderToValue(pos: number, min: number, max: number): number {
  const ratio = clamp(pos, 0, 1000) / 1000;
  return 10 ** (Math.log10(min) + ratio * (Math.log10(max) - Math.log10(min)));
}

function onBandLogSlider(idx: number, field: 'frequencyHz' | 'q', raw: string) {
  const band = draft.value.bands[idx];
  if (!band) return;
  band[field] =
    field === 'frequencyHz'
      ? Math.round(logSliderToValue(Number(raw), 10, 24000))
      : round2(logSliderToValue(Number(raw), 0.1, 20));
  pushDraft();
}

const savedPresets = computed<V26Preset[]>(() =>
  (Array.isArray(v26.parametricEqPresets) ? v26.parametricEqPresets : []).map(sanitizePreset),
);

function savePreset() {
  const name = (presetNameInput.value || draft.value.name).trim();
  if (!name) {
    ui.showToast(tt('audioV26.presetNameRequired'));
    return;
  }
  draft.value.name = name;
  pushDraft(true);
  const preset = clonePreset(draft.value);
  // Contract form is ambiguous (name vs preset object): try name first,
  // verify against the saved list, then fall back to the object form.
  call(v26.saveParametricEqPreset, name);
  if (!savedPresets.value.some((p) => p.name === name)) {
    call(v26.saveParametricEqPreset, preset);
  }
  if (savedPresets.value.some((p) => p.name === name)) {
    presetNameInput.value = '';
    ui.showToast(tt('audioV26.presetSaved', { name }));
  } else {
    ui.showToast(tt('audioV26.presetSaveFailed'));
  }
}

function deleteSavedPreset(preset: V26Preset) {
  call(v26.deleteParametricEqPreset, preset.name);
  if (savedPresets.value.some((p) => p.name === preset.name)) {
    call(v26.deleteParametricEqPreset, clonePreset(preset));
  }
  ui.showToast(tt('audioV26.presetDeleted', { name: preset.name }));
}

function exportJsonText(): string {
  const p = clonePreset(draft.value);
  return JSON.stringify(
    {
      format: 'miyin-parametric-eq',
      version: 1,
      name: p.name,
      inputGainDb: p.inputGainDb,
      outputGainDb: p.outputGainDb,
      bands: p.bands,
    },
    null,
    2,
  );
}

async function exportJsonFile() {
  const name = (draft.value.name || 'parametric-eq').replace(/[^\w\- ]+/g, '').trim() || 'parametric-eq';
  const res = await echoSystem.saveBackupJsonFile(`${name}.json`, exportJsonText()).catch(() => null);
  ui.showToast(res?.saved ? tt('audioV26.exportSuccess') : tt('audioV26.exportFailed'));
}

async function copyJson() {
  try {
    await navigator.clipboard.writeText(exportJsonText());
    ui.showToast(tt('audioV26.exportPresetCopied'));
  } catch {
    ui.showToast(tt('audioV26.copyFailed'));
  }
}

function parseImportedPreset(text: string): V26Preset | null {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return null;
  }
  if (!data || typeof data !== 'object') return null;
  const obj = data as Record<string, unknown>;
  if ('format' in obj || 'version' in obj) {
    if (obj.format !== 'miyin-parametric-eq' || Number(obj.version) !== 1) return null;
  }
  if (!Array.isArray(obj.bands) || obj.bands.length > MAX_BANDS) return null;
  for (const band of obj.bands) {
    if (!band || typeof band !== 'object') return null;
    const b = band as Record<string, unknown>;
    if (!BAND_TYPES.includes(b.type as BandType)) return null;
    if (![b.frequencyHz, b.gainDb, b.q].every((v) => Number.isFinite(Number(v)))) return null;
  }
  return sanitizePreset(obj as Partial<V26Preset>);
}

function importFromText() {
  const preset = parseImportedPreset(importText.value.trim());
  if (!preset) {
    importError.value = tt('audioV26.importPresetFailed');
    return;
  }
  importError.value = '';
  applyPreset(preset, preset.name || tt('audioV26.importedPresetName'));
  importText.value = '';
  showImport.value = false;
}

async function importFromFile(ev: Event) {
  const input = ev.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = '';
  if (!file) return;
  const text = await file.text().catch(() => '');
  const preset = parseImportedPreset(text.trim());
  if (!preset) {
    importError.value = tt('audioV26.importPresetFailed');
    showImport.value = true;
    return;
  }
  importError.value = '';
  applyPreset(preset, preset.name || tt('audioV26.importedPresetName'));
}

// ---------------------------------------------------------------------------
// AutoEQ offline catalog
// ---------------------------------------------------------------------------

const autoEqQuery = ref('');
const autoEqType = ref<AutoEqType | 'all'>('all');
const autoEqCatalog = ref<AutoEqEntry[] | null>(null);
const autoEqLoading = ref(false);
const autoEqLoadFailed = ref(false);

async function ensureAutoEqCatalog() {
  if (autoEqCatalog.value || autoEqLoading.value) return;
  autoEqLoading.value = true;
  autoEqLoadFailed.value = false;
  try {
    autoEqCatalog.value = await loadAutoEqCatalog();
  } catch {
    autoEqLoadFailed.value = true;
  } finally {
    autoEqLoading.value = false;
  }
}

const autoEqTypeOptions = computed<Array<SegmentedOption<AutoEqType | 'all'>>>(() => [
  { id: 'all', label: tt('audioV26.autoEqTypeAll') },
  { id: 'over-ear', label: tt('audioV26.autoEqTypeOverEar') },
  { id: 'in-ear', label: tt('audioV26.autoEqTypeInEar') },
  { id: 'earbud', label: tt('audioV26.autoEqTypeEarbud') },
]);

const autoEqResults = computed<AutoEqEntry[]>(() => {
  if (!autoEqCatalog.value) return [];
  if (!autoEqQuery.value.trim() && autoEqType.value === 'all') return [];
  return searchAutoEqCatalog(
    autoEqCatalog.value,
    autoEqQuery.value,
    autoEqType.value === 'all' ? null : autoEqType.value,
    50,
  );
});

function applyAutoEq(entry: AutoEqEntry) {
  applyPreset(
    {
      name: `${entry.brand} ${entry.model}`,
      inputGainDb: clamp(entry.preampDb, -24, 24),
      outputGainDb: 0,
      bands: entry.bands.slice(0, MAX_BANDS).map((b) => sanitizeBand({ ...b })),
    },
    `${entry.brand} ${entry.model}`,
  );
}

function autoEqTypeLabel(type: AutoEqType): string {
  if (type === 'over-ear') return tt('audioV26.autoEqTypeOverEar');
  if (type === 'in-ear') return tt('audioV26.autoEqTypeInEar');
  return tt('audioV26.autoEqTypeEarbud');
}

// ---------------------------------------------------------------------------
// Signal path
// ---------------------------------------------------------------------------

const signalPath = ref<Record<string, unknown> | null>(null);
const signalLoading = ref(false);

const motionCoverState = ref<MotionCoverState | null>(null);

async function refreshMotionCoverState() {
  motionCoverState.value = await motionCoverNative.getState();
}

const motionCoverText = computed(() => {
  if (!settings.motionCoverEnabled) return tt('audioV26.motionCoverDisabled');
  const song = player.currentSong;
  const st = motionCoverState.value;
  // No local motion file on the current track (or native never saw one).
  if (!song?.motionCover && !st?.hasVideo) return tt('audioV26.motionCoverNone');
  const parts: string[] = [];
  const name = st?.fileName || String(song?.motionCover || '').split('/').pop() || '';
  if (name) parts.push(name);
  if (st?.sizeBytes && st.sizeBytes > 0) {
    parts.push(`${(st.sizeBytes / 1048576).toFixed(1)} MB`);
  }
  const codec = (st?.videoCodecs || st?.videoMime || '').replace('video/', '');
  if (codec) parts.push(codec);
  if (st?.videoWidth && st?.videoHeight) parts.push(`${st.videoWidth}×${st.videoHeight}`);
  if (st?.failed || st?.error) {
    parts.push(`${tt('audioV26.motionCoverError')}: ${st.error || ''}`.trim());
  } else if (st?.isPlaying) {
    parts.push(tt('audioV26.motionCoverPlaying'));
  } else if (st?.playbackState === 2) {
    parts.push(tt('audioV26.motionCoverBuffering'));
  } else {
    parts.push(tt('audioV26.motionCoverPaused'));
  }
  parts.push(
    st?.backdrop
      ? tt('audioV26.motionCoverRegionFullscreen')
      : window.innerWidth > window.innerHeight
        ? tt('audioV26.motionCoverRegionLandscape')
        : tt('audioV26.motionCoverRegionCover'),
  );
  return parts.join(' · ');
});

async function refreshSignalPath() {
  void refreshMotionCoverState();
  if (typeof nativePlayer.getSignalPath !== 'function') {
    signalPath.value = null;
    return;
  }
  signalLoading.value = true;
  try {
    const res = await nativePlayer.getSignalPath();
    signalPath.value = res && res.ok !== false ? res : null;
  } catch {
    signalPath.value = null;
  } finally {
    signalLoading.value = false;
  }
}

function spNum(key: string): number | null {
  const v = signalPath.value?.[key];
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(n) && n !== 0 ? n : null;
}
function spStr(key: string): string {
  const v = signalPath.value?.[key];
  return typeof v === 'string' && v.trim() ? v.trim() : '';
}
function spBool(key: string): boolean {
  return signalPath.value?.[key] === true;
}
const dash = (v: string | number | null | undefined) => (v === null || v === undefined || v === '' ? '—' : String(v));

const dspStatusText = computed(() => {
  if (!signalPath.value) return '—';
  const parts: string[] = [];
  if (spStr('eqMode') === 'parametric') {
    parts.push(`${tt('audioV26.signalEq')} ${tt('audioV26.eqModeParametric')} ×${spNum('parametricActiveBands') ?? 0}`);
  } else if (spStr('eqMode')) {
    parts.push(tt('audioV26.eqModeGraphic'));
  }
  parts.push(`${tt('audioV26.signalCompressor')} ${spBool('compressorEnabled') ? tt('audioV26.signalActive') : tt('audioV26.signalInactive')}`);
  if (spBool('spatialActive')) parts.push(tt('audioV26.dspSpatial'));
  if (spStr('reverbId')) parts.push(`${tt('audioV26.signalReverb')} ${spStr('reverbId')}`);
  if (spBool('levelingEnabled')) parts.push(tt('audioV26.dspLeveling'));
  // v2.7 DSP 狀態
  if (spBool('crossfeedEnabled')) {
    parts.push(`Crossfeed ${spNum('crossfeedStrengthDb') ?? ''}dB/${spNum('crossfeedCutoffHz') ?? ''}Hz`);
  }
  const bal = signalPath.value?.balance;
  if (typeof bal === 'number' && Math.abs(bal) > 0.005) parts.push(`Balance ${bal.toFixed(2)}`);
  if (spBool('monoEnabled')) parts.push(tt('v27.mono'));
  if (spStr('replayGainMode') && spStr('replayGainMode') !== 'off') {
    parts.push(`ReplayGain ${spStr('replayGainMode')} ${spNum('replayGainAppliedDb') ?? 0}dB`);
  }
  if (spBool('bitPerfectActive')) parts.push('Bit-perfect');
  if (spBool('mqaDetected')) parts.push('MQA');
  if (spBool('ditherEnabled')) parts.push(tt('audioV26.signalDither'));
  if (spBool('reverseEnabled')) parts.push(tt('audioV26.signalReverse'));
  const pitch = spNum('pitchRatio');
  const speed = spNum('speed');
  if (pitch !== null || speed !== null) {
    parts.push(
      tt('audioV26.dspPitchSpeed', {
        pitch: pitch !== null ? pitch.toFixed(2) : '—',
        speed: speed !== null ? speed.toFixed(2) : '—',
      }),
    );
  }
  return parts.join(' · ') || '—';
});

const usbStatusText = computed(() => {
  if (!signalPath.value) return '—';
  if (spBool('usingUsbExclusive')) return tt('audioV26.usbStreaming');
  if (spBool('usbExclusiveEnabled')) return tt('audioV26.usbNotStreaming');
  return tt('audioV26.signalInactive');
});

// ---------------------------------------------------------------------------
// Output mode + dither
// ---------------------------------------------------------------------------

const outputModeModel = computed<OutputMode>({
  get: () => v26.outputMode ?? 'auto',
  set: (mode) => {
    if (typeof v26.setOutputMode === 'function') call(v26.setOutputMode, mode);
    else v26.outputMode = mode;
  },
});
const outputModeOptions = computed<Array<SegmentedOption<OutputMode>>>(() => [
  { id: 'auto', label: tt('audioV26.outputAuto') },
  { id: 'float', label: tt('audioV26.outputFloat') },
  { id: 'int16', label: tt('audioV26.outputInt16') },
  { id: 'lowLatency', label: tt('audioV26.outputLowLatency') },
]);

const ditherModel = computed<boolean>({
  get: () => v26.ditherEnabled === true,
  set: (on) => {
    if (typeof v26.setDitherEnabled === 'function') call(v26.setDitherEnabled, on);
    else v26.ditherEnabled = on;
  },
});

// ---------------------------------------------------------------------------
// Compressor
// ---------------------------------------------------------------------------

const COMPRESSOR_PRESETS: Record<string, V26Compressor> = {
  gentle: { enabled: true, thresholdDb: -20, ratio: 2, attackMs: 20, releaseMs: 250, makeupDb: 1.5 },
  vocal: { enabled: true, thresholdDb: -16, ratio: 3.5, attackMs: 5, releaseMs: 140, makeupDb: 3 },
  punch: { enabled: true, thresholdDb: -14, ratio: 4, attackMs: 2, releaseMs: 110, makeupDb: 3.5 },
  night: { enabled: true, thresholdDb: -28, ratio: 6, attackMs: 8, releaseMs: 320, makeupDb: 5 },
};

function sanitizeCompressor(raw: Partial<V26Compressor> | null | undefined): V26Compressor {
  return {
    enabled: raw?.enabled === true,
    thresholdDb: clamp(Number(raw?.thresholdDb ?? -18), -60, 0),
    ratio: clamp(Number(raw?.ratio ?? 3), 1, 20),
    attackMs: clamp(Number(raw?.attackMs ?? 10), 0.1, 500),
    releaseMs: clamp(Number(raw?.releaseMs ?? 180), 10, 2000),
    makeupDb: clamp(Number(raw?.makeupDb ?? 0), -12, 24),
  };
}

const compressor = ref<V26Compressor>(sanitizeCompressor(v26.compressorConfig));
let compressorTimer: ReturnType<typeof setTimeout> | null = null;

watch(
  () => v26.compressorConfig,
  (next) => {
    if (!next) return;
    const clean = sanitizeCompressor(next);
    if (JSON.stringify(clean) !== JSON.stringify(compressor.value)) compressor.value = clean;
  },
  { deep: true },
);

function pushCompressor(immediate = false) {
  const apply = () => {
    const cfg = sanitizeCompressor(compressor.value);
    v26.compressorConfig = cfg;
    call(v26.setCompressorConfig, { ...cfg });
  };
  if (immediate) {
    if (compressorTimer) clearTimeout(compressorTimer);
    apply();
    return;
  }
  if (compressorTimer) clearTimeout(compressorTimer);
  compressorTimer = setTimeout(apply, 150);
}

function applyCompressorPreset(id: string) {
  const preset = COMPRESSOR_PRESETS[id];
  if (!preset) return;
  compressor.value = { ...preset };
  pushCompressor(true);
}

// ---------------------------------------------------------------------------
// Reverb
// ---------------------------------------------------------------------------

const REVERB_IDS = ['off', 'room', 'hall', 'concert', 'ktv', 'theatre', 'cathedral'] as const;
const reverbId = computed(() => v26.reverbPresetId || 'off');
const reverbWetLocal = ref<number>(clamp(v26.reverbWetMix ?? 0.35, 0, 1));
watch(
  () => v26.reverbWetMix,
  (v) => {
    if (typeof v === 'number') reverbWetLocal.value = clamp(v, 0, 1);
  },
);

function pushReverb(id: string, wet: number) {
  if (typeof v26.setReverbPreset === 'function') call(v26.setReverbPreset, id, wet);
  else {
    v26.reverbPresetId = id;
    v26.reverbWetMix = wet;
  }
}

function selectReverb(id: string) {
  echoSystem.haptic('selection');
  pushReverb(id, reverbWetLocal.value);
}

function commitReverbWet() {
  pushReverb(reverbId.value, reverbWetLocal.value);
}

const spatialActive = computed(() => Boolean(settings.spatialEffectId));

// ---------------------------------------------------------------------------
// Speed / pitch / reverse
// ---------------------------------------------------------------------------

const usbExclusiveOn = computed(() => v26.usbExclusiveEnabled === true);
const speedLocal = ref<number>(player.playbackSpeed || 1);
watch(
  () => player.playbackSpeed,
  (v) => {
    if (typeof v === 'number' && v > 0) speedLocal.value = v;
  },
);

const pitchLocal = ref<number>(clamp(pv26.pitchRatio ?? v26.pitchRatio ?? 1, 0.5, 2));
watch(
  () => pv26.pitchRatio ?? v26.pitchRatio,
  (v) => {
    if (typeof v === 'number' && v > 0) pitchLocal.value = clamp(v, 0.5, 2);
  },
);

function commitSpeed() {
  void player.setPlaybackSpeed(clamp(speedLocal.value, 0.5, 2));
}

function commitPitch() {
  const ratio = clamp(pitchLocal.value, 0.5, 2);
  call(v26.setPitchRatio, ratio);
  call(pv26.setPlaybackPitch, ratio);
  if (typeof v26.setPitchRatio !== 'function') v26.pitchRatio = ratio;
}

async function resetSpeedPitch() {
  speedLocal.value = 1;
  pitchLocal.value = 1;
  if (typeof pv26.resetSpeedAndPitch === 'function') {
    await callAsync(pv26.resetSpeedAndPitch);
  } else {
    await player.setPlaybackSpeed(1);
    commitPitch();
  }
}

const reverseUi = ref<boolean>(v26.reverseEnabled === true);
const reverseError = ref('');
const reverseBusy = ref(false);
watch(
  () => v26.reverseEnabled,
  (v) => {
    reverseUi.value = v === true;
  },
);

async function onReverseToggle(ev: Event) {
  const on = (ev.target as HTMLInputElement).checked;
  reverseBusy.value = true;
  reverseError.value = '';
  const res = await callAsync(v26.setReverseEnabled, on);
  const err = resultError(res);
  if (err) {
    reverseError.value = err;
    reverseUi.value = v26.reverseEnabled === true;
    ui.showToast(err);
  } else {
    if (typeof v26.setReverseEnabled !== 'function') v26.reverseEnabled = on;
    reverseUi.value = on;
  }
  reverseBusy.value = false;
}

// ---------------------------------------------------------------------------
// USB DAC
// ---------------------------------------------------------------------------

const usbState = ref<Record<string, unknown> | null>(null);
const usbLoading = ref(false);
const usbMessage = ref('');

async function refreshUsbState() {
  if (typeof nativePlayer.getUsbAudioState !== 'function') {
    usbState.value = null;
    return;
  }
  usbLoading.value = true;
  try {
    const res = await nativePlayer.getUsbAudioState();
    usbState.value = res && res.ok !== false ? res : null;
  } catch {
    usbState.value = null;
  } finally {
    usbLoading.value = false;
  }
}

async function requestUsbPermission() {
  usbMessage.value = '';
  if (typeof nativePlayer.requestUsbAudioPermission !== 'function') {
    usbMessage.value = tt('audioV26.usbUnavailable');
    return;
  }
  usbLoading.value = true;
  try {
    const res = await nativePlayer.requestUsbAudioPermission();
    if (res && res.ok !== false) usbState.value = res;
    usbMessage.value =
      res?.granted === true
        ? tt('audioV26.usbPermissionGranted')
        : typeof res?.error === 'string' && res.error
          ? res.error
          : tt('audioV26.usbPermissionDenied');
  } catch (err) {
    usbMessage.value = err instanceof Error ? err.message : tt('audioV26.usbPermissionDenied');
  } finally {
    usbLoading.value = false;
  }
}

const usbDevices = computed<Array<Record<string, unknown>>>(() => {
  const list = usbState.value?.devices;
  return Array.isArray(list) ? (list as Array<Record<string, unknown>>) : [];
});
const usbDeviceLabel = computed(() => {
  const product = typeof usbState.value?.productName === 'string' ? usbState.value.productName : '';
  const name = typeof usbState.value?.deviceName === 'string' ? usbState.value.deviceName : '';
  if (product || name) return product || name;
  const first = usbDevices.value[0];
  if (first) return String(first.productName || first.deviceName || '—');
  return '—';
});
function usbNum(key: string): number | null {
  const v = usbState.value?.[key];
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(n) ? n : null;
}

const usbExclusiveModel = computed<boolean>({
  get: () => v26.usbExclusiveEnabled === true,
  set: (on) => {
    if (typeof v26.setUsbExclusiveEnabled === 'function') call(v26.setUsbExclusiveEnabled, on);
    else v26.usbExclusiveEnabled = on;
    window.setTimeout(() => void refreshUsbState(), 450);
  },
});

function pushUsbOptions() {
  const options = {
    promptOnInsert: v26.usbPromptOnInsert === true,
    usbPromptOnInsert: v26.usbPromptOnInsert === true,
    volumeMode: v26.usbVolumeMode || 'digital',
    usbVolumeMode: v26.usbVolumeMode || 'digital',
    digitalVolumePercent: clamp(v26.usbDigitalVolumePercent ?? 70, 0, 100),
    usbDigitalVolumePercent: clamp(v26.usbDigitalVolumePercent ?? 70, 0, 100),
    hardwareVolumeDb: clamp(v26.usbHardwareVolumeDb ?? -12, -60, 0),
    usbHardwareVolumeDb: clamp(v26.usbHardwareVolumeDb ?? -12, -60, 0),
  };
  call(v26.setUsbAudioOptions, options);
  window.setTimeout(() => void refreshUsbState(), 450);
}

const usbPromptModel = computed<boolean>({
  get: () => v26.usbPromptOnInsert === true,
  set: (on) => {
    v26.usbPromptOnInsert = on;
    pushUsbOptions();
  },
});
const usbVolumeModeModel = computed<UsbVolumeMode>({
  get: () => {
    const m = String(v26.usbVolumeMode || 'digital').toLowerCase();
    return m === 'hardware' ? 'hardware' : m.startsWith('fixed') ? 'fixed_0db' : 'digital';
  },
  set: (mode) => {
    v26.usbVolumeMode = mode;
    pushUsbOptions();
  },
});
const usbVolumeModeOptions = computed<Array<SegmentedOption<UsbVolumeMode>>>(() => [
  { id: 'digital', label: tt('audioV26.usbVolumeDigital') },
  { id: 'hardware', label: tt('audioV26.usbVolumeHardware') },
  { id: 'fixed_0db', label: tt('audioV26.usbVolumeFixed') },
]);
const usbDigitalVolume = computed<number>({
  get: () => clamp(v26.usbDigitalVolumePercent ?? 70, 0, 100),
  set: (v) => {
    v26.usbDigitalVolumePercent = clamp(Math.round(v), 0, 100);
  },
});
const usbHardwareVolume = computed<number>({
  get: () => clamp(v26.usbHardwareVolumeDb ?? -12, -60, 0),
  set: (v) => {
    v26.usbHardwareVolumeDb = clamp(round2(v), -60, 0);
  },
});

// ---------------------------------------------------------------------------
// DLNA
// ---------------------------------------------------------------------------

const dlnaRenderers = ref<DlnaRenderer[]>([]);
const dlnaSearching = ref(false);
const dlnaSearched = ref(false);
const dlnaError = ref('');
const dlnaBusyId = ref('');

const currentIsLocal = computed(() => isLocalSong(player.currentSong));
const dlnaCastingName = computed<string>(() => {
  const c = pv26.dlnaCasting;
  if (!c) return '';
  if (c === true) return tt('audioV26.dlnaCastingUnknown');
  return c.rendererName || c.name || tt('audioV26.dlnaCastingUnknown');
});
const dlnaIsCasting = computed(() => Boolean(pv26.dlnaCasting));

async function searchDlna() {
  dlnaError.value = '';
  if (typeof nativeSystem.discoverDlnaRenderers !== 'function') {
    dlnaError.value = tt('audioV26.dlnaUnavailable');
    dlnaSearched.value = true;
    return;
  }
  dlnaSearching.value = true;
  try {
    const res = (await nativeSystem.discoverDlnaRenderers()) as
      | { ok?: boolean; renderers?: DlnaRenderer[]; error?: string }
      | DlnaRenderer[]
      | null;
    const list = Array.isArray(res) ? res : Array.isArray(res?.renderers) ? res.renderers : [];
    dlnaRenderers.value = list.filter((r) => r && r.id);
    const err = resultError(res);
    if (err) dlnaError.value = err;
  } catch (err) {
    dlnaError.value = err instanceof Error ? err.message : tt('audioV26.dlnaFailed');
  } finally {
    dlnaSearching.value = false;
    dlnaSearched.value = true;
  }
}

async function castTo(renderer: DlnaRenderer) {
  dlnaError.value = '';
  dlnaBusyId.value = renderer.id;
  const res = await callAsync(pv26.castCurrentToDlna, renderer);
  const err = resultError(res) || (res === false ? tt('audioV26.dlnaFailed') : null);
  if (err) dlnaError.value = err;
  else ui.showToast(tt('audioV26.dlnaCasting', { name: renderer.name || renderer.id }));
  dlnaBusyId.value = '';
}

async function dlnaControl(action: 'play' | 'pause' | 'stop') {
  dlnaError.value = '';
  if (action === 'stop' && typeof pv26.stopDlnaCast === 'function') {
    const err = resultError(await callAsync(pv26.stopDlnaCast));
    if (err) dlnaError.value = err;
    return;
  }
  let res = await callAsync(nativeSystem.controlDlna, action);
  if (resultError(res)) {
    res = await callAsync(nativeSystem.controlDlna, { action });
  }
  const err = resultError(res);
  if (err) dlnaError.value = err;
}

// ---------------------------------------------------------------------------
// Lyric display modes
// ---------------------------------------------------------------------------

function pushLyricModes() {
  const car = v26.carBluetoothLyricsEnabled === true;
  const notification = v26.notificationLyricsEnabled === true;
  const statusBar = v26.statusBarLyricMode || 'auto';
  call(v26.setLyricDisplayModes, {
    carBluetooth: car,
    carBluetoothLyricsEnabled: car,
    notification,
    notificationLyricsEnabled: notification,
    statusBarMode: statusBar,
    statusBarLyricMode: statusBar,
  });
}

const lyricCarModel = computed<boolean>({
  get: () => v26.carBluetoothLyricsEnabled === true,
  set: (on) => {
    v26.carBluetoothLyricsEnabled = on;
    pushLyricModes();
  },
});
const lyricNotificationModel = computed<boolean>({
  get: () => v26.notificationLyricsEnabled === true,
  set: (on) => {
    v26.notificationLyricsEnabled = on;
    pushLyricModes();
  },
});
const lyricStatusModel = computed<StatusBarLyricMode>({
  get: () => v26.statusBarLyricMode ?? 'auto',
  set: (mode) => {
    v26.statusBarLyricMode = mode;
    pushLyricModes();
  },
});
const lyricStatusOptions = computed<Array<SegmentedOption<StatusBarLyricMode>>>(() => [
  { id: 'auto', label: tt('audioV26.lyricStatusBarAuto') },
  { id: 'off', label: tt('audioV26.lyricStatusBarOff') },
  { id: 'floating', label: tt('audioV26.lyricStatusBarFloating') },
  { id: 'coloros', label: tt('audioV26.lyricStatusBarColorOs') },
  { id: 'superlyric', label: tt('audioV26.lyricStatusBarSuperLyric') },
]);

onMounted(() => {
  if (props.section === 'engine') {
    void refreshSignalPath();
    void refreshUsbState();
  }
});
</script>

<template>
  <!-- ================= EQ: parametric editor + AutoEQ ================= -->
  <div v-if="section === 'eq'" class="space-y-3" data-v26-eq-panel>
    <div class="rounded-[20px] bg-[var(--bg-card)] px-4 py-4 space-y-3.5 shadow-xs">
      <div>
        <div class="text-[15px] font-bold text-[var(--text-primary)]">{{ tt('audioV26.parametricTitle') }}</div>
        <div class="text-[11px] text-[var(--text-secondary)] leading-relaxed mt-0.5">
          {{ tt('audioV26.eqModeHint') }}
        </div>
      </div>

      <!-- input / output gain -->
      <div class="grid grid-cols-2 gap-3">
        <label class="space-y-1">
          <span class="text-[11.5px] font-semibold text-[var(--text-secondary)]">
            {{ tt('audioV26.inputGain') }} · {{ draft.inputGainDb.toFixed(1) }} dB
          </span>
          <input
            v-model.number="draft.inputGainDb"
            type="range"
            min="-24"
            max="24"
            step="0.1"
            class="v26-range w-full"
            data-v26-input-gain
            @input="pushDraft()"
          />
        </label>
        <label class="space-y-1">
          <span class="text-[11.5px] font-semibold text-[var(--text-secondary)]">
            {{ tt('audioV26.outputGain') }} · {{ draft.outputGainDb.toFixed(1) }} dB
          </span>
          <input
            v-model.number="draft.outputGainDb"
            type="range"
            min="-24"
            max="24"
            step="0.1"
            class="v26-range w-full"
            data-v26-output-gain
            @input="pushDraft()"
          />
        </label>
      </div>

      <!-- bands -->
      <div class="flex items-center justify-between gap-2 pt-1 border-t border-[var(--hairline)]">
        <span class="text-[12.5px] font-semibold text-[var(--text-secondary)]">
          {{ tt('audioV26.autoEqBandCount', { count: draft.bands.length }) }} / {{ MAX_BANDS }}
        </span>
        <button
          type="button"
          class="h-8 px-3 rounded-[10px] bg-[var(--bg-subtle)] text-[var(--text-primary)] text-[12.5px] font-semibold border-0 am-tap flex items-center gap-1 disabled:opacity-40"
          :disabled="draft.bands.length >= MAX_BANDS"
          data-v26-add-band
          @click="addBand"
        >
          <Icon :icon="iconPlus" class="w-3.5 h-3.5" />
          {{ tt('audioV26.addBand') }}
        </button>
      </div>

      <div
        v-for="(band, idx) in draft.bands"
        :key="idx"
        class="rounded-[14px] bg-[var(--bg-subtle)]/70 px-3 py-2.5 space-y-2"
        :class="band.enabled ? '' : 'opacity-55'"
        :data-v26-band="idx"
      >
        <div class="flex items-center gap-2">
          <span class="text-[11px] font-bold tabular-nums text-[var(--text-tertiary)] w-5 shrink-0">{{ idx + 1 }}</span>
          <select
            v-model="band.type"
            class="flex-1 min-w-0 h-8 rounded-[9px] bg-[var(--bg-card)] text-[12.5px] font-medium text-[var(--text-primary)] border-0 px-2"
            :aria-label="tt('audioV26.bandType')"
            @change="pushDraft(true)"
          >
            <option value="peaking">{{ tt('audioV26.bandPeaking') }}</option>
            <option value="low-shelf">{{ tt('audioV26.bandLowShelf') }}</option>
            <option value="high-shelf">{{ tt('audioV26.bandHighShelf') }}</option>
            <option value="low-pass">{{ tt('audioV26.bandLowPass') }}</option>
            <option value="high-pass">{{ tt('audioV26.bandHighPass') }}</option>
          </select>
          <input
            v-model="band.enabled"
            type="checkbox"
            class="ios-switch shrink-0"
            :aria-label="tt('audioV26.bandEnabled')"
            @change="pushDraft(true)"
          />
          <button
            type="button"
            class="w-8 h-8 rounded-full bg-transparent border-0 text-[var(--text-tertiary)] flex items-center justify-center am-tap shrink-0"
            :aria-label="tt('audioV26.deleteBand')"
            @click="removeBand(idx)"
          >
            <Icon :icon="iconTrash" class="w-4 h-4" />
          </button>
        </div>
        <div class="grid grid-cols-[52px_1fr_64px] items-center gap-x-2 gap-y-1.5">
          <span class="text-[11px] font-semibold text-[var(--text-secondary)]">{{ tt('audioV26.frequency') }}</span>
          <input
            type="range"
            min="0"
            max="1000"
            step="1"
            :value="logSliderValue(band.frequencyHz, 10, 24000)"
            class="v26-range w-full"
            :aria-label="tt('audioV26.frequency')"
            @input="onBandLogSlider(idx, 'frequencyHz', ($event.target as HTMLInputElement).value)"
          />
          <input
            type="number"
            min="10"
            max="24000"
            step="1"
            :value="Math.round(band.frequencyHz)"
            class="v26-num"
            :aria-label="tt('audioV26.frequency')"
            @change="onBandField(idx, 'frequencyHz', ($event.target as HTMLInputElement).value)"
          />
          <span class="text-[11px] font-semibold text-[var(--text-secondary)]">{{ tt('audioV26.gain') }}</span>
          <input
            type="range"
            min="-24"
            max="24"
            step="0.1"
            :value="band.gainDb"
            :disabled="band.type === 'low-pass' || band.type === 'high-pass'"
            class="v26-range w-full disabled:opacity-35"
            :aria-label="tt('audioV26.gain')"
            @input="onBandField(idx, 'gainDb', ($event.target as HTMLInputElement).value)"
          />
          <input
            type="number"
            min="-24"
            max="24"
            step="0.1"
            :value="band.gainDb"
            :disabled="band.type === 'low-pass' || band.type === 'high-pass'"
            class="v26-num disabled:opacity-35"
            :aria-label="tt('audioV26.gain')"
            @change="onBandField(idx, 'gainDb', ($event.target as HTMLInputElement).value)"
          />
          <span class="text-[11px] font-semibold text-[var(--text-secondary)]">{{ tt('audioV26.qValue') }}</span>
          <input
            type="range"
            min="0"
            max="1000"
            step="1"
            :value="logSliderValue(band.q, 0.1, 20)"
            class="v26-range w-full"
            :aria-label="tt('audioV26.qValue')"
            @input="onBandLogSlider(idx, 'q', ($event.target as HTMLInputElement).value)"
          />
          <input
            type="number"
            min="0.1"
            max="20"
            step="0.01"
            :value="band.q"
            class="v26-num"
            :aria-label="tt('audioV26.qValue')"
            @change="onBandField(idx, 'q', ($event.target as HTMLInputElement).value)"
          />
        </div>
        <p
          v-if="band.type === 'low-pass' || band.type === 'high-pass'"
          class="text-[10.5px] text-[var(--text-tertiary)] leading-snug"
        >
          {{ tt('audioV26.gainNotApplicable') }}
        </p>
      </div>

      <!-- save / export / import -->
      <div class="flex items-center gap-2 pt-1 border-t border-[var(--hairline)]">
        <input
          v-model="presetNameInput"
          type="text"
          maxlength="80"
          :placeholder="draft.name || tt('audioV26.presetNamePlaceholder')"
          class="flex-1 min-w-0 h-9 rounded-[10px] bg-[var(--bg-subtle)] text-[13px] text-[var(--text-primary)] border-0 px-3 outline-none"
          data-v26-preset-name
        />
        <button type="button" class="v26-btn" data-v26-save-preset @click="savePreset">
          {{ tt('audioV26.savePreset') }}
        </button>
      </div>
      <div class="flex flex-wrap gap-2">
        <button type="button" class="v26-btn" data-v26-export-json @click="exportJsonFile">
          <Icon :icon="iconDownload" class="w-3.5 h-3.5" />{{ tt('audioV26.exportPreset') }}
        </button>
        <button type="button" class="v26-btn" data-v26-copy-json @click="copyJson">
          <Icon :icon="iconCopy" class="w-3.5 h-3.5" />{{ tt('audioV26.copyJson') }}
        </button>
        <button
          type="button"
          class="v26-btn"
          data-v26-import-toggle
          @click="showImport = !showImport"
        >
          <Icon :icon="iconUpload" class="w-3.5 h-3.5" />{{ tt('audioV26.importPreset') }}
        </button>
        <label class="v26-btn cursor-pointer">
          {{ tt('audioV26.importFromFile') }}
          <input type="file" accept=".json,application/json" class="hidden" @change="importFromFile" />
        </label>
      </div>
      <div v-if="showImport" class="space-y-2">
        <textarea
          v-model="importText"
          rows="5"
          :placeholder="tt('audioV26.importPlaceholder')"
          class="w-full rounded-[12px] bg-[var(--bg-subtle)] text-[12px] text-[var(--text-primary)] border-0 px-3 py-2 outline-none resize-y"
          data-v26-import-text
        />
        <p v-if="importError" class="text-[11.5px] text-red-500 leading-snug">{{ importError }}</p>
        <button
          type="button"
          class="v26-btn"
          :disabled="!importText.trim()"
          data-v26-import-apply
          @click="importFromText"
        >
          {{ tt('audioV26.importApply') }}
        </button>
      </div>

      <!-- saved presets -->
      <div class="space-y-1.5 pt-1 border-t border-[var(--hairline)]">
        <div class="text-[12.5px] font-semibold text-[var(--text-secondary)]">{{ tt('audioV26.userPresets') }}</div>
        <p v-if="!savedPresets.length" class="text-[11.5px] text-[var(--text-tertiary)]">
          {{ tt('audioV26.noUserPresets') }}
        </p>
        <div
          v-for="preset in savedPresets"
          :key="preset.name"
          class="flex items-center gap-2 rounded-[12px] bg-[var(--bg-subtle)]/70 px-3 py-2"
        >
          <div class="flex-1 min-w-0">
            <div class="text-[13px] font-semibold text-[var(--text-primary)] truncate">{{ preset.name }}</div>
            <div class="text-[10.5px] text-[var(--text-tertiary)] tabular-nums">
              {{ tt('audioV26.autoEqBandCount', { count: preset.bands.length }) }} ·
              {{ preset.inputGainDb.toFixed(1) }} / {{ preset.outputGainDb.toFixed(1) }} dB
            </div>
          </div>
          <Icon
            v-if="draft.name === preset.name"
            :icon="iconCheck"
            class="w-4 h-4 am-accent-text shrink-0"
          />
          <button type="button" class="v26-btn shrink-0" @click="applyPreset(preset, preset.name)">
            {{ tt('audioV26.applyPreset') }}
          </button>
          <button
            type="button"
            class="w-8 h-8 rounded-full bg-transparent border-0 text-[var(--text-tertiary)] flex items-center justify-center am-tap shrink-0"
            :aria-label="tt('audioV26.deletePreset')"
            @click="deleteSavedPreset(preset)"
          >
            <Icon :icon="iconTrash" class="w-4 h-4" />
          </button>
        </div>
      </div>
    </div>

    <!-- AutoEQ -->
    <div class="rounded-[20px] bg-[var(--bg-card)] px-4 py-4 space-y-3 shadow-xs" data-v26-autoeq>
      <div>
        <div class="text-[15px] font-bold text-[var(--text-primary)]">{{ tt('audioV26.autoEqTitle') }}</div>
        <div class="text-[11px] text-[var(--text-secondary)] leading-relaxed mt-0.5">
          {{ tt('audioV26.autoEqSub') }}
        </div>
      </div>
      <div class="flex items-center gap-2 rounded-[12px] bg-[var(--bg-subtle)] px-3 h-10">
        <Icon :icon="iconSearch" class="w-4 h-4 text-[var(--text-tertiary)] shrink-0" />
        <input
          v-model="autoEqQuery"
          type="search"
          :placeholder="tt('audioV26.autoEqSearchPlaceholder')"
          class="flex-1 min-w-0 bg-transparent border-0 outline-none text-[13.5px] text-[var(--text-primary)]"
          data-v26-autoeq-query
          @focus="ensureAutoEqCatalog"
          @input="ensureAutoEqCatalog"
        />
      </div>
      <SegmentedControl
        v-model="autoEqType"
        :options="autoEqTypeOptions"
        @change="ensureAutoEqCatalog"
      />
      <p v-if="autoEqLoading" class="text-[12px] text-[var(--text-secondary)]">{{ tt('audioV26.autoEqSearching') }}</p>
      <div v-else-if="autoEqLoadFailed" class="flex items-center justify-between gap-2">
        <span class="text-[12px] text-red-500">{{ tt('audioV26.autoEqLoadFailed') }}</span>
        <button type="button" class="v26-btn" @click="ensureAutoEqCatalog">{{ tt('audioV26.autoEqRetry') }}</button>
      </div>
      <p
        v-else-if="autoEqCatalog && (autoEqQuery.trim() || autoEqType !== 'all') && !autoEqResults.length"
        class="text-[12px] text-[var(--text-tertiary)]"
      >
        {{ tt('audioV26.autoEqNoResults') }}
      </p>
      <div v-if="autoEqResults.length" class="space-y-1.5" data-v26-autoeq-results>
        <div
          v-for="entry in autoEqResults"
          :key="`${entry.brand}|${entry.model}|${entry.type}|${entry.source}`"
          class="flex items-center gap-2 rounded-[12px] bg-[var(--bg-subtle)]/70 px-3 py-2"
        >
          <div class="flex-1 min-w-0">
            <div class="text-[13px] font-semibold text-[var(--text-primary)] truncate">
              {{ entry.brand }} {{ entry.model }}
            </div>
            <div class="text-[10.5px] text-[var(--text-tertiary)] truncate">
              {{ autoEqTypeLabel(entry.type) }} · {{ entry.source }} ·
              {{ tt('audioV26.autoEqPreamp') }} {{ entry.preampDb.toFixed(1) }} dB ·
              {{ tt('audioV26.autoEqBandCount', { count: entry.bands.length }) }}
            </div>
          </div>
          <button type="button" class="v26-btn shrink-0" @click="applyAutoEq(entry)">
            {{ tt('audioV26.autoEqApply') }}
          </button>
        </div>
      </div>
      <p class="text-[10.5px] text-[var(--text-tertiary)] leading-relaxed">{{ tt('audioV26.autoEqLicense') }}</p>
    </div>
  </div>

  <!-- ================= ENGINE ================= -->
  <div v-else class="space-y-3" data-v26-engine-panel>
    <!-- signal path -->
    <div class="rounded-[20px] bg-[var(--bg-card)] px-4 py-4 space-y-2.5 shadow-xs" data-v26-signal-path>
      <div class="flex items-center justify-between gap-2">
        <div class="text-[15px] font-bold text-[var(--text-primary)]">{{ tt('audioV26.signalPathTitle') }}</div>
        <button
          type="button"
          class="v26-btn shrink-0"
          :disabled="signalLoading"
          data-v26-signal-refresh
          @click="refreshSignalPath"
        >
          <Icon :icon="iconRefresh" class="w-3.5 h-3.5" :class="signalLoading ? 'animate-spin' : ''" />
          {{ tt('audioV26.signalPathRefresh') }}
        </button>
      </div>
      <p v-if="!signalPath && !signalLoading" class="text-[11.5px] text-[var(--text-tertiary)] leading-relaxed">
        {{ tt('audioV26.signalPathEmpty') }}
      </p>
      <dl class="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1.5 text-[12px]">
        <dt class="text-[var(--text-secondary)]">{{ tt('audioV26.signalSource') }}</dt>
        <dd class="text-right font-semibold tabular-nums text-[var(--text-primary)] m-0">
          {{ dash(spStr('sourceCodec')) }}<template v-if="spNum('sourceBitrateKbps')"> · {{ spNum('sourceBitrateKbps') }} kbps</template>
        </dd>
        <dt class="text-[var(--text-secondary)]">{{ tt('audioV26.sampleRate') }}</dt>
        <dd class="text-right font-semibold tabular-nums text-[var(--text-primary)] m-0">
          {{ spNum('sourceSampleRate') ? `${spNum('sourceSampleRate')} Hz` : '—' }}
        </dd>
        <dt class="text-[var(--text-secondary)]">{{ tt('audioV26.bitDepth') }}</dt>
        <dd class="text-right font-semibold tabular-nums text-[var(--text-primary)] m-0">
          {{ spNum('sourceBitDepth') ? `${spNum('sourceBitDepth')}-bit` : '—' }}
        </dd>
        <dt class="text-[var(--text-secondary)]">{{ tt('audioV26.channels') }}</dt>
        <dd class="text-right font-semibold tabular-nums text-[var(--text-primary)] m-0">{{ dash(spNum('sourceChannels')) }}</dd>
        <dt class="text-[var(--text-secondary)]">{{ tt('audioV26.dspStatus') }}</dt>
        <dd class="text-right font-semibold text-[var(--text-primary)] m-0">{{ dspStatusText }}</dd>
        <dt class="text-[var(--text-secondary)]">{{ tt('audioV26.outputTitle') }}</dt>
        <dd class="text-right font-semibold text-[var(--text-primary)] m-0">{{ dash(spStr('outputMode') || outputModeModel) }}</dd>
        <dt class="text-[var(--text-secondary)]">{{ tt('audioV26.outputSampleRate') }}</dt>
        <dd class="text-right font-semibold tabular-nums text-[var(--text-primary)] m-0">
          {{ spNum('outputSampleRate') ? `${spNum('outputSampleRate')} Hz` : '—' }}
        </dd>
        <dt class="text-[var(--text-secondary)]">{{ tt('audioV26.outputEncoding') }}</dt>
        <dd class="text-right font-semibold text-[var(--text-primary)] m-0">{{ dash(spStr('outputEncoding')) }}</dd>
        <dt class="text-[var(--text-secondary)]">{{ tt('audioV26.signalOutput') }}</dt>
        <dd class="text-right font-semibold text-[var(--text-primary)] m-0 truncate">{{ dash(spStr('outputDeviceName')) }}</dd>
        <dt class="text-[var(--text-secondary)]">{{ tt('audioV26.signalUsbExclusive') }}</dt>
        <dd class="text-right font-semibold text-[var(--text-primary)] m-0">{{ usbStatusText }}</dd>
        <dt class="text-[var(--text-secondary)]">{{ tt('audioV26.motionCoverTitle') }}</dt>
        <dd class="text-right font-semibold text-[var(--text-primary)] m-0 break-all" data-v26-motion-cover-diag>{{ motionCoverText }}</dd>
        <dt class="text-[var(--text-secondary)]">{{ tt('v27.streamRate') }}</dt>
        <dd class="text-right font-semibold tabular-nums text-[var(--text-primary)] m-0">
          {{ spNum('downloadRateMbps') !== null ? `${spNum('downloadRateMbps')} Mbps` : '—' }}
          <template v-if="spNum('wifiLinkSpeedMbps')"> · Wi-Fi {{ spNum('wifiLinkSpeedMbps') }} Mbps</template>
        </dd>
        <dt v-if="spStr('icyTitle')" class="text-[var(--text-secondary)]">{{ tt('v27.radioNowPlaying') }}</dt>
        <dd v-if="spStr('icyTitle')" class="text-right font-semibold text-[var(--text-primary)] m-0 truncate">{{ spStr('icyTitle') }}</dd>
        <dt class="text-[var(--text-secondary)]">{{ tt('audioV26.processedFrames') }}</dt>
        <dd class="text-right font-semibold tabular-nums text-[var(--text-primary)] m-0">
          {{ spNum('processedFrames') !== null ? spNum('processedFrames')!.toLocaleString() : '—' }}
        </dd>
      </dl>
    </div>

    <!-- output mode + dither -->
    <div class="rounded-[20px] bg-[var(--bg-card)] px-4 py-4 space-y-3 shadow-xs" data-v26-output>
      <div>
        <div class="text-[15px] font-bold text-[var(--text-primary)]">{{ tt('audioV26.outputTitle') }}</div>
        <div class="text-[11px] text-[var(--text-secondary)] leading-relaxed mt-0.5">
          {{ tt('audioV26.outputHint') }}
        </div>
      </div>
      <SegmentedControl v-model="outputModeModel" :options="outputModeOptions" />
      <p class="text-[11px] text-[var(--text-tertiary)] leading-relaxed">{{ tt('audioV26.outputModeFloatNote') }}</p>
      <label class="flex items-center justify-between gap-3 cursor-pointer pt-1 border-t border-[var(--hairline)]">
        <span class="min-w-0">
          <span class="block text-[14px] font-medium text-[var(--text-primary)]">{{ tt('audioV26.ditherTitle') }}</span>
          <span class="block text-[11px] text-[var(--text-secondary)] leading-snug mt-0.5">{{ tt('audioV26.ditherHint') }}</span>
        </span>
        <input v-model="ditherModel" type="checkbox" class="ios-switch shrink-0" data-v26-dither />
      </label>
    </div>

    <!-- compressor -->
    <div class="rounded-[20px] bg-[var(--bg-card)] px-4 py-4 space-y-3 shadow-xs" data-v26-compressor>
      <label class="flex items-center justify-between gap-3 cursor-pointer">
        <span class="min-w-0">
          <span class="block text-[15px] font-bold text-[var(--text-primary)]">{{ tt('audioV26.compressorTitle') }}</span>
          <span class="block text-[11px] text-[var(--text-secondary)] leading-snug mt-0.5">{{ tt('audioV26.compressorSub') }}</span>
        </span>
        <input
          v-model="compressor.enabled"
          type="checkbox"
          class="ios-switch shrink-0"
          data-v26-compressor-enabled
          @change="pushCompressor(true)"
        />
      </label>
      <div class="grid grid-cols-4 gap-2">
        <button
          v-for="id in ['gentle', 'vocal', 'punch', 'night']"
          :key="id"
          type="button"
          class="h-9 rounded-[11px] bg-[var(--bg-subtle)] text-[12.5px] font-semibold text-[var(--text-secondary)] border-0 am-tap"
          :data-v26-compressor-preset="id"
          @click="applyCompressorPreset(id)"
        >
          {{ tt(`audioV26.compressorPreset.${id}`) }}
        </button>
      </div>
      <div class="space-y-2" :class="compressor.enabled ? '' : 'opacity-50'">
        <label class="v26-slider-row">
          <span>{{ tt('audioV26.threshold') }} · {{ compressor.thresholdDb.toFixed(1) }} dB</span>
          <input v-model.number="compressor.thresholdDb" type="range" min="-60" max="0" step="0.5" class="v26-range" :disabled="!compressor.enabled" @input="pushCompressor()" />
        </label>
        <label class="v26-slider-row">
          <span>{{ tt('audioV26.ratio') }} · {{ compressor.ratio.toFixed(1) }}:1</span>
          <input v-model.number="compressor.ratio" type="range" min="1" max="20" step="0.1" class="v26-range" :disabled="!compressor.enabled" @input="pushCompressor()" />
        </label>
        <label class="v26-slider-row">
          <span>{{ tt('audioV26.attack') }} · {{ compressor.attackMs.toFixed(compressor.attackMs < 10 ? 1 : 0) }} ms</span>
          <input
            type="range" min="0" max="1000" step="1" class="v26-range" :disabled="!compressor.enabled"
            :value="logSliderValue(compressor.attackMs, 0.1, 500)"
            @input="compressor.attackMs = Math.round(logSliderToValue(Number(($event.target as HTMLInputElement).value), 0.1, 500) * 10) / 10; pushCompressor()"
          />
        </label>
        <label class="v26-slider-row">
          <span>{{ tt('audioV26.release') }} · {{ Math.round(compressor.releaseMs) }} ms</span>
          <input
            type="range" min="0" max="1000" step="1" class="v26-range" :disabled="!compressor.enabled"
            :value="logSliderValue(compressor.releaseMs, 10, 2000)"
            @input="compressor.releaseMs = Math.round(logSliderToValue(Number(($event.target as HTMLInputElement).value), 10, 2000)); pushCompressor()"
          />
        </label>
        <label class="v26-slider-row">
          <span>{{ tt('audioV26.makeupGain') }} · {{ compressor.makeupDb.toFixed(1) }} dB</span>
          <input v-model.number="compressor.makeupDb" type="range" min="-12" max="24" step="0.5" class="v26-range" :disabled="!compressor.enabled" @input="pushCompressor()" />
        </label>
      </div>
    </div>

    <!-- reverb -->
    <div class="rounded-[20px] bg-[var(--bg-card)] px-4 py-4 space-y-3 shadow-xs" data-v26-reverb>
      <div>
        <div class="text-[15px] font-bold text-[var(--text-primary)]">{{ tt('audioV26.reverbTitle') }}</div>
        <div class="text-[11px] text-[var(--text-secondary)] leading-relaxed mt-0.5">{{ tt('audioV26.reverbHint') }}</div>
      </div>
      <div class="grid grid-cols-4 gap-2">
        <button
          v-for="id in REVERB_IDS"
          :key="id"
          type="button"
          class="h-9 rounded-[11px] text-[12.5px] font-semibold border-0 am-tap"
          :class="reverbId === id ? 'v26-chip-active' : 'bg-[var(--bg-subtle)] text-[var(--text-secondary)]'"
          :data-v26-reverb-preset="id"
          @click="selectReverb(id)"
        >
          {{ tt(`audioV26.reverb${id === 'off' ? 'Off' : id === 'ktv' ? 'Ktv' : id[0].toUpperCase() + id.slice(1)}`) }}
        </button>
      </div>
      <label class="v26-slider-row" :class="reverbId === 'off' ? 'opacity-50' : ''">
        <span>{{ tt('audioV26.reverbWetMix') }} · {{ Math.round(reverbWetLocal * 100) }}%</span>
        <input
          v-model.number="reverbWetLocal"
          type="range" min="0" max="1" step="0.01" class="v26-range"
          :disabled="reverbId === 'off'"
          data-v26-reverb-wet
          @change="commitReverbWet"
        />
      </label>
      <p v-if="spatialActive && reverbId !== 'off'" class="text-[11px] text-[var(--text-tertiary)] leading-relaxed">
        {{ tt('audioV26.reverbSpatialConflict') }}
      </p>
    </div>

    <!-- speed / pitch / reverse -->
    <div class="rounded-[20px] bg-[var(--bg-card)] px-4 py-4 space-y-3 shadow-xs" data-v26-speed-pitch>
      <div class="flex items-center justify-between gap-2">
        <div class="text-[15px] font-bold text-[var(--text-primary)]">{{ tt('audioV26.speedTitle') }}</div>
        <button type="button" class="v26-btn shrink-0" data-v26-reset-speed-pitch @click="resetSpeedPitch">
          {{ tt('audioV26.resetSpeedPitch') }}
        </button>
      </div>
      <label class="v26-slider-row" :class="usbExclusiveOn ? 'opacity-50' : ''">
        <span>{{ tt('audioV26.speedLabel') }} · {{ speedLocal.toFixed(2) }}x</span>
        <input
          v-model.number="speedLocal"
          type="range" min="0.5" max="2" step="0.01" class="v26-range"
          :disabled="usbExclusiveOn"
          data-v26-speed
          @change="commitSpeed"
        />
      </label>
      <p v-if="usbExclusiveOn" class="text-[11px] text-[var(--text-tertiary)] leading-relaxed">
        {{ tt('audioV26.speedLockedUsb') }}
      </p>
      <label class="v26-slider-row">
        <span>
          {{ tt('audioV26.pitchRatio') }} · {{ pitchLocal.toFixed(2) }}x
          ({{ tt('audioV26.semitones', { value: (12 * Math.log2(pitchLocal)).toFixed(1) }) }})
        </span>
        <input
          v-model.number="pitchLocal"
          type="range" min="0.5" max="2" step="0.01" class="v26-range"
          data-v26-pitch
          @change="commitPitch"
        />
      </label>
      <label class="flex items-center justify-between gap-3 cursor-pointer pt-1 border-t border-[var(--hairline)]">
        <span class="min-w-0">
          <span class="block text-[14px] font-medium text-[var(--text-primary)]">{{ tt('audioV26.reverseTitle') }}</span>
          <span class="block text-[11px] text-[var(--text-secondary)] leading-snug mt-0.5">{{ tt('audioV26.reverseHint') }}</span>
        </span>
        <input
          :checked="reverseUi"
          type="checkbox"
          class="ios-switch shrink-0"
          :disabled="reverseBusy"
          data-v26-reverse
          @change="onReverseToggle"
        />
      </label>
      <p v-if="reverseError" class="text-[11.5px] text-red-500 leading-snug" data-v26-reverse-error>{{ reverseError }}</p>
    </div>

    <!-- USB DAC -->
    <div class="rounded-[20px] bg-[var(--bg-card)] px-4 py-4 space-y-3 shadow-xs" data-v26-usb>
      <div class="flex items-center justify-between gap-2">
        <div class="min-w-0">
          <div class="text-[15px] font-bold text-[var(--text-primary)]">{{ tt('audioV26.usbTitle') }}</div>
          <div class="text-[11px] text-[var(--text-secondary)] leading-relaxed mt-0.5">{{ tt('audioV26.usbSub') }}</div>
        </div>
        <button type="button" class="v26-btn shrink-0" :disabled="usbLoading" data-v26-usb-refresh @click="refreshUsbState">
          <Icon :icon="iconRefresh" class="w-3.5 h-3.5" :class="usbLoading ? 'animate-spin' : ''" />
          {{ tt('audioV26.usbRefreshState') }}
        </button>
      </div>
      <dl class="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1.5 text-[12px]">
        <dt class="text-[var(--text-secondary)]">{{ tt('audioV26.usbDevice') }}</dt>
        <dd class="text-right font-semibold text-[var(--text-primary)] m-0 truncate">{{ usbDeviceLabel }}</dd>
        <dt class="text-[var(--text-secondary)]">{{ tt('audioV26.usbPermissionState') }}</dt>
        <dd class="text-right font-semibold text-[var(--text-primary)] m-0">
          {{ usbState ? (usbState.hasPermission ? tt('audioV26.usbPermissionGranted') : tt('audioV26.usbPermissionDenied')) : '—' }}
        </dd>
        <dt class="text-[var(--text-secondary)]">{{ tt('audioV26.usbStreamingState') }}</dt>
        <dd class="text-right font-semibold text-[var(--text-primary)] m-0">
          {{ usbState ? (usbState.streaming ? tt('audioV26.usbStreaming') : tt('audioV26.usbNotStreaming')) : '—' }}
        </dd>
      </dl>
      <button type="button" class="v26-btn" :disabled="usbLoading" data-v26-usb-permission @click="requestUsbPermission">
        {{ tt('audioV26.usbRequestPermission') }}
      </button>
      <p v-if="usbMessage" class="text-[11.5px] text-[var(--text-secondary)] leading-snug">{{ usbMessage }}</p>
      <label class="flex items-center justify-between gap-3 cursor-pointer pt-1 border-t border-[var(--hairline)]">
        <span class="text-[14px] font-medium text-[var(--text-primary)]">{{ tt('audioV26.usbExclusive') }}</span>
        <input v-model="usbExclusiveModel" type="checkbox" class="ios-switch shrink-0" data-v26-usb-exclusive />
      </label>
      <label class="flex items-center justify-between gap-3 cursor-pointer">
        <span class="text-[14px] font-medium text-[var(--text-primary)]">{{ tt('audioV26.usbPromptOnInsert') }}</span>
        <input v-model="usbPromptModel" type="checkbox" class="ios-switch shrink-0" data-v26-usb-prompt />
      </label>
      <div class="space-y-2">
        <div class="text-[12.5px] font-semibold text-[var(--text-secondary)]">{{ tt('audioV26.usbVolumeMode') }}</div>
        <SegmentedControl v-model="usbVolumeModeModel" :options="usbVolumeModeOptions" />
        <label class="v26-slider-row" :class="usbVolumeModeModel === 'digital' ? '' : 'opacity-50'">
          <span>{{ tt('audioV26.usbDigitalVolume') }} · {{ Math.round(usbDigitalVolume) }}%</span>
          <input
            v-model.number="usbDigitalVolume"
            type="range" min="0" max="100" step="1" class="v26-range"
            :disabled="usbVolumeModeModel !== 'digital'"
            data-v26-usb-digital-volume
            @change="pushUsbOptions"
          />
        </label>
        <label class="v26-slider-row" :class="usbVolumeModeModel === 'hardware' ? '' : 'opacity-50'">
          <span>{{ tt('audioV26.usbHardwareVolume') }} · {{ usbHardwareVolume.toFixed(1) }} dB</span>
          <input
            v-model.number="usbHardwareVolume"
            type="range" min="-60" max="0" step="0.5" class="v26-range"
            :disabled="usbVolumeModeModel !== 'hardware'"
            data-v26-usb-hardware-volume
            @change="pushUsbOptions"
          />
        </label>
      </div>
      <dl class="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1.5 text-[12px] pt-1 border-t border-[var(--hairline)]">
        <dt class="text-[var(--text-secondary)]">{{ tt('audioV26.usbDiagnostics') }}</dt>
        <dd class="text-right font-semibold tabular-nums text-[var(--text-primary)] m-0">
          {{ usbNum('sampleRate') ? `${usbNum('sampleRate')} Hz` : '—' }} ·
          {{ usbNum('channels') ? `${usbNum('channels')} ch` : '—' }} ·
          {{ usbNum('bitResolution') ? `${usbNum('bitResolution')}-bit` : '—' }}
        </dd>
        <dt class="text-[var(--text-secondary)]">{{ tt('audioV26.usbSubmittedFrames') }}</dt>
        <dd class="text-right font-semibold tabular-nums text-[var(--text-primary)] m-0">{{ dash(usbNum('submittedFrames')?.toLocaleString()) }}</dd>
        <dt class="text-[var(--text-secondary)]">{{ tt('audioV26.usbQueuedFrames') }}</dt>
        <dd class="text-right font-semibold tabular-nums text-[var(--text-primary)] m-0">{{ dash(usbNum('queuedFrames')?.toLocaleString()) }}</dd>
        <dt class="text-[var(--text-secondary)]">{{ tt('audioV26.usbUnderruns') }}</dt>
        <dd class="text-right font-semibold tabular-nums text-[var(--text-primary)] m-0">{{ dash(usbNum('underrunFrames')?.toLocaleString()) }}</dd>
        <dt class="text-[var(--text-secondary)]">{{ tt('audioV26.usbErrors') }}</dt>
        <dd class="text-right font-semibold tabular-nums text-[var(--text-primary)] m-0">{{ dash(usbNum('errorCount')) }}</dd>
        <dt class="text-[var(--text-secondary)]">{{ tt('audioV26.usbLastError') }}</dt>
        <dd class="text-right font-semibold text-[var(--text-primary)] m-0 truncate">
          {{ dash(typeof usbState?.lastError === 'string' ? usbState.lastError : '') }}
        </dd>
      </dl>
      <p class="text-[10.5px] text-[var(--text-tertiary)] leading-relaxed">{{ tt('audioV26.usbUnverified') }}</p>
    </div>

    <!-- DLNA -->
    <div class="rounded-[20px] bg-[var(--bg-card)] px-4 py-4 space-y-3 shadow-xs" data-v26-dlna>
      <div class="flex items-center justify-between gap-2">
        <div class="min-w-0">
          <div class="text-[15px] font-bold text-[var(--text-primary)]">{{ tt('audioV26.dlnaTitle') }}</div>
          <div class="text-[11px] text-[var(--text-secondary)] leading-relaxed mt-0.5">{{ tt('audioV26.dlnaSub') }}</div>
        </div>
        <button type="button" class="v26-btn shrink-0" :disabled="dlnaSearching" data-v26-dlna-search @click="searchDlna">
          <Icon :icon="iconSearch" class="w-3.5 h-3.5" :class="dlnaSearching ? 'animate-pulse' : ''" />
          {{ dlnaSearching ? tt('audioV26.dlnaSearching') : tt('audioV26.dlnaDiscover') }}
        </button>
      </div>
      <p v-if="dlnaIsCasting" class="text-[12px] font-semibold am-accent-text" data-v26-dlna-casting>
        {{ tt('audioV26.dlnaCasting', { name: dlnaCastingName }) }}
      </p>
      <div v-if="dlnaIsCasting" class="flex gap-2">
        <button type="button" class="v26-btn" data-v26-dlna-play @click="dlnaControl('play')">{{ tt('audioV26.dlnaPlay') }}</button>
        <button type="button" class="v26-btn" data-v26-dlna-pause @click="dlnaControl('pause')">{{ tt('audioV26.dlnaPause') }}</button>
        <button type="button" class="v26-btn" data-v26-dlna-stop @click="dlnaControl('stop')">{{ tt('audioV26.dlnaStopCast') }}</button>
      </div>
      <p v-if="!player.currentSong" class="text-[11.5px] text-[var(--text-tertiary)]">{{ tt('audioV26.dlnaNoSong') }}</p>
      <p v-else-if="!currentIsLocal" class="text-[11.5px] text-[var(--text-tertiary)] leading-relaxed">
        {{ tt('audioV26.dlnaRemoteOnly') }}
      </p>
      <p v-if="dlnaSearched && !dlnaSearching && !dlnaRenderers.length && !dlnaError" class="text-[12px] text-[var(--text-tertiary)]">
        {{ tt('audioV26.dlnaNoDevices') }}
      </p>
      <div v-if="dlnaRenderers.length" class="space-y-1.5" data-v26-dlna-renderers>
        <div
          v-for="renderer in dlnaRenderers"
          :key="renderer.id"
          class="flex items-center gap-2 rounded-[12px] bg-[var(--bg-subtle)]/70 px-3 py-2"
        >
          <div class="flex-1 min-w-0">
            <div class="text-[13px] font-semibold text-[var(--text-primary)] truncate">{{ renderer.name || renderer.id }}</div>
            <div class="text-[10.5px] text-[var(--text-tertiary)] truncate">
              {{ [renderer.manufacturer, renderer.modelName].filter(Boolean).join(' · ') || '—' }}
            </div>
          </div>
          <button
            type="button"
            class="v26-btn shrink-0"
            :disabled="!currentIsLocal || dlnaBusyId === renderer.id"
            @click="castTo(renderer)"
          >
            {{ tt('audioV26.dlnaCast') }}
          </button>
        </div>
      </div>
      <p v-if="dlnaError" class="text-[11.5px] text-red-500 leading-snug" data-v26-dlna-error>{{ dlnaError }}</p>
      <p class="text-[10.5px] text-[var(--text-tertiary)] leading-relaxed">{{ tt('audioV26.dlnaUnverified') }}</p>
    </div>

    <!-- lyric display modes -->
    <div class="rounded-[20px] bg-[var(--bg-card)] px-4 py-4 space-y-3 shadow-xs" data-v26-lyrics>
      <div>
        <div class="text-[15px] font-bold text-[var(--text-primary)]">{{ tt('audioV26.lyricModesTitle') }}</div>
        <div class="text-[11px] text-[var(--text-secondary)] leading-relaxed mt-0.5">{{ tt('audioV26.lyricModesHint') }}</div>
      </div>
      <label class="flex items-center justify-between gap-3 cursor-pointer">
        <span class="min-w-0">
          <span class="block text-[14px] font-medium text-[var(--text-primary)]">{{ tt('audioV26.lyricCarBluetooth') }}</span>
          <span class="block text-[11px] text-[var(--text-secondary)] leading-snug mt-0.5">{{ tt('audioV26.lyricCarBluetoothHint') }}</span>
        </span>
        <input v-model="lyricCarModel" type="checkbox" class="ios-switch shrink-0" data-v26-lyric-car />
      </label>
      <label class="flex items-center justify-between gap-3 cursor-pointer">
        <span class="min-w-0">
          <span class="block text-[14px] font-medium text-[var(--text-primary)]">{{ tt('audioV26.lyricNotification') }}</span>
          <span class="block text-[11px] text-[var(--text-secondary)] leading-snug mt-0.5">{{ tt('audioV26.lyricNotificationHint') }}</span>
        </span>
        <input v-model="lyricNotificationModel" type="checkbox" class="ios-switch shrink-0" data-v26-lyric-notification />
      </label>
      <div class="space-y-2">
        <div class="text-[12.5px] font-semibold text-[var(--text-secondary)]">{{ tt('audioV26.lyricStatusBar') }}</div>
        <SegmentedControl v-model="lyricStatusModel" :options="lyricStatusOptions" />
      </div>
    </div>
  </div>
</template>

<style scoped>
.v26-range {
  accent-color: var(--accent);
  height: 24px;
  cursor: pointer;
}
.v26-range:disabled {
  cursor: not-allowed;
}
.v26-num {
  height: 30px;
  width: 100%;
  border: 0;
  border-radius: 8px;
  padding: 0 6px;
  background: var(--bg-card);
  color: var(--text-primary);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
  text-align: right;
  outline: none;
}
.v26-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 32px;
  padding: 0 12px;
  border: 0;
  border-radius: 10px;
  background: var(--bg-subtle);
  color: var(--text-primary);
  font-size: 12.5px;
  font-weight: 600;
  white-space: nowrap;
}
.v26-btn:disabled {
  opacity: 0.4;
}
.v26-slider-row {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 2px;
  font-size: 11.5px;
  font-weight: 600;
  color: var(--text-secondary);
}
.v26-slider-row .v26-range {
  width: 100%;
}
.v26-chip-active {
  background: rgba(52, 86, 190, 0.14);
  color: var(--accent);
}
.dark .v26-chip-active {
  background: rgba(107, 150, 255, 0.18);
}
</style>
