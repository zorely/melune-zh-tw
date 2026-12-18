<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { Icon } from '@iconify/vue';
import iconRefresh from '@iconify/icons-tabler/refresh';
import { useI18n } from '@/i18n';
import { motionCoverNative, type MotionCoverState } from '@/native/echoSystem';
import { usePlayerStore } from '@/stores/player';
import { useSettingsStore } from '@/stores/settings';

/**
 * Motion-cover diagnostics in Settings (v2.8.1): the same native
 * getState snapshot the signal-path panel shows, but where users can
 * actually find it — right under the motion-cover toggle. Answers, in
 * order: is the feature on, was a video file found for the current
 * track (name / format / size), is it playing, where is it shown, and
 * what error stopped it if it is not.
 */
const props = withDefaults(defineProps<{ active?: boolean }>(), { active: true });

const { t } = useI18n();
const player = usePlayerStore();
const settings = useSettingsStore();

const state = ref<MotionCoverState | null>(null);
const supported = motionCoverNative.isSupported();
let refreshTimer: ReturnType<typeof setInterval> | null = null;

async function refresh() {
  state.value = await motionCoverNative.getState();
}

function startPolling() {
  stopPolling();
  void refresh();
  // The overlay state changes as surfaces come and go; a slow poll
  // while Settings is open keeps the readout honest without a tap.
  refreshTimer = setInterval(() => void refresh(), 2000);
}
function stopPolling() {
  if (refreshTimer) clearInterval(refreshTimer);
  refreshTimer = null;
}

watch(
  () => props.active,
  (active) => (active ? startPolling() : stopPolling()),
  { immediate: true },
);
onMounted(() => {
  if (props.active) startPolling();
});
onBeforeUnmount(stopPolling);

const songMotionCover = computed(() => String(player.currentSong?.motionCover || '').trim());
const found = computed(() => Boolean(songMotionCover.value || state.value?.hasVideo));

const fileText = computed(() => {
  if (!player.currentSong) return t('settings.motionCoverDiagNoSong');
  if (!found.value) return t('audioV26.motionCoverNone');
  const st = state.value;
  const name =
    st?.fileName || decodeURIComponent(songMotionCover.value.split('/').pop() || '') || '—';
  const parts = [name];
  if (st?.sizeBytes && st.sizeBytes > 0) {
    parts.push(`${(st.sizeBytes / 1048576).toFixed(1)} MB`);
  }
  return parts.join(' · ');
});

const formatText = computed(() => {
  const st = state.value;
  if (!st) return '—';
  const parts: string[] = [];
  const codec = (st.videoCodecs || st.videoMime || '').replace('video/', '');
  if (codec) parts.push(codec);
  if (st.videoWidth && st.videoHeight) parts.push(`${st.videoWidth}×${st.videoHeight}`);
  if (st.srcScheme) parts.push(st.srcScheme);
  return parts.length ? parts.join(' · ') : '—';
});

const playbackText = computed(() => {
  if (!settings.motionCoverEnabled) return t('audioV26.motionCoverDisabled');
  const st = state.value;
  if (!found.value) return t('audioV26.motionCoverNone');
  if (st?.failed || st?.error) return t('audioV26.motionCoverError');
  if (st?.isPlaying) return t('audioV26.motionCoverPlaying');
  if (st?.playbackState === 2) return t('audioV26.motionCoverBuffering');
  return t('audioV26.motionCoverPaused');
});

const regionText = computed(() => {
  const st = state.value;
  if (!st?.hasVideo) return '—';
  const region = st.backdrop
    ? t('audioV26.motionCoverRegionFullscreen')
    : typeof window !== 'undefined' && window.innerWidth > window.innerHeight
      ? t('audioV26.motionCoverRegionLandscape')
      : t('audioV26.motionCoverRegionCover');
  const rect =
    st.rectWidth && st.rectHeight
      ? ` ${Math.round(st.rectWidth)}×${Math.round(st.rectHeight)}`
      : '';
  const overlay = st.overlayVisible ? '' : ` · ${t('audioV26.motionCoverPaused')}`;
  return `${region}${rect}${overlay}`;
});

const errorText = computed(() => state.value?.error?.trim() || '—');

const rows = computed(() => [
  {
    label: t('settings.motionCoverDiagEnabled'),
    value: settings.motionCoverEnabled
      ? t('settings.motionCoverDiagOn')
      : t('settings.motionCoverDiagOff'),
  },
  { label: t('settings.motionCoverDiagFound'), value: fileText.value },
  { label: t('settings.motionCoverDiagFormat'), value: formatText.value },
  { label: t('settings.motionCoverDiagState'), value: playbackText.value },
  { label: t('settings.motionCoverDiagRegion'), value: regionText.value },
  { label: t('settings.motionCoverDiagError'), value: errorText.value },
]);
</script>

<template>
  <div class="px-4 py-3 space-y-2.5" data-motion-cover-diagnostics>
    <div class="flex items-start justify-between gap-3">
      <div class="min-w-0">
        <div class="text-[14px] font-medium text-[var(--text-primary)] leading-snug">
          {{ t('settings.motionCoverDiagTitle') }}
        </div>
        <div class="text-[11px] text-[var(--text-secondary)] leading-snug mt-0.5">
          {{ t('settings.motionCoverDiagSub') }}
        </div>
      </div>
      <button
        type="button"
        class="shrink-0 inline-flex items-center gap-1 h-8 px-3 rounded-full bg-[var(--bg-subtle)] text-[12px] font-semibold am-accent-text border-0 am-tap"
        data-motion-cover-diag-refresh
        @click="refresh"
      >
        <Icon :icon="iconRefresh" class="w-3.5 h-3.5" />
        <span>{{ t('settings.motionCoverDiagRefresh') }}</span>
      </button>
    </div>
    <p
      v-if="!supported"
      class="text-[12px] text-[var(--text-secondary)] leading-relaxed m-0"
      data-motion-cover-diag-unsupported
    >
      {{ t('settings.motionCoverDiagUnsupported') }}
    </p>
    <dl v-else class="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-[12.5px] m-0">
      <template v-for="row in rows" :key="row.label">
        <dt class="text-[var(--text-secondary)]">{{ row.label }}</dt>
        <dd
          class="text-right font-semibold text-[var(--text-primary)] m-0 break-all"
          data-motion-cover-diag-row
        >
          {{ row.value }}
        </dd>
      </template>
    </dl>
  </div>
</template>
