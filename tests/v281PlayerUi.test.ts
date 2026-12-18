import { describe, expect, it } from 'vitest';
import {
  formatSpecLabel,
  hasAppleDigitalMasterEvidence,
  parseTitleMarkers,
  purchaseBadgeLabel,
  songTitleMarkers,
  titleBadgeKind,
} from '@/services/playback/hiResBadge';
import {
  adjustFluidColor,
  lyricPxToTier,
  marqueeDurationMs,
  resolveFluidTheme,
  sanitizeFluidThemeMode,
  sanitizeLyricFontPx,
  shouldHideStatusBar,
  shouldMarquee,
} from '@/utils/playerUi';
import { computeFoliaHeroPanelRect, foliaHeroLyricFontPx } from '@/utils/foliaMosaic';

/**
 * v2.8.1 播放介面：徽章槽位（ADM/[M]/HR/HiFi/AAC）、[E]/[C]/[M]
 * 命名標記、規格標籤、跑馬燈溢出、歌詞字級相容、流光主題、
 * 隱藏狀態欄、3D 封面牆中央面板放大。
 */
describe('v2.8.1 title badge slot', () => {
  it('AAC shows AAC badge, never HiFi', () => {
    expect(titleBadgeKind({ codec: 'AAC', bitrateKbps: 256, sampleRate: 44100 })).toBe('aac');
    expect(titleBadgeKind({ codec: 'MP4A', bitDepth: 16 })).toBe('aac');
    expect(titleBadgeKind({ codec: 'AAC-LC' })).toBe('aac');
  });

  it('lossless 16-bit is HiFi, 24-bit+ is HR', () => {
    expect(titleBadgeKind({ codec: 'FLAC', bitDepth: 16, sampleRate: 44100 })).toBe('hifi');
    expect(titleBadgeKind({ codec: 'ALAC', bitDepth: 24, sampleRate: 48000 })).toBe('hr');
  });

  it('ADM evidence wins over AAC; purchase alone never upgrades to ADM', () => {
    const aac = { codec: 'AAC', bitrateKbps: 256, sampleRate: 44100 };
    expect(titleBadgeKind(aac, { isAppleDigitalMaster: true })).toBe('adm');
    expect(titleBadgeKind(aac, { isItunesPurchase: true })).toBe('aac');
    expect(hasAppleDigitalMasterEvidence({ isItunesPurchase: true })).toBe(false);
    expect(purchaseBadgeLabel({ isItunesPurchase: true })).toBeTruthy();
    expect(purchaseBadgeLabel({ isItunesPurchase: true, isAppleDigitalMaster: true })).toBe(
      'Apple Digital Master',
    );
  });

  it('[M] marker shows Apple Master even for non-AAC, ahead of HR', () => {
    expect(
      titleBadgeKind({ codec: 'FLAC', bitDepth: 24 }, { title: 'Song [M]' }),
    ).toBe('master');
    expect(
      titleBadgeKind({ codec: 'AAC' }, { localFileName: '01 Song [M].m4a' }),
    ).toBe('master');
    expect(hasAppleDigitalMasterEvidence({ title: 'Song [M]' })).toBe(true);
  });

  it('unknown or lossy non-AAC shows no quality badge', () => {
    expect(titleBadgeKind({ codec: 'MP3', bitrateKbps: 320 })).toBeNull();
    expect(titleBadgeKind(null)).toBeNull();
    expect(titleBadgeKind({})).toBeNull();
  });
});

describe('v2.8.1 [E]/[C]/[M] naming markers', () => {
  it('detects standalone markers in title or filename', () => {
    expect(parseTitleMarkers('Song [E]')).toEqual({
      explicit: true,
      clean: false,
      appleMaster: false,
    });
    expect(parseTitleMarkers('Song [C] (Remix)').clean).toBe(true);
    expect(parseTitleMarkers('01. Song [E] [M].flac')).toEqual({
      explicit: true,
      clean: false,
      appleMaster: true,
    });
    expect(songTitleMarkers({ title: 'Song', localFileName: 'Song [C].m4a' }).clean).toBe(true);
  });

  it('does not match normal bracket text or lowercase', () => {
    expect(parseTitleMarkers('Love [Live]')).toEqual({
      explicit: false,
      clean: false,
      appleMaster: false,
    });
    expect(parseTitleMarkers('Song [e]').explicit).toBe(false);
    expect(parseTitleMarkers('Song[Extended]').explicit).toBe(false);
    expect(parseTitleMarkers('')).toEqual({
      explicit: false,
      clean: false,
      appleMaster: false,
    });
    expect(parseTitleMarkers(null, undefined).explicit).toBe(false);
  });
});

describe('v2.8.1 formatSpecLabel (format first, one place)', () => {
  it('lossless shows bit depth and kHz', () => {
    expect(formatSpecLabel({ codec: 'FLAC', bitDepth: 24, sampleRate: 48000 })).toBe(
      'FLAC · 24-bit / 48 kHz',
    );
    expect(formatSpecLabel({ codec: 'ALAC', bitDepth: 16, sampleRate: 44100 })).toBe(
      'ALAC · 16-bit / 44.1 kHz',
    );
  });

  it('lossy shows kbps and kHz; MP4A reads AAC', () => {
    expect(formatSpecLabel({ codec: 'AAC', bitrateKbps: 256, sampleRate: 44100 })).toBe(
      'AAC · 256 kbps / 44.1 kHz',
    );
    expect(formatSpecLabel({ codec: 'MP4A', bitrateKbps: 256, sampleRate: 44100 })).toBe(
      'AAC · 256 kbps / 44.1 kHz',
    );
    expect(formatSpecLabel({ codec: 'EAC3-JOC', bitrateKbps: 768, sampleRate: 48000 })).toBe(
      'E-AC-3 · 768 kbps / 48 kHz',
    );
  });

  it('only known fields render, nothing invented', () => {
    expect(formatSpecLabel(null)).toBe('');
    expect(formatSpecLabel({})).toBe('');
    expect(formatSpecLabel({ codec: 'FLAC' })).toBe('FLAC');
    expect(formatSpecLabel({ codec: 'DSD256', sampleRate: 11289600 })).toContain('DSD256');
  });
});

describe('v2.8.1 marquee overflow', () => {
  it('scrolls only when text overflows the container', () => {
    expect(shouldMarquee(300, 200)).toBe(true);
    expect(shouldMarquee(200, 200)).toBe(false);
    expect(shouldMarquee(201, 200)).toBe(false);
    expect(shouldMarquee(0, 200)).toBe(false);
    expect(shouldMarquee(300, 0)).toBe(false);
  });

  it('duration scales with distance and stays clamped', () => {
    expect(marqueeDurationMs(42)).toBe(2600);
    expect(marqueeDurationMs(420)).toBe(10000);
    expect(marqueeDurationMs(100000)).toBe(16000);
  });
});

describe('v2.8.1 lyric font size (numeric + legacy tier compat)', () => {
  it('numeric value wins and clamps to 16-36', () => {
    expect(sanitizeLyricFontPx(24)).toBe(24);
    expect(sanitizeLyricFontPx(10)).toBe(16);
    expect(sanitizeLyricFontPx(48)).toBe(36);
    expect(sanitizeLyricFontPx('28')).toBe(28);
  });

  it('legacy tier converts without jumping size', () => {
    expect(sanitizeLyricFontPx(undefined, 'standard')).toBe(24);
    expect(sanitizeLyricFontPx(undefined, 'large')).toBe(28);
    expect(sanitizeLyricFontPx(undefined, 'xlarge')).toBe(32);
    expect(sanitizeLyricFontPx(null, undefined)).toBe(24);
    expect(sanitizeLyricFontPx(0, 'large')).toBe(28);
  });

  it('px maps back to tier for tier-based surfaces', () => {
    expect(lyricPxToTier(24)).toBe('standard');
    expect(lyricPxToTier(28)).toBe('large');
    expect(lyricPxToTier(32)).toBe('xlarge');
  });
});

describe('v2.8.1 fluid theme + status bar policy', () => {
  it('three-way fluid theme resolves, default stays dark', () => {
    expect(sanitizeFluidThemeMode('light')).toBe('light');
    expect(sanitizeFluidThemeMode('bogus')).toBe('dark');
    expect(resolveFluidTheme('system', true)).toBe('dark');
    expect(resolveFluidTheme('system', false)).toBe('light');
    expect(resolveFluidTheme('light', true)).toBe('light');
  });

  it('light fluid lifts colours, dark fluid keeps them deep', () => {
    const light = adjustFluidColor('#2244aa', 'light');
    const dark = adjustFluidColor('#2244aa', 'dark');
    const lum = (hex: string) =>
      parseInt(hex.slice(1, 3), 16) + parseInt(hex.slice(3, 5), 16) + parseInt(hex.slice(5, 7), 16);
    expect(lum(light)).toBeGreaterThan(lum(dark));
    expect(adjustFluidColor('not-a-color', 'light')).toBe('not-a-color');
  });

  it('status bar hides only while player is open and setting on', () => {
    expect(shouldHideStatusBar({ enabled: true, nowPlayingOpen: true })).toBe(true);
    expect(shouldHideStatusBar({ enabled: true, nowPlayingOpen: false })).toBe(false);
    expect(shouldHideStatusBar({ enabled: false, nowPlayingOpen: true })).toBe(false);
  });
});

describe('v2.8.1 folia hero lyric panel (req 17)', () => {
  const layout = {
    hero: { x: 400, y: 60, width: 278, height: 278 },
  } as never;

  it('panel is wider and taller than the 2x2 hero, inside viewport', () => {
    const panel = computeFoliaHeroPanelRect(layout, 0, 0, 932, 430, 1);
    expect(panel.width).toBeGreaterThan(278);
    expect(panel.height).toBeGreaterThanOrEqual(278);
    expect(panel.x).toBeGreaterThanOrEqual(14);
    expect(panel.y).toBeGreaterThanOrEqual(14);
    expect(panel.x + panel.width).toBeLessThanOrEqual(932 - 14);
    expect(panel.y + panel.height).toBeLessThanOrEqual(430 - 14);
  });

  it('lyric font follows the setting and grows with panel', () => {
    const small = foliaHeroLyricFontPx(300, 300, 24);
    const biggerSetting = foliaHeroLyricFontPx(430, 330, 32);
    expect(small).toBeGreaterThanOrEqual(19);
    expect(biggerSetting).toBeGreaterThan(small);
    expect(foliaHeroLyricFontPx(430, 330, 16)).toBeLessThan(biggerSetting);
  });
});
