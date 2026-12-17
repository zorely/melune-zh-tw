<script setup lang="ts">
import { computed } from 'vue';
import {
  atmosBadgeLabel,
  formatAudioSpecLabel,
  formatSpecLineLabel,
  isHiFiSpec,
  isHiResSpec,
  purchaseBadgeLabel,
  surroundSpecLabel,
  type AtmosEvidenceLike,
  type AudioSpecLike,
  type PurchaseEvidenceLike,
} from '@/services/playback/hiResBadge';
import HrBadge from './HrBadge.vue';
import DolbyAtmosBadge from './DolbyAtmosBadge.vue';

const props = withDefaults(
  defineProps<{
    spec?: AudioSpecLike | null;
    song?: (PurchaseEvidenceLike & AtmosEvidenceLike) | null;
    /** Show the honest spec text (e.g. "24-bit / 96 kHz · ALAC") next to the badges. */
    showSpec?: boolean;
    size?: 'sm' | 'md';
    /**
     * Suppress the HR badge here because the same screen already shows it
     * elsewhere (now-playing quality pill). Spec text / other badges stay.
     */
    hideHiRes?: boolean;
    /** Suppress the Dolby Atmos badge (same screen shows it elsewhere). */
    hideAtmos?: boolean;
    /**
     * Show the single full spec line ("E-AC-3 · 48 kHz · 768 kbps" /
     * "24-bit / 48 kHz · ALAC") — for surfaces where this is the one
     * place the spec appears (landscape deck). Supersedes showSpec.
     */
    specLine?: boolean;
  }>(),
  {
    spec: null,
    song: null,
    showSpec: false,
    size: 'sm',
    hideHiRes: false,
    hideAtmos: false,
    specLine: false,
  },
);

// HR badge (v2.4): lossless + actual file bitDepth >= 24 only; 16-bit and
// lossy codecs never show it. Replaces the old gold "Hi-Res" text badge.
const isHiRes = computed(() => isHiResSpec(props.spec));
const showHiRes = computed(() => isHiRes.value && !props.hideHiRes);
// HIFI (16-bit lossless) shares the HR slot; hideHiRes suppresses both
// quality badges when the same screen shows one after the title.
const showHiFi = computed(() => isHiFiSpec(props.spec) && !props.hideHiRes);
const purchaseLabel = computed(() => purchaseBadgeLabel(props.song));
const atmosLabel = computed(() => (props.hideAtmos ? null : atmosBadgeLabel(props.song, props.spec)));
// v2.6.1: no "E-AC-3 JOC" text beside the Atmos badge (the badge says
// it). Surround codec text only when there is no Atmos badge to carry it.
const surroundLabel = computed(() =>
  props.showSpec && !props.specLine && !atmosLabel.value
    ? surroundSpecLabel(props.song, props.spec)
    : '',
);
const specLabel = computed(() =>
  props.specLine
    ? formatSpecLineLabel(props.spec)
    : props.showSpec && isHiRes.value
      ? formatAudioSpecLabel(props.spec)
      : '',
);
const hasAny = computed(
  () =>
    showHiRes.value ||
    showHiFi.value ||
    Boolean(specLabel.value) ||
    Boolean(purchaseLabel.value) ||
    Boolean(atmosLabel.value) ||
    Boolean(surroundLabel.value),
);
</script>

<template>
  <span v-if="hasAny" class="audio-badges" :class="`is-${size}`" data-audio-badges>
    <span v-if="purchaseLabel" class="audio-badge-purchase" data-purchase-badge>{{ purchaseLabel }}</span>
    <DolbyAtmosBadge v-if="atmosLabel" :size="size" data-atmos-badge />
    <span v-if="surroundLabel" class="audio-badge-spec">{{ surroundLabel }}</span>
    <span v-if="specLabel" class="audio-badge-spec">{{ specLabel }}</span>
    <HrBadge v-if="showHiRes" :size="size" data-hires-badge />
    <HrBadge v-else-if="showHiFi" :size="size" kind="hifi" />
  </span>
</template>

<style scoped>
.audio-badges {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  pointer-events: none;
}
/* Self-drawn black purchase badge (text only, no Apple trademark artwork). */
.audio-badge-purchase {
  display: inline-flex;
  align-items: center;
  padding: 3px 7px;
  border-radius: 4px;
  background: #000;
  color: #fff;
  font-size: 10px;
  font-weight: 600;
  line-height: 1.2;
  box-shadow: 0 1px 4px rgba(0, 0, 0, 0.35);
  white-space: nowrap;
}
.is-md .audio-badge-purchase {
  padding: 5px 9px;
  font-size: 12px;
  border-radius: 5px;
}
.audio-badge-spec {
  font-size: 11px;
  font-weight: 600;
  color: inherit;
  opacity: 0.75;
  white-space: nowrap;
}
</style>
