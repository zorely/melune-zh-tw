<script setup lang="ts">
import { computed, defineAsyncComponent, nextTick, onMounted, onUnmounted, ref, watch } from 'vue';
import { useRouter } from 'vue-router';
import { Capacitor } from '@capacitor/core';
import { Icon } from '@iconify/vue';
import iconPlayerPlayFilled from '@iconify/icons-tabler/player-play-filled';
import iconPlayerPauseFilled from '@iconify/icons-tabler/player-pause-filled';
import iconPlayerTrackNextFilled from '@iconify/icons-tabler/player-track-next-filled';
import iconPlayerTrackPrevFilled from '@iconify/icons-tabler/player-track-prev-filled';
import iconHeart from '@iconify/icons-tabler/heart';
import iconHeartFilled from '@iconify/icons-tabler/heart-filled';
import iconDots from '@iconify/icons-tabler/dots';
import iconMessageQuote from '@iconify/icons-tabler/blockquote';
import iconMessageCircle from '@iconify/icons-tabler/message-circle';
import iconPlaylist from '@iconify/icons-tabler/playlist';
import iconArrowsShuffle from '@iconify/icons-tabler/arrows-shuffle';
import iconRepeat from '@iconify/icons-tabler/repeat';
import iconRepeatOnce from '@iconify/icons-tabler/repeat-once';
import iconSparkles from '@iconify/icons-tabler/sparkles';
import iconX from '@iconify/icons-tabler/x';
import iconMusic from '@iconify/icons-tabler/music';
import iconLanguage from '@iconify/icons-tabler/language';
import iconMoon from '@iconify/icons-tabler/moon';
import iconPhoto from '@iconify/icons-tabler/photo';
import iconPlayerTrackNext from '@iconify/icons-tabler/player-track-next';
import iconTrash from '@iconify/icons-tabler/trash';
import iconAdjustments from '@iconify/icons-tabler/adjustments';
import iconMicrophone2 from '@iconify/icons-tabler/microphone-2';
import iconWand from '@iconify/icons-tabler/wand';
import iconDeviceMobileRotated from '@iconify/icons-tabler/device-mobile-rotated';
import iconLayoutGrid from '@iconify/icons-tabler/layout-grid';
import iconGripVertical from '@iconify/icons-tabler/grip-vertical';
import iconRefresh from '@iconify/icons-tabler/refresh';
import iconDevices from '@iconify/icons-tabler/devices';
import iconArrowsMaximize from '@iconify/icons-tabler/arrows-maximize';
import iconArrowsMinimize from '@iconify/icons-tabler/arrows-minimize';
import type { PlayMode, SongClimaxRange } from '@/types/music';
import { kugouApi } from '@/services/kugou/kugouEngine';
import { openArtistProfileFromSong } from '@/services/playback/artistNavigation';
import {
  computeCoverCarouselLayout,
  computeInscribedSquareRect,
  computeQueueWindow,
  computeSharedArtworkTransform,
  getRingSlotAssignment,
  rotateRingCenter,
  stepCriticallyDampedSpring,
  type BoxRect,
  type RingSlotId,
} from '@/utils/heroMorph';
import {
  computeOrientationStageClass,
  doesViewportMatchOrientation,
  GPU_SETTLE_DELAY_MS,
  normalizeFluidCurtainColors,
  ROTATION_WAIT_CEILING_MS,
  type OrientationTransitionPhase,
} from '@/utils/orientationTransition';
import { shouldKeepNowPlayingScreenOn } from '@/utils/keepScreenOnPolicy';
import { preloadAndDecodeImage, useDecodedCover } from '@/composables/useDecodedCover';
import { useResponsiveViewport } from '@/composables/useResponsiveViewport';
import { usePlayerStore } from '@/stores/player';
import { usePluginsStore } from '@/stores/plugins';
import { useSettingsStore } from '@/stores/settings';
import {
  getLocalFileUri,
  isLocalSong,
  staticCoverSourceLabel,
  visibleCoverUrlFor,
} from '@/services/playback/localOfflineGuard';
import { resolveSongCoverUrl } from '@/services/itunes/itunesMeta';
import { resolveArtwork } from '@/services/cover/artwork';
import AudioBadges from './AudioBadges.vue';
import AudioAnalysisPanel from './AudioAnalysisPanel.vue';
import HrBadge from './HrBadge.vue';
import DolbyAtmosBadge from './DolbyAtmosBadge.vue';
import MarqueeTitle from './MarqueeTitle.vue';
import TitleMarkerBadges from './TitleMarkerBadges.vue';
import {
  atmosBadgeLabel,
  formatSpecLabel,
  hasAppleDigitalMasterEvidence,
  purchaseBadgeLabel,
  titleBadgeKind,
} from '@/services/playback/hiResBadge';
import { resolveFluidTheme, shouldHideStatusBar } from '@/utils/playerUi';
import { lyricPaletteFromCover } from '@/utils/lyricPalette';
import { motionCoverNative } from '@/native/echoSystem';
import MotionCover from './MotionCover.vue';
import SpectrumBars from './SpectrumBars.vue';
import { SPECTRUM_BARS_HEIGHT_PX } from '@/utils/spectrumBars';
import MotionCoverDiagnostics from './MotionCoverDiagnostics.vue';
import {
  isMotionBackdropHeartbeatStale,
  MOTION_COVER_PRIORITY,
} from '@/utils/motionCover';
import {
  animatedArtworkVersion,
  ensureAnimatedArtworkLoaded,
  motionCoverPairForSong,
  pickMotionCoverSrc,
  type MotionCoverPair,
} from '@/services/animatedArtwork/animatedArtwork';
import AlbumMetaLine from './AlbumMetaLine.vue';
import { useUiStore } from '@/stores/ui';
import { useNetworkStore } from '@/stores/network';
import { useConnectStore } from '@/services/sync/meluneConnectService';
import { useI18n } from '@/i18n';
import { echoSystem } from '@/native/echoSystem';
import FluidCoverBackground from './FluidCoverBackground.vue';
import KrcLyricsView from './KrcLyricsView.vue';
import QueueRulesPanel from './QueueRulesPanel.vue';
const LandscapeStudioStage = defineAsyncComponent(() => import('./LandscapeStudioStage.vue'));

const router = useRouter();
const player = usePlayerStore();
const plugins = usePluginsStore();
const settings = useSettingsStore();
const ui = useUiStore();
const network = useNetworkStore();
const connect = useConnectStore();
const { t } = useI18n();

const weakNetworkPill = computed<{ text: string; canRetry: boolean } | null>(() => {
  if (!network.isOnline && (player.isResolving || player.isBuffering || player.playbackStalledReason === 'offline')) {
    return { text: t('player.offlineRetry'), canRetry: true };
  }
  if (player.playbackStalledReason === 'timeout') {
    return { text: t('player.timeoutRetry'), canRetry: true };
  }
  if (player.playbackStalledReason === 'error') {
    return { text: t('player.connectionLostRetry'), canRetry: true };
  }
  if (player.isResolvingSlow || player.isBufferingSlow) {
    return { text: t('player.bufferingSlow'), canRetry: false };
  }
  return null;
});

// 靜態封面第一優先（1.0.0 封面管線簡化，照 Apple 原則）：
// 共用退回鏈（本地封面檔→本地縮圖→已下載補圖），本地離線擋
// 遠端時退回本地，絕不整張消失。播放中仍無封面（重裝後快取
// 未回填）即時原生提取內嵌圖，靜態必顯。
const extractedCoverUrl = ref('');
const extractedCoverForId = ref('');
function visibleCoverUrl(song: typeof player.currentSong): string {
  if (!song) return '';
  const resolved = resolveSongCoverUrl(song);
  const withOverride =
    resolved && resolved !== song.coverUrl ? { ...song, coverUrl: resolved } : song;
  const url = visibleCoverUrlFor(withOverride, settings.localOfflineModeEnabled, 420);
  if (url) return url;
  if (extractedCoverForId.value === song.id && extractedCoverUrl.value) {
    return extractedCoverUrl.value;
  }
  return '';
}
const staticCoverSource = computed(() =>
  staticCoverSourceLabel(
    player.currentSong,
    settings.localOfflineModeEnabled,
    extractedCoverForId.value === player.currentSong?.id ? extractedCoverUrl.value : '',
  ),
);
watch(
  () => player.currentSong?.id,
  async () => {
    const song = player.currentSong;
    extractedCoverUrl.value = '';
    extractedCoverForId.value = '';
    if (!song || !isLocalSong(song)) return;
    if (visibleCoverUrl(song)) return;
    const uri = getLocalFileUri(song);
    if (!uri) return;
    const url = await echoSystem.extractLocalCoverUrl(uri);
    if (url && player.currentSong?.id === song.id) {
      extractedCoverUrl.value = url;
      extractedCoverForId.value = song.id;
    }
  },
  { immediate: true },
);

// Hi-Res / purchase badges use the actual file spec first (scanner/probe
// metadata on the song); the decoded-stream spec only fills gaps, since
// its bit depth is decoder output depth (often 16-bit for a 24-bit file).
const currentBadgeSpec = computed(() => player.displayAudioSpec);
// HR badge (v2.6.1): one per now-playing screen, right after the song
// title (user screenshot: not inside the bottom spec pill). Cover-corner
// and meta-row AudioBadges get hide-hi-res so the same screen never
// stacks two high-res badges; the Dolby Atmos badge likewise shows
// once, in the meta row (cover hides it), with no "E-AC-3 JOC" text
// beside it. Spec text appears once per screen: the progress-row pill.
// Title-slot badge (v2.8.1): ADM > HR > HiFi > AAC, right after the title.
const currentTitleBadge = computed(() =>
  titleBadgeKind(currentBadgeSpec.value, player.currentSong),
);
// 規格標籤一屏一處：沉浸直屏在進度列中央小標籤只顯示規格本身
// （如「ALAC 24 Bit 48 kHz」，不加保真壓縮圖標／文字），其他模式
// 在歌手下方 meta 行顯示。
const currentSpecLabel = computed(() => formatSpecLabel(currentBadgeSpec.value));

// 音質標籤點擊：線上來源開檔位選單切換（切換後續播同位置，
// 走 player.selectQualityForCurrentTrack 既有即時重載）；
// 本地曲目顯示規格資訊，不切換。
const qualityMenuOpen = ref(false);
const analysisOpen = ref(false);
const QUALITY_OPTIONS = [
  { id: '128', label: '標準', spec: '128 kbps' },
  { id: '320', label: '高品質', spec: '320 kbps' },
  { id: 'flac', label: '無損', spec: 'FLAC' },
  { id: 'high', label: '母帶', spec: 'Hi-Res' },
] as const;
const qualityMenuOptions = computed(() => {
  const avail = player.availableQualities;
  return QUALITY_OPTIONS.map((opt) => ({
    ...opt,
    available: !avail.length || avail.includes(opt.id),
    active: (player.activeStreamQuality || settings.quality) === opt.id,
  }));
});
function onSpecLabelTap() {
  echoSystem.haptic('light');
  const song = player.currentSong;
  if (!song) return;
  if (isLocalSong(song)) {
    // 本地曲目點規格標籤開音質分析（規格資訊在面板內）。
    analysisOpen.value = true;
    return;
  }
  qualityMenuOpen.value = !qualityMenuOpen.value;
}
function selectQualityOption(id: (typeof QUALITY_OPTIONS)[number]['id']) {
  qualityMenuOpen.value = false;
  echoSystem.haptic('selection');
  player.selectQualityForCurrentTrack(id);
}
// Fluid theme (v2.8.1): light / dark / follow interface + dynamic toggle.
const fluidTheme = computed(() => resolveFluidTheme(settings.fluidThemeMode, settings.isDark));
// Dolby Atmos badge (v2.6.3, user screenshot): transparent mark + text
// right after the title, same slot as HR/HiFi — no longer in the meta
// row below the artist. When a track is both Atmos and HR/HiFi the
// badges sit side by side, Atmos first (spatial format before tier).
const currentIsAtmos = computed(() =>
  Boolean(atmosBadgeLabel(player.currentSong, currentBadgeSpec.value)),
);
// Meta-row badges (plain iTunes purchase text only; ADM lives in the
// title slot) render only when present, so no empty row is left behind.
const metaBadgesVisible = computed(
  () =>
    Boolean(purchaseBadgeLabel(player.currentSong)) &&
    !hasAppleDigitalMasterEvidence(player.currentSong),
);

// Hide-status-bar setting (v2.8.1): applies while the player is open;
// closing the player or turning the setting off restores the bar.
// Landscape system-bar hiding is handled natively with priority.
watch(
  () => [ui.nowPlayingOpen, settings.hideStatusBarInPlayer] as const,
  ([open, enabled]) => {
    void echoSystem.setStatusBarHidden(
      shouldHideStatusBar({ enabled, nowPlayingOpen: open }),
    );
  },
  { immediate: true },
);
onUnmounted(() => {
  void echoSystem.setStatusBarHidden(false);
});

// Local motion cover: only for the current local track, only when the
// setting is on. Remote URLs are rejected inside resolveMotionCoverSrc
// (local zero-network); load failure falls back to the static cover.
// v2.8.1 第 19 條：專輯資料夾本地影片優先；沒有本地影片時用使用者
// 主動抓取快取的 Apple Music 動態封面（方形／直式雙版本，皆為本地
// mp4，播放不連網）。方形框用方形、直屏沉浸 backdrop 用直式 tall。
void ensureAnimatedArtworkLoaded();
function motionCoverPairFor(song: typeof player.currentSong): MotionCoverPair {
  void animatedArtworkVersion.value;
  if (!settings.motionCoverEnabled || !song || !isLocalSong(song)) {
    return { square: '', tall: '', fromCache: false };
  }
  return motionCoverPairForSong(song, settings.animatedArtworkEnabled);
}
const motionCoverPair = computed(() => motionCoverPairFor(player.currentSong));
const motionCoverSrc = computed(() => pickMotionCoverSrc(motionCoverPair.value, 'square'));
const motionCoverTallSrc = computed(() => pickMotionCoverSrc(motionCoverPair.value, 'tall'));
const motionCoverActive = computed(
  // Lyrics page keeps the cover moving too (mini header / morphed
  // slot); only the queue page pauses it (v2.8.1).
  () => ui.nowPlayingOpen && ui.nowPlayingMode !== 'queue' && player.isPlaying,
);

// Immersive fullscreen cover (Apple-Music-style, v2.4 default): the ring
// artwork slot fills the whole viewport and meta/controls sit on a
// blurred dark gradient scrim over its lower half. Square-card layout
// stays available via the cover-style toggle; choice persists locally.
const NP_IMMERSIVE_COVER_KEY = 'melune.np.immersiveCover';
const immersiveCover = ref(
  (() => {
    try {
      return localStorage.getItem(NP_IMMERSIVE_COVER_KEY) !== '0';
    } catch {
      return true;
    }
  })(),
);

// Immersive chrome (v2.5): no drag pill, no top return bar, no volume
// row. Corner buttons auto-hide after a few seconds and reappear on a
// cover tap; drag-down on the cover still dismisses the sheet, so the
// user is never trapped without a way back.
const chromeVisible = ref(true);
let chromeHideTimer: ReturnType<typeof setTimeout> | null = null;

function clearChromeHideTimer() {
  if (chromeHideTimer) {
    clearTimeout(chromeHideTimer);
    chromeHideTimer = null;
  }
}

function scheduleChromeAutoHide() {
  clearChromeHideTimer();
  if (!immersiveCover.value || ui.nowPlayingMode !== 'cover' || !player.isPlaying) return;
  chromeHideTimer = setTimeout(() => {
    chromeHideTimer = null;
    if (immersiveCover.value && ui.nowPlayingMode === 'cover' && player.isPlaying) {
      chromeVisible.value = false;
    }
  }, 3500);
}

function revealChrome() {
  chromeVisible.value = true;
  scheduleChromeAutoHide();
}

const immersiveChromeHidden = computed(
  () => immersiveCover.value && ui.nowPlayingMode === 'cover' && !chromeVisible.value,
);

// Salt-Player-style long-press-play immersive mode (v2.5): long-pressing
// the play button hides meta + controls entirely (pure cover/video);
// any cover tap brings them back. Short press still toggles playback.
const immersiveHudHidden = ref(false);
let playLongPressTimer: ReturnType<typeof setTimeout> | null = null;
let playLongPressFired = false;

function onPlayPointerDown() {
  playLongPressFired = false;
  if (playLongPressTimer) clearTimeout(playLongPressTimer);
  playLongPressTimer = setTimeout(() => {
    playLongPressTimer = null;
    playLongPressFired = true;
    immersiveHudHidden.value = !immersiveHudHidden.value;
    chromeVisible.value = !immersiveHudHidden.value;
    echoSystem.haptic('medium');
  }, 550);
}

function onPlayPointerUp() {
  if (playLongPressTimer) {
    clearTimeout(playLongPressTimer);
    playLongPressTimer = null;
  }
}

function onPlayClick() {
  if (playLongPressFired) {
    playLongPressFired = false;
    return;
  }
  player.togglePlay();
}

// Fullscreen motion backdrop (v2.5): native video behind the WebView.
// Ready only after the native first frame, so the static cover + fluid
// background stay up as the poster until video is really showing.
const motionBackdropReady = ref(false);
const motionBackdropWanted = computed(
  () =>
    immersiveCover.value &&
    ui.nowPlayingMode === 'cover' &&
    Boolean(motionCoverSrc.value) &&
    !isLandscape.value &&
    !isTabletLandscapeSplit.value,
);

// 直屏沉浸（backdrop）優先直式 tall（全寬 3:4 貼頂、完整不裁，
// 下半部模糊漸層由 UI 層融進深色），方形框用 square；
// 缺 tall 時退回 square 完整顯示＋模糊延伸（原生 aspect-fit，
// 靜態封面模糊層保留）。本地影片只有一支，長寬比由原生判斷
// 鋪滿或完整顯示。
const motionCoverCenterSrc = computed(() =>
  motionBackdropWanted.value ? motionCoverTallSrc.value : motionCoverSrc.value,
);
const motionBackdropVariant = computed<'tall' | 'square' | 'local'>(() => {
  const pair = motionCoverPair.value;
  if (!pair.fromCache) return 'local';
  return pair.tall && pair.tall !== pair.square ? 'tall' : 'square';
});
const motionBackdropSquare = computed(
  () => motionBackdropWanted.value && motionBackdropVariant.value === 'square',
);
// 方形版完整顯示時上下留白比例：模糊延伸層只露在留白區，
// 中間方形影片區透出原生影片，不被模糊靜態封面蓋住。
const motionBackdropSquareStyle = computed(() => {
  void isLandscape.value;
  if (!motionBackdropSquare.value || typeof window === 'undefined') return undefined;
  const w = window.innerWidth;
  const h = window.innerHeight;
  if (!w || !h || h <= w) return undefined;
  const topPct = Math.max(0, ((h - w) / 2 / h) * 100);
  return { '--np-motion-square-top': `${topPct.toFixed(2)}%` } as Record<string, string>;
});
// 頻譜 bars 開啟時，控制區上方多一條頻譜帶；封面／歌詞／佇列區
// 同步多預留同等高度，版面往上讓位而不是被 bars 蓋住。
const spectrumReserveStyle = computed(() => {
  if (!settings.spectrumBarsEnabled) return undefined;
  const reserve = SPECTRUM_BARS_HEIGHT_PX[settings.spectrumBarsHeight] + 10;
  return { '--np-spectrum-reserve': `${reserve}px` } as Record<string, string>;
});
// 真直式版（抓取快取 tall）才用全寬 3:4 貼頂框；本地影片／方形退回
// 維持全框 aspect-fit＋模糊延伸，不裁主體。
const motionCoverIsTall = computed(
  () =>
    motionBackdropWanted.value &&
    motionCoverPair.value.fromCache &&
    Boolean(motionCoverPair.value.tall) &&
    motionCoverCenterSrc.value === motionCoverPair.value.tall,
);

let motionBackdropHeartbeatAt = 0;

watch([motionCoverCenterSrc, motionBackdropWanted, () => ui.nowPlayingOpen], () => {
  motionBackdropReady.value = false;
  motionBackdropHeartbeatAt = 0;
  if (!ui.nowPlayingOpen) motionDiagOpen.value = false;
});

// 靜態封面墊底門控（v2.8.3 封面迴歸修正）：沉浸 tall／方形 backdrop
// 無論影片是否就緒，靜態封面＋模糊延伸＋流體背景先墊底顯示；只有
// 原生首幀心跳持續到達（影片真的畫在 WebView 之後）才退場露出影片。
// 心跳逾時（surface 重建、owner 被搶、暫停後新 surface 沒畫出幀）或
// 播放錯誤時立即退回墊底——舊版就緒旗標一設就不再退回，影片消失後
// 只剩調色盤漸層的棕色空白，靜態與動態封面同時不見。
let motionBackdropWatchdog: ReturnType<typeof setInterval> | null = null;

function onMotionBackdropReady() {
  if (!motionBackdropWanted.value) return;
  motionBackdropHeartbeatAt = Date.now();
  motionBackdropReady.value = true;
}

function onMotionBackdropError() {
  motionBackdropHeartbeatAt = 0;
  motionBackdropReady.value = false;
}

function stopMotionBackdropWatchdog() {
  if (motionBackdropWatchdog) {
    clearInterval(motionBackdropWatchdog);
    motionBackdropWatchdog = null;
  }
}

watch(motionBackdropWanted, (wanted) => {
  stopMotionBackdropWatchdog();
  // WebView <video> 路徑（桌面）沒有原生心跳，ready 一次即定版；
  // 看門狗只管原生 backdrop。
  if (!wanted || !motionCoverNative.isSupported()) return;
  motionBackdropWatchdog = setInterval(() => {
    if (
      motionBackdropReady.value &&
      isMotionBackdropHeartbeatStale(motionBackdropHeartbeatAt, Date.now())
    ) {
      motionBackdropReady.value = false;
    }
  }, 350);
});

onUnmounted(stopMotionBackdropWatchdog);

// 迷你→全屏展開轉場（v2.8.2 定版）：單一容器自迷你播放器矩形展開、
// 頂角圓角 16、曲線 cubic-bezier(0.2, 0.06, 0, 1)；overlay 不重建、
// 靜幀墊底，封面連續不跳、不黑屏。無矩形（其他入口）退回上拉。
function npExpandKeyframes(el: HTMLElement, reverse: boolean): Keyframe[] | null {
  const rect = ui.miniPlayerRect;
  if (!rect || typeof window === 'undefined' || !window.innerWidth || !window.innerHeight) {
    return null;
  }
  if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return null;
  const sx = Math.max(0.05, rect.width / window.innerWidth);
  const sy = Math.max(0.05, rect.height / window.innerHeight);
  const from: Keyframe = {
    transform: `translate3d(${rect.left}px, ${rect.top}px, 0) scale3d(${sx}, ${sy}, 1)`,
    borderRadius: '16px',
    opacity: 1,
  };
  const to: Keyframe = {
    transform: 'translate3d(0, 0, 0) scale3d(1, 1, 1)',
    borderRadius: '0px',
    opacity: 1,
  };
  void el;
  return reverse ? [to, from] : [from, to];
}
function onNpEnter(el: Element, done: () => void) {
  const node = el as HTMLElement;
  const frames = npExpandKeyframes(node, false);
  node.style.transformOrigin = '0 0';
  const anim = node.animate(
    frames ?? [
      { transform: 'translate3d(0, 100%, 0)', opacity: 0.96 },
      { transform: 'translate3d(0, 0, 0)', opacity: 1 },
    ],
    { duration: 460, easing: 'cubic-bezier(0.2, 0.06, 0, 1)', fill: 'both' },
  );
  anim.onfinish = () => {
    anim.cancel();
    node.style.transformOrigin = '';
    done();
  };
}
function onNpLeave(el: Element, done: () => void) {
  const node = el as HTMLElement;
  const frames = npExpandKeyframes(node, true);
  node.style.transformOrigin = '0 0';
  const anim = node.animate(
    frames ?? [
      { transform: 'translate3d(0, 0, 0)', opacity: 1 },
      { transform: 'translate3d(0, 100%, 0)', opacity: 0.96 },
    ],
    { duration: 380, easing: 'cubic-bezier(0.2, 0.06, 0, 1)', fill: 'both' },
  );
  anim.onfinish = () => done();
}

watch(motionBackdropReady, (ready) => {
  if (typeof document !== 'undefined') {
    document.documentElement.classList.toggle('np-motion-backdrop', ready);
  }
});

// 長按封面顯示動態封面診斷（來源／版本／owner／首幀／錯誤），
// 一截圖看出卡在哪一層；與滑動切歌、下拉關閉、雙擊愛心共存：
// 移動超過手勢門檻就取消長按。
const motionDiagOpen = ref(false);
let coverLongPressTimer: ReturnType<typeof setTimeout> | null = null;
let coverLongPressFiredAt = 0;
function clearCoverLongPress() {
  if (coverLongPressTimer) {
    clearTimeout(coverLongPressTimer);
    coverLongPressTimer = null;
  }
}
function armCoverLongPress() {
  clearCoverLongPress();
  coverLongPressTimer = setTimeout(() => {
    coverLongPressTimer = null;
    coverLongPressFiredAt = Date.now();
    motionDiagOpen.value = true;
    echoSystem.haptic('medium');
  }, 650);
}

onMounted(() => {
  if (typeof window !== 'undefined') {
    window.addEventListener('resize', handleViewportResize);
    window.addEventListener('orientationchange', handleViewportResize);
  }
});

// Track active landscape sub-mode / opacity so opaque plugin stages pause hidden FluidCoverBackground (saves GPU!)
const activeLandscapeMode = ref<'studio' | 'mosaic' | 'coverflow'>('studio');
const activeLandscapeOpaque = ref(false);

// Shared Chorus Climax marker unified from player store (KuGou climax -> native acoustic -> lyric/golden fallback)
const climaxRange = computed(() => player.climaxRange);

// Adjacent queue songs for 3-slot ring cover carousel
const prevQueueSong = computed(() => {
  const len = player.queue.length;
  if (len <= 1 || player.currentIndex < 0) return null;
  return player.queue[(player.currentIndex - 1 + len) % len] || null;
});

const nextQueueSong = computed(() => {
  if (player.upcomingNextSong) return player.upcomingNextSong;
  const len = player.queue.length;
  if (len <= 1 || player.currentIndex < 0) return null;
  return player.queue[(player.currentIndex + 1) % len] || null;
});

// Preload adjacent tracks' motion covers (v2.5 loading optimisation):
// the native side prepares the next cover in a paused second player.
watch(
  () => [
    ui.nowPlayingOpen,
    settings.motionCoverEnabled,
    settings.animatedArtworkEnabled,
    animatedArtworkVersion.value,
    prevQueueSong.value?.motionCover,
    prevQueueSong.value?.artist,
    prevQueueSong.value?.album,
    nextQueueSong.value?.motionCover,
    nextQueueSong.value?.artist,
    nextQueueSong.value?.album,
  ],
  ([open, enabled]) => {
    if (!open || !enabled) return;
    const nextSrc = pickMotionCoverSrc(motionCoverPairFor(nextQueueSong.value), 'square');
    const prevSrc = pickMotionCoverSrc(motionCoverPairFor(prevQueueSong.value), 'square');
    if (nextSrc) motionCoverNative.preload(nextSrc);
    else if (prevSrc) motionCoverNative.preload(prevSrc);
  },
);

// Cover-adaptive lyric ink for DOM lyric surfaces (canvas uses the same).
const lyricPalette = computed(() => lyricPaletteFromCover(player.palette));
const lyricPaletteStyle = computed(() => ({
  '--np-lyric-active': lyricPalette.value.activeCss,
  '--np-lyric-highlight': lyricPalette.value.highlightCss,
  '--np-lyric-upcoming': lyricPalette.value.upcomingCss,
  '--np-lyric-sub': lyricPalette.value.subCss,
}));

function toggleImmersiveCover() {
  immersiveCover.value = !immersiveCover.value;
  try {
    localStorage.setItem(NP_IMMERSIVE_COVER_KEY, immersiveCover.value ? '1' : '0');
  } catch {
    // Private mode / storage unavailable: keep the in-memory choice.
  }
  echoSystem.haptic('selection');
  void nextTick(() => scheduleMeasureArtworkSlots());
}

// Double-buffered pre-decoded cover URL: zero empty gray flash on track switch!
const { displayedCoverUrl } = useDecodedCover(() => visibleCoverUrl(player.currentSong));

// 封面模型（靜幀與影片同模型、variant 自帶 fallback）：沉浸墊底
// 依候選鏈逐一退回，載入失敗換下一張、全部失敗顯示品牌佔位，
// 永不整片調色盤空白。線上串流遠端封面與本地封面同一模型。
const posterArtwork = computed(() =>
  resolveArtwork(player.currentSong, {
    scene: 'immersive',
    isLocal: isLocalSong(player.currentSong),
    localOfflineModeEnabled: settings.localOfflineModeEnabled,
    displayCssPx: 420,
    extractedCoverUrl:
      extractedCoverForId.value === player.currentSong?.id ? extractedCoverUrl.value : '',
    overrideCoverUrl: player.currentSong ? resolveSongCoverUrl(player.currentSong) : '',
  }),
);
const posterCandidateIndex = ref(0);
watch(
  () => posterArtwork.value.containerKey,
  () => {
    posterCandidateIndex.value = 0;
  },
);
const posterCoverUrl = computed(
  () =>
    posterArtwork.value.candidates[posterCandidateIndex.value] ||
    displayedCoverUrl.value ||
    '',
);
const posterExhausted = computed(
  () =>
    posterArtwork.value.candidates.length > 0 &&
    posterCandidateIndex.value >= posterArtwork.value.candidates.length,
);
function onPosterCoverError() {
  // 失敗退回是模型的一部分：換下一候選，用盡顯示品牌佔位。
  posterCandidateIndex.value += 1;
}

// Tablet & unfolded foldable horizontal dual-column NowPlaying (Apple Music iPadOS layout)
const { isTabletLandscapeSplit } = useResponsiveViewport();
const tabletRightTab = ref<'lyrics' | 'queue'>('lyrics');

function onTabletCoverTap() {
  const now = Date.now();
  if (now - lastCoverTapAt < 290 && player.currentSong) {
    lastCoverTapAt = 0;
    void player.toggleFavorite(player.currentSong);
    heartBurst.value = true;
    if (heartBurstTimer) clearTimeout(heartBurstTimer);
    heartBurstTimer = setTimeout(() => {
      heartBurst.value = false;
    }, 650);
  } else {
    lastCoverTapAt = now;
  }
}

// Native fluid curtain + bidirectional render-ready orientation handshake:
// Native DecorView curtain (110ms fade-in + VSync) -> OS Crossfade rotation -> viewport flip ->
// single-shot mount + 2x rAF + GPU texture settle -> native curtain unveil (220ms). Zero half-screen white flash!
const renderedLandscape = ref(false);
const orientationPhase = ref<OrientationTransitionPhase>('idle');
const orientationStageClass = computed(() => computeOrientationStageClass(orientationPhase.value));
const isLandscape = computed(() => renderedLandscape.value);

let orientationSeq = 0;
let orientationFadeTimer: ReturnType<typeof setTimeout> | null = null;
let orientationWaitTimer: ReturnType<typeof setTimeout> | null = null;
let orientationSettleTimer: ReturnType<typeof setTimeout> | null = null;
let orientationResizeHandler: (() => void) | null = null;
let orientationRaf = 0;

function clearOrientationTransitionTimers() {
  if (orientationFadeTimer) {
    clearTimeout(orientationFadeTimer);
    orientationFadeTimer = null;
  }
  if (orientationWaitTimer) {
    clearTimeout(orientationWaitTimer);
    orientationWaitTimer = null;
  }
  if (orientationSettleTimer) {
    clearTimeout(orientationSettleTimer);
    orientationSettleTimer = null;
  }
  if (orientationResizeHandler && typeof window !== 'undefined') {
    window.removeEventListener('resize', orientationResizeHandler);
    window.removeEventListener('orientationchange', orientationResizeHandler);
    orientationResizeHandler = null;
  }
  if (orientationRaf) {
    cancelAnimationFrame(orientationRaf);
    orientationRaf = 0;
  }
}

function setDocumentDarkBackdrop(active: boolean) {
  if (typeof document === 'undefined') return;
  document.documentElement.classList.toggle('np-dark-backdrop', active);
}

watch(
  () => ui.nowPlayingOpen,
  (open) => {
    setDocumentDarkBackdrop(open);
  },
  { immediate: true },
);

async function runOrientationChoreography(targetLandscape: boolean) {
  const seq = ++orientationSeq;
  clearOrientationTransitionTimers();

  const curtainColors = normalizeFluidCurtainColors(player.palette.fluidColors);

  if (!ui.nowPlayingOpen) {
    renderedLandscape.value = false;
    orientationPhase.value = 'idle';
    void echoSystem.setScreenOrientation('portrait', {
      fluidColors: curtainColors,
      useCurtain: true,
      autoDismissMs: 320,
    });
    return;
  }

  if (renderedLandscape.value === targetLandscape && orientationPhase.value === 'idle') {
    return;
  }

  // Native Android path: synchronous DecorView FluidTransitionCurtainView covers WebView across the entire rotation
  if (Capacitor.isNativePlatform()) {
    const res = await echoSystem.setScreenOrientation(targetLandscape ? 'landscape' : 'portrait', {
      fluidColors: curtainColors,
      useCurtain: true,
      autoDismissMs: 1100,
    });
    if (seq !== orientationSeq) return;

    const transitionId = res.transitionId;
    const commitNativeRotatedStage = () => {
      if (seq !== orientationSeq) return;
      clearOrientationTransitionTimers();
      // Mount target stage ONCE behind the 100%-opaque native fluid curtain
      renderedLandscape.value = targetLandscape;
      orientationPhase.value = 'idle';
      void nextTick(() => {
        if (seq !== orientationSeq) return;
        orientationRaf = requestAnimationFrame(() => {
          if (seq !== orientationSeq) return;
          orientationRaf = requestAnimationFrame(() => {
            if (seq !== orientationSeq) return;
            orientationRaf = 0;
            // Allow Chromium Viz/GPU thread to swap the new full-width texture before native curtain fades out
            orientationSettleTimer = setTimeout(() => {
              orientationSettleTimer = null;
              if (seq !== orientationSeq) return;
              void echoSystem.completeOrientationTransition(transitionId);
            }, GPU_SETTLE_DELAY_MS);
          });
        });
      });
    };

    if (
      typeof window === 'undefined' ||
      !res.rotated ||
      doesViewportMatchOrientation(window.innerWidth, window.innerHeight, targetLandscape)
    ) {
      commitNativeRotatedStage();
      return;
    }

    const checkNativeSettled = () => {
      if (seq !== orientationSeq) return;
      if (doesViewportMatchOrientation(window.innerWidth, window.innerHeight, targetLandscape)) {
        commitNativeRotatedStage();
      }
    };

    orientationResizeHandler = checkNativeSettled;
    window.addEventListener('resize', checkNativeSettled);
    window.addEventListener('orientationchange', checkNativeSettled);
    orientationWaitTimer = setTimeout(() => {
      if (seq === orientationSeq) commitNativeRotatedStage();
    }, ROTATION_WAIT_CEILING_MS);
    return;
  }

  // Non-native / Web fallback: pure-GPU stage dissolve & spring reveal
  orientationPhase.value = 'fading-out';

  const commitWebRotatedStage = () => {
    if (seq !== orientationSeq) return;
    clearOrientationTransitionTimers();
    renderedLandscape.value = targetLandscape;
    orientationPhase.value = 'revealing';
    orientationRaf = requestAnimationFrame(() => {
      if (seq !== orientationSeq) return;
      orientationRaf = requestAnimationFrame(() => {
        if (seq !== orientationSeq) return;
        orientationPhase.value = 'idle';
      });
    });
  };

  orientationFadeTimer = setTimeout(() => {
    if (seq !== orientationSeq) return;
    orientationFadeTimer = null;
    orientationPhase.value = 'rotating';

    if (typeof window === 'undefined') {
      commitWebRotatedStage();
      return;
    }

    const checkWebSettled = () => {
      if (seq !== orientationSeq) return;
      if (doesViewportMatchOrientation(window.innerWidth, window.innerHeight, targetLandscape)) {
        clearOrientationTransitionTimers();
        orientationRaf = requestAnimationFrame(() => {
          if (seq === orientationSeq) commitWebRotatedStage();
        });
      }
    };

    orientationResizeHandler = checkWebSettled;
    window.addEventListener('resize', checkWebSettled);
    window.addEventListener('orientationchange', checkWebSettled);

    orientationWaitTimer = setTimeout(() => {
      if (seq === orientationSeq) commitWebRotatedStage();
    }, 260);
  }, 110);
}

watch(
  () => ui.nowPlayingLandscape,
  (target) => {
    runOrientationChoreography(target);
  },
);

function enterLandscapeMode() {
  if (!plugins.hasLandscapeCapability) {
    ui.showToast(t('player.enableCoverStage'));
    return;
  }
  ui.setNowPlayingLandscape(true);
}

watch(
  () => plugins.hasLandscapeCapability,
  (enabled) => {
    if (!enabled && ui.nowPlayingLandscape) {
      ui.setNowPlayingLandscape(false);
    }
  },
);

function handleViewportResize() {
  if (!renderedLandscape.value && ui.nowPlayingOpen) {
    measureArtworkSlots();
  }
}

watch([renderedLandscape, isTabletLandscapeSplit], ([nextLand, nextSplit]) => {
  if (!nextLand && !nextSplit && ui.nowPlayingOpen) {
    artworkReadyForTransition.value = false;
    void nextTick(() => {
      measureArtworkSlots();
      attachSlotObserver();
      readyRaf1 = requestAnimationFrame(() => {
        measureArtworkSlots();
        readyRaf2 = requestAnimationFrame(() => {
          artworkReadyForTransition.value = true;
        });
      });
    });
  } else {
    detachSlotObserver();
  }
});

// Background pre-decode adjacent covers into shared decodedUrlCache so frame 1 of swipe & post-commit handoff are 100% crisp
function preloadCoverImage(url?: string) {
  if (!url) return;
  void preloadAndDecodeImage(url, 3000);
}

watch(
  () => [visibleCoverUrl(prevQueueSong.value), visibleCoverUrl(nextQueueSong.value)],
  ([prevUrl, nextUrl]) => {
    preloadCoverImage(prevUrl);
    preloadCoverImage(nextUrl);
  },
  { immediate: true },
);

// Windowed Up Next Queue (~60 rows max instead of 1,500+ DOM nodes)
const queueBeforeCount = ref(15);
const queueAfterCount = ref(45);

const queueWindow = computed(() =>
  computeQueueWindow(
    player.queue.length,
    player.currentIndex,
    queueBeforeCount.value,
    queueAfterCount.value,
  ),
);

const visibleQueueItems = computed(() => {
  const { start, end } = queueWindow.value;
  return player.queue.slice(start, end).map((item, offset) => ({
    item,
    index: start + offset,
  }));
});

function expandQueuePrev() {
  echoSystem.haptic('selection');
  queueBeforeCount.value += 50;
}

function expandQueueNext() {
  echoSystem.haptic('selection');
  queueAfterCount.value += 50;
}

watch(
  () => [player.currentIndex, player.queue.length],
  () => {
    if (queueBeforeCount.value > 15 || queueAfterCount.value > 45) {
      queueBeforeCount.value = 15;
      queueAfterCount.value = 45;
    }
  },
);

// ---- Direct-DOM Zero-Flicker Drag Reordering for Up Next Queue (Instant ≡ Grip Handle + Touch Long-Press) ----
const queueScrollRef = ref<HTMLElement | null>(null);
const draggingQueueIndex = ref(-1);
const queueCommitting = ref(false);

const queueRowEls = new Map<number, HTMLElement>();
let dragOverQueueIdx = -1;
let dragRowTranslateY = 0;
let queueDragPaintRaf = 0;
let queueCommitRaf1 = 0;
let queueCommitRaf2 = 0;
let queueTouchId: number | null = null;
let queueMouseActive = false;
let queueHoldTimer: ReturnType<typeof setTimeout> | null = null;
let queueDragStartX = 0;
let queueDragStartY = 0;
let queueDragStartScrollTop = 0;
let queueDragCurrentClientY = 0;
let queueRowPitch = 64;
let queueSuppressClickUntil = 0;
let queueAutoScrollRaf = 0;

function setQueueRowEl(rowIndex: number, el: unknown) {
  if (el instanceof HTMLElement) {
    queueRowEls.set(rowIndex, el);
  } else {
    queueRowEls.delete(rowIndex);
  }
}

function clearQueueRowDomTransforms() {
  if (queueDragPaintRaf) {
    cancelAnimationFrame(queueDragPaintRaf);
    queueDragPaintRaf = 0;
  }
  queueRowEls.forEach((el) => {
    el.style.transform = '';
    el.style.transition = '';
    el.style.zIndex = '';
    el.style.position = '';
  });
}

function paintQueueDragFrame() {
  queueDragPaintRaf = 0;
  const from = draggingQueueIndex.value;
  if (from < 0) return;
  const to = dragOverQueueIdx;
  const dy = dragRowTranslateY;

  queueRowEls.forEach((el, rowIndex) => {
    if (rowIndex === from) {
      el.style.position = 'relative';
      el.style.zIndex = '30';
      el.style.transition = 'none';
      el.style.transform = `translate3d(0, ${dy.toFixed(1)}px, 0) scale(1.02)`;
      return;
    }
    let shiftY = 0;
    if (from < to && rowIndex > from && rowIndex <= to) {
      shiftY = -queueRowPitch;
    } else if (from > to && rowIndex >= to && rowIndex < from) {
      shiftY = queueRowPitch;
    }
    el.style.position = '';
    el.style.zIndex = '';
    el.style.transition = 'transform 160ms cubic-bezier(0.22, 1, 0.36, 1)';
    el.style.transform = shiftY !== 0 ? `translate3d(0, ${shiftY}px, 0)` : 'translate3d(0, 0, 0)';
  });
}

function scheduleQueueDragPaint() {
  if (!queueDragPaintRaf) {
    queueDragPaintRaf = requestAnimationFrame(paintQueueDragFrame);
  }
}

function stopQueueAutoScroll() {
  if (queueAutoScrollRaf) {
    cancelAnimationFrame(queueAutoScrollRaf);
    queueAutoScrollRaf = 0;
  }
}

function updateQueueDragTarget(clientY: number) {
  queueDragCurrentClientY = clientY;
  const scrollEl = queueScrollRef.value;
  const scrollDelta = scrollEl ? scrollEl.scrollTop - queueDragStartScrollTop : 0;
  const dy = (clientY - queueDragStartY) + scrollDelta;
  dragRowTranslateY = dy;

  const fromIdx = draggingQueueIndex.value;
  if (fromIdx < 0) return;
  const win = queueWindow.value;
  const minIdx = win.start;
  const maxIdx = Math.max(minIdx, win.end - 1);
  const offsetSlots = Math.round(dy / Math.max(44, queueRowPitch));
  const nextTarget = Math.max(minIdx, Math.min(maxIdx, fromIdx + offsetSlots));
  if (nextTarget !== dragOverQueueIdx) {
    dragOverQueueIdx = nextTarget;
    echoSystem.haptic('selection');
  }
  scheduleQueueDragPaint();
}

function stepQueueAutoScroll() {
  queueAutoScrollRaf = 0;
  if (draggingQueueIndex.value < 0) return;
  const scroller = queueScrollRef.value;
  if (!scroller) return;
  const rect = scroller.getBoundingClientRect();
  const edgeZone = 54;
  let speed = 0;
  if (queueDragCurrentClientY < rect.top + edgeZone) {
    const ratio = (rect.top + edgeZone - queueDragCurrentClientY) / edgeZone;
    speed = -Math.max(2, Math.min(10, ratio * 10));
  } else if (queueDragCurrentClientY > rect.bottom - edgeZone) {
    const ratio = (queueDragCurrentClientY - (rect.bottom - edgeZone)) / edgeZone;
    speed = Math.max(2, Math.min(10, ratio * 10));
  }
  if (speed !== 0) {
    scroller.scrollTop += speed;
    updateQueueDragTarget(queueDragCurrentClientY);
    queueAutoScrollRaf = requestAnimationFrame(stepQueueAutoScroll);
  }
}

function detachQueueWindowListeners() {
  if (typeof window === 'undefined') return;
  window.removeEventListener('touchmove', onQueueWindowTouchMove);
  window.removeEventListener('touchend', onQueueWindowTouchEnd);
  window.removeEventListener('touchcancel', onQueueWindowTouchEnd);
  window.removeEventListener('mousemove', onQueueWindowMouseMove);
  window.removeEventListener('mouseup', onQueueWindowMouseUp);
}

function cancelQueueDrag() {
  if (queueHoldTimer) {
    clearTimeout(queueHoldTimer);
    queueHoldTimer = null;
  }
  stopQueueAutoScroll();
  detachQueueWindowListeners();
  clearQueueRowDomTransforms();
  const scroller = queueScrollRef.value;
  if (scroller) {
    scroller.style.touchAction = '';
  }
  draggingQueueIndex.value = -1;
  dragOverQueueIdx = -1;
  dragRowTranslateY = 0;
  queueTouchId = null;
  queueMouseActive = false;
}

function beginActiveQueueDrag(rowIndex: number) {
  if (queueHoldTimer) {
    clearTimeout(queueHoldTimer);
    queueHoldTimer = null;
  }
  draggingQueueIndex.value = rowIndex;
  dragOverQueueIdx = rowIndex;
  dragRowTranslateY = 0;
  const scroller = queueScrollRef.value;
  if (scroller) {
    // Keep overflowY untouched so Chromium's composited scroll layer never tears down & flashes!
    scroller.style.touchAction = 'none';
  }
  scheduleQueueDragPaint();
  echoSystem.haptic('medium');
}

function commitAndFinishQueueDrag() {
  const fromIdx = draggingQueueIndex.value;
  const toIdx = dragOverQueueIdx;
  if (queueCommitRaf1) cancelAnimationFrame(queueCommitRaf1);
  if (queueCommitRaf2) cancelAnimationFrame(queueCommitRaf2);

  // Suppress CSS transitions across the atomic DOM reorder commit so rows never snap-flash
  queueCommitting.value = true;
  if (fromIdx >= 0) {
    queueSuppressClickUntil = performance.now() + 280;
    if (toIdx >= 0 && toIdx !== fromIdx) {
      player.reorderQueueItem(fromIdx, toIdx);
      echoSystem.haptic('light');
    }
  }
  cancelQueueDrag();
  queueCommitRaf1 = requestAnimationFrame(() => {
    queueCommitRaf1 = 0;
    queueCommitRaf2 = requestAnimationFrame(() => {
      queueCommitRaf2 = 0;
      queueCommitting.value = false;
    });
  });
}

function findTrackedTouch(touches: TouchList): Touch | null {
  if (queueTouchId === null) return touches[0] ?? null;
  for (let i = 0; i < touches.length; i += 1) {
    if (touches[i].identifier === queueTouchId) return touches[i];
  }
  return null;
}

function onQueueWindowTouchMove(e: TouchEvent) {
  const touch = findTrackedTouch(e.touches);
  if (!touch) return;
  const dx = touch.clientX - queueDragStartX;
  const dy = touch.clientY - queueDragStartY;
  if (draggingQueueIndex.value < 0) {
    if (Math.hypot(dx, dy) > 10) {
      cancelQueueDrag();
    }
    return;
  }
  if (e.cancelable) e.preventDefault();
  updateQueueDragTarget(touch.clientY);
  if (!queueAutoScrollRaf) {
    queueAutoScrollRaf = requestAnimationFrame(stepQueueAutoScroll);
  }
}

function onQueueWindowTouchEnd(e: TouchEvent) {
  if (queueTouchId !== null && findTrackedTouch(e.touches)) return;
  commitAndFinishQueueDrag();
}

function onQueueWindowMouseMove(e: MouseEvent) {
  if (!queueMouseActive) return;
  const dx = e.clientX - queueDragStartX;
  const dy = e.clientY - queueDragStartY;
  if (draggingQueueIndex.value < 0) {
    if (Math.hypot(dx, dy) > 8) {
      cancelQueueDrag();
    }
    return;
  }
  e.preventDefault();
  updateQueueDragTarget(e.clientY);
  if (!queueAutoScrollRaf) {
    queueAutoScrollRaf = requestAnimationFrame(stepQueueAutoScroll);
  }
}

function onQueueWindowMouseUp() {
  if (!queueMouseActive) return;
  commitAndFinishQueueDrag();
}

function measureQueueRowPitchFrom(el: HTMLElement | null) {
  const rowEl = el?.closest('.np-queue-row') as HTMLElement | null;
  const measured = rowEl ? rowEl.getBoundingClientRect().height + 4 : 64;
  queueRowPitch = Math.max(48, Math.round(measured));
}

function onQueueGripTouchStart(e: TouchEvent, rowIndex: number) {
  const touch = e.changedTouches[0] || e.touches[0];
  if (!touch) return;
  cancelQueueDrag();
  queueTouchId = touch.identifier;
  queueDragStartX = touch.clientX;
  queueDragStartY = touch.clientY;
  queueDragCurrentClientY = touch.clientY;
  measureQueueRowPitchFrom(e.currentTarget as HTMLElement | null);
  queueDragStartScrollTop = queueScrollRef.value?.scrollTop ?? 0;

  if (typeof window !== 'undefined') {
    window.addEventListener('touchmove', onQueueWindowTouchMove, { passive: false });
    window.addEventListener('touchend', onQueueWindowTouchEnd);
    window.addEventListener('touchcancel', onQueueWindowTouchEnd);
  }
  beginActiveQueueDrag(rowIndex);
}

function onQueueGripMouseDown(e: MouseEvent, rowIndex: number) {
  if (e.button !== 0) return;
  cancelQueueDrag();
  queueMouseActive = true;
  queueDragStartX = e.clientX;
  queueDragStartY = e.clientY;
  queueDragCurrentClientY = e.clientY;
  measureQueueRowPitchFrom(e.currentTarget as HTMLElement | null);
  queueDragStartScrollTop = queueScrollRef.value?.scrollTop ?? 0;

  if (typeof window !== 'undefined') {
    window.addEventListener('mousemove', onQueueWindowMouseMove, { passive: false });
    window.addEventListener('mouseup', onQueueWindowMouseUp);
  }
  beginActiveQueueDrag(rowIndex);
}

function onQueueRowTouchStart(e: TouchEvent, rowIndex: number) {
  if ((e.target as HTMLElement | null)?.closest('button')) return;
  const touch = e.changedTouches[0] || e.touches[0];
  if (!touch) return;
  cancelQueueDrag();
  queueTouchId = touch.identifier;
  queueDragStartX = touch.clientX;
  queueDragStartY = touch.clientY;
  queueDragCurrentClientY = touch.clientY;
  measureQueueRowPitchFrom(e.currentTarget as HTMLElement | null);
  queueDragStartScrollTop = queueScrollRef.value?.scrollTop ?? 0;

  if (typeof window !== 'undefined') {
    window.addEventListener('touchmove', onQueueWindowTouchMove, { passive: false });
    window.addEventListener('touchend', onQueueWindowTouchEnd);
    window.addEventListener('touchcancel', onQueueWindowTouchEnd);
  }

  queueHoldTimer = setTimeout(() => {
    beginActiveQueueDrag(rowIndex);
  }, 260);
}

function handleQueueRowClick(rowIndex: number) {
  if (performance.now() < queueSuppressClickUntil || draggingQueueIndex.value >= 0) return;
  void player.playQueue(player.queue, rowIndex);
}

// ==================== DIRECT-DOM 3-SLOT RING CAROUSEL & HERO MORPH ====================
// Three permanent DOM card slots (0, 1, 2) rotate in-place on swipe commit:
// - Dragging mutates DOM transforms directly inside rAF -> ZERO Vue re-renders per frame!
// - On swipe commit, the incoming card glides to tx=0 and BECOMES centerSlotId in-place ->
//   0.00px teleport delta, mathematically IMPOSSIBLE to bounce back from the opposite direction!
const stageHostRef = ref<HTMLElement | null>(null);
const artworkWrapRef = ref<HTMLElement | null>(null);
const coverSlotRef = ref<HTMLElement | null>(null);
const miniSlotRef = ref<HTMLElement | null>(null);

const stageRect = ref<BoxRect | null>(null);
const coverSlotRect = ref<BoxRect | null>(null);
const miniSlotRect = ref<BoxRect | null>(null);
const artworkReadyForTransition = ref(false);
let slotResizeObserver: ResizeObserver | null = null;
let readyRaf1 = 0;
let readyRaf2 = 0;
let layoutMeasureRaf = 0;

const RING_SLOT_IDS: readonly RingSlotId[] = [0, 1, 2];
const centerSlotId = ref<RingSlotId>(0);
const slotUrls = ref<[string, string, string]>(['', '', '']);
const slotEls: Array<HTMLElement | null> = [null, null, null];
// Reactive locks preventing Vue :style patches from overwriting active 120Hz direct-DOM transforms
// and preventing recycled off-screen slots from CSS-transitioning across the center!
const ringGestureLocked = ref(false);
const ringPostCommitFreeze = ref(false);
let ringUnfreezeRaf1 = 0;
let ringUnfreezeRaf2 = 0;

function cancelRingUnfreezeRafs() {
  if (ringUnfreezeRaf1) {
    cancelAnimationFrame(ringUnfreezeRaf1);
    ringUnfreezeRaf1 = 0;
  }
  if (ringUnfreezeRaf2) {
    cancelAnimationFrame(ringUnfreezeRaf2);
    ringUnfreezeRaf2 = 0;
  }
}

function setSlotEl(id: RingSlotId, el: unknown) {
  const nextEl = el instanceof HTMLElement ? el : null;
  // Vue 3 invokes inline function refs on EVERY component re-render (e.g. toggling Play/Pause).
  // Ignoring identical DOM references preserves CSS spring transitions (`scale3d(0.84) <-> scale3d(1)`)!
  if (slotEls[id] === nextEl) return;
  slotEls[id] = nextEl;
  if (nextEl && !ringSwipeActive && !ringCommitDir && !ringGestureLocked.value) {
    applyRingIdleTransforms(true);
  }
}

const ringAssignment = computed(() => getRingSlotAssignment(centerSlotId.value));
// Locks the landed center artwork URL until `displayedCoverUrl` finishes decoding the committed song
let pendingCommitCenterUrl = '';
let pendingCommitClearTimer: ReturnType<typeof setTimeout> | null = null;

function clearPendingCommitCenterLock() {
  pendingCommitCenterUrl = '';
  if (pendingCommitClearTimer) {
    clearTimeout(pendingCommitClearTimer);
    pendingCommitClearTimer = null;
  }
}

function syncIdleSlotUrls(preferCurrentSongCover = false) {
  const assign = getRingSlotAssignment(centerSlotId.value);
  const nextUrls: [string, string, string] = [...slotUrls.value];
  const currentCover = visibleCoverUrl(player.currentSong);
  if (pendingCommitCenterUrl && (displayedCoverUrl.value === pendingCommitCenterUrl || currentCover !== pendingCommitCenterUrl)) {
    // Once decoded cache catches up (or user switched track elsewhere), release commit lock
    if (displayedCoverUrl.value === pendingCommitCenterUrl) {
      clearPendingCommitCenterLock();
    }
  }
  if (preferCurrentSongCover) {
    nextUrls[assign.center] = currentCover || pendingCommitCenterUrl || nextUrls[assign.center] || displayedCoverUrl.value || '';
  } else if (pendingCommitCenterUrl) {
    nextUrls[assign.center] = pendingCommitCenterUrl;
  } else {
    nextUrls[assign.center] = displayedCoverUrl.value || currentCover || '';
  }
  nextUrls[assign.prev] = visibleCoverUrl(prevQueueSong.value);
  nextUrls[assign.next] = visibleCoverUrl(nextQueueSong.value);
  slotUrls.value = nextUrls;
}

const dragOffsetY = ref(0);
const isDraggingSheet = ref(false);
const heartBurst = ref(false);

// Non-reactive 120Hz gesture & spring state (ZERO Vue reactivity overhead while swiping!)
let ringSwipeActive = false;
let ringDragX = 0;
let ringTargetX = 0;
let ringVelocity = 0; // px/sec
let ringCommitDir: 'next' | 'prev' | null = null;
let ringRafId = 0;
let ringRafLast = 0;
let sheetTouchY = 0;
let coverTouchStartX = 0;
let coverTouchStartY = 0;
let coverLastTouchX = 0;
let coverLastTouchTime = 0;
let coverGestureAxis: 'none' | 'x' | 'y' = 'none';
let lastCoverTapAt = 0;
let heartBurstTimer: ReturnType<typeof setTimeout> | null = null;

function getPortraitStride(): number {
  return Math.max(220, (coverSlotRect.value?.width || 300) + 34);
}

function stopRingSpring() {
  if (ringRafId) {
    cancelAnimationFrame(ringRafId);
    ringRafId = 0;
  }
  ringRafLast = 0;
}

function clearRingDirectStyles() {
  for (const id of RING_SLOT_IDS) {
    const el = slotEls[id];
    if (!el) continue;
    el.style.removeProperty('display');
    el.style.removeProperty('transition');
    el.style.removeProperty('transform');
    el.style.removeProperty('opacity');
    el.style.removeProperty('z-index');
    el.style.removeProperty('visibility');
  }
}

/**
 * Writes synchronized GPU transforms directly to the 3 inner ring card DOM nodes (0 Vue VDOM diff!).
 * Unused opposite sibling is strictly `display: none` so it has NO compositor layer and can NEVER flash!
 */
function paintRingDirect(tx: number) {
  const assign = getRingSlotAssignment(centerSlotId.value);
  const stride = getPortraitStride();
  const baseScale = player.isPlaying ? 1 : 0.84;
  const layout = computeCoverCarouselLayout(tx, stride, baseScale);

  const applyOne = (id: RingSlotId, transform: string, opacity: number, zIndex: number) => {
    const el = slotEls[id];
    if (!el) return;
    const visible = opacity > 0.002;
    el.style.transition = 'none';
    if (!visible) {
      el.style.display = 'none';
      el.style.opacity = '0';
      el.style.visibility = 'hidden';
      el.style.zIndex = '22';
      el.style.pointerEvents = 'none';
      return;
    }
    el.style.display = '';
    el.style.transform = transform;
    el.style.opacity = String(opacity);
    el.style.visibility = 'visible';
    el.style.zIndex = String(zIndex);
    el.style.pointerEvents = id === assign.center ? 'auto' : 'none';
  };

  applyOne(assign.prev, layout.prev.transform, slotUrls.value[assign.prev] ? layout.prev.opacity : 0, 23);
  applyOne(assign.center, layout.current.transform, layout.current.opacity, 24);
  applyOne(assign.next, layout.next.transform, slotUrls.value[assign.next] ? layout.next.opacity : 0, 23);
}

/**
 * Imperatively positions all 3 inner ring cards in their idle state (Cover <-> Mini morph for center,
 * `display: none` invisible parking for prev/next siblings). Never competes with Vue `:style` patching!
 */
function applyRingIdleTransforms(disableTransition = false) {
  const hr = stageRect.value;
  const cr = coverSlotRect.value;
  const mr = miniSlotRect.value;
  if (!hr || !cr || !mr) {
    for (const id of RING_SLOT_IDS) {
      const el = slotEls[id];
      if (!el) continue;
      el.style.transition = 'none';
      el.style.display = 'none';
      el.style.opacity = '0';
      el.style.visibility = 'hidden';
      el.style.pointerEvents = 'none';
    }
    return;
  }

  const assign = getRingSlotAssignment(centerSlotId.value);
  const stride = getPortraitStride();
  const centerTf = computeSharedArtworkTransform(cr, mr, {
    mode: ui.nowPlayingMode,
    isPlaying: player.isPlaying,
    swipeX: 0,
  });
  const freezeNow = disableTransition || !artworkReadyForTransition.value || ringPostCommitFreeze.value;

  for (const id of RING_SLOT_IDS) {
    const el = slotEls[id];
    if (!el) continue;
    if (id === assign.center) {
      el.style.display = '';
      el.style.transition = freezeNow ? 'none' : '';
      if (immersiveCover.value && ui.nowPlayingMode !== 'cover') {
        // Fullscreen slot cannot hero-morph into the square mini slot
        // without squashing; shrink toward it while fading out (the mini
        // header shows its own small cover in immersive mode).
        const dx = mr.left + mr.width / 2 - (cr.left + cr.width / 2);
        const dy = mr.top + mr.height / 2 - (cr.top + cr.height / 2);
        const sx = mr.width / Math.max(1, cr.width);
        const sy = mr.height / Math.max(1, cr.height);
        el.style.transform = `translate3d(${dx.toFixed(2)}px, ${dy.toFixed(2)}px, 0) scale3d(${sx.toFixed(4)}, ${sy.toFixed(4)}, 1)`;
        el.style.opacity = '0';
        el.style.pointerEvents = 'none';
      } else {
        el.style.transform = centerTf.transform;
        el.style.opacity = '1';
        el.style.pointerEvents = 'auto';
      }
      el.style.visibility = 'visible';
      el.style.zIndex = '24';
    } else {
      const offX = id === assign.prev ? -stride : stride;
      el.style.transition = 'none';
      el.style.display = 'none';
      el.style.transform = `perspective(1000px) translate3d(${offX.toFixed(2)}px, 0, 0) scale3d(0.84, 0.84, 1)`;
      el.style.opacity = '0';
      el.style.visibility = 'hidden';
      el.style.zIndex = '22';
      el.style.pointerEvents = 'none';
    }
  }
}

function finishRingSpring() {
  stopRingSpring();
  cancelRingUnfreezeRafs();
  const committed = ringCommitDir;
  const oldAssign = getRingSlotAssignment(centerSlotId.value);
  ringCommitDir = null;
  ringDragX = 0;
  ringTargetX = 0;
  ringVelocity = 0;

  // Keep CSS transitions hard-disabled across all 3 slots during atomic ring rotation
  ringPostCommitFreeze.value = true;

  if (committed) {
    // 1. Immediately hide BOTH outgoing slots (old center + old opposite sibling) via display:none BEFORE track commit
    const landedId = committed === 'next' ? oldAssign.next : oldAssign.prev;
    for (const id of RING_SLOT_IDS) {
      if (id === landedId) continue;
      const outEl = slotEls[id];
      if (outEl) {
        outEl.style.transition = 'none';
        outEl.style.display = 'none';
        outEl.style.opacity = '0';
        outEl.style.visibility = 'hidden';
        outEl.style.zIndex = '22';
      }
    }
    // 2. Lock landed artwork URL so `displayedCoverUrl` decoding can never revert the landed slot back to the outgoing cover
    const landedUrl = slotUrls.value[landedId] || '';
    clearPendingCommitCenterLock();
    if (landedUrl) {
      pendingCommitCenterUrl = landedUrl;
      pendingCommitClearTimer = setTimeout(() => {
        clearPendingCommitCenterLock();
      }, 1400);
    }
    // 3. Rotate ring center in-place: the incoming card already sitting at tx=0 stays at tx=0 with ZERO flash!
    centerSlotId.value = rotateRingCenter(centerSlotId.value, committed);
    // 4. Defer track switch UNTIL the incoming card has physically landed -> ±2 covers mathematically CANNOT appear mid-slide!
    if (committed === 'next') void player.next();
    else void player.previous(true);
  }

  ringSwipeActive = false;
  ringGestureLocked.value = false;

  // Synchronously park center at tx=0 and BOTH off-screen siblings as display:none BEFORE updating hidden sibling URLs!
  applyRingIdleTransforms(true);

  void nextTick(() => {
    for (const id of RING_SLOT_IDS) {
      const el = slotEls[id];
      if (el && id === centerSlotId.value) {
        void el.offsetWidth;
      }
    }
    ringUnfreezeRaf1 = requestAnimationFrame(() => {
      ringUnfreezeRaf1 = 0;
      // Populate hidden off-screen sibling URLs ONLY after both siblings are committed as display:none!
      if (!ringSwipeActive && !ringCommitDir) {
        syncIdleSlotUrls(Boolean(committed));
      }
      ringUnfreezeRaf2 = requestAnimationFrame(() => {
        ringUnfreezeRaf2 = 0;
        ringPostCommitFreeze.value = false;
        if (!ringSwipeActive && !ringCommitDir && !ringGestureLocked.value) {
          applyRingIdleTransforms(false);
        }
      });
    });
  });
}

function stepRingSpring(now: number) {
  const dt = ringRafLast > 0 ? (now - ringRafLast) / 1000 : 1 / 120;
  ringRafLast = now;

  // Crisp 150-190ms critically damped settle so deferred audio commit feels instantaneous
  const step = stepCriticallyDampedSpring(ringDragX, ringTargetX, ringVelocity, dt, 20.5, 0.75, 14);
  ringDragX = step.position;
  ringVelocity = step.velocity;
  paintRingDirect(ringDragX);

  if (step.settled) {
    finishRingSpring();
    return;
  }
  ringRafId = requestAnimationFrame(stepRingSpring);
}

watch(
  () => [displayedCoverUrl.value, prevQueueSong.value?.coverUrl, nextQueueSong.value?.coverUrl],
  () => {
    if (!ringSwipeActive && !ringCommitDir && !ringPostCommitFreeze.value) {
      syncIdleSlotUrls();
    }
  },
  { immediate: true },
);

function isBoxRectClose(a: BoxRect | null, b: BoxRect): boolean {
  if (!a) return false;
  return (
    Math.abs(a.left - b.left) < 0.25 &&
    Math.abs(a.top - b.top) < 0.25 &&
    Math.abs(a.width - b.width) < 0.25 &&
    Math.abs(a.height - b.height) < 0.25
  );
}

function measureArtworkSlots() {
  const host = stageHostRef.value;
  const wrap = artworkWrapRef.value;
  const cover = coverSlotRef.value;
  const mini = miniSlotRef.value;
  if (!host || (!wrap && !cover) || !mini) return;

  const hr = host.getBoundingClientRect();
  const mr = mini.getBoundingClientRect();
  if (hr.width < 10 || mr.width < 10) return;

  const nextStage: BoxRect = { left: hr.left, top: hr.top, width: hr.width, height: hr.height };
  let nextCover: BoxRect;
  if (immersiveCover.value && typeof window !== 'undefined' && window.innerWidth > 0) {
    // Immersive: artwork slot is the full viewport (under the handle /
    // safe area too); the stage host lets it overflow upward. The
    // MotionCover anchor inside the slot therefore tracks the fullscreen
    // rect. Native overlay note: the scrim + controls over the lower
    // half trip MotionCover's obscured check, so the native video hides
    // and the static cover shows until the native clip notch grows to
    // cover the controls region; the WebView <video> path plays under
    // the scrim as-is.
    nextCover = { left: 0, top: 0, width: window.innerWidth, height: window.innerHeight };
  } else {
    const boundsEl = wrap || cover!;
    const br = boundsEl.getBoundingClientRect();
    if (br.width < 10 || br.height < 10) return;
    const vwCap = typeof window !== 'undefined' && window.innerWidth > 0 ? Math.min(520, window.innerWidth - 32) : 336;
    nextCover = computeInscribedSquareRect(
      { left: br.left, top: br.top, width: br.width, height: br.height },
      vwCap,
    );
  }
  const nextMini: BoxRect = { left: mr.left, top: mr.top, width: mr.width, height: mr.height };
  if (nextCover.width < 10 || nextCover.height < 10) return;

  if (!isBoxRectClose(stageRect.value, nextStage)) stageRect.value = nextStage;
  if (!isBoxRectClose(coverSlotRect.value, nextCover)) coverSlotRect.value = nextCover;
  if (!isBoxRectClose(miniSlotRect.value, nextMini)) miniSlotRect.value = nextMini;
}

function scheduleMeasureArtworkSlots() {
  if (isLandscape.value || !ui.nowPlayingOpen) return;
  measureArtworkSlots();
  if (layoutMeasureRaf) {
    cancelAnimationFrame(layoutMeasureRaf);
    layoutMeasureRaf = 0;
  }
  layoutMeasureRaf = requestAnimationFrame(() => {
    layoutMeasureRaf = 0;
    if (!isLandscape.value && ui.nowPlayingOpen) {
      measureArtworkSlots();
    }
  });
}

function attachSlotObserver() {
  detachSlotObserver();
  if (typeof ResizeObserver !== 'undefined' && stageHostRef.value) {
    slotResizeObserver = new ResizeObserver(() => measureArtworkSlots());
    slotResizeObserver.observe(stageHostRef.value);
    if (artworkWrapRef.value) slotResizeObserver.observe(artworkWrapRef.value);
    if (coverSlotRef.value) slotResizeObserver.observe(coverSlotRef.value);
  }
}

function detachSlotObserver() {
  if (slotResizeObserver) {
    slotResizeObserver.disconnect();
    slotResizeObserver = null;
  }
  if (readyRaf1) {
    cancelAnimationFrame(readyRaf1);
    readyRaf1 = 0;
  }
  if (readyRaf2) {
    cancelAnimationFrame(readyRaf2);
    readyRaf2 = 0;
  }
  if (layoutMeasureRaf) {
    cancelAnimationFrame(layoutMeasureRaf);
    layoutMeasureRaf = 0;
  }
}

/** Static layout box for each ring slot — ONLY left/top/width/height so Vue NEVER wipes GPU transforms! */
function getSlotBoxStyle() {
  const hr = stageRect.value;
  const cr = coverSlotRect.value;
  const mr = miniSlotRect.value;
  if (!hr || !cr || !mr) {
    return { display: 'none' };
  }
  return {
    left: `${(cr.left - hr.left).toFixed(2)}px`,
    top: `${(cr.top - hr.top).toFixed(2)}px`,
    width: `${cr.width.toFixed(2)}px`,
    height: `${cr.height.toFixed(2)}px`,
  };
}

watch(
  () => [
    player.currentSong?.id,
    Boolean(weakNetworkPill.value),
    settings.showCoverLyricsPreview,
    settings.coverLyricsFontSize,
    Boolean(player.sleepTimerBadge),
    ui.nowPlayingMode,
    immersiveCover.value,
  ],
  () => {
    scheduleMeasureArtworkSlots();
  },
  { flush: 'post' },
);

watch(
  () => [
    stageRect.value,
    coverSlotRect.value,
    miniSlotRect.value,
    centerSlotId.value,
    ui.nowPlayingMode,
    player.isPlaying,
    artworkReadyForTransition.value,
    ringPostCommitFreeze.value,
  ],
  () => {
    if (!ringSwipeActive && !ringCommitDir && !ringGestureLocked.value) {
      applyRingIdleTransforms();
    }
  },
  { flush: 'post' },
);

// ---- Track Extras & Climax ----

const currentTrackOffsetKey = computed(() => {
  const s = player.currentSong;
  return s ? (s.hash ? s.hash.toLowerCase() : s.id) : '';
});

const currentLyricOffsetMs = computed(() => settings.getLyricOffset(currentTrackOffsetKey.value));

const climaxBarStyle = computed(() => {
  const clx = climaxRange.value;
  const dur = player.durationMs || (player.currentSong?.duration ? player.currentSong.duration * 1000 : 0);
  if (!clx || dur <= 0) return null;
  const startPct = Math.max(0, Math.min(98, (clx.startMs / dur) * 100));
  const endPct = Math.max(startPct + 2, Math.min(100, (clx.endMs / dur) * 100));
  return {
    left: `${startPct.toFixed(2)}%`,
    width: `${(endPct - startPct).toFixed(2)}%`,
  };
});

const showChorusJump = computed(() => {
  const clx = climaxRange.value;
  const dur = player.durationMs || (player.currentSong?.duration ? player.currentSong.duration * 1000 : 0);
  if (!clx || !dur) return false;
  return player.currentTimeMs < clx.startMs - 2000;
});

function jumpToChorus() {
  player.jumpToClimax();
}

async function openCurrentArtist() {
  const s = player.currentSong;
  if (!s) return;
  echoSystem.haptic('light');
  await openArtistProfileFromSong(s, router, ui, {
    resolving: t('artist.resolving'),
    notFound: t('artist.notFound'),
  });
}

// Pointer-captured Scrubber state
const scrubbing = ref(false);
const scrubRatio = ref(0);
let activeScrubPointerId: number | null = null;

// Lyrics 3s Auto-Immersive HUD state
const lyricsHudVisible = ref(true);
let lyricsHideTimer: ReturnType<typeof setTimeout> | null = null;

const overlayDragStyle = computed(() => {
  if (dragOffsetY.value <= 0) return undefined;
  return {
    transform: `translate3d(0, ${dragOffsetY.value}px, 0)`,
    transition: isDraggingSheet.value ? 'none' : undefined,
  };
});

function clearLyricsHideTimer() {
  if (lyricsHideTimer) {
    clearTimeout(lyricsHideTimer);
    lyricsHideTimer = null;
  }
}

function scheduleLyricsAutoHide() {
  clearLyricsHideTimer();
  if (isLandscape.value || ui.nowPlayingMode !== 'lyrics' || !ui.nowPlayingOpen) return;
  if (!player.isPlaying || scrubbing.value) return;
  lyricsHideTimer = setTimeout(() => {
    if (!isLandscape.value && ui.nowPlayingMode === 'lyrics' && player.isPlaying && !scrubbing.value) {
      lyricsHudVisible.value = false;
    }
  }, 3000);
}

function revealLyricsHud(autoHide = true) {
  lyricsHudVisible.value = true;
  if (autoHide) scheduleLyricsAutoHide();
  else clearLyricsHideTimer();
}

function onLyricsUserScroll() {
  if (!isLandscape.value && ui.nowPlayingMode === 'lyrics') {
    revealLyricsHud(true);
  }
}

function onLyricsTapBlank() {
  if (isLandscape.value || ui.nowPlayingMode !== 'lyrics') return;
  if (lyricsHudVisible.value) {
    clearLyricsHideTimer();
    lyricsHudVisible.value = false;
  } else {
    revealLyricsHud(true);
  }
}

const isLyricsImmersive = computed(() => !isLandscape.value && ui.nowPlayingMode === 'lyrics' && !lyricsHudVisible.value);

const coverLyricsPreview = computed(() => {
  if (!settings.showCoverLyricsPreview) return null;
  const lines = player.lyrics.lines;
  if (!lines.length) return null;
  const tMs = Math.max(0, player.currentTimeMs + currentLyricOffsetMs.value + 120);
  let lo = 0;
  let hi = lines.length - 1;
  let idx = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (lines[mid].startMs <= tMs) {
      idx = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  if (idx < 0) {
    return {
      current: lines[0]?.text || '',
      next: lines[1]?.text || '',
      isIntro: true,
    };
  }
  return {
    current: lines[idx]?.text || '',
    next: lines[idx + 1]?.text || '',
    isIntro: false,
  };
});

// 即時單行歌詞在播放控制下方（僅沉浸封面模式；歌詞模式有完整歌詞頁，
// 方形模式保留兩行封面預覽）。音量滑桿已移除，空間還給歌詞區。
// Text comes from player.lyrics, so TTML / LRC / embedded sources and
// the Traditional-Chinese conversion all apply unchanged. Word timing
// (TTML/KRC) highlights sung words when the words reassemble into the
// line text; otherwise the plain line renders.
const liveLyricLine = computed(() => {
  if (!immersiveCover.value || ui.nowPlayingMode !== 'cover') return null;
  const lines = player.lyrics.lines;
  if (!lines.length) return null;
  const tMs = Math.max(0, player.currentTimeMs + currentLyricOffsetMs.value + 120);
  let lo = 0;
  let hi = lines.length - 1;
  let idx = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (lines[mid].startMs <= tMs) {
      idx = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  if (idx < 0) return null;
  const line = lines[idx];
  if (!line.text) return null;
  const words = line.words?.length ? line.words : null;
  const wordsMatch =
    words !== null &&
    words.map((w) => w.text).join('').replace(/\s+/g, '') === line.text.replace(/\s+/g, '');
  return {
    text: line.text,
    words: wordsMatch
      ? words.map((w) => ({ text: w.text, sung: tMs >= w.startMs }))
      : null,
    // v2.5: pronunciation / translation sub-lines ride along when the
    // TTML track carries them (same toggles as the lyrics page).
    romanization:
      settings.showRomanization && line.romanization?.trim() ? line.romanization.trim() : '',
    translation:
      settings.showTranslation && line.translation?.trim() ? line.translation.trim() : '',
  };
});

watch(
  () => [ui.nowPlayingOpen, Boolean(player.currentSong)],
  async ([open, hasSong]) => {
    settings.applyThemeClass(Boolean(open));
    if (open && hasSong) {
      artworkReadyForTransition.value = false;
      syncIdleSlotUrls();
      await nextTick();
      if (!isLandscape.value) {
        measureArtworkSlots();
        attachSlotObserver();
        readyRaf1 = requestAnimationFrame(() => {
          measureArtworkSlots();
          readyRaf2 = requestAnimationFrame(() => {
            artworkReadyForTransition.value = true;
          });
        });
      }
      if (ui.nowPlayingMode === 'lyrics') {
        revealLyricsHud(true);
      }
    } else {
      if (ui.nowPlayingLandscape) {
        ui.setNowPlayingLandscape(false);
      }
      clearOrientationTransitionTimers();
      renderedLandscape.value = false;
      orientationPhase.value = 'idle';
      detachSlotObserver();
      stopRingSpring();
      cancelRingUnfreezeRafs();
      clearPendingCommitCenterLock();
      ringGestureLocked.value = false;
      ringPostCommitFreeze.value = false;
      clearRingDirectStyles();
      ringSwipeActive = false;
      ringCommitDir = null;
      ringDragX = 0;
      artworkReadyForTransition.value = false;
      isDraggingSheet.value = false;
      dragOffsetY.value = 0;
      clearLyricsHideTimer();
      lyricsHudVisible.value = true;
    }
  },
  { immediate: true },
);

watch(
  () => ui.nowPlayingMode,
  (mode) => {
    revealChrome();
    if (mode === 'lyrics') {
      revealLyricsHud(true);
    } else {
      clearLyricsHideTimer();
      lyricsHudVisible.value = true;
    }
  },
);

watch(
  () => player.isPlaying,
  (playing) => {
    if (!playing) {
      chromeVisible.value = true;
      clearChromeHideTimer();
    } else {
      scheduleChromeAutoHide();
    }
    if (ui.nowPlayingMode !== 'lyrics') return;
    if (!playing) {
      revealLyricsHud(false);
    } else {
      scheduleLyricsAutoHide();
    }
  },
);

const effectiveKeepScreenOn = computed(() =>
  shouldKeepNowPlayingScreenOn({
    mode: settings.keepScreenOnMode,
    nowPlayingOpen: ui.nowPlayingOpen,
    isPlaying: player.isPlaying,
    nowPlayingMode: ui.nowPlayingMode,
    isLandscape: isLandscape.value,
    isTabletLandscapeSplit: isTabletLandscapeSplit.value,
    tabletRightTab: tabletRightTab.value,
  }),
);

watch(
  effectiveKeepScreenOn,
  (enabled) => {
    void echoSystem.setKeepScreenOn(enabled);
  },
  { immediate: true },
);

onUnmounted(() => {
  void echoSystem.setKeepScreenOn(false);
  setDocumentDarkBackdrop(false);
  if (typeof window !== 'undefined') {
    window.removeEventListener('resize', handleViewportResize);
    window.removeEventListener('orientationchange', handleViewportResize);
  }
  detachSlotObserver();
  clearOrientationTransitionTimers();
  stopRingSpring();
  cancelRingUnfreezeRafs();
  clearPendingCommitCenterLock();
  clearLyricsHideTimer();
  clearChromeHideTimer();
  if (typeof document !== 'undefined') {
    document.documentElement.classList.remove('np-motion-backdrop');
  }
  cancelQueueDrag();
  if (heartBurstTimer) clearTimeout(heartBurstTimer);
});

// ---- Progress Computation ----

const progressRatio = computed(() => {
  if (scrubbing.value) return scrubRatio.value;
  if (!player.durationMs) return 0;
  return Math.max(0, Math.min(1, player.currentTimeMs / player.durationMs));
});

const displayElapsedMs = computed(() =>
  scrubbing.value ? Math.round(scrubRatio.value * player.durationMs) : player.currentTimeMs,
);

const displayRemainingMs = computed(() => Math.max(0, player.durationMs - displayElapsedMs.value));

function fmtTime(ms: number): string {
  const sec = Math.max(0, Math.floor(ms / 1000));
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

// ---- Pointer-Captured Scrubber ----

function updateScrubFromClientX(el: HTMLElement, clientX: number) {
  const rect = el.getBoundingClientRect();
  scrubRatio.value = Math.max(0, Math.min(1, (clientX - rect.left) / Math.max(1, rect.width)));
}

function onScrubPointerDown(e: PointerEvent) {
  e.stopPropagation();
  const el = e.currentTarget as HTMLElement;
  activeScrubPointerId = e.pointerId;
  try {
    el.setPointerCapture(e.pointerId);
  } catch {
    // non-fatal
  }
  scrubbing.value = true;
  clearLyricsHideTimer();
  echoSystem.haptic('selection');
  updateScrubFromClientX(el, e.clientX);
}

function onScrubPointerMove(e: PointerEvent) {
  if (!scrubbing.value || e.pointerId !== activeScrubPointerId) return;
  e.stopPropagation();
  const el = e.currentTarget as HTMLElement;
  updateScrubFromClientX(el, e.clientX);
}

function finishScrub(e: PointerEvent, commit: boolean) {
  if (!scrubbing.value || e.pointerId !== activeScrubPointerId) return;
  e.stopPropagation();
  const el = e.currentTarget as HTMLElement;
  try {
    if (el.hasPointerCapture?.(e.pointerId)) {
      el.releasePointerCapture(e.pointerId);
    }
  } catch {
    // ignore
  }
  activeScrubPointerId = null;
  scrubbing.value = false;
  if (commit && player.durationMs > 0) {
    echoSystem.haptic('light');
    void player.seek(Math.round(scrubRatio.value * player.durationMs));
  }
  scheduleLyricsAutoHide();
}

// ---- Top Handle Drag-to-Dismiss ----

function onHandleTouchStart(e: TouchEvent) {
  sheetTouchY = e.touches[0]?.clientY ?? 0;
  isDraggingSheet.value = true;
}
function onHandleTouchMove(e: TouchEvent) {
  const dy = (e.touches[0]?.clientY ?? 0) - sheetTouchY;
  dragOffsetY.value = Math.max(0, dy);
}
function onHandleTouchEnd() {
  isDraggingSheet.value = false;
  if (dragOffsetY.value > 95) {
    echoSystem.haptic('light');
    ui.nowPlayingOpen = false;
  }
  dragOffsetY.value = 0;
}

// ---- Cover Gestures: 120Hz Direct-DOM 3-Slot Ring Swipe / Drag Down Dismiss / Double-Tap Heart ----

function onCoverTouchStart(e: TouchEvent) {
  if (isLandscape.value || ui.nowPlayingMode !== 'cover') return;
  cancelRingUnfreezeRafs();
  // If a prior commit spring was still settling, finalize it immediately so rapid flicks commit cleanly!
  if (ringCommitDir) {
    finishRingSpring();
  } else {
    stopRingSpring();
    if (ringGestureLocked.value) {
      finishRingSpring();
    }
  }
  // Ensure fresh [prev, current, next] URLs are strictly latched BEFORE locking horizontal swipe
  ringPostCommitFreeze.value = false;
  syncIdleSlotUrls();
  const touch = e.touches[0];
  if (!touch) return;
  coverTouchStartX = touch.clientX;
  coverTouchStartY = touch.clientY;
  coverLastTouchX = touch.clientX;
  coverLastTouchTime = typeof performance !== 'undefined' ? performance.now() : Date.now();
  ringDragX = 0;
  ringVelocity = 0;
  coverGestureAxis = 'none';
  armCoverLongPress();
}

function onCoverTouchCancel() {
  clearCoverLongPress();
  isDraggingSheet.value = false;
  dragOffsetY.value = 0;
  if (coverGestureAxis === 'x' || ringSwipeActive) {
    ringCommitDir = null;
    ringTargetX = 0;
    ringRafLast = typeof performance !== 'undefined' ? performance.now() : 0;
    ringRafId = requestAnimationFrame(stepRingSpring);
  }
  coverGestureAxis = 'none';
}

function onCoverTouchMove(e: TouchEvent) {
  if (isLandscape.value || ui.nowPlayingMode !== 'cover') return;
  const touch = e.touches[0];
  if (!touch) return;
  const dx = touch.clientX - coverTouchStartX;
  const dy = touch.clientY - coverTouchStartY;

  if (coverGestureAxis === 'none') {
    if (Math.abs(dx) > 9 || Math.abs(dy) > 9) {
      clearCoverLongPress();
      coverGestureAxis = Math.abs(dx) >= Math.abs(dy) ? 'x' : 'y';
      if (coverGestureAxis === 'x') {
        ringSwipeActive = true;
        ringGestureLocked.value = true;
      } else if (coverGestureAxis === 'y' && dy > 0) {
        isDraggingSheet.value = true;
      }
    }
  }

  if (coverGestureAxis === 'x') {
    const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
    const dt = Math.max(4, now - coverLastTouchTime);
    ringVelocity = ((touch.clientX - coverLastTouchX) / dt) * 1000;
    coverLastTouchX = touch.clientX;
    coverLastTouchTime = now;

    const hasSiblings = player.queue.length > 1;
    ringDragX = hasSiblings ? dx * 0.96 : dx * 0.24;
    paintRingDirect(ringDragX);
  } else if (coverGestureAxis === 'y' && dy > 0) {
    isDraggingSheet.value = true;
    dragOffsetY.value = dy * 0.85;
  }
}

function onCoverTouchEnd(e: TouchEvent) {
  clearCoverLongPress();
  if (isLandscape.value || ui.nowPlayingMode !== 'cover') return;
  const touch = e.changedTouches[0];
  const dx = (touch?.clientX ?? coverTouchStartX) - coverTouchStartX;
  const dy = (touch?.clientY ?? coverTouchStartY) - coverTouchStartY;

  isDraggingSheet.value = false;

  if (coverGestureAxis === 'x') {
    const stride = getPortraitStride();
    const hasSiblings = player.queue.length > 1;
    const commitDist = Math.min(stride * 0.22, 72);
    const commitNext = hasSiblings && (dx < -commitDist || (ringVelocity < -420 && dx < -18));
    const commitPrev = hasSiblings && (dx > commitDist || (ringVelocity > 420 && dx > 18));

    if (commitNext || commitPrev) {
      ringCommitDir = commitNext ? 'next' : 'prev';
      ringTargetX = commitNext ? -stride : stride;
      // Do NOT call player.next()/previous() yet — wait until finishRingSpring() lands at tx=0
      // so prevQueueSong/nextQueueSong never advance to ±2 while the incoming ±1 card is still sliding!
    } else {
      ringCommitDir = null;
      ringTargetX = 0;
    }

    ringRafLast = typeof performance !== 'undefined' ? performance.now() : 0;
    ringRafId = requestAnimationFrame(stepRingSpring);
  } else if (coverGestureAxis === 'y') {
    if (dragOffsetY.value > 95) {
      echoSystem.haptic('light');
      ui.nowPlayingOpen = false;
    }
    dragOffsetY.value = 0;
  } else if (
    Math.abs(dx) < 12 &&
    Math.abs(dy) < 12 &&
    Date.now() - coverLongPressFiredAt > 800
  ) {
    immersiveHudHidden.value = false;
    revealChrome();
    const now = Date.now();
    if (now - lastCoverTapAt < 290 && player.currentSong) {
      lastCoverTapAt = 0;
      void player.toggleFavorite(player.currentSong);
      heartBurst.value = true;
      if (heartBurstTimer) clearTimeout(heartBurstTimer);
      heartBurstTimer = setTimeout(() => {
        heartBurst.value = false;
      }, 650);
    } else {
      lastCoverTapAt = now;
    }
  }
  coverGestureAxis = 'none';
}

function onSharedArtworkClick(slotId: RingSlotId) {
  if (slotId !== centerSlotId.value) return;
  if (!isLandscape.value && ui.nowPlayingMode !== 'cover') {
    returnToCover();
  }
}

function toggleMode(target: 'lyrics' | 'queue') {
  echoSystem.haptic('selection');
  measureArtworkSlots();
  ui.nowPlayingMode = ui.nowPlayingMode === target ? 'cover' : target;
}

function returnToCover() {
  echoSystem.haptic('selection');
  measureArtworkSlots();
  ui.nowPlayingMode = 'cover';
}

const playModeIcon = computed(() => {
  if (player.playMode === 'shuffle') return iconArrowsShuffle;
  if (player.playMode === 'repeat-one') return iconRepeatOnce;
  return iconRepeat;
});

const playModeLabel = computed(() => {
  if (player.playMode === 'shuffle') return t('np.mode.shuffle');
  if (player.playMode === 'repeat-one') return t('np.mode.repeatOne');
  if (player.playMode === 'fm') return t('np.mode.fm');
  return t('np.mode.sequence');
});

function handlePortraitCyclePlayMode() {
  player.cyclePlayMode();
  ui.showToast(t('np.modeSwitched', { mode: playModeLabel.value }));
}

// Apple-Music-style transport flanks (shuffle left, repeat right) over the
// single PlayMode enum: each flank toggles its mode on/off, reaching the
// target through the existing cyclePlayMode() (sequence -> shuffle ->
// repeat-one) so player-store semantics stay untouched.
function cyclePlayModeTo(target: PlayMode) {
  for (let i = 0; i < 3 && player.playMode !== target; i += 1) {
    player.cyclePlayMode();
  }
  ui.showToast(t('np.modeSwitched', { mode: playModeLabel.value }));
}

function toggleShuffleMode() {
  cyclePlayModeTo(player.playMode === 'shuffle' ? 'sequence' : 'shuffle');
}

function toggleRepeatMode() {
  cyclePlayModeTo(player.playMode === 'repeat-one' ? 'sequence' : 'repeat-one');
}

function handleClearQueue() {
  player.clearQueue();
  ui.nowPlayingOpen = false;
  ui.showToast(t('np.queueCleared'));
}

const fluidBgActive = computed(
  () =>
    ui.nowPlayingOpen &&
    // v2.5 flowing cover background also runs in landscape studio and
    // on the lyrics page (opaque mosaic/coverflow stages pause it via
    // activeLandscapeOpaque at the template).
    !ui.portraitCoverWallOpen &&
    !ui.audioEffectSheetOpen &&
    !ui.commentsSheetSong &&
    !ui.actionSheetSong &&
    !(ui.addToPlaylistSongs && ui.addToPlaylistSongs.length > 0) &&
    !ui.lyricPosterSong &&
    !ui.unblockModalSong &&
    !ui.accountSheetOpen &&
    !ui.loginModalOpen &&
    !ui.artistPickerCandidates,
);

function openAudioEffectSheet() {
  echoSystem.haptic('light');
  ui.audioEffectSheetOpen = true;
}

function pluginFooterIconFor(iconName: string) {
  switch (iconName) {
    case 'microphone':
      return iconMicrophone2;
    case 'wand':
      return iconWand;
    case 'music':
      return iconMusic;
    case 'sliders':
      return iconAdjustments;
    case 'sparkles':
    default:
      return iconSparkles;
  }
}

function onTapPluginFooterAction(act: (typeof plugins.playerFooterActions)[number]) {
  echoSystem.haptic('light');
  void plugins.triggerPlayerFooterAction(act);
}

const heartPopAnim = ref(false);
let heartPopTimer: ReturnType<typeof setTimeout> | null = null;

function handleFavoriteButtonClick() {
  if (!player.currentSong) return;
  void player.toggleFavorite(player.currentSong);
  heartPopAnim.value = false;
  if (heartPopTimer) {
    clearTimeout(heartPopTimer);
    heartPopTimer = null;
  }
  requestAnimationFrame(() => {
    heartPopAnim.value = true;
    heartPopTimer = setTimeout(() => {
      heartPopAnim.value = false;
      heartPopTimer = null;
    }, 390);
  });
}

onUnmounted(() => {
  if (heartPopTimer) {
    clearTimeout(heartPopTimer);
    heartPopTimer = null;
  }
});
</script>

<template>
  <Transition name="np-expand" @enter="onNpEnter" @leave="onNpLeave">
    <div
      v-if="ui.nowPlayingOpen && player.currentSong"
      class="np-overlay"
      :class="{ 'is-dragging': isDraggingSheet, 'is-landscape': isLandscape }"
      :style="[overlayDragStyle, lyricPaletteStyle]"
    >
      <!-- Blurred cover extension (v2.5 Duo landscape): the artwork's
           own colours bleed across the whole screen behind both columns. -->
      <div
        v-if="displayedCoverUrl && renderedLandscape && activeLandscapeMode === 'studio'"
        class="np-cover-blur-bg"
        :style="{ backgroundImage: `url(${displayedCoverUrl})` }"
        data-np-cover-blur-bg
        aria-hidden="true"
      />
      <!-- 靜態封面獨立墊底層（v2.8.4）：不依賴環形槽位量測／
           slotUrls，沉浸模式影片未就緒時一定顯示本地封面
           （全寬 3:4 貼頂完整不裁＋模糊延伸填滿下半部），
           永不棕色空白；首幀心跳就緒才淡出露出原生影片。 -->
      <div
        v-if="immersiveCover && ui.nowPlayingMode === 'cover' && !renderedLandscape"
        class="np-static-poster"
        :class="{ 'is-video-ready': motionBackdropReady }"
        data-np-static-poster
        aria-hidden="true"
      >
        <template v-if="posterCoverUrl && !posterExhausted">
          <img
            :src="posterCoverUrl"
            alt=""
            class="np-static-poster-blur"
            decoding="async"
            referrerpolicy="no-referrer"
          />
          <img
            :src="posterCoverUrl"
            alt=""
            class="np-static-poster-art"
            decoding="async"
            referrerpolicy="no-referrer"
            @error="onPosterCoverError"
          />
        </template>
        <!-- 無任何封面來源：品牌漸層佔位，永不棕色空白、無硬邊 -->
        <div v-else class="np-static-poster-placeholder" data-np-static-poster-placeholder>
          <Icon :icon="iconMusic" class="w-24 h-24" />
        </div>
      </div>
      <FluidCoverBackground
        v-if="!motionBackdropReady"
        :active="fluidBgActive && !(renderedLandscape && activeLandscapeOpaque)"
        :colors="player.palette.fluidColors"
        :static-mode="renderedLandscape && activeLandscapeMode !== 'studio'"
        :theme="fluidTheme"
        :animated="settings.fluidDynamicEnabled"
        data-np-fluid-bg
      />
      <!-- 音質檔位選單（點規格標籤開啟，線上來源切換續播同位置） -->
      <div
        v-if="qualityMenuOpen"
        class="absolute inset-0 z-[40]"
        data-np-quality-menu
        @click="qualityMenuOpen = false"
      >
        <div
          class="absolute left-1/2 -translate-x-1/2 bottom-[calc(var(--safe-bottom)+190px)] w-[240px] rounded-[20px] bg-[var(--bg-card)] shadow-xl border border-[var(--hairline)] p-2 space-y-0.5"
          @click.stop
        >
          <div class="px-3 pt-1.5 pb-1 text-[11px] font-semibold text-[var(--text-secondary)]">
            切換音質
          </div>
          <button
            v-for="opt in qualityMenuOptions"
            :key="opt.id"
            type="button"
            class="w-full h-10 px-3 rounded-[12px] border-0 flex items-center justify-between text-[13.5px] font-medium am-tap"
            :class="
              opt.active
                ? 'am-accent-bg text-[var(--accent-fg)]'
                : opt.available
                  ? 'bg-transparent text-[var(--text-primary)]'
                  : 'bg-transparent text-[var(--text-tertiary)]'
            "
            :disabled="!opt.available"
            @click="selectQualityOption(opt.id)"
          >
            <span>{{ opt.label }}</span>
            <span class="text-[11.5px] tabular-nums opacity-75">{{ opt.spec }}</span>
          </button>
          <button
            type="button"
            class="w-full h-10 px-3 rounded-[12px] border-0 flex items-center justify-between text-[13.5px] font-medium bg-[var(--bg-subtle)] text-[var(--text-primary)] am-tap"
            data-np-open-audio-analysis
            @click="qualityMenuOpen = false; analysisOpen = true"
          >
            <span>音質分析</span>
            <span class="text-[11.5px] opacity-75">頻譜 · LUFS</span>
          </button>
        </div>
      </div>
      <AudioAnalysisPanel v-if="analysisOpen" @close="analysisOpen = false" />

      <!-- Choreographed Rotation Stage (smooth dissolve -> Crossfade rotate -> single-shot mount & spring reveal) -->
      <div
        class="np-rot-stage"
        :class="orientationStageClass"
        :data-landscape-mode="renderedLandscape ? activeLandscapeMode : undefined"
        data-orientation-stage
      >
        <!-- ==================== LANDSCAPE STUDIO + EXTENSIBLE PLUGIN STAGES ==================== -->
        <LandscapeStudioStage
          v-if="renderedLandscape && plugins.hasLandscapeCapability"
          :active="ui.nowPlayingOpen && renderedLandscape && orientationPhase === 'idle'"
          :displayed-cover-url="displayedCoverUrl"
          :climax-range="climaxRange"
          @mode-change="(m) => { activeLandscapeMode = m; }"
          @opaque-change="(oq) => { activeLandscapeOpaque = oq; }"
          @spec-tap="onSpecLabelTap"
        />

        <!-- ==================== PORTRAIT STAGE (Direct-DOM 3-Slot Ring + Hero Morph) ==================== -->
        <div
          v-else-if="!isTabletLandscapeSplit"
          class="np-content"
          :class="{
            'is-immersive': immersiveCover,
            'is-motion-backdrop': motionBackdropReady,
            'is-motion-backdrop-square': motionBackdropReady && motionBackdropSquare,
            'is-motion-backdrop-tall': motionBackdropReady && motionCoverIsTall,
            'is-hud-hidden': immersiveHudHidden,
            'has-spectrum': settings.spectrumBarsEnabled,
          }"
          :style="[motionBackdropSquareStyle, spectrumReserveStyle]"
          :data-motion-backdrop-variant="motionBackdropWanted ? motionBackdropVariant : undefined"
        >
        <div
          class="np-handle-area"
          :class="{ 'is-chrome-hidden': immersiveChromeHidden, 'is-immersive-cover': immersiveCover && ui.nowPlayingMode === 'cover' }"
          data-np-handle-area
          @click="ui.nowPlayingOpen = false"
          @touchstart.passive="onHandleTouchStart"
          @touchmove.passive="onHandleTouchMove"
          @touchend.passive="onHandleTouchEnd"
        >
          <button
            v-if="ui.nowPlayingMode === 'cover' && plugins.hasPortraitCoverWall && plugins.isPlayerShortcutVisible('melune-folia')"
            type="button"
            class="np-portrait-wall-trigger np-glass-chip am-tap"
            :aria-label="t('player.portraitCover')"
            data-open-portrait-wall-btn
            @click.stop="ui.openPortraitCoverWall('queue')"
          >
            <Icon :icon="iconLayoutGrid" class="w-4 h-4 text-white/92" />
          </button>
          <button
            v-if="player.sleepTimerBadge && ui.nowPlayingMode === 'cover'"
            type="button"
            data-np-sleep-pill
            class="np-handle-sleep-pill np-glass-chip px-3 py-1 rounded-full text-[11px] font-semibold text-white/92 inline-flex items-center gap-1 am-tap"
            @click.stop="ui.openSongActions(player.currentSong)"
          >
            <Icon :icon="iconMoon" class="w-3.5 h-3.5" />
            <span class="tabular-nums">{{ player.sleepTimerBadge }}</span>
          </button>
          <!-- 頂部不放拖曳把手小橫條；下拉封面／點頂部區仍可關閉。 -->
          <button
            v-if="ui.nowPlayingMode === 'cover' && plugins.hasLandscapeCapability && plugins.isPlayerShortcutVisible('melune-folia')"
            type="button"
            class="np-landscape-trigger np-glass-chip am-tap"
            :aria-label="t('np.enterLandscape')"
            data-enter-landscape-btn
            @click.stop="enterLandscapeMode"
          >
            <Icon :icon="iconDeviceMobileRotated" class="w-4 h-4 text-white/92" />
          </button>
          <button
            v-if="ui.nowPlayingMode === 'cover'"
            type="button"
            class="np-cover-style-toggle np-glass-chip am-tap"
            :class="{ 'is-chrome-hidden': immersiveChromeHidden }"
            :aria-label="t('np.landscapeArtCover')"
            :aria-pressed="immersiveCover"
            data-np-cover-style-toggle
            @click.stop="toggleImmersiveCover"
          >
            <Icon :icon="immersiveCover ? iconArrowsMinimize : iconArrowsMaximize" class="w-4 h-4 text-white/92" />
          </button>
        </div>

        <div ref="stageHostRef" class="np-stage-host" data-ring-carousel>
          <!-- 3 PERMANENT RING ARTWORK SLOTS (0, 1, 2): 2-layer decoupled (outer static box + inner pure direct-DOM GPU card) -->
          <div
            v-for="slotId in RING_SLOT_IDS"
            :key="slotId"
            class="np-ring-slot-box"
            :style="getSlotBoxStyle()"
          >
            <div
              :ref="(el) => setSlotEl(slotId, el)"
              class="np-shared-artwork"
              :class="{
                'is-center-slot': slotId === centerSlotId,
                'is-ring-locked': ringGestureLocked || ringPostCommitFreeze,
                'is-paused-depth': slotId === centerSlotId && !player.isPlaying,
              }"
              @click="onSharedArtworkClick(slotId)"
              @touchstart.passive="onCoverTouchStart"
              @touchmove.passive="onCoverTouchMove"
              @touchend.passive="onCoverTouchEnd"
              @touchcancel.passive="onCoverTouchCancel"
            >
              <!-- v2.6.3 aspect-fit: the whole artwork is always visible
                   (never cropped); the area around it is filled by a
                   blurred, darkened extension of the same cover instead
                   of blank/white space. -->
              <img
                v-if="slotUrls[slotId]"
                :src="slotUrls[slotId]"
                decoding="async"
                alt=""
                aria-hidden="true"
                class="art-layer art-blur-fill w-full h-full"
                data-np-art-blur-fill
              />
              <img
                v-if="slotUrls[slotId]"
                :src="slotUrls[slotId]"
                decoding="async"
                :alt="slotId === centerSlotId ? player.currentDisplayTitle : ''"
                class="art-layer w-full h-full object-contain"
              />
              <div
                v-else
                class="art-layer w-full h-full flex items-center justify-center bg-white/10 text-white/40"
              >
                <Icon :icon="iconMusic" class="w-20 h-20" />
              </div>

              <!-- 直式封面下半部：鏡像翻轉模糊層（自封面底邊上方
                   150px 起重疊融合）＋漸層融進深色，主體不裁 -->
              <img
                v-if="slotId === centerSlotId && immersiveCover && slotUrls[slotId]"
                :src="slotUrls[slotId]"
                decoding="async"
                alt=""
                aria-hidden="true"
                class="art-mirror"
                data-np-art-mirror
              />
              <MotionCover
                v-if="slotId === centerSlotId && motionCoverCenterSrc"
                :src="motionCoverCenterSrc"
                :active="motionCoverActive"
                :priority="MOTION_COVER_PRIORITY.nowPlaying"
                label="np-cover"
                :backdrop="motionBackdropWanted"
                :backdrop-colors="player.palette.fluidColors"
                :tall-frame="motionCoverIsTall"
                @ready="onMotionBackdropReady"
                @error="onMotionBackdropError"
              />

              <div
                v-if="slotId === centerSlotId"
                class="np-cover-badges"
                data-np-cover-badges
              >
                <AudioBadges :spec="currentBadgeSpec" :song="player.currentSong" size="md" hide-hi-res hide-atmos hide-markers />
              </div>

              <Transition name="heart-pop">
                <div v-if="heartBurst && slotId === centerSlotId" class="heart-burst-overlay">
                  <Icon :icon="iconHeartFilled" class="w-20 h-20 text-[#ff375f] drop-shadow-2xl" />
                </div>
              </Transition>
            </div>
          </div>

          <!-- Immersive scrim: blurred dark gradient over the lower half of
               the fullscreen cover; meta/controls sit on top of it. It
               forwards cover gestures so swipe / double-tap still work
               from the lower half. -->
          <div
            v-if="immersiveCover && ui.nowPlayingMode === 'cover'"
            class="np-immersive-scrim"
            data-np-immersive-scrim
            aria-hidden="true"
            @touchstart.passive="onCoverTouchStart"
            @touchmove.passive="onCoverTouchMove"
            @touchend.passive="onCoverTouchEnd"
            @touchcancel.passive="onCoverTouchCancel"
          />

          <!-- 長按封面：動態封面診斷 sheet（下半部，不遮住封面主體） -->
          <div
            v-if="motionDiagOpen"
            class="np-motion-diag-sheet"
            data-np-motion-diag-sheet
            @touchstart.stop
            @touchmove.stop
            @touchend.stop
            @click.stop
          >
            <button
              type="button"
              class="np-motion-diag-close am-tap"
              :aria-label="t('common.close')"
              data-np-motion-diag-close
              @click.stop="motionDiagOpen = false"
            >
              {{ t('common.close') }}
            </button>
            <div class="np-static-cover-diag" data-np-static-cover-diag>
              靜態封面來源：{{ staticCoverSource }}
            </div>
            <MotionCoverDiagnostics :active="motionDiagOpen" />
          </div>

          <!-- Persistent Mini Header (absolute top inside stage host -> ZERO layout reflow!) -->
          <div
            class="np-mini-header"
            :class="{ 'is-visible': ui.nowPlayingMode !== 'cover' }"
          >
            <button
              type="button"
              class="flex items-center gap-3 flex-1 min-w-0 text-left bg-transparent border-0 p-0"
              @click="returnToCover"
            >
              <div ref="miniSlotRef" class="np-mini-slot" aria-hidden="true">
                <img
                  v-if="immersiveCover && ui.nowPlayingMode !== 'cover' && displayedCoverUrl"
                  :src="displayedCoverUrl"
                  alt=""
                  class="np-mini-cover-img"
                />
                <MotionCover
                  v-if="immersiveCover && ui.nowPlayingMode !== 'cover' && motionCoverSrc"
                  :src="motionCoverSrc"
                  :active="motionCoverActive"
                  label="np-mini"
                  :priority="MOTION_COVER_PRIORITY.nowPlaying"
                  data-np-mini-motion-cover
                />
              </div>
              <div class="np-mini-meta min-w-0 flex-1">
                <div class="title-badge-row text-white" data-title-badge-row="mini">
                  <MarqueeTitle
                    :text="player.currentDisplayTitle"
                    class="title-badge-row__title text-[16px] font-semibold text-white"
                    data-np-mini-title
                  />
                  <DolbyAtmosBadge v-if="currentIsAtmos" class="shrink-0" data-np-mini-atmos-badge />
                  <HrBadge
                    v-if="currentTitleBadge"
                    class="shrink-0"
                    :kind="currentTitleBadge"
                    data-np-mini-quality-badge
                  />
                  <TitleMarkerBadges :song="player.currentSong" />
                </div>
                <div class="text-[13px] text-white/65 truncate flex items-center gap-1.5">
                  <span class="truncate">{{ player.currentDisplayArtist }}</span>
                  <button
                    v-if="currentSpecLabel"
                    type="button"
                    class="shrink-0 bg-transparent border-0 p-0 text-white/50 tabular-nums am-tap"
                    data-np-mini-spec-label
                    aria-label="切換音質"
                    @click.stop="onSpecLabelTap"
                  >
                    · {{ currentSpecLabel }}
                  </button>
                  <span
                    v-if="player.sleepTimerBadge"
                    class="px-1.5 py-0.5 rounded-full bg-white/15 text-[10px] font-semibold text-white/90 tabular-nums shrink-0 inline-flex items-center gap-0.5"
                  >
                    <Icon :icon="iconMoon" class="w-2.5 h-2.5" />
                    {{ player.sleepTimerBadge }}
                  </span>
                </div>
              </div>
            </button>

            <div class="np-mini-actions flex items-center gap-1.5 shrink-0">
              <button
                v-if="ui.nowPlayingMode === 'lyrics'"
                type="button"
                class="np-circle-btn np-glass-chip am-tap"
                :aria-label="t('song.poster')"
                @click="ui.lyricPosterSong = player.currentSong"
              >
                <Icon :icon="iconPhoto" class="w-5 h-5" />
              </button>
              <button
                v-if="ui.nowPlayingMode === 'lyrics' && player.lyrics.hasRomanization"
                type="button"
                class="np-circle-btn np-glass-chip am-tap text-[13px] font-bold"
                :class="{ '!bg-white/30 !text-white': settings.showRomanization }"
                :aria-label="t('player.toggleRomanization')"
                data-np-romanization-btn
                @click="settings.showRomanization = !settings.showRomanization; echoSystem.haptic('selection')"
              >
                音
              </button>
              <button
                v-if="ui.nowPlayingMode === 'lyrics' && player.lyrics.hasTranslation"
                type="button"
                class="np-circle-btn np-glass-chip am-tap"
                :class="{ '!bg-white/30 !text-white': settings.showTranslation }"
                aria-label="Toggle translation"
                @click="settings.showTranslation = !settings.showTranslation; echoSystem.haptic('selection')"
              >
                <Icon :icon="iconLanguage" class="w-5 h-5" />
              </button>
              <button
                v-if="ui.nowPlayingMode === 'lyrics'"
                type="button"
                class="np-circle-btn np-glass-chip am-tap text-[13px] font-bold"
                :class="{ '!bg-white/30 !text-white': settings.lyricsToTraditional }"
                :aria-label="t('np.lyricsToTraditional')"
                :aria-pressed="settings.lyricsToTraditional"
                data-np-traditional-btn
                @click="settings.lyricsToTraditional = !settings.lyricsToTraditional; echoSystem.haptic('selection')"
              >
                繁
              </button>
              <button
                v-if="plugins.hasLandscapeCapability && plugins.isPlayerShortcutVisible('melune-folia')"
                type="button"
                class="np-circle-btn np-glass-chip am-tap"
                :aria-label="t('np.enterLandscape')"
                data-enter-landscape-btn
                @click="enterLandscapeMode"
              >
                <Icon :icon="iconDeviceMobileRotated" class="w-4.5 h-4.5" />
              </button>
              <button
                type="button"
                class="np-circle-btn np-glass-chip am-tap"
                aria-label="More options"
                @click="ui.openSongActions(player.currentSong)"
              >
                <Icon :icon="iconDots" class="w-5 h-5" />
              </button>
            </div>
          </div>

          <!-- PERSISTENT LAYER 1: COVER STAGE -->
          <div
            class="np-pane np-pane-cover np-cover-stage"
            :class="{ 'is-active': ui.nowPlayingMode === 'cover' }"
            @touchstart.passive="onCoverTouchStart"
            @touchmove.passive="onCoverTouchMove"
            @touchend.passive="onCoverTouchEnd"
            @touchcancel.passive="onCoverTouchCancel"
          >
            <div ref="artworkWrapRef" class="np-artwork-wrap">
              <div ref="coverSlotRef" class="np-artwork-slot" aria-hidden="true" />
            </div>

            <button
              v-if="weakNetworkPill"
              type="button"
              data-nowplaying-network-pill
              class="mx-auto mt-1 mb-0.5 px-3 h-7 rounded-full np-glass-chip text-[11.5px] font-semibold text-white/92 inline-flex items-center gap-1.5 border-0 am-tap shrink-0"
              @click.stop="weakNetworkPill.canRetry ? player.retryCurrentPlayback() : undefined"
            >
              <Icon
                :icon="iconRefresh"
                class="w-3.5 h-3.5 shrink-0"
                :class="{ 'animate-spin': !weakNetworkPill.canRetry }"
              />
              <span>{{ weakNetworkPill.text }}</span>
            </button>

            <button
              v-if="settings.showCoverLyricsPreview"
              type="button"
              class="np-cover-lyrics am-tap"
              :class="[
                `is-size-${settings.coverLyricsFontSize}`,
                { 'is-empty': !coverLyricsPreview },
              ]"
              :disabled="!coverLyricsPreview"
              data-np-cover-lyrics
              @click.stop="coverLyricsPreview && toggleMode('lyrics')"
            >
              <div
                class="np-cover-lyrics-line leading-snug truncate transition-colors duration-300"
                :class="[
                  settings.coverLyricsFontSize === 'xlarge'
                    ? 'text-[19.5px]'
                    : settings.coverLyricsFontSize === 'standard'
                      ? 'text-[15.5px]'
                      : 'text-[17.5px]',
                  coverLyricsPreview?.isIntro ? 'is-intro font-medium' : 'font-semibold',
                ]"
              >
                {{ coverLyricsPreview?.current || '\u00A0' }}
              </div>
              <div
                class="np-cover-lyrics-sub leading-snug truncate mt-0.5"
                :class="
                  settings.coverLyricsFontSize === 'xlarge'
                    ? 'text-[15.5px]'
                    : settings.coverLyricsFontSize === 'standard'
                      ? 'text-[13px]'
                      : 'text-[14px]'
                "
              >
                {{ coverLyricsPreview?.next || '\u00A0' }}
              </div>
            </button>

            <!-- Apple-Music-style meta row: title/artist left, favorite + more
                 circular translucent buttons right (play mode lives on the
                 transport flanks below). -->
            <div class="np-meta-row">
              <div class="min-w-0 flex-1 pr-3">
                <div class="title-badge-row text-white" data-title-badge-row="cover">
                  <h1 class="title-badge-row__title text-[20px] font-bold text-white tracking-tight leading-snug m-0">
                    <MarqueeTitle :text="player.currentDisplayTitle" data-np-title-marquee />
                  </h1>
                  <DolbyAtmosBadge v-if="currentIsAtmos" class="shrink-0" data-np-title-atmos-badge />
                  <HrBadge
                    v-if="currentTitleBadge"
                    class="shrink-0"
                    :kind="currentTitleBadge"
                    :data-np-title-hr-badge="currentTitleBadge === 'hr' ? '' : undefined"
                    :data-np-title-hifi-badge="currentTitleBadge === 'hifi' ? '' : undefined"
                    data-np-title-quality-badge
                  />
                  <TitleMarkerBadges :song="player.currentSong" />
                </div>
                <button
                  type="button"
                  class="mt-0.5 max-w-full inline-flex items-center gap-0.5 bg-transparent border-0 p-0 text-[17px] text-white/60 active:text-white transition-colors text-left"
                  @click.stop="openCurrentArtist"
                >
                  <span class="truncate">{{ player.currentDisplayArtist }}</span>
                </button>
                <div v-if="metaBadgesVisible" class="mt-1.5 text-white/85" data-np-meta-badges>
                  <AudioBadges :spec="currentBadgeSpec" :song="player.currentSong" hide-hi-res hide-atmos hide-markers />
                </div>
                <div
                  v-if="currentSpecLabel && !(immersiveCover && ui.nowPlayingMode === 'cover')"
                  class="mt-1 text-[12px] font-medium text-white/60 tabular-nums"
                  data-np-meta-line
                >
                  <button
                    type="button"
                    class="bg-transparent border-0 p-0 text-inherit font-inherit am-tap tabular-nums"
                    data-np-spec-label
                    aria-label="切換音質"
                    @click.stop="onSpecLabelTap"
                  >
                    {{ currentSpecLabel }}
                  </button>
                </div>
              </div>
              <div class="flex items-center gap-2 shrink-0 pt-1">
                <button
                  type="button"
                  class="np-circle-btn np-glass-chip am-tap"
                  :aria-label="t('player.favoriteAdd')"
                  @click="handleFavoriteButtonClick"
                >
                  <Icon
                    :icon="player.isCurrentFavorite ? iconHeartFilled : iconHeart"
                    class="w-7 h-7 transition-transform duration-200"
                    :class="[
                      player.isCurrentFavorite ? 'text-[#ff375f] scale-108' : 'text-white/95',
                      heartPopAnim ? 'is-heart-pop' : '',
                    ]"
                  />
                </button>
                <button
                  type="button"
                  class="np-circle-btn np-glass-chip am-tap"
                  :aria-label="t('player.moreOptions')"
                  @click="ui.openSongActions(player.currentSong)"
                >
                  <Icon :icon="iconDots" class="w-7 h-7 text-white/95" />
                </button>
              </div>
            </div>
          </div>

          <!-- PERSISTENT LAYER 2: 120HZ CANVAS ZERO-FLICKER LYRICS (constant height, zero reflow!) -->
          <div
            class="np-pane np-pane-detail np-pane-lyrics"
            :class="{ 'is-active': ui.nowPlayingMode === 'lyrics' }"
          >
            <KrcLyricsView
              :active="ui.nowPlayingOpen && !isLandscape && ui.nowPlayingMode === 'lyrics'"
              @user-scroll="onLyricsUserScroll"
              @tap-blank="onLyricsTapBlank"
              @line-seek="scheduleLyricsAutoHide"
            />
          </div>

          <!-- PERSISTENT LAYER 3: WINDOWED UP NEXT QUEUE -->
          <div
            class="np-pane np-pane-detail np-pane-queue flex flex-col px-6 pt-[72px]"
            :class="{ 'is-active': ui.nowPlayingMode === 'queue' }"
          >
            <div class="flex items-center justify-between gap-2 mb-3 shrink-0">
              <div class="min-w-0">
                <h2 class="text-[17px] font-bold text-white">{{ t('np.upNext') }}</h2>
                <p class="text-[12px] text-white/55 truncate">
                  {{ t('np.queueMeta', { count: player.queue.length, mode: playModeLabel }) }}
                </p>
              </div>
              <div class="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  class="np-glass-chip px-3 py-1.5 rounded-full text-white text-[12px] font-medium flex items-center gap-1.5 am-tap"
                  @click="player.cyclePlayMode()"
                >
                  <Icon :icon="playModeIcon" class="w-4 h-4" />
                  <span>{{ playModeLabel }}</span>
                </button>
                <button
                  type="button"
                  class="np-glass-chip w-8 h-8 rounded-full text-white/80 flex items-center justify-center am-tap"
                  :aria-label="t('np.clearQueue')"
                  @click="handleClearQueue"
                >
                  <Icon :icon="iconTrash" class="w-4 h-4" />
                </button>
              </div>
            </div>

            <QueueRulesPanel class="mb-3 shrink-0 text-white" />

            <div
              ref="queueScrollRef"
              class="flex-1 am-scroll -mx-2 px-2 space-y-1"
              :class="{ 'is-queue-committing': queueCommitting }"
            >
              <button
                v-if="queueWindow.hasPrev"
                type="button"
                class="w-full py-2 mb-1 rounded-xl bg-white/10 text-white/80 text-[12px] font-semibold border-0 am-tap"
                @click="expandQueuePrev"
              >
                ↑ {{ t('common.loadMore') }} ({{ queueWindow.prevCount }})
              </button>

              <div
                v-for="row in visibleQueueItems"
                :key="row.item.id || `${row.item.hash}-${row.index}`"
                :ref="(el) => setQueueRowEl(row.index, el)"
                class="np-queue-row flex items-center p-2 rounded-xl select-none"
                :class="[
                  row.index === player.currentIndex ? 'bg-white/18' : 'active:bg-white/10',
                  row.index === draggingQueueIndex ? 'is-dragging bg-white/24 shadow-lg' : '',
                ]"
                @touchstart.passive="onQueueRowTouchStart($event, row.index)"
                @contextmenu.prevent
                @click="handleQueueRowClick(row.index)"
              >
                <div class="w-11 h-11 rounded-[9px] overflow-hidden shrink-0 bg-white/10">
                  <img
                    v-if="visibleCoverUrl(row.item)"
                    :src="visibleCoverUrl(row.item)"
                    loading="lazy"
                    decoding="async"
                    class="w-full h-full object-cover pointer-events-none"
                    alt=""
                  />
                </div>
                <div class="min-w-0 flex-1 ml-2.5 mr-1">
                  <div
                    class="text-[15px] font-medium truncate"
                    :class="row.index === player.currentIndex ? 'text-white' : 'text-white/90'"
                  >
                    {{ player.displayTextOf(row.item.title) }}
                  </div>
                  <div class="text-[13px] text-white/55 truncate">
                    {{ player.displayTextOf(row.item.artist) }}
                    <span
                      v-if="row.item.queueInsert"
                      class="ml-1 px-1.5 py-px rounded-full bg-white/16 text-white/85 text-[10px] font-semibold align-middle"
                    >{{ t('np.insertBadge') }}</span>
                  </div>
                </div>
                <button
                  v-if="row.index !== player.currentIndex && row.index !== player.currentIndex + 1"
                  type="button"
                  class="w-8 h-8 rounded-full flex items-center justify-center text-white/65 bg-transparent border-0 am-tap shrink-0"
                  :aria-label="t('np.pinNext')"
                  @click.stop="player.moveQueueItemNext(row.index)"
                >
                  <Icon :icon="iconPlayerTrackNext" class="w-4 h-4" />
                </button>
                <button
                  type="button"
                  class="w-8 h-8 rounded-full flex items-center justify-center text-white/50 bg-transparent border-0 am-tap shrink-0"
                  aria-label="Remove"
                  @click.stop="player.removeFromQueue(row.index)"
                >
                  <Icon :icon="iconX" class="w-4 h-4" />
                </button>
                <button
                  type="button"
                  class="np-drag-handle w-9 h-10 -mr-1 rounded-xl flex items-center justify-center text-white/55 bg-transparent border-0 shrink-0"
                  :aria-label="t('player.dragReorder')"
                  data-queue-drag-handle
                  @touchstart.stop.prevent="onQueueGripTouchStart($event, row.index)"
                  @mousedown.stop.prevent="onQueueGripMouseDown($event, row.index)"
                  @click.stop.prevent
                >
                  <Icon :icon="iconGripVertical" class="w-4.5 h-4.5 pointer-events-none" />
                </button>
              </div>

              <button
                v-if="queueWindow.hasNext"
                type="button"
                class="w-full py-2 mt-1 rounded-xl bg-white/10 text-white/80 text-[12px] font-semibold border-0 am-tap"
                @click="expandQueueNext"
              >
                ↓ {{ t('common.loadMore') }} ({{ queueWindow.nextCount }})
              </button>
            </div>
          </div>
        </div>

        <!-- Pure-GPU Floating Overlay Scrubber & Transport Controls (ZERO layout reflow!) -->
        <div
          class="np-controls"
          :class="{
            'is-immersive-hidden': isLyricsImmersive || immersiveHudHidden,
            'is-lyrics-backdrop': ui.nowPlayingMode === 'lyrics',
          }"
          data-np-controls
        >
          <SpectrumBars
            v-if="settings.spectrumBarsEnabled"
            class="mb-1"
            :active="ui.nowPlayingOpen && !isLyricsImmersive && !immersiveHudHidden"
          />
          <div class="px-1">
            <div
              class="scrub-hit"
              @pointerdown="onScrubPointerDown"
              @pointermove="onScrubPointerMove"
              @pointerup="finishScrub($event, true)"
              @pointercancel="finishScrub($event, false)"
            >
              <div class="scrub-track" :class="{ 'is-scrubbing': scrubbing }">
                <div v-if="climaxBarStyle" class="scrub-climax" :style="climaxBarStyle" />
                <div class="scrub-fill" :style="{ width: `${progressRatio * 100}%` }" />
              </div>
            </div>
            <div
              class="flex items-center justify-between text-[12px] font-medium tabular-nums mt-0.5 transition-colors gap-2"
              :class="scrubbing ? 'text-white' : 'text-white/58'"
            >
              <span>{{ fmtTime(displayElapsedMs) }}</span>
              <div class="flex items-center justify-center gap-1.5 min-w-0">
                <button
                  v-if="player.specialSourceTag"
                  type="button"
                  class="px-2.5 py-0.5 rounded-[7px] bg-white/15 text-white/92 text-[10.5px] font-semibold tracking-wide border-0 inline-flex items-center gap-1 truncate am-tap"
                  data-np-special-tag-pill
                  @click.stop="openAudioEffectSheet"
                >
                  <Icon :icon="iconAdjustments" class="w-3 h-3 shrink-0 opacity-85" />
                  <span class="truncate">{{ player.specialSourceTag }}</span>
                </button>
                <button
                  v-if="
                    immersiveCover &&
                    ui.nowPlayingMode === 'cover' &&
                    currentSpecLabel &&
                    !player.specialSourceTag
                  "
                  type="button"
                  class="np-spec-pill am-tap"
                  data-np-spec-pill
                  aria-label="切換音質"
                  @click.stop="onSpecLabelTap"
                >
                  <span class="tabular-nums">{{ currentSpecLabel }}</span>
                </button>
                <span
                  v-if="
                    player.activeSongEffectId !== 'off' ||
                    player.songEffectSwitching ||
                    (plugins.hasKaraokeCapability && (plugins.karaokeState?.enabled || plugins.karaokeState?.switching))
                  "
                  class="px-2 py-0.5 rounded-[6px] bg-white/22 text-white text-[10px] font-semibold tracking-wide inline-flex items-center gap-0.5 shrink-0 pointer-events-none select-none"
                  data-karaoke-status-pill
                >
                  <Icon :icon="iconMicrophone2" class="w-2.5 h-2.5 shrink-0" />
                  <span>
                    {{
                      player.songEffectSwitching || plugins.karaokeState?.switching
                        ? t('karaoke.switching')
                        : player.activeSongEffectLabel ||
                          plugins.karaokeState?.effectLabel ||
                          plugins.karaokeState?.modeLabel ||
                          t('karaoke.modeInstrumental')
                    }}
                  </span>
                </span>
                <button
                  v-if="showChorusJump"
                  type="button"
                  class="px-2 py-0.5 rounded-[6px] bg-white/18 text-white/95 text-[10px] font-semibold tracking-wide border-0 inline-flex items-center gap-0.5 am-tap shrink-0"
                  @click.stop="jumpToChorus"
                >
                  <Icon :icon="iconSparkles" class="w-2.5 h-2.5" />
                  <span>{{ t('np.chorusJump') }}</span>
                </button>
              </div>
              <span>-{{ fmtTime(displayRemainingMs) }}</span>
            </div>
          </div>

          <!-- Apple-Music-style transport: shuffle / previous / play / next / repeat -->
          <div class="np-transport">
            <button
              type="button"
              class="np-mode-btn np-transport-btn am-tap"
              :class="{ 'is-on': player.playMode === 'shuffle' }"
              :aria-label="t('np.mode.shuffle')"
              :aria-pressed="player.playMode === 'shuffle'"
              data-np-shuffle-btn
              @click="toggleShuffleMode"
            >
              <Icon :icon="iconArrowsShuffle" class="w-[22px] h-[22px]" />
            </button>
            <button
              type="button"
              class="np-skip-btn np-transport-btn np-skip-prev"
              :aria-label="t('player.previous')"
              @click="player.previous(); scheduleLyricsAutoHide()"
            >
              <Icon :icon="iconPlayerTrackPrevFilled" class="w-9 h-9" />
            </button>
            <button
              type="button"
              class="np-play-btn np-transport-btn"
              :aria-label="player.isPlaying ? t('player.pause') : t('common.play')"
              data-np-play-btn
              @pointerdown="onPlayPointerDown"
              @pointerup="onPlayPointerUp"
              @pointercancel="onPlayPointerUp"
              @pointerleave="onPlayPointerUp"
              @click="onPlayClick"
            >
              <Transition name="np-play-swap" mode="out-in">
                <Icon
                  :key="player.isPlaying ? 'pause' : 'play'"
                  :icon="player.isPlaying ? iconPlayerPauseFilled : iconPlayerPlayFilled"
                  class="w-[38px] h-[38px]"
                />
              </Transition>
            </button>
            <button
              type="button"
              class="np-skip-btn np-transport-btn np-skip-next"
              :aria-label="t('player.next')"
              @click="player.next(); scheduleLyricsAutoHide()"
            >
              <Icon :icon="iconPlayerTrackNextFilled" class="w-9 h-9" />
            </button>
            <button
              type="button"
              class="np-mode-btn np-transport-btn am-tap"
              :class="{ 'is-on': player.playMode === 'repeat-one' }"
              :aria-label="t('np.mode.repeatOne')"
              :aria-pressed="player.playMode === 'repeat-one'"
              data-np-repeat-btn
              @click="toggleRepeatMode"
            >
              <Icon
                :icon="player.playMode === 'repeat-one' ? iconRepeatOnce : iconRepeat"
                class="w-[22px] h-[22px]"
              />
            </button>
          </div>

          <!-- Realtime single-line lyric (immersive cover only; fixed
               height so meta/controls never jump when lyrics load) -->
          <button
            v-if="immersiveCover && ui.nowPlayingMode === 'cover'"
            type="button"
            class="np-live-lyric am-tap"
            :disabled="!liveLyricLine"
            :aria-label="t('np.lyrics')"
            data-np-live-lyric
            @click="toggleMode('lyrics')"
          >
            <span v-if="liveLyricLine?.words" class="np-live-lyric-text">
              <span
                v-for="(word, wi) in liveLyricLine.words"
                :key="wi"
                :class="word.sung ? 'is-sung' : 'is-upcoming'"
              >{{ word.text }}</span>
            </span>
            <span v-else-if="liveLyricLine" class="np-live-lyric-text is-sung">{{ liveLyricLine.text }}</span>
            <span
              v-if="liveLyricLine?.romanization"
              class="np-live-lyric-sub"
              data-np-live-lyric-romanization
            >{{ liveLyricLine.romanization }}</span>
            <span
              v-if="liveLyricLine?.translation"
              class="np-live-lyric-sub"
              data-np-live-lyric-translation
            >{{ liveLyricLine.translation }}</span>
          </button>

          <!-- Clean Monochrome Footer Tools + Plugin Footer Actions (max 2) -->
          <div class="np-footer-bar">
            <button
              type="button"
              class="np-tool-btn am-tap"
              :class="{ 'is-on': ui.nowPlayingMode === 'lyrics' }"
              aria-label="Lyrics"
              @click="toggleMode('lyrics')"
            >
              <Icon :icon="iconMessageQuote" class="w-6 h-6" />
            </button>

            <button
              type="button"
              class="np-tool-btn am-tap"
              :aria-label="t('np.comments')"
              @click="ui.openSongComments(player.currentSong, 'comments')"
            >
              <Icon :icon="iconMessageCircle" class="w-6 h-6" />
            </button>

            <button
              v-if="plugins.hasDeviceConnectCapability"
              type="button"
              class="np-tool-btn relative am-tap"
              :class="{ 'is-on': ui.connectSheetOpen, 'text-white': connect.hasLivePeers && !ui.connectSheetOpen }"
              :aria-label="t('player.relay')"
              data-np-connect-btn
              @click="ui.openConnectSheet()"
            >
              <Icon :icon="iconDevices" class="w-6 h-6" />
              <span
                v-if="connect.hasLivePeers"
                class="absolute top-1.5 right-1.5 w-2 h-2 rounded-full bg-[#34c759] ring-1 ring-black/35"
              />
            </button>

            <button
              v-for="act in plugins.playerFooterActions"
              :key="`${act.pluginId}:${act.id}`"
              type="button"
              class="np-tool-btn relative am-tap"
              :aria-label="act.label"
              data-plugin-footer-action
              :data-plugin-id="act.pluginId"
              :data-unblock-quick-btn="act.pluginId === 'melune-smart-unblock' ? '' : undefined"
              @click="onTapPluginFooterAction(act)"
            >
              <Icon :icon="pluginFooterIconFor(act.icon)" class="w-6 h-6" />
              <span
                v-if="act.active"
                class="absolute bottom-0.5 w-1 h-1 rounded-full bg-white"
              />
            </button>

            <button
              type="button"
              class="np-tool-btn am-tap"
              :class="{ 'is-on': ui.nowPlayingMode === 'queue' }"
              aria-label="Up Next"
              @click="toggleMode('queue')"
            >
              <Icon :icon="iconPlaylist" class="w-6 h-6" />
            </button>
          </div>
        </div>
        </div>

        <!-- ==================== TABLET LANDSCAPE APPLE MUSIC DUAL-COLUMN STAGE ==================== -->
        <div v-else class="np-tablet-split" data-tablet-split-stage>
          <!-- Top Dismiss Handle & Optional Folia Shortcuts -->
          <div
            class="np-handle-area"
            @click="ui.nowPlayingOpen = false"
            @touchstart.passive="onHandleTouchStart"
            @touchmove.passive="onHandleTouchMove"
            @touchend.passive="onHandleTouchEnd"
          >
            <button
              v-if="plugins.hasPortraitCoverWall && plugins.isPlayerShortcutVisible('melune-folia')"
              type="button"
              class="np-portrait-wall-trigger np-glass-chip am-tap"
              :aria-label="t('player.portraitCover')"
              @click.stop="ui.openPortraitCoverWall('queue')"
            >
              <Icon :icon="iconLayoutGrid" class="w-4 h-4 text-white/92" />
            </button>
            <button
              v-if="plugins.hasLandscapeCapability && plugins.isPlayerShortcutVisible('melune-folia')"
              type="button"
              class="np-landscape-trigger np-glass-chip am-tap"
              :aria-label="t('np.enterLandscape')"
              data-enter-landscape-btn
              @click.stop="enterLandscapeMode"
            >
              <Icon :icon="iconDeviceMobileRotated" class="w-4 h-4 text-white/92" />
            </button>
          </div>

          <div class="np-tablet-body">
            <!-- LEFT COLUMN: Artwork + Track Meta + Scrubber + Transport + Actions -->
            <div class="np-tablet-left">
              <!-- Intrinsic 1:1 Cover Artwork (Chromium 80+ safe padding-top square, zero aspect-ratio) -->
              <div class="np-tablet-art-shell" @click="onTabletCoverTap">
                <div class="np-tablet-art-box">
                  <img
                    v-if="displayedCoverUrl"
                    :src="displayedCoverUrl"
                    decoding="async"
                    alt=""
                    aria-hidden="true"
                    class="art-layer art-blur-fill w-full h-full"
                    data-np-tablet-art-blur-fill
                  />
                  <img
                    v-if="displayedCoverUrl"
                    :src="displayedCoverUrl"
                    decoding="async"
                    :alt="player.currentDisplayTitle"
                    class="art-layer w-full h-full object-contain"
                  />
                  <div
                    v-else
                    class="art-layer w-full h-full flex items-center justify-center bg-white/10 text-white/40"
                  >
                    <Icon :icon="iconMusic" class="w-16 h-16" />
                  </div>
                  <MotionCover
                    v-if="motionCoverSrc"
                    :src="motionCoverSrc"
                    :active="ui.nowPlayingOpen && player.isPlaying"
                    label="np-tablet"
                    :priority="MOTION_COVER_PRIORITY.nowPlaying"
                  />
                  <Transition name="heart-pop">
                    <div v-if="heartBurst" class="heart-burst-overlay">
                      <Icon :icon="iconHeartFilled" class="w-16 h-16 text-[#ff375f] drop-shadow-2xl" />
                    </div>
                  </Transition>
                </div>
              </div>

              <!-- Optional Weak-Network Pill -->
              <button
                v-if="weakNetworkPill"
                type="button"
                class="mx-auto px-3 h-7 rounded-full np-glass-chip text-[11.5px] font-semibold text-white/92 inline-flex items-center gap-1.5 border-0 am-tap"
                @click.stop="weakNetworkPill.canRetry ? player.retryCurrentPlayback() : undefined"
              >
                <Icon
                  :icon="iconRefresh"
                  class="w-3.5 h-3.5 shrink-0"
                  :class="{ 'animate-spin': !weakNetworkPill.canRetry }"
                />
                <span>{{ weakNetworkPill.text }}</span>
              </button>

              <!-- Title / Artist / Quick Buttons -->
              <div class="flex items-center justify-between gap-2">
                <div class="min-w-0 flex-1">
                  <div class="title-badge-row text-white" data-title-badge-row="tablet">
                    <h1 class="title-badge-row__title text-[20px] font-bold text-white tracking-tight leading-snug m-0">
                      <MarqueeTitle :text="player.currentDisplayTitle" data-np-tablet-title-marquee />
                    </h1>
                    <DolbyAtmosBadge v-if="currentIsAtmos" class="shrink-0" data-np-title-atmos-badge />
                    <HrBadge
                      v-if="currentTitleBadge"
                      class="shrink-0"
                      :kind="currentTitleBadge"
                      :data-np-title-hr-badge="currentTitleBadge === 'hr' ? '' : undefined"
                      :data-np-title-hifi-badge="currentTitleBadge === 'hifi' ? '' : undefined"
                      data-np-title-quality-badge
                    />
                    <TitleMarkerBadges :song="player.currentSong" />
                  </div>
                  <button
                    type="button"
                    class="mt-0.5 max-w-full inline-flex items-center gap-0.5 bg-transparent border-0 p-0 text-[15px] text-white/70 active:text-white transition-colors text-left"
                    @click.stop="openCurrentArtist"
                  >
                    <span class="truncate">{{ player.currentDisplayArtist }}</span>
                  </button>
                </div>
                <div class="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    class="np-circle-btn np-glass-chip am-tap"
                    :class="player.playMode !== 'sequence' ? 'am-accent-text' : 'text-white/90'"
                    :aria-label="playModeLabel"
                    @click.stop="handlePortraitCyclePlayMode"
                  >
                    <Icon :icon="playModeIcon" class="w-[18px] h-[18px]" />
                  </button>
                  <button
                    type="button"
                    class="np-circle-btn np-glass-chip am-tap"
                    :aria-label="t('player.favoriteAdd')"
                    @click="handleFavoriteButtonClick"
                  >
                    <Icon
                      :icon="player.isCurrentFavorite ? iconHeartFilled : iconHeart"
                      class="w-[20px] h-[20px]"
                      :class="[
                        player.isCurrentFavorite ? 'text-[#ff375f]' : 'text-white/95',
                        heartPopAnim ? 'is-heart-pop' : '',
                      ]"
                    />
                  </button>
                  <button
                    type="button"
                    class="np-circle-btn np-glass-chip am-tap"
                    :aria-label="t('player.moreOptions')"
                    @click="ui.openSongActions(player.currentSong)"
                  >
                    <Icon :icon="iconDots" class="w-[20px] h-[20px] text-white/95" />
                  </button>
                </div>
              </div>

              <div v-if="metaBadgesVisible" class="text-white/85" data-np-tablet-badges>
                <AudioBadges :spec="currentBadgeSpec" :song="player.currentSong" hide-hi-res hide-atmos hide-markers />
              </div>
              <button
                v-if="currentSpecLabel"
                type="button"
                class="bg-transparent border-0 p-0 text-left text-[12px] font-medium text-white/60 tabular-nums am-tap"
                data-np-tablet-spec-label
                aria-label="切換音質"
                @click.stop="onSpecLabelTap"
              >
                {{ currentSpecLabel }}
              </button>

              <SpectrumBars
                v-if="settings.spectrumBarsEnabled"
                :active="ui.nowPlayingOpen"
                :max-height-px="32"
              />

              <!-- Scrubber -->
              <div class="w-full">
                <div
                  class="scrub-hit"
                  @pointerdown="onScrubPointerDown"
                  @pointermove="onScrubPointerMove"
                  @pointerup="finishScrub($event, true)"
                  @pointercancel="finishScrub($event, false)"
                >
                  <div class="scrub-track" :class="{ 'is-scrubbing': scrubbing }">
                    <div v-if="climaxBarStyle" class="scrub-climax" :style="climaxBarStyle" />
                    <div class="scrub-fill" :style="{ width: `${progressRatio * 100}%` }" />
                  </div>
                </div>
                <div
                  class="flex items-center justify-between text-[11px] font-medium tabular-nums mt-0.5 gap-2"
                  :class="scrubbing ? 'text-white' : 'text-white/58'"
                >
                  <span>{{ fmtTime(displayElapsedMs) }}</span>
                  <div class="flex items-center justify-center gap-1.5 min-w-0">
                    <button
                      v-if="player.specialSourceTag"
                      type="button"
                      class="px-2 py-0.5 rounded-[6px] bg-white/14 text-white/90 text-[10px] font-semibold tracking-wide border-0 inline-flex items-center gap-1 truncate am-tap"
                      data-np-tablet-special-tag-pill
                      @click.stop="openAudioEffectSheet"
                    >
                      <span class="truncate">{{ player.specialSourceTag }}</span>
                    </button>
                    <button
                      v-if="showChorusJump"
                      type="button"
                      class="px-2 py-0.5 rounded-[6px] bg-white/18 text-white/95 text-[10px] font-semibold tracking-wide border-0 inline-flex items-center gap-0.5 am-tap shrink-0"
                      @click.stop="jumpToChorus"
                    >
                      <Icon :icon="iconSparkles" class="w-2.5 h-2.5" />
                      <span>{{ t('np.chorusJump') }}</span>
                    </button>
                  </div>
                  <span>-{{ fmtTime(displayRemainingMs) }}</span>
                </div>
              </div>

              <!-- Transport Controls -->
              <div class="np-transport">
                <button type="button" class="np-skip-btn np-transport-btn np-skip-prev" :aria-label="t('player.previous')" @click="player.previous()">
                  <Icon :icon="iconPlayerTrackPrevFilled" class="w-8 h-8" />
                </button>
                <button
                  type="button"
                  class="np-play-btn np-transport-btn"
                  :aria-label="player.isPlaying ? t('player.pause') : t('common.play')"
                  @click="player.togglePlay()"
                >
                  <Transition name="np-play-swap" mode="out-in">
                    <Icon
                      :key="player.isPlaying ? 'pause' : 'play'"
                      :icon="player.isPlaying ? iconPlayerPauseFilled : iconPlayerPlayFilled"
                      class="w-11 h-11"
                    />
                  </Transition>
                </button>
                <button type="button" class="np-skip-btn np-transport-btn np-skip-next" :aria-label="t('player.next')" @click="player.next()">
                  <Icon :icon="iconPlayerTrackNextFilled" class="w-8 h-8" />
                </button>
              </div>

              <!-- Tablet Footer Tools (Right column owns Lyrics/Queue switcher — zero duplicate buttons!) -->
              <div class="np-footer-bar">
                <button
                  type="button"
                  class="np-tool-btn am-tap"
                  :aria-label="t('np.comments')"
                  @click="ui.openSongComments(player.currentSong, 'comments')"
                >
                  <Icon :icon="iconMessageCircle" class="w-5.5 h-5.5" />
                </button>
                <button
                  type="button"
                  class="np-tool-btn relative am-tap"
                  :aria-label="t('audio.sheetTitle')"
                  @click="openAudioEffectSheet"
                >
                  <Icon :icon="iconAdjustments" class="w-5.5 h-5.5" />
                </button>
                <button
                  v-if="plugins.hasDeviceConnectCapability"
                  type="button"
                  class="np-tool-btn relative am-tap"
                  :class="{ 'is-on': ui.connectSheetOpen, 'text-white': connect.hasLivePeers && !ui.connectSheetOpen }"
                  :aria-label="t('player.relay')"
                  @click="ui.openConnectSheet()"
                >
                  <Icon :icon="iconDevices" class="w-5.5 h-5.5" />
                  <span
                    v-if="connect.hasLivePeers"
                    class="absolute top-1.5 right-1.5 w-2 h-2 rounded-full bg-[#34c759] ring-1 ring-black/35"
                  />
                </button>
                <button
                  v-for="act in plugins.playerFooterActions"
                  :key="`tab-${act.pluginId}:${act.id}`"
                  type="button"
                  class="np-tool-btn relative am-tap"
                  :aria-label="act.label"
                  @click="onTapPluginFooterAction(act)"
                >
                  <Icon :icon="pluginFooterIconFor(act.icon)" class="w-5.5 h-5.5" />
                  <span v-if="act.active" class="absolute bottom-0.5 w-1 h-1 rounded-full bg-white" />
                </button>
              </div>
            </div>

            <!-- RIGHT COLUMN: Persistent Live 120Hz Lyrics / Up Next Queue Stage -->
            <div class="np-tablet-right">
              <div class="flex items-center justify-between gap-3 px-4 pt-3 pb-2 shrink-0">
                <div class="inline-flex items-center gap-1 p-1 rounded-full bg-white/12 border border-white/14">
                  <button
                    type="button"
                    class="h-7.5 px-3.5 rounded-full text-[12.5px] font-semibold border-0 transition-colors am-tap"
                    :class="tabletRightTab === 'lyrics' ? 'bg-white text-[#101420] shadow-xs' : 'bg-transparent text-white/75'"
                    @click="echoSystem.haptic('selection'); tabletRightTab = 'lyrics'"
                  >
                    {{ t('np.lyrics') }}
                  </button>
                  <button
                    type="button"
                    class="h-7.5 px-3.5 rounded-full text-[12.5px] font-semibold border-0 transition-colors am-tap"
                    :class="tabletRightTab === 'queue' ? 'bg-white text-[#101420] shadow-xs' : 'bg-transparent text-white/75'"
                    @click="echoSystem.haptic('selection'); tabletRightTab = 'queue'"
                  >
                    {{ t('np.upNext') }} ({{ player.queue.length }})
                  </button>
                </div>

                <div class="flex items-center gap-1.5 shrink-0">
                  <button
                    v-if="player.sleepTimerBadge"
                    type="button"
                    class="h-7.5 px-2.5 rounded-full np-glass-chip text-[11px] font-semibold text-white/92 inline-flex items-center gap-1 am-tap"
                    @click="ui.openSongActions(player.currentSong)"
                  >
                    <Icon :icon="iconMoon" class="w-3.5 h-3.5" />
                    <span class="tabular-nums">{{ player.sleepTimerBadge }}</span>
                  </button>
                  <template v-if="tabletRightTab === 'lyrics'">
                    <button
                      type="button"
                      class="np-circle-btn np-glass-chip am-tap"
                      :aria-label="t('song.poster')"
                      @click="ui.lyricPosterSong = player.currentSong"
                    >
                      <Icon :icon="iconPhoto" class="w-4.5 h-4.5" />
                    </button>
                    <button
                      v-if="player.lyrics.hasRomanization"
                      type="button"
                      class="np-circle-btn np-glass-chip am-tap text-[12px] font-bold"
                      :class="{ '!bg-white/30 !text-white': settings.showRomanization }"
                      :aria-label="t('player.toggleRomanization')"
                      @click="settings.showRomanization = !settings.showRomanization; echoSystem.haptic('selection')"
                    >
                      音
                    </button>
                    <button
                      v-if="player.lyrics.hasTranslation"
                      type="button"
                      class="np-circle-btn np-glass-chip am-tap"
                      :class="{ '!bg-white/30 !text-white': settings.showTranslation }"
                      aria-label="Toggle translation"
                      @click="settings.showTranslation = !settings.showTranslation; echoSystem.haptic('selection')"
                    >
                      <Icon :icon="iconLanguage" class="w-4.5 h-4.5" />
                    </button>
                    <button
                      type="button"
                      class="np-circle-btn np-glass-chip am-tap text-[12px] font-bold"
                      :class="{ '!bg-white/30 !text-white': settings.lyricsToTraditional }"
                      :aria-label="t('np.lyricsToTraditional')"
                      :aria-pressed="settings.lyricsToTraditional"
                      data-np-traditional-btn
                      @click="settings.lyricsToTraditional = !settings.lyricsToTraditional; echoSystem.haptic('selection')"
                    >
                      繁
                    </button>
                  </template>
                  <template v-else>
                    <button
                      type="button"
                      class="np-glass-chip px-3 py-1.5 rounded-full text-white text-[12px] font-medium flex items-center gap-1.5 am-tap"
                      @click="player.cyclePlayMode()"
                    >
                      <Icon :icon="playModeIcon" class="w-4 h-4" />
                      <span>{{ playModeLabel }}</span>
                    </button>
                    <button
                      type="button"
                      class="np-glass-chip w-8 h-8 rounded-full text-white/80 flex items-center justify-center am-tap"
                      :aria-label="t('np.clearQueue')"
                      @click="handleClearQueue"
                    >
                      <Icon :icon="iconTrash" class="w-4 h-4" />
                    </button>
                  </template>
                </div>
              </div>

              <div class="flex-1 min-h-0 relative overflow-hidden">
                <KrcLyricsView
                  v-if="tabletRightTab === 'lyrics'"
                  :active="ui.nowPlayingOpen && !isLandscape && isTabletLandscapeSplit && tabletRightTab === 'lyrics'"
                />

                <div v-else class="h-full am-scroll px-4 pb-4 space-y-1">
                  <button
                    v-if="queueWindow.hasPrev"
                    type="button"
                    class="w-full py-2 mb-1 rounded-xl bg-white/10 text-white/80 text-[12px] font-semibold border-0 am-tap"
                    @click="expandQueuePrev"
                  >
                    ↑ {{ t('common.loadMore') }} ({{ queueWindow.prevCount }})
                  </button>

                  <div
                    v-for="row in visibleQueueItems"
                    :key="`tab-q-${row.item.id || row.item.hash}-${row.index}`"
                    class="np-queue-row flex items-center p-2 rounded-xl select-none cursor-pointer"
                    :class="row.index === player.currentIndex ? 'bg-white/18' : 'active:bg-white/10'"
                    @click="handleQueueRowClick(row.index)"
                  >
                    <div class="w-11 h-11 rounded-[9px] overflow-hidden shrink-0 bg-white/10">
                      <img
                        v-if="visibleCoverUrl(row.item)"
                        :src="visibleCoverUrl(row.item)"
                        loading="lazy"
                        decoding="async"
                        class="w-full h-full object-cover pointer-events-none"
                        alt=""
                      />
                    </div>
                    <div class="min-w-0 flex-1 ml-2.5 mr-1">
                      <div
                        class="text-[15px] font-medium truncate"
                        :class="row.index === player.currentIndex ? 'text-white' : 'text-white/90'"
                      >
                        {{ player.displayTextOf(row.item.title) }}
                      </div>
                      <div class="text-[13px] text-white/55 truncate">
                    {{ player.displayTextOf(row.item.artist) }}
                    <span
                      v-if="row.item.queueInsert"
                      class="ml-1 px-1.5 py-px rounded-full bg-white/16 text-white/85 text-[10px] font-semibold align-middle"
                    >{{ t('np.insertBadge') }}</span>
                  </div>
                    </div>
                    <button
                      v-if="row.index !== player.currentIndex && row.index !== player.currentIndex + 1"
                      type="button"
                      class="w-8 h-8 rounded-full flex items-center justify-center text-white/65 bg-transparent border-0 am-tap shrink-0"
                      :aria-label="t('np.pinNext')"
                      @click.stop="player.moveQueueItemNext(row.index)"
                    >
                      <Icon :icon="iconPlayerTrackNext" class="w-4 h-4" />
                    </button>
                    <button
                      type="button"
                      class="w-8 h-8 rounded-full flex items-center justify-center text-white/50 bg-transparent border-0 am-tap shrink-0"
                      aria-label="Remove"
                      @click.stop="player.removeFromQueue(row.index)"
                    >
                      <Icon :icon="iconX" class="w-4 h-4" />
                    </button>
                  </div>

                  <button
                    v-if="queueWindow.hasNext"
                    type="button"
                    class="w-full py-2 mt-1 rounded-xl bg-white/10 text-white/80 text-[12px] font-semibold border-0 am-tap"
                    @click="expandQueueNext"
                  >
                    ↓ {{ t('common.loadMore') }} ({{ queueWindow.nextCount }})
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  </Transition>
</template>

<style scoped>
.np-overlay {
  box-shadow: 0 -4px 24px rgba(0, 0, 0, 0.35);
  position: fixed;
  top: 0;
  right: 0;
  bottom: 0;
  left: 0;
  z-index: 60;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  color: #ffffff;
  transition: transform 380ms var(--spring-ease);
  will-change: transform;
}

.np-overlay.is-dragging {
  transition: none;
}

.np-rot-stage {
  position: relative;
  z-index: 1;
  width: 100%;
  height: 100%;
  opacity: 1;
  transform-origin: center center;
  transition:
    opacity 240ms ease-out,
    transform 290ms var(--spring-ease);
}

.np-rot-stage.is-rot-fading-out {
  opacity: 0;
  transform: scale3d(0.972, 0.972, 1);
  transition:
    opacity 110ms ease-out,
    transform 120ms ease-out;
  pointer-events: none;
}

.np-rot-stage.is-rot-hidden,
.np-rot-stage.is-rot-revealing {
  opacity: 0;
  transform: scale3d(0.962, 0.962, 1);
  transition: none;
  pointer-events: none;
}

.np-content {
  position: relative;
  z-index: 1;
  display: flex;
  flex-direction: column;
  height: 100%;
  padding-top: calc(var(--safe-top) + 6px);
}

.np-handle-area {
  position: relative;
  z-index: 30;
  height: 36px;
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  cursor: pointer;
}

.np-handle-sleep-pill {
  height: 28px;
  line-height: 1;
}

.np-landscape-trigger,
.np-portrait-wall-trigger {
  position: absolute;
  top: 50%;
  transform: translateY(-50%);
  width: 34px;
  height: 34px;
  border-radius: 50%;
  display: flex;
  align-items: center;
  justify-content: center;
  color: #ffffff;
}

.np-portrait-wall-trigger {
  left: 22px;
}

.np-landscape-trigger {
  right: 22px;
}

/* 直屏頂部列右端是全屏（沉浸切換）鈕，橫屏鈕往左讓一格，兩鈕同排不重疊 */
.np-content .np-landscape-trigger {
  right: 64px;
}

.np-glass-chip {
  background: var(--lg-fluid-btn-bg);
  -webkit-backdrop-filter: blur(var(--lg-blur, 22px)) saturate(var(--lg-sat, 180%));
  backdrop-filter: blur(var(--lg-blur, 22px)) saturate(var(--lg-sat, 180%));
  box-shadow: var(--lg-fluid-btn-shadow);
  border: 0.5px solid var(--lg-fluid-btn-border);
}

.np-stage-host {
  position: relative;
  flex: 1;
  min-height: 0;
  overflow: hidden;
}

/* 3 Permanent Ring Artwork Slots: outer static rect box + inner direct-DOM GPU card */
.np-ring-slot-box {
  position: absolute;
  pointer-events: none;
}

.np-cover-badges {
  position: absolute;
  right: 10px;
  bottom: 10px;
  z-index: 3;
  display: flex;
  justify-content: flex-end;
  pointer-events: none;
}
.np-shared-artwork {
  position: relative;
  width: 100%;
  height: 100%;
  /* 方形封面定版：圓角 8、陰影 elevation 15（暫停 8） */
  border-radius: 8px;
  overflow: hidden;
  background: rgba(255, 255, 255, 0.08);
  transform-origin: center center;
  box-shadow: 0 15px 32px rgba(0, 0, 0, 0.42), 0 4px 12px rgba(0, 0, 0, 0.24);
  transition: none;
  will-change: transform, opacity;
  backface-visibility: hidden;
  cursor: pointer;
}

.np-shared-artwork.is-center-slot:not(.is-ring-locked) {
  transition:
    transform 390ms var(--spring-ease),
    opacity 220ms ease,
    border-radius 360ms var(--spring-ease),
    box-shadow 360ms var(--spring-ease);
}

.np-shared-artwork.is-ring-locked,
.np-shared-artwork:not(.is-center-slot) {
  transition: none !important;
}

.np-shared-artwork.is-paused-depth {
  box-shadow: 0 8px 20px rgba(0, 0, 0, 0.32), 0 2px 8px rgba(0, 0, 0, 0.18);
}

.np-mini-header {
  position: absolute;
  top: 0;
  left: 0;
  right: 0;
  height: 76px;
  z-index: 20;
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 8px 20px 8px 32px;
  opacity: 0;
  visibility: hidden;
  pointer-events: none;
  transition:
    opacity 200ms ease,
    visibility 0s linear 220ms;
  will-change: opacity;
}

.np-mini-header.is-visible {
  opacity: 1;
  visibility: visible;
  pointer-events: auto;
  transition:
    opacity 240ms ease 40ms,
    visibility 0s linear 0s;
}

.np-mini-slot {
  position: relative;
  width: 60px;
  height: 60px;
  flex-shrink: 0;
  pointer-events: none;
  border-radius: 9px;
  overflow: hidden;
}

.np-mini-meta {
  transform: translate3d(0, 10px, 0);
  transition: transform 340ms var(--spring-ease);
  will-change: transform;
}

.np-mini-header.is-visible .np-mini-meta {
  transform: translate3d(0, 0, 0);
}

.np-mini-actions {
  transform: translate3d(10px, 0, 0);
  opacity: 0;
  transition:
    transform 320ms var(--spring-ease),
    opacity 220ms ease;
  will-change: transform, opacity;
}

.np-mini-header.is-visible .np-mini-actions {
  transform: translate3d(0, 0, 0);
  opacity: 1;
  transition-delay: 60ms;
}

.np-pane {
  position: absolute;
  top: 0;
  right: 0;
  bottom: 0;
  left: 0;
  opacity: 0;
  visibility: hidden;
  pointer-events: none;
  backface-visibility: hidden;
  transition:
    opacity 220ms ease,
    transform 360ms var(--spring-ease),
    visibility 0s linear 360ms;
}

.np-pane-cover {
  transform: none;
}

.np-pane-cover .np-cover-lyrics,
.np-pane-cover .np-meta-row {
  opacity: 0;
  transform: translate3d(0, 10px, 0);
  transition:
    opacity 220ms ease,
    transform 360ms var(--spring-ease);
}

.np-pane-cover.is-active .np-cover-lyrics,
.np-pane-cover.is-active .np-meta-row {
  opacity: 1;
  transform: translate3d(0, 0, 0);
  transition-delay: 40ms;
}

.np-pane-detail {
  padding-top: 80px;
  transform: translate3d(0, 14px, 0);
}

.np-pane-lyrics {
  /* v2.8.1:歌詞區在控制列上方結束，底部不再被進度/控制/圖標擠住 */
  padding-bottom: calc(var(--safe-bottom) + 188px);
}

.np-pane-queue {
  padding-bottom: calc(var(--safe-bottom) + 208px);
}

/* 頻譜 bars 預留：各區底部多讓出頻譜帶高度，不遮封面與歌詞。 */
.np-content.has-spectrum .np-cover-stage {
  padding-bottom: calc(var(--safe-bottom) + 210px + var(--np-spectrum-reserve, 0px));
}
.np-content.is-immersive.has-spectrum .np-cover-stage {
  padding-bottom: calc(var(--safe-bottom) + 238px + var(--np-spectrum-reserve, 0px));
}
.np-content.has-spectrum .np-pane-lyrics {
  padding-bottom: calc(var(--safe-bottom) + 188px + var(--np-spectrum-reserve, 0px));
}
.np-content.has-spectrum .np-pane-queue {
  padding-bottom: calc(var(--safe-bottom) + 208px + var(--np-spectrum-reserve, 0px));
}

.np-pane.is-active {
  z-index: 6;
  opacity: 1;
  visibility: visible;
  pointer-events: auto;
  transform: translate3d(0, 0, 0);
  transition:
    opacity 220ms ease 20ms,
    transform 360ms var(--spring-ease),
    visibility 0s linear 0s;
}

.np-cover-stage {
  display: flex;
  flex-direction: column;
  justify-content: center;
  gap: 16px;
  padding: 8px 28px calc(var(--safe-bottom) + 210px);
}

.np-artwork-wrap {
  flex: 1 1 0;
  min-height: 0;
  width: 100%;
  max-height: min(calc(100vw - 32px), 520px);
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 0;
  overflow: hidden;
}

.np-artwork-slot {
  width: min(calc(100vw - 32px), 520px);
  height: min(calc(100vw - 32px), 520px);
  max-height: 100%;
  max-width: 100%;
  aspect-ratio: 1;
  pointer-events: none;
}

.art-layer {
  position: absolute;
  top: 0;
  right: 0;
  bottom: 0;
  left: 0;
}

/* Blurred cover extension behind the aspect-fit artwork (v2.6.3):
   fills the letterbox area with the cover's own colours. */
.art-blur-fill {
  object-fit: cover;
  filter: blur(28px) saturate(160%) brightness(0.72);
  transform: scale(1.18);
  pointer-events: none;
}

.np-cover-lyrics {
  display: flex;
  flex-direction: column;
  justify-content: center;
  width: 100%;
  min-height: 48px;
  text-align: center;
  background: transparent;
  border: 0;
  padding: 2px 8px 0;
  margin-top: 0;
  flex-shrink: 0;
  transition:
    opacity 220ms ease,
    transform 360ms var(--spring-ease);
}

.np-cover-lyrics-line {
  text-align: center;
  color: var(--np-lyric-highlight, rgba(255, 255, 255, 0.96));
}
.np-cover-lyrics-line.is-intro {
  color: var(--np-lyric-upcoming, rgba(255, 255, 255, 0.58));
}
.np-cover-lyrics .np-cover-lyrics-sub {
  text-align: center;
  color: var(--np-lyric-sub, rgba(255, 255, 255, 0.62));
}

.np-cover-lyrics.is-size-standard {
  min-height: 44px;
}

.np-cover-lyrics.is-size-large {
  min-height: 48px;
}

.np-cover-lyrics.is-size-xlarge {
  min-height: 54px;
}

.np-pane-cover.is-active .np-cover-lyrics.is-empty,
.np-cover-lyrics.is-empty {
  opacity: 0;
  pointer-events: none;
}

.np-queue-row {
  contain: layout style;
}

.heart-burst-overlay {
  position: absolute;
  top: 0;
  right: 0;
  bottom: 0;
  left: 0;
  z-index: 5;
  display: flex;
  align-items: center;
  justify-content: center;
  background: rgba(0, 0, 0, 0.16);
  pointer-events: none;
}

.heart-pop-enter-active {
  animation: heart-pop-kf 560ms var(--spring-bounce);
}
.heart-pop-leave-active {
  transition: opacity 180ms ease;
}
.heart-pop-leave-to {
  opacity: 0;
}
@keyframes heart-pop-kf {
  0% { opacity: 0; transform: scale(0.45); }
  45% { opacity: 1; transform: scale(1.14); }
  100% { opacity: 0.96; transform: scale(1); }
}

.np-meta-row {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  margin-top: 10px;
}

.np-circle-btn {
  width: 38px;
  height: 38px;
  border-radius: 50%;
  color: rgba(255, 255, 255, 0.92);
  display: flex;
  align-items: center;
  justify-content: center;
}

@keyframes np-controls-fade {
  from { opacity: 0; }
  to { opacity: 1; }
}
.np-controls {
  animation: np-controls-fade 500ms ease;
  position: absolute;
  left: 0;
  right: 0;
  bottom: 0;
  z-index: 25;
  padding: 8px 28px calc(var(--safe-bottom) + 4px);
  opacity: 1;
  transform: translate3d(0, 0, 0);
  transition:
    opacity 260ms ease,
    transform 360ms var(--spring-ease),
    background 260ms ease;
}

/* 方形（非沉浸）控制區塊上移一點：底部留白 14→38px，
   音量列移除後進度／播放控制不往下沉、底部圖標離底緣遠一點。 */
.np-content:not(.is-immersive) .np-controls {
  /* 方形模式：控制區整塊上移、底部留白增加（與沉浸下移分開調） */
  padding-bottom: calc(var(--safe-bottom) + 52px);
}

.np-controls.is-lyrics-backdrop {
  padding-top: 24px;
  background: linear-gradient(
    180deg,
    rgba(10, 12, 20, 0) 0%,
    rgba(10, 12, 20, 0.48) 32%,
    rgba(10, 12, 20, 0.78) 100%
  );
}

.np-controls.is-immersive-hidden {
  opacity: 0;
  transform: translate3d(0, 100%, 0);
  pointer-events: none;
}

.scrub-hit {
  position: relative;
  z-index: 30;
  padding: 10px 0 6px;
  cursor: pointer;
  touch-action: none;
  user-select: none;
}

.scrub-track {
  position: relative;
  height: 6px;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.25);
  overflow: visible;
  transition: height 180ms var(--spring-ease);
}

.scrub-climax {
  position: absolute;
  top: 0;
  bottom: 0;
  background: linear-gradient(90deg, rgba(166, 204, 255, 0.32), rgba(255, 255, 255, 0.56), rgba(166, 204, 255, 0.32));
  border-radius: 999px;
  pointer-events: none;
}

.scrub-track.is-scrubbing {
  height: 9px;
}
.scrub-fill::after {
  content: '';
  position: absolute;
  right: -7px;
  top: 50%;
  width: 14px;
  height: 14px;
  border-radius: 50%;
  background: #ffffff;
  transform: translateY(-50%);
  transition: width 160ms ease, height 160ms ease, right 160ms ease;
}
.scrub-track.is-scrubbing .scrub-fill::after {
  width: 36px;
  height: 36px;
  right: -18px;
}

.scrub-fill {
  position: relative;
  z-index: 1;
  height: 100%;
  background: rgba(255, 255, 255, 0.94);
  border-radius: 999px;
}

.np-transport {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: clamp(18px, 6vw, 36px);
  margin: 14px 0 6px;
}

/* Shuffle / repeat flanks: dim white idle, white pill when active */
.np-mode-btn {
  border: 0;
  background: transparent;
  color: rgba(255, 255, 255, 0.62);
  width: 44px;
  height: 44px;
  border-radius: 999px;
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  transition:
    background-color 220ms ease,
    color 220ms ease,
    transform 200ms var(--spring-bounce);
}

.np-mode-btn.is-on {
  background: rgba(255, 255, 255, 0.92);
  color: #111111;
  box-shadow: 0 4px 12px rgba(0, 0, 0, 0.22);
}

.np-mode-btn:active {
  transform: scale(0.88);
}

.np-skip-btn,
.np-play-btn {
  border: 0;
  background: transparent;
  color: #ffffff;
  width: 56px;
  height: 56px;
  border-radius: 50%;
  display: flex;
  align-items: center;
  justify-content: center;
}

.np-transport-btn {
  transition:
    transform 220ms var(--spring-pop),
    opacity 160ms ease;
}

.np-play-btn:active {
  transform: scale(0.86);
  opacity: 0.88;
}

.np-skip-prev:active {
  transform: translate3d(-3px, 0, 0) scale(0.88);
  opacity: 0.85;
}

.np-skip-next:active {
  transform: translate3d(3px, 0, 0) scale(0.88);
  opacity: 0.85;
}

.np-play-swap-enter-active {
  transition: opacity 110ms ease, transform 200ms var(--spring-pop);
}
.np-play-swap-leave-active {
  transition: opacity 75ms ease, transform 75ms ease;
}
.np-play-swap-enter-from,
.np-play-swap-leave-to {
  opacity: 0;
  transform: scale(0.72);
}

.is-heart-pop {
  animation: np-heart-btn-pop 380ms var(--spring-pop);
}

@keyframes np-heart-btn-pop {
  0% {
    transform: scale(0.76);
  }
  48% {
    transform: scale(1.28);
  }
  76% {
    transform: scale(0.95);
  }
  100% {
    transform: scale(1.08);
  }
}

.np-footer-bar {
  display: flex;
  align-items: center;
  justify-content: space-around;
  min-height: 40px;
  padding-top: 0;
}

.np-tool-btn {
  width: 46px;
  height: 38px;
  border-radius: 12px;
  border: 0;
  background: transparent;
  color: rgba(255, 255, 255, 0.68);
  display: flex;
  align-items: center;
  justify-content: center;
  transition:
    background-color 220ms ease,
    color 220ms ease,
    transform 200ms var(--spring-bounce);
}

.np-tool-btn.is-on {
  background: rgba(255, 255, 255, 0.92);
  color: #111111;
  box-shadow: 0 4px 12px rgba(0, 0, 0, 0.22);
}

.np-queue-row {
  -webkit-touch-callout: none;
  -webkit-user-select: none;
  user-select: none;
}

.np-drag-handle {
  touch-action: none;
  -webkit-touch-callout: none;
  -webkit-user-select: none;
  user-select: none;
  cursor: grab;
}

.np-drag-handle:active {
  cursor: grabbing;
}

.np-queue-row.is-dragging {
  box-shadow: 0 14px 32px rgba(0, 0, 0, 0.42);
  outline: 1px solid rgba(255, 255, 255, 0.28);
}

.is-queue-committing .np-queue-row {
  transition: none !important;
}

/* ==================== IMMERSIVE FULLSCREEN COVER (Apple-Music-style) ==================== */
/* Slot rect is the full viewport; let it overflow the stage host upward
   under the handle / safe area (overlay itself clips). */
.np-content.is-immersive .np-stage-host {
  overflow: visible;
}

.np-content.is-immersive .np-shared-artwork {
  border-radius: 0;
  box-shadow: none;
}

/* Paused: fullscreen card shrinks (0.84) with rounded corners over the
   fluid palette background, like the square mode's paused depth. */
.np-content.is-immersive .np-shared-artwork.is-paused-depth {
  border-radius: 28px;
  box-shadow: 0 24px 58px rgba(0, 0, 0, 0.48), 0 8px 20px rgba(0, 0, 0, 0.28);
}

/* Cover-corner badges would sit under the footer in immersive mode;
   the same purchase/Atmos/spec badges already show in the meta row. */
.np-content.is-immersive .np-cover-badges {
  display: none;
}

.np-immersive-scrim {
  position: absolute;
  left: 0;
  right: 0;
  bottom: 0;
  /* v2.8.2:控制區塊上移，漸層跟著拉高，封面與控制區銜接不留空白 */
  height: 78%;
  z-index: 25;
  background: linear-gradient(
    180deg,
    rgba(8, 8, 12, 0) 0%,
    rgba(8, 8, 12, 0.1) 30%,
    rgba(8, 8, 12, 0.34) 52%,
    rgba(8, 8, 12, 0.66) 74%,
    rgba(8, 8, 12, 0.92) 100%
  );
  -webkit-backdrop-filter: blur(30px) saturate(160%);
  backdrop-filter: blur(30px) saturate(160%);
  -webkit-mask-image: linear-gradient(180deg, transparent 0%, #000 42%);
  mask-image: linear-gradient(180deg, transparent 0%, #000 42%);
  animation: np-scrim-in 320ms ease-out;
}

@keyframes np-scrim-in {
  from { opacity: 0; }
  to { opacity: 1; }
}

.np-cover-style-toggle {
  position: absolute;
  top: 50%;
  right: 22px;
  transform: translateY(-50%);
  z-index: 30;
  width: 34px;
  height: 34px;
  border-radius: 50%;
  display: flex;
  align-items: center;
  justify-content: center;
  color: #ffffff;
}

/* Meta block sits on the scrim just above the scrubber. The pane itself
   must not block the controls beneath it, so only its interactive
   children take touches; cover gestures land on artwork / scrim. */
.np-content.is-immersive .np-pane-cover.is-active {
  z-index: 26;
  pointer-events: none;
}

.np-content.is-immersive .np-pane-cover .np-meta-row,
.np-content.is-immersive .np-pane-cover .np-cover-lyrics,
.np-content.is-immersive .np-pane-cover [data-nowplaying-network-pill] {
  pointer-events: auto;
}

.np-content.is-immersive .np-cover-stage {
  justify-content: flex-end;
  gap: 10px;
  padding: 8px 28px calc(var(--safe-bottom) + 238px);
}

.np-content.is-immersive .np-artwork-wrap {
  display: none;
}

/* The realtime single-line lyric under the transport replaces the
   two-line cover preview in immersive mode (no duplicated line). */
.np-content.is-immersive .np-cover-lyrics {
  display: none;
}

.np-live-lyric {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 100%;
  height: 26px;
  margin: 0 0 2px;
  padding: 0 8px;
  background: transparent;
  border: 0;
  overflow: hidden;
}

.np-live-lyric:disabled {
  cursor: default;
}

.np-live-lyric-text {
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 15px;
  font-weight: 600;
  line-height: 1.35;
  text-align: center;
}

.np-live-lyric-text .is-sung,
.np-live-lyric-text.is-sung {
  color: rgba(255, 255, 255, 0.96);
}

.np-live-lyric-text .is-upcoming {
  color: rgba(255, 255, 255, 0.42);
}

.np-live-lyric-text span {
  transition: color 180ms ease;
}

.np-content.is-immersive .np-meta-row {
  margin-top: 2px;
  text-shadow: 0 1px 12px rgba(0, 0, 0, 0.45);
}

.np-content.is-immersive .np-controls {
  text-shadow: 0 1px 10px rgba(0, 0, 0, 0.4);
  /* v2.8.1:底部圖標貼近底緣，進度/控制列因歌詞區加高而整體上移 */
  padding-bottom: calc(var(--safe-bottom) + 14px);
}

/* 沉浸版面微調：歌詞區加高吸收移除的音量列空間、上邊距收緊使歌詞
   上移貼近控制列，下邊距放大留呼吸空間；淨效果進度／時間／規格／
   播放控制整體下移一點，歌詞框上移一點。 */
.np-content.is-immersive .np-live-lyric {
  margin: clamp(0px, 0.4dvh, 4px) 0 clamp(24px, 3.6dvh, 34px);
  min-height: clamp(94px, 15dvh, 142px);
  justify-content: center;
  align-items: center;
  text-align: center;
  gap: 4px;
}
.np-content.is-immersive .np-live-lyric-text {
  font-size: 19px;
  line-height: 1.45;
  white-space: normal;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
}

.np-mini-cover-img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  border-radius: 9px;
  display: block;
}

/* Apple 直屏比例：上一首／播放／下一首大按鈕置中、間距寬；
   進度列中央規格小標籤只顯示規格（如 ALAC 24 Bit 48 kHz）。 */
.np-content.is-immersive .np-transport {
  justify-content: center;
  gap: clamp(18px, 6vw, 36px);
}
.np-footer-bar {
  padding-left: 16px;
  padding-right: 16px;
}
.np-footer-bar .np-tool-btn svg {
  width: 28px;
  height: 28px;
}
.np-content.is-immersive .np-play-btn {
  width: 64px;
  height: 64px;
}
.np-content.is-immersive .np-skip-btn {
  width: 56px;
  height: 56px;
}
.np-spec-pill {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 3px 9px;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.14);
  color: rgba(255, 255, 255, 0.92);
  font-size: 10.5px;
  font-weight: 600;
  line-height: 1.2;
  white-space: nowrap;
  pointer-events: none;
  user-select: none;
}

/* ==================== TABLET LANDSCAPE APPLE MUSIC DUAL-COLUMN STAGE ==================== */
.np-tablet-split {
  position: relative;
  z-index: 1;
  display: flex;
  flex-direction: column;
  height: 100%;
  padding-top: calc(var(--safe-top) + 6px);
  padding-left: var(--safe-left);
  padding-right: var(--safe-right);
}

.np-tablet-body {
  flex: 1;
  min-height: 0;
  display: flex;
  align-items: stretch;
  justify-content: center;
  gap: 32px;
  padding: 8px 36px calc(var(--safe-bottom) + 22px);
  max-width: 1280px;
  width: 100%;
  margin: 0 auto;
}

.np-tablet-left {
  width: 42%;
  max-width: 410px;
  min-width: 290px;
  display: flex;
  flex-direction: column;
  justify-content: center;
  gap: 12px;
  flex-shrink: 0;
}

.np-tablet-art-shell {
  width: min(100%, 40vh);
  margin: 0 auto;
  cursor: pointer;
}

.np-tablet-art-box {
  position: relative;
  width: 100%;
  padding-top: 100%;
  border-radius: 22px;
  overflow: hidden;
  background: rgba(255, 255, 255, 0.08);
  box-shadow: 0 22px 54px rgba(0, 0, 0, 0.44), 0 6px 16px rgba(0, 0, 0, 0.26);
}

.np-tablet-right {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  border-radius: 26px;
  background: rgba(255, 255, 255, 0.06);
  border: 0.5px solid rgba(255, 255, 255, 0.12);
}

/* ==================== v2.5 IMMERSIVE CHROME / BACKDROP / DUO ==================== */
/* Blurred cover colours bleed across the landscape screen (Duo). */
.np-cover-blur-bg {
  position: absolute;
  inset: -12%;
  z-index: 0;
  background-size: cover;
  background-position: center;
  filter: blur(64px) saturate(170%) brightness(0.72);
  opacity: 0.85;
  pointer-events: none;
}

/* Corner chrome auto-hide: fade + slide, taps pass through while hidden
   (the cover tap that reveals them lands on the artwork). */
.np-handle-area,
.np-cover-style-toggle {
  transition:
    opacity 320ms ease,
    transform 320ms var(--spring-ease);
}
.np-handle-area.is-chrome-hidden,
.np-cover-style-toggle.is-chrome-hidden {
  opacity: 0;
  pointer-events: none;
  transform: translate3d(0, -10px, 0);
}
.np-cover-style-toggle.is-chrome-hidden {
  transform: translate3d(10px, calc(-50% - 10px), 0);
}
/* Immersive cover: the top area is a transparent tap/drag zone only —
   no return bar, no pill (drag-down on cover dismisses). */
.np-handle-area.is-immersive-cover {
  height: 20px;
}

/* Motion backdrop ready: static artwork + fluid layers step aside so
   the behind-WebView video is the fullscreen picture; the scrim
   becomes a pure gradient (no backdrop blur over sharp video). */
.np-content.is-motion-backdrop .np-shared-artwork {
  background: transparent;
  box-shadow: none;
}
.np-content.is-motion-backdrop .np-shared-artwork .art-layer {
  opacity: 0;
}
/* 無直式版、方形版完整顯示時：模糊延伸只露上下留白區，
   中間透出原生方形影片（下半部再由 scrim 漸層融進深色）。 */
.np-content.is-motion-backdrop-square .np-shared-artwork .art-blur-fill {
  opacity: 1;
  -webkit-mask-image: linear-gradient(
    180deg,
    #000 0,
    #000 var(--np-motion-square-top, 18%),
    transparent calc(var(--np-motion-square-top, 18%) + 6%),
    transparent calc(100% - var(--np-motion-square-top, 18%) - 6%),
    #000 calc(100% - var(--np-motion-square-top, 18%)),
    #000 100%
  );
  mask-image: linear-gradient(
    180deg,
    #000 0,
    #000 var(--np-motion-square-top, 18%),
    transparent calc(var(--np-motion-square-top, 18%) + 6%),
    transparent calc(100% - var(--np-motion-square-top, 18%) - 6%),
    #000 calc(100% - var(--np-motion-square-top, 18%)),
    #000 100%
  );
}
/* 直式 tall 版就緒後：影片只占全寬 3:4 貼頂框，框底邊以下不能只剩
   原生調色盤漸層（深色空帶迴歸）。模糊延伸層保留，只在影片框底邊
   前後淡入、以下全程不透明，與鏡像層＋漸層 scrim 連續填滿到螢幕
   底緣，任何螢幕高度都無空帶。公式與 tallCoverExtensionLayout 一致。 */
.np-content.is-motion-backdrop-tall .np-shared-artwork .art-blur-fill {
  opacity: 1;
  -webkit-mask-image: linear-gradient(
    180deg,
    transparent 0,
    transparent calc(100vw * 4 / 3 - 160px),
    #000 calc(100vw * 4 / 3 + 24px),
    #000 100%
  );
  mask-image: linear-gradient(
    180deg,
    transparent 0,
    transparent calc(100vw * 4 / 3 - 160px),
    #000 calc(100vw * 4 / 3 + 24px),
    #000 100%
  );
}
.np-content.is-motion-backdrop .np-immersive-scrim {
  -webkit-backdrop-filter: none;
  backdrop-filter: none;
  -webkit-mask-image: none;
  mask-image: none;
  background: linear-gradient(
    180deg,
    rgba(8, 8, 12, 0) 0%,
    rgba(8, 8, 12, 0.12) 34%,
    rgba(8, 8, 12, 0.55) 68%,
    rgba(8, 8, 12, 0.88) 100%
  );
}
/* 長按封面診斷 sheet：下半部卡片，可捲動，封面主體仍看得到。 */
.np-motion-diag-sheet {
  position: absolute;
  left: 12px;
  right: 12px;
  bottom: calc(var(--safe-bottom, 0px) + 12px);
  z-index: 60;
  max-height: 58%;
  overflow-y: auto;
  border-radius: 20px;
  background: var(--bg-card, rgba(24, 24, 28, 0.96));
  border: 1px solid var(--hairline, rgba(255, 255, 255, 0.12));
  box-shadow: 0 18px 48px rgba(0, 0, 0, 0.45);
  color: var(--text-primary);
}
.np-motion-diag-close {
  position: sticky;
  top: 8px;
  float: right;
  margin: 8px 8px 0 0;
  height: 32px;
  padding: 0 14px;
  border: 0;
  border-radius: 999px;
  background: var(--bg-subtle, rgba(255, 255, 255, 0.1));
  color: var(--text-primary);
  font-size: 12.5px;
  font-weight: 600;
}

/* Paused: the slot shrink transform moves the anchor rect, so the
   native video card shrinks with it over the dark window backdrop. */

/* Live lyric: cover-adaptive ink + pronunciation/translation sub-lines. */
.np-live-lyric {
  flex-direction: column;
  height: auto;
  min-height: 26px;
  gap: 1px;
}
.np-live-lyric-text .is-sung,
.np-live-lyric-text.is-sung {
  color: var(--np-lyric-highlight, rgba(255, 255, 255, 0.96));
}
.np-live-lyric-text .is-upcoming {
  color: var(--np-lyric-upcoming, rgba(255, 255, 255, 0.42));
}
.np-live-lyric-sub {
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  text-align: center;
  font-size: 13.5px;
  font-weight: 500;
  line-height: 1.3;
  color: var(--np-lyric-sub, rgba(255, 255, 255, 0.62));
}
/* 歌名區預留：跟著進度列位置走，不與控制列重疊。 */
.np-content.is-immersive .np-cover-stage {
  /* 與底部歌詞區同步：歌名／歌手緊貼進度列上方，間距不變。 */
  padding-bottom: calc(var(--safe-bottom) + 212px + clamp(94px, 15dvh, 142px));
}

.np-content.is-hud-hidden .np-pane-cover .np-meta-row {
  opacity: 0;
  pointer-events: none;
  transition: opacity 320ms ease;
}

/* ==================== v2.8.1 沉浸封面上移 + 底部漸層融入 ==================== */
/* 直式封面定版：全寬 3:4 貼頂（靜幀墊在影片下同尺寸，就緒才露
   影片、不黑屏）；方形靜幀在框內完整顯示、不裁主體。 */
.np-content.is-immersive .np-shared-artwork .art-layer:not(.art-blur-fill) {
  top: 0;
  bottom: auto;
  height: min(calc(100vw * 4 / 3), 100%);
  object-fit: contain;
  object-position: center top;
}
/* 鏡像翻轉模糊層：自封面底邊上方 150px 起重疊，到封面底邊時已
   完全不透明，高度一路延伸到槽位（螢幕）底緣，底端才淡出融進
   深色。舊版固定 62dvh 高＋34% 才不透明，影片底邊到歌名之間
   留下一條深色空帶（v2.8.3 空帶修正；公式見 tallCoverExtensionLayout）。 */
.art-mirror {
  display: none;
}
.np-content.is-immersive .art-mirror {
  display: block;
  position: absolute;
  left: 0;
  right: 0;
  top: calc(100vw * 4 / 3 - 150px);
  width: 100%;
  height: max(220px, calc(100% - (100vw * 4 / 3 - 150px)));
  object-fit: cover;
  object-position: center bottom;
  transform: scaleY(-1);
  filter: blur(56px) saturate(150%) brightness(0.62);
  opacity: 0.85;
  pointer-events: none;
  -webkit-mask-image: linear-gradient(
    180deg,
    transparent 0,
    #000 150px,
    #000 calc(100% - 96px),
    transparent 100%
  );
  mask-image: linear-gradient(
    180deg,
    transparent 0,
    #000 150px,
    #000 calc(100% - 96px),
    transparent 100%
  );
}
/* 靜態墊底與影片之間的退場／退回都走淡入淡出，不硬切、不閃空白 */
.np-content.is-immersive .np-shared-artwork .art-layer {
  transition: opacity 240ms ease;
}
/* 封面/影片底部漸層融入背景主色（流光層在下，漸層壓暗銜接） */
.np-content.is-immersive .np-shared-artwork::after {
  content: '';
  position: absolute;
  left: 0;
  right: 0;
  bottom: 0;
  height: 46%;
  z-index: 2;
  pointer-events: none;
  background: linear-gradient(
    180deg,
    rgba(8, 8, 12, 0) 0%,
    rgba(8, 8, 12, 0.28) 55%,
    rgba(8, 8, 12, 0.72) 100%
  );
}
/* 切歌詞模式：mini 封面縮小轉場平滑，背景主色由流光雙層交叉淡入 */
.np-mini-cover-img {
  transition:
    transform 380ms var(--spring-ease),
    opacity 260ms ease;
}
.np-mini-header:not(.is-visible) .np-mini-cover-img {
  transform: scale(0.72);
  opacity: 0;
}
.np-content {
  transition: background-color 600ms ease;
}

/* ===== v2.8.4 Craft 參數＋整體設計協調（學參數獨立實作） =====
   封面控制重疊融合 150px、主色漸層 alpha 0.94/0.45/0.18/0.08、
   控制區約佔屏高 34.5%、sheet 圓角 16px。守既定規則：徽章緊跟
   歌名、規格一處格式在前、無音量滑桿、無頂部小橫條、歌詞居中
   加大主色、封面完整不裁、進度條加粗、橫屏無時間。 */
.np-overlay {
  border-radius: 16px 16px 0 0;
  --np-vibrant-alpha-1: 0.94;
  --np-vibrant-alpha-2: 0.45;
  --np-vibrant-alpha-3: 0.18;
  --np-vibrant-alpha-4: 0.08;
  --np-cover-control-overlap: 150px;
  --np-controls-height-percent: 34.5%;
}
.np-static-poster {
  position: absolute;
  inset: 0;
  z-index: 0;
  overflow: hidden;
  pointer-events: none;
  opacity: 1;
  transition: opacity 320ms ease;
}
.np-static-poster.is-video-ready {
  opacity: 0;
}
.np-static-poster-placeholder {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: flex-start;
  justify-content: center;
  padding-top: 22vh;
  color: rgba(255, 255, 255, 0.35);
  background: linear-gradient(180deg, #3b2d5c 0%, #241a3d 45%, #120d22 100%);
}
.np-static-cover-diag {
  padding: 10px 14px 0;
  font-size: 12px;
  color: var(--text-secondary);
}
.np-static-poster-blur {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  object-fit: cover;
  filter: blur(56px) saturate(150%) brightness(0.62);
  transform: scale(1.18);
}
.np-static-poster-art {
  position: absolute;
  top: 0;
  left: 0;
  width: 100%;
  height: min(calc(100vw * 4 / 3), 100%);
  object-fit: contain;
  object-position: center top;
  -webkit-mask-image: linear-gradient(180deg, #000 0, #000 calc(100% - 150px), transparent 100%);
  mask-image: linear-gradient(180deg, #000 0, #000 calc(100% - 150px), transparent 100%);
}
/* 沉浸 scrim 四階漸層：頂部近乎透明露出封面，底部深至 0.94
   承托歌名與控制，150px 重疊區完成融合不留硬邊。 */
.np-content.is-motion-backdrop .np-immersive-scrim {
  background: linear-gradient(
    180deg,
    rgba(8, 8, 12, 0.08) 0%,
    rgba(8, 8, 12, 0.18) 42%,
    rgba(8, 8, 12, 0.45) 68%,
    rgba(8, 8, 12, 0.94) 100%
  );
}
/* 控制區佔屏高約 34.5%：歌名／進度／播放控制成組落在下三分之一，
   與封面 150px 重疊融合，間距呼吸感一致。 */
.np-content.is-immersive .np-pane-cover.is-active {
  min-height: var(--np-controls-height-percent);
}
</style>
