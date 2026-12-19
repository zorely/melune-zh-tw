<script setup lang="ts">
import { onMounted, onUnmounted, reactive, ref, watch } from 'vue';
import { useRouter } from 'vue-router';
import QRCode from 'qrcode';
import { Icon } from '@iconify/vue';
import iconCopy from '@iconify/icons-tabler/copy';
import iconCheck from '@iconify/icons-tabler/check';
import iconAlertCircle from '@iconify/icons-tabler/alert-circle';
import iconRefresh from '@iconify/icons-tabler/refresh';
import iconChevronDown from '@iconify/icons-tabler/chevron-down';
import iconChevronLeft from '@iconify/icons-tabler/chevron-left';
import iconMusic from '@iconify/icons-tabler/music';
import iconPlayerPlayFilled from '@iconify/icons-tabler/player-play-filled';
import iconSearch from '@iconify/icons-tabler/search';
import iconX from '@iconify/icons-tabler/x';
import iconWand from '@iconify/icons-tabler/wand';
import iconEdit from '@iconify/icons-tabler/edit';
import { pluginRuntime } from '@/services/plugins/pluginRuntime';
import type { MelunePanelBlock, MelunePanelSection, MelunePanelView } from '@/services/plugins/types';
import { echoSystem } from '@/native/echoSystem';
import { isDesktopUiMode } from '@/platform/runtime';
import { useUiStore } from '@/stores/ui';
import { useSettingsStore } from '@/stores/settings';
import AlbumShelfView, { type AlbumShelfItem } from '@/components/AlbumShelfView.vue';
import AlbumStackView from '@/components/AlbumStackView.vue';
import AlbumDisplayToggle from '@/components/AlbumDisplayToggle.vue';
import {
  animatedArtworkVersion,
  ensureAnimatedArtworkLoaded,
  getAnimatedArtworkRecord,
  pickMotionCoverSrc,
  resolveMotionCoverPair,
} from '@/services/animatedArtwork/animatedArtwork';

const props = defineProps<{
  pluginId: string;
  fullPage?: boolean;
}>();

const isDesktop = isDesktopUiMode();
const router = useRouter();
function openLocalMusicLibrary() {
  echoSystem.haptic('light');
  void router.push('/local-music');
}
const ui = useUiStore();
const settings = useSettingsStore();
const view = ref<MelunePanelView | null>(null);
const loading = ref(false);
const actingKey = ref('');
const inputDrafts = reactive<Record<string, string>>({});
const lastServerInputValues = reactive<Record<string, string>>({});
const collapsibleOpen = reactive<Record<string, boolean>>({});
const qrDataUrls = reactive<Record<string, string>>({});

function ensureQrRendered(rawValue: string) {
  const val = String(rawValue || '').trim();
  if (!val || qrDataUrls[val]) return;
  void QRCode.toDataURL(val, {
    width: 240,
    margin: 2,
    color: { dark: '#111114', light: '#ffffff' },
  })
    .then((url) => {
      qrDataUrls[val] = url;
    })
    .catch(() => {});
}

function syncBlocksState(blocks: MelunePanelBlock[]) {
  for (const blk of blocks) {
    if (blk.type === 'text-input' || blk.type === 'search-bar') {
      const incoming = blk.value || '';
      if (!(blk.id in inputDrafts) || lastServerInputValues[blk.id] !== incoming) {
        inputDrafts[blk.id] = incoming;
        lastServerInputValues[blk.id] = incoming;
      }
    } else if (blk.type === 'qr-card') {
      if (!blk.imageUrl && blk.value) ensureQrRendered(blk.value);
    } else if (blk.type === 'collapsible') {
      if (!(blk.id in collapsibleOpen)) {
        collapsibleOpen[blk.id] = Boolean(blk.defaultOpen);
      }
      if (Array.isArray(blk.blocks)) {
        syncBlocksState(blk.blocks);
      }
    }
  }
}

function isChromeFreeSection(sec: MelunePanelSection): boolean {
  if (
    !sec.title &&
    sec.blocks.every(
      (b) =>
        b.type === 'compact-header' ||
        b.type === 'segmented' ||
        b.type === 'stepper' ||
        b.type === 'hero-banner' ||
        b.type === 'filter-chips' ||
        b.type === 'search-bar' ||
        b.type === 'track-list' ||
        b.type === 'media-grid' ||
        b.type === 'button-row' ||
        b.type === 'progress' ||
        b.type === 'badge-list' ||
        b.type === 'collapsible',
    )
  ) {
    return true;
  }
  if (sec.title || sec.blocks.length !== 1) return false;
  const t = sec.blocks[0]?.type;
  return t === 'segmented' || t === 'stepper' || t === 'hero-banner' || t === 'compact-header';
}

function resolveSecondaryIcon(name?: string) {
  if (name === 'wand') return iconWand;
  if (name === 'search') return iconSearch;
  if (name === 'refresh') return iconRefresh;
  if (name === 'check') return iconCheck;
  return iconEdit;
}

function resolveHeroBannerClass(tone?: string): string {
  if (tone === 'indigo') return 'pr-banner pr-banner-indigo';
  if (tone === 'emerald') return 'pr-banner pr-banner-emerald';
  if (tone === 'rose') return 'pr-banner pr-banner-rose';
  if (tone === 'teal') return 'pr-banner pr-banner-teal';
  return 'pr-banner pr-banner-accent';
}

function resolveTrackBadgeClass(tone?: string): string {
  if (tone === 'success') return 'pt-tone-success';
  if (tone === 'warning') return 'pt-tone-warning';
  if (tone === 'accent') return 'bg-[var(--accent)]/14 am-accent-text';
  return 'bg-[var(--bg-card)] text-[var(--text-secondary)]';
}

async function clearSearchBar(id: string, clearAction?: string, fallbackAction?: string) {
  inputDrafts[id] = '';
  const act = clearAction || fallbackAction;
  if (act) {
    await runAction(act, { id, value: '' }, `search-clear:${id}`);
  }
}

async function refresh() {
  loading.value = true;
  try {
    const next = await pluginRuntime.renderPluginPanel(props.pluginId);
    view.value = next;
    if (next) {
      for (const sec of next.sections) {
        syncBlocksState(sec.blocks);
      }
    }
  } finally {
    loading.value = false;
  }
}

// Local music library record shelf (v2.2): plugin media-grid blocks
// (local albums / folders / playlists) honor the global album display
// mode, so the Android local library gets shelf/stack like search does.
// Artist circle grids stay grid.
type MediaGridBlock = Extract<MelunePanelBlock, { type: 'media-grid' }>;
void ensureAnimatedArtworkLoaded();
function mediaGridShelfItems(blk: MediaGridBlock): AlbumShelfItem[] {
  void animatedArtworkVersion.value;
  return blk.items.map((item) => {
    // v2.5: centre album plays its motion cover in shelf/stack modes.
    // 本地影片優先；外掛項目沒帶影片時，用專輯名＋副標題（歌手）
    // 查抓取快取補位，唱片架中心專輯才會動。
    let motionCover: string | undefined;
    if (settings.motionCoverEnabled) {
      const record =
        !item.motionCover && settings.animatedArtworkEnabled
          ? getAnimatedArtworkRecord(
              String(item.subtitle || '').split(/[·・]/)[0] || '',
              item.title,
            )
          : null;
      motionCover =
        pickMotionCoverSrc(
          resolveMotionCoverPair({ localMotionCover: item.motionCover }, record),
          'square',
        ) || undefined;
    }
    return {
      id: item.id,
      name: item.title,
      subtitle: item.subtitle || '',
      coverUrl: item.coverUrl || '',
      motionCover,
    };
  });
}
function openMediaGridShelfItem(blk: MediaGridBlock, shelfItem: AlbumShelfItem) {
  const item = blk.items.find((it) => it.id === shelfItem.id);
  if (item) void runAction(item.action, item.payload, `media:${item.id}`);
}

async function runAction(
  action: string,
  payload?: Record<string, unknown>,
  key = '',
  allowWhileBusy = false,
) {
  if (actingKey.value && !allowWhileBusy) return;
  echoSystem.haptic('light');
  if (actingKey.value && allowWhileBusy) {
    // Non-blocking control action (e.g. Stop / Cancel during a long import or scan task)
    await pluginRuntime.dispatchPluginAction(props.pluginId, action, payload);
    await refresh();
    return;
  }
  actingKey.value = key || action;
  try {
    await pluginRuntime.dispatchPluginAction(props.pluginId, action, payload);
    await refresh();
  } finally {
    actingKey.value = '';
  }
}

function progressPercent(current: number, total: number): number {
  const safeTotal = Math.max(0, Number(total) || 0);
  const safeCurrent = Math.max(0, Number(current) || 0);
  if (safeTotal <= 0) return 0;
  return Math.max(0, Math.min(100, Math.round((safeCurrent / safeTotal) * 100)));
}

async function submitTextInput(id: string, action: string) {
  const val = String(inputDrafts[id] ?? '').trim();
  await runAction(action, { id, value: val }, `input:${id}`);
}

async function copyCode(code: string) {
  if (!code) return;
  echoSystem.haptic('success');
  await echoSystem.copyToClipboard(code);
  ui.showToast('已複製到剪貼簿');
}

function toggleCollapsible(id: string) {
  echoSystem.haptic('selection');
  collapsibleOpen[id] = !collapsibleOpen[id];
}

let unsub: (() => void) | null = null;
onMounted(() => {
  void refresh();
  unsub = pluginRuntime.subscribePanelUpdates((changedId) => {
    if (changedId === props.pluginId) {
      void refresh();
    }
  });
});

watch(
  () => props.pluginId,
  () => {
    for (const k of Object.keys(inputDrafts)) delete inputDrafts[k];
    for (const k of Object.keys(lastServerInputValues)) delete lastServerInputValues[k];
    for (const k of Object.keys(collapsibleOpen)) delete collapsibleOpen[k];
    void refresh();
  },
);

onUnmounted(() => {
  unsub?.();
  unsub = null;
});
</script>

<template>
  <div class="space-y-4" data-plugin-panel-renderer>
    <div
      v-if="loading && !view"
      class="rounded-[22px] bg-[var(--bg-card)] p-6 text-center text-[13px] text-[var(--text-secondary)] shadow-xs"
    >
      正在載入面板…
    </div>

    <div
      v-else-if="!view"
      class="rounded-[22px] bg-[var(--bg-card)] p-5 text-center shadow-xs space-y-3"
      data-plugin-panel-empty
    >
      <p class="text-[13px] leading-relaxed text-[var(--text-secondary)] m-0">
        此擴充套件目前沒有可顯示的面板，可能是尚未載入完成或載入失敗。
      </p>
      <div class="flex items-center justify-center gap-2">
        <button
          v-if="pluginId === 'melune-local-music'"
          type="button"
          class="h-9.5 px-4.5 rounded-full am-accent-bg text-[var(--accent-fg)] text-[13px] font-semibold border-0 am-tap"
          @click="openLocalMusicLibrary"
        >
          開啟本地音樂曲庫
        </button>
        <button
          type="button"
          class="h-9.5 px-4.5 rounded-full bg-[var(--bg-subtle)] text-[var(--text-primary)] text-[13px] font-semibold border-0 am-tap"
          @click="refresh"
        >
          重新載入
        </button>
      </div>
    </div>

    <template v-else>
      <p v-if="view.subtitle" class="text-[12px] leading-relaxed text-[var(--text-secondary)] px-1.5 m-0">
        {{ view.subtitle }}
      </p>

      <section
        v-for="(sec, si) in view.sections"
        :key="si"
        class="space-y-2"
      >
        <div
          v-if="sec.title"
          class="text-[12px] font-semibold uppercase tracking-wide text-[var(--text-secondary)] px-2"
        >
          {{ sec.title }}
        </div>

        <div
          :class="
            isChromeFreeSection(sec)
              ? 'space-y-3'
              : 'rounded-[22px] bg-[var(--bg-card)] p-4 shadow-xs space-y-3.5'
          "
        >
          <template v-for="(blk, bi) in sec.blocks" :key="`${si}-${bi}`">
            <!-- Segmented Pill Switcher -->
            <div
              v-if="blk.type === 'segmented'"
              class="pr-segmented"
              data-plugin-segmented
            >
              <button
                v-for="opt in blk.options"
                :key="opt.id"
                type="button"
                class="pr-seg-item am-tap"
                :class="{ 'is-active': blk.value === opt.id }"
                :disabled="Boolean(actingKey)"
                @click="blk.value !== opt.id && runAction(blk.action, { id: blk.id, value: opt.id }, `seg:${blk.id}:${opt.id}`)"
              >
                <span class="truncate">{{ opt.label }}</span>
                <span v-if="opt.badge" class="pr-seg-badge tabular-nums">{{ opt.badge }}</span>
              </button>
            </div>

            <!-- Compact Tool Header OR Apple Music Editorial Playlist Hero (when coverUrl / backAction present) -->
            <div
              v-else-if="blk.type === 'compact-header' && (blk.coverUrl || blk.backAction)"
              class="pr-editorial-hero rounded-[22px] p-4 shadow-xs space-y-3"
              :class="resolveHeroBannerClass(blk.tone)"
              data-plugin-editorial-hero
            >
              <div v-if="blk.backAction" class="flex items-center justify-between gap-2">
                <button
                  type="button"
                  class="h-7.5 pl-2 pr-3 rounded-full bg-[var(--bg-card)]/85 text-[var(--text-primary)] text-[12px] font-semibold border border-[var(--hairline)] inline-flex items-center gap-0.5 cursor-pointer am-tap"
                  @click="runAction(blk.backAction.action, blk.backAction.payload, 'compact-back', true)"
                >
                  <Icon :icon="iconChevronLeft" class="w-3.5 h-3.5 shrink-0" />
                  <span>{{ blk.backAction.label || '返回' }}</span>
                </button>
                <span
                  v-if="blk.badge"
                  class="px-2.5 py-0.5 rounded-full bg-[var(--bg-card)]/85 text-[10.5px] font-bold am-accent-text shrink-0"
                >
                  {{ blk.badge }}
                </span>
              </div>

              <div class="flex items-center gap-3.5">
                <div class="w-[74px] h-[74px] rounded-[16px] overflow-hidden bg-[var(--bg-subtle)] shrink-0 shadow-sm pr-cover-frame flex items-center justify-center">
                  <img
                    v-if="blk.coverUrl"
                    :src="blk.coverUrl"
                    :alt="blk.title"
                    referrerpolicy="no-referrer"
                    class="w-full h-full object-cover"
                  />
                  <Icon v-else :icon="iconMusic" class="w-7 h-7 text-[var(--text-tertiary)]" />
                </div>
                <div class="min-w-0 flex-1 space-y-1">
                  <div class="flex items-center gap-2 min-w-0">
                    <div class="text-[17px] font-bold tracking-tight text-[var(--text-primary)] leading-snug line-clamp-2">
                      {{ blk.title }}
                    </div>
                  </div>
                  <div v-if="blk.subtitle" class="text-[12px] text-[var(--text-secondary)] leading-relaxed line-clamp-2 tabular-nums">
                    {{ blk.subtitle }}
                  </div>
                </div>
              </div>

              <div v-if="blk.primaryAction || blk.secondaryAction" class="flex items-center gap-2 pt-0.5">
                <button
                  v-if="blk.primaryAction"
                  type="button"
                  class="flex-1 min-w-0 h-9.5 px-4 rounded-full am-accent-bg text-[var(--accent-fg)] text-[12.5px] font-semibold border-0 inline-flex items-center justify-center gap-1.5 shadow-xs cursor-pointer am-tap"
                  :disabled="blk.primaryAction.disabled || (Boolean(actingKey) && !blk.primaryAction.allowWhileBusy)"
                  @click="runAction(blk.primaryAction.action, blk.primaryAction.payload, 'compact-primary', Boolean(blk.primaryAction.allowWhileBusy))"
                >
                  <Icon
                    v-if="blk.primaryAction.loading || actingKey === 'compact-primary'"
                    :icon="iconRefresh"
                    class="w-3.5 h-3.5 animate-spin shrink-0"
                  />
                  <Icon v-else :icon="iconPlayerPlayFilled" class="w-3.5 h-3.5 shrink-0" />
                  <span class="truncate">{{ blk.primaryAction.label }}</span>
                </button>
                <button
                  v-if="blk.secondaryAction"
                  type="button"
                  class="h-9.5 px-4 rounded-full bg-[var(--bg-card)]/90 text-[var(--text-primary)] text-[12.5px] font-semibold border border-[var(--hairline)] inline-flex items-center justify-center gap-1.5 shrink-0 cursor-pointer am-tap"
                  :disabled="blk.secondaryAction.disabled || (Boolean(actingKey) && !blk.secondaryAction.allowWhileBusy)"
                  @click="runAction(blk.secondaryAction.action, blk.secondaryAction.payload, 'compact-secondary', Boolean(blk.secondaryAction.allowWhileBusy))"
                >
                  <Icon
                    v-if="blk.secondaryAction.loading || actingKey === 'compact-secondary'"
                    :icon="iconRefresh"
                    class="w-3.5 h-3.5 animate-spin shrink-0"
                  />
                  <span class="truncate">{{ blk.secondaryAction.label }}</span>
                </button>
              </div>
            </div>

            <!-- Compact Tool Header (minimalist horizontal header without bulky stats card) -->
            <div
              v-else-if="blk.type === 'compact-header'"
              class="flex items-center justify-between gap-3 py-1"
              data-plugin-compact-header
            >
              <div class="min-w-0 flex-1">
                <div class="flex items-center gap-2 min-w-0">
                  <div class="text-[16px] font-bold tracking-tight text-[var(--text-primary)] truncate">
                    {{ blk.title }}
                  </div>
                  <span
                    v-if="blk.badge"
                    class="px-2 py-0.5 rounded-full bg-[var(--bg-subtle)] text-[10px] font-bold am-accent-text shrink-0"
                  >
                    {{ blk.badge }}
                  </span>
                </div>
                <div v-if="blk.subtitle" class="text-[11.5px] text-[var(--text-secondary)] truncate mt-0.5 tabular-nums">
                  {{ blk.subtitle }}
                </div>
              </div>
              <div v-if="blk.primaryAction || blk.secondaryAction" class="flex items-center gap-1.5 shrink-0">
                <button
                  v-if="blk.secondaryAction"
                  type="button"
                  class="h-8.5 px-3 rounded-full bg-[var(--bg-subtle)] text-[var(--text-primary)] text-[12px] font-semibold border-0 inline-flex items-center gap-1 shrink-0 cursor-pointer am-tap"
                  :disabled="blk.secondaryAction.disabled || (Boolean(actingKey) && !blk.secondaryAction.allowWhileBusy)"
                  @click="runAction(blk.secondaryAction.action, blk.secondaryAction.payload, 'compact-secondary', Boolean(blk.secondaryAction.allowWhileBusy))"
                >
                  <Icon
                    v-if="blk.secondaryAction.loading || actingKey === 'compact-secondary'"
                    :icon="iconRefresh"
                    class="w-3.5 h-3.5 animate-spin shrink-0"
                  />
                  <span>{{ blk.secondaryAction.label }}</span>
                </button>
                <button
                  v-if="blk.primaryAction"
                  type="button"
                  class="h-8.5 px-3.5 rounded-full am-accent-bg text-[var(--accent-fg)] text-[12px] font-semibold border-0 inline-flex items-center gap-1 shadow-xs shrink-0 cursor-pointer am-tap"
                  :disabled="blk.primaryAction.disabled || (Boolean(actingKey) && !blk.primaryAction.allowWhileBusy)"
                  @click="runAction(blk.primaryAction.action, blk.primaryAction.payload, 'compact-primary', Boolean(blk.primaryAction.allowWhileBusy))"
                >
                  <Icon
                    v-if="blk.primaryAction.loading || actingKey === 'compact-primary'"
                    :icon="iconRefresh"
                    class="w-3.5 h-3.5 animate-spin shrink-0"
                  />
                  <span>{{ blk.primaryAction.label }}</span>
                </button>
              </div>
            </div>

            <!-- Compact Apple Profile / Status Ribbon (hero-banner with compact: true) -->
            <div
              v-else-if="blk.type === 'hero-banner' && blk.compact"
              class="rounded-[18px] px-3.5 py-2.5 shadow-2xs flex items-center justify-between gap-3"
              :class="resolveHeroBannerClass(blk.tone)"
              data-plugin-profile-ribbon
            >
              <div class="flex items-center gap-2.5 min-w-0 flex-1">
                <div
                  v-if="blk.avatarUrl"
                  class="w-9 h-9 rounded-full overflow-hidden bg-[var(--bg-card)] shrink-0 pr-cover-frame"
                >
                  <img :src="blk.avatarUrl" :alt="blk.title" referrerpolicy="no-referrer" class="w-full h-full object-cover" />
                </div>
                <div class="min-w-0 flex-1">
                  <div class="flex items-center gap-1.5 min-w-0">
                    <span class="text-[13.5px] font-bold text-[var(--text-primary)] truncate">{{ blk.title }}</span>
                    <span
                      v-if="blk.badge"
                      class="px-2 py-0.5 rounded-full bg-[var(--bg-card)]/90 text-[10px] font-bold am-accent-text shrink-0"
                    >
                      {{ blk.badge }}
                    </span>
                  </div>
                  <div v-if="blk.subtitle" class="text-[11px] text-[var(--text-secondary)] truncate mt-0.5">
                    {{ blk.subtitle }}
                  </div>
                </div>
              </div>
              <div v-if="blk.primaryAction || blk.secondaryAction" class="flex items-center gap-1.5 shrink-0">
                <button
                  v-if="blk.secondaryAction"
                  type="button"
                  class="h-8 px-2.5 rounded-full bg-[var(--bg-card)]/85 text-[var(--text-secondary)] text-[11.5px] font-semibold border border-[var(--hairline)] cursor-pointer am-tap"
                  :disabled="blk.secondaryAction.disabled || (Boolean(actingKey) && !blk.secondaryAction.allowWhileBusy)"
                  @click="runAction(blk.secondaryAction.action, blk.secondaryAction.payload, 'hero-secondary', Boolean(blk.secondaryAction.allowWhileBusy))"
                >
                  {{ blk.secondaryAction.label }}
                </button>
                <button
                  v-if="blk.primaryAction"
                  type="button"
                  class="h-8 px-3 rounded-full am-accent-bg text-[var(--accent-fg)] text-[11.5px] font-semibold border-0 shadow-2xs cursor-pointer am-tap"
                  :disabled="blk.primaryAction.disabled || (Boolean(actingKey) && !blk.primaryAction.allowWhileBusy)"
                  @click="runAction(blk.primaryAction.action, blk.primaryAction.payload, 'hero-primary', Boolean(blk.primaryAction.allowWhileBusy))"
                >
                  {{ blk.primaryAction.label }}
                </button>
              </div>
            </div>

            <!-- Stylized Liquid Glass Hero Banner -->
            <div
              v-else-if="blk.type === 'hero-banner'"
              class="rounded-[22px] p-4 shadow-xs space-y-3.5"
              :class="resolveHeroBannerClass(blk.tone)"
              data-plugin-hero-banner
            >
              <div class="flex items-start justify-between gap-3">
                <div class="flex items-center gap-3 min-w-0 flex-1">
                  <div
                    v-if="blk.avatarUrl"
                    class="w-11 h-11 rounded-full overflow-hidden bg-[var(--bg-card)] shrink-0 pr-cover-frame shadow-xs"
                  >
                    <img :src="blk.avatarUrl" :alt="blk.title" referrerpolicy="no-referrer" class="w-full h-full object-cover" />
                  </div>
                  <div class="min-w-0 flex-1">
                    <div class="text-[17px] font-bold tracking-tight text-[var(--text-primary)] leading-snug">
                      {{ blk.title }}
                    </div>
                    <div v-if="blk.subtitle" class="text-[12px] text-[var(--text-secondary)] mt-1 leading-relaxed">
                      {{ blk.subtitle }}
                    </div>
                  </div>
                </div>
                <span
                  v-if="blk.badge"
                  class="px-2.5 py-1 rounded-full bg-[var(--bg-card)]/85 text-[11px] font-bold am-accent-text shrink-0 shadow-2xs"
                >
                  {{ blk.badge }}
                </span>
              </div>

              <div
                v-if="blk.stats?.length"
                class="grid gap-2"
                :class="blk.stats.length >= 3 ? 'grid-cols-3' : blk.stats.length === 2 ? 'grid-cols-2' : 'grid-cols-1'"
              >
                <div
                  v-for="(st, sti) in blk.stats"
                  :key="sti"
                  class="rounded-2xl bg-[var(--bg-card)]/70 px-3 py-2 min-w-0"
                >
                  <div class="text-[10.5px] text-[var(--text-secondary)] truncate">{{ st.label }}</div>
                  <div class="text-[14px] font-bold text-[var(--text-primary)] truncate tabular-nums mt-0.5">
                    {{ st.value }}
                  </div>
                </div>
              </div>

              <div v-if="blk.primaryAction || blk.secondaryAction" class="flex items-center gap-2 pt-0.5">
                <button
                  v-if="blk.primaryAction"
                  type="button"
                  class="flex-1 min-w-0 h-10 px-4 rounded-full am-accent-bg text-[var(--accent-fg)] text-[13px] font-semibold border-0 flex items-center justify-center gap-1.5 shadow-xs am-tap"
                  :disabled="blk.primaryAction.disabled || (Boolean(actingKey) && !blk.primaryAction.allowWhileBusy)"
                  @click="runAction(blk.primaryAction.action, blk.primaryAction.payload, 'hero-primary', Boolean(blk.primaryAction.allowWhileBusy))"
                >
                  <Icon
                    v-if="blk.primaryAction.loading || actingKey === 'hero-primary'"
                    :icon="iconRefresh"
                    class="w-3.5 h-3.5 animate-spin shrink-0"
                  />
                  <span class="truncate">{{ blk.primaryAction.label }}</span>
                </button>
                <button
                  v-if="blk.secondaryAction"
                  type="button"
                  class="h-10 px-4 rounded-full bg-[var(--bg-card)]/85 text-[var(--text-primary)] text-[13px] font-semibold border-0 flex items-center justify-center gap-1.5 shrink-0 am-tap"
                  :disabled="blk.secondaryAction.disabled || (Boolean(actingKey) && !blk.secondaryAction.allowWhileBusy)"
                  @click="runAction(blk.secondaryAction.action, blk.secondaryAction.payload, 'hero-secondary', Boolean(blk.secondaryAction.allowWhileBusy))"
                >
                  <span class="truncate">{{ blk.secondaryAction.label }}</span>
                </button>
              </div>
            </div>

            <!-- Horizontal Scrollable Filter Chips -->
            <div v-else-if="blk.type === 'filter-chips'" class="space-y-1.5" data-plugin-filter-chips>
              <div v-if="blk.title" class="text-[11.5px] font-semibold text-[var(--text-secondary)] px-0.5">
                {{ blk.title }}
              </div>
              <div class="pr-chip-rail">
                <button
                  v-for="chip in blk.items"
                  :key="chip.id"
                  type="button"
                  class="pr-filter-chip am-tap"
                  :class="chip.active ? 'am-accent-bg text-[var(--accent-fg)]' : 'bg-[var(--bg-subtle)] text-[var(--text-secondary)]'"
                  :disabled="Boolean(actingKey) && !chip.allowWhileBusy"
                  @click="runAction(chip.action, chip.payload, `chip:${chip.id}`, Boolean(chip.allowWhileBusy))"
                >
                  <span>{{ chip.label }}</span>
                  <span v-if="chip.count !== undefined && chip.count !== ''" class="opacity-80 tabular-nums ml-1">
                    {{ chip.count }}
                  </span>
                </button>
              </div>
            </div>

            <!-- Sleek Native Search Bar -->
            <div v-else-if="blk.type === 'search-bar'" class="flex items-center gap-2" data-plugin-search-bar>
              <div class="flex-1 min-w-0 h-10 rounded-full bg-[var(--bg-subtle)] px-3 flex items-center gap-2">
                <Icon :icon="iconSearch" class="w-4 h-4 text-[var(--text-tertiary)] shrink-0" />
                <input
                  v-model="inputDrafts[blk.id]"
                  type="text"
                  :placeholder="blk.placeholder || '搜尋…'"
                  class="flex-1 min-w-0 h-full bg-transparent border-0 outline-none text-[13px] text-[var(--text-primary)]"
                  @keydown.enter="submitTextInput(blk.id, blk.action)"
                />
                <button
                  v-if="inputDrafts[blk.id]"
                  type="button"
                  class="w-5.5 h-5.5 rounded-full bg-[var(--text-tertiary)]/20 border-0 flex items-center justify-center text-[var(--text-secondary)] shrink-0 am-tap"
                  aria-label="Clear"
                  @click="clearSearchBar(blk.id, blk.clearAction, blk.action)"
                >
                  <Icon :icon="iconX" class="w-3 h-3" />
                </button>
              </div>
              <button
                v-if="blk.submitLabel"
                type="button"
                class="h-10 px-3.5 rounded-full am-accent-bg text-[var(--accent-fg)] text-[12.5px] font-semibold border-0 shrink-0 am-tap"
                :disabled="Boolean(actingKey)"
                @click="submitTextInput(blk.id, blk.action)"
              >
                {{ blk.submitLabel }}
              </button>
            </div>

            <!-- Artwork Media Grid (Albums / Artists / Folders) -->
            <div v-else-if="blk.type === 'media-grid'" class="space-y-2.5" data-plugin-media-grid>
              <div class="flex items-center justify-between gap-2">
                <div v-if="blk.title" class="text-[12px] font-semibold text-[var(--text-secondary)]">
                  {{ blk.title }}
                </div>
                <AlbumDisplayToggle v-if="!blk.circle && blk.items.length" data-local-library-display-toggle />
              </div>
              <div
                v-if="!blk.items.length"
                class="rounded-2xl bg-[var(--bg-subtle)]/45 px-3.5 py-5 text-center text-[12.5px] text-[var(--text-secondary)]"
              >
                {{ blk.emptyText || '暫無分類專案' }}
              </div>
              <AlbumStackView
                v-else-if="!blk.circle && settings.albumDisplayMode === 'stack'"
                :items="mediaGridShelfItems(blk).map((p) => ({ id: p.id, name: p.name, artist: p.subtitle || '', coverUrl: p.coverUrl, motionCover: p.motionCover }))"
                data-local-library-stack
                @select="(item) => openMediaGridShelfItem(blk, item)"
              />
              <AlbumShelfView
                v-else-if="!blk.circle && settings.albumDisplayMode === 'shelf'"
                :items="mediaGridShelfItems(blk)"
                data-local-library-shelf
                @select="(item) => openMediaGridShelfItem(blk, item)"
              />
              <div
                v-else
                class="grid gap-3"
                :class="
                  isDesktop && props.fullPage
                    ? blk.columns === 3
                      ? 'grid-cols-3 md:grid-cols-4 lg:grid-cols-5'
                      : 'grid-cols-2 md:grid-cols-3 lg:grid-cols-4'
                    : blk.columns === 3
                      ? 'grid-cols-3'
                      : 'grid-cols-2'
                "
              >
                <button
                  v-for="(item, mi) in blk.items"
                  :key="item.id || mi"
                  type="button"
                  class="pr-media-card group text-left bg-transparent border-0 p-0 min-w-0 am-tap cursor-pointer"
                  @click="runAction(item.action, item.payload, `media:${item.id || mi}`)"
                >
                  <div
                    class="pr-square-box overflow-hidden bg-[var(--bg-subtle)] pr-cover-frame shadow-xs"
                    :class="blk.circle ? 'rounded-full' : 'rounded-[16px]'"
                  >
                    <div class="pr-square-inner flex items-center justify-center">
                      <img
                        v-if="item.coverUrl"
                        :src="item.coverUrl"
                        :alt="item.title"
                        loading="lazy"
                        referrerpolicy="no-referrer"
                        class="w-full h-full object-cover pr-media-img"
                      />
                      <div
                        v-else
                        class="w-full h-full flex items-center justify-center text-white/90 font-bold text-[20px]"
                        :style="{ background: item.placeholderColor || 'linear-gradient(135deg, #3456be, #6366f1)' }"
                      >
                        {{ (item.title || 'M').slice(0, 1).toUpperCase() }}
                      </div>
                      <span
                        v-if="item.badge && !blk.circle"
                        class="pr-media-badge"
                      >
                        {{ item.badge }}
                      </span>
                      <span
                        v-if="!blk.circle"
                        class="pr-media-play-pill"
                        aria-hidden="true"
                      >
                        <Icon :icon="iconPlayerPlayFilled" class="w-3.5 h-3.5" />
                      </span>
                    </div>
                  </div>
                  <div
                    class="mt-1.5 text-[12.5px] font-semibold text-[var(--text-primary)] truncate"
                    :class="blk.circle ? 'text-center' : ''"
                  >
                    {{ item.title }}
                  </div>
                  <div
                    v-if="item.subtitle"
                    class="text-[11px] text-[var(--text-secondary)] truncate"
                    :class="blk.circle ? 'text-center' : ''"
                  >
                    {{ item.subtitle }}
                  </div>
                </button>
              </div>
            </div>

            <!-- Horizontal 3-Step Visual Wizard Stepper -->
            <div v-else-if="blk.type === 'stepper'" class="pr-stepper" data-plugin-stepper>
              <div
                v-for="(st, sti) in blk.steps"
                :key="sti"
                class="pr-step-node"
                :class="{
                  'is-active': st.status === 'active' || sti === blk.activeIndex,
                  'is-done': st.status === 'done',
                  'is-error': st.status === 'error',
                }"
              >
                <span class="pr-step-dot tabular-nums">
                  <Icon v-if="st.status === 'done'" :icon="iconCheck" class="w-3 h-3" />
                  <span v-else>{{ sti + 1 }}</span>
                </span>
                <span class="pr-step-label truncate">{{ st.label }}</span>
              </div>
            </div>

            <!-- Hero Stat -->
            <div v-else-if="blk.type === 'hero-stat'" class="flex items-start justify-between gap-3">
              <div class="min-w-0">
                <div class="text-[12px] font-medium text-[var(--text-secondary)]">{{ blk.label }}</div>
                <div class="flex items-baseline gap-1.5 mt-1">
                  <span class="text-[32px] font-bold tracking-tight tabular-nums text-[var(--text-primary)] leading-none">
                    {{ blk.value }}
                  </span>
                  <span v-if="blk.unit" class="text-[13px] font-semibold text-[var(--text-secondary)]">
                    {{ blk.unit }}
                  </span>
                </div>
                <div v-if="blk.sub" class="text-[12px] text-[var(--text-secondary)] mt-1.5 leading-snug tabular-nums">
                  {{ blk.sub }}
                </div>
              </div>
              <span
                v-if="blk.badge"
                class="px-2.5 py-1 rounded-full bg-[var(--bg-subtle)] text-[11px] font-semibold am-accent-text shrink-0"
              >
                {{ blk.badge }}
              </span>
            </div>

            <!-- Key-Value Grid -->
            <div
              v-else-if="blk.type === 'kv-grid'"
              class="grid gap-2"
              :class="blk.columns === 3 ? 'grid-cols-3' : 'grid-cols-2'"
            >
              <div
                v-for="(item, ii) in blk.items"
                :key="ii"
                class="rounded-2xl bg-[var(--bg-subtle)]/55 px-3 py-2.5 min-w-0"
                :class="item.muted ? 'opacity-70' : ''"
              >
                <div class="text-[11px] text-[var(--text-secondary)] truncate">{{ item.label }}</div>
                <div
                  class="text-[13.5px] font-bold truncate mt-0.5 tabular-nums"
                  :class="item.accent ? 'am-accent-text' : 'text-[var(--text-primary)]'"
                >
                  {{ item.value }}
                </div>
              </div>
            </div>

            <!-- Notice Banner -->
            <div
              v-else-if="blk.type === 'notice'"
              class="rounded-2xl px-3.5 py-2.5 text-[12.5px] leading-relaxed"
              :class="
                blk.tone === 'success'
                  ? 'pt-tone-success'
                  : blk.tone === 'warning'
                    ? 'pt-tone-warning'
                    : blk.tone === 'error'
                      ? 'bg-[#ff3b30]/12 text-[#d93025]'
                      : 'bg-[var(--bg-subtle)]/60 text-[var(--text-secondary)]'
              "
            >
              <div v-if="blk.title" class="font-bold mb-0.5 text-[var(--text-primary)]">{{ blk.title }}</div>
              <div>{{ blk.text }}</div>
            </div>

            <!-- Copyable Code Box -->
            <div
              v-else-if="blk.type === 'copy-code'"
              class="rounded-2xl bg-[var(--bg-subtle)]/55 px-3.5 py-3 flex items-center justify-between gap-2.5"
            >
              <div class="min-w-0 flex-1">
                <div class="text-[11.5px] text-[var(--text-secondary)]">{{ blk.label }}</div>
                <div class="text-[16px] font-bold tracking-wider tabular-nums text-[var(--text-primary)] truncate mt-0.5">
                  {{ blk.code }}
                </div>
                <div v-if="blk.hint" class="text-[11px] text-[var(--text-tertiary)] mt-0.5 truncate">{{ blk.hint }}</div>
              </div>
              <button
                type="button"
                class="h-8.5 px-3.5 rounded-full am-accent-bg text-[var(--accent-fg)] text-[12.5px] font-semibold border-0 inline-flex items-center gap-1 shrink-0 am-tap"
                @click="copyCode(blk.code)"
              >
                <Icon :icon="iconCopy" class="w-3.5 h-3.5" />
                <span>複製</span>
              </button>
            </div>

            <!-- Action Button Row -->
            <div
              v-else-if="blk.type === 'button-row'"
              class="grid gap-2.5"
              :class="blk.buttons.length === 1 ? 'grid-cols-1' : blk.buttons.length === 3 ? 'grid-cols-3' : 'grid-cols-2'"
            >
              <button
                v-for="btn in blk.buttons"
                :key="btn.id"
                type="button"
                class="h-10.5 px-3.5 rounded-full text-[13.5px] font-semibold border-0 flex items-center justify-center gap-1.5 am-tap min-w-0"
                :class="
                  btn.variant === 'primary'
                    ? 'am-accent-bg text-[var(--accent-fg)] shadow-xs'
                    : btn.variant === 'danger'
                      ? 'bg-[#ff3b30]/12 text-[#ff3b30]'
                      : 'bg-[var(--bg-subtle)] text-[var(--text-primary)]'
                "
                :disabled="btn.disabled || (Boolean(actingKey) && !btn.allowWhileBusy)"
                @click="runAction(btn.action, btn.payload, btn.id, Boolean(btn.allowWhileBusy))"
              >
                <Icon
                  v-if="btn.loading || actingKey === btn.id"
                  :icon="iconRefresh"
                  class="w-3.5 h-3.5 animate-spin shrink-0"
                />
                <span class="truncate">{{ btn.label }}</span>
              </button>
            </div>

            <!-- Toggle Row -->
            <label
              v-else-if="blk.type === 'toggle'"
              class="flex items-center justify-between gap-3 py-1 cursor-pointer"
              :class="[bi > 0 ? 'pt-3 am-hairline-t' : '', actingKey ? 'opacity-60 pointer-events-none' : '']"
            >
              <div class="min-w-0 flex-1">
                <div class="text-[14.5px] font-medium text-[var(--text-primary)] leading-snug">{{ blk.label }}</div>
                <div v-if="blk.sub" class="text-[11.5px] text-[var(--text-secondary)] mt-0.5 leading-snug">
                  {{ blk.sub }}
                </div>
              </div>
              <input
                :checked="blk.value"
                :disabled="Boolean(actingKey)"
                type="checkbox"
                class="ios-switch shrink-0"
                @change="runAction(blk.action, { id: blk.id, value: !blk.value }, `toggle:${blk.id}`)"
              />
            </label>

            <!-- Text Input + Submit (Single-Line or Multiline Textarea) -->
            <div v-else-if="blk.type === 'text-input'" class="space-y-2">
              <div class="text-[13px] font-semibold text-[var(--text-primary)]">{{ blk.label }}</div>
              <template v-if="blk.multiline">
                <textarea
                  v-model="inputDrafts[blk.id]"
                  :rows="blk.rows || 4"
                  :placeholder="blk.placeholder || ''"
                  data-plugin-multiline-input
                  class="w-full rounded-2xl bg-[var(--bg-subtle)] px-3.5 py-2.5 text-[13px] text-[var(--text-primary)] border-0 outline-none resize-none leading-relaxed"
                />
                <div class="flex items-center justify-end gap-2">
                  <button
                    v-if="blk.clearable && inputDrafts[blk.id]"
                    type="button"
                    class="h-9 px-3.5 rounded-full bg-[var(--bg-subtle)] text-[var(--text-secondary)] text-[12.5px] font-semibold border-0 shrink-0 am-tap"
                    :disabled="Boolean(actingKey)"
                    @click="inputDrafts[blk.id] = ''"
                  >
                    清空
                  </button>
                  <button
                    type="button"
                    class="h-9 px-4.5 rounded-full am-accent-bg text-[var(--accent-fg)] text-[13px] font-semibold border-0 shrink-0 am-tap"
                    :disabled="Boolean(actingKey)"
                    @click="submitTextInput(blk.id, blk.action)"
                  >
                    {{ blk.submitLabel || '提交' }}
                  </button>
                </div>
              </template>
              <div v-else class="flex items-center gap-2">
                <input
                  v-model="inputDrafts[blk.id]"
                  type="text"
                  :placeholder="blk.placeholder || ''"
                  class="flex-1 min-w-0 h-10 rounded-full bg-[var(--bg-subtle)] px-3.5 text-[13px] text-[var(--text-primary)] border-0 outline-none"
                  @keydown.enter="submitTextInput(blk.id, blk.action)"
                />
                <button
                  type="button"
                  class="h-10 px-4 rounded-full am-accent-bg text-[var(--accent-fg)] text-[13px] font-semibold border-0 shrink-0 am-tap"
                  :disabled="Boolean(actingKey)"
                  @click="submitTextInput(blk.id, blk.action)"
                >
                  {{ blk.submitLabel || '儲存' }}
                </button>
              </div>
              <div v-if="blk.hint" class="text-[11.5px] text-[var(--text-tertiary)] leading-relaxed px-1">
                {{ blk.hint }}
              </div>
            </div>

            <!-- Step Status Checklist -->
            <div
              v-else-if="blk.type === 'steps'"
              class="rounded-2xl bg-[var(--bg-subtle)]/45 divide-y divide-[var(--hairline)] overflow-hidden"
            >
              <div
                v-for="(st, idx) in blk.items"
                :key="idx"
                class="px-3.5 py-2.5 flex items-center justify-between gap-2 text-[12.5px]"
              >
                <div class="flex items-center gap-2 min-w-0">
                  <Icon
                    v-if="st.status === 'success' || st.status === 'already'"
                    :icon="iconCheck"
                    class="w-4 h-4 text-[#34c759] shrink-0"
                  />
                  <Icon
                    v-else-if="st.status === 'failed'"
                    :icon="iconAlertCircle"
                    class="w-4 h-4 text-[#ff3b30] shrink-0"
                  />
                  <Icon
                    v-else-if="st.status === 'running'"
                    :icon="iconRefresh"
                    class="w-4 h-4 am-accent-text animate-spin shrink-0"
                  />
                  <span v-else class="w-2 h-2 rounded-full bg-[var(--text-tertiary)]/50 mx-1 shrink-0" />
                  <span class="font-medium text-[var(--text-primary)] truncate">{{ st.label }}</span>
                </div>
                <span
                  class="text-[11.5px] truncate max-w-[54%] text-right"
                  :class="
                    st.status === 'failed'
                      ? 'text-[#d93025]'
                      : st.status === 'success' || st.status === 'already'
                        ? 'text-[var(--tone-success-fg)]'
                        : 'text-[var(--text-secondary)]'
                  "
                >
                  {{ st.detail || (st.status === 'skipped' ? '已跳過' : '') }}
                </span>
              </div>
            </div>

            <!-- Monthly Calendar Grid -->
            <div v-else-if="blk.type === 'calendar'" class="space-y-2.5">
              <div class="flex items-center justify-between gap-2">
                <div class="text-[12.5px] font-semibold text-[var(--text-primary)]">{{ blk.title }}</div>
                <div class="flex items-center gap-2.5 text-[10.5px] text-[var(--text-tertiary)] shrink-0">
                  <span class="inline-flex items-center gap-1">
                    <span class="w-2 h-2 rounded-full am-accent-bg inline-block" />已籤
                  </span>
                  <span class="inline-flex items-center gap-1">
                    <span class="w-2 h-2 rounded-full ring-1 ring-[var(--accent)] inline-block" />今日
                  </span>
                </div>
              </div>
              <div class="grid grid-cols-7 gap-1 text-center text-[11px] font-medium text-[var(--text-tertiary)]">
                <span>一</span><span>二</span><span>三</span><span>四</span><span>五</span><span>六</span><span>日</span>
              </div>
              <div class="grid grid-cols-7 gap-1.5">
                <div
                  v-for="cell in blk.cells"
                  :key="cell.key"
                  class="h-8 flex items-center justify-center rounded-full text-[12px] font-medium tabular-nums"
                  :class="
                    cell.empty
                      ? ''
                      : cell.isClaimed
                        ? 'am-accent-bg text-[var(--accent-fg)] font-semibold shadow-xs'
                        : cell.isFailed
                          ? 'bg-[#ff3b30]/14 text-[#d93025]'
                          : cell.isToday
                            ? 'ring-1.5 ring-[var(--accent)] am-accent-text font-bold bg-[var(--bg-subtle)]/50'
                            : cell.isFuture
                              ? 'text-[var(--text-tertiary)]/40'
                              : 'text-[var(--text-secondary)]'
                  "
                >
                  {{ cell.empty ? '' : cell.day }}
                </div>
              </div>
            </div>

            <!-- Interactive Chip / Badge List -->
            <div v-else-if="blk.type === 'badge-list'" class="space-y-2">
              <div v-if="blk.title" class="text-[12px] font-medium text-[var(--text-secondary)]">
                {{ blk.title }}
              </div>
              <div class="flex flex-wrap gap-2">
                <button
                  v-for="(item, bi2) in blk.items"
                  :key="bi2"
                  type="button"
                  class="px-3 py-1.5 rounded-full text-[12px] font-semibold border-0 am-tap"
                  :class="
                    item.active
                      ? 'am-accent-bg text-[var(--accent-fg)]'
                      : 'bg-[var(--bg-subtle)] text-[var(--text-primary)]'
                  "
                  @click="item.action && runAction(item.action, item.payload, `badge:${bi2}`)"
                >
                  {{ item.label }}
                </button>
              </div>
            </div>

            <!-- Structured 2/3-Column Tile Grid -->
            <div v-else-if="blk.type === 'tile-grid'" class="space-y-2.5" data-plugin-tile-grid>
              <div v-if="blk.title" class="text-[13px] font-medium text-[var(--text-secondary)]">
                {{ blk.title }}
              </div>
              <div
                class="grid gap-2.5"
                :class="blk.columns === 2 ? 'grid-cols-2' : 'grid-cols-3'"
              >
                <button
                  v-for="item in blk.items"
                  :key="item.id"
                  type="button"
                  class="pr-tile am-tap"
                  :class="{ 'is-active': Boolean(item.active) }"
                  :disabled="Boolean(item.disabled)"
                  :data-tile-id="item.id"
                  @click="runAction(item.action, item.payload, `tile:${item.id}`, true)"
                >
                  <Icon
                    v-if="item.loading"
                    :icon="iconRefresh"
                    class="w-3.5 h-3.5 animate-spin shrink-0 mr-1"
                  />
                  <span class="truncate">{{ item.label }}</span>
                </button>
              </div>
            </div>

            <!-- Progress Bar Block (Live Import / Scan / Match Progress) -->
            <div v-else-if="blk.type === 'progress'" class="space-y-2" data-plugin-progress>
              <div class="flex items-center justify-between gap-2 text-[12.5px]">
                <span class="font-semibold text-[var(--text-primary)] truncate">{{ blk.label }}</span>
                <span class="text-[12px] font-bold tabular-nums shrink-0 am-accent-text">
                  {{ blk.current }} / {{ blk.total }} · {{ progressPercent(blk.current, blk.total) }}%
                </span>
              </div>
              <div class="w-full h-2 rounded-full bg-[var(--bg-subtle)] overflow-hidden">
                <div
                  class="h-full rounded-full transition-all duration-200"
                  :class="
                    blk.tone === 'success'
                      ? 'bg-[#34c759]'
                      : blk.tone === 'warning'
                        ? 'bg-[#ff9500]'
                        : 'am-accent-bg'
                  "
                  :style="{ width: `${progressPercent(blk.current, blk.total)}%` }"
                />
              </div>
              <div v-if="blk.detail || blk.sub" class="text-[11.5px] text-[var(--text-secondary)] leading-snug truncate">
                {{ blk.detail || blk.sub }}
              </div>
            </div>

            <!-- Native Track List Block (Miyin Liquid Glass Song Rows) -->
            <div v-else-if="blk.type === 'track-list'" class="space-y-2" data-plugin-track-list>
              <div v-if="blk.title" class="text-[12px] font-medium text-[var(--text-secondary)]">
                {{ blk.title }}
              </div>
              <div
                v-if="!blk.items.length"
                class="rounded-2xl bg-[var(--bg-subtle)]/45 px-3.5 py-5 text-center text-[12.5px] text-[var(--text-secondary)]"
              >
                {{ blk.emptyText || '暫無曲目' }}
              </div>
              <div
                v-else
                class="rounded-2xl bg-[var(--bg-subtle)]/40 divide-y divide-[var(--hairline)] overflow-hidden"
              >
                <div
                  v-for="(item, ti) in blk.items"
                  :key="item.id || ti"
                  class="px-3 py-2 flex items-center gap-2.5"
                  :class="item.active ? 'bg-[var(--bg-subtle)]/80' : ''"
                >
                  <button
                    type="button"
                    class="flex-1 min-w-0 flex items-center gap-2.5 bg-transparent border-0 p-0 text-left am-tap cursor-pointer"
                    @click="runAction(item.action, item.payload, `track:${item.id || ti}`)"
                  >
                    <span
                      v-if="typeof item.checked === 'boolean'"
                      class="w-5 h-5 rounded-full flex items-center justify-center shrink-0 transition-colors"
                      :class="
                        item.checked
                          ? 'am-accent-bg text-[var(--accent-fg)]'
                          : 'bg-[var(--bg-card)] ring-1 ring-[var(--text-tertiary)]/35 text-transparent'
                      "
                    >
                      <Icon :icon="iconCheck" class="w-3 h-3" />
                    </span>
                    <span
                      v-if="typeof item.rank === 'number' && item.rank > 0"
                      class="w-5 text-center text-[12px] font-bold tabular-nums shrink-0"
                      :class="item.rank <= 3 ? 'am-accent-text' : 'text-[var(--text-tertiary)]'"
                    >
                      {{ item.rank }}
                    </span>
                    <div class="w-10.5 h-10.5 rounded-[10px] overflow-hidden bg-[var(--bg-subtle)] pr-cover-frame shrink-0 flex items-center justify-center relative">
                      <img
                        v-if="item.coverUrl"
                        :src="item.coverUrl"
                        :alt="item.title"
                        loading="lazy"
                        referrerpolicy="no-referrer"
                        class="w-full h-full object-cover"
                      />
                      <Icon v-else :icon="iconMusic" class="w-5 h-5 text-[var(--text-tertiary)]" />
                      <span
                        v-if="item.active"
                        class="absolute inset-0 bg-black/38 flex items-center justify-center text-white"
                      >
                        <Icon :icon="iconPlayerPlayFilled" class="w-4 h-4" />
                      </span>
                    </div>
                    <div class="min-w-0 flex-1">
                      <div
                        class="text-[13.5px] font-semibold truncate leading-snug"
                        :class="item.active ? 'am-accent-text' : 'text-[var(--text-primary)]'"
                      >
                        {{ item.title }}
                      </div>
                      <div class="text-[11.5px] text-[var(--text-secondary)] truncate mt-0.5">
                        {{ item.artist }}{{ item.album ? ` · ${item.album}` : '' }}
                      </div>
                    </div>
                  </button>
                  <div class="flex items-center gap-1.5 shrink-0">
                    <span
                      v-if="item.badge"
                      class="px-2 py-0.5 rounded-full text-[10px] font-bold"
                      :class="resolveTrackBadgeClass(item.badgeTone)"
                    >
                      {{ item.badge }}
                    </span>
                    <span
                      v-if="item.durationText"
                      class="text-[11px] text-[var(--text-tertiary)] tabular-nums"
                    >
                      {{ item.durationText }}
                    </span>
                    <button
                      v-if="item.secondaryAction"
                      type="button"
                      class="h-7 px-2.5 rounded-full bg-[var(--bg-card)] text-[var(--text-primary)] text-[11px] font-semibold border-0 inline-flex items-center gap-1 shrink-0 am-tap"
                      :disabled="Boolean(actingKey)"
                      @click.stop="runAction(item.secondaryAction.action, item.secondaryAction.payload, `track-sub:${item.id || ti}`)"
                    >
                      <Icon
                        v-if="item.secondaryAction.icon"
                        :icon="resolveSecondaryIcon(item.secondaryAction.icon)"
                        class="w-3 h-3"
                      />
                      <span>{{ item.secondaryAction.label }}</span>
                    </button>
                  </div>
                </div>
              </div>
            </div>

            <!-- QR Code Login Card Block -->
            <div
              v-else-if="blk.type === 'qr-card'"
              class="rounded-2xl bg-[var(--bg-subtle)]/55 p-4 flex flex-col items-center text-center gap-2.5"
              data-plugin-qr-card
            >
              <div v-if="blk.title" class="text-[14px] font-semibold text-[var(--text-primary)]">
                {{ blk.title }}
              </div>
              <div class="w-[176px] h-[176px] rounded-2xl bg-white p-2.5 shadow-sm flex items-center justify-center overflow-hidden">
                <img
                  v-if="blk.imageUrl || qrDataUrls[blk.value]"
                  :src="blk.imageUrl || qrDataUrls[blk.value]"
                  alt="QR Code"
                  referrerpolicy="no-referrer"
                  class="w-full h-full object-contain"
                />
                <span v-else class="text-[11px] text-[#666]">生成二維碼中…</span>
              </div>
              <div v-if="blk.statusText" class="text-[12.5px] font-semibold am-accent-text">
                {{ blk.statusText }}
              </div>
              <div v-if="blk.subtitle" class="text-[11.5px] text-[var(--text-secondary)] leading-relaxed max-w-[260px]">
                {{ blk.subtitle }}
              </div>
              <button
                v-if="blk.action && blk.actionLabel"
                type="button"
                class="mt-1 h-8 px-4 rounded-full bg-[var(--bg-card)] text-[var(--text-primary)] text-[12px] font-semibold border border-[var(--hairline)] am-tap"
                @click="runAction(blk.action, blk.payload, `qr:${blk.id}`, true)"
              >
                {{ blk.actionLabel }}
              </button>
            </div>

            <!-- Action List Block (clean action cards with title, subtitle, badge & optional secondary action) -->
            <div v-else-if="blk.type === 'action-list'" class="space-y-2" data-plugin-action-list>
              <div v-if="blk.title" class="text-[12px] font-medium text-[var(--text-secondary)]">
                {{ blk.title }}
              </div>
              <div class="rounded-2xl bg-[var(--bg-subtle)]/45 divide-y divide-[var(--hairline)] overflow-hidden">
                <div
                  v-for="(item, ai) in blk.items"
                  :key="item.id || ai"
                  class="px-3.5 py-2.5 flex items-center justify-between gap-2.5"
                >
                  <div class="min-w-0 flex-1">
                    <div class="flex items-center gap-1.5 min-w-0">
                      <span class="text-[13.5px] font-semibold text-[var(--text-primary)] truncate leading-snug">
                        {{ item.title }}
                      </span>
                      <span
                        v-if="item.badge"
                        class="px-2 py-0.5 rounded-full text-[10px] font-bold shrink-0"
                        :class="
                          item.badgeTone === 'success'
                            ? 'pt-tone-success'
                            : item.badgeTone === 'warning'
                              ? 'pt-tone-warning'
                              : item.badgeTone === 'accent'
                                ? 'am-accent-soft-bg am-accent-text'
                                : 'bg-[var(--bg-card)] text-[var(--text-secondary)]'
                        "
                      >
                        {{ item.badge }}
                      </span>
                    </div>
                    <div
                      v-if="item.subtitle || item.sub"
                      class="text-[11.5px] text-[var(--text-secondary)] mt-0.5 leading-snug"
                    >
                      {{ item.subtitle || item.sub }}
                    </div>
                  </div>
                  <div v-if="item.action || item.secondaryAction" class="flex items-center gap-1.5 shrink-0">
                    <button
                      v-if="item.secondaryAction"
                      type="button"
                      class="h-8 px-3 rounded-full bg-[var(--bg-card)] text-[var(--text-primary)] text-[11.5px] font-semibold border-0 shrink-0 am-tap"
                      :disabled="item.disabled || Boolean(actingKey)"
                      @click="
                        runAction(
                          typeof item.secondaryAction === 'string' ? item.secondaryAction : item.secondaryAction.action,
                          typeof item.secondaryAction === 'string' ? item.secondaryPayload : item.secondaryAction.payload,
                          `act-sec:${item.id || ai}`,
                        )
                      "
                    >
                      {{
                        typeof item.secondaryAction === 'string'
                          ? item.secondaryLabel || '操作'
                          : item.secondaryAction.label
                      }}
                    </button>
                    <button
                      v-if="item.action"
                      type="button"
                      class="h-8 px-3.5 rounded-full text-[12px] font-semibold border-0 shrink-0 am-tap"
                      :class="
                        item.variant === 'danger'
                          ? 'bg-[#ff3b30]/12 text-[#ff3b30]'
                          : item.variant === 'secondary'
                            ? 'bg-[var(--bg-card)] text-[var(--text-primary)]'
                            : 'am-accent-bg text-[var(--accent-fg)] shadow-xs'
                      "
                      :disabled="item.disabled || Boolean(actingKey)"
                      @click="runAction(item.action, item.payload, `act:${item.id || ai}`)"
                    >
                      {{ item.actionLabel || (item.variant === 'danger' ? '刪除' : '執行') }}
                    </button>
                  </div>
                </div>
              </div>
            </div>

            <!-- Collapsible Advanced Section (keeps primary UI clean & effortless!) -->
            <div v-else-if="blk.type === 'collapsible'" class="rounded-[18px] bg-[var(--bg-card)] border border-[var(--hairline)] px-4 py-3 space-y-0" data-plugin-collapsible>
              <button
                type="button"
                class="w-full flex items-center justify-between gap-2 bg-transparent border-0 p-0 text-left cursor-pointer"
                @click="toggleCollapsible(blk.id)"
              >
                <span class="text-[13.5px] font-semibold text-[var(--text-primary)] truncate">{{ blk.title }}</span>
                <span class="inline-flex items-center gap-1.5 shrink-0 text-[11.5px] text-[var(--text-tertiary)]">
                  <span
                    v-if="blk.summary || blk.badge"
                    class="px-2 py-0.5 rounded-full bg-[var(--bg-subtle)] text-[10.5px] font-semibold text-[var(--text-secondary)]"
                  >
                    {{ blk.summary || blk.badge }}
                  </span>
                  <Icon
                    :icon="iconChevronDown"
                    class="w-4 h-4 transition-transform duration-200"
                    :class="{ 'rotate-180': collapsibleOpen[blk.id] }"
                  />
                </span>
              </button>

              <Transition name="am-fold">
                <div v-if="collapsibleOpen[blk.id]" class="mt-3 pt-3 am-hairline-t space-y-3.5">
                  <template v-for="(sub, ci) in blk.blocks" :key="`${blk.id}-${ci}`">
                    <!-- QR Card inside Collapsible -->
                    <div
                      v-if="sub.type === 'qr-card'"
                      class="rounded-2xl bg-[var(--bg-subtle)]/55 p-4 flex flex-col items-center text-center gap-2.5"
                      data-plugin-qr-card
                    >
                      <div v-if="sub.title" class="text-[14px] font-semibold text-[var(--text-primary)]">
                        {{ sub.title }}
                      </div>
                      <div class="w-[172px] h-[172px] rounded-2xl bg-white p-2.5 shadow-sm flex items-center justify-center overflow-hidden">
                        <img
                          v-if="sub.imageUrl || qrDataUrls[sub.value]"
                          :src="sub.imageUrl || qrDataUrls[sub.value]"
                          alt="QR Code"
                          referrerpolicy="no-referrer"
                          class="w-full h-full object-contain"
                        />
                        <span v-else class="text-[11px] text-[#666]">生成二維碼中…</span>
                      </div>
                      <div v-if="sub.statusText" class="text-[12.5px] font-semibold am-accent-text">
                        {{ sub.statusText }}
                      </div>
                      <div v-if="sub.subtitle" class="text-[11.5px] text-[var(--text-secondary)] leading-relaxed max-w-[260px]">
                        {{ sub.subtitle }}
                      </div>
                      <button
                        v-if="sub.action && sub.actionLabel"
                        type="button"
                        class="mt-1 h-8 px-4 rounded-full bg-[var(--bg-card)] text-[var(--text-primary)] text-[12px] font-semibold border border-[var(--hairline)] cursor-pointer am-tap"
                        @click="runAction(sub.action, sub.payload, `qr:${sub.id}`, true)"
                      >
                        {{ sub.actionLabel }}
                      </button>
                    </div>

                    <div v-else-if="sub.type === 'text-input'" class="space-y-2">
                    <div class="text-[12.5px] font-semibold text-[var(--text-primary)]">{{ sub.label }}</div>
                    <template v-if="sub.multiline">
                      <textarea
                        v-model="inputDrafts[sub.id]"
                        :rows="sub.rows || 4"
                        :placeholder="sub.placeholder || ''"
                        data-plugin-multiline-input
                        class="w-full rounded-2xl bg-[var(--bg-subtle)] px-3 py-2 text-[12.5px] text-[var(--text-primary)] border-0 outline-none resize-none leading-relaxed"
                      />
                      <div class="flex items-center justify-end gap-2">
                        <button
                          v-if="sub.clearable && inputDrafts[sub.id]"
                          type="button"
                          class="h-8.5 px-3 rounded-full bg-[var(--bg-subtle)] text-[var(--text-secondary)] text-[12px] font-semibold border-0 shrink-0 am-tap"
                          :disabled="Boolean(actingKey)"
                          @click="inputDrafts[sub.id] = ''"
                        >
                          清空
                        </button>
                        <button
                          type="button"
                          class="h-8.5 px-3.5 rounded-full am-accent-bg text-[var(--accent-fg)] text-[12.5px] font-semibold border-0 shrink-0 am-tap"
                          :disabled="Boolean(actingKey)"
                          @click="submitTextInput(sub.id, sub.action)"
                        >
                          {{ sub.submitLabel || '提交' }}
                        </button>
                      </div>
                    </template>
                    <div v-else class="flex items-center gap-2">
                      <input
                        v-model="inputDrafts[sub.id]"
                        type="text"
                        :placeholder="sub.placeholder || ''"
                        class="flex-1 min-w-0 h-9.5 rounded-full bg-[var(--bg-subtle)] px-3.5 text-[12.5px] text-[var(--text-primary)] border-0 outline-none"
                        @keydown.enter="submitTextInput(sub.id, sub.action)"
                      />
                      <button
                        type="button"
                        class="h-9.5 px-3.5 rounded-full am-accent-bg text-[var(--accent-fg)] text-[12.5px] font-semibold border-0 shrink-0 am-tap"
                        :disabled="Boolean(actingKey)"
                        @click="submitTextInput(sub.id, sub.action)"
                      >
                        {{ sub.submitLabel || '儲存' }}
                      </button>
                    </div>
                    <div v-if="sub.hint" class="text-[11px] text-[var(--text-tertiary)] leading-snug px-1">
                      {{ sub.hint }}
                    </div>
                  </div>

                  <div
                    v-else-if="sub.type === 'steps'"
                    class="rounded-2xl bg-[var(--bg-subtle)]/45 divide-y divide-[var(--hairline)] overflow-hidden"
                  >
                    <div
                      v-for="(st, sidx) in sub.items"
                      :key="sidx"
                      class="px-3 py-2 flex items-center justify-between gap-2 text-[12px]"
                    >
                      <div class="flex items-center gap-1.5 min-w-0">
                        <Icon
                          v-if="st.status === 'success' || st.status === 'already'"
                          :icon="iconCheck"
                          class="w-3.5 h-3.5 text-[#34c759] shrink-0"
                        />
                        <Icon
                          v-else-if="st.status === 'failed'"
                          :icon="iconAlertCircle"
                          class="w-3.5 h-3.5 text-[#ff3b30] shrink-0"
                        />
                        <Icon
                          v-else-if="st.status === 'running'"
                          :icon="iconRefresh"
                          class="w-3.5 h-3.5 am-accent-text animate-spin shrink-0"
                        />
                        <span v-else class="w-1.5 h-1.5 rounded-full bg-[var(--text-tertiary)]/50 mx-1 shrink-0" />
                        <span class="font-medium text-[var(--text-primary)] truncate">{{ st.label }}</span>
                      </div>
                      <span class="text-[11px] text-[var(--text-secondary)] truncate max-w-[54%] text-right">
                        {{ st.detail || '' }}
                      </span>
                    </div>
                  </div>

                  <div
                    v-else-if="sub.type === 'button-row'"
                    class="grid gap-2"
                    :class="sub.buttons.length === 1 ? 'grid-cols-1' : 'grid-cols-2'"
                  >
                    <button
                      v-for="btn in sub.buttons"
                      :key="btn.id"
                      type="button"
                      class="h-9.5 px-3 rounded-full text-[12.5px] font-semibold border-0 flex items-center justify-center gap-1.5 am-tap"
                      :class="
                        btn.variant === 'primary'
                          ? 'am-accent-bg text-[var(--accent-fg)]'
                          : btn.variant === 'danger'
                            ? 'bg-[#ff3b30]/12 text-[#ff3b30]'
                            : 'bg-[var(--bg-subtle)] text-[var(--text-primary)]'
                      "
                      :disabled="btn.disabled || (Boolean(actingKey) && !btn.allowWhileBusy)"
                      @click="runAction(btn.action, btn.payload, btn.id, Boolean(btn.allowWhileBusy))"
                    >
                      <span class="truncate">{{ btn.label }}</span>
                    </button>
                  </div>

                  <div
                    v-else-if="sub.type === 'notice'"
                    class="rounded-2xl bg-[var(--bg-subtle)]/55 px-3 py-2 text-[12px] text-[var(--text-secondary)] leading-relaxed"
                  >
                    {{ sub.text }}
                  </div>

                  <label
                    v-else-if="sub.type === 'toggle'"
                    class="flex items-center justify-between gap-3 py-1 cursor-pointer"
                    :class="actingKey ? 'opacity-60 pointer-events-none' : ''"
                  >
                    <div class="min-w-0 flex-1">
                      <div class="text-[13px] font-medium text-[var(--text-primary)] leading-snug">{{ sub.label }}</div>
                      <div v-if="sub.sub" class="text-[11px] text-[var(--text-secondary)] mt-0.5 leading-snug">
                        {{ sub.sub }}
                      </div>
                    </div>
                    <input
                      :checked="sub.value"
                      :disabled="Boolean(actingKey)"
                      type="checkbox"
                      class="ios-switch shrink-0"
                      @change="runAction(sub.action, { id: sub.id, value: !sub.value }, `toggle:${sub.id}`)"
                    />
                  </label>
                </template>
              </div>
              </Transition>
            </div>
          </template>
        </div>
      </section>
    </template>
  </div>
</template>

<style scoped>
.pr-segmented {
  display: flex;
  align-items: center;
  padding: 3px;
  border-radius: 999px;
  background: var(--bg-subtle);
}

.pr-seg-item {
  flex: 1 1 0%;
  min-width: 0;
  height: 32px;
  padding: 0 10px;
  border: 0;
  border-radius: 999px;
  background: transparent;
  color: var(--text-secondary);
  font-size: 12.5px;
  font-weight: 600;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
}

.pr-seg-item.is-active {
  background: var(--bg-card);
  color: var(--text-primary);
  box-shadow: 0 2px 8px rgba(0, 0, 0, 0.08);
}

.pr-seg-badge {
  margin-left: 5px;
  padding: 1px 6px;
  border-radius: 999px;
  font-size: 10px;
  font-weight: 700;
  background: rgba(128, 128, 148, 0.16);
}

.pr-banner {
  border: 1px solid rgba(128, 128, 148, 0.14);
}

.pr-banner-accent {
  background: linear-gradient(135deg, rgba(250, 36, 60, 0.14), rgba(255, 107, 74, 0.06));
}

.pr-banner-indigo {
  background: linear-gradient(135deg, rgba(99, 102, 241, 0.16), rgba(236, 72, 153, 0.08));
}

.pr-banner-emerald {
  background: linear-gradient(135deg, rgba(16, 185, 129, 0.16), rgba(52, 199, 89, 0.06));
}

.pr-banner-rose {
  background: linear-gradient(135deg, rgba(244, 63, 94, 0.16), rgba(251, 146, 60, 0.08));
}

.pr-banner-teal {
  background: linear-gradient(135deg, rgba(0, 201, 167, 0.16), rgba(14, 165, 233, 0.08));
}

.pr-cover-frame {
  border: 1px solid rgba(128, 128, 148, 0.16);
}

.pr-editorial-hero {
  position: relative;
  overflow: hidden;
}

.pr-media-img {
  transition: transform 0.28s cubic-bezier(0.22, 1, 0.36, 1);
}

.pr-media-card:hover .pr-media-img {
  transform: scale(1.04);
}

.pr-media-play-pill {
  position: absolute;
  left: 7px;
  bottom: 7px;
  width: 26px;
  height: 26px;
  border-radius: 999px;
  background: rgba(16, 18, 24, 0.68);
  -webkit-backdrop-filter: blur(10px);
  backdrop-filter: blur(10px);
  color: #ffffff;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  opacity: 0;
  transform: scale(0.9);
  transition: opacity 0.18s ease, transform 0.18s ease;
}

.pr-media-card:hover .pr-media-play-pill,
.pr-media-card:focus-visible .pr-media-play-pill {
  opacity: 1;
  transform: scale(1);
}

.pr-chip-rail {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  padding-bottom: 2px;
}

.pr-filter-chip {
  flex-shrink: 0;
  margin-right: 6px;
  margin-bottom: 6px;
  padding: 6px 12px;
  border-radius: 999px;
  border: 0;
  font-size: 12px;
  font-weight: 600;
  white-space: nowrap;
  cursor: pointer;
}

.pr-square-box {
  position: relative;
  width: 100%;
  padding-bottom: 100%;
}

.pr-square-inner {
  position: absolute;
  top: 0;
  right: 0;
  bottom: 0;
  left: 0;
}

.pr-media-badge {
  position: absolute;
  right: 6px;
  bottom: 6px;
  padding: 2px 7px;
  border-radius: 999px;
  background: rgba(10, 12, 20, 0.72);
  color: #ffffff;
  font-size: 10px;
  font-weight: 700;
}

.pr-stepper {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 8px 12px;
  border-radius: 16px;
  background: var(--bg-card);
}

.pr-step-node {
  display: inline-flex;
  align-items: center;
  min-width: 0;
  font-size: 11.5px;
  font-weight: 600;
  color: var(--text-tertiary);
}

.pr-step-node.is-active {
  color: var(--accent);
}

.pr-step-node.is-done {
  color: var(--tone-success-fg);
}

.pr-step-node.is-error {
  color: #d93025;
}

.pr-step-dot {
  width: 20px;
  height: 20px;
  margin-right: 6px;
  border-radius: 999px;
  background: var(--bg-subtle);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-size: 10.5px;
  font-weight: 700;
  flex-shrink: 0;
}

.pr-step-node.is-active .pr-step-dot {
  background: var(--accent);
  color: #ffffff;
}

.pr-step-node.is-done .pr-step-dot {
  background: rgba(52, 199, 89, 0.16);
  color: var(--tone-success-fg);
}

.pr-tile {
  height: 46px;
  padding: 0 10px;
  border-radius: 14px;
  background: var(--bg-subtle);
  color: var(--text-primary);
  border: 1px solid transparent;
  font-size: 13.5px;
  font-weight: 600;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 0;
  cursor: pointer;
  transition: background-color 0.16s ease, color 0.16s ease, border-color 0.16s ease;
}

.pr-tile.is-active {
  background: rgba(52, 86, 190, 0.14);
  color: var(--accent);
  border-color: rgba(52, 86, 190, 0.42);
}

.dark .pr-tile.is-active {
  background: rgba(107, 150, 255, 0.18);
  color: var(--accent);
  border-color: rgba(107, 150, 255, 0.45);
}

.pr-tile:disabled {
  opacity: 0.48;
  cursor: default;
}
</style>
