<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { convertToTraditionalChars, ensureZhConvertLoaded, zhConvertVersion } from '@/utils/zhConvert';
import HrBadge from './HrBadge.vue';
import DolbyAtmosBadge from './DolbyAtmosBadge.vue';
import MotionCover from './MotionCover.vue';
import { coverUrlAtSize } from '@/utils/coverImage';

export interface AlbumStackItem {
  id: string;
  name: string;
  artist: string;
  coverUrl: string;
  /** Album-level badges (utils/albumBadges policy), set by the caller. */
  isHr?: boolean;
  isDolbyAtmos?: boolean;
  /** Local album-folder motion-cover video URI (centre slab plays it). */
  motionCover?: string;
}

const props = withDefaults(
  defineProps<{ items: AlbumStackItem[]; reducedEffects?: boolean }>(),
  { reducedEffects: false },
);
const emit = defineEmits<{ (e: 'select', item: AlbumStackItem): void }>();

// Virtualized CSS-3D album stack ("疊盤"): each album is a thick slab whose
// cover plane tilts away from the scroll centre, with a coloured spine
// carrying "album · artist". Only items near the viewport are rendered.
const PITCH = 96; // px of scroll travel per album
const WINDOW = 7; // rendered items on each side of the centre
const scroller = ref<HTMLElement | null>(null);
const scrollTop = ref(0);
const viewportH = ref(560);
const spineColors = ref<Record<string, string>>({});
const openingId = ref<string | null>(null);

const centerIndex = computed(() => scrollTop.value / PITCH);
const visible = computed(() => {
  const c = Math.round(centerIndex.value);
  const start = Math.max(0, c - WINDOW);
  const end = Math.min(props.items.length, c + WINDOW + 1);
  return props.items.slice(start, end).map((item, i) => ({ item, index: start + i }));
});
const totalHeight = computed(() => Math.max(0, (props.items.length - 1) * PITCH) + viewportH.value);

function onScroll() {
  if (!scroller.value) return;
  scrollTop.value = scroller.value.scrollTop;
  viewportH.value = scroller.value.clientHeight || viewportH.value;
}

function onSelect(item: AlbumStackItem) {
  // Sleeve-opening transition: slab flattens and the cover slides aside
  // revealing the album panel, then navigation happens.
  if (openingId.value) return;
  if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
    emit('select', item);
    return;
  }
  openingId.value = item.id;
  window.setTimeout(() => {
    openingId.value = null;
    emit('select', item);
  }, 480);
}

function slabStyle(index: number, item?: AlbumStackItem): Record<string, string> {
  const offset = index - centerIndex.value; // <0 above centre, >0 below
  const abs = Math.abs(offset);
  const rotateX = Math.max(-64, Math.min(64, offset * 26));
  const scale = Math.max(0.72, 1 - abs * 0.045);
  const y = viewportH.value / 2 + offset * PITCH * 0.92;
  const blur = props.reducedEffects ? 0 : Math.min(7, Math.max(0, (abs - 2.2) * 1.7));
  const opacity = Math.max(0.25, 1 - abs * 0.11);
  if (item && openingId.value === item.id) {
    return {
      transform: 'translate(-50%, -50%) rotateX(0deg) scale(1.04)',
      filter: 'none',
      opacity: '1',
      zIndex: '200',
      transition: 'transform 0.48s cubic-bezier(0.22, 1, 0.36, 1), filter 0.48s, opacity 0.48s',
      '--sheen': '70%',
    };
  }
  return {
    '--sheen': `${50 + offset * 14}%`,
    transform: `translate(-50%, -50%) translateY(${y - viewportH.value / 2}px) rotateX(${rotateX}deg) scale(${scale})`,
    filter: blur > 0.2 ? `blur(${blur.toFixed(1)}px)` : 'none',
    opacity: String(opacity),
    zIndex: String(100 - Math.round(abs * 10)),
  };
}

function fallbackColor(seed: string): string {
  let h = 0;
  for (let i = 0; i < seed.length; i++) h = (h * 31 + seed.charCodeAt(i)) % 360;
  return `hsl(${h} 42% 38%)`;
}

function spineColor(item: AlbumStackItem): string {
  return spineColors.value[item.id] || fallbackColor(item.name + item.artist);
}

function sampleSpineColor(item: AlbumStackItem) {
  if (!item.coverUrl || spineColors.value[item.id]) return;
  const img = new Image();
  img.crossOrigin = 'anonymous';
  img.onload = () => {
    try {
      const canvas = document.createElement('canvas');
      canvas.width = 8;
      canvas.height = 8;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      ctx.drawImage(img, 0, 0, 8, 8);
      const data = ctx.getImageData(0, 0, 8, 8).data;
      let r = 0, g = 0, b = 0, n = 0;
      for (let i = 0; i < data.length; i += 4) {
        r += data[i]; g += data[i + 1]; b += data[i + 2]; n++;
      }
      if (!n) return;
      r = Math.round(r / n); g = Math.round(g / n); b = Math.round(b / n);
      spineColors.value = { ...spineColors.value, [item.id]: `rgb(${r} ${g} ${b})` };
    } catch {
      // Cross-origin cover without CORS: keep the deterministic fallback.
    }
  };
  img.src = item.coverUrl;
}

function spineText(item: AlbumStackItem): string {
  void zhConvertVersion.value;
  const name = convertToTraditionalChars(item.name || '');
  const artist = convertToTraditionalChars(item.artist || '');
  return artist ? `${name} · ${artist}` : name;
}

onMounted(() => {
  void ensureZhConvertLoaded();
  onScroll();
});
</script>

<template>
  <div
    ref="scroller"
    class="album-stack"
    data-album-stack
    @scroll.passive="onScroll"
  >
    <div class="album-stack-track" :style="{ height: `${totalHeight}px` }">
      <div class="album-stack-stage">
        <button
          v-for="{ item, index } in visible"
          :key="item.id"
          type="button"
          class="album-slab"
          :style="slabStyle(index, item)"
          :class="{ 'is-opening': openingId === item.id }"
          :aria-label="spineText(item)"
          @click="onSelect(item)"
        >
          <span class="album-slab-spine" :style="{ background: spineColor(item) }">
            <span class="album-slab-spine-text">{{ spineText(item) }}</span>
          </span>
          <span class="album-slab-inner">
            <span class="album-slab-panel">
              <span class="album-slab-panel-title">{{ spineText(item) }}</span>
            </span>
          </span>
          <span class="album-slab-cover">
            <img
              v-if="item.coverUrl"
              :src="coverUrlAtSize(item.coverUrl, 720)"
              alt=""
              loading="lazy"
              decoding="async"
              @load="sampleSpineColor(item)"
            />
            <span v-else class="album-slab-placeholder">{{ spineText(item) }}</span>
            <MotionCover
              v-if="item.motionCover && Math.abs(index - centerIndex) <= 0.5"
              :src="item.motionCover"
              :active="Math.abs(index - centerIndex) <= 0.08"
              data-stack-motion-cover
            />
            <span v-if="item.isHr || item.isDolbyAtmos" class="album-slab-badges">
              <DolbyAtmosBadge v-if="item.isDolbyAtmos" data-stack-atmos-badge />
              <HrBadge v-if="item.isHr" data-stack-hr-badge />
            </span>
          </span>
          <span class="album-slab-edge" :style="{ background: spineColor(item) }" />
        </button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.album-stack {
  height: min(72vh, 720px);
  overflow-y: auto;
  overscroll-behavior: contain;
  scrollbar-width: none;
  -webkit-overflow-scrolling: touch;
}
.album-stack::-webkit-scrollbar { display: none; }
.album-stack-track { position: relative; }
.album-stack-stage {
  position: sticky;
  top: 0;
  height: min(72vh, 720px);
  perspective: 900px;
  transform-style: preserve-3d;
  overflow: hidden;
}
.album-slab {
  position: absolute;
  left: 50%;
  top: 50%;
  width: min(84%, 520px);
  aspect-ratio: 1 / 1;
  max-height: 78%;
  margin: 0;
  padding: 0;
  border: 0;
  background: transparent;
  cursor: pointer;
  transform-style: preserve-3d;
  will-change: transform, filter, opacity;
  -webkit-tap-highlight-color: transparent;
}
.album-slab-cover {
  position: absolute;
  inset: 0;
  display: block;
  overflow: hidden;
  border-radius: 3px;
  background: var(--bg-subtle, #222);
  box-shadow: 0 24px 48px rgb(0 0 0 / 0.35);
}
.album-slab-cover img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
  pointer-events: none;
}
.album-slab-badges {
  color: #fff;
  filter: drop-shadow(0 1px 2px rgba(0, 0, 0, 0.55));
  position: absolute;
  right: 10px;
  bottom: 10px;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  z-index: 2;
}
.album-slab-placeholder {
  display: flex;
  height: 100%;
  align-items: center;
  justify-content: center;
  padding: 16px;
  color: var(--text-secondary, #888);
  font-size: 15px;
  font-weight: 600;
  text-align: center;
}
.album-slab-spine {
  position: absolute;
  left: 0;
  right: 0;
  top: -26px;
  height: 26px;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 0 12px;
  border-radius: 3px 3px 0 0;
  color: #fff;
  text-shadow: 0 1px 2px rgb(0 0 0 / 0.45);
  transform: rotateX(90deg);
  transform-origin: bottom;
  backface-visibility: hidden;
}
.album-slab-spine-text {
  font-size: 12.5px;
  font-weight: 700;
  letter-spacing: 0.02em;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.album-slab-edge {
  position: absolute;
  left: 0;
  right: 0;
  bottom: -10px;
  height: 10px;
  filter: brightness(0.72);
  transform: rotateX(-90deg);
  transform-origin: top;
  backface-visibility: hidden;
}
.album-slab-cover::after {
  content: '';
  position: absolute;
  inset: 0;
  background: linear-gradient(115deg, transparent calc(var(--sheen, 50%) - 28%), rgb(255 255 255 / 0.22) var(--sheen, 50%), transparent calc(var(--sheen, 50%) + 28%));
  mix-blend-mode: overlay;
  pointer-events: none;
}
.album-slab-inner {
  position: absolute;
  inset: 0;
  display: block;
  border-radius: 3px;
  background: var(--bg-elevated, #1c1c22);
  box-shadow: inset 0 0 0 1px rgb(127 127 127 / 0.25);
  opacity: 0;
}
.album-slab.is-opening .album-slab-inner { opacity: 1; transition: opacity 0.3s; }
.album-slab.is-opening .album-slab-cover {
  transform: translateX(-38%) rotateY(14deg);
  transition: transform 0.48s cubic-bezier(0.22, 1, 0.36, 1);
}
.album-slab-panel {
  position: absolute;
  right: 0;
  top: 0;
  bottom: 0;
  width: 56%;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 16px;
  text-align: center;
}
.album-slab-panel-title {
  color: var(--text-primary, #eee);
  font-size: 15px;
  font-weight: 700;
  line-height: 1.5;
}
@media (prefers-reduced-motion: reduce) {
  .album-slab { filter: none !important; }
}
</style>
