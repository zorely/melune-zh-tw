import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { parse, compileScript, compileTemplate } from 'vue/compiler-sfc';
import type { CloudSongItem, PlaylistSummary, Song } from '@/types/music';
import { kugouApi } from '@/services/kugou/kugouEngine';
import { FALLBACK_APP_VERSION } from '@/services/update/updateService';
import { loadFullPlaylistWithSnapshot, type PlaylistLoadUpdate } from '@/services/playback/fullTrackLoader';
import { useProgressiveRenderLimit } from '@/composables/useProgressiveRenderLimit';

const ROOT = path.resolve(__dirname, '..');
const readApp = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

function makeSongs(count: number, startIdx = 1): Song[] {
  return Array.from({ length: count }, (_, i) => {
    const n = startIdx + i;
    return {
      id: `song-${n}`,
      hash: `hash-${n}`,
      fileId: n,
      addedAt: 1_700_000_000 + n,
      title: `Track ${n}`,
      artist: `Artist ${n}`,
      album: `Album ${n}`,
      duration: 210,
      coverUrl: '',
    };
  });
}

function makePlaylist(overrides: Partial<PlaylistSummary> = {}): PlaylistSummary {
  return {
    id: 'pl-1',
    listId: 'list-1',
    globalCollectionId: 'gcid-1',
    name: '我喜欢',
    coverUrl: '',
    trackCount: 1491,
    totalVer: 42,
    isFavorite: true,
    isOwner: true,
    ...overrides,
  };
}

describe('v2.8.3-beta.7 — Car & TV Full Playlist / Cloud / Chart Loading & Progressive Slicing', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('1. hydrates 0ms from SQLite snapshot and skips network when totalVer and count match', async () => {
    const cached = makeSongs(1491);
    const updates: PlaylistLoadUpdate[] = [];
    const fetchAllTracks = vi.fn();

    const res = await loadFullPlaylistWithSnapshot(makePlaylist(), {
      onUpdate: (u) => updates.push(u),
      deps: {
        readSortPref: vi.fn().mockResolvedValue('newest'),
        readSnapshot: vi.fn().mockResolvedValue({
          key: 'gcid-1',
          songs: cached,
          totalCount: 1491,
          totalVer: 42,
          updatedAt: Date.now(),
        }),
        shouldSync: vi.fn().mockReturnValue(false),
        writeSnapshot: vi.fn(),
        recordCovers: vi.fn(),
        fetchAllTracks,
      },
    });

    expect(fetchAllTracks).not.toHaveBeenCalled();
    expect(res.fromCache).toBe(true);
    expect(res.songs).toHaveLength(1491);
    expect(res.songs[0].fileId).toBe(1491);
    expect(res.songs[1490].fileId).toBe(1);
    expect(updates).toHaveLength(1);
    expect(updates[0]).toMatchObject({ syncing: false, fromCache: true, done: true, total: 1491 });
  });

  it('2. streams all pages progressively when no local snapshot exists and writes back shared snapshot', async () => {
    const page1 = makeSongs(200, 1);
    const page2 = makeSongs(200, 201);
    const page3 = makeSongs(120, 401);
    const all520 = [...page1, ...page2, ...page3];
    const updates: PlaylistLoadUpdate[] = [];
    const writeSnapshot = vi.fn().mockResolvedValue(undefined);
    const recordCovers = vi.fn();
    const onFavoritesSynced = vi.fn();

    const res = await loadFullPlaylistWithSnapshot(
      makePlaylist({ trackCount: 520, isFavorite: true }),
      {
        onUpdate: (u) => updates.push(u),
        onFavoritesSynced,
        deps: {
          readSortPref: vi.fn().mockResolvedValue('newest'),
          readSnapshot: vi.fn().mockResolvedValue(null),
          shouldSync: vi.fn().mockReturnValue(true),
          writeSnapshot,
          recordCovers,
          fetchAllTracks: vi.fn().mockImplementation(async (opts) => {
            expect(opts.listId).toBe('list-1');
            expect(opts.globalCollectionId).toBe('gcid-1');
            expect(opts.maxPages).toBe(40);
            opts.onProgress?.([...page1], 520, false);
            opts.onProgress?.([...page1, ...page2], 520, false);
            opts.onProgress?.([...all520], 520, true);
            return { songs: all520, total: 520 };
          }),
        },
      },
    );

    expect(res.fromCache).toBe(false);
    expect(res.songs).toHaveLength(520);
    expect(res.total).toBe(520);
    expect(updates.map((u) => u.loadedCount)).toEqual([200, 400, 520, 520]);
    expect(updates[0].syncing).toBe(true);
    expect(updates[updates.length - 1].syncing).toBe(false);
    expect(updates[updates.length - 1].done).toBe(true);
    expect(writeSnapshot).toHaveBeenCalledTimes(1);
    expect(recordCovers).toHaveBeenCalled();
    expect(onFavoritesSynced).toHaveBeenCalledWith('list-1', all520, 'gcid-1');
  });

  it('3. preserves cached snapshot without shrinking list while syncing stale playlist, then swaps atomically', async () => {
    const cached1488 = makeSongs(1488, 1);
    const fresh1491 = makeSongs(1491, 1);
    const updates: PlaylistLoadUpdate[] = [];

    await loadFullPlaylistWithSnapshot(makePlaylist({ trackCount: 1491, totalVer: 43 }), {
      onUpdate: (u) => updates.push(u),
      deps: {
        readSortPref: vi.fn().mockResolvedValue('newest'),
        readSnapshot: vi.fn().mockResolvedValue({
          key: 'gcid-1',
          songs: cached1488,
          totalCount: 1488,
          totalVer: 42,
          updatedAt: Date.now() - 60_000,
        }),
        shouldSync: vi.fn().mockReturnValue(true),
        writeSnapshot: vi.fn().mockResolvedValue(undefined),
        recordCovers: vi.fn(),
        fetchAllTracks: vi.fn().mockImplementation(async (opts) => {
          opts.onProgress?.(fresh1491.slice(0, 200), 1491, false);
          opts.onProgress?.(fresh1491, 1491, true);
          return { songs: fresh1491, total: 1491 };
        }),
      },
    });

    expect(updates[0].songs).toHaveLength(1488);
    expect(updates[0].syncing).toBe(true);
    expect(updates[1].songs).toHaveLength(1488);
    expect(updates[1].loadedCount).toBe(200);
    expect(updates[updates.length - 1].songs).toHaveLength(1491);
    expect(updates[updates.length - 1].syncing).toBe(false);
  });

  it('4. honors abort signal when user switches playlists rapidly mid-sync', async () => {
    const sig = { aborted: false };
    const updates: PlaylistLoadUpdate[] = [];
    const writeSnapshot = vi.fn();

    await loadFullPlaylistWithSnapshot(makePlaylist({ trackCount: 1000 }), {
      signal: sig,
      onUpdate: (u) => updates.push(u),
      deps: {
        readSortPref: vi.fn().mockResolvedValue('default'),
        readSnapshot: vi.fn().mockResolvedValue(null),
        shouldSync: vi.fn().mockReturnValue(true),
        writeSnapshot,
        recordCovers: vi.fn(),
        fetchAllTracks: vi.fn().mockImplementation(async (opts) => {
          opts.onProgress?.(makeSongs(200, 1), 1000, false);
          sig.aborted = true;
          opts.onProgress?.(makeSongs(400, 1), 1000, false);
          return { songs: makeSongs(400, 1), total: 1000 };
        }),
      },
    });

    expect(updates).toHaveLength(1);
    expect(updates[0].loadedCount).toBe(200);
    expect(writeSnapshot).not.toHaveBeenCalled();
  });

  it('5. useProgressiveRenderLimit expands seamlessly on scroll, D-pad lookahead focus, and manual expand', () => {
    let total = 1491;
    const ctrl = useProgressiveRenderLimit(() => total, {
      initial: 120,
      batchSize: 120,
      lookahead: 24,
      thresholdPx: 380,
    });

    expect(ctrl.visibleCount.value).toBe(120);
    expect(ctrl.hasMore.value).toBe(true);
    expect(ctrl.remainingCount.value).toBe(1371);

    expect(ctrl.ensureIndexVisible(50)).toBe(false);
    expect(ctrl.visibleCount.value).toBe(120);

    expect(ctrl.ensureIndexVisible(100)).toBe(true);
    expect(ctrl.visibleCount.value).toBe(240);

    const mockEvent = {
      target: { scrollHeight: 5000, scrollTop: 4200, clientHeight: 500 },
    } as unknown as Event;
    expect(ctrl.handleScroll(mockEvent)).toBe(true);
    expect(ctrl.visibleCount.value).toBe(360);

    expect(ctrl.expandMore()).toBe(true);
    expect(ctrl.visibleCount.value).toBe(480);

    ctrl.reset();
    expect(ctrl.visibleCount.value).toBe(120);

    total = 200;
    expect(ctrl.expandMore()).toBe(true);
    expect(ctrl.visibleCount.value).toBe(200);
    expect(ctrl.hasMore.value).toBe(false);
    expect(ctrl.expandMore()).toBe(false);
  });

  it('6. kugouApi.fetchAllCloudSongs & fetchTopRankSongs paginate completely with deduplication', async () => {
    const makeCloud = (n: number): CloudSongItem => ({
      id: `c-${n}`,
      hash: `chash-${n}`,
      kvId: `kv-${n}`,
      title: `Cloud ${n}`,
      artist: 'Me',
      album: 'Cloud',
      duration: 180,
      coverUrl: '',
      isCloudTrack: true,
    });
    const cloudSpy = vi
      .spyOn(kugouApi, 'getCloudSongs')
      .mockResolvedValueOnce({
        songs: Array.from({ length: 100 }, (_, i) => makeCloud(i + 1)),
        total: 235,
        hasMore: true,
        listVer: 9,
      })
      .mockResolvedValueOnce({
        songs: Array.from({ length: 100 }, (_, i) => makeCloud(i + 101)),
        total: 235,
        hasMore: true,
        listVer: 9,
      })
      .mockResolvedValueOnce({
        songs: Array.from({ length: 35 }, (_, i) => makeCloud(i + 201)),
        total: 235,
        hasMore: false,
        listVer: 9,
      });

    const cloudProgress: number[] = [];
    const cloudRes = await kugouApi.fetchAllCloudSongs({
      pageSize: 100,
      onProgress(batch) {
        cloudProgress.push(batch.length);
      },
    });
    expect(cloudSpy).toHaveBeenCalledTimes(3);
    expect(cloudRes.songs).toHaveLength(235);
    expect(cloudProgress).toEqual([100, 200, 235]);

    const rankSpy = vi
      .spyOn(kugouApi, 'getRankSongs')
      .mockResolvedValueOnce({ songs: makeSongs(40, 1), total: 100 })
      .mockResolvedValueOnce({ songs: makeSongs(40, 41), total: 100 })
      .mockResolvedValueOnce({ songs: makeSongs(20, 81), total: 100 });

    const rankRes = await kugouApi.fetchTopRankSongs(8888, { targetCount: 100 });
    expect(rankSpy).toHaveBeenCalledTimes(3);
    expect(rankRes.songs).toHaveLength(100);
    expect(rankRes.songs[99].hash).toBe('hash-100');
  });

  it('7. CarShell & TvShell remove single-page playlist caps, compile cleanly with safe CSS, and align v2.8.3-beta.7 metadata', () => {
    const carSrc = readApp('src/car/CarShell.vue');
    const tvSrc = readApp('src/tv/TvShell.vue');
    expect(carSrc).not.toContain('getPlaylistTracks(');
    expect(tvSrc).not.toContain('getPlaylistTracks(');
    expect(carSrc).toContain('loadFullPlaylistWithSnapshot');
    expect(tvSrc).toContain('loadFullPlaylistWithSnapshot');
    expect(carSrc).toContain('fetchAllCloudSongs');
    expect(tvSrc).toContain('fetchAllCloudSongs');
    expect(carSrc).toContain('fetchTopRankSongs');
    expect(tvSrc).toContain('fetchTopRankSongs');
    expect(carSrc).toContain('useProgressiveRenderLimit');
    expect(tvSrc).toContain('useProgressiveRenderLimit');

    for (const rel of ['src/car/CarShell.vue', 'src/tv/TvShell.vue']) {
      const code = readApp(rel);
      const { descriptor, errors } = parse(code, { filename: rel });
      expect(errors).toHaveLength(0);
      const script = compileScript(descriptor, { id: rel });
      if (descriptor.template) {
        const tmpl = compileTemplate({
          source: descriptor.template.content,
          filename: rel,
          id: rel,
          compilerOptions: { bindingMetadata: script.bindings },
        });
        expect(tmpl.errors).toHaveLength(0);
      }
    }

    for (const cssRel of ['src/car/car-cockpit.css', 'src/tv/tv-stage.css']) {
      const css = readApp(cssRel);
      expect(css).not.toMatch(/\boklch\(|\boklab\(|\bcolor-mix\(|:where\(|@layer\b/);
    }

    const pkg = JSON.parse(readApp('package.json'));
    const tauri = JSON.parse(readApp('src-tauri/tauri.conf.json'));
    const gradle = readApp('android/app/build.gradle');
    const cargo = readApp('src-tauri/Cargo.toml');
    const changelog = readApp('CHANGELOG.md');
    expect(pkg.version).toBe('2.8.3');
    expect(tauri.version).toBe('2.8.3');
    expect(FALLBACK_APP_VERSION).toBe('2.8.3');
    expect(gradle).toContain('versionCode 84');
    expect(gradle).toContain('versionName "2.8.3-miyin.2.2.1"');
    expect(cargo).toContain('version = "2.8.3"');
    expect(changelog).toContain('## v2.8.3-beta.7');
  });
});
