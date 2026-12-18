import fs from 'node:fs';
import path from 'node:path';
import { createPinia, setActivePinia } from 'pinia';
import { describe, expect, it, vi } from 'vitest';
import { echoSystem } from '@/native/echoSystem';
import { kugouApi } from '@/services/kugou/kugouEngine';
import { pluginRuntime } from '@/services/plugins/pluginRuntime';
import { computeUtf8Sha256Hex, validatePluginManifest } from '@/services/plugins/registryClient';
import { sanitizeOutputGainDb, useSettingsStore } from '@/stores/settings';
import { usePluginsStore } from '@/stores/plugins';
import { extractVersionChangelog } from '@/utils/changelogParser';
import { zhCN, zhTW, enUS } from '@/i18n/messages';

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

describe('v2.7.1-beta.3+ Karaoke DSP, Loudness Boost & Apple Music Sing UI', () => {
  it('configures Android +2.5dB loudness DSP without removed ONNX Runtime or retired local vocal remover', () => {
    const gradle = read('android/app/build.gradle');
    expect(gradle).toContain('versionCode 96');
    expect(gradle).toContain('versionName "2.8.3-miyin.2.8.2"');
    expect(gradle).toContain("abiFilters 'arm64-v8a'");
    expect(gradle).not.toContain('com.microsoft.onnxruntime:onnxruntime-android');

    const timeDomainPath = path.resolve(
      process.cwd(),
      'android/app/src/main/java/com/xhd2005/puretone/player/TimeDomainVocalRemover.kt',
    );
    expect(fs.existsSync(timeDomainPath)).toBe(false);

    const dspKt = read('android/app/src/main/java/com/xhd2005/puretone/player/PureToneDspAudioProcessor.kt');
    expect(dspKt).toContain('fun setOutputGainDb');
    expect(dspKt).toContain('DEFAULT_TARGET_LUFS = -11.0');
    expect(dspKt).not.toContain('TimeDomainVocalRemover');
    expect(dspKt).toContain('SOFT_LIMIT_CEILING = 0.977');
  });

  it('defaults outputGainDb to +2.5 dB, tunes volumeTargetLufs to -11 LUFS, and renders AudioEngineSettingsPanel gain selector', () => {
    vi.stubGlobal('localStorage', createMemoryStorage());
    setActivePinia(createPinia());

    const settings = useSettingsStore();
    expect(settings.outputGainDb).toBe(2.5);
    expect(settings.volumeTargetLufs).toBe(-11);
    expect(sanitizeOutputGainDb(0)).toBe(0);
    expect(sanitizeOutputGainDb(2.5)).toBe(2.5);
    expect(sanitizeOutputGainDb(4.5)).toBe(4.5);
    expect(sanitizeOutputGainDb(6)).toBe(6);
    expect(sanitizeOutputGainDb(99)).toBe(2.5);

    const panel = read('src/components/AudioEngineSettingsPanel.vue');
    expect(panel).toContain('data-output-gain-control');
    expect(panel).not.toContain(':global(.dark)');
    expect(panel).not.toContain('color-mix(');

    vi.unstubAllGlobals();
  });

  it('uses clean monochrome footer icon, non-clickable karaoke status pill, and unified AudioEffectSheet tabs', () => {
    const npSheet = read('src/components/NowPlayingSheet.vue');
    expect(npSheet).not.toContain('data-karaoke-quick-pill');
    expect(npSheet).not.toContain('data-karaoke-sing-bar');
    expect(npSheet).toContain('data-karaoke-status-pill');
    expect(npSheet).toContain('data-plugin-footer-action');
    expect(npSheet).not.toContain('data-karaoke-ai-btn');
    expect(npSheet).not.toContain(':global(.dark)');
    expect(npSheet).not.toContain('color-mix(');
    expect(npSheet).not.toContain('oklch(');
    expect(npSheet).not.toContain('v-html');

    const fxSheet = read('src/components/AudioEffectSheet.vue');
    expect(fxSheet).not.toContain('karaoke.modeGuide');
    expect(fxSheet).not.toContain('data-karaoke-effect-card');
    expect(fxSheet).toContain('data-audio-tab-eq');
    expect(fxSheet).toContain('data-audio-tab-spatial');
  });

  it('loads real melune-karaoke v3.1.0 with cloud track variant & zero-heat local DSP actions', async () => {
    const pluginDir = path.resolve(process.cwd(), '../melune-plugins/plugins/melune-karaoke');
    if (!fs.existsSync(pluginDir)) return;

    const manifestRaw = JSON.parse(fs.readFileSync(path.join(pluginDir, 'melune-plugin.json'), 'utf8'));
    const code = fs.readFileSync(path.join(pluginDir, 'index.js'), 'utf8');
    const manifest = validatePluginManifest({ ...manifestRaw, sha256: computeUtf8Sha256Hex(code) });
    expect(manifest.version).toBe('3.2.0');
    expect(manifest.minAppVersion).toBe('2.7.2-beta.2');

    vi.stubGlobal('localStorage', createMemoryStorage());
    setActivePinia(createPinia());
    await pluginRuntime.unloadAll();

    let swapCalls = 0;
    let restoreCalls = 0;

    const resolveSpy = vi.spyOn(kugouApi, 'resolveSongEffectUrl').mockImplementation(async (_song, effectId) =>
      effectId === 'accompany'
        ? { url: 'https://example.com/accompany.mkv', kind: 'magic_mkv', audioTrackIndex: 0, label: '伴奏' }
        : null,
    );

    pluginRuntime.setHostBridge({
      getAppVersion: () => '2.7.2-beta.2',
      getActiveAccount: () => null,
      listAccounts: () => [],
      getAuthForUser: () => null,
      refreshAccount: async () => {},
      showToast: () => {},
      getCurrentTrack: () => ({ id: 's1', hash: 'h123', title: 'Test', artist: 'Singer', album: '', duration: 200, coverUrl: '' }),
      swapTrackVariantStream: async () => {
        swapCalls += 1;
        return { ok: true, count: 1 };
      },
      restoreOriginalTrackStream: async () => {
        restoreCalls += 1;
        return true;
      },
    });

    const loaded = await pluginRuntime.loadPlugin({
      manifest,
      code,
      sourceUrl: 'https://example.com/melune-karaoke/index.js',
      enabled: true,
      installedAt: Date.now(),
      updatedAt: Date.now(),
      grantedPermissions: [...manifest.permissions],
    });
    expect(loaded).toBe(true);
    expect(pluginRuntime.getAudioEffectState()?.mode).toBe('off');

    await pluginRuntime.dispatchPluginAction('melune-karaoke', 'set_effect', { effectId: 'accompany' });
    expect(swapCalls).toBe(1);
    expect(pluginRuntime.getAudioEffectState()?.engine).toBe('cloud');

    await pluginRuntime.dispatchPluginAction('melune-karaoke', 'set_effect', { effectId: 'off' });
    expect(restoreCalls).toBe(1);

    const store = usePluginsStore();
    expect(typeof store.setKaraokeStrength).toBe('function');
    expect(typeof store.setKaraokeEffect).toBe('function');

    resolveSpy.mockRestore();
    await echoSystem.kvDelete('ext.data.melune-karaoke:karaoke.v3.state');
    await pluginRuntime.unloadAll();
    vi.unstubAllGlobals();
  });

  it('ships complete v2.7.1-beta.3 i18n keys and extractable changelog release notes', () => {
    const keys = [
      'settings.outputGainTitle',
      'settings.outputGain.0',
      'settings.outputGain.2_5',
      'settings.outputGain.4_5',
      'settings.outputGain.6',
      'karaoke.singOff',
      'karaoke.strengthLabel',
      'karaoke.aiBtn',
      'karaoke.aiActive',
      'karaoke.engineStft',
      'karaoke.engineAi',
    ] as const;
    for (const k of keys) {
      expect(zhCN[k].trim().length).toBeGreaterThan(0);
      expect(zhTW[k].trim().length).toBeGreaterThan(0);
      expect(enUS[k].trim().length).toBeGreaterThan(0);
    }

    const notes = extractVersionChangelog(read('CHANGELOG.md'), '2.7.1-beta.3');
    expect(notes).toContain('melune-karaoke@2.0.0');
    expect(notes).toContain('onnxruntime-android:1.32.0');
    expect(notes).toContain('Apple Music Sing');
  });
});
