import type { LyricLine } from '@/types/music';
import type { LyricFontSize, LyricRenderMode } from '@/stores/settings';
import { sanitizeLyricFontPx } from '@/utils/playerUi';

export interface CanvasLyricToken {
  text: string;
  x: number;
  width: number;
  startMs: number;
  durationMs: number;
}

export interface CanvasWrappedRow {
  text: string;
  x: number;
  y: number; // relative to line top
  width: number;
  lineHeight: number;
  tokens: CanvasLyricToken[];
}

export interface CanvasLyricLineLayout {
  index: number;
  startMs: number;
  y: number;
  height: number;
  centerY: number;
  mainRows: CanvasWrappedRow[];
  romaRows: CanvasWrappedRow[];
  transRows: CanvasWrappedRow[];
  hasWords: boolean;
}

export interface CanvasLyricMetrics {
  mainFontSize: number;
  mainLineHeight: number;
  mainFont: string;
  romaFontSize: number;
  romaLineHeight: number;
  romaFont: string;
  romaGap: number;
  transFontSize: number;
  transLineHeight: number;
  transFont: string;
  transGap: number;
  lineGap: number;
  padX: number;
  topPadding: number;
  bottomPadding: number;
  anchorRatio: number;
}

export interface CanvasLyricDocumentLayout {
  lines: CanvasLyricLineLayout[];
  totalHeight: number;
  metrics: CanvasLyricMetrics;
}

export type TextWidthMeasurer = (text: string, font: string) => number;

const SYSTEM_FONT_FAMILY =
  '-apple-system, BlinkMacSystemFont, "SF Pro Display", "PingFang SC", "HarmonyOS Sans SC", "MiSans", "Noto Sans CJK SC", "Noto Sans SC", sans-serif';

export function resolveCanvasLyricMetrics(options: {
  /** v2.8.1 數值字級（px）；舊分級字串仍相容。 */
  fontSize: LyricFontSize | number;
  compact?: boolean;
  centered?: boolean;
  viewportHeight: number;
  renderMode?: LyricRenderMode;
}): CanvasLyricMetrics {
  const vh = Math.max(240, options.viewportHeight || 640);
  // 設定字級 px 為基準：直屏歌詞頁直接用設定值，compact 縮小、
  // centered 依視窗高度在設定值基礎上放大。
  const basePx =
    typeof options.fontSize === 'number'
      ? sanitizeLyricFontPx(options.fontSize)
      : sanitizeLyricFontPx(undefined, options.fontSize);
  let mainFontSize = basePx;
  let transFontSize = Math.max(12, Math.round(basePx * 0.56 * 10) / 10);

  if (options.compact) {
    mainFontSize = Math.round(basePx * 0.84 * 10) / 10;
    transFontSize = Math.max(11.5, Math.round(mainFontSize * 0.62 * 10) / 10);
  } else if (options.centered) {
    const vhBase = Math.max(22, Math.min(38, Math.round(vh * 0.058)));
    mainFontSize = Math.max(basePx, Math.min(44, vhBase + (basePx - 24)));
    transFontSize = Math.max(13, Math.round(mainFontSize * 0.56));
  }

  // Craft 參數：歌詞 24sp 行距 32dp（比例 32/24），字級放大時等比。
  const mainLineHeight = Math.max(32, Math.round(mainFontSize * (32 / 24)));
  const romaFontSize = Math.max(11.5, Math.round((transFontSize - 1) * 10) / 10);
  const romaLineHeight = Math.round(romaFontSize * 1.38);
  const transLineHeight = Math.round(transFontSize * 1.42);
  const lineGap = options.compact ? 20 : 28;
  const padX = options.compact ? (options.centered ? 20 : 18) : options.centered ? 32 : 26;
  const anchorRatio = options.compact && options.centered ? 0.44 : options.centered ? 0.42 : options.compact ? 0.38 : 0.32;

  return {
    mainFontSize,
    mainLineHeight,
    mainFont: `700 ${mainFontSize}px ${SYSTEM_FONT_FAMILY}`,
    romaFontSize,
    romaLineHeight,
    romaFont: `500 ${romaFontSize}px ${SYSTEM_FONT_FAMILY}`,
    romaGap: 4,
    transFontSize,
    transLineHeight,
    transFont: `500 ${transFontSize}px ${SYSTEM_FONT_FAMILY}`,
    transGap: 6,
    lineGap,
    padX,
    topPadding: Math.round(vh * anchorRatio),
    bottomPadding: Math.round(vh * 0.52),
    anchorRatio,
  };
}

function tokenizePlainText(text: string): string[] {
  if (!text) return [];
  return text.match(/[A-Za-z0-9'’-]+|\s+|./gu) || [text];
}

function wrapTokensToRows(
  rawTokens: Array<{ text: string; startMs: number; durationMs: number }>,
  maxWidth: number,
  font: string,
  lineHeight: number,
  padX: number,
  centered: boolean,
  viewportWidth: number,
  measure: TextWidthMeasurer,
  alignRight = false,
): CanvasWrappedRow[] {
  const safeMaxW = Math.max(80, maxWidth);
  const rows: Array<{ tokens: Array<{ text: string; width: number; startMs: number; durationMs: number }>; width: number }> = [];
  let curTokens: Array<{ text: string; width: number; startMs: number; durationMs: number }> = [];
  let curWidth = 0;

  const flushRow = () => {
    if (!curTokens.length) return;
    // Trim trailing whitespace width on wrapped line ends
    while (curTokens.length > 1 && /^\s+$/.test(curTokens[curTokens.length - 1].text)) {
      const popped = curTokens.pop()!;
      curWidth = Math.max(0, curWidth - popped.width);
    }
    rows.push({ tokens: curTokens, width: curWidth });
    curTokens = [];
    curWidth = 0;
  };

  for (const tok of rawTokens) {
    if (!tok.text) continue;
    const isSpace = /^\s+$/.test(tok.text);
    if (isSpace && curTokens.length === 0) continue;

    const tokW = measure(tok.text, font);

    // If a single token itself exceeds maxWidth, split by character proportionally
    if (tokW > safeMaxW && tok.text.length > 1) {
      if (curTokens.length > 0) flushRow();
      const chars = Array.from(tok.text);
      const perCharDur = tok.durationMs / Math.max(1, chars.length);
      for (let ci = 0; ci < chars.length; ci += 1) {
        const ch = chars[ci];
        const cw = measure(ch, font);
        if (curWidth + cw > safeMaxW && curTokens.length > 0) {
          flushRow();
        }
        curTokens.push({
          text: ch,
          width: cw,
          startMs: tok.startMs + Math.round(ci * perCharDur),
          durationMs: Math.max(1, Math.round(perCharDur)),
        });
        curWidth += cw;
      }
      continue;
    }

    if (curWidth + tokW > safeMaxW && curTokens.length > 0) {
      flushRow();
      if (isSpace) continue;
    }

    curTokens.push({
      text: tok.text,
      width: tokW,
      startMs: tok.startMs,
      durationMs: tok.durationMs,
    });
    curWidth += tokW;
  }

  flushRow();

  return rows.map((r, rIdx) => {
    const startX = centered
      ? Math.max(padX, (viewportWidth - r.width) / 2)
      : alignRight
        ? Math.max(padX, viewportWidth - padX - r.width)
        : padX;
    let cursorX = startX;
    const positioned: CanvasLyricToken[] = r.tokens.map((t) => {
      const item: CanvasLyricToken = {
        text: t.text,
        x: cursorX,
        width: t.width,
        startMs: t.startMs,
        durationMs: t.durationMs,
      };
      cursorX += t.width;
      return item;
    });
    return {
      text: positioned.map((t) => t.text).join(''),
      x: startX,
      y: rIdx * lineHeight,
      width: r.width,
      lineHeight,
      tokens: positioned,
    };
  });
}

export function layoutLyricLines(
  lines: readonly LyricLine[],
  options: {
    viewportWidth: number;
    viewportHeight: number;
    fontSize: LyricFontSize | number;
    showTranslation: boolean;
    showRomanization?: boolean;
    compact?: boolean;
    centered?: boolean;
    renderMode?: LyricRenderMode;
  },
  measure: TextWidthMeasurer,
): CanvasLyricDocumentLayout {
  const metrics = resolveCanvasLyricMetrics(options);
  const maxWidth = Math.max(100, options.viewportWidth - metrics.padX * 2);
  const centered = Boolean(options.centered);
  const laidOut: CanvasLyricLineLayout[] = [];
  let cursorY = metrics.topPadding;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const hasWords = Boolean(line.words && line.words.length > 0);
    const mainRawTokens = hasWords
      ? line.words!.map((w) => ({ text: w.text, startMs: w.startMs, durationMs: w.durationMs }))
      : tokenizePlainText(line.text).map((text) => ({ text, startMs: line.startMs, durationMs: 0 }));

    // Duet: the non-primary singer's lines (TTML agent) sit right-aligned,
    // Apple Music style; centered layouts keep everything centered.
    const alignRight = !centered && line.duetSide === 'right';
    const mainRows = wrapTokensToRows(
      mainRawTokens,
      maxWidth,
      metrics.mainFont,
      metrics.mainLineHeight,
      metrics.padX,
      centered,
      options.viewportWidth,
      measure,
      alignRight,
    );

    const mainHeight = Math.max(metrics.mainLineHeight, mainRows.length * metrics.mainLineHeight);
    let romaRows: CanvasWrappedRow[] = [];
    let romaHeight = 0;

    if (options.showRomanization !== false && line.romanization?.trim()) {
      const romaTokens = tokenizePlainText(line.romanization.trim()).map((text) => ({
        text,
        startMs: line.startMs,
        durationMs: 0,
      }));
      romaRows = wrapTokensToRows(
        romaTokens,
        maxWidth,
        metrics.romaFont,
        metrics.romaLineHeight,
        metrics.padX,
        centered,
        options.viewportWidth,
        measure,
        alignRight,
      );
      romaHeight = romaRows.length > 0 ? metrics.romaGap + romaRows.length * metrics.romaLineHeight : 0;
    }

    let transRows: CanvasWrappedRow[] = [];
    let transHeight = 0;

    if (options.showTranslation && line.translation?.trim()) {
      const transTokens = tokenizePlainText(line.translation.trim()).map((text) => ({
        text,
        startMs: line.startMs,
        durationMs: 0,
      }));
      transRows = wrapTokensToRows(
        transTokens,
        maxWidth,
        metrics.transFont,
        metrics.transLineHeight,
        metrics.padX,
        centered,
        options.viewportWidth,
        measure,
        alignRight,
      );
      transHeight = transRows.length > 0 ? metrics.transGap + transRows.length * metrics.transLineHeight : 0;
    }

    const totalLineHeight = mainHeight + romaHeight + transHeight;
    laidOut.push({
      index: i,
      startMs: line.startMs,
      y: cursorY,
      height: totalLineHeight,
      centerY: cursorY + mainHeight * 0.5,
      mainRows,
      romaRows,
      transRows,
      hasWords,
    });

    cursorY += totalLineHeight + metrics.lineGap;
  }

  return {
    lines: laidOut,
    totalHeight: cursorY + metrics.bottomPadding,
    metrics,
  };
}

/**
 * Computes the horizontal lit pixel width from `row.x` for smooth left-to-right karaoke fill.
 */
export function computeRowKaraokeSweepWidth(row: CanvasWrappedRow, nowMs: number): number {
  if (!row.tokens.length) return 0;
  let litEnd = row.x;
  for (let i = 0; i < row.tokens.length; i += 1) {
    const tok = row.tokens[i];
    const dur = Math.max(1, tok.durationMs);
    if (nowMs >= tok.startMs + dur) {
      litEnd = tok.x + tok.width;
    } else if (nowMs > tok.startMs) {
      const progress = Math.max(0, Math.min(1, (nowMs - tok.startMs) / dur));
      litEnd = tok.x + tok.width * progress;
      break;
    } else {
      break;
    }
  }
  return Math.max(0, Math.min(row.width, litEnd - row.x));
}

export function getTargetLineAlpha(
  index: number,
  activeIndex: number,
  userScrolling: boolean,
): number {
  if (index === activeIndex) return 1;
  if (userScrolling) return 0.72;
  const diff = Math.abs(index - activeIndex);
  if (diff === 1) return 0.48;
  if (diff === 2) return 0.28;
  return 0.16;
}

/**
 * Smoothly converges per-line opacities so line transitions NEVER produce a 1-frame dark flash.
 * Returns `true` if any line opacity is still converging.
 */
export function stepLineAlphas(
  alphas: Float32Array,
  activeIndex: number,
  userScrolling: boolean,
  dtSec: number,
  snap = false,
): boolean {
  const blend = snap ? 1 : 1 - Math.exp(-10.5 * Math.max(0.001, Math.min(0.05, dtSec)));
  let moving = false;
  for (let i = 0; i < alphas.length; i += 1) {
    const target = getTargetLineAlpha(i, activeIndex, userScrolling);
    const cur = alphas[i];
    const diff = target - cur;
    if (snap || Math.abs(diff) < 0.004) {
      alphas[i] = target;
    } else {
      alphas[i] = cur + diff * blend;
      moving = true;
    }
  }
  return moving;
}

/**
 * Hit-tests a document-space Y coordinate (`tapY + scrollY`) against laid-out lyric lines.
 */
export function hitTestLyricLine(
  doc: CanvasLyricDocumentLayout,
  docY: number,
  hitPaddingY = 14,
): CanvasLyricLineLayout | null {
  for (let i = 0; i < doc.lines.length; i += 1) {
    const line = doc.lines[i];
    if (docY >= line.y - hitPaddingY && docY <= line.y + line.height + hitPaddingY) {
      return line;
    }
  }
  return null;
}

export function computeDesiredScrollY(
  doc: CanvasLyricDocumentLayout,
  activeIndex: number,
  viewportHeight: number,
): number {
  const maxScroll = Math.max(0, doc.totalHeight - viewportHeight);
  if (activeIndex < 0 || activeIndex >= doc.lines.length) {
    return 0;
  }
  const line = doc.lines[activeIndex];
  const anchorY = viewportHeight * doc.metrics.anchorRatio;
  return Math.max(0, Math.min(maxScroll, line.y - anchorY));
}

export interface CanvasLyricColors {
  activeRgb: string;
  highlightRgb: string;
  inactiveRgb: string;
  subRgb: string;
}

export interface CanvasRenderParams {
  ctx: CanvasRenderingContext2D;
  doc: CanvasLyricDocumentLayout;
  viewportWidth: number;
  viewportHeight: number;
  scrollY: number;
  activeIndex: number;
  hoverIndex?: number;
  theme?: 'dark' | 'light';
  userScrolling?: boolean;
  nowMs: number;
  alphas: Float32Array;
  renderMode: LyricRenderMode;
  edgeMaskGradient?: CanvasGradient | null;
  /** Cover-adaptive ink (v2.5); absent = classic white/dark ink. */
  colors?: CanvasLyricColors | null;
  /** Blur lines away from the active one (Apple Duo look, v2.5). */
  distanceBlur?: boolean;
}

function formatLyricTimestamp(ms: number): string {
  const sec = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`;
}

function drawRoundedRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  const radius = Math.min(r, w * 0.5, h * 0.5);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + w - radius, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + radius);
  ctx.lineTo(x + w, y + h - radius);
  ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h);
  ctx.lineTo(x + radius, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - radius);
  ctx.lineTo(x, y + radius);
  ctx.quadraticCurveTo(x, y, x + radius, y);
  ctx.closePath();
}

/**
 * Single-pass hardware 2D Canvas lyric renderer:
 * - Zero DOM mutations per frame, zero CSS scale glyph re-rasterization, zero Skia layer thrash.
 * - True left-to-right horizontal clip sweep for KRC word-by-word karaoke.
 * - Supports both dark (immersion/OLED) and light (Apple macOS frosted glass) ink themes + desktop hover timestamp pill.
 * - Built-in soft vertical fade edges via single destination-in pass.
 */
export function renderLyricCanvas(params: CanvasRenderParams): void {
  const {
    ctx,
    doc,
    viewportWidth,
    viewportHeight,
    scrollY,
    activeIndex,
    hoverIndex = -1,
    theme = 'dark',
    nowMs,
    alphas,
    renderMode,
  } = params;
  ctx.clearRect(0, 0, viewportWidth, viewportHeight);
  if (!doc.lines.length) return;

  const isLight = theme === 'light';
  // Cover-adaptive ink only on the dark immersive backdrop; the light
  // desktop theme keeps its dark ink for contrast.
  const coverColors = !isLight ? params.colors : null;
  const inkRgb = isLight ? '15, 23, 42' : coverColors?.inactiveRgb || '255, 255, 255';
  const activeRgb = isLight ? inkRgb : coverColors?.activeRgb || inkRgb;
  const highlightRgb = isLight ? inkRgb : coverColors?.highlightRgb || activeRgb;
  const transRgb = isLight ? '51, 65, 85' : coverColors?.subRgb || '255, 255, 255';

  const { metrics } = doc;
  ctx.textBaseline = 'top';
  ctx.textAlign = 'left';

  const cullTop = scrollY - 96;
  const cullBottom = scrollY + viewportHeight + 96;

  for (let i = 0; i < doc.lines.length; i += 1) {
    const line = doc.lines[i];
    if (line.y + line.height < cullTop) continue;
    if (line.y > cullBottom) break;

    const screenY = line.y - scrollY;
    const isActive = i === activeIndex;
    const isHovered = i === hoverIndex;
    const rawAlpha = i < alphas.length ? alphas[i] : getTargetLineAlpha(i, activeIndex, false);
    const baseAlpha = isHovered ? Math.max(rawAlpha, 0.88) : isLight ? Math.max(0.28, rawAlpha) : rawAlpha;
    const useKaraoke = renderMode === 'karaoke' && isActive && line.hasWords;

    // Apple Duo distance blur: lines two or more away from the active
    // line soften progressively (alpha fade alone reads flat). Canvas
    // filter is Chromium-supported; guard for engines without it.
    const lineDistance = Math.abs(i - activeIndex);
    const blurPx =
      params.distanceBlur && !params.userScrolling && activeIndex >= 0
        ? lineDistance >= 4
          ? 3.2
          : lineDistance === 3
            ? 2.1
            : lineDistance === 2
              ? 1.1
              : 0
        : 0;
    if (blurPx > 0 && 'filter' in ctx) {
      try {
        ctx.filter = `blur(${blurPx.toFixed(1)}px)`;
      } catch {
        // filter unsupported: alpha fade still applies
      }
    }

    // Subtle Apple macOS hover highlight pill + seek timestamp hint
    if (isHovered) {
      const boxPadX = Math.max(8, metrics.padX - 10);
      const boxY = screenY - 7;
      const boxW = Math.max(40, viewportWidth - boxPadX * 2);
      const boxH = line.height + 14;
      ctx.save();
      drawRoundedRectPath(ctx, boxPadX, boxY, boxW, boxH, 12);
      ctx.fillStyle = isLight ? 'rgba(15, 23, 42, 0.055)' : 'rgba(255, 255, 255, 0.09)';
      ctx.fill();

      const stamp = formatLyricTimestamp(line.startMs);
      ctx.font = `600 10.5px ${SYSTEM_FONT_FAMILY}`;
      const stampW = ctx.measureText(stamp).width;
      const pillW = stampW + 12;
      const pillH = 18;
      const pillX = boxPadX + boxW - pillW - 8;
      const pillY = boxY + 8;
      drawRoundedRectPath(ctx, pillX, pillY, pillW, pillH, 9);
      ctx.fillStyle = isLight ? 'rgba(52, 86, 190, 0.12)' : 'rgba(255, 255, 255, 0.16)';
      ctx.fill();
      ctx.fillStyle = isLight ? 'rgba(37, 70, 178, 0.95)' : 'rgba(255, 255, 255, 0.92)';
      ctx.fillText(stamp, pillX + 6, pillY + 3.5);
      ctx.restore();
    }

    ctx.font = metrics.mainFont;

    // Stereo lyric glow (v2.5): the active line gets a soft cover-colored
    // halo + drop shadow for depth (dark stage / landscape included).
    if (isActive && !isLight) {
      ctx.shadowColor = `rgba(${highlightRgb}, 0.55)`;
      ctx.shadowBlur = 18;
      ctx.shadowOffsetY = 2;
    }

    if (useKaraoke) {
      // Pass 1: Soft translucent base text for unsung syllables
      const unsungAlpha = Math.max(0.28, baseAlpha * 0.36);
      ctx.fillStyle = `rgba(${inkRgb}, ${unsungAlpha.toFixed(3)})`;
      for (let r = 0; r < line.mainRows.length; r += 1) {
        const row = line.mainRows[r];
        ctx.fillText(row.text, row.x, screenY + row.y);
      }

      // Pass 2: Pure crisp left-to-right clipped sweep per wrapped row
      ctx.fillStyle = `rgba(${highlightRgb}, ${Math.min(1, baseAlpha).toFixed(3)})`;
      for (let r = 0; r < line.mainRows.length; r += 1) {
        const row = line.mainRows[r];
        const sweepW = computeRowKaraokeSweepWidth(row, nowMs);
        if (sweepW <= 0.25) continue;
        if (sweepW >= row.width - 0.25) {
          ctx.fillText(row.text, row.x, screenY + row.y);
        } else {
          ctx.save();
          ctx.beginPath();
          ctx.rect(row.x - 1, screenY + row.y - 4, sweepW + 1, row.lineHeight + 8);
          ctx.clip();
          ctx.fillText(row.text, row.x, screenY + row.y);
          ctx.restore();
        }
      }
    } else {
      ctx.fillStyle = `rgba(${isActive ? activeRgb : inkRgb}, ${baseAlpha.toFixed(3)})`;
      // Craft 參數：非高亮行縮放 0.98、高亮 1.0，焦點自然浮出。
      const inactiveScale = isActive ? 1 : 0.98;
      const canScale = inactiveScale !== 1 && typeof ctx.translate === 'function' && typeof ctx.scale === 'function';
      if (canScale) {
        const cx = viewportWidth / 2;
        const cy = screenY + metrics.mainLineHeight / 2;
        ctx.save();
        ctx.translate(cx, cy);
        ctx.scale(inactiveScale, inactiveScale);
        ctx.translate(-cx, -cy);
      }
      for (let r = 0; r < line.mainRows.length; r += 1) {
        const row = line.mainRows[r];
        ctx.fillText(row.text, row.x, screenY + row.y);
      }
      if (canScale) ctx.restore();
    }

    ctx.shadowColor = 'transparent';
    ctx.shadowBlur = 0;
    ctx.shadowOffsetY = 0;

    const mainHeightPx = Math.max(metrics.mainLineHeight, line.mainRows.length * metrics.mainLineHeight);
    let secondaryOffsetY = mainHeightPx;

    if (line.romaRows.length > 0) {
      secondaryOffsetY += metrics.romaGap;
      const romaAlpha = Math.max(isLight ? 0.22 : 0.10, baseAlpha * (isActive ? 0.68 : 0.56));
      ctx.font = metrics.romaFont;
      ctx.fillStyle = `rgba(${transRgb}, ${romaAlpha.toFixed(3)})`;
      for (let r = 0; r < line.romaRows.length; r += 1) {
        const row = line.romaRows[r];
        ctx.fillText(row.text, row.x, screenY + secondaryOffsetY + row.y);
      }
      secondaryOffsetY += line.romaRows.length * metrics.romaLineHeight;
    }

    if (line.transRows.length > 0) {
      secondaryOffsetY += metrics.transGap;
      const transAlpha = Math.max(isLight ? 0.24 : 0.10, baseAlpha * (isActive ? 0.78 : 0.72));
      ctx.font = metrics.transFont;
      ctx.fillStyle = `rgba(${transRgb}, ${transAlpha.toFixed(3)})`;
      for (let r = 0; r < line.transRows.length; r += 1) {
        const row = line.transRows[r];
        ctx.fillText(row.text, row.x, screenY + secondaryOffsetY + row.y);
      }
    }
    if (blurPx > 0 && 'filter' in ctx) {
      try {
        ctx.filter = 'none';
      } catch {
        // ignore
      }
    }
  }

  // Soft Apple Music top/bottom feathered fade right inside the single Canvas (zero CSS mask flicker!)
  if (params.edgeMaskGradient) {
    ctx.save();
    ctx.globalCompositeOperation = 'destination-in';
    ctx.fillStyle = params.edgeMaskGradient;
    ctx.fillRect(0, 0, viewportWidth, viewportHeight);
    ctx.restore();
  }
}
