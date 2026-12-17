<script setup lang="ts">
/**
 * Self-drawn gold "HR" badge for 24-bit lossless tracks (v2.4 user request,
 * style referenced from Sony's HR mark: gold rounded square, HR letters).
 * Pure CSS text — no Sony (or any official) trademark artwork is copied,
 * downloaded, or bundled. Visibility is decided by the caller via
 * isHiResSpec (lossless codec + actual file bitDepth >= 24).
 */
import { computed } from 'vue';
import { useSettingsStore } from '@/stores/settings';

const props = withDefaults(
  defineProps<{ size?: 'sm' | 'md'; kind?: 'hr' | 'hifi' }>(),
  { size: 'sm', kind: 'hr' },
);
const settings = useSettingsStore();
// HIFI (16-bit lossless, v2.6.2) reads as a different tier from gold
// HR. v2.6.3 (user screenshot): always light blue with dark text —
// the silver fill was too close to HR's silver style. The style
// setting now only affects HR (gold/silver/outline).
const styleClass = computed(() =>
  props.kind === 'hifi' ? 'is-hifi' : `is-style-${settings.hrBadgeStyle}`,
);
const label = computed(() => (props.kind === 'hifi' ? 'HIFI' : 'HR'));
</script>

<template>
  <span
    class="hr-badge"
    :class="[`is-${size}`, styleClass]"
    :data-hr-badge="kind === 'hr' ? '' : undefined"
    :data-hifi-badge="kind === 'hifi' ? '' : undefined"
    role="img"
    :aria-label="kind === 'hifi' ? 'HIFI 16-bit lossless' : 'Hi-Res Audio HR'"
  >
    <span class="hr-badge-letters" aria-hidden="true">{{ label }}</span>
  </span>
</template>

<style scoped>
.hr-badge {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  line-height: 1;
  padding: 2.5px 5px 2px;
  border-radius: 4px;
  border: 1px solid rgba(96, 64, 0, 0.6);
  color: #241a02;
  background: linear-gradient(150deg, #f9e08a 0%, #e9c44c 38%, #c99612 72%, #a97a08 100%);
  box-shadow:
    0 1px 3px rgba(0, 0, 0, 0.35),
    inset 0 1px 0 rgba(255, 255, 255, 0.65),
    inset 0 0 0 1px rgba(255, 244, 190, 0.45);
  font-weight: 900;
  letter-spacing: 0.05em;
  pointer-events: none;
  user-select: none;
  white-space: nowrap;
}
.hr-badge-letters {
  font-size: 10px;
  transform: translateY(0.5px);
}
.is-md {
  padding: 4.5px 8px 4px;
  border-radius: 5px;
}
.is-md .hr-badge-letters {
  font-size: 14px;
}

.hr-badge.is-style-silver {
  border-color: rgba(70, 76, 88, 0.55);
  color: #1c2027;
  background: linear-gradient(150deg, #f4f6f9 0%, #d7dde6 38%, #a9b4c2 72%, #8793a3 100%);
  box-shadow:
    0 1px 3px rgba(0, 0, 0, 0.3),
    inset 0 1px 0 rgba(255, 255, 255, 0.8),
    inset 0 0 0 1px rgba(255, 255, 255, 0.4);
}
.hr-badge.is-style-outline {
  border-color: rgba(201, 150, 18, 0.85);
  color: #e9c44c;
  background: rgba(201, 150, 18, 0.12);
  box-shadow: none;
}
.hr-badge.is-hifi {
  border-color: rgba(56, 132, 199, 0.55);
  color: #0b2f4d;
  background: linear-gradient(150deg, #e3f2fd 0%, #bfe0f7 38%, #93c9f0 72%, #6fb1e6 100%);
  box-shadow:
    0 1px 3px rgba(0, 0, 0, 0.3),
    inset 0 1px 0 rgba(255, 255, 255, 0.75),
    inset 0 0 0 1px rgba(255, 255, 255, 0.35);
}
</style>
