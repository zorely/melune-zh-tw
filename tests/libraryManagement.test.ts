import { describe, expect, it } from 'vitest';
import {
  buildExtinfLine,
  classifyM3uLocation,
  createHiddenTrackIndex,
  fileUriToPath,
  filterLibraryTracks,
  filterShortTracks,
  filterVisibleTracks,
  folderOfPath,
  isHiddenTrack,
  isShortTrack,
  normalizeLibraryPath,
  parseM3u,
  serializeM3u,
  songKeyOf,
  trackPathOf,
} from '@/utils/libraryManagement';

describe('parseM3u', () => {
  it('解析 EXTINF 秒數與歌手-歌名、相對/絕對路徑', () => {
    const entries = parseM3u(
      ['#EXTM3U', '#EXTINF:213,周杰倫 - 晴天', '周杰倫/晴天.flac', '#EXTINF:187,蔡依林 - 舞孃', '/storage/emulated/0/Music/舞孃.mp3'].join('\n'),
    );
    expect(entries).toHaveLength(2);
    expect(entries[0]).toMatchObject({
      path: '周杰倫/晴天.flac',
      kind: 'relative-path',
      artist: '周杰倫',
      title: '晴天',
      durationSec: 213,
    });
    expect(entries[1]).toMatchObject({ kind: 'absolute-path', artist: '蔡依林', durationSec: 187 });
  });

  it('容忍 BOM、CRLF/CR、空行與註解，未知指令不清除 EXTINF', () => {
    const text = '\uFEFF#EXTM3U\r\n\r\n# 這是註解\r\n#EXTINF:200,歌手 - 歌名\r\n#EXTVLCOPT:network-caching=1000\r\nsong.mp3\r\n';
    const entries = parseM3u(text);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ path: 'song.mp3', title: '歌名', durationSec: 200 });
    expect(parseM3u('a.mp3\rb.mp3')).toHaveLength(2);
  });

  it('無檔頭、無 EXTINF 的純路徑清單也可解析，時長為 null', () => {
    const entries = parseM3u('a/b.mp3\n\nc.flac\n');
    expect(entries.map((e) => e.path)).toEqual(['a/b.mp3', 'c.flac']);
    expect(entries[0].durationSec).toBeNull();
    expect(entries[0].title).toBeUndefined();
  });

  it('EXTINF -1 視為未知時長；無分隔符標籤整段當歌名；歌名含連字號只切第一刀', () => {
    const entries = parseM3u(
      ['#EXTINF:-1,只有歌名', 'a.mp3', '#EXTINF:100,歌手 - 歌名 - Remix', 'b.mp3', '#EXTINF:90', 'c.mp3'].join('\n'),
    );
    expect(entries[0]).toMatchObject({ durationSec: null, title: '只有歌名' });
    expect(entries[0].artist).toBeUndefined();
    expect(entries[1]).toMatchObject({ artist: '歌手', title: '歌名 - Remix' });
    expect(entries[2]).toMatchObject({ durationSec: 90 });
    expect(entries[2].title).toBeUndefined();
  });

  it('EXTINF 帶屬性時取引號外逗號後的標籤', () => {
    const entries = parseM3u('#EXTINF:-1 tvg-id="x" group-title="流行,華語",歌手 - 歌名\nhttp://example.com/a.mp3');
    expect(entries[0]).toMatchObject({ artist: '歌手', title: '歌名', kind: 'http-url' });
  });

  it('file://、content://、https 分類正確且路徑原樣保留', () => {
    const entries = parseM3u(
      [
        'file:///storage/emulated/0/Music/%E6%99%B4%E5%A4%A9.flac',
        'content://com.android.externalstorage.documents/document/primary%3AMusic%2Fa.mp3',
        'https://example.com/stream.mp3',
        'C:\\Music\\a.mp3',
      ].join('\n'),
    );
    expect(entries.map((e) => e.kind)).toEqual(['file-uri', 'content-uri', 'https-url', 'absolute-path']);
    expect(entries[0].path).toContain('%E6%99%B4');
    expect(entries[1].path).toContain('content://');
  });

  it('basePath 解析相對路徑（含 ..），絕對與 URI 不受影響', () => {
    const entries = parseM3u(['../周杰倫/晴天.flac', '/abs/a.mp3', 'https://example.com/a.mp3'].join('\n'), {
      basePath: '/storage/emulated/0/Music/Playlists',
    });
    expect(entries[0].resolvedPath).toBe('/storage/emulated/0/Music/周杰倫/晴天.flac');
    expect(entries[0].path).toBe('../周杰倫/晴天.flac');
    expect(entries[1].resolvedPath).toBeUndefined();
    expect(entries[2].resolvedPath).toBeUndefined();
  });

  it('連續 EXTINF 以最後一個為準，檔尾懸空 EXTINF 丟棄，空文字回空陣列', () => {
    const entries = parseM3u('#EXTINF:1,舊 - 舊\n#EXTINF:2,新 - 新\na.mp3\n#EXTINF:3,懸空 - 懸空\n');
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ title: '新', durationSec: 2 });
    expect(parseM3u('')).toEqual([]);
    expect(parseM3u('#EXTM3U\n# 只有註解\n')).toEqual([]);
  });
});

describe('serializeM3u', () => {
  it('輸出 EXTINF 與路徑，路徑優先序 localFilePath > path > uri > resolvedUrl > url > localFileName', () => {
    expect(
      trackPathOf({
        localFilePath: '/music/a.flac',
        path: 'p',
        uri: 'u',
        resolvedUrl: 'https://example.com/a',
        url: 'https://example.com/b',
        localFileName: 'a.flac',
      }),
    ).toBe('/music/a.flac');
    expect(trackPathOf({ resolvedUrl: 'https://example.com/a', localFileName: 'a.flac' })).toBe(
      'https://example.com/a',
    );
    expect(trackPathOf({ localFileName: 'a.flac' })).toBe('a.flac');
    expect(trackPathOf({ localFilePath: '  ', path: ' /music/b.mp3 ' })).toBe('/music/b.mp3');

    const text = serializeM3u([
      { title: '晴天', artist: '周杰倫', duration: 269.6, localFilePath: '/music/晴天.flac', resolvedUrl: 'https://example.com/x' },
    ]);
    expect(text).toBe('#EXTM3U\n#EXTINF:270,周杰倫 - 晴天\n/music/晴天.flac\n');
  });

  it('未知時長輸出 -1；缺歌手/歌名時退回檔名；換行與逗號不破壞格式', () => {
    expect(buildExtinfLine({ title: '歌,名', duration: 0 }, '/music/a.mp3')).toBe('#EXTINF:-1,歌,名');
    expect(buildExtinfLine({}, '/music/晴天.flac')).toBe('#EXTINF:-1,晴天');
    expect(buildExtinfLine({ artist: '歌手\n名', title: '歌名', duration: 61 }, '/music/a.mp3')).toBe(
      '#EXTINF:61,歌手 名 - 歌名',
    );
  });

  it('無路徑曲目預設略過、throw 模式拋錯；可關 EXTINF、用 CRLF 與 BOM', () => {
    const tracks = [{ title: '無路徑', duration: 100 }, { title: '有路徑', duration: 100, path: 'a.mp3' }];
    expect(serializeM3u(tracks)).not.toContain('無路徑');
    expect(() => serializeM3u(tracks, { onMissingPath: 'throw' })).toThrow('無路徑');
    expect(serializeM3u([{ path: 'a.mp3' }], { includeExtinf: false, lineEnding: '\r\n', bom: true })).toBe(
      '\uFEFF#EXTM3U\r\na.mp3\r\n',
    );
  });

  it('basePath 把其下絕對路徑改相對，其外與 URI 維持原樣', () => {
    const text = serializeM3u(
      [
        { title: 'A', duration: 100, localFilePath: '/storage/Music/周杰倫/晴天.flac' },
        { title: 'B', duration: 100, localFilePath: '/other/b.mp3' },
        { title: 'C', duration: 100, uri: 'content://media/external/audio/9' },
      ],
      { basePath: '/storage/Music' },
    );
    expect(text).toContain('\n周杰倫/晴天.flac\n');
    expect(text).toContain('\n/other/b.mp3\n');
    expect(text).toContain('\ncontent://media/external/audio/9\n');
  });

  it('匯出再匯入可往返（M3uEntry 直接序列化）', () => {
    const original = parseM3u('#EXTM3U\n#EXTINF:213,周杰倫 - 晴天\n周杰倫/晴天.flac\n');
    const roundTripped = parseM3u(serializeM3u(original));
    expect(roundTripped[0]).toMatchObject({ artist: '周杰倫', title: '晴天', durationSec: 213, path: '周杰倫/晴天.flac' });
  });
});

describe('路徑正規化與 folderOfPath', () => {
  it('file:// 解碼、反斜線、重複斜線、./.. 與結尾斜線', () => {
    expect(fileUriToPath('file:///storage/Music/%E6%99%B4%E5%A4%A9.flac')).toBe('/storage/Music/晴天.flac');
    expect(fileUriToPath('file:///C:/Music/a.mp3')).toBe('C:/Music/a.mp3');
    expect(normalizeLibraryPath('C:\\Music\\\\周杰倫\\..\\晴天.flac')).toBe('C:/Music/晴天.flac');
    expect(normalizeLibraryPath('/storage//Music/./a.mp3/')).toBe('/storage/Music/a.mp3');
    expect(normalizeLibraryPath('a/../../b.mp3')).toBe('../b.mp3');
    expect(normalizeLibraryPath('/../a.mp3')).toBe('/a.mp3');
  });

  it('content:// 與 http(s) 保留編碼結構，只去結尾斜線', () => {
    const uri = 'content://com.android.externalstorage.documents/document/primary%3AMusic%2Fa.mp3';
    expect(normalizeLibraryPath(`${uri}/`)).toBe(uri);
    expect(normalizeLibraryPath('https://example.com/a%20b.mp3')).toBe('https://example.com/a%20b.mp3');
  });

  it('folderOfPath 邊界：相對、根目錄、磁碟根、無資料夾', () => {
    expect(folderOfPath('/storage/Music/周杰倫/晴天.flac')).toBe('/storage/Music/周杰倫');
    expect(folderOfPath('周杰倫/晴天.flac')).toBe('周杰倫');
    expect(folderOfPath('晴天.flac')).toBe('');
    expect(folderOfPath('/晴天.flac')).toBe('/');
    expect(folderOfPath('C:\\Music\\a.mp3')).toBe('C:/Music');
    expect(folderOfPath('C:\\a.mp3')).toBe('C:/');
    expect(folderOfPath('')).toBe('');
  });

  it('classifyM3uLocation 涵蓋 UNC 與未知 scheme', () => {
    expect(classifyM3uLocation('\\\\nas\\music\\a.mp3')).toBe('absolute-path');
    expect(classifyM3uLocation('smb://nas/music/a.mp3')).toBe('other-uri');
    expect(classifyM3uLocation('a/b.mp3')).toBe('relative-path');
  });
});

describe('hidden 判定', () => {
  const track = { id: 'local-1', hash: 'ABC123', title: '晴天', localFilePath: '/storage/Music/周杰倫/晴天.flac' };

  it('songKeyOf 優先序 hash（小寫）> id > 路徑', () => {
    expect(songKeyOf(track)).toBe('abc123');
    expect(songKeyOf({ id: 'x1', localFilePath: '/a/b.mp3' })).toBe('x1');
    expect(songKeyOf({ localFilePath: 'C:\\Music\\a.mp3' })).toBe('C:/Music/a.mp3');
    expect(songKeyOf({})).toBe('');
  });

  it('以鍵隱藏：hash 大小寫不敏感，id 隱藏也能命中帶 hash 的曲目', () => {
    expect(isHiddenTrack(track, { songKeys: ['ABC123'] })).toBe(true);
    expect(isHiddenTrack(track, { songKeys: new Set(['local-1']) })).toBe(true);
    expect(isHiddenTrack(track, { songKeys: ['other'] })).toBe(false);
    expect(isHiddenTrack(track, {})).toBe(false);
  });

  it('以路徑隱藏：file:// 與一般路徑互通、反斜線與 .. 正規化後比對', () => {
    expect(isHiddenTrack(track, { paths: ['file:///storage/Music/%E5%91%A8%E6%9D%B0%E5%80%AB/%E6%99%B4%E5%A4%A9.flac'] })).toBe(true);
    expect(isHiddenTrack(track, { paths: ['/storage/Music/周杰倫/../周杰倫/晴天.flac'] })).toBe(true);
    expect(isHiddenTrack(track, { songKeys: ['/storage/Music/周杰倫/晴天.flac'] })).toBe(true);
  });

  it('以資料夾隱藏：含子資料夾，但不誤傷同前綴的兄弟資料夾', () => {
    expect(isHiddenTrack(track, { folders: ['/storage/Music'] })).toBe(true);
    expect(isHiddenTrack(track, { folders: ['/storage/Music/周杰倫/'] })).toBe(true);
    expect(isHiddenTrack({ localFilePath: '/storage/Music2/a.mp3' }, { folders: ['/storage/Music'] })).toBe(false);
    expect(isHiddenTrack({ localFilePath: '/storage/Rockabilly/a.mp3' }, { folders: ['/storage/Rock'] })).toBe(false);
  });

  it('預設忽略大小寫，caseSensitive 時嚴格比對', () => {
    expect(isHiddenTrack(track, { folders: ['/STORAGE/music'] })).toBe(true);
    expect(isHiddenTrack(track, { folders: ['/STORAGE/music'] }, { caseSensitive: true })).toBe(false);
    expect(isHiddenTrack(track, { folders: ['/storage/Music'] }, { caseSensitive: true })).toBe(true);
  });

  it('filterVisibleTracks 保留型別與順序，可傳預建 index', () => {
    const tracks = [
      { id: '1', hash: 'h1', title: 'A', localFilePath: '/music/a.mp3' },
      { id: '2', hash: 'h2', title: 'B', localFilePath: '/hidden/b.mp3' },
      { id: '3', hash: 'h3', title: 'C', localFilePath: '/music/c.mp3' },
    ];
    const index = createHiddenTrackIndex({ folders: ['/hidden'], songKeys: ['h3'] });
    expect(filterVisibleTracks(tracks, index).map((t) => t.id)).toEqual(['1']);
    expect(filterVisibleTracks(tracks, {})).toHaveLength(3);
  });
});

describe('60 秒以下過濾', () => {
  it('小於 60 秒算短、恰好 60 秒保留、未知時長預設保留', () => {
    expect(isShortTrack({ duration: 59.9 })).toBe(true);
    expect(isShortTrack({ duration: 60 })).toBe(false);
    expect(isShortTrack({ duration: 213 })).toBe(false);
    expect(isShortTrack({ duration: 0 })).toBe(false);
    expect(isShortTrack({})).toBe(false);
    expect(isShortTrack(null)).toBe(false);
    expect(isShortTrack(Number.NaN)).toBe(false);
  });

  it('options 可改門檻、未知時長改為濾掉', () => {
    expect(isShortTrack({ duration: 90 }, { minDurationSec: 120 })).toBe(true);
    expect(isShortTrack({ duration: 0 }, { keepUnknownDuration: false })).toBe(true);
    expect(isShortTrack(undefined, { keepUnknownDuration: false })).toBe(true);
  });

  it('filterShortTracks 與 enabled 開關', () => {
    const tracks = [
      { id: 'short', duration: 30 },
      { id: 'exact', duration: 60 },
      { id: 'unknown', duration: 0 },
      { id: 'long', duration: 300 },
    ];
    expect(filterShortTracks(tracks).map((t) => t.id)).toEqual(['exact', 'unknown', 'long']);
    expect(filterShortTracks(tracks, { enabled: false })).toHaveLength(4);
    expect(filterShortTracks(tracks, { keepUnknownDuration: false }).map((t) => t.id)).toEqual(['exact', 'long']);
  });

  it('filterLibraryTracks 組合隱藏與短曲目，短曲目預設不啟用', () => {
    const tracks = [
      { id: '1', duration: 30, localFilePath: '/music/short.mp3' },
      { id: '2', duration: 300, localFilePath: '/hidden/long.mp3' },
      { id: '3', duration: 300, localFilePath: '/music/long.mp3' },
    ];
    expect(filterLibraryTracks(tracks, { hidden: { folders: ['/hidden'] } }).map((t) => t.id)).toEqual(['1', '3']);
    expect(
      filterLibraryTracks(tracks, { hidden: { folders: ['/hidden'] }, hideShortTracks: true }).map((t) => t.id),
    ).toEqual(['3']);
  });
});
