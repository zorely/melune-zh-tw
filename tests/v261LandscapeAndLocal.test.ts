import fs from 'node:fs';
import path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import {
  clampFoliaCamera,
  computeCenteredHeroCamera,
  computeFolia2DLayout,
  computeVisibleFoliaCells,
} from '@/utils/foliaMosaic';
import { computeCoverFlowCardTransform } from '@/utils/heroMorph';
import { isLocalAudioUri, resolvePlayableStream } from '@/services/playback/urlResolver';
import { pluginRuntime } from '@/services/plugins/pluginRuntime';
import { computeUtf8Sha256Hex, validatePluginManifest } from '@/services/plugins/registryClient';
import { ALL_MELUNE_PERMISSIONS, MELUNE_EXT_PROTOCOL } from '@/services/plugins/types';
import { PLUGIN_PERMISSION_META } from '@/services/plugins/pluginUiMeta';
import { mirrorPlaylistSnapshotOnIdUpgrade } from '@/stores/playlists';
import { readPlaylistSnapshot, writePlaylistSnapshot } from '@/services/playback/playlistSnapshotCache';
import { enUS, zhCN, zhTW } from '@/i18n/messages';
import type { Song } from '@/types/music';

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

function makeSongs(count: number): Song[] {
  return Array.from({ length: count }, (_, i) => ({
    id: `song_${i}`,
    hash: `HASH${String(i).padStart(28, '0')}`,
    title: `Song ${i + 1}`,
    artist: `Artist ${(i % 20) + 1}`,
    album: `Album ${(i % 10) + 1}`,
    duration: 210,
    coverUrl: `https://img.example/${i}.jpg`,
  }));
}

describe('v2.6.1 2D Folia Mosaic Overhaul, Direct-DOM CoverFlow & GPU Pause', () => {
  it('lays out hero strictly flush as an in-grid 2x2 cell with zero overlap and virtualizes 1,000-track queues cleanly', () => {
    const songs = makeSongs(1000);
    const cellSize = 112;
    const gap = 4;
    const layout = computeFolia2DLayout(songs, 42, cellSize, gap);
    expect(layout).not.toBeNull();
    const validLayout = layout!;

    const hero = validLayout.hero;
    expect(hero.width).toBe(cellSize * 2 + gap);
    expect(hero.height).toBe(cellSize * 2 + gap);
    expect(hero.queueIndex).toBe(42);
    expect(hero.x).toBe(hero.col * validLayout.stride);
    expect(hero.y).toBe(hero.row * validLayout.stride);

    // Zero overlap: no 1x1 tile may occupy any of the 4 grid slots covered by the 2x2 hero
    for (const tile of validLayout.cells) {
      const overlapsCol = tile.col >= hero.col && tile.col < hero.col + 2;
      const overlapsRow = tile.row >= hero.row && tile.row < hero.row + 2;
      expect(overlapsCol && overlapsRow).toBe(false);
    }

    // Center camera on hero and verify 2D viewport culling mounts only a small visible slice (< 70 tiles)
    const cam = computeCenteredHeroCamera(validLayout, 840, 390);
    const clamped = clampFoliaCamera(validLayout, cam.camX, cam.camY, 840, 390);
    const visible = computeVisibleFoliaCells(validLayout, clamped.camX, clamped.camY, 840, 390, 1);
    expect(visible.length).toBeGreaterThan(12);
    expect(visible.length).toBeLessThan(70);
  });

  it('keeps small queues seamlessly tiled with deterministic keys and ensures clip-free 3D CoverFlow Z-depth', () => {
    const small = makeSongs(4);
    const layout = computeFolia2DLayout(small, 1, 110, 4);
    expect(layout).not.toBeNull();
    const validLayout = layout!;
    expect(validLayout.cols).toBeGreaterThanOrEqual(9);
    expect(validLayout.rows).toBeGreaterThanOrEqual(5);
    expect(validLayout.hero.queueIndex).toBe(1);

    const uniqueKeys = new Set(validLayout.cells.map((t) => t.key));
    expect(uniqueKeys.size).toBe(validLayout.cells.length);

    // Moderated tz <= 30 prevents vertical overflow into top HUD / bottom controls on 360dp landscape phones
    const center = computeCoverFlowCardTransform(0, 150);
    expect(center.tz).toBeLessThanOrEqual(30);
    expect(center.rotateY).toBe(0);
    expect(center.scale).toBe(1);

    const side = computeCoverFlowCardTransform(1, 150);
    expect(side.tz).toBeLessThan(center.tz);
    expect(Math.abs(side.rotateY)).toBeLessThanOrEqual(52);
  });

  it('verifies zero-flicker 2D single-canvas, touch-action: none, fluid background pause, and CSS compatibility', () => {
    const read = (rel: string) => fs.readFileSync(path.resolve(process.cwd(), rel), 'utf8');

    const foliaVue = read('src/components/FoliaCanvasMosaicStage.vue');
    expect(foliaVue).toContain('computeFolia2DLayout');
    expect(foliaVue).toContain('computeVisibleFoliaCells');
    expect(foliaVue).toContain('touch-action: none');
    expect(foliaVue).toContain('data-folia-recenter-btn');
    expect(foliaVue).not.toContain('will-change');
    expect(foliaVue).not.toContain('background-clip: text');
    expect(foliaVue).not.toContain(':global(.dark)');
    expect(foliaVue).not.toContain('color-mix(');
    expect(foliaVue).not.toContain('v-html');

    const cfVue = read('src/components/CoverFlowStage.vue');
    expect(cfVue).toContain('touch-action: none');
    expect(cfVue).toContain('data-coverflow-deck');
    expect(cfVue).toContain('computeCoverFlowCanvasCard');
    expect(cfVue).not.toContain('will-change');
    expect(cfVue).not.toContain(':global(.dark)');
    expect(cfVue).not.toContain('color-mix(');

    const studioVue = read('src/components/LandscapeStudioStage.vue');
    expect(studioVue).toContain("emit('mode-change'");
    expect(studioVue).toContain("emit('opaque-change'");

    const npVue = read('src/components/NowPlayingSheet.vue');
    expect(npVue).toContain('activeLandscapeOpaque');
    expect(npVue).toContain('!(renderedLandscape && activeLandscapeOpaque)');
  });
});

describe('v2.6.1 Local Audio Fast-Path, media.local Sandbox, Declarative UI & Snapshot Handoff', () => {
  beforeEach(async () => {
    vi.stubGlobal('localStorage', createMemoryStorage());
    setActivePinia(createPinia());
    pluginRuntime.setSafeMode(false);
    await pluginRuntime.unloadAll();
  });

  it('resolves content:// and file:// local songs in 0ms offline without SimpleCache duplication', async () => {
    expect(isLocalAudioUri('content://media/external/audio/media/42')).toBe(true);
    expect(isLocalAudioUri('file:///storage/emulated/0/Music/a.flac')).toBe(true);
    expect(isLocalAudioUri('https://cdn.example/a.mp3')).toBe(false);

    const localFlac: Song = {
      id: 'local_42',
      hash: 'ENRICHED_HASH_FOR_KRC_LYRICS_0001',
      title: '晴天',
      artist: '周杰伦',
      album: '叶惠美',
      duration: 269,
      coverUrl: 'https://img.example/cover.jpg',
      resolvedUrl: 'content://media/external/audio/media/42',
      resolvedQuality: 'flac',
      sourceTag: '本地無損 FLAC',
    };

    const resolved = await resolvePlayableStream(localFlac, '320');
    expect(resolved.url).toBe('content://media/external/audio/media/42');
    expect(resolved.quality).toBe('flac');
    expect(resolved.sourceTag).toBe('本地無損 FLAC');
    expect(resolved.cacheKey).toBeUndefined();
    expect(resolved.isUnblocked).toBe(false);
  });

  it('enforces media.local permission gate in sandbox runtime and registers permission metadata', async () => {
    expect(ALL_MELUNE_PERMISSIONS).toContain('media.local');
    expect(PLUGIN_PERMISSION_META['media.local'].label).toContain('本機音訊');

    const scanSpy = vi.fn(async () => ({
      granted: true,
      tracks: [
        {
          id: 'local_1',
          contentUri: 'content://media/external/audio/media/1',
          title: '七里香',
          artist: '周杰伦',
          album: '七里香',
          duration: 299,
          sizeBytes: 30_000_000,
          fileName: '周杰伦 - 七里香.flac',
          folder: 'Music',
          mimeType: 'audio/flac',
          format: 'FLAC',
          dateAdded: 1730000000,
        },
      ],
      total: 1,
      folders: [{ name: 'Music', count: 1 }],
    }));

    pluginRuntime.setHostBridge({
      getAppVersion: () => '2.6.1',
      getActiveAccount: () => null,
      listAccounts: () => [],
      getAuthForUser: () => null,
      refreshAccount: async () => {},
      showToast: () => {},
      checkLocalAudioPermission: async () => true,
      requestLocalAudioPermission: async () => true,
      scanLocalAudio: scanSpy,
    });

    const probeCode = `
      module.exports = defineMelunePlugin({
        async setup(ctx) {
          const res = await ctx.media.scanLocalAudio({ minDurationSec: 15 });
          ctx.log('info', 'scanned ' + res.total);
        },
      });
    `;
    const sha256 = computeUtf8Sha256Hex(probeCode);

    // Without media.local permission -> rejected cleanly
    const deniedOk = await pluginRuntime.loadPlugin({
      manifest: validatePluginManifest({
        protocol: MELUNE_EXT_PROTOCOL,
        id: 'test-no-media',
        name: 'NoMedia',
        version: '1.0.0',
        author: 'Test',
        description: 'No media perm',
        sha256,
        permissions: ['storage'],
      }),
      code: probeCode,
      sourceUrl: 'https://example.com/index.js',
      enabled: true,
      installedAt: Date.now(),
      updatedAt: Date.now(),
      grantedPermissions: ['storage'],
    });
    expect(deniedOk).toBe(false);
    expect(scanSpy).not.toHaveBeenCalled();

    // With media.local permission -> allowed and forwards to host bridge
    const grantedOk = await pluginRuntime.loadPlugin({
      manifest: validatePluginManifest({
        protocol: MELUNE_EXT_PROTOCOL,
        id: 'test-with-media',
        name: 'WithMedia',
        version: '1.0.0',
        author: 'Test',
        description: 'Has media perm',
        sha256,
        permissions: ['storage'],
        hostPermissions: ['media.local'],
      }),
      code: probeCode,
      sourceUrl: 'https://example.com/index.js',
      enabled: true,
      installedAt: Date.now(),
      updatedAt: Date.now(),
      grantedPermissions: ['storage', 'media.local'],
    });
    expect(grantedOk).toBe(true);
    expect(scanSpy).toHaveBeenCalledTimes(1);
  });

  it('mirrors local playlist snapshot cleanly from temporary listId to cloud globalCollectionId', async () => {
    const sample = makeSongs(3);
    await writePlaylistSnapshot('list_9988', sample, 3);

    const migrated = await mirrorPlaylistSnapshotOnIdUpgrade('list_9988', 'collection_1_9988_55', {
      totalVer: 12,
      trackCount: 3,
    });
    expect(migrated).toBe(true);

    const targetSnap = await readPlaylistSnapshot('collection_1_9988_55');
    expect(targetSnap).not.toBeNull();
    expect(targetSnap!.songs).toHaveLength(3);
    expect(targetSnap!.totalVer).toBe(12);
  });

  it('verifies minimal read-only Android permissions, UI blocks, Library on-demand shortcut & trilingual i18n', () => {
    const read = (rel: string) => fs.readFileSync(path.resolve(process.cwd(), rel), 'utf8');

    const manifest = read('android/app/src/main/AndroidManifest.xml');
    expect(manifest).toContain('android.permission.READ_MEDIA_AUDIO');
    expect(manifest).toContain('android.permission.READ_EXTERNAL_STORAGE');
    expect(manifest).toContain('android:maxSdkVersion="32"');
    expect(manifest).not.toContain('MANAGE_EXTERNAL_STORAGE');

    const renderer = read('src/components/PluginPanelRenderer.vue');
    expect(renderer).toContain('data-plugin-progress');
    expect(renderer).toContain('data-plugin-track-list');
    expect(renderer).toContain('allowWhileBusy');
    expect(renderer).not.toContain(':global(.dark)');
    expect(renderer).not.toContain('v-html');

    const libVue = read('src/views/LibraryView.vue');
    expect(libVue).toContain('data-library-plugin-capsules');
    expect(libVue).toContain('libraryPanelPlugins');
    expect(libVue).not.toContain(':global(.dark)');

    const keys = ['np.mosaicRecenter', 'library.localMusicTitle', 'library.localMusicSub'] as const;
    for (const k of keys) {
      expect(zhCN[k].trim().length).toBeGreaterThan(0);
      expect(zhTW[k].trim().length).toBeGreaterThan(0);
      expect(enUS[k].trim().length).toBeGreaterThan(0);
    }
  });
});
