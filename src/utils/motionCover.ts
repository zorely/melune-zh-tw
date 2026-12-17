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
