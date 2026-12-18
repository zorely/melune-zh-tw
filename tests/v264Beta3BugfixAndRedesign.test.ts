import fs from 'node:fs';
import path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import { echoSystem } from '@/native/echoSystem';
import { useSettingsStore } from '@/stores/settings';
import { computeCoverFlowCanvasCard } from '@/utils/heroMorph';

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

describe('v2.6.4-beta.3 Bugfixes, Audio Minimalism, Panoramic CoverFlow & Global Haptics', () => {
  beforeEach(() => {
    vi.stubGlobal('localStorage', createMemoryStorage());
    setActivePinia(createPinia());
  });

  it('isolates DefaultLoadControl per ExoPlayer deck to eliminate cross-thread IllegalStateException', () => {
    const svc = readRepo('android/app/src/main/java/com/xhd2005/puretone/player/EchoPlaybackService.kt');
    expect(svc).toContain('fun createDeckLoadControl(): DefaultLoadControl');
    expect(svc).toContain('val deckLoadControl = createDeckLoadControl()');
    expect(svc).toContain('.setLoadControl(deckLoadControl)');
    expect(svc).not.toContain('buildPlaybackDeck(0, "deckA", mediaSourceFactory, loadControl, audioAttributes)');
    expect(svc).not.toContain('buildPlaybackDeck(1, "deckB", mediaSourceFactory, loadControl, audioAttributes)');
    // Perceptual logarithmic fade-in curve
    expect(svc).toContain('if (to > from) {\n                    progress * progress');
  });

  it('closes NowPlayingSheet overlay when jumping from Portrait Cover Wall to albums, playlists, or artists', () => {
    const wall = readRepo('src/components/FoliaPortraitWallStage.vue');
    expect(wall).toContain('function closeWallAndNowPlaying()');
    expect(wall).toContain('ui.nowPlayingLandscape = false;');
    expect(wall).toContain('ui.nowPlayingOpen = false;');
    expect(wall).toContain('MAX_CACHE = 160');
    expect(wall).toContain('MAX_SPRITE_CACHE = 80');
    expect(wall).toContain('fixCoverUrl');
    expect(wall).toContain('getResolvedPlaylistCovers');
    expect(wall).toContain('entry.retries < 2');
  });

  it('removes LibraryView Folia Portrait Wall shortcut card while preserving Chromium 80 CSS safety', () => {
    const lib = readRepo('src/views/LibraryView.vue');
    expect(lib).not.toContain('data-library-folia-wall-entry');
    expect(lib).not.toContain('竖版封面视界');

    for (const file of [
      'src/views/LibraryView.vue',
      'src/components/FoliaPortraitWallStage.vue',
      'src/components/AudioEngineSettingsPanel.vue',
      'src/components/CoverFlowStage.vue',
      'src/components/AccountVipSheet.vue',
      'src/App.vue',
    ]) {
      const src = readRepo(file);
      expect(src).not.toContain('v-html');
      expect(src).not.toContain('aspect-ratio');
      expect(src).not.toContain('color-mix(');
      expect(src).not.toContain('oklch(');
      expect(src).not.toContain(':global(.dark)');
    }
    const npSrc = readRepo('src/components/NowPlayingSheet.vue');
    expect(npSrc).not.toContain('v-html');
    expect(npSrc).not.toContain('color-mix(');
    expect(npSrc).not.toContain('oklch(');
    expect(npSrc).not.toContain(':global(.dark)');
  });

  it('redesigns AudioEngineSettingsPanel to 3 simple everyday controls without numeric sliders', () => {
    const panel = readRepo('src/components/AudioEngineSettingsPanel.vue');
    expect(panel).toContain('SegmentedControl');
    expect(panel).toContain('data-transition-mode-control');
    expect(panel).toContain('data-leveling-preset-control');
    expect(panel).toContain('data-fadein-toggle');
    // v1.0.1：crossfade 時長滑桿為使用者需求，允許 range；其餘數值滑桿仍不進日常面板。
    expect(panel).toContain('crossfade');
    expect(panel).not.toContain('ITU-R BS.1770');
    expect(panel).not.toContain('lufsTelemetry');
  });

  it('removes NowPlaying bottom audio DSP blue dot and moves Toast pill above bottom bars', () => {
    const np = readRepo('src/components/NowPlayingSheet.vue');
    expect(np).not.toContain('np-dsp-dot');
    expect(np).not.toContain('hasActiveAudioDsp');

    const app = readRepo('src/App.vue');
    expect(app).toContain('data-app-toast-pill');
    expect(app).toContain('top-[calc(var(--safe-top)+12px)]');
    expect(app).not.toContain('bottom-[calc(var(--safe-bottom)+92px)]');
  });

  it('expands landscape 3D CoverFlow deck cleanly across wide viewports with layered overlap', () => {
    const cf = readRepo('src/components/CoverFlowStage.vue');
    expect(cf).toContain('center - 8');
    expect(cf).toContain('center + 8');
    expect(cf).toContain('data-coverflow-deck');
    expect(cf).toContain('300');

    const wing4Right = computeCoverFlowCanvasCard(4, 200, 500, 200);
    const wing4Left = computeCoverFlowCanvasCard(-4, 200, 500, 200);
    expect(wing4Right.alpha).toBeGreaterThan(0.35);
    expect(wing4Right.cx - wing4Left.cx).toBeGreaterThan(480);
    expect(wing4Right.rightX - wing4Left.leftX).toBeGreaterThan(560);
  });

  it('persists global hapticsEnabled toggle and silences web/native haptics when disabled', async () => {
    const vibrateMock = vi.fn();
    vi.stubGlobal('navigator', { vibrate: vibrateMock });

    const settings = useSettingsStore();
    expect(settings.hapticsEnabled).toBe(true);
    await echoSystem.setHapticsEnabled(true);
    echoSystem.haptic('light');
    expect(vibrateMock).toHaveBeenCalledTimes(1);

    await settings.importSnapshot({ hapticsEnabled: false });
    await Promise.resolve();
    expect(settings.hapticsEnabled).toBe(false);
    expect(echoSystem.getHapticsEnabled()).toBe(false);

    vibrateMock.mockClear();
    echoSystem.haptic('heavy');
    expect(vibrateMock).not.toHaveBeenCalled();

    // Restore clean default
    await echoSystem.setHapticsEnabled(true);

    const ktPlugin = readRepo('android/app/src/main/java/com/xhd2005/puretone/plugins/EchoSystemPlugin.kt');
    expect(ktPlugin).toContain('fun setHapticsEnabled(call: PluginCall)');
    expect(ktPlugin).toContain('isHapticsEnabled(context.applicationContext)');
  });
});
