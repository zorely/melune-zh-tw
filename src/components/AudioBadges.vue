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
    /** Show the honest spec text (e.g. "ALAC 24 Bit 96 kHz") next to the badges. */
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
     * Show the single full spec line ("E-AC-3 768 kbps 48 kHz" /
     * "ALAC 24 Bit 48 kHz") — for surfaces where this is the one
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
// its title-slot badge above, so the two never duplicate.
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
  /* Craft 參數：徽章圖標間距 5、文字 11 */
  gap: 5px;
  flex-wrap: wrap;
  pointer-events: none;
}
/* 購買標記與其他徽章同一套：單色文字、無框無底、跟隨表面文字色。 */
.audio-badge-purchase {
  display: inline-flex;
  align-items: center;
  color: inherit;
  opacity: 0.92;
  font-size: 11px;
  font-weight: 700;
  line-height: 1;
  white-space: nowrap;
}
.is-md .audio-badge-purchase {
  font-size: 13px;
}
.audio-badge-spec {
  font-size: 11px;
  font-weight: 600;
  color: inherit;
  opacity: 0.75;
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
}
</style>
