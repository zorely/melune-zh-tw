import fs from 'node:fs';
import path from 'node:path';
import { parse as parseSfc, compileTemplate } from 'vue/compiler-sfc';
import { createPinia, setActivePinia } from 'pinia';
import { describe, expect, it, vi } from 'vitest';
import { echoSystem } from '@/native/echoSystem';
import { kugouApi } from '@/services/kugou/kugouEngine';
import { pluginRuntime } from '@/services/plugins/pluginRuntime';
import { computeUtf8Sha256Hex, validatePluginManifest } from '@/services/plugins/registryClient';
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

describe('v2.7.1-beta.5 Hard-Null 24-bit STFT, Anti-Crash Streaming ONNX & Zero-Overlap Karaoke UI', () => {
  it('places non-clickable karaoke status pill next to sourceTag and mounts monochrome plugin action in bottom footer bar', () => {
    const npSrc = read('src/components/NowPlayingSheet.vue');
    expect(npSrc).toContain('data-karaoke-status-pill');
    expect(npSrc).toContain('pointer-events-none select-none');
    expect(npSrc).toContain('data-plugin-footer-action');
    expect(npSrc).not.toContain('data-karaoke-meta-btn');
    expect(npSrc).not.toContain('data-karaoke-sing-bar');
    expect(npSrc).not.toContain('data-karaoke-footer-btn');
    // Footer slot stays cleanly below transport row
    const transportIdx = npSrc.indexOf('class="np-transport"');
    const footerIdx = npSrc.indexOf('class="np-footer-bar"');
    expect(footerIdx).toBeGreaterThan(transportIdx);

    // Chromium 80+ CSS safety & template syntax verification
    expect(npSrc).not.toContain(':global(.dark)');
    expect(npSrc).not.toContain('color-mix(');
    expect(npSrc).not.toContain('oklch(');
    expect(npSrc).not.toContain('v-html');

    const sfc = parseSfc(npSrc, { filename: 'NowPlayingSheet.vue' });
    expect(sfc.errors).toEqual([]);
    const compiled = compileTemplate({
      source: sfc.descriptor.template!.content,
      filename: 'NowPlayingSheet.vue',
      id: 'np-beta5-test',
    });
    expect(compiled.errors).toEqual([]);
  });

  it('hardens Android DSP 24/32-bit Hi-Res FLAC handling and removes largeHeap / ONNX bloat', () => {
    const manifestXml = read('android/app/src/main/AndroidManifest.xml');
    expect(manifestXml).not.toContain('android:largeHeap="true"');

    const dspKt = read('android/app/src/main/java/com/xhd2005/puretone/player/PureToneDspAudioProcessor.kt');
    expect(dspKt).toContain('C.ENCODING_PCM_24BIT');
    expect(dspKt).toContain('C.ENCODING_PCM_32BIT');
    expect(dspKt).toContain('processPcm24SamplesForTest');
    expect(dspKt).toContain('ENCODING_PCM_32BIT -> input.getInt()');
    expect(dspKt).toContain('ConvolverDsp');
  });

  it('validates melune-karaoke@3.2.0 cloud switching & 3-column tile-grid panel', async () => {
    const pluginDir = path.resolve(process.cwd(), '../melune-plugins/plugins/melune-karaoke');
    if (!fs.existsSync(pluginDir)) return;

    const manifestRaw = JSON.parse(fs.readFileSync(path.join(pluginDir, 'melune-plugin.json'), 'utf8'));
    const code = fs.readFileSync(path.join(pluginDir, 'index.js'), 'utf8');
    const manifest = validatePluginManifest({ ...manifestRaw, sha256: computeUtf8Sha256Hex(code) });
    expect(manifest.version).toBe('3.2.0');

    vi.stubGlobal('localStorage', createMemoryStorage());
    setActivePinia(createPinia());
    await pluginRuntime.unloadAll();

    let cloudSwapped = false;
    let restored = 0;
    const resolveSpy = vi.spyOn(kugouApi, 'resolveSongEffectUrl').mockImplementation(async (_song, effectId) =>
      effectId === 'accompany' || effectId === 'piano'
        ? {
            url: `https://example.com/${effectId}.mkv`,
            kind: effectId === 'accompany' ? 'magic_mkv' : 'magic_stream',
            audioTrackIndex: effectId === 'accompany' ? 0 : -1,
            label: effectId,
          }
        : null,
    );
    pluginRuntime.setHostBridge({
      getAppVersion: () => '2.7.2-beta.2',
      getActiveAccount: () => null,
      listAccounts: () => [],
      getAuthForUser: () => null,
      refreshAccount: async () => {},
      showToast: () => {},
      getCurrentTrack: () => ({ id: 's1', hash: 'h1', title: 'Track', artist: 'Artist', album: '', duration: 200, coverUrl: '' }),
      setVocalRemovalConfig: async () => {},
      swapTrackVariantStream: async () => {
        cloudSwapped = true;
        return { ok: true, count: 1 };
      },
      restoreOriginalTrackStream: async () => {
        cloudSwapped = false;
        restored += 1;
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

    const panel = await pluginRuntime.renderPluginPanel('melune-karaoke');
    expect(panel?.sections.length).toBe(2);
    const grid = panel?.sections[0]?.blocks[0];
    expect(grid?.type === 'tile-grid' ? grid.items.map((o) => o.id) : []).toContain('accompany');
    const shortcutToggle = panel?.sections[1]?.blocks[0];
    expect(shortcutToggle?.type).toBe('toggle');

    await pluginRuntime.dispatchPluginAction('melune-karaoke', 'set_effect', { effectId: 'accompany' });
    expect(cloudSwapped).toBe(true);
    await pluginRuntime.dispatchPluginAction('melune-karaoke', 'set_effect', { effectId: 'off' });
    expect(cloudSwapped).toBe(false);
    expect(restored).toBeGreaterThanOrEqual(1);

    const notesV5 = extractVersionChangelog(read('CHANGELOG.md'), '2.7.1-beta.5');
    expect(notesV5).toContain('C.ENCODING_PCM_24BIT');
    expect(notesV5).toContain('melune-karaoke@2.1.0');

    resolveSpy.mockRestore();
    await echoSystem.kvDelete('ext.data.melune-karaoke:karaoke.v3.state');
    await pluginRuntime.unloadAll();
    vi.unstubAllGlobals();
  });
});
