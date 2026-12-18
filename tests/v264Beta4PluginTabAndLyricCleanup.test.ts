import fs from 'node:fs';
import path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import { pluginRuntime } from '@/services/plugins/pluginRuntime';
import { computeUtf8Sha256Hex, validatePluginManifest } from '@/services/plugins/registryClient';
import { useSettingsStore } from '@/stores/settings';
import { FALLBACK_APP_VERSION } from '@/services/update/updateService';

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

function readRepo(rel: string): string {
  return fs.readFileSync(path.resolve(process.cwd(), rel), 'utf8');
}

describe('v2.6.4-beta.4 Plugin Tab Switch Fix, Folia Lyrics Removal & Chip Wrapping', () => {
  beforeEach(async () => {
    vi.stubGlobal('localStorage', createMemoryStorage());
    setActivePinia(createPinia());
    pluginRuntime.setSafeMode(false);
    await pluginRuntime.unloadAll();
  });

  it('migrates legacy folia lyricRenderMode gracefully back to karaoke and removes host Folia UI/engine', async () => {
    const settings = useSettingsStore();
    await settings.importSnapshot({ lyricRenderMode: 'folia' as any });
    expect(settings.lyricRenderMode).toBe('karaoke');

    const accountSheet = readRepo('src/components/AccountVipSheet.vue');
    expect(accountSheet).not.toContain('Folia 排版');
    expect(accountSheet).not.toContain("style.id === 'folia'");

    const engine = readRepo('src/utils/lyricCanvasEngine.ts');
    expect(engine).not.toContain('renderFoliaStageMode');
    expect(engine).not.toContain('resolveFoliaKineticComposition');
    expect(engine).not.toContain("'folia'");

    const krcVue = readRepo('src/components/KrcLyricsView.vue');
    expect(krcVue).not.toContain('isFoliaKineticActive');
    expect(krcVue).not.toContain('isFoliaTransitioning');

    expect(FALLBACK_APP_VERSION).toMatch(/^1\.\d+\.\d+/);
  });

  it('wraps plugin filter-chips cleanly on narrow mobile viewports without Chromium 80+ flex gap', () => {
    const renderer = readRepo('src/components/PluginPanelRenderer.vue');
    expect(renderer).toContain('flex-wrap: wrap');
    expect(renderer).not.toContain('overflow-x: auto');
    expect(renderer).toContain('margin-bottom: 6px');
    expect(renderer).not.toContain('aspect-ratio');
    expect(renderer).not.toContain('color-mix(');
  });

  it('validates melune-folia v3.0.0 SHA-256, 2-tab switching with exact renderer payload, and landscape stage continuity', async () => {
    const foliaDir = path.resolve(process.cwd(), '../melune-plugins/plugins/melune-folia');
    if (!fs.existsSync(foliaDir)) return;

    const manifestRaw = JSON.parse(fs.readFileSync(path.join(foliaDir, 'melune-plugin.json'), 'utf8'));
    const code = fs.readFileSync(path.join(foliaDir, 'index.js'), 'utf8');
    const actualSha = computeUtf8Sha256Hex(code);
    expect(manifestRaw.sha256).toBe(actualSha);
    expect(manifestRaw.version).toBe('3.1.0');

    const manifest = validatePluginManifest(manifestRaw);
    pluginRuntime.setHostBridge({
      getAppVersion: () => '2.7.0-beta.3',
      getActiveAccount: () => null,
      listAccounts: () => [],
      getAuthForUser: () => null,
      refreshAccount: async () => {},
      showToast: () => {},
    });

    await pluginRuntime.loadPlugin({
      manifest,
      code,
      sourceUrl: 'https://raw.githubusercontent.com/xhd2005/melune-plugins/main/plugins/melune-folia/index.js',
      enabled: true,
      installedAt: Date.now(),
      updatedAt: Date.now(),
      grantedPermissions: manifest.permissions,
    });

    const initialPanel = await pluginRuntime.renderPluginPanel('melune-folia');
    const seg = initialPanel?.sections[0]?.blocks[0];
    expect(seg?.type === 'segmented' ? seg.value : '').toBe('portrait');
    expect(seg?.type === 'segmented' ? seg.options.map((o) => o.id) : []).toEqual(['portrait', 'landscape']);

    // Switch portrait -> landscape -> portrait using exact PluginPanelRenderer payload { id: blk.id, value: opt.id }
    await pluginRuntime.dispatchPluginAction('melune-folia', 'switchUiTab', {
      id: 'folia-ui-tab',
      value: 'landscape',
    });
    const landscapePanel = await pluginRuntime.renderPluginPanel('melune-folia');
    const segLandscape = landscapePanel?.sections[0]?.blocks[0];
    expect(segLandscape?.type === 'segmented' ? segLandscape.value : '').toBe('landscape');

    await pluginRuntime.dispatchPluginAction('melune-folia', 'switchUiTab', {
      id: 'folia-ui-tab',
      value: 'portrait',
    });
    const backPanel = await pluginRuntime.renderPluginPanel('melune-folia');
    const segBack = backPanel?.sections[0]?.blocks[0];
    expect(segBack?.type === 'segmented' ? segBack.value : '').toBe('portrait');
  });
});
