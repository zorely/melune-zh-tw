<script setup lang="ts">
import { computed, onMounted, onUnmounted } from 'vue';
import { Icon } from '@iconify/vue';
import iconX from '@iconify/icons-tabler/x';
import iconWaveSine from '@iconify/icons-tabler/wave-sine';
import { usePlayerStore } from '@/stores/player';
import { useSettingsStore } from '@/stores/settings';
import { echoPlayer } from '@/native/echoPlayer';
import { echoSystem } from '@/native/echoSystem';
import {
  analyzeAudio,
  formatDb,
  formatLufs,
  spectrumAxisTicks,
  spectrumMaxHz,
} from '@/services/playback/audioAnalysis';
import { formatSpecLabel } from '@/services/playback/hiResBadge';

// 音質分析面板：頻譜／響度（LUFS）／峰值／動態範圍／規格。
// 全部真資料（原生頻譜 tap＋響度遙測＋解碼規格），估計值有標示。
const emit = defineEmits<{ close: [] }>();
const player = usePlayerStore();
const settings = useSettingsStore();

const analysis = computed(() =>
  analyzeAudio({
    spectrum: player.audioSpectrum,
    measuredLufs: player.loudnessTelemetry.measuredLufs,
    integratedLufs: player.loudnessTelemetry.integratedLufs,
    targetLufs: player.loudnessTelemetry.targetLufs,
    appliedGainDb: player.loudnessTelemetry.appliedGainDb,
    levelingEnabled: player.loudnessTelemetry.levelingEnabled,
  }),
);
const spec = computed(() => player.displayAudioSpec);
const specLabel = computed(() => formatSpecLabel(spec.value) || '待解碼檢測');
// 頻譜上限按歌曲取樣率 Nyquist（48k→24k、96k→48k、192k→96k），不截 20kHz
const axisTicks = computed(() => spectrumAxisTicks(spec.value?.sampleRate || 48000));
const axisMaxLabel = computed(() => `${spectrumMaxHz(spec.value?.sampleRate || 48000) / 1000} kHz`);
const rows = computed(() => [
  { label: '即時響度', value: formatLufs(player.loudnessTelemetry.measuredLufs) },
  { label: '整合響度', value: formatLufs(player.loudnessTelemetry.integratedLufs) },
  {
    label: '響度目標',
    value: player.loudnessTelemetry.levelingEnabled
      ? `${player.loudnessTelemetry.targetLufs} LUFS（增益 ${player.loudnessTelemetry.appliedGainDb >= 0 ? '+' : ''}${player.loudnessTelemetry.appliedGainDb.toFixed(1)} dB）`
      : '未開啟音量平衡',
  },
  { label: '即時峰值（估計）', value: formatDb(analysis.value.peakDbfs) },
  { label: '動態範圍（估計）', value: formatDb(analysis.value.dynamicRangeDb) },
  {
    label: '取樣率 / 位深',
    value:
      spec.value?.sampleRate
        ? `${(spec.value.sampleRate / 1000).toFixed(spec.value.sampleRate % 1000 === 0 ? 0 : 1)} kHz${spec.value.bitDepth ? ` / ${spec.value.bitDepth} Bit` : ''}`
        : '待解碼檢測',
  },
  {
    label: '編碼 / 位元率',
    value:
      [spec.value?.codec, spec.value?.bitrateKbps ? `${Math.round(spec.value.bitrateKbps)} kbps` : '']
        .filter(Boolean)
        .join(' · ') || '待解碼檢測',
  },
]);

onMounted(() => {
  // 面板開啟期間啟用原生頻譜 tap，關閉後依設定還原。
  void echoPlayer.setSpectrumTapEnabled?.(true);
});
onUnmounted(() => {
  void echoPlayer.setSpectrumTapEnabled?.(settings.spectrumBarsEnabled);
});
</script>

<template>
  <div
    class="absolute inset-0 z-[45] flex items-end justify-center"
    data-audio-analysis-panel
    @click="emit('close')"
  >
    <div
      class="w-full max-w-[440px] mx-3 mb-[calc(var(--safe-bottom)+16px)] rounded-[24px] bg-[var(--bg-card)] shadow-xl border border-[var(--hairline)] p-4 space-y-3"
      @click.stop
    >
      <div class="flex items-center justify-between">
        <div class="flex items-center gap-2">
          <Icon :icon="iconWaveSine" class="w-5 h-5 am-accent-text" />
          <span class="text-[15px] font-bold text-[var(--text-primary)]">音質分析</span>
          <span class="text-[11.5px] text-[var(--text-secondary)] tabular-nums">{{ specLabel }}</span>
        </div>
        <button
          type="button"
          class="w-8 h-8 rounded-full border-0 bg-[var(--bg-subtle)] text-[var(--text-secondary)] inline-flex items-center justify-center am-tap"
          aria-label="關閉音質分析"
          @click="echoSystem.haptic('light'); emit('close')"
        >
          <Icon :icon="iconX" class="w-4 h-4" />
        </button>
      </div>

      <!-- 即時頻譜（原生 tap 真資料） -->
      <div class="flex items-end gap-[3px] h-[72px] px-1" data-audio-analysis-spectrum>
        <div
          v-for="(v, i) in player.audioSpectrum"
          :key="i"
          class="flex-1 rounded-t-[3px] am-accent-bg transition-[height] duration-100"
          :style="{ height: `${Math.max(3, Math.round(v * 100))}%`, opacity: 0.35 + v * 0.65 }"
        />
      </div>
      <!-- 對數頻率軸：刻度隨 Nyquist 上限調整 -->
      <div class="relative h-4 mx-1" data-audio-analysis-axis>
        <span
          v-for="tick in axisTicks"
          :key="tick.hz"
          class="absolute -translate-x-1/2 text-[9.5px] text-[var(--text-tertiary)] tabular-nums"
          :style="{ left: `${Math.min(97, Math.max(3, tick.position * 100))}%` }"
        >
          {{ tick.label }}
        </span>
      </div>
      <p class="text-[10.5px] text-[var(--text-tertiary)] text-right m-0 tabular-nums">
        頻譜上限 {{ axisMaxLabel }}（取樣率 Nyquist）
      </p>
      <p v-if="!analysis.hasSignal" class="text-[11.5px] text-[var(--text-tertiary)] text-center m-0">
        播放中才有即時頻譜資料
      </p>

      <div class="divide-y divide-[var(--hairline)]">
        <div
          v-for="row in rows"
          :key="row.label"
          class="flex items-center justify-between py-2 text-[13px]"
        >
          <span class="text-[var(--text-secondary)]">{{ row.label }}</span>
          <span class="font-semibold text-[var(--text-primary)] tabular-nums">{{ row.value }}</span>
        </div>
      </div>
    </div>
  </div>
</template>
