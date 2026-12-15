import fs from 'node:fs';
import path from 'node:path';
import { parse as parseSfc, compileTemplate } from 'vue/compiler-sfc';
import { createPinia, setActivePinia } from 'pinia';
import { describe, expect, it, vi } from 'vitest';
import { kugouApi, callKugouRoute } from '@/services/kugou/kugouEngine';
import { EQ_BAND_FREQUENCIES, EQ_BAND_LABELS, EQ_PRESET_BANDS } from '@/constants/audioEq';
import { pluginRuntime } from '@/services/plugins/pluginRuntime';
import { computeUtf8Sha256Hex, validatePluginManifest, validateRegistryIndex } from '@/services/plugins/registryClient';
import { sanitizeEqBands, sanitizeEqPreset, sanitizeWetMix, useSettingsStore } from '@/stores/settings';
import { usePluginsStore } from '@/stores/plugins';
import { zhCN, zhTW, enUS } from '@/i18n/messages';
import { extractVersionChangelog } from '@/utils/changelogParser';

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

describe('v2.7.2-beta.1 Cloud Magic Track Fix, Footer Plugin Actions, 10-Band EQ + Spatial Convolver & Audio Match', () => {
  it('routes magic song URLs through standard Android /song/url/magic and maps acappella Track 0 = accompany / Track 1 = vocal', async () => {
    const engineSrc = read('src/services/kugou/kugouEngine.ts');
    expect(engineSrc).toContain("'/song/url/magic'");
    expect(engineSrc).toContain("'/audio/match'");
    expect(engineSrc).toContain("'/effects/artist'");
    expect(engineSrc).toContain("'/effects/match'");
    expect(engineSrc).toContain("'/effects/brand'");
    expect(engineSrc).toContain("'/effects/brand/detail'");
    expect(engineSrc).toContain('STANDARD_ANDROID_APPID = 1005');
    expect(engineSrc).toContain('pid: 2');
    expect(typeof kugouApi.getMagicSongUrl).toBe('function');
    expect(typeof kugouApi.matchAudioPcm).toBe('function');
    expect(typeof kugouApi.getArtistSpatialEffects).toBe('function');

    // Verify Track 0 = accompany, Track 1 = vocal in resolveSongEffectUrl with mocked privilege + magic URL
    const privSpy = vi.spyOn(kugouApi, 'getSongPrivilegeLite').mockResolvedValue({
      status: 200,
      body: { data: [{ relate_goods: [] }] },
    } as any);
    const magicSpy = vi.spyOn(kugouApi, 'getMagicSongUrl').mockResolvedValue({
      status: 200,
      body: {
        status: 1,
        url: ['https://cdn.example.com/magic_dual.mkv'],
      },
    } as any);

    const acc = await kugouApi.resolveSongEffectUrl({ hash: 'ABCDEF1234567890ABCDEF1234567890' }, 'accompany');
    expect(acc?.kind).toBe('magic_mkv');
    expect(acc?.audioTrackIndex).toBe(0);
    expect(acc?.label).toBe('伴奏');

    const voc = await kugouApi.resolveSongEffectUrl({ hash: 'ABCDEF1234567890ABCDEF1234567890' }, 'vocal');
    expect(voc?.kind).toBe('magic_mkv');
    expect(voc?.audioTrackIndex).toBe(1);
    expect(voc?.label).toBe('人聲');

    expect(typeof callKugouRoute).toBe('function');
    privSpy.mockRestore();
    magicSpy.mockRestore();
  });

  it('persists and sanitizes 10-band EQ curves, style presets, and spatial convolver wetMix', () => {
    vi.stubGlobal('localStorage', createMemoryStorage());
    setActivePinia(createPinia());
    const settings = useSettingsStore();

    expect(EQ_BAND_FREQUENCIES.length).toBe(10);
    expect(EQ_BAND_LABELS).toEqual(['31', '62', '125', '250', '500', '1k', '2k', '4k', '8k', '16k']);
    expect(settings.eqBands.length).toBe(10);
    expect(settings.spatialEffectWetMix).toBe(1);

    settings.applyEqPreset('rock');
    expect(settings.eqPreset).toBe('rock');
    expect(settings.eqBands).toEqual([...EQ_PRESET_BANDS.rock]);

    settings.setEqBandGain(1, 20); // clamps to +12 dB and switches preset to custom
    expect(settings.eqPreset).toBe('custom');
    expect(settings.eqBands[1]).toBe(12);

    settings.resetEq();
    expect(settings.eqPreset).toBe('flat');
    expect(settings.eqBands).toEqual([0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);

    expect(sanitizeEqPreset('invalid')).toBe('flat');
    expect(sanitizeEqPreset('electronic')).toBe('electronic');
    expect(sanitizeEqBands([99, -99, 1, 2, 3, 4, 5, 6, 7, 8])[0]).toBe(12);
    expect(sanitizeEqBands([99, -99, 1, 2, 3, 4, 5, 6, 7, 8])[1]).toBe(-12);
    expect(sanitizeWetMix(1.8)).toBe(1);
    expect(sanitizeWetMix(-0.5)).toBe(0);

    settings.setSpatialEffectState({ id: 'sp1', name: 'Studio Hall', source: 'artist', url: 'https://a.irs' });
    expect(settings.exportSnapshot().spatialEffectId).toBe('sp1');
    settings.clearSpatialEffectState();
    expect(settings.spatialEffectId).toBe('');

    vi.unstubAllGlobals();
  });

  it('compiles all modified/created SFCs cleanly with strict Chromium 80+ CSS & unified design rules', () => {
    const sfcPaths = [
      'src/components/NowPlayingSheet.vue',
      'src/components/AudioEffectSheet.vue',
      'src/components/AudioMatchModal.vue',
      'src/components/PluginPanelRenderer.vue',
      'src/components/PluginDetailSheet.vue',
      'src/views/SearchView.vue',
    ];

    for (const rel of sfcPaths) {
      const src = read(rel);
      expect(src, `${rel} must not contain :global(.dark)`).not.toContain(':global(.dark)');
      expect(src, `${rel} must not contain color-mix(`).not.toContain('color-mix(');
      expect(src, `${rel} must not contain oklch(`).not.toContain('oklch(');
      expect(src, `${rel} must not use v-html`).not.toContain('v-html');

      const parsed = parseSfc(src, { filename: rel });
      expect(parsed.errors, `${rel} parseSfc errors`).toEqual([]);
      const compiled = compileTemplate({
        source: parsed.descriptor.template!.content,
        filename: rel,
        id: `test-${path.basename(rel)}`,
      });
      expect(compiled.errors, `${rel} compileTemplate errors`).toEqual([]);
    }

    const npSrc = read('src/components/NowPlayingSheet.vue');
    expect(npSrc).toContain('data-karaoke-status-pill');
    expect(npSrc).toContain('pointer-events-none select-none');
    expect(npSrc).toContain('data-plugin-footer-action');
    expect(npSrc).not.toContain('np-sing-bar');

    const fxSrc = read('src/components/AudioEffectSheet.vue');
    expect(fxSrc).not.toContain('data-karaoke-effect-card');
    expect(fxSrc).toContain('data-audio-effect-tabs');
    expect(fxSrc).toContain('data-eq-band-slider');
    expect(fxSrc).toContain('data-eq-presets-grid');
    expect(fxSrc).toContain('data-spatial-wetmix-slider');
    expect(fxSrc).toContain('data-spatial-import-btn');

    const searchSrc = read('src/views/SearchView.vue');
    expect(searchSrc).toContain('data-audio-match-btn');
    expect(searchSrc).toContain('melune-audio-match');

    const matchSrc = read('src/components/AudioMatchModal.vue');
    expect(matchSrc).toContain('startAudioMatchCapture');
    expect(matchSrc).toContain('getAudioMatchSnapshot');
    expect(matchSrc).toContain('stopAudioMatchCapture');
    expect(matchSrc).toContain('onUnmounted');
  });

  it('registers melune-karaoke@3.2.0 footer action + 3-column tile-grid and enforces max-2 footer action cap', async () => {
    const pluginDir = path.resolve(process.cwd(), '../melune-plugins/plugins/melune-karaoke');
    if (!fs.existsSync(pluginDir)) return;

    const manifestRaw = JSON.parse(fs.readFileSync(path.join(pluginDir, 'melune-plugin.json'), 'utf8'));
    const code = fs.readFileSync(path.join(pluginDir, 'index.js'), 'utf8');
    const manifest = validatePluginManifest({ ...manifestRaw, sha256: computeUtf8Sha256Hex(code) });
    expect(manifest.version).toBe('3.2.0');
    expect(manifest.minAppVersion).toBe('2.7.2-beta.2');

    const registryRaw = JSON.parse(
      fs.readFileSync(path.resolve(process.cwd(), '../melune-plugins/melune-registry.json'), 'utf8'),
    );
    const registry = validateRegistryIndex(registryRaw);
    expect(registry.plugins.some((p) => p.id === 'melune-karaoke' && p.version === '3.2.0')).toBe(true);

    vi.stubGlobal('localStorage', createMemoryStorage());
    setActivePinia(createPinia());
    await pluginRuntime.unloadAll();

    let openedPanelId = '';
    pluginRuntime.setHostBridge({
      getAppVersion: () => '2.7.2-beta.2',
      getActiveAccount: () => null,
      listAccounts: () => [],
      getAuthForUser: () => null,
      refreshAccount: async () => {},
      showToast: () => {},
      openPluginPanel: (pid) => {
        openedPanelId = pid;
      },
      setVocalRemovalConfig: async () => {},
      restoreOriginalTrackStream: async () => true,
      getCurrentTrack: () => null,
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

    const store = usePluginsStore();
    expect(store.playerFooterActions.length).toBeLessThanOrEqual(2);
    const karaokeAction = store.playerFooterActions.find((a) => a.pluginId === 'melune-karaoke');
    expect(karaokeAction?.icon).toBe('microphone');

    await store.triggerPlayerFooterAction(karaokeAction!);
    expect(openedPanelId).toBe('melune-karaoke');

    const panel = await pluginRuntime.renderPluginPanel('melune-karaoke');
    const firstBlock = panel?.sections[0]?.blocks[0];
    expect(firstBlock?.type).toBe('tile-grid');
    if (firstBlock?.type === 'tile-grid') {
      expect(firstBlock.columns).toBe(3);
      expect(firstBlock.items.map((i) => i.label)).toEqual([
        '原聲',
        '鋼琴',
        '人聲',
        '伴奏',
        '骨笛',
        '尤克里裡',
        '嗩吶',
        'DJ',
      ]);
    }

    await pluginRuntime.unloadAll();
    vi.unstubAllGlobals();
  });

  it('ships complete v2.7.2-beta.1 i18n keys across all 3 locales and extractable beta changelog notes', () => {
    const keys = [
      'settings.eq.pop',
      'settings.eq.rock',
      'settings.eq.classical',
      'settings.eq.jazz',
      'settings.eq.electronic',
      'settings.eq.metal',
      'settings.eq.folk',
      'settings.eq.custom',
      'audio.tabBasic',
      'audio.tabEq',
      'audio.tabSpatial',
      'audio.eqCustomTitle',
      'audio.eqReset',
      'audio.spatialTitle',
      'audio.spatialRestore',
      'audio.spatialStrength',
      'audio.spatialMine',
      'audio.spatialArtist',
      'audio.spatialHeadphone',
      'audio.spatialImport',
      'audioMatch.title',
      'audioMatch.listening',
      'audioMatch.probing',
      'audioMatch.noMatch',
      'audioMatch.retry',
    ] as const;

    for (const k of keys) {
      expect(zhCN[k].trim().length, `zhCN.${k}`).toBeGreaterThan(0);
      expect(zhTW[k].trim().length, `zhTW.${k}`).toBeGreaterThan(0);
      expect(enUS[k].trim().length, `enUS.${k}`).toBeGreaterThan(0);
    }

    const pkg = JSON.parse(read('package.json')) as { version: string };
    expect(pkg.version).toBe('2.8.3');
    const gradle = read('android/app/build.gradle');
    expect(gradle).toContain('versionCode 84');
    expect(gradle).toContain('versionName "2.8.3-miyin.2.2.1"');

    const notes = extractVersionChangelog(read('CHANGELOG.md'), '2.7.2-beta.1');
    expect(notes).toContain('melune-karaoke@3.1.0');
    expect(notes).toContain('ConvolverDsp.kt');
    expect(notes).toContain('AudioMatchModal.vue');
  });
});
