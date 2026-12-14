<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue';
import { Icon } from '@iconify/vue';
import iconGripHorizontal from '@iconify/icons-tabler/grip-horizontal';
import iconPlayerPlayFilled from '@iconify/icons-tabler/player-play-filled';
import iconPlayerPauseFilled from '@iconify/icons-tabler/player-pause-filled';
import iconPlayerTrackPrevFilled from '@iconify/icons-tabler/player-track-prev-filled';
import iconPlayerTrackNextFilled from '@iconify/icons-tabler/player-track-next-filled';
import iconTypography from '@iconify/icons-tabler/typography';
import iconPalette from '@iconify/icons-tabler/palette';
import iconLock from '@iconify/icons-tabler/lock';
import iconX from '@iconify/icons-tabler/x';
import { prewarmTauriBindings } from '@/platform/runtime';
import { tauriSystemBridge, type DesktopLyricsSyncPayload } from '@/platform/tauriBridges';
import { useI18n } from '@/i18n';

const { t } = useI18n();

const currentLine = ref('');
const nextLine = ref('');
const translation = ref('');
const songTitle = ref('');
const songArtist = ref('');
const progress = ref(0);
const isPlaying = ref(false);
const hovered = ref(false);
const dualLine = ref(true);

const fontSizes = [26, 32, 38] as const;
const fontSizeIdx = ref(1);
const userOverrodeFont = ref(false);
const userOverrodeTheme = ref(false);
const userOverrodeDual = ref(false);
const dynamicAccent = ref('#ff4d6d');

const colorThemes = [
  { id: 'dynamic', from: '#ff4d6d', to: '#ffb3c1', glow: 'rgba(255, 77, 109, 0.48)' },
  { id: 'cyan', from: '#70e1ff', to: '#a5b4fc', glow: 'rgba(112, 225, 255, 0.45)' },
  { id: 'gold', from: '#ffd166', to: '#ff9f1c', glow: 'rgba(255, 209, 102, 0.45)' },
  { id: 'white', from: '#ffffff', to: '#e2e8f0', glow: 'rgba(255, 255, 255, 0.44)' },
] as const;
const themeIdx = ref(0);
const isLocked = ref(false);
const lyricOffsetMs = ref(0);

let unlistenSync: (() => void) | null = null;
let cmdChannel: BroadcastChannel | null = null;
let syncChannel: BroadcastChannel | null = null;

const activeFontSize = computed(() => fontSizes[fontSizeIdx.value] ?? 32);
const activeTheme = computed(() => {
  const base = colorThemes[themeIdx.value] ?? colorThemes[0];
  if (base.id === 'dynamic' && dynamicAccent.value) {
    return {
      id: 'dynamic',
      from: dynamicAccent.value,
      to: '#ffffff',
      glow: `${dynamicAccent.value}77`,
    };
  }
  return base;
});

const displayPrimary = computed(() => {
  if (currentLine.value.trim()) return currentLine.value;
  if (songTitle.value.trim()) {
    return songArtist.value ? `${songTitle.value} · ${songArtist.value}` : songTitle.value;
  }
  return t('desktop.lyricsWin.waiting');
});

const displaySecondary = computed(() => {
  if (!dualLine.value) return '';
  if (translation.value.trim()) return translation.value;
  return nextLine.value.trim();
});

const karaokeFillStyle = computed(() => {
  const pct = Math.max(0, Math.min(100, progress.value * 100));
  const theme = activeTheme.value;
  return {
    fontSize: `${activeFontSize.value}px`,
    backgroundImage: `linear-gradient(90deg, ${theme.from} 0%, ${theme.to} ${pct.toFixed(1)}%, rgba(255,255,255,0.88) ${pct.toFixed(1)}%, rgba(255,255,255,0.88) 100%)`,
    WebkitBackgroundClip: 'text',
    backgroundClip: 'text',
    color: 'transparent',
    filter: `drop-shadow(0 2px 6px rgba(0, 0, 0, 0.85)) drop-shadow(0 0 14px ${theme.glow})`,
  };
});

function applyPayload(payload: DesktopLyricsSyncPayload) {
  currentLine.value = payload.currentLine || '';
  nextLine.value = payload.nextLine || '';
  translation.value = payload.translation || '';
  songTitle.value = payload.title || '';
  songArtist.value = payload.artist || '';
  progress.value = Number.isFinite(payload.lineProgress) ? payload.lineProgress : 0;
  isPlaying.value = Boolean(payload.isPlaying);
  isLocked.value = Boolean(payload.locked);
  if (typeof payload.lyricOffsetMs === 'number' && Number.isFinite(payload.lyricOffsetMs)) {
    lyricOffsetMs.value = payload.lyricOffsetMs;
  }
  if (payload.accentColor) {
    dynamicAccent.value = payload.accentColor;
  }
  if (!userOverrodeDual.value && typeof payload.dualLine === 'boolean') {
    dualLine.value = payload.dualLine;
  }
  if (!userOverrodeFont.value && payload.fontSize) {
    fontSizeIdx.value = payload.fontSize === 'xlarge' ? 2 : payload.fontSize === 'large' ? 1 : 0;
  }
  if (!userOverrodeTheme.value && payload.colorPreset) {
    const idx = colorThemes.findIndex((c) => c.id === payload.colorPreset);
    if (idx >= 0) themeIdx.value = idx;
  }
}

function sendRemoteCommand(action: 'previous' | 'togglePlay' | 'next' | 'offsetBack' | 'offsetForward' | 'offsetReset') {
  try {
    cmdChannel?.postMessage({ action });
  } catch {
    // ignore channel errors
  }
}

function cycleFontSize() {
  userOverrodeFont.value = true;
  fontSizeIdx.value = (fontSizeIdx.value + 1) % fontSizes.length;
}

function cycleTheme() {
  userOverrodeTheme.value = true;
  themeIdx.value = (themeIdx.value + 1) % colorThemes.length;
}

function toggleDualLine() {
  userOverrodeDual.value = true;
  dualLine.value = !dualLine.value;
}

async function lockOverlay() {
  hovered.value = false;
  await tauriSystemBridge.setDesktopLyricsLocked(true);
}

async function closeOverlay() {
  await tauriSystemBridge.toggleDesktopLyrics(false);
}

onMounted(async () => {
  document.documentElement.classList.add('is-lyrics-overlay-window');
  document.body.classList.add('is-lyrics-overlay-window');
  await prewarmTauriBindings();
  unlistenSync = await tauriSystemBridge.onDesktopLyricsSync((payload) => {
    applyPayload(payload);
  }).catch(() => null);

  if (typeof BroadcastChannel !== 'undefined') {
    cmdChannel = new BroadcastChannel('melune-desktop-lyrics-cmd');
    syncChannel = new BroadcastChannel('melune-desktop-lyrics-sync');
    syncChannel.onmessage = (ev) => {
      if (ev.data && typeof ev.data === 'object') {
        applyPayload(ev.data as DesktopLyricsSyncPayload);
      }
    };
  }
});

onUnmounted(() => {
  document.documentElement.classList.remove('is-lyrics-overlay-window');
  document.body.classList.remove('is-lyrics-overlay-window');
  if (unlistenSync) {
    unlistenSync();
    unlistenSync = null;
  }
  cmdChannel?.close();
  syncChannel?.close();
});
</script>

<template>
  <div
    class="w-full h-full flex flex-col items-center justify-center px-4 py-2 select-none relative rounded-[20px] transition-colors duration-200"
    :class="hovered && !isLocked ? 'bg-black/42 backdrop-blur-xl ring-1 ring-white/22 shadow-[0_14px_40px_rgba(0,0,0,0.45)]' : 'bg-transparent'"
    data-desktop-lyrics-overlay
    @mouseenter="!isLocked && (hovered = true)"
    @mouseleave="hovered = false"
  >
    <!-- Hover Frosted Toolbar (Drag + Controls + Lock Click-Through + Close) -->
    <div
      class="w-full flex items-center justify-center gap-1.5 mb-1.5 transition-opacity duration-180"
      :class="hovered && !isLocked ? 'opacity-100' : 'opacity-0 pointer-events-none'"
    >
      <div
        class="h-7 px-2.5 rounded-full bg-black/55 border border-white/15 flex items-center gap-1.5 text-white/90 shadow-lg"
      >
        <div
          class="flex items-center gap-1 pr-1.5 mr-0.5 border-r border-white/15 text-[11px] font-medium cursor-move"
          data-tauri-drag-region
          :title="t('desktop.lyricsWin.dragHint')"
        >
          <Icon :icon="iconGripHorizontal" class="w-3.5 h-3.5 text-white/75 pointer-events-none" />
          <span class="pointer-events-none">{{ t('desktop.lyricsWin.dragHint') }}</span>
        </div>

        <button
          type="button"
          class="w-6 h-6 rounded-full border-0 bg-transparent hover:bg-white/15 text-white flex items-center justify-center cursor-pointer"
          :title="t('desktop.dock.prev')"
          @click="sendRemoteCommand('previous')"
        >
          <Icon :icon="iconPlayerTrackPrevFilled" class="w-3.5 h-3.5" />
        </button>

        <button
          type="button"
          class="w-6 h-6 rounded-full border-0 bg-white/15 hover:bg-white/25 text-white flex items-center justify-center cursor-pointer"
          :title="t('desktop.dock.playPause')"
          @click="sendRemoteCommand('togglePlay')"
        >
          <Icon :icon="isPlaying ? iconPlayerPauseFilled : iconPlayerPlayFilled" class="w-3.5 h-3.5" />
        </button>

        <button
          type="button"
          class="w-6 h-6 rounded-full border-0 bg-transparent hover:bg-white/15 text-white flex items-center justify-center cursor-pointer"
          :title="t('desktop.dock.next')"
          @click="sendRemoteCommand('next')"
        >
          <Icon :icon="iconPlayerTrackNextFilled" class="w-3.5 h-3.5" />
        </button>

        <div class="w-px h-3.5 bg-white/15 mx-0.5" />

        <button
          type="button"
          class="h-5 px-1.5 rounded-full border-0 bg-white/10 hover:bg-white/22 text-white text-[10px] font-bold cursor-pointer"
          title="歌詞提前 0.5 秒"
          @click="sendRemoteCommand('offsetBack')"
        >
          -0.5s
        </button>

        <button
          v-if="lyricOffsetMs !== 0"
          type="button"
          class="h-5 px-1.5 rounded-full border-0 bg-[var(--accent,#6b96ff)]/80 hover:bg-[var(--accent,#6b96ff)] text-white text-[10px] font-bold tabular-nums cursor-pointer"
          title="點擊重置歌詞時間偏移"
          @click="sendRemoteCommand('offsetReset')"
        >
          {{ lyricOffsetMs > 0 ? `+${(lyricOffsetMs / 1000).toFixed(1)}s` : `${(lyricOffsetMs / 1000).toFixed(1)}s` }}
        </button>

        <button
          type="button"
          class="h-5 px-1.5 rounded-full border-0 bg-white/10 hover:bg-white/22 text-white text-[10px] font-bold cursor-pointer"
          title="歌詞延後 0.5 秒"
          @click="sendRemoteCommand('offsetForward')"
        >
          +0.5s
        </button>

        <div class="w-px h-3.5 bg-white/15 mx-0.5" />

        <button
          type="button"
          class="w-6 h-6 rounded-full border-0 bg-transparent hover:bg-white/15 text-white flex items-center justify-center cursor-pointer"
          :title="t('desktop.settings.lyricSize')"
          @click="cycleFontSize"
        >
          <Icon :icon="iconTypography" class="w-3.5 h-3.5" />
        </button>

        <button
          type="button"
          class="w-6 h-6 rounded-full border-0 bg-transparent hover:bg-white/15 text-white flex items-center justify-center cursor-pointer"
          :title="t('desktop.settings.accentColor')"
          @click="cycleTheme"
        >
          <Icon :icon="iconPalette" class="w-3.5 h-3.5" />
        </button>

        <button
          type="button"
          class="h-5 px-1.5 rounded-full border-0 text-[10px] font-bold cursor-pointer transition-colors"
          :class="dualLine ? 'bg-white text-black' : 'bg-white/15 text-white/80 hover:bg-white/25'"
          @click="toggleDualLine"
        >
          2L
        </button>

        <button
          type="button"
          class="w-6 h-6 rounded-full border-0 bg-transparent hover:bg-white/15 text-white flex items-center justify-center cursor-pointer"
          :title="t('desktop.lyricsWin.lock')"
          @click="lockOverlay"
        >
          <Icon :icon="iconLock" class="w-3.5 h-3.5" />
        </button>

        <button
          type="button"
          class="w-6 h-6 rounded-full border-0 bg-transparent hover:bg-[#e5484d] text-white flex items-center justify-center cursor-pointer"
          :title="t('desktop.lyricsWin.close')"
          @click="closeOverlay"
        >
          <Icon :icon="iconX" class="w-3.5 h-3.5" />
        </button>
      </div>
    </div>

    <!-- Karaoke Main Line (Draggable Body) -->
    <div
      class="w-full text-center px-3 cursor-move flex-1 flex flex-col items-center justify-center min-h-0"
      data-tauri-drag-region
    >
      <div
        class="font-extrabold tracking-tight leading-snug max-w-full truncate pointer-events-none"
        :style="karaokeFillStyle"
      >
        {{ displayPrimary }}
      </div>
      <div
        v-if="displaySecondary"
        class="mt-1 text-[15px] font-semibold text-white/85 truncate max-w-[92%] pointer-events-none"
        style="text-shadow: 0 1px 6px rgba(0, 0, 0, 0.9), 0 0 2px rgba(0, 0, 0, 0.95)"
      >
        {{ displaySecondary }}
      </div>
    </div>
  </div>
</template>
