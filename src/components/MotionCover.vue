<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, useId, watch } from 'vue';
import {
  MOTION_COVER_CHROME_SELECTOR,
  MOTION_COVER_PRIORITY,
  MOTION_COVER_RETRY_COOLDOWN_MS,
  isMotionCoverObscuredHit,
  resolveMotionCoverSrc,
  type MotionCoverHitRelation,
} from '@/utils/motionCover';
import {
  isLocalMotionCoverNativeSrc,
  motionCoverNative,
  motionCoverPayloadChanged,
  type MotionCoverShowOptions,
} from '@/native/echoSystem';

/**
 * Local motion cover: muted, seamless-looping album-folder video overlaid
 * on the static cover.
 *
 * Android (v2.4): Apple animated covers are usually HEVC, which the
 * WebView cannot decode, so playback is native — MotionCoverPlugin plays
 * the local file with Media3 ExoPlayer into a TextureView overlaid
 * exactly on this component's rect. This component renders only an
 * invisible anchor for measuring, tracks the rect every animation frame
 * while it moves (carousel swipe, sheet drag, mode transitions), and
 * forwards rect/alpha/active plus the badge-row rect (clipped out of the
 * native overlay so badges show through). The overlay never intercepts
 * touches, so cover tap/swipe gestures are unaffected. It hides while
 * the heart burst or a modal covers the artwork, and on any native
 * playback error, leaving the static cover.
 *
 * Non-Android (desktop/browser): the original WebView <video> path.
 * Pauses whenever `active` goes false or the page is hidden.
 */
const props = withDefaults(
  defineProps<{
    /** Raw motionCover from the song: content:// URI or file path. */
    src?: string | null;
    /** Play only while true (playing + cover visible). */
    active?: boolean;
    /**
     * Fullscreen backdrop mode (v2.5, immersive now-playing): native
     * video behind the transparent WebView, controls/gradient over it.
     * Emits `ready` on first frame so the caller can drop its static
     * cover / fluid background only once video is actually showing.
     */
    backdrop?: boolean;
    /**
     * Cover palette colours for the native backdrop gradient (v2.6.3):
     * the aspect-fit video no longer fills the screen, so the area
     * around it is filled natively with a darkened palette gradient
     * instead of blank/white space.
     */
    backdropColors?: string[];
    /**
     * Owner-arbitration priority (v2.8.1): now-playing 100, album
     * header 60, shelf/stack previews 40. A lower-priority surface
     * mounted behind the sheet cannot steal the shared native overlay
     * from the foreground owner.
     */
    priority?: number;
    /**
     * 直式 tall 封面框（v2.8.2 定版）：全寬 3:4 貼頂，主體不裁；
     * 下半部由呼叫端的鏡像模糊層＋漸層融合。方形版不帶此旗標，
     * 維持全框 aspect-fit＋模糊延伸。
     */
    tallFrame?: boolean;
    /**
     * 是否登記仲裁 claim（v2.8.4）：迷你播放器在全屏開啟時、專輯
     * 頁在全屏開啟時 claim=false，背景表面不登記、不佔 owner、
     * 不暫停前景；退回時 claim 恢復並由原生登記表推舉接管。
     */
    claim?: boolean;
    /** 表面標籤（診斷 owner 顯示，如 mini／np-cover／album）。 */
    label?: string;
  }>(),
  {
    src: '',
    active: false,
    backdrop: false,
    backdropColors: undefined,
    priority: MOTION_COVER_PRIORITY.preview,
    tallFrame: false,
    claim: true,
    label: 'surface',
  },
);

// ready 同時是心跳：原生側每次重申 show 都補發首幀事件，呼叫端
// 以心跳逾時判定影片是否還真的畫著（v2.8.3 封面迴歸修正）。
// error 讓呼叫端立即退回靜態封面墊底，不等心跳逾時。
const emit = defineEmits<{ ready: [src: string]; error: [src: string] }>();

const useNative = motionCoverNative.isSupported();
const owner = `motion-cover-${props.label}-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;
const pageHidden = ref(false);
const failedSrc = ref('');
let failedRetryTimer: ReturnType<typeof setTimeout> | null = null;

/**
 * A playback error used to latch failedSrc forever: the same album
 * cover never moved again until the app restarted, even when the
 * error was transient (decoder contention during rotation, surface
 * teardown). Retry after a cooldown; a new src or an active rising
 * edge also clears the latch immediately.
 */
function latchFailed(src: string) {
  failedSrc.value = src;
  if (failedRetryTimer) clearTimeout(failedRetryTimer);
  failedRetryTimer = setTimeout(() => {
    failedRetryTimer = null;
    if (failedSrc.value === src) failedSrc.value = '';
  }, MOTION_COVER_RETRY_COOLDOWN_MS);
}

// --- WebView <video> path (non-Android) -----------------------------------
const videoRef = ref<HTMLVideoElement | null>(null);
const resolvedSrc = computed(() => resolveMotionCoverSrc(props.src));
const webVisible = computed(
  () => !useNative && Boolean(resolvedSrc.value) && failedSrc.value !== resolvedSrc.value,
);
const webShouldPlay = computed(() => webVisible.value && props.active && !pageHidden.value);

function syncWebPlayback() {
  const video = videoRef.value;
  if (!video) return;
  if (webShouldPlay.value) {
    // Muted autoplay; a rejection (e.g. not yet allowed) is retried on
    // the next active/visibility change, not treated as a hard failure.
    void video.play().catch(() => {});
  } else if (!video.paused) {
    video.pause();
  }
}

function onWebError() {
  // Unplayable source: hide the video so the static cover underneath
  // shows. A new track/src resets this (failedSrc no longer matches).
  latchFailed(resolvedSrc.value);
  emit('error', resolvedSrc.value);
}

// --- Native overlay path (Android) ----------------------------------------
const rootRef = ref<HTMLElement | null>(null);
const nativeSrc = computed(() => {
  const clean = String(props.src || '').trim();
  return useNative && isLocalMotionCoverNativeSrc(clean) ? clean : '';
});
const nativeVisible = computed(
  () => Boolean(nativeSrc.value) && failedSrc.value !== nativeSrc.value,
);

let rafId = 0;
let loopRunning = false;
let lastPayload: MotionCoverShowOptions | null = null;
let lastSentAt = 0;
let lastModalCheckAt = 0;
let modalObscured = false;
let intersectionObserver: IntersectionObserver | null = null;
let removeErrorListener: (() => void) | null = null;
let removeFirstFrameListener: (() => void) | null = null;
let unmounted = false;

function hideNative() {
  if (lastPayload) {
    motionCoverNative.hide(owner);
    lastPayload = null;
  }
}

/** True when something outside the artwork (modal, mini header) covers it. */
function checkModalObscured(parent: HTMLElement, rect: DOMRect, maxFraction = 1): boolean {
  const now = performance.now();
  if (now - lastModalCheckAt < 200) return modalObscured;
  lastModalCheckAt = now;
  const cx = rect.left + rect.width / 2;
  modalObscured = [0.25, 0.5, 0.75].filter((f) => f <= maxFraction).some((fraction) => {
    const y = rect.top + rect.height * fraction;
    if (cx < 0 || y < 0 || cx > window.innerWidth || y > window.innerHeight) return false;
    const hit = document.elementFromPoint(cx, y) as HTMLElement | null;
    // v2.6.2 root cause (square cover never moved): the portrait ring
    // slot box is pointer-events:none, so elementFromPoint can never
    // hit the artwork itself — it lands on an ANCESTOR (stage host /
    // pane / sheet). Ancestors are not obscurers; only an unrelated
    // element stacked above the cover (a real modal) is.
    // v2.8.1: the player's own chrome is not an obscurer either — on
    // the lyrics page the mini-header button sits exactly over the
    // mini cover slot, and treating it as a modal hid the overlay
    // there permanently (lyrics-page cover never moved).
    let relation: MotionCoverHitRelation = 'none';
    if (hit) {
      if (hit === parent || parent.contains(hit)) relation = 'self-or-descendant';
      else if (hit.contains(parent)) relation = 'ancestor';
      else if (hit.closest(MOTION_COVER_CHROME_SELECTOR)) relation = 'known-chrome';
      else relation = 'unrelated';
    }
    return isMotionCoverObscuredHit(relation);
  });
  return modalObscured;
}

/**
 * Measures the anchor and forwards the overlay payload when it changed.
 * Returns whether the cover is on screen (the rAF loop stops when it is
 * not; IntersectionObserver / prop changes restart it).
 */
function measureAndSync(): boolean {
  const el = rootRef.value;
  const parent = el?.parentElement;
  if (!props.claim) {
    // 背景表面不登記 claim：只撤銷自己，絕不佔 owner 或暫停前景。
    hideNative();
    return true;
  }
  if (!el || !parent || !nativeVisible.value) {
    hideNative();
    return false;
  }
  const rect = el.getBoundingClientRect();
  const onScreen =
    rect.width >= 8 &&
    rect.height >= 8 &&
    rect.bottom > 0 &&
    rect.right > 0 &&
    rect.top < window.innerHeight &&
    rect.left < window.innerWidth;
  if (!onScreen || pageHidden.value) {
    hideNative();
    return onScreen;
  }

  // Effective opacity: multiply the ancestor chain so sheet fades and
  // carousel slot opacity apply to the overlay exactly as to the cover.
  let alpha = 1;
  let node: HTMLElement | null = el;
  while (node && node !== document.body) {
    const style = getComputedStyle(node);
    if (style.display === 'none' || style.visibility === 'hidden') {
      hideNative();
      return false;
    }
    const opacity = parseFloat(style.opacity);
    if (!Number.isNaN(opacity)) alpha *= opacity;
    node = node.parentElement;
  }

  // A faded-out stage (immersive slot shrunk to the mini header,
  // hidden landscape sub-mode, sheet fully dragged away) must not
  // claim the shared overlay with alpha≈0 and starve the surface that
  // is actually on screen.
  if (alpha <= 0.02) {
    hideNative();
    return true;
  }

  const scale = rect.width / (el.offsetWidth || rect.width);
  const cornerRadius =
    (parseFloat(getComputedStyle(parent).borderTopLeftRadius) || 22) * scale;

  // Badge row inside the cover: clipped out of the native overlay.
  // Backdrop mode needs no notch: badges/controls render in the WebView
  // above the behind-WebView video.
  let badge: MotionCoverShowOptions['badge'] = null;
  const badgeEl = props.backdrop ? null : parent.querySelector('[data-np-cover-badges]');
  if (badgeEl) {
    const badgeRect = badgeEl.getBoundingClientRect();
    if (badgeRect.width > 0 && badgeRect.height > 0) {
      const pad = 1;
      badge = {
        x: badgeRect.left - rect.left - pad,
        y: badgeRect.top - rect.top - pad,
        width: badgeRect.width + pad * 2,
        height: badgeRect.height + pad * 2,
        radius: 6 * scale,
      };
    }
  }

  // Immersive fullscreen cover: the native overlay sits above the WebView
  // and would cover the blurred scrim + controls in the lower half. Clip
  // the overlay out from where the scrim blur takes over (scrim top + 26%
  // of its height, under the gradient mask) so the dynamic cover plays in
  // the sharp upper region and the blurred static cover + controls show
  // through below — the Apple Music immersive look without covering UI.
  let modalMaxFraction = 1;
  // v2.5: the old scrim notch (video only in the sharp upper region,
  // blurred static cover below) is gone in backdrop mode — the video
  // fills the screen and the gradient scrim composites over it.
  const scrimEl = props.backdrop
    ? null
    : el.closest('.np-content')?.querySelector('[data-np-immersive-scrim]');
  if (scrimEl) {
    const scrimRect = scrimEl.getBoundingClientRect();
    if (scrimRect.width > 0 && scrimRect.height > 0) {
      const notchTop = scrimRect.top - rect.top + scrimRect.height * 0.26;
      if (notchTop > 0 && notchTop < rect.height) {
        badge = {
          x: 0,
          y: notchTop,
          width: rect.width,
          height: rect.height - notchTop,
          radius: 0,
        };
        modalMaxFraction = Math.max(0.1, notchTop / rect.height - 0.05);
      }
    }
  }

  // Heart burst sits above the cover in the WebView; hide the overlay
  // for its brief animation instead of covering it.
  const heartObscured = !props.backdrop && Boolean(parent.querySelector('.heart-burst-overlay'));
  const visible =
    props.backdrop ||
    (!heartObscured && !checkModalObscured(parent, rect, modalMaxFraction));
  if (!visible) {
    // v2.6.2 root cause (landscape/square static): an obscured owner
    // (album shelf/stack behind the sheet, the other orientation's
    // stage) must NOT send show() — the native side took it as the new
    // currentOwner with desiredVisible=false and hid the overlay, then
    // fought the foreground owner every 500ms re-assert. Obscured
    // owners only hide themselves (native hide is owner-checked) and
    // keep measuring so they recover when uncovered.
    hideNative();
    return true;
  }

  // Backdrop mode sends the whole viewport rect explicitly instead of
  // the anchor's, whose slot may be a transformed square mid-hero-morph.
  // v2.6.3: the native side aspect-fits the video inside that rect
  // (whole frame, never cropped) over a palette-gradient extension.
  const payload: MotionCoverShowOptions = {
    owner,
    src: nativeSrc.value,
    x: props.backdrop ? 0 : rect.left,
    y: props.backdrop ? 0 : rect.top,
    width: props.backdrop ? window.innerWidth : rect.width,
    height: props.backdrop ? window.innerHeight : rect.height,
    cornerRadius: props.backdrop ? 0 : cornerRadius,
    alpha,
    active: Boolean(props.active) && visible,
    visible,
    dpr: window.devicePixelRatio || 1,
    badge,
    backdrop: Boolean(props.backdrop),
    priority: props.priority,
    backdropColors: props.backdrop ? props.backdropColors : undefined,
  };
  // Re-assert periodically even when nothing changed (v2.6.1): the
  // native overlay is a single shared surface — another MotionCover
  // owner (shelf/coverflow behind the sheet, the other orientation's
  // stage during rotation) can steal or hide it, and payload dedup
  // would otherwise never send again, leaving a static cover in
  // landscape. 500ms is far below any visible cadence and the native
  // side no-ops identical rects.
  const now = performance.now();
  if (motionCoverPayloadChanged(lastPayload, payload) || now - lastSentAt > 500) {
    motionCoverNative.show(payload);
    lastPayload = payload;
    lastSentAt = now;
  }
  return true;
}

let recheckTimer: ReturnType<typeof setTimeout> | null = null;

function startLoop() {
  if (!useNative || unmounted || loopRunning || !nativeVisible.value) return;
  if (recheckTimer) {
    clearTimeout(recheckTimer);
    recheckTimer = null;
  }
  loopRunning = true;
  const tick = () => {
    if (unmounted || !nativeVisible.value) {
      loopRunning = false;
      hideNative();
      return;
    }
    let onScreen = true;
    try {
      onScreen = measureAndSync();
    } catch {
      // 量測例外不能殺死 rAF 迴圈：舊版迴圈一死，全屏表面永遠
      // 不送 show，原生停在迷你 owner 優先權 0 的死狀態。
      onScreen = true;
    }
    if (!onScreen && !pageHidden.value) {
      // Cover off screen / display:none ancestor (sheet closed,
      // hidden stage): drop to a slow recheck instead of stopping
      // outright. IntersectionObserver alone missed wake-ups when
      // the anchor was recreated or the stage toggled via
      // transform/opacity, leaving the loop dead and the cover
      // static until a prop happened to change (v2.8.2). This is a
      // measure retry, not a show re-assert: off-screen owners
      // still only hide themselves.
      loopRunning = false;
      recheckTimer = setTimeout(() => {
        recheckTimer = null;
        startLoop();
      }, 600);
      return;
    }
    rafId = requestAnimationFrame(tick);
  };
  rafId = requestAnimationFrame(tick);
}

function onViewportResize() {
  // Rotation / foldable resize: force a fresh rect next frame and make
  // sure the measuring loop is alive to send it.
  lastPayload = null;
  startLoop();
}

function onVisibilityChange() {
  pageHidden.value = typeof document !== 'undefined' && document.hidden;
  if (pageHidden.value) {
    hideNative();
  } else {
    startLoop();
    syncWebPlayback();
  }
}

watch([webShouldPlay, resolvedSrc], () => syncWebPlayback(), { flush: 'post' });
watch(nativeVisible, () => {
  // The anchor element is recreated when nativeVisible toggles; keep the
  // IntersectionObserver pointed at the live element, and restart the
  // measuring loop directly (failed-source cooldown ending must not
  // depend on the observer's initial callback firing).
  if (intersectionObserver && rootRef.value) {
    intersectionObserver.disconnect();
    intersectionObserver.observe(rootRef.value);
  }
  startLoop();
}, { flush: 'post' });
watch(
  () => [props.src, props.active, props.backdrop, props.backdropColors?.join(','), props.priority, props.claim],
  (next, prev) => {
    // Returning to this surface (sheet reopened, rotation back,
    // lyrics -> cover) retries a previously failed source at once
    // instead of waiting out the cooldown.
    if (next[1] && !prev?.[1] && failedSrc.value) failedSrc.value = '';
    lastPayload = null;
    startLoop();
  },
  { flush: 'post' },
);

onMounted(() => {
  onVisibilityChange();
  document.addEventListener('visibilitychange', onVisibilityChange);
  window.addEventListener('resize', onViewportResize);
  window.addEventListener('orientationchange', onViewportResize);
  syncWebPlayback();
  if (useNative) {
    void motionCoverNative
      .onError((ev) => {
        if (ev.owner !== owner || ev.src !== nativeSrc.value) return;
        // Unplayable (revoked grant, unsupported codec, deleted file):
        // drop the overlay; the static cover shows. A new src retries.
        // 同步通知呼叫端退回靜態封面墊底（backdrop 就緒旗標），
        // 否則影片沒了、靜態封面卻還被就緒門控藏著，只剩空白。
        latchFailed(ev.src);
        hideNative();
        emit('error', ev.src);
      })
      .then((remove) => {
        if (unmounted) remove();
        else removeErrorListener = remove;
      });
    void motionCoverNative
      .onFirstFrame((ev) => {
        if (ev.owner !== owner || ev.src !== nativeSrc.value) return;
        emit('ready', ev.src);
      })
      .then((remove) => {
        if (unmounted) remove();
        else removeFirstFrameListener = remove;
      });
    if (typeof IntersectionObserver !== 'undefined' && rootRef.value) {
      intersectionObserver = new IntersectionObserver(
        (entries) => {
          if (entries.some((entry) => entry.isIntersecting)) startLoop();
        },
        { threshold: 0 },
      );
      intersectionObserver.observe(rootRef.value);
    }
    startLoop();
  }
});

onBeforeUnmount(() => {
  unmounted = true;
  document.removeEventListener('visibilitychange', onVisibilityChange);
  window.removeEventListener('resize', onViewportResize);
  window.removeEventListener('orientationchange', onViewportResize);
  videoRef.value?.pause();
  if (failedRetryTimer) clearTimeout(failedRetryTimer);
  if (recheckTimer) clearTimeout(recheckTimer);
  if (useNative) {
    cancelAnimationFrame(rafId);
    loopRunning = false;
    intersectionObserver?.disconnect();
    removeErrorListener?.();
    removeFirstFrameListener?.();
    motionCoverNative.release(owner);
  }
});
</script>

<template>
  <div
    v-if="useNative && nativeVisible"
    ref="rootRef"
    class="motion-cover-anchor"
    :class="{ 'is-tall-frame': tallFrame }"
    data-motion-cover
    aria-hidden="true"
  />
  <video
    v-else-if="webVisible"
    :key="resolvedSrc"
    ref="videoRef"
    :src="resolvedSrc"
    class="motion-cover-video"
    :class="{ 'is-tall-frame': tallFrame }"
    data-motion-cover
    loop
    muted
    playsinline
    preload="auto"
    aria-hidden="true"
    @error="onWebError"
    @canplay="syncWebPlayback(); emit('ready', resolvedSrc)"
  />
</template>

<style scoped>
.motion-cover-anchor,
.motion-cover-video {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  pointer-events: none;
}

.motion-cover-video {
  /* v2.6.3 aspect-fit: whole frame visible; the blurred static-cover
     extension underneath fills the remaining area. */
  object-fit: contain;
}

/* 直式 tall：全寬 3:4 貼頂（寬=螢幕寬、高=寬×4/3），不裁主體 */
.motion-cover-anchor.is-tall-frame,
.motion-cover-video.is-tall-frame {
  inset: auto;
  top: 0;
  left: 0;
  width: 100%;
  height: min(calc(100vw * 4 / 3), 100%);
}
.motion-cover-video.is-tall-frame {
  object-fit: cover;
  object-position: center top;
}
</style>
