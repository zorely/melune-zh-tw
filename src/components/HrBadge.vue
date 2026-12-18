<script setup lang="ts">
/**
 * 品質／標記徽章（v2.8.2 Apple 式呈現）：單色標誌加文字、無描邊框、
 * 無底色，顏色跟隨所在表面的文字色（currentColor），深淺背景都可讀；
 * 封面上的表面由容器給白色並加投影。標誌皆自繪（波形／果形輪廓），
 * 不複製任何官方商標素材。顯示與否由呼叫端依實際規格判定，
 * 本元件只負責呈現。
 */
import { computed } from 'vue';
import { useSettingsStore } from '@/stores/settings';

export type QualityBadgeKind =
  | 'hr'
  | 'hifi'
  | 'aac'
  | 'adm'
  | 'master'
  | 'lossless'
  | 'explicit'
  | 'clean';

const props = withDefaults(
  defineProps<{ size?: 'sm' | 'md'; kind?: QualityBadgeKind }>(),
  { size: 'sm', kind: 'hr' },
);
const settings = useSettingsStore();
// HR 保留使用者樣式設定：金（低彩度金）／銀（次要文字色）／描邊
// （跟隨文字色）；其餘種類一律單色，與 Dolby 徽章成一套。
const styleClass = computed(() =>
  props.kind === 'hr' ? `is-hr is-style-${settings.hrBadgeStyle}` : `is-${props.kind}`,
);
const label = computed(() => {
  if (props.kind === 'hifi') return 'HiFi';
  if (props.kind === 'aac') return 'AAC';
  if (props.kind === 'adm') return 'Apple Digital Master';
  if (props.kind === 'master') return 'Apple Master';
  if (props.kind === 'lossless') return '保真壓縮';
  if (props.kind === 'explicit') return 'Explicit';
  if (props.kind === 'clean') return 'Clean';
  return 'HR';
});
const ariaLabel = computed(() => {
  if (props.kind === 'hifi') return 'HiFi 16-bit lossless';
  if (props.kind === 'aac') return 'AAC';
  if (props.kind === 'adm') return 'Apple Digital Master';
  if (props.kind === 'master') return 'Apple Master';
  if (props.kind === 'lossless') return '保真壓縮 Lossless';
  if (props.kind === 'explicit') return 'Explicit';
  if (props.kind === 'clean') return 'Clean';
  return 'Hi-Res Audio HR';
});
// 波形標誌：HR / HiFi / 保真壓縮共用（Apple Lossless 式呈現）。
const showWaveform = computed(
  () => props.kind === 'hr' || props.kind === 'hifi' || props.kind === 'lossless',
);
// 果形標誌：Apple Digital Master / Apple Master。
const showFruitMark = computed(() => props.kind === 'adm' || props.kind === 'master');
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
    :data-lossless-badge="kind === 'lossless' ? '' : undefined"
    :data-explicit-badge="kind === 'explicit' ? '' : undefined"
    :data-clean-badge="kind === 'clean' ? '' : undefined"
    role="img"
    :aria-label="ariaLabel"
  >
    <svg
      v-if="showWaveform"
      class="hr-badge-mark"
      viewBox="0 0 18 12"
      fill="currentColor"
      aria-hidden="true"
      data-badge-waveform-mark
    >
      <rect x="0" y="4" width="2.2" height="4" rx="1.1" />
      <rect x="3.9" y="1.6" width="2.2" height="8.8" rx="1.1" />
      <rect x="7.8" y="0" width="2.2" height="12" rx="1.1" />
      <rect x="11.7" y="2.6" width="2.2" height="6.8" rx="1.1" />
      <rect x="15.6" y="4.6" width="2.2" height="2.8" rx="1.1" />
    </svg>
    <svg
      v-else-if="showFruitMark"
      class="hr-badge-mark is-fruit"
      viewBox="0 0 14 16"
      fill="currentColor"
      aria-hidden="true"
      data-badge-fruit-mark
    >
      <path
        d="M7.6 2.1c.2-1.2 1-2 2.2-2.1.1 1.2-.7 2.1-2.2 2.1zM7 4.6c.7-.7 1.7-1 2.7-.7 1.6.5 2.6 2 2.4 3.8-.2 2.4-1.9 6.2-3.4 6.2-.6 0-.9-.3-1.7-.3s-1.1.3-1.7.3c-1.5 0-3.2-3.8-3.4-6.2C1.7 5.9 2.7 4.4 4.3 3.9c1-.3 2 0 2.7.7z"
      />
    </svg>
    <span class="hr-badge-letters" aria-hidden="true">{{ label }}</span>
  </span>
</template>

<style scoped>
/* 一套視覺：同字級、同基線、單色（currentColor）、無框無底。 */
.hr-badge {
  display: inline-flex;
  align-items: center;
  gap: 3.5px;
  flex-shrink: 0;
  line-height: 1;
  color: inherit;
  opacity: 0.92;
  font-weight: 700;
  letter-spacing: 0.02em;
  pointer-events: none;
  user-select: none;
  white-space: nowrap;
  vertical-align: baseline;
}
.hr-badge-mark {
  height: 9px;
  width: auto;
  flex-shrink: 0;
}
.hr-badge-mark.is-fruit {
  height: 11px;
}
.hr-badge-letters {
  /* Craft 參數：徽章文字 11 */
  font-size: 11px;
}
.is-md {
  gap: 4.5px;
}
.is-md .hr-badge-mark {
  /* Craft 參數：徽章圖標 16 */
  height: 16px;
}
.is-md .hr-badge-mark.is-fruit {
  height: 13px;
}
.is-md .hr-badge-letters {
  font-size: 13px;
}

/* HR 使用者樣式：金＝低彩度金、銀＝次要色、描邊＝跟隨文字色。 */
.hr-badge.is-style-gold {
  color: #b8912a;
  opacity: 1;
}
.hr-badge.is-style-silver {
  opacity: 0.72;
}
.hr-badge.is-style-outline {
  opacity: 0.92;
}
.hr-badge.is-aac {
  letter-spacing: 0.06em;
}
.hr-badge.is-explicit,
.hr-badge.is-clean {
  opacity: 0.78;
}
.hr-badge.is-explicit .hr-badge-letters,
.hr-badge.is-clean .hr-badge-letters {
  font-size: 9.5px;
}
.is-md.hr-badge.is-explicit .hr-badge-letters,
.is-md.hr-badge.is-clean .hr-badge-letters {
  font-size: 11.5px;
}
</style>
