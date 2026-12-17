<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { resolveMotionCoverSrc } from '@/utils/motionCover';

/**
 * Local motion cover: muted, seamless-looping album-folder video overlaid
 * on the static cover. Renders nothing (static cover shows through) when
 * there is no usable local source or playback fails — e.g. a content://
 * URI the WebView cannot play. Pauses whenever `active` goes false
 * (paused playback, cover not on screen, track switch) and while the
 * page is hidden, to save power.
 */
const props = withDefaults(
  defineProps<{
    /** Raw motionCover from the song: content:// URI or file path. */
    src?: string | null;
    /** Play only while true (playing + cover visible). */
    active?: boolean;
  }>(),
  { src: '', active: false },
);

const videoRef = ref<HTMLVideoElement | null>(null);
const failedSrc = ref('');
const pageHidden = ref(false);

const resolvedSrc = computed(() => resolveMotionCoverSrc(props.src));
const visible = computed(() => Boolean(resolvedSrc.value) && failedSrc.value !== resolvedSrc.value);
const shouldPlay = computed(() => visible.value && props.active && !pageHidden.value);

function syncPlayback() {
  const video = videoRef.value;
  if (!video) return;
  if (shouldPlay.value) {
    // Muted autoplay; a rejection (e.g. not yet allowed) is retried on
    // the next active/visibility change, not treated as a hard failure.
    void video.play().catch(() => {});
  } else if (!video.paused) {
    video.pause();
  }
}

function onError() {
  // Unplayable source (common for content:// in a WebView): hide the
  // video so the static cover underneath shows. A new track/src resets
  // this because failedSrc no longer matches.
  failedSrc.value = resolvedSrc.value;
}

function onVisibilityChange() {
  pageHidden.value = typeof document !== 'undefined' && document.hidden;
}

watch([shouldPlay, resolvedSrc], () => syncPlayback(), { flush: 'post' });

onMounted(() => {
  onVisibilityChange();
  document.addEventListener('visibilitychange', onVisibilityChange);
  syncPlayback();
});

onBeforeUnmount(() => {
  document.removeEventListener('visibilitychange', onVisibilityChange);
  videoRef.value?.pause();
});
</script>

<template>
  <video
    v-if="visible"
    :key="resolvedSrc"
    ref="videoRef"
    :src="resolvedSrc"
    class="motion-cover-video"
    data-motion-cover
    loop
    muted
    playsinline
    preload="auto"
    aria-hidden="true"
    @error="onError"
    @canplay="syncPlayback"
  />
</template>

<style scoped>
.motion-cover-video {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  object-fit: cover;
  pointer-events: none;
}
</style>
