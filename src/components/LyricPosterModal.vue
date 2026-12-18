<script setup lang="ts">
import { computed, nextTick, onUnmounted, ref, watch } from 'vue';
import { Icon } from '@iconify/vue';
import iconX from '@iconify/icons-tabler/x';
import iconDownload from '@iconify/icons-tabler/download';
import iconShare from '@iconify/icons-tabler/share';
import iconCheck from '@iconify/icons-tabler/check';
import iconLanguage from '@iconify/icons-tabler/language';
import iconCalendar from '@iconify/icons-tabler/calendar';
import type { LyricLine } from '@/types/music';
import {
  renderLyricPosterToCanvas,
  renderLyricPosterToDataUrl,
  type PosterLyricItem,
  type PosterThemeId,
} from '@/services/share/lyricPosterRenderer';
import { usePlayerStore } from '@/stores/player';
import { useUiStore } from '@/stores/ui';
import { useI18n } from '@/i18n';
import { useDraggableSheet } from '@/composables/useDraggableSheet';
import { fetchLyricsForSong } from '@/services/playback/krcParser';
import { echoSystem } from '@/native/echoSystem';

const player = usePlayerStore();
const ui = useUiStore();
const { t, effectiveLocale } = useI18n();

const scrollRef = ref<HTMLElement | null>(null);
const previewCanvasRef = ref<HTMLCanvasElement | null>(null);
const previewReady = ref(false);
const loading = ref(false);
const saving = ref(false);
const sharing = ref(false);
const lines = ref<LyricLine[]>([]);
const selectedIndices = ref<number[]>([]);
const theme = ref<PosterThemeId>('glass');
const includeTranslation = ref(true);
const showDateStamp = ref(true);

const song = computed(() => ui.lyricPosterSong);
const hasAnyTranslation = computed(() => lines.value.some((l) => Boolean(l.translation?.trim())));

const dragSheet = useDraggableSheet({
  scrollElRef: scrollRef,
  onDismiss: () => {
    ui.lyricPosterSong = null;
  },
});

const themes = computed<Array<{ id: PosterThemeId; label: string }>>(() => [
  { id: 'glass', label: t('poster.themeGlass') },
  { id: 'vinyl', label: t('poster.themeVinyl') },
  { id: 'polaroid', label: t('poster.themePolaroid') },
  { id: 'cinema', label: t('poster.themeCinema') },
  { id: 'melune', label: t('poster.themeMelune') },
]);

const themeIndex = computed(() => {
  const idx = themes.value.findIndex((item) => item.id === theme.value);
  return idx >= 0 ? idx : 0;
});

const selectedItems = computed<PosterLyricItem[]>(() =>
  selectedIndices.value
    .slice()
    .sort((a, b) => a - b)
    .map((idx) => {
      const item = lines.value[idx];
      return {
        text: item?.text?.trim() || '',
        translation: item?.translation?.trim() || undefined,
      };
    })
    .filter((i) => Boolean(i.text)),
);

function pickDefaultLines(all: LyricLine[]) {
  if (!all.length) {
    selectedIndices.value = [];
    return;
  }
  const isCurrent =
    song.value && player.currentSong && song.value.hash === player.currentSong.hash;
  let anchor = 0;
  if (isCurrent && player.currentTimeMs > 0) {
    for (let i = 0; i < all.length; i += 1) {
      if (all[i].startMs <= player.currentTimeMs + 200) anchor = i;
      else break;
    }
  }
  const picks: number[] = [];
  for (let i = anchor; i < all.length && picks.length < 3; i += 1) {
    if (all[i].text.trim()) picks.push(i);
  }
  if (!picks.length) picks.push(0);
  selectedIndices.value = picks;
}

let previewSeq = 0;
let previewTimer: ReturnType<typeof setTimeout> | null = null;
let previewRaf = 0;

function cancelScheduledPreview() {
  if (previewTimer) {
    clearTimeout(previewTimer);
    previewTimer = null;
  }
  if (previewRaf) {
    cancelAnimationFrame(previewRaf);
    previewRaf = 0;
  }
}

function buildRenderConfig(scale: number) {
  const s = song.value!;
  return {
    title: s.title,
    artist: s.artist,
    album: s.album,
    coverUrl: s.coverUrl,
    lines: selectedItems.value,
    theme: theme.value,
    fluidColors: player.palette.fluidColors,
    showTranslation: includeTranslation.value && hasAnyTranslation.value,
    showDateStamp: showDateStamp.value,
    locale: effectiveLocale.value,
    brandName: t('app.fullName'),
    brandSlogan: t('app.slogan'),
    scale,
  };
}

function schedulePreviewRender(delayMs = 16) {
  cancelScheduledPreview();
  if (!song.value) return;
  const runPaint = () => {
    previewRaf = requestAnimationFrame(async () => {
      previewRaf = 0;
      const canvas = previewCanvasRef.value;
      if (!song.value || !canvas) return;
      const seq = ++previewSeq;
      try {
        await renderLyricPosterToCanvas(canvas, buildRenderConfig(0.42));
        if (seq === previewSeq) {
          previewReady.value = true;
        }
      } catch {
        // ignore preview error
      }
    });
  };
  if (delayMs <= 16) {
    runPaint();
  } else {
    previewTimer = setTimeout(() => {
      previewTimer = null;
      runPaint();
    }, delayMs);
  }
}

watch(
  () => ui.lyricPosterSong,
  async (s) => {
    cancelScheduledPreview();
    if (!s) {
      previewReady.value = false;
      return;
    }
    dragSheet.reset();
    echoSystem.haptic('light');
    previewReady.value = false;

    const isCurrent = Boolean(
      player.currentSong &&
        s.hash === player.currentSong.hash &&
        player.lyrics.lines.length > 0,
    );
    if (isCurrent) {
      lines.value = player.lyrics.lines.filter((l) => l.text.trim().length > 0);
      pickDefaultLines(lines.value);
      await nextTick();
      // Let the 440ms bottom sheet spring entrance clear its opening frames at full 120fps!
      schedulePreviewRender(180);
      return;
    }

    loading.value = true;
    lines.value = [];
    selectedIndices.value = [];
    await nextTick();
    schedulePreviewRender(180);
    try {
      const parsed = await fetchLyricsForSong(s);
      if (ui.lyricPosterSong?.id !== s.id) return;
      lines.value = parsed.lines.filter((l) => l.text.trim().length > 0);
      pickDefaultLines(lines.value);
    } catch {
      lines.value = [];
    } finally {
      loading.value = false;
      if (ui.lyricPosterSong?.id === s.id) {
        schedulePreviewRender(16);
      }
    }
  },
  { immediate: true },
);

watch(
  () => [theme.value, selectedItems.value, includeTranslation.value, showDateStamp.value, effectiveLocale.value],
  () => {
    if (song.value && previewReady.value) {
      schedulePreviewRender(16);
    }
  },
  { deep: true },
);

onUnmounted(() => {
  cancelScheduledPreview();
});

function toggleLine(idx: number) {
  echoSystem.haptic('selection');
  const pos = selectedIndices.value.indexOf(idx);
  if (pos >= 0) {
    if (selectedIndices.value.length <= 1) return;
    selectedIndices.value = selectedIndices.value.filter((i) => i !== idx);
  } else if (selectedIndices.value.length >= 4) {
    selectedIndices.value = [...selectedIndices.value.slice(1), idx];
  } else {
    selectedIndices.value = [...selectedIndices.value, idx];
  }
}

async function handleSavePoster() {
  if (saving.value || !song.value) return;
  saving.value = true;
  echoSystem.haptic('medium');
  try {
    const dataUrl = await renderLyricPosterToDataUrl(buildRenderConfig(1));
    const ok = await echoSystem.saveImageToGallery(dataUrl, `Miyin_${Date.now()}.png`);
    ui.showToast(ok ? t('poster.savedToast') : t('poster.saveFailed'));
  } catch {
    ui.showToast(t('poster.saveFailed'));
  } finally {
    saving.value = false;
  }
}

async function handleSharePoster() {
  if (sharing.value || !song.value) return;
  sharing.value = true;
  echoSystem.haptic('light');
  try {
    const dataUrl = await renderLyricPosterToDataUrl(buildRenderConfig(1));
    const res = await echoSystem.shareImage(dataUrl, `${song.value.title} · Miyin`);
    if (!res.launched && res.message) {
      ui.showToast(res.message);
    }
  } catch {
    ui.showToast(t('poster.saveFailed'));
  } finally {
    sharing.value = false;
  }
}
const isDesktopViewport = ref(false);
function syncDesktopViewport() {
  if (typeof document === 'undefined' || typeof window === 'undefined') {
    isDesktopViewport.value = false;
    return;
  }
  isDesktopViewport.value =
    document.body.classList.contains('is-desktop-mode') && window.innerWidth >= 760;
}

watch(
  song,
  (s) => {
    if (s) syncDesktopViewport();
  },
  { immediate: true },
);
</script>

<template>
  <Teleport to="body">
  <Transition name="lg-modal" appear>
    <div
      v-if="song"
      class="fixed inset-0 z-[145] flex lg-scrim"
      :class="isDesktopViewport ? 'items-center justify-center p-6' : 'flex-col justify-end'"
      data-lyric-poster-modal
      @click="ui.lyricPosterSong = null"
    >
      <!-- Desktop Centered Two-Column Apple Studio Card -->
      <div
        v-if="isDesktopViewport"
        class="dt-popover w-full max-w-[780px] max-h-[86vh] rounded-[26px] flex flex-col overflow-hidden select-none shadow-2xl"
        data-lyric-poster-desktop-card
        @click.stop
      >
        <div class="flex items-center justify-between px-6 py-4 border-b border-[var(--hairline)] shrink-0">
          <div class="min-w-0 pr-3">
            <h2 class="text-[17px] font-bold tracking-tight text-[var(--text-primary)] truncate m-0">{{ t('poster.title') }}</h2>
            <p class="text-[11.5px] text-[var(--text-secondary)] truncate mt-0.5 mb-0">{{ t('poster.sub') }}</p>
          </div>
          <button
            type="button"
            class="w-8 h-8 rounded-full bg-[var(--bg-subtle)] hover:bg-[var(--dt-hover-row)] border-0 flex items-center justify-center text-[var(--text-primary)] cursor-pointer transition-colors shrink-0"
            :aria-label="t('common.close')"
            @click="ui.lyricPosterSong = null"
          >
            <Icon :icon="iconX" class="w-4 h-4" />
          </button>
        </div>

        <div class="flex-1 min-h-0 grid grid-cols-12 gap-6 p-6 overflow-hidden">
          <!-- Left: Live Direct-Painted Poster Preview -->
          <div class="col-span-5 flex flex-col items-center justify-center">
            <div class="relative w-full max-w-[274px] aspect-[1080/1520] rounded-[20px] overflow-hidden shadow-2xl bg-[#0b1336] flex items-center justify-center ring-1 ring-black/10">
              <canvas
                ref="previewCanvasRef"
                class="w-full h-full block transition-opacity duration-220"
                :class="previewReady ? 'opacity-100' : 'opacity-0'"
              />
              <div
                v-if="!previewReady"
                class="absolute inset-0 flex items-center justify-center text-[12px] text-white/60 pointer-events-none"
              >
                {{ t('common.loading') }}
              </div>
            </div>
          </div>

          <!-- Right: Theme Selector + Options + Lyric Picker + Actions -->
          <div class="col-span-7 min-h-0 flex flex-col gap-3.5">
            <div class="pt-seg-group grid-cols-5 shrink-0">
              <div
                class="pt-seg-thumb"
                :style="{
                  width: 'calc(20% - 1.2px)',
                  left: `calc(${themeIndex * 20}% + ${(3 - themeIndex * 1.2).toFixed(2)}px)`,
                }"
              />
              <button
                v-for="item in themes"
                :key="item.id"
                type="button"
                class="pt-seg-btn bg-transparent cursor-pointer"
                :class="theme === item.id ? 'text-[var(--text-primary)]' : 'text-[var(--text-secondary)]'"
                @click="echoSystem.haptic('selection'); theme = item.id"
              >
                {{ item.label }}
              </button>
            </div>

            <div class="flex items-center gap-2 shrink-0">
              <button
                v-if="hasAnyTranslation"
                type="button"
                class="px-3 h-8 rounded-full text-[12px] font-semibold border-0 inline-flex items-center gap-1.5 transition-colors cursor-pointer"
                :class="includeTranslation ? 'bg-[var(--accent)]/16 am-accent-text' : 'bg-[var(--bg-subtle)] text-[var(--text-secondary)]'"
                @click="echoSystem.haptic('selection'); includeTranslation = !includeTranslation"
              >
                <Icon :icon="iconLanguage" class="w-3.5 h-3.5" />
                <span>{{ t('poster.optTranslation') }}</span>
              </button>

              <button
                type="button"
                class="px-3 h-8 rounded-full text-[12px] font-semibold border-0 inline-flex items-center gap-1.5 transition-colors cursor-pointer"
                :class="showDateStamp ? 'bg-[var(--accent)]/16 am-accent-text' : 'bg-[var(--bg-subtle)] text-[var(--text-secondary)]'"
                @click="echoSystem.haptic('selection'); showDateStamp = !showDateStamp"
              >
                <Icon :icon="iconCalendar" class="w-3.5 h-3.5" />
                <span>{{ t('poster.optDate') }}</span>
              </button>

              <span class="ml-auto text-[11.5px] text-[var(--text-tertiary)] tabular-nums">
                {{ t('poster.pickedCount', { count: selectedIndices.length }) }}
              </span>
            </div>

            <div class="flex-1 min-h-0 flex flex-col">
              <div v-if="loading" class="py-10 text-center text-[13px] text-[var(--text-secondary)]">
                {{ t('poster.loading') }}
              </div>
              <div v-else-if="!lines.length" class="py-8 text-center text-[12.5px] text-[var(--text-secondary)]">
                {{ t('poster.noLyrics') }}
              </div>
              <div v-else class="flex-1 dt-scroll space-y-1.5 pr-2">
                <button
                  v-for="(line, idx) in lines"
                  :key="`${line.startMs}-${idx}`"
                  type="button"
                  class="w-full px-3 py-2 rounded-xl text-left text-[13px] border-0 flex items-center justify-between gap-2 transition-colors cursor-pointer"
                  :class="
                    selectedIndices.includes(idx)
                      ? 'bg-[var(--accent)]/14 text-[var(--text-primary)] font-semibold'
                      : 'bg-[var(--bg-subtle)]/55 hover:bg-[var(--dt-hover-row)] text-[var(--text-secondary)]'
                  "
                  @click="toggleLine(idx)"
                >
                  <span class="truncate">{{ line.text }}</span>
                  <Icon
                    v-if="selectedIndices.includes(idx)"
                    :icon="iconCheck"
                    class="w-4 h-4 am-accent-text shrink-0"
                  />
                </button>
              </div>
            </div>

            <div class="grid grid-cols-2 gap-2.5 pt-2 border-t border-[var(--hairline)] shrink-0">
              <button
                type="button"
                class="dt-spring-press h-10 rounded-full am-accent-bg text-[var(--accent-fg)] text-[13.5px] font-semibold border-0 flex items-center justify-center gap-1.5 cursor-pointer"
                :disabled="saving"
                @click="handleSavePoster"
              >
                <Icon :icon="iconDownload" class="w-4 h-4 shrink-0" />
                <span class="truncate">{{ saving ? t('poster.saving') : t('poster.save') }}</span>
              </button>
              <button
                type="button"
                class="dt-spring-press h-10 rounded-full bg-[var(--bg-subtle)] hover:bg-[var(--dt-hover-row)] text-[var(--text-primary)] text-[13.5px] font-semibold border-0 flex items-center justify-center gap-1.5 cursor-pointer"
                :disabled="sharing"
                @click="handleSharePoster"
              >
                <Icon :icon="iconShare" class="w-4 h-4 shrink-0" />
                <span class="truncate">{{ sharing ? t('poster.sharing') : t('poster.share') }}</span>
              </button>
            </div>
          </div>
        </div>
      </div>

      <!-- Mobile Draggable Bottom Sheet -->
      <div v-else class="lg-sheet-slide" @click.stop>
        <div
          :ref="dragSheet.setSheetEl"
          class="lg-sheet-panel w-full h-[88vh] max-h-[88vh] rounded-t-[28px] flex flex-col overflow-hidden"
          :style="dragSheet.sheetStyle.value"
        >
          <!-- Draggable Header -->
          <div
            class="shrink-0 touch-none select-none"
            @touchstart="dragSheet.onHandleTouchStart"
            @touchmove="dragSheet.onHandleTouchMove"
            @touchend="dragSheet.onHandleTouchEnd"
            @touchcancel="dragSheet.onHandleTouchEnd"
          >
            <div class="pt-2.5 pb-1 flex justify-center">
              <div class="w-11 h-1.5 rounded-full bg-[var(--text-tertiary)]/55" />
            </div>
            <div class="flex items-center justify-between px-5 pt-1 pb-3 am-hairline-b">
              <div class="min-w-0 pr-2">
                <h2 class="text-[18px] font-bold tracking-tight text-[var(--text-primary)] truncate">{{ t('poster.title') }}</h2>
                <p class="text-[11px] text-[var(--text-secondary)] truncate">{{ t('poster.sub') }}</p>
              </div>
              <button
                type="button"
                class="w-8 h-8 rounded-full bg-[var(--bg-subtle)] border-0 flex items-center justify-center text-[var(--text-primary)] am-tap shrink-0"
                @click="ui.lyricPosterSong = null"
              >
                <Icon :icon="iconX" class="w-4 h-4" />
              </button>
            </div>
          </div>

          <!-- Content -->
          <div
            ref="scrollRef"
            class="flex-1 am-scroll px-5 pt-3.5 pb-4 space-y-3.5"
            @touchstart.passive="dragSheet.onBodyTouchStart"
            @touchmove="dragSheet.onBodyTouchMove"
            @touchend.passive="dragSheet.onBodyTouchEnd"
            @touchcancel.passive="dragSheet.onBodyTouchEnd"
          >
            <!-- 5 Curated Editorial Templates with Flicker-Free Sliding Pill -->
            <div class="pt-seg-group grid-cols-5">
              <div
                class="pt-seg-thumb"
                :style="{
                  width: 'calc(20% - 1.2px)',
                  left: `calc(${themeIndex * 20}% + ${(3 - themeIndex * 1.2).toFixed(2)}px)`,
                }"
              />
              <button
                v-for="item in themes"
                :key="item.id"
                type="button"
                class="pt-seg-btn bg-transparent"
                :class="
                  theme === item.id
                    ? 'text-[var(--text-primary)]'
                    : 'text-[var(--text-secondary)]'
                "
                @click="echoSystem.haptic('selection'); theme = item.id"
              >
                {{ item.label }}
              </button>
            </div>

            <!-- 100% Direct-Painted Live Canvas Preview (<4ms, zero PNG encoding stall!) -->
            <div class="relative mx-auto w-full max-w-[266px] aspect-[1080/1520] rounded-[22px] overflow-hidden shadow-2xl bg-[#0b1336] flex items-center justify-center">
              <canvas
                ref="previewCanvasRef"
                class="w-full h-full block transition-opacity duration-220"
                :class="previewReady ? 'opacity-100' : 'opacity-0'"
              />
              <div
                v-if="!previewReady"
                class="absolute top-0 right-0 bottom-0 left-0 flex items-center justify-center text-[12px] text-white/60 pointer-events-none"
              >
                {{ t('common.loading') }}
              </div>
            </div>

            <!-- Studio Quick Toggles: Bilingual Translation & Date Stamp -->
            <div class="flex items-center justify-center gap-2">
              <button
                v-if="hasAnyTranslation"
                type="button"
                class="px-3 h-8 rounded-full text-[12px] font-semibold border-0 inline-flex items-center gap-1.5 transition-colors am-tap"
                :class="
                  includeTranslation
                    ? 'bg-[var(--accent)]/16 am-accent-text'
                    : 'bg-[var(--bg-subtle)] text-[var(--text-secondary)]'
                "
                @click="echoSystem.haptic('selection'); includeTranslation = !includeTranslation"
              >
                <Icon :icon="iconLanguage" class="w-3.5 h-3.5" />
                <span>{{ t('poster.optTranslation') }}</span>
              </button>

              <button
                type="button"
                class="px-3 h-8 rounded-full text-[12px] font-semibold border-0 inline-flex items-center gap-1.5 transition-colors am-tap"
                :class="
                  showDateStamp
                    ? 'bg-[var(--accent)]/16 am-accent-text'
                    : 'bg-[var(--bg-subtle)] text-[var(--text-secondary)]'
                "
                @click="echoSystem.haptic('selection'); showDateStamp = !showDateStamp"
              >
                <Icon :icon="iconCalendar" class="w-3.5 h-3.5" />
                <span>{{ t('poster.optDate') }}</span>
              </button>
            </div>

            <!-- Lyric Line Picker -->
            <div class="space-y-2">
              <div class="flex items-center justify-between text-[12px] text-[var(--text-secondary)] px-0.5">
                <span>{{ t('poster.pickedCount', { count: selectedIndices.length }) }}</span>
              </div>

              <div v-if="loading" class="py-6 text-center text-[13px] text-[var(--text-secondary)]">
                {{ t('poster.loading') }}
              </div>
              <div v-else-if="!lines.length" class="py-4 text-center text-[12px] text-[var(--text-secondary)]">
                {{ t('poster.noLyrics') }}
              </div>
              <div v-else class="space-y-1.5 max-h-[175px] am-scroll pr-1">
                <button
                  v-for="(line, idx) in lines"
                  :key="`${line.startMs}-${idx}`"
                  type="button"
                  class="w-full px-3 py-2 rounded-xl text-left text-[13px] border-0 flex items-center justify-between gap-2 transition-colors"
                  :class="
                    selectedIndices.includes(idx)
                      ? 'bg-[var(--accent)]/14 text-[var(--text-primary)] font-semibold'
                      : 'bg-[var(--bg-card)] text-[var(--text-secondary)]'
                  "
                  @click="toggleLine(idx)"
                >
                  <span class="truncate">{{ line.text }}</span>
                  <Icon
                    v-if="selectedIndices.includes(idx)"
                    :icon="iconCheck"
                    class="w-4 h-4 am-accent-text shrink-0"
                  />
                </button>
              </div>
            </div>
          </div>

          <!-- Footer Actions -->
          <div class="shrink-0 px-5 pt-2.5 pb-[calc(var(--safe-bottom)+16px)] am-hairline-t grid grid-cols-2 gap-2.5">
            <button
              type="button"
              class="h-11 rounded-[14px] am-accent-bg text-[var(--accent-fg)] text-[14px] font-semibold border-0 flex items-center justify-center gap-1.5 am-tap"
              :disabled="saving"
              @click="handleSavePoster"
            >
              <Icon :icon="iconDownload" class="w-4.5 h-4.5 shrink-0" />
              <span class="truncate">{{ saving ? t('poster.saving') : t('poster.save') }}</span>
            </button>
            <button
              type="button"
              class="h-11 rounded-[14px] bg-[var(--bg-card)] text-[var(--text-primary)] text-[14px] font-semibold border-0 flex items-center justify-center gap-1.5 am-tap shadow-xs"
              :disabled="sharing"
              @click="handleSharePoster"
            >
              <Icon :icon="iconShare" class="w-4.5 h-4.5 am-accent-text shrink-0" />
              <span class="truncate">{{ sharing ? t('poster.sharing') : t('poster.share') }}</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  </Transition>
  </Teleport>
</template>
