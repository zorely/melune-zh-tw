import type { CoverPalette } from '@/types/music';
import { nativeHttpRequest } from '@/native/echoHttp';
import { isDesktopRuntime, isNativeAppRuntime } from '@/platform/runtime';

export const DEFAULT_APPLE_PALETTE: CoverPalette = {
  accentLight: '#3456BE',
  accentDark: '#6B96FF',
  fluidColors: ['#28469E', '#1A2D70', '#0B1336', '#16255C'],
  dominant: '#28469E',
};

export function hexToRgb(hex: string): Rgb | null {
  const clean = (hex || '').trim().replace(/^#/, '');
  if (!/^[0-9a-fA-F]{6}$/.test(clean)) return null;
  return {
    r: parseInt(clean.slice(0, 2), 16),
    g: parseInt(clean.slice(2, 4), 16),
    b: parseInt(clean.slice(4, 6), 16),
  };
}

interface Rgb {
  r: number;
  g: number;
  b: number;
}

interface Hsl {
  h: number;
  s: number;
  l: number;
}

export function rgbToHsl({ r, g, b }: Rgb): Hsl {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const l = (max + min) / 2;
  let h = 0;
  let s = 0;
  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    switch (max) {
      case rn:
        h = (gn - bn) / d + (gn < bn ? 6 : 0);
        break;
      case gn:
        h = (bn - rn) / d + 2;
        break;
      default:
        h = (rn - gn) / d + 4;
        break;
    }
    h *= 60;
  }
  return { h, s, l };
}

export function hslToHex({ h, s, l }: Hsl): string {
  const hue = ((h % 360) + 360) % 360;
  const sat = Math.max(0, Math.min(1, s));
  const lig = Math.max(0, Math.min(1, l));
  const c = (1 - Math.abs(2 * lig - 1)) * sat;
  const x = c * (1 - Math.abs(((hue / 60) % 2) - 1));
  const m = lig - c / 2;
  let r = 0;
  let g = 0;
  let b = 0;
  if (hue < 60) [r, g, b] = [c, x, 0];
  else if (hue < 120) [r, g, b] = [x, c, 0];
  else if (hue < 180) [r, g, b] = [0, c, x];
  else if (hue < 240) [r, g, b] = [0, x, c];
  else if (hue < 300) [r, g, b] = [x, 0, c];
  else [r, g, b] = [c, 0, x];

  const hex = (v: number) => Math.round((v + m) * 255).toString(16).padStart(2, '0');
  return `#${hex(r)}${hex(g)}${hex(b)}`;
}

export function computeRelativeLuminance(hex: string): number {
  const clean = (hex || '').trim().replace(/^#/, '');
  const full =
    clean.length === 3
      ? clean
          .split('')
          .map((c) => c + c)
          .join('')
      : clean;
  if (!/^[0-9a-fA-F]{6}$/.test(full)) return 0.2;
  const r = parseInt(full.slice(0, 2), 16) / 255;
  const g = parseInt(full.slice(2, 4), 16) / 255;
  const b = parseInt(full.slice(4, 6), 16) / 255;
  const lin = (v: number) => (v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4));
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

/**
 * Returns a WCAG AA high-contrast foreground ink color ('#0f172a' or '#ffffff')
 * for buttons & pills filled with `hex` (prevents unreadable white text on bright yellow/lime/cyan covers).
 */
export function resolveAccentForeground(hex: string): '#0f172a' | '#ffffff' {
  return computeRelativeLuminance(hex) > 0.36 ? '#0f172a' : '#ffffff';
}

/**
 * Clamp extracted dominant RGB into readable light-mode accent, dark-mode OLED accent,
 * and 4 rich deep ambient mesh colors for the Apple Music fluid full-screen backdrop.
 */
export function buildPaletteFromSamples(samples: Rgb[]): CoverPalette {
  if (!samples.length) return DEFAULT_APPLE_PALETTE;

  // Score by vibrance so grays/blacks/whites don't dominate
  const scored = samples
    .map((rgb) => {
      const hsl = rgbToHsl(rgb);
      const lDist = 1 - Math.abs(hsl.l - 0.48) * 1.6;
      const score = hsl.s * 0.72 + Math.max(0, lDist) * 0.28;
      return { rgb, hsl, score };
    })
    .sort((a, b) => b.score - a.score);

  const primary = scored[0].hsl;
  // If cover is nearly monochrome, fall back gracefully to Apple Coral Red for accent
  const isMonochrome = primary.s < 0.14;
  const isBrightHue = primary.h >= 42 && primary.h <= 188;
  const accentLight = isMonochrome
    ? DEFAULT_APPLE_PALETTE.accentLight
    : hslToHex({
        h: primary.h,
        s: Math.max(0.58, Math.min(0.86, primary.s * 1.15)),
        l: isBrightHue
          ? Math.max(0.32, Math.min(0.41, primary.l))
          : Math.max(0.36, Math.min(0.47, primary.l)),
      });

  const accentDark = isMonochrome
    ? DEFAULT_APPLE_PALETTE.accentDark
    : hslToHex({
        h: primary.h,
        s: Math.max(0.65, Math.min(0.92, primary.s * 1.2)),
        l: isBrightHue
          ? Math.max(0.52, Math.min(0.62, primary.l + 0.1))
          : Math.max(0.56, Math.min(0.68, primary.l + 0.14)),
      });

  // Pick 4 distinct hue-spaced dark ambient stops for the fluid backdrop
  const chosen: Hsl[] = [primary];
  for (const item of scored) {
    if (chosen.length >= 4) break;
    const minHueGap = Math.min(...chosen.map((c) => Math.min(Math.abs(c.h - item.hsl.h), 360 - Math.abs(c.h - item.hsl.h))));
    if (minHueGap >= 28 || item.score > 0.35) {
      chosen.push(item.hsl);
    }
  }
  while (chosen.length < 4) {
    const base = chosen[chosen.length - 1];
    chosen.push({ h: (base.h + 42) % 360, s: Math.max(0.28, base.s * 0.85), l: 0.24 });
  }

  const fluid = chosen.slice(0, 4).map((hsl, i) =>
    hslToHex({
      h: hsl.h,
      s: Math.max(0.36, Math.min(0.84, hsl.s * 1.08)),
      l: i === 0 ? 0.34 : i === 1 ? 0.26 : i === 2 ? 0.17 : 0.28,
    }),
  ) as [string, string, string, string];

  // Dominant colour at near-natural lightness for detail-page backdrops:
  // a mint cover stays mint, a purple cover stays purple. Lightness is only
  // clamped away from extremes so ink contrast stays readable.
  const dominant = isMonochrome
    ? hslToHex({ h: primary.h, s: Math.min(0.18, primary.s), l: Math.max(0.3, Math.min(0.72, primary.l)) })
    : hslToHex({
        h: primary.h,
        s: Math.max(0.32, Math.min(0.88, primary.s * 1.05)),
        l: Math.max(0.3, Math.min(0.72, primary.l)),
      });

  return {
    accentLight,
    accentDark,
    fluidColors: fluid,
    dominant,
  };
}

const paletteCache = new Map<string, CoverPalette>();

function sampleCanvasFromImage(img: HTMLImageElement): CoverPalette | null {
  try {
    const canvas = document.createElement('canvas');
    const size = 24;
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return null;
    ctx.drawImage(img, 0, 0, size, size);
    const data = ctx.getImageData(0, 0, size, size).data;
    const samples: Rgb[] = [];
    for (let i = 0; i < data.length; i += 16) {
      if (data[i + 3] < 128) continue;
      samples.push({ r: data[i], g: data[i + 1], b: data[i + 2] });
    }
    return samples.length > 0 ? buildPaletteFromSamples(samples) : null;
  } catch {
    return null;
  }
}

function loadImageElement(src: string, withCors: boolean, timeoutMs = 3500): Promise<CoverPalette | null> {
  return new Promise((resolve) => {
    const img = new Image();
    if (withCors) {
      img.crossOrigin = 'anonymous';
    }
    let settled = false;
    const finish = (res: CoverPalette | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(res);
    };
    const timer = setTimeout(() => finish(null), timeoutMs);
    img.onload = () => finish(sampleCanvasFromImage(img));
    img.onerror = () => finish(null);
    img.src = src;
  });
}

async function fetchCoverViaNativeHttp(coverUrl: string): Promise<string | null> {
  if (!isDesktopRuntime() && !isNativeAppRuntime()) return null;
  try {
    const resp = await nativeHttpRequest({
      method: 'GET',
      url: coverUrl,
      responseType: 'base64',
      connectTimeoutMs: 4000,
      readTimeoutMs: 5000,
      callTimeoutMs: 7000,
    });
    if (resp.status >= 200 && resp.status < 400 && resp.body) {
      const contentType =
        Object.entries(resp.headers || {}).find(([k]) => k.toLowerCase() === 'content-type')?.[1] || 'image/jpeg';
      return `data:${contentType.split(';')[0].trim() || 'image/jpeg'};base64,${resp.body}`;
    }
  } catch {
    // ignore native fetch error and allow browser fallback
  }
  return null;
}

export async function extractPaletteFromCoverUrl(coverUrl: string): Promise<CoverPalette> {
  const cleanUrl = (coverUrl || '').trim();
  if (!cleanUrl) return DEFAULT_APPLE_PALETTE;
  const cached = paletteCache.get(cleanUrl);
  if (cached) return cached;
  if (typeof document === 'undefined' || typeof Image === 'undefined') {
    return DEFAULT_APPLE_PALETTE;
  }

  // Try native HTTP first when inside Tauri / Capacitor (bypasses KuGou CDN CORS restrictions reliably)
  const dataUri = cleanUrl.startsWith('data:') || cleanUrl.startsWith('blob:') ? cleanUrl : await fetchCoverViaNativeHttp(cleanUrl);
  if (dataUri) {
    const nativePalette = await loadImageElement(dataUri, false, 3000);
    if (nativePalette) {
      paletteCache.set(cleanUrl, nativePalette);
      return nativePalette;
    }
  }

  // Fallback to direct CORS image sampling (browser / CORS-enabled CDNs)
  const directPalette = await loadImageElement(cleanUrl, true, 3500);
  if (directPalette) {
    paletteCache.set(cleanUrl, directPalette);
    return directPalette;
  }

  return DEFAULT_APPLE_PALETTE;
}
