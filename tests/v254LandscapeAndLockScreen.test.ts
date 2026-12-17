import fs from 'node:fs';
import path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import {
  computeOrientationStageClass,
  doesViewportMatchOrientation,
} from '@/utils/orientationTransition';
import { useSettingsStore } from '@/stores/settings';
import { usePlayerStore } from '@/stores/player';
import { enUS, zhCN, zhTW } from '@/i18n/messages';

vi.mock('@/services/playback/urlResolver', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/services/playback/urlResolver')>();
  return {
    ...actual,
    resolvePlayableStream: vi.fn().mockRejectedValue(new Error('offline-test-stub')),
  };
});

function createMemoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear: () => map.clear(),
    getItem: (key: string) => map.get(key) ?? null,
    key: (index: number) => Array.from(map.keys())[index] ?? null,
    removeItem: (key: string) => {
      map.delete(key);
    },
    setItem: (key: string, value: string) => {
      map.set(key, String(value));
    },
  };
}

const readFile = (rel: string) => fs.readFileSync(path.resolve(process.cwd(), rel), 'utf8');

describe('v2.5.4 Two-Phase Landscape Choreography, Direct Previous & Native Editorial Lock Screen', () => {
  beforeEach(() => {
    vi.stubGlobal('localStorage', createMemoryStorage());
    setActivePinia(createPinia());
  });

  it('validates orientation choreography viewport matching and GPU stage class helpers', () => {
    expect(doesViewportMatchOrientation(844, 390, true)).toBe(true);
    expect(doesViewportMatchOrientation(390, 844, true)).toBe(false);
    expect(doesViewportMatchOrientation(390, 844, false)).toBe(true);
    expect(doesViewportMatchOrientation(844, 390, false)).toBe(false);
    expect(doesViewportMatchOrientation(0, 844, true)).toBe(false);
    expect(doesViewportMatchOrientation(Number.NaN, 844, false)).toBe(false);

    expect(computeOrientationStageClass('idle')).toBe('');
    expect(computeOrientationStageClass('fading-out')).toBe('is-rot-fading-out');
    expect(computeOrientationStageClass('rotating')).toBe('is-rot-hidden');
    expect(computeOrientationStageClass('revealing')).toBe('is-rot-revealing');
  });

  it('always switches directly to the previous track even when played past 5 seconds', async () => {
    const player = usePlayerStore();
    player.queue = [
      { id: 's1', hash: 'HASH1', title: 'Track One', artist: 'Artist A', album: 'Album A', coverUrl: '', duration: 220 },
      { id: 's2', hash: 'HASH2', title: 'Track Two', artist: 'Artist B', album: 'Album B', coverUrl: '', duration: 240 },
      { id: 's3', hash: 'HASH3', title: 'Track Three', artist: 'Artist C', album: 'Album C', coverUrl: '', duration: 200 },
    ];
    player.currentIndex = 1;
    player.currentTimeMs = 65_000;

    // Trigger previous() — must decrement currentIndex directly to 0 instead of restarting Track Two at 0ms
    const prevPromise = player.previous();
    expect(player.currentIndex).toBe(0);
    await prevPromise.catch(() => undefined);
    expect(player.currentIndex).toBe(0);

    // Wrap around from 0 -> last track (index 2) even when well past 5s
    player.currentTimeMs = 90_000;
    const wrapPromise = player.previous();
    expect(player.currentIndex).toBe(2);
    await wrapPromise.catch(() => undefined);
    expect(player.currentIndex).toBe(2);
  });

  it('ensures full-screen customLockScreen option and UI card are removed while showLockScreenLyrics remains', () => {
    const settings = useSettingsStore();
    expect(settings.showLockScreenLyrics).toBe(false);
    expect('customLockScreen' in settings).toBe(false);
    expect('customLockScreen' in settings.exportSnapshot()).toBe(false);
  });

  it('verifies choreographed landscape transitions and cleaned-up Studio controls without EQ popup clutter', () => {
    const npVue = readFile('src/components/NowPlayingSheet.vue');
    expect(npVue).toContain('data-orientation-stage');
    expect(npVue).toContain('runOrientationChoreography');
    expect(npVue).toContain('renderedLandscape');
    expect(npVue).toContain('is-rot-fading-out');
    expect(npVue).toContain('is-rot-hidden');
    expect(npVue).toContain('is-rot-revealing');
    expect(npVue).not.toContain(':global(.dark)');

    const lsVue = readFile('src/components/LandscapeStudioStage.vue');
    expect(lsVue).not.toContain('data-landscape-clock'); // v2.6.2 user: hide top-left time in landscape
    expect(lsVue).toContain('data-landscape-playmode-btn');
    expect(lsVue).toContain('data-landscape-queue-btn');
    expect(lsVue).toContain('ls-stage-fade');
    expect(lsVue).toContain('ls-art-swap');
    expect(lsVue).toContain('ls-pane-fade');
    expect(lsVue).toContain('.ls-scrub-hit');
    expect(lsVue).toContain('.ls-scrub-climax');
    expect(lsVue).not.toContain('audioEffectSheetOpen');
    expect(lsVue).not.toContain('iconAdjustments');
    expect(lsVue).not.toContain('openSongComments');
    expect(lsVue).not.toContain('iconMessageCircle');
    expect(lsVue).not.toContain(':global(.dark)');

    const cfVue = readFile('src/components/CoverFlowStage.vue');
    expect(cfVue).toContain('data-coverflow-playmode-btn');
    expect(cfVue).not.toContain('audioEffectSheetOpen');
    expect(cfVue).not.toContain('iconAdjustments');
    expect(cfVue).not.toContain('openSongComments');

    const settingsVue = readFile('src/components/SettingsTabPanel.vue');
    expect(settingsVue).not.toContain('data-custom-lockscreen-card');
    expect(settingsVue).not.toContain('previewLockScreen');
    expect(settingsVue).toContain('openLockScreenPermissionSettings');
  });

  it('verifies Android native crossfade rotation, keep-screen-on, 5-button MediaSession, history stack & removal of MeluneLockScreenActivity', () => {
    const sysPlugin = readFile('android/app/src/main/java/com/xhd2005/puretone/plugins/EchoSystemPlugin.kt');
    expect(sysPlugin).toContain('ROTATION_ANIMATION_CROSSFADE');
    expect(sysPlugin).toContain('FLAG_KEEP_SCREEN_ON');
    expect(sysPlugin).not.toContain('fun previewLockScreen');
    expect(sysPlugin).toContain('fun checkLockScreenOverlayPermission');
    expect(sysPlugin).toContain('fun openLockScreenPermissionSettings');

    const svc = readFile('android/app/src/main/java/com/xhd2005/puretone/player/EchoPlaybackService.kt');
    expect(svc).not.toContain('exoPlayer.currentPosition > 5000L');
    expect(svc).toContain('SLOT_BACK_SECONDARY');
    expect(svc).toContain('SLOT_FORWARD_SECONDARY');
    expect(svc).toContain('previousTracksHistory');
    expect(svc).not.toContain('setLockScreenLyrics');
    expect(svc).not.toContain('MeluneLockScreenActivity');

    expect(
      fs.existsSync(
        path.resolve(process.cwd(), 'android/app/src/main/java/com/xhd2005/puretone/lockscreen/MeluneLockScreenActivity.kt'),
      ),
    ).toBe(false);

    const manifest = readFile('android/app/src/main/AndroidManifest.xml');
    expect(manifest).toContain('android.permission.SYSTEM_ALERT_WINDOW');
    expect(manifest).not.toContain('MeluneLockScreenActivity');
  });

  it('ensures removed custom lock-screen i18n keys are no longer bundled', () => {
    const keys = [
      'settings.customLockScreen',
      'settings.customLockScreenSub',
      'settings.btnPreviewLockScreen',
      'settings.btnLockScreenPerm',
      'settings.lockScreenPermToggle',
      'settings.lockScreenPermHint',
    ] as const;

    for (const k of keys) {
      expect(k in zhCN).toBe(false);
      expect(k in zhTW).toBe(false);
      expect(k in enUS).toBe(false);
    }
  });
});
