import fs from 'node:fs';
import path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import {
  sanitizeFadeInMs,
  sanitizeTargetLufs,
  sanitizeTransitionDurationMs,
  sanitizeTransitionMode,
  useSettingsStore,
} from '@/stores/settings';
import { usePlayerStore } from '@/stores/player';
import { pluginRuntime } from '@/services/plugins/pluginRuntime';
import { computeUtf8Sha256Hex, validatePluginManifest } from '@/services/plugins/registryClient';
import {
  layoutLyricLines,
  renderLyricCanvas,
} from '@/utils/lyricCanvasEngine';
import { zhCN, zhTW, enUS } from '@/i18n/messages';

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

function readRepo(rel: string) {
  return fs.readFileSync(path.resolve(process.cwd(), rel), 'utf8');
}

describe('v2.6.4-beta.2 Canvas 1:1 Fix, Portrait 3-Tab Navigation, Kinetic Folia v2 & EchoMusic Dual-Deck Audio', () => {
  beforeEach(async () => {
    vi.stubGlobal('localStorage', createMemoryStorage());
    setActivePinia(createPinia());
    pluginRuntime.setSafeMode(false);
    await pluginRuntime.unloadAll();
  });

  it('enforces DOM canvas bitmap size reset & watch(stageRef) ResizeObserver across all 3 canvases', () => {
    const wall = readRepo('src/components/FoliaPortraitWallStage.vue');
    expect(wall).toContain('canvas.width !== pxW || canvas.height !== pxH');
    expect(wall).toContain('watch(');
    expect(wall).toContain('stageRef');
    const cfDeck = readRepo('src/components/CoverFlowStage.vue');
    expect(cfDeck).toContain('data-coverflow-deck');
    expect(cfDeck).toContain('ResizeObserver');
    expect(readRepo('src/components/FoliaCanvasMosaicStage.vue')).toContain('canvas.width !== pixelW || canvas.height !== pixelH');

    for (const file of [
      'src/components/FoliaPortraitWallStage.vue',
      'src/components/CoverFlowStage.vue',
      'src/components/FoliaCanvasMosaicStage.vue',
    ]) {
      const src = readRepo(file);
      expect(src).not.toContain('v-html');
      expect(src).not.toContain('aspect-ratio');
      expect(src).not.toContain('color-mix(');
      expect(src).not.toContain(':global(.dark)');
    }
    expect(wall).toContain('/playlist/');
    expect(wall).toContain('/album/');
    expect(wall).toContain('kugouApi.searchAlbums');
    expect(wall).toContain('navigateToArtistRef');
    expect(wall).toContain('ctx.arc(drawX + s * 0.5');
  });

  it('renders clean karaoke lyrics synchronized across portrait/landscape viewports', () => {
    const doc = layoutLyricLines(
      [
        {
          startMs: 1000,
          endMs: 4200,
          text: 'Moonlight shadow falls on quiet water',
          translation: '月影静落澄澈湖面',
          words: [
            { text: 'Moonlight ', startMs: 1000, durationMs: 600 },
            { text: 'shadow ', startMs: 1600, durationMs: 600 },
            { text: 'falls ', startMs: 2200, durationMs: 500 },
            { text: 'on ', startMs: 2700, durationMs: 300 },
            { text: 'quiet ', startMs: 3000, durationMs: 600 },
            { text: 'water', startMs: 3600, durationMs: 600 },
          ],
        },
        {
          startMs: 4500,
          endMs: 8000,
          text: 'Second line preview',
        },
      ],
      {
        viewportWidth: 390,
        viewportHeight: 680,
        fontSize: 'standard',
        showTranslation: true,
        renderMode: 'karaoke',
      },
      (txt: string) => txt.length * 14,
    );

    const drawnTexts: string[] = [];
    const mockCtx = {
      font: '',
      textBaseline: 'top',
      textAlign: 'left',
      fillStyle: '',
      clearRect: vi.fn(),
      fillRect: vi.fn(),
      fillText: vi.fn((text: string) => drawnTexts.push(text)),
      measureText: vi.fn((text: string) => ({ width: text.length * 14 })),
      save: vi.fn(),
      restore: vi.fn(),
      beginPath: vi.fn(),
      rect: vi.fn(),
      clip: vi.fn(),
    } as unknown as CanvasRenderingContext2D;

    renderLyricCanvas({
      ctx: mockCtx,
      doc,
      viewportWidth: 390,
      viewportHeight: 680,
      scrollY: 0,
      activeIndex: 0,
      nowMs: 2000,
      alphas: new Float32Array([1, 0.48]),
      renderMode: 'karaoke',
    });

    expect(drawnTexts.some((s) => s.includes('Moonlight'))).toBe(true);
    expect(drawnTexts.some((s) => s.includes('Second line preview'))).toBe(true);
  });

  it('loads melune-folia v3.0.0 with 2 cover-wall tabs (portrait | landscape) and switches cleanly via payload.value', async () => {
    const foliaDir = path.resolve(process.cwd(), '../melune-plugins/plugins/melune-folia');
    if (!fs.existsSync(foliaDir)) return;

    const manifestRaw = JSON.parse(fs.readFileSync(path.join(foliaDir, 'melune-plugin.json'), 'utf8'));
    const code = fs.readFileSync(path.join(foliaDir, 'index.js'), 'utf8');
    const manifest = validatePluginManifest({ ...manifestRaw, sha256: computeUtf8Sha256Hex(code) });
    expect(manifest.version).toBe('3.1.0');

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
      sourceUrl: 'https://example.com/melune-folia.js',
      enabled: true,
      installedAt: Date.now(),
      updatedAt: Date.now(),
      grantedPermissions: manifest.permissions,
    });

    const portraitView = await pluginRuntime.renderPluginPanel('melune-folia');
    const seg = portraitView?.sections[0]?.blocks[0];
    expect(seg?.type === 'segmented' ? seg.options.map((o) => o.label) : []).toEqual([
      '竖版视界',
      '横屏舞台',
    ]);
    const portraitHero = portraitView?.sections[1]?.blocks[0];
    expect(portraitHero?.type === 'hero-banner' ? portraitHero.primaryAction?.action : '').toBe('openPortraitCoverWall');

    await pluginRuntime.dispatchPluginAction('melune-folia', 'switchUiTab', {
      id: 'folia-ui-tab',
      value: 'landscape',
    });
    const landscapeView = await pluginRuntime.renderPluginPanel('melune-folia');
    const landscapeHero = landscapeView?.sections[1]?.blocks[0];
    expect(landscapeHero?.type === 'hero-banner' ? landscapeHero.primaryAction?.action : '').toBe('previewLandscapeMosaic');

    await pluginRuntime.dispatchPluginAction('melune-folia', 'switchUiTab', {
      id: 'folia-ui-tab',
      value: 'portrait',
    });
    const backToPortrait = await pluginRuntime.renderPluginPanel('melune-folia');
    const backSeg = backToPortrait?.sections[0]?.blocks[0];
    expect(backSeg?.type === 'segmented' ? backSeg.value : '').toBe('portrait');
  });

  it('migrates legacy transitionFadeMs, validates audio settings sanitizers & sleep comfort guard, and adds portrait playMode button', async () => {
    expect(sanitizeTransitionMode('rhythm')).toBe('rhythm');
    expect(sanitizeTransitionMode('bad')).toBe('rhythm');
    expect(sanitizeTransitionDurationMs(0)).toBe(0);
    expect(sanitizeTransitionDurationMs(500)).toBe(1500);
    expect(sanitizeFadeInMs(1040)).toBe(1000);
    expect(sanitizeTargetLufs(-30)).toBe(-24);
    expect(sanitizeTargetLufs(-2)).toBe(-8);

    const settings = useSettingsStore();
    await settings.importSnapshot({ transitionFadeMs: 0, volumeLeveling: true });
    expect(settings.transitionMode).toBe('off');
    expect(settings.volumeLeveling).toBe(true);

    const player = usePlayerStore();
    expect(player.loudnessTelemetry.targetLufs).toBe(-11);
    player.setSleepTimer('15');
    expect(player.sleepGuardActive).toBe(true);
    player.clearSleepTimer();
    expect(player.sleepGuardActive).toBe(false);

    const audioPanel = readRepo('src/components/AudioEngineSettingsPanel.vue');
    expect(audioPanel).toContain('data-audio-engine-panel');
    expect(audioPanel).toContain('data-transition-mode-control');
    expect(audioPanel).toContain('data-leveling-preset-control');
    expect(audioPanel).toContain('data-fadein-toggle');
    expect(audioPanel).not.toContain('data-lufs-slider');
    expect(audioPanel).not.toContain('data-fadein-ms-slider');
    expect(audioPanel).not.toContain('aspect-ratio');
    expect(audioPanel).not.toContain('color-mix(');

    const audioSheet = readRepo('src/components/AudioEffectSheet.vue');
    const settingsPanel = readRepo('src/components/SettingsTabPanel.vue');
    expect(audioSheet).toContain('data-audio-tab-eq');
    expect(audioSheet).toContain('AudioEngineSettingsPanel');
    expect(settingsPanel).toContain('data-settings-audio-entry');

    const nowPlaying = readRepo('src/components/NowPlayingSheet.vue');
    const metaIdx = nowPlaying.indexOf('class="np-meta-row"');
    // v2.4 Apple-style layout: play mode moved from the meta row to the
    // shuffle/repeat transport flanks; meta keeps favorite + more.
    const shuffleIdx = nowPlaying.indexOf('data-np-shuffle-btn');
    const favIdx = nowPlaying.indexOf(":aria-label=\"t('player.favoriteAdd')\"");
    expect(metaIdx).toBeGreaterThan(-1);
    expect(favIdx).toBeGreaterThan(metaIdx);
    expect(shuffleIdx).toBeGreaterThan(favIdx);

    const i18nKeys = [
      'settings.transitionMode.rhythm',
      'settings.beatSyncTitle',
      'settings.fadeInTitle',
      'settings.targetLufsTitle',
      'settings.sleepComfortTitle',
      'settings.lufsTelemetryAtten',
      'np.modeSwitched',
    ] as const;
    for (const k of i18nKeys) {
      expect(zhCN[k].trim().length).toBeGreaterThan(0);
      expect(zhTW[k].trim().length).toBeGreaterThan(0);
      expect(enUS[k].trim().length).toBeGreaterThan(0);
    }
  });
});
