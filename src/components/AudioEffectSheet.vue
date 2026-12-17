<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { Icon } from '@iconify/vue';
import iconAdjustments from '@iconify/icons-tabler/adjustments';
import iconCheck from '@iconify/icons-tabler/check';
import iconChevronDown from '@iconify/icons-tabler/chevron-down';
import iconDownload from '@iconify/icons-tabler/download';
import iconHeadphones from '@iconify/icons-tabler/headphones';
import iconMusic from '@iconify/icons-tabler/music';
import iconRefresh from '@iconify/icons-tabler/refresh';
import iconSearch from '@iconify/icons-tabler/search';
import iconSparkles from '@iconify/icons-tabler/sparkles';
import iconTrash from '@iconify/icons-tabler/trash';
import iconUpload from '@iconify/icons-tabler/upload';
import iconX from '@iconify/icons-tabler/x';
import type { AudioQuality } from '@/types/music';
import {
  echoPlayer,
  EQ_BAND_LABELS,
  type EqPresetId,
  type LocalSpatialEffectItem,
} from '@/native/echoPlayer';
import {
  kugouApi,
  type HeadphoneBrandItem,
  type HeadphoneModelItem,
  type SpatialEffectItem,
} from '@/services/kugou/kugouEngine';
import { useSettingsStore } from '@/stores/settings';
import { usePlayerStore } from '@/stores/player';
import { useUiStore } from '@/stores/ui';
import { useNetworkStore } from '@/stores/network';
import { resolveEffectiveLocale, useI18n } from '@/i18n';
import { formatOutputSpecLabel, formatQualityPillLabel } from '@/services/playback/hiResBadge';
import { useDraggableSheet } from '@/composables/useDraggableSheet';
import { echoSystem } from '@/native/echoSystem';
import {
  getSongEffectLabel,
  SONG_EFFECT_OPTIONS,
  type SongEffectId,
} from '@/constants/songEffects';
import SegmentedControl from './SegmentedControl.vue';
import { useApplePaneTransition } from '@/composables/useApplePaneTransition';
import AudioEngineSettingsPanel from './AudioEngineSettingsPanel.vue';
import V26AudioPanels from './V26AudioPanels.vue';

const settings = useSettingsStore();
const player = usePlayerStore();
const ui = useUiStore();
const network = useNetworkStore();
const { t } = useI18n();

type SheetTab = 'songEffect' | 'spatial' | 'engine' | 'eq';
type SpatialSubTab = 'mine' | 'artist' | 'headphone' | 'market';
type MarketSortId = 2 | 3 | 1;

const activeTab = ref<SheetTab>('songEffect');
const spatialSubTab = ref<SpatialSubTab>('artist');
const showCustomEqSliders = ref(settings.eqPreset === 'custom');
const spatialSubDirection = ref<'forward' | 'backward'>('forward');

const SPATIAL_SUB_ORDER: SpatialSubTab[] = ['mine', 'artist', 'headphone', 'market'];

const spatialSubTransition = computed(() =>
  spatialSubDirection.value === 'forward' ? 'pt-sub-push' : 'pt-sub-pop',
);

const tabOptions = computed<Array<{ id: SheetTab; label: string }>>(() => [
  { id: 'songEffect', label: t('audio.tabSongEffect') },
  { id: 'spatial', label: t('audio.tabSpatial') },
  { id: 'engine', label: t('audio.tabEngine') },
  { id: 'eq', label: t('audio.tabEq') },
]);

const hasAnyAudioEffectActive = computed(
  () =>
    settings.songEffectId !== 'off' ||
    player.activeSongEffectId !== 'off' ||
    Boolean(settings.spatialEffectId) ||
    settings.eqPreset !== 'flat' ||
    (settings as unknown as { eqMode?: string }).eqMode === 'parametric',
);

// v2.6 EQ mode (graphic 10-band vs parametric). Contract landed by the
// settings work; guard so a missing method degrades to a field write.
type V26EqMode = 'graphic' | 'parametric';
const v26Settings = settings as unknown as {
  eqMode?: V26EqMode;
  setEqMode?: (mode: V26EqMode) => void;
};
const eqModeModel = computed<V26EqMode>({
  get: () => (v26Settings.eqMode === 'parametric' ? 'parametric' : 'graphic'),
  set: (mode) => {
    echoSystem.haptic('selection');
    if (typeof v26Settings.setEqMode === 'function') v26Settings.setEqMode(mode);
    else v26Settings.eqMode = mode;
  },
});
const eqModeOptions = computed<Array<{ id: V26EqMode; label: string }>>(() => [
  { id: 'graphic', label: t('audioV26.eqModeGraphic' as never) },
  { id: 'parametric', label: t('audioV26.eqModeParametric' as never) },
]);

const displayedQuality = computed<AudioQuality>(() => {
  if (player.currentSong && player.activeStreamQuality) {
    return player.activeStreamQuality;
  }
  return settings.quality;
});

// Actual file spec first (scanner/probe metadata); decoded-stream spec
// only fills gaps — its bit depth is decoder output depth, not the file's.
const activeDecodedSpecText = computed(() =>
  formatQualityPillLabel(player.displayAudioSpec, resolveEffectiveLocale(settings.locale), {
    includeOutput: false,
  }),
);

// Actual output container (float32 vs 16-bit), shown separately from the
// file spec so a 24-bit file truncated by the device path — or a 16-bit
// file in a float container — is never misread as the file's depth.
const activeOutputSpecText = computed(() =>
  formatOutputSpecLabel(player.activeAudioSpec, resolveEffectiveLocale(settings.locale)),
);

function isQualityAvailableForCurrentSong(q: AudioQuality): boolean {
  if (!player.currentSong) return true;
  const avail = player.availableQualities;
  if (!avail || avail.length === 0) return true;
  return avail.includes(q);
}

function selectQuality(q: AudioQuality) {
  if (!isQualityAvailableForCurrentSong(q)) return;
  echoSystem.haptic('selection');
  player.selectQualityForCurrentTrack(q);
}

const activeTabIndex = computed(() => {
  const idx = tabOptions.value.findIndex((o) => o.id === activeTab.value);
  return idx >= 0 ? idx : 0;
});

const paneTransition = useApplePaneTransition(activeTabIndex);

const tabUnderlineStyle = computed(() => {
  const n = Math.max(1, tabOptions.value.length);
  const idx = activeTabIndex.value;
  return {
    width: `${(100 / n).toFixed(4)}%`,
    left: `${((idx * 100) / n).toFixed(4)}%`,
  };
});

function selectSheetTab(id: SheetTab) {
  if (activeTab.value === id) return;
  echoSystem.haptic('selection');
  activeTab.value = id;
}

function selectSpatialSubTab(id: SpatialSubTab) {
  if (spatialSubTab.value === id) return;
  const fromIdx = SPATIAL_SUB_ORDER.indexOf(spatialSubTab.value);
  const toIdx = SPATIAL_SUB_ORDER.indexOf(id);
  spatialSubDirection.value = toIdx >= fromIdx ? 'forward' : 'backward';
  echoSystem.haptic('selection');
  spatialSubTab.value = id;
}

async function onSelectSongEffect(id: SongEffectId) {
  // Always allow immediate preemption so weak-network switches can be superseded or reverted to 原聲 immediately
  await player.applySongEffect(id);
}

function onCancelSongEffectSwitch() {
  echoSystem.haptic('light');
  player.cancelSongEffectSwitch();
}

async function handleResetAllAudio() {
  await player.resetAllAudioEffects();
  showCustomEqSliders.value = false;
}

const qualityOptions = computed<Array<{ id: AudioQuality; label: string; shortTitle: string; spec: string }>>(() => [
  { id: '128', label: t('settings.quality128'), shortTitle: '標準', spec: '128k' },
  { id: '320', label: t('settings.quality320'), shortTitle: '高品', spec: '320k' },
  { id: 'flac', label: t('settings.qualityFlac'), shortTitle: '無損', spec: 'FLAC' },
  { id: 'high', label: t('settings.qualityHigh'), shortTitle: '母帶', spec: 'Hi-Res' },
]);

const eqPresetOptions = computed<Array<{ id: Exclude<EqPresetId, 'custom'>; label: string }>>(() => [
  { id: 'flat', label: t('settings.eq.flat') },
  { id: 'pop', label: t('settings.eq.pop') },
  { id: 'rock', label: t('settings.eq.rock') },
  { id: 'classical', label: t('settings.eq.classical') },
  { id: 'jazz', label: t('settings.eq.jazz') },
  { id: 'electronic', label: t('settings.eq.electronic') },
  { id: 'metal', label: t('settings.eq.metal') },
  { id: 'folk', label: t('settings.eq.folk') },
]);

const spatialSubOptions = computed<Array<{ id: SpatialSubTab; label: string }>>(() => [
  { id: 'mine', label: t('audio.spatialMine') },
  { id: 'artist', label: t('audio.spatialArtist') },
  { id: 'headphone', label: t('audio.spatialHeadphone') },
  { id: 'market', label: t('audio.spatialMarket') },
]);

const marketSortOptions = computed<Array<{ id: MarketSortId; label: string }>>(() => [
  { id: 2, label: t('audio.spatialMarketRecommend') },
  { id: 3, label: t('audio.spatialMarketHot') },
  { id: 1, label: t('audio.spatialMarketLatest') },
]);

const wetMixPct = computed(() => Math.round(Math.max(0, Math.min(1, settings.spatialEffectWetMix)) * 100));

const localEffects = ref<LocalSpatialEffectItem[]>([]);
const artistEffects = ref<SpatialEffectItem[]>([]);
const commonHeadphone = ref<SpatialEffectItem | null>(null);
const headphoneBrands = ref<HeadphoneBrandItem[]>([]);
const selectedBrandId = ref<number>(0);
const headphoneModels = ref<HeadphoneModelItem[]>([]);
const headphoneQuery = ref('');
const showAllBrands = ref(false);

const marketSort = ref<MarketSortId>(2);
const marketEffects = ref<SpatialEffectItem[]>([]);
const marketTotal = ref(0);
const marketPage = ref(1);
const marketQuery = ref('');
const loadingMarket = ref(false);
const loadingMoreMarket = ref(false);
const marketError = ref(false);

const loadingArtist = ref(false);
const artistError = ref(false);
const loadingHeadphone = ref(false);
const headphoneError = ref(false);
const loadingModels = ref(false);
const applyingEffectId = ref('');
const brokenImageIds = ref<Set<string>>(new Set());

const localEffectIdSet = computed(() => new Set(localEffects.value.map((x) => x.id)));

const filteredBrands = computed(() => {
  const q = headphoneQuery.value.trim().toLowerCase();
  if (!q) return headphoneBrands.value;
  return headphoneBrands.value.filter((b) => b.brand.toLowerCase().includes(q));
});

const selectedBrandName = computed(() => {
  const found = headphoneBrands.value.find((b) => b.brandId === selectedBrandId.value);
  return found?.brand || '';
});

const filteredModels = computed(() => {
  const q = headphoneQuery.value.trim().toLowerCase();
  if (!q) return headphoneModels.value;
  const brandMatches = headphoneBrands.value.some(
    (b) => b.brandId === selectedBrandId.value && b.brand.toLowerCase().includes(q),
  );
  if (brandMatches) return headphoneModels.value;
  return headphoneModels.value.filter(
    (m) => m.model.toLowerCase().includes(q) || m.brandName.toLowerCase().includes(q),
  );
});

const filteredMarketEffects = computed(() => {
  const q = marketQuery.value.trim().toLowerCase();
  if (!q) return marketEffects.value;
  return marketEffects.value.filter(
    (fx) =>
      fx.name.toLowerCase().includes(q) ||
      fx.creator.toLowerCase().includes(q) ||
      (fx.tags && fx.tags.some((tag) => tag.toLowerCase().includes(q))),
  );
});

const hasMoreMarket = computed(() => marketEffects.value.length < marketTotal.value);

function markImageBroken(key: string) {
  if (brokenImageIds.value.has(key)) return;
  const next = new Set(brokenImageIds.value);
  next.add(key);
  brokenImageIds.value = next;
}

function bandFillPct(db: number): number {
  const clamped = Math.max(-12, Math.min(12, Number(db) || 0));
  return Math.round(((clamped + 12) / 24) * 100);
}

function fmtBandDb(db: number): string {
  const n = Math.round((Number(db) || 0) * 10) / 10;
  if (Math.abs(n) < 0.05) return '0';
  return n > 0 ? `+${n}` : `${n}`;
}

function onEqBandInput(idx: number, ev: Event) {
  const input = ev.target as HTMLInputElement | null;
  if (!input) return;
  settings.setEqBandGain(idx, Number(input.value));
}

function onSelectEqPreset(id: Exclude<EqPresetId, 'custom'>) {
  echoSystem.haptic('selection');
  settings.applyEqPreset(id);
}

function onWetMixInput(ev: Event) {
  const input = ev.target as HTMLInputElement | null;
  if (!input) return;
  settings.spatialEffectWetMix = Math.max(0, Math.min(1, Number(input.value) / 100));
}

async function refreshLocalEffects() {
  localEffects.value = await echoPlayer.listLocalSpatialEffects();
}

async function loadArtistEffects(force = false) {
  if (loadingArtist.value || (artistEffects.value.length > 0 && !force)) return;
  loadingArtist.value = true;
  artistError.value = false;
  try {
    artistEffects.value = await kugouApi.getArtistSpatialEffects(1, 40);
    if (!artistEffects.value.length) artistError.value = true;
  } catch {
    artistError.value = true;
  } finally {
    loadingArtist.value = false;
  }
}

async function selectBrand(brandId: number, autoCollapse = false) {
  selectedBrandId.value = brandId;
  if (autoCollapse) showAllBrands.value = false;
  loadingModels.value = true;
  try {
    headphoneModels.value = await kugouApi.getHeadphoneModels(brandId, 1, 60);
  } catch {
    headphoneModels.value = [];
  } finally {
    loadingModels.value = false;
  }
}

async function loadHeadphonePlaza(force = false) {
  if (loadingHeadphone.value || (headphoneBrands.value.length > 0 && !force)) return;
  loadingHeadphone.value = true;
  headphoneError.value = false;
  try {
    const [common, brands] = await Promise.all([
      kugouApi.getCommonHeadphoneEffect().catch(() => null),
      kugouApi.getHeadphoneBrands(1, 100),
    ]);
    commonHeadphone.value = common;
    headphoneBrands.value = brands;
    if (brands.length > 0 && !selectedBrandId.value) {
      await selectBrand(brands[0].brandId);
    } else if (!brands.length && !common) {
      headphoneError.value = true;
    }
  } catch {
    headphoneError.value = true;
  } finally {
    loadingHeadphone.value = false;
  }
}

async function loadMarketEffects(force = false) {
  if (loadingMarket.value || (marketEffects.value.length > 0 && !force)) return;
  loadingMarket.value = true;
  marketError.value = false;
  marketPage.value = 1;
  try {
    const res = await kugouApi.getMarketplaceSpatialEffects({
      sort: marketSort.value,
      page: 1,
      pagesize: 30,
    });
    marketEffects.value = res.items;
    marketTotal.value = res.total;
    if (!res.items.length) marketError.value = true;
  } catch {
    marketError.value = true;
  } finally {
    loadingMarket.value = false;
  }
}

async function loadMoreMarketEffects() {
  if (loadingMoreMarket.value || !hasMoreMarket.value) return;
  loadingMoreMarket.value = true;
  const nextPage = marketPage.value + 1;
  try {
    const res = await kugouApi.getMarketplaceSpatialEffects({
      sort: marketSort.value,
      page: nextPage,
      pagesize: 30,
    });
    if (res.items.length > 0) {
      const seen = new Set(marketEffects.value.map((i) => i.id));
      const merged = [...marketEffects.value];
      for (const item of res.items) {
        if (!seen.has(item.id)) {
          seen.add(item.id);
          merged.push(item);
        }
      }
      marketEffects.value = merged;
      marketPage.value = nextPage;
      if (res.total > 0) marketTotal.value = res.total;
    } else {
      marketTotal.value = marketEffects.value.length;
    }
  } finally {
    loadingMoreMarket.value = false;
  }
}

function selectMarketSort(sort: MarketSortId) {
  if (marketSort.value === sort && marketEffects.value.length > 0) return;
  echoSystem.haptic('selection');
  marketSort.value = sort;
  marketEffects.value = [];
  void loadMarketEffects(true);
}

async function applyRemoteOrLocalSpatial(payload: {
  id: string;
  name: string;
  source: 'artist' | 'headphone' | 'market' | 'local';
  url?: string;
  urls?: string[];
}) {
  if (applyingEffectId.value) return;
  echoSystem.haptic('selection');
  applyingEffectId.value = payload.id;
  try {
    const res = await echoPlayer.applySpatialEffect({
      ...payload,
      wetMix: settings.spatialEffectWetMix,
    });
    if (res.ok) {
      settings.setSpatialEffectState({
        id: res.id || payload.id,
        name: res.name || payload.name,
        source: payload.source,
        url: payload.url,
      });
      await refreshLocalEffects();
      ui.showToast(`${payload.name} 已生效`);
    } else {
      ui.showToast(res.error || '音效檔案載入失敗');
    }
  } finally {
    applyingEffectId.value = '';
  }
}

async function handleImportLocal() {
  echoSystem.haptic('light');
  const res = await echoPlayer.importLocalSpatialEffect();
  if (!res.ok) {
    if (!res.cancelled && res.error) {
      ui.showToast(res.error);
    }
    return;
  }
  await refreshLocalEffects();
  if (res.id) {
    await applyRemoteOrLocalSpatial({
      id: res.id,
      name: res.name || '本地音效',
      source: 'local',
    });
  }
}

async function handleDeleteLocal(id: string) {
  echoSystem.haptic('medium');
  const removed = await echoPlayer.deleteLocalSpatialEffect(id);
  if (removed) {
    if (settings.spatialEffectId === id) {
      settings.clearSpatialEffectState();
    }
    await refreshLocalEffects();
  }
}

function handleRestoreOriginalSpatial() {
  echoSystem.haptic('selection');
  settings.clearSpatialEffectState();
}

function close() {
  ui.audioEffectSheetOpen = false;
}

const dragSheet = useDraggableSheet({
  onDismiss: close,
});

watch(
  () => ui.audioEffectSheetOpen,
  (open) => {
    if (open) {
      dragSheet.reset();
      showAllBrands.value = false;
      if (settings.eqPreset === 'custom') {
        showCustomEqSliders.value = true;
      }
      void refreshLocalEffects();
      if (activeTab.value === 'spatial') {
        if (spatialSubTab.value === 'artist') void loadArtistEffects();
        if (spatialSubTab.value === 'headphone') void loadHeadphonePlaza();
        if (spatialSubTab.value === 'market') void loadMarketEffects();
      }
    }
  },
);

watch([activeTab, spatialSubTab], ([tab, sub]) => {
  if (tab !== 'spatial') return;
  if (sub === 'mine') void refreshLocalEffects();
  if (sub === 'artist') void loadArtistEffects();
  if (sub === 'headphone') void loadHeadphonePlaza();
  if (sub === 'market') void loadMarketEffects();
});

watch(
  () => network.lastRecoveredAt,
  (ts) => {
    if (!ts || !ui.audioEffectSheetOpen) return;
    if (artistError.value) void loadArtistEffects(true);
    if (headphoneError.value) void loadHeadphonePlaza(true);
    if (marketError.value) void loadMarketEffects(true);
  },
);
</script>

<template>
  <Transition name="lg-modal" appear>
    <div
      v-if="ui.audioEffectSheetOpen"
      class="fixed top-0 right-0 bottom-0 left-0 z-[96] flex flex-col justify-end lg-scrim"
      @click="close"
    >
      <div class="lg-sheet-slide" @click.stop>
        <div
          :ref="dragSheet.setSheetEl"
          class="lg-sheet-panel w-full h-[78vh] max-h-[78vh] flex flex-col overflow-hidden rounded-t-[28px] px-4 pt-2.5 pb-[calc(var(--safe-bottom)+14px)]"
          :style="dragSheet.sheetStyle.value"
          data-audio-effect-sheet
        >
          <!-- Pinned Sheet Header + Honest Quality Strip + 4-Tab Switcher -->
          <div class="shrink-0 space-y-2.5 pb-3">
            <div
              class="flex flex-col items-center touch-none select-none cursor-grab active:cursor-grabbing"
              @touchstart="dragSheet.onHandleTouchStart"
              @touchmove="dragSheet.onHandleTouchMove"
              @touchend="dragSheet.onHandleTouchEnd"
              @touchcancel="dragSheet.onHandleTouchEnd"
            >
              <div class="w-10 h-1 rounded-full bg-[var(--text-tertiary)] opacity-45 mb-2" />
              <div class="w-full flex items-center justify-between gap-2 px-0.5">
                <div class="flex items-center gap-2 min-w-0">
                  <Icon :icon="iconAdjustments" class="w-5 h-5 am-accent-text shrink-0" />
                  <h3 class="text-[17px] font-bold text-[var(--text-primary)] leading-tight truncate m-0">
                    {{ t('audio.sheetTitle') }}
                  </h3>
                  <span
                    v-if="player.sourceTag"
                    class="px-2 py-0.5 rounded-full bg-[var(--bg-subtle)] text-[10.5px] font-semibold am-accent-text truncate max-w-[34%]"
                  >
                    {{ player.sourceTag }}
                  </span>
                </div>
                <div class="flex items-center gap-1.5 shrink-0">
                  <button
                    v-if="hasAnyAudioEffectActive"
                    type="button"
                    class="h-7.5 px-2.5 rounded-full aes-active-pill text-[11px] font-semibold border-0 am-tap"
                    data-audio-reset-all-btn
                    @touchstart.stop
                    @click="handleResetAllAudio"
                  >
                    {{ t('audio.resetAll') }}
                  </button>
                  <button
                    type="button"
                    class="w-8 h-8 rounded-full bg-[var(--bg-subtle)] text-[var(--text-secondary)] flex items-center justify-center border-0 am-tap shrink-0"
                    :aria-label="t('common.close')"
                    @touchstart.stop
                    @click="close"
                  >
                    <Icon :icon="iconX" class="w-4 h-4" />
                  </button>
                </div>
              </div>
            </div>

            <!-- Aligned Standalone Quality Card Strip (honest per-track ceiling + real Media3 spec) -->
            <div
              class="rounded-[16px] bg-[var(--bg-card)] px-3 py-2 shadow-xs space-y-1.5"
              data-audio-quality-strip
            >
              <div class="flex items-center gap-2.5">
                <span class="text-[12px] font-bold text-[var(--text-secondary)] shrink-0 pl-0.5">
                  音質
                </span>
                <div class="flex-1 min-w-0 grid grid-cols-4 gap-1.5">
                  <button
                    v-for="opt in qualityOptions"
                    :key="opt.id"
                    type="button"
                    :disabled="!isQualityAvailableForCurrentSong(opt.id)"
                    :data-quality-option="opt.id"
                    :data-quality-unavailable="!isQualityAvailableForCurrentSong(opt.id) ? 'true' : undefined"
                    class="min-h-[40px] py-1 px-1 rounded-[11px] border transition-colors flex flex-col items-center justify-center leading-tight"
                    :class="
                      !isQualityAvailableForCurrentSong(opt.id)
                        ? 'bg-transparent border-transparent text-[var(--text-tertiary)] opacity-35 cursor-not-allowed'
                        : displayedQuality === opt.id
                          ? 'aes-quality-active'
                          : 'bg-[var(--bg-subtle)]/75 border-transparent text-[var(--text-secondary)] am-tap'
                    "
                    @click="selectQuality(opt.id)"
                  >
                    <span class="text-[12px] font-semibold whitespace-nowrap">{{ opt.shortTitle }}</span>
                    <span class="text-[9.5px] opacity-75 font-medium whitespace-nowrap mt-0.5">{{ opt.spec }}</span>
                  </button>
                </div>
              </div>
              <div
                v-if="player.qualityCapReason || activeDecodedSpecText || activeOutputSpecText"
                class="flex items-center justify-between gap-2 px-0.5 text-[10.5px] text-[var(--text-tertiary)] leading-snug"
                data-audio-quality-cap-hint
              >
                <span class="truncate">{{ player.qualityCapReason || '實播解碼規格' }}</span>
                <span
                  v-if="activeDecodedSpecText || activeOutputSpecText"
                  class="shrink-0 font-semibold tabular-nums text-[var(--text-secondary)]"
                >
                  {{ [activeDecodedSpecText, activeOutputSpecText].filter(Boolean).join(' · ') }}
                </span>
              </div>
            </div>

            <!-- Apple-Style Underline Text Tab Bar (zero dual-grey-bar clash, isolated paint = zero flicker) -->
            <div class="aes-underline-tabs am-hairline-b" role="tablist" data-audio-effect-tabs>
              <button
                v-for="tab in tabOptions"
                :key="tab.id"
                type="button"
                role="tab"
                :aria-selected="activeTab === tab.id"
                class="aes-underline-tab"
                :class="activeTab === tab.id ? 'is-active' : ''"
                @click="selectSheetTab(tab.id)"
              >
                <span class="truncate">{{ tab.label }}</span>
              </button>
              <div class="aes-underline-indicator" :style="tabUnderlineStyle">
                <div class="aes-underline-bar" />
              </div>
            </div>
          </div>

          <!-- Persistent 4-Pane Apple Parallax Stage (ZERO unmount, ZERO flicker, preserved scroll per tab!) -->
          <div class="pt-pane-stage aes-body-stage">
            <!-- ==================== PANE 0: BUILT-IN SONG EFFECTS ==================== -->
            <div
              class="pt-pane am-scroll px-0.5 pb-4 space-y-3"
              :class="paneTransition.getPaneClass(0)"
              :aria-hidden="activeTabIndex !== 0"
              data-audio-tab-song-effect
            >
            <div
              class="rounded-[20px] bg-[var(--bg-card)] px-4 py-4 space-y-3.5 shadow-xs"
            >
              <div class="flex items-center justify-between gap-2">
                <div class="min-w-0">
                  <div class="text-[15px] font-bold text-[var(--text-primary)] truncate">
                    {{ t('audio.tabSongEffect') }}
                  </div>
                  <div class="text-[11px] text-[var(--text-secondary)] truncate mt-0.5">
                    {{
                      player.songEffectSwitching
                        ? !network.isOnline
                          ? '網路已斷開，點擊右側取消或等待重連'
                          : player.songEffectSlow
                            ? '網路較慢，正在切換雲端音軌（可直接改點或取消）'
                            : '正在切換雲端音軌…'
                        : player.activeSongEffectId !== 'off'
                          ? `當前生效：${player.activeSongEffectLabel}（切歌自動保持）`
                          : '酷狗原廠雲端分軌，伴奏 / 人聲秒切不卡頓'
                    }}
                  </div>
                </div>
                <div v-if="player.songEffectSwitching" class="flex items-center gap-1.5 shrink-0">
                  <button
                    v-if="player.songEffectSlow || !network.isOnline"
                    type="button"
                    class="h-6.5 px-2.5 rounded-full bg-[var(--bg-subtle)] text-[11px] font-semibold text-[var(--text-secondary)] border-0 am-tap"
                    data-song-effect-cancel-btn
                    @click="onCancelSongEffectSwitch"
                  >
                    取消
                  </button>
                  <Icon
                    :icon="iconRefresh"
                    class="w-4 h-4 am-accent-text animate-spin shrink-0"
                  />
                </div>
              </div>

              <!-- EchoMusic 3-Column Song Effect Tile Grid (never permanently locked while switching) -->
              <div class="grid grid-cols-3 gap-2.5" data-song-effect-grid>
                <button
                  v-for="fx in SONG_EFFECT_OPTIONS"
                  :key="fx.id"
                  type="button"
                  class="aes-tile am-tap"
                  :class="{ 'is-active': settings.songEffectId === fx.id }"
                  :data-song-effect-id="fx.id"
                  @click="onSelectSongEffect(fx.id)"
                >
                  {{ fx.label }}
                </button>
              </div>

              <div
                v-if="player.songEffectFallbackForCurrent && settings.songEffectId !== 'off'"
                class="rounded-[12px] bg-[var(--bg-subtle)] px-3 py-2 text-[11.5px] text-[var(--text-secondary)] leading-relaxed"
                data-song-effect-fallback-hint
              >
                當前歌曲暫不支援「{{ getSongEffectLabel(settings.songEffectId) }}」，已保留原聲播放；切換到下一首支援曲目時將自動生效。
              </div>
              <div
                v-else
                class="text-[11px] text-[var(--text-tertiary)] leading-relaxed px-0.5"
              >
                伴奏與人聲共享雲端 MKV 雙音軌，互切零緩衝；效果跨曲持久化，無需每首歌重新開啟。
              </div>
            </div>
            </div>

            <!-- ==================== PANE 2: LOUDNESS & TRANSITIONS ==================== -->
            <div
              class="pt-pane am-scroll px-0.5 pb-4 space-y-3"
              :class="paneTransition.getPaneClass(2)"
              :aria-hidden="activeTabIndex !== 2"
              data-audio-tab-engine
            >
              <div class="rounded-[20px] bg-[var(--bg-card)] overflow-hidden shadow-xs">
                <AudioEngineSettingsPanel show-v26 />
              </div>
              <div class="rounded-[16px] bg-[var(--bg-card)] px-3.5 py-2.5 text-[11px] text-[var(--text-secondary)] leading-relaxed shadow-xs">
                DSP 防干擾已自動啟用：均衡器 512 點精確淨空防削波、幹聲側鏈防響度抽吸，夜聽護耳模式下自動旁路額外響度增益。
              </div>
            </div>

            <!-- ==================== PANE 3: LOW-KEY 10-BAND EQ WORKBENCH ==================== -->
            <div
              class="pt-pane am-scroll px-0.5 pb-4 space-y-3"
              :class="paneTransition.getPaneClass(3)"
              :aria-hidden="activeTabIndex !== 3"
              data-audio-tab-eq
            >
            <div class="rounded-[20px] bg-[var(--bg-card)] px-4 py-3 shadow-xs" data-eq-mode-switch>
              <SegmentedControl v-model="eqModeModel" :options="eqModeOptions" />
            </div>
            <V26AudioPanels v-if="eqModeModel === 'parametric'" section="eq" />
            <div
              v-else
              class="rounded-[20px] bg-[var(--bg-card)] px-4 py-4 space-y-3.5 shadow-xs"
            >
              <div class="flex items-center justify-between gap-2">
                <div class="min-w-0">
                  <div class="text-[15px] font-bold text-[var(--text-primary)] truncate">
                    {{ t('audio.tabEq') }} · {{ t(`settings.eq.${settings.eqPreset}` as any) }}
                  </div>
                  <div class="text-[11px] text-[var(--text-secondary)] truncate mt-0.5">
                    自動計算頻響淨空防破音，日常一鍵選用預設即可
                  </div>
                </div>
                <button
                  type="button"
                  class="h-8 px-3 rounded-[10px] bg-[var(--bg-subtle)] text-[var(--text-primary)] text-[12.5px] font-semibold border-0 shrink-0 am-tap"
                  data-eq-reset-btn
                  @click="echoSystem.haptic('selection'); settings.resetEq()"
                >
                  {{ t('audio.eqReset') }}
                </button>
              </div>

              <!-- 3-Column EchoMusic-Aligned EQ Preset Tiles (Visible Upfront) -->
              <div class="grid grid-cols-3 gap-2.5" data-eq-presets-grid>
                <button
                  v-for="preset in eqPresetOptions"
                  :key="preset.id"
                  type="button"
                  class="aes-tile am-tap"
                  :class="{ 'is-active': settings.eqPreset === preset.id }"
                  :data-eq-preset-id="preset.id"
                  @click="onSelectEqPreset(preset.id)"
                >
                  {{ preset.label }}
                </button>
              </div>

              <!-- Collapsible 10-Band Vertical Sliders (Low-Key by Default) -->
              <div class="pt-1 border-t border-[var(--hairline)]">
                <button
                  type="button"
                  class="w-full py-2 bg-transparent border-0 flex items-center justify-between gap-2 text-left am-tap"
                  data-eq-custom-toggle
                  @click="echoSystem.haptic('selection'); showCustomEqSliders = !showCustomEqSliders"
                >
                  <span class="text-[13px] font-semibold text-[var(--text-secondary)]">
                    {{ t('audio.eqCustomToggle') }}
                  </span>
                  <Icon
                    :icon="iconChevronDown"
                    class="w-4 h-4 text-[var(--text-tertiary)] transition-transform"
                    :class="showCustomEqSliders ? 'rotate-180' : ''"
                  />
                </button>

                <div
                  v-if="showCustomEqSliders"
                  class="flex items-stretch justify-between gap-1 pt-2 pb-1"
                  data-eq-sliders-row
                >
                  <div
                    v-for="(freqLabel, idx) in EQ_BAND_LABELS"
                    :key="freqLabel"
                    class="flex-1 min-w-0 flex flex-col items-center gap-1.5"
                  >
                    <span class="text-[10px] font-medium tabular-nums text-[var(--text-secondary)] h-3.5 leading-none">
                      {{ fmtBandDb(settings.eqBands[idx] ?? 0) }}
                    </span>
                    <div class="relative w-full h-[126px] flex items-center justify-center">
                      <div class="aes-eq-track">
                        <div
                          class="aes-eq-fill"
                          :style="{ height: `${bandFillPct(settings.eqBands[idx] ?? 0)}%` }"
                        />
                        <div
                          class="aes-eq-thumb"
                          :style="{ bottom: `calc(${bandFillPct(settings.eqBands[idx] ?? 0)}% - 6px)` }"
                        />
                      </div>
                      <input
                        type="range"
                        min="-12"
                        max="12"
                        step="0.5"
                        :value="settings.eqBands[idx] ?? 0"
                        :aria-label="freqLabel"
                        :data-eq-band-slider="idx"
                        class="aes-eq-range"
                        @input="onEqBandInput(idx, $event)"
                      />
                    </div>
                    <span class="text-[10.5px] font-semibold tabular-nums text-[var(--text-secondary)]">
                      {{ freqLabel }}
                    </span>
                  </div>
                </div>
              </div>
            </div>
            </div>

            <!-- ==================== PANE 1: REDESIGNED SPATIAL EFFECTS ==================== -->
            <div
              class="pt-pane am-scroll px-0.5 pb-4 space-y-3"
              :class="paneTransition.getPaneClass(1)"
              :aria-hidden="activeTabIndex !== 1"
              data-audio-tab-spatial
            >
              <!-- Ultra-Compact Single-Row Active Bar (Slider expands ONLY when active!) -->
              <div class="rounded-[18px] bg-[var(--bg-card)] px-3.5 py-2.5 space-y-2.5 shadow-xs">
                <div class="flex items-center justify-between gap-2">
                  <div class="flex items-center gap-2 min-w-0">
                    <span
                      class="w-2 h-2 rounded-full shrink-0"
                      :class="settings.spatialEffectId ? 'am-accent-bg' : 'bg-[var(--text-tertiary)] opacity-45'"
                    />
                    <span class="text-[13.5px] font-semibold text-[var(--text-primary)] truncate">
                      {{ settings.spatialEffectId ? settings.spatialEffectName : `${t('audio.spatialOriginal')}（未開啟）` }}
                    </span>
                  </div>
                  <div class="flex items-center gap-1.5 shrink-0">
                    <button
                      v-if="settings.spatialEffectId"
                      type="button"
                      class="h-7 px-2.5 rounded-full aes-active-pill text-[11.5px] font-semibold border-0 am-tap"
                      data-spatial-restore-btn
                      @click="handleRestoreOriginalSpatial"
                    >
                      {{ t('audio.spatialRestore') }}
                    </button>
                    <button
                      type="button"
                      class="h-7 px-2.5 rounded-full bg-[var(--bg-subtle)] text-[var(--text-secondary)] text-[11.5px] font-semibold border-0 inline-flex items-center gap-1 am-tap"
                      data-spatial-import-btn
                      @click="handleImportLocal"
                    >
                      <Icon :icon="iconUpload" class="w-3.5 h-3.5 am-accent-text" />
                      <span>匯入</span>
                    </button>
                  </div>
                </div>

                <!-- Strength Slider only takes space when spatial effect is turned ON -->
                <div
                  v-if="settings.spatialEffectId"
                  class="flex items-center gap-2.5 pt-2 border-t border-[var(--hairline)]"
                >
                  <span class="text-[11.5px] font-semibold text-[var(--text-secondary)] shrink-0">
                    {{ t('audio.spatialStrength') }}
                  </span>
                  <input
                    type="range"
                    min="0"
                    max="100"
                    step="5"
                    :value="wetMixPct"
                    :aria-label="t('audio.spatialStrength')"
                    data-spatial-wetmix-slider
                    class="flex-1 h-1.5 accent-[var(--accent)] cursor-pointer"
                    @input="onWetMixInput"
                  />
                  <span class="text-[11.5px] font-semibold tabular-nums am-accent-text w-9 text-right shrink-0">
                    {{ wetMixPct }}%
                  </span>
                </div>
              </div>

              <!-- Flat 4-Section Spatial Category Strip (No Nested Card-in-Card!) -->
              <div class="flex items-center gap-1.5 px-0.5" data-spatial-category-tabs>
                <button
                  v-for="sub in spatialSubOptions"
                  :key="sub.id"
                  type="button"
                  class="flex-1 h-8.5 rounded-[12px] text-[12.5px] font-semibold border-0 am-tap transition-colors"
                  :class="
                    spatialSubTab === sub.id
                      ? 'am-accent-bg text-[var(--accent-fg)] shadow-xs'
                      : 'bg-[var(--bg-card)] text-[var(--text-secondary)]'
                  "
                  @click="selectSpatialSubTab(sub.id)"
                >
                  {{ sub.label }}
                  <span v-if="sub.id === 'mine' && localEffects.length" class="ml-0.5 opacity-80">
                    ({{ localEffects.length }})
                  </span>
                </button>
              </div>

              <div class="pt-tab-overlap">
              <Transition :name="spatialSubTransition">
              <!-- Sub-Tab 1: Saved / Imported Effects -->
              <div v-if="spatialSubTab === 'mine'" key="mine" class="space-y-2" data-spatial-panel-mine>
                <div
                  v-if="!localEffects.length"
                  class="rounded-[18px] bg-[var(--bg-card)] px-4 py-8 text-center space-y-2"
                >
                  <div class="text-[13px] font-medium text-[var(--text-secondary)]">
                    {{ t('audio.spatialEmptyMine') }}
                  </div>
                  <button
                    type="button"
                    class="px-4 h-8.5 rounded-full bg-[var(--bg-subtle)] text-[var(--text-primary)] text-[12.5px] font-semibold border-0 inline-flex items-center gap-1.5 am-tap"
                    @click="handleImportLocal"
                  >
                    <Icon :icon="iconUpload" class="w-3.5 h-3.5 am-accent-text" />
                    <span>{{ t('audio.spatialImport') }}</span>
                  </button>
                </div>

                <div v-else class="space-y-2">
                  <div
                    v-for="item in localEffects"
                    :key="item.id"
                    class="rounded-[16px] px-3.5 py-2.5 flex items-center justify-between gap-2.5 shadow-xs"
                    :class="settings.spatialEffectId === item.id ? 'aes-row-active' : 'bg-[var(--bg-card)]'"
                  >
                    <button
                      type="button"
                      class="flex-1 min-w-0 bg-transparent border-0 text-left flex items-center gap-3 am-tap p-0"
                      @click="applyRemoteOrLocalSpatial({ id: item.id, name: item.name, source: 'local' })"
                    >
                      <div class="w-9 h-9 rounded-[10px] bg-[var(--bg-subtle)] flex items-center justify-center shrink-0">
                        <Icon :icon="iconMusic" class="w-4 h-4 am-accent-text" />
                      </div>
                      <div class="min-w-0 flex-1">
                        <div class="text-[13.5px] font-semibold text-[var(--text-primary)] truncate">{{ item.name }}</div>
                        <div class="text-[11px] text-[var(--text-secondary)] tabular-nums mt-0.5">
                          {{ Math.max(1, Math.round(item.sizeBytes / 1024)) }} KB · 本地已快取
                        </div>
                      </div>
                      <Icon
                        v-if="settings.spatialEffectId === item.id"
                        :icon="iconCheck"
                        class="w-4.5 h-4.5 am-accent-text shrink-0"
                      />
                    </button>
                    <button
                      type="button"
                      class="w-8 h-8 rounded-full bg-transparent border-0 text-[var(--text-tertiary)] flex items-center justify-center shrink-0 am-tap"
                      :aria-label="t('audio.spatialDelete')"
                      @click="handleDeleteLocal(item.id)"
                    >
                      <Icon :icon="iconTrash" class="w-4 h-4" />
                    </button>
                  </div>
                </div>
              </div>

              <!-- Sub-Tab 2: Online Artist Effects -->
              <div v-else-if="spatialSubTab === 'artist'" key="artist" class="space-y-2" data-spatial-panel-artist>
                <div v-if="loadingArtist" class="py-10 text-center text-[12.5px] text-[var(--text-secondary)]">
                  {{ t('audio.spatialLoading') }}
                </div>
                <button
                  v-else-if="artistError"
                  type="button"
                  class="w-full py-10 rounded-[16px] bg-[var(--bg-card)] text-[12.5px] text-[var(--text-secondary)] border-0 am-tap"
                  @click="loadArtistEffects(true)"
                >
                  {{ t('audio.spatialLoadFail') }}
                </button>
                <div v-else class="space-y-2">
                  <button
                    v-for="fx in artistEffects"
                    :key="fx.id"
                    type="button"
                    class="w-full rounded-[16px] px-3 py-2.5 border-0 flex items-center justify-between gap-3 text-left shadow-xs am-tap"
                    :class="settings.spatialEffectId === fx.id ? 'aes-row-active' : 'bg-[var(--bg-card)]'"
                    @click="
                      applyRemoteOrLocalSpatial({
                        id: fx.id,
                        name: fx.name,
                        source: 'artist',
                        url: fx.irsUrl,
                        urls: fx.irsUrls,
                      })
                    "
                  >
                    <div class="w-10 h-10 rounded-[11px] bg-[var(--bg-subtle)] overflow-hidden flex items-center justify-center shrink-0">
                      <img
                        v-if="fx.iconUrl && !brokenImageIds.has(fx.id)"
                        :src="fx.iconUrl"
                        :alt="fx.name"
                        loading="lazy"
                        decoding="async"
                        class="w-full h-full object-cover"
                        @error="markImageBroken(fx.id)"
                      />
                      <Icon v-else :icon="iconSparkles" class="w-4.5 h-4.5 am-accent-text" />
                    </div>
                    <div class="min-w-0 flex-1">
                      <div class="text-[13.5px] font-semibold text-[var(--text-primary)] truncate">{{ fx.name }}</div>
                      <div class="text-[11px] text-[var(--text-secondary)] truncate mt-0.5">
                        {{ fx.userCount > 0 ? `${fx.userCount.toLocaleString()} 人在用` : fx.creator }}
                      </div>
                    </div>
                    <Icon
                      v-if="applyingEffectId === fx.id"
                      :icon="iconRefresh"
                      class="w-4 h-4 am-accent-text animate-spin shrink-0"
                    />
                    <span
                      v-else-if="settings.spatialEffectId === fx.id"
                      class="px-2.5 h-7 rounded-full aes-active-pill text-[11px] font-semibold inline-flex items-center gap-1 shrink-0"
                    >
                      <Icon :icon="iconCheck" class="w-3.5 h-3.5" />
                      <span>使用中</span>
                    </span>
                    <span
                      v-else-if="localEffectIdSet.has(fx.id)"
                      class="px-2.5 h-7 rounded-full bg-[var(--bg-subtle)] text-[var(--text-secondary)] text-[11px] font-semibold inline-flex items-center shrink-0"
                    >
                      已下載
                    </span>
                    <Icon v-else :icon="iconDownload" class="w-4 h-4 text-[var(--text-tertiary)] shrink-0 mr-1" />
                  </button>
                </div>
              </div>

              <!-- Sub-Tab 3: Headphone Profiles (Search + Single-Row Brand Rail + Expandable 54 Brands) -->
              <div v-else-if="spatialSubTab === 'headphone'" key="headphone" class="space-y-2.5" data-spatial-panel-headphone>
                <div v-if="loadingHeadphone" class="py-10 text-center text-[12.5px] text-[var(--text-secondary)]">
                  {{ t('audio.spatialLoading') }}
                </div>
                <button
                  v-else-if="headphoneError"
                  type="button"
                  class="w-full py-10 rounded-[16px] bg-[var(--bg-card)] text-[12.5px] text-[var(--text-secondary)] border-0 am-tap"
                  @click="loadHeadphonePlaza(true)"
                >
                  {{ t('audio.spatialLoadFail') }}
                </button>
                <template v-else>
                  <!-- Search Bar -->
                  <div class="relative flex items-center">
                    <Icon :icon="iconSearch" class="w-4 h-4 text-[var(--text-tertiary)] absolute left-3 pointer-events-none" />
                    <input
                      v-model="headphoneQuery"
                      type="text"
                      :placeholder="t('audio.spatialBrandSearch')"
                      class="w-full h-9.5 pl-9 pr-8 rounded-[14px] bg-[var(--bg-card)] text-[13px] text-[var(--text-primary)] border-0 outline-none shadow-xs"
                    />
                    <button
                      v-if="headphoneQuery"
                      type="button"
                      class="w-6 h-6 rounded-full bg-transparent border-0 text-[var(--text-tertiary)] absolute right-2 flex items-center justify-center"
                      @click="headphoneQuery = ''"
                    >
                      <Icon :icon="iconX" class="w-3.5 h-3.5" />
                    </button>
                  </div>

                  <!-- Brand Strip Header + Expand Toggle (Keeps 54 brands out of the way by default) -->
                  <div class="space-y-2">
                    <div class="flex items-center justify-between gap-2 px-0.5">
                      <span class="text-[12px] font-semibold text-[var(--text-secondary)]">
                        品牌 · {{ selectedBrandName || '熱門' }}
                      </span>
                      <button
                        v-if="!headphoneQuery && headphoneBrands.length > 8"
                        type="button"
                        class="inline-flex items-center gap-1 px-2.5 h-6.5 rounded-full bg-[var(--bg-card)] text-[11.5px] font-semibold am-accent-text border-0 am-tap"
                        data-headphone-brands-toggle
                        @click="showAllBrands = !showAllBrands"
                      >
                        <span>{{ showAllBrands ? '收起品牌' : `全部 ${headphoneBrands.length} 品牌` }}</span>
                        <Icon
                          :icon="iconChevronDown"
                          class="w-3.5 h-3.5 transition-transform"
                          :class="showAllBrands ? 'rotate-180' : ''"
                        />
                      </button>
                    </div>

                    <!-- Default: Single-row Horizontal Rail; Expanded or Searching: Full Grid -->
                    <div
                      v-if="filteredBrands.length"
                      :class="
                        showAllBrands || headphoneQuery
                          ? 'flex flex-wrap gap-1.5 rounded-[16px] bg-[var(--bg-card)] p-2.5 shadow-xs'
                          : 'am-hscroll flex items-center gap-1.5 pb-0.5'
                      "
                      data-headphone-brands
                    >
                      <button
                        v-for="b in filteredBrands"
                        :key="b.brandId"
                        type="button"
                        class="px-3 h-8 rounded-full text-[12px] font-semibold border-0 inline-flex items-center gap-1.5 shrink-0 am-tap"
                        :class="
                          selectedBrandId === b.brandId
                            ? 'am-accent-bg text-[var(--accent-fg)] shadow-xs'
                            : 'bg-[var(--bg-card)] text-[var(--text-secondary)]'
                        "
                        @click="selectBrand(b.brandId, showAllBrands)"
                      >
                        <img
                          v-if="b.logo && !brokenImageIds.has(`brand_${b.brandId}`)"
                          :src="b.logo"
                          alt=""
                          loading="lazy"
                          class="w-4 h-4 rounded-full object-contain bg-white/95 p-0.5 shrink-0"
                          @error="markImageBroken(`brand_${b.brandId}`)"
                        />
                        <span>{{ b.brand }}</span>
                      </button>
                    </div>
                  </div>

                  <!-- Universal Headphone Profile -->
                  <button
                    v-if="commonHeadphone && !headphoneQuery"
                    type="button"
                    class="w-full rounded-[16px] px-3.5 py-2.5 border-0 flex items-center justify-between gap-2.5 text-left shadow-xs am-tap"
                    :class="settings.spatialEffectId === commonHeadphone.id ? 'aes-row-active' : 'bg-[var(--bg-card)]'"
                    @click="
                      applyRemoteOrLocalSpatial({
                        id: commonHeadphone.id,
                        name: commonHeadphone.name,
                        source: 'headphone',
                        url: commonHeadphone.irsUrl,
                        urls: commonHeadphone.irsUrls,
                      })
                    "
                  >
                    <div class="w-9 h-9 rounded-[10px] bg-[var(--bg-subtle)] flex items-center justify-center shrink-0">
                      <Icon :icon="iconHeadphones" class="w-4.5 h-4.5 am-accent-text" />
                    </div>
                    <div class="min-w-0 flex-1">
                      <div class="text-[13.5px] font-semibold text-[var(--text-primary)] truncate">
                        {{ commonHeadphone.name }}
                      </div>
                      <div class="text-[11px] text-[var(--text-secondary)]">{{ t('audio.spatialCommonHp') }}</div>
                    </div>
                    <Icon
                      :icon="settings.spatialEffectId === commonHeadphone.id ? iconCheck : iconDownload"
                      class="w-4 h-4 am-accent-text shrink-0"
                    />
                  </button>

                  <!-- Selected Brand Models Grid (Immediately visible without scrolling past 54 brands!) -->
                  <div v-if="loadingModels" class="py-6 text-center text-[12px] text-[var(--text-secondary)]">
                    {{ t('audio.spatialLoading') }}
                  </div>
                  <div v-else-if="filteredModels.length" class="grid grid-cols-2 gap-2">
                    <button
                      v-for="m in filteredModels"
                      :key="m.modelId"
                      type="button"
                      :disabled="!m.effect"
                      class="aes-model-tile am-tap text-left px-3 justify-between shadow-xs"
                      :class="{ 'is-active': m.effect && settings.spatialEffectId === m.effect.id }"
                      @click="
                        m.effect &&
                        applyRemoteOrLocalSpatial({
                          id: m.effect.id,
                          name: `${m.brandName} ${m.model}`.trim(),
                          source: 'headphone',
                          url: m.effect.irsUrl,
                          urls: m.effect.irsUrls,
                        })
                      "
                    >
                      <span class="truncate">{{ m.model }}</span>
                      <Icon
                        v-if="m.effect && applyingEffectId === m.effect.id"
                        :icon="iconRefresh"
                        class="w-3.5 h-3.5 animate-spin shrink-0 ml-1"
                      />
                      <Icon
                        v-else-if="m.effect && settings.spatialEffectId === m.effect.id"
                        :icon="iconCheck"
                        class="w-3.5 h-3.5 shrink-0 ml-1"
                      />
                    </button>
                  </div>
                  <div v-else class="py-6 text-center text-[12px] text-[var(--text-secondary)]">
                    當前篩選下暫無對應耳機型號
                  </div>
                </template>
              </div>

              <!-- Sub-Tab 4: Creator Effects Marketplace (1200+ Community Effects) -->
              <div v-else-if="spatialSubTab === 'market'" key="market" class="space-y-2.5" data-spatial-panel-market>
                <div class="flex items-center justify-between gap-2">
                  <div class="flex items-center gap-1.5">
                    <button
                      v-for="opt in marketSortOptions"
                      :key="opt.id"
                      type="button"
                      class="px-3 h-7.5 rounded-full text-[12px] font-semibold border-0 am-tap"
                      :class="
                        marketSort === opt.id
                          ? 'am-accent-bg text-[var(--accent-fg)]'
                          : 'bg-[var(--bg-card)] text-[var(--text-secondary)]'
                      "
                      @click="selectMarketSort(opt.id)"
                    >
                      {{ opt.label }}
                    </button>
                  </div>
                  <span v-if="marketTotal > 0" class="text-[11px] font-medium tabular-nums text-[var(--text-tertiary)] shrink-0">
                    {{ marketTotal }} 個音效
                  </span>
                </div>

                <div class="relative flex items-center">
                  <Icon :icon="iconSearch" class="w-4 h-4 text-[var(--text-tertiary)] absolute left-3 pointer-events-none" />
                  <input
                    v-model="marketQuery"
                    type="text"
                    :placeholder="t('audio.spatialMarketSearch')"
                    class="w-full h-9.5 pl-9 pr-8 rounded-[14px] bg-[var(--bg-card)] text-[13px] text-[var(--text-primary)] border-0 outline-none shadow-xs"
                  />
                  <button
                    v-if="marketQuery"
                    type="button"
                    class="w-6 h-6 rounded-full bg-transparent border-0 text-[var(--text-tertiary)] absolute right-2 flex items-center justify-center"
                    @click="marketQuery = ''"
                  >
                    <Icon :icon="iconX" class="w-3.5 h-3.5" />
                  </button>
                </div>

                <div v-if="loadingMarket" class="py-10 text-center text-[12.5px] text-[var(--text-secondary)]">
                  {{ t('audio.spatialLoading') }}
                </div>
                <button
                  v-else-if="marketError"
                  type="button"
                  class="w-full py-10 rounded-[16px] bg-[var(--bg-card)] text-[12.5px] text-[var(--text-secondary)] border-0 am-tap"
                  @click="loadMarketEffects(true)"
                >
                  {{ t('audio.spatialLoadFail') }}
                </button>
                <div v-else class="space-y-2">
                  <button
                    v-for="fx in filteredMarketEffects"
                    :key="fx.id"
                    type="button"
                    class="w-full rounded-[16px] px-3 py-2.5 border-0 flex items-center justify-between gap-3 text-left shadow-xs am-tap"
                    :class="settings.spatialEffectId === fx.id ? 'aes-row-active' : 'bg-[var(--bg-card)]'"
                    @click="
                      applyRemoteOrLocalSpatial({
                        id: fx.id,
                        name: fx.name,
                        source: 'market',
                        url: fx.irsUrl,
                        urls: fx.irsUrls,
                      })
                    "
                  >
                    <div class="w-10 h-10 rounded-[11px] bg-[var(--bg-subtle)] overflow-hidden flex items-center justify-center shrink-0">
                      <img
                        v-if="fx.iconUrl && !brokenImageIds.has(fx.id)"
                        :src="fx.iconUrl"
                        :alt="fx.name"
                        loading="lazy"
                        decoding="async"
                        class="w-full h-full object-cover"
                        @error="markImageBroken(fx.id)"
                      />
                      <Icon v-else :icon="iconMusic" class="w-4.5 h-4.5 am-accent-text" />
                    </div>
                    <div class="min-w-0 flex-1">
                      <div class="text-[13.5px] font-semibold text-[var(--text-primary)] truncate">{{ fx.name }}</div>
                      <div class="text-[11px] text-[var(--text-secondary)] truncate mt-0.5">
                        {{ fx.creator }} · {{ fx.userCount.toLocaleString() }} 人在用
                      </div>
                    </div>
                    <Icon
                      v-if="applyingEffectId === fx.id"
                      :icon="iconRefresh"
                      class="w-4 h-4 am-accent-text animate-spin shrink-0"
                    />
                    <span
                      v-else-if="settings.spatialEffectId === fx.id"
                      class="px-2.5 h-7 rounded-full aes-active-pill text-[11px] font-semibold inline-flex items-center gap-1 shrink-0"
                    >
                      <Icon :icon="iconCheck" class="w-3.5 h-3.5" />
                      <span>使用中</span>
                    </span>
                    <span
                      v-else-if="localEffectIdSet.has(fx.id)"
                      class="px-2.5 h-7 rounded-full bg-[var(--bg-subtle)] text-[var(--text-secondary)] text-[11px] font-semibold inline-flex items-center shrink-0"
                    >
                      已下載
                    </span>
                    <Icon v-else :icon="iconDownload" class="w-4 h-4 text-[var(--text-tertiary)] shrink-0 mr-1" />
                  </button>

                  <button
                    v-if="hasMoreMarket && !marketQuery"
                    type="button"
                    :disabled="loadingMoreMarket"
                    class="w-full h-9.5 rounded-[14px] bg-[var(--bg-card)] text-[12.5px] font-semibold text-[var(--text-secondary)] border-0 shadow-xs am-tap"
                    @click="loadMoreMarketEffects"
                  >
                    {{ loadingMoreMarket ? t('audio.spatialLoading') : t('common.loadMore') }}
                  </button>
                </div>
              </div>
              </Transition>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  </Transition>
</template>

<style scoped>
.aes-eq-track {
  position: relative;
  width: 4px;
  height: 112px;
  border-radius: 999px;
  background: var(--bg-subtle);
}

.aes-eq-fill {
  position: absolute;
  bottom: 0;
  left: 0;
  right: 0;
  border-radius: 999px;
  background: var(--accent);
}

.aes-eq-thumb {
  position: absolute;
  left: 50%;
  width: 12px;
  height: 12px;
  margin-left: -6px;
  border-radius: 50%;
  background: #ffffff;
  border: 2px solid var(--accent);
  box-shadow: 0 1px 4px rgba(0, 0, 0, 0.25);
  pointer-events: none;
}

.aes-eq-range {
  position: absolute;
  width: 118px;
  height: 28px;
  opacity: 0.001;
  transform: rotate(-90deg);
  cursor: pointer;
}

.aes-tile {
  height: 42px;
  padding: 0 10px;
  border-radius: 13px;
  background: var(--bg-subtle);
  color: var(--text-primary);
  border: 1px solid transparent;
  font-size: 13px;
  font-weight: 600;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 0;
  cursor: pointer;
}

.aes-model-tile {
  height: 44px;
  border-radius: 14px;
  background: var(--bg-card);
  color: var(--text-primary);
  border: 1px solid transparent;
  font-size: 13px;
  font-weight: 600;
  display: inline-flex;
  align-items: center;
  min-width: 0;
  cursor: pointer;
}

.aes-tile.is-active,
.aes-model-tile.is-active {
  background: rgba(52, 86, 190, 0.14);
  color: var(--accent);
  border-color: rgba(52, 86, 190, 0.42);
}

.dark .aes-tile.is-active,
.dark .aes-model-tile.is-active {
  background: rgba(107, 150, 255, 0.18);
  color: var(--accent);
  border-color: rgba(107, 150, 255, 0.45);
}

.aes-row-active {
  background: rgba(52, 86, 190, 0.12);
}

.dark .aes-row-active {
  background: rgba(107, 150, 255, 0.16);
}

.aes-active-pill {
  background: rgba(52, 86, 190, 0.14);
  color: var(--accent);
}

.dark .aes-active-pill {
  background: rgba(107, 150, 255, 0.18);
  color: var(--accent);
}

.aes-quality-active {
  background: rgba(52, 86, 190, 0.13);
  border-color: rgba(52, 86, 190, 0.36);
  color: var(--accent);
}

.dark .aes-quality-active {
  background: rgba(107, 150, 255, 0.18);
  border-color: rgba(107, 150, 255, 0.42);
  color: var(--accent);
}

.aes-underline-tabs {
  position: relative;
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  padding: 2px 0 6px;
  isolation: isolate;
  contain: layout paint style;
}

.aes-underline-tab {
  position: relative;
  height: 30px;
  padding: 0 4px;
  border: 0;
  background: transparent;
  font-size: 13px;
  font-weight: 600;
  color: var(--text-secondary);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  transition: color 180ms ease;
}

.aes-underline-tab.is-active {
  color: var(--text-primary);
  font-weight: 700;
}

.aes-underline-indicator {
  position: absolute;
  bottom: 0;
  height: 2.5px;
  display: flex;
  justify-content: center;
  pointer-events: none;
  transition: left 220ms cubic-bezier(0.22, 1, 0.36, 1);
}

.aes-underline-bar {
  width: 24px;
  height: 2.5px;
  border-radius: 999px;
  background: var(--accent);
}

.aes-body-stage {
  contain: layout style;
}
</style>
