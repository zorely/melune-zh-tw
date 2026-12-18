import type { LyricLine, Song } from '@/types/music';

export interface FoliaMosaicTile {
  key: string;
  song: Song;
  queueIndex: number;
  badge: string;
  isCurrent: boolean;
}

export interface FoliaMosaicColumn {
  colIndex: number;
  tiles: FoliaMosaicTile[];
}

export interface Folia2DCell {
  key: string;
  col: number;
  row: number;
  x: number;
  y: number;
  song: Song;
  queueIndex: number;
  badge: string;
  isCurrent: boolean;
}

export interface Folia2DHeroRect {
  col: number;
  row: number;
  x: number;
  y: number;
  width: number;
  height: number;
  song: Song;
  queueIndex: number;
  badge: string;
}

export interface Folia2DLayout {
  cols: number;
  rows: number;
  cellSize: number;
  gap: number;
  stride: number;
  worldWidth: number;
  worldHeight: number;
  hero: Folia2DHeroRect;
  /** All deterministic 1x1 background cells (excluding the 4 cells spanned by the flush 2x2 hero). */
  cells: Folia2DCell[];
}

/**
 * Formats a 0-based queue index into Folia's thin track index badge ("01", "09", "42", "1082").
 */
export function formatTrackIndexBadge(index: number): string {
  const n = Number.isFinite(index) ? Math.max(0, Math.floor(index)) + 1 : 1;
  return n < 10 ? `0${n}` : String(n);
}

/**
 * Computes a deterministic 2D grid layout for the Folia album mosaic wall:
 * - Scales smoothly in BOTH X and Y (9x5 minimum for small queues, up to 41x25+ for 1,000+ track queues).
 * - Places the currently playing song as a FLUSH 2x2 grid-aligned hero tile (zero floating overlap!).
 * - Keeps surrounding cell coordinates and `:key`s deterministic so tapping another track NEVER
 *   destroys & remounts the surrounding wall images (zero flicker!).
 */
export function computeFolia2DLayout(
  queue: readonly Song[],
  currentIndex: number,
  cellSizePx = 112,
  gapPx = 4,
): Folia2DLayout | null {
  const len = queue.length;
  if (len === 0) return null;

  const cellSize = Math.max(84, Math.min(168, Math.round(cellSizePx) || 112));
  const rawGap = Number.isFinite(gapPx) ? Math.round(gapPx) : 4;
  const gap = Math.max(0, Math.min(8, rawGap));
  const stride = cellSize + gap;
  const safeCur = currentIndex >= 0 && currentIndex < len ? currentIndex : 0;

  // Minimum 9x5 (45 slots) guarantees lush 2D panning in all 4 directions even on small queues
  const minSlots = 45;
  const targetSlots = Math.max(minSlots, len + 3);
  const cols = Math.max(9, Math.ceil(Math.sqrt(targetSlots * 1.65)));
  const rows = Math.max(5, Math.ceil(targetSlots / cols));

  // Choose flush 2x2 hero origin on the grid with >= 1 surrounding ring on all 4 sides
  let heroCol: number;
  let heroRow: number;
  if (len <= minSlots - 4) {
    heroCol = Math.floor((cols - 2) / 2);
    heroRow = Math.floor((rows - 2) / 2);
  } else {
    const rawCol = safeCur % cols;
    const rawRow = Math.floor(safeCur / cols);
    heroCol = Math.max(1, Math.min(cols - 3, rawCol));
    heroRow = Math.max(1, Math.min(rows - 3, rawRow));
  }

  const isHeroCell = (c: number, r: number) =>
    c >= heroCol && c <= heroCol + 1 && r >= heroRow && r <= heroRow + 1;

  // For queues larger than the visible ring, collect the up-to-3 songs whose deterministic cell falls
  // under the 2x2 hero span so they are placed cleanly into reserved tail cells (100% of tracks reachable).
  const displacedIndices: number[] = [];
  if (len > minSlots - 4) {
    for (let r = heroRow; r <= heroRow + 1; r += 1) {
      for (let c = heroCol; c <= heroCol + 1; c += 1) {
        const idx = r * cols + c;
        if (idx < len && idx !== safeCur) {
          displacedIndices.push(idx);
        }
      }
    }
  }

  const cells: Folia2DCell[] = [];
  let displacedCursor = 0;

  for (let r = 0; r < rows; r += 1) {
    for (let c = 0; c < cols; c += 1) {
      if (isHeroCell(c, r)) continue;
      const linearIdx = r * cols + c;
      let qIdx: number;
      if (len <= minSlots - 4) {
        qIdx = linearIdx % len;
      } else if (linearIdx < len) {
        qIdx = linearIdx;
      } else if (displacedCursor < displacedIndices.length) {
        qIdx = displacedIndices[displacedCursor++];
      } else {
        qIdx = linearIdx % len;
      }
      const song = queue[qIdx];
      if (!song) continue;
      // Stable key tied to physical grid coordinate + song id so switching currentIndex NEVER remounts tiles!
      cells.push({
        key: `f2d-${c}-${r}-${song.id}`,
        col: c,
        row: r,
        x: c * stride,
        y: r * stride,
        song,
        queueIndex: qIdx,
        badge: formatTrackIndexBadge(qIdx),
        isCurrent: qIdx === safeCur,
      });
    }
  }

  const heroSong = queue[safeCur];
  const hero: Folia2DHeroRect = {
    col: heroCol,
    row: heroRow,
    x: heroCol * stride,
    y: heroRow * stride,
    width: cellSize * 2 + gap,
    height: cellSize * 2 + gap,
    song: heroSong,
    queueIndex: safeCur,
    badge: formatTrackIndexBadge(safeCur),
  };

  return {
    cols,
    rows,
    cellSize,
    gap,
    stride,
    worldWidth: cols * stride - gap,
    worldHeight: rows * stride - gap,
    hero,
    cells,
  };
}

export function clampFoliaZoom(zoom: number): number {
  if (!Number.isFinite(zoom)) return 1;
  return Math.max(0.65, Math.min(1.85, Number(zoom.toFixed(4))));
}

/**
 * Computes zoomed world camera keeping the cursor point `(anchorX, anchorY)` stationary on screen.
 */
export function computeZoomedFoliaCamera(
  layout: Folia2DLayout,
  camX: number,
  camY: number,
  prevZoom: number,
  nextZoom: number,
  anchorX: number,
  anchorY: number,
  viewportW: number,
  viewportH: number,
  edgePad = 16,
): { camX: number; camY: number; zoom: number } {
  const z0 = clampFoliaZoom(prevZoom);
  const z1 = clampFoliaZoom(nextZoom);
  const worldX = (anchorX - camX) / z0;
  const worldY = (anchorY - camY) / z0;
  const rawX = anchorX - worldX * z1;
  const rawY = anchorY - worldY * z1;
  const clamped = clampFoliaCamera(layout, rawX, rawY, viewportW, viewportH, edgePad, z1);
  return {
    camX: clamped.camX,
    camY: clamped.camY,
    zoom: z1,
  };
}

/**
 * 2D viewport virtualizer: returns ONLY the 1x1 cells overlapping the visible camera window
 * plus `overscan` ring of cells (~24–38 tiles max even for a 1,000-song queue!).
 */
export function computeVisibleFoliaCells(
  layout: Folia2DLayout | null,
  camX: number,
  camY: number,
  viewportW: number,
  viewportH: number,
  overscan = 1,
  zoom = 1,
): Folia2DCell[] {
  if (!layout || viewportW <= 0 || viewportH <= 0) return [];
  const z = clampFoliaZoom(zoom);
  const pad = Math.max(0, overscan) * layout.stride;
  const viewLeft = -camX / z - pad;
  const viewTop = -camY / z - pad;
  const viewRight = (-camX + viewportW) / z + pad;
  const viewBottom = (-camY + viewportH) / z + pad;

  const out: Folia2DCell[] = [];
  for (const cell of layout.cells) {
    if (
      cell.x + layout.cellSize >= viewLeft &&
      cell.x <= viewRight &&
      cell.y + layout.cellSize >= viewTop &&
      cell.y <= viewBottom
    ) {
      out.push(cell);
    }
  }
  return out;
}

/**
 * Computes clamped camera (camX, camY) that centers the hero 2x2 tile cleanly inside the viewport.
 */
export function computeCenteredHeroCamera(
  layout: Folia2DLayout,
  viewportW: number,
  viewportH: number,
  zoom = 1,
): { camX: number; camY: number } {
  const z = clampFoliaZoom(zoom);
  const heroCx = (layout.hero.x + layout.hero.width / 2) * z;
  const heroCy = (layout.hero.y + layout.hero.height / 2) * z;
  const rawX = viewportW / 2 - heroCx;
  const rawY = viewportH / 2 - heroCy;
  return clampFoliaCamera(layout, rawX, rawY, viewportW, viewportH, 12, z);
}

/**
 * Clamps 2D camera coordinates within world boundaries (with soft edge bleed padding).
 */
export function clampFoliaCamera(
  layout: Folia2DLayout,
  camX: number,
  camY: number,
  viewportW: number,
  viewportH: number,
  edgePad = 12,
  zoom = 1,
): { camX: number; camY: number } {
  const z = clampFoliaZoom(zoom);
  const scaledW = layout.worldWidth * z;
  const scaledH = layout.worldHeight * z;
  const maxX = scaledW < viewportW ? (viewportW - scaledW) / 2 + edgePad : edgePad;
  const minX = scaledW < viewportW ? (viewportW - scaledW) / 2 - edgePad : Math.min(maxX, viewportW - scaledW - edgePad);
  const maxY = scaledH < viewportH ? (viewportH - scaledH) / 2 + edgePad : edgePad;
  const minY = scaledH < viewportH ? (viewportH - scaledH) / 2 - edgePad : Math.min(maxY, viewportH - scaledH - edgePad);
  return {
    camX: Math.max(minX, Math.min(maxX, camX)),
    camY: Math.max(minY, Math.min(maxY, camY)),
  };
}

/**
 * Legacy 1D helper preserved for backwards-compatible unit tests & fallback callers.
 */
export function buildFoliaMosaicColumns(
  queue: readonly Song[],
  currentIndex: number,
  columnCount = 12,
  rows = 3,
): FoliaMosaicColumn[] {
  const len = queue.length;
  if (len === 0) return [];

  const safeRows = Math.max(1, Math.min(4, Math.floor(rows) || 3));
  const safeCols = Math.max(3, Math.min(24, Math.floor(columnCount) || 12));
  const totalSlots = safeCols * safeRows;
  const safeCur = currentIndex >= 0 && currentIndex < len ? currentIndex : 0;

  let startOffset = 0;
  if (len > totalSlots) {
    const half = Math.floor(totalSlots / 2);
    startOffset = Math.max(0, Math.min(len - totalSlots, safeCur - half));
  } else {
    const midSlot = Math.floor(totalSlots / 2);
    startOffset = ((safeCur - midSlot) % len + len) % len;
  }

  const columns: FoliaMosaicColumn[] = [];
  for (let col = 0; col < safeCols; col += 1) {
    const tiles: FoliaMosaicTile[] = [];
    for (let row = 0; row < safeRows; row += 1) {
      const slot = col * safeRows + row;
      const queueIndex = len > totalSlots ? startOffset + slot : (startOffset + slot) % len;
      const song = queue[queueIndex];
      if (!song) continue;
      tiles.push({
        key: `fm-${col}-${row}-${queueIndex}-${song.id}`,
        song,
        queueIndex,
        badge: formatTrackIndexBadge(queueIndex),
        isCurrent: queueIndex === safeCur,
      });
    }
    columns.push({ colIndex: col, tiles });
  }
  return columns;
}

/**
 * Computes the 0..1 horizontal sweep ratio of the active lyric line at `timeMs`.
 * Uses KRC word-level timing when present, otherwise interpolates smoothly across [startMs, endMs].
 */
export function computeActiveLineSweepRatio(line: LyricLine | null | undefined, timeMs: number): number {
  if (!line || !Number.isFinite(timeMs)) return 0;

  const words = line.words;
  if (Array.isArray(words) && words.length > 0) {
    let totalChars = 0;
    for (const w of words) {
      totalChars += Math.max(1, (w.text || '').length);
    }
    if (totalChars <= 0) return 0;

    let filled = 0;
    for (const w of words) {
      const chars = Math.max(1, (w.text || '').length);
      const start = Number(w.startMs) || 0;
      const dur = Math.max(1, Number(w.durationMs) || 1);
      if (timeMs >= start + dur) {
        filled += chars;
      } else if (timeMs > start) {
        const frac = Math.max(0, Math.min(1, (timeMs - start) / dur));
        filled += chars * frac;
        break;
      } else {
        break;
      }
    }
    return Math.max(0, Math.min(1, filled / totalChars));
  }

  const start = Number(line.startMs) || 0;
  const end = Number(line.endMs) > start ? Number(line.endMs) : start + 4000;
  if (timeMs <= start) return 0;
  if (timeMs >= end) return 1;
  return Math.max(0, Math.min(1, (timeMs - start) / (end - start)));
}

export function hitTestFoliaCanvasPoint(
  layout: Folia2DLayout | null,
  camX: number,
  camY: number,
  viewportX: number,
  viewportY: number,
  zoom = 1,
): { kind: 'hero' } | { kind: 'tile'; cell: Folia2DCell } | null {
  if (!layout) return null;
  const z = clampFoliaZoom(zoom);
  const worldX = (viewportX - camX) / z;
  const worldY = (viewportY - camY) / z;
  const h = layout.hero;
  if (worldX >= h.x && worldX <= h.x + h.width && worldY >= h.y && worldY <= h.y + h.height) {
    return { kind: 'hero' };
  }
  const size = layout.cellSize;
  for (const cell of layout.cells) {
    if (worldX >= cell.x && worldX <= cell.x + size && worldY >= cell.y && worldY <= cell.y + size) {
      return { kind: 'tile', cell };
    }
  }
  return null;
}

export function computeMosaicSpriteCapacity(visibleCount: number): number {
  const safeCount = Number.isFinite(visibleCount) ? Math.max(0, Math.ceil(visibleCount)) : 0;
  return Math.max(384, safeCount * 2);
}

export function resolveFoliaTileSize(viewportW: number, viewportH: number): number {
  const w = viewportW || 800;
  const h = viewportH || 390;
  const minDim = Math.max(240, Math.min(w, h));
  if (w >= 1100 && h >= 640) {
    return Math.max(120, Math.min(164, Math.round(minDim * 0.145)));
  }
  return Math.max(92, Math.min(138, Math.round((minDim - 44) / 2.25)));
}

/**
 * v2.8.1 中央歌詞面板矩形：以 2x2 hero 為中心放大寬高
 * （寬約 1.55 倍、高約 1.18 倍），並夾在視窗邊距內，
 * 封面牆背景仍保留在面板四周。回傳螢幕座標（已含 camera / zoom）。
 */
export function computeFoliaHeroPanelRect(
  layout: Folia2DLayout,
  camX: number,
  camY: number,
  viewportW: number,
  viewportH: number,
  zoom = 1,
): { x: number; y: number; width: number; height: number } {
  const z = clampFoliaZoom(zoom);
  const h = layout.hero;
  const heroW = h.width * z;
  const heroH = h.height * z;
  const centerX = (h.x + h.width / 2) * z + camX;
  const centerY = (h.y + h.height / 2) * z + camY;
  const margin = 14;
  const width = Math.max(
    heroW,
    Math.min(heroW * 1.55, viewportW * 0.66, Math.max(240, viewportW - margin * 2)),
  );
  const height = Math.max(
    heroH,
    Math.min(heroH * 1.18, viewportH * 0.9, Math.max(240, viewportH - margin * 2)),
  );
  const x = Math.max(margin, Math.min(viewportW - margin - width, centerX - width / 2));
  const y = Math.max(margin, Math.min(viewportH - margin - height, centerY - height / 2));
  return { x, y, width, height };
}

/** 歌詞面板字級：吃設定 px 並放大，依面板寬高夾住上限。 */
export function foliaHeroLyricFontPx(
  panelWidth: number,
  panelHeight: number,
  settingPx: number,
): number {
  const base = Math.max(16, Math.min(36, Math.round(Number(settingPx) || 24)));
  const bySetting = base * 1.12;
  const byPanel = panelWidth * 0.078;
  const cap = Math.max(20, panelHeight * 0.115);
  return Math.round(Math.max(19, Math.min(40, cap, Math.max(bySetting, byPanel))));
}
