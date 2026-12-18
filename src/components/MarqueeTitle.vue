<script setup lang="ts">
/**
 * 歌名跑馬燈（v2.8.1）：文字溢出容器才捲動，先停頓、再勻速捲、
 * 尾端停頓後循環；不溢出時就是一般截斷文字。量測用
 * ResizeObserver，文字或容器寬度變化時重新判定。
 */
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue';
import { marqueeDurationMs, shouldMarquee } from '@/utils/playerUi';

const props = withDefaults(
  defineProps<{
    text: string;
    /** 兩份文字之間的間距（px），捲動距離含此間距以無縫循環。 */
    gapPx?: number;
  }>(),
  { gapPx: 48 },
);

const rootRef = ref<HTMLElement | null>(null);
const textRef = ref<HTMLElement | null>(null);
const overflowing = ref(false);
const distancePx = ref(0);
const reducedMotion = ref(false);

let resizeObserver: ResizeObserver | null = null;
let motionQuery: MediaQueryList | null = null;

function measure() {
  const root = rootRef.value;
  const text = textRef.value;
  if (!root || !text) return;
  const textWidth = text.scrollWidth;
  const boxWidth = root.clientWidth;
  const next = shouldMarquee(textWidth, boxWidth) && !reducedMotion.value;
  overflowing.value = next;
  distancePx.value = next ? Math.round(textWidth + props.gapPx) : 0;
}

function onMotionChange() {
  reducedMotion.value = Boolean(motionQuery?.matches);
  measure();
}

const trackStyle = computed(() =>
  overflowing.value
    ? {
        '--mq-distance': `${distancePx.value}px`,
        '--mq-duration': `${marqueeDurationMs(distancePx.value)}ms`,
        '--mq-gap': `${props.gapPx}px`,
      }
    : undefined,
);

watch(
  () => props.text,
  () => {
    overflowing.value = false;
    void nextTick(measure);
  },
);

onMounted(() => {
  if (typeof window !== 'undefined' && window.matchMedia) {
    motionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
    reducedMotion.value = Boolean(motionQuery.matches);
    motionQuery.addEventListener?.('change', onMotionChange);
  }
  measure();
  if (typeof ResizeObserver !== 'undefined' && rootRef.value) {
    resizeObserver = new ResizeObserver(() => measure());
    resizeObserver.observe(rootRef.value);
  }
});

onUnmounted(() => {
  resizeObserver?.disconnect();
  resizeObserver = null;
  motionQuery?.removeEventListener?.('change', onMotionChange);
});
</script>

<template>
  <span ref="rootRef" class="marquee-title" :class="{ 'is-scrolling': overflowing }" data-marquee-title>
    <span class="marquee-track" :style="trackStyle">
      <span ref="textRef" class="marquee-text">{{ text }}</span>
      <span v-if="overflowing" class="marquee-text marquee-text-clone" aria-hidden="true">{{ text }}</span>
    </span>
  </span>
</template>

<style scoped>
.marquee-title {
  display: block;
  min-width: 0;
  overflow: hidden;
  white-space: nowrap;
  /* 捲動時左右淡出，避免文字硬切在邊緣 */
  -webkit-mask-image: linear-gradient(90deg, transparent 0, #000 6px, #000 calc(100% - 18px), transparent 100%);
  mask-image: linear-gradient(90deg, transparent 0, #000 6px, #000 calc(100% - 18px), transparent 100%);
}
.marquee-title:not(.is-scrolling) {
  -webkit-mask-image: none;
  mask-image: none;
}
.marquee-track {
  display: inline-flex;
  align-items: baseline;
  max-width: 100%;
  will-change: transform;
}
.marquee-text {
  display: inline-block;
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.is-scrolling .marquee-track {
  max-width: none;
  /* 先靜止 3 秒才開始跑（v2.8.2 定版參數） */
  animation: marquee-scroll var(--mq-duration, 6000ms) linear 3s infinite;
}
.is-scrolling .marquee-text {
  max-width: none;
  overflow: visible;
  text-overflow: clip;
  flex-shrink: 0;
}
.is-scrolling .marquee-text-clone {
  margin-left: var(--mq-gap, 48px);
}
/* 開頭停頓 → 勻速捲到第二份文字對齊起點 → 短停頓 → 循環 */
@keyframes marquee-scroll {
  0%,
  14% {
    transform: translate3d(0, 0, 0);
  }
  86%,
  100% {
    transform: translate3d(calc(var(--mq-distance, 0px) * -1), 0, 0);
  }
}
@media (prefers-reduced-motion: reduce) {
  .is-scrolling .marquee-track {
    animation: none;
  }
}
</style>
