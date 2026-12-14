import { computed, ref, watch, type ComputedRef, type Ref } from 'vue';
import type { CoverPalette } from '@/types/music';
import {
  computeRelativeLuminance,
  extractPaletteFromCoverUrl,
  hexToRgb,
  hslToHex,
  resolveAccentForeground,
  rgbToHsl,
} from '@/services/playback/coverPalette';

/**
 * Cover-dominant-colour theme for album / playlist detail pages: the whole
 * page backdrop takes the cover's dominant colour (mint cover -> mint page,
 * purple cover -> purple page) and ink flips between dark and light by
 * luminance so text stays readable on either. Existing design tokens are
 * remapped on the detail root only, so SongRow, toolbars and buttons pick
 * the theme up without changes; teleported sheets and the mini player live
 * outside the root and keep their normal glass look.
 */
export function useCoverTheme(coverUrl: Ref<string> | ComputedRef<string>) {
  const palette = ref<CoverPalette | null>(null);
  let requestSeq = 0;

  watch(
    coverUrl,
    (url) => {
      const seq = ++requestSeq;
      if (!url) {
        palette.value = null;
        return;
      }
      void extractPaletteFromCoverUrl(url).then((p) => {
        if (seq === requestSeq) palette.value = p;
      });
    },
    { immediate: true },
  );

  const dominant = computed(() => palette.value?.dominant || palette.value?.fluidColors[0] || '');
  const isLightBg = computed(
    () => !!dominant.value && computeRelativeLuminance(dominant.value) > 0.36,
  );

  const themeStyle = computed<Record<string, string>>(() => {
    const bg = dominant.value;
    if (!bg) return {} as Record<string, string>;
    const ink = resolveAccentForeground(bg);
    const inkRgb = hexToRgb(ink) || { r: 255, g: 255, b: 255 };
    const bgRgb = hexToRgb(bg) || { r: 40, g: 70, b: 158 };
    const rgba = (c: { r: number; g: number; b: number }, a: number) =>
      `rgba(${c.r}, ${c.g}, ${c.b}, ${a})`;
    // Slightly deeper shade of the same hue for the lower page gradient.
    const hsl = rgbToHsl(bgRgb);
    const deep = hslToHex({ h: hsl.h, s: hsl.s, l: Math.max(0.16, hsl.l - 0.11) });
    return {
      '--detail-bg': bg,
      '--detail-bg-deep': deep,
      '--detail-ink': ink,
      background: `linear-gradient(180deg, ${bg} 0%, ${deep} 100%)`,
      color: ink,
      '--bg-canvas': bg,
      '--bg-grouped': deep,
      '--bg-card': rgba(inkRgb, 0.1),
      '--bg-subtle': rgba(inkRgb, 0.13),
      '--text-primary': ink,
      '--text-secondary': rgba(inkRgb, 0.74),
      '--text-tertiary': rgba(inkRgb, 0.56),
      '--hairline': rgba(inkRgb, 0.2),
      '--accent': ink,
      '--accent-fg': bg,
      '--sticky-glass-bg': rgba(bgRgb, 0.8),
      '--glass-bg': rgba(bgRgb, 0.55),
      '--seg-thumb-bg': rgba(inkRgb, 0.18),
    };
  });

  return { palette, dominant, isLightBg, themeStyle };
}
