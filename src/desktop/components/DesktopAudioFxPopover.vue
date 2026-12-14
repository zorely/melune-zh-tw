<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';
import { Icon } from '@iconify/vue';
import iconCheck from '@iconify/icons-tabler/check';
import iconRefresh from '@iconify/icons-tabler/refresh';
import iconSearch from '@iconify/icons-tabler/search';
import iconX from '@iconify/icons-tabler/x';
import iconHeadphones from '@iconify/icons-tabler/headphones';
import iconPlus from '@iconify/icons-tabler/plus';
import iconTrash from '@iconify/icons-tabler/trash';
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
import { SONG_EFFECT_OPTIONS, type SongEffectId } from '@/constants/songEffects';
import { usePlayerStore } from '@/stores/player';
import { useSettingsStore } from '@/stores/settings';
import { useUiStore } from '@/stores/ui';
import { useI18n } from '@/i18n';
import { useApplePaneTransition } from '@/composables/useApplePaneTransition';
import { useDesktopStore } from '../desktopState';

const props = defineProps<{
  open: boolean;
  placement?: 'dock' | 'stage';
}>();

const emit = defineEmits<{
  close: [];
}>();

type FxTab = 'song' | 'eq' | 'spatial' | 'market' | 'output';
type SpatialSub = 'artist' | 'headphone' | 'mine';

const player = usePlayerStore();
const settings = useSettingsStore();
const ui = useUiStore();
const desktop = useDesktopStore();
const { t } = useI18n();

const activeTab = ref<FxTab>('song');
const spatialSub = ref<SpatialSub>('artist');
const applyingSpatialId = ref('');
const spatialSubDirection = ref<'forward' | 'backward'>('forward');

const FX_TAB_ORDER: FxTab[] = ['song', 'eq', 'spatial', 'market', 'output'];
const SPATIAL_SUB_ORDER: SpatialSub[] = ['artist', 'headphone', 'mine'];

const activeFxTabIndex = computed(() => {
  const idx = FX_TAB_ORDER.indexOf(activeTab.value);
  return idx >= 0 ? idx : 0;
});
const fxPaneTransition = useApplePaneTransition(activeFxTabIndex, 340);

const spatialSubTransition = computed(() =>
  spatialSubDirection.value === 'forward' ? 'pt-sub-push' : 'pt-sub-pop',
);

function selectFxTab(id: FxTab) {
  if (activeTab.value === id) return;
  activeTab.value = id;
}

function selectSpatialSub(id: SpatialSub) {
  if (spatialSub.value === id) return;
  spatialSubDirection.value =
    SPATIAL_SUB_ORDER.indexOf(id) >= SPATIAL_SUB_ORDER.indexOf(spatialSub.value) ? 'forward' : 'backward';
  spatialSub.value = id;
}

const artistEffects = ref<SpatialEffectItem[]>([]);
const loadingArtist = ref(false);
const localEffects = ref<LocalSpatialEffectItem[]>([]);
const headphoneBrands = ref<HeadphoneBrandItem[]>([]);
const selectedBrandId = ref(0);
const headphoneModels = ref<HeadphoneModelItem[]>([]);
const loadingHeadphone = ref(false);
const marketSort = ref<2 | 3 | 1>(2);
const marketEffects = ref<SpatialEffectItem[]>([]);
const marketQuery = ref('');
const loadingMarket = ref(false);

const navItems = computed<Array<{ id: FxTab; label: string }>>(() => [
  { id: 'song', label: t('desktop.audioFx.tabSong') },
  { id: 'eq', label: 'EQ & 響度' },
  { id: 'spatial', label: t('desktop.audioFx.tabSpatial') },
  { id: 'market', label: t('desktop.audioFx.tabMarket') },
  { id: 'output', label: '音質與音效卡' },
]);

const qualityOptions = computed<Array<{ id: AudioQuality; label: string }>>(() => [
  { id: 'high', label: t('settings.qualityHigh') },
  { id: 'flac', label: t('settings.qualityFlac') },
  { id: '320', label: t('settings.quality320') },
  { id: '128', label: t('settings.quality128') },
]);

const displayedQuality = computed<AudioQuality>(() =>
  player.currentSong && player.activeStreamQuality ? player.activeStreamQuality : settings.quality,
);

function isQualityAvailable(q: AudioQuality): boolean {
  if (!player.currentSong) return true;
  const avail = player.availableQualities;
  if (!avail || avail.length === 0) return true;
  return avail.includes(q);
}

function pickQuality(q: AudioQuality) {
  if (!isQualityAvailable(q)) return;
  player.selectQualityForCurrentTrack(q);
}

const activeSpecLabel = computed(() => {
  const sp = player.activeAudioSpec;
  if (!sp || !sp.codec) return '';
  const sr = sp.sampleRate ? `${(sp.sampleRate / 1000).toFixed(sp.sampleRate % 1000 === 0 ? 0 : 1)} kHz` : '';
  const bits = sp.bitDepth ? `${sp.bitDepth}-bit` : '';
  const kbps = sp.bitrateKbps ? `${sp.bitrateKbps} kbps` : '';
  return [sp.codec, [sr, bits].filter(Boolean).join(' / '), kbps].filter(Boolean).join(' · ');
});

async function pickAudioOutputDevice(deviceId: string, name: string) {
  const ok = await desktop.selectOutputDevice(deviceId);
  if (ok) {
    ui.showToast(t('desktop.dock.outputSwitched', { name }));
  }
}

const eqPresets = computed<Array<{ id: Exclude<EqPresetId, 'custom'>; label: string }>>(() => [
  { id: 'flat', label: t('settings.eq.flat') },
  { id: 'pop', label: t('settings.eq.pop') },
  { id: 'rock', label: t('settings.eq.rock') },
  { id: 'classical', label: t('settings.eq.classical') },
  { id: 'jazz', label: t('settings.eq.jazz') },
  { id: 'electronic', label: t('settings.eq.electronic') },
  { id: 'metal', label: t('settings.eq.metal') },
  { id: 'folk', label: t('settings.eq.folk') },
  { id: 'vocal', label: t('settings.eq.vocal') },
  { id: 'bass', label: t('settings.eq.bass') },
  { id: 'night', label: t('settings.eq.night') },
  { id: 'live', label: t('settings.eq.live') },
]);

const hasAnyFx = computed(
  () =>
    settings.songEffectId !== 'off' ||
    player.activeSongEffectId !== 'off' ||
    Boolean(settings.spatialEffectId) ||
    settings.eqPreset !== 'flat',
);

const filteredMarket = computed(() => {
  const q = marketQuery.value.trim().toLowerCase();
  if (!q) return marketEffects.value;
  return marketEffects.value.filter(
    (fx) => fx.name.toLowerCase().includes(q) || fx.creator.toLowerCase().includes(q),
  );
});

const wetMixPct = computed(() => Math.round(Math.max(0, Math.min(1, settings.spatialEffectWetMix)) * 100));

function formatDb(db: number): string {
  const n = Math.round((Number(db) || 0) * 10) / 10;
  if (Math.abs(n) < 0.05) return '0';
  return n > 0 ? `+${n}` : `${n}`;
}

function bandHeightPct(db: number): number {
  return Math.max(4, Math.min(100, ((db + 12) / 24) * 100));
}

async function selectSongEffect(id: SongEffectId) {
  await player.applySongEffect(id);
}

async function ensureArtistEffects(force = false) {
  if (loadingArtist.value || (artistEffects.value.length > 0 && !force)) return;
  loadingArtist.value = true;
  try {
    artistEffects.value = await kugouApi.getArtistSpatialEffects(1, 30);
  } catch {
    artistEffects.value = [];
  } finally {
    loadingArtist.value = false;
  }
}

async function ensureHeadphones(force = false) {
  if (loadingHeadphone.value || (headphoneBrands.value.length > 0 && !force)) return;
  loadingHeadphone.value = true;
  try {
    const brands = await kugouApi.getHeadphoneBrands(1, 50);
    headphoneBrands.value = brands;
    if (brands.length > 0 && !selectedBrandId.value) {
      await pickBrand(brands[0].brandId);
    }
  } catch {
    headphoneBrands.value = [];
  } finally {
    loadingHeadphone.value = false;
  }
}

async function pickBrand(brandId: number) {
  selectedBrandId.value = brandId;
  try {
    headphoneModels.value = await kugouApi.getHeadphoneModels(brandId, 1, 40);
  } catch {
    headphoneModels.value = [];
  }
}

async function refreshLocal() {
  localEffects.value = await echoPlayer.listLocalSpatialEffects().catch(() => []);
}

async function importLocalIr() {
  const res = await echoPlayer.importLocalSpatialEffect();
  if (res.ok && res.id) {
    await refreshLocal();
    ui.showToast(`已匯入本地空間脈衝：${res.name || '本地音效'}`);
  } else if (!res.cancelled && res.error) {
    ui.showToast(res.error);
  }
}

async function removeLocalIr(loc: LocalSpatialEffectItem) {
  const ok = await echoPlayer.deleteLocalSpatialEffect(loc.id);
  if (ok) {
    if (settings.spatialEffectId === loc.id) {
      await clearSpatial();
    }
    await refreshLocal();
    ui.showToast(`已刪除本地脈衝：${loc.name}`);
  } else {
    ui.showToast('刪除本地空間脈衝失敗');
  }
}

async function ensureMarket(force = false) {
  if (loadingMarket.value || (marketEffects.value.length > 0 && !force)) return;
  loadingMarket.value = true;
  try {
    const res = await kugouApi.getMarketplaceSpatialEffects({
      sort: marketSort.value,
      page: 1,
      pagesize: 24,
    });
    marketEffects.value = res.items;
  } catch {
    marketEffects.value = [];
  } finally {
    loadingMarket.value = false;
  }
}

async function applySpatial(payload: {
  id: string;
  name: string;
  source: 'artist' | 'headphone' | 'market' | 'local';
  url?: string;
  urls?: string[];
}) {
  if (applyingSpatialId.value) return;
  applyingSpatialId.value = payload.id;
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
      await refreshLocal();
      ui.showToast(`${payload.name} 已生效`);
    } else {
      ui.showToast(res.error || '音效檔案載入失敗');
    }
  } finally {
    applyingSpatialId.value = '';
  }
}

async function clearSpatial() {
  await echoPlayer.clearSpatialEffect().catch(() => {});
  settings.clearSpatialEffectState();
}

watch(
  () => [props.open, activeTab.value, spatialSub.value] as const,
  ([isOpen, tab, sub]) => {
    if (!isOpen) return;
    if (tab === 'spatial') {
      if (sub === 'artist') void ensureArtistEffects();
      else if (sub === 'headphone') void ensureHeadphones();
      else void refreshLocal();
    } else if (tab === 'market') {
      void ensureMarket();
    } else if (tab === 'output') {
      void desktop.refreshOutputDevices();
    }
  },
);

onMounted(() => {
  if (props.open && activeTab.value === 'spatial') {
    void ensureArtistEffects();
  }
});
</script>

<template>
  <Transition name="dt-popover">
    <div
      v-if="open"
      class="dt-popover dt-popover-origin-bc w-[536px] max-w-[calc(100vw-32px)] h-[min(368px,calc(100vh-148px))] rounded-[22px] overflow-hidden flex select-none"
      :class="placement === 'stage' ? 'text-white' : ''"
      data-desktop-audiofx-popover
      @mousedown.stop
      @click.stop
    >
      <!-- Left Vertical Category Rail (EchoMusic Desktop Pattern) -->
      <aside class="w-[116px] shrink-0 border-r border-[var(--hairline)] p-2.5 flex flex-col justify-between bg-[var(--bg-subtle)]/35">
        <nav class="flex flex-col gap-1">
          <button
            v-for="item in navItems"
            :key="item.id"
            type="button"
            class="dt-spring-press w-full h-9 px-3 rounded-[11px] border-0 text-[12.5px] font-semibold text-left cursor-pointer transition-colors"
            :class="
              activeTab === item.id
                ? 'bg-[var(--accent)] text-[var(--accent-fg)] shadow-xs'
                : 'bg-transparent text-[var(--text-primary)]/85 hover:bg-[var(--dt-hover-row)]'
            "
            :data-audiofx-tab="item.id"
            @click="selectFxTab(item.id)"
          >
            {{ item.label }}
          </button>
        </nav>

        <button
          v-if="hasAnyFx"
          type="button"
          class="dt-spring-press w-full h-8 px-2.5 rounded-[10px] border border-[var(--hairline)] bg-[var(--bg-subtle)] hover:bg-[var(--dt-hover-row)] text-[11.5px] font-semibold text-[var(--text-secondary)] hover:text-[var(--text-primary)] flex items-center justify-center gap-1 cursor-pointer"
          @click="player.resetAllAudioEffects()"
        >
          <Icon :icon="iconRefresh" class="w-3.5 h-3.5" />
          <span>{{ t('desktop.audioFx.resetAll') }}</span>
        </button>
      </aside>

      <!-- Right Fluid Workbench Content with Persistent Zero-Flicker Apple Parallax Stage -->
      <div class="flex-1 min-w-0 flex flex-col overflow-hidden">
        <div class="pt-pane-stage" style="--pt-pane-bg: var(--dt-popover-solid, var(--bg-card));">
        <!-- Tab 1: Song Stem Effects (EchoMusic 3-column card grid) -->
        <div
          class="pt-pane dt-scroll p-4 space-y-3.5"
          :class="fxPaneTransition.getPaneClass(0)"
          :aria-hidden="activeFxTabIndex !== 0"
        >
          <div class="flex items-center justify-between gap-2">
            <h3 class="text-[14px] font-bold text-[var(--text-primary)] m-0">
              {{ t('desktop.audioFx.tabSong') }}
            </h3>
            <button
              v-if="player.songEffectSwitching"
              type="button"
              class="h-6 px-2.5 rounded-full border border-[var(--hairline)] bg-[var(--bg-subtle)] text-[11px] font-semibold text-[var(--text-secondary)] hover:text-[var(--text-primary)] inline-flex items-center gap-1 cursor-pointer"
              @click="player.cancelSongEffectSwitch()"
            >
              <Icon :icon="iconX" class="w-3 h-3" />
              <span>{{ t('common.cancel') }}</span>
            </button>
          </div>

          <div class="grid grid-cols-3 gap-2.5" data-audiofx-song-grid>
            <button
              v-for="opt in SONG_EFFECT_OPTIONS"
              :key="opt.id"
              type="button"
              class="dt-spring-press h-11 px-3 rounded-[12px] border text-[13px] font-semibold flex items-center justify-center gap-1.5 cursor-pointer transition-all"
              :class="
                settings.songEffectId === opt.id
                  ? 'border-[var(--accent)]/55 bg-[var(--accent)]/14 am-accent-text shadow-xs'
                  : 'border-[var(--hairline)] bg-[var(--bg-subtle)]/70 hover:bg-[var(--dt-hover-row)] text-[var(--text-primary)]'
              "
              :data-song-effect-btn="opt.id"
              @click="selectSongEffect(opt.id)"
            >
              <span>{{ opt.label }}</span>
              <Icon v-if="settings.songEffectId === opt.id" :icon="iconCheck" class="w-3.5 h-3.5 shrink-0" />
            </button>
          </div>

          <p class="m-0 pt-1 text-[11.5px] leading-relaxed text-[var(--text-tertiary)]">
            {{ player.currentSong ? `${player.currentSong.title} · ${player.currentSong.artist}` : t('desktop.audioFx.noSong') }}
          </p>
        </div>

        <!-- Tab 2: 10-Band Graphic EQ -->
        <div
          class="pt-pane dt-scroll p-4 space-y-3.5"
          :class="fxPaneTransition.getPaneClass(1)"
          :aria-hidden="activeFxTabIndex !== 1"
        >
          <div class="flex items-center justify-between gap-2">
            <h3 class="text-[14px] font-bold text-[var(--text-primary)] m-0">
              {{ t('desktop.audioFx.tabEq') }}
            </h3>
            <button
              type="button"
              class="h-6.5 px-2.5 rounded-full border border-[var(--hairline)] bg-[var(--bg-subtle)] text-[11px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
              @click="settings.resetEq()"
            >
              {{ t('settings.eq.flat') }}
            </button>
          </div>

          <div class="flex flex-wrap gap-1.5">
            <button
              v-for="preset in eqPresets"
              :key="preset.id"
              type="button"
              class="dt-spring-press h-7 px-2.5 rounded-full border text-[11.5px] font-semibold cursor-pointer transition-all"
              :class="
                settings.eqPreset === preset.id
                  ? 'border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-fg)]'
                  : 'border-[var(--hairline)] bg-[var(--bg-subtle)]/70 text-[var(--text-primary)] hover:bg-[var(--dt-hover-row)]'
              "
              @click="settings.applyEqPreset(preset.id)"
            >
              {{ preset.label }}
            </button>
          </div>

          <div class="grid grid-cols-10 gap-1.5 pt-2">
            <div v-for="(label, idx) in EQ_BAND_LABELS" :key="label" class="flex flex-col items-center gap-1.5">
              <span class="text-[9.5px] tabular-nums text-[var(--text-tertiary)]">
                {{ formatDb(settings.eqBands[idx] || 0) }}
              </span>
              <div class="relative w-3.5 h-[96px] rounded-full bg-[var(--bg-subtle)] overflow-hidden flex items-end justify-center">
                <div
                  class="w-full rounded-full bg-[var(--accent)] transition-all duration-100"
                  :style="{ height: `${bandHeightPct(settings.eqBands[idx] || 0)}%` }"
                />
                <input
                  type="range"
                  min="-12"
                  max="12"
                  step="0.5"
                  :value="settings.eqBands[idx] || 0"
                  aria-label="EQ Band"
                  class="absolute inset-0 opacity-0 cursor-ns-resize"
                  style="writing-mode: vertical-lr; direction: rtl;"
                  @input="settings.setEqBandGain(idx, Number(($event.target as HTMLInputElement).value))"
                />
              </div>
              <span class="text-[9.5px] font-medium text-[var(--text-secondary)] tabular-nums">{{ label }}</span>
            </div>
          </div>

          <!-- Loudness Normalization Quick Control -->
          <div class="pt-2 border-t border-[var(--hairline)] space-y-2">
            <div class="flex items-center justify-between gap-3">
              <div class="min-w-0">
                <div class="text-[12px] font-semibold text-[var(--text-primary)]">響度均衡 (ReplayGain / EBU R128)</div>
                <div class="text-[10.5px] text-[var(--text-tertiary)]">
                  目標 {{ settings.volumeTargetLufs }} LUFS · 自動抹平不同曲目音量落差
                </div>
              </div>
              <button
                type="button"
                role="switch"
                :aria-checked="settings.volumeLeveling"
                class="dt-switch shrink-0"
                :class="settings.volumeLeveling ? 'is-on' : ''"
                @click="settings.volumeLeveling = !settings.volumeLeveling"
              >
                <span class="dt-switch-thumb" />
              </button>
            </div>
            <div v-if="settings.volumeLeveling" class="grid grid-cols-4 gap-1.5" data-desktop-fx-lufs-pills>
              <button
                v-for="lufs in [-11, -14, -16, -18]"
                :key="lufs"
                type="button"
                class="h-7 rounded-lg border text-[11px] font-semibold tabular-nums cursor-pointer transition-colors"
                :class="
                  settings.volumeTargetLufs === lufs
                    ? 'border-[var(--accent)] bg-[var(--accent)]/14 am-accent-text'
                    : 'border-[var(--hairline)] bg-[var(--bg-subtle)]/60 text-[var(--text-secondary)] hover:bg-[var(--dt-hover-row)]'
                "
                @click="settings.volumeTargetLufs = lufs as any"
              >
                {{ lufs }} LUFS
              </button>
            </div>
          </div>
        </div>

        <!-- Tab 3: Spatial Soundstage & Headphones -->
        <div
          class="pt-pane dt-scroll p-4 space-y-3"
          :class="fxPaneTransition.getPaneClass(2)"
          :aria-hidden="activeFxTabIndex !== 2"
        >
          <div class="flex items-center justify-between gap-2">
            <div class="flex items-center gap-1.5">
              <button
                v-for="sub in ([
                  { id: 'artist', label: t('audio.spatialArtist') },
                  { id: 'headphone', label: t('audio.spatialHeadphone') },
                  { id: 'mine', label: t('audio.spatialMine') },
                ] as const)"
                :key="sub.id"
                type="button"
                class="h-7 px-2.5 rounded-full border text-[11.5px] font-semibold cursor-pointer transition-all"
                :class="
                  spatialSub === sub.id
                    ? 'border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-fg)] shadow-xs'
                    : 'border-[var(--hairline)] bg-[var(--bg-subtle)] text-[var(--text-primary)]'
                "
                @click="selectSpatialSub(sub.id)"
              >
                {{ sub.label }}
              </button>
            </div>
            <button
              v-if="settings.spatialEffectId"
              type="button"
              class="h-6.5 px-2.5 rounded-full border border-[var(--hairline)] bg-transparent text-[11px] text-[var(--text-secondary)] hover:text-rose-500 cursor-pointer"
              @click="clearSpatial"
            >
              {{ t('common.close') }}
            </button>
          </div>

          <div v-if="settings.spatialEffectId" class="px-3 py-2 rounded-xl bg-[var(--bg-subtle)]/70 flex items-center gap-3 text-[11.5px]">
            <span class="font-semibold am-accent-text truncate flex-1">{{ settings.spatialEffectName }}</span>
            <span class="text-[var(--text-tertiary)] tabular-nums shrink-0">{{ wetMixPct }}%</span>
            <input
              type="range"
              min="15"
              max="100"
              :value="wetMixPct"
              class="w-20 accent-[var(--accent)] cursor-pointer"
              @input="settings.spatialEffectWetMix = Number(($event.target as HTMLInputElement).value) / 100"
            />
          </div>

          <div class="pt-tab-overlap">
          <Transition :name="spatialSubTransition">
          <div v-if="spatialSub === 'artist'" key="artist">
            <div v-if="loadingArtist" class="grid grid-cols-2 gap-2">
              <div v-for="i in 6" :key="i" class="h-11 rounded-xl dt-skeleton-shimmer" />
            </div>
            <div v-else class="grid grid-cols-2 gap-2">
              <button
                v-for="fx in artistEffects"
                :key="fx.id"
                type="button"
                class="h-11 px-3 rounded-xl border text-left text-[12px] font-semibold truncate cursor-pointer transition-colors"
                :class="
                  settings.spatialEffectId === fx.id
                    ? 'border-[var(--accent)] bg-[var(--accent)]/14 am-accent-text'
                    : 'border-[var(--hairline)] bg-[var(--bg-subtle)]/60 hover:bg-[var(--dt-hover-row)] text-[var(--text-primary)]'
                "
                @click="applySpatial({ id: fx.id, name: fx.name, source: 'artist', url: fx.irsUrl, urls: fx.irsUrls })"
              >
                {{ fx.name }}
              </button>
            </div>
          </div>

          <div v-else-if="spatialSub === 'headphone'" key="headphone" class="space-y-2.5">
            <div class="flex gap-1.5 flex-wrap max-h-[62px] overflow-y-auto dt-scroll">
              <button
                v-for="b in headphoneBrands.slice(0, 18)"
                :key="b.brandId"
                type="button"
                class="h-6.5 px-2.5 rounded-full border text-[11px] font-medium cursor-pointer"
                :class="
                  selectedBrandId === b.brandId
                    ? 'border-[var(--accent)] bg-[var(--accent)]/14 am-accent-text'
                    : 'border-[var(--hairline)] bg-[var(--bg-subtle)]/60 text-[var(--text-secondary)]'
                "
                @click="pickBrand(b.brandId)"
              >
                {{ b.brand }}
              </button>
            </div>
            <div class="grid grid-cols-2 gap-2">
              <button
                v-for="m in headphoneModels.slice(0, 20)"
                :key="m.modelId"
                type="button"
                class="h-10 px-3 rounded-xl border text-left text-[12px] font-medium truncate cursor-pointer disabled:opacity-45"
                :class="
                  m.effect && settings.spatialEffectId === m.effect.id
                    ? 'border-[var(--accent)] bg-[var(--accent)]/14 am-accent-text'
                    : 'border-[var(--hairline)] bg-[var(--bg-subtle)]/60 hover:bg-[var(--dt-hover-row)] text-[var(--text-primary)]'
                "
                :disabled="!m.effect"
                @click="m.effect && applySpatial({ id: m.effect.id, name: `${m.brandName} ${m.model}`.trim(), source: 'headphone', url: m.effect.irsUrl, urls: m.effect.irsUrls })"
              >
                {{ m.model }}
              </button>
            </div>
          </div>

          <div v-else key="mine" class="space-y-2.5">
            <div class="flex items-center justify-between gap-2">
              <span class="text-[11px] text-[var(--text-secondary)]">支援匯入 Viper / DDC `.irs` 與 `.wav` 脈衝響應檔案</span>
              <button
                type="button"
                class="h-7 px-2.5 rounded-full border border-[var(--accent)]/40 bg-[var(--accent)]/12 am-accent-text text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer shrink-0 hover:bg-[var(--accent)]/20"
                data-desktop-import-ir-btn
                @click="importLocalIr"
              >
                <Icon :icon="iconPlus" class="w-3.5 h-3.5" />
                <span>匯入脈衝</span>
              </button>
            </div>
            <div class="grid grid-cols-2 gap-2">
              <div
                v-for="loc in localEffects"
                :key="loc.id"
                class="h-11 px-2.5 rounded-xl border flex items-center gap-1.5"
                :class="
                  settings.spatialEffectId === loc.id
                    ? 'border-[var(--accent)] bg-[var(--accent)]/14 am-accent-text'
                    : 'border-[var(--hairline)] bg-[var(--bg-subtle)]/60 hover:bg-[var(--dt-hover-row)] text-[var(--text-primary)]'
                "
              >
                <button
                  type="button"
                  class="flex-1 min-w-0 h-full bg-transparent border-0 p-0 text-left text-[12px] font-semibold truncate cursor-pointer text-inherit"
                  @click="applySpatial({ id: loc.id, name: loc.name, source: 'local' })"
                >
                  {{ loc.name }}
                </button>
                <button
                  type="button"
                  class="w-6 h-6 rounded-full border-0 bg-transparent hover:bg-rose-500/15 text-[var(--text-tertiary)] hover:text-rose-500 flex items-center justify-center cursor-pointer shrink-0"
                  title="刪除本地脈衝"
                  @click.stop="removeLocalIr(loc)"
                >
                  <Icon :icon="iconTrash" class="w-3.5 h-3.5" />
                </button>
              </div>
              <div v-if="!localEffects.length" class="col-span-2 py-6 text-center text-[12px] text-[var(--text-tertiary)]">
                暫無本地脈衝檔案，點擊右上角「匯入脈衝」新增
              </div>
            </div>
          </div>
          </Transition>
          </div>
        </div>

        <!-- Tab 4: Spatial FX Marketplace -->
        <div
          class="pt-pane dt-scroll p-4 space-y-3"
          :class="fxPaneTransition.getPaneClass(3)"
          :aria-hidden="activeFxTabIndex !== 3"
        >
          <div class="flex items-center gap-2">
            <div class="flex-1 h-8 px-3 rounded-full bg-[var(--bg-subtle)] border border-[var(--hairline)] flex items-center gap-1.5">
              <Icon :icon="iconSearch" class="w-3.5 h-3.5 text-[var(--text-tertiary)] shrink-0" />
              <input
                v-model="marketQuery"
                type="text"
                :placeholder="t('nav.search')"
                class="flex-1 min-w-0 bg-transparent border-0 outline-none text-[12px] text-[var(--text-primary)]"
              />
            </div>
            <button
              v-for="s in ([
                { id: 2, label: t('audio.spatialMarketRecommend') },
                { id: 3, label: t('audio.spatialMarketHot') },
              ] as const)"
              :key="s.id"
              type="button"
              class="h-7 px-2.5 rounded-full border text-[11px] font-semibold cursor-pointer shrink-0"
              :class="
                marketSort === s.id
                  ? 'border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-fg)]'
                  : 'border-[var(--hairline)] bg-[var(--bg-subtle)] text-[var(--text-secondary)]'
              "
              @click="
                marketSort = s.id;
                void ensureMarket(true);
              "
            >
              {{ s.label }}
            </button>
          </div>

          <div v-if="loadingMarket" class="grid grid-cols-2 gap-2">
            <div v-for="i in 6" :key="i" class="h-12 rounded-xl dt-skeleton-shimmer" />
          </div>
          <div v-else class="grid grid-cols-2 gap-2">
            <button
              v-for="fx in filteredMarket"
              :key="fx.id"
              type="button"
              class="p-2.5 rounded-xl border text-left cursor-pointer transition-colors"
              :class="
                settings.spatialEffectId === fx.id
                  ? 'border-[var(--accent)] bg-[var(--accent)]/14 am-accent-text'
                  : 'border-[var(--hairline)] bg-[var(--bg-subtle)]/60 hover:bg-[var(--dt-hover-row)] text-[var(--text-primary)]'
              "
              @click="applySpatial({ id: fx.id, name: fx.name, source: 'market', url: fx.irsUrl, urls: fx.irsUrls })"
            >
              <div class="text-[12px] font-semibold truncate">{{ fx.name }}</div>
              <div class="text-[10.5px] text-[var(--text-tertiary)] truncate mt-0.5">{{ fx.creator }}</div>
            </button>
          </div>
        </div>
        <!-- Tab 5: Real Decoded Audio Quality & Live WASAPI/CoreAudio Output Device -->
        <div
          class="pt-pane dt-scroll p-4 space-y-3.5"
          :class="fxPaneTransition.getPaneClass(4)"
          :aria-hidden="activeFxTabIndex !== 4"
          data-audiofx-output-pane
        >
          <div v-if="activeSpecLabel" class="px-3 py-2 rounded-[12px] bg-[var(--accent)]/12 border border-[var(--accent)]/25">
            <div class="text-[10.5px] font-bold uppercase tracking-wider text-[var(--text-tertiary)]">當前即時解碼規格</div>
            <div class="text-[12.5px] font-bold am-accent-text tabular-nums mt-0.5">{{ activeSpecLabel }}</div>
          </div>

          <div class="space-y-1.5">
            <div class="text-[11.5px] font-bold text-[var(--text-secondary)]">當前曲目音質</div>
            <div class="grid grid-cols-2 gap-1.5">
              <button
                v-for="q in qualityOptions"
                :key="q.id"
                type="button"
                class="h-8.5 px-2.5 rounded-[10px] border text-[12px] font-semibold flex items-center justify-between gap-1.5 cursor-pointer transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
                :class="
                  !isQualityAvailable(q.id)
                    ? 'border-transparent bg-[var(--bg-subtle)]/40 text-[var(--text-tertiary)]'
                    : displayedQuality === q.id
                      ? 'border-[var(--accent)] bg-[var(--accent)]/14 am-accent-text'
                      : 'border-[var(--hairline)] bg-[var(--bg-subtle)]/70 hover:bg-[var(--dt-hover-row)] text-[var(--text-primary)]'
                "
                :disabled="!isQualityAvailable(q.id)"
                @click="pickQuality(q.id)"
              >
                <span class="truncate">{{ q.label }}</span>
                <Icon v-if="displayedQuality === q.id && isQualityAvailable(q.id)" :icon="iconCheck" class="w-3.5 h-3.5 shrink-0" />
              </button>
            </div>
            <div v-if="player.qualityCapReason" class="text-[10.5px] text-[var(--text-tertiary)] leading-snug">
              {{ player.qualityCapReason }}
            </div>
          </div>

          <div class="space-y-1.5 pt-1 border-t border-[var(--hairline)]">
            <div class="flex items-center justify-between">
              <span class="text-[11.5px] font-bold text-[var(--text-secondary)] inline-flex items-center gap-1.5">
                <Icon :icon="iconHeadphones" class="w-3.5 h-3.5 am-accent-text" />
                <span>輸出音效卡 / 藍牙裝置</span>
              </span>
              <button
                type="button"
                class="h-6 px-2 rounded-full border-0 bg-[var(--bg-subtle)] text-[10.5px] font-semibold text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
                @click="desktop.refreshOutputDevices()"
              >
                重新整理
              </button>
            </div>
            <div v-if="desktop.loadingDevices" class="py-4 text-center text-[11.5px] text-[var(--text-tertiary)]">
              掃描系統音訊輸出裝置中…
            </div>
            <div v-else-if="!desktop.outputDevices.length" class="py-3 text-center text-[11.5px] text-[var(--text-tertiary)]">
              跟隨系統預設輸出（熱插拔自動切換）
            </div>
            <div v-else class="space-y-1 max-h-[126px] overflow-y-auto dt-scroll">
              <button
                v-for="dev in desktop.outputDevices"
                :key="dev.id"
                type="button"
                class="w-full px-2.5 py-2 rounded-[10px] border text-left text-[12px] flex items-center justify-between gap-2 cursor-pointer transition-colors"
                :class="
                  dev.isSelected
                    ? 'border-[var(--accent)] bg-[var(--accent)]/14 am-accent-text font-semibold'
                    : 'border-[var(--hairline)] bg-[var(--bg-subtle)]/60 hover:bg-[var(--dt-hover-row)] text-[var(--text-primary)]'
                "
                @click="pickAudioOutputDevice(dev.id, dev.name)"
              >
                <span class="truncate">{{ dev.name }}</span>
                <Icon v-if="dev.isSelected" :icon="iconCheck" class="w-3.5 h-3.5 shrink-0" />
              </button>
            </div>
          </div>
        </div>
        </div>
      </div>
    </div>
  </Transition>
</template>
