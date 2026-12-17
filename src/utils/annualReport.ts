/**
 * 年度聆聽報告純彙總工具。
 *
 * 資料來源形狀對齊 stats store（src/stores/stats.ts）：
 * - monthly：Record<'YYYY-MM', { seconds, plays }>（由 daily 彙總或未來 monthly 欄位）
 * - songs：Record<key, SongPlayStat> 或陣列；舊 SongPlayStat 無 album 欄位，
 *   新資料可選帶 album，缺專輯資料時 topAlbums 回空陣列、不編造。
 * - artists：Record<歌手名, 次數>
 *
 * 注意：songs / artists 在現行 store 是累計快照、無年份切分，
 * 本工具照呼叫端傳入的範圍彙總（要年度口徑請先在呼叫端切分）；
 * monthly 則依指定年份嚴格篩選，總秒數/次數只計該年月份。
 */

/** 與 stats store StatBucket 結構相容。 */
export interface MonthlyStatBucket {
  seconds: number;
  plays: number;
}

/**
 * 與 SongPlayStat 結構相容；album 為後加的可選欄位，
 * 舊持久化資料沒有此欄位也能直接傳入。
 */
export interface AnnualSongStatLike {
  key?: string;
  title: string;
  artist: string;
  album?: string;
  coverUrl?: string;
  count: number;
  lastPlayedAt?: number;
}

export interface AnnualReportInput {
  year: number;
  monthly?: Record<string, MonthlyStatBucket> | null;
  songs?: Record<string, AnnualSongStatLike> | readonly AnnualSongStatLike[] | null;
  artists?: Record<string, number> | null;
}

export interface AnnualReportOptions {
  topSongLimit?: number;
  topArtistLimit?: number;
  topAlbumLimit?: number;
}

export interface AnnualMonthPoint {
  /** 1–12 */
  month: number;
  monthKey: string; // YYYY-MM
  seconds: number;
  plays: number;
  minutes: number;
  isActive: boolean;
}

export interface AnnualTopSong {
  key: string;
  title: string;
  artist: string;
  album: string | null;
  coverUrl: string;
  count: number;
  lastPlayedAt: number;
}

export interface AnnualTopArtist {
  name: string;
  count: number;
}

export interface AnnualTopAlbum {
  album: string;
  artist: string | null;
  coverUrl: string;
  /** 該專輯歌曲播放次數總和。 */
  count: number;
  /** 有播放紀錄的該專輯歌曲數。 */
  songCount: number;
}

export interface AnnualReport {
  year: number;
  /** 該年 monthly 是否有任何聆聽資料（秒數或次數 > 0）。 */
  hasData: boolean;
  /**
   * 全部 monthly 資料中最早有紀錄的月份 'YYYY-MM'（不限年份），
   * 用於標示「資料自何時起累積」；完全無資料時為 null。
   */
  dataStartMonth: string | null;
  /** 該年第一個活躍月份 'YYYY-MM'；該年無資料時為 null。 */
  firstActiveMonth: string | null;
  totalSeconds: number;
  totalPlays: number;
  totalMinutes: number;
  /** 該年有聆聽紀錄的月份數（0–12）。 */
  activeMonths: number;
  activeMonthKeys: string[];
  /** 固定 12 點（1–12 月），無資料月份補 0，供圖表直接使用。 */
  monthly: AnnualMonthPoint[];
  topSongs: AnnualTopSong[];
  topArtists: AnnualTopArtist[];
  /** 無任何歌曲帶 album 資料時為空陣列。 */
  topAlbums: AnnualTopAlbum[];
}

const MONTH_KEY_PATTERN = /^(\d{4})-(0[1-9]|1[0-2])$/;

function clampBucket(bucket: MonthlyStatBucket | null | undefined): MonthlyStatBucket {
  if (!bucket || typeof bucket !== 'object') return { seconds: 0, plays: 0 };
  const seconds = Number(bucket.seconds);
  const plays = Number(bucket.plays);
  return {
    seconds: Number.isFinite(seconds) && seconds > 0 ? seconds : 0,
    plays: Number.isFinite(plays) && plays > 0 ? plays : 0,
  };
}

function normalizeLimit(value: number | undefined, fallback: number): number {
  if (value === undefined) return fallback;
  const n = Math.floor(Number(value));
  return Number.isFinite(n) && n > 0 ? n : 0;
}

/** monthly 中有實際紀錄的年份（新到舊），供年份選擇器使用。 */
export function listAnnualReportYears(
  monthly: Record<string, MonthlyStatBucket> | null | undefined,
): number[] {
  const years = new Set<number>();
  for (const [key, bucket] of Object.entries(monthly ?? {})) {
    const match = key.match(MONTH_KEY_PATTERN);
    if (!match) continue;
    const clean = clampBucket(bucket);
    if (clean.seconds > 0 || clean.plays > 0) years.add(Number(match[1]));
  }
  return [...years].sort((a, b) => b - a);
}

function normalizeSongs(
  songs: AnnualReportInput['songs'],
): AnnualTopSong[] {
  const list: AnnualSongStatLike[] = Array.isArray(songs)
    ? [...songs]
    : Object.entries(songs ?? {}).map(([key, stat]) => ({ key, ...stat }));

  // 同鍵重複（陣列輸入時可能發生）合併次數，避免 Top 榜出現同一首兩次
  const byKey = new Map<string, AnnualTopSong>();
  for (const stat of list) {
    if (!stat || typeof stat !== 'object') continue;
    const count = Number(stat.count);
    if (!Number.isFinite(count) || count <= 0) continue;
    const title = String(stat.title ?? '').trim() || '未知曲目';
    const artist = String(stat.artist ?? '').trim();
    const album = String(stat.album ?? '').trim() || null;
    const key = String(stat.key ?? '').trim() || `${artist}\u0000${title}`;
    const lastPlayedAt = Number(stat.lastPlayedAt);
    const prev = byKey.get(key);
    if (prev) {
      prev.count += count;
      prev.album = prev.album ?? album;
      prev.coverUrl = prev.coverUrl || String(stat.coverUrl ?? '');
      prev.lastPlayedAt = Math.max(
        prev.lastPlayedAt,
        Number.isFinite(lastPlayedAt) ? lastPlayedAt : 0,
      );
    } else {
      byKey.set(key, {
        key,
        title,
        artist,
        album,
        coverUrl: String(stat.coverUrl ?? ''),
        count,
        lastPlayedAt: Number.isFinite(lastPlayedAt) ? lastPlayedAt : 0,
      });
    }
  }
  return [...byKey.values()];
}

function buildTopAlbums(songs: AnnualTopSong[], limit: number): AnnualTopAlbum[] {
  const byAlbum = new Map<string, AnnualTopAlbum>();
  for (const song of songs) {
    if (!song.album) continue; // 舊資料無 album：跳過，絕不以歌名/歌手編造專輯
    const groupKey = `${song.album}\u0000${song.artist}`;
    const prev = byAlbum.get(groupKey);
    if (prev) {
      prev.count += song.count;
      prev.songCount += 1;
      prev.coverUrl = prev.coverUrl || song.coverUrl;
    } else {
      byAlbum.set(groupKey, {
        album: song.album,
        artist: song.artist || null,
        coverUrl: song.coverUrl,
        count: song.count,
        songCount: 1,
      });
    }
  }
  return [...byAlbum.values()]
    .sort((a, b) => b.count - a.count || b.songCount - a.songCount || a.album.localeCompare(b.album, 'zh-Hant'))
    .slice(0, limit);
}

export function buildAnnualReport(
  input: AnnualReportInput,
  options: AnnualReportOptions = {},
): AnnualReport {
  const year = Number(input?.year);
  if (!Number.isInteger(year) || year < 1970 || year > 9999) {
    throw new RangeError(`年度報告年份不合法：${String(input?.year)}`);
  }

  const monthlyInput = input.monthly ?? {};
  let dataStartMonth: string | null = null;
  for (const [key, bucket] of Object.entries(monthlyInput)) {
    if (!MONTH_KEY_PATTERN.test(key)) continue;
    const clean = clampBucket(bucket);
    if (clean.seconds <= 0 && clean.plays <= 0) continue;
    if (dataStartMonth === null || key < dataStartMonth) dataStartMonth = key;
  }

  const monthly: AnnualMonthPoint[] = [];
  const activeMonthKeys: string[] = [];
  let totalSeconds = 0;
  let totalPlays = 0;
  for (let month = 1; month <= 12; month += 1) {
    const monthKey = `${year}-${String(month).padStart(2, '0')}`;
    const bucket = clampBucket(monthlyInput[monthKey]);
    const isActive = bucket.seconds > 0 || bucket.plays > 0;
    if (isActive) activeMonthKeys.push(monthKey);
    totalSeconds += bucket.seconds;
    totalPlays += bucket.plays;
    monthly.push({
      month,
      monthKey,
      seconds: bucket.seconds,
      plays: bucket.plays,
      minutes: Math.round(bucket.seconds / 60),
      isActive,
    });
  }

  const songs = normalizeSongs(input.songs);
  const topSongs = [...songs]
    .sort(
      (a, b) =>
        b.count - a.count ||
        b.lastPlayedAt - a.lastPlayedAt ||
        a.title.localeCompare(b.title, 'zh-Hant'),
    )
    .slice(0, normalizeLimit(options.topSongLimit, 10));

  const artistCounts = new Map<string, number>();
  for (const [rawName, rawCount] of Object.entries(input.artists ?? {})) {
    const name = rawName.trim();
    const count = Number(rawCount);
    if (!name || !Number.isFinite(count) || count <= 0) continue;
    artistCounts.set(name, (artistCounts.get(name) ?? 0) + count);
  }
  const topArtists = [...artistCounts.entries()]
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, 'zh-Hant'))
    .slice(0, normalizeLimit(options.topArtistLimit, 10));

  return {
    year,
    hasData: totalSeconds > 0 || totalPlays > 0,
    dataStartMonth,
    firstActiveMonth: activeMonthKeys[0] ?? null,
    totalSeconds,
    totalPlays,
    totalMinutes: Math.round(totalSeconds / 60),
    activeMonths: activeMonthKeys.length,
    activeMonthKeys,
    monthly,
    topSongs,
    topArtists,
    topAlbums: buildTopAlbums(songs, normalizeLimit(options.topAlbumLimit, 10)),
  };
}
