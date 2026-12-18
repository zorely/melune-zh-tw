import fs from 'node:fs';
import path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import {
  normalizePlaylistSortMode,
  resolveFavoriteQuickPlaySongs,
  sortPlaylistSongs,
} from '@/services/playback/playlistSnapshotCache';
import {
  clampFoliaZoom,
  computeCenteredHeroCamera,
  computeFolia2DLayout,
  computeVisibleFoliaCells,
  computeZoomedFoliaCamera,
  hitTestFoliaCanvasPoint,
} from '@/utils/foliaMosaic';
import { buildPaletteFromSamples, DEFAULT_APPLE_PALETTE } from '@/services/playback/coverPalette';
import { useDesktopStore } from '@/desktop/desktopState';
import { useSettingsStore } from '@/stores/settings';
import { echoSystem } from '@/native/echoSystem';
import type { Song } from '@/types/music';

const ROOT = path.resolve(__dirname, '..');
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf-8');

function makeSong(index: number, overrides: Partial<Song> = {}): Song {
  return {
    id: `song-${index}`,
    title: `Track ${index}`,
    artist: `Artist ${index}`,
    album: `Album ${index}`,
    coverUrl: `https://example.com/${index}.jpg`,
    duration: 210,
    hash: `HASH_${String(index).padStart(4, '0')}`,
    addedAt: 1700000000 + index * 100,
    fileId: 1000 + index,
    ...overrides,
  };
}

describe('MELUNE Round 5 Enhancements & Fixes', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
  });

  it('orders favorite songs newest-first & preserves per-playlist sort preferences', () => {
    const oldest = makeSong(1, { addedAt: 1700000100, fileId: 101 });
    const mid = makeSong(2, { addedAt: 1700000200, fileId: 102 });
    const newest = makeSong(3, { addedAt: 1700000300, fileId: 103 });

    const quick = resolveFavoriteQuickPlaySongs([oldest, mid, newest]);
    expect(quick.map((s) => s.id)).toEqual(['song-3', 'song-2', 'song-1']);

    const byOldest = sortPlaylistSongs([oldest, mid, newest], 'oldest');
    expect(byOldest.map((s) => s.id)).toEqual(['song-1', 'song-2', 'song-3']);

    expect(normalizePlaylistSortMode(null, true)).toBe('newest');
    expect(normalizePlaylistSortMode(null, false)).toBe('default');
    expect(normalizePlaylistSortMode('title', true)).toBe('title');

    const playlistViewSrc = read('src/desktop/views/DesktopPlaylistView.vue');
    expect(playlistViewSrc).toContain('sortPlaylistSongs(songs.value, sortMode.value)');
    expect(playlistViewSrc).toContain('readPlaylistSortPref');
    expect(playlistViewSrc).toContain('writePlaylistSortPref');
  });

  it('resets persisted accompaniment songEffectId to original mix on cold startup', async () => {
    const spy = vi.spyOn(echoSystem, 'kvGetJson').mockResolvedValueOnce({
      songEffectId: 'accompany',
      appearance: 'dark',
    } as any);

    const settings = useSettingsStore();
    await settings.hydrate();

    expect(settings.songEffectId).toBe('off');
    expect(settings.appearance).toBe('dark');
    spy.mockRestore();

    const dockSrc = read('src/desktop/DesktopPlayerDock.vue');
    expect(dockSrc).toContain('data-desktop-restore-original-pill');
    expect(dockSrc).toContain("player.applySongEffect('off')");
  });

  it('fixes fullscreen cover color sampling & native CORS fallback + FluidCoverBackground wiring', () => {
    const stageSrc = read('src/desktop/DesktopImmersiveStage.vue');
    expect(stageSrc).toContain(':colors="player.palette.fluidColors"');
    expect(stageSrc).toContain('--stage-accent');

    const coverPaletteSrc = read('src/services/playback/coverPalette.ts');
    expect(coverPaletteSrc).toContain('fetchCoverViaNativeHttp');
    expect(coverPaletteSrc).toContain('nativeHttpRequest');

    const chrom = buildPaletteFromSamples([
      { r: 225, g: 52, b: 84 },
      { r: 196, g: 48, b: 140 },
    ]);
    expect(chrom.accentLight).not.toBe(DEFAULT_APPLE_PALETTE.accentLight);
    expect(chrom.fluidColors).toHaveLength(4);
  });

  it('implements silky full-screen slide-up/slide-down expand/collapse animation & stage state', () => {
    const desktop = useDesktopStore();
    expect(desktop.expandOrigin).toBeNull();
    desktop.openImmersive('studio');
    expect(desktop.immersiveOpen).toBe(true);
    expect(desktop.immersiveMode).toBe('studio');

    const stageSrc = read('src/desktop/DesktopImmersiveStage.vue');
    expect(stageSrc).toContain('STAGE_ENTER_EASING');
    expect(stageSrc).toContain('STAGE_LEAVE_EASING');
    expect(stageSrc).toContain('translate3d(0, 100%, 0)');

    const dockSrc = read('src/desktop/DesktopPlayerDock.vue');
    expect(dockSrc).toContain('dockArtRef');
    expect(dockSrc).toContain('dockMetaRef');
  });

  it('supports Folia zoom math, cursor-anchored zoom & hit testing across zoom scales', () => {
    expect(clampFoliaZoom(0.2)).toBe(0.65);
    expect(clampFoliaZoom(4.0)).toBe(1.85);
    expect(clampFoliaZoom(1.25)).toBe(1.25);

    const queue = Array.from({ length: 120 }, (_, i) => makeSong(i));
    const layout = computeFolia2DLayout(queue, 45, 112, 4)!;
    expect(layout).toBeTruthy();

    const centered = computeCenteredHeroCamera(layout, 1280, 720, 1);
    const heroAnchorX = centered.camX + layout.hero.x + layout.hero.width / 2;
    const heroAnchorY = centered.camY + layout.hero.y + layout.hero.height / 2;
    const zoomed = computeZoomedFoliaCamera(
      layout,
      centered.camX,
      centered.camY,
      1,
      1.4,
      heroAnchorX,
      heroAnchorY,
      1280,
      720,
    );
    expect(zoomed.zoom).toBe(1.4);

    // Cursor-anchored point over hero remains under hero at zoomed transform
    const hit = hitTestFoliaCanvasPoint(layout, zoomed.camX, zoomed.camY, heroAnchorX, heroAnchorY, zoomed.zoom);
    expect(hit?.kind).toBe('hero');

    const visible = computeVisibleFoliaCells(layout, zoomed.camX, zoomed.camY, 1280, 720, 1, zoomed.zoom);
    expect(visible.length).toBeGreaterThan(0);

    const foliaSrc = read('src/components/FoliaCanvasMosaicStage.vue');
    expect(foliaSrc).toContain('cleanHeroMode');
    expect(foliaSrc).toContain('wallCacheCanvas');
    expect(foliaSrc).toContain('computeMosaicSpriteCapacity');
    expect(foliaSrc).not.toContain('shadowBlur');
  });

  it('includes Brand Philosophy, Author Card (@xhd2005), 12-category Tahoe Settings, and 3 Live Previews', () => {
    const aboutSrc = read('src/desktop/components/DesktopAboutBrandCard.vue');
    expect(aboutSrc).toContain('about.miChar');
    expect(aboutSrc).toContain('about.yinChar');
    expect(aboutSrc).toContain('https://github.com/zorely/melune-zh-tw');
    expect(aboutSrc).toContain('zorely/melune-zh-tw');
    expect(aboutSrc).toContain('APP_AUTHOR');
    expect(aboutSrc).toContain('ui.replaySplash()');

    const settingsSrc = read('src/desktop/views/DesktopSettingsView.vue');
    expect(settingsSrc).toContain('DesktopAboutBrandCard');
    expect(settingsSrc).toContain('DesktopSegmentedGlider');
    expect(settingsSrc).toContain('data-settings-appearance-preview');
    expect(settingsSrc).toContain('data-settings-eq-curve');
    expect(settingsSrc).toContain('data-settings-lyrics-preview');
    expect(settingsSrc).toContain("'about'");
  });

  it('uses CSS @container / fluid minmax responsiveness across Replay, FM, Table, and Hero views', () => {
    const glassCss = read('src/desktop/desktop-glass.css');
    expect(glassCss).toContain('container-type: inline-size');
    expect(glassCss).toContain('container-name: dtstage');

    expect(read('src/desktop/views/DesktopReplayView.vue')).toContain('minmax(168px');
    expect(read('src/desktop/views/DesktopReplayView.vue')).toContain('@container dtstage');
    expect(read('src/desktop/views/DesktopFmView.vue')).toContain('minmax(195px');
    expect(read('src/desktop/views/DesktopFmView.vue')).toContain('@container dtstage');
    expect(read('src/desktop/DesktopSongTable.vue')).toContain('@container dtstage');
    expect(read('src/desktop/DesktopPlaylistHero.vue')).toContain('@container dtstage');
  });

  it('registers all EchoMusic x KuGou ecosystem routes and /desktop/cloud route cleanly', () => {
    const engineSrc = read('src/services/kugou/kugouEngine.ts');
    for (const route of [
      '/user/cloud',
      '/user/cloud/url',
      '/user/cloud/del',
      '/playlist/import',
      '/audio/related',
      '/top/playlist',
      '/artist/follow/newsongs',
      '/audio/mv',
      '/video/url',
      '/album/dycover',
    ]) {
      expect(engineSrc).toContain(`'${route}'`);
    }

    const routerSrc = read('src/router/index.ts');
    expect(routerSrc).toContain("path: '/desktop/cloud'");
  });
});
