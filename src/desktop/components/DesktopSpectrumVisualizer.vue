<script setup lang="ts">
import { computed } from 'vue';
import { usePlayerStore } from '@/stores/player';
import { mapSpectrumBandsToBars } from '@/utils/spectrumBars';

const props = withDefaults(
  defineProps<{
    variant?: 'stage' | 'dock';
    barCount?: number;
  }>(),
  {
    variant: 'stage',
    barCount: 16,
  },
);

const player = usePlayerStore();

const bars = computed<number[]>(() => {
  const count = Math.max(4, Math.min(32, props.barCount));
  if (!player.isPlaying) return Array(count).fill(0.08);
  // Real bins only (Rust engine 16 bands); no data rests at the floor —
  // never synthesise a fake wave and pass it off as the spectrum.
  return mapSpectrumBandsToBars(player.audioSpectrum, count);
});
</script>

<template>
  <div
    class="dt-spectrum flex items-end justify-center pointer-events-none select-none"
    :class="variant === 'dock' ? 'h-[14px] gap-[2px] px-1' : 'h-[26px] gap-[4px] w-full max-w-[320px]'"
    :data-desktop-spectrum="variant"
    aria-hidden="true"
  >
    <span
      v-for="(level, idx) in bars"
      :key="idx"
      class="dt-spectrum-bar rounded-full origin-bottom transition-transform duration-100 ease-out will-change-transform"
      :class="variant === 'dock' ? 'w-[2.5px] h-full' : 'flex-1 max-w-[8px] h-full'"
      :style="{
        transform: `scaleY(${level.toFixed(3)})`,
        background:
          variant === 'dock'
            ? 'var(--accent)'
            : 'linear-gradient(180deg, rgba(255, 255, 255, 0.94) 0%, var(--stage-accent, #7aa2ff) 100%)',
        opacity: variant === 'dock' ? (0.45 + level * 0.55).toFixed(2) : (0.36 + level * 0.64).toFixed(2),
      }"
    />
  </div>
</template>
