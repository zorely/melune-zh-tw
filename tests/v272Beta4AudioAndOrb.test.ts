import fs from 'node:fs';
import path from 'node:path';
import { createPinia, setActivePinia } from 'pinia';
import { parse as parseSfc, compileTemplate } from 'vue/compiler-sfc';
import { describe, expect, it, vi } from 'vitest';
import {
  extractAvailableQualities,
  extractQualityHashesFromPrivilege,
  formatVerifiedQualityTag,
  isTrialSnippet,
} from '../src/services/playback/urlResolver';
import {
  getSongEffectLabel,
  sanitizeSongEffectId,
  SONG_EFFECT_OPTIONS,
} from '../src/constants/songEffects';
import { EQ_PRESET_BANDS } from '../src/constants/audioEq';
import { useSettingsStore } from '../src/stores/settings';
import { usePluginsStore } from '../src/stores/plugins';
import { pluginRuntime } from '../src/services/plugins/pluginRuntime';
import { computeUtf8Sha256Hex, validatePluginManifest, validateRegistryIndex } from '../src/services/plugins/registryClient';
import { echoSystem } from '../src/native/echoSystem';
import { FALLBACK_APP_VERSION } from '../src/services/update/updateService';
import { extractVersionChangelog } from '../src/utils/changelogParser';
import { enUS, zhCN, zhTW } from '../src/i18n/messages';

const read = (rel: string) => fs.readFileSync(path.resolve(process.cwd(), rel), 'utf8');
const exists = (rel: string) => fs.existsSync(path.resolve(process.cwd(), rel));

function createMemoryStorage() {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear: () => map.clear(),
    getItem: (key: string) => (map.has(key) ? map.get(key)! : null),
    key: (index: number) => Array.from(map.keys())[index] ?? null,
    removeItem: (key: string) => {
      map.delete(key);
    },
    setItem: (key: string, value: string) => {
      map.set(key, String(value));
    },
  };
}

describe('MELUNE v2.7.2-beta.4 Honest Quality Truth, Built-in Song Effects, 4-Tab Audio Workbench & Floating Match Orb', () => {
  it('enforces honest per-song quality truth, deduplicates fake tiers & prevents spurious trial/unblock triggers', () => {
    const h128 = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
    const h320 = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
    const fakeFlac = 'cccccccccccccccccccccccccccccccc';

    // 1. Authoritative privilege catalog only contains 128 + 320 -> ignores stale song.hashFlac / hashHigh!
    const privOnlyMp3 = {
      data: [
        {
          relate_goods: [
            { hash: h128, level: 2, quality: '128', info: { extname: 'mp3', bitrate: 128, filesize: 3_500_000 } },
            { hash: h320, level: 4, quality: '320', info: { extname: 'mp3', bitrate: 320, filesize: 8_500_000 } },
          ],
        },
      ],
    };
    const extracted = extractQualityHashesFromPrivilege(privOnlyMp3, {
      hash: h128,
      hash320: h320,
      hashFlac: fakeFlac,
      hashHigh: fakeFlac,
    });
    expect(extracted.mp3128).toBe(h128);
    expect(extracted.mp3320).toBe(h320);
    expect(extracted.flac).toBeUndefined();
    expect(extracted.high).toBeUndefined();
    expect(extractAvailableQualities(extracted)).toEqual(['128', '320']);

    // 2. Identical hashes masquerading as higher tiers are stripped cleanly
    const dupExtracted = extractQualityHashesFromPrivilege(null, {
      hash: h128,
      hash320: h128,
      hashFlac: h128,
      hashHigh: h128,
    });
    expect(extractAvailableQualities(dupExtracted)).toEqual(['128']);

    // 3. formatVerifiedQualityTag never mislabels lossy MP3 or low-bitrate FLAC as Hi-Res / 无损
    expect(
      formatVerifiedQualityTag(
        { extName: 'mp3', bitRate: 128, fileSize: 3_800_000, timeLength: 240 },
        'high',
        'https://cdn.example.com/song.mp3',
        240,
      ),
    ).toEqual({ quality: '128', sourceTag: '標準 128k' });

    expect(
      formatVerifiedQualityTag(
        { extName: 'flac', bitRate: 0, fileSize: 27_000_000, timeLength: 240 },
        'high',
        'https://cdn.example.com/song.flac',
        240,
      ),
    ).toEqual({ quality: 'flac', sourceTag: '無損 FLAC' });

    // 4. Full-length official 128k track (actualSec=240s, fileSize=3.8MB) must NEVER be misclassified as a 60s trial!
    expect(
      isTrialSnippet(
        { status: 1, extName: 'mp3', timeLength: 240, fileSize: 3_800_000, bitRate: 128 },
        240,
      ),
    ).toBe(false);
    // Genuine 60s preview for a 240s track IS caught as trial
    expect(
      isTrialSnippet(
        { status: 1, extName: 'mp3', timeLength: 60, fileSize: 960_000, bitRate: 128 },
        240,
      ),
    ).toBe(true);
  });

  it('bakes EchoMusic 8-tile song effects into core, removes /audio/accompany/matching from resolver & retires melune-karaoke', async () => {
    expect(SONG_EFFECT_OPTIONS.map((o) => o.label)).toEqual([
      '原聲',
      '鋼琴',
      '人聲',
      '伴奏',
      '骨笛',
      '尤克里裡',
      '嗩吶',
      'DJ',
    ]);
    expect(sanitizeSongEffectId('instrumental')).toBe('accompany');
    expect(sanitizeSongEffectId('invalid_fx')).toBe('off');
    expect(getSongEffectLabel('accompany')).toBe('伴奏');

    // EchoMusic EQ curves aligned
    expect(EQ_PRESET_BANDS.pop).toEqual([3, 3, 2.3, 0.7, -1.4, -4, -4, -3.2, -1.2, 3]);
    expect(EQ_PRESET_BANDS.rock).toEqual([5, 5, 4.3, 3.4, 0.8, -1, -1, -0.6, 1.2, 5]);

    // kugouEngine.resolveSongEffectUrl strictly uses magic_* without KTV matching route
    const engineSrc = read('src/services/kugou/kugouEngine.ts');
    const fxStart = engineSrc.indexOf('async resolveSongEffectUrl(');
    const fxEnd = engineSrc.indexOf('async matchAudioPcm(', fxStart);
    const fxBody = engineSrc.slice(fxStart, fxEnd);
    expect(fxBody).toContain('getMagicSongUrl');
    expect(fxBody).toContain('relate_goods');
    expect(fxBody).not.toContain('matchAccompanyTrack');
    expect(fxBody).not.toContain('/audio/accompany/matching');

    // Native playback service propagates variantId & audioTrackIndex across dual decks
    const serviceKt = read('android/app/src/main/java/com/xhd2005/puretone/player/EchoPlaybackService.kt');
    expect(serviceKt).toContain('val variantId: String = ""');
    expect(serviceKt).toContain('val audioTrackIndex: Int = -1');
    expect(serviceKt).toContain('applyTrackVariantStateFromEntry');
    expect(serviceKt).toContain('label.contains("instrumental")');

    // melune-karaoke retired from registry & pruned on hydrate()
    vi.stubGlobal('localStorage', createMemoryStorage());
    setActivePinia(createPinia());
    const settings = useSettingsStore();
    settings.songEffectId = 'accompany';
    expect(settings.exportSnapshot().songEffectId).toBe('accompany');

    await echoSystem.kvSetJson('plugins.installed.v1', [
      {
        manifest: {
          protocol: 'melune-ext/v1',
          id: 'melune-karaoke',
          name: '伴唱消音',
          version: '3.2.0',
          author: 'MELUNE',
          description: 'retired',
          sha256: 'a'.repeat(64),
          permissions: ['storage'],
        },
        code: 'module.exports = {};',
        sourceUrl: 'https://example.com/karaoke.js',
        enabled: true,
        installedAt: 1,
        updatedAt: 1,
        grantedPermissions: ['storage'],
      },
    ]);
    const pluginsStore = usePluginsStore();
    await pluginsStore.hydrate('2.7.2-beta.4');
    expect(pluginsStore.installed.some((p) => p.manifest.id === 'melune-karaoke')).toBe(false);

    await echoSystem.kvDelete('plugins.installed.v1');
    vi.unstubAllGlobals();
  });

  it('compiles 4-tab unified AudioEffectSheet with honest quality strip, collapsed EQ sliders & single Settings entry', () => {
    const fxSrc = read('src/components/AudioEffectSheet.vue');
    expect(fxSrc).toContain('data-audio-quality-strip');
    expect(fxSrc).toContain('data-quality-unavailable');
    expect(fxSrc).toContain('data-audio-reset-all-btn');
    expect(fxSrc).toContain('data-audio-tab-song-effect');
    expect(fxSrc).toContain('data-song-effect-grid');
    expect(fxSrc).toContain('data-audio-tab-spatial');
    expect(fxSrc).toContain('data-audio-tab-engine');
    expect(fxSrc).toContain('<AudioEngineSettingsPanel');
    expect(fxSrc).toContain('data-audio-tab-eq');
    expect(fxSrc).toContain('data-eq-custom-toggle');
    expect(fxSrc).not.toContain(':global(.dark)');
    expect(fxSrc).not.toContain('color-mix(');
    expect(fxSrc).not.toContain('oklch(');
    expect(fxSrc).not.toContain('v-html');
    expect(fxSrc).not.toContain('aspect-ratio:');

    const sfc = parseSfc(fxSrc, { filename: 'AudioEffectSheet.vue' });
    expect(sfc.errors).toEqual([]);
    const compiled = compileTemplate({
      source: sfc.descriptor.template!.content,
      filename: 'AudioEffectSheet.vue',
      id: 'audio-effect-sheet-beta4',
    });
    expect(compiled.errors).toEqual([]);

    const settingsSrc = read('src/components/SettingsTabPanel.vue');
    expect(settingsSrc).toContain('data-settings-audio-entry');
    expect(settingsSrc).not.toContain('<AudioEngineSettingsPanel');

    for (const k of ['audio.tabSongEffect', 'audio.tabEngine', 'audio.resetAll', 'audio.eqCustomToggle'] as const) {
      expect(zhCN[k].trim().length, `zhCN.${k}`).toBeGreaterThan(0);
      expect(zhTW[k].trim().length, `zhTW.${k}`).toBeGreaterThan(0);
      expect(enUS[k].trim().length, `enUS.${k}`).toBeGreaterThan(0);
    }
  });

  it('ships persistent controllable AudioMatchOrbManager & upgraded melune-audio-match@2.0.0 with 9-plugin registry and beta.4 alignment', async () => {
    expect(exists('android/app/src/main/java/com/xhd2005/puretone/audio/AudioMatchOrbManager.kt')).toBe(true);
    const orbKt = read('android/app/src/main/java/com/xhd2005/puretone/audio/AudioMatchOrbManager.kt');
    expect(orbKt).toContain('object AudioMatchOrbManager');
    expect(orbKt).toContain('buildIdleOrbView');
    expect(orbKt).toContain('buildListeningPillView');
    expect(orbKt).toContain('buildMatchedCardView');
    expect(orbKt).toContain('dispatchAudioMatchOrbAction("play"');
    expect(orbKt).toContain('dispatchAudioMatchOrbAction("favorite"');

    const fgsKt = read('android/app/src/main/java/com/xhd2005/puretone/audio/AudioMatchForegroundService.kt');
    expect(fgsKt).toContain('dispatchAudioMatchCaptureTick');
    expect(fgsKt).toContain('AudioMatchOrbManager.updateListeningProgress');

    const registryPath = path.resolve(process.cwd(), '../melune-plugins/melune-registry.json');
    if (fs.existsSync(registryPath)) {
      const reg = validateRegistryIndex(JSON.parse(fs.readFileSync(registryPath, 'utf8')));
      expect(reg.plugins).toHaveLength(13);
      expect(reg.plugins.some((p) => p.id === 'melune-karaoke')).toBe(false);
      expect(reg.plugins.some((p) => p.id === 'melune-audio-match' && p.version === '2.0.1')).toBe(true);
    }

    const matchDir = path.resolve(process.cwd(), '../melune-plugins/plugins/melune-audio-match');
    if (fs.existsSync(matchDir)) {
      const manifestRaw = JSON.parse(fs.readFileSync(path.join(matchDir, 'melune-plugin.json'), 'utf8'));
      const code = fs.readFileSync(path.join(matchDir, 'index.js'), 'utf8');
      const manifest = validatePluginManifest({ ...manifestRaw, sha256: computeUtf8Sha256Hex(code) });
      expect(manifest.version).toBe('2.0.1');
      expect(manifest.minAppVersion).toBe('2.7.2-beta.4');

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
      expect(
        await pluginRuntime.loadPlugin({
          manifest,
          code,
          sourceUrl: 'https://example.com/melune-audio-match/index.js',
          enabled: true,
          installedAt: Date.now(),
          updatedAt: Date.now(),
          grantedPermissions: [...manifest.permissions],
        }),
      ).toBe(true);
      const panel = await pluginRuntime.renderPluginPanel('melune-audio-match');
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
    const notes = extractVersionChangelog(read('CHANGELOG.md'), '2.7.2-beta.4');
    expect(notes).toContain('AudioMatchOrbManager.kt');
    expect(notes).toContain('melune-audio-match@2.0.0');
    expect(notes).toContain('melune-karaoke');
  });
});
