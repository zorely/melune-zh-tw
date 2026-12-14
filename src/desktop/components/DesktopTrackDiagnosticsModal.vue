<script setup lang="ts">
import { computed } from 'vue';
import { Icon } from '@iconify/vue';
import iconX from '@iconify/icons-tabler/x';
import iconWaveSine from '@iconify/icons-tabler/wave-sine';
import iconCpu from '@iconify/icons-tabler/cpu';
import iconWand from '@iconify/icons-tabler/wand';
import iconPhoto from '@iconify/icons-tabler/photo';
import { usePlayerStore } from '@/stores/player';
import { useSettingsStore } from '@/stores/settings';
import { useUiStore } from '@/stores/ui';
import { useDesktopStore } from '../desktopState';
import DesktopSmartImage from './DesktopSmartImage.vue';

const player = usePlayerStore();
const settings = useSettingsStore();
const ui = useUiStore();
const desktop = useDesktopStore();

const song = computed(() => player.currentSong);
const spec = computed(() => player.activeAudioSpec);
const loudness = computed(() => player.loudnessTelemetry);

const formattedSampleRate = computed(() => {
  const sr = spec.value?.sampleRate || 0;
  if (sr <= 0) return '待解碼檢測';
  return `${(sr / 1000).toFixed(sr % 1000 === 0 ? 0 : 1)} kHz`;
});

const formattedOutputRate = computed(() => {
  const sr = spec.value?.outputSampleRate || 48000;
  return `${(sr / 1000).toFixed(sr % 1000 === 0 ? 0 : 1)} kHz`;
});

const transitionLabel = computed(() => {
  if (settings.transitionMode === 'natural' || settings.transitionMode === 'rhythm') {
    return `交叉淡變 (${(settings.transitionDurationMs / 1000).toFixed(1)}s)`;
  }
  if (settings.transitionMode === 'gapless') return '真無縫銜接 (0ms)';
  if (settings.transitionMode === 'fade') return '餘弦淡入淡出';
  return '直接切換';
});

const activeOutputDeviceName = computed(() => {
  const sel = desktop.outputDevices.find((d) => d.isSelected);
  return sel?.name || '系統預設音訊輸出';
});

function openUnblock() {
  if (!song.value) return;
  desktop.closeDiagnosticsModal();
  ui.unblockModalSong = song.value;
}

function openPoster() {
  if (!song.value) return;
  desktop.closeDiagnosticsModal();
  ui.lyricPosterSong = song.value;
}
</script>

<template>
  <Teleport to="body">
    <Transition name="dt-popover">
      <div
        v-if="desktop.diagnosticsModalOpen"
        class="fixed inset-0 z-[132] flex items-center justify-center p-6 bg-black/42 backdrop-blur-[6px]"
        data-desktop-track-diagnostics
        @click.self="desktop.closeDiagnosticsModal()"
      >
        <div class="dt-popover w-full max-w-[480px] rounded-[22px] overflow-hidden border border-[var(--glass-border)] shadow-2xl select-none">
          <div class="px-5 py-4 border-b border-[var(--hairline)] flex items-center justify-between gap-3">
            <div class="flex items-center gap-2.5 min-w-0">
              <div class="w-8 h-8 rounded-[10px] bg-[var(--accent)]/14 am-accent-text flex items-center justify-center shrink-0">
                <Icon :icon="iconWaveSine" class="w-4.5 h-4.5" />
              </div>
              <div class="min-w-0">
                <h3 class="m-0 text-[15px] font-bold text-[var(--text-primary)] truncate">音軌規格與 DSP 診斷</h3>
                <div class="text-[11px] text-[var(--text-secondary)] truncate">Rust Symphonia · Persistent Dual-Deck Engine</div>
              </div>
            </div>
            <button
              type="button"
              class="w-7.5 h-7.5 rounded-full border-0 bg-transparent hover:bg-[var(--bg-subtle)] text-[var(--text-tertiary)] hover:text-[var(--text-primary)] flex items-center justify-center cursor-pointer"
              @click="desktop.closeDiagnosticsModal()"
            >
              <Icon :icon="iconX" class="w-4 h-4" />
            </button>
          </div>

          <div class="p-5 space-y-4">
            <div v-if="song" class="flex items-center gap-3.5 p-3 rounded-[14px] bg-[var(--dt-glass-card-bg)] border border-[var(--hairline)]">
              <div class="w-13 h-13 rounded-[10px] overflow-hidden shrink-0">
                <DesktopSmartImage :src="song.coverUrl" :alt="song.title" />
              </div>
              <div class="min-w-0 flex-1">
                <div class="text-[14px] font-bold text-[var(--text-primary)] truncate">{{ song.title }}</div>
                <div class="text-[12px] text-[var(--text-secondary)] truncate mt-0.5">
                  {{ song.artist }}<template v-if="song.album"> · {{ song.album }}</template>
                </div>
                <div v-if="player.sourceTag" class="text-[11px] am-accent-text font-medium truncate mt-0.5">
                  音源：{{ player.sourceTag }}
                </div>
              </div>
            </div>

            <div class="grid grid-cols-2 gap-2.5">
              <div class="p-3 rounded-[12px] bg-[var(--bg-subtle)]/55 border border-[var(--hairline)]">
                <div class="text-[10.5px] font-semibold text-[var(--text-tertiary)] uppercase">真實解碼格式</div>
                <div class="mt-1 text-[14px] font-bold text-[var(--text-primary)] tabular-nums">
                  {{ spec?.codec || (player.activeStreamQuality === 'flac' ? 'FLAC' : 'STREAM') }}
                  <span v-if="spec?.bitDepth" class="text-[12px] font-semibold am-accent-text ml-1">
                    {{ spec.bitDepth }}-bit
                  </span>
                </div>
              </div>
              <div class="p-3 rounded-[12px] bg-[var(--bg-subtle)]/55 border border-[var(--hairline)]">
                <div class="text-[10.5px] font-semibold text-[var(--text-tertiary)] uppercase">取樣率 / 實測位元速率</div>
                <div class="mt-1 text-[13.5px] font-bold text-[var(--text-primary)] tabular-nums truncate">
                  {{ formattedSampleRate }}
                  <template v-if="spec?.bitrateKbps"> · {{ spec.bitrateKbps }} kbps</template>
                </div>
              </div>
              <div class="p-3 rounded-[12px] bg-[var(--bg-subtle)]/55 border border-[var(--hairline)]">
                <div class="text-[10.5px] font-semibold text-[var(--text-tertiary)] uppercase">ITU-R BS.1770 響度</div>
                <div class="mt-1 text-[13px] font-bold text-[var(--text-primary)] tabular-nums">
                  {{ loudness.measuredLufs.toFixed(1) }} LUFS
                  <span class="text-[11px] font-semibold ml-1" :class="loudness.levelingEnabled ? 'am-accent-text' : 'text-[var(--text-tertiary)]'">
                    ({{ loudness.levelingEnabled ? `${loudness.appliedGainDb >= 0 ? '+' : ''}${loudness.appliedGainDb.toFixed(1)} dB` : '未開啟' }})
                  </span>
                </div>
              </div>
              <div class="p-3 rounded-[12px] bg-[var(--bg-subtle)]/55 border border-[var(--hairline)]">
                <div class="text-[10.5px] font-semibold text-[var(--text-tertiary)] uppercase">雙軌過渡引擎</div>
                <div class="mt-1 text-[13px] font-bold text-[var(--text-primary)] truncate">
                  {{ transitionLabel }}
                </div>
              </div>
            </div>

            <div class="p-3 rounded-[12px] bg-[var(--bg-subtle)]/40 border border-[var(--hairline)] space-y-1.5 text-[12px]">
              <div class="flex items-center justify-between gap-2">
                <span class="text-[var(--text-secondary)] flex items-center gap-1.5">
                  <Icon :icon="iconCpu" class="w-3.5 h-3.5" />
                  <span>輸出裝置與混音率</span>
                </span>
                <span class="font-semibold text-[var(--text-primary)] truncate max-w-[240px]">
                  {{ activeOutputDeviceName }} ({{ formattedOutputRate }})
                </span>
              </div>
              <div class="flex items-center justify-between gap-2">
                <span class="text-[var(--text-secondary)]">DSP 鏈路狀態</span>
                <span class="font-semibold text-[var(--text-primary)] truncate">
                  EQ: {{ settings.eqPreset }} · 空間卷積: {{ settings.spatialEffectName || '關閉' }}
                </span>
              </div>
            </div>

            <div v-if="song" class="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                class="h-8.5 px-3.5 rounded-[10px] border border-[var(--hairline)] bg-[var(--bg-card)] hover:bg-[var(--dt-hover-row)] text-[12.5px] font-semibold text-[var(--text-primary)] inline-flex items-center gap-1.5 cursor-pointer"
                @click="openPoster"
              >
                <Icon :icon="iconPhoto" class="w-3.5 h-3.5" />
                <span>生成歌詞海報</span>
              </button>
              <button
                type="button"
                class="h-8.5 px-3.5 rounded-[10px] border-0 bg-[var(--accent)] text-[var(--accent-fg)] hover:brightness-108 text-[12.5px] font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                @click="openUnblock"
              >
                <Icon :icon="iconWand" class="w-3.5 h-3.5" />
                <span>手動切源 / 解灰</span>
              </button>
            </div>
          </div>
        </div>
      </div>
    </Transition>
  </Teleport>
</template>
