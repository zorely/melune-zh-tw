import type { CoverPalette } from '@/types/music';
import { hexToRgb, hslToHex, rgbToHsl } from '@/services/playback/coverPalette';

/**
 * Cover-adaptive lyric colours (v2.5): the lyric ink takes the album
 * cover's dominant hue so each album tints its own lyrics, while
 * lightness floors guarantee contrast on the dark immersive backdrop
 * (fluid palette / blurred cover, always darkened by a scrim).
 *
 * - active: near-white tinted with the cover hue (readable at alpha 1)
 * - highlight: the cover hue at singing lightness (karaoke sweep)
 * - inactive: muted hue tint, still legible at the canvas alphas
 * - sub: translation / romanization ink
 * A near-grey cover (low saturation) falls back to plain white ink
 * rather than inventing a hue.
 */
export interface LyricPalette {
  activeRgb: string;
  highlightRgb: string;
  inactiveRgb: string;
  subRgb: string;
  /** CSS colours for DOM lyric surfaces (live single-line lyric). */
  activeCss: string;
  /** 封面主色的亮色變體：即時歌詞已唱段用，深底保持對比可讀。 */
  highlightCss: string;
  upcomingCss: string;
  subCss: string;
}

const FALLBACK: LyricPalette = {
  activeRgb: '255, 255, 255',
  highlightRgb: '255, 255, 255',
  inactiveRgb: '255, 255, 255',
  subRgb: '255, 255, 255',
  activeCss: 'rgba(255, 255, 255, 0.96)',
  highlightCss: 'rgba(255, 255, 255, 0.98)',
  upcomingCss: 'rgba(255, 255, 255, 0.42)',
  subCss: 'rgba(255, 255, 255, 0.62)',
};

function rgbString(hex: string): string {
  const rgb = hexToRgb(hex);
  return rgb ? `${rgb.r}, ${rgb.g}, ${rgb.b}` : '255, 255, 255';
}

export function lyricPaletteFromCover(palette?: CoverPalette | null): LyricPalette {
  const source =
    palette?.dominant || palette?.fluidColors?.[0] || palette?.accentDark || '';
  const rgb = hexToRgb(source);
  if (!rgb) return FALLBACK;
  const hsl = rgbToHsl(rgb);
  // Grey / near-black covers have no usable hue: keep honest white ink.
  if (hsl.s < 0.12) return FALLBACK;

  const sat = Math.min(0.85, Math.max(0.35, hsl.s));
  // Lightness floors are the contrast guarantee: active text sits on a
  // darkened backdrop (relative luminance well under 0.1), so L>=0.86
  // tinted ink keeps >7:1 contrast; inactive L>=0.72 stays readable at
  // the canvas line alphas (0.16-0.48) as a deliberate fade, not a wash.
  const active = hslToHex({ h: hsl.h, s: Math.min(0.45, sat * 0.55), l: 0.92 });
  const highlight = hslToHex({ h: hsl.h, s: sat, l: 0.78 });
  const inactive = hslToHex({ h: hsl.h, s: Math.min(0.5, sat * 0.7), l: 0.8 });
  const sub = hslToHex({ h: hsl.h, s: Math.min(0.4, sat * 0.5), l: 0.84 });
  return {
    activeRgb: rgbString(active),
    highlightRgb: rgbString(highlight),
    inactiveRgb: rgbString(inactive),
    subRgb: rgbString(sub),
    activeCss: `rgba(${rgbString(active)}, 0.98)`,
    // 主色亮色變體（L=0.78、彩度保留）：沉浸深底上仍有足夠對比，
    // 顏色明顯跟著專輯主色走，不只是近白微 tint。
    highlightCss: `rgba(${rgbString(highlight)}, 0.98)`,
    upcomingCss: `rgba(${rgbString(inactive)}, 0.45)`,
    subCss: `rgba(${rgbString(sub)}, 0.72)`,
  };
}
