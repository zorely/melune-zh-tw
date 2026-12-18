import { describe, expect, it } from 'vitest';
import {
  AnimatedArtworkError,
  animatedArtworkCacheKey,
  animatedArtworkFileName,
  buildArtworkSearchUrl,
  fetchAndCacheAnimatedArtwork,
  parseArtworkSearchResponse,
  parseHlsMasterPlaylist,
  parseHlsSingleFile,
  pickHlsVariant,
  pickMotionCoverSrc,
  resolveMotionCoverPair,
  type ArtworkFetchImpl,
} from '@/services/animatedArtwork/animatedArtwork';

// fixture：仿第三方公開 API 實測回應格式（2026-12-18 探測），不打真 API
const FOUND_FIXTURE = {
  url: 'https://mvod.example.com/square/P1_default.m3u8',
  url_tall: 'https://mvod.example.com/tall/P2_default.m3u8',
  artist: 'Taylor Swift',
  album: 'Midnights',
  isCached: true,
};

const MASTER_FIXTURE = [
  '#EXTM3U',
  '#EXT-X-VERSION:7',
  '#EXT-X-I-FRAME-STREAM-INF:BANDWIDTH=556195,CODECS="avc1.64001f",RESOLUTION=486x486,URI="https://mvod.example.com/sq/trick.iframe.m3u8"',
  '#EXT-X-STREAM-INF:BANDWIDTH=2251189,CODECS="avc1.64001f",RESOLUTION=768x768',
  'https://mvod.example.com/sq/video_768.m3u8',
  '#EXT-X-STREAM-INF:BANDWIDTH=1936668,CODECS="hvc1.2.20000000.L123.B0",RESOLUTION=1080x1080',
  'https://mvod.example.com/sq/video_hevc_1080.m3u8',
  '#EXT-X-STREAM-INF:BANDWIDTH=289412,CODECS="avc1.64001f",RESOLUTION=360x360',
  'video_360.m3u8',
  '#EXT-X-STREAM-INF:BANDWIDTH=5429622,CODECS="avc1.640020",RESOLUTION=1080x1080',
  'https://mvod.example.com/sq/video_1080.m3u8',
  '#EXT-X-STREAM-INF:BANDWIDTH=9000000,CODECS="avc1.640032",RESOLUTION=1440x1440',
  'https://mvod.example.com/sq/video_1440.m3u8',
].join('\n');

const MEDIA_FIXTURE = [
  '#EXTM3U',
  '#EXT-X-TARGETDURATION:3',
  '#EXT-X-VERSION:7',
  '#EXT-X-PLAYLIST-TYPE:VOD',
  '#EXT-X-MAP:URI="P1_video_1080.mp4",BYTERANGE="897@0"',
  '#EXTINF:2.83333,',
  '#EXT-X-BYTERANGE:1121965@897',
  'P1_video_1080.mp4',
  '#EXTINF:2.83333,',
  '#EXT-X-BYTERANGE:1314404@1122862',
  'P1_video_1080.mp4',
  '#EXT-X-ENDLIST',
].join('\n');

describe('parseArtworkSearchResponse', () => {
  it('解析實測格式 url / url_tall', () => {
    expect(parseArtworkSearchResponse(FOUND_FIXTURE)).toEqual({
      squareUrl: 'https://mvod.example.com/square/P1_default.m3u8',
      tallUrl: 'https://mvod.example.com/tall/P2_default.m3u8',
      artist: 'Taylor Swift',
      album: 'Midnights',
    });
  });

  it('找不到（只有 message）回 null', () => {
    expect(parseArtworkSearchResponse({ message: 'No animated artwork found.' })).toBeNull();
    expect(parseArtworkSearchResponse(null)).toBeNull();
    expect(parseArtworkSearchResponse('nope')).toBeNull();
    expect(parseArtworkSearchResponse({})).toBeNull();
  });

  it('容錯欄位名與外層包裝', () => {
    const parsed = parseArtworkSearchResponse({
      data: {
        square_url: 'https://mvod.example.com/a.m3u8',
        tallUrl: 'https://mvod.example.com/b.m3u8',
      },
    });
    expect(parsed?.squareUrl).toBe('https://mvod.example.com/a.m3u8');
    expect(parsed?.tallUrl).toBe('https://mvod.example.com/b.m3u8');
  });

  it('只有直式版也成立；非 https 網址丟棄', () => {
    const parsed = parseArtworkSearchResponse({
      url: 'http://insecure.example.com/a.m3u8',
      url_tall: 'https://mvod.example.com/b.m3u8',
    });
    expect(parsed?.squareUrl).toBe('');
    expect(parsed?.tallUrl).toBe('https://mvod.example.com/b.m3u8');
  });
});

describe('animatedArtworkCacheKey / fileName', () => {
  it('正規化大小寫、空白與全形', () => {
    expect(animatedArtworkCacheKey('  Taylor   Swift ', 'Midnights')).toBe(
      'taylor swift|midnights',
    );
    expect(animatedArtworkCacheKey('Ｔａｙｌｏｒ　Ｓｗｉｆｔ', 'Ｍｉｄｎｉｇｈｔｓ')).toBe(
      'taylor swift|midnights',
    );
    expect(animatedArtworkCacheKey('周杰倫', '范特西')).toBe('周杰倫|范特西');
  });

  it('檔名穩定、方形直式不同、只含安全字元', () => {
    const key = animatedArtworkCacheKey('周杰倫', '范特西');
    const square = animatedArtworkFileName(key, 'square');
    expect(square).toBe(animatedArtworkFileName(key, 'square'));
    expect(square).not.toBe(animatedArtworkFileName(key, 'tall'));
    expect(square).toMatch(/^aa-[0-9a-f]{16}-square\.mp4$/);
  });

  it('查詢網址正確編碼', () => {
    const url = buildArtworkSearchUrl('周杰倫', '范特西');
    expect(url.startsWith('https://artwork.m8tec.top/api/v1/artwork/search?')).toBe(true);
    const params = new URL(url).searchParams;
    expect(params.get('artist')).toBe('周杰倫');
    expect(params.get('album')).toBe('范特西');
  });
});

describe('HLS 變體選擇', () => {
  it('解析主清單並略過 I-frame，相對網址補全', () => {
    const variants = parseHlsMasterPlaylist(
      MASTER_FIXTURE,
      'https://mvod.example.com/sq/default.m3u8',
    );
    expect(variants).toHaveLength(5);
    expect(variants.find((v) => v.width === 360)?.uri).toBe(
      'https://mvod.example.com/sq/video_360.m3u8',
    );
  });

  it('優先 H.264 且長邊不超過 1080，取最大面積', () => {
    const variants = parseHlsMasterPlaylist(MASTER_FIXTURE, 'https://mvod.example.com/');
    const picked = pickHlsVariant(variants);
    expect(picked?.uri).toBe('https://mvod.example.com/sq/video_1080.m3u8');
    expect(picked?.codecs).toContain('avc1');
  });

  it('上限較低時選上限內最大者；全部超限選最小者', () => {
    const variants = parseHlsMasterPlaylist(MASTER_FIXTURE, 'https://mvod.example.com/');
    expect(pickHlsVariant(variants, 800)?.width).toBe(768);
    expect(pickHlsVariant(variants, 100)?.width).toBe(360);
  });

  it('沒有 H.264 時退回 HEVC；空清單回 null', () => {
    const hevcOnly = parseHlsMasterPlaylist(
      [
        '#EXTM3U',
        '#EXT-X-STREAM-INF:BANDWIDTH=100,CODECS="hvc1.2",RESOLUTION=720x720',
        'a.m3u8',
      ].join('\n'),
      'https://mvod.example.com/',
    );
    expect(pickHlsVariant(hevcOnly)?.uri).toBe('https://mvod.example.com/a.m3u8');
    expect(pickHlsVariant([])).toBeNull();
  });
});

describe('parseHlsSingleFile', () => {
  it('單檔 byte-range 平鋪判定成立並算總位元組', () => {
    const single = parseHlsSingleFile(
      MEDIA_FIXTURE,
      'https://mvod.example.com/sq/video_1080.m3u8',
    );
    expect(single?.fileUrl).toBe('https://mvod.example.com/sq/P1_video_1080.mp4');
    expect(single?.totalBytes).toBe(897 + 1121965 + 1314404);
  });

  it('範圍不連續回 null', () => {
    const broken = MEDIA_FIXTURE.replace('1314404@1122862', '1314404@9999999');
    expect(parseHlsSingleFile(broken, 'https://mvod.example.com/sq/v.m3u8')).toBeNull();
  });

  it('多檔分段回 null；單一分段無 byte-range 等同整檔', () => {
    const multi = [
      '#EXTM3U',
      '#EXTINF:3,',
      'seg1.ts',
      '#EXTINF:3,',
      'seg2.ts',
    ].join('\n');
    expect(parseHlsSingleFile(multi, 'https://mvod.example.com/v.m3u8')).toBeNull();
    const singleSeg = ['#EXTM3U', '#EXTINF:30,', 'whole.mp4'].join('\n');
    expect(parseHlsSingleFile(singleSeg, 'https://mvod.example.com/v.m3u8')?.fileUrl).toBe(
      'https://mvod.example.com/whole.mp4',
    );
  });
});

describe('方形／直式選擇與本地優先', () => {
  const record = {
    key: 'a|b',
    artist: 'A',
    album: 'B',
    squarePath: '/data/aa-square.mp4',
    tallPath: '/data/aa-tall.mp4',
    bytes: 10,
    updatedAt: 1,
  };

  it('專輯資料夾本地影片優先，雙版本都用它', () => {
    const pair = resolveMotionCoverPair({ localMotionCover: 'content://media/1' }, record);
    expect(pair).toEqual({
      square: 'content://media/1',
      tall: 'content://media/1',
      fromCache: false,
    });
  });

  it('無本地影片用抓取快取；直屏沉浸選 tall、方形框選 square', () => {
    const pair = resolveMotionCoverPair({}, record);
    expect(pair.fromCache).toBe(true);
    expect(pickMotionCoverSrc(pair, 'tall')).toBe('/data/aa-tall.mp4');
    expect(pickMotionCoverSrc(pair, 'square')).toBe('/data/aa-square.mp4');
  });

  it('缺一版退回另一版；全缺回空', () => {
    const squareOnly = resolveMotionCoverPair({}, { ...record, tallPath: undefined });
    expect(pickMotionCoverSrc(squareOnly, 'tall')).toBe('/data/aa-square.mp4');
    const none = resolveMotionCoverPair({}, null);
    expect(pickMotionCoverSrc(none, 'square')).toBe('');
    expect(pickMotionCoverSrc(none, 'tall')).toBe('');
  });
});

describe('fetchAndCacheAnimatedArtwork（注入假 fetch／下載）', () => {
  function fakeFetch(routes: Record<string, { json?: unknown; text?: string }>): ArtworkFetchImpl {
    return async (url: string) => {
      const hit = Object.entries(routes).find(([prefix]) => url.startsWith(prefix));
      if (!hit) return { ok: false, status: 404, json: async () => null, text: async () => '' };
      const route = hit[1];
      return {
        ok: true,
        status: 200,
        json: async () => route.json ?? null,
        text: async () => route.text ?? '',
      };
    };
  }

  it('方形與直式都下載並存 mapping', async () => {
    const downloads: string[] = [];
    const record = await fetchAndCacheAnimatedArtwork('Taylor Swift', 'Midnights', {
      fetchImpl: fakeFetch({
        'https://artwork.m8tec.top/': { json: FOUND_FIXTURE },
        'https://mvod.example.com/square/P1_default.m3u8': { text: MASTER_FIXTURE },
        'https://mvod.example.com/sq/video_1080.m3u8': { text: MEDIA_FIXTURE },
        'https://mvod.example.com/tall/P2_default.m3u8': { text: MASTER_FIXTURE },
      }),
      downloadImpl: async (url, fileName) => {
        downloads.push(url);
        return { path: `/data/animated-artwork/${fileName}`, bytes: 1234 };
      },
    });
    expect(record.squarePath).toContain('-square.mp4');
    expect(record.tallPath).toContain('-tall.mp4');
    expect(record.bytes).toBe(2468);
    // 下載的是單檔 mp4，不是 m3u8
    expect(downloads.every((u) => u.endsWith('.mp4'))).toBe(true);
  });

  it('找不到動態封面拋 not-found', async () => {
    await expect(
      fetchAndCacheAnimatedArtwork('周杰倫', '范特西', {
        fetchImpl: fakeFetch({
          'https://artwork.m8tec.top/': { json: { message: 'No animated artwork found.' } },
        }),
        downloadImpl: async () => ({ path: '/x.mp4', bytes: 1 }),
      }),
    ).rejects.toMatchObject({ code: 'not-found' });
  });

  it('缺歌手或專輯名拋 empty-query，不發請求', async () => {
    let called = false;
    await expect(
      fetchAndCacheAnimatedArtwork('', 'Midnights', {
        fetchImpl: async () => {
          called = true;
          throw new Error('should not be called');
        },
      }),
    ).rejects.toBeInstanceOf(AnimatedArtworkError);
    expect(called).toBe(false);
  });

  it('一版失敗另一版成功仍存紀錄', async () => {
    const record = await fetchAndCacheAnimatedArtwork('Taylor Swift', 'Midnights', {
      fetchImpl: fakeFetch({
        'https://artwork.m8tec.top/': { json: FOUND_FIXTURE },
        'https://mvod.example.com/square/P1_default.m3u8': { text: MASTER_FIXTURE },
        'https://mvod.example.com/sq/video_1080.m3u8': { text: MEDIA_FIXTURE },
        // tall 主清單缺席 -> 404
      }),
      downloadImpl: async (_url, fileName) => ({
        path: `/data/animated-artwork/${fileName}`,
        bytes: 10,
      }),
    });
    expect(record.squarePath).toBeTruthy();
    expect(record.tallPath).toBeUndefined();
  });
});
