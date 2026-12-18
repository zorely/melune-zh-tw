import { Capacitor } from '@capacitor/core';

/**
 * Local motion cover (album-folder video) source resolution.
 *
 * The Android scanner hands over either a content:// URI or a file path.
 * - content:// is tried as-is (the WebView may or may not be able to play
 *   it; MotionCover falls back to the static cover on error).
 * - file:// URIs and bare filesystem paths go through Capacitor's
 *   convertFileSrc so the WebView can load them.
 * - blob:/data: pass through (already local).
 * - Remote http(s) URLs are rejected: a local track's cover must never
 *   trigger network traffic (local zero-network rule). The Capacitor
 *   file bridge (localhost/_capacitor_file_) and Tauri asset protocol
 *   are local files served over a loopback-looking URL, so they pass.
 */
export function resolveMotionCoverSrc(raw?: string | null): string {
  const clean = String(raw || '').trim();
  if (!clean) return '';
  if (/^content:/i.test(clean)) return clean;
  if (/^(?:blob|data):/i.test(clean)) return clean;
  if (/^https?:\/\/localhost\/_capacitor_file_\//i.test(clean)) return clean;
  if (/^https?:\/\/asset\.localhost\//i.test(clean)) return clean;
  if (/^https?:\/\//i.test(clean)) return '';
  if (/^file:/i.test(clean)) {
    try {
      return Capacitor.convertFileSrc(clean);
    } catch {
      return clean;
    }
  }
  // Bare filesystem path (/storage/…, C:\…, \\share\…)
  if (/^\//.test(clean) || /^[a-zA-Z]:[\\/]/.test(clean) || /^\\\\/.test(clean)) {
    try {
      return Capacitor.convertFileSrc(clean);
    } catch {
      return clean;
    }
  }
  return '';
}

/**
 * Owner arbitration + obscured-hit classification (v2.8.1), mirrored in
 * MotionCover.kt so the native side enforces the same rule.
 *
 * Surfaces declare a priority: now-playing (portrait / landscape /
 * tablet / lyrics mini) 100, album-detail header 60, shelf / stack /
 * coverflow previews 40. The single native overlay belongs to the
 * highest-priority visible owner; a lower-priority surface that is
 * still mounted behind the sheet (album header, shelf) must not steal
 * it with its periodic re-assert — that flip-flop paused the video and
 * left a static cover on the foreground surface.
 */
export const MOTION_COVER_PRIORITY = {
  nowPlaying: 100,
  albumHeader: 60,
  // Mini player below the album header: on the album page the
  // full-width header keeps the overlay; elsewhere the mini cover
  // moves and hands off to fullscreen without restarting.
  miniPlayer: 50,
  preview: 40,
} as const;

export interface MotionCoverOwnerState {
  owner: string;
  priority: number;
  visible: boolean;
}

/** Whether an incoming show() may take (or keep) the shared overlay. */
export function shouldAcceptMotionCoverShow(
  current: MotionCoverOwnerState,
  incoming: MotionCoverOwnerState,
): boolean {
  if (!incoming.visible) {
    // An obscured/background owner never steals; only the current
    // owner may hide itself with a visible=false show.
    return incoming.owner === current.owner;
  }
  if (!current.owner || !current.visible) return true;
  if (incoming.owner === current.owner) return true;
  return incoming.priority >= current.priority;
}

export type MotionCoverHitRelation =
  | 'self-or-descendant'
  | 'ancestor'
  | 'known-chrome'
  | 'unrelated'
  | 'none';

/**
 * Whether an elementFromPoint hit means the cover is covered by a real
 * modal. Ancestors are not obscurers (the portrait ring slot is
 * pointer-events:none, so hits land on ancestors), and neither is the
 * player's own chrome that intentionally sits over the artwork area:
 * the mini header on the lyrics page (its button covers the mini cover
 * slot), the immersive scrim, and the sheet handle area. Treating the
 * mini header as a modal was why the lyrics-page cover never moved.
 */
export function isMotionCoverObscuredHit(relation: MotionCoverHitRelation): boolean {
  return relation === 'unrelated';
}

/** Selector for player chrome that may legitimately overlap the cover. */
export const MOTION_COVER_CHROME_SELECTOR =
  '[data-motion-cover-chrome], .np-mini-header, .np-immersive-scrim, .np-handle-area, [data-np-cover-badges], .np-cover-style-toggle';

/**
 * Failed-source retry cooldown: one transient decode/surface error used
 * to latch the source as failed forever (JS failedSrc + native
 * failedSrc), so that album's cover never moved again until the app
 * restarted. Both sides now retry after this cooldown, and a fresh
 * surface (owner change / active rising edge) retries immediately.
 */
export const MOTION_COVER_RETRY_COOLDOWN_MS = 5000;

export function motionCoverRetryDue(failedAtMs: number, nowMs: number): boolean {
  if (!failedAtMs) return true;
  return nowMs - failedAtMs >= MOTION_COVER_RETRY_COOLDOWN_MS;
}
