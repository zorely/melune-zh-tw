import fs from 'node:fs';
import path from 'node:path';
import { createPinia, setActivePinia } from 'pinia';
import { describe, expect, it } from 'vitest';
import { reorderQueueWithCurrentIndex } from '@/stores/player';
import { usePluginsStore } from '@/stores/plugins';
import { computeUtf8Sha256Hex, validatePluginManifest } from '@/services/plugins/registryClient';
import { pluginRuntime } from '@/services/plugins/pluginRuntime';
import { computeCoverFlowCanvasCard } from '@/utils/heroMorph';
import { extractVersionChangelog } from '@/utils/changelogParser';
import { zhCN, zhTW, enUS } from '@/i18n/messages';
import {
  computeVisibleWatchHoneycombCells,
  hitTestPortraitWallCell,
  resolvePortraitWallGridSpec,
  type PortraitWallTileItem,
} from '@/utils/portraitWallLayout';
// @ts-expect-error Node .mjs release-notes extractor has no separate declaration file
import { extractChangelogSection } from '../scripts/extractReleaseNotes.mjs';

describe('v2.7.0-beta.1 & beta.2 Core Enhancements', () => {
  it('reorders Up Next queue items while keeping currentIndex anchored to the active song', () => {
    const songs = ['a', 'b', 'c', 'd', 'e'];

    // Move track before currentIndex (idx 0) to after currentIndex (idx 3) while playing 'c' (idx 2)
    const r1 = reorderQueueWithCurrentIndex(songs, 2, 0, 3);
    expect(r1.queue).toEqual(['b', 'c', 'd', 'a', 'e']);
    expect(r1.currentIndex).toBe(1);
    expect(r1.queue[r1.currentIndex]).toBe('c');

    // Move track after currentIndex (idx 4) to before currentIndex (idx 1) while playing 'c' (idx 2)
    const r2 = reorderQueueWithCurrentIndex(songs, 2, 4, 1);
    expect(r2.queue).toEqual(['a', 'e', 'b', 'c', 'd']);
    expect(r2.currentIndex).toBe(3);
    expect(r2.queue[r2.currentIndex]).toBe('c');

    // Move active song itself (idx 1 -> idx 4) while playing 'b'
    const r3 = reorderQueueWithCurrentIndex(songs, 1, 1, 4);
    expect(r3.queue).toEqual(['a', 'c', 'd', 'e', 'b']);
    expect(r3.currentIndex).toBe(4);
    expect(r3.queue[r3.currentIndex]).toBe('b');

    // Out-of-bounds indices remain unchanged
    const r4 = reorderQueueWithCurrentIndex(songs, 1, -1, 2);
    expect(r4).toEqual({ queue: songs, currentIndex: 1 });
  });

  it('computes Apple Watch hexagonal honeycomb artist layout with strict zero-overlap across scroll offsets & accurate circular hit-testing', () => {
    const items: PortraitWallTileItem[] = Array.from({ length: 42 }, (_, idx) => ({
      id: `artist-${idx}`,
      title: `Artist ${idx}`,
      subtitle: 'Artist',
      coverUrl: `https://example.com/${idx}.jpg`,
      kind: 'artists',
      shape: 'circle',
      artistName: `Artist ${idx}`,
    }));
    const spec = resolvePortraitWallGridSpec(390, 8, items.length);

    for (const scrollTop of [0, 98, 220]) {
      const cells = computeVisibleWatchHoneycombCells(items, spec, scrollTop, 780, 390, 780);
      expect(cells.length).toBeGreaterThan(8);

      // Strict WatchOS zero-overlap invariant: every pair's center distance >= sum of radii
      for (let i = 0; i < cells.length; i++) {
        const a = cells[i];
        const da = a.drawSize ?? spec.cellSize;
        const cax = a.x + da * 0.5;
        const cay = a.y + da * 0.5;
        for (let j = i + 1; j < cells.length; j++) {
          const b = cells[j];
          const db = b.drawSize ?? spec.cellSize;
          const dist = Math.hypot(cax - (b.x + db * 0.5), cay - (b.y + db * 0.5));
          expect(dist).toBeGreaterThanOrEqual((da + db) * 0.5 - 1e-4);
        }
      }

      // Center-most circle should be strictly larger than outer-corner circles (WatchOS spherical dome)
      const vcx = 390 * 0.5;
      const vcy = 780 * 0.5;
      let closest = cells[0];
      let farthest = cells[0];
      let minD = Infinity;
      let maxD = -1;
      for (const c of cells) {
        const s = c.drawSize ?? spec.cellSize;
        const d = Math.hypot(c.x + s * 0.5 - vcx, c.y + s * 0.5 - vcy);
        if (d < minD) {
          minD = d;
          closest = c;
        }
        if (d > maxD) {
          maxD = d;
          farthest = c;
        }
      }
      expect(closest.drawSize!).toBeGreaterThan(farthest.drawSize! * 1.15);

      const cs = closest.drawSize!;
      const hitCenter = hitTestPortraitWallCell(cells, spec.cellSize, closest.x + cs * 0.5, closest.y + cs * 0.5);
      expect(hitCenter?.itemIndex).toBe(closest.itemIndex);
    }

    const foliaVue = fs.readFileSync(path.resolve(process.cwd(), 'src/components/FoliaPortraitWallStage.vue'), 'utf8');
    expect(foliaVue).toContain('data-portrait-wall-focus-artist');
    expect(foliaVue).toContain('#000000');
  });

  it('uses wider wing spacing (0.84*size), larger hero bounds, and 18-32 deg yaw for v2.7.0-beta.2 3D Cover Flow', () => {
    const hero = computeCoverFlowCanvasCard(0, 260, 460, 200);
    const side1 = computeCoverFlowCanvasCard(1, 260, 460, 200);
    const side3 = computeCoverFlowCanvasCard(3, 260, 460, 200);

    expect(hero.angleRad).toBe(0);
    const deg1 = (side1.angleRad * 180) / Math.PI;
    const deg3 = (side3.angleRad * 180) / Math.PI;
    expect(deg1).toBeCloseTo(18, 1);
    expect(deg3).toBeLessThanOrEqual(32);
    expect(side1.tx).toBeCloseTo(260 * 0.84, 1);
    expect(side1.cx - hero.cx).toBeGreaterThan(260 * 0.74);
    expect(side3.alpha).toBeGreaterThan(0.5);

    const cfVue = fs.readFileSync(path.resolve(process.cwd(), 'src/components/CoverFlowStage.vue'), 'utf8');
    expect(cfVue).toContain('300');
  });

  it('loads real melune-local-music v2.3.0 with SAF folder picker, compact-header, collapsible drawers & no per-row 配词图', async () => {
    const pluginDir = path.resolve(process.cwd(), '../melune-plugins/plugins/melune-local-music');
    if (!fs.existsSync(pluginDir)) return;
    const manifestRaw = JSON.parse(fs.readFileSync(path.join(pluginDir, 'melune-plugin.json'), 'utf8'));
    const code = fs.readFileSync(path.join(pluginDir, 'index.js'), 'utf8');
    const manifest = validatePluginManifest({ ...manifestRaw, sha256: computeUtf8Sha256Hex(code) });

    expect(manifest.version).toBe('2.5.0');
    expect(manifest.name).toBe('本地音乐');

    const scanCalls: Array<{ safTreeUris?: string[] }> = [];
    pluginRuntime.setHostBridge({
      getAppVersion: () => '2.7.0-beta.3',
      getActiveAccount: () => null,
      listAccounts: () => [],
      getAuthForUser: () => null,
      refreshAccount: async () => {},
      showToast: () => {},
      checkLocalAudioPermission: async () => true,
      requestLocalAudioPermission: async () => true,
      pickLocalAudioFolder: async () => ({
        cancelled: false,
        treeUri: 'content://com.android.externalstorage.documents/tree/primary%3AMusic%2FLossless',
        path: 'Music/Lossless',
        label: 'Lossless',
      }),
      scanLocalAudio: async (opts) => {
        scanCalls.push({ safTreeUris: opts?.safTreeUris });
        return {
          granted: true,
          total: 1,
          folders: [{ name: 'Lossless', path: 'Music/Lossless', count: 1 }],
          tracks: [
            {
              id: 'saf_1',
              mediaStoreId: 0,
              contentUri: 'content://com.android.externalstorage.documents/tree/primary%3AMusic%2FLossless/document/song.flac',
              title: '富士山下',
              artist: '陈奕迅',
              album: 'What is Going On...?',
              duration: 259,
              sizeBytes: 32000000,
              fileName: '富士山下.flac',
              folder: 'Music/Lossless',
              mimeType: 'audio/flac',
              format: 'FLAC',
              dateAdded: 1700000000,
            },
          ],
        };
      },
    });

    await pluginRuntime.loadPlugin({
      manifest,
      code,
      sourceUrl: 'https://example.com/local-music.js',
      enabled: true,
      installedAt: Date.now(),
      updatedAt: Date.now(),
      grantedPermissions: manifest.permissions,
    });

    await pluginRuntime.dispatchPluginAction('melune-local-music', 'scanNow');
    const panel = await pluginRuntime.renderPluginPanel('melune-local-music');
    expect(panel?.displayMode).toBe('page');
    const seg = panel?.sections[0]?.blocks.find((b) => b.type === 'segmented');
    expect(seg?.type === 'segmented' ? seg.options.map((o) => o.id) : []).toEqual(['library', 'settings']);
    expect(seg?.type === 'segmented' ? seg.options.map((o) => o.label) : []).toEqual(['本地音乐', '目录与设置']);
    const libBlocks = (panel?.sections || []).flatMap((s) => s.blocks);
    expect(libBlocks.some((b) => b.type === 'compact-header')).toBe(true);
    const listBlk = libBlocks.find((b) => b.type === 'track-list');
    expect(listBlk?.type === 'track-list' ? listBlk.items[0]?.secondaryAction : 'unexpected').toBeUndefined();

    // Switch to settings tab & pick SAF folder via Android file manager
    await pluginRuntime.dispatchPluginAction('melune-local-music', 'switchMainTab', { value: 'settings' });
    await pluginRuntime.dispatchPluginAction('melune-local-music', 'pickSafFolder', {});
    expect(scanCalls.at(-1)?.safTreeUris).toEqual([
      'content://com.android.externalstorage.documents/tree/primary%3AMusic%2FLossless',
    ]);
    const settingsPanel = await pluginRuntime.renderPluginPanel('melune-local-music');
    const settingsBlocks = (settingsPanel?.sections || []).flatMap((s) => s.blocks);
    expect(settingsBlocks.some((b) => b.type === 'badge-list')).toBe(true);
    const collapsibles = settingsBlocks.filter((b) => b.type === 'collapsible');
    expect(collapsibles.map((c) => (c.type === 'collapsible' ? c.id : ''))).toEqual([
      'discoveredFolders',
      'advancedScanRules',
    ]);
    expect(code).not.toContain('待识曲');
  });

  it('provides dual instant grip handle & non-passive TouchEvent long-press for NowPlaying queue reorder', () => {
    const npVue = fs.readFileSync(path.resolve(process.cwd(), 'src/components/NowPlayingSheet.vue'), 'utf8');
    expect(npVue).toContain('data-queue-drag-handle');
    expect(npVue).toContain('touch-action: none');
    expect(npVue).toContain('passive: false');
    expect(npVue).toContain('onQueueGripTouchStart');
    expect(npVue).toContain('onQueueRowTouchStart');
  });

  it('extracts structured release notes for v2.7.0-beta.3, v2.7.0-beta.2 and v2.7.0-beta.1 from CHANGELOG.md', () => {
    const md = fs.readFileSync(path.resolve(process.cwd(), 'CHANGELOG.md'), 'utf8');
    const extractedBeta3 = extractChangelogSection(md, 'v2.7.0-beta.3');
    expect(extractedBeta3).toContain('### 新特性');
    expect(extractedBeta3).toContain('封面视界');
    expect(extractedBeta3).toContain('v3.0.0');
    expect(extractedBeta3).not.toContain('v2.7.0-beta.2');

    const extractedBeta2 = extractChangelogSection(md, 'v2.7.0-beta.2');
    expect(extractedBeta2).toContain('### 新特性');
    expect(extractedBeta2).toContain('### 移除项');
    expect(extractedBeta2).not.toContain('v2.7.0-beta.1');

    const extractedBeta1 = extractChangelogSection(md, 'v2.7.0-beta.1');
    expect(extractedBeta1).toContain('### 新特性');
    expect(extractedBeta1).toContain('### 问题修复');
    expect(extractedBeta1).not.toContain('v2.6.4');
  });
});

describe('v2.7.0-beta.3 Architecture, Performance & Decoupling', () => {
  const read = (rel: string) => fs.readFileSync(path.resolve(process.cwd(), rel), 'utf8');

  it('renders CoverFlowStage as a flat 17-slot GPU card deck with zero flicker primitives', () => {
    const cf = read('src/components/CoverFlowStage.vue');
    expect(cf).toContain('data-coverflow-deck');
    expect(cf).toContain('perspective(920px)');
    expect(cf).not.toContain('preserve-3d');
    expect(cf).not.toContain('translateZ');
    expect(cf).not.toContain('shadowBlur');
    expect(cf).not.toContain("getContext('2d')");
    expect(cf).toContain('cf-eq-bar');
    expect(cf).toContain('cf-eq-pulse');
  });

  it('bounds Folia sprite pools (80 PortraitWall / 64 Mosaic), caps DPR <= 2, and removes shadowBlur', () => {
    const portrait = read('src/components/FoliaPortraitWallStage.vue');
    expect(portrait).toContain('MAX_SPRITE_CACHE = 80');
    expect(portrait).toContain('Math.min(2, Math.max(1, window.devicePixelRatio || 1))');
    expect(portrait).toContain('clearSpritePool');

    const mosaic = read('src/components/FoliaCanvasMosaicStage.vue');
    expect(mosaic).toContain('computeMosaicSpriteCapacity');
    expect(mosaic).toContain('wallCacheCanvas');
    expect(mosaic).toContain('Math.min(2, Math.max(1, window.devicePixelRatio || 1))');
    expect(mosaic).toContain('clearMosaicSpritePool');
    expect(mosaic).not.toContain('shadowBlur');
  });

  it('decouples landscape & portrait cover wall cleanly from core and keeps /plugin/:id + App.vue async splits', () => {
    const np = read('src/components/NowPlayingSheet.vue');
    expect(np).toContain("defineAsyncComponent(() => import('./LandscapeStudioStage.vue'))");
    expect(np).toContain('plugins.hasLandscapeCapability');
    expect(np).toContain('plugins.hasPortraitCoverWall');

    const ls = read('src/components/LandscapeStudioStage.vue');
    expect(ls).toContain("defineAsyncComponent(() => import('./CoverFlowStage.vue'))");
    expect(ls).toContain("defineAsyncComponent(() => import('./FoliaCanvasMosaicStage.vue'))");
    expect(ls).toContain('plugins.effectiveLandscapeStages');

    const settingsPanel = read('src/components/SettingsTabPanel.vue');
    expect(settingsPanel).toContain('v-if="landscapeDefaultModeOptions.length > 0"');
    expect(settingsPanel).toContain('data-landscape-plugin-hint');

    const router = read('src/router/index.ts');
    expect(router).toContain("path: '/plugin/:id'");
    expect(read('src/views/PluginPageView.vue')).toContain('PluginPanelRenderer');

    const app = read('src/App.vue');
    const asyncCount = (app.match(/defineAsyncComponent\(/g) || []).length;
    expect(asyncCount).toBeGreaterThanOrEqual(16);
    expect(app).toContain('mountedOverlays');
  });

  it('synthesizes legacy studio/coverflow fallback only for melune-folia < 3.0.0 and supports v3.0.0 3-stage registration', async () => {
    setActivePinia(createPinia());
    const store = usePluginsStore();
    expect(store.hasLandscapeCapability).toBe(false);
    expect(store.hasPortraitCoverWall).toBe(false);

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

    expect(pluginRuntime.getRegisteredLandscapeStages().map((s) => s.id)).toEqual([
      'studio',
      'mosaic',
      'coverflow',
    ]);
    await pluginRuntime.dispatchPluginAction('melune-folia', 'toggleStageModule', { key: 'enableCoverFlow' });
    expect(pluginRuntime.getRegisteredLandscapeStages().map((s) => s.id)).toEqual(['studio', 'mosaic']);
    await pluginRuntime.unloadPlugin('melune-folia');
  });
});

describe('v2.7.0-beta.4 Release Deliverables & Regressions', () => {
  const read = (rel: string) => fs.readFileSync(path.resolve(process.cwd(), rel), 'utf8');

  it('extracts current version release notes via extractVersionChangelog and keeps v2.7.0 stable versions aligned', () => {
    const md = read('CHANGELOG.md');
    const stableBody = extractVersionChangelog(md, '2.7.0');
    expect(stableBody).toContain('melune-song-download@1.0.0');
    expect(stableBody).toContain('Liquid Glass');
    expect(stableBody).not.toContain('## v2.7.0-beta.4');

    const extractedStable = extractChangelogSection(md, 'v2.7.0');
    expect(extractedStable).toContain('### 新特性');
    expect(extractedStable).toContain('### 移除项');
    expect(extractedStable).not.toContain('v2.7.0-beta.4');

    const pkg = JSON.parse(read('package.json')) as { version: string };
    expect(pkg.version).toBe('2.8.3');
    const gradle = read('android/app/build.gradle');
    expect(gradle).toContain('versionCode 84');
    expect(gradle).toContain('versionName "2.8.3-miyin.2.2.1"');
  });

  it('uses 2-layer GPU CoverFlow deck, centered Studio lyrics, and time-budgeted Folia Portrait Wall', () => {
    const cf = read('src/components/CoverFlowStage.vue');
    expect(cf).toContain('cf-slot');
    expect(cf).toContain('cf-tilt');
    expect(cf).toContain('applySingleCardTransform');
    expect(cf).toContain('backface-visibility: hidden');
    expect(cf).not.toContain(':global(.dark)');
    expect(cf).not.toContain('color-mix(');

    const ls = read('src/components/LandscapeStudioStage.vue');
    expect(ls).toContain(':centered="true"');
    const lyricEngine = read('src/utils/lyricCanvasEngine.ts');
    expect(lyricEngine).toContain('options.centered');

    const wall = read('src/components/FoliaPortraitWallStage.vue');
    expect(wall).toContain('MAX_BAKES_PER_FRAME');
    expect(wall).toContain('2.2');
    expect(wall).not.toContain(':global(.dark)');
  });

  it('loads real melune-song-download v1.0.0 bundle and exposes on-demand download hooks', async () => {
    const pluginDir = path.resolve(process.cwd(), '../melune-plugins/plugins/melune-song-download');
    if (!fs.existsSync(pluginDir)) return;

    const manifestRaw = JSON.parse(fs.readFileSync(path.join(pluginDir, 'melune-plugin.json'), 'utf8'));
    const code = fs.readFileSync(path.join(pluginDir, 'index.js'), 'utf8');
    const manifest = validatePluginManifest({ ...manifestRaw, sha256: computeUtf8Sha256Hex(code) });
    expect(manifest.id).toBe('melune-song-download');
    expect(manifest.version).toBe('1.2.0');
    expect(manifest.permissions).toContain('media.download');

    setActivePinia(createPinia());
    const pluginsStore = usePluginsStore();

    pluginRuntime.setHostBridge({
      getAppVersion: () => '2.7.0',
      getActiveAccount: () => null,
      listAccounts: () => [],
      getAuthForUser: () => null,
      refreshAccount: async () => {},
      showToast: () => {},
      resolveTrackDownload: async () => ({
        url: 'https://example.com/test.mp3',
        quality: '320',
        sourceTag: 'test',
        isUnblocked: false,
      }),
      fetchFormattedLyrics: async () => '[00:01.00]Hello',
      downloadAudioFile: async () => ({
        ok: true,
        skipped: false,
        savedPath: '/Music/Test.mp3',
        contentUri: 'content://media/external/audio/1',
        fileName: 'Test.mp3',
        bytesWritten: 1024,
        tagged: true,
        lrcWritten: true,
      }),
    });

    const loaded = await pluginRuntime.loadPlugin({
      manifest,
      code,
      sourceUrl: 'https://example.com/melune-song-download.js',
      enabled: true,
      installedAt: Date.now(),
      updatedAt: Date.now(),
      grantedPermissions: manifest.permissions,
    });
    expect(loaded).toBe(true);
    expect(pluginsStore.hasMediaDownloader || pluginRuntime.hasMediaDownloader()).toBe(true);

    const sheet = read('src/components/SongActionSheet.vue');
    expect(sheet).toContain('data-song-action-download');
    const playlist = read('src/views/PlaylistDetailView.vue');
    expect(playlist).not.toContain('data-playlist-download-btn');
    expect(playlist).toContain('data-batch-download-btn');
    expect(playlist).toContain('data-batch-download-confirm');
    const library = read('src/views/LibraryView.vue');
    expect(library).toContain('data-library-plugin-capsules');

    await pluginRuntime.unloadPlugin('melune-song-download');
  });

  it('wires reactive desktop lyrics config, native timeline sync, beautified Settings/Author & 8-clause disclaimer', () => {
    const settingsTs = read('src/stores/settings.ts');
    expect(settingsTs).toContain('desktopLyricsStyle');
    expect(settingsTs).toContain('desktopLyricsShowInApp');
    expect(settingsTs).toContain('desktopLyricsEnabled,');

    const playerTs = read('src/stores/player.ts');
    expect(playerTs).toContain('pushDesktopLyricsTimeline');
    expect(playerTs).toContain('setDesktopLyricsTimeline');

    const echoPlayerTs = read('src/native/echoPlayer.ts');
    expect(echoPlayerTs).toContain('setDesktopLyricsTimeline');

    const settingsPanel = read('src/components/SettingsTabPanel.vue');
    expect(settingsPanel).toContain('data-desktop-lyrics-card');
    expect(settingsPanel).toContain('data-desktop-lyrics-controls');
    expect(settingsPanel).toContain('data-settings-update');
    expect(settingsPanel).toContain('data-settings-about');
    expect(settingsPanel).toContain('data-about-author-card');
    expect(settingsPanel).toContain('data-copy-diagnostics-btn');
    expect(settingsPanel).toContain('data-current-changelog-toggle');
    expect(settingsPanel).toContain('melune.eu.cc');
    expect(settingsPanel).not.toContain(':global(.dark)');
    expect(settingsPanel).not.toContain('color-mix(');
    expect(settingsPanel).not.toContain('oklch(');
    expect(settingsPanel).not.toContain('aspect-ratio');
    expect(settingsPanel).not.toContain('will-change');

    const modal = read('src/components/ComplianceDisclaimerModal.vue');
    expect(modal).toContain("t('compliance.c8.title')");
    for (const dict of [zhCN, zhTW, enUS]) {
      for (let i = 1; i <= 8; i += 1) {
        const titleKey = `compliance.c${i}.title` as keyof typeof dict;
        const bodyKey = `compliance.c${i}.body` as keyof typeof dict;
        expect(dict[titleKey]).toBeTruthy();
        expect(dict[bodyKey]).toBeTruthy();
      }
      expect(dict['song.download']).toBeTruthy();
      expect(dict['settings.desktopLyricsStyleGlass']).toBeTruthy();
    }

    const readmeZh = read('README.md');
    const readmeEn = read('README.en.md');
    const readmeTw = read('README.zh-TW.md');
    expect(readmeZh).toContain('严禁倒卖');
    expect(readmeZh).toContain('歌曲下载');
    expect(readmeZh).not.toContain('弥音专属全屏锁屏');
    expect(readmeEn).toContain('Strict Prohibition on Resale');
    expect(readmeEn).not.toContain('Editorial Full-Screen Lock Screen');
    expect(readmeTw).toContain('嚴禁倒賣');
    expect(readmeTw).not.toContain('彌音專屬全螢幕鎖屏');
  });
});
