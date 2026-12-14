<script setup lang="ts">
import { onMounted, onUnmounted, ref } from 'vue';
import { Icon } from '@iconify/vue';
import iconChevronLeft from '@iconify/icons-tabler/chevron-left';
import iconChevronRight from '@iconify/icons-tabler/chevron-right';

withDefaults(
  defineProps<{
    title: string;
    actionLabel?: string;
    clickableTitle?: boolean;
  }>(),
  {
    actionLabel: '',
    clickableTitle: false,
  },
);

const emit = defineEmits<{
  'title-click': [];
  'action-click': [];
}>();

const scrollerRef = ref<HTMLElement | null>(null);
const canScrollLeft = ref(false);
const canScrollRight = ref(false);
let resizeObserver: ResizeObserver | null = null;

function updateScrollBounds() {
  const el = scrollerRef.value;
  if (!el) return;
  canScrollLeft.value = el.scrollLeft > 6;
  canScrollRight.value = el.scrollLeft + el.clientWidth < el.scrollWidth - 6;
}

function scrollByPage(direction: -1 | 1) {
  const el = scrollerRef.value;
  if (!el) return;
  const delta = Math.max(280, Math.round(el.clientWidth * 0.78)) * direction;
  el.scrollBy({ left: delta, behavior: 'smooth' });
}

function onShelfWheel(e: WheelEvent) {
  const el = scrollerRef.value;
  if (!el) return;
  // Support Shift + vertical wheel OR native trackpad horizontal swipe smoothly
  if (e.shiftKey && Math.abs(e.deltaY) > 0) {
    e.preventDefault();
    el.scrollLeft += e.deltaY;
    updateScrollBounds();
  }
}

onMounted(() => {
  updateScrollBounds();
  if (typeof ResizeObserver !== 'undefined' && scrollerRef.value) {
    resizeObserver = new ResizeObserver(() => updateScrollBounds());
    resizeObserver.observe(scrollerRef.value);
  }
});

onUnmounted(() => {
  resizeObserver?.disconnect();
  resizeObserver = null;
});
</script>

<template>
  <section class="group/shelf relative min-w-0 w-full max-w-full" data-desktop-horizontal-shelf>
    <div class="flex items-center justify-between gap-3 mb-3.5 min-w-0">
      <button
        v-if="clickableTitle"
        type="button"
        class="dt-apple-section-title min-w-0 inline-flex items-center gap-1 bg-transparent border-0 p-0 hover:am-accent-text cursor-pointer transition-colors duration-120"
        @click="emit('title-click')"
      >
        <span class="truncate">{{ title }}</span>
        <Icon :icon="iconChevronRight" class="w-4.5 h-4.5 text-[var(--text-tertiary)] shrink-0 translate-y-[0.5px]" />
      </button>
      <h2 v-else class="dt-apple-section-title min-w-0 truncate">
        {{ title }}
      </h2>

      <div class="flex items-center gap-2 shrink-0">
        <slot name="header-extra" />
        <div
          v-if="canScrollLeft || canScrollRight"
          class="hidden sm:inline-flex items-center gap-1 mr-1"
        >
          <button
            type="button"
            class="w-6.5 h-6.5 rounded-full border border-[var(--hairline)] bg-[var(--bg-card)] hover:bg-[var(--dt-hover-row)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] disabled:opacity-30 flex items-center justify-center cursor-pointer transition-colors duration-120"
            :disabled="!canScrollLeft"
            aria-label="向左滾動"
            @click="scrollByPage(-1)"
          >
            <Icon :icon="iconChevronLeft" class="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            class="w-6.5 h-6.5 rounded-full border border-[var(--hairline)] bg-[var(--bg-card)] hover:bg-[var(--dt-hover-row)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] disabled:opacity-30 flex items-center justify-center cursor-pointer transition-colors duration-120"
            :disabled="!canScrollRight"
            aria-label="向右滾動"
            @click="scrollByPage(1)"
          >
            <Icon :icon="iconChevronRight" class="w-3.5 h-3.5" />
          </button>
        </div>
        <button
          v-if="actionLabel"
          type="button"
          class="text-[12.5px] font-semibold am-accent-text hover:underline bg-transparent border-0 p-0 cursor-pointer whitespace-nowrap shrink-0"
          data-shelf-action-btn
          @click="emit('action-click')"
        >
          {{ actionLabel }}
        </button>
      </div>
    </div>

    <div class="relative min-w-0 overflow-hidden">
      <button
        v-if="canScrollLeft"
        type="button"
        class="dt-popover absolute left-2 top-[40%] -translate-y-1/2 z-20 w-8 h-8 rounded-full flex items-center justify-center text-[var(--text-primary)] opacity-0 group-hover/shelf:opacity-100 hover:scale-105 active:scale-95 transition-all duration-120 cursor-pointer"
        aria-label="向左滾動"
        @click="scrollByPage(-1)"
      >
        <Icon :icon="iconChevronLeft" class="w-4.5 h-4.5" />
      </button>

      <div
        ref="scrollerRef"
        class="dt-no-scrollbar flex gap-4 overflow-x-auto scroll-smooth pb-1 pr-1"
        @scroll.passive="updateScrollBounds"
        @wheel="onShelfWheel"
      >
        <slot />
      </div>

      <button
        v-if="canScrollRight"
        type="button"
        class="dt-popover absolute right-2 top-[40%] -translate-y-1/2 z-20 w-8 h-8 rounded-full flex items-center justify-center text-[var(--text-primary)] opacity-0 group-hover/shelf:opacity-100 hover:scale-105 active:scale-95 transition-all duration-120 cursor-pointer"
        aria-label="向右滾動"
        @click="scrollByPage(1)"
      >
        <Icon :icon="iconChevronRight" class="w-4.5 h-4.5" />
      </button>
    </div>
  </section>
</template>
