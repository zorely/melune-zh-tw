/**
 * Crossfade 細則純邏輯（v1.0.1）。
 *
 * 自動切歌（曲尾重疊淡入淡出）與手動切歌（短淡入）分開設定、分開開關；
 * 無縫銜接（gapless）與自動 crossfade 互斥：gapless 開啟時自動切歌走
 * 無縫，手動切歌短淡入不受影響。USB 獨佔為單 deck，crossfade 一律禁用。
 * 功能結構參考公開播放器的 crossfade 設定概念獨立實作。
 *
 * 本模組只做參數清洗、舊設定遷移與決策；實際雙 deck 轉場由原生層執行。
 */

export interface CrossfadeSettings {
  /** 自動切歌 crossfade 開關（與 gapless 互斥）。 */
  autoEnabled: boolean;
  /** 自動切歌淡入淡出時長（毫秒）。 */
  autoDurationMs: number;
  /** 手動切歌短淡入開關。 */
  manualEnabled: boolean;
  /** 手動切歌淡入時長（毫秒）。 */
  manualDurationMs: number;
  /** 無縫銜接開關（開啟時自動 crossfade 不生效，UI 必須明示）。 */
  gaplessEnabled: boolean;
}

export const AUTO_CROSSFADE_MIN_MS = 500;
export const AUTO_CROSSFADE_MAX_MS = 10000;
export const MANUAL_CROSSFADE_MIN_MS = 200;
export const MANUAL_CROSSFADE_MAX_MS = 4000;

export const DEFAULT_CROSSFADE_SETTINGS: CrossfadeSettings = {
  autoEnabled: true,
  autoDurationMs: 4500,
  manualEnabled: true,
  manualDurationMs: 1700,
  gaplessEnabled: false,
};

function clampStep(raw: unknown, min: number, max: number, fallback: number): number {
  const n = Math.round(Number(raw) / 100) * 100;
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

export function sanitizeAutoCrossfadeMs(raw: unknown): number {
  return clampStep(raw, AUTO_CROSSFADE_MIN_MS, AUTO_CROSSFADE_MAX_MS, DEFAULT_CROSSFADE_SETTINGS.autoDurationMs);
}

export function sanitizeManualCrossfadeMs(raw: unknown): number {
  return clampStep(raw, MANUAL_CROSSFADE_MIN_MS, MANUAL_CROSSFADE_MAX_MS, DEFAULT_CROSSFADE_SETTINGS.manualDurationMs);
}

export function sanitizeCrossfadeSettings(raw: unknown): CrossfadeSettings {
  const d = DEFAULT_CROSSFADE_SETTINGS;
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const gaplessEnabled = r.gaplessEnabled === true;
  return {
    // 互斥在清洗層就定版：gapless 開啟時 auto 視為關閉，避免兩邊同時為真。
    autoEnabled: gaplessEnabled ? false : r.autoEnabled !== false,
    autoDurationMs: sanitizeAutoCrossfadeMs(r.autoDurationMs ?? d.autoDurationMs),
    manualEnabled: r.manualEnabled !== false,
    manualDurationMs: sanitizeManualCrossfadeMs(r.manualDurationMs ?? d.manualDurationMs),
    gaplessEnabled,
  };
}

/**
 * 舊版 transitionMode 遷移：保留既有聽感。
 * - gapless：無縫開、自動 crossfade 關、手動短淡入 300ms（舊行為 260ms 近似）
 * - fade：自動 3000ms（或既有 duration）、手動 1300ms（舊原生預設）
 * - rhythm / natural：自動既有 duration、手動 1700ms（舊原生預設）
 * - off：自動與手動皆關（舊行為），之後可在細則裡分別開啟
 */
export function crossfadeSettingsFromLegacyTransition(
  mode: unknown,
  durationMs: unknown,
): CrossfadeSettings {
  const duration = Number(durationMs);
  const autoDurationMs = sanitizeAutoCrossfadeMs(
    Number.isFinite(duration) && duration > 0 ? duration : DEFAULT_CROSSFADE_SETTINGS.autoDurationMs,
  );
  switch (mode) {
    case 'gapless':
      return {
        autoEnabled: false,
        autoDurationMs,
        manualEnabled: true,
        manualDurationMs: 300,
        gaplessEnabled: true,
      };
    case 'fade':
      return {
        autoEnabled: true,
        autoDurationMs,
        manualEnabled: true,
        manualDurationMs: 1300,
        gaplessEnabled: false,
      };
    case 'off':
      return {
        autoEnabled: false,
        autoDurationMs,
        manualEnabled: false,
        manualDurationMs: DEFAULT_CROSSFADE_SETTINGS.manualDurationMs,
        gaplessEnabled: false,
      };
    case 'rhythm':
    case 'natural':
    default:
      return {
        autoEnabled: true,
        autoDurationMs,
        manualEnabled: true,
        manualDurationMs: 1700,
        gaplessEnabled: false,
      };
  }
}

export type CrossfadeTrigger = 'auto' | 'manual';
export type CrossfadeAction = 'crossfade' | 'gapless' | 'cut';
export type CrossfadeReason =
  | 'auto-crossfade'
  | 'manual-crossfade'
  | 'gapless'
  | 'auto-disabled'
  | 'manual-disabled'
  | 'usb-exclusive';

export interface CrossfadeDecision {
  action: CrossfadeAction;
  /** action 為 crossfade 時的淡入淡出時長，其餘為 0。 */
  durationMs: number;
  reason: CrossfadeReason;
}

/**
 * 切歌轉場決策（JS 與原生共用同一套規則，原生層另有鏡像實作）。
 * USB 獨佔優先級最高：一律直切（單 deck 才能獨佔 DAC）。
 */
export function resolveCrossfadeDecision(input: {
  settings: CrossfadeSettings;
  trigger: CrossfadeTrigger;
  usbExclusiveEnabled: boolean;
}): CrossfadeDecision {
  const settings = sanitizeCrossfadeSettings(input?.settings);
  if (input?.usbExclusiveEnabled) {
    return { action: 'cut', durationMs: 0, reason: 'usb-exclusive' };
  }
  if (input?.trigger === 'manual') {
    if (!settings.manualEnabled) {
      return { action: 'cut', durationMs: 0, reason: 'manual-disabled' };
    }
    return {
      action: 'crossfade',
      durationMs: settings.manualDurationMs,
      reason: 'manual-crossfade',
    };
  }
  if (settings.gaplessEnabled) {
    return { action: 'gapless', durationMs: 0, reason: 'gapless' };
  }
  if (!settings.autoEnabled) {
    return { action: 'cut', durationMs: 0, reason: 'auto-disabled' };
  }
  return {
    action: 'crossfade',
    durationMs: settings.autoDurationMs,
    reason: 'auto-crossfade',
  };
}
