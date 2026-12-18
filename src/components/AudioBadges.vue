<script setup lang="ts">
import { computed } from 'vue';
import {
  atmosBadgeLabel,
  formatAudioSpecLabel,
  formatSpecLineLabel,
  hasAppleDigitalMasterEvidence,
  isHiResSpec,
  purchaseBadgeLabel,
  surroundSpecLabel,
  titleBadgeKind,
  type AtmosEvidenceLike,
  type AudioSpecLike,
  type PurchaseEvidenceLike,
} from '@/services/playback/hiResBadge';
import HrBadge from './HrBadge.vue';
import TitleMarkerBadges from './TitleMarkerBadges.vue';
import { songTitleMarkers } from '@/services/playback/hiResBadge';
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
    /** Suppress [E]/[C] marker badges (same screen shows them after the title). */
    hideMarkers?: boolean;
  }>(),
  {
    spec: null,
    song: null,
    showSpec: false,
    size: 'sm',
    hideHiRes: false,
    hideAtmos: false,
    specLine: false,
    hideMarkers: false,
  },
);

// Title-slot quality badge (v2.8.1): Apple Digital Master (explicit
// evidence) > HR (24-bit+ lossless) > HiFi (16-bit lossless) > AAC.
// hideHiRes suppresses the whole slot when the same screen already
// shows it after the title.
const isHiRes = computed(() => isHiResSpec(props.spec));
const qualityKind = computed(() =>
  props.hideHiRes ? null : titleBadgeKind(props.spec, props.song),
);
// Purchase text only for a plain iTunes purchase; ADM is carried by
// its outline badge above, so the two never duplicate.
const purchaseLabel = computed(() =>
  hasAppleDigitalMasterEvidence(props.song) ? null : purchaseBadgeLabel(props.song),
);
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
const markers = computed(() => songTitleMarkers(props.song));
const hasAny = computed(
  () =>
    (!props.hideMarkers && (markers.value.explicit || markers.value.clean)) ||
    Boolean(qualityKind.value) ||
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
    <HrBadge
      v-if="qualityKind"
      :size="size"
      :kind="qualityKind"
      :data-hires-badge="qualityKind === 'hr' ? '' : undefined"
    />
    <TitleMarkerBadges v-if="!hideMarkers" :song="song" :size="size" />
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
/* Self-drawn purchase badge (text only, no Apple trademark artwork):
   dark fill + thin outline, same family as the title-slot badges. */
.audio-badge-purchase {
  display: inline-flex;
  align-items: center;
  padding: 3px 7px;
  border-radius: 4px;
  border: 1px solid rgba(255, 255, 255, 0.55);
  background: rgba(10, 10, 14, 0.72);
  color: #fff;
  font-size: 10px;
  font-weight: 600;
  line-height: 1.2;
  box-shadow: 0 1px 3px rgba(0, 0, 0, 0.28);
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
