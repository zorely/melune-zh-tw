<script setup lang="ts">
import { computed } from 'vue';
import {
  atmosBadgeLabel,
  formatAudioSpecLabel,
  isHiResSpec,
  purchaseBadgeLabel,
  surroundSpecLabel,
  type AtmosEvidenceLike,
  type AudioSpecLike,
  type PurchaseEvidenceLike,
} from '@/services/playback/hiResBadge';

const props = withDefaults(
  defineProps<{
    spec?: AudioSpecLike | null;
    song?: (PurchaseEvidenceLike & AtmosEvidenceLike) | null;
    /** Show the honest spec text (e.g. "24-bit / 96 kHz · ALAC") next to the badges. */
    showSpec?: boolean;
    size?: 'sm' | 'md';
  }>(),
  { spec: null, song: null, showSpec: false, size: 'sm' },
);

const showHiRes = computed(() => isHiResSpec(props.spec));
const purchaseLabel = computed(() => purchaseBadgeLabel(props.song));
const atmosLabel = computed(() => atmosBadgeLabel(props.song));
const surroundLabel = computed(() =>
  props.showSpec || atmosLabel.value ? surroundSpecLabel(props.song, props.spec) : '',
);
const specLabel = computed(() => (props.showSpec && showHiRes.value ? formatAudioSpecLabel(props.spec) : ''));
const hasAny = computed(
  () => showHiRes.value || Boolean(purchaseLabel.value) || Boolean(atmosLabel.value) || Boolean(surroundLabel.value),
);
</script>

<template>
  <span v-if="hasAny" class="audio-badges" :class="`is-${size}`" data-audio-badges>
    <span v-if="showHiRes" class="audio-badge-hires" data-hires-badge>
      <span class="audio-badge-hires-main">Hi-Res</span>
      <span class="audio-badge-hires-sub">AUDIO</span>
    </span>
    <span v-if="purchaseLabel" class="audio-badge-purchase" data-purchase-badge>{{ purchaseLabel }}</span>
    <span v-if="atmosLabel" class="audio-badge-atmos" data-atmos-badge>{{ atmosLabel }}</span>
    <span v-if="surroundLabel" class="audio-badge-spec">{{ surroundLabel }}</span>
    <span v-if="specLabel" class="audio-badge-spec">{{ specLabel }}</span>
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
/* Self-drawn gold Hi-Res badge (text only, no official trademark artwork). */
.audio-badge-hires {
  display: inline-flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  line-height: 1;
  padding: 3px 7px 2px;
  border-radius: 4px;
  color: #1a1405;
  background: linear-gradient(135deg, #f6d365 0%, #d4af37 45%, #b8860b 100%);
  box-shadow: 0 1px 4px rgba(0, 0, 0, 0.35), inset 0 1px 0 rgba(255, 255, 255, 0.55);
  font-weight: 800;
  letter-spacing: 0.02em;
}
.audio-badge-hires-main {
  font-size: 11px;
  font-style: italic;
}
.audio-badge-hires-sub {
  font-size: 6.5px;
  letter-spacing: 0.32em;
  margin-top: 1px;
}
.is-md .audio-badge-hires {
  padding: 5px 10px 4px;
  border-radius: 5px;
}
.is-md .audio-badge-hires-main {
  font-size: 15px;
}
.is-md .audio-badge-hires-sub {
  font-size: 8px;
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
/* Self-drawn Dolby Atmos text badge (no official trademark artwork). */
.audio-badge-atmos {
  display: inline-flex;
  align-items: center;
  padding: 3px 7px;
  border-radius: 4px;
  background: linear-gradient(135deg, #1b1b22, #000);
  color: #fff;
  border: 1px solid rgba(255, 255, 255, 0.35);
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.04em;
  line-height: 1.2;
  box-shadow: 0 1px 4px rgba(0, 0, 0, 0.35);
  white-space: nowrap;
}
.is-md .audio-badge-atmos {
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
