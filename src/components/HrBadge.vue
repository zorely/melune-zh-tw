<script setup lang="ts">
/**
 * Self-drawn quality badge for the title slot (v2.8.1 outline style):
 * dark translucent fill with a thin coloured outline — HR gold,
 * HiFi cyan, AAC neutral silver, Apple Digital Master white.
 * Pure CSS text — no official trademark artwork is copied, downloaded,
 * or bundled. Visibility is decided by the caller via titleBadgeKind /
 * isHiResSpec / isHiFiSpec (actual file spec + explicit ADM evidence).
 */
import { computed } from 'vue';
import { useSettingsStore } from '@/stores/settings';

export type QualityBadgeKind = 'hr' | 'hifi' | 'aac' | 'adm' | 'master' | 'explicit' | 'clean';

const props = withDefaults(
  defineProps<{ size?: 'sm' | 'md'; kind?: QualityBadgeKind }>(),
  { size: 'sm', kind: 'hr' },
);
const settings = useSettingsStore();
// HR keeps the user's style setting (gold / silver / outline), all in
// the same dark-fill thin-outline family; other kinds have fixed hues.
const styleClass = computed(() =>
  props.kind === 'hr' ? `is-hr is-style-${settings.hrBadgeStyle}` : `is-${props.kind}`,
);
const label = computed(() => {
  if (props.kind === 'hifi') return 'HiFi';
  if (props.kind === 'aac') return 'AAC';
  if (props.kind === 'adm') return 'Apple Digital Master';
  if (props.kind === 'master') return 'Apple Master';
  if (props.kind === 'explicit') return 'Explicit';
  if (props.kind === 'clean') return 'Clean';
  return 'HR';
});
const ariaLabel = computed(() => {
  if (props.kind === 'hifi') return 'HiFi 16-bit lossless';
  if (props.kind === 'aac') return 'AAC';
  if (props.kind === 'adm') return 'Apple Digital Master';
  if (props.kind === 'master') return 'Apple Master';
  if (props.kind === 'explicit') return 'Explicit';
  if (props.kind === 'clean') return 'Clean';
  return 'Hi-Res Audio HR';
});
</script>

<template>
  <span
    class="hr-badge"
    :class="[`is-${size}`, styleClass]"
    :data-hr-badge="kind === 'hr' ? '' : undefined"
    :data-hifi-badge="kind === 'hifi' ? '' : undefined"
    :data-aac-badge="kind === 'aac' ? '' : undefined"
    :data-adm-badge="kind === 'adm' ? '' : undefined"
    :data-master-badge="kind === 'master' ? '' : undefined"
    :data-explicit-badge="kind === 'explicit' ? '' : undefined"
    :data-clean-badge="kind === 'clean' ? '' : undefined"
    role="img"
    :aria-label="ariaLabel"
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
  padding: 3px 6px;
  border-radius: 4px;
  border: 1px solid rgba(233, 196, 76, 0.85);
  color: #e9c44c;
  background: rgba(18, 14, 4, 0.72);
  box-shadow: 0 1px 3px rgba(0, 0, 0, 0.28);
  font-weight: 800;
  letter-spacing: 0.04em;
  pointer-events: none;
  user-select: none;
  white-space: nowrap;
}
.hr-badge-letters {
  font-size: 10px;
}
.is-md {
  padding: 4.5px 8px;
  border-radius: 5px;
}
.is-md .hr-badge-letters {
  font-size: 13px;
}

.hr-badge.is-style-silver {
  border-color: rgba(203, 213, 225, 0.8);
  color: #e2e8f0;
  background: rgba(15, 18, 24, 0.72);
}
.hr-badge.is-style-outline {
  border-color: rgba(233, 196, 76, 0.9);
  color: #e9c44c;
  background: transparent;
  box-shadow: none;
}
.hr-badge.is-hifi {
  border-color: rgba(56, 189, 248, 0.85);
  color: #7dd3fc;
  background: rgba(4, 20, 32, 0.72);
}
.hr-badge.is-aac {
  border-color: rgba(226, 232, 240, 0.55);
  color: #e5e7eb;
  background: rgba(17, 19, 24, 0.72);
  letter-spacing: 0.08em;
}
.hr-badge.is-master {
  border-color: rgba(255, 255, 255, 0.85);
  color: #ffffff;
  background: rgba(0, 0, 0, 0.78);
  font-weight: 700;
  letter-spacing: 0.02em;
}
.hr-badge.is-master .hr-badge-letters {
  font-size: 9px;
}
.is-md.hr-badge.is-master .hr-badge-letters {
  font-size: 11px;
}
.hr-badge.is-explicit {
  border-color: rgba(253, 164, 175, 0.6);
  color: #fda4af;
  background: rgba(32, 8, 14, 0.72);
  font-weight: 700;
}
.hr-badge.is-explicit .hr-badge-letters {
  font-size: 9px;
}
.hr-badge.is-clean {
  border-color: rgba(134, 239, 172, 0.55);
  color: #86efac;
  background: rgba(6, 26, 14, 0.72);
  font-weight: 700;
}
.hr-badge.is-clean .hr-badge-letters {
  font-size: 9px;
}
.hr-badge.is-adm {
  border-color: rgba(255, 255, 255, 0.85);
  color: #ffffff;
  background: rgba(0, 0, 0, 0.78);
  font-weight: 700;
  letter-spacing: 0.02em;
}
.hr-badge.is-adm .hr-badge-letters {
  font-size: 9px;
}
.is-md.hr-badge.is-adm .hr-badge-letters {
  font-size: 11px;
}
</style>
