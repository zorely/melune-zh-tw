import fs from 'node:fs';
import path from 'node:path';
import { createPinia, setActivePinia } from 'pinia';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { zhCN, zhTW, enUS } from '@/i18n/messages';
import { pluginRuntime } from '@/services/plugins/pluginRuntime';
import { computeUtf8Sha256Hex, validatePluginManifest } from '@/services/plugins/registryClient';
import { FALLBACK_APP_VERSION } from '@/services/update/updateService';
import { useUiStore } from '@/stores/ui';
import { computeCoverFlowCanvasCard, hitTestCoverFlowCanvasCard } from '@/utils/heroMorph';
import { getTargetLineAlpha } from '@/utils/lyricCanvasEngine';

function createMemoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear() {
      map.clear();
    },
    getItem(key: string) {
      return map.has(key) ? map.get(key)! : null;
    },
    key(index: number) {
      return Array.from(map.keys())[index] ?? null;
    },
    removeItem(key: string) {
      map.delete(key);
    },
    setItem(key: string, value: string) {
      map.set(key, String(value));
    },
  };
}

describe('v2.6.3 Single-Canvas 3D CoverFlow, Landscape Stage Sync & Folia UX Polish', () => {
  beforeEach(async () => {
    vi.stubGlobal('localStorage', createMemoryStorage());
    setActivePinia(createPinia());
    pluginRuntime.setSafeMode(false);
    await pluginRuntime.unloadAll();
  });

  it('computes symmetric 3D trapezoid geometry & accurate painter-order hit-testing on single canvas', () => {
    const center = computeCoverFlowCanvasCard(0, 180, 450, 230);
    expect(center.zOrder).toBe(1000);
    expect(center.alpha).toBe(1);
    expect(center.scale).toBe(1);
    expect(center.cx).toBeCloseTo(450, 2);
    expect(center.drawW).toBeCloseTo(180, 2);
    expect(center.leftH).toBeCloseTo(180, 2);
    expect(center.rightH).toBeCloseTo(180, 2);

    const right = computeCoverFlowCanvasCard(1, 180, 450, 230);
    const left = computeCoverFlowCanvasCard(-1, 180, 450, 230);
    expect(right.cx + left.cx).toBeCloseTo(900, 1);
    expect(right.leftH).toBeGreaterThan(right.rightH);
    expect(left.rightH).toBeGreaterThan(left.leftH);
    expect(right.zOrder).toBeLessThan(center.zOrder);
    expect(left.zOrder).toBe(right.zOrder);

    const items = [
      { queueIndex: 0, geom: left },
      { queueIndex: 1, geom: center },
      { queueIndex: 2, geom: right },
    ];
    expect(hitTestCoverFlowCanvasCard(items, 450, 230)?.queueIndex).toBe(1);
    expect(hitTestCoverFlowCanvasCard(items, Math.round(right.cx + 24), 230)?.queueIndex).toBe(2);
    expect(hitTestCoverFlowCanvasCard(items, Math.round(left.cx - 24), 230)?.queueIndex).toBe(0);
    expect(hitTestCoverFlowCanvasCard(items, 10, 10)).toBeNull();
  });

  it('decouples session stage switches from saved default, wires previewLandscapeStage & isolates HUD layers', () => {
    const read = (rel: string) => fs.readFileSync(path.resolve(process.cwd(), rel), 'utf8');

    const ui = useUiStore();
    ui.openNowPlayingLandscape('mosaic');
    expect(ui.nowPlayingOpen).toBe(true);
    expect(ui.nowPlayingLandscape).toBe(true);
    expect(ui.requestedLandscapeStage).toBe('mosaic');
    ui.setNowPlayingLandscape(false);
    expect(ui.requestedLandscapeStage).toBeNull();

    const cfVue = read('src/components/CoverFlowStage.vue');
    expect(cfVue).toContain('data-coverflow-deck');
    expect(cfVue).toContain('computeCoverFlowCanvasCard');
    expect(cfVue).toContain('elementFromPoint');
    expect(cfVue).toContain('cf-bottom-bar');
    expect(cfVue).not.toContain('will-change');
    expect(cfVue).not.toContain('aspect-ratio');
    expect(cfVue).not.toContain('color-mix(');
    expect(cfVue).not.toContain(':global(.dark)');

    const lsVue = read('src/components/LandscapeStudioStage.vue');
    expect(lsVue).toContain('userOverrodeModeInSession');
    expect(lsVue).toContain('ui.requestedLandscapeStage');
    expect(lsVue).toContain('isolation: isolate');
    expect(lsVue).not.toContain('settings.landscapeDefaultMode = next');

    const accountVue = read('src/components/SettingsTabPanel.vue');
    expect(accountVue).toContain('data-landscape-default-mode-setting');
    expect(accountVue).toContain('effectiveLandscapeDefaultMode');
    expect(accountVue).toContain('landscapeDefaultModeOptions');
    expect(zhCN['settings.landscapeDefaultMode']).toBe('默认横屏舞台');
    expect(zhTW['settings.landscapeDefaultMode']).toBe('預設橫屏舞台');
    expect(enUS['settings.landscapeDefaultMode']).toBe('Default Landscape Stage');
  });

  it('verifies mosaic reactivity, switch busy locks & wrapped chip rail', () => {
    const read = (rel: string) => fs.readFileSync(path.resolve(process.cwd(), rel), 'utf8');

    const mosaicVue = read('src/components/FoliaCanvasMosaicStage.vue');
    expect(mosaicVue).toContain("props.stageOptions?.contrast === 'high'");
    expect(mosaicVue).toContain('props.stageOptions?.highlightGlow !== false');
    expect(mosaicVue).toContain('props.stageOptions?.autoRecenter');
    expect(mosaicVue).toContain('layout.gap >= 6 ? 8 : 4');

    const rendererVue = read('src/components/PluginPanelRenderer.vue');
    expect(rendererVue).toContain(':disabled="Boolean(actingKey)"');
    expect(rendererVue).toContain('flex-wrap: wrap');

    const pkg = JSON.parse(read('package.json')) as { version: string };
    expect(pkg.version).toBe('2.8.3');
    expect(FALLBACK_APP_VERSION).toBe(pkg.version);
    const gradle = read('android/app/build.gradle');
    expect(gradle).toContain('versionCode 92');
    expect(gradle).toContain(`versionName "${pkg.version}-miyin.2.6.3"`);
  });

  it('verifies melune-folia v3.1.0 2-tab panel feedback, short chip labels & one-tap landscape preview when present', async () => {
    const foliaDir = path.resolve(process.cwd(), '../melune-plugins/plugins/melune-folia');
    if (!fs.existsSync(foliaDir)) return;

    const manifestRaw = JSON.parse(fs.readFileSync(path.join(foliaDir, 'melune-plugin.json'), 'utf8'));
    const code = fs.readFileSync(path.join(foliaDir, 'index.js'), 'utf8');
    const manifest = validatePluginManifest({ ...manifestRaw, sha256: computeUtf8Sha256Hex(code) });
    expect(manifest.version).toBe('3.1.0');
    expect(manifest.name.length).toBeLessThanOrEqual(4);

    let landscapeStage = 'studio';
    const previewedStages: string[] = [];
    const toasts: string[] = [];

    pluginRuntime.setHostBridge({
      getAppVersion: () => '2.7.0-beta.3',
      getActiveAccount: () => null,
      listAccounts: () => [],
      getAuthForUser: () => null,
      refreshAccount: async () => {},
      showToast: (msg) => toasts.push(msg),
      getLandscapeStage: () => landscapeStage,
      setLandscapeStage: (id) => {
        landscapeStage = id;
      },
      previewLandscapeStage: (id) => {
        previewedStages.push(id);
        return true;
      },
    });

    const ok = await pluginRuntime.loadPlugin({
      manifest,
      code,
      sourceUrl: 'https://example.com/melune-folia.js',
      enabled: true,
      installedAt: Date.now(),
      updatedAt: Date.now(),
      grantedPermissions: manifest.permissions,
    });
    expect(ok).toBe(true);

    // Tab 1 (portrait default) -> switch to Tab 2 (landscape) using { id: 'folia-ui-tab', value: 'landscape' }
    const portraitView = await pluginRuntime.renderPluginPanel('melune-folia');
    const topSeg = portraitView?.sections?.[0]?.blocks?.[0];
    expect(topSeg?.type).toBe('segmented');
    expect(topSeg?.type === 'segmented' ? topSeg.value : '').toBe('portrait');

    await pluginRuntime.dispatchPluginAction('melune-folia', 'switchUiTab', {
      id: 'folia-ui-tab',
      value: 'landscape',
    });
    const view = await pluginRuntime.renderPluginPanel('melune-folia');
    const allBlocks = (view?.sections || []).flatMap((s) => s.blocks);
    const hero = allBlocks.find((b) => b.type === 'hero-banner');
    expect(hero?.type === 'hero-banner' ? hero.primaryAction?.action : '').toBe('previewLandscapeMosaic');
    const gapChips = allBlocks.find((b) => b.type === 'filter-chips' && b.items[0]?.id === 'gap-0');
    expect(gapChips?.type === 'filter-chips' ? gapChips.items.map((i) => i.label) : []).toEqual([
      '无缝 0px',
      '微缝 2px',
      '宽松 6px',
    ]);

    await pluginRuntime.dispatchPluginAction('melune-folia', 'setGap', { gap: 6 });
    const mosaicAfterGap = pluginRuntime.getRegisteredLandscapeStages().find((s) => s.id === 'mosaic');
    expect(mosaicAfterGap?.options?.gap).toBe(6);
    await pluginRuntime.dispatchPluginAction('melune-folia', 'toggleRimGlow', {});
    const mosaicAfterRim = pluginRuntime.getRegisteredLandscapeStages().find((s) => s.id === 'mosaic');
    expect(mosaicAfterRim?.options?.rimGlow).toBe(false);
    await pluginRuntime.dispatchPluginAction('melune-folia', 'previewLandscapeMosaic', {});
    expect(previewedStages).toEqual(['mosaic']);
    expect(toasts.length).toBeGreaterThanOrEqual(2);
  });
});
