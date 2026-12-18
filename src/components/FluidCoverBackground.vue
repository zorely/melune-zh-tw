<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue';
import type { CoverPalette } from '@/types/music';
import { adjustFluidColors, type ResolvedFluidTheme } from '@/utils/playerUi';

type FluidQuad = [string, string, string, string];

const DEFAULT_QUAD: FluidQuad = ['#233b86', '#192458', '#0e1638', '#241948'];

const props = withDefaults(
  defineProps<{
    active?: boolean;
    colors?: FluidQuad;
    palette?: CoverPalette;
    staticMode?: boolean;
    /** v2.8.1 流光主題：淺色粉彩 / 深色沉穩（預設深色，維持既有外觀）。 */
    theme?: ResolvedFluidTheme;
    /** 動態流光開關；關閉時走靜態漸層（同色票、無漂移）。 */
    animated?: boolean;
  }>(),
  { theme: 'dark', animated: true },
);

const rawColors = computed<FluidQuad>(() => {
  if (Array.isArray(props.colors) && props.colors.length === 4) {
    return props.colors;
  }
  if (Array.isArray(props.palette?.fluidColors) && props.palette.fluidColors.length === 4) {
    return props.palette.fluidColors;
  }
  return DEFAULT_QUAD;
});

// 主題調整只改明暗、保留封面色相；切換主題時雙層交叉淡入不跳色。
const targetColors = computed<FluidQuad>(
  () => adjustFluidColors(rawColors.value, props.theme) as FluidQuad,
);
const baseColor = computed(() => (props.theme === 'light' ? '#e9ebf4' : '#0b0b0e'));

const staticBgStyle = computed(() => {
  const c = targetColors.value;
  return {
    background: [
      `radial-gradient(circle at 22% 20%, ${c[0]} 0%, transparent 56%)`,
      `radial-gradient(circle at 82% 26%, ${c[1]} 0%, transparent 54%)`,
      `radial-gradient(circle at 26% 84%, ${c[2]} 0%, transparent 58%)`,
      `radial-gradient(circle at 80% 82%, ${c[3]} 0%, transparent 54%)`,
      baseColor.value,
    ].join(', '),
  };
});

const docVisible = ref(typeof document === 'undefined' ? true : !document.hidden);

// v2.5 degradation: reduced-motion or a low, discharging battery turns
// the flowing orbs into the static mesh (same colours, no animation).
const prefersReducedMotion = ref(false);
const batterySaver = ref(false);
const effectiveStatic = computed(
  () =>
    props.staticMode || !props.animated || prefersReducedMotion.value || batterySaver.value,
);
let reducedMotionQuery: MediaQueryList | null = null;
function onReducedMotionChange() {
  prefersReducedMotion.value = Boolean(reducedMotionQuery?.matches);
}

// Dual-buffer crossfading palette layers (A / B) so track changes NEVER hard-snap
// CSS variables inside radial-gradient() — works smoothly even on Android 8-11 Chrome 80+!
const layerAColors = ref<FluidQuad>([...targetColors.value] as FluidQuad);
const layerBColors = ref<FluidQuad>([...targetColors.value] as FluidQuad);
const activeSlot = ref<'a' | 'b'>('a');
let swapRaf = 0;

function quadKey(q?: FluidQuad): string {
  return (q || DEFAULT_QUAD).join('|');
}

watch(
  targetColors,
  (next) => {
    const incoming: FluidQuad = [...next] as FluidQuad;
    const currentVisible = activeSlot.value === 'a' ? layerAColors.value : layerBColors.value;
    if (quadKey(incoming) === quadKey(currentVisible)) return;

    if (swapRaf) cancelAnimationFrame(swapRaf);

    if (activeSlot.value === 'a') {
      layerBColors.value = incoming;
      swapRaf = requestAnimationFrame(() => {
        swapRaf = 0;
        activeSlot.value = 'b';
      });
    } else {
      layerAColors.value = incoming;
      swapRaf = requestAnimationFrame(() => {
        swapRaf = 0;
        activeSlot.value = 'a';
      });
    }
  },
  { immediate: true, deep: true },
);

function onVisibility() {
  docVisible.value = !document.hidden;
}

onMounted(() => {
  document.addEventListener('visibilitychange', onVisibility);
  if (typeof window !== 'undefined' && window.matchMedia) {
    reducedMotionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
    onReducedMotionChange();
    reducedMotionQuery.addEventListener?.('change', onReducedMotionChange);
  }
  const nav = typeof navigator !== 'undefined' ? (navigator as any) : null;
  if (nav?.getBattery) {
    void nav
      .getBattery()
      .then((battery: any) => {
        const update = () => {
          batterySaver.value = !battery.charging && battery.level <= 0.2;
        };
        update();
        battery.addEventListener?.('levelchange', update);
        battery.addEventListener?.('chargingchange', update);
      })
      .catch(() => {});
  }
});
onUnmounted(() => {
  document.removeEventListener('visibilitychange', onVisibility);
  reducedMotionQuery?.removeEventListener?.('change', onReducedMotionChange);
  if (swapRaf) cancelAnimationFrame(swapRaf);
});
</script>

<template>
  <!-- Ultra-lightweight single-layer static mesh for landscape 3D/Studio (saves ~340MB GPU tiles!) -->
  <div v-if="effectiveStatic" class="fluid-static-bg" :class="`is-theme-${theme}`" :style="staticBgStyle" aria-hidden="true" data-fluid-static>
    <div class="fluid-scrim" />
  </div>

  <div v-else class="fluid-bg" :class="[{ paused: !active || !docVisible }, `is-theme-${theme}`]" aria-hidden="true">
    <!-- Buffer Layer A -->
    <div class="fluid-layer" :class="{ 'is-front': activeSlot === 'a' }">
      <div
        class="fluid-base"
        :style="{ background: `radial-gradient(circle at 20% 20%, ${layerAColors[0]}, ${baseColor} 78%)` }"
      />
      <div
        class="orb orb-1"
        :style="{ background: `radial-gradient(circle at center, ${layerAColors[0]} 0%, transparent 66%)` }"
      />
      <div
        class="orb orb-2"
        :style="{ background: `radial-gradient(circle at center, ${layerAColors[1]} 0%, transparent 66%)` }"
      />
      <div
        class="orb orb-3"
        :style="{ background: `radial-gradient(circle at center, ${layerAColors[2]} 0%, transparent 68%)` }"
      />
      <div
        class="orb orb-4"
        :style="{ background: `radial-gradient(circle at center, ${layerAColors[3]} 0%, transparent 66%)` }"
      />
    </div>

    <!-- Buffer Layer B -->
    <div class="fluid-layer" :class="{ 'is-front': activeSlot === 'b' }">
      <div
        class="fluid-base"
        :style="{ background: `radial-gradient(circle at 20% 20%, ${layerBColors[0]}, ${baseColor} 78%)` }"
      />
      <div
        class="orb orb-1"
        :style="{ background: `radial-gradient(circle at center, ${layerBColors[0]} 0%, transparent 66%)` }"
      />
      <div
        class="orb orb-2"
        :style="{ background: `radial-gradient(circle at center, ${layerBColors[1]} 0%, transparent 66%)` }"
      />
      <div
        class="orb orb-3"
        :style="{ background: `radial-gradient(circle at center, ${layerBColors[2]} 0%, transparent 68%)` }"
      />
      <div
        class="orb orb-4"
        :style="{ background: `radial-gradient(circle at center, ${layerBColors[3]} 0%, transparent 66%)` }"
      />
    </div>

    <div class="fluid-scrim" />
  </div>
</template>

<style scoped>
.fluid-static-bg {
  position: absolute;
  top: 0;
  right: 0;
  bottom: 0;
  left: 0;
  overflow: hidden;
  background: #0d0d10;
  z-index: 0;
}

.fluid-bg {
  position: absolute;
  top: 0;
  right: 0;
  bottom: 0;
  left: 0;
  overflow: hidden;
  background: #0d0d10;
  z-index: 0;
  contain: strict;
}

.fluid-layer {
  position: absolute;
  top: 0;
  right: 0;
  bottom: 0;
  left: 0;
  opacity: 0;
  z-index: 1;
  transition: opacity 780ms ease;
}

.fluid-layer.is-front {
  opacity: 1;
  z-index: 2;
}

.fluid-base {
  position: absolute;
  top: 0;
  right: 0;
  bottom: 0;
  left: 0;
}

/* Soft GPU-only radial glow orbs: ZERO live filter:blur(56px) stalls while maintaining dreamy depth! */
.orb {
  position: absolute;
  border-radius: 50%;
  opacity: 0.78;
  will-change: transform;
  backface-visibility: hidden;
}

.orb-1 {
  width: 118vmin;
  height: 118vmin;
  top: -32%;
  left: -34%;
  animation: drift-a 20s ease-in-out infinite alternate;
}

.orb-2 {
  width: 112vmin;
  height: 112vmin;
  top: 12%;
  right: -40%;
  animation: drift-b 24s ease-in-out infinite alternate;
}

.orb-3 {
  width: 124vmin;
  height: 124vmin;
  bottom: -36%;
  left: -26%;
  animation: drift-c 27s ease-in-out infinite alternate;
}

.orb-4 {
  width: 102vmin;
  height: 102vmin;
  bottom: -6%;
  right: -28%;
  animation: drift-d 22s ease-in-out infinite alternate;
}

.fluid-bg.is-theme-light,
.fluid-static-bg.is-theme-light {
  background: #e9ebf4;
}
/* 淺色流光：上半部保持明亮，底部仍壓暗保白色文字可讀 */
.is-theme-light .fluid-scrim {
  background: linear-gradient(
    180deg,
    rgba(255, 255, 255, 0.18) 0%,
    rgba(30, 32, 48, 0.08) 42%,
    rgba(10, 12, 20, 0.52) 78%,
    rgba(10, 12, 20, 0.72) 100%
  );
}
.is-theme-light .orb {
  opacity: 0.9;
}

.fluid-scrim {
  position: absolute;
  top: 0;
  right: 0;
  bottom: 0;
  left: 0;
  z-index: 3;
  background: linear-gradient(
    180deg,
    rgba(0, 0, 0, 0.24) 0%,
    rgba(0, 0, 0, 0.14) 45%,
    rgba(0, 0, 0, 0.38) 100%
  );
}

@media (prefers-reduced-motion: reduce) {
  .orb {
    animation: none;
  }
}

/* Keep GPU layers intact while paused so opening sheets over NowPlaying never triggers a texture-teardown flash */
.fluid-bg.paused .orb {
  animation-play-state: paused;
}

.fluid-layer:not(.is-front) .orb {
  animation-play-state: paused;
  will-change: auto;
}

@keyframes drift-a {
  0% { transform: translate3d(0, 0, 0) scale(1); }
  100% { transform: translate3d(14%, 11%, 0) scale(1.14); }
}
@keyframes drift-b {
  0% { transform: translate3d(0, 0, 0) scale(1.04); }
  100% { transform: translate3d(-15%, -10%, 0) scale(0.94); }
}
@keyframes drift-c {
  0% { transform: translate3d(0, 0, 0) scale(1); }
  100% { transform: translate3d(12%, -12%, 0) scale(1.12); }
}
@keyframes drift-d {
  0% { transform: translate3d(0, 0, 0) scale(0.96); }
  100% { transform: translate3d(-12%, 11%, 0) scale(1.12); }
}
</style>
