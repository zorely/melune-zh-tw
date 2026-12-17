<script setup lang="ts">
import { computed } from 'vue';
import { Icon } from '@iconify/vue';
import iconAdjustments from '@iconify/icons-tabler/adjustments-horizontal';
import iconShieldCheck from '@iconify/icons-tabler/shield-check';
import type { TransitionModeId, OutputGainDb } from '@/native/echoPlayer';
import { useSettingsStore } from '@/stores/settings';
import { useI18n } from '@/i18n';
import SegmentedControl, { type SegmentedOption } from './SegmentedControl.vue';
import V26AudioPanels from './V26AudioPanels.vue';
import V27Panels from './V27Panels.vue';
import V28Panels from './V28Panels.vue';

withDefaults(
  defineProps<{
    compact?: boolean;
    /** v2.6 engine panels (signal path / output / DSP / USB / DLNA / lyrics). */
    showV26?: boolean;
  }>(),
  {
    compact: false,
    showV26: false,
  },
);

export type LevelingPresetId = 'off' | 'balanced' | 'night';

const settings = useSettingsStore();
const { t } = useI18n();

const transitionOptions = computed<ReadonlyArray<SegmentedOption<TransitionModeId>>>(() => [
  { id: 'off', label: t('settings.transitionMode.off') },
  { id: 'gapless', label: t('settings.transitionMode.gapless') },
  { id: 'fade', label: t('settings.transitionMode.fade') },
  { id: 'rhythm', label: t('settings.transitionMode.rhythm') },
]);

const transitionModel = computed<TransitionModeId>({
  get: () => (settings.transitionMode === 'natural' ? 'rhythm' : settings.transitionMode),
  set: (id) => {
    settings.transitionMode = id;
    settings.transitionFadeMs = id === 'off' ? 0 : id === 'fade' ? 3000 : 5000;
    settings.transitionDurationMs = id === 'off' ? 0 : id === 'gapless' ? 1500 : id === 'fade' ? 3000 : 4500;
  },
});

const activeTransitionHint = computed(() => {
  const mode = transitionModel.value;
  if (mode === 'gapless') return t('settings.transitionDesc.gapless');
  if (mode === 'fade') return t('settings.transitionDesc.fade');
  if (mode === 'rhythm') return t('settings.transitionDesc.rhythm');
  return t('settings.transitionDesc.off');
});

const levelingOptions = computed<ReadonlyArray<SegmentedOption<LevelingPresetId>>>(() => [
  { id: 'off', label: t('settings.levelingPreset.off') },
  { id: 'balanced', label: t('settings.levelingPreset.balanced') },
  { id: 'night', label: t('settings.levelingPreset.night') },
]);

const levelingModel = computed<LevelingPresetId>({
  get: () => {
    if (!settings.volumeLeveling) return 'off';
    return settings.volumeTargetLufs <= -15 ? 'night' : 'balanced';
  },
  set: (preset) => {
    if (preset === 'off') {
      settings.volumeLeveling = false;
      return;
    }
    settings.volumeLeveling = true;
    settings.volumeTargetLufs = preset === 'night' ? -18 : -11;
    if (preset === 'night') {
      settings.sleepComfortEnabled = true;
    }
  },
});

const activeLevelingHint = computed(() => t(`settings.levelingDesc.${levelingModel.value}`));

const outputGainOptions = computed<ReadonlyArray<SegmentedOption<string>>>(() => [
  { id: '0', label: t('settings.outputGain.0') },
  { id: '2.5', label: t('settings.outputGain.2_5') },
  { id: '4.5', label: t('settings.outputGain.4_5') },
  { id: '6', label: t('settings.outputGain.6') },
]);

const outputGainModel = computed<string>({
  get: () => String(settings.outputGainDb ?? 2.5),
  set: (val) => {
    const n = Number(val);
    settings.outputGainDb = (n === 0 || n === 2.5 || n === 4.5 || n === 6 ? n : 2.5) as OutputGainDb;
  },
});

const activeOutputGainHint = computed(() => {
  const v = settings.outputGainDb;
  if (v === 0) return t('settings.outputGainDesc.0');
  if (v === 4.5) return t('settings.outputGainDesc.4_5');
  if (v === 6) return t('settings.outputGainDesc.6');
  return t('settings.outputGainDesc.2_5');
});
</script>

<template>
  <div class="divide-y divide-[var(--hairline)]" data-audio-engine-panel>
    <!-- 1. Track Transition Mode (4 Clean Segmented Pills) -->
    <div :class="compact ? 'px-4 py-2.5' : 'px-4 py-3'" class="space-y-2" data-transition-mode-control>
      <div class="flex items-center gap-1.5 text-[14px] font-medium text-[var(--text-primary)]">
        <Icon :icon="iconAdjustments" class="w-4 h-4 am-accent-text shrink-0" />
        <span class="truncate">{{ t('settings.transitionTitle') }}</span>
      </div>
      <SegmentedControl v-model="transitionModel" :options="transitionOptions" />
      <p class="text-[11px] text-[var(--text-secondary)] leading-snug truncate">
        {{ activeTransitionHint }}
      </p>
    </div>

    <!-- 2. Output Loudness Gain Compensation (Bit-Perfect 0dB / +2.5dB / +4.5dB / +6dB) -->
    <div :class="compact ? 'px-4 py-2.5' : 'px-4 py-3'" class="space-y-2" data-output-gain-control>
      <div class="flex items-center gap-1.5 text-[14px] font-medium text-[var(--text-primary)]">
        <Icon :icon="iconAdjustments" class="w-4 h-4 am-accent-text shrink-0" />
        <span class="truncate">{{ t('settings.outputGainTitle') }}</span>
      </div>
      <SegmentedControl v-model="outputGainModel" :options="outputGainOptions" />
      <p class="text-[11px] text-[var(--text-secondary)] leading-snug truncate">
        {{ activeOutputGainHint }}
      </p>
    </div>

    <!-- 3. Bidirectional Loudness Protection (3 Everyday Presets: Off / Balanced / Night Soft) -->
    <div :class="compact ? 'px-4 py-2.5' : 'px-4 py-3'" class="space-y-2" data-leveling-preset-control>
      <div class="flex items-center gap-1.5 text-[14px] font-medium text-[var(--text-primary)]">
        <Icon :icon="iconShieldCheck" class="w-4 h-4 am-accent-text shrink-0" />
        <span class="truncate">{{ t('settings.levelingPresetTitle') }}</span>
      </div>
      <SegmentedControl v-model="levelingModel" :options="levelingOptions" />
      <p class="text-[11px] text-[var(--text-secondary)] leading-snug truncate">
        {{ activeLevelingHint }}
      </p>
    </div>

    <!-- 3. Gentle Playback Fade-In Toggle (Logarithmic Curve) -->
    <label :class="compact ? 'px-4 py-2.5' : 'px-4 py-3'" class="flex items-center justify-between gap-3 cursor-pointer">
      <div class="min-w-0">
        <div class="text-[14px] font-medium text-[var(--text-primary)] leading-snug">
          {{ t('settings.fadeInTitle') }}
        </div>
        <div class="text-[11px] text-[var(--text-secondary)] leading-snug mt-0.5">
          {{ t('settings.fadeInSub') }}
        </div>
      </div>
      <input
        v-model="settings.playbackFadeInEnabled"
        type="checkbox"
        class="ios-switch shrink-0"
        data-fadein-toggle
      />
    </label>

    <!-- v2.6 engine panels (only where the host opts in, e.g. effect sheet) -->
    <div v-if="showV26" :class="compact ? 'px-3 py-3' : 'px-3 py-3.5'" class="bg-[var(--bg-subtle)]/40">
      <V26AudioPanels section="engine" />
    </div>

    <!-- v2.7 階段一面板 -->
    <div v-if="showV26" class="bg-[var(--bg-subtle)]/40">
      <V27Panels />
    </div>

    <!-- v2.8 階段二面板 -->
    <div v-if="showV26" class="bg-[var(--bg-subtle)]/40">
      <V28Panels />
    </div>
  </div>
</template>
