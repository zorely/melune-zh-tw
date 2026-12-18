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

/**
 * 沉浸 backdrop 就緒心跳（v2.8.3 封面迴歸修正）：原生影片在 WebView
 * 之後，靜態封面墊底顯示、首幀就緒才退場讓影片露出。首幀事件不是
 * 一次性保證——surface 重建、owner 被搶、解碼錯誤都會讓影片消失，
 * 若就緒旗標不退回，畫面只剩調色盤漸層空白（棕色空白迴歸）。
 * 原生側每約 500ms 重申 show 時會補發首幀事件當心跳；心跳逾時
 * 即判定影片不再真的畫出來，靜態封面與流體背景立即退回墊底。
 */
export const MOTION_BACKDROP_HEARTBEAT_STALE_MS = 1400;

export function isMotionBackdropHeartbeatStale(
  lastHeartbeatAtMs: number,
  nowMs: number,
): boolean {
  if (!lastHeartbeatAtMs) return true;
  return nowMs - lastHeartbeatAtMs > MOTION_BACKDROP_HEARTBEAT_STALE_MS;
}

/**
 * 直式 tall 封面下方延伸版面（v2.8.3 空帶修正）：影片框全寬 3:4
 * 貼頂，底邊以下到螢幕底緣必須由鏡像模糊層＋模糊延伸層連續填滿，
 * 任何螢幕高度都不能留深色空帶、也不能與控制區重疊出硬邊。
 * 鏡像層自影片底邊上方 150px 起重疊、到影片底邊時已完全不透明，
 * 高度一路延伸到槽位底緣；模糊延伸層在影片底邊前後完成淡入。
 * CSS（NowPlayingSheet .art-mirror / is-motion-backdrop-tall）與
 * 這裡的公式必須一致，測試同時斷言兩邊。
 */
export interface TallCoverExtensionLayout {
  /** 影片框底邊（距螢幕頂，px）；螢幕較矮時以螢幕高為上限。 */
  videoBottomPx: number;
  /** 鏡像層頂邊（距螢幕頂，px）。 */
  mirrorTopPx: number;
  /** 鏡像層高度（px），至少延伸到螢幕底緣。 */
  mirrorHeightPx: number;
  /** 鏡像層完全不透明的起點（距螢幕頂，px），不得晚於影片底邊。 */
  mirrorOpaqueFromPx: number;
  /** 模糊延伸層完全不透明的起點（距螢幕頂，px）。 */
  blurOpaqueFromPx: number;
}

export function tallCoverExtensionLayout(
  viewportWidthPx: number,
  viewportHeightPx: number,
): TallCoverExtensionLayout {
  const videoBottomPx = Math.min(viewportHeightPx, (viewportWidthPx * 4) / 3);
  const mirrorTopPx = (viewportWidthPx * 4) / 3 - 150;
  return {
    videoBottomPx,
    mirrorTopPx,
    mirrorHeightPx: Math.max(220, viewportHeightPx - mirrorTopPx),
    mirrorOpaqueFromPx: mirrorTopPx + 150,
    blurOpaqueFromPx: (viewportWidthPx * 4) / 3 + 24,
  };
}

/**
 * 表面仲裁登記表（v2.8.4，真機根因修正）：舊仲裁只記「目前 owner」
 * 一個狀態，迷你播放器（48×48、優先權 50）被全屏蓋住後 hide 把
 * 優先權歸零、播放暫停，但 owner 欄位還留著迷你；全屏表面若因
 * 量測／遮擋判定一時沒送 show，原生就停在「迷你 owner、優先權 0、
 * 已暫停、載入中」的死狀態，沒有任何表面被推舉接管。
 * 新仲裁登記每個可見表面的 claim，永遠推舉優先權最高者；
 * owner 退場（hide／release／被蓋住）立即由次高表面接管並起播，
 * 迷你先佔 → 沉浸接管 → 退回迷你全程不暫停、不重建播放器。
 * 原生 MotionCover.kt 同步同一套規則。
 */
export interface MotionCoverClaim {
  owner: string;
  priority: number;
  visible: boolean;
  active: boolean;
  /** 登記序號：同優先權時最後登記的可見表面勝出。 */
  seq: number;
}

/** 推舉目前應持有共享 overlay 的表面；無可見 claim 時回 null。 */
export function electMotionCoverOwner(
  claims: readonly MotionCoverClaim[],
): MotionCoverClaim | null {
  let best: MotionCoverClaim | null = null;
  for (const claim of claims) {
    if (!claim.visible || !claim.owner) continue;
    if (
      !best ||
      claim.priority > best.priority ||
      (claim.priority === best.priority && claim.seq > best.seq)
    ) {
      best = claim;
    }
  }
  return best;
}

/**
 * 載入看門狗（v2.8.4）：35MB 級 fMP4 若起播卡住（surface 未就緒、
 * 解碼器被佔、moov 在檔尾需 seek），舊版永遠「載入中」且無錯誤。
 * 首幀逾時先自動重試一次（重新 prepare＋重綁 surface），再逾時
 * 明確失敗退回靜態封面，診斷寫明 LOAD_TIMEOUT，不無限載入。
 */
export const MOTION_COVER_LOAD_RETRY_MS = 6000;
export const MOTION_COVER_LOAD_TIMEOUT_MS = 14000;

export type MotionCoverLoadAction = 'wait' | 'retry' | 'fail';

export function motionCoverLoadAction(
  elapsedMs: number,
  firstFrameRendered: boolean,
  retries: number,
): MotionCoverLoadAction {
  if (firstFrameRendered || elapsedMs < 0) return 'wait';
  if (elapsedMs >= MOTION_COVER_LOAD_TIMEOUT_MS) return 'fail';
  if (elapsedMs >= MOTION_COVER_LOAD_RETRY_MS && retries < 1) return 'retry';
  return 'wait';
}

/**
 * Craft Anything 分析參數（學版面參數獨立實作，v2.8.4 套用）：
 * 封面與控制區重疊融合 150dp、主色漸層四階 alpha、控制區佔屏高
 * 約 34.5%、歌詞 24sp／行距 32dp／非高亮縮放 0.98、徽章文字
 * 11sp／圖標 16dp、迷你播放器高 59dp／縮圖 41dp、sheet 圓角
 * 16dp、專輯頁 uber 比例 3.2／底部漸層 150dp／標題 32sp／
 * 播放鈕 36dp。CSS 與測試共用這組常數，避免各處寫死漂移。
 */
export const CRAFT_PLAYER_PARAMS = {
  coverControlOverlapPx: 150,
  vibrantAlphas: [0.94, 0.45, 0.18, 0.08],
  controlsHeightPercent: 0.345,
  lyricsFontPx: 24,
  lyricsLineHeightPx: 32,
  lyricsInactiveScale: 0.98,
  badgeTextPx: 11,
  badgeIconPx: 16,
  miniPlayerHeightPx: 59,
  miniThumbPx: 41,
  sheetCornerRadiusPx: 16,
  albumUberRatio: 3.2,
  albumGradientPx: 150,
  albumTitlePx: 32,
  albumPlayButtonPx: 36,
} as const;
