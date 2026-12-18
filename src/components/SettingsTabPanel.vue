<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import { Icon } from '@iconify/vue';
import iconActivity from '@iconify/icons-tabler/activity';
import iconAdjustments from '@iconify/icons-tabler/adjustments';
import iconAppWindow from '@iconify/icons-tabler/app-window';
import iconBrandGithub from '@iconify/icons-tabler/brand-github';
import iconCheck from '@iconify/icons-tabler/check';
import iconChevronDown from '@iconify/icons-tabler/chevron-down';
import iconChevronRight from '@iconify/icons-tabler/chevron-right';
import iconCopy from '@iconify/icons-tabler/copy';
import iconDatabase from '@iconify/icons-tabler/database';
import iconDeviceMobile from '@iconify/icons-tabler/device-mobile';
import iconDownload from '@iconify/icons-tabler/download';
import iconEye from '@iconify/icons-tabler/eye';
import iconFileExport from '@iconify/icons-tabler/file-export';
import iconFileImport from '@iconify/icons-tabler/file-import';
import iconFileText from '@iconify/icons-tabler/file-text';
import iconFolder from '@iconify/icons-tabler/folder';
import iconHeadphones from '@iconify/icons-tabler/headphones';
import iconInfoCircle from '@iconify/icons-tabler/info-circle';
import iconLanguage from '@iconify/icons-tabler/language';
import iconLockOpen from '@iconify/icons-tabler/lock-open';
import iconMessageQuote from '@iconify/icons-tabler/blockquote';
import iconPalette from '@iconify/icons-tabler/palette';
import iconRefresh from '@iconify/icons-tabler/refresh';
import iconShieldCheck from '@iconify/icons-tabler/shield-check';
import iconSparkles from '@iconify/icons-tabler/sparkles';
import iconSun from '@iconify/icons-tabler/sun';
import iconTrash from '@iconify/icons-tabler/trash';
import iconWaveSine from '@iconify/icons-tabler/wave-sine';
import iconWorld from '@iconify/icons-tabler/world';
import {
  useSettingsStore,
  type AccentThemeMode,
  type AppearanceMode,
  type AppLocale,
  type AudioCacheLimitMb,
  type DesktopLyricsColorPreset,
  type DesktopLyricsStyle,
  type FluidThemeMode,
  type KeepScreenOnMode,
  type LandscapeStageMode,
  type LiquidGlassPreset,
  type LyricFontSize,
  type LyricRenderMode,
  type UpdateChannel,
  type UpdateMirrorMode,
} from '@/stores/settings';
import { useStatsStore } from '@/stores/stats';
import { usePluginsStore } from '@/stores/plugins';
import { useUiStore } from '@/stores/ui';
import { useI18n, type I18nKey } from '@/i18n';
import { needsFormFactorSwitchConfirmation, type UiFormFactorOverride } from '@/platform/runtime';
import {
  echoSystem,
  type DeviceRomInfo,
  type LauncherIconVariant,
} from '@/native/echoSystem';
import { echoPlayer, type PlaybackDiagnosticsReport } from '@/native/echoPlayer';
import { exportLocalBackupJson, restoreLocalBackupJson } from '@/services/backup/backupService';
import {
  APP_AUTHOR,
  APP_REPO_URL,
  checkForAppUpdate,
  FALLBACK_APP_VERSION,
  getCurrentAppVersion,
} from '@/services/update/updateService';
import { extractVersionChangelog } from '@/utils/changelogParser';
import changelogMd from '../../CHANGELOG.md?raw';
import PureToneMark from './PureToneMark.vue';
import SegmentedControl from './SegmentedControl.vue';
import AudioSourcePriorityCard from './AudioSourcePriorityCard.vue';
import QueueRulesPanel from './QueueRulesPanel.vue';
import ChangelogCardView from './ChangelogCardView.vue';
import SmoothCollapse from './SmoothCollapse.vue';
import LibraryManagementPanel from './LibraryManagementPanel.vue';
import ItunesSettingsSection from './ItunesSettingsSection.vue';
import AnimatedArtworkSettingsSection from './AnimatedArtworkSettingsSection.vue';
import MotionCoverDiagnostics from './MotionCoverDiagnostics.vue';
import { getSongEffectLabel } from '@/constants/songEffects';

const props = defineProps<{
  active: boolean;
}>();

const emit = defineEmits<{
  (e: 'switch-to-plugins'): void;
}>();

const settings = useSettingsStore();
const stats = useStatsStore();
const plugins = usePluginsStore();
const ui = useUiStore();
const { t } = useI18n();

/** libraryV26.* keys with a zh-TW fallback until messages.ts carries them. */
function tt(key: string, fallback: string, params?: Record<string, string | number>): string {
  const text = t(key as I18nKey, params);
  if (text !== key) return text;
  let out = fallback;
  for (const [k, v] of Object.entries(params ?? {})) {
    out = out.replace(new RegExp(`\\{${k}\\}`, 'g'), String(v));
  }
  return out;
}

const showLanguagePanel = ref(false);
const showLibraryPanel = ref(false);
const showLyricsDisplayPanel = ref(false);
const showSystemPermPanel = ref(false);
const showBgDiagPanel = ref(false);
const bgDiagLoading = ref(false);
const bgDiagReport = ref<PlaybackDiagnosticsReport | null>(null);
const showBackupPanel = ref(false);
const showUpdateRoutePanel = ref(false);
const showUpdateMorePanel = ref(false);
const showCurrentChangelog = ref(false);
const showPhilosophy = ref(false);

const importJsonText = ref('');
const importingBackup = ref(false);
const notifGranted = ref(true);
const batteryUnrestricted = ref(true);
const lockScreenPermGranted = ref(true);
const romInfo = ref<DeviceRomInfo | null>(null);
const cacheUsedBytes = ref(0);
const cacheMaxBytes = ref(2048 * 1024 * 1024);
const clearingCache = ref(false);
const snapshotUsedBytes = ref(0);
const snapshotPlaylistCount = ref(0);
const clearingSnapshots = ref(false);
const checkingUpdate = ref(false);
const launcherIconVariant = ref<LauncherIconVariant | null>(null);

const launcherIconOptions = computed(() => [
  { id: 'hand' as LauncherIconVariant, label: t('settings.launcherIconHand') },
  { id: 'clay' as LauncherIconVariant, label: t('settings.launcherIconClay') },
]);

async function loadLauncherIcon() {
  launcherIconVariant.value = await echoSystem.getLauncherIcon();
}

async function selectLauncherIcon(variant: LauncherIconVariant) {
  if (variant === launcherIconVariant.value) return;
  echoSystem.haptic('selection');
  const applied = await echoSystem.setLauncherIcon(variant);
  if (applied) launcherIconVariant.value = applied;
}

void loadLauncherIcon();
const appVersion = ref(FALLBACK_APP_VERSION);

function formatStorageSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 MB';
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  const mb = bytes / (1024 * 1024);
  if (mb >= 1024) return `${(mb / 1024).toFixed(2)} GB`;
  return `${mb.toFixed(1)} MB`;
}

const cacheUsedLabel = computed(() => formatStorageSize(cacheUsedBytes.value));
const cacheLimitLabel = computed(() => {
  const mb = settings.audioCacheMaxMb;
  if (mb <= 0) return t('settings.cacheUnlimited');
  return mb >= 1024 ? `${mb / 1024} GB` : `${mb} MB`;
});
const cacheUsagePercent = computed(() => {
  if (settings.audioCacheMaxMb <= 0 || cacheMaxBytes.value <= 0) return 0;
  return Math.min(100, Math.max(0, Math.round((cacheUsedBytes.value / cacheMaxBytes.value) * 100)));
});
const snapshotUsedLabel = computed(() => formatStorageSize(snapshotUsedBytes.value));

const audioEntryBadge = computed(() => {
  const qualityMap = {
    '128': t('settings.quality128'),
    '320': t('settings.quality320'),
    flac: t('settings.qualityFlac'),
    high: t('settings.qualityHigh'),
  } as const;
  const qLabel = qualityMap[settings.quality] || t('settings.qualityFlac');
  if (settings.songEffectId !== 'off') {
    return `${qLabel} · ${getSongEffectLabel(settings.songEffectId)}`;
  }
  if (settings.spatialEffectId) {
    return `${qLabel} · ${t('audio.tabSpatial')}`;
  }
  const eqLabel = t(`settings.eq.${settings.eqPreset}` as any);
  return `${qLabel} · ${eqLabel}`;
});

const audioCacheOptions = computed<Array<{ id: AudioCacheLimitMb; label: string }>>(() => [
  { id: 500, label: '500M' },
  { id: 1024, label: '1G' },
  { id: 2048, label: '2G' },
  { id: 4096, label: '4G' },
  { id: 0, label: t('settings.cacheUnlimitedShort') },
]);

const appearanceOptions = computed<Array<{ id: AppearanceMode; label: string }>>(() => [
  { id: 'system', label: t('settings.ap.system') },
  { id: 'light', label: t('settings.ap.light') },
  { id: 'dark', label: t('settings.ap.dark') },
]);

const accentOptions = computed<Array<{ id: AccentThemeMode; label: string }>>(() => [
  { id: 'dynamic', label: t('settings.ac.dynamic') },
  { id: 'apple-red', label: t('settings.ac.red') },
]);

const glassPresetOptions = computed<Array<{ id: LiquidGlassPreset; label: string }>>(() => [
  { id: 'off', label: t('settings.glassPresetOff') },
  { id: 'frosted', label: t('settings.glassPresetFrosted') },
  { id: 'liquid', label: t('settings.glassPresetLiquid') },
  { id: 'crystal', label: t('settings.glassPresetCrystal') },
]);

const activeGlassPresetLabel = computed(() => {
  const found = glassPresetOptions.value.find((o) => o.id === settings.liquidGlassPreset);
  return found?.label || t('settings.glassPresetLiquid');
});

const activeGlassPresetDesc = computed(() =>
  t(`settings.glassDesc.${settings.liquidGlassPreset}` as any),
);

const keepScreenOnOptions = computed<Array<{ id: KeepScreenOnMode; label: string }>>(() => [
  { id: 'off', label: t('settings.keepScreenOnOff') },
  { id: 'lyrics', label: t('settings.keepScreenOnLyrics') },
  { id: 'both', label: t('settings.keepScreenOnBoth') },
]);

const langOptions = computed<Array<{ id: AppLocale; label: string }>>(() => [
  { id: 'system', label: t('settings.lang.system') },
  { id: 'zh-TW', label: t('settings.lang.zhTW') },
  { id: 'zh-CN', label: t('settings.lang.zhCN') },
  { id: 'en', label: t('settings.lang.en') },
]);

const activeLangLabel = computed(() => {
  const found = langOptions.value.find((o) => o.id === settings.locale);
  return found?.label || t('settings.lang.system');
});

const lyricSizeOptions = computed<Array<{ id: LyricFontSize; label: string }>>(() => [
  { id: 'standard', label: t('settings.lyricSize.standard') },
  { id: 'large', label: t('settings.lyricSize.large') },
  { id: 'xlarge', label: t('settings.lyricSize.xlarge') },
]);

const spectrumDensityOptions = computed<
  Array<{ id: 'compact' | 'standard' | 'dense'; label: string }>
>(() => [
  { id: 'compact', label: t('settings.spectrumBarsDensity.compact') },
  { id: 'standard', label: t('settings.spectrumBarsDensity.standard') },
  { id: 'dense', label: t('settings.spectrumBarsDensity.dense') },
]);

const spectrumHeightOptions = computed<
  Array<{ id: 'compact' | 'standard' | 'tall'; label: string }>
>(() => [
  { id: 'compact', label: t('settings.spectrumBarsHeight.compact') },
  { id: 'standard', label: t('settings.spectrumBarsHeight.standard') },
  { id: 'tall', label: t('settings.spectrumBarsHeight.tall') },
]);

const defaultPlaylistSortOptions = computed<Array<{ id: 'default' | 'newest' | 'oldest' | 'title' | 'artist'; label: string }>>(() => [
  { id: 'default', label: t('sort.default') },
  { id: 'newest', label: t('sort.newest') },
  { id: 'oldest', label: t('sort.oldest') },
  { id: 'title', label: t('sort.title') },
  { id: 'artist', label: t('sort.artist') },
]);

const lyricRenderModeOptions = computed<Array<{ id: LyricRenderMode; label: string }>>(() => [
  { id: 'karaoke', label: t('settings.lyricModeKaraoke') },
  { id: 'line', label: t('settings.lyricModeLine') },
]);

const effectiveLyricRenderMode = computed<LyricRenderMode>({
  get: () => (settings.lyricRenderMode === 'line' ? 'line' : 'karaoke'),
  set: (val) => {
    settings.lyricRenderMode = val === 'line' ? 'line' : 'karaoke';
  },
});

const lyricsSummaryBadge = computed(() => {
  const modeLabel =
    effectiveLyricRenderMode.value === 'line' ? t('settings.lyricModeLine') : t('settings.lyricModeKaraoke');
  return `${modeLabel} · ${settings.lyricFontSizePx}`;
});

// v2.8.1 播放介面設定
const fluidThemeOptions = computed<Array<{ id: FluidThemeMode; label: string }>>(() => [
  { id: 'light', label: t('settings.fluidThemeLight') },
  { id: 'dark', label: t('settings.fluidThemeDark') },
  { id: 'system', label: t('settings.fluidThemeSystem') },
]);

function onLyricFontPxInput(event: Event) {
  const value = Number((event.target as HTMLInputElement).value);
  settings.setLyricFontSizePx(value);
}

const landscapeDefaultModeOptions = computed<Array<{ id: LandscapeStageMode; label: string }>>(() => {
  const list: Array<{ id: LandscapeStageMode; label: string }> = [];
  for (const stage of plugins.effectiveLandscapeStages) {
    if (stage.id === 'studio' || stage.engine === 'landscape-studio') {
      if (!list.some((o) => o.id === 'studio')) {
        list.push({ id: 'studio', label: stage.shortLabel || stage.label || t('np.landscapeStudio') });
      }
    } else if (stage.id === 'mosaic' || stage.engine === 'folia-canvas-mosaic') {
      if (!list.some((o) => o.id === 'mosaic')) {
        list.push({ id: 'mosaic', label: stage.shortLabel || stage.label || t('np.landscapeMosaic') });
      }
    } else if (stage.id === 'coverflow' || stage.engine === 'coverflow-3d') {
      if (!list.some((o) => o.id === 'coverflow')) {
        list.push({ id: 'coverflow', label: stage.shortLabel || stage.label || t('np.landscapeCoverFlow') });
      }
    }
  }
  return list;
});

const effectiveLandscapeDefaultMode = computed<LandscapeStageMode>({
  get: () => {
    const allowed = landscapeDefaultModeOptions.value;
    if (allowed.some((item) => item.id === settings.landscapeDefaultMode)) {
      return settings.landscapeDefaultMode;
    }
    return allowed[0]?.id || 'studio';
  },
  set: (val) => {
    settings.landscapeDefaultMode = val;
  },
});

const mirrorOptions = computed<Array<{ id: UpdateMirrorMode; label: string }>>(() => [
  { id: 'auto', label: t('update.channelAuto') },
  { id: 'direct', label: t('update.channelDirect') },
]);

const releaseChannelOptions = computed<Array<{ id: UpdateChannel; label: string }>>(() => [
  { id: 'stable', label: t('update.releaseStable') },
  { id: 'beta', label: t('update.releaseBeta') },
]);

const desktopLyricsColorOptions = computed<Array<{ id: DesktopLyricsColorPreset; label: string }>>(() => [
  { id: 'dynamic', label: t('settings.desktopLyricsColorDynamic') },
  { id: 'white', label: t('settings.desktopLyricsColorWhite') },
  { id: 'gold', label: t('settings.desktopLyricsColorGold') },
  { id: 'cyan', label: t('settings.desktopLyricsColorCyan') },
]);

const formFactorOptions = computed<Array<{ id: UiFormFactorOverride; label: string }>>(() => [
  { id: 'auto', label: t('settings.formAuto') },
  { id: 'mobile', label: t('settings.formMobile') },
  { id: 'car', label: t('settings.formCar') },
  { id: 'tv', label: t('settings.formTv') },
]);

function selectFormFactorMode(mode: UiFormFactorOverride) {
  if (settings.uiFormFactorMode === mode) return;
  echoSystem.haptic('selection');
  if (needsFormFactorSwitchConfirmation(mode, ui.detectedFormFactor)) {
    ui.pendingFormFactorConfirm = mode as 'car' | 'tv';
    return;
  }
  ui.clearFormFactorRevertTimer();
  settings.uiFormFactorMode = mode;
  if (mode === 'car' || mode === 'tv') {
    ui.accountSheetOpen = false;
  }
}

const desktopLyricsStyleOptions = computed<Array<{ id: DesktopLyricsStyle; label: string }>>(() => [
  { id: 'glass', label: t('settings.desktopLyricsStyleGlass') },
  { id: 'clean', label: t('settings.desktopLyricsStyleClean') },
]);

const currentChangelogBody = computed(() => extractVersionChangelog(changelogMd, appVersion.value));

function selectAppearance(mode: AppearanceMode) {
  if (settings.appearance === mode) return;
  echoSystem.haptic('selection');
  settings.appearance = mode;
}

function selectAccentMode(mode: AccentThemeMode) {
  if (settings.accentMode === mode) return;
  echoSystem.haptic('selection');
  settings.accentMode = mode;
}

async function refreshBgDiagnostics() {
  if (bgDiagLoading.value) return;
  bgDiagLoading.value = true;
  try {
    bgDiagReport.value = await echoPlayer.getPlaybackDiagnostics();
  } finally {
    bgDiagLoading.value = false;
  }
}

function toggleBgDiagPanel() {
  echoSystem.haptic('selection');
  showBgDiagPanel.value = !showBgDiagPanel.value;
  if (showBgDiagPanel.value) {
    void refreshBgDiagnostics();
  }
}

async function handleCopyBgDiagnostics() {
  echoSystem.haptic('light');
  const rep = bgDiagReport.value ?? (await echoPlayer.getPlaybackDiagnostics());
  bgDiagReport.value = rep;
  const text = rep.formattedText || t('settings.bgDiagEmpty');
  await echoSystem.copyToClipboard(text);
  ui.showToast(t('settings.bgDiagCopiedToast'));
}

async function handleClearBgDiagnostics() {
  echoSystem.haptic('medium');
  await echoPlayer.clearPlaybackDiagnostics();
  await refreshBgDiagnostics();
  ui.showToast(t('settings.bgDiagClearedToast'));
}

async function refreshDeviceStats() {
  const [perm, overlayPerm, batteryOk, cache, snapStats, ver, rom] = await Promise.all([
    echoSystem.checkNotificationPermission(),
    echoSystem.checkLockScreenOverlayPermission(),
    echoSystem.isIgnoringBatteryOptimizations(),
    echoPlayer.getAudioCacheStats(),
    echoSystem.getSnapshotCacheStats(),
    getCurrentAppVersion(),
    echoSystem.getDeviceRomInfo(),
  ]);
  notifGranted.value = perm.granted;
  lockScreenPermGranted.value = overlayPerm;
  batteryUnrestricted.value = batteryOk;
  cacheUsedBytes.value = cache.usedBytes;
  cacheMaxBytes.value = cache.maxBytes;
  snapshotUsedBytes.value = snapStats.usedBytes;
  snapshotPlaylistCount.value = snapStats.playlistCount;
  appVersion.value = ver;
  romInfo.value = rom;
}

watch(
  () => [ui.accountSheetOpen, props.active] as const,
  ([open, active]) => {
    if (open && active) {
      void refreshDeviceStats();
    } else if (!open) {
      showBackupPanel.value = false;
      showSystemPermPanel.value = false;
      showBgDiagPanel.value = false;
    }
  },
  { immediate: true },
);

function handleAppFocusRefresh() {
  if (ui.accountSheetOpen && props.active) {
    void refreshDeviceStats();
  }
}

if (typeof window !== 'undefined') {
  window.addEventListener('focus', handleAppFocusRefresh);
}
if (typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', handleAppFocusRefresh);
}

onBeforeUnmount(() => {
  if (typeof window !== 'undefined') {
    window.removeEventListener('focus', handleAppFocusRefresh);
  }
  if (typeof document !== 'undefined') {
    document.removeEventListener('visibilitychange', handleAppFocusRefresh);
  }
});

function openAudioEffectSheet() {
  echoSystem.haptic('light');
  ui.audioEffectSheetOpen = true;
}

async function handleToggleDesktopLyrics(ev: Event) {
  const input = ev.target as HTMLInputElement | null;
  const nextEnabled = Boolean(input?.checked);
  echoSystem.haptic('light');
  settings.desktopLyricsEnabled = nextEnabled;
  const res = await echoSystem.setDesktopLyricsConfig({
    enabled: nextEnabled,
    dualLine: settings.desktopLyricsDualLine,
    fontSize: settings.desktopLyricsFontSize,
    colorPreset: settings.desktopLyricsColor,
    style: settings.desktopLyricsStyle,
    showInForeground: settings.desktopLyricsShowInApp,
  });
  if (!nextEnabled) return;
  const granted =
    typeof res?.hasPermission === 'boolean'
      ? res.hasPermission
      : await echoSystem.checkLockScreenOverlayPermission();
  lockScreenPermGranted.value = granted;
  if (!granted) {
    ui.showToast(t('settings.desktopLyricsNeedPerm'), 3200);
    await echoSystem.openLockScreenPermissionSettings();
    return;
  }
  await echoSystem.previewDesktopLyrics(3500);
}

async function handlePreviewDesktopLyrics() {
  echoSystem.haptic('light');
  const granted = await echoSystem.checkLockScreenOverlayPermission();
  lockScreenPermGranted.value = granted;
  if (!granted) {
    ui.showToast(t('settings.desktopLyricsNeedPerm'), 3200);
    await echoSystem.openLockScreenPermissionSettings();
    return;
  }
  const ok = await echoSystem.previewDesktopLyrics(5000);
  ui.showToast(ok ? t('settings.desktopLyricsPreviewToast') : t('settings.desktopLyricsPreviewNativeOnly'));
}

async function handleUnlockDesktopLyrics() {
  echoSystem.haptic('light');
  await echoSystem.unlockDesktopLyrics();
  ui.showToast(t('settings.desktopLyricsUnlocked'));
}

async function handleMediaControlAction() {
  echoSystem.haptic('light');
  if (!notifGranted.value) {
    const ok = await echoSystem.requestNotificationPermission();
    notifGranted.value = ok;
    if (ok) {
      ui.showToast(t('settings.mediaControl'));
      return;
    }
  }
  await echoSystem.openAppNotificationSettings();
}

async function handleOpenAppBatterySettings() {
  echoSystem.haptic('light');
  const opened = await echoSystem.openBatteryOptimizationSettings();
  if (!opened) {
    await echoSystem.openAppDetailsSettings();
  }
}

async function handleOpenLockScreenPerm() {
  echoSystem.haptic('light');
  await echoSystem.openLockScreenPermissionSettings();
}

async function handleOpenOemBgSettings() {
  echoSystem.haptic('light');
  const res = await echoSystem.openOemBackgroundSettings();
  if (!res.opened) {
    await handleOpenAppBatterySettings();
  }
}

function openComplianceReview() {
  echoSystem.haptic('light');
  // Defer opening by 1 frame so tap feedback settles before opacity-only dialog mounts (zero WebView flicker)
  requestAnimationFrame(() => {
    ui.complianceModalOpen = true;
  });
}

async function handleSelectCacheLimit(mb: AudioCacheLimitMb) {
  echoSystem.haptic('selection');
  settings.audioCacheMaxMb = mb;
  const statsRes = await echoPlayer.setAudioCacheMaxMb(mb);
  cacheUsedBytes.value = statsRes.usedBytes;
  cacheMaxBytes.value = statsRes.maxBytes;
}

async function handleClearAudioCache() {
  if (clearingCache.value) return;
  echoSystem.haptic('medium');
  clearingCache.value = true;
  try {
    await echoPlayer.clearAudioCache();
    await refreshDeviceStats();
    ui.showToast(t('settings.audioCacheCleared'));
  } finally {
    clearingCache.value = false;
  }
}

async function handleClearSnapshotCache() {
  if (clearingSnapshots.value) return;
  echoSystem.haptic('medium');
  clearingSnapshots.value = true;
  try {
    await echoSystem.clearSnapshotCache();
    await refreshDeviceStats();
    ui.showToast(t('settings.snapshotCleared'));
  } finally {
    clearingSnapshots.value = false;
  }
}

async function handleExportBackup() {
  echoSystem.haptic('light');
  try {
    const json = await exportLocalBackupJson(stats.exportSnapshot(), settings.exportSnapshot());
    await echoSystem.copyToClipboard(json);
    ui.showToast(t('settings.backupCopied'));
  } catch {
    ui.showToast('Backup failed');
  }
}

async function handleRestoreBackup() {
  if (importingBackup.value) return;
  importingBackup.value = true;
  echoSystem.haptic('medium');
  try {
    const summary = await restoreLocalBackupJson(importJsonText.value, {
      applyStats: (s) => stats.importSnapshot(s),
      applySettings: (s) => settings.importSnapshot(s),
    });
    importJsonText.value = '';
    showBackupPanel.value = false;
    ui.showToast(`Restored ${summary.totalPlays} plays & ${summary.pinnedCount} pinned sources`);
  } catch (e: any) {
    ui.showToast(e?.message || 'Restore failed', 3000);
  } finally {
    importingBackup.value = false;
  }
}

async function handleCheckUpdate() {
  if (checkingUpdate.value) return;
  echoSystem.haptic('light');
  checkingUpdate.value = true;
  try {
    const res = await checkForAppUpdate({
      silent: false,
      currentVersion: appVersion.value,
      mirrorMode: settings.updateMirrorMode,
      customMirror: settings.customUpdateMirror,
      channel: settings.updateChannel,
    });
    if (res && res.hasUpdate) {
      ui.availableUpdateVersion = res.latestVersion;
      ui.updateReleaseInfo = res;
    } else {
      ui.availableUpdateVersion = '';
      const via = res?.checkedVia ? ` (${res.checkedVia})` : '';
      ui.showToast(`${t('settings.upToDate', { ver: appVersion.value })}${via}`);
    }
  } catch (e: any) {
    ui.showToast(e?.message || 'Update check failed', 3200);
  } finally {
    checkingUpdate.value = false;
  }
}

async function openGithubRepo() {
  echoSystem.haptic('light');
  await echoSystem.openExternalUrl(APP_REPO_URL);
}

async function openAuthorProfile() {
  echoSystem.haptic('light');
  await echoSystem.openExternalUrl(`https://github.com/${APP_AUTHOR}`);
}

async function openExternalLink(url: string) {
  echoSystem.haptic('light');
  await echoSystem.openExternalUrl(url);
}

async function handleCopyDiagnostics() {
  echoSystem.haptic('light');
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent : 'unknown';
  const playbackDiag = await echoPlayer.getPlaybackDiagnostics().catch(() => null);
  const infoLines = [
    `App: Mein v${appVersion.value}`,
    `Channel: ${settings.updateChannel} (${settings.updateMirrorMode})`,
    `Theme: ${settings.appearance} / ${settings.accentMode} / Glass=${settings.liquidGlassPreset}`,
    `KeepScreenOn: ${settings.keepScreenOnMode}`,
    `Quality: ${settings.quality} / EQ: ${settings.eqPreset}`,
    `DesktopLyrics: enabled=${settings.desktopLyricsEnabled}, perm=${lockScreenPermGranted.value}, style=${settings.desktopLyricsStyle}, inApp=${settings.desktopLyricsShowInApp}`,
    `Device: rom=${romInfo.value?.rom || 'unknown'}, sdk=${romInfo.value?.sdkInt || '?'}, batteryUnrestricted=${batteryUnrestricted.value}`,
    `Plugins: ${plugins.installed.filter((p) => p.enabled).length}/${plugins.installed.length} enabled`,
    `AudioCache: ${cacheUsedLabel.value} / ${cacheLimitLabel.value}`,
    `UA: ${ua}`,
  ];
  if (playbackDiag?.formattedText) {
    infoLines.push('', playbackDiag.formattedText);
  }
  await echoSystem.copyToClipboard(infoLines.join('\n'));
  ui.showToast(t('about.diagnosticsCopied'));
}
</script>

<template>
  <!-- Group 1: 外观与体验 (Visual Theme Cards, Swatch Accent Cards, Folded Language & Haptics) -->
  <section class="space-y-2">
    <div class="st-group-head">
      <span class="st-group-dot st-tone-violet">
        <Icon :icon="iconPalette" class="w-3.5 h-3.5" />
      </span>
      <span class="st-group-title">{{ t('settings.groupAppearance') }}</span>
    </div>

    <div class="st-card divide-y divide-[var(--hairline)]">
      <!-- Visual 3-Card Theme Picker -->
      <div class="px-4 py-3.5 space-y-2.5" data-appearance-cards>
        <div class="flex items-center justify-between gap-2">
          <div class="flex items-center gap-2.5 min-w-0">
            <span class="st-badge st-tone-violet">
              <Icon :icon="iconPalette" class="w-4 h-4" />
            </span>
            <span class="text-[14px] font-semibold text-[var(--text-primary)] truncate">
              {{ t('settings.appearance') }}
            </span>
          </div>
          <span class="text-[11.5px] font-medium text-[var(--text-tertiary)] shrink-0">
            {{ appearanceOptions.find((o) => o.id === settings.appearance)?.label }}
          </span>
        </div>

        <div class="grid grid-cols-3 gap-2.5">
          <button
            v-for="opt in appearanceOptions"
            :key="opt.id"
            type="button"
            class="st-theme-tile am-tap"
            :class="{ 'is-selected': settings.appearance === opt.id }"
            @click="selectAppearance(opt.id)"
          >
            <div class="st-theme-preview" :class="`is-${opt.id}`">
              <!-- Split Auto Preview -->
              <template v-if="opt.id === 'system'">
                <div class="st-preview-half is-light">
                  <div class="st-mini-bar w-7 bg-[#d7dce8]" />
                  <div class="st-mini-card bg-white" />
                </div>
                <div class="st-preview-half is-dark">
                  <div class="st-mini-bar w-6 bg-[#3b4254]" />
                  <div class="st-mini-card bg-[#252730]" />
                </div>
              </template>
              <!-- Pure Light Preview -->
              <template v-else-if="opt.id === 'light'">
                <div class="st-preview-full is-light">
                  <div class="st-mini-bar w-10 bg-[#d8dde9]" />
                  <div class="st-mini-card bg-white" />
                  <div class="st-mini-pill bg-[#3456be]/20" />
                </div>
              </template>
              <!-- Pure OLED Dark Preview -->
              <template v-else>
                <div class="st-preview-full is-dark">
                  <div class="st-mini-bar w-10 bg-[#3c4152]" />
                  <div class="st-mini-card bg-[#23252d]" />
                  <div class="st-mini-pill bg-[#6b96ff]/35" />
                </div>
              </template>
              <span v-if="settings.appearance === opt.id" class="st-theme-check">
                <Icon :icon="iconCheck" class="w-2.5 h-2.5 text-white" />
              </span>
            </div>
            <span
              class="text-[11.5px] font-semibold mt-1.5 truncate"
              :class="settings.appearance === opt.id ? 'am-accent-text' : 'text-[var(--text-secondary)]'"
            >
              {{ opt.label }}
            </span>
          </button>
        </div>
      </div>

      <!-- Visual 2-Card Accent Swatch Selector -->
      <div class="px-4 py-3.5 space-y-2.5" data-accent-cards>
        <div class="flex items-center gap-2.5">
          <span class="st-badge st-tone-pink">
            <Icon :icon="iconSparkles" class="w-4 h-4" />
          </span>
          <span class="text-[14px] font-semibold text-[var(--text-primary)] truncate">
            {{ t('settings.accent') }}
          </span>
        </div>

        <div class="grid grid-cols-2 gap-2.5">
          <button
            v-for="opt in accentOptions"
            :key="opt.id"
            type="button"
            class="st-swatch-card am-tap"
            :class="{ 'is-selected': settings.accentMode === opt.id }"
            @click="selectAccentMode(opt.id)"
          >
            <span
              class="st-swatch-orb shrink-0"
              :class="opt.id === 'dynamic' ? 'is-dynamic' : 'is-moonlit'"
            />
            <span class="text-[12.5px] font-semibold text-[var(--text-primary)] truncate flex-1 text-left">
              {{ opt.label }}
            </span>
            <Icon
              v-if="settings.accentMode === opt.id"
              :icon="iconCheck"
              class="w-4 h-4 am-accent-text shrink-0"
            />
          </button>
        </div>
      </div>

      <!-- Global 4-Tier Optical Liquid Glass Preset Picker (Live Preview) -->
      <div class="px-4 py-3.5 space-y-2.5" data-liquid-glass-card>
        <div class="flex items-center justify-between gap-2">
          <div class="flex items-center gap-2.5 min-w-0">
            <span class="st-badge st-tone-blue">
              <Icon :icon="iconSparkles" class="w-4 h-4" />
            </span>
            <div class="min-w-0">
              <div class="text-[14px] font-semibold text-[var(--text-primary)] truncate">
                {{ t('settings.glassTitle') }}
              </div>
              <div class="text-[11px] text-[var(--text-secondary)] truncate mt-0.5">
                {{ t('settings.glassSub') }}
              </div>
            </div>
          </div>
          <span class="px-2.5 py-0.5 rounded-full bg-[var(--bg-subtle)] text-[11.5px] font-bold am-accent-text shrink-0">
            {{ activeGlassPresetLabel }}
          </span>
        </div>

        <!-- Theme-Adaptive Realistic Optical Refraction Preview Stage -->
        <div class="st-glass-preview-stage" aria-hidden="true">
          <span class="st-glass-bloom st-glass-bloom-a" />
          <span class="st-glass-bloom st-glass-bloom-b" />
          <span class="st-glass-bloom st-glass-bloom-c" />
          <div class="relative z-10 flex items-center justify-between gap-2 w-full">
            <div class="lg-capsule h-8.5 px-3.5 rounded-full inline-flex items-center gap-2 text-[11.5px] font-semibold text-[var(--text-primary)]">
              <span class="w-2 h-2 rounded-full am-accent-bg shrink-0" />
              <span class="truncate">{{ t('settings.glassPreviewLabel') }}</span>
            </div>
            <div class="st-glass-fluid-dock">
              <span class="lg-fluid-btn h-7.5 px-2.5 rounded-full inline-flex items-center text-[11px] font-semibold text-white shrink-0">
                {{ activeGlassPresetLabel }}
              </span>
            </div>
          </div>
        </div>

        <SegmentedControl
          v-model="settings.liquidGlassPreset"
          :options="glassPresetOptions"
          data-liquid-glass-control
        />

        <p class="m-0 text-[11px] text-[var(--text-secondary)] leading-relaxed">
          {{ activeGlassPresetDesc }}
        </p>
      </div>

      <!-- Folded Language Summary Row -->
      <div data-language-fold>
        <button
          type="button"
          class="w-full px-4 py-3 bg-transparent border-0 flex items-center justify-between gap-2.5 text-left am-row-press"
          @click="echoSystem.haptic('selection'); showLanguagePanel = !showLanguagePanel"
        >
          <div class="flex items-center gap-2.5 min-w-0">
            <span class="st-badge st-tone-blue">
              <Icon :icon="iconLanguage" class="w-4 h-4" />
            </span>
            <span class="text-[14px] font-medium text-[var(--text-primary)] truncate">
              {{ t('settings.language') }}
            </span>
          </div>
          <div class="flex items-center gap-1.5 text-[12.5px] text-[var(--text-secondary)] shrink-0">
            <span class="font-medium">{{ activeLangLabel }}</span>
            <Icon
              :icon="iconChevronDown"
              class="w-3.5 h-3.5 opacity-70 transition-transform duration-200"
              :class="{ 'rotate-180': showLanguagePanel }"
            />
          </div>
        </button>
        <SmoothCollapse :open="showLanguagePanel">
          <div class="px-4 pb-3.5 pt-0.5">
            <div class="grid grid-cols-2 gap-2" role="radiogroup" :aria-label="t('settings.language')">
              <button
                v-for="opt in langOptions"
                :key="opt.id"
                type="button"
                role="radio"
                :aria-checked="settings.locale === opt.id"
                class="h-10 rounded-[12px] border text-[13px] font-semibold am-tap"
                :class="
                  settings.locale === opt.id
                    ? 'am-accent-bg text-[var(--accent-fg)] border-transparent'
                    : 'bg-[var(--bg-subtle)] text-[var(--text-primary)] border-[var(--hairline)]'
                "
                @click="echoSystem.haptic('selection'); settings.locale = opt.id"
              >
                {{ opt.label }}
              </button>
            </div>
          </div>
        </SmoothCollapse>
      </div>

      <!-- Haptics Row -->
      <label class="px-4 py-3 flex items-center justify-between gap-3 cursor-pointer" data-haptics-setting>
        <div class="flex items-center gap-2.5 min-w-0">
          <span class="st-badge st-tone-teal">
            <Icon :icon="iconWaveSine" class="w-4 h-4" />
          </span>
          <div class="min-w-0">
            <div class="text-[14px] font-medium text-[var(--text-primary)] leading-snug">
              {{ t('settings.hapticsTitle') }}
            </div>
            <div class="text-[11px] text-[var(--text-secondary)] leading-snug truncate mt-0.5">
              {{ t('settings.hapticsSub') }}
            </div>
          </div>
        </div>
        <input v-model="settings.hapticsEnabled" type="checkbox" class="ios-switch shrink-0" data-haptics-toggle />
      </label>

      <!-- Instant Cold Launch vs Brand Splash Animation -->
      <label class="px-4 py-3 flex items-center justify-between gap-3 cursor-pointer" data-splash-animation-setting>
        <div class="flex items-center gap-2.5 min-w-0">
          <span class="st-badge st-tone-indigo">
            <Icon :icon="iconSparkles" class="w-4 h-4" />
          </span>
          <div class="min-w-0">
            <div class="text-[14px] font-medium text-[var(--text-primary)] leading-snug">
              {{ t('settings.splashAnim') }}
            </div>
            <div class="text-[11px] text-[var(--text-secondary)] leading-snug truncate mt-0.5">
              {{ t('settings.splashAnimSub') }}
            </div>
          </div>
        </div>
        <input
          v-model="settings.enableSplashAnimation"
          type="checkbox"
          class="ios-switch shrink-0"
          data-splash-animation-toggle
        />
      </label>

      <!-- Alternate Launcher Icon (Android activity-alias: hand-drawn / 3D clay) -->
      <div v-if="launcherIconVariant" class="px-4 py-3.5 space-y-2.5" data-launcher-icon-setting>
        <div class="flex items-center gap-2.5 min-w-0">
          <span class="st-badge st-tone-indigo">
            <Icon :icon="iconSparkles" class="w-4 h-4" />
          </span>
          <div class="min-w-0">
            <div class="text-[14px] font-semibold text-[var(--text-primary)] truncate">
              {{ t('settings.launcherIcon') }}
            </div>
            <div class="text-[11px] text-[var(--text-secondary)] truncate mt-0.5">
              {{ t('settings.launcherIconSub') }}
            </div>
          </div>
        </div>
        <SegmentedControl
          :model-value="launcherIconVariant"
          :options="launcherIconOptions"
          data-launcher-icon-control
          @update:model-value="(v) => selectLauncherIcon(v as LauncherIconVariant)"
        />
      </div>

      <!-- Single-APK Multi-Platform Form-Factor Selector (Auto / Mobile / Car / TV) -->
      <div class="px-4 py-3.5 space-y-2.5" data-form-factor-setting>
        <div class="flex items-center gap-2.5 min-w-0">
          <span class="st-badge st-tone-blue">
            <Icon :icon="iconAppWindow" class="w-4 h-4" />
          </span>
          <div class="min-w-0">
            <div class="text-[14px] font-semibold text-[var(--text-primary)] truncate">
              {{ t('settings.formFactor') }}
            </div>
            <div class="text-[11px] text-[var(--text-secondary)] truncate mt-0.5">
              {{ t('settings.formFactorSub') }}
            </div>
          </div>
        </div>
        <SegmentedControl
          :model-value="settings.uiFormFactorMode"
          :options="formFactorOptions"
          data-form-factor-control
          @update:model-value="(v) => selectFormFactorMode(v as UiFormFactorOverride)"
        />
      </div>
    </div>
  </section>

  <!-- Group 2: 播放与歌词 (Audio Entry, Landscape Stage, Folded Lyrics Display & Floating Overlay) -->
  <section class="space-y-2">
    <div class="st-group-head">
      <span class="st-group-dot st-tone-rose">
        <Icon :icon="iconHeadphones" class="w-3.5 h-3.5" />
      </span>
      <span class="st-group-title">{{ t('settings.groupLyrics') }}</span>
    </div>

    <div class="st-card divide-y divide-[var(--hairline)]">
      <!-- Single Unified Focal Entry to AudioEffectSheet -->
      <button
        type="button"
        class="w-full px-4 py-3.5 bg-transparent border-0 flex items-center justify-between gap-2.5 text-left am-tap"
        data-settings-audio-entry
        @click="openAudioEffectSheet"
      >
        <div class="flex items-center gap-2.5 min-w-0">
          <span class="st-badge st-tone-audio-grad">
            <Icon :icon="iconAdjustments" class="w-4 h-4 text-white" />
          </span>
          <div class="min-w-0">
            <div class="text-[14.5px] font-semibold text-[var(--text-primary)] truncate">
              {{ t('settings.audioEffectEntryTitle') }}
            </div>
            <div class="text-[11px] text-[var(--text-secondary)] truncate mt-0.5">
              {{ t('settings.audioEffectEntrySub') }}
            </div>
          </div>
        </div>
        <div class="flex items-center gap-1 shrink-0">
          <span class="px-2.5 py-0.5 rounded-full bg-[var(--bg-subtle)] text-[11px] font-semibold am-accent-text">
            {{ audioEntryBadge }}
          </span>
          <Icon :icon="iconChevronRight" class="w-4 h-4 text-[var(--text-tertiary)]" />
        </div>
      </button>

      <!-- 1.0.1 四項功能明顯入口（輸出設定檔／Crossfade／佇列規則／頻譜） -->
      <div class="px-4 py-3 space-y-1" data-v101-feature-entries>
        <button
          type="button"
          class="w-full py-2 bg-transparent border-0 flex items-center justify-between gap-2 text-left am-tap"
          data-entry-output-profiles
          @click="openAudioEffectSheet"
        >
          <span class="min-w-0">
            <span class="block text-[14px] font-medium text-[var(--text-primary)]">輸出裝置設定檔</span>
            <span class="block text-[11px] text-[var(--text-secondary)] mt-0.5">喇叭／耳機／藍牙／USB DAC 各自保存音效設定，切換自動套用（在音效面板）</span>
          </span>
          <Icon :icon="iconChevronRight" class="w-4 h-4 text-[var(--text-tertiary)] shrink-0" />
        </button>
        <button
          type="button"
          class="w-full py-2 bg-transparent border-0 flex items-center justify-between gap-2 text-left am-tap"
          data-entry-crossfade
          @click="openAudioEffectSheet"
        >
          <span class="min-w-0">
            <span class="block text-[14px] font-medium text-[var(--text-primary)]">切歌淡入淡出（Crossfade）</span>
            <span class="block text-[11px] text-[var(--text-secondary)] mt-0.5">自動／手動切歌分開設定時長（在音效面板）</span>
          </span>
          <Icon :icon="iconChevronRight" class="w-4 h-4 text-[var(--text-tertiary)] shrink-0" />
        </button>
        <div class="py-2" data-entry-queue-rules>
          <div class="text-[14px] font-medium text-[var(--text-primary)]">插播佇列規則</div>
          <div class="text-[11px] text-[var(--text-secondary)] mt-0.5 mb-2">插播位置、播完行為、忽略隨機（播放頁佇列裡也有）</div>
          <QueueRulesPanel />
        </div>
        <label class="py-2 flex items-center justify-between gap-3 cursor-pointer" data-entry-spectrum>
          <span class="min-w-0">
            <span class="block text-[14px] font-medium text-[var(--text-primary)]">播放頁頻譜律動</span>
            <span class="block text-[11px] text-[var(--text-secondary)] mt-0.5">播放頁控制區上方顯示真實音訊頻譜，顏色跟隨封面主色</span>
          </span>
          <input v-model="settings.spectrumBarsEnabled" type="checkbox" class="ios-switch shrink-0" />
        </label>
      </div>

      <!-- Multi-Source Audio Priority Routing (Apple Grouped Inset) -->
      <AudioSourcePriorityCard variant="mobile" @open-plugins="emit('switch-to-plugins')" />

      <!-- Auto-skip only confirmed-unplayable tracks (network/local never skip) -->
      <label class="px-4 py-3 flex items-center justify-between gap-3 cursor-pointer" data-auto-skip-unplayable-setting>
        <div class="min-w-0">
          <div class="text-[14px] font-medium text-[var(--text-primary)] leading-snug">
            {{ t('settings.autoSkipUnplayableTitle') }}
          </div>
          <div class="text-[11px] text-[var(--text-secondary)] leading-snug mt-0.5">
            {{ t('settings.autoSkipUnplayableSub') }}
          </div>
        </div>
        <input
          v-model="settings.autoSkipUnplayableEnabled"
          type="checkbox"
          class="ios-switch shrink-0"
          data-auto-skip-unplayable-toggle
        />
      </label>

      <!-- Local playback offline mode (zero network for local files) -->
      <label class="px-4 py-3 flex items-center justify-between gap-3 cursor-pointer" data-local-offline-setting>
        <div class="min-w-0">
          <div class="text-[14px] font-medium text-[var(--text-primary)] leading-snug">
            {{ t('settings.localOfflineTitle') }}
          </div>
          <div class="text-[11px] text-[var(--text-secondary)] leading-snug mt-0.5">
            {{ t('settings.localOfflineSub') }}
          </div>
        </div>
        <input
          v-model="settings.localOfflineModeEnabled"
          type="checkbox"
          class="ios-switch shrink-0"
          data-local-offline-toggle
        />
      </label>

      <!-- Local motion cover video on the playing page -->
      <label class="px-4 py-3 flex items-center justify-between gap-3 cursor-pointer" data-motion-cover-setting>
        <div class="min-w-0">
          <div class="text-[14px] font-medium text-[var(--text-primary)] leading-snug">
            {{ t('settings.motionCoverTitle') }}
          </div>
          <div class="text-[11px] text-[var(--text-secondary)] leading-snug mt-0.5">
            {{ t('settings.motionCoverSub') }}
          </div>
        </div>
        <input
          v-model="settings.motionCoverEnabled"
          type="checkbox"
          class="ios-switch shrink-0"
          data-motion-cover-toggle
        />
      </label>

      <!-- Motion-cover diagnostics: findable here, not buried in the
           signal-path panel (v2.8.1) -->
      <MotionCoverDiagnostics :active="props.active" />

      <!-- HR badge style (v2.5, Salt-Player-style custom gold mark) -->
      <div class="px-4 py-3 space-y-2.5" data-hr-badge-style-setting>
        <div class="min-w-0">
          <div class="text-[14px] font-medium text-[var(--text-primary)] leading-snug">
            {{ t('settings.hrBadgeStyleTitle') }}
          </div>
          <div class="text-[11px] text-[var(--text-secondary)] leading-snug mt-0.5">
            {{ t('settings.hrBadgeStyleSub') }}
          </div>
        </div>
        <div class="flex gap-2">
          <button
            v-for="opt in (['gold', 'silver', 'outline'] as const)"
            :key="opt"
            type="button"
            class="px-3 py-1.5 rounded-full text-[12px] am-tap border"
            :class="
              settings.hrBadgeStyle === opt
                ? 'am-accent-bg border-transparent'
                : 'bg-transparent text-[var(--text-secondary)] border-[var(--hairline)]'
            "
            :data-hr-badge-style-option="opt"
            @click="settings.hrBadgeStyle = opt"
          >
            {{ t(opt === 'gold' ? 'settings.hrBadgeGold' : opt === 'silver' ? 'settings.hrBadgeSilver' : 'settings.hrBadgeOutline') }}
          </button>
        </div>
      </div>

      <!-- Main-interface cover wallpaper material -->
      <label class="px-4 py-3 flex items-center justify-between gap-3 cursor-pointer" data-cover-wallpaper-setting>
        <div class="min-w-0">
          <div class="text-[14px] font-medium text-[var(--text-primary)] leading-snug">
            {{ t('settings.coverWallpaperTitle') }}
          </div>
          <div class="text-[11px] text-[var(--text-secondary)] leading-snug mt-0.5">
            {{ t('settings.coverWallpaperSub') }}
          </div>
        </div>
        <input
          v-model="settings.coverWallpaperEnabled"
          type="checkbox"
          class="ios-switch shrink-0"
          data-cover-wallpaper-toggle
        />
      </label>

      <!-- Default Landscape Stage Mode -->
      <div
        v-if="landscapeDefaultModeOptions.length > 0"
        class="px-4 py-3 space-y-2.5"
        data-landscape-default-mode-setting
      >
        <div class="flex items-center gap-2.5">
          <span class="st-badge st-tone-indigo">
            <Icon :icon="iconDeviceMobile" class="w-4 h-4" />
          </span>
          <span class="text-[14px] font-medium text-[var(--text-primary)] truncate">
            {{ t('settings.landscapeDefaultMode') }}
          </span>
        </div>
        <SegmentedControl v-model="effectiveLandscapeDefaultMode" :options="landscapeDefaultModeOptions" />
      </div>
      <button
        v-else
        type="button"
        class="w-full px-4 py-3 flex items-center justify-between gap-3 text-left am-tap bg-transparent border-0"
        data-landscape-plugin-hint
        @click="emit('switch-to-plugins')"
      >
        <div class="flex items-center gap-2.5 min-w-0">
          <span class="st-badge st-tone-indigo">
            <Icon :icon="iconDeviceMobile" class="w-4 h-4" />
          </span>
          <div class="min-w-0">
            <div class="text-[14px] font-medium text-[var(--text-primary)] leading-snug">
              {{ t('settings.landscapeDefaultMode') }}
            </div>
            <div class="text-[11px] text-[var(--text-secondary)] leading-snug truncate mt-0.5">
              {{ t('settings.landscapeDecoupledHint') }}
            </div>
          </div>
        </div>
        <span class="text-[12px] font-semibold am-accent-text shrink-0 inline-flex items-center gap-0.5">
          <span>{{ t('settings.enableAction') }}</span>
          <Icon :icon="iconChevronRight" class="w-3.5 h-3.5" />
        </span>
      </button>

      <!-- Folded Lyrics Display & Style Summary Row -->
      <div data-lyrics-display-fold>
        <button
          type="button"
          class="w-full px-4 py-3 bg-transparent border-0 flex items-center justify-between gap-2.5 text-left am-row-press"
          @click="echoSystem.haptic('selection'); showLyricsDisplayPanel = !showLyricsDisplayPanel"
        >
          <div class="flex items-center gap-2.5 min-w-0">
            <span class="st-badge st-tone-rose">
              <Icon :icon="iconMessageQuote" class="w-4 h-4" />
            </span>
            <div class="min-w-0">
              <div class="text-[14px] font-medium text-[var(--text-primary)] truncate">
                {{ t('settings.lyricsDisplayTitle') }}
              </div>
              <div class="text-[11px] text-[var(--text-secondary)] truncate mt-0.5">
                {{ t('settings.lyricsDisplaySub') }}
              </div>
            </div>
          </div>
          <div class="flex items-center gap-1.5 shrink-0">
            <span class="px-2 py-0.5 rounded-full bg-[var(--bg-subtle)] text-[11px] font-medium text-[var(--text-secondary)]">
              {{ lyricsSummaryBadge }}
            </span>
            <Icon
              :icon="iconChevronDown"
              class="w-3.5 h-3.5 opacity-70 transition-transform"
              :class="{ 'rotate-180': showLyricsDisplayPanel }"
            />
          </div>
        </button>

        <SmoothCollapse :open="showLyricsDisplayPanel">
          <div class="px-4 pb-3.5 pt-0.5">
            <div class="st-inset-box divide-y divide-[var(--hairline)]">
              <div class="p-3 space-y-2">
                <div class="text-[12.5px] font-semibold text-[var(--text-secondary)]">{{ t('settings.lyricSize') }}</div>
                <SegmentedControl v-model="settings.lyricFontSize" :options="lyricSizeOptions" />
              </div>

              <div class="p-3 space-y-2" data-lyric-render-mode-setting>
                <div class="text-[12.5px] font-semibold text-[var(--text-secondary)]">{{ t('settings.lyricRenderMode') }}</div>
                <SegmentedControl v-model="effectiveLyricRenderMode" :options="lyricRenderModeOptions" />
              </div>

              <label class="p-3 flex items-center justify-between gap-3 cursor-pointer" data-romanization-setting>
                <div class="min-w-0">
                  <div class="text-[13px] font-medium text-[var(--text-primary)] leading-snug">{{ t('settings.showRomanization') }}</div>
                  <div class="text-[11px] text-[var(--text-secondary)] leading-snug truncate mt-0.5">{{ t('settings.showRomanizationSub') }}</div>
                </div>
                <input v-model="settings.showRomanization" type="checkbox" class="ios-switch shrink-0" />
              </label>

              <label class="p-3 flex items-center justify-between gap-3 cursor-pointer">
                <div class="min-w-0">
                  <div class="text-[13px] font-medium text-[var(--text-primary)] leading-snug">{{ t('settings.coverLyrics') }}</div>
                  <div class="text-[11px] text-[var(--text-secondary)] leading-snug truncate mt-0.5">{{ t('settings.coverLyricsSub') }}</div>
                </div>
                <input v-model="settings.showCoverLyricsPreview" type="checkbox" class="ios-switch shrink-0" />
              </label>

              <div v-if="settings.showCoverLyricsPreview" class="p-3 space-y-2" data-cover-lyric-size-setting>
                <div class="text-[12.5px] font-semibold text-[var(--text-secondary)]">{{ t('settings.coverLyricSize') }}</div>
                <SegmentedControl v-model="settings.coverLyricsFontSize" :options="lyricSizeOptions" />
              </div>

              <label class="p-3 flex items-center justify-between gap-3 cursor-pointer" data-spectrum-bars-setting>
                <div class="min-w-0">
                  <div class="text-[13px] font-medium text-[var(--text-primary)] leading-snug">{{ t('settings.spectrumBars') }}</div>
                  <div class="text-[11px] text-[var(--text-secondary)] leading-snug truncate mt-0.5">{{ t('settings.spectrumBarsSub') }}</div>
                </div>
                <input v-model="settings.spectrumBarsEnabled" type="checkbox" class="ios-switch shrink-0" />
              </label>

              <template v-if="settings.spectrumBarsEnabled">
                <div class="p-3 space-y-2" data-spectrum-density-setting>
                  <div class="text-[12.5px] font-semibold text-[var(--text-secondary)]">{{ t('settings.spectrumBarsDensity') }}</div>
                  <SegmentedControl v-model="settings.spectrumBarsDensity" :options="spectrumDensityOptions" />
                </div>

                <div class="p-3 space-y-2" data-spectrum-height-setting>
                  <div class="text-[12.5px] font-semibold text-[var(--text-secondary)]">{{ t('settings.spectrumBarsHeight') }}</div>
                  <SegmentedControl v-model="settings.spectrumBarsHeight" :options="spectrumHeightOptions" />
                </div>

                <label class="p-3 flex items-center justify-between gap-3 cursor-pointer" data-spectrum-mirror-setting>
                  <div class="min-w-0">
                    <div class="text-[13px] font-medium text-[var(--text-primary)] leading-snug">{{ t('settings.spectrumBarsMirror') }}</div>
                    <div class="text-[11px] text-[var(--text-secondary)] leading-snug truncate mt-0.5">{{ t('settings.spectrumBarsMirrorSub') }}</div>
                  </div>
                  <input v-model="settings.spectrumBarsMirror" type="checkbox" class="ios-switch shrink-0" />
                </label>
              </template>

              <div class="p-3 space-y-2" data-default-playlist-sort-setting>
                <div class="text-[12.5px] font-semibold text-[var(--text-secondary)]">{{ t('settings.playlistSortDefault') }}</div>
                <SegmentedControl v-model="settings.defaultPlaylistSort" :options="defaultPlaylistSortOptions" />
              </div>

              <label class="p-3 flex items-center justify-between gap-3 cursor-pointer">
                <div class="min-w-0">
                  <div class="text-[13px] font-medium text-[var(--text-primary)] leading-snug">{{ t('settings.lockLyrics') }}</div>
                  <div class="text-[11px] text-[var(--text-secondary)] leading-snug truncate mt-0.5">{{ t('settings.lockLyricsSub') }}</div>
                </div>
                <input v-model="settings.showLockScreenLyrics" type="checkbox" class="ios-switch shrink-0" />
              </label>

              <div class="p-3 space-y-2" data-keep-screen-on-setting>
                <div class="flex items-center gap-2">
                  <Icon :icon="iconSun" class="w-3.5 h-3.5 text-[#e08200] shrink-0" />
                  <div class="min-w-0">
                    <div class="text-[13px] font-medium text-[var(--text-primary)] leading-snug">
                      {{ t('settings.keepScreenOnTitle') }}
                    </div>
                    <div class="text-[11px] text-[var(--text-secondary)] leading-snug mt-0.5">
                      {{ t('settings.keepScreenOnSub') }}
                    </div>
                  </div>
                </div>
                <SegmentedControl v-model="settings.keepScreenOnMode" :options="keepScreenOnOptions" />
              </div>
            </div>
          </div>
        </SmoothCollapse>
      </div>

      <!-- Native Desktop Floating Lyrics -->
      <div class="px-4 py-3 space-y-3" data-desktop-lyrics-card>
        <label class="flex items-center justify-between gap-3 cursor-pointer">
          <div class="flex items-center gap-2.5 min-w-0 flex-1">
            <span class="st-badge st-tone-teal">
              <Icon :icon="iconAppWindow" class="w-4 h-4" />
            </span>
            <div class="min-w-0">
              <div class="flex items-center gap-1.5 text-[14px] font-medium text-[var(--text-primary)]">
                <span class="truncate">{{ t('settings.desktopLyrics') }}</span>
                <span
                  v-if="settings.desktopLyricsEnabled"
                  class="w-2 h-2 rounded-full shrink-0"
                  :class="lockScreenPermGranted ? 'bg-[#34c759]' : 'bg-[#ff9500]'"
                />
              </div>
              <div class="text-[11px] text-[var(--text-secondary)] leading-snug truncate mt-0.5">
                {{ t('settings.desktopLyricsSub') }}
              </div>
            </div>
          </div>
          <input
            :checked="settings.desktopLyricsEnabled"
            type="checkbox"
            class="ios-switch shrink-0"
            @change="handleToggleDesktopLyrics"
          />
        </label>

        <SmoothCollapse :open="settings.desktopLyricsEnabled">
          <div class="st-inset-box p-3 space-y-3" data-desktop-lyrics-controls>
            <div class="grid grid-cols-1 gap-2">
              <button
                type="button"
                class="h-8.5 px-3 rounded-xl am-accent-bg text-[var(--accent-fg)] text-[12px] font-semibold border-0 inline-flex items-center justify-center gap-1 am-tap truncate"
                @click="handlePreviewDesktopLyrics"
              >
                <Icon :icon="iconEye" class="w-3.5 h-3.5 shrink-0" />
                <span class="truncate">{{ t('settings.btnPreviewDesktopLyrics') }}</span>
              </button>
              <button
                type="button"
                class="h-8.5 px-3 rounded-xl bg-[var(--bg-card)] text-[var(--text-primary)] text-[12px] font-semibold border-0 inline-flex items-center justify-center gap-1 am-tap truncate shadow-xs"
                @click="lockScreenPermGranted ? handleUnlockDesktopLyrics() : handleOpenLockScreenPerm()"
              >
                <Icon :icon="iconLockOpen" class="w-3.5 h-3.5 shrink-0" />
                <span class="truncate">
                  {{ lockScreenPermGranted ? t('settings.btnUnlockDesktopLyrics') : t('settings.btnOverlayPerm') }}
                </span>
              </button>
            </div>

            <div class="space-y-1.5">
              <div class="text-[12px] font-medium text-[var(--text-secondary)]">{{ t('settings.desktopLyricsStyle') }}</div>
              <SegmentedControl v-model="settings.desktopLyricsStyle" :options="desktopLyricsStyleOptions" />
            </div>

            <label class="flex items-center justify-between gap-3 cursor-pointer">
              <div class="min-w-0">
                <div class="text-[13px] font-medium text-[var(--text-primary)] leading-snug">{{ t('settings.desktopLyricsShowInApp') }}</div>
                <div class="text-[11px] text-[var(--text-secondary)] truncate mt-0.5">{{ t('settings.desktopLyricsShowInAppSub') }}</div>
              </div>
              <input v-model="settings.desktopLyricsShowInApp" type="checkbox" class="ios-switch shrink-0" />
            </label>

            <label class="flex items-center justify-between gap-3 cursor-pointer">
              <div class="min-w-0">
                <div class="text-[13px] font-medium text-[var(--text-primary)] leading-snug">{{ t('settings.desktopLyricsDualLine') }}</div>
                <div class="text-[11px] text-[var(--text-secondary)] truncate mt-0.5">{{ t('settings.desktopLyricsDualLineSub') }}</div>
              </div>
              <input v-model="settings.desktopLyricsDualLine" type="checkbox" class="ios-switch shrink-0" />
            </label>

            <div class="space-y-1.5">
              <div class="text-[12px] font-medium text-[var(--text-secondary)]">{{ t('settings.desktopLyricsSize') }}</div>
              <SegmentedControl v-model="settings.desktopLyricsFontSize" :options="lyricSizeOptions" />
            </div>

            <div class="space-y-1.5">
              <div class="text-[12px] font-medium text-[var(--text-secondary)]">{{ t('settings.desktopLyricsColor') }}</div>
              <SegmentedControl v-model="settings.desktopLyricsColor" :options="desktopLyricsColorOptions" />
            </div>
          </div>
        </SmoothCollapse>
      </div>
    </div>
  </section>

  <!-- Group: 播放介面 (v2.8.1 歌詞字級/置中、流光主題、隱藏狀態欄) -->
  <section class="space-y-2" data-settings-player-ui>
    <div class="st-group-head">
      <span class="st-group-dot st-tone-indigo">
        <Icon :icon="iconSparkles" class="w-3.5 h-3.5" />
      </span>
      <span class="st-group-title">{{ t('settings.playerUiGroup') }}</span>
    </div>

    <div class="st-card divide-y divide-[var(--hairline)]">
      <!-- 歌詞字級滑桿（帶數字，即時生效） -->
      <div class="px-4 py-3.5 space-y-2.5" data-lyric-font-px-setting>
        <div class="flex items-center justify-between gap-3">
          <div class="min-w-0">
            <div class="text-[14px] font-medium text-[var(--text-primary)] leading-snug">
              {{ t('settings.lyricFontPx') }}
            </div>
            <div class="text-[11px] text-[var(--text-secondary)] leading-snug mt-0.5">
              {{ t('settings.lyricFontPxSub') }}
            </div>
          </div>
          <span
            class="px-2.5 py-1 rounded-full bg-[var(--bg-subtle)] text-[13px] font-bold tabular-nums text-[var(--text-primary)] shrink-0"
            data-lyric-font-px-value
          >
            {{ settings.lyricFontSizePx }}
          </span>
        </div>
        <div class="flex items-center gap-3">
          <span class="text-[11px] text-[var(--text-tertiary)] tabular-nums shrink-0">16</span>
          <input
            type="range"
            min="16"
            max="36"
            step="1"
            :value="settings.lyricFontSizePx"
            class="st-range flex-1"
            :aria-label="t('settings.lyricFontPx')"
            data-lyric-font-px-slider
            @input="onLyricFontPxInput"
          />
          <span class="text-[11px] text-[var(--text-tertiary)] tabular-nums shrink-0">36</span>
        </div>
        <p
          class="text-center font-bold text-[var(--text-primary)] leading-snug m-0 transition-[font-size] duration-150"
          :style="{ fontSize: `${settings.lyricFontSizePx}px` }"
          data-lyric-font-px-preview
        >
          {{ t('settings.lyricFontPx') }}
        </p>
      </div>

      <!-- 歌詞置中對齊 -->
      <label class="px-4 py-3 flex items-center justify-between gap-3 cursor-pointer" data-lyric-centered-setting>
        <div class="min-w-0">
          <div class="text-[14px] font-medium text-[var(--text-primary)] leading-snug">
            {{ t('settings.lyricCentered') }}
          </div>
          <div class="text-[11px] text-[var(--text-secondary)] leading-snug mt-0.5">
            {{ t('settings.lyricCenteredSub') }}
          </div>
        </div>
        <input
          v-model="settings.lyricCentered"
          type="checkbox"
          class="ios-switch shrink-0"
          data-lyric-centered-toggle
        />
      </label>

      <!-- 流光主題三選 -->
      <div class="px-4 py-3.5 space-y-2.5" data-fluid-theme-setting>
        <div class="min-w-0">
          <div class="text-[14px] font-medium text-[var(--text-primary)] leading-snug">
            {{ t('settings.fluidTheme') }}
          </div>
          <div class="text-[11px] text-[var(--text-secondary)] leading-snug mt-0.5">
            {{ t('settings.fluidThemeSub') }}
          </div>
        </div>
        <SegmentedControl v-model="settings.fluidThemeMode" :options="fluidThemeOptions" />
      </div>

      <!-- 動態流光開關 -->
      <label class="px-4 py-3 flex items-center justify-between gap-3 cursor-pointer" data-fluid-dynamic-setting>
        <div class="min-w-0">
          <div class="text-[14px] font-medium text-[var(--text-primary)] leading-snug">
            {{ t('settings.fluidDynamic') }}
          </div>
          <div class="text-[11px] text-[var(--text-secondary)] leading-snug mt-0.5">
            {{ t('settings.fluidDynamicSub') }}
          </div>
        </div>
        <input
          v-model="settings.fluidDynamicEnabled"
          type="checkbox"
          class="ios-switch shrink-0"
          data-fluid-dynamic-toggle
        />
      </label>

      <!-- 播放時隱藏狀態欄 -->
      <label class="px-4 py-3 flex items-center justify-between gap-3 cursor-pointer" data-hide-status-bar-setting>
        <div class="min-w-0">
          <div class="text-[14px] font-medium text-[var(--text-primary)] leading-snug">
            {{ t('settings.hideStatusBar') }}
          </div>
          <div class="text-[11px] text-[var(--text-secondary)] leading-snug mt-0.5">
            {{ t('settings.hideStatusBarSub') }}
          </div>
        </div>
        <input
          v-model="settings.hideStatusBarInPlayer"
          type="checkbox"
          class="ios-switch shrink-0"
          data-hide-status-bar-toggle
        />
      </label>
    </div>
  </section>

  <!-- Group: 曲庫管理 (v2.6 Local Library Management & Annual Report) -->
  <section class="space-y-2" data-settings-library>
    <div class="st-group-head">
      <span class="st-group-dot st-tone-teal">
        <Icon :icon="iconFolder" class="w-3.5 h-3.5" />
      </span>
      <span class="st-group-title">{{ tt('libraryV26.title', '曲庫管理') }}</span>
    </div>

    <div class="st-card">
      <div data-library-fold>
        <button
          type="button"
          class="w-full px-4 py-3 bg-transparent border-0 flex items-center justify-between gap-2.5 text-left am-row-press"
          :aria-expanded="showLibraryPanel"
          @click="echoSystem.haptic('selection'); showLibraryPanel = !showLibraryPanel"
        >
          <div class="flex items-center gap-2.5 min-w-0">
            <span class="st-badge st-tone-teal">
              <Icon :icon="iconFolder" class="w-4 h-4" />
            </span>
            <div class="min-w-0">
              <div class="text-[14px] font-medium text-[var(--text-primary)] truncate">
                {{ tt('libraryV26.title', '曲庫管理') }}
              </div>
              <div class="text-[11px] text-[var(--text-secondary)] leading-snug truncate mt-0.5">
                {{ tt('libraryV26.sub', '隱藏歌曲或資料夾、過濾短曲目、M3U8 匯出入與年度報告') }}
              </div>
            </div>
          </div>
          <div class="flex items-center gap-1.5 text-[12.5px] text-[var(--text-secondary)] shrink-0">
            <span
              v-if="settings.hiddenSongKeys.length + settings.hiddenFolders.length > 0"
              class="font-medium tabular-nums"
            >
              {{
                tt('libraryV26.hiddenCount', '已隱藏 {count} 項', {
                  count: settings.hiddenSongKeys.length + settings.hiddenFolders.length,
                })
              }}
            </span>
            <Icon
              :icon="iconChevronDown"
              class="w-3.5 h-3.5 opacity-70 transition-transform duration-200"
              :class="{ 'rotate-180': showLibraryPanel }"
            />
          </div>
        </button>
        <SmoothCollapse :open="showLibraryPanel">
          <LibraryManagementPanel v-if="showLibraryPanel" />
        </SmoothCollapse>
      </div>
    </div>
  </section>

  <!-- Group 3: 存储与系统 (Audio Cache, Snapshot Cache, System Perms & JSON Backup) -->
  <section class="space-y-2">
    <div class="st-group-head">
      <span class="st-group-dot st-tone-green">
        <Icon :icon="iconDatabase" class="w-3.5 h-3.5" />
      </span>
      <span class="st-group-title">{{ t('settings.groupSystem') }}</span>
    </div>

    <div class="st-card divide-y divide-[var(--hairline)]">
      <!-- Audio Cache -->
      <div class="px-4 py-3.5 space-y-2.5">
        <div class="flex items-center justify-between gap-3">
          <div class="flex items-center gap-2.5 min-w-0">
            <span class="st-badge st-tone-green">
              <Icon :icon="iconDatabase" class="w-4 h-4" />
            </span>
            <div class="min-w-0">
              <div class="text-[14px] font-medium text-[var(--text-primary)] truncate">{{ t('settings.cacheTitle') }}</div>
              <div class="text-[11px] text-[var(--text-secondary)] tabular-nums truncate mt-0.5">
                {{ t('settings.cacheSub', { used: cacheUsedLabel, limit: cacheLimitLabel }) }}
              </div>
            </div>
          </div>
          <button
            type="button"
            class="px-3 h-7.5 rounded-full bg-[var(--bg-subtle)] text-[12px] font-semibold text-[var(--text-primary)] border-0 am-tap shrink-0"
            :disabled="clearingCache"
            @click="handleClearAudioCache"
          >
            {{ clearingCache ? t('settings.btnClearing') : t('settings.btnClear') }}
          </button>
        </div>
        <div v-if="settings.audioCacheMaxMb > 0" class="h-[6px] rounded-full bg-[var(--bg-subtle)] overflow-hidden">
          <div class="h-full rounded-full st-cache-fill transition-all duration-300" :style="{ width: `${cacheUsagePercent}%` }" />
        </div>
        <SegmentedControl
          :model-value="settings.audioCacheMaxMb"
          :options="audioCacheOptions"
          tabular-nums
          @change="handleSelectCacheLimit"
        />
      </div>

      <!-- Playlist & Home Snapshot Cache -->
      <div class="px-4 py-3 flex items-center justify-between gap-3">
        <div class="flex items-center gap-2.5 min-w-0">
          <span class="st-badge st-tone-amber">
            <Icon :icon="iconFolder" class="w-4 h-4" />
          </span>
          <div class="min-w-0">
            <div class="text-[14px] font-medium text-[var(--text-primary)] truncate">{{ t('settings.snapshotCacheTitle') }}</div>
            <div class="text-[11px] text-[var(--text-secondary)] tabular-nums truncate mt-0.5">
              {{ t('settings.snapshotCacheSub', { count: snapshotPlaylistCount, size: snapshotUsedLabel }) }}
            </div>
          </div>
        </div>
        <button
          type="button"
          class="px-3 h-7.5 rounded-full bg-[var(--bg-subtle)] text-[12px] font-semibold text-[var(--text-primary)] border-0 am-tap shrink-0"
          :disabled="clearingSnapshots"
          @click="handleClearSnapshotCache"
        >
          {{ clearingSnapshots ? t('settings.btnClearing') : t('settings.btnClear') }}
        </button>
      </div>

      <!-- Folded Subpanel 1: Notification & Background Keep-Alive -->
      <div>
        <button
          type="button"
          class="w-full px-4 py-3 bg-transparent border-0 flex items-center justify-between gap-2.5 text-left am-row-press"
          @click="echoSystem.haptic('selection'); showSystemPermPanel = !showSystemPermPanel"
        >
          <div class="flex items-center gap-2.5 min-w-0">
            <span class="st-badge st-tone-indigo">
              <Icon :icon="iconDeviceMobile" class="w-4 h-4" />
            </span>
            <span class="text-[14px] font-medium text-[var(--text-primary)] truncate">{{ t('settings.systemAndPermissions') }}</span>
          </div>
          <div class="flex items-center gap-1.5 shrink-0">
            <span
              class="px-2 py-0.5 rounded-full text-[10.5px] font-semibold inline-flex items-center gap-1"
              :class="
                notifGranted && batteryUnrestricted
                  ? 'pt-tone-success'
                  : 'pt-tone-warning'
              "
            >
              <span
                class="w-1.5 h-1.5 rounded-full"
                :class="notifGranted && batteryUnrestricted ? 'bg-[#34c759]' : 'bg-[#ff9500]'"
              />
              <span>{{ notifGranted && batteryUnrestricted ? t('settings.permStatusReady') : t('settings.permStatusPending') }}</span>
            </span>
            <Icon
              :icon="iconChevronDown"
              class="w-3.5 h-3.5 transition-transform opacity-70"
              :class="{ 'rotate-180': showSystemPermPanel }"
            />
          </div>
        </button>
        <SmoothCollapse :open="showSystemPermPanel">
          <div class="px-4 pb-3.5 pt-0.5 space-y-2.5">
            <div class="text-[11px] text-[var(--text-secondary)] leading-relaxed">
              {{ notifGranted ? t('settings.mediaControlSubGranted') : t('settings.mediaControlSubDenied') }}
            </div>
            <div class="grid gap-2" :class="notifGranted ? 'grid-cols-2' : 'grid-cols-1'">
              <button
                type="button"
                class="h-8.5 px-3 rounded-xl text-[12px] font-semibold border-0 am-tap truncate"
                :class="notifGranted ? 'bg-[var(--bg-subtle)] text-[var(--text-primary)]' : 'am-accent-bg text-[var(--accent-fg)]'"
                @click="handleMediaControlAction"
              >
                {{ notifGranted ? t('settings.btnNotif') : t('common.open') }}
              </button>
              <button
                v-if="notifGranted"
                type="button"
                class="h-8.5 px-3 rounded-xl bg-[var(--bg-subtle)] text-[12px] font-semibold border-0 inline-flex items-center justify-center am-tap truncate"
                :class="batteryUnrestricted ? 'text-[var(--tone-success-fg)]' : 'text-[var(--tone-warning-fg)]'"
                @click="handleOpenAppBatterySettings"
              >
                <span class="w-1.5 h-1.5 rounded-full mr-1.5 shrink-0" :class="batteryUnrestricted ? 'bg-[#34c759]' : 'bg-[#ff9500]'" />
                <span class="truncate">{{ batteryUnrestricted ? `${t('settings.btnKeepAlive')} · 已放行` : `${t('settings.btnKeepAlive')} · 待放行` }}</span>
              </button>
            </div>
            <button
              type="button"
              class="w-full h-8.5 px-3 rounded-xl bg-[var(--bg-subtle)] text-[12px] font-semibold text-[var(--text-primary)] border-0 inline-flex items-center justify-center gap-1.5 am-tap truncate"
              data-oem-bg-settings-btn
              @click="handleOpenOemBgSettings"
            >
              <Icon :icon="iconShieldCheck" class="w-3.5 h-3.5 am-accent-text shrink-0" />
              <span class="truncate">{{ t('settings.oemBgKeepAliveBtn') }}</span>
            </button>
            <p class="m-0 text-[11px] text-[var(--text-tertiary)] leading-relaxed">
              {{ t('settings.oemBgKeepAliveHint', { rom: romInfo?.romDisplayName || 'Android' }) }}
            </p>

            <!-- Collapsible Zero-Permission Playback Flight Recorder & OS Exit Reason Audit -->
            <div class="pt-1 space-y-2" data-bg-diag-section>
              <button
                type="button"
                class="w-full h-8.5 px-3 rounded-xl bg-[var(--bg-subtle)] border-0 flex items-center justify-between gap-2 text-[12px] font-semibold text-[var(--text-primary)] am-row-press"
                data-bg-diag-toggle
                @click="toggleBgDiagPanel"
              >
                <span class="inline-flex items-center gap-1.5 min-w-0 truncate">
                  <Icon :icon="iconActivity" class="w-3.5 h-3.5 am-accent-text shrink-0" />
                  <span class="truncate">{{ t('settings.bgDiagToggle') }}</span>
                </span>
                <Icon
                  :icon="iconChevronDown"
                  class="w-3.5 h-3.5 shrink-0 opacity-70 transition-transform duration-200"
                  :class="{ 'rotate-180': showBgDiagPanel }"
                />
              </button>

              <SmoothCollapse :open="showBgDiagPanel">
                <div class="st-inset-box p-3 space-y-2.5" data-bg-diag-panel>
                  <p class="m-0 text-[10.5px] text-[var(--text-secondary)] leading-relaxed">
                    {{ t('settings.bgDiagHint') }}
                  </p>

                  <div v-if="bgDiagReport?.live" class="flex flex-wrap items-center gap-1.5 text-[10.5px] font-semibold">
                    <span class="px-2 py-0.5 rounded-full bg-[var(--bg-card)] text-[var(--text-secondary)]">
                      {{ bgDiagReport.live.dualDeckActive ? '前臺雙軌混音' : '單軌無縫模式' }}
                    </span>
                    <span class="px-2 py-0.5 rounded-full bg-[var(--bg-card)] text-[var(--text-secondary)] tabular-nums">
                      目錄 {{ bgDiagReport.live.catalogSize ?? 0 }} 首
                    </span>
                    <span class="px-2 py-0.5 rounded-full bg-[var(--bg-card)] text-[var(--text-secondary)] tabular-nums">
                      預解 {{ bgDiagReport.live.queuedCount ?? 0 }} 首
                    </span>
                  </div>

                  <pre
                    class="m-0 p-2.5 rounded-xl bg-[var(--bg-card)] text-[10.5px] leading-relaxed text-[var(--text-secondary)] font-mono whitespace-pre-wrap break-all max-h-48 overflow-y-auto select-text"
                    data-bg-diag-log
                  >{{ bgDiagReport?.formattedText || t('settings.bgDiagEmpty') }}</pre>

                  <div class="grid grid-cols-3 gap-1.5">
                    <button
                      type="button"
                      class="h-7.5 px-2 rounded-xl bg-[var(--bg-card)] text-[11.5px] font-semibold text-[var(--text-primary)] border-0 inline-flex items-center justify-center gap-1 am-tap"
                      :disabled="bgDiagLoading"
                      @click="refreshBgDiagnostics"
                    >
                      <Icon :icon="iconRefresh" class="w-3.5 h-3.5 shrink-0" :class="{ 'animate-spin': bgDiagLoading }" />
                      <span>{{ t('settings.bgDiagRefresh') }}</span>
                    </button>
                    <button
                      type="button"
                      class="h-7.5 px-2 rounded-xl am-accent-bg text-[var(--accent-fg)] text-[11.5px] font-semibold border-0 inline-flex items-center justify-center gap-1 am-tap"
                      @click="handleCopyBgDiagnostics"
                    >
                      <Icon :icon="iconCopy" class="w-3.5 h-3.5 shrink-0" />
                      <span>{{ t('settings.bgDiagCopy') }}</span>
                    </button>
                    <button
                      type="button"
                      class="h-7.5 px-2 rounded-xl bg-[var(--bg-card)] text-[11.5px] font-semibold text-[var(--text-secondary)] border-0 inline-flex items-center justify-center gap-1 am-tap"
                      @click="handleClearBgDiagnostics"
                    >
                      <Icon :icon="iconTrash" class="w-3.5 h-3.5 shrink-0" />
                      <span>{{ t('settings.bgDiagClear') }}</span>
                    </button>
                  </div>
                </div>
              </SmoothCollapse>
            </div>
          </div>
        </SmoothCollapse>
      </div>

      <!-- Folded Subpanel 2: JSON Backup & Restore -->
      <div>
        <button
          type="button"
          class="w-full px-4 py-3 bg-transparent border-0 flex items-center justify-between gap-2.5 text-left am-row-press"
          @click="echoSystem.haptic('selection'); showBackupPanel = !showBackupPanel"
        >
          <div class="flex items-center gap-2.5 min-w-0">
            <span class="st-badge st-tone-teal">
              <Icon :icon="iconFileExport" class="w-4 h-4" />
            </span>
            <span class="text-[14px] font-medium text-[var(--text-primary)] truncate">{{ t('settings.backupEntryTitle') }}</span>
          </div>
          <Icon
            :icon="iconChevronDown"
            class="w-3.5 h-3.5 shrink-0 transition-transform opacity-70"
            :class="{ 'rotate-180': showBackupPanel }"
          />
        </button>
        <SmoothCollapse :open="showBackupPanel">
          <div class="px-4 pb-3.5 pt-0.5 space-y-2.5">
            <div class="text-[11px] text-[var(--text-secondary)] leading-snug">{{ t('settings.backupSub') }}</div>
            <div class="grid grid-cols-2 gap-2">
              <button
                type="button"
                class="h-8.5 px-3 rounded-xl bg-[var(--bg-subtle)] text-[12px] font-semibold am-accent-text border-0 inline-flex items-center justify-center gap-1 am-tap truncate"
                @click="handleExportBackup"
              >
                <Icon :icon="iconFileExport" class="w-3.5 h-3.5 shrink-0" />
                <span class="truncate">{{ t('settings.btnBackup') }}</span>
              </button>
              <button
                type="button"
                class="h-8.5 px-3 rounded-xl am-accent-bg text-[var(--accent-fg)] text-[12px] font-semibold border-0 inline-flex items-center justify-center gap-1 am-tap truncate"
                :disabled="importingBackup"
                @click="handleRestoreBackup"
              >
                <Icon :icon="iconFileImport" class="w-3.5 h-3.5 shrink-0" />
                <span class="truncate">{{ importingBackup ? t('common.loading') : t('settings.btnConfirmRestore') }}</span>
              </button>
            </div>
            <textarea
              v-model="importJsonText"
              rows="3"
              :placeholder="t('settings.restorePlaceholder')"
              class="w-full rounded-xl bg-[var(--bg-subtle)] p-2.5 text-[12px] text-[var(--text-primary)] border-0 outline-none resize-none"
            />
          </div>
        </SmoothCollapse>
      </div>
    </div>
  </section>

  <!-- Group 4: 更新与关于 (Version Hero Card, Auto-Check, Channels & Folded About) -->
  <section class="space-y-2.5" data-settings-update>
    <div class="st-group-head">
      <span class="st-group-dot st-tone-amber">
        <Icon :icon="iconDownload" class="w-3.5 h-3.5" />
      </span>
      <span class="st-group-title">{{ t('settings.groupUpdate') }}</span>
    </div>

    <div class="st-card divide-y divide-[var(--hairline)]">
      <!-- Hero Version Row -->
      <div class="px-4 py-3.5 space-y-2.5">
        <div class="flex items-center justify-between gap-3">
          <div class="flex items-center gap-3 min-w-0">
            <PureToneMark :size="40" class="rounded-[12px] shadow-xs shrink-0" />
            <div class="min-w-0">
              <div class="flex items-center gap-1.5">
                <span class="text-[15px] font-bold text-[var(--text-primary)] tabular-nums truncate">
                  Mein v{{ appVersion }}
                </span>
                <span class="px-2 py-0.5 rounded-full bg-[var(--bg-subtle)] text-[10px] font-semibold text-[var(--text-secondary)] shrink-0">
                  {{ settings.updateChannel === 'beta' ? t('update.releaseBetaShort') : t('update.releaseStable') }}
                </span>
                <span v-if="ui.availableUpdateVersion" class="w-2 h-2 rounded-full bg-[#ff3b30] shrink-0" />
              </div>
              <div class="text-[11px] text-[var(--text-secondary)] truncate mt-0.5">
                {{
                  ui.availableUpdateVersion
                    ? t('settings.updateStatusNew', { ver: ui.availableUpdateVersion })
                    : t('settings.updateStatusLatest')
                }}
              </div>
            </div>
          </div>
          <button
            type="button"
            class="h-8.5 px-3.5 rounded-full text-[12px] font-semibold border-0 inline-flex items-center gap-1.5 am-tap shrink-0"
            :class="ui.availableUpdateVersion ? 'am-accent-bg text-[var(--accent-fg)] shadow-xs' : 'bg-[var(--bg-subtle)] text-[var(--text-primary)]'"
            :disabled="checkingUpdate"
            @click="handleCheckUpdate"
          >
            <Icon :icon="checkingUpdate ? iconRefresh : iconDownload" class="w-3.5 h-3.5 shrink-0" :class="{ 'animate-spin': checkingUpdate }" />
            <span>
              {{
                checkingUpdate
                  ? t('about.checking')
                  : ui.availableUpdateVersion
                    ? t('update.newBadge', { ver: ui.availableUpdateVersion })
                    : t('about.checkUpdate')
              }}
            </span>
          </button>
        </div>

        <button
          type="button"
          class="w-full h-8.5 px-3 rounded-xl bg-[var(--bg-subtle)] border-0 flex items-center justify-between gap-2 text-[12px] font-semibold text-[var(--text-primary)] am-row-press"
          data-current-changelog-toggle
          @click="echoSystem.haptic('selection'); showCurrentChangelog = !showCurrentChangelog"
        >
          <span class="inline-flex items-center gap-1.5 min-w-0 truncate">
            <Icon :icon="iconFileText" class="w-3.5 h-3.5 am-accent-text shrink-0" />
            <span class="truncate">{{ showCurrentChangelog ? t('update.hideCurrentChangelog') : t('update.viewCurrentChangelog') }}</span>
          </span>
          <Icon :icon="iconChevronDown" class="w-3.5 h-3.5 shrink-0 transition-transform opacity-70" :class="{ 'rotate-180': showCurrentChangelog }" />
        </button>

        <SmoothCollapse :open="showCurrentChangelog">
          <div
            class="rounded-2xl bg-[var(--bg-subtle)] p-2.5 max-h-72 overflow-y-auto"
            data-current-changelog-body
          >
            <ChangelogCardView :markdown="currentChangelogBody || `v${appVersion}`" compact />
          </div>
        </SmoothCollapse>
      </div>

      <!-- Auto-check Update Toggle -->
      <label class="px-4 py-3 flex items-center justify-between gap-3 cursor-pointer">
        <div class="flex items-center gap-2.5 min-w-0">
          <span class="st-badge st-tone-blue">
            <Icon :icon="iconRefresh" class="w-4 h-4" />
          </span>
          <div class="min-w-0">
            <div class="text-[14px] font-medium text-[var(--text-primary)] leading-snug">{{ t('settings.autoCheckUpdate') }}</div>
            <div class="text-[11px] text-[var(--text-secondary)] leading-snug truncate mt-0.5">{{ t('settings.autoCheckUpdateSub') }}</div>
          </div>
        </div>
        <input v-model="settings.autoCheckUpdate" type="checkbox" class="ios-switch shrink-0" />
      </label>

      <!-- Collapsible Channel / Mirror -->
      <div data-update-channel-fold>
        <button
          type="button"
          class="w-full px-4 py-3 bg-transparent border-0 flex items-center justify-between gap-2.5 text-left am-row-press"
          @click="echoSystem.haptic('selection'); showUpdateRoutePanel = !showUpdateRoutePanel"
        >
          <div class="flex items-center gap-2.5 min-w-0">
            <span class="st-badge st-tone-amber">
              <Icon :icon="iconWorld" class="w-4 h-4" />
            </span>
            <span class="text-[14px] font-medium text-[var(--text-primary)] truncate">{{ t('update.channel') }}</span>
          </div>
          <div class="flex items-center gap-1 text-[12px] text-[var(--text-secondary)] shrink-0">
            <span>
              {{ settings.updateChannel === 'beta' ? t('update.releaseBetaShort') : t('update.releaseStable') }} ·
              {{ settings.updateMirrorMode === 'direct' ? t('update.channelDirect') : t('update.channelAuto') }}
            </span>
            <Icon :icon="iconChevronDown" class="w-3.5 h-3.5 transition-transform opacity-70" :class="{ 'rotate-180': showUpdateRoutePanel }" />
          </div>
        </button>

        <SmoothCollapse :open="showUpdateRoutePanel">
          <div class="px-4 pb-3.5 pt-0.5 space-y-2.5">
            <div class="space-y-1.5">
              <div class="text-[11.5px] font-medium text-[var(--text-secondary)]">{{ t('update.releaseChannelLabel') }}</div>
              <SegmentedControl v-model="settings.updateChannel" :options="releaseChannelOptions" />
              <p class="text-[11px] text-[var(--text-tertiary)] leading-relaxed m-0">
                {{ settings.updateChannel === 'beta' ? t('update.releaseBetaHint') : t('update.releaseStableHint') }}
              </p>
            </div>
            <div class="space-y-1.5 pt-1">
              <div class="text-[11.5px] font-medium text-[var(--text-secondary)]">{{ t('update.routeLabel') }}</div>
              <SegmentedControl v-model="settings.updateMirrorMode" :options="mirrorOptions" />
            </div>
            <input
              v-model.trim="settings.customUpdateMirror"
              type="url"
              inputmode="url"
              :placeholder="t('update.customMirrorPlaceholder')"
              class="w-full h-9 px-3 rounded-xl bg-[var(--bg-subtle)] text-[12.5px] text-[var(--text-primary)] border-0 outline-none"
            />
            <p class="text-[11px] text-[var(--text-tertiary)] leading-relaxed m-0">{{ t('update.customMirrorHint') }}</p>
          </div>
        </SmoothCollapse>
      </div>

      <!-- Folded About / Brand / Author / Diagnostics Row -->
      <div>
        <button
          type="button"
          class="w-full px-4 py-3 bg-transparent border-0 flex items-center justify-between gap-2.5 text-left am-row-press"
          @click="echoSystem.haptic('selection'); showUpdateMorePanel = !showUpdateMorePanel"
        >
          <div class="flex items-center gap-2.5 min-w-0">
            <span class="st-badge st-tone-slate">
              <Icon :icon="iconInfoCircle" class="w-4 h-4" />
            </span>
            <span class="text-[14px] font-medium text-[var(--text-primary)] truncate">{{ t('settings.moreAboutEntryTitle') }}</span>
          </div>
          <div class="flex items-center gap-1.5 text-[12px] text-[var(--text-secondary)] shrink-0">
            <span>{{ t('settings.groupAbout') }}</span>
            <Icon :icon="iconChevronDown" class="w-3.5 h-3.5 transition-transform opacity-70" :class="{ 'rotate-180': showUpdateMorePanel }" />
          </div>
        </button>

        <SmoothCollapse :open="showUpdateMorePanel">
          <div class="px-4 pb-4 pt-1 space-y-3" data-settings-about>
            <!-- Compact Brand Card -->
            <div class="ml-about-hero relative rounded-[20px] px-4 py-3.5 overflow-hidden" data-brand-philosophy>
              <div class="ml-about-glow pointer-events-none absolute -top-12 -right-10 w-44 h-44 rounded-full" />
              <div class="relative z-10">
                <div class="flex items-center gap-3">
                  <PureToneMark :size="44" class="shadow-md rounded-[12px] shrink-0" />
                  <div class="min-w-0 flex-1">
                    <div class="flex items-center gap-2">
                      <span class="text-[16px] font-bold tracking-[0.04em] ml-about-title truncate">{{ t('app.fullName') }}</span>
                      <span class="px-2 py-0.5 rounded-full ml-about-meta-pill text-[10px] font-semibold tabular-nums shrink-0">
                        v{{ appVersion }} · GPL-3.0
                      </span>
                    </div>
                    <p class="m-0 mt-0.5 text-[11.5px] ml-about-copy truncate">{{ t('app.slogan') }}</p>
                  </div>
                </div>

                <div class="mt-3 pt-2.5 ml-about-divider flex items-center justify-between gap-2">
                  <button
                    type="button"
                    class="flex items-center gap-1.5 bg-transparent border-0 p-0 text-[12px] font-semibold ml-about-title am-tap min-w-0"
                    @click="echoSystem.haptic('selection'); showPhilosophy = !showPhilosophy"
                  >
                    <span class="truncate">{{ t('about.philosophyToggle') }}</span>
                    <Icon :icon="iconChevronDown" class="w-3.5 h-3.5 shrink-0 transition-transform duration-200 opacity-75" :class="{ 'rotate-180': showPhilosophy }" />
                  </button>
                  <button
                    type="button"
                    class="h-7 px-2.5 rounded-full ml-about-secondary-btn text-[11px] font-semibold inline-flex items-center gap-1 am-tap shrink-0"
                    @click="ui.replaySplash()"
                  >
                    <Icon :icon="iconSparkles" class="w-3 h-3 shrink-0" />
                    <span>{{ t('about.replaySplash') }}</span>
                  </button>
                </div>

                <SmoothCollapse :open="showPhilosophy">
                  <div class="mt-2.5 pt-2.5 ml-about-divider space-y-2">
                    <p class="m-0 flex items-start gap-2">
                      <span class="ml-about-char w-[18px] h-[18px] rounded-[5px] text-[10px] font-bold inline-flex items-center justify-center shrink-0 mt-[2px]">
                        {{ t('about.miChar') }}
                      </span>
                      <span class="text-[12px] leading-relaxed ml-about-copy">{{ t('about.miDesc') }}</span>
                    </p>
                    <p class="m-0 flex items-start gap-2">
                      <span class="ml-about-char w-[18px] h-[18px] rounded-[5px] text-[10px] font-bold inline-flex items-center justify-center shrink-0 mt-[2px]">
                        {{ t('about.yinChar') }}
                      </span>
                      <span class="text-[12px] leading-relaxed ml-about-copy">{{ t('about.yinDesc') }}</span>
                    </p>
                    <p class="m-0 pt-0.5 text-[11.5px] font-semibold ml-about-title">{{ t('about.closing') }}</p>
                  </div>
                </SmoothCollapse>
              </div>
            </div>

            <!-- Author & Links Card -->
            <div class="rounded-[20px] bg-[var(--bg-subtle)] p-3.5 space-y-2.5" data-about-author-card>
              <div class="flex items-center gap-2.5">
                <span class="w-9 h-9 rounded-xl am-accent-bg text-[var(--accent-fg)] text-[12px] font-extrabold flex items-center justify-center shrink-0">
                  迷
                </span>
                <div class="min-w-0 flex-1">
                  <div class="flex items-center gap-1.5 flex-wrap">
                    <span class="text-[14px] font-bold text-[var(--text-primary)]">{{ t('about.authorTitle') }}</span>
                    <span class="px-1.5 py-0.5 rounded-full bg-[var(--bg-card)] text-[10.5px] font-mono text-[var(--text-secondary)]">
                      @{{ APP_AUTHOR }}
                    </span>
                  </div>
                  <p class="m-0 text-[11px] text-[var(--text-secondary)] truncate">{{ t('about.authorShortBio') }}</p>
                </div>
              </div>
              <div class="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  class="h-8 px-2 rounded-xl bg-[var(--bg-card)] border-0 inline-flex items-center justify-center gap-1 text-[11px] font-semibold text-[var(--text-primary)] am-tap truncate"
                  @click="openAuthorProfile"
                >
                  <Icon :icon="iconBrandGithub" class="w-3.5 h-3.5 shrink-0" />
                  <span class="truncate">GitHub</span>
                </button>
              </div>
            </div>

            <!-- Repo / Compliance / Copy Diagnostics -->
            <div class="rounded-[20px] bg-[var(--bg-subtle)] overflow-hidden divide-y divide-[var(--hairline)]">
              <button
                type="button"
                class="w-full px-3.5 py-2.5 bg-transparent border-0 flex items-center justify-between gap-2 text-left am-tap"
                @click="openGithubRepo"
              >
                <span class="flex items-center gap-2 min-w-0 text-[13px] font-medium text-[var(--text-primary)] truncate">
                  <Icon :icon="iconBrandGithub" class="w-4 h-4 text-[var(--text-secondary)] shrink-0" />
                  <span class="truncate">{{ t('about.repoTitle') }}</span>
                </span>
                <span class="text-[11.5px] text-[var(--text-tertiary)] font-mono shrink-0">zorely/miyin · ★ Star ↗</span>
              </button>
              <button
                type="button"
                class="w-full px-3.5 py-2.5 bg-transparent border-0 flex items-center justify-between gap-2 text-left transition-colors active:bg-[var(--bg-subtle)]"
                data-open-compliance-btn
                @click="openComplianceReview"
              >
                <span class="flex items-center gap-2 min-w-0 text-[13px] font-medium text-[var(--text-primary)] truncate">
                  <Icon :icon="iconShieldCheck" class="w-4 h-4 am-accent-text shrink-0" />
                  <span class="truncate">{{ t('about.disclaimerShort') }}</span>
                </span>
                <span class="text-[11.5px] text-[var(--text-tertiary)] shrink-0">{{ t('common.view') }}</span>
              </button>
              <button
                type="button"
                class="w-full px-3.5 py-2.5 bg-transparent border-0 flex items-center justify-between gap-2 text-left am-tap"
                data-copy-diagnostics-btn
                @click="handleCopyDiagnostics"
              >
                <span class="flex items-center gap-2 min-w-0 text-[13px] font-medium text-[var(--text-primary)] truncate">
                  <Icon :icon="iconCopy" class="w-4 h-4 am-accent-text shrink-0" />
                  <span class="truncate">{{ t('about.copyDiagnostics') }}</span>
                </span>
                <span class="text-[11.5px] text-[var(--text-tertiary)] shrink-0">v{{ appVersion }}</span>
              </button>
            </div>

            <p class="text-[11px] text-[var(--text-tertiary)] leading-relaxed text-center m-0 pt-0.5">
              {{ t('about.thanks') }}
            </p>
          </div>
        </SmoothCollapse>
      </div>
    </div>
  </section>

  <!-- v2.8.1 iTunes 搜尋與補齊（尾部新分組） -->
  <ItunesSettingsSection />

  <!-- v2.8.1 第 19 條 Apple Music 動態封面（尾部新分組） -->
  <AnimatedArtworkSettingsSection />
</template>

<style scoped>
.st-group-head {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 0 6px;
}

.st-group-dot {
  width: 22px;
  height: 22px;
  border-radius: 7px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}

.st-group-title {
  font-size: 12px;
  font-weight: 700;
  letter-spacing: 0.03em;
  text-transform: uppercase;
  color: var(--text-secondary);
}

.st-card {
  border-radius: 22px;
  background: var(--bg-card);
  overflow: hidden;
  border: 0.5px solid var(--hairline);
  box-shadow: 0 2px 10px rgba(15, 23, 42, 0.04);
}

.dark .st-card {
  box-shadow: 0 4px 16px rgba(0, 0, 0, 0.28);
}

.st-badge {
  width: 28px;
  height: 28px;
  border-radius: 8px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}

.st-tone-violet {
  background: rgba(175, 82, 222, 0.14);
  color: #af52de;
}
.st-tone-blue {
  background: rgba(52, 120, 246, 0.14);
  color: #3478f6;
}
.st-tone-rose {
  background: rgba(250, 45, 72, 0.14);
  color: #fa2d48;
}
.st-tone-pink {
  background: rgba(236, 72, 153, 0.14);
  color: #ec4899;
}
.st-tone-teal {
  background: rgba(20, 184, 166, 0.14);
  color: #0d9488;
}
.st-tone-green {
  background: rgba(52, 199, 89, 0.15);
  color: #28a745;
}
.st-tone-amber {
  background: rgba(255, 149, 0, 0.15);
  color: #e68600;
}
.st-tone-indigo {
  background: rgba(88, 86, 214, 0.15);
  color: #5856d6;
}
.st-tone-slate {
  background: rgba(118, 118, 128, 0.15);
  color: var(--text-secondary);
}
.st-tone-audio-grad {
  background: linear-gradient(135deg, #fa2d48 0%, #6366f1 100%);
  box-shadow: 0 2px 6px rgba(99, 102, 241, 0.28);
}

.st-theme-tile {
  display: flex;
  flex-direction: column;
  align-items: center;
  background: transparent;
  border: 0;
  padding: 0;
  min-width: 0;
}

.st-theme-preview {
  position: relative;
  width: 100%;
  height: 54px;
  border-radius: 13px;
  overflow: hidden;
  border: 1.5px solid var(--hairline);
  display: flex;
  transition: border-color 180ms ease;
}

.st-theme-tile.is-selected .st-theme-preview {
  border-color: var(--accent);
  box-shadow: 0 0 0 2px rgba(52, 86, 190, 0.16);
}

.dark .st-theme-tile.is-selected .st-theme-preview {
  box-shadow: 0 0 0 2px rgba(107, 150, 255, 0.24);
}

.st-preview-half {
  width: 50%;
  height: 100%;
  padding: 8px 5px;
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.st-preview-full {
  width: 100%;
  height: 100%;
  padding: 8px 9px;
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.st-preview-half.is-light,
.st-preview-full.is-light {
  background: #f2f4f9;
}

.st-preview-half.is-dark,
.st-preview-full.is-dark {
  background: #14151a;
}

.st-mini-bar {
  height: 5px;
  border-radius: 999px;
}

.st-mini-card {
  height: 16px;
  border-radius: 5px;
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.06);
}

.st-mini-pill {
  width: 24px;
  height: 6px;
  border-radius: 999px;
}

.st-theme-check {
  position: absolute;
  top: 5px;
  right: 5px;
  width: 16px;
  height: 16px;
  border-radius: 999px;
  background: var(--accent);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  box-shadow: 0 1px 4px rgba(0, 0, 0, 0.25);
}

.st-swatch-card {
  height: 44px;
  padding: 0 12px;
  border-radius: 14px;
  background: var(--bg-subtle);
  border: 1.5px solid transparent;
  display: flex;
  align-items: center;
  gap: 9px;
  min-width: 0;
  transition: border-color 180ms ease, background-color 180ms ease;
}

.st-swatch-card.is-selected {
  background: rgba(52, 86, 190, 0.10);
  border-color: rgba(52, 86, 190, 0.40);
}

.dark .st-swatch-card.is-selected {
  background: rgba(107, 150, 255, 0.15);
  border-color: rgba(107, 150, 255, 0.45);
}

.st-swatch-orb {
  width: 20px;
  height: 20px;
  border-radius: 999px;
  box-shadow: inset 0 1px 1px rgba(255, 255, 255, 0.45), 0 1px 4px rgba(0, 0, 0, 0.18);
}

.st-swatch-orb.is-dynamic {
  background: linear-gradient(135deg, #fa2d48 0%, #f59e0b 38%, #10b981 72%, #3b82f6 100%);
}

.st-swatch-orb.is-moonlit {
  background: linear-gradient(135deg, #4b7bff 0%, #2a49b8 100%);
}

.st-inset-box {
  border-radius: 16px;
  background: var(--bg-subtle);
  overflow: hidden;
}

.st-cache-fill {
  background: linear-gradient(90deg, var(--accent) 0%, #6366f1 100%);
}

.st-glass-preview-stage {
  position: relative;
  height: 62px;
  border-radius: 16px;
  padding: 0 10px 0 12px;
  display: flex;
  align-items: center;
  overflow: hidden;
  background: linear-gradient(135deg, #edf2fb 0%, #f5f7fc 100%);
  border: 0.5px solid var(--hairline);
}

.dark .st-glass-preview-stage {
  background: linear-gradient(135deg, #0b0e18 0%, #121728 100%);
}

.st-glass-bloom {
  position: absolute;
  border-radius: 999px;
  pointer-events: none;
}

.st-glass-bloom-a {
  width: 112px;
  height: 112px;
  left: -12px;
  top: -34px;
  background: radial-gradient(circle, rgba(59, 130, 246, 0.52) 0%, rgba(59, 130, 246, 0) 70%);
}

.st-glass-bloom-b {
  width: 120px;
  height: 120px;
  left: 34%;
  bottom: -44px;
  background: radial-gradient(circle, rgba(244, 63, 94, 0.44) 0%, rgba(244, 63, 94, 0) 70%);
}

.st-glass-bloom-c {
  width: 104px;
  height: 104px;
  right: 18%;
  top: -28px;
  background: radial-gradient(circle, rgba(16, 185, 129, 0.42) 0%, rgba(16, 185, 129, 0) 70%);
}

.dark .st-glass-bloom-a {
  background: radial-gradient(circle, rgba(96, 165, 250, 0.58) 0%, rgba(96, 165, 250, 0) 70%);
}

.dark .st-glass-bloom-b {
  background: radial-gradient(circle, rgba(244, 63, 94, 0.50) 0%, rgba(244, 63, 94, 0) 70%);
}

.dark .st-glass-bloom-c {
  background: radial-gradient(circle, rgba(45, 212, 191, 0.48) 0%, rgba(45, 212, 191, 0) 70%);
}

/* v2.8.1 歌詞字級滑桿 */
.st-range {
  -webkit-appearance: none;
  appearance: none;
  height: 28px;
  background: transparent;
  cursor: pointer;
}
.st-range::-webkit-slider-runnable-track {
  height: 6px;
  border-radius: 999px;
  background: var(--bg-subtle);
}
.st-range::-webkit-slider-thumb {
  -webkit-appearance: none;
  appearance: none;
  width: 26px;
  height: 26px;
  margin-top: -10px;
  border-radius: 50%;
  background: #ffffff;
  border: 0.5px solid var(--hairline);
  box-shadow: 0 2px 8px rgba(0, 0, 0, 0.22);
}
.st-range::-moz-range-track {
  height: 6px;
  border-radius: 999px;
  background: var(--bg-subtle);
}
.st-range::-moz-range-thumb {
  width: 26px;
  height: 26px;
  border-radius: 50%;
  background: #ffffff;
  border: 0.5px solid var(--hairline);
  box-shadow: 0 2px 8px rgba(0, 0, 0, 0.22);
}

.st-glass-fluid-dock {
  padding: 4px;
  border-radius: 999px;
  background: linear-gradient(135deg, rgba(28, 39, 86, 0.88) 0%, rgba(88, 36, 108, 0.86) 100%);
  flex-shrink: 0;
}

.ml-about-hero {
  background: var(--ml-about-bg);
  border: 1px solid var(--ml-about-border);
}
.ml-about-glow {
  background: var(--ml-about-glow);
}
.ml-about-title {
  color: var(--ml-about-title);
}
.ml-about-meta-pill {
  background: var(--ml-about-meta-bg);
  color: var(--ml-about-meta-fg);
}
.ml-about-secondary-btn {
  background: var(--ml-about-btn-bg);
  border: 1px solid var(--ml-about-btn-border);
  color: var(--ml-about-btn-fg);
}
.ml-about-divider {
  border-top: 1px solid var(--ml-about-divider);
}
.ml-about-char {
  background: var(--ml-about-char-bg);
  border: 1px solid var(--ml-about-char-border);
  color: var(--ml-about-char-fg);
}
.ml-about-copy {
  color: var(--ml-about-copy);
}
</style>
