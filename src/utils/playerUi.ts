/**
 * v2.8.1 播放介面共用判定：歌名跑馬燈溢出、歌詞字級數值化、
 * 流光主題解析與色票明暗調整、隱藏狀態欄策略。
 * 純函式，方便單元測試；不碰 DOM / 設定儲存。
 */

// ---- 歌名跑馬燈 ----

/** 文字寬度超出容器（容忍 2px 量測誤差）才需要跑馬燈。 */
export function shouldMarquee(textWidth: number, containerWidth: number): boolean {
  const text = Number(textWidth);
  const box = Number(containerWidth);
  if (!Number.isFinite(text) || !Number.isFinite(box) || box <= 0) return false;
  return text > box + 2;
}

/** 跑馬燈單程捲動時間：固定速度，距離越長捲越久，並夾在合理範圍。 */
export function marqueeDurationMs(distancePx: number, speedPxPerSec = 42): number {
  const distance = Math.max(0, Number(distancePx) || 0);
  const speed = Math.max(12, Number(speedPxPerSec) || 42);
  const ms = (distance / speed) * 1000;
  return Math.round(Math.max(2600, Math.min(16000, ms)));
}

// ---- 歌詞字級（數值 px，舊分級相容） ----

export const LYRIC_FONT_PX_MIN = 16;
export const LYRIC_FONT_PX_MAX = 36;
export const LYRIC_FONT_PX_DEFAULT = 24;

export type LyricFontTier = 'standard' | 'large' | 'xlarge';

const LEGACY_TIER_PX: Record<LyricFontTier, number> = {
  standard: 24,
  large: 28,
  xlarge: 32,
};

export function lyricTierToPx(tier: unknown): number {
  if (tier === 'large' || tier === 'xlarge' || tier === 'standard') {
    return LEGACY_TIER_PX[tier];
  }
  return LYRIC_FONT_PX_DEFAULT;
}

export function lyricPxToTier(px: number): LyricFontTier {
  const value = sanitizeLyricFontPx(px);
  if (value >= 30) return 'xlarge';
  if (value >= 26) return 'large';
  return 'standard';
}

/**
 * 歌詞字級數值化：優先吃新數值欄位；沒有時由舊分級
 * （standard/large/xlarge）換算，確保舊設定升級後大小不跳。
 */
export function sanitizeLyricFontPx(raw: unknown, legacyTier?: unknown): number {
  const n = Number(raw);
  if (Number.isFinite(n) && n > 0) {
    return Math.max(LYRIC_FONT_PX_MIN, Math.min(LYRIC_FONT_PX_MAX, Math.round(n)));
  }
  return lyricTierToPx(legacyTier);
}

// ---- 流光主題 ----

export type FluidThemeMode = 'light' | 'dark' | 'system';
export type ResolvedFluidTheme = 'light' | 'dark';

export function sanitizeFluidThemeMode(raw: unknown): FluidThemeMode {
  if (raw === 'light' || raw === 'dark' || raw === 'system') return raw;
  return 'dark';
}

export function resolveFluidTheme(mode: unknown, interfaceIsDark: boolean): ResolvedFluidTheme {
  const clean = sanitizeFluidThemeMode(mode);
  if (clean === 'system') return interfaceIsDark ? 'dark' : 'light';
  return clean;
}

function parseHexColor(raw: string): { r: number; g: number; b: number } | null {
  const text = String(raw || '').trim();
  const match = /^#([0-9a-f]{6})$/i.exec(text) || /^#([0-9a-f]{3})$/i.exec(text);
  if (!match) return null;
  const hex = match[1].length === 3
    ? match[1].split('').map((c) => c + c).join('')
    : match[1];
  return {
    r: parseInt(hex.slice(0, 2), 16),
    g: parseInt(hex.slice(2, 4), 16),
    b: parseInt(hex.slice(4, 6), 16),
  };
}

function rgbToHsl(r: number, g: number, b: number): { h: number; s: number; l: number } {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const l = (max + min) / 2;
  if (max === min) return { h: 0, s: 0, l };
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h = 0;
  if (max === rn) h = ((gn - bn) / d + (gn < bn ? 6 : 0)) / 6;
  else if (max === gn) h = ((bn - rn) / d + 2) / 6;
  else h = ((rn - gn) / d + 4) / 6;
  return { h, s, l };
}

function hslToHex(h: number, s: number, l: number): string {
  const hue = ((h % 1) + 1) % 1;
  const sat = Math.max(0, Math.min(1, s));
  const lig = Math.max(0, Math.min(1, l));
  const c = (1 - Math.abs(2 * lig - 1)) * sat;
  const x = c * (1 - Math.abs(((hue * 6) % 2) - 1));
  const m = lig - c / 2;
  let r = 0;
  let g = 0;
  let b = 0;
  const seg = Math.floor(hue * 6) % 6;
  if (seg === 0) [r, g, b] = [c, x, 0];
  else if (seg === 1) [r, g, b] = [x, c, 0];
  else if (seg === 2) [r, g, b] = [0, c, x];
  else if (seg === 3) [r, g, b] = [0, x, c];
  else if (seg === 4) [r, g, b] = [x, 0, c];
  else [r, g, b] = [c, 0, x];
  const toHex = (v: number) => Math.round((v + m) * 255).toString(16).padStart(2, '0');
  return `#${toHex(r)}${toHex(g)}${toHex(b)}`;
}

/**
 * 把封面主色色票調整成淺色或深色流光：
 * 深色維持沉穩（亮度上限壓住），淺色拉到柔和粉彩但保留色相，
 * 底部文字區另有漸層遮罩保可讀性。
 */
export function adjustFluidColor(color: string, theme: ResolvedFluidTheme): string {
  const rgb = parseHexColor(color);
  if (!rgb) return color;
  const { h, s, l } = rgbToHsl(rgb.r, rgb.g, rgb.b);
  if (theme === 'light') {
    return hslToHex(h, Math.min(0.72, s * 0.82 + 0.08), Math.max(0.6, Math.min(0.8, l + 0.42)));
  }
  return hslToHex(h, Math.min(0.92, s * 1.02), Math.max(0.1, Math.min(0.34, l)));
}

export function adjustFluidColors<T extends readonly string[]>(
  colors: T,
  theme: ResolvedFluidTheme,
): string[] {
  return colors.map((c) => adjustFluidColor(c, theme));
}

// ---- 隱藏狀態欄 ----

/**
 * 播放頁開啟且設定開啟時隱藏狀態欄；橫屏舞台本來就隱藏整組系統列，
 * 原生層以橫屏優先，這裡只負責直屏需求的開關判定。
 */
export function shouldHideStatusBar(options: {
  enabled: boolean;
  nowPlayingOpen: boolean;
}): boolean {
  return Boolean(options.enabled && options.nowPlayingOpen);
}
