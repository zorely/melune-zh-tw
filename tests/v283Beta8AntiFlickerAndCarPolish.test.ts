import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse, compileScript, compileTemplate } from 'vue/compiler-sfc';
import { shouldShowFormFactorEscapePill } from '@/platform/runtime';
import { FALLBACK_APP_VERSION } from '@/services/update/updateService';

const ROOT = path.resolve(__dirname, '..');
const readApp = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

describe('v2.8.3-beta.8 — Smart Form-Factor Escape Pill, Android Zero-Flicker Collapse/Modals & Native Car Switch', () => {
  it('1. shouldShowFormFactorEscapePill hides floating pill on native Car/TV and wide landscape screens (>= 840dp), keeps it on portrait phones', () => {
    // True Car or TV hardware -> NEVER shows escape pill
    expect(
      shouldShowFormFactorEscapePill({
        override: 'auto',
        detected: 'car',
        activeShell: 'car',
        viewportWidth: 1280,
        viewportHeight: 720,
      }),
    ).toBe(false);
    expect(
      shouldShowFormFactorEscapePill({
        override: 'tv',
        detected: 'tv',
        activeShell: 'tv',
        viewportWidth: 960,
        viewportHeight: 540,
      }),
    ).toBe(false);

    // Aftermarket car head unit / projector / OTT box impersonating tablet (landscape >= 840dp) -> HIDDEN after keep
    expect(
      shouldShowFormFactorEscapePill({
        override: 'car',
        detected: 'tablet',
        activeShell: 'car',
        viewportWidth: 1280,
        viewportHeight: 720,
      }),
    ).toBe(false);
    expect(
      shouldShowFormFactorEscapePill({
        override: 'tv',
        detected: 'tablet',
        activeShell: 'tv',
        viewportWidth: 960,
        viewportHeight: 540,
      }),
    ).toBe(false);

    // Portrait smartphone manually previewing Car or TV -> KEEPS escape pill for safety
    expect(
      shouldShowFormFactorEscapePill({
        override: 'car',
        detected: 'phone',
        activeShell: 'car',
        viewportWidth: 412,
        viewportHeight: 915,
      }),
    ).toBe(true);
    expect(
      shouldShowFormFactorEscapePill({
        override: 'tv',
        detected: 'phone',
        activeShell: 'tv',
        viewportWidth: 390,
        viewportHeight: 844,
      }),
    ).toBe(true);
  });

  it('2. DeviceFormFactorDetector expands domestic car head units, projectors, and OTT boxes cleanly', () => {
    const kt = readApp('android/app/src/main/java/com/xhd2005/puretone/plugins/DeviceFormFactorDetector.kt');
    expect(kt).toContain('TV_HARDWARE_TOKENS');
    expect(kt).toContain('"xgimi"');
    expect(kt).toContain('"dangbei"');
    expect(kt).toContain('"amlogic"');
    expect(kt).toContain('"uis7862"');
    expect(kt).toContain('"deepal"');
    expect(kt).toContain('"avatr"');
    expect(kt).toContain('"lynkco"');
  });

  it('3. All 12 settings/source/device foldables migrate to zero-flicker SmoothCollapse with zero scaleY or am-fold', () => {
    const smoothSrc = readApp('src/components/SmoothCollapse.vue');
    expect(smoothSrc).toContain(':css="false"');
    expect(smoothSrc).toContain('el.scrollHeight');
    expect(smoothSrc).not.toContain('scaleY(');
    expect(smoothSrc).not.toContain('translate3d(');

    const settingsSrc = readApp('src/components/SettingsTabPanel.vue');
    expect(settingsSrc).not.toContain('name="am-fold"');
    expect(settingsSrc.match(/<SmoothCollapse\b/g)?.length ?? 0).toBeGreaterThanOrEqual(10);

    const sourceCardSrc = readApp('src/components/AudioSourcePriorityCard.vue');
    expect(sourceCardSrc).not.toContain('as-fold');
    expect(sourceCardSrc).not.toContain('scaleY(');
    expect(sourceCardSrc).toContain('<SmoothCollapse');

    const devicesSrc = readApp('src/components/LoginDevicesSheet.vue');
    expect(devicesSrc).not.toContain('name="am-fold"');
    expect(devicesSrc).toContain('<SmoothCollapse');
  });

  it('4. UpdateModal pre-warms cleanly, wraps in .lg-sheet-slide, and global .lg-sheet-panel/.pt-pane enforce persistent GPU layers', () => {
    const appSrc = readApp('src/App.vue');
    expect(appSrc).toContain('shouldShowFormFactorEscapePill');
    expect(appSrc).toContain('mountedOverlays.update = true;');

    const updateSrc = readApp('src/components/UpdateModal.vue');
    expect(updateSrc).toContain('class="lg-sheet-slide"');
    expect(updateSrc).not.toContain('sm:items-center sm:justify-center');

    const css = readApp('src/styles/apple-music.css');
    const sheetPanelMatch = css.match(/\.lg-sheet-panel\s*\{[^}]*\}/);
    expect(sheetPanelMatch).not.toBeNull();
    expect(sheetPanelMatch![0]).toContain('transform: translate3d(0, 0, 0)');
    expect(sheetPanelMatch![0]).toContain('backface-visibility: hidden');

    const paneMatch = css.match(/\.pt-pane\s*\{[^}]*\}/);
    expect(paneMatch).not.toBeNull();
    expect(paneMatch![0]).toContain('transform: none');
    expect(paneMatch![0]).not.toContain('translate3d(');

    const activePaneMatch = css.match(/\.pt-pane\.is-active\s*\{[^}]*\}/);
    expect(activePaneMatch).not.toBeNull();
    expect(activePaneMatch![0]).toContain('transform: none');
    expect(activePaneMatch![0]).not.toContain('translate3d(');

    expect(css).not.toContain('scaleY(0.94)');
  });

  it('5. CarShell replaces clipped scale-110 switches with native unscaled .car-switch and compiles all modified SFCs cleanly', () => {
    const carSrc = readApp('src/car/CarShell.vue');
    expect(carSrc).not.toContain('scale-110');
    expect(carSrc).toContain('class="car-switch shrink-0"');

    const carCss = readApp('src/car/car-cockpit.css');
    expect(carCss).toContain('.car-switch {');
    expect(carCss).toContain('width: 54px;');
    expect(carCss).toContain('height: 32px;');
    expect(carCss).not.toMatch(/\boklch\(|\boklab\(|\bcolor-mix\(|:where\(|@layer\b/);

    for (const rel of [
      'src/components/SmoothCollapse.vue',
      'src/components/SettingsTabPanel.vue',
      'src/components/AudioSourcePriorityCard.vue',
      'src/components/LoginDevicesSheet.vue',
      'src/components/UpdateModal.vue',
      'src/car/CarShell.vue',
      'src/App.vue',
    ]) {
      const code = readApp(rel);
      const { descriptor, errors } = parse(code, { filename: rel });
      expect(errors, `${rel} SFC parse errors`).toHaveLength(0);
      const script = compileScript(descriptor, { id: rel });
      if (descriptor.template) {
        const tmpl = compileTemplate({
          source: descriptor.template.content,
          filename: rel,
          id: rel,
          compilerOptions: { bindingMetadata: script.bindings },
        });
        expect(tmpl.errors, `${rel} template compile errors`).toHaveLength(0);
      }
    }
  });

  it('6. Dual-platform metadata and CHANGELOG align cleanly on v2.8.3-beta.8 (versionCode 80)', () => {
    const pkg = JSON.parse(readApp('package.json'));
    const tauri = JSON.parse(readApp('src-tauri/tauri.conf.json'));
    const gradle = readApp('android/app/build.gradle');
    const cargo = readApp('src-tauri/Cargo.toml');
    const changelog = readApp('CHANGELOG.md');
    expect(pkg.version).toBe('2.8.3');
    expect(tauri.version).toBe('2.8.3');
    expect(FALLBACK_APP_VERSION).toBe('2.8.3');
    expect(gradle).toContain('versionCode 96');
    expect(gradle).toContain('versionName "2.8.3-miyin.2.8.2"');
    expect(cargo).toContain('version = "2.8.3"');
    expect(changelog).toContain('## v2.8.3-beta.8');
  });
});
