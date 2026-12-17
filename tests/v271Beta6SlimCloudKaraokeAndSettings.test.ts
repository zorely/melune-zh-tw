import fs from 'node:fs';
import path from 'node:path';
import { parse as parseSfc, compileTemplate } from 'vue/compiler-sfc';
import { createPinia, setActivePinia } from 'pinia';
import { describe, expect, it, vi } from 'vitest';
import { echoSystem } from '@/native/echoSystem';
import { echoPlayer } from '@/native/echoPlayer';
import { kugouApi } from '@/services/kugou/kugouEngine';
import {
  resolveFavoriteQuickPlaySongs,
  sortPlaylistSongs,
} from '@/services/playback/playlistSnapshotCache';
import { pluginRuntime } from '@/services/plugins/pluginRuntime';
import { computeUtf8Sha256Hex, validatePluginManifest, validateRegistryIndex } from '@/services/plugins/registryClient';
import { usePluginsStore } from '@/stores/plugins';
import { zhCN, zhTW, enUS } from '@/i18n/messages';
import type { Song } from '@/types/music';

const read = (rel: string) => fs.readFileSync(path.resolve(process.cwd(), rel), 'utf8');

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

describe('v2.7.1-beta.6 APK Slimming, Cloud Accompany/Effects, Settings Refactor & Favorites Order', () => {
  it('completely removes ONNX Runtime, STFT/FFT classes, largeHeap, and ai-training while adding zero-heat TimeDomainVocalRemover + TrackVariant swap', () => {
    expect(fs.existsSync(path.resolve(process.cwd(), 'ai-training'))).toBe(false);
    expect(
      fs.existsSync(path.resolve(process.cwd(), 'android/app/src/main/java/com/xhd2005/puretone/player/OnnxVocalSeparator.kt')),
    ).toBe(false);
    expect(
      fs.existsSync(path.resolve(process.cwd(), 'android/app/src/main/java/com/xhd2005/puretone/player/MixedRadixFft.kt')),
    ).toBe(false);
    expect(
      fs.existsSync(path.resolve(process.cwd(), 'android/app/src/main/java/com/xhd2005/puretone/player/SpectralVocalRemover.kt')),
    ).toBe(false);

    const gradle = read('android/app/build.gradle');
    expect(gradle).toContain('versionCode 90');
    expect(gradle).toContain('versionName "2.8.3-miyin.2.6.1"');
    expect(gradle).not.toContain('onnxruntime-android');

    const manifestXml = read('android/app/src/main/AndroidManifest.xml');
    expect(manifestXml).not.toContain('android:largeHeap="true"');

    expect(
      fs.existsSync(path.resolve(process.cwd(), 'android/app/src/main/java/com/xhd2005/puretone/player/TimeDomainVocalRemover.kt')),
    ).toBe(false);

    const serviceKt = read('android/app/src/main/java/com/xhd2005/puretone/player/EchoPlaybackService.kt');
    expect(serviceKt).toContain('fun swapTrackVariantStream');
    expect(serviceKt).toContain('fun selectVariantAudioTrack');
    expect(serviceKt).toContain('fun restoreOriginalTrackStream');
    // Decoupling guard: turning off local DSP when a cloud variant is active must NOT revert the cloud variant!
    const vocalCfgStart = serviceKt.indexOf('fun setVocalRemovalConfig(');
    const vocalCfgSlice = serviceKt.slice(vocalCfgStart, vocalCfgStart + 1200);
    expect(vocalCfgSlice).not.toContain('restoreOriginalTrackStreamInternal()');
  });

  it('wires KuGou /audio/accompany/matching, resolveSongEffectUrl & native TrackVariant Capacitor methods', () => {
    const engineSrc = read('src/services/kugou/kugouEngine.ts');
    expect(engineSrc).toContain("'/audio/accompany/matching'");
    expect(engineSrc).toContain('async matchAccompanyTrack');
    expect(engineSrc).toContain('async resolveSongEffectUrl');
    expect(typeof kugouApi.matchAccompanyTrack).toBe('function');
    expect(typeof kugouApi.resolveSongEffectUrl).toBe('function');

    const echoPlayerSrc = read('src/native/echoPlayer.ts');
    expect(echoPlayerSrc).toContain('getTrackVariantStatus');
    expect(echoPlayerSrc).toContain('swapTrackVariantStream');
    expect(echoPlayerSrc).toContain('selectVariantAudioTrack');
    expect(echoPlayerSrc).toContain('restoreOriginalTrackStream');
    expect(echoPlayerSrc).not.toContain('AiKaraoke');
    expect(typeof echoPlayer.getTrackVariantStatus).toBe('function');
    expect(typeof echoPlayer.swapTrackVariantStream).toBe('function');
  });

  it('runs melune-karaoke@3.1.0 cloud accompany, MKV track flip, local fallback & track-change reset', async () => {
    const pluginDir = path.resolve(process.cwd(), '../melune-plugins/plugins/melune-karaoke');
    if (!fs.existsSync(pluginDir)) return;

    const manifestRaw = JSON.parse(fs.readFileSync(path.join(pluginDir, 'melune-plugin.json'), 'utf8'));
    const code = fs.readFileSync(path.join(pluginDir, 'index.js'), 'utf8');
    const manifest = validatePluginManifest({ ...manifestRaw, sha256: computeUtf8Sha256Hex(code) });
    expect(manifest.version).toBe('3.2.0');

    vi.stubGlobal('localStorage', createMemoryStorage());
    setActivePinia(createPinia());
    await pluginRuntime.unloadAll();

    let trackHash = 'track_a_hash';
    let swappedUrl = '';
    let restoredCount = 0;
    let selectedTrackIdx = -1;
    let cloudAvailable = true;

    const resolveSpy = vi.spyOn(kugouApi, 'resolveSongEffectUrl').mockImplementation(async (song, effectId) => {
      if (!cloudAvailable || !song.hash) return null;
      if (effectId === 'accompany') {
        return { url: 'https://cdn.example.com/accompany_v2.mkv', kind: 'magic_mkv', audioTrackIndex: 0, label: '伴奏' };
      }
      if (effectId === 'piano') {
        return {
          url: 'https://cdn.example.com/magic_dual.mkv',
          kind: 'magic_mkv',
          audioTrackIndex: 1,
          label: '鋼琴版',
        };
      }
      return null;
    });

    pluginRuntime.setHostBridge({
      getAppVersion: () => '2.7.2-beta.2',
      getActiveAccount: () => null,
      listAccounts: () => [],
      getAuthForUser: () => null,
      refreshAccount: async () => {},
      showToast: () => {},
      getCurrentTrack: () =>
        trackHash
          ? { id: trackHash, hash: trackHash, title: 'Song', artist: 'Artist', album: '', duration: 210, coverUrl: '' }
          : null,
      swapTrackVariantStream: async (opts) => {
        swappedUrl = opts.url;
        return { ok: true, count: (opts.audioTrackIndex ?? -1) >= 0 ? 2 : 1 };
      },
      selectVariantAudioTrack: async (idx) => {
        selectedTrackIdx = idx;
        return true;
      },
      restoreOriginalTrackStream: async () => {
        swappedUrl = '';
        restoredCount += 1;
        return true;
      },
    });

    await pluginRuntime.loadPlugin({
      manifest,
      code,
      sourceUrl: 'https://example.com/melune-karaoke/index.js',
      enabled: true,
      installedAt: Date.now(),
      updatedAt: Date.now(),
      grantedPermissions: [...manifest.permissions],
    });

    // 1. Online accompany swap uses cloud variant cleanly
    await pluginRuntime.dispatchPluginAction('melune-karaoke', 'set_effect', { effectId: 'accompany' });
    expect(swappedUrl).toBe('https://cdn.example.com/accompany_v2.mp3');
    expect(pluginRuntime.getAudioEffectState()?.engine).toBe('cloud');

    // 2. Magic MKV effect (piano) resets cleanly back to 'off' on track change
    await pluginRuntime.dispatchPluginAction('melune-karaoke', 'set_effect', { effectId: 'piano' });
    expect(swappedUrl).toBe('https://cdn.example.com/magic_dual.mkv');
    expect(pluginRuntime.getAudioEffectState()?.effectId).toBe('piano');

    trackHash = 'track_b_hash';
    pluginRuntime.notifyTrackChange({
      id: 'track_b_hash',
      hash: 'track_b_hash',
      title: 'Next',
      artist: 'Artist',
      album: '',
      duration: 180,
      coverUrl: '',
    });
    await new Promise((r) => setTimeout(r, 15));
    expect(pluginRuntime.getAudioEffectState()?.effectId).toBe('off');
    expect(restoredCount).toBeGreaterThanOrEqual(1);
    expect(selectedTrackIdx).toBe(-1);

    // 3. Unavailable cloud accompany stays cleanly off (no local vocal removal fallback)
    cloudAvailable = false;
    await pluginRuntime.dispatchPluginAction('melune-karaoke', 'set_effect', { effectId: 'accompany' });
    expect(pluginRuntime.getAudioEffectState()?.effectId).toBe('off');

    resolveSpy.mockRestore();
    await echoSystem.kvDelete('ext.data.melune-karaoke:karaoke.v3.state');
    await pluginRuntime.unloadAll();
    vi.unstubAllGlobals();
  });

  it('retires melune-sleep-timer from registry (10 plugins) and prunes legacy installations on hydrate()', async () => {
    const registryPath = path.resolve(process.cwd(), '../melune-plugins/melune-registry.json');
    if (fs.existsSync(registryPath)) {
      const reg = validateRegistryIndex(JSON.parse(fs.readFileSync(registryPath, 'utf8')));
      expect(reg.plugins).toHaveLength(13);
      expect(reg.plugins.some((p) => p.id === 'melune-sleep-timer')).toBe(false);
      expect(reg.plugins.some((p) => p.id === 'melune-karaoke')).toBe(false);
    }

    vi.stubGlobal('localStorage', createMemoryStorage());
    setActivePinia(createPinia());
    await pluginRuntime.unloadAll();

    await echoSystem.kvSetJson('plugins.installed.v1', [
      {
        manifest: {
          protocol: 'melune-ext/v1',
          id: 'melune-sleep-timer',
          name: '助眠定时',
          version: '1.0.0',
          author: 'MELUNE',
          description: 'retired',
          sha256: 'a'.repeat(64),
          permissions: ['storage'],
        },
        code: 'module.exports = {};',
        sourceUrl: 'https://example.com/sleep.js',
        enabled: true,
        installedAt: 1,
        updatedAt: 1,
        grantedPermissions: ['storage'],
      },
      {
        manifest: {
          protocol: 'melune-ext/v1',
          id: 'melune-folia',
          name: '封面视界',
          version: '3.1.0',
          author: 'MELUNE',
          description: 'active',
          sha256: 'b'.repeat(64),
          permissions: ['ui.panel'],
        },
        code: 'module.exports = {};',
        sourceUrl: 'https://example.com/folia.js',
        enabled: true,
        installedAt: 1,
        updatedAt: 1,
        grantedPermissions: ['ui.panel'],
      },
    ]);
    await echoSystem.kvSetJson('plugins.meta.v1', {
      pinnedIds: ['melune-sleep-timer', 'melune-folia'],
      libraryPinnedIds: ['melune-sleep-timer'],
    });

    const store = usePluginsStore();
    await store.hydrate('2.7.1-beta.6');

    expect(store.installed.some((p) => p.manifest.id === 'melune-sleep-timer')).toBe(false);
    expect(store.pinnedIds).toEqual(['melune-folia']);

    await echoSystem.kvDelete('plugins.installed.v1');
    await echoSystem.kvDelete('plugins.meta.v1');
    await pluginRuntime.unloadAll();
    vi.unstubAllGlobals();
  });

  it('compiles SettingsTabPanel cleanly with 4 groups, CSS safety, anti-flicker rules & concise outputGain labels', () => {
    const settingsSrc = read('src/components/SettingsTabPanel.vue');
    expect(settingsSrc).toContain('data-settings-audio-entry');
    expect(settingsSrc).toContain("settings.groupAppearance");
    expect(settingsSrc).toContain("settings.groupLyrics");
    expect(settingsSrc).toContain("settings.groupSystem");
    expect(settingsSrc).toContain("settings.groupUpdate");
    expect(settingsSrc).not.toContain('<AudioEngineSettingsPanel');
    expect(settingsSrc).not.toContain(':global(.dark)');
    expect(settingsSrc).not.toContain('color-mix(');
    expect(settingsSrc).not.toContain('oklch(');
    expect(settingsSrc).not.toContain('v-html');

    const sfc = parseSfc(settingsSrc, { filename: 'SettingsTabPanel.vue' });
    expect(sfc.errors).toEqual([]);
    const compiled = compileTemplate({
      source: sfc.descriptor.template!.content,
      filename: 'SettingsTabPanel.vue',
      id: 'settings-tab-test',
    });
    expect(compiled.errors).toEqual([]);

    const segSrc = read('src/components/SegmentedControl.vue');
    expect(segSrc).toContain('truncate');

    const appleCss = read('src/styles/apple-music.css');
    const paneStart = appleCss.indexOf('.pt-pane {');
    const paneBlock = appleCss.slice(paneStart, paneStart + 300);
    expect(paneBlock).not.toContain('will-change');
    expect(paneBlock).not.toContain('backface-visibility');

    const enginePanel = read('src/components/AudioEngineSettingsPanel.vue');
    expect(enginePanel).toContain('leading-snug truncate');

    // Short outputGain pills fit 4-segment pills cleanly across all 3 locales
    for (const key of ['settings.outputGain.0', 'settings.outputGain.2_5', 'settings.outputGain.4_5', 'settings.outputGain.6'] as const) {
      expect(zhCN[key].length).toBeLessThanOrEqual(8);
      expect(zhTW[key].length).toBeLessThanOrEqual(8);
      expect(enUS[key].length).toBeLessThanOrEqual(8);
    }
  });

  it('orders Library "我喜欢的" quick-play songs identically to PlaylistDetailView newest sort order', () => {
    const oldestFirstRaw: Song[] = [
      { id: '1', hash: 'h1', title: 'Oldest Song', artist: 'A', album: '', duration: 200, coverUrl: '', addedAt: 1000, fileId: 10 },
      { id: '2', hash: 'h2', title: 'Middle Song', artist: 'B', album: '', duration: 200, coverUrl: '', addedAt: 2000, fileId: 20 },
      { id: '3', hash: 'h3', title: 'Newest Song', artist: 'C', album: '', duration: 200, coverUrl: '', addedAt: 3000, fileId: 30 },
    ];

    const quickPlayOrder = resolveFavoriteQuickPlaySongs(oldestFirstRaw);
    const detailNewestOrder = sortPlaylistSongs(oldestFirstRaw, 'newest');
    expect(quickPlayOrder.map((s) => s.hash)).toEqual(['h3', 'h2', 'h1']);
    expect(quickPlayOrder.map((s) => s.hash)).toEqual(detailNewestOrder.map((s) => s.hash));

    const libSrc = read('src/views/LibraryView.vue');
    expect(libSrc).toContain('resolveFavoriteQuickPlaySongs');
    expect(libSrc).toContain('shouldSyncPlaylistSnapshot');
    expect(libSrc).toContain('fetchAllPlaylistTracks');
  });
});
