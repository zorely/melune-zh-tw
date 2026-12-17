import { defineStore } from 'pinia';
import { computed, ref } from 'vue';
import type { Song } from '@/types/music';
import { echoSystem } from '@/native/echoSystem';
import { formatLocalDate } from '@/utils/date';
import type { AnnualSongStatLike, MonthlyStatBucket } from '@/utils/annualReport';

export type { AnnualSongStatLike, MonthlyStatBucket };

const STATS_KEY_V1 = 'stats.listening.v1';
const STATS_KEY_V2 = 'stats.listening.v2';

export interface SongPlayStat {
  key: string;
  title: string;
  artist: string;
  /** v2.6：舊資料無此欄位；年度報告專輯榜只計有 album 的歌曲。 */
  album?: string;
  coverUrl: string;
  count: number;
  lastPlayedAt: number;
}

export interface StatBucket {
  seconds: number;
  plays: number;
}

export interface OwnListeningStatsBucket {
  totalSeconds: number;
  totalPlays: number;
  daily: Record<string, StatBucket>;
  /** v2.6：'YYYY-MM' 月度桶（daily 只保留 35 天，年度報告靠這裡）。 */
  monthly?: Record<string, StatBucket>;
  songs: Record<string, SongPlayStat>;
  artists: Record<string, number>;
}

export interface PeerListeningShard {
  deviceId: string;
  platform?: string;
  totalSeconds: number;
  totalPlays: number;
  daily: Record<string, StatBucket>;
  /** v2.6：舊版裝置分片無此欄位，匯入時由 daily 推導補上。 */
  monthly?: Record<string, StatBucket>;
  songs: Record<string, SongPlayStat>;
  updatedAt: number;
}

export interface PersistedListeningStatsV2 {
  version: 2;
  todayDate: string;
  todaySeconds: number;
  todayPlays: number;
  totalSeconds: number;
  totalPlays: number;
  daily: Record<string, StatBucket>;
  hourlyDate: string;
  hourly: StatBucket[];
  songs: Record<string, SongPlayStat>;
  artists: Record<string, number>;
  /** v2.6：own + peers 彙總月度桶（便利快照，權威資料在 own/peerShards）。 */
  monthly?: Record<string, StatBucket>;
  own?: OwnListeningStatsBucket;
  peerShards?: Record<string, PeerListeningShard>;
}

export interface DayChartPoint {
  dateKey: string;
  shortLabel: string;
  fullLabel: string;
  minutes: number;
  seconds: number;
  plays: number;
  isToday: boolean;
}

export interface Last7DaysSeries {
  days: DayChartPoint[];
  totalMinutes: number;
  totalPlays: number;
  avgMinutes: number;
  maxMinutes: number;
}

export interface HourChartPoint {
  hour: number;
  label: string;
  minutes: number;
  seconds: number;
  plays: number;
}

export interface Today24HourSeries {
  hours: HourChartPoint[];
  totalMinutes: number;
  totalPlays: number;
  maxMinutes: number;
  peakHour: number;
}

const WEEKDAY_LABELS: Record<'zh-CN' | 'zh-TW' | 'en', string[]> = {
  'zh-CN': ['週日', '週一', '週二', '週三', '週四', '週五', '週六'],
  'zh-TW': ['週日', '週一', '週二', '週三', '週四', '週五', '週六'],
  en: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'],
};

const MONTH_SHORT_EN = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export function createEmptyHourlyBuckets(): StatBucket[] {
  return Array.from({ length: 24 }, () => ({ seconds: 0, plays: 0 }));
}

function normalizeHourly(raw: unknown): StatBucket[] {
  const out = createEmptyHourlyBuckets();
  if (!Array.isArray(raw)) return out;
  for (let i = 0; i < 24; i += 1) {
    const item = raw[i] as Partial<StatBucket> | undefined;
    if (item && typeof item === 'object') {
      out[i] = {
        seconds: Math.max(0, Number(item.seconds) || 0),
        plays: Math.max(0, Number(item.plays) || 0),
      };
    }
  }
  return out;
}

function pruneDailyBuckets(daily: Record<string, StatBucket>, maxDays = 35): Record<string, StatBucket> {
  const keys = Object.keys(daily).sort();
  if (keys.length <= maxDays) return daily;
  const kept: Record<string, StatBucket> = {};
  for (const k of keys.slice(-maxDays)) {
    kept[k] = daily[k];
  }
  return kept;
}

const MONTH_KEY_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
const DAY_KEY_RE = /^\d{4}-\d{2}-\d{2}$/;

/** 月度桶保留 10 年，足夠年度報告且不無限成長。 */
export function pruneMonthlyBuckets(
  monthly: Record<string, StatBucket>,
  maxMonths = 120,
): Record<string, StatBucket> {
  const keys = Object.keys(monthly).filter((k) => MONTH_KEY_RE.test(k)).sort();
  const kept: Record<string, StatBucket> = {};
  for (const k of keys.slice(-maxMonths)) kept[k] = monthly[k];
  return kept;
}

export function cleanMonthlyBuckets(raw: unknown): Record<string, StatBucket> {
  const out: Record<string, StatBucket> = {};
  if (!raw || typeof raw !== 'object') return out;
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (!MONTH_KEY_RE.test(k) || !v || typeof v !== 'object') continue;
    const b = v as Partial<StatBucket>;
    out[k] = {
      seconds: Math.max(0, Number(b.seconds) || 0),
      plays: Math.max(0, Number(b.plays) || 0),
    };
  }
  return pruneMonthlyBuckets(out);
}

/** 舊資料只有 daily 時推導月度桶（daily 已修剪，僅為盡力補齊）。 */
export function deriveMonthlyFromDaily(
  daily: Record<string, StatBucket> | null | undefined,
): Record<string, StatBucket> {
  const out: Record<string, StatBucket> = {};
  for (const [day, b] of Object.entries(daily ?? {})) {
    if (!DAY_KEY_RE.test(day) || !b) continue;
    const month = day.slice(0, 7);
    const prev = out[month] || { seconds: 0, plays: 0 };
    out[month] = {
      seconds: prev.seconds + Math.max(0, Number(b.seconds) || 0),
      plays: prev.plays + Math.max(0, Number(b.plays) || 0),
    };
  }
  return pruneMonthlyBuckets(out);
}

/** 同一裝置的兩份月度資料取每桶最大值（CRDT 式合併，不重複計）。 */
export function mergeMonthlyMax(
  a: Record<string, StatBucket>,
  b: Record<string, StatBucket>,
): Record<string, StatBucket> {
  const out: Record<string, StatBucket> = {};
  for (const src of [a, b]) {
    for (const [k, v] of Object.entries(src ?? {})) {
      if (!MONTH_KEY_RE.test(k) || !v) continue;
      const prev = out[k] || { seconds: 0, plays: 0 };
      out[k] = {
        seconds: Math.max(prev.seconds, Math.max(0, Number(v.seconds) || 0)),
        plays: Math.max(prev.plays, Math.max(0, Number(v.plays) || 0)),
      };
    }
  }
  return pruneMonthlyBuckets(out);
}

function cleanPeerShards(raw: unknown): Record<string, PeerListeningShard> {
  const out: Record<string, PeerListeningShard> = {};
  if (!raw || typeof raw !== 'object') return out;
  for (const [id, shard] of Object.entries(raw as Record<string, PeerListeningShard>)) {
    if (!shard || typeof shard !== 'object') continue;
    const monthly = mergeMonthlyMax(
      cleanMonthlyBuckets(shard.monthly),
      deriveMonthlyFromDaily(shard.daily),
    );
    out[id] = { ...shard, monthly };
  }
  return out;
}

/**
 * Pure builder for the iOS Screen Time style 7-day bar chart.
 * Always produces 7 consecutive calendar days ending at `referenceDate`.
 */
export function buildLast7DaysSeries(
  daily: Record<string, StatBucket>,
  referenceDate: Date = new Date(),
  locale: 'zh-CN' | 'zh-TW' | 'en' = 'zh-CN',
): Last7DaysSeries {
  const days: DayChartPoint[] = [];
  const base = new Date(referenceDate.getFullYear(), referenceDate.getMonth(), referenceDate.getDate());
  const weekdays = WEEKDAY_LABELS[locale] || WEEKDAY_LABELS['zh-CN'];
  const todayWord = locale === 'en' ? 'Today' : '今日';
  let totalSec = 0;
  let totalPlays = 0;
  let maxMin = 0;

  for (let offset = 6; offset >= 0; offset -= 1) {
    const d = new Date(base);
    d.setDate(base.getDate() - offset);
    const dateKey = formatLocalDate(d);
    const bucket = daily[dateKey] || { seconds: 0, plays: 0 };
    const seconds = Math.max(0, Number(bucket.seconds) || 0);
    const plays = Math.max(0, Number(bucket.plays) || 0);
    const minutes = Math.round(seconds / 60);
    totalSec += seconds;
    totalPlays += plays;
    if (minutes > maxMin) maxMin = minutes;

    const fullLabel =
      locale === 'en'
        ? `${MONTH_SHORT_EN[d.getMonth()]} ${d.getDate()} · ${weekdays[d.getDay()]}`
        : `${d.getMonth() + 1}月${d.getDate()}日 ${weekdays[d.getDay()]}`;

    days.push({
      dateKey,
      shortLabel: offset === 0 ? todayWord : weekdays[d.getDay()],
      fullLabel,
      minutes,
      seconds,
      plays,
      isToday: offset === 0,
    });
  }

  const totalMinutes = Math.round(totalSec / 60);
  const avgMinutes = Math.round(totalSec / 60 / 7);
  return {
    days,
    totalMinutes,
    totalPlays,
    avgMinutes,
    maxMinutes: Math.max(maxMin, avgMinutes, 10),
  };
}

/**
 * Pure builder for the iOS Screen Time style 24-hour activity chart.
 */
export function build24HourSeries(hourly: StatBucket[]): Today24HourSeries {
  const normalized = normalizeHourly(hourly);
  let totalSec = 0;
  let totalPlays = 0;
  let maxMin = 0;
  let peakHour = -1;
  let peakSec = 0;

  const hours: HourChartPoint[] = normalized.map((bucket, h) => {
    const minutes = Math.round(bucket.seconds / 60);
    totalSec += bucket.seconds;
    totalPlays += bucket.plays;
    if (minutes > maxMin) maxMin = minutes;
    if (bucket.seconds > peakSec) {
      peakSec = bucket.seconds;
      peakHour = h;
    }
    return {
      hour: h,
      label: `${String(h).padStart(2, '0')}:00`,
      minutes,
      seconds: bucket.seconds,
      plays: bucket.plays,
    };
  });

  return {
    hours,
    totalMinutes: Math.round(totalSec / 60),
    totalPlays,
    maxMinutes: Math.max(maxMin, 10),
    peakHour,
  };
}

export const useStatsStore = defineStore('stats', () => {
  const todayDate = ref(formatLocalDate());
  const todaySeconds = ref(0);
  const todayPlays = ref(0);
  const totalSeconds = ref(0);
  const totalPlays = ref(0);
  const daily = ref<Record<string, StatBucket>>({});
  const hourlyDate = ref(formatLocalDate());
  const hourly = ref<StatBucket[]>(createEmptyHourlyBuckets());
  const songs = ref<Record<string, SongPlayStat>>({});
  const artists = ref<Record<string, number>>({});

  // Lossless per-device CRDT state: `own*` records ONLY this device's listening,
  // while `peerShards[deviceId]` stores each remote device's shard so Phone + PC
  // ALWAYS sum losslessly with ZERO double-counting across repeated LAN/WebDAV syncs!
  const ownTotalSeconds = ref(0);
  const ownTotalPlays = ref(0);
  const ownDaily = ref<Record<string, StatBucket>>({});
  const ownMonthly = ref<Record<string, StatBucket>>({});
  const ownSongs = ref<Record<string, SongPlayStat>>({});
  const ownArtists = ref<Record<string, number>>({});
  const peerShards = ref<Record<string, PeerListeningShard>>({});

  let saveTimer: ReturnType<typeof setTimeout> | null = null;

  function recomputeAggregatedFromShards() {
    const today = formatLocalDate();
    let sumTotalSec = Math.max(0, Number(ownTotalSeconds.value) || 0);
    let sumTotalPlays = Math.max(0, Number(ownTotalPlays.value) || 0);
    const mergedDaily: Record<string, StatBucket> = {};
    for (const [day, b] of Object.entries(ownDaily.value || {})) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) continue;
      mergedDaily[day] = {
        seconds: Math.max(0, Number(b?.seconds) || 0),
        plays: Math.max(0, Number(b?.plays) || 0),
      };
    }
    const mergedSongs: Record<string, SongPlayStat> = {};
    for (const [k, s] of Object.entries(ownSongs.value || {})) {
      mergedSongs[k] = { ...s };
    }
    const mergedArtists: Record<string, number> = { ...(ownArtists.value || {}) };

    for (const shard of Object.values(peerShards.value || {})) {
      if (!shard || typeof shard !== 'object') continue;
      sumTotalSec += Math.max(0, Number(shard.totalSeconds) || 0);
      sumTotalPlays += Math.max(0, Number(shard.totalPlays) || 0);
      for (const [day, b] of Object.entries(shard.daily || {})) {
        if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !b) continue;
        const prev = mergedDaily[day] || { seconds: 0, plays: 0 };
        mergedDaily[day] = {
          seconds: prev.seconds + Math.max(0, Number(b.seconds) || 0),
          plays: prev.plays + Math.max(0, Number(b.plays) || 0),
        };
      }
      for (const [k, item] of Object.entries(shard.songs || {})) {
        if (!item) continue;
        const addCount = Math.max(0, Number(item.count) || 0);
        const prev = mergedSongs[k];
        if (prev) {
          mergedSongs[k] = {
            ...prev,
            album: prev.album || item.album || undefined,
            coverUrl: prev.coverUrl || item.coverUrl || '',
            count: prev.count + addCount,
            lastPlayedAt: Math.max(prev.lastPlayedAt || 0, Number(item.lastPlayedAt) || 0),
          };
        } else {
          mergedSongs[k] = {
            key: k,
            title: item.title,
            artist: item.artist,
            ...(item.album ? { album: item.album } : {}),
            coverUrl: item.coverUrl || '',
            count: addCount,
            lastPlayedAt: Number(item.lastPlayedAt) || 0,
          };
        }
        const primaryArtist = String(item.artist || '').split(/[/、&,，]/)[0]?.trim();
        if (primaryArtist && primaryArtist !== '未知歌手' && addCount > 0) {
          mergedArtists[primaryArtist] = (mergedArtists[primaryArtist] || 0) + addCount;
        }
      }
    }

    daily.value = pruneDailyBuckets(mergedDaily, 35);
    todayDate.value = today;
    todaySeconds.value = daily.value[today]?.seconds ?? 0;
    todayPlays.value = daily.value[today]?.plays ?? 0;
    totalSeconds.value = Math.max(todaySeconds.value, sumTotalSec);
    totalPlays.value = Math.max(todayPlays.value, sumTotalPlays);
    songs.value = mergedSongs;
    artists.value = mergedArtists;
  }

  function ensureTodayFresh() {
    const today = formatLocalDate();
    if (todayDate.value !== today) {
      todayDate.value = today;
      todaySeconds.value = daily.value[today]?.seconds ?? 0;
      todayPlays.value = daily.value[today]?.plays ?? 0;
    }
    if (hourlyDate.value !== today) {
      hourlyDate.value = today;
      hourly.value = createEmptyHourlyBuckets();
    }
  }

  function trimSongMap(map: Record<string, SongPlayStat>, max = 120): Record<string, SongPlayStat> {
    const trimmed: Record<string, SongPlayStat> = {};
    Object.values(map)
      .sort((a, b) => b.count - a.count || b.lastPlayedAt - a.lastPlayedAt)
      .slice(0, max)
      .forEach((s) => {
        trimmed[s.key] = s;
      });
    return trimmed;
  }

  /** own + 全部 peer 分片的月度彙總（年度報告 monthly 輸入形狀）。 */
  function aggregateMonthly(): Record<string, MonthlyStatBucket> {
    const out: Record<string, StatBucket> = {};
    const add = (src: Record<string, StatBucket> | undefined) => {
      for (const [k, v] of Object.entries(src ?? {})) {
        if (!MONTH_KEY_RE.test(k) || !v) continue;
        const prev = out[k] || { seconds: 0, plays: 0 };
        out[k] = {
          seconds: prev.seconds + Math.max(0, Number(v.seconds) || 0),
          plays: prev.plays + Math.max(0, Number(v.plays) || 0),
        };
      }
    };
    add(ownMonthly.value);
    for (const shard of Object.values(peerShards.value || {})) {
      // 舊分片無 monthly 時以 daily 推導，避免年度報告漏掉該裝置。
      add(shard?.monthly ?? deriveMonthlyFromDaily(shard?.daily));
    }
    return pruneMonthlyBuckets(out);
  }

  function exportOwnShard(deviceId: string, platform: string): PeerListeningShard {
    return {
      deviceId,
      platform,
      totalSeconds: Math.max(0, Number(ownTotalSeconds.value) || 0),
      totalPlays: Math.max(0, Number(ownTotalPlays.value) || 0),
      daily: pruneDailyBuckets({ ...ownDaily.value }, 35),
      monthly: pruneMonthlyBuckets({ ...ownMonthly.value }),
      songs: trimSongMap(ownSongs.value, 120),
      updatedAt: Date.now(),
    };
  }

  async function mergePeerShards(
    incoming: Record<string, PeerListeningShard>,
    selfDeviceId: string,
  ): Promise<{ mergedDevices: number }> {
    const nextPeers: Record<string, PeerListeningShard> = { ...peerShards.value };
    let mergedDevices = 0;
    for (const [rawId, shard] of Object.entries(incoming || {})) {
      const devId = String(shard?.deviceId || rawId || '').trim();
      if (!devId || devId === selfDeviceId || !shard) continue;
      const prev = nextPeers[devId];
      const nextDaily: Record<string, StatBucket> = { ...(prev?.daily || {}) };
      for (const [day, b] of Object.entries(shard.daily || {})) {
        if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !b) continue;
        const p = nextDaily[day] || { seconds: 0, plays: 0 };
        nextDaily[day] = {
          seconds: Math.max(p.seconds, Math.max(0, Number(b.seconds) || 0)),
          plays: Math.max(p.plays, Math.max(0, Number(b.plays) || 0)),
        };
      }
      const nextMonthly = mergeMonthlyMax(
        mergeMonthlyMax(prev?.monthly ?? {}, cleanMonthlyBuckets(shard.monthly)),
        deriveMonthlyFromDaily(shard.daily),
      );
      const nextSongs: Record<string, SongPlayStat> = { ...(prev?.songs || {}) };
      for (const [k, item] of Object.entries(shard.songs || {})) {
        if (!item) continue;
        const p = nextSongs[k];
        if (!p || item.count >= p.count) {
          nextSongs[k] = {
            key: k,
            title: item.title,
            artist: item.artist,
            ...(item.album || p?.album ? { album: item.album || p?.album } : {}),
            coverUrl: item.coverUrl || p?.coverUrl || '',
            count: Math.max(p?.count || 0, Math.max(0, Number(item.count) || 0)),
            lastPlayedAt: Math.max(p?.lastPlayedAt || 0, Number(item.lastPlayedAt) || 0),
          };
        }
      }
      nextPeers[devId] = {
        deviceId: devId,
        platform: shard.platform || prev?.platform || 'unknown',
        totalSeconds: Math.max(prev?.totalSeconds || 0, Math.max(0, Number(shard.totalSeconds) || 0)),
        totalPlays: Math.max(prev?.totalPlays || 0, Math.max(0, Number(shard.totalPlays) || 0)),
        daily: pruneDailyBuckets(nextDaily, 35),
        monthly: nextMonthly,
        songs: trimSongMap(nextSongs, 120),
        updatedAt: Math.max(prev?.updatedAt || 0, Number(shard.updatedAt) || Date.now()),
      };
      mergedDevices += 1;
    }
    peerShards.value = nextPeers;
    recomputeAggregatedFromShards();
    await echoSystem.kvSetJson(STATS_KEY_V2, exportSnapshot());
    return { mergedDevices };
  }

  function exportSnapshot(): PersistedListeningStatsV2 {
    return {
      version: 2,
      todayDate: todayDate.value,
      todaySeconds: todaySeconds.value,
      todayPlays: todayPlays.value,
      totalSeconds: totalSeconds.value,
      totalPlays: totalPlays.value,
      daily: pruneDailyBuckets({ ...daily.value }, 35),
      hourlyDate: hourlyDate.value,
      hourly: normalizeHourly(hourly.value),
      songs: trimSongMap(songs.value, 120),
      artists: { ...artists.value },
      monthly: aggregateMonthly(),
      own: {
        totalSeconds: ownTotalSeconds.value,
        totalPlays: ownTotalPlays.value,
        daily: pruneDailyBuckets({ ...ownDaily.value }, 35),
        monthly: pruneMonthlyBuckets({ ...ownMonthly.value }),
        songs: trimSongMap(ownSongs.value, 120),
        artists: { ...ownArtists.value },
      },
      peerShards: { ...peerShards.value },
    };
  }

  function schedulePersist() {
    if (saveTimer) return;
    saveTimer = setTimeout(() => {
      saveTimer = null;
      void echoSystem.kvSetJson(STATS_KEY_V2, exportSnapshot());
    }, 1400);
  }

  async function importSnapshot(raw: Partial<PersistedListeningStatsV2>) {
    const today = formatLocalDate();
    const rawDaily = raw.daily && typeof raw.daily === 'object' ? raw.daily : {};
    const cleanDaily: Record<string, StatBucket> = {};
    for (const [k, v] of Object.entries(rawDaily)) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(k) || !v || typeof v !== 'object') continue;
      cleanDaily[k] = {
        seconds: Math.max(0, Number(v.seconds) || 0),
        plays: Math.max(0, Number(v.plays) || 0),
      };
    }

    if (raw.todayDate === today && !cleanDaily[today] && ((raw.todaySeconds ?? 0) > 0 || (raw.todayPlays ?? 0) > 0)) {
      cleanDaily[today] = {
        seconds: Math.max(0, Number(raw.todaySeconds) || 0),
        plays: Math.max(0, Number(raw.todayPlays) || 0),
      };
    }

    const cleanOwnSource = raw.own && typeof raw.own === 'object' ? raw.own : null;
    if (cleanOwnSource) {
      const cleanOwnDaily: Record<string, StatBucket> = {};
      for (const [k, v] of Object.entries(cleanOwnSource.daily || {})) {
        if (!/^\d{4}-\d{2}-\d{2}$/.test(k) || !v || typeof v !== 'object') continue;
        cleanOwnDaily[k] = {
          seconds: Math.max(0, Number(v.seconds) || 0),
          plays: Math.max(0, Number(v.plays) || 0),
        };
      }
      ownDaily.value = pruneDailyBuckets(cleanOwnDaily, 35);
      ownMonthly.value = mergeMonthlyMax(
        cleanMonthlyBuckets(cleanOwnSource.monthly),
        deriveMonthlyFromDaily(cleanOwnDaily),
      );
      ownTotalSeconds.value = Math.max(0, Number(cleanOwnSource.totalSeconds) || 0);
      ownTotalPlays.value = Math.max(0, Number(cleanOwnSource.totalPlays) || 0);
      ownSongs.value = cleanOwnSource.songs && typeof cleanOwnSource.songs === 'object' ? { ...cleanOwnSource.songs } : {};
      ownArtists.value = cleanOwnSource.artists && typeof cleanOwnSource.artists === 'object' ? { ...cleanOwnSource.artists } : {};
      peerShards.value = cleanPeerShards(raw.peerShards);
      hourlyDate.value = today;
      hourly.value = raw.hourlyDate === today ? normalizeHourly(raw.hourly) : createEmptyHourlyBuckets();
      recomputeAggregatedFromShards();
    } else {
      // Legacy snapshot without `own`: treat existing local archive cleanly as this device's own shard
      ownDaily.value = pruneDailyBuckets(cleanDaily, 35);
      ownMonthly.value = mergeMonthlyMax(
        cleanMonthlyBuckets(raw.monthly),
        deriveMonthlyFromDaily(cleanDaily),
      );
      ownTotalSeconds.value = Math.max(cleanDaily[today]?.seconds ?? 0, Number(raw.totalSeconds) || 0);
      ownTotalPlays.value = Math.max(cleanDaily[today]?.plays ?? 0, Number(raw.totalPlays) || 0);
      ownSongs.value = raw.songs && typeof raw.songs === 'object' ? { ...raw.songs } : {};
      ownArtists.value = raw.artists && typeof raw.artists === 'object' ? { ...raw.artists } : {};
      peerShards.value = cleanPeerShards(raw.peerShards);
      hourlyDate.value = today;
      hourly.value = raw.hourlyDate === today ? normalizeHourly(raw.hourly) : createEmptyHourlyBuckets();
      recomputeAggregatedFromShards();
    }
    await echoSystem.kvSetJson(STATS_KEY_V2, exportSnapshot());
  }

  async function hydrate() {
    const savedV2 = await echoSystem.kvGetJson<Partial<PersistedListeningStatsV2> | null>(STATS_KEY_V2, null);
    if (savedV2 && typeof savedV2 === 'object') {
      await importSnapshot(savedV2);
      return;
    }
    // Smoothly migrate v1 listening stats into v2 daily buckets
    const savedV1 = await echoSystem.kvGetJson<Partial<PersistedListeningStatsV2> | null>(STATS_KEY_V1, null);
    if (savedV1 && typeof savedV1 === 'object') {
      const migratedDaily: Record<string, StatBucket> = {};
      if (savedV1.todayDate && ((savedV1.todaySeconds ?? 0) > 0 || (savedV1.todayPlays ?? 0) > 0)) {
        migratedDaily[savedV1.todayDate] = {
          seconds: Number(savedV1.todaySeconds || 0),
          plays: Number(savedV1.todayPlays || 0),
        };
      }
      await importSnapshot({ ...savedV1, daily: migratedDaily });
    }
  }

  function recordSongPlay(song: Song) {
    ensureTodayFresh();
    const today = todayDate.value;
    const h = new Date().getHours();

    const prevOwnDay = ownDaily.value[today] || { seconds: 0, plays: 0 };
    ownTotalPlays.value += 1;
    ownDaily.value = {
      ...ownDaily.value,
      [today]: { seconds: prevOwnDay.seconds, plays: prevOwnDay.plays + 1 },
    };
    const monthKey = today.slice(0, 7);
    const prevOwnMonth = ownMonthly.value[monthKey] || { seconds: 0, plays: 0 };
    ownMonthly.value = pruneMonthlyBuckets({
      ...ownMonthly.value,
      [monthKey]: { seconds: prevOwnMonth.seconds, plays: prevOwnMonth.plays + 1 },
    });

    const nextHours = hourly.value.slice();
    nextHours[h] = { seconds: nextHours[h].seconds, plays: nextHours[h].plays + 1 };
    hourly.value = nextHours;

    const key = song.hash ? song.hash.toLowerCase() : song.id;
    const prevOwnSong = ownSongs.value[key];
    const album = String(song.album || '').trim() || prevOwnSong?.album || '';
    ownSongs.value[key] = {
      key,
      title: song.title,
      artist: song.artist,
      ...(album ? { album } : {}),
      coverUrl: song.coverUrl || prevOwnSong?.coverUrl || '',
      count: (prevOwnSong?.count || 0) + 1,
      lastPlayedAt: Date.now(),
    };

    const primaryArtist = song.artist.split(/[/、&,，]/)[0]?.trim();
    if (primaryArtist && primaryArtist !== '未知歌手') {
      ownArtists.value[primaryArtist] = (ownArtists.value[primaryArtist] || 0) + 1;
    }
    recomputeAggregatedFromShards();
    schedulePersist();
  }

  function addListeningDeltaSec(deltaSec: number) {
    if (!Number.isFinite(deltaSec) || deltaSec <= 0 || deltaSec > 15) return;
    ensureTodayFresh();
    const today = todayDate.value;
    const h = new Date().getHours();

    const prevOwnDay = ownDaily.value[today] || { seconds: 0, plays: 0 };
    ownTotalSeconds.value += deltaSec;
    ownDaily.value = {
      ...ownDaily.value,
      [today]: { seconds: prevOwnDay.seconds + deltaSec, plays: prevOwnDay.plays },
    };
    const monthKey = today.slice(0, 7);
    const prevOwnMonth = ownMonthly.value[monthKey] || { seconds: 0, plays: 0 };
    ownMonthly.value = pruneMonthlyBuckets({
      ...ownMonthly.value,
      [monthKey]: { seconds: prevOwnMonth.seconds + deltaSec, plays: prevOwnMonth.plays },
    });

    const nextHours = hourly.value.slice();
    nextHours[h] = { seconds: nextHours[h].seconds + deltaSec, plays: nextHours[h].plays };
    hourly.value = nextHours;

    recomputeAggregatedFromShards();
    schedulePersist();
  }

  const todayMinutes = computed(() => Math.round(todaySeconds.value / 60));

  const last7DaysSeries = computed(() => buildLast7DaysSeries(daily.value));
  const today24HourSeries = computed(() => build24HourSeries(hourly.value));

  const totalDurationLabel = computed(() => {
    const mins = Math.floor(totalSeconds.value / 60);
    if (mins < 60) return `${mins} 分鐘`;
    const hours = Math.floor(mins / 60);
    const remMin = mins % 60;
    if (hours < 24) return remMin > 0 ? `${hours} 小時 ${remMin} 分` : `${hours} 小時`;
    const days = Math.floor(hours / 24);
    const remHr = hours % 24;
    return `${days} 天 ${remHr} 小時`;
  });

  const topSongs = computed<SongPlayStat[]>(() =>
    Object.values(songs.value)
      .sort((a, b) => b.count - a.count || b.lastPlayedAt - a.lastPlayedAt)
      .slice(0, 5),
  );

  /** 年度報告輸入：own + peers 月度彙總（'YYYY-MM' -> {seconds, plays}）。 */
  const monthlyStats = computed<Record<string, MonthlyStatBucket>>(() => aggregateMonthly());

  /** 年度報告輸入：彙總歌曲（含 album，舊資料可能缺）。 */
  const annualSongs = computed<AnnualSongStatLike[]>(() =>
    Object.values(songs.value).map((s) => ({
      key: s.key,
      title: s.title,
      artist: s.artist,
      ...(s.album ? { album: s.album } : {}),
      coverUrl: s.coverUrl,
      count: s.count,
      lastPlayedAt: s.lastPlayedAt,
    })),
  );

  /** 年度報告輸入：歌手 -> 累計播放次數。 */
  const annualArtists = computed<Record<string, number>>(() => ({ ...artists.value }));

  /**
   * 統計起始日 'YYYY-MM-DD'：daily 與 monthly 中最早有紀錄者
   * （monthly 以該月 1 日計）；完全無資料時為 null。
   */
  const statsStartedAt = computed<string | null>(() => {
    let earliest: string | null = null;
    for (const [day, b] of Object.entries(daily.value)) {
      if (!DAY_KEY_RE.test(day) || !b) continue;
      if (Number(b.seconds) <= 0 && Number(b.plays) <= 0) continue;
      if (earliest === null || day < earliest) earliest = day;
    }
    for (const [month, b] of Object.entries(monthlyStats.value)) {
      if (!MONTH_KEY_RE.test(month) || !b) continue;
      if (Number(b.seconds) <= 0 && Number(b.plays) <= 0) continue;
      const first = `${month}-01`;
      if (earliest === null || first < earliest) earliest = first;
    }
    return earliest;
  });

  const topArtist = computed<{ name: string; count: number } | null>(() => {
    let bestName = '';
    let bestCount = 0;
    for (const [name, count] of Object.entries(artists.value)) {
      if (count > bestCount) {
        bestName = name;
        bestCount = count;
      }
    }
    return bestName ? { name: bestName, count: bestCount } : null;
  });

  return {
    todaySeconds,
    todayPlays,
    todayMinutes,
    totalSeconds,
    totalPlays,
    totalDurationLabel,
    daily,
    hourly,
    last7DaysSeries,
    today24HourSeries,
    topSongs,
    topArtist,
    monthlyStats,
    annualSongs,
    annualArtists,
    statsStartedAt,
    peerShards,
    hydrate,
    recordSongPlay,
    addListeningDeltaSec,
    exportOwnShard,
    mergePeerShards,
    exportSnapshot,
    importSnapshot,
  };
});
