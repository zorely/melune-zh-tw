<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useI18n } from '@/i18n';
import { convertToTraditionalChars, ensureZhConvertLoaded, zhConvertVersion } from '@/utils/zhConvert';
import HrBadge from './HrBadge.vue';
import DolbyAtmosBadge from './DolbyAtmosBadge.vue';
import MotionCover from './MotionCover.vue';
import { coverUrlAtSize } from '@/utils/coverImage';

export interface AlbumShelfItem {
  id: string;
  name: string;
  /** Secondary line (artist, creator, track count...). Falls back to `artist`. */
  subtitle?: string;
  artist?: string;
  coverUrl: string;
  /** Album-level badges (utils/albumBadges policy), set by the caller. */
  isHr?: boolean;
  isDolbyAtmos?: boolean;
  /** Local album-folder motion-cover video URI (centre item plays it). */
  motionCover?: string;
}

const props = withDefaults(
  defineProps<{ items: AlbumShelfItem[]; reducedEffects?: boolean; ariaLabel?: string }>(),
  { reducedEffects: false, ariaLabel: '' },
);
const emit = defineEmits<{ (e: 'select', item: AlbumShelfItem): void }>();
const { t } = useI18n();

// Horizontal record shelf ("唱片架"): albums / playlists stand upright like
// physical boxes on a shelf and scroll sideways. Each box is a CSS-3D slab —
// front cover, a coloured spine strip with vertical title text on its left
// edge, and thickness planes on the right/top edges. rotateY, scale, blur
// and opacity are driven by the scroll position: the centred box faces the
// viewer and stays sharp, boxes to either side angle away and fade into
// depth, with a floor reflection/shadow underneath. Only items near the
// centre are rendered (virtualized), so long lists stay cheap.
const WINDOW = 8; // rendered items on each side of the centre
const scroller = ref<HTMLElement | null>(null);
const scrollLeft = ref(0);
const viewportW = ref(720);
const viewportH = ref(480);
const spineColors = ref<Record<string, string>>({});
const prefersReduced = ref(false);
const effectiveReduced = computed(() => props.reducedEffects || prefersReduced.value);

const coverSize = computed(() =>
  Math.round(Math.max(150, Math.min(viewportH.value * 0.7, viewportW.value * 0.56, 430))),
);
// Boxes overlap like records browsed on a shelf: the scroll travel per item
// is well under the cover width because side boxes are seen at an angle.
const pitch = computed(() => Math.max(64, Math.round(coverSize.value * 0.46)));
const centerIndex = computed(() => (pitch.value ? scrollLeft.value / pitch.value : 0));
const centerItem = computed(() => {
  const i = Math.max(0, Math.min(props.items.length - 1, Math.round(centerIndex.value)));
  return props.items[i] || null;
});
const visible = computed(() => {
  const c = Math.round(centerIndex.value);
  const start = Math.max(0, c - WINDOW);
  const end = Math.min(props.items.length, c + WINDOW + 1);
  return props.items.slice(start, end).map((item, i) => ({ item, index: start + i }));
});
const totalWidth = computed(
  () => Math.max(0, (props.items.length - 1) * pitch.value) + viewportW.value,
);

const centerName = computed(() => {
  void zhConvertVersion.value;
  return centerItem.value ? convertToTraditionalChars(centerItem.value.name || '') : '';
});
const centerSub = computed(() => {
  void zhConvertVersion.value;
  return centerItem.value ? convertToTraditionalChars(subtitleOf(centerItem.value)) : '';
});

function subtitleOf(item: AlbumShelfItem): string {
  return item.subtitle ?? item.artist ?? '';
}

function spineText(item: AlbumShelfItem): string {
  void zhConvertVersion.value;
  const name = convertToTraditionalChars(item.name || '');
  const sub = convertToTraditionalChars(subtitleOf(item));
  return sub ? `${name} · ${sub}` : name;
}

function onScroll() {
  if (!scroller.value) return;
  scrollLeft.value = scroller.value.scrollLeft;
}

function scrollToIndex(index: number, behavior?: ScrollBehavior) {
  const el = scroller.value;
  if (!el) return;
  const target = Math.max(0, Math.min(props.items.length - 1, index));
  el.scrollTo({
    left: target * pitch.value,
    behavior: behavior ?? (effectiveReduced.value ? 'auto' : 'smooth'),
  });
}

function onItemClick(item: AlbumShelfItem, index: number) {
  // Tapping/clicking a side box first glides it to the centre; only the
  // centred box opens. This keeps browsing-by-tap from navigating away.
  if (Math.abs(index - centerIndex.value) > 0.5) {
    scrollToIndex(index);
    return;
  }
  emit('select', item);
}

function onItemFocus(index: number) {
  // D-pad / Tab focus (car, TV, keyboard) centres the focused box so it is
  // always the sharp, front-facing one.
  if (Math.abs(index - centerIndex.value) > 0.5) scrollToIndex(index);
}

function onKeydown(e: KeyboardEvent) {
  const targetEl = e.target as HTMLElement | null;
  const focusedIndex = targetEl?.dataset?.shelfIndex
    ? Number(targetEl.dataset.shelfIndex)
    : null;
  const base = focusedIndex ?? Math.round(centerIndex.value);
  let next: number | null = null;
  if (e.key === 'ArrowRight') next = base + 1;
  else if (e.key === 'ArrowLeft') next = base - 1;
  else if (e.key === 'Home') next = 0;
  else if (e.key === 'End') next = props.items.length - 1;
  else return;
  e.preventDefault();
  const clamped = Math.max(0, Math.min(props.items.length - 1, next));
  scrollToIndex(clamped);
  if (focusedIndex !== null) {
    // Keep keyboard/D-pad focus on the newly centred box.
    void nextTick(() => {
      scroller.value
        ?.querySelector<HTMLElement>(`[data-shelf-index="${clamped}"]`)
        ?.focus({ preventScroll: true });
    });
  }
}

function onWheel(e: WheelEvent) {
  const el = scroller.value;
  if (!el) return;
  // Vertical mouse wheel drives the shelf sideways; trackpad horizontal
  // deltas pass through the same path. At either end, release the wheel so
  // the surrounding page can keep scrolling.
  const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? el.clientWidth : 1;
  const delta = (Math.abs(e.deltaY) >= Math.abs(e.deltaX) ? e.deltaY : e.deltaX) * unit;
  if (!delta) return;
  const max = el.scrollWidth - el.clientWidth;
  if ((el.scrollLeft <= 0 && delta < 0) || (el.scrollLeft >= max - 1 && delta > 0)) return;
  e.preventDefault();
  el.scrollLeft += delta;
}

function itemStyle(index: number): Record<string, string> {
  const offset = index - centerIndex.value; // <0 left of centre, >0 right
  const abs = Math.abs(offset);
  const maxTilt = effectiveReduced.value ? 26 : 56;
  const rotateY = Math.max(-maxTilt, Math.min(maxTilt, offset * -19));
  const scale = Math.max(0.78, 1 - Math.min(abs, 6) * 0.032);
  const depth = -Math.min(abs, 8) * 52;
  const blur = effectiveReduced.value ? 0 : Math.min(6, Math.max(0, (abs - 1.7) * 1.5));
  const brightness = Math.max(0.62, 1 - abs * 0.055);
  const opacity = Math.max(0.28, 1 - abs * 0.09);
  return {
    width: `${coverSize.value}px`,
    height: `${coverSize.value}px`,
    transform:
      `translate(-50%, -50%) translateX(${offset * pitch.value}px) ` +
      `translateZ(${depth}px) rotateY(${rotateY}deg) scale(${scale})`,
    filter: blur > 0.2 ? `blur(${blur.toFixed(1)}px) brightness(${brightness})` : `brightness(${brightness})`,
    opacity: String(opacity),
    zIndex: String(100 - Math.round(abs * 10)),
    '--shadow-opacity': String(Math.max(0.08, 0.34 - abs * 0.04)),
  };
}

function fallbackColor(seed: string): string {
  let h = 0;
  for (let i = 0; i < seed.length; i++) h = (h * 31 + seed.charCodeAt(i)) % 360;
  return `hsl(${h} 42% 38%)`;
}

function spineColor(item: AlbumShelfItem): string {
  return spineColors.value[item.id] || fallbackColor(item.name + subtitleOf(item));
}

function sampleSpineColor(item: AlbumShelfItem) {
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

let resizeObserver: ResizeObserver | null = null;

function measure() {
  const el = scroller.value;
  if (!el) return;
  const oldPitch = pitch.value;
  const idx = oldPitch ? el.scrollLeft / oldPitch : 0;
  viewportW.value = el.clientWidth || viewportW.value;
  viewportH.value = el.clientHeight || viewportH.value;
  // Keep the same box centred when the pitch changes with the viewport.
  void nextTick(() => {
    if (scroller.value && Math.abs(pitch.value - oldPitch) > 0.5) {
      scroller.value.scrollLeft = idx * pitch.value;
      scrollLeft.value = scroller.value.scrollLeft;
    }
  });
}

watch(
  () => props.items.length,
  (len) => {
    if (scrollLeft.value > Math.max(0, (len - 1) * pitch.value)) {
      scrollToIndex(Math.max(0, len - 1), 'auto');
    }
  },
);

onMounted(() => {
  void ensureZhConvertLoaded();
  prefersReduced.value =
    !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ||
    (typeof navigator !== 'undefined' && (navigator.hardwareConcurrency || 8) <= 2);
  measure();
  onScroll();
  scroller.value?.addEventListener('wheel', onWheel, { passive: false });
  if (typeof ResizeObserver !== 'undefined' && scroller.value) {
    resizeObserver = new ResizeObserver(measure);
    resizeObserver.observe(scroller.value);
  }
});

onBeforeUnmount(() => {
  scroller.value?.removeEventListener('wheel', onWheel);
  resizeObserver?.disconnect();
});
</script>

<template>
  <div
    v-if="items.length"
    ref="scroller"
    class="album-shelf"
    data-album-shelf
    tabindex="0"
    role="region"
    :aria-label="ariaLabel || t('album.shelfLabel')"
    @scroll.passive="onScroll"
    @keydown="onKeydown"
  >
    <div class="album-shelf-track" :style="{ width: `${totalWidth}px` }">
      <!-- Virtualized scroll-snap points around the centre (inertia settles
           on the nearest box without rendering a marker per item). -->
      <span
        v-for="{ item, index } in visible"
        :key="`snap-${item.id}`"
        class="album-shelf-snap"
        :style="{ left: `${viewportW / 2 + index * pitch}px` }"
        aria-hidden="true"
      />
      <div class="album-shelf-stage" :style="{ width: `${viewportW}px` }">
        <div class="album-shelf-floor" aria-hidden="true" />
        <button
          v-for="{ item, index } in visible"
          :key="item.id"
          type="button"
          class="album-shelf-item"
          :class="{ 'is-center': Math.abs(index - centerIndex) <= 0.5 }"
          :style="itemStyle(index)"
          :data-shelf-index="index"
          :aria-label="spineText(item)"
          @click="onItemClick(item, index)"
          @focus="onItemFocus(index)"
        >
          <span class="album-shelf-shadow" aria-hidden="true" />
          <span
            v-if="!effectiveReduced && item.coverUrl && Math.abs(index - centerIndex) <= 3"
            class="album-shelf-reflection"
            aria-hidden="true"
          >
            <img :src="coverUrlAtSize(item.coverUrl, 720)" alt="" loading="lazy" decoding="async" draggable="false" />
          </span>
          <span class="album-shelf-cover">
            <img
              v-if="item.coverUrl"
              :src="coverUrlAtSize(item.coverUrl, 720)"
              alt=""
              loading="lazy"
              decoding="async"
              draggable="false"
              @load="sampleSpineColor(item)"
            />
            <span v-else class="album-shelf-placeholder" :style="{ background: spineColor(item) }">
              {{ spineText(item) }}
            </span>
            <span class="album-shelf-spine" :style="{ background: spineColor(item) }">
              <span class="album-shelf-spine-text">{{ spineText(item) }}</span>
            </span>
            <MotionCover
              v-if="item.motionCover && Math.abs(index - centerIndex) <= 0.5 && !effectiveReduced"
              :src="item.motionCover"
              :active="Math.abs(index - centerIndex) <= 0.08"
              data-shelf-motion-cover
            />
            <span v-if="item.isHr || item.isDolbyAtmos" class="album-shelf-badges">
              <DolbyAtmosBadge v-if="item.isDolbyAtmos" data-shelf-atmos-badge />
              <HrBadge v-if="item.isHr" data-shelf-hr-badge />
            </span>
          </span>
          <span
            class="album-shelf-edge album-shelf-edge-right"
            :style="{ background: spineColor(item) }"
            aria-hidden="true"
          />
          <span
            class="album-shelf-edge album-shelf-edge-top"
            :style="{ background: spineColor(item) }"
            aria-hidden="true"
          />
        </button>
        <div v-if="centerItem" class="album-shelf-caption" aria-hidden="true">
          <div class="album-shelf-caption-name">{{ centerName }}</div>
          <div v-if="centerSub" class="album-shelf-caption-sub">{{ centerSub }}</div>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.album-shelf {
  height: clamp(300px, 58vh, 560px);
  overflow-x: auto;
  overflow-y: hidden;
  overscroll-behavior-x: contain;
  scroll-snap-type: x proximity;
  scrollbar-width: none;
  -webkit-overflow-scrolling: touch;
  touch-action: pan-x pan-y;
  border-radius: 18px;
  outline: none;
}
.album-shelf::-webkit-scrollbar { display: none; }
.album-shelf:focus-visible {
  outline: 3px solid var(--accent, #888);
  outline-offset: 2px;
}
/* Portrait phones: a shorter shelf that never breaks the page layout. */
@media (orientation: portrait) {
  .album-shelf { height: clamp(280px, 46vh, 440px); }
}
/* Landscape phones / car head units: use the width, keep clear of chrome. */
@media (orientation: landscape) and (max-height: 520px) {
  .album-shelf { height: clamp(220px, 74vh, 380px); }
}
/* Wide desktop windows get a taller stage. */
@media (min-width: 1200px) {
  .album-shelf { height: clamp(420px, 62vh, 620px); }
}
.album-shelf-track {
  position: relative;
  height: 100%;
}
.album-shelf-snap {
  position: absolute;
  top: 0;
  width: 2px;
  height: 1px;
  scroll-snap-align: center;
}
.album-shelf-stage {
  position: sticky;
  left: 0;
  height: 100%;
  perspective: 1100px;
  transform-style: preserve-3d;
  overflow: hidden;
  background:
    radial-gradient(120% 90% at 50% 30%, rgb(127 127 127 / 0.14), transparent 62%),
    linear-gradient(to bottom, transparent 72%, rgb(127 127 127 / 0.16) 100%);
}
.album-shelf-floor {
  position: absolute;
  left: 0;
  right: 0;
  bottom: 12%;
  height: 1px;
  background: linear-gradient(to right, transparent, rgb(127 127 127 / 0.35), transparent);
}
.album-shelf-item {
  position: absolute;
  left: 50%;
  top: 45%;
  margin: 0;
  padding: 0;
  border: 0;
  background: transparent;
  cursor: pointer;
  transform-style: preserve-3d;
  will-change: transform, filter, opacity;
  -webkit-tap-highlight-color: transparent;
}
.album-shelf-item:focus-visible {
  outline: 3px solid var(--accent, #888);
  outline-offset: 5px;
  border-radius: 6px;
}
.album-shelf-cover {
  position: absolute;
  inset: 0;
  display: block;
  overflow: hidden;
  border-radius: 4px;
  background: var(--bg-subtle, #222);
  box-shadow: 0 22px 44px rgb(0 0 0 / 0.38);
}
.album-shelf-cover > img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
  pointer-events: none;
}
.album-shelf-placeholder {
  display: flex;
  height: 100%;
  align-items: center;
  justify-content: center;
  padding: 18px 18px 18px 52px;
  color: #fff;
  text-shadow: 0 1px 3px rgb(0 0 0 / 0.5);
  font-size: 16px;
  font-weight: 700;
  line-height: 1.5;
  text-align: center;
}
/* Spine strip on the left edge of the box, vertical title like a record
   sleeve spine; colour sampled from the cover art. */
.album-shelf-spine {
  position: absolute;
  left: 0;
  top: 0;
  bottom: 0;
  width: clamp(26px, 11%, 38px);
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 10px 0;
  color: #fff;
  text-shadow: 0 1px 2px rgb(0 0 0 / 0.55);
  box-shadow: inset -6px 0 10px rgb(0 0 0 / 0.28), inset 1px 0 0 rgb(255 255 255 / 0.22);
  overflow: hidden;
}
.album-shelf-badges {
  color: #fff;
  filter: drop-shadow(0 1px 2px rgba(0, 0, 0, 0.55));
  position: absolute;
  right: 8px;
  bottom: 8px;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  z-index: 2;
}
.album-shelf-spine-text {
  writing-mode: vertical-rl;
  text-orientation: mixed;
  max-height: 100%;
  font-size: 12.5px;
  font-weight: 700;
  letter-spacing: 0.06em;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
/* Box thickness: right and top planes folded back in 3D. */
.album-shelf-edge {
  position: absolute;
  display: block;
  filter: brightness(0.62);
  backface-visibility: hidden;
}
.album-shelf-edge-right {
  left: 100%;
  top: 0;
  width: 18px;
  height: 100%;
  transform-origin: left center;
  transform: rotateY(90deg);
}
.album-shelf-edge-top {
  left: 0;
  bottom: 100%;
  width: 100%;
  height: 14px;
  transform-origin: center bottom;
  transform: rotateX(90deg);
}
.album-shelf-shadow {
  position: absolute;
  left: 4%;
  right: -4%;
  top: calc(100% + 8px);
  height: 24px;
  border-radius: 50%;
  background: radial-gradient(50% 50% at 50% 50%, rgb(0 0 0 / 0.85), transparent 70%);
  filter: blur(10px);
  opacity: var(--shadow-opacity, 0.3);
  pointer-events: none;
}
.album-shelf-reflection {
  position: absolute;
  left: 0;
  right: 0;
  top: calc(100% + 10px);
  height: 36%;
  overflow: hidden;
  opacity: 0.32;
  pointer-events: none;
  -webkit-mask-image: linear-gradient(to bottom, rgb(0 0 0 / 0.55), transparent 82%);
  mask-image: linear-gradient(to bottom, rgb(0 0 0 / 0.55), transparent 82%);
}
.album-shelf-reflection img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
  transform: scaleY(-1);
  pointer-events: none;
}
.album-shelf-caption {
  position: absolute;
  left: 16px;
  right: 16px;
  bottom: 10px;
  z-index: 300;
  text-align: center;
  pointer-events: none;
}
.album-shelf-caption-name {
  color: var(--text-primary, #eee);
  font-size: 15.5px;
  font-weight: 700;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  text-shadow: 0 1px 8px rgb(0 0 0 / 0.25);
}
.album-shelf-caption-sub {
  color: var(--text-secondary, #999);
  font-size: 12.5px;
  margin-top: 1px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
@media (prefers-reduced-motion: reduce) {
  .album-shelf-item { filter: none !important; }
  .album-shelf-reflection { display: none; }
}
</style>
