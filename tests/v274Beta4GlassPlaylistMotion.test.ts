import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { compileTemplate, parse as parseSfc } from 'vue/compiler-sfc';
import {
  computeLiquidGlassVars,
  DEFAULT_LIQUID_GLASS_PRESET,
  LIQUID_GLASS_PRESETS,
  presetToLegacyIntensity,
  sanitizeLiquidGlassPreset,
} from '@/utils/liquidGlassTheme';
import { computeEdgeSwipeSettleMs } from '@/composables/useEdgeSwipeBack';
import { extractVersionChangelog, parseStructuredChangelog } from '@/utils/changelogParser';
import { FALLBACK_APP_VERSION } from '@/services/update/updateService';

const rootDir = path.resolve(__dirname, '..');
const read = (rel: string) => fs.readFileSync(path.join(rootDir, rel), 'utf-8');

describe('MELUNE v2.7.4-beta.4 — 4-Tier Optical Liquid Glass, Ergonomic Playlist Layout & Full-Chain iOS 26 Springs', () => {
  it('Pillar 1: 4-tier optical Liquid Glass presets deliver unmistakable contrast, bottom-veil refraction fade & legacy migration', () => {
    expect(DEFAULT_LIQUID_GLASS_PRESET).toBe('crystal');
    expect(LIQUID_GLASS_PRESETS).toEqual(['off', 'frosted', 'liquid', 'crystal']);

    // String sanitization + backward-compatible numeric intensity migration
    expect(sanitizeLiquidGlassPreset('off')).toBe('off');
    expect(sanitizeLiquidGlassPreset('frosted')).toBe('frosted');
    expect(sanitizeLiquidGlassPreset('liquid')).toBe('liquid');
    expect(sanitizeLiquidGlassPreset('crystal')).toBe('crystal');
    expect(sanitizeLiquidGlassPreset(0)).toBe('off');
    expect(sanitizeLiquidGlassPreset(1)).toBe('frosted');
    expect(sanitizeLiquidGlassPreset(44)).toBe('frosted');
    expect(sanitizeLiquidGlassPreset(45)).toBe('liquid');
    expect(sanitizeLiquidGlassPreset(65)).toBe('liquid');
    expect(sanitizeLiquidGlassPreset(80)).toBe('liquid');
    expect(sanitizeLiquidGlassPreset(81)).toBe('crystal');
    expect(sanitizeLiquidGlassPreset(100)).toBe('crystal');
    expect(sanitizeLiquidGlassPreset(undefined)).toBe('crystal');
    expect(sanitizeLiquidGlassPreset('unknown')).toBe('crystal');

    expect(presetToLegacyIntensity('off')).toBe(0);
    expect(presetToLegacyIntensity('frosted')).toBe(35);
    expect(presetToLegacyIntensity('liquid')).toBe(65);
    expect(presetToLegacyIntensity('crystal')).toBe(100);

    for (const isDark of [false, true]) {
      const off = computeLiquidGlassVars('off', isDark);
      const frosted = computeLiquidGlassVars('frosted', isDark);
      const liquid = computeLiquidGlassVars('liquid', isDark);
      const crystal = computeLiquidGlassVars('crystal', isDark);

      // Distinct 5-layer iOS 26 optical blur, saturation & veil progression (recalibrated for zero ghosting)
      expect(off['--lg-blur']).toBe('0px');
      expect(frosted['--lg-blur']).toBe('32px');
      expect(liquid['--lg-blur']).toBe('26px');
      expect(crystal['--lg-blur']).toBe('30px');

      expect(off['--lg-sat']).toBe('100%');
      expect(parseInt(frosted['--lg-sat'], 10)).toBeGreaterThanOrEqual(155);
      expect(parseInt(liquid['--lg-sat'], 10)).toBeGreaterThanOrEqual(190);
      expect(parseInt(crystal['--lg-sat'], 10)).toBeGreaterThanOrEqual(185);

      expect(off['--lg-veil-opacity']).toBe('1');
      expect(Number(frosted['--lg-veil-opacity'])).toBeGreaterThanOrEqual(0.85);
      expect(Number(liquid['--lg-veil-opacity'])).toBeGreaterThanOrEqual(0.65);
      expect(Number(crystal['--lg-veil-opacity'])).toBeGreaterThanOrEqual(0.75);

      expect(off['--lg-specular']).toBe('none');

      // 5-layer iOS 26 optical border + Chromium 80+ CSS compliance across all 4 tiers
      for (const vars of [off, frosted, liquid, crystal]) {
        expect(['0.5px', '1px']).toContain(vars['--lg-border-width']);
        expect(vars['--lg-outer-ring']).toBeTruthy();
        // Ensure zero Chromium <111 CSS functions
        for (const [k, v] of Object.entries(vars)) {
          expect(v, `${k} (${isDark ? 'dark' : 'light'})`).not.toContain('color-mix(');
          expect(v, `${k} (${isDark ? 'dark' : 'light'})`).not.toContain('oklch(');
          expect(v, `${k} (${isDark ? 'dark' : 'light'})`).not.toContain('oklab(');
        }
      }
    }

    // Bottom sheets must stay cleanly decoupled from capsule specular highlights
    const css = read('src/styles/apple-music.css');
    const sheetBlock = css.match(/\.lg-sheet-panel\s*\{[\s\S]*?\}/);
    expect(sheetBlock).toBeTruthy();
    expect(sheetBlock![0]).not.toContain('var(--lg-specular)');
    expect(sheetBlock![0]).toContain('border-top: 0.5px solid var(--hairline)');

    // Settings replaces range slider with 4-option SegmentedControl
    const settingsPanel = read('src/components/SettingsTabPanel.vue');
    expect(settingsPanel).toContain('data-liquid-glass-control');
    // v2.8.1: lyric font size slider legitimately uses type=range; glass control must not.
    expect(settingsPanel).toContain('data-lyric-font-px-slider');
    expect(settingsPanel).not.toContain('data-liquid-glass-slider');

    // AppShell binds .bottom-veil opacity dynamically so refraction shines through
    const appShell = read('src/layouts/AppShell.vue');
    expect(appShell).toContain('var(--lg-veil-opacity');
    expect(appShell).not.toContain('is-receded');
  });

  it('Pillar 2: PlaylistDetailView uses inline title edit pencil, song-list toolbar & slim 2-button sticky header', () => {
    const view = read('src/views/PlaylistDetailView.vue');

    // Inline edit button beside <h1> title
    expect(view).toContain('data-playlist-edit-btn');
    expect(view).toContain('pl-inline-edit-btn');

    // Compact song-list toolbar directly above Track #1
    expect(view).toContain('data-playlist-list-toolbar');
    expect(view).toContain('data-playlist-search-btn');
    expect(view).toContain('data-playlist-batch-btn');

    // Search action preserved in ··· management sheet for deep-scrolled access
    expect(view).toContain('data-playlist-sheet-search-btn');

    // Awkward secondary Hero management pill bar is gone
    expect(view).not.toContain('Secondary Playlist Management Pill Bar');

    // Guarded features preserved
    expect(view).toContain('data-playlist-edit-sheet');
    expect(view).toContain('playlistMutationSeq');
    expect(view).toContain('data-batch-download-btn');
    expect(view).toContain('data-batch-download-confirm');
    expect(view).not.toContain('data-playlist-download-btn');
    expect(view).not.toContain('name="lg-dialog"');
  });

  it('Pillar 3: Full-chain iOS 26 lively springs preserve zero-flicker Android WebView guardrails', () => {
    const css = read('src/styles/apple-music.css');
    expect(css).toContain('--spring-ease: cubic-bezier(0.32, 0.72, 0, 1)');
    expect(css).toContain('--spring-snappy:');
    expect(css).toContain('--spring-pop:');
    expect(css).toContain('.am-fold-enter-active');
    expect(css).toContain('transition: left 220ms var(--spring-pop)');

    // AppShell TabBar indicator spring + active icon pop
    const appShell = read('src/layouts/AppShell.vue');
    expect(appShell).toContain('transition: transform 360ms var(--spring-pop)');
    expect(appShell).toContain('@keyframes am-tab-pop');

    // MiniPlayer smooth track crossfade + play/pause micro-scale
    const mini = read('src/components/MiniPlayerPill.vue');
    expect(mini).toContain('name="mini-track"');
    expect(mini).toContain('name="mini-icon-pop"');

    // NowPlayingSheet heart pop + tactile transport controls + play/pause icon swap
    const np = read('src/components/NowPlayingSheet.vue');
    expect(np).toContain('is-heart-pop');
    expect(np).toContain('@keyframes np-heart-btn-pop');
    expect(np).toContain('np-transport-btn');
    expect(np).toContain('name="np-play-swap"');

    // SongRow checkbox spring bounce + snappy swipe settle
    const row = read('src/components/SongRow.vue');
    expect(row).toContain('song-check-pop');
    expect(row).toContain('var(--spring-snappy)');

    // SettingsTabPanel smooth zero-flicker height collapsible panels
    const settingsPanel = read('src/components/SettingsTabPanel.vue');
    expect(settingsPanel).toContain('<SmoothCollapse');

    // Edge swipe-back velocity-adaptive commit settle duration
    expect(computeEdgeSwipeSettleMs(0)).toBe(250);
    expect(computeEdgeSwipeSettleMs(600)).toBeLessThan(220);
    expect(computeEdgeSwipeSettleMs(1600)).toBe(155);
  });

  it('aligns v2.7.4-beta.5 metadata & App Store structured CHANGELOG cleanly', () => {
    const pkg = JSON.parse(read('package.json'));
    const gradle = read('android/app/build.gradle');
    expect(pkg.version).toBe('2.8.3');
    expect(FALLBACK_APP_VERSION).toBe('2.8.3');
    expect(gradle).toContain('versionCode 97');
    expect(gradle).toContain('versionName "2.8.3-miyin.2.8.3"');

    const changelog = read('CHANGELOG.md');
    for (const ver of ['2.7.4-beta.4', '2.7.4-beta.5']) {
      const body = extractVersionChangelog(changelog, ver);
      expect(body).not.toMatch(/\.kt\)|\.ts\)|\.vue\)/);
      const parsed = parseStructuredChangelog(body);
      expect(parsed.headline.length).toBeGreaterThan(6);
      expect(parsed.highlights.length).toBe(3);
    }
  });

  it('compiles all modified Vue SFCs cleanly with zero Chromium 80+ CSS or v-html regressions', () => {
    const sfcs = [
      'src/views/PlaylistDetailView.vue',
      'src/layouts/AppShell.vue',
      'src/components/MiniPlayerPill.vue',
      'src/components/NowPlayingSheet.vue',
      'src/components/SongRow.vue',
      'src/components/SettingsTabPanel.vue',
    ];
    for (const rel of sfcs) {
      const src = read(rel);
      expect(src, `${rel} must never use v-html`).not.toContain('v-html');
      expect(src, `${rel} must never use :global(.dark)`).not.toContain(':global(.dark)');
      expect(src, `${rel} must never use color-mix(`).not.toContain('color-mix(');
      expect(src, `${rel} must never use oklch(`).not.toContain('oklch(');
      expect(src, `${rel} must never use oklab(`).not.toContain('oklab(');

      const parsed = parseSfc(src, { filename: rel });
      expect(parsed.errors, `${rel} SFC parse errors`).toEqual([]);
      if (parsed.descriptor.template) {
        const compiled = compileTemplate({
          source: parsed.descriptor.template.content,
          filename: rel,
          id: `v274b4-${path.basename(rel)}`,
        });
        expect(compiled.errors, `${rel} template compile errors`).toEqual([]);
      }
    }
  });
});
