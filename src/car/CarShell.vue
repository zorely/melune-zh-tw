<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue';
import QRCode from 'qrcode';
import { Icon } from '@iconify/vue';
import iconAdjustments from '@iconify/icons-tabler/adjustments-horizontal';
import iconBolt from '@iconify/icons-tabler/bolt';
import iconCompass from '@iconify/icons-tabler/compass';
import iconHeart from '@iconify/icons-tabler/heart';
import iconHeartFilled from '@iconify/icons-tabler/heart-filled';
import iconLanguage from '@iconify/icons-tabler/language';
import iconList from '@iconify/icons-tabler/list';
import iconPlaylist from '@iconify/icons-tabler/playlist';
import iconRadio from '@iconify/icons-tabler/radio';
import iconCloud from '@iconify/icons-tabler/cloud';
import iconDeviceSdCard from '@iconify/icons-tabler/device-sd-card';
import iconSearch from '@iconify/icons-tabler/search';
import iconSettings from '@iconify/icons-tabler/settings';
import iconMusic from '@iconify/icons-tabler/music';
import iconQrcode from '@iconify/icons-tabler/qrcode';
import iconRefresh from '@iconify/icons-tabler/refresh';
import iconSun from '@iconify/icons-tabler/sun';
import iconMoon from '@iconify/icons-tabler/moon';
import iconRepeat from '@iconify/icons-tabler/repeat';
import iconRepeatOnce from '@iconify/icons-tabler/repeat-once';
import iconArrowsShuffle from '@iconify/icons-tabler/arrows-shuffle';
import iconPlayerPlayFilled from '@iconify/icons-tabler/player-play-filled';
import iconPlayerPauseFilled from '@iconify/icons-tabler/player-pause-filled';
import iconPlayerSkipBackFilled from '@iconify/icons-tabler/player-skip-back-filled';
import iconPlayerSkipForwardFilled from '@iconify/icons-tabler/player-skip-forward-filled';
import iconTrophy from '@iconify/icons-tabler/trophy';
import iconTypography from '@iconify/icons-tabler/typography';
import iconX from '@iconify/icons-tabler/x';
import type { EqPresetId } from '@/constants/audioEq';
import type { CloudSongItem, LyricWord, PlaylistSummary, SleepTimerMode, Song } from '@/types/music';
import { kugouApi, type PersonalFmMode, type RankChartSummary } from '@/services/kugou/kugouEngine';
import { useAccountsStore } from '@/stores/accounts';
import { usePlayerStore } from '@/stores/player';
import { usePlaylistsStore } from '@/stores/playlists';
import { usePluginsStore } from '@/stores/plugins';
import { useSettingsStore } from '@/stores/settings';
import { useUiStore } from '@/stores/ui';
import { loadFullPlaylistWithSnapshot } from '@/services/playback/fullTrackLoader';
import { useProgressiveRenderLimit } from '@/composables/useProgressiveRenderLimit';
import { echoSystem } from '@/native/echoSystem';
import type { UiFormFactorOverride } from '@/platform/runtime';
import PureToneMark from '@/components/PureToneMark.vue';
import MeluneBrandAboutCard from '@/components/MeluneBrandAboutCard.vue';
import './car-cockpit.css';

type CarTabId = 'discover' | 'favorites' | 'playlists' | 'fm' | 'cloud' | 'local' | 'search' | 'settings';
type DiscoverFeedSub = 'recommend' | 'charts' | 'queue' | 'recent';

const accounts = useAccountsStore();
const player = usePlayerStore();
const playlistsStore = usePlaylistsStore();
const plugins = usePluginsStore();
const settings = useSettingsStore();
const ui = useUiStore();

const activeTab = ref<CarTabId>('discover');
const discoverSub = ref<DiscoverFeedSub>('recommend');
const lyricsModalOpen = ref(false);
const lyricsRightMode = ref<'lyrics' | 'queue'>('lyrics');
const carLyricsLarge = ref(false);
const carLyricsScrollRef = ref<HTMLElement | null>(null);
const eqModalOpen = ref(false);
const qrModalOpen = ref(false);
const qrDataUrl = ref('');
const qrStatus = ref('開啟手機酷狗音樂 App 掃一掃，3 秒同步播放清單、收藏與雲端硬碟');
let qrKey = '';
let qrPollTimer: ReturnType<typeof setInterval> | null = null;

const keepScreenOn = ref(true);
const nowMs = ref(0);
const clockText = ref('');
const isDraggingScrub = ref(false);
const dragRatio = ref(0);
let tickTimer: ReturnType<typeof setInterval> | null = null;
let autoResumeTimer: ReturnType<typeof setTimeout> | null = null;

// Content lists
const dailySongs = ref<Song[]>([]);
const rankCharts = ref<RankChartSummary[]>([]);
const openedChart = ref<RankChartSummary | null>(null);
const openedChartSongs = ref<Song[]>([]);
const openedChartTotal = ref(0);
const openedChartLoading = ref(false);
const favoriteSongs = ref<Song[]>([]);
const favoriteTotal = ref(0);
const favoriteLoadedCount = ref(0);
const favoriteLoading = ref(false);
const favoriteSyncing = ref(false);
const playlists = computed(() => playlistsStore.playlists);
const openedPlaylist = ref<PlaylistSummary | null>(null);
const openedPlaylistName = computed(() => openedPlaylist.value?.name || '');
const openedPlaylistSongs = ref<Song[]>([]);
const openedPlaylistTotal = ref(0);
const openedPlaylistLoadedCount = ref(0);
const openedPlaylistLoading = ref(false);
const openedPlaylistSyncing = ref(false);
const cloudSongs = ref<CloudSongItem[]>([]);
const cloudTotal = ref(0);
const cloudLoadedCount = ref(0);
const cloudLoading = ref(false);
const cloudSyncing = ref(false);
const localSongs = ref<Array<Song & { folderName?: string }>>([]);
const selectedLocalFolder = ref('');
const searchQuery = ref('');
const searchSourceId = ref('kugou');
const searching = ref(false);
const searchResults = ref<Song[]>([]);
const hotWords = ref<string[]>(['周杰倫', '王菲', '陳奕迅', '林俊傑', '開車嗨歌', '懷舊粵語', '民謠', '純音樂']);

let chartAbortSignal = { aborted: false };
let favoriteAbortSignal = { aborted: false };
let playlistAbortSignal = { aborted: false };
let cloudAbortSignal = { aborted: false };

const carDrivingScenes: Array<{ id: PersonalFmMode; label: string; tag: string }> = [
  { id: 'peak', label: '通勤提神', tag: '動感節拍' },
  { id: 'normal', label: '高速巡航', tag: '順暢連播' },
  { id: 'radio', label: '夜行獨處', tag: '舒緩人聲' },
  { id: 'small', label: '寶藏發現', tag: '小眾耐聽' },
];

const carSearchSources = computed(() => [
  { id: 'kugou', label: '酷狗' },
  ...plugins.searchProviders.map((sp) => ({
    id: sp.id,
    label: sp.label.replace(/源$/, '') || sp.badge || sp.label,
  })),
]);

const carSleepChoices: Array<{ id: SleepTimerMode; label: string }> = [
  { id: 'off', label: '關閉' },
  { id: 'track', label: '本曲後停' },
  { id: '15', label: '15 分鐘' },
  { id: '30', label: '30 分鐘' },
  { id: '60', label: '60 分鐘' },
];

const primaryRailTabs: Array<{ id: CarTabId; label: string; icon: any }> = [
  { id: 'discover', label: '發現', icon: iconCompass },
  { id: 'favorites', label: '喜歡', icon: iconHeart },
  { id: 'playlists', label: '播放清單', icon: iconPlaylist },
  { id: 'fm', label: '電台', icon: iconRadio },
  { id: 'cloud', label: '雲端硬碟', icon: iconCloud },
  { id: 'local', label: '本地', icon: iconDeviceSdCard },
  { id: 'search', label: '搜尋', icon: iconSearch },
];

const fmChoices: Array<{ id: PersonalFmMode; label: string; sub: string }> = [
  { id: 'normal', label: '駕車漫遊 FM', sub: '貼合聽歌口味，全程自動連播' },
  { id: 'peak', label: '高速提神 FM', sub: '明快節拍與熱門精選，長途解乏' },
  { id: 'small', label: '小眾發現 FM', sub: '避開千篇一律，發掘寶藏曲目' },
  { id: 'radio', label: '夜行舒緩 FM', sub: '柔和人聲與輕緩旋律，夜間巡航' },
];

const formFactorChoices: Array<{ id: UiFormFactorOverride; label: string }> = [
  { id: 'auto', label: '自動識別' },
  { id: 'car', label: '車機駕駛艙' },
  { id: 'mobile', label: '手機平板' },
  { id: 'tv', label: '電視大屏' },
];

const tabHeadingMap: Record<CarTabId, string> = {
  discover: '為你發現',
  favorites: '我喜歡的音樂',
  playlists: '我的播放清單',
  fm: '私人漫遊 FM',
  cloud: '音樂雲端硬碟',
  local: '本地曲庫',
  search: '語音與搜尋',
  settings: '駕駛艙偏好',
};

const carEqPresets: Array<{ id: Exclude<EqPresetId, 'custom'>; label: string; sub: string }> = [
  { id: 'flat', label: '原聲直出', sub: '忠實還原無損母帶動態' },
  { id: 'live', label: '車載環繞', sub: '拓寬車廂聲場與空間包圍感' },
  { id: 'bass', label: '澎湃低音', sub: '強化低頻下潛與鼓點衝擊力' },
  { id: 'vocal', label: '清晰人聲', sub: '對抗胎噪風噪，突出人聲解析' },
  { id: 'pop', label: '流行質感', sub: '明快通透，適合華語流行金曲' },
  { id: 'night', label: '夜間輕柔', sub: '收斂高頻刺耳感，深夜久聽不累' },
];

const song = computed(() => player.currentSong);
const durationMs = computed(() => Math.max(1, player.durationMs || (song.value?.duration || 0) * 1000));
const displayMs = computed(() => (isDraggingScrub.value ? Math.round(dragRatio.value * durationMs.value) : nowMs.value));
const progressPct = computed(() => Math.max(0, Math.min(100, (displayMs.value / durationMs.value) * 100)));

const climaxBandStyle = computed(() => {
  const c = player.climaxRange;
  if (!c || durationMs.value <= 0) return null;
  const left = Math.max(0, Math.min(96, (c.startMs / durationMs.value) * 100));
  const width = Math.max(3, Math.min(100 - left, ((c.endMs - c.startMs) / durationMs.value) * 100));
  return { left: `${left}%`, width: `${width}%` };
});

const activeLyricIndex = computed(() => {
  const lines = player.lyrics.lines;
  if (!lines.length) return -1;
  const t = nowMs.value + 80;
  let ans = 0;
  for (let i = 0; i < lines.length; i += 1) {
    if (lines[i].startMs <= t) ans = i;
    else break;
  }
  return ans;
});

const currentLyricText = computed(() => {
  const lines = player.lyrics.lines;
  if (!lines.length) return song.value ? '輕點查看歌詞' : '從右側挑選音樂即刻啟程';
  return (lines[activeLyricIndex.value] || lines[0])?.text || '';
});

const playModeIcon = computed(() => {
  if (player.playMode === 'repeat-one') return iconRepeatOnce;
  if (player.playMode === 'shuffle') return iconArrowsShuffle;
  return iconRepeat;
});

const playModeLabel = computed(() => {
  if (player.playMode === 'repeat-one') return '單曲';
  if (player.playMode === 'shuffle') return '隨機';
  return '循環';
});

const activeEqShortLabel = computed(() => {
  const match = carEqPresets.find((p) => p.id === settings.eqPreset);
  return match && match.id !== 'flat' ? match.label.slice(0, 2) : '音效';
});

const discoverTrackList = computed(() => {
  if (discoverSub.value === 'charts') return openedChartSongs.value;
  if (discoverSub.value === 'queue') return player.queue;
  if (discoverSub.value === 'recent') return player.recentPlays;
  return dailySongs.value.length ? dailySongs.value : player.queue;
});

const localFolders = computed(() => {
  const seen = new Set<string>();
  for (const s of localSongs.value) {
    const f = String(s.folderName || '').trim();
    if (f) seen.add(f);
  }
  return Array.from(seen).slice(0, 12);
});

const filteredLocalSongs = computed(() => {
  if (!selectedLocalFolder.value) return localSongs.value;
  return localSongs.value.filter((s) => s.folderName === selectedLocalFolder.value);
});

const discoverSlice = useProgressiveRenderLimit(() => discoverTrackList.value.length, {
  initial: 120,
  batchSize: 120,
});
const favoriteSlice = useProgressiveRenderLimit(() => favoriteSongs.value.length, {
  initial: 120,
  batchSize: 120,
});
const openedPlaylistSlice = useProgressiveRenderLimit(() => openedPlaylistSongs.value.length, {
  initial: 120,
  batchSize: 120,
});
const cloudSlice = useProgressiveRenderLimit(() => cloudSongs.value.length, {
  initial: 120,
  batchSize: 120,
});
const localSlice = useProgressiveRenderLimit(() => filteredLocalSongs.value.length, {
  initial: 120,
  batchSize: 120,
});

const visibleDiscoverSongs = computed(() =>
  discoverTrackList.value.slice(0, discoverSlice.visibleCount.value),
);
const visibleFavoriteSongs = computed(() =>
  favoriteSongs.value.slice(0, favoriteSlice.visibleCount.value),
);
const visibleOpenedPlaylistSongs = computed(() =>
  openedPlaylistSongs.value.slice(0, openedPlaylistSlice.visibleCount.value),
);
const visibleCloudSongs = computed(() =>
  cloudSongs.value.slice(0, cloudSlice.visibleCount.value),
);
const visibleLocalSongs = computed(() =>
  filteredLocalSongs.value.slice(0, localSlice.visibleCount.value),
);

const activeListProgressBadge = computed(() => {
  if (activeTab.value === 'favorites') {
    const total = Math.max(favoriteTotal.value, favoriteSongs.value.length);
    if (favoriteSyncing.value && total > 0) {
      return `同步中 ${Math.min(favoriteLoadedCount.value || favoriteSongs.value.length, total)} / ${total} 首`;
    }
    return total > 0 ? `共 ${total} 首` : '';
  }
  if (activeTab.value === 'playlists' && openedPlaylist.value) {
    const total = Math.max(openedPlaylistTotal.value, openedPlaylistSongs.value.length, openedPlaylist.value.trackCount || 0);
    if (openedPlaylistSyncing.value && total > 0) {
      return `同步中 ${Math.min(openedPlaylistLoadedCount.value || openedPlaylistSongs.value.length, total)} / ${total} 首`;
    }
    return total > 0 ? `共 ${total} 首` : '';
  }
  if (activeTab.value === 'cloud') {
    const total = Math.max(cloudTotal.value, cloudSongs.value.length);
    if (cloudSyncing.value && total > 0) {
      return `同步中 ${Math.min(cloudLoadedCount.value || cloudSongs.value.length, total)} / ${total} 首`;
    }
    return total > 0 ? `共 ${total} 首` : '';
  }
  return '';
});

function playAllTracks(list: Song[]) {
  if (!list.length) return;
  echoSystem.haptic('medium');
  void player.playQueue(list, 0);
}

function shufflePlayTracks(list: Song[]) {
  if (!list.length) return;
  echoSystem.haptic('medium');
  const idx = Math.floor(Math.random() * list.length);
  void player.playQueue(list, idx, 'shuffle');
}

function onCarFeedScroll(ev: Event) {
  if (activeTab.value === 'favorites') {
    favoriteSlice.handleScroll(ev);
  } else if (activeTab.value === 'playlists' && openedPlaylist.value) {
    openedPlaylistSlice.handleScroll(ev);
  } else if (activeTab.value === 'cloud') {
    cloudSlice.handleScroll(ev);
  } else if (activeTab.value === 'local') {
    localSlice.handleScroll(ev);
  } else if (activeTab.value === 'discover') {
    discoverSlice.handleScroll(ev);
  }
}

watch(discoverSub, () => {
  discoverSlice.reset();
});

watch(selectedLocalFolder, () => {
  localSlice.reset();
});

function getCarWordSweepStyle(w: LyricWord): Record<string, string> {
  const elapsed = nowMs.value - w.startMs;
  const dur = Math.max(60, w.durationMs || 180);
  const pct = Math.max(0, Math.min(100, (elapsed / dur) * 100));
  return {
    backgroundImage: `linear-gradient(90deg, #ffffff ${pct.toFixed(1)}%, rgba(255, 255, 255, 0.36) ${pct.toFixed(1)}%)`,
  };
}

function selectCarFormFactor(mode: UiFormFactorOverride) {
  echoSystem.haptic('selection');
  ui.clearFormFactorRevertTimer();
  settings.uiFormFactorMode = mode;
}

async function openCarChart(chart: RankChartSummary) {
  echoSystem.haptic('light');
  chartAbortSignal.aborted = true;
  const sig = { aborted: false };
  chartAbortSignal = sig;
  openedChart.value = chart;
  openedChartSongs.value = [];
  openedChartTotal.value = 0;
  openedChartLoading.value = true;
  discoverSlice.reset();
  try {
    const res = await kugouApi
      .fetchTopRankSongs(chart.rankId, {
        targetCount: 100,
        signal: sig,
        onProgress(batch, total) {
          if (sig.aborted) return;
          openedChartSongs.value = batch;
          openedChartTotal.value = Math.max(total, batch.length);
          if (batch.length > 0) openedChartLoading.value = false;
        },
      })
      .catch(() => ({ songs: [] as Song[], total: 0 }));
    if (!sig.aborted) {
      openedChartSongs.value = res.songs;
      openedChartTotal.value = Math.max(res.total, res.songs.length);
    }
  } finally {
    if (!sig.aborted) openedChartLoading.value = false;
  }
}

function closeCarChart() {
  chartAbortSignal.aborted = true;
  openedChart.value = null;
  openedChartSongs.value = [];
  openedChartTotal.value = 0;
  openedChartLoading.value = false;
}

watch(
  () => [lyricsModalOpen.value, lyricsRightMode.value, activeLyricIndex.value] as const,
  async ([isOpen, paneMode, idx]) => {
    if (!isOpen || paneMode !== 'lyrics' || idx < 0) return;
    await nextTick();
    const el = carLyricsScrollRef.value;
    if (!el) return;
    const activeNode = el.querySelector<HTMLElement>(`[data-car-lyric-idx="${idx}"]`);
    if (activeNode) {
      const targetTop = Math.max(0, activeNode.offsetTop - el.clientHeight * 0.36);
      el.scrollTo({ top: targetTop, behavior: 'smooth' });
    }
  },
);

function formatTime(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

function formatSongDur(sec?: number): string {
  const s = Math.max(0, Math.floor(Number(sec || 0)));
  if (s <= 0) return '';
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

function calcScrubRatio(ev: PointerEvent | MouseEvent, target: HTMLElement): number {
  const rect = target.getBoundingClientRect();
  if (rect.width <= 0) return 0;
  return Math.max(0, Math.min(1, (ev.clientX - rect.left) / rect.width));
}

function onScrubPointerDown(ev: PointerEvent) {
  const target = ev.currentTarget as HTMLElement | null;
  if (!target) return;
  target.setPointerCapture?.(ev.pointerId);
  isDraggingScrub.value = true;
  dragRatio.value = calcScrubRatio(ev, target);
}

function onScrubPointerMove(ev: PointerEvent) {
  if (!isDraggingScrub.value) return;
  const target = ev.currentTarget as HTMLElement | null;
  if (!target) return;
  dragRatio.value = calcScrubRatio(ev, target);
}

function onScrubPointerUp(ev: PointerEvent) {
  if (!isDraggingScrub.value) return;
  const target = ev.currentTarget as HTMLElement | null;
  if (target) {
    dragRatio.value = calcScrubRatio(ev, target);
    target.releasePointerCapture?.(ev.pointerId);
  }
  const targetMs = Math.round(dragRatio.value * durationMs.value);
  isDraggingScrub.value = false;
  nowMs.value = targetMs;
  void player.seek(targetMs);
}

function jumpToClimax() {
  const c = player.climaxRange;
  if (!c) return;
  echoSystem.haptic('light');
  nowMs.value = c.startMs;
  void player.seek(c.startMs);
  ui.showToast('已跳轉至副歌高潮');
}

function selectCarEq(preset: Exclude<EqPresetId, 'custom'>, label: string) {
  echoSystem.haptic('selection');
  settings.applyEqPreset(preset);
  ui.showToast(`已切換車載音效：${label}`);
  eqModalOpen.value = false;
}

function stopCarQrPoll() {
  if (qrPollTimer) {
    clearInterval(qrPollTimer);
    qrPollTimer = null;
  }
}

async function openCarQrLogin() {
  echoSystem.haptic('light');
  qrModalOpen.value = true;
  await refreshCarLoginQr();
}

function closeCarQrLogin() {
  qrModalOpen.value = false;
  stopCarQrPoll();
}

async function refreshCarLoginQr() {
  stopCarQrPoll();
  qrStatus.value = '正在生成車機專屬掃碼憑證…';
  try {
    const res = await kugouApi.createLoginQr();
    qrKey = res.key;
    qrDataUrl.value = res.qrImg || (await QRCode.toDataURL(res.url, { width: 200, margin: 1 }));
    qrStatus.value = '使用手機酷狗音樂 App 掃一掃，免輸手機號 3 秒同步全部播放清單與雲端硬碟';
    qrPollTimer = setInterval(async () => {
      if (!qrKey || accounts.isLoggedIn || !qrModalOpen.value) {
        stopCarQrPoll();
        return;
      }
      try {
        const chk = await kugouApi.checkLoginQr(qrKey);
        const d = chk?.body?.data || {};
        const st = Number(d.status ?? -1);
        if (st === 2) {
          qrStatus.value = '已掃描，請在手機端點擊確認登入…';
        } else if (st === 4 && d.token && d.userid) {
          stopCarQrPoll();
          await accounts.addOrUpdateAccount({
            userid: String(d.userid),
            token: String(d.token),
            nickname: String(d.nickname || '酷狗音樂人'),
            avatar: String(d.pic || ''),
            addedAt: Date.now(),
            lastUsedAt: Date.now(),
          });
          qrModalOpen.value = false;
          ui.showToast('車機端掃碼登入成功');
          void loadDiscover();
          void loadPlaylistsAndFavorites();
        } else if (st === 0) {
          qrStatus.value = '二維碼已過期，請輕點重新整理二維碼';
          stopCarQrPoll();
        }
      } catch {
        // retry on next tick
      }
    }, 2500);
  } catch {
    qrStatus.value = '二維碼暫不可用，請檢查車機網路連線後點重新整理';
    qrDataUrl.value = await QRCode.toDataURL('melune://car/login', { width: 200, margin: 1 }).catch(() => '');
  }
}

function toggleDayNight() {
  echoSystem.haptic('selection');
  settings.appearance = settings.isDark ? 'light' : 'dark';
}

async function toggleKeepScreenOn() {
  keepScreenOn.value = !keepScreenOn.value;
  await echoSystem.setKeepScreenOn(keepScreenOn.value);
}

async function loadDiscover() {
  const [daily, ranks] = await Promise.all([
    accounts.isLoggedIn ? kugouApi.getEverydayRecommend().catch(() => []) : Promise.resolve([]),
    kugouApi.getRankList().catch(() => []),
  ]);
  rankCharts.value = ranks.slice(0, 12);
  if (daily.length) {
    dailySongs.value = daily;
  } else if (ranks.length) {
    const top = await kugouApi.fetchTopRankSongs(ranks[0].rankId, { targetCount: 50 }).catch(() => ({ songs: [] }));
    dailySongs.value = top.songs;
  }
}

async function loadFavoriteTracks(fav: PlaylistSummary, force = false) {
  favoriteAbortSignal.aborted = true;
  const sig = { aborted: false };
  favoriteAbortSignal = sig;
  if (!favoriteSongs.value.length) {
    favoriteLoading.value = true;
  }
  favoriteSyncing.value = true;
  favoriteTotal.value = Math.max(favoriteTotal.value, fav.trackCount || 0);
  try {
    await loadFullPlaylistWithSnapshot(fav, {
      forceRefresh: force,
      defaultSort: settings.defaultPlaylistSort,
      signal: sig,
      onUpdate(update) {
        if (sig.aborted) return;
        favoriteSongs.value = update.songs;
        favoriteTotal.value = update.total;
        favoriteLoadedCount.value = update.loadedCount;
        favoriteSyncing.value = update.syncing;
        if (update.songs.length > 0 || update.done) {
          favoriteLoading.value = false;
        }
      },
      onFavoritesSynced(listId, songs, globalCollectionId) {
        void player.syncFavoritesFromPlaylist(listId, songs, globalCollectionId);
      },
    });
  } finally {
    if (!sig.aborted) {
      favoriteLoading.value = false;
      favoriteSyncing.value = false;
    }
  }
}

async function loadPlaylistsAndFavorites(force = false) {
  if (!accounts.isLoggedIn) return;
  await playlistsStore.fetchPlaylists(force).catch(() => {});
  const pls = playlistsStore.playlists;
  const fav = pls.find((p) => p.isFavorite) || pls[0];
  if (fav && (force || !favoriteSongs.value.length)) {
    void loadFavoriteTracks(fav, force);
  }
}

async function openPlaylist(pl: PlaylistSummary, force = false) {
  echoSystem.haptic('light');
  playlistAbortSignal.aborted = true;
  const sig = { aborted: false };
  playlistAbortSignal = sig;
  const samePlaylist =
    openedPlaylist.value &&
    (openedPlaylist.value.globalCollectionId === pl.globalCollectionId ||
      (pl.listId && openedPlaylist.value.listId === pl.listId));
  openedPlaylist.value = pl;
  if (!samePlaylist) {
    openedPlaylistSongs.value = [];
    openedPlaylistSlice.reset();
  }
  openedPlaylistTotal.value = Math.max(pl.trackCount || 0, openedPlaylistSongs.value.length);
  openedPlaylistLoadedCount.value = openedPlaylistSongs.value.length;
  openedPlaylistLoading.value = openedPlaylistSongs.value.length === 0;
  openedPlaylistSyncing.value = true;
  try {
    await loadFullPlaylistWithSnapshot(pl, {
      forceRefresh: force,
      defaultSort: settings.defaultPlaylistSort,
      signal: sig,
      onUpdate(update) {
        if (sig.aborted) return;
        openedPlaylistSongs.value = update.songs;
        openedPlaylistTotal.value = update.total;
        openedPlaylistLoadedCount.value = update.loadedCount;
        openedPlaylistSyncing.value = update.syncing;
        if (update.songs.length > 0 || update.done) {
          openedPlaylistLoading.value = false;
        }
      },
      onFavoritesSynced(listId, songs, globalCollectionId) {
        void player.syncFavoritesFromPlaylist(listId, songs, globalCollectionId);
      },
    });
  } finally {
    if (!sig.aborted) {
      openedPlaylistLoading.value = false;
      openedPlaylistSyncing.value = false;
    }
  }
}

function closeOpenedPlaylist() {
  playlistAbortSignal.aborted = true;
  openedPlaylist.value = null;
  openedPlaylistSongs.value = [];
  openedPlaylistTotal.value = 0;
  openedPlaylistLoadedCount.value = 0;
  openedPlaylistLoading.value = false;
  openedPlaylistSyncing.value = false;
  openedPlaylistSlice.reset();
}

async function loadCloud(force = false) {
  cloudAbortSignal.aborted = true;
  if (!accounts.isLoggedIn) {
    cloudSongs.value = [];
    cloudTotal.value = 0;
    cloudLoadedCount.value = 0;
    cloudLoading.value = false;
    cloudSyncing.value = false;
    return;
  }
  if (!force && cloudSongs.value.length > 0 && !cloudSyncing.value) return;
  const sig = { aborted: false };
  cloudAbortSignal = sig;
  if (!cloudSongs.value.length) cloudLoading.value = true;
  cloudSyncing.value = true;
  cloudSlice.reset();
  try {
    const res = await kugouApi
      .fetchAllCloudSongs({
        pageSize: 100,
        maxPages: 25,
        signal: sig,
        onProgress(batch, total, done) {
          if (sig.aborted) return;
          cloudSongs.value = batch;
          cloudTotal.value = Math.max(total, batch.length);
          cloudLoadedCount.value = batch.length;
          cloudSyncing.value = !done;
          if (batch.length > 0 || done) cloudLoading.value = false;
        },
      })
      .catch(() => ({ songs: cloudSongs.value, total: cloudTotal.value }));
    if (!sig.aborted) {
      cloudSongs.value = res.songs;
      cloudTotal.value = Math.max(res.total, res.songs.length);
      cloudLoadedCount.value = res.songs.length;
    }
  } finally {
    if (!sig.aborted) {
      cloudLoading.value = false;
      cloudSyncing.value = false;
    }
  }
}

async function loadLocalMusic() {
  const res = await echoSystem.scanLocalAudio({ minDurationSec: 10, limit: 300, excludeRecordings: true }).catch(() => ({
    granted: false,
    tracks: [],
    total: 0,
    folders: [],
  }));
  localSongs.value = res.tracks.map((t) => ({
    id: t.id,
    hash: '',
    title: t.title || t.fileName,
    artist: t.artist || '本地車機曲庫',
    album: t.album || t.folder || '本地音樂',
    folderName: String(t.folder || '預設目錄').trim() || '預設目錄',
    duration: t.duration,
    coverUrl: t.coverUrl || '',
    resolvedUrl: t.contentUri,
    sourceTag: t.format ? `本地 ${t.format}` : '本地音訊',
    codec: t.codec || undefined,
    bitDepth: t.bitDepth || undefined,
    sampleRate: t.sampleRate || undefined,
    bitrateKbps: t.bitrateKbps || undefined,
    motionCover: t.motionCover || undefined,
  }));
}

function updateCarClock() {
  const d = new Date();
  clockText.value = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

function triggerCarDrivingScene(scene: { id: PersonalFmMode; label: string }) {
  echoSystem.haptic('medium');
  void player.playPersonalFm({ mode: scene.id });
  ui.showToast(`已開啟「${scene.label}」駕駛場景`);
}

function toggleCarLyricsLarge() {
  echoSystem.haptic('selection');
  carLyricsLarge.value = !carLyricsLarge.value;
  ui.showToast(carLyricsLarge.value ? '已切換駕駛安全大字歌詞' : '已恢復標準歌詞字號', 1600);
}

function selectCarSearchSource(sourceId: string) {
  echoSystem.haptic('selection');
  searchSourceId.value = sourceId;
  if (searchQuery.value.trim()) {
    void runSearch(searchQuery.value);
  }
}

async function runSearch(kw?: string) {
  const query = (kw ?? searchQuery.value).trim();
  if (!query) return;
  searchQuery.value = query;
  searching.value = true;
  try {
    if (searchSourceId.value !== 'kugou') {
      const exists = plugins.searchProviders.some((p) => p.id === searchSourceId.value);
      if (exists) {
        const res = await plugins.searchViaProvider(searchSourceId.value, query, 1, 25).catch(() => ({
          songs: [] as Song[],
          total: 0,
        }));
        searchResults.value = res.songs;
        return;
      }
      searchSourceId.value = 'kugou';
    }
    const res = await kugouApi.searchSongs(query, 1, 25).catch(() => ({ songs: [] as Song[] }));
    searchResults.value = res.songs;
  } finally {
    searching.value = false;
  }
}

function onCarHardwareKey(ev: KeyboardEvent) {
  const tag = (ev.target as HTMLElement | null)?.tagName;
  const typing = tag === 'INPUT' || tag === 'TEXTAREA';
  if (ev.key === 'MediaPlayPause') {
    ev.preventDefault();
    void player.togglePlay();
  } else if (ev.key === 'MediaTrackNext') {
    ev.preventDefault();
    void player.next();
  } else if (ev.key === 'MediaTrackPrevious') {
    ev.preventDefault();
    void player.previous(true);
  } else if (ev.key === 'Escape' && !typing) {
    if (qrModalOpen.value) closeCarQrLogin();
    else if (eqModalOpen.value) eqModalOpen.value = false;
    else if (lyricsModalOpen.value) lyricsModalOpen.value = false;
    else if (openedPlaylist.value) closeOpenedPlaylist();
    else if (openedChart.value) closeCarChart();
  }
}

function selectTab(id: CarTabId) {
  echoSystem.haptic('selection');
  activeTab.value = id;
  closeOpenedPlaylist();
  if (id === 'favorites') {
    favoriteSlice.reset();
    void loadPlaylistsAndFavorites();
  } else if (id === 'playlists') {
    void loadPlaylistsAndFavorites();
  } else if (id === 'cloud') {
    void loadCloud();
  } else if (id === 'local') {
    localSlice.reset();
    void loadLocalMusic();
  } else if (id === 'discover') {
    discoverSlice.reset();
  }
}

onMounted(() => {
  updateCarClock();
  nowMs.value = player.getInterpolatedTimeMs();
  let tickCount = 0;
  tickTimer = setInterval(() => {
    nowMs.value = player.getInterpolatedTimeMs();
    tickCount += 1;
    if (tickCount % 25 === 0) updateCarClock();
  }, 200);
  window.addEventListener('keydown', onCarHardwareKey);

  void loadDiscover();
  if (accounts.isLoggedIn) {
    void loadPlaylistsAndFavorites();
  }
  void echoSystem.setKeepScreenOn(keepScreenOn.value);

  if (settings.carAutoResumeOnLaunch && player.queue.length > 0 && !player.isPlaying) {
    autoResumeTimer = setTimeout(() => {
      autoResumeTimer = null;
      if (settings.carAutoResumeOnLaunch && player.queue.length > 0 && !player.isPlaying) {
        void player.togglePlay(true).catch(() => {});
      }
    }, 600);
  }
});

onUnmounted(() => {
  chartAbortSignal.aborted = true;
  favoriteAbortSignal.aborted = true;
  playlistAbortSignal.aborted = true;
  cloudAbortSignal.aborted = true;
  if (tickTimer) clearInterval(tickTimer);
  if (autoResumeTimer) clearTimeout(autoResumeTimer);
  window.removeEventListener('keydown', onCarHardwareKey);
  stopCarQrPoll();
  void echoSystem.setKeepScreenOn(false);
});
</script>

<template>
  <div
    class="car-root"
    :class="settings.isDark ? 'is-dark' : 'is-light'"
    data-car-shell
  >
    <!-- Seamless full-bleed album-artwork ambient glow -->
    <div
      class="car-ambient-wash"
      :style="song?.coverUrl ? { backgroundImage: `url(${JSON.stringify(song.coverUrl)})` } : undefined"
      aria-hidden="true"
    />
    <div class="car-ambient-scrim" aria-hidden="true" />

    <!-- ZONE 1: Slim 68px CarPlay / HarmonyOS Vertical Icon Rail with Official Brand Mark -->
    <nav class="car-rail" aria-label="車機導航" data-car-rail>
      <button
        type="button"
        class="car-rail-brand"
        aria-label="迷音 MIYIN 車機"
        data-car-brand
        @click="selectTab('discover')"
      >
        <PureToneMark :size="28" class="rounded-[8px]" />
      </button>

      <div class="car-rail-group is-scroll">
        <button
          v-for="tab in primaryRailTabs"
          :key="tab.id"
          type="button"
          class="car-rail-btn"
          :class="{ 'is-active': activeTab === tab.id }"
          :data-car-tab="tab.id"
          :aria-label="tab.label"
          @click="selectTab(tab.id)"
        >
          <Icon :icon="tab.icon" class="w-5 h-5 shrink-0" />
          <span class="car-rail-label">{{ tab.label }}</span>
        </button>
      </div>

      <div class="car-rail-group is-bottom">
        <button
          type="button"
          class="car-rail-btn"
          :class="{ 'is-active': activeTab === 'settings' }"
          data-car-tab="settings"
          aria-label="設定"
          @click="selectTab('settings')"
        >
          <Icon :icon="iconSettings" class="w-5 h-5 shrink-0" />
          <span class="car-rail-label">設定</span>
        </button>
      </div>
    </nav>

    <!-- ZONE 2: Borderless Center-Left Now Playing Cockpit -->
    <section class="car-player-stage" data-car-player-deck>
      <div class="car-cockpit-status" data-car-status-bar>
        <span class="car-cockpit-clock tabular-nums">{{ clockText }}</span>
        <span class="car-cockpit-quality-pill">
          <span class="car-live-dot" :class="{ 'is-playing': player.isPlaying }" />
          <span>{{ player.sourceTag || (settings.quality === 'high' ? 'Hi-Res' : settings.quality.toUpperCase()) }}</span>
        </span>
      </div>

      <div class="car-stage-hero">
        <button
          type="button"
          class="car-artwork-frame"
          aria-label="查看全屏歌詞"
          @click="lyricsModalOpen = true"
        >
          <Transition name="car-art-swap" mode="out-in">
            <img v-if="song?.coverUrl" :key="song.id || song.coverUrl" :src="song.coverUrl" alt="" class="car-artwork-img" />
            <Icon v-else key="empty-art" :icon="iconMusic" class="w-16 h-16 opacity-35" />
          </Transition>
        </button>

        <div class="car-meta-block">
          <h1 class="car-song-title">{{ song?.title || '迷音 MIYIN' }}</h1>
          <p class="car-song-artist">{{ song?.artist || '車載駕駛艙 · 隨時啟程' }}</p>
        </div>

        <button
          type="button"
          class="car-lyric-line"
          data-car-lyric-peek
          @click="lyricsModalOpen = true"
        >
          {{ currentLyricText }}
        </button>
      </div>

      <!-- Tactile Drag Progress Scrubber + Climax Band & One-Tap Chorus Jump -->
      <div class="car-scrubber-wrap">
        <div
          class="car-scrubber-hit touch-none"
          @pointerdown="onScrubPointerDown"
          @pointermove="onScrubPointerMove"
          @pointerup="onScrubPointerUp"
          @pointercancel="isDraggingScrub = false"
        >
          <div class="car-scrubber-track">
            <div v-if="climaxBandStyle" class="car-climax-band" :style="climaxBandStyle" />
            <div class="car-scrubber-fill" :style="{ width: `${progressPct}%` }" />
          </div>
        </div>
        <div class="car-time-row">
          <span>{{ formatTime(displayMs) }}</span>
          <div class="flex items-center gap-1.5">
            <span>{{ player.sourceTag || settings.quality.toUpperCase() }}</span>
            <button
              v-if="player.climaxRange"
              type="button"
              class="car-climax-chip"
              data-car-jump-climax
              @click="jumpToClimax"
            >
              <Icon :icon="iconBolt" class="w-3 h-3" />
              <span>副歌</span>
            </button>
          </div>
          <span>{{ formatTime(durationMs) }}</span>
        </div>
      </div>

      <!-- High-Contrast Blind-Touch Transport Controls -->
      <div class="car-controls-row" data-car-transport>
        <button
          type="button"
          class="car-ctrl-skip"
          aria-label="上一首"
          data-car-btn-prev
          @click="echoSystem.haptic('medium'); player.previous(true)"
        >
          <Icon :icon="iconPlayerSkipBackFilled" class="w-7 h-7" />
        </button>

        <button
          type="button"
          class="car-ctrl-play"
          aria-label="播放暫停"
          data-car-btn-play
          @click="echoSystem.haptic('medium'); player.togglePlay()"
        >
          <Icon :icon="player.isPlaying ? iconPlayerPauseFilled : iconPlayerPlayFilled" class="w-8.5 h-8.5" />
        </button>

        <button
          type="button"
          class="car-ctrl-skip"
          aria-label="下一首"
          data-car-btn-next
          @click="echoSystem.haptic('medium'); player.next()"
        >
          <Icon :icon="iconPlayerSkipForwardFilled" class="w-7 h-7" />
        </button>
      </div>

      <!-- Symmetric 4-Pill Minimal Cockpit Utilities -->
      <div class="car-subtools-row" data-car-subtools>
        <button
          type="button"
          class="car-ghost-pill"
          :class="{ 'is-active': player.isCurrentFavorite }"
          aria-label="喜歡歌曲"
          :disabled="!song"
          @click="song && player.toggleFavorite(song)"
        >
          <Icon
            :icon="player.isCurrentFavorite ? iconHeartFilled : iconHeart"
            class="w-4.5 h-4.5 shrink-0"
            :class="player.isCurrentFavorite ? 'text-[#fa2d48]' : ''"
          />
          <span>喜歡</span>
        </button>

        <button
          type="button"
          class="car-ghost-pill"
          aria-label="切換播放模式"
          @click="player.cyclePlayMode()"
        >
          <Icon :icon="playModeIcon" class="w-4.5 h-4.5 shrink-0" />
          <span>{{ playModeLabel }}</span>
        </button>

        <button
          type="button"
          class="car-ghost-pill"
          :class="{ 'is-active': settings.eqPreset !== 'flat' }"
          data-car-eq-trigger
          @click="echoSystem.haptic('light'); eqModalOpen = true"
        >
          <Icon :icon="iconAdjustments" class="w-4.5 h-4.5 shrink-0" />
          <span>{{ activeEqShortLabel }}</span>
        </button>

        <button
          type="button"
          class="car-ghost-pill"
          data-car-daynight-toggle
          @click="toggleDayNight"
        >
          <Icon :icon="settings.isDark ? iconSun : iconMoon" class="w-4.5 h-4.5 shrink-0" />
          <span>{{ settings.isDark ? '日間' : '夜間' }}</span>
        </button>
      </div>
    </section>

    <!-- ZONE 3: Borderless Right Editorial Content Feed -->
    <section class="car-feed-stage" data-car-browser>
      <header class="car-feed-header">
        <div v-if="activeTab === 'discover'" class="car-seg-bar" data-car-discover-seg>
          <button
            type="button"
            class="car-seg-btn"
            :class="{ 'is-active': discoverSub === 'recommend' }"
            data-car-sub="recommend"
            @click="discoverSub = 'recommend'"
          >
            推薦
          </button>
          <button
            type="button"
            class="car-seg-btn"
            :class="{ 'is-active': discoverSub === 'charts' }"
            data-car-sub="charts"
            @click="discoverSub = 'charts'; closeCarChart()"
          >
            榜單
          </button>
          <button
            type="button"
            class="car-seg-btn"
            :class="{ 'is-active': discoverSub === 'queue' }"
            data-car-sub="queue"
            @click="discoverSub = 'queue'"
          >
            佇列 ({{ player.queue.length }})
          </button>
          <button
            type="button"
            class="car-seg-btn"
            :class="{ 'is-active': discoverSub === 'recent' }"
            data-car-sub="recent"
            @click="discoverSub = 'recent'"
          >
            最近
          </button>
        </div>
        <div v-else class="flex items-center gap-2.5 min-w-0 flex-1">
          <h2 class="car-feed-title truncate">
            {{ activeTab === 'playlists' && openedPlaylistName ? openedPlaylistName : tabHeadingMap[activeTab] }}
          </h2>
          <span
            v-if="activeListProgressBadge"
            class="car-count-pill"
            :class="{ 'is-syncing': favoriteSyncing || openedPlaylistSyncing || cloudSyncing }"
            data-car-progress-badge
          >
            <span v-if="favoriteSyncing || openedPlaylistSyncing || cloudSyncing" class="car-sync-dot" aria-hidden="true" />
            <span>{{ activeListProgressBadge }}</span>
          </span>
        </div>

        <div class="car-header-actions">
          <template v-if="activeTab === 'discover'">
            <button
              type="button"
              class="car-action-chip is-accent"
              @click="discoverTrackList.length ? playAllTracks(discoverTrackList) : player.playPersonalFm({ mode: 'normal' })"
            >
              <Icon :icon="iconPlayerPlayFilled" class="w-4 h-4" />
              <span>播放全部</span>
            </button>
            <button
              v-if="!accounts.isLoggedIn"
              type="button"
              class="car-action-chip"
              data-car-qr-login-trigger
              @click="openCarQrLogin"
            >
              <Icon :icon="iconQrcode" class="w-4 h-4" />
              <span>掃碼登入</span>
            </button>
            <button
              v-else
              type="button"
              class="car-action-chip"
              @click="player.playPersonalFm({ mode: 'peak' }); ui.showToast('已開啟高速提神 FM')"
            >
              <Icon :icon="iconRadio" class="w-4 h-4" />
              <span>私人 FM</span>
            </button>
          </template>
          <template v-else-if="activeTab === 'favorites' && accounts.isLoggedIn">
            <button
              v-if="favoriteSongs.length"
              type="button"
              class="car-action-chip is-accent"
              data-car-fav-play-all
              @click="playAllTracks(favoriteSongs)"
            >
              <Icon :icon="iconPlayerPlayFilled" class="w-4 h-4" />
              <span>播放全部</span>
            </button>
            <button
              v-if="favoriteSongs.length"
              type="button"
              class="car-action-chip"
              data-car-fav-shuffle
              @click="shufflePlayTracks(favoriteSongs)"
            >
              <Icon :icon="iconArrowsShuffle" class="w-4 h-4" />
              <span>隨機</span>
            </button>
            <button
              type="button"
              class="car-action-chip !px-3"
              aria-label="重新整理喜歡播放清單"
              :disabled="favoriteSyncing"
              @click="loadPlaylistsAndFavorites(true)"
            >
              <Icon :icon="iconRefresh" class="w-4 h-4" :class="{ 'animate-spin': favoriteSyncing }" />
            </button>
          </template>
          <template v-else-if="activeTab === 'playlists' && openedPlaylist">
            <button
              v-if="openedPlaylistSongs.length"
              type="button"
              class="car-action-chip is-accent"
              data-car-playlist-play-all
              @click="playAllTracks(openedPlaylistSongs)"
            >
              <Icon :icon="iconPlayerPlayFilled" class="w-4 h-4" />
              <span>播放全部</span>
            </button>
            <button
              v-if="openedPlaylistSongs.length"
              type="button"
              class="car-action-chip"
              data-car-playlist-shuffle
              @click="shufflePlayTracks(openedPlaylistSongs)"
            >
              <Icon :icon="iconArrowsShuffle" class="w-4 h-4" />
              <span>隨機</span>
            </button>
            <button
              type="button"
              class="car-action-chip !px-3"
              aria-label="重新整理播放清單"
              :disabled="openedPlaylistSyncing"
              @click="openedPlaylist && openPlaylist(openedPlaylist, true)"
            >
              <Icon :icon="iconRefresh" class="w-4 h-4" :class="{ 'animate-spin': openedPlaylistSyncing }" />
            </button>
            <button
              type="button"
              class="car-action-chip"
              data-car-playlist-back
              @click="closeOpenedPlaylist"
            >
              返回播放清單
            </button>
          </template>
          <template v-else-if="activeTab === 'cloud' && accounts.isLoggedIn">
            <button
              v-if="cloudSongs.length"
              type="button"
              class="car-action-chip is-accent"
              data-car-cloud-play-all
              @click="playAllTracks(cloudSongs)"
            >
              <Icon :icon="iconPlayerPlayFilled" class="w-4 h-4" />
              <span>播放全部</span>
            </button>
            <button
              v-if="cloudSongs.length"
              type="button"
              class="car-action-chip"
              data-car-cloud-shuffle
              @click="shufflePlayTracks(cloudSongs)"
            >
              <Icon :icon="iconArrowsShuffle" class="w-4 h-4" />
              <span>隨機</span>
            </button>
            <button
              type="button"
              class="car-action-chip !px-3"
              aria-label="重新整理音樂雲端硬碟"
              :disabled="cloudSyncing"
              @click="loadCloud(true)"
            >
              <Icon :icon="iconRefresh" class="w-4 h-4" :class="{ 'animate-spin': cloudSyncing }" />
            </button>
          </template>
        </div>
      </header>

      <div class="car-feed-scroll" @scroll.passive="onCarFeedScroll">
        <Transition name="car-feed-swap" mode="out-in">
        <!-- DISCOVER / CHARTS / QUEUE / RECENT -->
        <div v-if="activeTab === 'discover'" :key="`discover-${discoverSub}-${openedChart?.rankId || ''}`">
          <template v-if="discoverSub === 'charts'">
            <div v-if="openedChart" class="space-y-2">
              <div class="flex items-center justify-between gap-2 pb-2 border-b border-[var(--car-hairline)]">
                <div class="flex items-center gap-2 min-w-0">
                  <span class="text-[16px] font-bold truncate">{{ openedChart.name }}</span>
                  <span v-if="openedChartSongs.length" class="car-count-pill">共 {{ openedChartSongs.length }} 首</span>
                </div>
                <div class="flex items-center gap-2 shrink-0">
                  <button
                    v-if="openedChartSongs.length"
                    type="button"
                    class="car-action-chip"
                    @click="shufflePlayTracks(openedChartSongs)"
                  >
                    <Icon :icon="iconArrowsShuffle" class="w-4 h-4" />
                    <span>隨機</span>
                  </button>
                  <button type="button" class="car-action-chip" @click="closeCarChart">
                    返回榜單
                  </button>
                </div>
              </div>
              <div v-if="openedChartLoading && !openedChartSongs.length" class="py-12 text-center text-[15px] opacity-60">正在載入榜單曲目…</div>
              <div v-else-if="!openedChartSongs.length" class="py-12 text-center text-[15px] opacity-60">暫無可展示榜單歌曲</div>
              <div v-else class="car-track-list">
                <button
                  v-for="(s, idx) in visibleDiscoverSongs"
                  :key="`${s.hash || s.id}_${idx}`"
                  type="button"
                  class="car-row"
                  :class="{ 'is-active': player.currentSong?.id === s.id }"
                  @click="player.playQueue(openedChartSongs, idx)"
                >
                  <img v-if="s.coverUrl" :src="s.coverUrl" alt="" class="car-row-cover" />
                  <span v-else class="car-row-cover flex items-center justify-center">
                    <Icon :icon="iconMusic" class="w-5 h-5 opacity-45" />
                  </span>
                  <span class="flex-1 min-w-0">
                    <span class="block car-row-title">{{ s.title }}</span>
                    <span class="block car-row-artist">{{ s.artist }}</span>
                  </span>
                  <span class="text-[13px] font-mono tabular-nums opacity-45 shrink-0">{{ formatSongDur(s.duration) }}</span>
                </button>
                <button
                  v-if="discoverSlice.hasMore.value"
                  type="button"
                  class="car-load-more-btn"
                  data-car-load-more
                  @click="discoverSlice.expandMore()"
                >
                  展開更多（已顯示 {{ discoverSlice.visibleCount.value }} / {{ openedChartSongs.length }} 首）
                </button>
              </div>
            </div>
            <div v-else class="car-playlist-grid" data-car-charts-grid>
              <button
                v-for="chart in rankCharts"
                :key="chart.rankId"
                type="button"
                class="car-poster-item"
                @click="openCarChart(chart)"
              >
                <img v-if="chart.coverUrl" :src="chart.coverUrl" alt="" class="car-poster-art" />
                <div v-else class="car-poster-art flex items-center justify-center">
                  <Icon :icon="iconTrophy" class="w-10 h-10 opacity-45" />
                </div>
                <div class="text-[14.5px] font-bold truncate">{{ chart.name }}</div>
                <div class="text-[12px] opacity-55 -mt-1 truncate">{{ chart.updateFrequency || '官方榜單' }}</div>
              </button>
            </div>
          </template>
          <div v-else-if="!discoverTrackList.length" class="py-16 text-center text-[16px] opacity-60">
            {{
              discoverSub === 'queue'
                ? '當前播放佇列為空，請從「推薦」點擊歌曲'
                : discoverSub === 'recent'
                  ? '暫無最近播放記錄'
                  : '正在拉取推薦曲目…'
            }}
          </div>
          <div v-else class="space-y-2.5">
            <!-- One-Tap Hands-Free Driving Scene Pills (Recommend tab) -->
            <div v-if="discoverSub === 'recommend'" class="car-scene-strip" data-car-scene-strip>
              <button
                v-for="sc in carDrivingScenes"
                :key="sc.id"
                type="button"
                class="car-scene-pill"
                :class="{ 'is-active': player.playMode === 'fm' && player.fmMode === sc.id }"
                :data-car-scene="sc.id"
                @click="triggerCarDrivingScene(sc)"
              >
                <span class="car-scene-pill-title">{{ sc.label }}</span>
                <span class="car-scene-pill-sub">{{ sc.tag }}</span>
              </button>
            </div>

            <div class="car-track-list">
              <button
                v-for="(s, idx) in visibleDiscoverSongs"
                :key="`${s.fileId || s.hash || s.id}_${idx}`"
                type="button"
                class="car-row"
                :class="{ 'is-active': player.currentSong?.id === s.id }"
                @click="player.playQueue(discoverTrackList, idx)"
              >
                <img v-if="s.coverUrl" :src="s.coverUrl" alt="" class="car-row-cover" />
                <span v-else class="car-row-cover flex items-center justify-center">
                  <Icon :icon="iconMusic" class="w-5 h-5 opacity-45" />
                </span>
                <span class="flex-1 min-w-0">
                  <span class="block car-row-title">{{ s.title }}</span>
                  <span class="block car-row-artist">{{ s.artist }}<span v-if="s.album"> · {{ s.album }}</span></span>
                </span>
                <span class="text-[13px] font-mono tabular-nums opacity-45 shrink-0">{{ formatSongDur(s.duration) }}</span>
              </button>
              <button
                v-if="discoverSlice.hasMore.value"
                type="button"
                class="car-load-more-btn"
                data-car-load-more
                @click="discoverSlice.expandMore()"
              >
                展開更多（已顯示 {{ discoverSlice.visibleCount.value }} / {{ discoverTrackList.length }} 首）
              </button>
            </div>
          </div>
        </div>

        <!-- FAVORITES -->
        <div v-else-if="activeTab === 'favorites'" key="favorites">
          <div v-if="!accounts.isLoggedIn" class="py-14 text-center space-y-4">
            <div class="text-[16px] opacity-60">登入酷狗帳號同步收藏播放清單</div>
            <button type="button" class="car-action-chip is-accent" @click="openCarQrLogin">
              <Icon :icon="iconQrcode" class="w-4 h-4" />
              <span>掃碼登入</span>
            </button>
          </div>
          <div v-else-if="favoriteLoading && !favoriteSongs.length" class="py-14 text-center space-y-2">
            <div class="text-[16px] opacity-65">正在同步「我喜歡的音樂」全部曲目…</div>
          </div>
          <div v-else-if="!favoriteSongs.length" class="py-14 text-center text-[16px] opacity-60">
            「我喜歡的音樂」暫時為空
          </div>
          <div v-else class="car-track-list" data-car-favorites-list>
            <button
              v-for="(s, idx) in visibleFavoriteSongs"
              :key="`${s.fileId || s.hash || s.id}_${idx}`"
              type="button"
              class="car-row"
              :class="{ 'is-active': player.currentSong?.id === s.id }"
              @click="player.playQueue(favoriteSongs, idx)"
            >
              <img v-if="s.coverUrl" :src="s.coverUrl" alt="" class="car-row-cover" />
              <span v-else class="car-row-cover flex items-center justify-center">
                <Icon :icon="iconMusic" class="w-5 h-5 opacity-45" />
              </span>
              <span class="flex-1 min-w-0">
                <span class="block car-row-title">{{ s.title }}</span>
                <span class="block car-row-artist">{{ s.artist }}</span>
              </span>
              <span class="text-[13px] font-mono tabular-nums opacity-45 shrink-0">{{ formatSongDur(s.duration) }}</span>
            </button>
            <button
              v-if="favoriteSlice.hasMore.value"
              type="button"
              class="car-load-more-btn"
              data-car-load-more
              @click="favoriteSlice.expandMore()"
            >
              展開更多（已顯示 {{ favoriteSlice.visibleCount.value }} / {{ favoriteSongs.length }} 首）
            </button>
          </div>
        </div>

        <!-- PLAYLISTS (Borderless Square Poster Grid -> Hairline Track List) -->
        <div
          v-else-if="activeTab === 'playlists'"
          :key="openedPlaylist ? `pl-${openedPlaylist.globalCollectionId || openedPlaylist.listId || openedPlaylist.id}` : 'playlists'"
        >
          <template v-if="openedPlaylist">
            <div v-if="openedPlaylistLoading && !openedPlaylistSongs.length" class="py-14 text-center space-y-2">
              <div class="text-[16px] opacity-65">正在全量同步「{{ openedPlaylist.name }}」…</div>
            </div>
            <div v-else-if="!openedPlaylistSongs.length" class="py-14 text-center text-[16px] opacity-60">
              該播放清單暫無可播放曲目
            </div>
            <div v-else class="car-track-list" data-car-playlist-tracks>
              <button
                v-for="(s, idx) in visibleOpenedPlaylistSongs"
                :key="`${s.fileId || s.hash || s.id}_${idx}`"
                type="button"
                class="car-row"
                :class="{ 'is-active': player.currentSong?.id === s.id }"
                @click="player.playQueue(openedPlaylistSongs, idx)"
              >
                <img v-if="s.coverUrl" :src="s.coverUrl" alt="" class="car-row-cover" />
                <span v-else class="car-row-cover flex items-center justify-center">
                  <Icon :icon="iconMusic" class="w-5 h-5 opacity-45" />
                </span>
                <span class="flex-1 min-w-0">
                  <span class="block car-row-title">{{ s.title }}</span>
                  <span class="block car-row-artist">{{ s.artist }}</span>
                </span>
                <span class="text-[13px] font-mono tabular-nums opacity-45 shrink-0">{{ formatSongDur(s.duration) }}</span>
              </button>
              <button
                v-if="openedPlaylistSlice.hasMore.value"
                type="button"
                class="car-load-more-btn"
                data-car-load-more
                @click="openedPlaylistSlice.expandMore()"
              >
                展開更多（已顯示 {{ openedPlaylistSlice.visibleCount.value }} / {{ openedPlaylistSongs.length }} 首）
              </button>
            </div>
          </template>
          <div v-else-if="!playlists.length" class="py-14 text-center space-y-4">
            <div class="text-[16px] opacity-60">
              {{ accounts.isLoggedIn ? '正在載入播放清單…' : '登入酷狗帳號同步自建與收藏播放清單' }}
            </div>
            <button v-if="!accounts.isLoggedIn" type="button" class="car-action-chip is-accent" @click="openCarQrLogin">
              <Icon :icon="iconQrcode" class="w-4 h-4" />
              <span>掃碼登入</span>
            </button>
          </div>
          <div v-else class="car-playlist-grid">
            <button
              v-for="pl in playlists"
              :key="pl.id"
              type="button"
              class="car-poster-item"
              @click="openPlaylist(pl)"
            >
              <img v-if="pl.coverUrl" :src="pl.coverUrl" alt="" class="car-poster-art" />
              <div v-else class="car-poster-art flex items-center justify-center">
                <Icon :icon="iconPlaylist" class="w-10 h-10 opacity-40" />
              </div>
              <div class="text-[15px] font-bold truncate">{{ pl.name }}</div>
              <div class="text-[12.5px] opacity-55 -mt-1">{{ pl.trackCount }} 首</div>
            </button>
          </div>
        </div>

        <!-- PERSONAL FM -->
        <div v-else-if="activeTab === 'fm'" key="fm">
          <div class="car-fm-grid">
            <button
              v-for="f in fmChoices"
              :key="f.id"
              type="button"
              class="car-fm-tile"
              :class="{ 'is-active': player.fmMode === f.id && player.playMode === 'fm' }"
              @click="player.playPersonalFm({ mode: f.id }); ui.showToast(`已切換 ${f.label}`)"
            >
              <Icon :icon="iconRadio" class="w-6 h-6 text-[#fa2d48]" />
              <div>
                <div class="text-[18px] font-bold">{{ f.label }}</div>
                <div class="text-[13px] opacity-60 mt-1">{{ f.sub }}</div>
              </div>
            </button>
          </div>
        </div>

        <!-- CLOUD DISK -->
        <div v-else-if="activeTab === 'cloud'" key="cloud">
          <div v-if="!accounts.isLoggedIn" class="py-14 text-center space-y-4">
            <div class="text-[16px] opacity-60">登入後自動同步酷狗音樂雲端硬碟曲庫</div>
            <button type="button" class="car-action-chip is-accent" @click="openCarQrLogin">
              <Icon :icon="iconQrcode" class="w-4 h-4" />
              <span>掃碼登入</span>
            </button>
          </div>
          <div v-else-if="cloudLoading && !cloudSongs.length" class="py-14 text-center text-[16px] opacity-65">
            正在全量同步私人音樂雲端硬碟…
          </div>
          <div v-else-if="!cloudSongs.length" class="py-14 text-center text-[16px] opacity-60">
            雲端硬碟暫無歌曲，可在手機或 PC 端上傳後同步暢聽
          </div>
          <div v-else class="car-track-list" data-car-cloud-list>
            <button
              v-for="(s, idx) in visibleCloudSongs"
              :key="`${s.kvId || s.hash || s.id}_${idx}`"
              type="button"
              class="car-row"
              :class="{ 'is-active': player.currentSong?.id === s.id }"
              @click="player.playQueue(cloudSongs, idx)"
            >
              <span class="car-row-cover flex items-center justify-center text-emerald-500">
                <Icon :icon="iconCloud" class="w-6 h-6" />
              </span>
              <span class="flex-1 min-w-0">
                <span class="block car-row-title">{{ s.title }}</span>
                <span class="block car-row-artist">{{ s.artist }} · 音樂雲端硬碟</span>
              </span>
              <span class="text-[13px] font-mono tabular-nums opacity-45 shrink-0">{{ formatSongDur(s.duration) }}</span>
            </button>
            <button
              v-if="cloudSlice.hasMore.value"
              type="button"
              class="car-load-more-btn"
              data-car-load-more
              @click="cloudSlice.expandMore()"
            >
              展開更多（已顯示 {{ cloudSlice.visibleCount.value }} / {{ cloudSongs.length }} 首）
            </button>
          </div>
        </div>

        <!-- LOCAL CAR / USB WITH FOLDER FILTER CHIPS -->
        <div v-else-if="activeTab === 'local'" key="local">
          <div v-if="localFolders.length > 1" class="flex flex-wrap gap-2 py-2" data-car-local-folders>
            <button
              type="button"
              class="car-action-chip"
              :class="{ 'is-accent': selectedLocalFolder === '' }"
              @click="selectedLocalFolder = ''"
            >
              全部目錄 ({{ localSongs.length }})
            </button>
            <button
              v-for="folder in localFolders"
              :key="folder"
              type="button"
              class="car-action-chip"
              :class="{ 'is-accent': selectedLocalFolder === folder }"
              @click="selectedLocalFolder = folder"
            >
              {{ folder }}
            </button>
          </div>
          <div v-if="!filteredLocalSongs.length" class="py-16 text-center text-[16px] opacity-60">
            未掃描到車機本地或 U 盤音訊
          </div>
          <div v-else class="car-track-list">
            <button
              v-for="(s, idx) in visibleLocalSongs"
              :key="`${s.id}_${idx}`"
              type="button"
              class="car-row"
              :class="{ 'is-active': player.currentSong?.id === s.id }"
              @click="player.playQueue(filteredLocalSongs, idx)"
            >
              <span class="car-row-cover flex items-center justify-center">
                <Icon :icon="iconDeviceSdCard" class="w-6 h-6 opacity-60" />
              </span>
              <span class="flex-1 min-w-0">
                <span class="block car-row-title">{{ s.title }}</span>
                <span class="block car-row-artist">{{ s.artist }} · {{ s.folderName || s.sourceTag }}</span>
              </span>
            </button>
            <button
              v-if="localSlice.hasMore.value"
              type="button"
              class="car-load-more-btn"
              data-car-load-more
              @click="localSlice.expandMore()"
            >
              展開更多（已顯示 {{ localSlice.visibleCount.value }} / {{ filteredLocalSongs.length }} 首）
            </button>
          </div>
        </div>

        <!-- VOICE & BIG-TOUCH MULTI-SOURCE SEARCH -->
        <div v-else-if="activeTab === 'search'" key="search">
          <form class="flex items-center gap-3 py-3" @submit.prevent="runSearch()">
            <input
              v-model="searchQuery"
              type="text"
              placeholder="語音輸入或搜尋歌名/歌手…"
              class="flex-1 h-12 px-4 rounded-full border border-[var(--car-hairline)] bg-[var(--car-surface-soft)] text-[16px] text-[var(--car-text-primary)] outline-none"
            />
            <button type="submit" class="car-action-chip is-accent !h-12 !px-6" :disabled="searching">
              {{ searching ? '搜尋中…' : '搜尋' }}
            </button>
          </form>

          <!-- Multi-Source Switcher Pills (shown when external audio plugins are active) -->
          <div v-if="carSearchSources.length > 1" class="flex flex-wrap gap-2 pb-2.5" data-car-search-sources>
            <button
              v-for="src in carSearchSources"
              :key="src.id"
              type="button"
              class="car-action-chip"
              :class="{ 'is-accent': searchSourceId === src.id }"
              :data-car-search-source="src.id"
              @click="selectCarSearchSource(src.id)"
            >
              {{ src.label }}
            </button>
          </div>

          <div class="flex flex-wrap gap-2 pb-3">
            <button
              v-for="kw in hotWords"
              :key="kw"
              type="button"
              class="car-action-chip"
              @click="runSearch(kw)"
            >
              {{ kw }}
            </button>
          </div>

          <div v-if="searching" class="py-10 text-center text-[15px] opacity-60">正在檢索曲庫…</div>
          <div v-else-if="searchResults.length" class="car-track-list">
            <button
              v-for="(s, idx) in searchResults"
              :key="`${s.hash || s.id}_${idx}`"
              type="button"
              class="car-row"
              @click="player.playQueue(searchResults, idx)"
            >
              <img v-if="s.coverUrl" :src="s.coverUrl" alt="" class="car-row-cover" />
              <span v-else class="car-row-cover flex items-center justify-center">
                <Icon :icon="iconMusic" class="w-5 h-5 opacity-45" />
              </span>
              <span class="flex-1 min-w-0">
                <span class="block car-row-title">{{ s.title }}</span>
                <span class="block car-row-artist">{{ s.artist }}<span v-if="s.sourceTag"> · {{ s.sourceTag }}</span></span>
              </span>
              <span class="text-[13px] font-mono tabular-nums opacity-45 shrink-0">{{ formatSongDur(s.duration) }}</span>
            </button>
          </div>
        </div>

        <!-- SETTINGS (Complete Cockpit Preferences + Official Brand & Author Card) -->
        <div v-else-if="activeTab === 'settings'" key="settings" class="pb-6 pr-1 space-y-4" data-car-settings-page>
          <div class="divide-y divide-[var(--car-hairline)]">
            <div class="py-3.5 flex items-center justify-between gap-4">
              <div class="min-w-0">
                <div class="text-[16px] font-bold">啟動車機自動續播</div>
                <div class="text-[12.5px] opacity-60 mt-0.5">上車開啟迷音自動恢復上次播放清單與播放進度</div>
              </div>
              <input v-model="settings.carAutoResumeOnLaunch" type="checkbox" class="car-switch shrink-0" data-car-auto-resume-switch />
            </div>

            <div class="py-3.5 flex items-center justify-between gap-4">
              <div class="min-w-0">
                <div class="text-[16px] font-bold">駕駛播放螢幕常亮</div>
                <div class="text-[12.5px] opacity-60 mt-0.5">防止中控息屏中斷歌詞與播控查看</div>
              </div>
              <input :checked="keepScreenOn" type="checkbox" class="car-switch shrink-0" data-car-keep-screen-switch @change="toggleKeepScreenOn" />
            </div>

            <div class="py-3.5 space-y-2">
              <div class="text-[16px] font-bold">線上串流音質</div>
              <div class="flex flex-wrap gap-2">
                <button
                  v-for="q in (['high', 'flac', '320', '128'] as const)"
                  :key="q"
                  type="button"
                  class="car-action-chip"
                  :class="{ 'is-accent': settings.quality === q }"
                  @click="settings.quality = q; ui.showToast('已切換車機預設音質')"
                >
                  {{ q === 'high' ? 'Hi-Res 母帶' : q === 'flac' ? '無損 FLAC' : q === '320' ? '高品 320K' : '標準 128K' }}
                </button>
              </div>
            </div>

            <div class="py-3.5 space-y-2">
              <div class="text-[16px] font-bold">車載聲場 EQ 預設</div>
              <div class="flex flex-wrap gap-2">
                <button
                  v-for="preset in carEqPresets"
                  :key="preset.id"
                  type="button"
                  class="car-action-chip"
                  :class="{ 'is-accent': settings.eqPreset === preset.id }"
                  @click="selectCarEq(preset.id, preset.label)"
                >
                  {{ preset.label }}
                </button>
              </div>
            </div>

            <div class="py-3.5 space-y-2">
              <div class="text-[16px] font-bold">
                行程 / 睡眠定時停止
                <span v-if="player.sleepTimerBadge" class="ml-1.5 text-[12.5px] font-semibold text-[#fa2d48]">
                  （{{ player.sleepTimerBadge }}）
                </span>
              </div>
              <div class="flex flex-wrap gap-2">
                <button
                  v-for="st in carSleepChoices"
                  :key="st.id"
                  type="button"
                  class="car-action-chip"
                  :class="{ 'is-accent': player.sleepTimerMode === st.id }"
                  @click="player.setSleepTimer(st.id); ui.showToast(`定時停止：${st.label}`)"
                >
                  {{ st.label }}
                </button>
              </div>
            </div>

            <div class="py-3.5 space-y-2">
              <div class="text-[16px] font-bold">日夜外觀（支援車燈跟隨）</div>
              <div class="flex flex-wrap gap-2">
                <button
                  v-for="ap in ([{ id: 'system', label: '跟隨車燈' }, { id: 'light', label: '日間防眩光' }, { id: 'dark', label: '夜間深邃' }] as const)"
                  :key="ap.id"
                  type="button"
                  class="car-action-chip"
                  :class="{ 'is-accent': settings.appearance === ap.id }"
                  @click="settings.appearance = ap.id"
                >
                  {{ ap.label }}
                </button>
              </div>
            </div>

            <div class="py-3.5 space-y-2">
              <div class="text-[16px] font-bold">裝置介面形態</div>
              <div class="flex flex-wrap gap-2">
                <button
                  v-for="opt in formFactorChoices"
                  :key="opt.id"
                  type="button"
                  class="car-action-chip"
                  :class="{ 'is-accent': settings.uiFormFactorMode === opt.id }"
                  @click="selectCarFormFactor(opt.id)"
                >
                  {{ opt.label }}
                </button>
              </div>
            </div>
          </div>

          <MeluneBrandAboutCard variant="car" />
        </div>
        </Transition>
      </div>
    </section>

    <!-- Dedicated Landscape Car QR Scan Login Modal (Zero phone keyboard!) -->
    <Transition name="car-modal-pop" appear>
    <div v-if="qrModalOpen" class="car-modal-scrim" data-car-qr-modal @click.self="closeCarQrLogin">
      <div class="car-modal-card car-qr-modal-layout">
        <div class="car-qr-frame">
          <img v-if="qrDataUrl" :src="qrDataUrl" alt="車機掃碼登入二維碼" class="w-full h-full object-contain" />
          <Icon v-else :icon="iconQrcode" class="w-16 h-16 text-neutral-400" />
        </div>
        <div class="flex-1 min-w-0 space-y-3">
          <div class="text-[20px] font-extrabold">手機掃碼登入迷音車機</div>
          <p class="text-[13.5px] opacity-70 m-0 leading-relaxed">{{ qrStatus }}</p>
          <div class="flex flex-wrap items-center gap-2.5 pt-1">
            <button type="button" class="car-action-chip is-accent" @click="refreshCarLoginQr">
              <Icon :icon="iconRefresh" class="w-4 h-4" />
              <span>重新整理二維碼</span>
            </button>
            <button type="button" class="car-action-chip" @click="closeCarQrLogin">
              <Icon :icon="iconX" class="w-4 h-4" />
              <span>關閉</span>
            </button>
          </div>
        </div>
      </div>
    </div>
    </Transition>

    <!-- One-Tap Car Audio EQ Preset Modal -->
    <Transition name="car-modal-pop" appear>
    <div v-if="eqModalOpen" class="car-modal-scrim" data-car-eq-modal @click.self="eqModalOpen = false">
      <div class="car-modal-card">
        <div class="flex items-center justify-between gap-4">
          <div>
            <div class="text-[21px] font-extrabold">車載聲場與音效預設</div>
            <div class="text-[13px] opacity-60 mt-0.5">針對車廂空間與行駛胎噪最佳化的 10 段均衡器曲線</div>
          </div>
          <button
            type="button"
            class="w-10 h-10 rounded-full border-0 bg-[var(--car-surface-soft)] text-[var(--car-text-primary)] flex items-center justify-center cursor-pointer"
            aria-label="關閉車載音效"
            @click="eqModalOpen = false"
          >
            <Icon :icon="iconX" class="w-5 h-5" />
          </button>
        </div>

        <div class="car-eq-grid">
          <button
            v-for="preset in carEqPresets"
            :key="preset.id"
            type="button"
            class="car-eq-tile"
            :class="{ 'is-active': settings.eqPreset === preset.id }"
            @click="selectCarEq(preset.id, preset.label)"
          >
            <div class="text-[16px] font-bold">{{ preset.label }}</div>
            <div class="text-[12px] opacity-65 mt-1 leading-snug">{{ preset.sub }}</div>
          </button>
        </div>
      </div>
    </div>
    </Transition>

    <!-- Redesigned Split Immersive Car Lyrics Stage (Left Persistent Blind-Touch Deck | Right Masked Lyrics / Queue) -->
    <Transition name="car-lyrics-slide" appear>
    <div v-if="lyricsModalOpen" class="car-lyrics-stage" data-car-lyrics-modal>
      <div
        class="car-lyrics-ambient"
        :style="song?.coverUrl ? { backgroundImage: `url(${JSON.stringify(song.coverUrl)})` } : undefined"
        aria-hidden="true"
      />
      <div class="car-lyrics-scrim" aria-hidden="true" />

      <!-- Left 38%: Persistent Artwork, Scrubber & Full Blind-Touch Cockpit Controls -->
      <aside class="car-lyrics-left" data-car-lyrics-controls>
        <div class="car-lyrics-cover-wrap">
          <img v-if="song?.coverUrl" :src="song.coverUrl" alt="" class="car-lyrics-cover" />
          <div v-else class="car-lyrics-cover flex items-center justify-center bg-white/10">
            <Icon :icon="iconMusic" class="w-14 h-14 text-white/40" />
          </div>
        </div>

        <div class="w-full text-center min-w-0">
          <div class="text-[21px] font-extrabold text-white truncate leading-snug">{{ song?.title || '迷音 MIYIN' }}</div>
          <div class="text-[14px] text-white/68 truncate mt-0.5">{{ song?.artist || '車載沉浸舞台' }}</div>
        </div>

        <!-- Blind-Touch Scrubber + Chorus Jump -->
        <div class="w-full space-y-1">
          <div
            class="car-scrubber-hit touch-none"
            @pointerdown="onScrubPointerDown"
            @pointermove="onScrubPointerMove"
            @pointerup="onScrubPointerUp"
            @pointercancel="isDraggingScrub = false"
          >
            <div class="car-scrubber-track !bg-white/20">
              <div v-if="climaxBandStyle" class="car-climax-band" :style="climaxBandStyle" />
              <div class="car-scrubber-fill !bg-white" :style="{ width: `${progressPct}%` }" />
            </div>
          </div>
          <div class="flex items-center justify-between text-[11.5px] font-mono tabular-nums text-white/65">
            <span>{{ formatTime(displayMs) }}</span>
            <button
              v-if="player.climaxRange"
              type="button"
              class="car-climax-chip"
              @click="jumpToClimax"
            >
              <Icon :icon="iconBolt" class="w-3 h-3" />
              <span>跳副歌</span>
            </button>
            <span>{{ formatTime(durationMs) }}</span>
          </div>
        </div>

        <!-- Big Blind-Touch Transport Controls -->
        <div class="flex items-center justify-center gap-5">
          <button
            type="button"
            class="car-lyrics-skip"
            aria-label="上一首"
            @click="echoSystem.haptic('medium'); player.previous(true)"
          >
            <Icon :icon="iconPlayerSkipBackFilled" class="w-6 h-6" />
          </button>
          <button
            type="button"
            class="car-lyrics-play"
            aria-label="播放暫停"
            @click="echoSystem.haptic('medium'); player.togglePlay()"
          >
            <Icon :icon="player.isPlaying ? iconPlayerPauseFilled : iconPlayerPlayFilled" class="w-7.5 h-7.5" />
          </button>
          <button
            type="button"
            class="car-lyrics-skip"
            aria-label="下一首"
            @click="echoSystem.haptic('medium'); player.next()"
          >
            <Icon :icon="iconPlayerSkipForwardFilled" class="w-6 h-6" />
          </button>
        </div>

        <!-- Quick Utility Row -->
        <div class="flex items-center justify-center gap-2 w-full">
          <button
            type="button"
            class="car-lyrics-pill"
            :disabled="!song"
            @click="song && player.toggleFavorite(song)"
          >
            <Icon
              :icon="player.isCurrentFavorite ? iconHeartFilled : iconHeart"
              class="w-4 h-4"
              :class="player.isCurrentFavorite ? 'text-[#fa2d48]' : ''"
            />
            <span>喜歡</span>
          </button>
          <button
            type="button"
            class="car-lyrics-pill"
            :class="{ 'is-active': settings.showTranslation }"
            @click="settings.showTranslation = !settings.showTranslation"
          >
            <Icon :icon="iconLanguage" class="w-4 h-4" />
            <span>譯文</span>
          </button>
          <button
            type="button"
            class="car-lyrics-pill"
            @click="eqModalOpen = true"
          >
            <Icon :icon="iconAdjustments" class="w-4 h-4" />
            <span>{{ activeEqShortLabel }}</span>
          </button>
        </div>
      </aside>

      <!-- Right 62%: Full-Height Vertical-Fade-Masked KRC Lyrics OR Up-Next Queue -->
      <section class="car-lyrics-right">
        <header class="car-lyrics-topbar">
          <div class="inline-flex p-0.5 rounded-full bg-white/10">
            <button
              type="button"
              class="h-8.5 px-4 rounded-full border-0 text-[13px] font-bold cursor-pointer transition-colors"
              :class="lyricsRightMode === 'lyrics' ? 'bg-white text-[#090a0f]' : 'bg-transparent text-white/75'"
              @click="lyricsRightMode = 'lyrics'"
            >
              沉浸歌詞
            </button>
            <button
              type="button"
              class="h-8.5 px-4 rounded-full border-0 text-[13px] font-bold cursor-pointer transition-colors inline-flex items-center gap-1.5"
              :class="lyricsRightMode === 'queue' ? 'bg-white text-[#090a0f]' : 'bg-transparent text-white/75'"
              @click="lyricsRightMode = 'queue'"
            >
              <Icon :icon="iconList" class="w-3.5 h-3.5" />
              <span>佇列 ({{ player.queue.length }})</span>
            </button>
          </div>

          <div class="flex items-center gap-2 shrink-0">
            <button
              v-if="lyricsRightMode === 'lyrics'"
              type="button"
              class="h-10 px-3.5 rounded-full border-0 text-[12.5px] font-bold inline-flex items-center gap-1.5 cursor-pointer transition-colors"
              :class="carLyricsLarge ? 'bg-[#fa2d48] text-white' : 'bg-white/14 text-white/88'"
              data-car-lyrics-size-toggle
              @click="toggleCarLyricsLarge"
            >
              <Icon :icon="iconTypography" class="w-4 h-4 shrink-0" />
              <span>{{ carLyricsLarge ? '駕駛大字' : '大字歌詞' }}</span>
            </button>
            <button
              type="button"
              class="w-11 h-11 rounded-full border-0 bg-white/14 text-white flex items-center justify-center cursor-pointer shrink-0"
              aria-label="關閉沉浸歌詞"
              data-car-lyrics-close
              @click="lyricsModalOpen = false"
            >
              <Icon :icon="iconX" class="w-5.5 h-5.5" />
            </button>
          </div>
        </header>

        <div v-if="lyricsRightMode === 'queue'" class="car-lyrics-queue-scroll">
          <button
            v-for="(item, idx) in player.queue"
            :key="`${item.hash || item.id}_${idx}`"
            type="button"
            class="car-lyrics-queue-row"
            :class="{ 'is-active': idx === player.currentIndex }"
            @click="player.playQueue(player.queue, idx); lyricsRightMode = 'lyrics'"
          >
            <span class="w-6 text-center text-[13px] font-mono tabular-nums text-white/45 shrink-0">{{ idx + 1 }}</span>
            <img v-if="item.coverUrl" :src="item.coverUrl" alt="" class="w-10 h-10 rounded-lg object-cover shrink-0" />
            <span class="flex-1 min-w-0 text-left">
              <span class="block text-[15px] font-bold text-white truncate">{{ item.title }}</span>
              <span class="block text-[12.5px] text-white/60 truncate">{{ item.artist }}</span>
            </span>
          </button>
        </div>

        <div
          v-else
          ref="carLyricsScrollRef"
          class="car-lyrics-scroll-pane"
          :class="{ 'is-large-lyrics': carLyricsLarge }"
          data-car-lyrics-scroll
        >
          <div v-if="!player.lyrics.lines.length" class="h-full flex flex-col items-center justify-center gap-2 text-white/55">
            <Icon :icon="iconMusic" class="w-12 h-12 opacity-45" />
            <div class="text-[20px] font-semibold">純音樂或正在獲取逐字歌詞…</div>
          </div>
          <div v-else>
            <button
              v-for="(line, idx) in player.lyrics.lines"
              :key="`${line.startMs}_${idx}`"
              :data-car-lyric-idx="idx"
              type="button"
              class="car-lyric-row-btn"
              :class="{ 'is-active': idx === activeLyricIndex }"
              @click="player.seek(line.startMs)"
            >
              <div v-if="idx === activeLyricIndex && line.words?.length">
                <span
                  v-for="(w, wi) in line.words"
                  :key="`${w.startMs}_${wi}`"
                  class="car-krc-word"
                  :style="getCarWordSweepStyle(w)"
                >{{ w.text }}</span>
              </div>
              <div v-else>{{ line.text }}</div>
              <div v-if="settings.showTranslation && line.translation" class="car-lyric-row-trans">
                {{ line.translation }}
              </div>
            </button>
          </div>
        </div>
      </section>
    </div>
    </Transition>
  </div>
</template>
