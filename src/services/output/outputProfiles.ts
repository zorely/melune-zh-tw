/**
 * Per-output 設定檔純邏輯（v1.0.1）。
 *
 * 每個輸出裝置（喇叭／有線耳機／藍牙／USB DAC／HDMI／未知）各自保存一份
 * 音效設定，切換裝置時自動套用。功能結構參考公開播放器的 per-output
 * 概念獨立實作，不複製任何第三方程式碼、素材或文案。
 *
 * 本模組只做裝置識別、清洗與設定檔的增刪查改，不碰原生橋接與持久化；
 * 套用與推送由 settings store 負責。未知裝置一律退回預設檔，永不拋錯。
 */
import { EQ_BAND_FREQUENCIES, EQ_PRESET_BANDS, type EqPresetId } from '@/constants/audioEq';

export type OutputDeviceKind =
  | 'speaker'
  | 'wired'
  | 'bluetooth'
  | 'usb'
  | 'hdmi'
  | 'unknown';

export interface OutputDeviceIdentity {
  /** 穩定鍵：類型 + 正規化名稱（USB 另含 VID:PID）。 */
  key: string;
  kind: OutputDeviceKind;
  /** 裝置顯示名稱（原生回報的 productName，可能為空字串）。 */
  name: string;
  /** Android AudioDeviceInfo.type；非 Android 或未知時為 -1。 */
  nativeType: number;
}

export type OutputEqMode = 'graphic' | 'parametric';
export type OutputModeId = 'auto' | 'float' | 'int16' | 'lowLatency';
export type UsbVolumeModeId = 'hardware' | 'digital' | 'fixed_0db';

export interface OutputParametricBand {
  type: 'peaking' | 'low-shelf' | 'high-shelf' | 'low-pass' | 'high-pass';
  frequencyHz: number;
  gainDb: number;
  q: number;
  enabled: boolean;
}

export interface OutputParametricPreset {
  name: string;
  inputGainDb: number;
  outputGainDb: number;
  bands: OutputParametricBand[];
}

export interface OutputCompressorConfig {
  enabled: boolean;
  thresholdDb: number;
  ratio: number;
  attackMs: number;
  releaseMs: number;
  makeupDb: number;
}

/** 一份設定檔保存的音效欄位（皆為既有可保存設定，不新增音量滑桿）。 */
export interface OutputProfileSettings {
  eqMode: OutputEqMode;
  eqPreset: EqPresetId;
  eqBands: number[];
  parametricEqPreset: OutputParametricPreset | null;
  /** 輸出增益（dB），即此裝置的音量補償。 */
  outputGainDb: number;
  volumeLeveling: boolean;
  volumeTargetLufs: number;
  outputMode: OutputModeId;
  ditherEnabled: boolean;
  compressorConfig: OutputCompressorConfig;
  reverbPresetId: string;
  reverbWetMix: number;
  /** v2.7 DSP：交叉饋入／左右平衡／單聲道（耳機與喇叭需求不同）。 */
  crossfeedEnabled: boolean;
  crossfeedStrengthDb: number;
  crossfeedCutoffHz: number;
  balance: number;
  monoEnabled: boolean;
  /** USB DAC 音量（僅 USB 裝置套用時生效，其餘裝置只保存不套用）。 */
  usbVolumeMode: UsbVolumeModeId;
  usbDigitalVolumePercent: number;
  usbHardwareVolumeDb: number;
}

export interface OutputProfile {
  key: string;
  kind: OutputDeviceKind;
  /** 裝置名稱快照（顯示用）。 */
  deviceName: string;
  /** 使用者自訂顯示名；空字串表示用裝置名稱／類型名稱。 */
  displayName: string;
  settings: OutputProfileSettings;
  updatedAt: number;
}

export const MAX_OUTPUT_PROFILES = 32;
export const UNKNOWN_OUTPUT_KEY = 'unknown:default';

export const DEFAULT_OUTPUT_PROFILE_SETTINGS: OutputProfileSettings = {
  eqMode: 'graphic',
  eqPreset: 'flat',
  eqBands: Array.from({ length: EQ_BAND_FREQUENCIES.length }, () => 0),
  parametricEqPreset: null,
  outputGainDb: 2.5,
  volumeLeveling: false,
  volumeTargetLufs: -11,
  outputMode: 'auto',
  ditherEnabled: false,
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
  crossfeedEnabled: false,
  crossfeedStrengthDb: 4.5,
  crossfeedCutoffHz: 700,
  balance: 0,
  monoEnabled: false,
  usbVolumeMode: 'digital',
  usbDigitalVolumePercent: 70,
  usbHardwareVolumeDb: -20,
};

function clampFinite(raw: unknown, min: number, max: number, fallback: number): number {
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

/** Android AudioDeviceInfo.type -> 裝置類型（數值為 Android 公開常數）。 */
export function classifyAndroidOutputType(nativeType: number): OutputDeviceKind {
  switch (nativeType) {
    case 1: // TYPE_BUILTIN_EARPIECE
    case 2: // TYPE_BUILTIN_SPEAKER
      return 'speaker';
    case 3: // TYPE_WIRED_HEADSET
    case 4: // TYPE_WIRED_HEADPHONES
    case 5: // TYPE_LINE_ANALOG
    case 6: // TYPE_LINE_DIGITAL
      return 'wired';
    case 7: // TYPE_BLUETOOTH_SCO
    case 8: // TYPE_BLUETOOTH_A2DP
    case 23: // TYPE_HEARING_AID
    case 26: // TYPE_BLE_HEADSET
    case 27: // TYPE_BLE_SPEAKER
    case 30: // TYPE_BLE_BROADCAST
      return 'bluetooth';
    case 9: // TYPE_HDMI
    case 29: // TYPE_HDMI_ARC
    case 31: // TYPE_HDMI_EARC
      return 'hdmi';
    case 11: // TYPE_USB_DEVICE
    case 12: // TYPE_USB_ACCESSORY
    case 22: // TYPE_USB_HEADSET
      return 'usb';
    default:
      return 'unknown';
  }
}

const KIND_VALUES: ReadonlySet<string> = new Set([
  'speaker',
  'wired',
  'bluetooth',
  'usb',
  'hdmi',
  'unknown',
]);

export function sanitizeOutputDeviceKind(raw: unknown): OutputDeviceKind {
  return typeof raw === 'string' && KIND_VALUES.has(raw)
    ? (raw as OutputDeviceKind)
    : 'unknown';
}

/** 名稱正規化：NFKC、去頭尾空白、壓縮連續空白、轉小寫，讓同一裝置鍵穩定。 */
export function normalizeOutputDeviceName(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return raw.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase().slice(0, 120);
}

export interface OutputDeviceIdentityInput {
  kind?: unknown;
  name?: unknown;
  nativeType?: unknown;
  vendorId?: unknown;
  productId?: unknown;
}

/**
 * 建立穩定裝置識別。優先序：明確 kind > Android type 分類 > unknown。
 * USB 裝置有 VID/PID 時併入鍵，避免同名不同 DAC 共用設定檔；
 * 名稱為空時以類型為鍵（喇叭固定 builtin、未知固定 default）。
 */
export function buildOutputDeviceIdentity(
  input: OutputDeviceIdentityInput | null | undefined,
): OutputDeviceIdentity {
  const raw = input && typeof input === 'object' ? input : {};
  const nativeType = Number.isFinite(Number(raw.nativeType)) ? Math.round(Number(raw.nativeType)) : -1;
  let kind = sanitizeOutputDeviceKind(raw.kind);
  if (kind === 'unknown' && nativeType >= 0) {
    kind = classifyAndroidOutputType(nativeType);
  }
  const name = typeof raw.name === 'string' ? raw.name.trim().slice(0, 120) : '';
  const normalized = normalizeOutputDeviceName(name);
  const vendorId = Math.round(Number(raw.vendorId));
  const productId = Math.round(Number(raw.productId));
  let key: string;
  if (kind === 'unknown' && !normalized) {
    key = UNKNOWN_OUTPUT_KEY;
  } else if (kind === 'speaker' && !normalized) {
    key = 'speaker:builtin';
  } else if (kind === 'usb' && vendorId > 0 && productId > 0) {
    key = `usb:${vendorId.toString(16)}:${productId.toString(16)}:${normalized || 'unnamed'}`;
  } else if (normalized) {
    key = `${kind}:${normalized}`;
  } else {
    key = `${kind}:unnamed-${nativeType >= 0 ? nativeType : 'x'}`;
  }
  return { key, kind, name, nativeType };
}

export function sanitizeOutputDeviceIdentity(raw: unknown): OutputDeviceIdentity {
  if (!raw || typeof raw !== 'object') return buildOutputDeviceIdentity(null);
  const r = raw as Record<string, unknown>;
  const built = buildOutputDeviceIdentity(r);
  // 已保存的 key 若與重建結果不同（例如舊版格式），保留保存值避免設定檔失聯；
  // 但 key 必須是合理字串，否則用重建值。
  const savedKey = typeof r.key === 'string' ? r.key.trim().slice(0, 200) : '';
  return savedKey ? { ...built, key: savedKey } : built;
}

const VALID_EQ_PRESETS: ReadonlySet<string> = new Set([
  'flat', 'pop', 'rock', 'classical', 'jazz', 'electronic', 'metal',
  'folk', 'vocal', 'bass', 'night', 'live', 'custom',
]);

const PARAMETRIC_BAND_TYPES: ReadonlySet<string> = new Set([
  'peaking', 'low-shelf', 'high-shelf', 'low-pass', 'high-pass',
]);

function sanitizeParametricPreset(raw: unknown): OutputParametricPreset | null {
  if (!raw || typeof raw !== 'object') return null;
  const p = raw as Record<string, unknown>;
  const bands = (Array.isArray(p.bands) ? p.bands : [])
    .filter((b): b is Record<string, unknown> => Boolean(b) && typeof b === 'object')
    .slice(0, 32)
    .map((b) => ({
      type: (PARAMETRIC_BAND_TYPES.has(String(b.type))
        ? String(b.type)
        : 'peaking') as OutputParametricBand['type'],
      frequencyHz: clampFinite(b.frequencyHz, 10, 24000, 1000),
      gainDb: clampFinite(b.gainDb, -24, 24, 0),
      q: clampFinite(b.q, 0.1, 20, 1.414),
      enabled: b.enabled !== false,
    }));
  return {
    name: typeof p.name === 'string' ? p.name.trim().slice(0, 80) : '',
    inputGainDb: clampFinite(p.inputGainDb, -24, 24, 0),
    outputGainDb: clampFinite(p.outputGainDb, -24, 24, 0),
    bands,
  };
}

export function sanitizeOutputProfileSettings(raw: unknown): OutputProfileSettings {
  const d = DEFAULT_OUTPUT_PROFILE_SETTINGS;
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const eqPreset = (
    typeof r.eqPreset === 'string' && VALID_EQ_PRESETS.has(r.eqPreset)
      ? r.eqPreset
      : d.eqPreset
  ) as EqPresetId;
  let eqBands: number[];
  if (Array.isArray(r.eqBands) && r.eqBands.length === EQ_BAND_FREQUENCIES.length) {
    eqBands = r.eqBands.map((v) => {
      const n = Number(v);
      return Number.isFinite(n) ? Math.max(-12, Math.min(12, Math.round(n * 10) / 10)) : 0;
    });
  } else {
    const base = eqPreset === 'custom' ? EQ_PRESET_BANDS.flat : EQ_PRESET_BANDS[eqPreset];
    eqBands = [...base];
  }
  const comp = (r.compressorConfig && typeof r.compressorConfig === 'object'
    ? r.compressorConfig
    : {}) as Record<string, unknown>;
  const outputGainRaw = Number(r.outputGainDb);
  return {
    eqMode: r.eqMode === 'parametric' ? 'parametric' : 'graphic',
    eqPreset,
    eqBands,
    parametricEqPreset: sanitizeParametricPreset(r.parametricEqPreset),
    outputGainDb:
      outputGainRaw === 0 || outputGainRaw === 2.5 || outputGainRaw === 4.5 || outputGainRaw === 6
        ? outputGainRaw
        : d.outputGainDb,
    volumeLeveling: r.volumeLeveling === true,
    volumeTargetLufs: Math.round(clampFinite(r.volumeTargetLufs, -24, -8, d.volumeTargetLufs)),
    outputMode:
      r.outputMode === 'float' || r.outputMode === 'int16' || r.outputMode === 'lowLatency'
        ? r.outputMode
        : 'auto',
    ditherEnabled: r.ditherEnabled === true,
    compressorConfig: {
      enabled: comp.enabled === true,
      thresholdDb: clampFinite(comp.thresholdDb, -60, 0, d.compressorConfig.thresholdDb),
      ratio: clampFinite(comp.ratio, 1, 20, d.compressorConfig.ratio),
      attackMs: clampFinite(comp.attackMs, 0.1, 500, d.compressorConfig.attackMs),
      releaseMs: clampFinite(comp.releaseMs, 10, 2000, d.compressorConfig.releaseMs),
      makeupDb: clampFinite(comp.makeupDb, -12, 24, d.compressorConfig.makeupDb),
    },
    reverbPresetId: typeof r.reverbPresetId === 'string' ? r.reverbPresetId.trim().slice(0, 40) : '',
    reverbWetMix: Math.round(clampFinite(r.reverbWetMix, 0, 1, d.reverbWetMix) * 100) / 100,
    crossfeedEnabled: r.crossfeedEnabled === true,
    crossfeedStrengthDb:
      Math.round(clampFinite(r.crossfeedStrengthDb, 1, 15, d.crossfeedStrengthDb) * 10) / 10,
    crossfeedCutoffHz: Math.round(clampFinite(r.crossfeedCutoffHz, 300, 2000, d.crossfeedCutoffHz)),
    balance: Math.round(clampFinite(r.balance, -1, 1, 0) * 100) / 100,
    monoEnabled: r.monoEnabled === true,
    usbVolumeMode:
      r.usbVolumeMode === 'hardware' || r.usbVolumeMode === 'fixed_0db'
        ? r.usbVolumeMode
        : 'digital',
    usbDigitalVolumePercent: Math.round(
      clampFinite(r.usbDigitalVolumePercent, 0, 100, d.usbDigitalVolumePercent),
    ),
    usbHardwareVolumeDb: clampFinite(r.usbHardwareVolumeDb, -60, 0, d.usbHardwareVolumeDb),
  };
}

export function cloneOutputProfileSettings(
  settings: OutputProfileSettings,
): OutputProfileSettings {
  return sanitizeOutputProfileSettings(
    JSON.parse(JSON.stringify(settings ?? DEFAULT_OUTPUT_PROFILE_SETTINGS)) as unknown,
  );
}

export function sanitizeOutputProfile(raw: unknown): OutputProfile | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const key = typeof r.key === 'string' ? r.key.trim().slice(0, 200) : '';
  if (!key) return null;
  return {
    key,
    kind: sanitizeOutputDeviceKind(r.kind),
    deviceName: typeof r.deviceName === 'string' ? r.deviceName.trim().slice(0, 120) : '',
    displayName: typeof r.displayName === 'string' ? r.displayName.trim().slice(0, 60) : '',
    settings: sanitizeOutputProfileSettings(r.settings),
    updatedAt: Number.isFinite(Number(r.updatedAt)) ? Math.max(0, Math.round(Number(r.updatedAt))) : 0,
  };
}

export function sanitizeOutputProfiles(raw: unknown): OutputProfile[] {
  if (!Array.isArray(raw)) return [];
  const out: OutputProfile[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    const profile = sanitizeOutputProfile(item);
    if (!profile || seen.has(profile.key)) continue;
    seen.add(profile.key);
    out.push(profile);
    if (out.length >= MAX_OUTPUT_PROFILES) break;
  }
  return out;
}

export function findOutputProfile(
  profiles: readonly OutputProfile[],
  key: string,
): OutputProfile | null {
  return profiles.find((p) => p.key === key) ?? null;
}

/**
 * 新增或更新一份設定檔（不修改輸入陣列）。
 * 超過上限時淘汰最久未更新者，但永遠保留本次寫入的設定檔。
 */
export function upsertOutputProfile(
  profiles: readonly OutputProfile[],
  identity: OutputDeviceIdentity,
  settings: OutputProfileSettings,
  nowMs: number,
): OutputProfile[] {
  const existing = findOutputProfile(profiles, identity.key);
  const next: OutputProfile = {
    key: identity.key,
    kind: identity.kind,
    deviceName: identity.name || existing?.deviceName || '',
    displayName: existing?.displayName ?? '',
    settings: cloneOutputProfileSettings(settings),
    updatedAt: Math.max(0, Math.round(nowMs) || 0),
  };
  const rest = profiles.filter((p) => p.key !== identity.key);
  const merged = [next, ...rest];
  if (merged.length <= MAX_OUTPUT_PROFILES) return merged;
  const sortedRest = [...rest].sort((a, b) => b.updatedAt - a.updatedAt);
  return [next, ...sortedRest.slice(0, MAX_OUTPUT_PROFILES - 1)];
}

export function removeOutputProfile(
  profiles: readonly OutputProfile[],
  key: string,
): OutputProfile[] {
  return profiles.filter((p) => p.key !== key);
}

export function renameOutputProfile(
  profiles: readonly OutputProfile[],
  key: string,
  displayName: string,
): OutputProfile[] {
  const clean = typeof displayName === 'string' ? displayName.trim().slice(0, 60) : '';
  return profiles.map((p) => (p.key === key ? { ...p, displayName: clean } : p));
}

export interface OutputDeviceSwitchResult {
  /** 切換後應套用的設定；null 表示沿用目前設定（新裝置首次出現）。 */
  applySettings: OutputProfileSettings | null;
  /** 切換後的設定檔清單（新裝置會以目前設定建立一份）。 */
  profiles: OutputProfile[];
  /** 是否命中既有設定檔。 */
  matched: boolean;
}

/**
 * 裝置切換決策：命中既有設定檔就回傳其設定供套用；
 * 新裝置（包含未知裝置）以目前設定建立設定檔、不改變聲音，避免切換瞬間跳變。
 */
export function resolveOutputDeviceSwitch(
  profiles: readonly OutputProfile[],
  identity: OutputDeviceIdentity,
  currentSettings: OutputProfileSettings,
  nowMs: number,
): OutputDeviceSwitchResult {
  const existing = findOutputProfile(profiles, identity.key);
  if (existing) {
    // 更新名稱快照與時間，但不覆寫已存設定。
    const touched = profiles.map((p) =>
      p.key === identity.key
        ? {
            ...p,
            kind: identity.kind,
            deviceName: identity.name || p.deviceName,
            updatedAt: Math.max(p.updatedAt, Math.round(nowMs) || 0),
          }
        : p,
    );
    return {
      applySettings: cloneOutputProfileSettings(existing.settings),
      profiles: touched,
      matched: true,
    };
  }
  return {
    applySettings: null,
    profiles: upsertOutputProfile(profiles, identity, currentSettings, nowMs),
    matched: false,
  };
}
