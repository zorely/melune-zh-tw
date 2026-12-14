<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue';
import QRCode from 'qrcode';
import { Icon } from '@iconify/vue';
import iconRadio from '@iconify/icons-tabler/radio';
import iconPlaylist from '@iconify/icons-tabler/playlist';
import iconCloud from '@iconify/icons-tabler/cloud';
import iconSearch from '@iconify/icons-tabler/search';
import iconDevices from '@iconify/icons-tabler/devices';
import iconSettings from '@iconify/icons-tabler/settings';
import iconMusic from '@iconify/icons-tabler/music';
import iconMicrophone from '@iconify/icons-tabler/microphone-2';
import iconPlayerPlayFilled from '@iconify/icons-tabler/player-play-filled';
import iconPlayerPauseFilled from '@iconify/icons-tabler/player-pause-filled';
import iconPlayerSkipBackFilled from '@iconify/icons-tabler/player-skip-back-filled';
import iconPlayerSkipForwardFilled from '@iconify/icons-tabler/player-skip-forward-filled';
import iconRefresh from '@iconify/icons-tabler/refresh';
import iconQrcode from '@iconify/icons-tabler/qrcode';
import iconArrowLeft from '@iconify/icons-tabler/arrow-left';
import iconArrowsShuffle from '@iconify/icons-tabler/arrows-shuffle';
import iconUser from '@iconify/icons-tabler/user';
import iconX from '@iconify/icons-tabler/x';
import type { EqPresetId } from '@/constants/audioEq';
import type { CloudSongItem, PlaylistSummary, SleepTimerMode, Song } from '@/types/music';
import { kugouApi, type PersonalFmMode, type RankChartSummary } from '@/services/kugou/kugouEngine';
import { useAccountsStore } from '@/stores/accounts';
import { usePlayerStore } from '@/stores/player';
import { usePlaylistsStore } from '@/stores/playlists';
import { usePluginsStore } from '@/stores/plugins';
import { useSettingsStore, type LyricFontSize, type TransitionModeId } from '@/stores/settings';
import { useUiStore } from '@/stores/ui';
import { useConnectStore } from '@/services/sync/meluneConnectService';
import { loadFullPlaylistWithSnapshot } from '@/services/playback/fullTrackLoader';
import { useProgressiveRenderLimit } from '@/composables/useProgressiveRenderLimit';
import { echoSystem } from '@/native/echoSystem';
import type { UiFormFactorOverride } from '@/platform/runtime';
import PureToneMark from '@/components/PureToneMark.vue';
import MeluneBrandAboutCard from '@/components/MeluneBrandAboutCard.vue';
import { useSpatialNav } from './useSpatialNav';
import TvNowPlayingStage from './TvNowPlayingStage.vue';
import './tv-stage.css';

type TvSectionId = 'home' | 'fm' | 'library' | 'cloud' | 'search' | 'settings';
type TvSettingsTabId = 'audio' | 'lyrics' | 'timer' | 'about';
type TvModalId = '' | 'login' | 'remote';

const accounts = useAccountsStore();
const player = usePlayerStore();
const playlistsStore = usePlaylistsStore();
const plugins = usePluginsStore();
const settings = useSettingsStore();
const ui = useUiStore();
const connect = useConnectStore();

const TV_SCREENSAVER_STORAGE_KEY = 'melune.tv.screensaverMins';
function loadTvScreensaverMins(): number {
  try {
    const raw = Number(localStorage.getItem(TV_SCREENSAVER_STORAGE_KEY) || 0);
    return raw === 1 || raw === 3 ? raw : 0;
  } catch {
    return 0;
  }
}
const tvScreensaverMins = ref<number>(loadTvScreensaverMins());
function setTvScreensaverMins(mins: number) {
  tvScreensaverMins.value = mins;
  try {
    localStorage.setItem(TV_SCREENSAVER_STORAGE_KEY, String(mins));
  } catch {
    // ignore storage errors
  }
  ui.showToast(mins > 0 ? `画报屏保已设为空闲 ${mins} 分钟自动进入` : '已关闭自动画报屏保');
}

const tvScreensaverChoices = [
  { id: 0, label: '手动开启' },
  { id: 1, label: '空闲 1 分钟' },
  { id: 3, label: '空闲 3 分钟' },
];

const tvSearchSourceId = ref('kugou');
const tvSearching = ref(false);
const tvSearchSources = computed(() => [
  { id: 'kugou', label: '酷狗曲库' },
  ...plugins.searchProviders.map((sp) => ({
    id: sp.id,
    label: sp.label,
  })),
]);

const tvRemoteConnected = computed(() => Boolean(connect.hasLivePeers || connect.isHostOnline));

const rootRef = ref<HTMLElement | null>(null);
const activeSection = ref<TvSectionId>('home');
const activeSettingsTab = ref<TvSettingsTabId>('audio');
const activeModal = ref<TvModalId>('');
const ktvOpen = ref(false);

// Home / Browse Data
const dailySongs = ref<Song[]>([]);
const newSongs = ref<Song[]>([]);
const rankCharts = ref<RankChartSummary[]>([]);
const activeChart = ref<RankChartSummary | null>(null);
const activeChartSongs = ref<Song[]>([]);
const activeChartTotal = ref(0);
const activeChartLoading = ref(false);
const userPlaylists = computed(() => playlistsStore.playlists);
const activePlaylist = ref<PlaylistSummary | null>(null);
const activePlaylistName = computed(() => activePlaylist.value?.name || '');
const activePlaylistSongs = ref<Song[]>([]);
const activePlaylistTotal = ref(0);
const activePlaylistLoadedCount = ref(0);
const activePlaylistLoading = ref(false);
const activePlaylistSyncing = ref(false);
const cloudSongs = ref<CloudSongItem[]>([]);
const cloudTotal = ref(0);
const cloudLoadedCount = ref(0);
const cloudLoading = ref(false);
const cloudSyncing = ref(false);
const hotKeywords = ref<string[]>(['周杰伦', '王菲', '陈奕迅', '林俊杰', '邓紫棋', '粤语经典', '流行热歌', '纯音乐']);

let chartAbortSignal = { aborted: false };
let playlistAbortSignal = { aborted: false };
let cloudAbortSignal = { aborted: false };

const chartSlice = useProgressiveRenderLimit(() => activeChartSongs.value.length, {
  initial: 120,
  batchSize: 120,
  lookahead: 24,
});
const playlistSlice = useProgressiveRenderLimit(() => activePlaylistSongs.value.length, {
  initial: 120,
  batchSize: 120,
  lookahead: 24,
});
const cloudSlice = useProgressiveRenderLimit(() => cloudSongs.value.length, {
  initial: 120,
  batchSize: 120,
  lookahead: 24,
});

const visibleChartSongs = computed(() =>
  activeChartSongs.value.slice(0, chartSlice.visibleCount.value),
);
const visiblePlaylistSongs = computed(() =>
  activePlaylistSongs.value.slice(0, playlistSlice.visibleCount.value),
);
const visibleCloudSongs = computed(() =>
  cloudSongs.value.slice(0, cloudSlice.visibleCount.value),
);

const activePlaylistStatusText = computed(() => {
  const total = Math.max(
    activePlaylistTotal.value,
    activePlaylistSongs.value.length,
    activePlaylist.value?.trackCount || 0,
  );
  if (activePlaylistLoading.value && !activePlaylistSongs.value.length) {
    return '正在全量同步歌单曲目…';
  }
  if (activePlaylistSyncing.value && total > 0) {
    const loaded = Math.min(activePlaylistLoadedCount.value || activePlaylistSongs.value.length, total);
    return `后台全量同步中 ${loaded} / ${total} 首 · 点播放全部即刻收听`;
  }
  return `共 ${total} 首歌曲 · 方向键自由挑选`;
});

const cloudStatusText = computed(() => {
  const total = Math.max(cloudTotal.value, cloudSongs.value.length);
  if (cloudSyncing.value && total > 0) {
    const loaded = Math.min(cloudLoadedCount.value || cloudSongs.value.length, total);
    return `同步中 ${loaded} / ${total} 首`;
  }
  return total > 0 ? `共 ${total} 首` : '';
});

function shufflePlayTvTracks(list: Song[]) {
  if (!list.length) return;
  const idx = Math.floor(Math.random() * list.length);
  void player.playQueue(list, idx, 'shuffle');
}

function onTvCanvasScroll(ev: Event) {
  if (activeSection.value === 'home' && activeChart.value) {
    chartSlice.handleScroll(ev);
  } else if (activeSection.value === 'library' && activePlaylist.value) {
    playlistSlice.handleScroll(ev);
  } else if (activeSection.value === 'cloud') {
    cloudSlice.handleScroll(ev);
  }
}
const searchQuery = ref('');
const searchResults = ref<Song[]>([]);
const dockNowMs = ref(0);
let dockTickTimer: ReturnType<typeof setInterval> | null = null;

// QR Login modal state
const loginQrDataUrl = ref('');
const loginQrStatus = ref('打开酷狗音乐 App 扫一扫，3 秒同步歌单与云盘');
let loginQrKey = '';
let loginPollTimer: ReturnType<typeof setInterval> | null = null;

// Built-in Phone-to-TV MELUNE Connect Remote modal state
const remoteQrDataUrl = ref('');
const remoteHostUrl = ref('');
const remotePin = ref('');

const topNavTabs: Array<{ id: TvSectionId; label: string }> = [
  { id: 'home', label: '发现' },
  { id: 'fm', label: '私人 FM' },
  { id: 'library', label: '资料库' },
  { id: 'cloud', label: '音乐云盘' },
  { id: 'search', label: '搜索' },
];

const fmModes: Array<{ id: PersonalFmMode; label: string; sub: string }> = [
  { id: 'normal', label: '客厅漫游 FM', sub: '根据你的听歌习惯智能连播' },
  { id: 'small', label: '小众发现 FM', sub: '避开大众榜单，邂逅宝藏好歌' },
  { id: 'peak', label: '高燃派对 FM', sub: '客厅聚会与动感节奏精选' },
  { id: 'radio', label: '轻缓氛围 FM', sub: '下午茶与夜晚放松轻音乐' },
];

const formFactorChoices: Array<{ id: UiFormFactorOverride; label: string }> = [
  { id: 'auto', label: '自动识别' },
  { id: 'tv', label: '电视大屏' },
  { id: 'car', label: '车机驾驶舱' },
  { id: 'mobile', label: '手机平板' },
];

const tvEqChoices: Array<{ id: Exclude<EqPresetId, 'custom'>; label: string }> = [
  { id: 'flat', label: '原声直出' },
  { id: 'live', label: '客厅影院环绕' },
  { id: 'bass', label: '重低音增强' },
  { id: 'vocal', label: '清晰人声' },
  { id: 'night', label: '深夜轻柔' },
];

const tvSettingsTabs: Array<{ id: TvSettingsTabId; label: string }> = [
  { id: 'audio', label: '音频与音效' },
  { id: 'lyrics', label: '歌词与大屏' },
  { id: 'timer', label: '睡眠与形态' },
  { id: 'about', label: '更新与关于' },
];

const tvTransitionChoices: Array<{ id: TransitionModeId; label: string }> = [
  { id: 'gapless', label: '无缝衔接' },
  { id: 'fade', label: '柔和淡入淡出' },
  { id: 'rhythm', label: '智能节奏衔接' },
  { id: 'off', label: '关闭过渡' },
];

const tvLyricSizeChoices: Array<{ id: LyricFontSize; label: string }> = [
  { id: 'standard', label: '标准字号' },
  { id: 'large', label: '客厅大字' },
  { id: 'xlarge', label: '超大 KTV' },
];

const tvSleepChoices: Array<{ id: SleepTimerMode; label: string }> = [
  { id: 'off', label: '关闭定时' },
  { id: 'track', label: '播完本曲停止' },
  { id: '15', label: '15 分钟' },
  { id: '30', label: '30 分钟' },
  { id: '60', label: '60 分钟' },
];

function selectTvFormFactor(mode: UiFormFactorOverride) {
  ui.clearFormFactorRevertTimer();
  settings.uiFormFactorMode = mode;
  if (mode === 'mobile' || mode === 'auto') {
    ui.showToast('已切换界面形态');
  }
}

const featuredHeroCover = computed(
  () =>
    player.currentSong?.coverUrl ||
    dailySongs.value[0]?.coverUrl ||
    rankCharts.value[0]?.coverUrl ||
    '',
);

const featuredHeroTitle = computed(() => {
  if (dailySongs.value.length > 0) return '今日每日精选';
  if (player.currentSong) return player.currentSong.title;
  if (rankCharts.value[0]) return rankCharts.value[0].name;
  return '客厅 Hi-Res 沉浸音乐';
});

const featuredHeroSubtitle = computed(() => {
  if (dailySongs.value.length > 0) {
    const names = dailySongs.value
      .slice(0, 3)
      .map((s) => `${s.title} - ${s.artist}`)
      .join(' · ');
    return `${dailySongs.value.length} 首专属推荐 · ${names}`;
  }
  if (player.currentSong) {
    return `${player.currentSong.artist} · 按确定键进入 3 米全景逐字 KTV 歌词大屏`;
  }
  const topPreview = rankCharts.value[0]?.previewSongs || [];
  if (topPreview.length > 0) {
    const names = topPreview
      .slice(0, 3)
      .map((s) => (s.artist ? `${s.title} (${s.artist})` : s.title))
      .join(' · ');
    return `实时热播：${names}`;
  }
  return '方向键随心挑选热榜与歌单 · 支持手机扫码无线点歌';
});

const dockDurationMs = computed(() => Math.max(1, player.durationMs || (player.currentSong?.duration || 0) * 1000));
const dockProgressPct = computed(() => {
  if (!player.currentSong) return 0;
  return Math.max(0, Math.min(100, (dockNowMs.value / dockDurationMs.value) * 100));
});
const dockClimaxStyle = computed(() => {
  const c = player.climaxRange;
  if (!c || !player.currentSong || dockDurationMs.value <= 0) return null;
  const left = Math.max(0, Math.min(96, (c.startMs / dockDurationMs.value) * 100));
  const width = Math.max(3, Math.min(100 - left, ((c.endMs - c.startMs) / dockDurationMs.value) * 100));
  return { left: `${left}%`, width: `${width}%` };
});

const homeTrackPreview = computed(() => (dailySongs.value.length ? dailySongs.value : player.queue).slice(0, 8));

const currentLyricSnippet = computed(() => {
  const lines = player.lyrics.lines;
  if (!lines.length) {
    return player.currentSong
      ? `${player.currentSong.artist} · ${player.sourceTag || 'FLAC 无损'}`
      : '方向键自由选歌 · 手机扫码远程点歌';
  }
  const pos = player.getInterpolatedTimeMs();
  let ans = lines[0];
  for (const line of lines) {
    if (line.startMs <= pos + 80) ans = line;
    else break;
  }
  return ans?.text || '';
});

const { focusFirstInScope } = useSpatialNav({
  rootRef,
  isOverlayOpen: () => ktvOpen.value || activeModal.value !== '',
  onBack: () => {
    if (activeModal.value) {
      activeModal.value = '';
      stopLoginPoll();
      void nextTick(() => focusFirstInScope(ktvOpen.value ? '[data-tv-autofocus]' : '[data-tv-hero-play]'));
      return;
    }
    if (ktvOpen.value) {
      ktvOpen.value = false;
      void nextTick(() => focusFirstInScope('[data-tv-hero-play]'));
      return;
    }
    if (activeChart.value) {
      closeChartDrill();
      return;
    }
    if (activePlaylist.value) {
      closePlaylistDrill();
      return;
    }
    if (activeSection.value !== 'home') {
      activeSection.value = 'home';
      void nextTick(() => focusFirstInScope('[data-tv-nav="home"]'));
    }
  },
  onMediaKey: (key) => {
    if (key === 'MediaPlayPause') void player.togglePlay();
    else if (key === 'MediaTrackNext') void player.next();
    else if (key === 'MediaTrackPrevious') void player.previous(true);
  },
});

function stopLoginPoll() {
  if (loginPollTimer) {
    clearInterval(loginPollTimer);
    loginPollTimer = null;
  }
}

async function openLoginModal() {
  activeModal.value = 'login';
  void nextTick(() => focusFirstInScope('[data-tv-modal-close]'));
  await generateTvLoginQr();
}

async function generateTvLoginQr() {
  stopLoginPoll();
  loginQrStatus.value = '正在生成电视专属扫码登录凭证…';
  try {
    const res = await kugouApi.createLoginQr();
    loginQrKey = res.key;
    loginQrDataUrl.value = res.qrImg || (await QRCode.toDataURL(res.url, { width: 220, margin: 1 }));
    loginQrStatus.value = '打开酷狗音乐 App 扫一扫，3 秒同步歌单与私人云盘';
    loginPollTimer = setInterval(async () => {
      if (!loginQrKey || accounts.isLoggedIn || activeModal.value !== 'login') {
        stopLoginPoll();
        return;
      }
      try {
        const chk = await kugouApi.checkLoginQr(loginQrKey);
        const d = chk?.body?.data || {};
        const st = Number(d.status ?? -1);
        if (st === 2) {
          loginQrStatus.value = '已扫描，请在手机上点击确认登录…';
        } else if (st === 4 && d.token && d.userid) {
          stopLoginPoll();
          await accounts.addOrUpdateAccount({
            userid: String(d.userid),
            token: String(d.token),
            nickname: String(d.nickname || '酷狗音乐人'),
            avatar: String(d.pic || ''),
            addedAt: Date.now(),
            lastUsedAt: Date.now(),
          });
          activeModal.value = '';
          ui.showToast('电视端扫码登录成功');
          void loadHomeData();
        } else if (st === 0) {
          loginQrStatus.value = '二维码已过期，按确定刷新重新获取';
          stopLoginPoll();
        }
      } catch {
        // retry next tick
      }
    }, 2500);
  } catch {
    loginQrStatus.value = '二维码暂不可用，请检查网络连接后重试';
  }
}

async function openRemoteModal() {
  activeModal.value = 'remote';
  void nextTick(() => focusFirstInScope('[data-tv-modal-close]'));
  try {
    await echoSystem.setLanHostDeviceName('MELUNE 客厅电视');
    const info = await echoSystem.startLanHost();
    const hostIp = String(info?.hostIp || connect.hostInfo?.hostIp || '192.168.1.100');
    const port = Number(info?.port || connect.hostInfo?.port || 28640);
    const pin = String(info?.pin || connect.hostInfo?.pin || '286400');
    const pairingUrl = String(info?.pairingUrl || `http://${hostIp}:${port}/?pin=${pin}&role=tv`);
    remoteHostUrl.value = `${hostIp}:${port}`;
    remotePin.value = pin;
    remoteQrDataUrl.value = await QRCode.toDataURL(pairingUrl, { width: 220, margin: 1 });
  } catch {
    remoteHostUrl.value = '请确保手机与电视连接同一 Wi-Fi';
    remotePin.value = '局域网自动发现';
    remoteQrDataUrl.value = await QRCode.toDataURL('melune://connect/tv-remote', { width: 220, margin: 1 }).catch(() => '');
  }
}

async function loadHomeData() {
  const [ranks, daily, hots, fresh] = await Promise.all([
    kugouApi.getRankList().catch(() => []),
    accounts.isLoggedIn ? kugouApi.getEverydayRecommend().catch(() => []) : Promise.resolve([]),
    kugouApi.getHotSearch().catch(() => []),
    kugouApi.getNewSongs(0).catch(() => []),
  ]);
  rankCharts.value = ranks.slice(0, 12);
  dailySongs.value = daily.slice(0, 24);
  newSongs.value = fresh.slice(0, 12);
  const extractedHot = hots.filter(Boolean).slice(0, 10);
  if (extractedHot.length) hotKeywords.value = extractedHot;

  if (accounts.isLoggedIn) {
    await playlistsStore.fetchPlaylists(false).catch(() => {});
  }
}

async function playHeroAction() {
  if (dailySongs.value.length) {
    void player.playQueue(dailySongs.value, 0);
    return;
  }
  if (player.queue.length) {
    void player.togglePlay(true);
    return;
  }
  if (rankCharts.value[0]) {
    const res = await kugouApi.fetchTopRankSongs(rankCharts.value[0].rankId, { targetCount: 50 }).catch(() => ({
      songs: [] as Song[],
      total: 0,
    }));
    if (res.songs.length) {
      void player.playQueue(res.songs, 0);
      ui.showToast(`正在播放 ${rankCharts.value[0].name}`);
      return;
    }
  }
  startFm('normal');
}

function handleDockPlayToggle() {
  if (!player.queue.length) {
    void playHeroAction();
    return;
  }
  void player.togglePlay();
}

async function openRankChart(chart: RankChartSummary) {
  chartAbortSignal.aborted = true;
  const sig = { aborted: false };
  chartAbortSignal = sig;
  activeChart.value = chart;
  activeChartSongs.value = [];
  activeChartTotal.value = 0;
  activeChartLoading.value = true;
  chartSlice.reset();
  void nextTick(() => focusFirstInScope('[data-tv-chart-play-all]'));
  try {
    const res = await kugouApi
      .fetchTopRankSongs(chart.rankId, {
        targetCount: 100,
        signal: sig,
        onProgress(batch, total) {
          if (sig.aborted) return;
          activeChartSongs.value = batch;
          activeChartTotal.value = Math.max(total, batch.length);
          if (batch.length > 0) activeChartLoading.value = false;
        },
      })
      .catch(() => ({ songs: [] as Song[], total: 0 }));
    if (!sig.aborted) {
      activeChartSongs.value = res.songs;
      activeChartTotal.value = Math.max(res.total, res.songs.length);
    }
  } finally {
    if (!sig.aborted) activeChartLoading.value = false;
  }
}

function closeChartDrill() {
  chartAbortSignal.aborted = true;
  activeChart.value = null;
  activeChartSongs.value = [];
  activeChartTotal.value = 0;
  activeChartLoading.value = false;
  chartSlice.reset();
  void nextTick(() => focusFirstInScope('[data-tv-hero-play]'));
}

async function openUserPlaylist(pl: PlaylistSummary, force = false) {
  playlistAbortSignal.aborted = true;
  const sig = { aborted: false };
  playlistAbortSignal = sig;
  const samePlaylist =
    activePlaylist.value &&
    (activePlaylist.value.globalCollectionId === pl.globalCollectionId ||
      (pl.listId && activePlaylist.value.listId === pl.listId));
  activePlaylist.value = pl;
  if (!samePlaylist) {
    activePlaylistSongs.value = [];
    playlistSlice.reset();
  }
  activePlaylistTotal.value = Math.max(pl.trackCount || 0, activePlaylistSongs.value.length);
  activePlaylistLoadedCount.value = activePlaylistSongs.value.length;
  activePlaylistLoading.value = activePlaylistSongs.value.length === 0;
  activePlaylistSyncing.value = true;
  void nextTick(() => focusFirstInScope('[data-tv-playlist-play-all], [data-tv-playlist-back]'));
  try {
    await loadFullPlaylistWithSnapshot(pl, {
      forceRefresh: force,
      defaultSort: settings.defaultPlaylistSort,
      signal: sig,
      onUpdate(update) {
        if (sig.aborted) return;
        activePlaylistSongs.value = update.songs;
        activePlaylistTotal.value = update.total;
        activePlaylistLoadedCount.value = update.loadedCount;
        activePlaylistSyncing.value = update.syncing;
        if (update.songs.length > 0 || update.done) {
          activePlaylistLoading.value = false;
        }
      },
      onFavoritesSynced(listId, songs, globalCollectionId) {
        void player.syncFavoritesFromPlaylist(listId, songs, globalCollectionId);
      },
    });
  } finally {
    if (!sig.aborted) {
      activePlaylistLoading.value = false;
      activePlaylistSyncing.value = false;
    }
  }
}

function closePlaylistDrill() {
  playlistAbortSignal.aborted = true;
  activePlaylist.value = null;
  activePlaylistSongs.value = [];
  activePlaylistTotal.value = 0;
  activePlaylistLoadedCount.value = 0;
  activePlaylistLoading.value = false;
  activePlaylistSyncing.value = false;
  playlistSlice.reset();
  void nextTick(() => focusFirstInScope('[data-tv-library-card], [data-tv-nav="library"]'));
}

async function loadCloudList(force = false) {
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

function selectTvSearchSource(sourceId: string) {
  tvSearchSourceId.value = sourceId;
  if (searchQuery.value.trim()) {
    void runTvSearch(searchQuery.value);
  }
}

async function runTvSearch(keyword?: string) {
  const kw = (keyword ?? searchQuery.value).trim();
  if (!kw) return;
  searchQuery.value = kw;
  tvSearching.value = true;
  try {
    if (tvSearchSourceId.value !== 'kugou') {
      const exists = plugins.searchProviders.some((p) => p.id === tvSearchSourceId.value);
      if (exists) {
        const res = await plugins.searchViaProvider(tvSearchSourceId.value, kw, 1, 20).catch(() => ({
          songs: [] as Song[],
          total: 0,
        }));
        searchResults.value = res.songs;
        return;
      }
      tvSearchSourceId.value = 'kugou';
    }
    const res = await kugouApi.searchSongs(kw, 1, 20).catch(() => ({ songs: [] as Song[] }));
    searchResults.value = res.songs;
  } finally {
    tvSearching.value = false;
  }
}

function switchSection(id: TvSectionId) {
  activeSection.value = id;
  chartAbortSignal.aborted = true;
  playlistAbortSignal.aborted = true;
  activeChart.value = null;
  activeChartSongs.value = [];
  activeChartTotal.value = 0;
  activeChartLoading.value = false;
  activePlaylist.value = null;
  activePlaylistSongs.value = [];
  activePlaylistTotal.value = 0;
  activePlaylistLoadedCount.value = 0;
  activePlaylistLoading.value = false;
  activePlaylistSyncing.value = false;
  playlistSlice.reset();
  chartSlice.reset();
  if (id === 'cloud') void loadCloudList();
  else if (id === 'library' && accounts.isLoggedIn && !userPlaylists.value.length) {
    void playlistsStore.fetchPlaylists(false);
  }
}

function startFm(mode: PersonalFmMode) {
  void player.playPersonalFm({ mode });
  ui.showToast('已开启客厅私人漫游 FM');
}

function openKtvStage() {
  ktvOpen.value = true;
  void nextTick(() => focusFirstInScope('[data-tv-autofocus]'));
}

watch(ktvOpen, (open) => {
  if (open) void nextTick(() => focusFirstInScope('[data-tv-autofocus]'));
});

watch(
  () => ui.complianceModalOpen,
  (open) => {
    if (!open && !ktvOpen.value && !activeModal.value) {
      void nextTick(() => focusFirstInScope('[data-tv-hero-play]'));
    }
  },
);

onMounted(() => {
  void loadHomeData();
  dockNowMs.value = player.getInterpolatedTimeMs();
  dockTickTimer = setInterval(() => {
    dockNowMs.value = player.getInterpolatedTimeMs();
  }, 450);
});

onUnmounted(() => {
  chartAbortSignal.aborted = true;
  playlistAbortSignal.aborted = true;
  cloudAbortSignal.aborted = true;
  stopLoginPoll();
  if (dockTickTimer) {
    clearInterval(dockTickTimer);
    dockTickTimer = null;
  }
});
</script>

<template>
  <div ref="rootRef" class="tv-shell-root" data-tv-shell>
    <!-- Full-Bleed Dynamic Cinema Aura -->
    <div
      class="tv-ambient-bg"
      :style="featuredHeroCover ? { backgroundImage: `url(${JSON.stringify(featuredHeroCover)})` } : undefined"
      aria-hidden="true"
    />
    <div class="tv-ambient-vignette" aria-hidden="true" />

    <!-- Apple Music tvOS 26 Floating Top Navigation Bar -->
    <header class="tv-topbar" data-tv-zone="topbar">
      <div class="tv-brand" data-tv-brand>
        <PureToneMark :size="32" class="tv-brand-logo shrink-0" />
        <div class="flex flex-col leading-none">
          <span class="tv-brand-name">迷音</span>
          <span class="tv-brand-en">MELUNE TV</span>
        </div>
      </div>

      <nav class="tv-pill-nav" aria-label="电视顶栏导航">
        <button
          v-for="tab in topNavTabs"
          :key="tab.id"
          type="button"
          class="tv-pill-tab tv-focusable"
          :class="{ 'is-active': activeSection === tab.id }"
          data-tv-focusable
          :data-tv-nav="tab.id"
          @click="switchSection(tab.id)"
        >
          {{ tab.label }}
        </button>
      </nav>

      <div class="tv-top-actions">
        <button
          type="button"
          class="tv-util-pill tv-focusable"
          :class="{ 'is-connected': tvRemoteConnected }"
          data-tv-focusable
          data-tv-remote-btn
          :data-tv-remote-connected="tvRemoteConnected ? 'true' : undefined"
          @click="openRemoteModal"
        >
          <span v-if="tvRemoteConnected" class="tv-connected-dot" aria-hidden="true" />
          <Icon :icon="iconDevices" class="w-4 h-4 shrink-0" />
          <span>{{ tvRemoteConnected ? '已连手机' : '手机点歌' }}</span>
        </button>

        <button
          type="button"
          class="tv-util-pill tv-focusable"
          data-tv-focusable
          data-tv-login-btn
          @click="accounts.isLoggedIn ? switchSection('library') : openLoginModal()"
        >
          <Icon :icon="iconUser" class="w-4 h-4 shrink-0" />
          <span>{{ accounts.isLoggedIn ? accounts.activeAccount?.nickname : '扫码登录' }}</span>
        </button>

        <button
          type="button"
          class="tv-util-pill tv-focusable !px-2.5"
          :class="{ '!bg-white/22': activeSection === 'settings' }"
          aria-label="设置"
          data-tv-focusable
          data-tv-settings-btn
          @click="switchSection('settings')"
        >
          <Icon :icon="iconSettings" class="w-4.5 h-4.5" />
        </button>
      </div>
    </header>

    <!-- Main Full-Width Cinema Viewport with tvOS Page & Chart Transitions -->
    <main class="tv-canvas" data-tv-zone="main" @scroll.passive="onTvCanvasScroll">
      <Transition name="tv-page-swap" mode="out-in">
      <!-- HOME: Chart Drill-In OR Editorial Hero Banner + Dual Borderless Square Poster Shelves -->
      <div v-if="activeSection === 'home'" :key="activeChart ? `chart-${activeChart.rankId}` : 'home-main'">
        <template v-if="activeChart">
          <div class="tv-chart-drill-header" data-tv-chart-drill>
            <div class="flex items-center gap-5 min-w-0 flex-1">
              <img
                v-if="activeChart.coverUrl"
                :src="activeChart.coverUrl"
                alt=""
                class="tv-chart-drill-cover"
              />
              <div class="min-w-0">
                <div class="tv-hero-eyebrow">{{ activeChart.zone || '实时音乐榜单' }} · {{ activeChart.updateFrequency || '实时更新' }}</div>
                <h1 class="text-[30px] font-extrabold text-white m-0 truncate">{{ activeChart.name }}</h1>
                <p class="text-[14px] text-white/68 mt-1 mb-0 truncate">
                  {{
                    activeChartLoading && !activeChartSongs.length
                      ? '正在加载榜单曲目…'
                      : `共 ${Math.max(activeChartTotal, activeChartSongs.length)} 首热门曲目 · 方向键自由挑选`
                  }}
                </p>
              </div>
            </div>
            <div class="flex items-center gap-3 shrink-0">
              <button
                type="button"
                class="tv-btn-white tv-focusable"
                data-tv-focusable
                data-tv-chart-play-all
                :disabled="!activeChartSongs.length"
                @click="activeChartSongs.length && player.playQueue(activeChartSongs, 0)"
              >
                <Icon :icon="iconPlayerPlayFilled" class="w-4.5 h-4.5" />
                <span>播放全部</span>
              </button>
              <button
                type="button"
                class="tv-btn-glass tv-focusable"
                data-tv-focusable
                :disabled="!activeChartSongs.length"
                @click="shufflePlayTvTracks(activeChartSongs)"
              >
                <Icon :icon="iconArrowsShuffle" class="w-4.5 h-4.5" />
                <span>随机播放</span>
              </button>
              <button
                type="button"
                class="tv-btn-glass tv-focusable"
                data-tv-focusable
                @click="closeChartDrill"
              >
                <Icon :icon="iconArrowLeft" class="w-4.5 h-4.5" />
                <span>返回榜单</span>
              </button>
            </div>
          </div>

          <div v-if="activeChartLoading && !activeChartSongs.length" class="py-12 text-center text-[17px] text-white/60">
            正在拉取「{{ activeChart.name }}」曲目列表…
          </div>
          <div v-else-if="!activeChartSongs.length" class="py-12 text-center text-[17px] text-white/60">
            暂无可展示榜单歌曲，请稍后重试
          </div>
          <template v-else>
            <div class="tv-track-grid" data-tv-chart-tracks>
              <button
                v-for="(s, idx) in visibleChartSongs"
                :key="`${s.hash || s.id}_${idx}`"
                type="button"
                class="tv-track-item tv-focusable"
                :class="{ 'is-playing': player.currentSong?.id === s.id }"
                data-tv-focusable
                @focus="chartSlice.ensureIndexVisible(idx)"
                @click="player.playQueue(activeChartSongs, idx)"
              >
                <span class="w-7 text-center text-[13.5px] font-mono tabular-nums text-white/50 shrink-0">{{ idx + 1 }}</span>
                <img v-if="s.coverUrl" :src="s.coverUrl" alt="" class="w-11 h-11 rounded-lg object-cover shrink-0" />
                <span v-else class="w-11 h-11 rounded-lg bg-white/10 flex items-center justify-center shrink-0">
                  <Icon :icon="iconMusic" class="w-5 h-5 text-white/45" />
                </span>
                <span class="flex-1 min-w-0">
                  <span class="block text-[15px] font-bold text-white truncate">{{ s.title }}</span>
                  <span class="block text-[12.5px] text-white/60 truncate mt-0.5">{{ s.artist }}</span>
                </span>
              </button>
            </div>
            <div v-if="chartSlice.hasMore.value" class="tv-load-more-row">
              <button
                type="button"
                class="tv-btn-glass tv-focusable"
                data-tv-focusable
                data-tv-load-more
                @click="chartSlice.expandMore()"
              >
                展开更多（已显示 {{ chartSlice.visibleCount.value }} / {{ activeChartSongs.length }} 首）
              </button>
            </div>
          </template>
        </template>

        <template v-else>
          <section class="tv-editorial-hero" data-tv-hero-banner>
            <div
              class="tv-hero-backdrop"
              :style="featuredHeroCover ? { backgroundImage: `url(${JSON.stringify(featuredHeroCover)})` } : undefined"
              aria-hidden="true"
            />
            <div class="tv-hero-scrim" aria-hidden="true" />

            <div class="tv-hero-content">
              <div class="tv-hero-copy">
                <div class="tv-hero-eyebrow">MELUNE TV · FEATURED FOR LIVING ROOM</div>
                <h1 class="tv-hero-headline">{{ featuredHeroTitle }}</h1>
                <p class="tv-hero-sub">{{ featuredHeroSubtitle }}</p>

                <div class="tv-hero-actions">
                  <button
                    type="button"
                    class="tv-btn-white tv-focusable"
                    data-tv-focusable
                    data-tv-autofocus
                    data-tv-hero-play
                    @click="playHeroAction"
                  >
                    <Icon :icon="iconPlayerPlayFilled" class="w-4.5 h-4.5" />
                    <span>立即播放</span>
                  </button>

                  <button
                    type="button"
                    class="tv-btn-glass tv-focusable"
                    data-tv-focusable
                    data-tv-ktv-open
                    @click="openKtvStage"
                  >
                    <Icon :icon="iconMicrophone" class="w-4.5 h-4.5" />
                    <span>KTV 歌词大屏</span>
                  </button>

                  <button
                    type="button"
                    class="tv-btn-glass tv-focusable"
                    data-tv-focusable
                    @click="startFm('normal')"
                  >
                    <Icon :icon="iconRadio" class="w-4.5 h-4.5" />
                    <span>私人 FM</span>
                  </button>
                </div>
              </div>

              <img
                v-if="featuredHeroCover"
                :src="featuredHeroCover"
                alt=""
                class="tv-hero-art-showcase"
              />
            </div>
          </section>

          <!-- Borderless Apple TV Poster Shelf Row 1: Hot Charts -->
          <section v-if="rankCharts.length">
            <h2 class="tv-shelf-header">热门音乐榜单</h2>
            <div class="tv-poster-shelf">
              <button
                v-for="chart in rankCharts.slice(0, 6)"
                :key="chart.rankId"
                type="button"
                class="tv-poster-btn tv-focusable"
                data-tv-focusable
                @click="openRankChart(chart)"
              >
                <div class="tv-poster-art-wrap">
                  <img v-if="chart.coverUrl" :src="chart.coverUrl" alt="" class="tv-poster-img" />
                  <div v-else class="w-full h-full flex items-center justify-center">
                    <Icon :icon="iconMusic" class="w-10 h-10 text-white/35" />
                  </div>
                </div>
                <div class="tv-poster-title">{{ chart.name }}</div>
                <div class="tv-poster-sub">{{ chart.updateFrequency || '实时更新' }}</div>
              </button>
            </div>
          </section>

          <!-- Borderless Apple TV Poster Shelf Row 2: Curated Genre & Region Charts -->
          <section v-if="rankCharts.length > 6">
            <h2 class="tv-shelf-header">精选分类榜单</h2>
            <div class="tv-poster-shelf">
              <button
                v-for="chart in rankCharts.slice(6, 12)"
                :key="chart.rankId"
                type="button"
                class="tv-poster-btn tv-focusable"
                data-tv-focusable
                @click="openRankChart(chart)"
              >
                <div class="tv-poster-art-wrap">
                  <img v-if="chart.coverUrl" :src="chart.coverUrl" alt="" class="tv-poster-img" />
                  <div v-else class="w-full h-full flex items-center justify-center">
                    <Icon :icon="iconMusic" class="w-10 h-10 text-white/35" />
                  </div>
                </div>
                <div class="tv-poster-title">{{ chart.name }}</div>
                <div class="tv-poster-sub">{{ chart.updateFrequency || '精选更新' }}</div>
              </button>
            </div>
          </section>

          <!-- New Song Express Shelf (Living-Room Fresh Releases!) -->
          <section v-if="newSongs.length" data-tv-new-songs>
            <h2 class="tv-shelf-header">新歌速递</h2>
            <div class="tv-poster-shelf">
              <button
                v-for="(s, idx) in newSongs.slice(0, 6)"
                :key="`${s.hash || s.id}_${idx}`"
                type="button"
                class="tv-poster-btn tv-focusable"
                data-tv-focusable
                @click="player.playQueue(newSongs, idx)"
              >
                <div class="tv-poster-art-wrap">
                  <img v-if="s.coverUrl" :src="s.coverUrl" alt="" class="tv-poster-img" />
                  <div v-else class="w-full h-full flex items-center justify-center">
                    <Icon :icon="iconMusic" class="w-10 h-10 text-white/35" />
                  </div>
                </div>
                <div class="tv-poster-title">{{ s.title }}</div>
                <div class="tv-poster-sub">{{ s.artist }}</div>
              </button>
            </div>
          </section>

          <!-- Recently Played Quick Shelf -->
          <section v-if="player.recentPlays.length" data-tv-recent-plays>
            <h2 class="tv-shelf-header">最近播放</h2>
            <div class="tv-track-grid mb-6">
              <button
                v-for="(s, idx) in player.recentPlays.slice(0, 6)"
                :key="`recent_${s.hash || s.id}_${idx}`"
                type="button"
                class="tv-track-item tv-focusable"
                :class="{ 'is-playing': player.currentSong?.id === s.id }"
                data-tv-focusable
                @click="player.playQueue(player.recentPlays, idx)"
              >
                <img v-if="s.coverUrl" :src="s.coverUrl" alt="" class="w-11 h-11 rounded-lg object-cover shrink-0" />
                <span v-else class="w-11 h-11 rounded-lg bg-white/10 flex items-center justify-center shrink-0">
                  <Icon :icon="iconMusic" class="w-5 h-5 text-white/45" />
                </span>
                <span class="flex-1 min-w-0">
                  <span class="block text-[15px] font-bold text-white truncate">{{ s.title }}</span>
                  <span class="block text-[12.5px] text-white/60 truncate mt-0.5">{{ s.artist }}</span>
                </span>
              </button>
            </div>
          </section>

          <!-- Clean Borderless Track Picks / Active Queue -->
          <section v-if="homeTrackPreview.length">
            <h2 class="tv-shelf-header">{{ dailySongs.length ? '为你精选' : '当前播放队列' }}</h2>
            <div class="tv-track-grid">
              <button
                v-for="(s, idx) in homeTrackPreview"
                :key="`${s.hash || s.id}_${idx}`"
                type="button"
                class="tv-track-item tv-focusable"
                :class="{ 'is-playing': player.currentSong?.id === s.id }"
                data-tv-focusable
                @click="player.playQueue(dailySongs.length ? dailySongs : player.queue, idx)"
              >
                <img v-if="s.coverUrl" :src="s.coverUrl" alt="" class="w-11 h-11 rounded-lg object-cover shrink-0" />
                <span v-else class="w-11 h-11 rounded-lg bg-white/10 flex items-center justify-center shrink-0">
                  <Icon :icon="iconMusic" class="w-5 h-5 text-white/45" />
                </span>
                <span class="flex-1 min-w-0">
                  <span class="block text-[15px] font-bold text-white truncate">{{ s.title }}</span>
                  <span class="block text-[12.5px] text-white/60 truncate mt-0.5">{{ s.artist }}</span>
                </span>
              </button>
            </div>
          </section>
        </template>
      </div>

      <!-- PERSONAL FM -->
      <div v-else-if="activeSection === 'fm'" key="fm">
        <h2 class="tv-shelf-header">客厅私人漫游电台</h2>
        <div class="grid grid-cols-2 gap-4">
          <button
            v-for="m in fmModes"
            :key="m.id"
            type="button"
            class="rounded-2xl p-6 bg-white/8 border-0 text-left text-white cursor-pointer flex flex-col justify-between min-h-[120px] tv-focusable"
            :class="{ '!bg-[#fa2d48]/28': player.fmMode === m.id && player.playMode === 'fm' }"
            data-tv-focusable
            @click="startFm(m.id)"
          >
            <Icon :icon="iconRadio" class="w-7 h-7 text-[#fa2d48]" />
            <div>
              <div class="text-[20px] font-bold">{{ m.label }}</div>
              <div class="text-[13.5px] text-white/65 mt-1">{{ m.sub }}</div>
            </div>
          </button>
        </div>
      </div>

      <!-- LIBRARY -->
      <div
        v-else-if="activeSection === 'library'"
        :key="activePlaylist ? `pl-${activePlaylist.globalCollectionId || activePlaylist.listId || activePlaylist.id}` : 'library'"
      >
        <div v-if="!accounts.isLoggedIn" class="py-12 text-center space-y-4">
          <h2 class="tv-shelf-header">我的资料库</h2>
          <div class="text-[18px] text-white/75">使用酷狗音乐 App 扫码登录，即刻同步你的全部收藏与歌单</div>
          <button type="button" class="tv-btn-white tv-focusable" data-tv-focusable @click="openLoginModal">
            <Icon :icon="iconQrcode" class="w-5 h-5" />
            <span>打开扫码登录</span>
          </button>
        </div>

        <template v-else-if="activePlaylist">
          <div class="tv-chart-drill-header" data-tv-playlist-drill>
            <div class="flex items-center gap-5 min-w-0 flex-1">
              <img
                v-if="activePlaylist.coverUrl || activePlaylistSongs[0]?.coverUrl"
                :src="activePlaylist.coverUrl || activePlaylistSongs[0]?.coverUrl"
                alt=""
                class="tv-chart-drill-cover"
              />
              <div v-else class="tv-chart-drill-cover bg-white/10 flex items-center justify-center">
                <Icon :icon="iconPlaylist" class="w-10 h-10 text-white/45" />
              </div>
              <div class="min-w-0">
                <div class="tv-hero-eyebrow flex items-center gap-2">
                  <span>{{ activePlaylist.isFavorite ? '我的红心收藏' : '个人歌单' }}</span>
                  <span v-if="activePlaylistSyncing" class="tv-sync-pill" data-tv-playlist-sync-badge>
                    <span class="tv-sync-dot" aria-hidden="true" />
                    <span>同步中 {{ activePlaylistLoadedCount }} / {{ Math.max(activePlaylistTotal, activePlaylistLoadedCount) }}</span>
                  </span>
                </div>
                <h1 class="text-[30px] font-extrabold text-white m-0 truncate">{{ activePlaylistName }}</h1>
                <p class="text-[14px] text-white/68 mt-1 mb-0 truncate" data-tv-playlist-status>
                  {{ activePlaylistStatusText }}
                </p>
              </div>
            </div>
            <div class="flex items-center gap-3 shrink-0">
              <button
                type="button"
                class="tv-btn-white tv-focusable"
                data-tv-focusable
                data-tv-playlist-play-all
                :disabled="!activePlaylistSongs.length"
                @click="activePlaylistSongs.length && player.playQueue(activePlaylistSongs, 0)"
              >
                <Icon :icon="iconPlayerPlayFilled" class="w-4.5 h-4.5" />
                <span>播放全部</span>
              </button>
              <button
                type="button"
                class="tv-btn-glass tv-focusable"
                data-tv-focusable
                data-tv-playlist-shuffle
                :disabled="!activePlaylistSongs.length"
                @click="shufflePlayTvTracks(activePlaylistSongs)"
              >
                <Icon :icon="iconArrowsShuffle" class="w-4.5 h-4.5" />
                <span>随机播放</span>
              </button>
              <button
                type="button"
                class="tv-btn-glass tv-focusable !px-3.5"
                aria-label="刷新歌单"
                data-tv-focusable
                :disabled="activePlaylistSyncing"
                @click="activePlaylist && openUserPlaylist(activePlaylist, true)"
              >
                <Icon :icon="iconRefresh" class="w-4.5 h-4.5" :class="{ 'animate-spin': activePlaylistSyncing }" />
              </button>
              <button
                type="button"
                class="tv-btn-glass tv-focusable"
                data-tv-focusable
                data-tv-playlist-back
                @click="closePlaylistDrill"
              >
                <Icon :icon="iconArrowLeft" class="w-4.5 h-4.5" />
                <span>返回歌单</span>
              </button>
            </div>
          </div>

          <div v-if="activePlaylistLoading && !activePlaylistSongs.length" class="py-12 text-center text-[17px] text-white/60">
            正在全量同步「{{ activePlaylistName }}」曲目列表…
          </div>
          <div v-else-if="!activePlaylistSongs.length" class="py-12 text-center text-[17px] text-white/60">
            该歌单暂时没有歌曲
          </div>
          <template v-else>
            <div class="tv-track-grid" data-tv-playlist-tracks>
              <button
                v-for="(s, idx) in visiblePlaylistSongs"
                :key="`${s.fileId || s.hash || s.id}_${idx}`"
                type="button"
                class="tv-track-item tv-focusable"
                :class="{ 'is-playing': player.currentSong?.id === s.id }"
                data-tv-focusable
                @focus="playlistSlice.ensureIndexVisible(idx)"
                @click="player.playQueue(activePlaylistSongs, idx)"
              >
                <span class="w-7 text-center text-[13.5px] font-mono tabular-nums text-white/50 shrink-0">{{ idx + 1 }}</span>
                <img v-if="s.coverUrl" :src="s.coverUrl" alt="" class="w-11 h-11 rounded-lg object-cover shrink-0" />
                <span v-else class="w-11 h-11 rounded-lg bg-white/10 flex items-center justify-center shrink-0">
                  <Icon :icon="iconMusic" class="w-5 h-5 text-white/45" />
                </span>
                <span class="flex-1 min-w-0">
                  <span class="block text-[15px] font-bold text-white truncate">{{ s.title }}</span>
                  <span class="block text-[12.5px] text-white/60 truncate mt-0.5">{{ s.artist }}</span>
                </span>
              </button>
            </div>
            <div v-if="playlistSlice.hasMore.value" class="tv-load-more-row">
              <button
                type="button"
                class="tv-btn-glass tv-focusable"
                data-tv-focusable
                data-tv-load-more
                @click="playlistSlice.expandMore()"
              >
                展开更多（已显示 {{ playlistSlice.visibleCount.value }} / {{ activePlaylistSongs.length }} 首）
              </button>
            </div>
          </template>
        </template>

        <template v-else>
          <div class="flex items-center justify-between mb-4">
            <h2 class="tv-shelf-header !mb-0">我的资料库</h2>
            <button
              type="button"
              class="tv-btn-glass tv-focusable"
              data-tv-focusable
              @click="playlistsStore.fetchPlaylists(true)"
            >
              <Icon :icon="iconRefresh" class="w-4 h-4" />
              <span>刷新歌单</span>
            </button>
          </div>
          <div class="tv-poster-shelf">
            <button
              v-for="pl in userPlaylists"
              :key="pl.id"
              type="button"
              class="tv-poster-btn tv-focusable"
              data-tv-focusable
              data-tv-library-card
              @click="openUserPlaylist(pl)"
            >
              <div class="tv-poster-art-wrap">
                <img v-if="pl.coverUrl" :src="pl.coverUrl" alt="" class="tv-poster-img" />
                <div v-else class="w-full h-full flex items-center justify-center">
                  <Icon :icon="iconPlaylist" class="w-10 h-10 text-white/35" />
                </div>
              </div>
              <div class="tv-poster-title">{{ pl.name }}</div>
              <div class="tv-poster-sub">{{ pl.trackCount }} 首歌曲</div>
            </button>
          </div>
        </template>
      </div>

      <!-- CLOUD DISK -->
      <div v-else-if="activeSection === 'cloud'" key="cloud">
        <div class="flex items-center justify-between gap-4 mb-4">
          <div class="flex items-center gap-3 min-w-0">
            <h2 class="tv-shelf-header !mb-0">私人音乐云盘</h2>
            <span v-if="cloudStatusText" class="tv-sync-pill" data-tv-cloud-badge>
              <span v-if="cloudSyncing" class="tv-sync-dot" aria-hidden="true" />
              <span>{{ cloudStatusText }}</span>
            </span>
          </div>
          <div v-if="accounts.isLoggedIn" class="flex items-center gap-2.5 shrink-0">
            <button
              v-if="cloudSongs.length"
              type="button"
              class="tv-btn-white tv-focusable"
              data-tv-focusable
              data-tv-cloud-play-all
              @click="player.playQueue(cloudSongs, 0)"
            >
              <Icon :icon="iconPlayerPlayFilled" class="w-4.5 h-4.5" />
              <span>播放全部</span>
            </button>
            <button
              v-if="cloudSongs.length"
              type="button"
              class="tv-btn-glass tv-focusable"
              data-tv-focusable
              @click="shufflePlayTvTracks(cloudSongs)"
            >
              <Icon :icon="iconArrowsShuffle" class="w-4.5 h-4.5" />
              <span>随机播放</span>
            </button>
            <button
              type="button"
              class="tv-btn-glass tv-focusable"
              data-tv-focusable
              :disabled="cloudSyncing"
              @click="loadCloudList(true)"
            >
              <Icon :icon="iconRefresh" class="w-4 h-4" :class="{ 'animate-spin': cloudSyncing }" />
              <span>刷新</span>
            </button>
          </div>
        </div>
        <div v-if="!accounts.isLoggedIn" class="py-12 text-center space-y-4">
          <div class="text-[17px] text-white/70">登录后自动同步你的酷狗私人音乐云盘</div>
          <button type="button" class="tv-btn-white tv-focusable" data-tv-focusable @click="openLoginModal">
            扫码登录
          </button>
        </div>
        <div v-else-if="cloudLoading && !cloudSongs.length" class="py-12 text-center text-[17px] text-white/60">
          正在全量同步私人音乐云盘…
        </div>
        <div v-else-if="!cloudSongs.length" class="py-12 text-center text-[17px] text-white/70">
          云盘暂时为空，可在手机或 PC 端上传音频后在此畅听
        </div>
        <template v-else>
          <div class="tv-track-grid" data-tv-cloud-tracks>
            <button
              v-for="(s, idx) in visibleCloudSongs"
              :key="`${s.kvId || s.hash || s.id}_${idx}`"
              type="button"
              class="tv-track-item tv-focusable"
              :class="{ 'is-playing': player.currentSong?.id === s.id }"
              data-tv-focusable
              @focus="cloudSlice.ensureIndexVisible(idx)"
              @click="player.playQueue(cloudSongs, idx)"
            >
              <span class="w-7 text-center text-[13.5px] font-mono tabular-nums text-white/50 shrink-0">{{ idx + 1 }}</span>
              <span class="w-11 h-11 rounded-lg bg-emerald-500/20 text-emerald-300 flex items-center justify-center shrink-0">
                <Icon :icon="iconCloud" class="w-5 h-5" />
              </span>
              <span class="flex-1 min-w-0">
                <span class="block text-[15px] font-bold text-white truncate">{{ s.title }}</span>
                <span class="block text-[12.5px] text-white/60 truncate mt-0.5">{{ s.artist }} · 音乐云盘</span>
              </span>
            </button>
          </div>
          <div v-if="cloudSlice.hasMore.value" class="tv-load-more-row">
            <button
              type="button"
              class="tv-btn-glass tv-focusable"
              data-tv-focusable
              data-tv-load-more
              @click="cloudSlice.expandMore()"
            >
              展开更多（已显示 {{ cloudSlice.visibleCount.value }} / {{ cloudSongs.length }} 首）
            </button>
          </div>
        </template>
      </div>

      <!-- SEARCH -->
      <div v-else-if="activeSection === 'search'" key="search">
        <h2 class="tv-shelf-header">遥控热词与搜索点歌</h2>
        <form class="flex items-center gap-3 mb-3.5" @submit.prevent="runTvSearch()">
          <input
            v-model="searchQuery"
            type="text"
            placeholder="输入歌名/歌手，或点选下方热词…"
            class="flex-1 h-11 px-4 rounded-full bg-white/10 border border-white/16 text-[15px] text-white placeholder:text-white/45 tv-focusable"
            data-tv-focusable
          />
          <button type="submit" class="tv-btn-white tv-focusable !h-11" data-tv-focusable :disabled="tvSearching">
            <Icon :icon="iconSearch" class="w-4.5 h-4.5" />
            <span>{{ tvSearching ? '搜索中…' : '搜索' }}</span>
          </button>
        </form>

        <!-- TV Multi-Source Search Switcher (D-Pad Focusable) -->
        <div v-if="tvSearchSources.length > 1" class="flex flex-wrap gap-2 mb-3.5" data-tv-search-sources>
          <button
            v-for="src in tvSearchSources"
            :key="src.id"
            type="button"
            class="tv-util-pill tv-focusable"
            :class="{ '!bg-white !text-[#090a0f]': tvSearchSourceId === src.id }"
            data-tv-focusable
            :data-tv-search-source="src.id"
            @click="selectTvSearchSource(src.id)"
          >
            {{ src.label }}
          </button>
        </div>

        <div class="flex flex-wrap gap-2.5 mb-5">
          <button
            v-for="kw in hotKeywords"
            :key="kw"
            type="button"
            class="tv-util-pill tv-focusable"
            data-tv-focusable
            @click="runTvSearch(kw)"
          >
            {{ kw }}
          </button>
        </div>

        <div v-if="tvSearching" class="py-10 text-center text-[16px] text-white/60">正在检索曲库…</div>
        <div v-else-if="searchResults.length" class="tv-track-grid">
          <button
            v-for="(s, idx) in searchResults"
            :key="`${s.hash || s.id}_${idx}`"
            type="button"
            class="tv-track-item tv-focusable"
            data-tv-focusable
            @click="player.playQueue(searchResults, idx)"
          >
            <img v-if="s.coverUrl" :src="s.coverUrl" alt="" class="w-11 h-11 rounded-lg object-cover shrink-0" />
            <span v-else class="w-11 h-11 rounded-lg bg-white/10 flex items-center justify-center shrink-0">
              <Icon :icon="iconMusic" class="w-5 h-5 text-white/45" />
            </span>
            <span class="flex-1 min-w-0">
              <span class="block text-[15px] font-bold text-white truncate">{{ s.title }}</span>
              <span class="block text-[12.5px] text-white/60 truncate mt-0.5">{{ s.artist }}<span v-if="s.sourceTag"> · {{ s.sourceTag }}</span></span>
            </span>
          </button>
        </div>
      </div>

      <!-- SETTINGS: Complete Dual-Pane Apple TV Settings + Official Brand & Author Card -->
      <div v-else-if="activeSection === 'settings'" key="settings" data-tv-settings-page>
        <h2 class="tv-shelf-header">电视偏好设置</h2>
        <div class="tv-settings-layout">
          <aside class="tv-settings-rail">
            <button
              v-for="tab in tvSettingsTabs"
              :key="tab.id"
              type="button"
              class="tv-settings-nav-btn tv-focusable"
              :class="{ 'is-active': activeSettingsTab === tab.id }"
              data-tv-focusable
              :data-tv-settings-tab="tab.id"
              @click="activeSettingsTab = tab.id"
            >
              {{ tab.label }}
            </button>
          </aside>

          <div class="tv-settings-content">
            <!-- Tab 1: Audio & EQ -->
            <div v-if="activeSettingsTab === 'audio'" class="tv-settings-stack">
              <div class="tv-settings-card">
                <div class="tv-settings-label">默认串流音质</div>
                <div class="flex flex-wrap gap-2.5">
                  <button
                    v-for="q in (['high', 'flac', '320', '128'] as const)"
                    :key="q"
                    type="button"
                    class="tv-btn-glass tv-focusable"
                    :class="{ '!bg-white !text-[#090a0f]': settings.quality === q }"
                    data-tv-focusable
                    @click="settings.quality = q; ui.showToast('已切换默认串流音质')"
                  >
                    {{ q === 'high' ? 'Hi-Res 母带' : q === 'flac' ? '无损 FLAC' : q === '320' ? '高品 320K' : '标准 128K' }}
                  </button>
                </div>
              </div>

              <div class="tv-settings-card">
                <div class="tv-settings-label">客厅 10 段音效预设</div>
                <div class="flex flex-wrap gap-2.5">
                  <button
                    v-for="eq in tvEqChoices"
                    :key="eq.id"
                    type="button"
                    class="tv-btn-glass tv-focusable"
                    :class="{ '!bg-white !text-[#090a0f]': settings.eqPreset === eq.id }"
                    data-tv-focusable
                    @click="settings.applyEqPreset(eq.id); ui.showToast(`已切换 ${eq.label}`)"
                  >
                    {{ eq.label }}
                  </button>
                </div>
              </div>

              <div class="tv-settings-card">
                <div class="tv-settings-label">歌曲衔接过渡</div>
                <div class="flex flex-wrap gap-2.5">
                  <button
                    v-for="tr in tvTransitionChoices"
                    :key="tr.id"
                    type="button"
                    class="tv-btn-glass tv-focusable"
                    :class="{ '!bg-white !text-[#090a0f]': settings.transitionMode === tr.id }"
                    data-tv-focusable
                    @click="settings.transitionMode = tr.id"
                  >
                    {{ tr.label }}
                  </button>
                </div>
              </div>
            </div>

            <!-- Tab 2: Lyrics & Big Screen -->
            <div v-else-if="activeSettingsTab === 'lyrics'" class="tv-settings-stack">
              <div class="tv-settings-card">
                <div class="tv-settings-label">大屏 KTV 歌词字号</div>
                <div class="flex flex-wrap gap-2.5">
                  <button
                    v-for="sz in tvLyricSizeChoices"
                    :key="sz.id"
                    type="button"
                    class="tv-btn-glass tv-focusable"
                    :class="{ '!bg-white !text-[#090a0f]': settings.lyricFontSize === sz.id }"
                    data-tv-focusable
                    @click="settings.lyricFontSize = sz.id"
                  >
                    {{ sz.label }}
                  </button>
                </div>
              </div>

              <div class="tv-settings-card">
                <div class="tv-settings-label">多语种辅助显示</div>
                <div class="flex flex-wrap gap-2.5">
                  <button
                    type="button"
                    class="tv-btn-glass tv-focusable"
                    :class="{ '!bg-white !text-[#090a0f]': settings.showTranslation }"
                    data-tv-focusable
                    @click="settings.showTranslation = !settings.showTranslation"
                  >
                    {{ settings.showTranslation ? '双语译文：已开启' : '双语译文：已关闭' }}
                  </button>
                  <button
                    type="button"
                    class="tv-btn-glass tv-focusable"
                    :class="{ '!bg-white !text-[#090a0f]': settings.showRomanization }"
                    data-tv-focusable
                    @click="settings.showRomanization = !settings.showRomanization"
                  >
                    {{ settings.showRomanization ? '日韩罗马音：已开启' : '日韩罗马音：已关闭' }}
                  </button>
                </div>
              </div>

              <div class="tv-settings-card">
                <div class="tv-settings-label">客厅沉浸画报屏保（OLED 防烧屏）</div>
                <div class="flex flex-wrap gap-2.5">
                  <button
                    v-for="opt in tvScreensaverChoices"
                    :key="opt.id"
                    type="button"
                    class="tv-btn-glass tv-focusable"
                    :class="{ '!bg-white !text-[#090a0f]': tvScreensaverMins === opt.id }"
                    data-tv-focusable
                    @click="setTvScreensaverMins(opt.id)"
                  >
                    {{ opt.label }}
                  </button>
                </div>
              </div>
            </div>

            <!-- Tab 3: Sleep Timer & Form Factor -->
            <div v-else-if="activeSettingsTab === 'timer'" class="tv-settings-stack">
              <div class="tv-settings-card">
                <div class="tv-settings-label">
                  客厅睡眠定时
                  <span v-if="player.sleepTimerBadge" class="ml-2 text-[12.5px] font-semibold text-indigo-300">
                    （{{ player.sleepTimerBadge }}）
                  </span>
                </div>
                <div class="flex flex-wrap gap-2.5">
                  <button
                    v-for="st in tvSleepChoices"
                    :key="st.id"
                    type="button"
                    class="tv-btn-glass tv-focusable"
                    :class="{ '!bg-white !text-[#090a0f]': player.sleepTimerMode === st.id }"
                    data-tv-focusable
                    @click="player.setSleepTimer(st.id); ui.showToast(`睡眠定时：${st.label}`)"
                  >
                    {{ st.label }}
                  </button>
                </div>
              </div>

              <div class="tv-settings-card">
                <div class="tv-settings-label">界面形态切换</div>
                <div class="flex flex-wrap gap-2.5">
                  <button
                    v-for="opt in formFactorChoices"
                    :key="opt.id"
                    type="button"
                    class="tv-btn-glass tv-focusable"
                    :class="{ '!bg-white !text-[#090a0f]': settings.uiFormFactorMode === opt.id }"
                    data-tv-focusable
                    @click="selectTvFormFactor(opt.id)"
                  >
                    {{ opt.label }}
                  </button>
                </div>
              </div>
            </div>

            <!-- Tab 4: Updates & Official Brand / Author -->
            <div v-else class="tv-settings-stack">
              <div class="tv-settings-card">
                <div class="tv-settings-label">应用更新通道</div>
                <div class="flex flex-wrap gap-2.5">
                  <button
                    type="button"
                    class="tv-btn-glass tv-focusable"
                    :class="{ '!bg-white !text-[#090a0f]': settings.updateChannel === 'stable' }"
                    data-tv-focusable
                    @click="settings.updateChannel = 'stable'"
                  >
                    稳定版通道
                  </button>
                  <button
                    type="button"
                    class="tv-btn-glass tv-focusable"
                    :class="{ '!bg-white !text-[#090a0f]': settings.updateChannel === 'beta' }"
                    data-tv-focusable
                    @click="settings.updateChannel = 'beta'"
                  >
                    抢先测试版通道
                  </button>
                </div>
              </div>

              <MeluneBrandAboutCard variant="tv" />
            </div>
          </div>
        </div>
      </div>
      </Transition>
    </main>

    <!-- Slim Floating Apple TV Bottom Now-Playing Pill with Live Progress Line -->
    <footer class="tv-dock" data-tv-zone="dock">
      <div class="tv-dock-progress" aria-hidden="true">
        <div v-if="dockClimaxStyle" class="tv-dock-climax" :style="dockClimaxStyle" />
        <div class="tv-dock-progress-fill" :style="{ width: `${dockProgressPct}%` }" />
      </div>

      <button
        type="button"
        class="tv-dock-track-btn tv-focusable"
        data-tv-focusable
        @click="openKtvStage"
      >
        <img
          v-if="player.currentSong?.coverUrl"
          :src="player.currentSong.coverUrl"
          alt=""
          class="w-10 h-10 rounded-full object-cover shrink-0"
        />
        <span v-else class="w-10 h-10 rounded-full bg-white/10 flex items-center justify-center shrink-0">
          <Icon :icon="iconMusic" class="w-5 h-5 text-white/50" />
        </span>
        <span class="min-w-0 flex-1">
          <span class="block text-[14.5px] font-bold text-white truncate">
            {{ player.currentSong?.title || '迷音 MIYIN TV' }}
          </span>
          <span class="block text-[12px] text-white/62 truncate">
            {{ currentLyricSnippet }}
          </span>
        </span>
      </button>

      <div class="flex items-center gap-2 shrink-0">
        <button
          type="button"
          class="tv-dock-btn tv-focusable"
          data-tv-focusable
          aria-label="上一首"
          @click="player.previous(true)"
        >
          <Icon :icon="iconPlayerSkipBackFilled" class="w-4.5 h-4.5" />
        </button>
        <button
          type="button"
          class="tv-dock-btn is-primary tv-focusable"
          data-tv-focusable
          aria-label="播放暂停"
          @click="handleDockPlayToggle"
        >
          <Icon :icon="player.isPlaying ? iconPlayerPauseFilled : iconPlayerPlayFilled" class="w-5 h-5" />
        </button>
        <button
          type="button"
          class="tv-dock-btn tv-focusable"
          data-tv-focusable
          aria-label="下一首"
          @click="player.next()"
        >
          <Icon :icon="iconPlayerSkipForwardFilled" class="w-4.5 h-4.5" />
        </button>
        <button
          type="button"
          class="tv-dock-btn tv-focusable"
          data-tv-focusable
          data-tv-dock-ktv
          @click="openKtvStage"
        >
          <Icon :icon="iconMicrophone" class="w-4 h-4" />
          <span>KTV 歌词</span>
        </button>
      </div>
    </footer>

    <!-- Centered tvOS Frosted Glass Modal for QR Login OR Phone-to-TV Remote -->
    <Transition name="tv-modal-pop" appear>
    <div v-if="activeModal" class="tv-modal-scrim" data-tv-scope="overlay">
      <div class="tv-modal-card">
        <div class="tv-qr-box">
          <img
            v-if="activeModal === 'login' ? loginQrDataUrl : remoteQrDataUrl"
            :src="activeModal === 'login' ? loginQrDataUrl : remoteQrDataUrl"
            alt="二维码"
            class="w-full h-full object-contain"
          />
          <Icon v-else :icon="iconQrcode" class="w-16 h-16 text-neutral-400" />
        </div>

        <div class="flex-1 min-w-0 space-y-3">
          <div class="text-[22px] font-extrabold text-white">
            {{ activeModal === 'login' ? '手机扫码登录迷音 TV' : '手机无线遥控客厅点歌' }}
          </div>
          <p class="text-[14px] text-white/72 m-0 leading-relaxed">
            {{
              activeModal === 'login'
                ? loginQrStatus
                : '在手机端打开 迷音 → 迷音接力 → 扫一扫，即可把客厅电视当无线点歌台，远程选歌、推队列、切 KTV 伴奏。'
            }}
          </p>
          <div v-if="activeModal === 'remote'" class="flex flex-wrap gap-2 text-[13px] font-mono">
            <span class="px-3 py-1 rounded-full bg-white/10 text-white/90">{{ remoteHostUrl }}</span>
            <span class="px-3 py-1 rounded-full bg-emerald-500/20 text-emerald-300">PIN: {{ remotePin }}</span>
          </div>
          <div class="flex items-center gap-3 pt-1">
            <button
              v-if="activeModal === 'login'"
              type="button"
              class="tv-btn-white tv-focusable"
              data-tv-focusable
              @click="generateTvLoginQr"
            >
              <Icon :icon="iconRefresh" class="w-4 h-4" />
              <span>刷新二维码</span>
            </button>
            <button
              type="button"
              class="tv-btn-glass tv-focusable"
              data-tv-focusable
              data-tv-modal-close
              @click="activeModal = ''; stopLoginPoll()"
            >
              <Icon :icon="iconX" class="w-4 h-4" />
              <span>关闭</span>
            </button>
          </div>
        </div>
      </div>
    </div>
    </Transition>

    <TvNowPlayingStage
      :open="ktvOpen"
      :screensaver-idle-mins="tvScreensaverMins"
      @close="ktvOpen = false"
      @open-remote="openRemoteModal"
    />
  </div>
</template>
