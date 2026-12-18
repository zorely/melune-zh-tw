<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue';
import { usePlayerStore } from '@/stores/player';
import { useSettingsStore } from '@/stores/settings';
import {
  SPECTRUM_BAR_FLOOR,
  SPECTRUM_BARS_DENSITY_COUNTS,
  SPECTRUM_BARS_HEIGHT_PX,
  mapSpectrumBandsToBars,
  shouldRenderSpectrumFrame,
  spectrumBarsColorsFromCover,
  stepSpectrumSmoothing,
} from '@/utils/spectrumBars';

/**
 * 播放頁頻譜 bars 視覺化層（v1.0.1）。
 * 資料是真實音訊頻帶（Android DSP tap FFT / 桌面 Rust 引擎），
 * 沒有資料或暫停時 bars 落回地板高度，不做假動畫。
 * 效能：rAF + 30fps 上限；頁面隱藏、播放頁關閉（active=false）
 * 或暫停且已落定時完全停掉迴圈。
 */
const props = withDefaults(
  defineProps<{
    /** 播放頁是否開啟且此層可見；false 時停迴圈。 */
    active?: boolean;
    /** 高度上限（橫屏左欄空間有限時壓低）。 */
    maxHeightPx?: number;
  }>(),
  { active: true, maxHeightPx: 0 },
);

const player = usePlayerStore();
const settings = useSettingsStore();

const barCount = computed(() => SPECTRUM_BARS_DENSITY_COUNTS[settings.spectrumBarsDensity]);
const heightPx = computed(() => {
  const wanted = SPECTRUM_BARS_HEIGHT_PX[settings.spectrumBarsHeight];
  return props.maxHeightPx > 0 ? Math.min(wanted, props.maxHeightPx) : wanted;
});
const colors = computed(() => spectrumBarsColorsFromCover(player.palette));

const levels = ref<number[]>(Array(barCount.value).fill(SPECTRUM_BAR_FLOOR));

let rafId: number | null = null;
let lastFrameAt = 0;
let lastStepAt = 0;

function targetLevels(): number[] {
  if (!player.isPlaying) return Array(barCount.value).fill(SPECTRUM_BAR_FLOOR);
  return mapSpectrumBandsToBars(player.audioSpectrum, barCount.value, settings.spectrumBarsMirror);
}

function settled(): boolean {
  const target = targetLevels();
  return levels.value.every((v, i) => Math.abs(v - (target[i] ?? SPECTRUM_BAR_FLOOR)) < 0.004);
}

function tick(now: number) {
  rafId = null;
  if (!props.active || document.hidden) return;
  if (shouldRenderSpectrumFrame(lastFrameAt, now)) {
    const dt = lastStepAt > 0 ? now - lastStepAt : 33;
    lastFrameAt = now;
    lastStepAt = now;
    levels.value = stepSpectrumSmoothing(levels.value, targetLevels(), dt);
  }
  // 暫停且落定後停迴圈；播放中持續（資料約 15Hz，插值補順）。
  if (player.isPlaying || !settled()) {
    rafId = requestAnimationFrame(tick);
  }
}

function ensureLoop() {
  if (rafId !== null || !props.active || document.hidden) return;
  if (!player.isPlaying && settled()) return;
  lastStepAt = 0;
  rafId = requestAnimationFrame(tick);
}

function stopLoop() {
  if (rafId !== null) {
    cancelAnimationFrame(rafId);
    rafId = null;
  }
}

function onVisibilityChange() {
  if (document.hidden) stopLoop();
  else ensureLoop();
}

watch(
  () => [props.active, player.isPlaying, barCount.value, settings.spectrumBarsMirror] as const,
  ([active]) => {
    if (!active) {
      stopLoop();
      return;
    }
    if (levels.value.length !== barCount.value) {
      levels.value = Array(barCount.value).fill(SPECTRUM_BAR_FLOOR);
    }
    ensureLoop();
  },
);

onMounted(() => {
  document.addEventListener('visibilitychange', onVisibilityChange);
  ensureLoop();
});

onUnmounted(() => {
  document.removeEventListener('visibilitychange', onVisibilityChange);
  stopLoop();
});
</script>

<template>
  <div
    class="spectrum-bars"
    :style="{ height: `${heightPx}px` }"
    data-spectrum-bars
    aria-hidden="true"
  >
    <span
      v-for="(level, idx) in levels"
      :key="idx"
      class="spectrum-bar"
      :style="{
        transform: `scaleY(${level.toFixed(3)})`,
        background: colors.gradient,
        opacity: (0.35 + level * 0.65).toFixed(2),
      }"
    />
  </div>
</template>

<style scoped>
.spectrum-bars {
  display: flex;
  align-items: stretch;
  justify-content: center;
  gap: 3px;
  width: 100%;
  pointer-events: none;
  user-select: none;
}
.spectrum-bar {
  flex: 1 1 0;
  max-width: 10px;
  min-width: 2px;
  height: 100%;
  border-radius: 999px;
  transform-origin: bottom;
  will-change: transform, opacity;
}
</style>
