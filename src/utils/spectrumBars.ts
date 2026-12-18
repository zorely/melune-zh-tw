import type { CoverPalette } from '@/types/music';
import { hexToRgb, hslToHex, rgbToHsl } from '@/services/playback/coverPalette';

/**
 * 頻譜 bars 視覺化層的純邏輯（v1.0.1）。
 *
 * 資料來源是真實音訊：Android 由 DSP 處理器 tap PCM 做 FFT 後送 32 段
 * 對數頻帶，桌面由 Rust 引擎送 16 段。這裡只做頻帶→bars 的映射、
 * 平滑與顏色推導，不產生任何假動畫；沒有資料時 bars 停在地板高度。
 */

export type SpectrumBarsDensity = 'compact' | 'standard' | 'dense';
export type SpectrumBarsHeight = 'compact' | 'standard' | 'tall';

export const SPECTRUM_BARS_DENSITY_COUNTS: Record<SpectrumBarsDensity, number> = {
  compact: 16,
  standard: 24,
  dense: 32,
};

export const SPECTRUM_BARS_HEIGHT_PX: Record<SpectrumBarsHeight, number> = {
  compact: 28,
  standard: 40,
  tall: 56,
};

/** bars 的地板高度（比例）：靜止時留一條細線，不完全消失。 */
export const SPECTRUM_BAR_FLOOR = 0.06;

/** rAF 節流上限：頻譜不需要跟螢幕更新率跑滿。 */
export const SPECTRUM_MAX_FPS = 30;

export function sanitizeSpectrumBarsDensity(value: unknown): SpectrumBarsDensity {
  return value === 'compact' || value === 'dense' ? value : 'standard';
}

export function sanitizeSpectrumBarsHeight(value: unknown): SpectrumBarsHeight {
  return value === 'compact' || value === 'tall' ? value : 'standard';
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(1, value));
}

/**
 * 把原生頻帶（任意段數、0..1）映射成指定根數的 bars。
 * - 來源段數 >= bars 數：每根取涵蓋範圍內的峰值（不漏掉瞬態）。
 * - 來源段數 < bars 數：線性插值補齊（桌面 16 段 → 24/32 根）。
 * - mirror：左右鏡像（低頻在中央往兩側遞減），純顯示排列。
 * 回傳值已含地板高度，範圍 [SPECTRUM_BAR_FLOOR, 1]。
 */
export function mapSpectrumBandsToBars(
  bands: readonly number[] | null | undefined,
  barCount: number,
  mirror = false,
): number[] {
  const count = Math.max(1, Math.floor(barCount) || 1);
  const src = Array.isArray(bands) ? bands.map(clamp01) : [];
  const half = mirror ? Math.ceil(count / 2) : count;
  const mapped: number[] = [];
  for (let i = 0; i < half; i += 1) {
    let level = 0;
    if (src.length > 0) {
      if (src.length >= half) {
        const start = Math.floor((i * src.length) / half);
        const end = Math.max(start + 1, Math.floor(((i + 1) * src.length) / half));
        for (let j = start; j < end && j < src.length; j += 1) {
          if (src[j] > level) level = src[j];
        }
      } else if (half === 1) {
        level = src[0];
      } else {
        const pos = (i * (src.length - 1)) / (half - 1);
        const lo = Math.floor(pos);
        const hi = Math.min(src.length - 1, lo + 1);
        level = src[lo] + (src[hi] - src[lo]) * (pos - lo);
      }
    }
    mapped.push(SPECTRUM_BAR_FLOOR + (1 - SPECTRUM_BAR_FLOOR) * clamp01(level));
  }
  if (!mirror) return mapped;
  // 中央低頻、往兩側鏡像：左半由高到低、右半由低到高。
  const out: number[] = [];
  for (let i = 0; i < count; i += 1) {
    const distFromCenter = Math.abs(i - (count - 1) / 2);
    const idx = Math.min(half - 1, Math.floor(distFromCenter));
    out.push(mapped[idx]);
  }
  return out;
}

/**
 * 一步平滑：上升快（跟上鼓點）、下降慢（自然落下）。
 * dtMs 為距上次更新的時間，讓不同 fps 下手感一致。
 */
export function stepSpectrumSmoothing(
  current: readonly number[],
  target: readonly number[],
  dtMs: number,
): number[] {
  const dt = Math.max(0, Math.min(250, Number.isFinite(dtMs) ? dtMs : 16));
  // 時間常數：attack 45ms、release 160ms。
  const attack = 1 - Math.exp(-dt / 45);
  const release = 1 - Math.exp(-dt / 160);
  const out: number[] = [];
  for (let i = 0; i < target.length; i += 1) {
    const cur = i < current.length ? current[i] : SPECTRUM_BAR_FLOOR;
    const goal = target[i];
    const alpha = goal > cur ? attack : release;
    out.push(cur + (goal - cur) * alpha);
  }
  return out;
}

/** 是否到了下一幀（fps 上限節流）。 */
export function shouldRenderSpectrumFrame(lastFrameAtMs: number, nowMs: number): boolean {
  if (!Number.isFinite(lastFrameAtMs) || lastFrameAtMs <= 0) return true;
  return nowMs - lastFrameAtMs >= 1000 / SPECTRUM_MAX_FPS - 1;
}

export interface SpectrumBarsColors {
  /** bars 本體漸層（下：封面主色；上：主色亮色變體）。 */
  gradient: string;
  /** 單色備援（漸層不支援時）。 */
  solid: string;
}

/**
 * 顏色跟封面主色走：取 dominant / fluid 主色，亮度拉到深底可讀的範圍；
 * 近灰封面沒有可用色相時退回白色系，不硬湊顏色。播放頁底色恆為深色
 * （流體背景＋scrim），故以深底對比為準；漸層上端更亮，淺色封面下
 * 也有 scrim 壓底，仍可辨識。
 */
export function spectrumBarsColorsFromCover(
  palette?: CoverPalette | null,
): SpectrumBarsColors {
  const source = palette?.dominant || palette?.fluidColors?.[0] || palette?.accentDark || '';
  const rgb = hexToRgb(source);
  if (!rgb) {
    return {
      gradient: 'linear-gradient(180deg, rgba(255,255,255,0.95) 0%, rgba(255,255,255,0.55) 100%)',
      solid: 'rgba(255,255,255,0.8)',
    };
  }
  const hsl = rgbToHsl(rgb);
  if (hsl.s < 0.12) {
    return {
      gradient: 'linear-gradient(180deg, rgba(255,255,255,0.95) 0%, rgba(255,255,255,0.55) 100%)',
      solid: 'rgba(255,255,255,0.8)',
    };
  }
  const sat = Math.min(0.85, Math.max(0.4, hsl.s));
  const top = hslToHex({ h: hsl.h, s: Math.min(0.6, sat * 0.75), l: 0.82 });
  const bottom = hslToHex({ h: hsl.h, s: sat, l: 0.58 });
  return {
    gradient: `linear-gradient(180deg, ${top} 0%, ${bottom} 100%)`,
    solid: bottom,
  };
}
