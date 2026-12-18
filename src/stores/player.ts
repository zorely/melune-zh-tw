import { defineStore } from 'pinia';
import { computed, ref, watch } from 'vue';
import type { AudioQuality, CoverPalette, ParsedLyrics, PlayMode, SleepTimerMode, Song, SongClimaxRange, UnblockCandidate } from '@/types/music';
import {
  echoPlayer,
  type AudioStreamSpecEvent,
  type LoudnessStatsEvent,
  type NativeCatalogTrackPayload,
  type UpcomingNativeTrack,
} from '@/native/echoPlayer';
import { echoSystem, type DlnaRenderer } from '@/native/echoSystem';
import {
  cleanSongTitleAndArtist,
  getActiveKugouSessionSnapshot,
  kugouApi,
  type PersonalFmMode,
  type PersonalFmPoolId,
} from '@/services/kugou/kugouEngine';
import {
  clearCachedResolvedStream,
  buildAudioCacheKey,
  extractAvailableQualities,
  extractQualityHashesFromPrivilege,
  formatQualityShortName,
  isDirectAudioUri,
  isLanNasAudioUri,
  isLocalAudioUri,
  qualitiesUpTo,
  resolvePlayableStream,
} from '@/services/playback/urlResolver';
import {
  getSongEffectLabel,
  sanitizeSongEffectId,
  type SongEffectId,
} from '@/constants/songEffects';
import {
  classifyPlaybackError,
  decidePlaybackRecovery,
  MAX_NETWORK_RECOVERY_ATTEMPTS,
  MAX_STREAM_RECOVERY_ATTEMPTS,
  networkBackoffMs,
  type PlaybackRecoveryReason,
  type RecoveryDecision,
} from '@/services/playback/playbackRecovery';
import {
  getLocalFileUri,
  isLocalSong,
  isRemoteStreamUri,
  logLocalOfflineBlock,
  mayEnrichOnline,
  shouldPrefetchUpcoming,
} from '@/services/playback/localOfflineGuard';
import {
  formatQualityPillLabel,
  isGenericQualityTag,
  isHiResSpec,
  resolveDisplayAudioSpec,
  backfillSongSpecFromDecoded,
} from '@/services/playback/hiResBadge';
import { resolveEffectiveLocale, translateKey, type I18nKey } from '@/i18n';
import { resolveCrossfadeDecision } from '@/services/playback/crossfadePolicy';
import { fetchLyricsForSong } from '@/services/playback/krcParser';
import { convertNameText, convertToTraditional, ensureZhConvertLoaded, isZhConvertReady, zhConvertVersion } from '@/utils/zhConvert';
import { DEFAULT_APPLE_PALETTE, extractPaletteFromCoverUrl, resolveAccentForeground } from '@/services/playback/coverPalette';
import { getTrackKey } from '@/services/playback/trackUtils';
import { pluginRuntime } from '@/services/plugins/pluginRuntime';
import {
  prependSongsToPlaylistSnapshot,
  readPlaylistSnapshot,
  removeSongsFromPlaylistSnapshot,
  stampPlaylistSnapshotVersion,
} from '@/services/playback/playlistSnapshotCache';
import {
  decideQueueAdvance,
  firstPendingInsertIndex,
  isQueueInsert,
  pendingInsertIndices,
  queueInsertionIndex,
  sanitizeQueueRules,
  shouldPreserveInsertTags,
  stripQueueInsert,
  tagQueueInsert,
  DEFAULT_QUEUE_RULES,
  type QueueRulesSettings,
} from '@/services/playback/queueRules';
import { useSettingsStore } from './settings';
import { useStatsStore } from './stats';
import { useUiStore } from './ui';
import { useNetworkStore } from './network';
import { useAccountsStore } from './accounts';

const RECENT_KEY = 'player.recent.v1';
const QUEUE_KEY = 'player.queue.v1';
const FM_CONFIG_KEY = 'player.fm.config.v1';
const LOCAL_FAVORITES_KEY = 'local.favorites.v1';

export function isLocalTrackSong(song?: Partial<Song> | null): boolean {
  return isLocalSong(song);
}

export function getLocalFavoriteKey(song?: Partial<Song> | null): string {
  if (!song) return '';
  const uri = String(song.resolvedUrl || '').trim();
  if (uri && isLocalAudioUri(uri)) return `uri:${uri}`;
  const path = String(song.localFilePath || '').trim();
  if (path) return `path:${path.toLowerCase()}`;
  const h = String(song.hash || '').trim().toLowerCase();
  if (h) return `hash:${h}`;
  const id = String(song.id || '').trim().toLowerCase();
  if (id) return `id:${id}`;
  return `meta:${String(song.artist || '').trim().toLowerCase()}::${String(song.title || '').trim().toLowerCase()}`;
}

export interface FmStationSelection {
  fmid: string;
  fmtype: number;
  name: string;
  coverUrl?: string;
}

export interface LastFmSongSummary {
  title: string;
  artist: string;
  coverUrl: string;
}

interface PersistedFmConfig {
  mode: PersonalFmMode;
  poolId: PersonalFmPoolId;
  station: FmStationSelection | null;
  lastSong?: LastFmSongSummary | null;
}

interface PersistedQueue {
  queue: Song[];
  currentIndex: number;
  playMode: PlayMode;
  /** 插播佇列規則（v1.0.1）；舊存檔無此欄位時用預設。 */
  queueRules?: QueueRulesSettings;
}

export function reorderQueueWithCurrentIndex<T>(
  items: readonly T[],
  currentIdx: number,
  fromIndex: number,
  toIndex: number,
): { queue: T[]; currentIndex: number } {
  const nextQueue = [...items];
  if (
    fromIndex < 0 ||
    fromIndex >= nextQueue.length ||
    toIndex < 0 ||
    toIndex >= nextQueue.length ||
    fromIndex === toIndex
  ) {
    return { queue: nextQueue, currentIndex: currentIdx };
  }
  const [moved] = nextQueue.splice(fromIndex, 1);
  nextQueue.splice(toIndex, 0, moved);
  let nextCurrent = currentIdx;
  if (currentIdx === fromIndex) {
    nextCurrent = toIndex;
  } else if (fromIndex < currentIdx && toIndex >= currentIdx) {
    nextCurrent = currentIdx - 1;
  } else if (fromIndex > currentIdx && toIndex <= currentIdx) {
    nextCurrent = currentIdx + 1;
  }
  return { queue: nextQueue, currentIndex: nextCurrent };
}

export function buildCenteredNativeCatalogWindow<T>(
  items: readonly T[],
  currentIdx: number,
  maxSize = 1200,
): { tracks: T[]; mappedIndex: number; startOffset: number } {
  const cap = Math.max(1, Math.floor(maxSize));
  if (items.length <= cap) {
    const safeIdx = currentIdx >= 0 && currentIdx < items.length ? currentIdx : items.length > 0 ? 0 : -1;
    return { tracks: [...items], mappedIndex: safeIdx, startOffset: 0 };
  }
  const clampedCur = currentIdx >= 0 && currentIdx < items.length ? currentIdx : 0;
  const backSpan = Math.floor(cap * 0.25);
  const maxStart = Math.max(0, items.length - cap);
  const startOffset = Math.max(0, Math.min(maxStart, clampedCur - backSpan));
  const tracks = items.slice(startOffset, startOffset + cap);
  return {
    tracks,
    mappedIndex: clampedCur - startOffset,
    startOffset,
  };
}

export const usePlayerStore = defineStore('player', () => {
  const queue = ref<Song[]>([]);
  const currentIndex = ref<number>(-1);
  const playMode = ref<PlayMode>('sequence');
  /** 插播佇列規則（v1.0.1）：插入位置／播完行為／清空舊插播／忽略隨機。 */
  const queueRules = ref<QueueRulesSettings>({ ...DEFAULT_QUEUE_RULES });
  /** 待播插播數（目前曲目之後的插播條目）。 */
  const pendingInsertCount = computed(
    () => pendingInsertIndices(queue.value, currentIndex.value).length,
  );

  function isQueueInsertAt(index: number): boolean {
    return index >= 0 && index < queue.value.length && isQueueInsert(queue.value[index]);
  }

  function setQueueRules(patch: Partial<QueueRulesSettings>) {
    queueRules.value = sanitizeQueueRules({ ...queueRules.value, ...patch });
    echoSystem.haptic('selection');
    void persistQueue();
    if (trackSeq > 0) scheduleNextTrackPrefetch(trackSeq, 300);
  }
  const fmMode = ref<PersonalFmMode>('normal');
  const fmPoolId = ref<PersonalFmPoolId>(0);
  const fmStation = ref<FmStationSelection | null>(null);
  const lastFmSong = ref<LastFmSongSummary | null>(null);
  const activeFmMode = ref<PersonalFmMode | ''>('');
  const activeFmPoolId = ref<PersonalFmPoolId | -1>(-1);
  const activeFmStationId = ref<string>('');
  const isPlaying = ref(false);
  const isBuffering = ref(false);
  const isResolving = ref(false);
  const isResolvingSlow = ref(false);
  const isBufferingSlow = ref(false);
  const playbackStalledReason = ref<'offline' | 'timeout' | 'error' | ''>('');
  const currentTimeMs = ref(0);
  const durationMs = ref(0);
  const audioEnergy = ref(0);
  const audioSpectrum = ref<number[]>(Array.from({ length: 16 }, () => 0));
  const playbackSpeed = ref<number>(1);
  /** Pitch shift ratio independent of speed (v2.6); 1 = original pitch. */
  const pitchRatio = ref<number>(1);
  /** Active DLNA cast target (v2.6); null = local playback. */
  const dlnaCasting = ref<{ rendererId: string; rendererName: string } | null>(null);
  /** Renderer position mapped back to local track time (CUE offset removed). */
  const dlnaPositionMs = ref<number>(0);
  const dlnaDurationMs = ref<number>(0);
  const sourceTag = ref('');
  const availableQualities = ref<AudioQuality[]>([]);
  const activeStreamQuality = ref<AudioQuality | null>(null);
  const qualityCapReason = ref('');
  const activeSongEffectId = ref<SongEffectId>('off');
  const activeSongEffectLabel = ref<string>('');
  const songEffectSwitching = ref<boolean>(false);
  const songEffectSlow = ref<boolean>(false);
  const songEffectFallbackForCurrent = ref<boolean>(false);
  const palette = ref<CoverPalette>(DEFAULT_APPLE_PALETTE);

  // Raw lyrics exactly as fetched (usually Simplified). The exported
  // `lyrics` computed below optionally converts them to Taiwan Traditional.
  const rawLyrics = ref<ParsedLyrics>({
    lines: [],
    hasWordTiming: false,
    hasTranslation: false,
    source: 'none',
  });
  const lyricsLoading = ref(false);

  const recentPlays = ref<Song[]>([]);
  const localFavorites = ref<Song[]>([]);
  const localFavoriteKeys = computed<Set<string>>(() => {
    const out = new Set<string>();
    for (const s of localFavorites.value) {
      const k = getLocalFavoriteKey(s);
      if (k) out.add(k);
    }
    return out;
  });
  const favoriteHashes = ref<Set<string>>(new Set());
  const favoriteFileIds = ref<Map<string, number>>(new Map());
  const favoriteListId = ref<string>('');
  const favoriteGlobalId = ref<string>('');

  // Sleep timer & bedtime comfort state (wall-clock deadline + native Android service backup — zero drift in Doze/background)
  const sleepTimerMode = ref<SleepTimerMode>('off');
  const sleepRemainingSec = ref<number>(0);
  const sleepGuardActive = ref(false);
  let sleepDeadlineAtMs = 0;
  let sleepInterval: ReturnType<typeof setInterval> | null = null;
  let sleepVisibilityBound = false;

  // Real-time ITU-R BS.1770 loudness telemetry streamed from PureToneDspAudioProcessor / Rust DSP
  const loudnessTelemetry = ref<LoudnessStatsEvent>({
    measuredLufs: -11,
    targetLufs: -11,
    appliedGainDb: 0,
    integratedLufs: -70,
    levelingEnabled: false,
  });

  // Honest real-time Symphonia decoded audio stream specification (codec, sampleRate, bitDepth, bitrateKbps)
  const activeAudioSpec = ref<AudioStreamSpecEvent | null>(null);

  // High-frequency monotonic sub-millisecond interpolation anchor for 120Hz KRC karaoke
  const lastSampleTimeMs = ref(0);
  const lastSampleAt = ref(0);
  const monotonicNow = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());

  let trackSeq = 0;
  let fmSwitchSeq = 0;
  let songEffectOpSeq = 0;
  let songEffectSlowTimer: ReturnType<typeof setTimeout> | null = null;
  let resolvingSlowTimer: ReturnType<typeof setTimeout> | null = null;
  let bufferingSlowTimer: ReturnType<typeof setTimeout> | null = null;
  let listenersBound = false;

  function clearSongEffectTimers() {
    if (songEffectSlowTimer !== null) {
      clearTimeout(songEffectSlowTimer);
      songEffectSlowTimer = null;
    }
  }

  function clearResolvingSlowTimer() {
    if (resolvingSlowTimer !== null) {
      clearTimeout(resolvingSlowTimer);
      resolvingSlowTimer = null;
    }
    isResolvingSlow.value = false;
  }

  function armResolvingSlowTimer(expectedSeq: number) {
    clearResolvingSlowTimer();
    resolvingSlowTimer = setTimeout(() => {
      resolvingSlowTimer = null;
      if (expectedSeq === trackSeq && isResolving.value) {
        isResolvingSlow.value = true;
      }
    }, 2500);
  }

  function clearBufferingSlowTimer() {
    if (bufferingSlowTimer !== null) {
      clearTimeout(bufferingSlowTimer);
      bufferingSlowTimer = null;
    }
    isBufferingSlow.value = false;
  }

  function armBufferingSlowTimer(expectedSeq: number) {
    clearBufferingSlowTimer();
    bufferingSlowTimer = setTimeout(() => {
      bufferingSlowTimer = null;
      if (expectedSeq === trackSeq && isBuffering.value && !isResolving.value) {
        isBufferingSlow.value = true;
      }
    }, 2500);
  }
  let notifPromptedThisSession = false;
  let prefetchTimer: ReturnType<typeof setTimeout> | null = null;
  let shuffleNextIndexCache = -1;
  const shuffleNextIndexRef = ref(-1);
  function setShuffleNextIndex(idx: number) {
    shuffleNextIndexCache = idx;
    shuffleNextIndexRef.value = idx;
  }
  let lastLiveLyricSent = '';
  let lastDesktopLyricKey = '';
  let lastStatSampleAt = 0;
  let activeTrackCacheKey = '';
  let activeTrackIsUnblocked = false;
  let activeSongEffectUrl = '';
  let lastOriginalSourceTag = '';
  const upcomingTrackMeta = new Map<
    number,
    {
      sourceTag: string;
      quality: AudioQuality;
      availableQualities?: AudioQuality[];
      qualityCapReason?: string;
      effectId: SongEffectId;
      effectLabel: string;
      effectUrl: string;
      effectFallback: boolean;
    }
  >();
  let recoveryAttemptsForCurrentTrack = 0;
  let lastRecoveryLoadError = '';
  let recoveryInFlight = false;
  let needsRecoveryResumeOnPlay = false;
  let pendingSeekTargetMs = -1;
  let pendingSeekGuardUntil = 0;
  let lastHandledEndedSeq = -1;
  let autoSkipStreak = 0;
  const MAX_AUTO_SKIP_STREAK = 5;
  let reconcileInFlight = false;
  let dlnaPollTimer: ReturnType<typeof setInterval> | null = null;
  let dlnaResumePlaying = false;
  let dlnaCueOffsetMs = 0;
  let dlnaLocalLoadedSongKey = '';
  let dlnaEndAdvanceArmed = false;
  let nativeCatalogSyncTimer: ReturnType<typeof setTimeout> | null = null;
  let nativeCatalogOffset = 0;

  function toNativeCatalogIndex(fullIdx: number): number {
    if (fullIdx < 0) return -1;
    const rel = fullIdx - nativeCatalogOffset;
    return rel >= 0 ? rel : fullIdx;
  }

  function fromNativeCatalogIndex(nativeIdx: number): number {
    if (nativeIdx < 0) return -1;
    const full = nativeIdx + nativeCatalogOffset;
    return full >= 0 && full < queue.value.length ? full : -1;
  }

  const settingsStore = useSettingsStore();
  const statsStore = useStatsStore();

  const lyrics = computed<ParsedLyrics>(() => {
    const raw = rawLyrics.value;
    if (!settingsStore.lyricsToTraditional || raw.lines.length === 0) return raw;
    // Track dictionary readiness so this recomputes once the lazy
    // OpenCC chunk arrives; until then show the original text.
    void zhConvertVersion.value;
    if (!isZhConvertReady()) {
      void ensureZhConvertLoaded();
      return raw;
    }
    return {
      ...raw,
      lines: raw.lines.map((line) => ({
        ...line,
        text: convertToTraditional(line.text),
        translation: line.translation ? convertToTraditional(line.translation) : line.translation,
        // romanization is phonetic (pinyin/romaji): never converted
        words: line.words
          ? line.words.map((word) => ({ ...word, text: convertToTraditional(word.text) }))
          : line.words,
      })),
    };
  });
  const accountsStore = useAccountsStore();

  const currentSong = computed<Song | null>(() => {
    if (currentIndex.value < 0 || currentIndex.value >= queue.value.length) return null;
    return queue.value[currentIndex.value] || null;
  });

  // Display-layer title/artist/album: Simplified Chinese tags render as
  // Traditional character shapes only (s2t, no phrase conversion) in zh-TW
  // UI (无答案/林家谦 -> 無答案/林家謙, but 曾比特 stays 曾比特); English
  // and other locales pass through. Stored song/tag never mutated.
  const displayTextOf = (text: string | undefined): string => {
    void zhConvertVersion.value;
    return convertNameText(text || '', resolveEffectiveLocale(settingsStore.locale));
  };
  const currentDisplayTitle = computed(() => displayTextOf(currentSong.value?.title));
  const currentDisplayArtist = computed(() => displayTextOf(currentSong.value?.artist));
  const currentDisplayAlbum = computed(() => displayTextOf(currentSong.value?.album));

  // Actual-spec display: file metadata (song.codec/bitDepth/sampleRate/
  // bitrateKbps from the scanner/probe) wins over the decoded-stream spec,
  // whose bit depth is decoder output depth (often 16-bit) and must not
  // overwrite a 24-bit file. See resolveDisplayAudioSpec.
  const displayAudioSpec = computed(() =>
    resolveDisplayAudioSpec(currentSong.value, activeAudioSpec.value, {
      isLocal: isLocalSong(currentSong.value),
    }),
  );

  // Playback-page quality pill: generic tags ("本地無損 ALAC", "無損 FLAC",
  // "Hi-Res"…) become the actual encoding/spec ("ALAC 24 Bit 48 kHz",
  // "AAC 256 kbps 48 kHz") once a real spec is known — file spec only,
  // never the output container (v2.6.1; diagnostics live in the audio
  // sheet / signal-path panel). Special tags (song effects, trial
  // clips, unblock sources) pass through unchanged.
  const displaySourceTag = computed(() => {
    const tag = sourceTag.value;
    if (!isGenericQualityTag(tag)) return tag;
    const label = formatQualityPillLabel(
      displayAudioSpec.value,
      resolveEffectiveLocale(settingsStore.locale),
    );
    return label || tag;
  });

  // v2.6.2: playback surfaces show badges only, never spec text. Only
  // genuinely special source tags (song effects, trial clips, unblock
  // sources) may appear beside the title / in the progress row; generic
  // quality tags and spec labels are suppressed there (spec details
  // live in the signal-path panel / audio sheet).
  const specialSourceTag = computed(() => {
    const tag = sourceTag.value;
    return tag && !isGenericQualityTag(tag) ? tag : '';
  });

  /** Exact next track that `next()` will advance to (honors Shuffle cache, Repeat-One, and Sequence). */
  const upcomingNextSong = computed<Song | null>(() => {
    const len = queue.value.length;
    if (len <= 1 || currentIndex.value < 0) return null;
    if (playMode.value === 'repeat-one') {
      return queue.value[currentIndex.value] || null;
    }
    if (playMode.value === 'shuffle') {
      if (queueRules.value.ignoreShuffle) {
        const pending = firstPendingInsertIndex(queue.value, currentIndex.value);
        if (pending >= 0) return queue.value[pending] || null;
      }
      const cached = shuffleNextIndexRef.value;
      if (cached >= 0 && cached < len && cached !== currentIndex.value) {
        return queue.value[cached] || null;
      }
      // Deterministically pre-pick and cache the next shuffle track so swipe preview matches `next()` 100%!
      const nextIdx = pickUpcomingIndex();
      return nextIdx >= 0 ? queue.value[nextIdx] || null : null;
    }
    return queue.value[(currentIndex.value + 1) % len] || null;
  });

  const fmSummaryLabel = computed(() => {
    if (fmMode.value === 'radio') {
      return fmStation.value?.name || '風格電台';
    }
    const modeName =
      fmMode.value === 'small' ? '小眾 Radio' : fmMode.value === 'peak' ? '速覽 Radio' : '收藏 Radio';
    const poolName = fmPoolId.value === 1 ? '風格' : fmPoolId.value === 2 ? '探索' : '口味';
    return `${modeName} · ${poolName}`;
  });

  async function persistFmConfig() {
    await echoSystem.kvSetJson(FM_CONFIG_KEY, {
      mode: fmMode.value,
      poolId: fmPoolId.value,
      station: fmStation.value,
      lastSong: lastFmSong.value,
    });
  }

  function recordLastFmSong(song: Song | null) {
    if (!song?.coverUrl) return;
    const prev = lastFmSong.value;
    if (prev && prev.coverUrl === song.coverUrl && prev.title === song.title && prev.artist === song.artist) {
      return;
    }
    lastFmSong.value = {
      title: song.title || '',
      artist: song.artist || '',
      coverUrl: song.coverUrl,
    };
    void persistFmConfig();
  }

  function setPersonalFmPreferences(partial: {
    mode?: PersonalFmMode;
    poolId?: PersonalFmPoolId;
    station?: PersistedFmConfig['station'];
  }) {
    if (partial.mode) fmMode.value = partial.mode;
    if (partial.poolId !== undefined) fmPoolId.value = partial.poolId;
    if (partial.station !== undefined) fmStation.value = partial.station;
    void persistFmConfig();
  }

  async function fetchFmBatch(action: 'play' | 'garbage' = 'play'): Promise<Song[]> {
    if (fmMode.value === 'radio' && fmStation.value?.fmid) {
      return kugouApi.getFmStationSongs(fmStation.value.fmid, fmStation.value.fmtype || 2, 20);
    }
    const apiMode: 'normal' | 'small' | 'peak' =
      fmMode.value === 'small' ? 'small' : fmMode.value === 'peak' ? 'peak' : 'normal';
    const cur = currentSong.value;
    return kugouApi.getPersonalFm({
      mode: apiMode,
      songPoolId: fmPoolId.value,
      action,
      hash: action === 'garbage' ? cur?.hash : undefined,
      songid: action === 'garbage' && cur?.mixSongId ? String(cur.mixSongId) : undefined,
    });
  }

  async function fetchFmBatchResilient(action: 'play' | 'garbage' = 'play', maxRetries = 2): Promise<Song[]> {
    for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
      try {
        const list = await fetchFmBatch(action);
        if (list.length > 0) return list;
      } catch {
        // retry with backoff below
      }
      if (attempt < maxRetries) {
        await new Promise((r) => setTimeout(r, 1200 * (attempt + 1)));
      }
    }
    return [];
  }

  function songToNativeCatalogTrack(song: Song): NativeCatalogTrackPayload {
    return {
      id: song.id,
      hash: song.hash || '',
      hash320: song.hash320 || '',
      hashFlac: song.hashFlac || '',
      hashHigh: song.hashHigh || '',
      title: song.title || '未知歌曲',
      artist: song.artist || '未知歌手',
      album: song.album || '',
      coverUrl: song.coverUrl || '',
      durationMs: Math.max(0, Math.round((song.duration || 0) * 1000)),
      albumId: song.albumId || '',
      mixSongId: song.mixSongId || 0,
      resolvedUrl: song.resolvedUrl || '',
      cueStartMs:
        typeof song.cueStartMs === 'number' && Number.isFinite(song.cueStartMs) && song.cueStartMs >= 0
          ? Math.round(song.cueStartMs)
          : undefined,
      cueEndMs:
        typeof song.cueEndMs === 'number' && Number.isFinite(song.cueEndMs) && song.cueEndMs > 0
          ? Math.round(song.cueEndMs)
          : undefined,
      cueTrackNumber:
        typeof song.cueTrackNumber === 'number' && song.cueTrackNumber > 0
          ? Math.round(song.cueTrackNumber)
          : undefined,
    };
  }

  function nativeCatalogTrackToSong(raw: NativeCatalogTrackPayload): Song {
    const cleaned = cleanSongTitleAndArtist(raw.title || '未知歌曲', raw.artist || '未知歌手');
    return {
      id: raw.id || raw.hash,
      hash: raw.hash || '',
      hash320: raw.hash320 || undefined,
      hashFlac: raw.hashFlac || undefined,
      hashHigh: raw.hashHigh || undefined,
      title: cleaned.title,
      artist: cleaned.artist,
      album: raw.album || '',
      coverUrl: raw.coverUrl || '',
      duration: Math.max(0, Math.round((raw.durationMs || 0) / 1000)),
      albumId: raw.albumId || undefined,
      mixSongId: raw.mixSongId || undefined,
      cueStartMs:
        typeof raw.cueStartMs === 'number' && Number.isFinite(raw.cueStartMs) && raw.cueStartMs >= 0
          ? Math.round(raw.cueStartMs)
          : undefined,
      cueEndMs:
        typeof raw.cueEndMs === 'number' && Number.isFinite(raw.cueEndMs) && raw.cueEndMs > 0
          ? Math.round(raw.cueEndMs)
          : undefined,
      cueTrackNumber:
        typeof raw.cueTrackNumber === 'number' && raw.cueTrackNumber > 0
          ? Math.round(raw.cueTrackNumber)
          : undefined,
    };
  }

  let cachedCloudFavoritesForCar: Song[] = [];
  let cachedLocalTracksForCar: Song[] = [];

  function syncCarBrowseCollections(favoritesOverride?: Song[], localOverride?: Song[]) {
    if (Array.isArray(favoritesOverride)) {
      cachedCloudFavoritesForCar = favoritesOverride.slice(0, 260);
    }
    if (Array.isArray(localOverride)) {
      cachedLocalTracksForCar = localOverride.slice(0, 260);
    }
    const mergedFavs: Song[] = [];
    const seen = new Set<string>();
    for (const s of [...localFavorites.value, ...cachedCloudFavoritesForCar]) {
      const key = (s.hash || s.id || `${s.title}|${s.artist}`).toLowerCase();
      if (!key || seen.has(key)) continue;
      seen.add(key);
      mergedFavs.push(s);
      if (mergedFavs.length >= 260) break;
    }
    const favPayload = mergedFavs.map(songToNativeCatalogTrack);
    const localPayload = cachedLocalTracksForCar.map(songToNativeCatalogTrack);
    void echoPlayer.syncCarBrowseCollections?.(favPayload, localPayload);
  }

  function syncNativeContextAndCatalog(immediate = false) {
    const pushNow = () => {
      nativeCatalogSyncTimer = null;
      const sess = getActiveKugouSessionSnapshot();
      const activeAcc = accountsStore.activeAccount;
      const effectiveFmMode = activeFmMode.value || fmMode.value;
      const effectiveFmPoolId = activeFmPoolId.value >= 0 ? activeFmPoolId.value : fmPoolId.value;
      const effectiveFmStationId =
        effectiveFmMode === 'radio' ? activeFmStationId.value || fmStation.value?.fmid || '' : fmStation.value?.fmid || '';
      void echoPlayer.syncNativePlaybackContext({
        dfid: sess.dfid,
        mid: sess.mid,
        userid: sess.userid || activeAcc?.userid || '',
        token: sess.token || activeAcc?.token || '',
        vipToken: sess.vipToken || activeAcc?.vipToken || '',
        vipType: activeAcc?.vipType || 0,
        quality: settingsStore.quality,
        fmMode: effectiveFmMode,
        fmPoolId: effectiveFmPoolId,
        fmStationId: effectiveFmStationId,
        fmStationType: fmStation.value?.fmtype || 2,
      });
      const win = buildCenteredNativeCatalogWindow(queue.value, currentIndex.value, 1200);
      nativeCatalogOffset = win.startOffset;
      const catalog = win.tracks.map(songToNativeCatalogTrack);
      void echoPlayer.syncFullQueueCatalog(catalog, win.mappedIndex);
    };
    if (nativeCatalogSyncTimer !== null) {
      clearTimeout(nativeCatalogSyncTimer);
      nativeCatalogSyncTimer = null;
    }
    if (immediate) {
      pushNow();
    } else {
      nativeCatalogSyncTimer = setTimeout(pushNow, 150);
    }
  }

  async function reconcileNativeStateFromService(forcePrefetch = false) {
    if (reconcileInFlight) return;
    reconcileInFlight = true;
    try {
      const snap = await echoPlayer.getState().catch(() => null);
      if (!snap) return;

      if (snap.hasNativeAppendedFmTracks) {
        const appended = await echoPlayer.drainNativeAppendedFmTracks();
        if (appended.length > 0) {
          const existingIds = new Set(queue.value.map((s) => s.id));
          const freshSongs = appended
            .map(nativeCatalogTrackToSong)
            .filter((s) => s.id && !existingIds.has(s.id));
          if (freshSongs.length > 0) {
            queue.value.push(...freshSongs);
            void persistQueue();
          }
        }
      }

      if (snap.trackSeq > trackSeq) {
        trackSeq = snap.trackSeq;
        let matchedIdx = -1;
        if (snap.currentSongId) {
          matchedIdx = queue.value.findIndex((s) => s.id === snap.currentSongId);
        }
        if (
          matchedIdx < 0 &&
          typeof snap.currentQueueIndex === 'number' &&
          snap.currentQueueIndex >= 0
        ) {
          matchedIdx = fromNativeCatalogIndex(snap.currentQueueIndex);
        }
        if (matchedIdx >= 0 && matchedIdx !== currentIndex.value) {
          currentIndex.value = matchedIdx;
        }
        isPlaying.value = snap.isPlaying;
        isBuffering.value = snap.isBuffering;
        currentTimeMs.value = snap.currentTimeMs;
        if (snap.durationMs > 0) durationMs.value = snap.durationMs;
        lastSampleTimeMs.value = snap.currentTimeMs;
        lastSampleAt.value = monotonicNow();
        recoveryAttemptsForCurrentTrack = 0;
        needsRecoveryResumeOnPlay = false;
        playbackStalledReason.value = '';
        autoSkipStreak = 0;

        const song = currentSong.value;
        if (song) {
          if (!snap.durationMs) durationMs.value = (song.duration || 0) * 1000;
          void refreshCoverPalette(song);
          void loadLyrics(song);
          pushRecent(song);
          statsStore.recordSongPlay(song);
          void persistQueue();
          void echoPlayer.setFavoriteState(isCurrentFavorite.value);
        }
        syncNativeContextAndCatalog(true);
        if (snap.isPlaying) {
          scheduleNextTrackPrefetch(trackSeq, 0);
        }
        return;
      }

      isPlaying.value = snap.isPlaying;
      isBuffering.value = snap.isBuffering;
      if (snap.currentTimeMs > 0) {
        currentTimeMs.value = snap.currentTimeMs;
        lastSampleTimeMs.value = snap.currentTimeMs;
        lastSampleAt.value = monotonicNow();
      }
      if (snap.durationMs > 0) durationMs.value = snap.durationMs;
      if (forcePrefetch && snap.isPlaying && currentSong.value && trackSeq > 0) {
        scheduleNextTrackPrefetch(trackSeq, 0);
      }
    } finally {
      reconcileInFlight = false;
    }
  }

  function isSongFavorite(song?: Partial<Song> | null): boolean {
    if (!song) return false;
    if (isLocalTrackSong(song)) {
      const lk = getLocalFavoriteKey(song);
      return Boolean(lk && localFavoriteKeys.value.has(lk));
    }
    const h = song.hash?.toLowerCase();
    return Boolean(h && favoriteHashes.value.has(h));
  }

  const isCurrentFavorite = computed(() => isSongFavorite(currentSong.value));

  const sleepTimerBadge = computed(() => {
    if (sleepTimerMode.value === 'off') return '';
    if (sleepTimerMode.value === 'track') return '本曲後停';
    const sec = Math.max(0, sleepRemainingSec.value);
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    return `${m}:${String(s).padStart(2, '0')}`;
  });

  function applyPaletteToCss(p: CoverPalette) {
    if (typeof document === 'undefined') return;
    const root = document.documentElement;
    const mode = settingsStore.accentMode;
    let lightHex = p.accentLight;
    let darkHex = p.accentDark;
    if (mode === 'classic-red') {
      lightHex = '#fa2d48';
      darkHex = '#ff4d6d';
    } else if (mode === 'apple-red') {
      lightHex = DEFAULT_APPLE_PALETTE.accentLight;
      darkHex = DEFAULT_APPLE_PALETTE.accentDark;
    }
    root.style.setProperty('--accent-light', lightHex);
    root.style.setProperty('--accent-dark', darkHex);
    root.style.setProperty('--accent-fg-light', resolveAccentForeground(lightHex));
    root.style.setProperty('--accent-fg-dark', resolveAccentForeground(darkHex));
    root.style.setProperty('--fluid-1', p.fluidColors[0]);
    root.style.setProperty('--fluid-2', p.fluidColors[1]);
    root.style.setProperty('--fluid-3', p.fluidColors[2]);
    root.style.setProperty('--fluid-4', p.fluidColors[3]);
  }

  // Shared Chorus / Climax range for both Desktop & Mobile scrubbers
  const climaxRange = ref<SongClimaxRange | null>(null);
  let climaxSeq = 0;
  let climaxRetryTimer: ReturnType<typeof setTimeout> | null = null;

  function clearClimaxTimer() {
    if (climaxRetryTimer) {
      clearTimeout(climaxRetryTimer);
      climaxRetryTimer = null;
    }
  }

  async function tryAcousticClimaxFallback(seq: number): Promise<boolean> {
    if (typeof echoPlayer?.getTrackAcousticProfile !== 'function') return false;
    const profile = await echoPlayer.getTrackAcousticProfile().catch(() => null);
    if (seq !== climaxSeq) return true;
    if (
      profile?.found &&
      Number.isFinite(profile.climaxStartMs) &&
      Number.isFinite(profile.climaxEndMs) &&
      Number(profile.climaxEndMs) > Number(profile.climaxStartMs) + 5000
    ) {
      climaxRange.value = {
        startMs: Number(profile.climaxStartMs),
        endMs: Number(profile.climaxEndMs),
      };
      return true;
    }
    return false;
  }

  function estimateChorusRangeFromLyrics(
    lines: Array<{ startMs: number; text: string }>,
    durMs: number,
  ): SongClimaxRange | null {
    const safeDur = Math.max(0, Math.round(durMs));
    if (safeDur < 45_000) return null;

    // 1. Detect repeated chorus hook lines inside 18%..82% of the song
    if (Array.isArray(lines) && lines.length >= 6) {
      const normalizeLine = (txt: string) =>
        String(txt || '')
          .toLowerCase()
          .replace(/[\s\p{P}\p{S}]+/gu, '')
          .trim();
      const seen = new Map<string, number[]>();
      const minStart = Math.round(safeDur * 0.16);
      const maxStart = Math.round(safeDur * 0.84);
      for (const ln of lines) {
        if (!Number.isFinite(ln.startMs) || ln.startMs < minStart || ln.startMs > maxStart) continue;
        const norm = normalizeLine(ln.text);
        if (norm.length < 4) continue;
        const list = seen.get(norm) || [];
        list.push(ln.startMs);
        seen.set(norm, list);
      }
      let bestStart = -1;
      for (const timestamps of seen.values()) {
        if (timestamps.length >= 2 && timestamps[timestamps.length - 1] - timestamps[0] >= 18_000) {
          const candidate = timestamps[0];
          if (bestStart < 0 || candidate < bestStart) {
            bestStart = candidate;
          }
        }
      }
      if (bestStart >= minStart) {
        const span = Math.min(40_000, Math.max(22_000, Math.round(safeDur * 0.18)));
        const endMs = Math.min(safeDur - 4000, bestStart + span);
        if (endMs > bestStart + 8000) {
          return { startMs: bestStart, endMs };
        }
      }
    }

    // 2. Golden chorus window fallback (30%–48%) for classic/foreign tracks >= 90s
    if (safeDur >= 90_000) {
      const startMs = Math.round(safeDur * 0.30);
      const endMs = Math.min(safeDur - 5000, Math.round(safeDur * 0.48));
      if (endMs > startMs + 10_000) {
        return { startMs, endMs };
      }
    }
    return null;
  }

  function applyLyricOrGoldenClimaxFallback(song: Song | null, seq: number): boolean {
    if (!song || seq !== climaxSeq || climaxRange.value) return false;
    const durMs = durationMs.value || (song.duration ? song.duration * 1000 : 0);
    const est = estimateChorusRangeFromLyrics(lyrics.value.lines, durMs);
    if (est) {
      climaxRange.value = est;
      return true;
    }
    return false;
  }

  async function refreshSongClimax(song: Song | null) {
    clearClimaxTimer();
    const seq = ++climaxSeq;
    climaxRange.value = null;
    if (!song) return;
    const durMs = durationMs.value || (song.duration ? song.duration * 1000 : 0);
    // Local offline: never query KuGou climax for a local file, even if it
    // carries a matched hash; fall through to the local acoustic probe.
    const hash = song.hash && !isLocalSong(song) ? String(song.hash) : '';
    const clx = hash ? await kugouApi.getSongClimax(hash, durMs).catch(() => null) : null;
    if (seq !== climaxSeq) return;
    if (clx && clx.endMs > clx.startMs + 2000) {
      climaxRange.value = clx;
      return;
    }
    const foundNative = await tryAcousticClimaxFallback(seq);
    if (!foundNative && seq === climaxSeq) {
      applyLyricOrGoldenClimaxFallback(song, seq);
      climaxRetryTimer = setTimeout(() => {
        climaxRetryTimer = null;
        if (seq === climaxSeq) {
          void tryAcousticClimaxFallback(seq).then((ok) => {
            if (!ok) applyLyricOrGoldenClimaxFallback(song, seq);
          });
        }
      }, 1800);
    }
  }

  function jumpToClimax(): boolean {
    let clx = climaxRange.value;
    if (!clx && currentSong.value) {
      applyLyricOrGoldenClimaxFallback(currentSong.value, climaxSeq);
      clx = climaxRange.value;
    }
    if (!clx) return false;
    echoSystem.haptic('medium');
    void seek(clx.startMs, { autoResume: true });
    return true;
  }

  watch(
    () => [currentSong.value?.id, currentSong.value?.hash] as const,
    () => {
      void refreshSongClimax(currentSong.value);
    },
    { immediate: true },
  );

  watch(
    () => lyrics.value.lines.length,
    () => {
      if (currentSong.value && !climaxRange.value) {
        applyLyricOrGoldenClimaxFallback(currentSong.value, climaxSeq);
      }
    },
  );

  watch([palette, () => settingsStore.accentMode], ([p]) => applyPaletteToCss(p), { immediate: true });

  watch(
    () => settingsStore.spectrumBarsEnabled,
    (enabled) => {
      void echoPlayer.setSpectrumTapEnabled?.(enabled);
      if (!enabled) {
        audioSpectrum.value = Array.from({ length: 16 }, () => 0);
      }
    },
  );
  watch(isCurrentFavorite, (fav) => {
    void echoPlayer.setFavoriteState(fav);
  });
  watch(playMode, (mode) => {
    void echoPlayer.setPlayModeState(mode);
    syncNativeContextAndCatalog();
  });
  watch([fmMode, fmPoolId, fmStation, () => settingsStore.quality], () => {
    syncNativeContextAndCatalog();
  });

  const QUALITY_RANK_MAP: Record<AudioQuality, number> = {
    '128': 1,
    '320': 2,
    flac: 3,
    high: 4,
  };

  function inferQualityFromAudioSpec(spec: AudioStreamSpecEvent): { quality: AudioQuality; label: string } | null {
    const codec = String(spec?.codec || '').trim().toUpperCase();
    if (!codec) return null;
    if (codec.startsWith('DSD')) {
      return { quality: 'high', label: codec };
    }
    const isLossless = codec === 'FLAC' || codec === 'ALAC' || codec === 'WAV' || codec === 'PCM';
    if (isLossless) {
      // Hi-Res only for actual >=24-bit lossless; sample rate / bitrate
      // alone (e.g. 16-bit/96kHz) must not claim Hi-Res.
      if (isHiResSpec(spec)) {
        return { quality: 'high', label: 'Hi-Res' };
      }
      return { quality: 'flac', label: codec === 'FLAC' ? '無損 FLAC' : `無損 ${codec}` };
    }
    if ((spec.bitrateKbps || 0) >= 256) {
      return { quality: '320', label: codec === 'OGG' || codec === 'OPUS' ? `${codec} 320k` : '高品 320k' };
    }
    if ((spec.bitrateKbps || 0) > 0) {
      return { quality: '128', label: codec === 'OGG' || codec === 'OPUS' ? `${codec} 128k` : '標準 128k' };
    }
    return null;
  }

  function isPlainOfficialQualityTag(tag: string): boolean {
    const clean = String(tag || '').trim();
    return (
      !clean ||
      /^(?:Hi-Res|无损\s*(?:FLAC|WAV|ALAC|PCM)|無損\s*(?:FLAC|WAV|ALAC|PCM)|高品\s*320k|标准\s*128k|標準\s*128k|OGG\s*(?:128|320)k|OPUS\s*(?:128|320)k)$/i.test(
        clean,
      )
    );
  }

  let qualitySwitchSuppressWatch = false;

  function triggerLiveQualityReload(nextQ: AudioQuality) {
    const song = currentSong.value;
    if (!song || trackSeq <= 0 || isResolving.value) return;
    if (activeSongEffectId.value !== 'off') {
      useUiStore().showToast(`已設為優先${formatQualityShortName(nextQ)}（切回原聲後生效）`);
      return;
    }
    clearCachedResolvedStream(song);
    const resumePos = currentTimeMs.value;
    const keepPlaying = isPlaying.value;
    void loadAndPlayCurrent(keepPlaying, undefined, {
      startPositionMs: resumePos,
      bypassCache: true,
      overrideQuality: nextQ,
      isRecovery: true,
    }).then((ok) => {
      if (!ok) return;
      const actualQ = activeStreamQuality.value || nextQ;
      const actualRank = QUALITY_RANK_MAP[actualQ] || 1;
      const targetRank = QUALITY_RANK_MAP[nextQ] || 1;
      if (actualRank < targetRank) {
        useUiStore().showToast(
          qualityCapReason.value ||
            `偏好已設為${formatQualityShortName(nextQ)}，當前實播${sourceTag.value || formatQualityShortName(actualQ)}`,
          3400,
        );
      } else {
        useUiStore().showToast(`已切換音質：${sourceTag.value || formatQualityShortName(nextQ)}`);
      }
    });
  }

  function selectQualityForCurrentTrack(nextQ: AudioQuality) {
    const avail = availableQualities.value;
    if (currentSong.value && avail.length > 0 && !avail.includes(nextQ)) {
      useUiStore().showToast(
        qualityCapReason.value || `當前曲目/音源不支援${formatQualityShortName(nextQ)}`,
        2600,
      );
      return false;
    }
    const prevQ = settingsStore.quality;
    if (prevQ !== nextQ) {
      qualitySwitchSuppressWatch = true;
      settingsStore.quality = nextQ;
      qualitySwitchSuppressWatch = false;
      triggerLiveQualityReload(nextQ);
      return true;
    }
    // Same preference tapped while actual stream is lower -> force re-resolve for current track!
    if (currentSong.value && activeStreamQuality.value && activeStreamQuality.value !== nextQ) {
      triggerLiveQualityReload(nextQ);
      return true;
    }
    return true;
  }

  // Live quality switching: reload active track in-place at exact playback position
  watch(
    () => settingsStore.quality,
    (nextQ, prevQ) => {
      if (qualitySwitchSuppressWatch || !prevQ || nextQ === prevQ) return;
      triggerLiveQualityReload(nextQ);
    },
  );

  let persistQueueTimer: ReturnType<typeof setTimeout> | null = null;

  async function flushPersistQueueNow() {
    // Persist up to 200 items centered around currentIndex for fast startup
    const total = queue.value.length;
    if (total <= 200) {
      await echoSystem.kvSetJson(QUEUE_KEY, {
        queue: queue.value,
        currentIndex: currentIndex.value,
        playMode: playMode.value,
        queueRules: queueRules.value,
      });
      return;
    }
    const start = Math.max(0, currentIndex.value - 50);
    const sliced = queue.value.slice(start, start + 200);
    await echoSystem.kvSetJson(QUEUE_KEY, {
      queue: sliced,
      currentIndex: Math.max(0, currentIndex.value - start),
      playMode: playMode.value,
      queueRules: queueRules.value,
    });
  }

  function persistQueue(): Promise<void> {
    if (persistQueueTimer) {
      clearTimeout(persistQueueTimer);
    }
    persistQueueTimer = setTimeout(() => {
      persistQueueTimer = null;
      void flushPersistQueueNow();
    }, 320);
    return Promise.resolve();
  }

  function pushRecent(song: Song) {
    const cleaned = cleanSongTitleAndArtist(song.title, song.artist);
    const clean: Song = stripQueueInsert({
      ...song,
      title: cleaned.title,
      artist: cleaned.artist,
    });
    const filtered = recentPlays.value.filter((s) => s.id !== clean.id && s.hash !== clean.hash);
    recentPlays.value = [clean, ...filtered].slice(0, 120);
    void echoSystem.kvSetJson(RECENT_KEY, recentPlays.value);
  }

  function clearRecentPlays() {
    recentPlays.value = [];
    void echoSystem.kvSetJson(RECENT_KEY, []);
  }

  function syncLiveLyricLine(posMs: number) {
    if (!isPlaying.value) return;
    if (!settingsStore.showLockScreenLyrics && !settingsStore.desktopLyricsEnabled) return;
    const lines = lyrics.value.lines;
    if (!lines.length) {
      if (lastLiveLyricSent !== '') {
        lastLiveLyricSent = '';
        void echoPlayer.setLiveLyric('');
      }
      if (lastDesktopLyricKey !== '') {
        lastDesktopLyricKey = '';
        void echoPlayer.setDesktopLyricsLines?.('', '', '');
      }
      return;
    }
    let lo = 0;
    let hi = lines.length - 1;
    let ans = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (lines[mid].startMs <= posMs + 120) {
        ans = mid;
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }
    const activeLine = ans >= 0 ? lines[ans] : lines[0];
    const currentText = activeLine?.text.trim() || '';
    const nextText = ans >= 0 ? lines[ans + 1]?.text.trim() || '' : lines[1]?.text.trim() || '';
    const translationText = settingsStore.showTranslation ? activeLine?.translation?.trim() || '' : '';
    if (settingsStore.desktopLyricsEnabled) {
      const pairKey = `${currentText}\n${nextText}\n${translationText}`;
      if (pairKey !== lastDesktopLyricKey) {
        lastDesktopLyricKey = pairKey;
        void echoPlayer.setDesktopLyricsLines?.(currentText, nextText, translationText);
      }
    }
    if (settingsStore.showLockScreenLyrics && currentText && currentText !== lastLiveLyricSent) {
      lastLiveLyricSent = currentText;
      void echoPlayer.setLiveLyric(currentText);
    }
  }

  function clearSleepTimer(restoreAudio = true, syncNative = true) {
    if (sleepInterval) {
      clearInterval(sleepInterval);
      sleepInterval = null;
    }
    sleepDeadlineAtMs = 0;
    sleepTimerMode.value = 'off';
    sleepRemainingSec.value = 0;
    if (syncNative) {
      void echoPlayer.clearSleepTimer?.();
    }
    if (sleepGuardActive.value) {
      sleepGuardActive.value = false;
      if (restoreAudio) {
        settingsStore.pushLoudnessConfigToNative();
        settingsStore.pushTransitionConfigToNative();
      }
    }
  }

  function tickSleepTimerFromWallClock() {
    if (sleepTimerMode.value === 'off' || sleepTimerMode.value === 'track' || sleepDeadlineAtMs <= 0) {
      return;
    }
    const remainingMs = sleepDeadlineAtMs - Date.now();
    if (remainingMs <= 0) {
      if (isPlaying.value) {
        void echoPlayer.fadeOutAndPause(3000);
        isPlaying.value = false;
      }
      clearSleepTimer(true);
      useUiStore().showToast('睡眠定時已到，晚安');
      return;
    }
    sleepRemainingSec.value = Math.max(1, Math.ceil(remainingMs / 1000));
  }

  function applySleepComfortIfNeeded() {
    if (!settingsStore.sleepComfortEnabled) return;
    sleepGuardActive.value = true;
    const nightTargetLufs = Math.min(settingsStore.volumeTargetLufs, -18);
    if (typeof echoPlayer.setLoudnessConfig === 'function') {
      void echoPlayer.setLoudnessConfig({
        enabled: true,
        targetLufs: nightTargetLufs,
      }).then((stats) => {
        loudnessTelemetry.value = stats;
      });
    } else {
      void echoPlayer.setVolumeLeveling?.(true);
    }
    if (typeof echoPlayer.setTransitionConfig === 'function') {
      void echoPlayer.setTransitionConfig({
        mode: settingsStore.transitionMode,
        durationMs: settingsStore.transitionDurationMs,
        beatSync: settingsStore.transitionBeatSync,
        fadeInEnabled: true,
        fadeInMs: Math.max(settingsStore.playbackFadeInMs, 1000),
      });
    }
  }

  function setSleepTimer(mode: SleepTimerMode) {
    clearSleepTimer(mode === 'off', mode === 'off');
    sleepTimerMode.value = mode;
    echoSystem.haptic('selection');
    const ui = useUiStore();
    if (mode === 'off') {
      ui.showToast('已關閉睡眠定時');
      return;
    }
    applySleepComfortIfNeeded();
    if (mode === 'track') {
      void echoPlayer.setSleepTimer?.('track', 0);
      ui.showToast(
        settingsStore.sleepComfortEnabled
          ? '已設定：本曲後停止 · 夜間 -18 LUFS 護耳已開啟'
          : '已設定：播完當前曲目後柔和停止',
      );
      return;
    }
    const mins = Number(mode);
    const durationMs = Math.max(1, mins) * 60 * 1000;
    sleepDeadlineAtMs = Date.now() + durationMs;
    sleepRemainingSec.value = Math.ceil(durationMs / 1000);
    void echoPlayer.setSleepTimer?.('countdown', durationMs);
    ui.showToast(
      settingsStore.sleepComfortEnabled
        ? `睡眠定時 ${mins} 分鐘 · 已開啟 -18 LUFS 柔和防炸耳`
        : `睡眠定時已開啟：${mins} 分鐘後柔和淡出暫停`,
    );
    if (!sleepVisibilityBound && typeof document !== 'undefined') {
      sleepVisibilityBound = true;
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') {
          tickSleepTimerFromWallClock();
        }
      });
    }
    sleepInterval = setInterval(tickSleepTimerFromWallClock, 1000);
  }

  async function ensureNotificationReadyForMedia() {
    if (notifPromptedThisSession) return;
    notifPromptedThisSession = true;
    try {
      const check = await echoSystem.checkNotificationPermission();
      if (!check.granted) {
        await echoSystem.requestNotificationPermission();
      }
    } catch {
      // non-fatal
    }
  }

  function pickUpcomingIndex(): number {
    if (queue.value.length <= 1) return -1;
    if (playMode.value === 'repeat-one') return currentIndex.value;
    if (playMode.value === 'shuffle') {
      // 插播忽略隨機：待播插播依序優先，播完才恢復隨機。
      if (queueRules.value.ignoreShuffle) {
        const pending = firstPendingInsertIndex(queue.value, currentIndex.value);
        if (pending >= 0) return pending;
      }
      if (
        shuffleNextIndexCache >= 0 &&
        shuffleNextIndexCache < queue.value.length &&
        shuffleNextIndexCache !== currentIndex.value
      ) {
        return shuffleNextIndexCache;
      }
      let nextIdx = currentIndex.value;
      while (nextIdx === currentIndex.value) {
        nextIdx = Math.floor(Math.random() * queue.value.length);
      }
      setShuffleNextIndex(nextIdx);
      return nextIdx;
    }
    return (currentIndex.value + 1) % queue.value.length;
  }

  function pickUpcomingIndices(count = 3): number[] {
    if (queue.value.length <= 1 || playMode.value === 'repeat-one') return [];
    const maxItems = Math.min(count, queue.value.length - 1);
    const picked: number[] = [];
    const used = new Set<number>([currentIndex.value]);

    if (playMode.value === 'shuffle') {
      if (queueRules.value.ignoreShuffle) {
        // 預取窗與實際推進一致：待播插播先依序排入。
        for (const idx of pendingInsertIndices(queue.value, currentIndex.value)) {
          if (picked.length >= maxItems) break;
          if (!used.has(idx)) {
            used.add(idx);
            picked.push(idx);
          }
        }
      }
      if (
        picked.length < maxItems &&
        shuffleNextIndexCache >= 0 &&
        shuffleNextIndexCache < queue.value.length &&
        !used.has(shuffleNextIndexCache)
      ) {
        picked.push(shuffleNextIndexCache);
        used.add(shuffleNextIndexCache);
      }
      let guard = 0;
      while (picked.length < maxItems && guard < 40) {
        guard += 1;
        const cand = Math.floor(Math.random() * queue.value.length);
        if (!used.has(cand)) {
          used.add(cand);
          picked.push(cand);
        }
      }
      // 插播首位不寫入隨機快取，避免插播播完後隨機又跳回已播插播。
      if (picked.length > 0 && !isQueueInsert(queue.value[picked[0]])) {
        setShuffleNextIndex(picked[0]);
      }
      return picked;
    }

    for (let step = 1; step <= maxItems; step += 1) {
      const idx = (currentIndex.value + step) % queue.value.length;
      if (!used.has(idx)) {
        used.add(idx);
        picked.push(idx);
      }
    }
    return picked;
  }

  /**
   * Resolves a fresh 4-track sliding window and pushes it into ExoPlayer's NATIVE playlist queue.
   * Keeping the window at 4 songs prevents resolving URLs 25-40 minutes before they play
   * (avoiding KuGou CDN 15-min token expiration), while NativeTrackResolver + 4-min freshness
   * heartbeat guarantees infinite continuation even if WebView freezes completely.
   */
  async function runUpcomingPrefetch(expectedSeq: number, options?: { bypassCache?: boolean }) {
    if (expectedSeq !== trackSeq) return;
    if (playMode.value === 'repeat-one') {
      await echoPlayer.clearNext();
      return;
    }

    // If FM queue is near the end, fetch more tracks proactively (<= 6 remaining) with resilient backoff
    if (playMode.value === 'fm' && queue.value.length - currentIndex.value <= 6) {
      const more = await fetchFmBatchResilient('play', 2);
      if (expectedSeq === trackSeq && more.length > 0) {
        const existingIds = new Set(queue.value.map((s) => s.id));
        const deduped = more.filter((s) => s.id && !existingIds.has(s.id));
        if (deduped.length > 0) {
          queue.value.push(...deduped);
          syncNativeContextAndCatalog();
        }
      }
    }

    const upcomingIndices = pickUpcomingIndices(4);
    if (!upcomingIndices.length) {
      upcomingTrackMeta.clear();
      await echoPlayer.clearNext();
      return;
    }

    const desiredEffect = sanitizeSongEffectId(settingsStore.songEffectId);
    upcomingTrackMeta.clear();

    const resolvedTracks: UpcomingNativeTrack[] = [];
    let pushedInitialCount = 0;
    for (const qIdx of upcomingIndices) {
      if (expectedSeq !== trackSeq) return;
      const nextSong = queue.value[qIdx];
      if (!nextSong) continue;
      // Airplane-mode rule: no network prefetch of online tracks while a
      // local track is playing (local upcoming tracks still prepare).
      if (!shouldPrefetchUpcoming(currentSong.value, nextSong, settingsStore.localOfflineModeEnabled)) {
        logLocalOfflineBlock('online upcoming-track prefetch during local playback', nextSong);
        continue;
      }
      try {
        let upUrl = '';
        let upHeaders: Record<string, string> | undefined;
        let upCacheKey: string | undefined;
        let upVariantId = '';
        let upAudioTrackIndex = -1;
        let upSourceTag = '';
        let upQuality: AudioQuality = settingsStore.quality;
        let upAvail: AudioQuality[] | undefined;
        let upCapReason: string | undefined;
        let upEffectId: SongEffectId = 'off';
        let upEffectLabel = '';
        let upEffectFallback = false;

        if (desiredEffect !== 'off' && nextSong.hash && !isDirectAudioUri(nextSong.resolvedUrl) && !isLocalSong(nextSong)) {
          const fx = await kugouApi.resolveSongEffectUrl(nextSong, desiredEffect).catch(() => null);
          if (expectedSeq !== trackSeq) return;
          if (fx?.url) {
            upUrl = fx.url;
            upVariantId = desiredEffect;
            upAudioTrackIndex = fx.audioTrackIndex;
            upSourceTag = `歌曲音效 · ${fx.label}`;
            upEffectId = desiredEffect;
            upEffectLabel = fx.label;
          } else {
            upEffectFallback = true;
          }
        }

        if (!upUrl) {
          const resolved = await resolvePlayableStream(nextSong, settingsStore.quality, {
            enableUnblock: pluginRuntime.hasAudioResolvers(),
            bypassCache: Boolean(options?.bypassCache),
            sourcePriority: settingsStore.audioSourcePriority,
          });
          if (expectedSeq !== trackSeq) return;
          upUrl = resolved.url;
          upHeaders = resolved.headers;
          upSourceTag = resolved.sourceTag;
          upQuality = resolved.quality;
          upAvail = resolved.availableQualities;
          upCapReason = resolved.qualityCapReason;
          upCacheKey =
            resolved.cacheKey ?? buildAudioCacheKey(nextSong, resolved.quality, resolved.sourceTag, resolved.isUnblocked);
        }

        upcomingTrackMeta.set(qIdx, {
          sourceTag: upSourceTag,
          quality: upQuality,
          availableQualities: upAvail,
          qualityCapReason: upCapReason,
          effectId: upEffectId,
          effectLabel: upEffectLabel,
          effectUrl: upEffectId !== 'off' ? upUrl : '',
          effectFallback: upEffectFallback,
        });

        resolvedTracks.push({
          mediaId: `pt_${expectedSeq}_${qIdx}_${nextSong.id}`,
          queueIndex: toNativeCatalogIndex(qIdx),
          url: upUrl,
          headers: upHeaders,
          metadata: {
            title: displayTextOf(nextSong.title),
            artist: displayTextOf(nextSong.artist),
            album: displayTextOf(nextSong.album),
            coverUrl: nextSong.coverUrl,
            durationMs: (nextSong.duration || 0) * 1000,
            replayGainTrackDb: nextSong.replayGainTrackDb,
            replayGainAlbumDb: nextSong.replayGainAlbumDb,
            replayGainTrackPeak: nextSong.replayGainTrackPeak,
            replayGainAlbumPeak: nextSong.replayGainAlbumPeak,
            encoder: nextSong.encoder,
          },
          cacheKey: upCacheKey,
          variantId: upVariantId || undefined,
          audioTrackIndex: upVariantId ? upAudioTrackIndex : undefined,
          resolvedAtMs: Date.now(),
          songId: nextSong.id,
          hash: nextSong.hash || '',
          albumId: nextSong.albumId || '',
          mixSongId: nextSong.mixSongId || 0,
          cueStartMs:
            typeof nextSong.cueStartMs === 'number' && nextSong.cueStartMs >= 0
              ? Math.round(nextSong.cueStartMs)
              : undefined,
          cueEndMs:
            typeof nextSong.cueEndMs === 'number' && nextSong.cueEndMs > 0
              ? Math.round(nextSong.cueEndMs)
              : undefined,
        });
        // Push incrementally on first track so immediate EOF/skip works with 0ms delay
        if (resolvedTracks.length === 1) {
          pushedInitialCount = 1;
          await echoPlayer.syncUpcomingTracks([...resolvedTracks]);
        }
      } catch {
        // Skip unresolvable track gracefully so remaining lookahead still loads
      }
    }

    if (expectedSeq === trackSeq && resolvedTracks.length > pushedInitialCount) {
      await echoPlayer.syncUpcomingTracks(resolvedTracks);
    }
  }

  function scheduleNextTrackPrefetch(expectedSeq: number, delayMs = 0) {
    if (prefetchTimer) {
      clearTimeout(prefetchTimer);
      prefetchTimer = null;
    }
    if (delayMs <= 0) {
      void runUpcomingPrefetch(expectedSeq);
      return;
    }
    prefetchTimer = setTimeout(() => {
      prefetchTimer = null;
      void runUpcomingPrefetch(expectedSeq);
    }, delayMs);
  }

  function tr(key: I18nKey, params?: Record<string, string | number>): string {
    return translateKey(resolveEffectiveLocale(settingsStore.locale), key, params);
  }

  function recoveryNoticeToast(decision: RecoveryDecision, song: Song): string {
    if (decision.action === 'refresh_upcoming') return '';
    const title = (song.title || '').trim();
    const shortTitle = title.length > 14 ? `${title.slice(0, 14)}…` : title;
    switch (decision.notice) {
      case 'network_reconnecting':
        return tr('player.networkReconnecting');
      case 'network_stopped':
        return tr('player.networkStopped', { title: shortTitle });
      case 'unplayable_skip':
        return tr('player.unplayableSkip', { title: shortTitle });
      case 'unplayable_stopped':
        return tr('player.unplayableStopped', { title: shortTitle });
      case 'local_stopped':
        return tr('player.localStopped', { title: shortTitle });
      case 'trial_stopped':
        return tr('player.trialStopped', { title: shortTitle });
      case 'decode_unsupported_stopped':
        return tr('player.decodeUnsupportedStopped', { title: shortTitle });
      default:
        return 'toastMessage' in decision ? String(decision.toastMessage || '') : '';
    }
  }

  /** Backoff wait that wakes early when the network comes back. */
  function waitRecoveryDelay(delayMs: number, songId: string): Promise<boolean> {
    if (delayMs <= 0) return Promise.resolve(currentSong.value?.id === songId);
    return new Promise((resolve) => {
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        clearInterval(pollTimer);
        if (typeof window !== 'undefined') window.removeEventListener('online', finish);
        resolve(currentSong.value?.id === songId);
      };
      const timer = setTimeout(finish, delayMs);
      // Abort promptly when the user switches tracks mid-backoff.
      const pollTimer = setInterval(() => {
        if (currentSong.value?.id !== songId) finish();
      }, 250);
      if (typeof window !== 'undefined') window.addEventListener('online', finish);
    });
  }

  function stopOnCurrentTrack(decision: RecoveryDecision, song: Song) {
    const ui = useUiStore();
    isPlaying.value = false;
    isBuffering.value = false;
    isResolving.value = false;
    clearBufferingSlowTimer();
    clearResolvingSlowTimer();
    needsRecoveryResumeOnPlay = true;
    const errorClass = decision.action === 'refresh_upcoming' ? 'unknown' : decision.errorClass;
    playbackStalledReason.value =
      errorClass === 'network' || errorClass === 'unknown'
        ? !useNetworkStore().isOnline
          ? 'offline'
          : 'timeout'
        : 'error';
    const toast = recoveryNoticeToast(decision, song);
    if (toast) ui.showToast(toast, 3200);
    // Confirmed-unplayable online track: offer source switching (existing UX).
    // Never for local files — a local file is never replaced by a matched stream.
    if (
      (errorClass === 'unplayable' || errorClass === 'expired_link') &&
      !isLocalSong(song) &&
      pluginRuntime.hasAudioResolvers() &&
      useNetworkStore().isOnline
    ) {
      if (song.isGray && accountsStore.isLoggedIn && !isSongFavorite(song)) {
        ui.showToast('無版權曲目，點擊 ❤️ 收藏後可嘗試酷狗官方解鎖，或使用換源', 3200);
      }
      ui.unblockModalSong = song;
    }
  }

  /**
   * LAN NAS (PC local-library stream): the stream itself rides the network,
   * so network-class failures retry in place with backoff (401 first heals
   * the pairing token). 404/503 are terminal. Never auto-skips.
   */
  async function runNasRecoveryLoop(
    song: Song,
    targetPosMs: number,
    errorMessage: string,
    errorCode: string,
  ): Promise<void> {
    const ui = useUiStore();
    const rawErr = `${errorCode || ''} ${errorMessage || ''}`;
    if (/404/.test(rawErr) || /503/.test(rawErr)) {
      isPlaying.value = false;
      isBuffering.value = false;
      isResolving.value = false;
      clearBufferingSlowTimer();
      clearResolvingSlowTimer();
      needsRecoveryResumeOnPlay = true;
      playbackStalledReason.value = 'error';
      ui.showToast(
        /503/.test(rawErr)
          ? '電腦端已關閉「迷音接力」外掛，請重新開啟'
          : '電腦本地檔案已移動或尚未同步索引，請在電腦端重新整理本地曲庫',
        3600,
      );
      return;
    }
    for (let attempt = 1; attempt <= MAX_NETWORK_RECOVERY_ATTEMPTS; attempt += 1) {
      if (currentSong.value?.id !== song.id) return;
      recoveryAttemptsForCurrentTrack = attempt;
      ui.showToast(tr('player.networkReconnecting'));
      const stillCurrent = await waitRecoveryDelay(networkBackoffMs(attempt), song.id);
      if (!stillCurrent) return;
      if (/401|unauthorized/i.test(rawErr) && attempt === 1) {
        const { useConnectStore } = await import('@/services/sync/meluneConnectService');
        const connectStore = useConnectStore();
        const reconnected = await connectStore.verifyOrReconnectActiveHost(
          accountsStore.activeAccount?.userid,
        );
        const freshToken = connectStore.activeRemoteHost?.token;
        if (reconnected && freshToken && song.resolvedUrl) {
          try {
            const parsed = new URL(song.resolvedUrl);
            parsed.searchParams.set('token', freshToken);
            song.resolvedUrl = parsed.toString();
          } catch {
            // fall through to plain retry
          }
        } else {
          break;
        }
      }
      const ok = await loadAndPlayCurrent(true, undefined, {
        startPositionMs: targetPosMs,
        bypassCache: true,
        isRecovery: true,
      });
      if (ok) return;
    }
    if (currentSong.value?.id !== song.id) return;
    stopOnCurrentTrack(
      {
        action: 'stop_with_notice',
        errorClass: 'network',
        notice: 'network_stopped',
        toastMessage: '',
      },
      song,
    );
  }

  /**
   * Single owner of playback-error recovery (native recovery events, native
   * errors, and load failures all funnel here so layers never double-skip).
   * Policy lives in decidePlaybackRecovery: network/local never skip.
   */
  async function runRecoveryLoop(input: {
    song: Song;
    reason: PlaybackRecoveryReason;
    positionMs: number;
    errorMessage?: string;
    errorCode?: string;
    /** Skip may only be considered in queue-progression contexts. */
    allowSkipContext: boolean;
    initialAttempts?: number;
  }): Promise<void> {
    const { song } = input;
    if (recoveryInFlight) return;
    recoveryInFlight = true;
    const ui = useUiStore();
    const targetPosMs = Math.max(0, Math.round(input.positionMs || 0));
    try {
      if (isLanNasAudioUri(song.resolvedUrl)) {
        await runNasRecoveryLoop(song, targetPosMs, input.errorMessage || '', input.errorCode || '');
        return;
      }
      if (typeof input.initialAttempts === 'number') {
        recoveryAttemptsForCurrentTrack = input.initialAttempts;
      }
      let lastErrorMessage = input.errorMessage || '';
      let lastErrorCode = input.errorCode || '';
      while (currentSong.value?.id === song.id) {
        const canAutoSkip =
          input.allowSkipContext &&
          queue.value.length > 1 &&
          autoSkipStreak < Math.min(MAX_AUTO_SKIP_STREAK, queue.value.length - 1);
        const decision = decidePlaybackRecovery({
          reason: input.reason,
          positionMs: targetPosMs,
          attemptsSoFar: recoveryAttemptsForCurrentTrack,
          enableUnblock: pluginRuntime.hasAudioResolvers(),
          alreadyUnblocked: activeTrackIsUnblocked,
          songTitle: song.title,
          errorMessage: lastErrorMessage,
          errorCode: lastErrorCode,
          isLocalTrack: isLocalSong(song),
          autoSkipEnabled: settingsStore.autoSkipUnplayableEnabled,
          canAutoSkip,
        });

        if (
          decision.action === 'reload_same_source' ||
          decision.action === 'reload_force_unblock' ||
          decision.action === 'reload_stable_quality'
        ) {
          recoveryAttemptsForCurrentTrack = decision.attempt;
          if (decision.notice === 'network_reconnecting') {
            isPlaying.value = false;
            isBuffering.value = true;
            ui.showToast(recoveryNoticeToast(decision, song));
          }
          const stillCurrent = await waitRecoveryDelay(decision.delayMs, song.id);
          if (!stillCurrent) return;
          clearCachedResolvedStream(song);
          if (activeTrackCacheKey) {
            await echoPlayer.removeCachedTrack(activeTrackCacheKey).catch(() => {});
          }
          const ok = await loadAndPlayCurrent(true, undefined, {
            startPositionMs: decision.positionMs,
            bypassCache: true,
            forceUnblock: decision.action === 'reload_force_unblock',
            overrideQuality: decision.action === 'reload_stable_quality' ? '128' : undefined,
            isRecovery: true,
          });
          if (ok) return;
          if (decision.action === 'reload_force_unblock') {
            activeTrackIsUnblocked = true;
          }
          if (lastRecoveryLoadError) {
            lastErrorMessage = lastRecoveryLoadError;
            lastRecoveryLoadError = '';
          }
          continue;
        }

        if (decision.action === 'skip_next') {
          autoSkipStreak += 1;
          ui.showToast(recoveryNoticeToast(decision, song));
          await next({ autoAdvance: true });
          return;
        }

        if (decision.action === 'stop_with_notice') {
          stopOnCurrentTrack(decision, song);
        }
        return;
      }
    } finally {
      recoveryInFlight = false;
    }
  }

  async function bindNativeListeners() {
    if (listenersBound) return;
    listenersBound = true;

    await echoPlayer.onTimeUpdate((ev) => {
      // While DLNA casting the renderer is the position source of truth
      // (polled in syncDlnaState); local paused ticks must not overwrite it.
      if (dlnaCasting.value) return;
      if (ev.trackSeq < trackSeq) return;
      if (ev.trackSeq > trackSeq) {
        void reconcileNativeStateFromService(true);
        return;
      }
      const wallNow = ev.sampledAt || Date.now();
      const perfNow = monotonicNow();
      // Ignore stale pre-seek ticks still in flight across the native bridge while ExoPlayer seeks/buffers
      if (pendingSeekTargetMs >= 0 && wallNow < pendingSeekGuardUntil) {
        if (Math.abs(ev.currentTimeMs - pendingSeekTargetMs) > 1500) {
          return;
        }
        pendingSeekTargetMs = -1;
      }
      currentTimeMs.value = ev.currentTimeMs;
      if (ev.durationMs > 0) durationMs.value = ev.durationMs;
      if (typeof ev.energy === 'number' && Number.isFinite(ev.energy)) {
        audioEnergy.value = Math.max(0, Math.min(1, ev.energy));
      } else {
        audioEnergy.value = ev.isPlaying ? 0.35 : 0;
      }
      if (Array.isArray(ev.spectrum) && ev.spectrum.length >= 8) {
        audioSpectrum.value = ev.spectrum.map((v) => Math.max(0, Math.min(1, Number(v || 0) / 255)));
      } else if (!ev.isPlaying) {
        audioSpectrum.value = Array.from({ length: 16 }, () => 0);
      }
      lastSampleTimeMs.value = ev.currentTimeMs;
      lastSampleAt.value = perfNow;

      if (ev.isPlaying) {
        if (lastStatSampleAt > 0) {
          const deltaSec = (wallNow - lastStatSampleAt) / 1000;
          if (deltaSec > 0 && deltaSec <= 5) {
            statsStore.addListeningDeltaSec(deltaSec);
          }
        }
        lastStatSampleAt = wallNow;
        syncLiveLyricLine(ev.currentTimeMs);
      } else {
        lastStatSampleAt = 0;
      }
    });

    await echoPlayer.onStateChange((ev) => {
      if (dlnaCasting.value) return;
      if (ev.trackSeq < trackSeq) return;
      if (ev.trackSeq > trackSeq) {
        void reconcileNativeStateFromService(true);
        return;
      }
      isPlaying.value = ev.isPlaying;
      isBuffering.value = ev.isBuffering;
      if (!ev.isPlaying) {
        audioEnergy.value = 0;
        audioSpectrum.value = Array.from({ length: 16 }, () => 0);
      }
      if (ev.isBuffering) {
        armBufferingSlowTimer(ev.trackSeq);
      } else {
        clearBufferingSlowTimer();
        if (ev.isPlaying) {
          playbackStalledReason.value = '';
        }
      }
      if (ev.ended) {
        void handleTrackEnded();
      }
    });

    await echoPlayer.onError((ev) => {
      if (dlnaCasting.value) return;
      if (ev.trackSeq < trackSeq) return;
      if (ev.trackSeq > trackSeq) {
        void reconcileNativeStateFromService(true);
        return;
      }
      const song = currentSong.value;
      if (!song) return;
      isPlaying.value = false;
      clearBufferingSlowTimer();
      clearCachedResolvedStream(song);
      if (activeTrackCacheKey) {
        void echoPlayer.removeCachedTrack(activeTrackCacheKey);
      }
      void runRecoveryLoop({
        song,
        reason: 'stream_error',
        positionMs: currentTimeMs.value,
        errorMessage: ev.message,
        errorCode: ev.code,
        allowSkipContext: true,
      });
    });

    await echoPlayer.onPlaybackRecovery(async (ev) => {
      if (ev.trackSeq < trackSeq) return;
      if (ev.trackSeq > trackSeq) {
        await reconcileNativeStateFromService(true);
        return;
      }
      const song = currentSong.value;
      if (!song) return;

      if (ev.reason === 'upcoming_dropped' || ev.reason === 'upcoming_refresh') {
        // Upcoming lookahead item failed pre-buffering or neared URL expiration.
        // Quietly invalidate cached URLs and push fresh URLs to native without interrupting active playback.
        for (const qIdx of pickUpcomingIndices(4)) {
          const upSong = queue.value[qIdx];
          if (upSong) clearCachedResolvedStream(upSong);
        }
        if (ev.reason === 'upcoming_refresh') {
          void runUpcomingPrefetch(trackSeq, { bypassCache: true });
        } else {
          scheduleNextTrackPrefetch(trackSeq, 900);
        }
        return;
      }

      await runRecoveryLoop({
        song,
        reason: ev.reason,
        positionMs: ev.positionMs || currentTimeMs.value,
        errorMessage: ev.message,
        errorCode: ev.errorCode,
        allowSkipContext: true,
      });
    });

    await echoPlayer.onMediaCommand((ev) => {
      if (ev.command === 'next') void next();
      else if (ev.command === 'previous') void previous(true);
      else if (ev.command === 'play') void togglePlay(true);
      else if (ev.command === 'pause') void togglePlay(false);
      else if (ev.command === 'seek' && typeof ev.positionMs === 'number') void seek(ev.positionMs);
      else if (ev.command === 'usbDeviceAttached') {
        useUiStore().showToast('已偵測到 USB 音訊裝置');
      } else if (ev.command === 'usbExclusiveFallback') {
        useUiStore().showToast('USB 獨佔輸出無法使用，已切回系統輸出');
        // fromNative avoids pushing the config back to native (no loop).
        const settings = settingsStore as unknown as {
          setUsbExclusiveEnabled?: (enabled: boolean, opts?: { fromNative?: boolean }) => void;
        };
        settings.setUsbExclusiveEnabled?.(false, { fromNative: true });
      }
      else if (ev.command === 'toggleFavorite' && currentSong.value) void toggleFavorite(currentSong.value);
      else if (ev.command === 'cyclePlayMode') cyclePlayMode();
      else if (ev.command === 'startPersonalFm') void playPersonalFm();
      else if (ev.command === 'playDailyRecommend') {
        void kugouApi
          .getEverydayRecommend()
          .then((list) => {
            if (list.length) void playQueue(list, 0);
          })
          .catch(() => {});
      } else if (ev.command === 'playCloudDisk') {
        void kugouApi
          .getCloudSongs(1, 50)
          .then((res) => {
            if (res.songs.length) void playQueue(res.songs, 0);
          })
          .catch(() => {});
      }
      else if (typeof ev.command === 'string' && ev.command.startsWith('playIndex:')) {
        const rawIdx = Number(ev.command.slice('playIndex:'.length));
        const idx = Number.isInteger(rawIdx) ? fromNativeCatalogIndex(rawIdx) : -1;
        if (idx >= 0 && idx < queue.value.length) {
          currentIndex.value = idx;
          void loadAndPlayCurrent(true, undefined, { manualCrossfade: true });
        }
      }
    });

    if (typeof echoPlayer.onSpectrum === 'function') {
      await echoPlayer.onSpectrum((ev) => {
        if (Array.isArray(ev.spectrum) && ev.spectrum.length >= 8) {
          audioSpectrum.value = ev.spectrum.map((v) =>
            Math.max(0, Math.min(1, Number(v || 0) / 255)),
          );
        }
        if (typeof ev.energy === 'number' && Number.isFinite(ev.energy)) {
          audioEnergy.value = Math.max(0, Math.min(1, ev.energy));
        }
      });
    }
    // 頻譜 tap 只在使用者開啟視覺化層時才在原生側運算（預設關、零成本）。
    void echoPlayer.setSpectrumTapEnabled?.(settingsStore.spectrumBarsEnabled);

    if (typeof echoPlayer.onLoudnessStats === 'function') {
      await echoPlayer.onLoudnessStats((ev) => {
        loudnessTelemetry.value = ev;
      });
    }

    if (typeof echoPlayer.onSleepTimerEnded === 'function') {
      await echoPlayer.onSleepTimerEnded(() => {
        isPlaying.value = false;
        clearSleepTimer(true, false);
        useUiStore().showToast('睡眠定時已到，晚安');
      });
    }

    if (typeof echoPlayer.onAudioSpec === 'function') {
      await echoPlayer.onAudioSpec((spec) => {
        if (!spec || spec.trackSeq < trackSeq) return;
        activeAudioSpec.value = spec;
        // v2.5: backfill the playing Song's spec fields from the decoded
        // stream so SongRow HR / Atmos badges survive plugin-built Song
        // objects that dropped scanner codec/bitDepth/isDolbyAtmos.
        if (backfillSongSpecFromDecoded(currentSong.value, spec)) {
          void persistQueue();
        }
        // Reconcile official stream label with real hardware decoded codec/sampleRate/bitDepth/bitrate (Issue #22)
        const inferred = inferQualityFromAudioSpec(spec);
        if (inferred) {
          activeStreamQuality.value = inferred.quality;
          if (activeSongEffectId.value === 'off' && isPlainOfficialQualityTag(sourceTag.value)) {
            sourceTag.value = inferred.label;
            lastOriginalSourceTag = inferred.label;
          }
        }
      });
    }

    await echoPlayer.onTrackAutoAdvanced((ev) => {
      // ExoPlayer seamlessly advanced natively (screen-off or Bluetooth headset skip)
      trackSeq = Math.max(trackSeq, ev.trackSeq);
      const realIdx = fromNativeCatalogIndex(ev.queueIndex);
      if (realIdx >= 0 && realIdx < queue.value.length) {
        currentIndex.value = realIdx;
      }
      shuffleNextIndexCache = -1;
      lastLiveLyricSent = '';
      lastDesktopLyricKey = '';
      lastStatSampleAt = 0;
      recoveryAttemptsForCurrentTrack = 0;
      recoveryInFlight = false;
      needsRecoveryResumeOnPlay = false;
      activeTrackCacheKey = '';
      activeTrackIsUnblocked = false;
      currentTimeMs.value = 0;
      isPlaying.value = true;
      isBuffering.value = false;
      clearBufferingSlowTimer();
      clearResolvingSlowTimer();
      playbackStalledReason.value = '';
      // Invalidate any stale in-flight song-effect switch from the previous track
      songEffectOpSeq += 1;
      clearSongEffectTimers();
      songEffectSwitching.value = false;
      songEffectSlow.value = false;

      const song = currentSong.value;
      const advancedMeta = upcomingTrackMeta.get(realIdx >= 0 ? realIdx : ev.queueIndex);
      if (advancedMeta) {
        sourceTag.value = advancedMeta.sourceTag;
        activeStreamQuality.value = advancedMeta.quality;
        availableQualities.value = advancedMeta.availableQualities ?? [];
        qualityCapReason.value = advancedMeta.qualityCapReason ?? '';
        activeAudioSpec.value = null;
        activeSongEffectId.value = advancedMeta.effectId;
        activeSongEffectLabel.value = advancedMeta.effectLabel;
        activeSongEffectUrl = advancedMeta.effectUrl;
        songEffectFallbackForCurrent.value = advancedMeta.effectFallback;
        if (advancedMeta.effectId === 'off') {
          lastOriginalSourceTag = advancedMeta.sourceTag;
        }
      } else {
        activeSongEffectId.value = 'off';
        activeSongEffectLabel.value = '';
        activeSongEffectUrl = '';
        songEffectFallbackForCurrent.value = false;
        availableQualities.value = [];
        qualityCapReason.value = '';
        activeAudioSpec.value = null;
      }
      if (song) {
        durationMs.value = (song.duration || 0) * 1000;
        void refreshCoverPalette(song);
        void loadLyrics(song);
        if (availableQualities.value.length === 0 && song.hash && !isDirectAudioUri(song.resolvedUrl)) {
          void refreshSongAvailableQualities(song, trackSeq);
        }
        pushRecent(song);
        statsStore.recordSongPlay(song);
        void persistQueue();
        void echoPlayer.setFavoriteState(isCurrentFavorite.value);
      }

      if (sleepTimerMode.value === 'track') {
        clearSleepTimer();
        void echoPlayer.pause();
        isPlaying.value = false;
        return;
      }

      // Immediately top up the next 4 fresh upcoming tracks in ExoPlayer + sync catalog
      autoSkipStreak = 0;
      syncNativeContextAndCatalog();
      scheduleNextTrackPrefetch(trackSeq, 0);
    });

    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') {
          void reconcileNativeStateFromService(true);
        }
      });
    }
  }

  async function hydrate() {
    await bindNativeListeners();
    const [savedRecent, savedQueue, savedFm, savedLocalFavs] = await Promise.all([
      echoSystem.kvGetJson<Song[]>(RECENT_KEY, []),
      echoSystem.kvGetJson<PersistedQueue>(QUEUE_KEY, { queue: [], currentIndex: -1, playMode: 'sequence' }),
      echoSystem.kvGetJson<PersistedFmConfig | null>(FM_CONFIG_KEY, null),
      echoSystem.kvGetJson<Song[]>(LOCAL_FAVORITES_KEY, []),
    ]);
    if (Array.isArray(savedLocalFavs)) {
      localFavorites.value = savedLocalFavs.filter((s) => Boolean(s && s.title));
    }
    if (savedFm && typeof savedFm === 'object') {
      if (savedFm.mode === 'normal' || savedFm.mode === 'small' || savedFm.mode === 'peak' || savedFm.mode === 'radio') {
        fmMode.value = savedFm.mode;
      }
      if (savedFm.poolId === 0 || savedFm.poolId === 1 || savedFm.poolId === 2) {
        fmPoolId.value = savedFm.poolId;
      }
      if (savedFm.station && savedFm.station.fmid) {
        fmStation.value = savedFm.station;
      }
      if (savedFm.lastSong && savedFm.lastSong.coverUrl) {
        lastFmSong.value = savedFm.lastSong;
      }
    }
    const cleanSong = (s: Song): Song => {
      const cleaned = cleanSongTitleAndArtist(s.title, s.artist);
      return {
        ...s,
        title: cleaned.title,
        artist: cleaned.artist,
      };
    };
    recentPlays.value = Array.isArray(savedRecent) ? savedRecent.map(cleanSong) : [];
    queue.value = Array.isArray(savedQueue.queue) ? savedQueue.queue.map(cleanSong) : [];
    currentIndex.value =
      savedQueue.currentIndex >= 0 && savedQueue.currentIndex < queue.value.length
        ? savedQueue.currentIndex
        : queue.value.length > 0
          ? 0
          : -1;
    playMode.value = savedQueue.playMode || 'sequence';
    queueRules.value = sanitizeQueueRules(savedQueue.queueRules);
    // 重啟後佇列（含待播插播）只還原、不自動啟動播放：
    // isPlaying 維持 false，不呼叫 loadAndPlayCurrent，等使用者主動播放。
    if (playMode.value === 'fm' && queue.value.length > 0) {
      activeFmMode.value = fmMode.value;
      activeFmPoolId.value = fmPoolId.value;
      activeFmStationId.value = fmMode.value === 'radio' ? fmStation.value?.fmid || '' : '';
    }

    if (currentSong.value) {
      durationMs.value = (currentSong.value.duration || 0) * 1000;
      void refreshCoverPalette(currentSong.value);
      void loadLyrics(currentSong.value);
    }
    if (queue.value.length > 0) {
      syncNativeContextAndCatalog(true);
    }
    syncCarBrowseCollections();
  }

  watch(
    () => [currentSong.value?.id || '', currentSong.value?.coverUrl || '', playMode.value] as const,
    ([nextId, , mode], prev) => {
      const prevId = prev?.[0] ?? '';
      if (nextId !== prevId) {
        // Local offline mode: plugins must not run background network work
        // (matching/enrichment) for a local file during playback.
        if (
          currentSong.value &&
          isLocalSong(currentSong.value) &&
          settingsStore.localOfflineModeEnabled
        ) {
          logLocalOfflineBlock('plugin track-change hooks', currentSong.value);
        } else {
          pluginRuntime.notifyTrackChange(currentSong.value);
        }
      }
      if (mode === 'fm' && currentSong.value?.coverUrl) {
        recordLastFmSong(currentSong.value);
      }
    },
    { immediate: true },
  );

  function pushDesktopLyricsTimeline() {
    const song = currentSong.value;
    const offsetKey = song ? (song.hash ? song.hash.toLowerCase() : song.id) : '';
    const offsetMs = offsetKey ? settingsStore.getLyricOffset(offsetKey) : 0;
    const timeline = lyrics.value.lines.map((l) => ({
      startMs: Math.round(l.startMs),
      endMs: l.endMs > l.startMs ? Math.round(l.endMs) : 0,
      text: l.text,
      translation: l.translation || '',
      phonetic: l.romanization || '',
      words:
        l.words && l.words.length > 0
          ? l.words.map((w) => {
              const wStart = Math.round(w.startMs);
              const wEnd = Math.round(w.startMs + Math.max(0, w.durationMs || 0));
              return { startMs: wStart, endMs: wEnd, text: w.text };
            })
          : undefined,
    }));
    void echoPlayer.setDesktopLyricsTimeline?.(timeline, offsetMs, settingsStore.showTranslation);
  }

  watch(
    [
      () => lyrics.value,
      () => currentSong.value?.id || '',
      () => settingsStore.desktopLyricsEnabled,
      () => settingsStore.showTranslation,
      () => {
        const s = currentSong.value;
        const k = s ? (s.hash ? s.hash.toLowerCase() : s.id) : '';
        return k ? settingsStore.getLyricOffset(k) : 0;
      },
    ],
    () => {
      pushDesktopLyricsTimeline();
      syncLiveLyricLine(currentTimeMs.value);
    },
  );

  async function refreshCoverPalette(song: Song) {
    // Local offline mode: never fetch a remote cover for a local file;
    // embedded/local artwork (data:/file:/asset:) still works.
    if (
      isLocalSong(song) &&
      settingsStore.localOfflineModeEnabled &&
      isRemoteStreamUri(song.coverUrl)
    ) {
      logLocalOfflineBlock('remote cover palette fetch', song);
      palette.value = DEFAULT_APPLE_PALETTE;
      return;
    }
    const p = await extractPaletteFromCoverUrl(song.coverUrl);
    palette.value = p;
  }

  async function loadLyrics(song: Song) {
    lyricsLoading.value = true;
    rawLyrics.value = { lines: [], hasWordTiming: false, hasTranslation: false, source: 'none' };
    const reqSeq = trackSeq;
    try {
      const parsed = await fetchLyricsForSong(song, {
        allowOnlineForLocal: mayEnrichOnline(song, settingsStore.localOfflineModeEnabled),
      });
      if (reqSeq === trackSeq) {
        rawLyrics.value = parsed;
      }
    } finally {
      if (reqSeq === trackSeq) lyricsLoading.value = false;
    }
  }

  async function refreshSongAvailableQualities(song: Song, expectedSeq: number) {
    if (!song.hash || isDirectAudioUri(song.resolvedUrl) || isLocalSong(song)) return;
    try {
      const priv = await kugouApi.getSongPrivilegeLite(song.hash, song.albumId);
      if (expectedSeq !== trackSeq) return;
      const hashes = extractQualityHashesFromPrivilege(priv?.body, song);
      availableQualities.value = extractAvailableQualities(hashes);
    } catch {
      // non-fatal
    }
  }

  async function loadAndPlayCurrent(
    autoPlay = true,
    customStream?: {
      url: string;
      sourceTag: string;
      headers?: Record<string, string>;
      quality?: AudioQuality;
      availableQualities?: AudioQuality[];
      qualityCapReason?: string;
    },
    resumeOptions?: {
      startPositionMs?: number;
      bypassCache?: boolean;
      forceUnblock?: boolean;
      overrideQuality?: AudioQuality;
      isRecovery?: boolean;
      manualCrossfade?: boolean;
      autoAdvance?: boolean;
      ignoreSongEffect?: boolean;
    },
  ): Promise<boolean> {
    const song = currentSong.value;
    if (!song) return false;
    // DLNA casting (v2.6): track changes stay on the renderer when the new
    // track is a local file; remote tracks stop the cast and play locally.
    // Recovery loads are local-only and never reach here while casting.
    if (dlnaCasting.value && !resumeOptions?.isRecovery) {
      const renderer = dlnaCasting.value;
      if (isLocalSong(song) && getLocalFileUri(song)) {
        trackSeq += 1;
        currentTimeMs.value = 0;
        lastSampleTimeMs.value = 0;
        lastSampleAt.value = monotonicNow();
        durationMs.value = (song.duration || 0) * 1000;
        sourceTag.value = song.sourceTag || '';
        availableQualities.value = [];
        activeStreamQuality.value = null;
        qualityCapReason.value = '';
        activeAudioSpec.value = null;
        void refreshCoverPalette(song);
        void loadLyrics(song);
        pushRecent(song);
        statsStore.recordSongPlay(song);
        void persistQueue();
        void echoPlayer.setFavoriteState(isCurrentFavorite.value);
        const castOk = await castSongToDlna(
          song,
          { id: renderer.rendererId, name: renderer.rendererName, manufacturer: '', modelName: '' },
          Math.max(0, Math.round(resumeOptions?.startPositionMs || 0)),
          autoPlay,
        );
        if (castOk) return true;
        await stopDlnaCast({ resumeLocal: false });
        // castSongToDlna already toasted the failure; load locally below.
      } else {
        await stopDlnaCast({ resumeLocal: false });
        useUiStore().showToast('遠端歌曲不支援 DLNA 投放，已切回本機播放');
      }
    }
    // Hard rule: a local file is played from the file itself. A remote
    // matched stream must never replace it, even for the same song.
    if (customStream && isLocalSong(song) && isRemoteStreamUri(customStream.url)) {
      logLocalOfflineBlock('remote stream replacing local file in loadAndPlayCurrent', song);
      customStream = undefined;
    }
    if (prefetchTimer) clearTimeout(prefetchTimer);
    shuffleNextIndexCache = -1;

    const isRecovery = Boolean(resumeOptions?.isRecovery);
    const resumePosMs = Math.max(0, Math.round(resumeOptions?.startPositionMs || 0));

    const seq = ++trackSeq;
    lastStatSampleAt = 0;
    needsRecoveryResumeOnPlay = false;
    playbackStalledReason.value = '';
    isResolving.value = true;
    isBuffering.value = true;
    clearBufferingSlowTimer();
    armResolvingSlowTimer(seq);

    if (!isRecovery) {
      // Unconditionally release any stale song-effect switching lock from the previous track
      songEffectOpSeq += 1;
      clearSongEffectTimers();
      songEffectSwitching.value = false;
      songEffectSlow.value = false;
      recoveryAttemptsForCurrentTrack = 0;
      recoveryInFlight = false;
      lastLiveLyricSent = '';
      lastDesktopLyricKey = '';
      currentTimeMs.value = 0;
      lastSampleTimeMs.value = 0;
      lastSampleAt.value = monotonicNow();
      durationMs.value = (song.duration || 0) * 1000;
      sourceTag.value = customStream?.sourceTag || '';
      availableQualities.value = customStream?.availableQualities ?? [];
      activeStreamQuality.value = customStream?.quality ?? null;
      qualityCapReason.value = customStream?.qualityCapReason ?? '';
      activeAudioSpec.value = null;
      songEffectFallbackForCurrent.value = false;

      void ensureNotificationReadyForMedia();
      void refreshCoverPalette(song);
      void loadLyrics(song);
      pushRecent(song);
      statsStore.recordSongPlay(song);
      void persistQueue();
      void echoPlayer.setFavoriteState(isCurrentFavorite.value);
      void echoPlayer.setPlayModeState(playMode.value);
      settingsStore.syncEqToNative?.();
    } else {
      currentTimeMs.value = resumePosMs;
      lastSampleTimeMs.value = resumePosMs;
      lastSampleAt.value = monotonicNow();
    }

    const ui = useUiStore();
    let loadStage: 'resolve' | 'native' = 'resolve';
    try {
      let playUrl = customStream?.url || '';
      let tag = customStream?.sourceTag || '';
      let headers = customStream?.headers;
      let resolvedQuality = resumeOptions?.overrideQuality || settingsStore.quality;
      let resolvedUnblocked = Boolean(customStream && /解灰|酷狗异版|酷狗異版/i.test(customStream.sourceTag || ''));
      let cacheKey: string | undefined;
      let resolvedVariantId = '';
      let resolvedAudioTrackIndex = -1;
      let resolvedEffectId: SongEffectId = 'off';
      let resolvedEffectLabel = '';
      let effectFallback = false;

      const desiredEffect = resumeOptions?.ignoreSongEffect
        ? 'off'
        : sanitizeSongEffectId(settingsStore.songEffectId);

      if (!playUrl && desiredEffect !== 'off' && !resumeOptions?.forceUnblock && song.hash && !isDirectAudioUri(song.resolvedUrl) && !isLocalSong(song)) {
        const fx = await kugouApi.resolveSongEffectUrl(song, desiredEffect).catch(() => null);
        if (seq !== trackSeq) return false;
        if (fx?.url) {
          playUrl = fx.url;
          tag = `歌曲音效 · ${fx.label}`;
          resolvedVariantId = desiredEffect;
          resolvedAudioTrackIndex = fx.audioTrackIndex;
          resolvedEffectId = desiredEffect;
          resolvedEffectLabel = fx.label;
          resolvedUnblocked = false;
          cacheKey = undefined;
          void refreshSongAvailableQualities(song, seq);
        } else {
          effectFallback = true;
        }
      }

      if (!playUrl) {
        const resolved = await resolvePlayableStream(song, resolvedQuality, {
          enableUnblock: pluginRuntime.hasAudioResolvers(),
          bypassCache: resumeOptions?.bypassCache,
          forceUnblock: resumeOptions?.forceUnblock,
          sourcePriority: settingsStore.audioSourcePriority,
        });
        if (seq !== trackSeq) return false;
        playUrl = resolved.url;
        tag = resolved.sourceTag;
        headers = resolved.headers;
        resolvedQuality = resolved.quality;
        resolvedUnblocked = resolved.isUnblocked;
        cacheKey = resolved.cacheKey;
        availableQualities.value = resolved.availableQualities ?? [];
        activeStreamQuality.value = resolved.quality;
        qualityCapReason.value = resolved.qualityCapReason ?? '';
        lastOriginalSourceTag = resolved.sourceTag;
      } else if (customStream) {
        if (customStream.quality) {
          resolvedQuality = customStream.quality;
          activeStreamQuality.value = customStream.quality;
        }
        if (customStream.availableQualities) {
          availableQualities.value = customStream.availableQualities;
        }
        if (customStream.qualityCapReason !== undefined) {
          qualityCapReason.value = customStream.qualityCapReason;
        }
      }

      if (!cacheKey && !resolvedVariantId) {
        cacheKey = buildAudioCacheKey(song, resolvedQuality, tag, resolvedUnblocked);
      }
      activeTrackCacheKey = cacheKey || '';
      activeTrackIsUnblocked = resolvedUnblocked;
      activeSongEffectId.value = resolvedEffectId;
      activeSongEffectLabel.value = resolvedEffectLabel;
      activeSongEffectUrl = resolvedEffectId !== 'off' ? playUrl : '';
      songEffectFallbackForCurrent.value = effectFallback;
      sourceTag.value = tag;

      // Sync native session + centered 1200-track catalog IMMEDIATELY before starting ExoPlayer
      // so turning off the screen right after tapping Play NEVER leaves native blind (eliminates 1-song stop).
      syncNativeContextAndCatalog(true);
      const nativeQueueIndex = toNativeCatalogIndex(currentIndex.value);
      // Local offline mode: do not hand a remote cover URL to the native
      // artwork fetcher for a local file.
      const nativeCoverUrl =
        isLocalSong(song) && settingsStore.localOfflineModeEnabled && isRemoteStreamUri(song.coverUrl)
          ? ''
          : song.coverUrl;
      loadStage = 'native';

      await echoPlayer.setRepeatOne(playMode.value === 'repeat-one');
      // v1.0.1 crossfade 細則：手動切歌獨立開關／時長，USB 獨佔時禁用。
      // 自動切歌走原生雙 deck（setTransitionConfig 同步細則），不在此重疊。
      const manualDecision = resolveCrossfadeDecision({
        settings: settingsStore.crossfade,
        trigger: 'manual',
        usbExclusiveEnabled: settingsStore.usbExclusiveEnabled,
      });
      const useCrossfade =
        Boolean(resumeOptions?.manualCrossfade) &&
        autoPlay &&
        isPlaying.value &&
        !isRecovery &&
        resumePosMs === 0 &&
        manualDecision.action === 'crossfade' &&
        typeof echoPlayer.crossfadeToTrack === 'function';
      if (useCrossfade) {
        await echoPlayer.crossfadeToTrack({
          url: playUrl,
          headers,
          metadata: {
            // Notification/widget/lockscreen display text: zh-TW converted.
            title: displayTextOf(song.title),
            artist: displayTextOf(song.artist),
            album: displayTextOf(song.album),
            coverUrl: nativeCoverUrl,
            durationMs: (song.duration || 0) * 1000,
            replayGainTrackDb: song.replayGainTrackDb,
            replayGainAlbumDb: song.replayGainAlbumDb,
            replayGainTrackPeak: song.replayGainTrackPeak,
            replayGainAlbumPeak: song.replayGainAlbumPeak,
            encoder: song.encoder,
          },
          autoPlay,
          trackSeq: seq,
          cacheKey,
          queueIndex: nativeQueueIndex,
          fadeDurationMs: manualDecision.durationMs,
          variantId: resolvedVariantId || undefined,
          audioTrackIndex: resolvedVariantId ? resolvedAudioTrackIndex : undefined,
          resolvedAtMs: Date.now(),
          songId: song.id,
          hash: song.hash || '',
          albumId: song.albumId || '',
          mixSongId: song.mixSongId || 0,
          cueStartMs:
            typeof song.cueStartMs === 'number' && song.cueStartMs >= 0
              ? Math.round(song.cueStartMs)
              : undefined,
          cueEndMs:
            typeof song.cueEndMs === 'number' && song.cueEndMs > 0 ? Math.round(song.cueEndMs) : undefined,
        });
      } else {
        await echoPlayer.load({
          url: playUrl,
          headers,
          metadata: {
            // Notification/widget/lockscreen display text: zh-TW converted.
            title: displayTextOf(song.title),
            artist: displayTextOf(song.artist),
            album: displayTextOf(song.album),
            coverUrl: nativeCoverUrl,
            durationMs: (song.duration || 0) * 1000,
            replayGainTrackDb: song.replayGainTrackDb,
            replayGainAlbumDb: song.replayGainAlbumDb,
            replayGainTrackPeak: song.replayGainTrackPeak,
            replayGainAlbumPeak: song.replayGainAlbumPeak,
            encoder: song.encoder,
          },
          autoPlay,
          trackSeq: seq,
          cacheKey,
          queueIndex: nativeQueueIndex,
          startPositionMs: resumePosMs,
          isRecovery,
          variantId: resolvedVariantId || undefined,
          audioTrackIndex: resolvedVariantId ? resolvedAudioTrackIndex : undefined,
          resolvedAtMs: Date.now(),
          songId: song.id,
          hash: song.hash || '',
          albumId: song.albumId || '',
          mixSongId: song.mixSongId || 0,
          cueStartMs:
            typeof song.cueStartMs === 'number' && song.cueStartMs >= 0
              ? Math.round(song.cueStartMs)
              : undefined,
          cueEndMs:
            typeof song.cueEndMs === 'number' && song.cueEndMs > 0 ? Math.round(song.cueEndMs) : undefined,
        });
      }
      if (seq === trackSeq) {
        if (playbackSpeed.value !== 1) {
          void echoPlayer.setSpeed(playbackSpeed.value);
        }
        autoSkipStreak = 0;
        isPlaying.value = autoPlay;
        scheduleNextTrackPrefetch(seq, 0);
      }
      return true;
    } catch (err: any) {
      if (seq !== trackSeq) return false;
      const msg = String(err?.message || '');
      if (isRecovery) {
        // The recovery loop owns retries/skips; just hand it the fresh error
        // so classification can change between rounds.
        lastRecoveryLoadError = msg;
        return false;
      }
      // Classify instead of blindly auto-skipping on auto-advance: network
      // errors retry in place with backoff and never skip; local files stop
      // on the same track; only confirmed-unplayable may skip (setting-gated).
      const errorClass = classifyPlaybackError({
        reason: 'stream_error',
        errorMessage: msg,
        isLocalTrack: isLocalSong(song),
      });
      isPlaying.value = false;
      isBuffering.value = false;
      clearBufferingSlowTimer();
      // Fire-and-forget: backoff retries run in the background so manual
      // next/previous navigation never blocks on the recovery loop.
      void runRecoveryLoop({
        song,
        reason: 'stream_error',
        positionMs: resumePosMs,
        errorMessage: msg,
        allowSkipContext: Boolean(resumeOptions?.autoAdvance),
        // Resolve-stage unplayable already exhausted official + plugin
        // source switching inside resolvePlayableStream; go straight to the
        // terminal decision. Native-stage failures still get fresh-link tiers.
        initialAttempts:
          loadStage === 'resolve' && (errorClass === 'unplayable' || errorClass === 'expired_link')
            ? MAX_STREAM_RECOVERY_ATTEMPTS
            : 0,
      });
      return false;
    } finally {
      if (seq === trackSeq) {
        isResolving.value = false;
        clearResolvingSlowTimer();
      }
    }
  }

  async function playSong(song: Song, newQueue?: Song[]) {
    echoSystem.haptic('light');
    if (newQueue && newQueue.length > 0) {
      // 新清單清插播標記；佇列同參照重入（點佇列列）才保留。
      queue.value = shouldPreserveInsertTags(newQueue, queue.value)
        ? [...newQueue]
        : newQueue.map(stripQueueInsert);
      const idx = queue.value.findIndex((s) => s.id === song.id && s.hash === song.hash);
      currentIndex.value = idx >= 0 ? idx : 0;
    } else {
      const existingIdx = queue.value.findIndex((s) => s.id === song.id && s.hash === song.hash);
      if (existingIdx >= 0) {
        currentIndex.value = existingIdx;
      } else {
        const insertAt = currentIndex.value >= 0 ? currentIndex.value + 1 : 0;
        queue.value.splice(insertAt, 0, song);
        currentIndex.value = insertAt;
      }
    }
    if (playMode.value === 'fm') {
      playMode.value = 'sequence';
      activeFmMode.value = '';
      activeFmPoolId.value = -1;
      activeFmStationId.value = '';
    }
    await loadAndPlayCurrent(true, undefined, { manualCrossfade: true });
  }

  async function playQueue(
    songs: Song[],
    startIndex = 0,
    mode?: PlayMode,
    options?: {
      startPositionMs?: number;
      autoPlay?: boolean;
      skipCrossfade?: boolean;
      /** 跨裝置接力傳入的佇列保留插播標記。 */
      preserveQueueInserts?: boolean;
    },
  ) {
    if (!songs.length) return;
    echoSystem.haptic('light');
    queue.value =
      options?.preserveQueueInserts || shouldPreserveInsertTags(songs, queue.value)
        ? [...songs]
        : songs.map(stripQueueInsert);
    currentIndex.value = Math.max(0, Math.min(startIndex, songs.length - 1));
    if (mode) playMode.value = mode;
    else if (playMode.value === 'fm') playMode.value = 'sequence';
    if (playMode.value !== 'fm') {
      activeFmMode.value = '';
      activeFmPoolId.value = -1;
      activeFmStationId.value = '';
    }
    const startPositionMs = Math.max(0, Math.round(options?.startPositionMs || 0));
    const autoPlay = options?.autoPlay !== false;
    const skipCrossfade = Boolean(options?.skipCrossfade || startPositionMs > 0);
    await loadAndPlayCurrent(autoPlay, undefined, {
      startPositionMs,
      manualCrossfade: !skipCrossfade,
    });
  }

  /**
   * Millisecond-accurate cross-device handoff receiver (zero blind setTimeout seek!).
   * - Freezes precisely at the pushed/pulled millisecond so zero lyrics are skipped.
   * - Reuses the currently loaded stream (0ms seek) when both devices are already on the exact same song.
   * - Strips stale/device-local resolvedUrl from remote queue items while preserving valid PC NAS LAN URLs.
   */
  async function applyHandoffState(payload: {
    queue: Song[];
    currentIndex: number;
    positionMs: number;
    isPlaying: boolean;
    playMode?: PlayMode;
  }): Promise<boolean> {
    if (!Array.isArray(payload.queue) || payload.queue.length === 0) return false;
    const sanitizedQueue: Song[] = payload.queue.map((item) => {
      if (item.resolvedUrl && isLanNasAudioUri(item.resolvedUrl)) {
        return { ...item };
      }
      const copy: Song = { ...item };
      delete copy.resolvedUrl;
      return copy;
    });
    const safeIdx = Math.max(0, Math.min(Math.round(payload.currentIndex || 0), sanitizedQueue.length - 1));
    const targetSong = sanitizedQueue[safeIdx];
    const rawPos = Math.max(0, Math.round(payload.positionMs || 0));
    const targetDurationMs = Math.max(0, (targetSong?.duration || 0) * 1000);
    const targetPosMs = targetDurationMs > 2000 ? Math.min(rawPos, targetDurationMs - 500) : rawPos;
    const shouldPlay = payload.isPlaying !== false;
    const nextMode = payload.playMode || 'sequence';

    const cur = currentSong.value;
    const sameTrackLoaded =
      Boolean(cur && targetSong) &&
      trackSeq > 0 &&
      !playbackStalledReason.value &&
      getTrackKey(cur!) === getTrackKey(targetSong);

    if (sameTrackLoaded) {
      queue.value = sanitizedQueue;
      currentIndex.value = safeIdx;
      playMode.value = nextMode;
      await seek(targetPosMs, { autoResume: shouldPlay });
      if (!shouldPlay && isPlaying.value) {
        await togglePlay(false);
      } else if (shouldPlay && !isPlaying.value) {
        await togglePlay(true);
      }
      void persistQueue();
      return true;
    }

    await playQueue(sanitizedQueue, safeIdx, nextMode, {
      startPositionMs: targetPosMs,
      autoPlay: shouldPlay,
      skipCrossfade: true,
      preserveQueueInserts: true,
    });
    return true;
  }

  async function playPersonalFm(override?: {
    mode?: PersonalFmMode;
    poolId?: PersonalFmPoolId;
    station?: FmStationSelection | null;
  }) {
    echoSystem.haptic('medium');
    const ui = useUiStore();
    const opSeq = ++fmSwitchSeq;
    if (override) {
      if (override.mode) fmMode.value = override.mode;
      if (override.poolId !== undefined) fmPoolId.value = override.poolId;
      if (override.station !== undefined) fmStation.value = override.station;
      void persistFmConfig();
    }
    try {
      const tracks = await fetchFmBatch('play');
      if (opSeq !== fmSwitchSeq) return;
      if (!tracks.length) {
        ui.showToast('私人 FM 暫無推薦歌曲，請稍後重試');
        return;
      }
      activeFmMode.value = fmMode.value;
      activeFmPoolId.value = fmPoolId.value;
      activeFmStationId.value = fmMode.value === 'radio' ? fmStation.value?.fmid || '' : '';
      await playQueue(tracks, 0, 'fm');
      if (opSeq === fmSwitchSeq) {
        ui.showToast(`已切換：${fmSummaryLabel.value}`);
      }
    } catch {
      if (opSeq === fmSwitchSeq) {
        ui.showToast('載入私人 FM 失敗');
      }
    }
  }

  async function dislikeCurrentFmTrack() {
    if (playMode.value !== 'fm') {
      await next();
      return;
    }
    echoSystem.haptic('light');
    try {
      const more = await fetchFmBatch('garbage');
      if (more.length > 0) {
        queue.value.splice(currentIndex.value + 1, 0, ...more);
      }
    } catch {
      // non-fatal, still skip current track
    }
    await next();
  }

  async function togglePlay(forceState?: boolean) {
    if (!currentSong.value) return;
    echoSystem.haptic('light');
    const target = forceState !== undefined ? forceState : !isPlaying.value;
    if (dlnaCasting.value) {
      dlnaResumePlaying = target;
      const res = await echoSystem.controlDlna(target ? 'play' : 'pause');
      if (res.ok) {
        isPlaying.value = target;
        void syncDlnaState();
      } else {
        useUiStore().showToast(res.error || '投放控制失敗');
      }
      return;
    }
    if (target) {
      if (trackSeq === 0) {
        await loadAndPlayCurrent(true);
        return;
      }
      if (needsRecoveryResumeOnPlay) {
        needsRecoveryResumeOnPlay = false;
        recoveryAttemptsForCurrentTrack = 0;
        await loadAndPlayCurrent(true, undefined, {
          startPositionMs: currentTimeMs.value,
          bypassCache: true,
          isRecovery: true,
        });
        return;
      }
      await echoPlayer.play();
      isPlaying.value = true;
    } else {
      await echoPlayer.pause();
      isPlaying.value = false;
    }
  }

  async function handleTrackEnded() {
    if (lastHandledEndedSeq === trackSeq) return;
    lastHandledEndedSeq = trackSeq;
    if (sleepTimerMode.value === 'track') {
      clearSleepTimer();
      isPlaying.value = false;
      useUiStore().showToast('當前曲目已播完，晚安');
      return;
    }
    if (playMode.value === 'repeat-one') {
      await seek(0);
      if (dlnaCasting.value) {
        await togglePlay(true);
      } else {
        await echoPlayer.play();
      }
      return;
    }
    await next({ autoAdvance: true });
  }

  async function next(options?: { autoAdvance?: boolean }) {
    if (!queue.value.length) return;
    const isAutoAdvance = Boolean(options?.autoAdvance);
    if (!isAutoAdvance) {
      autoSkipStreak = 0;
      echoSystem.haptic('light');
    }
    // 插播佇列播完行為（僅自然播完；手動切歌一律往下）：
    // resume 回原清單、stop 停在最後一首插播、repeat-queue 重播插播段。
    const queueDecision = decideQueueAdvance(queue.value, currentIndex.value, queueRules.value, isAutoAdvance);
    if (queueDecision.action === 'stop') {
      isPlaying.value = false;
      void echoPlayer.clearNext();
      void echoPlayer.pause();
      useUiStore().showToast('插播佇列已播完，已停止播放');
      void persistQueue();
      return;
    }
    if (queueDecision.action === 'repeat-queue') {
      currentIndex.value = queueDecision.index;
      await loadAndPlayCurrent(true, undefined, { autoAdvance: true });
      return;
    }
    if (playMode.value === 'shuffle' && queue.value.length > 1) {
      const nextIdx = pickUpcomingIndex();
      currentIndex.value = nextIdx >= 0 ? nextIdx : 0;
      setShuffleNextIndex(-1);
      await loadAndPlayCurrent(true, undefined, {
        manualCrossfade: !isAutoAdvance,
        autoAdvance: isAutoAdvance,
      });
      return;
    }

    if (currentIndex.value + 1 < queue.value.length) {
      currentIndex.value += 1;
      await loadAndPlayCurrent(true, undefined, {
        manualCrossfade: !isAutoAdvance,
        autoAdvance: isAutoAdvance,
      });
    } else if (playMode.value === 'fm') {
      const more = await fetchFmBatchResilient('play', 2);
      if (more.length > 0) {
        const nextIdx = queue.value.length;
        queue.value.push(...more);
        currentIndex.value = nextIdx;
        syncNativeContextAndCatalog();
        await loadAndPlayCurrent(true, undefined, {
          manualCrossfade: !isAutoAdvance,
          autoAdvance: isAutoAdvance,
        });
      }
    } else {
      currentIndex.value = 0;
      await loadAndPlayCurrent(true, undefined, {
        manualCrossfade: !isAutoAdvance,
        autoAdvance: isAutoAdvance,
      });
    }
  }

  async function previous(_forcePrevTrack = true) {
    if (!queue.value.length) return;
    echoSystem.haptic('light');
    currentIndex.value = (currentIndex.value - 1 + queue.value.length) % queue.value.length;
    await loadAndPlayCurrent(true, undefined, { manualCrossfade: true });
  }

  async function seek(positionMs: number, options?: { autoResume?: boolean }) {
    const knownDurMs = durationMs.value || (currentSong.value?.duration ? currentSong.value.duration * 1000 : 0);
    const clamped = Math.max(0, knownDurMs > 0 ? Math.min(knownDurMs, positionMs) : positionMs);
    if (dlnaCasting.value) {
      dlnaPositionMs.value = clamped;
      currentTimeMs.value = clamped;
      lastSampleTimeMs.value = clamped;
      lastSampleAt.value = monotonicNow();
      const res = await echoSystem.controlDlna('seek', clamped + dlnaCueOffsetMs);
      if (!res.ok) useUiStore().showToast(res.error || '投放跳轉失敗');
      if (options?.autoResume && !isPlaying.value) {
        await togglePlay(true);
      }
      return;
    }
    pendingSeekTargetMs = clamped;
    pendingSeekGuardUntil = Date.now() + 1800;
    currentTimeMs.value = clamped;
    lastSampleTimeMs.value = clamped;
    lastSampleAt.value = monotonicNow();
    if (trackSeq === 0 && currentSong.value) {
      await loadAndPlayCurrent(Boolean(options?.autoResume), undefined, {
        startPositionMs: clamped,
      });
      return;
    }
    await echoPlayer.seek(clamped);
    if (options?.autoResume && !isPlaying.value) {
      await togglePlay(true);
    }
  }

  async function setPlaybackSpeed(speed: number) {
    const clamped = Math.max(0.5, Math.min(2.0, Number(speed) || 1));
    playbackSpeed.value = clamped;
    echoSystem.haptic('selection');
    await echoPlayer.setSpeed(clamped);
    useUiStore().showToast(`播放倍速：${clamped}x`);
  }

  async function setPlaybackPitch(ratio: number, options?: { toast?: boolean }): Promise<boolean> {
    const clamped = Math.max(0.5, Math.min(2.0, Number(ratio) || 1));
    const previous = pitchRatio.value;
    pitchRatio.value = clamped;
    echoSystem.haptic('selection');
    const res = await echoPlayer.setPitchRatio(clamped);
    if (!res.ok) {
      // Honest state: do not pretend the pitch changed when native refused.
      pitchRatio.value = previous;
      useUiStore().showToast(res.error || '音高設定失敗');
      return false;
    }
    if (options?.toast) {
      useUiStore().showToast(clamped === 1 ? '已恢復原調' : `音高：${clamped.toFixed(2)}x`);
    }
    return true;
  }

  async function resetSpeedAndPitch(): Promise<void> {
    playbackSpeed.value = 1;
    pitchRatio.value = 1;
    echoSystem.haptic('selection');
    await echoPlayer.setSpeed(1);
    const res = await echoPlayer.setPitchRatio(1);
    useUiStore().showToast(res.ok ? '已恢復原速原調' : res.error || '音高重置失敗');
  }

  // ---- DLNA casting (v2.6) ----
  // Local files only: the renderer pulls the file over the LAN from the
  // native host; remote streams are never cast (and never fetched for it).

  function dlnaMimeTypeForSong(song: Song): string | undefined {
    const name = String(song.localFileName || song.localFilePath || song.resolvedUrl || '').toLowerCase();
    const ext = name.includes('.') ? name.slice(name.lastIndexOf('.') + 1).split(/[?#]/)[0] : '';
    const map: Record<string, string> = {
      flac: 'audio/flac',
      mp3: 'audio/mpeg',
      wav: 'audio/wav',
      m4a: 'audio/mp4',
      aac: 'audio/aac',
      ogg: 'audio/ogg',
      opus: 'audio/opus',
      aiff: 'audio/aiff',
      aif: 'audio/aiff',
      dsf: 'audio/x-dsf',
      dff: 'audio/x-dff',
    };
    return map[ext];
  }

  function cueOffsetMsOf(song: Song): number {
    return typeof song.cueStartMs === 'number' && Number.isFinite(song.cueStartMs) && song.cueStartMs > 0
      ? Math.round(song.cueStartMs)
      : 0;
  }

  function stopDlnaPolling() {
    if (dlnaPollTimer !== null) {
      clearInterval(dlnaPollTimer);
      dlnaPollTimer = null;
    }
  }

  function startDlnaPolling() {
    stopDlnaPolling();
    dlnaPollTimer = setInterval(() => {
      void syncDlnaState();
    }, 2000);
  }

  async function castSongToDlna(
    song: Song,
    renderer: DlnaRenderer,
    startLocalPositionMs: number,
    shouldPlay: boolean,
  ): Promise<boolean> {
    const path = getLocalFileUri(song);
    if (!isLocalSong(song) || !path || /^https?:\/\//i.test(path)) {
      useUiStore().showToast('DLNA 投放僅支援本地檔案');
      return false;
    }
    if (!dlnaCasting.value) {
      // Remember which track the local player still has loaded (paused), so
      // stopDlnaCast knows whether a plain seek can resume it.
      dlnaLocalLoadedSongKey = currentSong.value ? getTrackKey(currentSong.value) : '';
    }
    const res = await echoSystem.castDlna({
      rendererId: renderer.id,
      path,
      title: displayTextOf(song.title),
      artist: displayTextOf(song.artist),
      album: displayTextOf(song.album),
      durationMs: Math.max(0, Math.round((song.duration || 0) * 1000)),
      mimeType: dlnaMimeTypeForSong(song),
      fileName: song.localFileName || undefined,
    });
    if (!res.ok) {
      useUiStore().showToast(res.error || '投放失敗');
      return false;
    }
    dlnaCasting.value = {
      rendererId: res.rendererId || renderer.id,
      rendererName: res.rendererName || renderer.name,
    };
    dlnaCueOffsetMs = cueOffsetMsOf(song);
    dlnaResumePlaying = shouldPlay;
    dlnaEndAdvanceArmed = false;
    const startPos = Math.max(0, Math.round(startLocalPositionMs || 0));
    dlnaPositionMs.value = startPos;
    dlnaDurationMs.value = Math.max(0, Math.round((song.duration || 0) * 1000));
    currentTimeMs.value = startPos;
    lastSampleTimeMs.value = startPos;
    lastSampleAt.value = monotonicNow();
    // Native cast auto-plays from 0; seek to the local position (plus the
    // CUE offset inside the shared file) and honour a paused start.
    const rendererTargetMs = startPos + dlnaCueOffsetMs;
    if (rendererTargetMs > 1500) {
      await echoSystem.controlDlna('seek', rendererTargetMs);
    }
    if (!shouldPlay) {
      await echoSystem.controlDlna('pause');
    }
    await echoPlayer.pause().catch(() => {});
    isPlaying.value = shouldPlay;
    isBuffering.value = false;
    startDlnaPolling();
    return true;
  }

  async function castCurrentToDlna(renderer: DlnaRenderer): Promise<boolean> {
    const song = currentSong.value;
    if (!song) {
      useUiStore().showToast('目前沒有可投放的曲目');
      return false;
    }
    const ok = await castSongToDlna(song, renderer, currentTimeMs.value, isPlaying.value);
    if (ok) {
      useUiStore().showToast(`已投放到「${dlnaCasting.value?.rendererName || renderer.name}」`);
    }
    return ok;
  }

  async function syncDlnaState(): Promise<void> {
    if (!dlnaCasting.value) return;
    const res = await echoSystem.controlDlna('state');
    if (!dlnaCasting.value || !res.ok) return;
    if (res.casting === false) {
      stopDlnaPolling();
      dlnaCasting.value = null;
      dlnaCueOffsetMs = 0;
      isPlaying.value = false;
      useUiStore().showToast('投放已結束');
      return;
    }
    if (typeof res.positionMs === 'number' && res.positionMs >= 0) {
      const localPos = Math.max(0, Math.round(res.positionMs) - dlnaCueOffsetMs);
      dlnaPositionMs.value = localPos;
      currentTimeMs.value = localPos;
      lastSampleTimeMs.value = localPos;
      lastSampleAt.value = monotonicNow();
    }
    if (typeof res.durationMs === 'number' && res.durationMs > 0) {
      dlnaDurationMs.value = Math.max(0, Math.round(res.durationMs) - dlnaCueOffsetMs);
    }
    const transport = String(res.transportState || '').toUpperCase();
    if (transport === 'PLAYING') {
      isPlaying.value = true;
      dlnaResumePlaying = true;
      dlnaEndAdvanceArmed = true;
    } else if (transport === 'PAUSED_PLAYBACK' || transport === 'PAUSED') {
      isPlaying.value = false;
      dlnaResumePlaying = false;
    } else if (transport === 'STOPPED') {
      isPlaying.value = false;
      const nearEnd =
        dlnaDurationMs.value > 0 && dlnaPositionMs.value >= dlnaDurationMs.value - 2500;
      if (dlnaEndAdvanceArmed && nearEnd) {
        dlnaEndAdvanceArmed = false;
        if (playMode.value === 'repeat-one') {
          void seek(0).then(() => togglePlay(true));
        } else {
          void next({ autoAdvance: true });
        }
      }
    }
  }

  async function stopDlnaCast(options?: { resumeLocal?: boolean }): Promise<void> {
    if (!dlnaCasting.value) return;
    const resumeLocal = options?.resumeLocal !== false;
    // Final renderer position wins over the last poll sample.
    let localPos = dlnaPositionMs.value;
    const state = await echoSystem.controlDlna('state').catch(() => null);
    if (state?.ok && typeof state.positionMs === 'number' && state.positionMs >= 0) {
      localPos = Math.max(0, Math.round(state.positionMs) - dlnaCueOffsetMs);
    }
    const shouldPlay = dlnaResumePlaying;
    const localLoadedKey = dlnaLocalLoadedSongKey;
    stopDlnaPolling();
    await echoSystem.controlDlna('stop').catch(() => {});
    dlnaCasting.value = null;
    dlnaCueOffsetMs = 0;
    dlnaLocalLoadedSongKey = '';
    dlnaEndAdvanceArmed = false;
    if (!resumeLocal || !currentSong.value) {
      isPlaying.value = false;
      return;
    }
    if (localLoadedKey && getTrackKey(currentSong.value) === localLoadedKey && trackSeq > 0) {
      // Same track still loaded (paused) locally: seek back and resume.
      // isPlaying still reflects the renderer here, so drive local explicitly.
      await seek(localPos);
      if (shouldPlay) {
        await echoPlayer.play().catch(() => {});
        isPlaying.value = true;
      } else {
        await echoPlayer.pause().catch(() => {});
        isPlaying.value = false;
      }
    } else {
      // Track changed while casting: local player holds another song.
      await loadAndPlayCurrent(shouldPlay, undefined, { startPositionMs: localPos });
    }
  }

  function cyclePlayMode() {
    echoSystem.haptic('selection');
    const order: PlayMode[] = ['sequence', 'shuffle', 'repeat-one'];
    const idx = order.indexOf(playMode.value === 'fm' ? 'sequence' : playMode.value);
    if (playMode.value === 'fm') {
      activeFmMode.value = '';
      activeFmPoolId.value = -1;
      activeFmStationId.value = '';
    }
    playMode.value = order[(idx + 1) % order.length];
    setShuffleNextIndex(-1);
    void echoPlayer.setRepeatOne(playMode.value === 'repeat-one');
    void persistQueue();
    if (trackSeq > 0) scheduleNextTrackPrefetch(trackSeq, 400);
  }

  /** 移除全部待播插播（目前曲目之後的插播條目），原清單與目前曲目不動。 */
  function clearPendingInserts(): number {
    const pending = new Set(pendingInsertIndices(queue.value, currentIndex.value));
    if (pending.size === 0) return 0;
    queue.value = queue.value.filter((_, idx) => !pending.has(idx));
    shuffleNextIndexCache = -1;
    void persistQueue();
    if (trackSeq > 0) scheduleNextTrackPrefetch(trackSeq, 300);
    return pending.size;
  }

  function clearPendingInsertsWithToast() {
    echoSystem.haptic('medium');
    const removed = clearPendingInserts();
    useUiStore().showToast(
      removed > 0 ? `已清除 ${removed} 首待播插播` : '目前沒有待播插播',
    );
  }

  /**
   * 加入插播佇列共用邏輯。加入佇列不改原播放清單：
   * 原清單已有同曲時插播標記副本、原條目保留；已在待播插播中則移到目標位置。
   */
  function enqueueInsert(song: Song, mode: 'play-next' | 'append'): boolean {
    if (queueRules.value.clearPendingOnAdd) clearPendingInserts();
    const sameSong = (s: Song) => s.id === song.id && s.hash === song.hash;
    if (currentIndex.value >= 0 && queue.value[currentIndex.value] && sameSong(queue.value[currentIndex.value])) {
      useUiStore().showToast('這首正在播放');
      return false;
    }
    const existingPending = pendingInsertIndices(queue.value, currentIndex.value).find((idx) =>
      sameSong(queue.value[idx]),
    );
    let entry: Song;
    if (existingPending !== undefined) {
      [entry] = queue.value.splice(existingPending, 1);
    } else {
      entry = tagQueueInsert(song);
    }
    const insertAt = queueInsertionIndex(queue.value, currentIndex.value, queueRules.value, mode);
    queue.value.splice(insertAt, 0, entry);
    shuffleNextIndexCache = -1;
    void persistQueue();
    if (trackSeq > 0) scheduleNextTrackPrefetch(trackSeq, 300);
    return true;
  }

  function addToQueueNext(song: Song) {
    echoSystem.haptic('light');
    const ui = useUiStore();
    if (!queue.value.length) {
      void playSong(song);
      return;
    }
    if (!enqueueInsert(song, 'play-next')) return;
    ui.showToast(
      queueRules.value.insertPosition === 'after-queue'
        ? '已排入插播佇列（待播插播之後）'
        : '已新增到下一首播放',
    );
  }

  /** 加入插播佇列尾端（排在待播插播之後、回原清單之前）。 */
  function addToQueueEnd(song: Song) {
    echoSystem.haptic('light');
    const ui = useUiStore();
    if (!queue.value.length) {
      // 無播放清單時只排入佇列、不自動啟動播放。
      queue.value = [tagQueueInsert(song)];
      currentIndex.value = 0;
      void persistQueue();
      ui.showToast('已加入佇列，點播放開始');
      return;
    }
    if (!enqueueInsert(song, 'append')) return;
    ui.showToast('已加入插播佇列尾端');
  }

  function moveQueueItemNext(index: number) {
    if (index < 0 || index >= queue.value.length || index === currentIndex.value) return;
    echoSystem.haptic('selection');
    const [item] = queue.value.splice(index, 1);
    if (index < currentIndex.value) {
      currentIndex.value -= 1;
    }
    // 置頂下一首即成為插播首位；原清單條目改為標記副本語意（原清單本身不變）。
    queue.value.splice(currentIndex.value + 1, 0, tagQueueInsert(item));
    shuffleNextIndexCache = -1;
    void persistQueue();
    if (trackSeq > 0) scheduleNextTrackPrefetch(trackSeq, 300);
    useUiStore().showToast(`已置頂「${item.title}」為下一首`);
  }

  function reorderQueueItem(fromIndex: number, toIndex: number) {
    if (
      fromIndex < 0 ||
      fromIndex >= queue.value.length ||
      toIndex < 0 ||
      toIndex >= queue.value.length ||
      fromIndex === toIndex
    ) {
      return;
    }
    const { queue: reordered, currentIndex: nextCurrent } = reorderQueueWithCurrentIndex(
      queue.value,
      currentIndex.value,
      fromIndex,
      toIndex,
    );
    queue.value = reordered;
    currentIndex.value = nextCurrent;
    shuffleNextIndexCache = -1;
    void persistQueue();
    if (trackSeq > 0) scheduleNextTrackPrefetch(trackSeq, 180);
  }

  function clearQueue() {
    echoSystem.haptic('medium');
    queue.value = [];
    currentIndex.value = -1;
    shuffleNextIndexCache = -1;
    isPlaying.value = false;
    activeFmMode.value = '';
    activeFmPoolId.value = -1;
    activeFmStationId.value = '';
    nativeCatalogOffset = 0;
    if (dlnaCasting.value) void stopDlnaCast({ resumeLocal: false });
    void echoPlayer.stop();
    void persistQueue();
  }

  function removeFromQueue(index: number) {
    if (index < 0 || index >= queue.value.length) return;
    echoSystem.haptic('selection');
    const removingCurrent = index === currentIndex.value;
    queue.value.splice(index, 1);
    if (queue.value.length === 0) {
      currentIndex.value = -1;
      if (dlnaCasting.value) void stopDlnaCast({ resumeLocal: false });
      void echoPlayer.stop();
      isPlaying.value = false;
    } else if (removingCurrent) {
      currentIndex.value = Math.min(index, queue.value.length - 1);
      void loadAndPlayCurrent(isPlaying.value);
    } else if (index < currentIndex.value) {
      currentIndex.value -= 1;
      if (trackSeq > 0) scheduleNextTrackPrefetch(trackSeq, 400);
    } else if (trackSeq > 0) {
      scheduleNextTrackPrefetch(trackSeq, 400);
    }
    void persistQueue();
  }

  /**
   * Hidden-songs queue sync (v2.6): drop every queued song whose key is in
   * `keys`. Keys may be a bare hash/id/path (libraryManagement songKeyOf
   * format) or a prefixed track key (hash:/id:/path:/uri:); matching is
   * case-insensitive. If the current song is removed, playback moves to the
   * next surviving song (or stops when the queue empties), preserving the
   * playing/paused state. Returns how many songs were removed.
   */
  function removeSongsFromQueueByKeys(keys: Set<string>): number {
    if (!keys || keys.size === 0 || queue.value.length === 0) return 0;
    const wanted = new Set<string>();
    for (const raw of keys) {
      const clean = String(raw || '').trim().toLowerCase();
      if (!clean) continue;
      wanted.add(clean);
      const stripped = clean.replace(/^(?:hash|id|path|uri):/, '');
      if (stripped) wanted.add(stripped);
    }
    if (wanted.size === 0) return 0;
    const matches = (song: Song): boolean => {
      const candidates = [
        String(song.hash || '').trim().toLowerCase(),
        String(song.id || '').trim().toLowerCase(),
        getTrackKey(song).toLowerCase(),
        String(song.localFilePath || '').trim().toLowerCase(),
        isLocalAudioUri(song.resolvedUrl) ? String(song.resolvedUrl || '').trim().toLowerCase() : '',
      ];
      return candidates.some((c) => c && wanted.has(c));
    };
    const wasPlaying = isPlaying.value;
    const prevIndex = currentIndex.value;
    const kept: Song[] = [];
    let removed = 0;
    let removedBeforeCurrent = 0;
    let currentRemoved = false;
    queue.value.forEach((song, idx) => {
      if (matches(song)) {
        removed += 1;
        if (idx < prevIndex) removedBeforeCurrent += 1;
        if (idx === prevIndex) currentRemoved = true;
      } else {
        kept.push(song);
      }
    });
    if (removed === 0) return 0;
    queue.value = kept;
    shuffleNextIndexCache = -1;
    if (kept.length === 0) {
      currentIndex.value = -1;
      isPlaying.value = false;
      if (dlnaCasting.value) void stopDlnaCast({ resumeLocal: false });
      void echoPlayer.stop();
    } else if (currentRemoved) {
      // The next surviving song shifts into the removed slot; clamp at end.
      currentIndex.value = Math.max(0, Math.min(prevIndex - removedBeforeCurrent, kept.length - 1));
      void loadAndPlayCurrent(wasPlaying);
    } else {
      currentIndex.value = prevIndex - removedBeforeCurrent;
      if (trackSeq > 0) scheduleNextTrackPrefetch(trackSeq, 400);
    }
    syncNativeContextAndCatalog();
    void persistQueue();
    return removed;
  }

  async function applyUnblockCandidate(song: Song, candidate: UnblockCandidate, pin: boolean) {
    const ui = useUiStore();
    if (isLocalSong(song)) {
      // Local files always play the file itself; online matching may only
      // fill metadata, never replace the playback source.
      logLocalOfflineBlock('applyUnblockCandidate for local track', song);
      ui.showToast('本地檔案將直接播放檔案本身，不以線上音源替代');
      return false;
    }
    const resolved = await pluginRuntime.resolveAudioCandidate(candidate, settingsStore.quality, song.duration);
    if (!resolved?.url) {
      ui.showToast('該候選音源解析失敗，請換一個試試');
      return false;
    }
    clearCachedResolvedStream(song);
    if (pin) {
      await pluginRuntime.pinAudioSource(song, candidate, resolved.url, resolved.headers);
    }
    const tag =
      resolved.sourceTag ||
      candidate.channelLabel ||
      (candidate.channel === 'kugou-alt'
        ? '酷狗異版'
        : `擴充套件 · ${(candidate.sourcePlatform || 'EXT').toUpperCase()}`);

    const isCurrent = currentSong.value && currentSong.value.hash === song.hash && currentSong.value.id === song.id;
    if (isCurrent) {
      const capQ = resolved.quality || '128';
      await loadAndPlayCurrent(true, {
        url: resolved.url,
        sourceTag: tag,
        headers: resolved.headers,
        quality: capQ,
        availableQualities: qualitiesUpTo(capQ),
        qualityCapReason: `當前為手動切源「${tag}」 · 最高支援 ${formatQualityShortName(capQ)}`,
      });
    } else {
      await playSong(song);
    }
    echoSystem.haptic('success');
    ui.showToast(pin ? `已切換並鎖定：${tag}` : `正在試聽：${tag}`);
    return true;
  }

  async function syncFavoritesFromPlaylist(listId: string, tracks: Song[], globalId?: string) {
    favoriteListId.value = listId;
    if (globalId) favoriteGlobalId.value = globalId;
    const set = new Set<string>();
    const fidMap = new Map<string, number>();
    for (const s of tracks) {
      if (s.hash) {
        const key = s.hash.toLowerCase();
        set.add(key);
        if (s.fileId) fidMap.set(key, s.fileId);
      }
    }
    favoriteHashes.value = set;
    favoriteFileIds.value = fidMap;
    syncCarBrowseCollections(tracks);
  }

  async function refreshFavoriteFileId(targetHashLower: string) {
    if (!favoriteListId.value) return;
    try {
      const page = await kugouApi.getPlaylistTracksPaged({
        listId: favoriteListId.value,
        globalCollectionId: favoriteGlobalId.value,
        page: 1,
        pagesize: 30,
      });
      for (const s of page.songs) {
        if (s.hash && s.hash.toLowerCase() === targetHashLower && s.fileId) {
          favoriteFileIds.value.set(targetHashLower, s.fileId);
          break;
        }
      }
    } catch {
      // non-fatal
    }
  }

  function syncFavoriteSnapshotVersion(favKey: string) {
    if (!favKey) return;
    void kugouApi
      .getUserPlaylists()
      .then((pls) => {
        const fav = pls.find((p) => p.isFavorite || p.listId === favoriteListId.value);
        if (fav?.totalVer) {
          void stampPlaylistSnapshotVersion(favKey, fav.totalVer, fav.trackCount);
        }
      })
      .catch(() => {});
  }

  async function ensureFavoriteListReady(): Promise<boolean> {
    if (favoriteListId.value) return true;
    const accounts = useAccountsStore();
    if (!accounts.isLoggedIn) return false;
    try {
      const { usePlaylistsStore } = await import('./playlists');
      const playlistsStore = usePlaylistsStore();
      let fav = playlistsStore.favoritePlaylist;
      if (!fav?.listId) {
        const list = await playlistsStore.fetchPlaylists(true);
        fav = list.find((p) => p.isFavorite) || playlistsStore.favoritePlaylist;
      }
      if (fav?.listId) {
        favoriteListId.value = fav.listId;
        if (fav.globalCollectionId) favoriteGlobalId.value = fav.globalCollectionId;
        const favKey = fav.globalCollectionId || fav.listId;
        const snap = await readPlaylistSnapshot(favKey).catch(() => null);
        if (snap?.songs?.length && favoriteHashes.value.size === 0) {
          await syncFavoritesFromPlaylist(fav.listId, snap.songs, fav.globalCollectionId);
        }
        return true;
      }
    } catch {
      // non-fatal
    }
    return Boolean(favoriteListId.value);
  }

  async function toggleFavorite(song: Song) {
    const ui = useUiStore();
    const accounts = useAccountsStore();

    // 1. Local scanned device tracks: persist cleanly in dedicated local favorites (no KuGou cloud login needed!)
    if (isLocalTrackSong(song)) {
      const lk = getLocalFavoriteKey(song);
      if (!lk) return;
      const existingIdx = localFavorites.value.findIndex((s) => getLocalFavoriteKey(s) === lk);
      if (existingIdx >= 0) {
        echoSystem.haptic('selection');
        localFavorites.value = localFavorites.value.filter((_, idx) => idx !== existingIdx);
        void echoSystem.kvSetJson(LOCAL_FAVORITES_KEY, localFavorites.value);
        syncCarBrowseCollections();
        ui.showToast('已從“我喜歡”移除本地歌曲');
      } else {
        echoSystem.haptic('success');
        localFavorites.value = [{ ...song, addedAt: Date.now() }, ...localFavorites.value];
        void echoSystem.kvSetJson(LOCAL_FAVORITES_KEY, localFavorites.value);
        syncCarBrowseCollections();
        ui.showToast('已加入本地“我喜歡”');
      }
      return;
    }

    const key = song.hash?.toLowerCase();
    if (!key) return;
    if (accounts.sessionExpired) {
      ui.showToast('登入狀態已過期，請重新登入後再收藏', 2600);
      ui.loginModalOpen = true;
      return;
    }
    if (!accounts.isLoggedIn) {
      ui.showToast('請先登入帳號後再收藏歌曲');
      ui.loginModalOpen = true;
      return;
    }
    if (!favoriteListId.value) {
      await ensureFavoriteListReady();
    }
    if (accounts.sessionExpired) {
      ui.showToast('登入狀態已過期，請重新登入後再收藏', 2600);
      ui.loginModalOpen = true;
      return;
    }
    if (!favoriteListId.value) {
      ui.showToast('“我喜歡”播放清單暫未同步成功，請稍後重試');
      return;
    }
    const favSnapKey = favoriteGlobalId.value || favoriteListId.value;

    if (favoriteHashes.value.has(key)) {
      echoSystem.haptic('selection');
      let fileId = song.fileId || favoriteFileIds.value.get(key);
      if (!fileId) {
        await refreshFavoriteFileId(key);
        fileId = favoriteFileIds.value.get(key);
      }
      try {
        if (fileId) {
          const res = await kugouApi.removeTracksFromPlaylist(favoriteListId.value, [fileId]);
          if (accounts.sessionExpired || Number(res?.body?.status ?? 1) === 0) {
            ui.showToast(accounts.sessionExpired ? '登入狀態已過期，請重新登入' : '取消收藏失敗，請稍後重試');
            if (accounts.sessionExpired) ui.loginModalOpen = true;
            return;
          }
        }
        favoriteHashes.value.delete(key);
        favoriteFileIds.value.delete(key);
        favoriteHashes.value = new Set(favoriteHashes.value);
        await removeSongsFromPlaylistSnapshot(favSnapKey, [{ ...song, fileId }]);
        syncFavoriteSnapshotVersion(favSnapKey);
        ui.showToast(fileId ? '已從“我喜歡”移除' : '已取消收藏標記');
      } catch {
        ui.showToast('取消收藏失敗，請檢查網路');
      }
      return;
    }

    echoSystem.haptic('success');
    try {
      const res = await kugouApi.addTracksToPlaylist(favoriteListId.value, [song]);
      if (accounts.sessionExpired) {
        ui.showToast('登入狀態已過期，請重新登入後再收藏', 2600);
        ui.loginModalOpen = true;
        return;
      }
      const b = res?.body;
      if (b && Number(b.status ?? 1) === 0 && Number(b.error_code ?? b.errcode ?? 0) !== 0) {
        ui.showToast(String(b.error || b.errmsg || '收藏失敗，請檢查登入狀態'));
        return;
      }
      favoriteHashes.value.add(key);
      favoriteHashes.value = new Set(favoriteHashes.value);
      await prependSongsToPlaylistSnapshot(favSnapKey, [song]);
      clearCachedResolvedStream(song);
      void refreshFavoriteFileId(key);
      syncFavoriteSnapshotVersion(favSnapKey);

      // Respectful KuGou Concept Favorite-to-Unlock: if this gray/trial/stalled track is active, immediately re-resolve!
      const isCurrentTarget =
        currentSong.value &&
        ((currentSong.value.hash && currentSong.value.hash.toLowerCase() === key) ||
          currentSong.value.id === song.id);
      const shouldRetryUnlock =
        isCurrentTarget &&
        (Boolean(song.isGray) ||
          sourceTag.value === '试听片段' || sourceTag.value === '試聽片段' ||
          playbackStalledReason.value === 'error' ||
          needsRecoveryResumeOnPlay);
      if (shouldRetryUnlock) {
        ui.showToast('已收藏到“我喜歡”，正在嘗試酷狗官方解鎖播放…');
        void loadAndPlayCurrent(true, undefined, { bypassCache: true });
      } else {
        ui.showToast('已收藏到“我喜歡”');
      }
    } catch {
      ui.showToast('收藏失敗，請檢查網路或登入狀態');
    }
  }

  function cancelSongEffectSwitch() {
    songEffectOpSeq += 1;
    clearSongEffectTimers();
    songEffectSwitching.value = false;
    songEffectSlow.value = false;
    settingsStore.songEffectId = activeSongEffectId.value;
  }

  async function retryCurrentPlayback(): Promise<boolean> {
    if (!currentSong.value) return false;
    needsRecoveryResumeOnPlay = false;
    playbackStalledReason.value = '';
    recoveryAttemptsForCurrentTrack = 0;
    return loadAndPlayCurrent(true, undefined, {
      startPositionMs: currentTimeMs.value,
      bypassCache: true,
      isRecovery: currentTimeMs.value > 0,
    });
  }

  function recoverOnNetworkRestored() {
    // Release any stuck slow/switching states immediately when network returns
    if (songEffectSwitching.value && songEffectSlow.value) {
      cancelSongEffectSwitch();
    }
    if (isResolvingSlow.value) {
      clearResolvingSlowTimer();
    }
    if (isBufferingSlow.value && !isPlaying.value) {
      clearBufferingSlowTimer();
    }
    // If playback had stopped specifically due to offline/timeout while waiting to resume, auto-retry cleanly
    if (currentSong.value && needsRecoveryResumeOnPlay && (playbackStalledReason.value === 'offline' || playbackStalledReason.value === 'timeout')) {
      void retryCurrentPlayback();
    }
  }

  async function applySongEffect(rawEffectId: SongEffectId): Promise<boolean> {
    const effectId = sanitizeSongEffectId(rawEffectId);
    const ui = useUiStore();
    settingsStore.songEffectId = effectId;
    echoSystem.haptic('selection');

    const song = currentSong.value;
    if (!song || trackSeq <= 0) {
      songEffectOpSeq += 1;
      clearSongEffectTimers();
      songEffectSwitching.value = false;
      songEffectSlow.value = false;
      activeSongEffectId.value = 'off';
      activeSongEffectLabel.value = '';
      activeSongEffectUrl = '';
      songEffectFallbackForCurrent.value = false;
      return true;
    }

    if (effectId !== 'off' && (!song.hash || isDirectAudioUri(song.resolvedUrl))) {
      songEffectOpSeq += 1;
      clearSongEffectTimers();
      songEffectSwitching.value = false;
      songEffectSlow.value = false;
      activeSongEffectId.value = 'off';
      activeSongEffectLabel.value = '';
      activeSongEffectUrl = '';
      songEffectFallbackForCurrent.value = true;
      ui.showToast('本地音訊暫不支援雲端歌曲音效');
      return false;
    }

    // Independent monotonic opSeq (decoupled from trackSeq!) so inner loadAndPlayCurrent()
    // or preemption by a newer user tap can NEVER leave songEffectSwitching stuck at true.
    const opSeq = ++songEffectOpSeq;
    const reqSongKey = song.hash || song.id;
    clearSongEffectTimers();
    songEffectSwitching.value = true;
    songEffectSlow.value = false;
    songEffectSlowTimer = setTimeout(() => {
      songEffectSlowTimer = null;
      if (opSeq === songEffectOpSeq && songEffectSwitching.value) {
        songEffectSlow.value = true;
      }
    }, 2500);

    const isStale = () => opSeq !== songEffectOpSeq || (currentSong.value?.hash || currentSong.value?.id) !== reqSongKey;
    const runWithEffectTimeout = <T>(p: Promise<T>, timeoutMs = 12000): Promise<T | null> => {
      let t: ReturnType<typeof setTimeout> | null = null;
      return Promise.race<T | null>([
        p,
        new Promise<null>((resolve) => {
          t = setTimeout(() => resolve(null), timeoutMs);
        }),
      ]).finally(() => {
        if (t !== null) clearTimeout(t);
      });
    };

    try {
      if (effectId === 'off') {
        const hadVariant = activeSongEffectId.value !== 'off';
        const restored = hadVariant
          ? Boolean(await runWithEffectTimeout(echoPlayer.restoreOriginalTrackStream(), 8000))
          : true;
        if (isStale()) return false;
        if (restored) {
          activeSongEffectId.value = 'off';
          activeSongEffectLabel.value = '';
          activeSongEffectUrl = '';
          songEffectFallbackForCurrent.value = false;
          if (lastOriginalSourceTag) sourceTag.value = lastOriginalSourceTag;
          scheduleNextTrackPrefetch(trackSeq, 0);
          return true;
        }
        // Track was loaded directly as a variant stream (e.g. after track switch) — reload original in-place
        const reloaded = await runWithEffectTimeout(
          loadAndPlayCurrent(isPlaying.value, undefined, {
            startPositionMs: currentTimeMs.value,
            isRecovery: true,
            ignoreSongEffect: true,
          }),
          12000,
        );
        return Boolean(reloaded);
      }

      // Fast 0ms in-place MKV track switch between 伴奏 (Track 0) <-> 人声 (Track 1)
      if (
        (effectId === 'accompany' || effectId === 'vocal') &&
        (activeSongEffectId.value === 'accompany' || activeSongEffectId.value === 'vocal') &&
        activeSongEffectUrl
      ) {
        const nextIdx = effectId === 'accompany' ? 0 : 1;
        const ok = Boolean(
          await runWithEffectTimeout(
            echoPlayer.selectVariantAudioTrack({ audioTrackIndex: nextIdx, variantId: effectId }),
            6000,
          ),
        );
        if (isStale()) return false;
        if (ok) {
          const label = getSongEffectLabel(effectId);
          activeSongEffectId.value = effectId;
          activeSongEffectLabel.value = label;
          songEffectFallbackForCurrent.value = false;
          sourceTag.value = `歌曲音效 · ${label}`;
          scheduleNextTrackPrefetch(trackSeq, 0);
          return true;
        }
      }

      const fx = await runWithEffectTimeout(kugouApi.resolveSongEffectUrl(song, effectId).catch(() => null), 12000);
      if (isStale()) return false;
      if (!fx?.url) {
        const isOffline = !useNetworkStore().isOnline;
        if (isOffline) {
          settingsStore.songEffectId = activeSongEffectId.value;
          ui.showToast('當前無網路連線，請聯網後重試切換音效');
          return false;
        }
        songEffectFallbackForCurrent.value = true;
        const label = getSongEffectLabel(effectId);
        if (activeSongEffectId.value !== 'off') {
          const restored = Boolean(await runWithEffectTimeout(echoPlayer.restoreOriginalTrackStream(), 8000));
          if (isStale()) return false;
          if (!restored) {
            await runWithEffectTimeout(
              loadAndPlayCurrent(isPlaying.value, undefined, {
                startPositionMs: currentTimeMs.value,
                isRecovery: true,
                ignoreSongEffect: true,
              }),
              12000,
            );
          } else {
            activeSongEffectId.value = 'off';
            activeSongEffectLabel.value = '';
            activeSongEffectUrl = '';
            if (lastOriginalSourceTag) sourceTag.value = lastOriginalSourceTag;
          }
        }
        scheduleNextTrackPrefetch(trackSeq, 0);
        ui.showToast(`當前歌曲暫不支援「${label}」或網路超時，已保留原聲`);
        return false;
      }

      const swapped = await runWithEffectTimeout(
        echoPlayer.swapTrackVariantStream({
          url: fx.url,
          variantId: effectId,
          audioTrackIndex: fx.audioTrackIndex,
        }),
        12000,
      );
      if (isStale()) return false;
      if (swapped?.ok) {
        activeSongEffectId.value = effectId;
        activeSongEffectLabel.value = fx.label;
        activeSongEffectUrl = fx.url;
        songEffectFallbackForCurrent.value = false;
        sourceTag.value = `歌曲音效 · ${fx.label}`;
        scheduleNextTrackPrefetch(trackSeq, 0);
        return true;
      }

      // Fallback for non-native preview or unavailable swap
      const fallbackOk = await runWithEffectTimeout(
        loadAndPlayCurrent(isPlaying.value, undefined, {
          startPositionMs: currentTimeMs.value,
          isRecovery: true,
        }),
        12000,
      );
      return Boolean(fallbackOk);
    } finally {
      if (opSeq === songEffectOpSeq) {
        clearSongEffectTimers();
        songEffectSwitching.value = false;
        songEffectSlow.value = false;
      }
    }
  }

  async function resetAllAudioEffects(): Promise<void> {
    echoSystem.haptic('selection');
    settingsStore.resetEq();
    settingsStore.clearSpatialEffectState();
    if (settingsStore.songEffectId !== 'off' || activeSongEffectId.value !== 'off') {
      await applySongEffect('off');
    }
    useUiStore().showToast('已恢復純音原聲');
  }

  function getInterpolatedTimeMs(): number {
    if (!isPlaying.value || isBuffering.value) return currentTimeMs.value;
    if (lastSampleAt.value <= 0) return currentTimeMs.value;
    const elapsed = Math.max(0, Math.min(450, monotonicNow() - lastSampleAt.value));
    return currentTimeMs.value + elapsed * (playbackSpeed.value || 1);
  }

  return {
    queue,
    currentIndex,
    currentSong,
    currentDisplayTitle,
    currentDisplayArtist,
    currentDisplayAlbum,
    displayTextOf,
    upcomingNextSong,
    playMode,
    fmMode,
    fmPoolId,
    fmStation,
    lastFmSong,
    activeFmMode,
    activeFmPoolId,
    activeFmStationId,
    fmSummaryLabel,
    isPlaying,
    isBuffering,
    isResolving,
    isResolvingSlow,
    isBufferingSlow,
    playbackStalledReason,
    currentTimeMs,
    durationMs,
    audioEnergy,
    audioSpectrum,
    playbackSpeed,
    pitchRatio,
    dlnaCasting,
    dlnaPositionMs,
    dlnaDurationMs,
    sourceTag,
    displaySourceTag,
    specialSourceTag,
    displayAudioSpec,
    availableQualities,
    activeStreamQuality,
    qualityCapReason,
    selectQualityForCurrentTrack,
    activeSongEffectId,
    activeSongEffectLabel,
    songEffectSwitching,
    songEffectSlow,
    songEffectFallbackForCurrent,
    palette,
    climaxRange,
    lyrics,
    lyricsLoading,
    recentPlays,
    localFavorites,
    localFavoriteKeys,
    favoriteHashes,
    isSongFavorite,
    isCurrentFavorite,
    sleepTimerMode,
    sleepRemainingSec,
    sleepTimerBadge,
    sleepGuardActive,
    loudnessTelemetry,
    activeAudioSpec,
    hydrate,
    playSong,
    playQueue,
    applyHandoffState,
    playPersonalFm,
    setPersonalFmPreferences,
    dislikeCurrentFmTrack,
    togglePlay,
    next,
    previous,
    seek,
    jumpToClimax,
    setPlaybackSpeed,
    setPlaybackPitch,
    resetSpeedAndPitch,
    castCurrentToDlna,
    stopDlnaCast,
    syncDlnaState,
    cyclePlayMode,
    queueRules,
    pendingInsertCount,
    isQueueInsertAt,
    setQueueRules,
    addToQueueNext,
    addToQueueEnd,
    clearPendingInserts: clearPendingInsertsWithToast,
    moveQueueItemNext,
    reorderQueueItem,
    clearQueue,
    removeFromQueue,
    removeSongsFromQueueByKeys,
    applyUnblockCandidate,
    syncFavoritesFromPlaylist,
    ensureFavoriteListReady,
    toggleFavorite,
    setSleepTimer,
    clearSleepTimer,
    clearRecentPlays,
    applySongEffect,
    cancelSongEffectSwitch,
    retryCurrentPlayback,
    recoverOnNetworkRestored,
    resetAllAudioEffects,
    syncNativeContextAndCatalog,
    syncCarBrowseCollections,
    reconcileNativeStateFromService,
    getInterpolatedTimeMs,
  };
});
