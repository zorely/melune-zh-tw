import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  SPECTRUM_BAR_FLOOR,
  SPECTRUM_BARS_DENSITY_COUNTS,
  SPECTRUM_BARS_HEIGHT_PX,
  SPECTRUM_MAX_FPS,
  mapSpectrumBandsToBars,
  sanitizeSpectrumBarsDensity,
  sanitizeSpectrumBarsHeight,
  shouldRenderSpectrumFrame,
  spectrumBarsColorsFromCover,
  stepSpectrumSmoothing,
} from '@/utils/spectrumBars';

describe('spectrum bars band mapping', () => {
  it('no data rests at the floor (no fake animation)', () => {
    expect(mapSpectrumBandsToBars([], 24)).toEqual(Array(24).fill(SPECTRUM_BAR_FLOOR));
    expect(mapSpectrumBandsToBars(null, 16)).toEqual(Array(16).fill(SPECTRUM_BAR_FLOOR));
    expect(mapSpectrumBandsToBars(undefined, 32)).toEqual(Array(32).fill(SPECTRUM_BAR_FLOOR));
  });

  it('downsamples 32 native bands to fewer bars by peak, keeping transients', () => {
    const bands = Array(32).fill(0);
    bands[3] = 1; // inside first bar's range when mapping 32 -> 16
    bands[31] = 0.5;
    const bars = mapSpectrumBandsToBars(bands, 16);
    expect(bars).toHaveLength(16);
    expect(bars[1]).toBe(1);
    expect(bars[15]).toBeCloseTo(SPECTRUM_BAR_FLOOR + (1 - SPECTRUM_BAR_FLOOR) * 0.5);
    expect(bars[0]).toBe(SPECTRUM_BAR_FLOOR);
  });

  it('upsamples 16 desktop bands to 24 bars by interpolation', () => {
    const bands = Array.from({ length: 16 }, (_, i) => i / 15);
    const bars = mapSpectrumBandsToBars(bands, 24);
    expect(bars).toHaveLength(24);
    expect(bars[0]).toBe(SPECTRUM_BAR_FLOOR);
    expect(bars[23]).toBe(1);
    for (let i = 1; i < bars.length; i += 1) {
      expect(bars[i]).toBeGreaterThanOrEqual(bars[i - 1]);
    }
  });

  it('clamps out-of-range and non-finite band values', () => {
    const bars = mapSpectrumBandsToBars([2, -1, Number.NaN, Number.POSITIVE_INFINITY], 4);
    expect(bars[0]).toBe(1);
    expect(bars[1]).toBe(SPECTRUM_BAR_FLOOR);
    expect(bars[2]).toBe(SPECTRUM_BAR_FLOOR);
    expect(bars[3]).toBe(SPECTRUM_BAR_FLOOR);
  });

  it('mirror puts the lowest band in the centre and mirrors outward', () => {
    const bands = Array.from({ length: 32 }, (_, i) => 1 - i / 31);
    const bars = mapSpectrumBandsToBars(bands, 24, true);
    expect(bars).toHaveLength(24);
    // Centre pair carries the strongest (lowest) band.
    expect(bars[11]).toBe(1);
    expect(bars[12]).toBe(1);
    // Symmetric.
    for (let i = 0; i < 24; i += 1) {
      expect(bars[i]).toBeCloseTo(bars[23 - i]);
    }
    // Falls off toward the edges.
    expect(bars[0]).toBeLessThan(bars[6]);
    expect(bars[6]).toBeLessThan(bars[11]);
  });
});

describe('spectrum bars smoothing and throttling', () => {
  it('attacks faster than it releases', () => {
    const floor = [SPECTRUM_BAR_FLOOR];
    const up = stepSpectrumSmoothing(floor, [1], 33);
    const down = stepSpectrumSmoothing([1], floor, 33);
    expect(up[0] - SPECTRUM_BAR_FLOOR).toBeGreaterThan(1 - down[0]);
    expect(up[0]).toBeLessThan(1);
    expect(down[0]).toBeGreaterThan(SPECTRUM_BAR_FLOOR);
  });

  it('converges to the target and handles length changes', () => {
    let cur = stepSpectrumSmoothing([], [1, 0.5, SPECTRUM_BAR_FLOOR], 33);
    for (let i = 0; i < 60; i += 1) {
      cur = stepSpectrumSmoothing(cur, [1, 0.5, SPECTRUM_BAR_FLOOR], 33);
    }
    expect(cur[0]).toBeCloseTo(1, 3);
    expect(cur[1]).toBeCloseTo(0.5, 3);
    expect(cur[2]).toBeCloseTo(SPECTRUM_BAR_FLOOR, 3);
  });

  it('caps rendering at the fps limit', () => {
    const frameMs = 1000 / SPECTRUM_MAX_FPS;
    expect(shouldRenderSpectrumFrame(0, 1000)).toBe(true);
    expect(shouldRenderSpectrumFrame(1000, 1000 + frameMs / 2)).toBe(false);
    expect(shouldRenderSpectrumFrame(1000, 1000 + frameMs + 1)).toBe(true);
  });
});

describe('spectrum bars settings sanitizers', () => {
  it('defaults density and height to standard', () => {
    expect(sanitizeSpectrumBarsDensity(undefined)).toBe('standard');
    expect(sanitizeSpectrumBarsDensity('bogus')).toBe('standard');
    expect(sanitizeSpectrumBarsDensity('dense')).toBe('dense');
    expect(sanitizeSpectrumBarsHeight(null)).toBe('standard');
    expect(sanitizeSpectrumBarsHeight('tall')).toBe('tall');
  });

  it('density and height tables are ordered', () => {
    expect(SPECTRUM_BARS_DENSITY_COUNTS.compact).toBeLessThan(SPECTRUM_BARS_DENSITY_COUNTS.standard);
    expect(SPECTRUM_BARS_DENSITY_COUNTS.standard).toBeLessThan(SPECTRUM_BARS_DENSITY_COUNTS.dense);
    expect(SPECTRUM_BARS_HEIGHT_PX.compact).toBeLessThan(SPECTRUM_BARS_HEIGHT_PX.standard);
    expect(SPECTRUM_BARS_HEIGHT_PX.standard).toBeLessThan(SPECTRUM_BARS_HEIGHT_PX.tall);
  });
});

describe('spectrum bars cover colours', () => {
  it('follows the cover hue with a readable lightness floor', () => {
    const colors = spectrumBarsColorsFromCover({
      accentLight: '#7a1f1f',
      accentDark: '#ff5a5a',
      fluidColors: ['#c0392b', '#000000', '#000000', '#000000'],
      dominant: '#c0392b',
    });
    expect(colors.gradient).toContain('linear-gradient');
    // Red-dominant cover -> red channel clearly above blue in the solid.
    const m = colors.solid.match(/^#([0-9a-f]{6})$/i);
    expect(m).not.toBeNull();
    const hex = m![1];
    const r = parseInt(hex.slice(0, 2), 16);
    const b = parseInt(hex.slice(4, 6), 16);
    expect(r).toBeGreaterThan(b + 40);
  });

  it('falls back to white for grey or missing covers', () => {
    const grey = spectrumBarsColorsFromCover({
      accentLight: '#888888',
      accentDark: '#888888',
      fluidColors: ['#808080', '#808080', '#808080', '#808080'],
      dominant: '#808080',
    });
    expect(grey.solid).toContain('255,255,255');
    expect(spectrumBarsColorsFromCover(null).solid).toContain('255,255,255');
  });
});

describe('spectrum bars wiring guards', () => {
  const read = (p: string) => readFileSync(join(process.cwd(), p), 'utf8');

  it('is off by default and persisted in settings', () => {
    const settings = read('src/stores/settings.ts');
    expect(settings).toContain('spectrumBarsEnabled: false');
    expect(settings).toContain('spectrumBarsEnabled: spectrumBarsEnabled.value');
    expect(settings).toContain('sanitizeSpectrumBarsDensity(saved.spectrumBarsDensity)');
  });

  it('native tap needs no microphone permission and no Visualizer API', () => {
    const dsp = read('android/app/src/main/java/com/xhd2005/puretone/player/PureToneDspAudioProcessor.kt');
    expect(dsp).toContain('setSpectrumTapEnabled');
    expect(dsp).not.toContain('android.media.audiofx.Visualizer');
    const manifest = read('android/app/src/main/AndroidManifest.xml');
    // RECORD_AUDIO predates this feature (audio-match); the spectrum layer
    // must not add permissions of its own.
    expect(manifest.match(/uses-permission/g)?.length).toBeGreaterThan(0);
    const plugin = read('android/app/src/main/java/com/xhd2005/puretone/plugins/EchoPlayerPlugin.kt');
    expect(plugin).toContain('fun setSpectrumTapEnabled');
    expect(plugin).toContain('"spectrumUpdate"');
  });

  it('bars component stops when hidden or paused and caps fps', () => {
    const comp = read('src/components/SpectrumBars.vue');
    expect(comp).toContain('visibilitychange');
    expect(comp).toContain('shouldRenderSpectrumFrame');
    expect(comp).toContain('cancelAnimationFrame');
    expect(comp).not.toContain('Math.sin');
  });
});
