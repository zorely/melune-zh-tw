import { describe, expect, it } from 'vitest';
import { buildAnnualReport, listAnnualReportYears } from '@/utils/annualReport';
import type { SongPlayStat } from '@/stores/stats';

describe('buildAnnualReport 月度彙總', () => {
  it('只計指定年份、補滿 12 點、活躍月份與總量正確', () => {
    const report = buildAnnualReport({
      year: 2026,
      monthly: {
        '2025-12': { seconds: 3600, plays: 10 },
        '2026-01': { seconds: 7200, plays: 20 },
        '2026-03': { seconds: 1800, plays: 5 },
        '2027-01': { seconds: 9999, plays: 99 },
      },
    });
    expect(report.hasData).toBe(true);
    expect(report.totalSeconds).toBe(9000);
    expect(report.totalPlays).toBe(25);
    expect(report.totalMinutes).toBe(150);
    expect(report.activeMonths).toBe(2);
    expect(report.activeMonthKeys).toEqual(['2026-01', '2026-03']);
    expect(report.firstActiveMonth).toBe('2026-01');
    expect(report.monthly).toHaveLength(12);
    expect(report.monthly[0]).toMatchObject({ month: 1, monthKey: '2026-01', seconds: 7200, minutes: 120, isActive: true });
    expect(report.monthly[1]).toMatchObject({ month: 2, seconds: 0, plays: 0, isActive: false });
    expect(report.monthly[11].monthKey).toBe('2026-12');
  });

  it('dataStartMonth 為全部資料最早有紀錄月份，零值與壞鍵不算', () => {
    const report = buildAnnualReport({
      year: 2026,
      monthly: {
        '2024-06': { seconds: 0, plays: 0 },
        '2024-13': { seconds: 100, plays: 1 },
        'not-a-month': { seconds: 100, plays: 1 },
        '2025-11': { seconds: 600, plays: 2 },
        '2026-02': { seconds: 600, plays: 2 },
      },
    });
    expect(report.dataStartMonth).toBe('2025-11');
    expect(report.firstActiveMonth).toBe('2026-02');
  });

  it('該年無資料：hasData false、總量 0、12 點全零、firstActiveMonth null', () => {
    const report = buildAnnualReport({ year: 2026, monthly: { '2025-05': { seconds: 600, plays: 2 } } });
    expect(report.hasData).toBe(false);
    expect(report.totalSeconds).toBe(0);
    expect(report.activeMonths).toBe(0);
    expect(report.firstActiveMonth).toBeNull();
    expect(report.dataStartMonth).toBe('2025-05');
    expect(report.monthly.every((point) => !point.isActive)).toBe(true);
  });

  it('完全無輸入回空報告；負數與 NaN 桶值夾為 0', () => {
    const empty = buildAnnualReport({ year: 2026 });
    expect(empty).toMatchObject({ hasData: false, dataStartMonth: null, topSongs: [], topArtists: [], topAlbums: [] });

    const report = buildAnnualReport({
      year: 2026,
      monthly: {
        '2026-01': { seconds: -100, plays: Number.NaN },
        '2026-02': { seconds: 90, plays: 1 },
      },
    });
    expect(report.totalSeconds).toBe(90);
    expect(report.activeMonthKeys).toEqual(['2026-02']);
  });

  it('不合法年份拋 RangeError', () => {
    expect(() => buildAnnualReport({ year: 2026.5 })).toThrow(RangeError);
    expect(() => buildAnnualReport({ year: Number.NaN })).toThrow(RangeError);
    expect(() => buildAnnualReport({ year: 0 })).toThrow(RangeError);
  });

  it('listAnnualReportYears 新到舊、只列有紀錄年份', () => {
    expect(
      listAnnualReportYears({
        '2024-01': { seconds: 60, plays: 1 },
        '2026-03': { seconds: 0, plays: 2 },
        '2025-12': { seconds: 0, plays: 0 },
        bad: { seconds: 60, plays: 1 },
      }),
    ).toEqual([2026, 2024]);
    expect(listAnnualReportYears(null)).toEqual([]);
    expect(listAnnualReportYears(undefined)).toEqual([]);
  });
});

describe('buildAnnualReport Top 榜', () => {
  it('向後相容舊 SongPlayStat（無 album）：Top 歌曲/歌手正常、專輯回空陣列不編造', () => {
    const legacySongs: Record<string, SongPlayStat> = {
      abc: { key: 'abc', title: '晴天', artist: '周杰倫', coverUrl: 'c1', count: 12, lastPlayedAt: 100 },
      def: { key: 'def', title: '舞孃', artist: '蔡依林', coverUrl: 'c2', count: 20, lastPlayedAt: 50 },
    };
    const report = buildAnnualReport({
      year: 2026,
      monthly: { '2026-01': { seconds: 3600, plays: 32 } },
      songs: legacySongs,
      artists: { 周杰倫: 12, 蔡依林: 20 },
    });
    expect(report.topSongs.map((s) => s.title)).toEqual(['舞孃', '晴天']);
    expect(report.topSongs[0]).toMatchObject({ album: null, count: 20 });
    expect(report.topAlbums).toEqual([]);
    expect(report.topArtists).toEqual([
      { name: '蔡依林', count: 20 },
      { name: '周杰倫', count: 12 },
    ]);
  });

  it('有 album 資料時彙總專輯：同名不同歌手分開、缺 album 的歌曲不入榜', () => {
    const report = buildAnnualReport({
      year: 2026,
      songs: [
        { key: '1', title: '晴天', artist: '周杰倫', album: '葉惠美', count: 10 },
        { key: '2', title: '以父之名', artist: '周杰倫', album: '葉惠美', count: 6, coverUrl: 'cover' },
        { key: '3', title: '同名專輯曲', artist: '別人', album: '葉惠美', count: 30 },
        { key: '4', title: '無專輯曲', artist: '周杰倫', count: 99 },
        { key: '5', title: '空白專輯曲', artist: '周杰倫', album: '  ', count: 50 },
      ],
    });
    expect(report.topAlbums).toEqual([
      { album: '葉惠美', artist: '別人', coverUrl: '', count: 30, songCount: 1 },
      { album: '葉惠美', artist: '周杰倫', coverUrl: 'cover', count: 16, songCount: 2 },
    ]);
  });

  it('Top 歌曲同次數以最近播放排序；零次數排除；重複鍵合併', () => {
    const report = buildAnnualReport({
      year: 2026,
      songs: [
        { key: 'a', title: '舊歌', artist: '甲', count: 5, lastPlayedAt: 100 },
        { key: 'b', title: '新歌', artist: '乙', count: 5, lastPlayedAt: 200 },
        { key: 'c', title: '沒播過', artist: '丙', count: 0, lastPlayedAt: 300 },
        { key: 'a', title: '舊歌', artist: '甲', count: 3, lastPlayedAt: 150 },
      ],
    });
    expect(report.topSongs.map((s) => [s.title, s.count])).toEqual([
      ['舊歌', 8],
      ['新歌', 5],
    ]);
    expect(report.topSongs[0].lastPlayedAt).toBe(150);
  });

  it('歌手榜：空白名與零次數排除、同名去空白後合併', () => {
    const report = buildAnnualReport({
      year: 2026,
      artists: { ' 周杰倫 ': 3, 周杰倫: 4, '': 10, 蔡依林: 0, 五月天: -2 },
    });
    expect(report.topArtists).toEqual([{ name: '周杰倫', count: 7 }]);
  });

  it('limit options 可調，0 表示不取', () => {
    const songs = Array.from({ length: 15 }, (_, i) => ({
      key: `k${i}`,
      title: `歌${i}`,
      artist: '歌手',
      album: `專輯${i}`,
      count: 15 - i,
    }));
    const artists = Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`歌手${i}`, 12 - i]));
    const defaults = buildAnnualReport({ year: 2026, songs, artists });
    expect(defaults.topSongs).toHaveLength(10);
    expect(defaults.topArtists).toHaveLength(10);
    expect(defaults.topAlbums).toHaveLength(10);

    const limited = buildAnnualReport(
      { year: 2026, songs, artists },
      { topSongLimit: 3, topArtistLimit: 0, topAlbumLimit: 1 },
    );
    expect(limited.topSongs).toHaveLength(3);
    expect(limited.topArtists).toEqual([]);
    expect(limited.topAlbums).toHaveLength(1);
  });
});
