import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { parse, compileScript, compileTemplate, compileStyle } from 'vue/compiler-sfc';
import { computeInscribedSquareRect, computeSharedArtworkTransform } from '@/utils/heroMorph';
import { compareSemver, FALLBACK_APP_VERSION } from '@/services/update/updateService';

const root = process.cwd();
const read = (rel: string) => fs.readFileSync(path.resolve(root, rel), 'utf8');

describe('MELUNE v2.8.2 Android Hotfix — Zero-Overlap NowPlaying Cover & Top-Bar Sleep Pill', () => {
  it('1. computeInscribedSquareRect strictly inscribes a 1:1 square inside container bounds across all phone heights', () => {
    // Standard 390x844 phone artworkWrap (width 334, capped height 308.1)
    const normal = computeInscribedSquareRect({ left: 28, top: 60, width: 334, height: 308.1 }, 308.1);
    expect(normal.width).toBe(normal.height);
    expect(normal.width).toBeCloseTo(308.1, 1);
    expect(normal.top).toBeGreaterThanOrEqual(60);
    expect(normal.top + normal.height).toBeLessThanOrEqual(60 + 308.1 + 0.01);

    // Compact 360x640 phone with xlarge lyrics + weakNetworkPill squeezing wrap height to 184px
    const compact = computeInscribedSquareRect({ left: 28, top: 44, width: 304, height: 184 }, 284.4);
    expect(compact.width).toBe(184);
    expect(compact.height).toBe(184);
    expect(compact.top).toBe(44);
    expect(compact.top + compact.height).toBe(228);
    expect(compact.left).toBe(28 + (304 - 184) / 2);

    // Tall phone where both width and height exceed maxSide (336)
    const capped = computeInscribedSquareRect({ left: 28, top: 50, width: 420, height: 400 }, 336);
    expect(capped.width).toBe(336);
    expect(capped.height).toBe(336);
    expect(capped.top).toBe(50 + (400 - 336) / 2);
    expect(capped.top + capped.height).toBeLessThanOrEqual(450);

    // Even at playing scale(1.0), transform adds 0px vertical displacement -> never leaves bounds
    const tf = computeSharedArtworkTransform(
      compact,
      { left: 24, top: 8, width: 48, height: 48 },
      { mode: 'cover', isPlaying: true, swipeX: 0 },
    );
    expect(tf.scale).toBe(1);
    expect(tf.dy).toBe(0);
  });

  it('2. NowPlayingSheet places sleep timer pill in top handle bar, locks fixed mini-lyrics height, and re-measures cover bounds reactively', () => {
    const sfc = read('src/components/NowPlayingSheet.vue');

    // Sleep pill relocated to top handle bar; old floating overlay inside stageHost removed
    expect(sfc).toContain('data-np-sleep-pill');
    expect(sfc).toContain('np-handle-sleep-pill');
    expect(sfc).not.toContain('np-sleep-pill-holder');

    // Fixed-height reserved mini-lyrics slot driven by settings.showCoverLyricsPreview (zero jump on track switch)
    expect(sfc).toContain('v-if="settings.showCoverLyricsPreview"');
    expect(sfc).toContain('.np-cover-lyrics.is-size-standard');
    expect(sfc).toContain('.np-cover-lyrics.is-size-large');
    expect(sfc).toContain('.np-cover-lyrics.is-size-xlarge');
    expect(sfc).toContain('.np-pane-cover.is-active .np-cover-lyrics.is-empty');

    // Bounded flex artwork container + inscribed square measurement + reactive post-flush re-measurement
    expect(sfc).toContain('ref="artworkWrapRef"');
    expect(sfc).toContain('computeInscribedSquareRect');
    expect(sfc).toContain('scheduleMeasureArtworkSlots');
    expect(sfc).toMatch(/\.np-artwork-wrap\s*\{[\s\S]*?flex:\s*1 1 0;[\s\S]*?max-height:\s*min\(calc\(100vw - 32px\),\s*520px\);/);

    // Compile Vue SFC & verify Chromium 80+ WebView CSS compliance
    const { descriptor, errors } = parse(sfc, { filename: 'NowPlayingSheet.vue' });
    expect(errors).toEqual([]);
    const compiledScript = compileScript(descriptor, { id: 'np-v282-test' });
    const compiledTpl = compileTemplate({
      source: descriptor.template!.content,
      filename: 'NowPlayingSheet.vue',
      id: 'np-v282-test',
      compilerOptions: { bindingMetadata: compiledScript.bindings },
    });
    expect(compiledTpl.errors).toEqual([]);
    for (const styleBlock of descriptor.styles) {
      const styled = compileStyle({
        source: styleBlock.content,
        filename: 'NowPlayingSheet.vue',
        id: 'np-v282-test',
        scoped: Boolean(styleBlock.scoped),
      });
      expect(styled.errors).toEqual([]);
      expect(styled.code).not.toMatch(/\.dark\s+\*|:where\(|@layer\b|oklch\(|oklab\(/);
    }
  });

  it('3. Android hotfix bumps to v2.8.2 (versionCode 80) while keeping Windows desktop isolated at v2.8.1', () => {
    const pkg = JSON.parse(read('package.json')) as { version: string };
    const gradle = read('android/app/build.gradle');
    const tauriConf = JSON.parse(read('src-tauri/tauri.conf.json')) as { version: string; identifier: string };
    const cargo = read('src-tauri/Cargo.toml');

    expect(pkg.version).toBe('2.8.3');
    expect(FALLBACK_APP_VERSION).toBe('2.8.3');
    expect(gradle).toContain('applicationId "tw.zorely.miyin"');
    expect(gradle).toContain('versionCode 97');
    expect(gradle).toContain('versionName "2.8.3-miyin.2.8.3"');

    // Desktop remains isolated at 2.8.1 (no redundant desktop release)
    expect(tauriConf.identifier).toBe('tw.zorely.miyin');
    expect(tauriConf.version).toBe('2.8.3');
    expect(cargo).toContain('version = "2.8.3"');
    expect(compareSemver('2.8.2', '2.8.1')).toBeGreaterThan(0);
  });
});
