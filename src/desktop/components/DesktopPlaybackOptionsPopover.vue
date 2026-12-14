<script setup lang="ts">
import { computed } from 'vue';
import { Icon } from '@iconify/vue';
import iconCheck from '@iconify/icons-tabler/check';
import iconWaveSine from '@iconify/icons-tabler/wave-sine';
import iconWand from '@iconify/icons-tabler/wand';
import type { AudioQuality, SleepTimerMode } from '@/types/music';
import { usePlayerStore } from '@/stores/player';
import { useSettingsStore, type TransitionModeId } from '@/stores/settings';
import { useUiStore } from '@/stores/ui';
import { useI18n } from '@/i18n';
import { useDesktopStore } from '../desktopState';

defineProps<{
  open: boolean;
}>();

const player = usePlayerStore();
const settings = useSettingsStore();
const ui = useUiStore();
const desktop = useDesktopStore();
const { t } = useI18n();

const qualityOptions = computed<Array<{ id: AudioQuality; label: string; tag: string }>>(() => [
  { id: 'high', label: t('settings.qualityHigh'), tag: 'Hi-Res' },
  { id: 'flac', label: t('settings.qualityFlac'), tag: 'FLAC' },
  { id: '320', label: t('settings.quality320'), tag: '320k' },
  { id: '128', label: t('settings.quality128'), tag: '128k' },
]);

const transitionOptions: Array<{ id: TransitionModeId; label: string }> = [
  { id: 'off', label: '關閉' },
  { id: 'gapless', label: '無縫銜接' },
  { id: 'fade', label: '淡入淡出' },
  { id: 'rhythm', label: '智慧銜接' },
];

const speedOptions = [0.75, 1.0, 1.25, 1.5, 2.0];

const sleepPresets = computed<Array<{ id: SleepTimerMode; label: string }>>(() => [
  { id: 'off', label: t('desktop.playback.sleepOff') },
  { id: 'track', label: t('desktop.playback.sleepTrack') },
  { id: '15', label: '15m' },
  { id: '30', label: '30m' },
  { id: '60', label: '60m' },
]);

const honestSpecText = computed(() => {
  const sp = player.activeAudioSpec;
  if (!sp || !sp.codec) return '';
  const sr = sp.sampleRate ? `${(sp.sampleRate / 1000).toFixed(sp.sampleRate % 1000 === 0 ? 0 : 1)} kHz` : '';
  const bits = sp.bitDepth ? `${sp.bitDepth}-bit` : '';
  const kbps = sp.bitrateKbps ? `${sp.bitrateKbps} kbps` : '';
  return [sp.codec, [sr, bits].filter(Boolean).join(' / '), kbps].filter(Boolean).join(' · ');
});

const displayedQuality = computed<AudioQuality>(() =>
  player.currentSong && player.activeStreamQuality ? player.activeStreamQuality : settings.quality,
);

function isQualityAvailable(q: AudioQuality): boolean {
  if (!player.currentSong) return true;
  const avail = player.availableQualities;
  if (!avail || avail.length === 0) return true;
  return avail.includes(q);
}

function pickQuality(q: AudioQuality) {
  if (!isQualityAvailable(q)) return;
  player.selectQualityForCurrentTrack(q);
}

function selectSleepTimer(mode: SleepTimerMode) {
  player.setSleepTimer(mode);
}

function setTransitionMode(mode: TransitionModeId) {
  settings.transitionMode = mode;
}

function onCrossfadeSlider(e: Event) {
  const sec = Number((e.target as HTMLInputElement).value);
  if (Number.isFinite(sec)) {
    settings.transitionDurationMs = Math.max(1000, Math.min(12000, Math.round(sec * 1000)));
  }
}

function openUnblockModal() {
  if (!player.currentSong) return;
  desktop.closeDockPopover();
  ui.unblockModalSong = player.currentSong;
}
</script>

<template>
  <Transition name="dt-popover">
    <div
      v-if="open"
      class="dt-popover dt-popover-origin-bl w-[336px] max-h-[calc(100vh-148px)] dt-scroll rounded-[20px] p-3.5 space-y-3.5 select-none"
      data-desktop-playback-options-popover
      @mousedown.stop
      @click.stop
    >
      <!-- Honest Real-Time Decoded Audio Spec Strip -->
      <div
        v-if="honestSpecText || player.sourceTag"
        class="px-2.5 py-2 rounded-[11px] bg-[var(--accent)]/10 border border-[var(--accent)]/18 flex items-center justify-between gap-2"
        data-honest-audio-spec-strip
      >
        <div class="min-w-0">
          <div class="text-[11px] font-bold am-accent-text truncate tabular-nums">
            {{ honestSpecText || player.sourceTag }}
          </div>
          <div
            v-if="honestSpecText && player.sourceTag"
            class="text-[10px] text-[var(--text-secondary)] truncate"
          >
            {{ player.sourceTag }}
          </div>
        </div>
        <button
          type="button"
          class="h-6.5 px-2 rounded-lg border-0 bg-[var(--bg-card)] hover:bg-[var(--dt-hover-row)] text-[10.5px] font-semibold text-[var(--text-primary)] inline-flex items-center gap-1 cursor-pointer shrink-0"
          @click="desktop.openDiagnosticsModal()"
        >
          <Icon :icon="iconWaveSine" class="w-3 h-3 am-accent-text" />
          <span>診斷</span>
        </button>
      </div>

      <!-- 1. Streaming Quality -->
      <div class="space-y-2">
        <div class="flex items-center justify-between px-0.5">
          <span class="text-[11px] font-bold uppercase tracking-wider text-[var(--text-tertiary)]">
            {{ t('desktop.playback.qualityTitle') }}
          </span>
          <button
            v-if="player.currentSong"
            type="button"
            class="border-0 bg-transparent p-0 text-[11px] font-semibold am-accent-text hover:underline inline-flex items-center gap-1 cursor-pointer"
            @click="openUnblockModal"
          >
            <Icon :icon="iconWand" class="w-3 h-3" />
            <span>手動切源</span>
          </button>
        </div>
        <div class="grid grid-cols-2 gap-1.5">
          <button
            v-for="q in qualityOptions"
            :key="q.id"
            type="button"
            class="h-8.5 px-2.5 rounded-[10px] border text-[12px] font-semibold flex items-center justify-between gap-1.5 cursor-pointer transition-colors duration-120 disabled:opacity-40 disabled:cursor-not-allowed"
            :class="
              !isQualityAvailable(q.id)
                ? 'border-transparent bg-[var(--bg-subtle)]/40 text-[var(--text-tertiary)]'
                : displayedQuality === q.id
                  ? 'border-[var(--accent)] bg-[var(--accent)]/14 am-accent-text'
                  : 'border-[var(--hairline)] bg-[var(--bg-subtle)]/70 hover:bg-[var(--dt-hover-row)] text-[var(--text-primary)]'
            "
            :disabled="!isQualityAvailable(q.id)"
            @click="pickQuality(q.id)"
          >
            <span class="truncate">{{ q.label }}</span>
            <Icon v-if="displayedQuality === q.id && isQualityAvailable(q.id)" :icon="iconCheck" class="w-3.5 h-3.5 shrink-0" />
          </button>
        </div>
        <div
          v-if="player.qualityCapReason"
          class="text-[10.5px] text-[var(--text-tertiary)] px-0.5 leading-snug"
          data-desktop-quality-cap-hint
        >
          {{ player.qualityCapReason }}
        </div>
      </div>

      <!-- 2. Real Rust Dual-Deck Track Transition Mode -->
      <div class="space-y-2 pt-2.5 border-t border-[var(--hairline)]" data-desktop-transition-controls>
        <div class="flex items-center justify-between text-[11px] font-bold uppercase tracking-wider text-[var(--text-tertiary)] px-0.5">
          <span>歌曲過渡 (Rust 雙軌引擎)</span>
          <span v-if="settings.transitionMode === 'natural' || settings.transitionMode === 'rhythm'" class="tabular-nums am-accent-text">
            {{ (settings.transitionDurationMs / 1000).toFixed(1) }}s
          </span>
        </div>
        <div class="grid grid-cols-4 gap-1">
          <button
            v-for="opt in transitionOptions"
            :key="opt.id"
            type="button"
            class="h-7.5 rounded-[9px] border text-[11px] font-semibold cursor-pointer transition-colors duration-120"
            :class="
              settings.transitionMode === opt.id || (opt.id === 'natural' && settings.transitionMode === 'rhythm')
                ? 'border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-fg)]'
                : 'border-[var(--hairline)] bg-[var(--bg-subtle)]/70 hover:bg-[var(--dt-hover-row)] text-[var(--text-primary)]'
            "
            @click="setTransitionMode(opt.id)"
          >
            {{ opt.label }}
          </button>
        </div>
        <div v-if="settings.transitionMode === 'natural' || settings.transitionMode === 'rhythm'" class="flex items-center gap-2.5 pt-1 px-0.5">
          <span class="text-[11px] text-[var(--text-secondary)] shrink-0">交叉時長</span>
          <input
            type="range"
            min="1"
            max="12"
            step="0.5"
            :value="settings.transitionDurationMs / 1000"
            class="flex-1 accent-[var(--accent)] h-1 cursor-pointer"
            @input="onCrossfadeSlider"
          />
          <span class="text-[11px] font-semibold tabular-nums text-[var(--text-primary)] w-8 text-right">
            {{ (settings.transitionDurationMs / 1000).toFixed(1) }}s
          </span>
        </div>
      </div>

      <!-- 3. Playback Speed -->
      <div class="space-y-2 pt-2.5 border-t border-[var(--hairline)]">
        <div class="flex items-center justify-between text-[11px] font-bold uppercase tracking-wider text-[var(--text-tertiary)] px-0.5">
          <span>{{ t('desktop.playback.speedTitle') }}</span>
          <span class="tabular-nums am-accent-text">{{ player.playbackSpeed }}x</span>
        </div>
        <div class="grid grid-cols-5 gap-1">
          <button
            v-for="spd in speedOptions"
            :key="spd"
            type="button"
            class="h-7.5 rounded-[9px] border text-[11.5px] font-semibold tabular-nums cursor-pointer transition-colors duration-120"
            :class="
              Math.abs(player.playbackSpeed - spd) < 0.01
                ? 'border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-fg)]'
                : 'border-[var(--hairline)] bg-[var(--bg-subtle)]/70 hover:bg-[var(--dt-hover-row)] text-[var(--text-primary)]'
            "
            @click="player.setPlaybackSpeed(spd)"
          >
            {{ spd }}x
          </button>
        </div>
      </div>

      <!-- 4. Sleep Timer -->
      <div class="space-y-2 pt-2.5 border-t border-[var(--hairline)]">
        <div class="flex items-center justify-between text-[11px] font-bold uppercase tracking-wider text-[var(--text-tertiary)] px-0.5">
          <span>{{ t('desktop.playback.sleepTitle') }}</span>
          <span v-if="player.sleepTimerBadge" class="tabular-nums am-accent-text">{{ player.sleepTimerBadge }}</span>
        </div>
        <div class="flex flex-wrap gap-1.5">
          <button
            v-for="item in sleepPresets"
            :key="item.id"
            type="button"
            class="h-7 px-2.5 rounded-full border text-[11px] font-semibold cursor-pointer transition-colors duration-120"
            :class="
              player.sleepTimerMode === item.id
                ? 'border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-fg)]'
                : 'border-[var(--hairline)] bg-[var(--bg-subtle)]/70 hover:bg-[var(--dt-hover-row)] text-[var(--text-primary)]'
            "
            @click="selectSleepTimer(item.id)"
          >
            {{ item.label }}
          </button>
        </div>
      </div>
    </div>
  </Transition>
</template>
