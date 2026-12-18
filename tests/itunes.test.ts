import { describe, expect, it } from 'vitest';
import {
  __itunesCacheForTest,
  buildItunesLookupUrl,
  buildItunesSearchUrl,
  clearItunesCache,
  deriveArtistEnglishName,
  formatArtistDisplayName,
  ItunesRateLimiter,
  itunesLookupCacheKey,
  itunesSearchCacheKey,
  lookupItunesAlbumTracks,
  parseItunesReleaseDate,
  parseItunesResponse,
  scoreItunesCandidate,
  searchItunes,
  upgradeArtworkUrl,
  type ItunesTrack,
} from '@/services/itunes/itunesClient';
import {
  applyItunesMetaToSong,
  buildItunesMetaPatch,
} from '@/services/itunes/itunesMeta';
import type { Song } from '@/types/music';

// fixture：仿 iTunes Search API 回應（不打真 API）
const SEARCH_FIXTURE = {
  resultCount: 3,
  results: [
    {
      wrapperType: 'track',
      kind: 'song',
      trackId: 1234567890,
      trackName: '某種老朋友',
      artistId: 987654321,
      artistName: '林家謙',
      collectionId: 111222333,
      collectionName: 'MEMENTO',
      artworkUrl100:
        'https://is1-ssl.mzstatic.com/image/thumb/Music126/v4/ab/cd/ef/abcdef/cover.jpg/100x100bb.jpg',
      releaseDate: '2022-12-29T08:00:00Z',
      primaryGenreName: 'Cantopop',
      trackTimeMillis: 274000,
      trackNumber: 3,
      trackCount: 12,
      discNumber: 1,
      discCount: 1,
    },
    {
      wrapperType: 'collection',
      collectionType: 'Album',
      collectionId: 111222333,
      collectionName: 'MEMENTO',
      artistId: 987654321,
      artistName: '林家謙',
      artworkUrl100:
        'https://is1-ssl.mzstatic.com/image/thumb/Music126/v4/ab/cd/ef/abcdef/cover.jpg/100x100bb.jpg',
      releaseDate: '2022-12-29T08:00:00Z',
      primaryGenreName: 'Cantopop',
      trackCount: 12,
    },
    {
      wrapperType: 'artist',
      artistType: 'Artist',
      artistId: 987654321,
      artistName: '林家謙',
      primaryGenreName: 'Cantopop',
    },
  ],
};

describe('iTunes API 回應解析', () => {
  it('分歌曲 / 專輯 / 歌手三區並解析欄位', () => {
    const res = parseItunesResponse(SEARCH_FIXTURE, 'TW');
    expect(res.songs).toHaveLength(1);
    expect(res.albums).toHaveLength(1);
    expect(res.artists).toHaveLength(1);
    const song = res.songs[0];
    expect(song.trackName).toBe('某種老朋友');
    expect(song.artistName).toBe('林家謙');
    expect(song.collectionName).toBe('MEMENTO');
    expect(song.durationSec).toBe(274);
    expect(song.trackNumber).toBe(3);
    expect(song.genre).toBe('Cantopop');
    expect(song.releaseDate).toBe('2022-12-29');
    expect(res.albums[0].trackCount).toBe(12);
    expect(res.artists[0].genre).toBe('Cantopop');
  });

  it('壞資料與重複 id 會被濾掉', () => {
    const res = parseItunesResponse(
      {
        results: [
          null,
          { wrapperType: 'track', kind: 'song' },
          SEARCH_FIXTURE.results[0],
          SEARCH_FIXTURE.results[0],
          { wrapperType: 'audiobook', trackId: 1, trackName: 'x' },
        ],
      },
      'TW',
    );
    expect(res.songs).toHaveLength(1);
    expect(parseItunesResponse(null, 'TW')).toEqual({ songs: [], albums: [], artists: [] });
  });

  it('搜尋 / lookup 網址含 country 與 entity', () => {
    const search = buildItunesSearchUrl('林家謙', 'TW');
    expect(search).toContain('https://itunes.apple.com/search?');
    expect(search).toContain('media=music');
    expect(search).toContain('entity=song%2Calbum%2CmusicArtist');
    expect(search).toContain('country=TW');
    const lookup = buildItunesLookupUrl(111222333, 'song', 'HK');
    expect(lookup).toContain('id=111222333');
    expect(lookup).toContain('entity=song');
    expect(lookup).toContain('country=HK');
  });
});

describe('封面升解析', () => {
  it('100x100bb 升 1000x1000bb', () => {
    expect(
      upgradeArtworkUrl('https://is1-ssl.mzstatic.com/image/thumb/x/cover.jpg/100x100bb.jpg'),
    ).toBe('https://is1-ssl.mzstatic.com/image/thumb/x/cover.jpg/1000x1000bb.jpg');
    expect(upgradeArtworkUrl('https://example.com/a/60x60bb.png')).toBe(
      'https://example.com/a/1000x1000bb.png',
    );
  });

  it('非 Apple 圖床格式原樣回傳，空字串回空', () => {
    expect(upgradeArtworkUrl('https://example.com/cover.jpg')).toBe('https://example.com/cover.jpg');
    expect(upgradeArtworkUrl('')).toBe('');
  });
});

describe('發行日解析（到年月日、不差一天）', () => {
  it('取 ISO 日期部分，不受時區影響', () => {
    expect(parseItunesReleaseDate('2026-12-18T08:00:00Z')).toBe('2026-12-18');
    expect(parseItunesReleaseDate('2026-12-18T00:00:00Z')).toBe('2026-12-18');
    expect(parseItunesReleaseDate('2026-01-01')).toBe('2026-01-01');
  });

  it('無法解析回空字串', () => {
    expect(parseItunesReleaseDate('')).toBe('');
    expect(parseItunesReleaseDate('2026')).toBe('');
    expect(parseItunesReleaseDate('2026-13-40T08:00:00Z')).toBe('');
    expect(parseItunesReleaseDate(undefined)).toBe('');
  });
});

describe('歌手英文名格式', () => {
  it('本地中文名 + 英文名組合顯示', () => {
    expect(formatArtistDisplayName('林家謙', 'Terence Lam')).toBe('林家謙 (Terence Lam)');
  });

  it('避免重複：已含英文名、相同、本地本身英文時只顯示本地名', () => {
    expect(formatArtistDisplayName('林家謙 (Terence Lam)', 'Terence Lam')).toBe('林家謙 (Terence Lam)');
    expect(formatArtistDisplayName('Terence Lam', 'Terence Lam')).toBe('Terence Lam');
    expect(formatArtistDisplayName('林家謙', '林家謙')).toBe('林家謙');
    expect(formatArtistDisplayName('林家謙', '')).toBe('林家謙');
    expect(formatArtistDisplayName('林家謙', undefined)).toBe('林家謙');
    expect(formatArtistDisplayName('', 'Terence Lam')).toBe('Terence Lam');
  });

  it('由 iTunes artistName 推導英文名', () => {
    expect(deriveArtistEnglishName('林家謙', 'Terence Lam')).toBe('Terence Lam');
    expect(deriveArtistEnglishName('林家謙', '林家謙')).toBe('');
    expect(deriveArtistEnglishName('Terence Lam', 'Terence Lam')).toBe('');
  });
});

describe('快取鍵與快取', () => {
  it('鍵含 country / term / id，term 正規化', () => {
    expect(itunesSearchCacheKey('TW', '  林家謙  MEMENTO ')).toBe('search:TW:林家謙 memento');
    expect(itunesSearchCacheKey('US', 'Terence Lam')).toBe('search:US:terence lam');
    expect(itunesLookupCacheKey('JP', 123, 'song')).toBe('lookup:JP:123:song');
    expect(itunesSearchCacheKey('TW', 'a')).not.toBe(itunesSearchCacheKey('HK', 'a'));
  });

  it('記憶體快取命中與過期', () => {
    clearItunesCache();
    const key = itunesSearchCacheKey('TW', '測試');
    __itunesCacheForTest.cacheSet(key, { songs: [] }, 1_000);
    expect(__itunesCacheForTest.cacheGet(key, 2_000)).toEqual({ songs: [] });
    const afterTtl = 1_000 + 8 * 24 * 60 * 60 * 1000;
    expect(__itunesCacheForTest.cacheGet(key, afterTtl)).toBeNull();
    clearItunesCache();
  });

  it('搜尋命中快取時不打 API', async () => {
    clearItunesCache();
    let calls = 0;
    const fetchImpl = async () => {
      calls += 1;
      return { ok: true, status: 200, json: async () => SEARCH_FIXTURE } as Response;
    };
    const first = await searchItunes('林家謙', { country: 'TW', fetchImpl });
    const second = await searchItunes('林家謙', { country: 'TW', fetchImpl });
    expect(calls).toBe(1);
    expect(second.songs[0].trackName).toBe(first.songs[0].trackName);
    // 不同 country 不共用快取
    await searchItunes('林家謙', { country: 'HK', fetchImpl });
    expect(calls).toBe(2);
    clearItunesCache();
  });

  it('lookup 專輯曲目依碟號 / 曲號排序', async () => {
    clearItunesCache();
    const payload = {
      results: [
        SEARCH_FIXTURE.results[1],
        { ...SEARCH_FIXTURE.results[0], trackId: 2, trackNumber: 2, discNumber: 1 },
        { ...SEARCH_FIXTURE.results[0], trackId: 1, trackNumber: 1, discNumber: 1 },
        { ...SEARCH_FIXTURE.results[0], trackId: 3, trackNumber: 1, discNumber: 2 },
      ],
    };
    const fetchImpl = async () =>
      ({ ok: true, status: 200, json: async () => payload }) as Response;
    const { album, tracks } = await lookupItunesAlbumTracks(111222333, {
      country: 'TW',
      fetchImpl,
    });
    expect(album?.collectionName).toBe('MEMENTO');
    expect(tracks.map((t) => t.trackId)).toEqual([1, 2, 3]);
    clearItunesCache();
  });
});

describe('節流', () => {
  it('超過上限時排隊等待視窗滑出', async () => {
    let now = 0;
    const sleeps: number[] = [];
    const limiter = new ItunesRateLimiter(
      2,
      60_000,
      () => now,
      async (ms) => {
        sleeps.push(ms);
        now += ms;
      },
    );
    await limiter.acquire();
    await limiter.acquire();
    await limiter.acquire();
    expect(sleeps.length).toBeGreaterThan(0);
    expect(now).toBeGreaterThanOrEqual(60_000);
  });
});

describe('候選匹配評分', () => {
  const cand: ItunesTrack = parseItunesResponse(SEARCH_FIXTURE, 'TW').songs[0];

  it('歌名 / 歌手 / 專輯 / 時長全對得高分', () => {
    const score = scoreItunesCandidate(
      { title: '某種老朋友', artist: '林家謙', album: 'MEMENTO', durationSec: 275 },
      cand,
    );
    expect(score).toBe(100);
  });

  it('不相關候選低分，包含關係給部分分', () => {
    expect(
      scoreItunesCandidate({ title: '晴天', artist: '周杰倫', durationSec: 200 }, cand),
    ).toBe(0);
    const partial = scoreItunesCandidate(
      { title: '某種老朋友 (Live)', artist: '林家謙 feat. 某人' },
      cand,
    );
    expect(partial).toBeGreaterThan(40);
  });
});

describe('補齊 patch（只補空缺 / 覆蓋需勾選）', () => {
  const cand: ItunesTrack = parseItunesResponse(SEARCH_FIXTURE, 'TW').songs[0];
  const local: Partial<Song> = {
    title: '某種老朋友（我改的）',
    artist: '林家謙',
    album: '我的專輯名',
  };

  it('預設不覆蓋使用者已改欄位，只補新增欄位', () => {
    const patch = buildItunesMetaPatch(local, cand, { artistEnglishName: 'Terence Lam' });
    expect(patch.title).toBeUndefined();
    expect(patch.artist).toBeUndefined();
    expect(patch.album).toBeUndefined();
    expect(patch.artistEnglishName).toBe('Terence Lam');
    expect(patch.releaseDate).toBe('2022-12-29');
    expect(patch.genre).toBe('Cantopop');
    expect(patch.trackNumber).toBe(3);
    expect(patch.itunesTrackId).toBe(1234567890);
  });

  it('勾選覆蓋後才取代歌名 / 歌手 / 專輯', () => {
    const patch = buildItunesMetaPatch(local, cand, { overwrite: true });
    expect(patch.title).toBe('某種老朋友');
    expect(patch.album).toBe('MEMENTO');
  });

  it('佔位值（本地藝術家等）視為空缺可補', () => {
    const patch = buildItunesMetaPatch(
      { title: 'track01', artist: '本地藝術家', album: '本地音樂' },
      cand,
    );
    expect(patch.artist).toBe('林家謙');
    expect(patch.album).toBe('MEMENTO');
  });

  it('套用到 Song 物件', () => {
    const song: Song = {
      id: 'local_1',
      hash: '',
      title: '某種老朋友',
      artist: '林家謙',
      album: 'MEMENTO',
      duration: 274,
      coverUrl: '',
    };
    const patch = buildItunesMetaPatch(song, cand, { artistEnglishName: 'Terence Lam' });
    applyItunesMetaToSong(song, patch);
    expect(song.artistEnglishName).toBe('Terence Lam');
    expect(song.releaseDate).toBe('2022-12-29');
    expect(song.genre).toBe('Cantopop');
    expect(song.trackNumber).toBe(3);
    expect(formatArtistDisplayName(song.artist, song.artistEnglishName)).toBe(
      '林家謙 (Terence Lam)',
    );
  });
});
