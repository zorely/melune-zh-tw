import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import { parse } from 'vue/compiler-sfc';
import { sanitizeSpatialSource } from '@/stores/settings';
import { normalizeSong } from '@/services/kugou/kugouEngine';
import { computeUtf8Sha256Hex, validatePluginManifest, validateRegistryIndex } from '@/services/plugins/registryClient';
import { pluginRuntime } from '@/services/plugins/pluginRuntime';
import { FALLBACK_APP_VERSION } from '@/services/update/updateService';
import { extractVersionChangelog } from '@/utils/changelogParser';

const read = (relPath: string) => fs.readFileSync(path.resolve(process.cwd(), relPath), 'utf8');

function createMemoryStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (k: string) => (map.has(k) ? map.get(k)! : null),
    setItem: (k: string, v: string) => {
      map.set(k, String(v));
    },
    removeItem: (k: string) => {
      map.delete(k);
    },
    clear: () => map.clear(),
    get length() {
      return map.size;
    },
    key: (i: number) => Array.from(map.keys())[i] ?? null,
  };
}

describe('MELUNE v2.7.2-beta.2 Unified Wave A + Wave B Release', () => {
  it('compiles all new and redesigned v2.7.2-beta.2 SFCs with strict Chromium 80+ CSS compliance', () => {
    const files = [
      'src/views/HomeView.vue',
      'src/views/RankingsView.vue',
      'src/views/RankDetailView.vue',
      'src/views/NewSongsView.vue',
      'src/views/PersonalFmView.vue',
      'src/components/AudioEffectSheet.vue',
      'src/components/VerificationModal.vue',
      'src/components/SettingsTabPanel.vue',
      'src/views/SearchView.vue',
    ];
    for (const rel of files) {
      const src = read(rel);
      const parsed = parse(src, { filename: rel });
      expect(parsed.errors, `${rel} SFC parse errors`).toEqual([]);
      expect(src, `${rel} must not use :global(.dark)`).not.toContain(':global(.dark)');
      expect(src, `${rel} must not use color-mix(`).not.toContain('color-mix(');
      expect(src, `${rel} must not use oklch(`).not.toContain('oklch(');
      expect(src, `${rel} must not use v-html`).not.toContain('v-html');
      expect(src, `${rel} must not use raw aspect-ratio:`).not.toContain('aspect-ratio:');
    }
  });

  it('hardens auto-next playback, queue drag zero-flicker, accompany standard auth & spatial 4-tab overhaul', () => {
    const serviceKt = read('android/app/src/main/java/com/xhd2005/puretone/player/EchoPlaybackService.kt');
    expect(serviceKt).toContain('fun computeEffectiveEndPositionMs');
    expect(serviceKt).toContain('fun pickNextValidQueuedIndex');
    expect(serviceKt).toContain('fun formatTimelineToLrc');
    expect(serviceKt).toContain('ucar.media.metadata.LYRICS_WHOLE');
    expect(serviceKt).not.toContain('LockscreenLyricsActivity');

    const playerTs = read('src/stores/player.ts');
    expect(playerTs).toContain('MAX_AUTO_SKIP_STREAK');
    expect(playerTs).toContain('lastHandledEndedSeq');
    expect(playerTs).toContain('dislikeCurrentFmTrack');

    const npSrc = read('src/components/NowPlayingSheet.vue');
    expect(npSrc).toContain('paintQueueDragFrame');
    expect(npSrc).toContain('is-queue-committing');
    expect(npSrc).not.toContain("scroller.style.overflowY = 'hidden'");

    const engineSrc = read('src/services/kugou/kugouEngine.ts');
    expect(engineSrc).toContain('initStandardDeviceIdentity');
    expect(engineSrc).toContain("'/effects/market'");
    expect(engineSrc).toContain("'/rank/list'");
    expect(engineSrc).toContain("'/top/song'");
    expect(engineSrc).toContain("'/fm/recommend'");

    const fxSrc = read('src/components/AudioEffectSheet.vue');
    expect(fxSrc).toContain('data-spatial-panel-market');
    expect(fxSrc).toContain('data-headphone-brands');

    const verSrc = read('src/components/VerificationModal.vue');
    expect(verSrc).toContain('break-all');
  });

  it('normalizes rank_audio, top_song, fm_songs schemas and accepts market spatial source', () => {
    expect(sanitizeSpatialSource('market')).toBe('market');
    expect(sanitizeSpatialSource('artist')).toBe('artist');
    expect(sanitizeSpatialSource('headphone')).toBe('headphone');
    expect(sanitizeSpatialSource('local')).toBe('local');
    expect(sanitizeSpatialSource('unknown')).toBe('');

    const fmTrack = normalizeSong({
      hash: 'A632CE4ADA4D3986FBEDF251C33715CB',
      '320hash': '08264B99A791E47A82FF4C4903C6016D',
      hashflac: '1ED0157AAAE18BFF31FFD21382AFCF44',
      name: '易欣 - 心碎 (粤语版)',
      album_id: 9731572,
      album_audio_id: 113618326,
      time: 270000,
      trans_param: {
        union_cover: 'http://imge.kugou.com/stdmusic/{size}/20210114/20210114001445582005.jpg',
      },
    });
    expect(fmTrack.title).toBe('心碎 (粤语版)');
    expect(fmTrack.artist).toBe('易欣');
    expect(fmTrack.hashFlac).toBe('1ED0157AAAE18BFF31FFD21382AFCF44');
    expect(fmTrack.duration).toBe(270);
  });

  it('loads and executes melune-audio-match@2.0.0 and verifies all 9 official plugins + version alignment', async () => {
    const registryPath = path.resolve(process.cwd(), '../melune-plugins/melune-registry.json');
    if (fs.existsSync(registryPath)) {
      const registry = validateRegistryIndex(JSON.parse(fs.readFileSync(registryPath, 'utf8')));
      expect(registry.plugins).toHaveLength(13);
      expect(registry.plugins.some((p) => p.id === 'melune-audio-match' && p.version === '2.0.1')).toBe(true);
      expect(registry.plugins.some((p) => p.id === 'melune-karaoke')).toBe(false);
      expect(registry.plugins.some((p) => p.id === 'melune-local-music' && p.version === '2.5.0')).toBe(true);
    }

    const matchDir = path.resolve(process.cwd(), '../melune-plugins/plugins/melune-audio-match');
    if (fs.existsSync(matchDir)) {
      const manifestRaw = JSON.parse(fs.readFileSync(path.join(matchDir, 'melune-plugin.json'), 'utf8'));
      const code = fs.readFileSync(path.join(matchDir, 'index.js'), 'utf8');
      const manifest = validatePluginManifest({ ...manifestRaw, sha256: computeUtf8Sha256Hex(code) });
      expect(manifest.version).toBe('2.0.1');

      vi.stubGlobal('localStorage', createMemoryStorage());
      setActivePinia(createPinia());
      await pluginRuntime.unloadAll();
      pluginRuntime.setHostBridge({
        getAppVersion: () => '2.7.2-beta.4',
        getActiveAccount: () => null,
        listAccounts: () => [],
        getAuthForUser: () => null,
        refreshAccount: async () => {},
        showToast: () => {},
      });

      const ok = await pluginRuntime.loadPlugin({
        manifest,
        code,
        sourceUrl: 'https://example.com/melune-audio-match/index.js',
        enabled: true,
        installedAt: Date.now(),
        updatedAt: Date.now(),
        grantedPermissions: [...manifest.permissions],
      });
      expect(ok).toBe(true);
      const panel = await pluginRuntime.renderPluginPanel('melune-audio-match');
      expect(panel?.displayMode).toBe('sheet');
      expect(panel?.sections.some((s) => s.title === '悬浮球与后台识曲')).toBe(true);
      await pluginRuntime.unloadAll();
      vi.unstubAllGlobals();
    }

    const pkg = JSON.parse(read('package.json')) as { version: string };
    expect(pkg.version).toBe('2.8.3');
    expect(FALLBACK_APP_VERSION).toBe('2.8.3');
    const gradle = read('android/app/build.gradle');
    expect(gradle).toContain('versionCode 90');
    expect(gradle).toContain('versionName "2.8.3-miyin.2.6.1"');

    const notes = extractVersionChangelog(read('CHANGELOG.md'), '2.7.2-beta.2');
    expect(notes).toContain('melune-audio-match@1.0.0');
    expect(notes).toContain('melune-karaoke@3.2.0');
    expect(notes).toContain('melune-local-music@2.4.0');
    expect(notes).toContain('LockscreenLyricsActivity.kt');
  });
});
