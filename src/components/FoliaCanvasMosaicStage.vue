<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue';
import { Icon } from '@iconify/vue';
import iconFocus2 from '@iconify/icons-tabler/focus-2';
import type { MeluneLandscapeStageOptions } from '@/services/plugins/types';
import type { Song } from '@/types/music';
import { usePlayerStore } from '@/stores/player';
import { useSettingsStore } from '@/stores/settings';
import { useI18n } from '@/i18n';
import { echoSystem } from '@/native/echoSystem';
import { zhConvertVersion } from '@/utils/zhConvert';
import {
  lyricSubMode,
  lyricSubModeLabel,
  nextLyricSubSettings,
  pickLyricSubLine,
} from '@/services/playback/lyricSubLine';
import {
  clampFoliaCamera,
  clampFoliaZoom,
  computeActiveLineSweepRatio,
  computeCenteredHeroCamera,
  computeFolia2DLayout,
  computeFoliaHeroPanelRect,
  computeMosaicSpriteCapacity,
  computeVisibleFoliaCells,
  computeZoomedFoliaCamera,
  foliaHeroLyricFontPx,
  hitTestFoliaCanvasPoint,
  resolveFoliaTileSize,
  type Folia2DLayout,
} from '@/utils/foliaMosaic';

const props = defineProps<{
  active: boolean;
  displayedCoverUrl: string;
  stageOptions?: MeluneLandscapeStageOptions;
  cleanHeroMode?: boolean;
}>();

const player = usePlayerStore();
const settings = useSettingsStore();
const { t } = useI18n();

const stageRef = ref<HTMLElement | null>(null);
const canvasRef = ref<HTMLCanvasElement | null>(null);
const pannedAway = ref(false);
const zoomBadgeText = ref('1.00×');
const hoveredTileMeta = ref<{
  key: string;
  song: Song;
  screenX: number;
  screenY: number;
} | null>(null);

const SYSTEM_FONT =
  '-apple-system, BlinkMacSystemFont, "SF Pro Display", "PingFang SC", "HarmonyOS Sans SC", "MiSans", "Noto Sans CJK SC", sans-serif';

const TILE_FALLBACK_RGB: readonly string[] = [
  '#1b2436',
  '#271e38',
  '#1a2e2c',
  '#332028',
  '#23273b',
  '#2c261f',
];

interface CoverEntry {
  img: HTMLImageElement;
  status: 'loading' | 'ready' | 'error';
  lastUsed: number;
}

interface HitControlRect {
  id: 'play' | 'prev' | 'next' | 'mode' | 'scrub';
  x: number;
  y: number;
  w: number;
  h: number;
}

const MAX_CACHE_ENTRIES = 420;
let maxMosaicSprites = 384;
const MAX_LYRIC_WRAP_CACHE = 32;
const MAX_CONCURRENT_LOADS = 8;
const MAX_SPRITES_PER_FRAME = 10;
const coverCache = new Map<string, CoverEntry>();
const mosaicSpriteCache = new Map<string, HTMLCanvasElement>();
const lyricWrapCache = new Map<string, { lines: string[]; widths: number[] }>();
const pendingUrls: string[] = [];
let inFlightLoads = 0;
let spriteBudgetRemaining = MAX_SPRITES_PER_FRAME;
let spritesDeferred = false;
let wallBitmapRevision = 0;
let wallCacheKey = '';
let wallCacheCanvas: HTMLCanvasElement | null = null;

function releaseMosaicSprite(canvas: HTMLCanvasElement) {
  canvas.width = 0;
  canvas.height = 0;
}

function clearMosaicWallCache() {
  wallCacheKey = '';
  if (wallCacheCanvas) {
    releaseMosaicSprite(wallCacheCanvas);
    wallCacheCanvas = null;
  }
}

function clearMosaicSpritePool() {
  mosaicSpriteCache.forEach((c) => releaseMosaicSprite(c));
  mosaicSpriteCache.clear();
  lyricWrapCache.clear();
  clearMosaicWallCache();
}

let heroBlurKey = '';
let heroBlurCanvas: HTMLCanvasElement | null = null;
let lastRenderedCanvasW = 0;
let lastRenderedCanvasH = 0;
let lastRenderedDpr = 1;

let viewportW = 800;
let viewportH = 390;
let camX = 0;
let camY = 0;
let camZoom = 1;
let velX = 0;
let velY = 0;
let targetCamX: number | null = null;
let targetCamY: number | null = null;
let targetZoom: number | null = null;
let hoveredKey = '';
let isDragging = false;
let didDragMove = false;
let dragStartX = 0;
let dragStartY = 0;
let dragOriginCamX = 0;
let dragOriginCamY = 0;
let lastMoveX = 0;
let lastMoveY = 0;
let lastMoveTs = 0;
let activePointerId = -1;

let rafId = 0;
let lastFrameTs = 0;
let dirty = true;
let hitControls: HitControlRect[] = [];
let cachedLayout: Folia2DLayout | null = null;

function traceRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  radius: number,
) {
  const r = Math.max(0, Math.min(radius, Math.min(w, h) / 2));
  ctx.beginPath();
  if (r <= 0.25) {
    ctx.rect(x, y, w, h);
    return;
  }
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + r);
  ctx.lineTo(x + w, y + h - r);
  ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  ctx.lineTo(x + r, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}

function buildBlurredHeroTexture(url: string, img: HTMLImageElement) {
  if (!url || !img.complete || img.naturalWidth <= 0 || typeof document === 'undefined') return;
  try {
    const s1 = document.createElement('canvas');
    s1.width = 36;
    s1.height = 36;
    const c1 = s1.getContext('2d');
    if (!c1) return;
    c1.drawImage(img, 0, 0, 36, 36);

    const s2 = document.createElement('canvas');
    s2.width = 72;
    s2.height = 72;
    const c2 = s2.getContext('2d');
    if (!c2) return;
    c2.imageSmoothingEnabled = true;
    c2.drawImage(s1, 0, 0, 72, 72);

    c1.clearRect(0, 0, 36, 36);
    c1.imageSmoothingEnabled = true;
    c1.drawImage(s2, 0, 0, 36, 36);

    c2.clearRect(0, 0, 72, 72);
    c2.drawImage(s1, 0, 0, 72, 72);

    heroBlurKey = url;
    heroBlurCanvas = s2;
  } catch {
    heroBlurCanvas = null;
  }
}

function pumpCoverQueue() {
  if (!props.active) return;
  while (inFlightLoads < MAX_CONCURRENT_LOADS && pendingUrls.length > 0) {
    const url = pendingUrls.shift();
    if (!url) continue;
    const entry = coverCache.get(url);
    if (!entry || entry.status !== 'loading') continue;
    inFlightLoads += 1;
    entry.img.onload = () => {
      inFlightLoads = Math.max(0, inFlightLoads - 1);
      entry.status = 'ready';
      wallBitmapRevision += 1;
      if (url === (props.displayedCoverUrl || cachedLayout?.hero.song.coverUrl || '')) {
        buildBlurredHeroTexture(url, entry.img);
      }
      markDirty();
      pumpCoverQueue();
    };
    entry.img.onerror = () => {
      inFlightLoads = Math.max(0, inFlightLoads - 1);
      entry.status = 'error';
      pumpCoverQueue();
    };
    entry.img.src = url;
  }
}

function evictCoverCacheIfNeeded() {
  while (coverCache.size > MAX_CACHE_ENTRIES) {
    const oldestKey = coverCache.keys().next().value;
    if (!oldestKey) break;
    coverCache.delete(oldestKey);
    if (coverCache.size <= MAX_CACHE_ENTRIES) break;
  }
}

function requestCoverImage(url: string): HTMLImageElement | null {
  const clean = String(url || '').trim();
  if (!clean) return null;
  const existing = coverCache.get(clean);
  if (existing) {
    coverCache.delete(clean);
    coverCache.set(clean, existing);
    if (existing.status === 'ready') return existing.img;
    return null;
  }

  const img = new Image();
  img.decoding = 'async';
  img.referrerPolicy = 'no-referrer';
  coverCache.set(clean, { img, status: 'loading', lastUsed: 0 });
  evictCoverCacheIfNeeded();
  pendingUrls.push(clean);
  pumpCoverQueue();
  return null;
}

function getMosaicTileSprite(url: string, tileRadius: number, cellSize: number, hasHairline: boolean): HTMLCanvasElement | null {
  const clean = String(url || '').trim();
  if (!clean || typeof document === 'undefined') return null;
  const ratioKey = Math.round((tileRadius / Math.max(1, cellSize)) * 100);
  const key = `${clean}|${ratioKey}|${hasHairline ? 1 : 0}`;
  const hit = mosaicSpriteCache.get(key);
  if (hit) {
    mosaicSpriteCache.delete(key);
    mosaicSpriteCache.set(key, hit);
    return hit;
  }
  const img = requestCoverImage(clean);
  if (!img) return null;
  if (spriteBudgetRemaining <= 0) {
    spritesDeferred = true;
    return null;
  }
  spriteBudgetRemaining -= 1;

  const spriteSize = 192;
  const sprite = document.createElement('canvas');
  sprite.width = spriteSize;
  sprite.height = spriteSize;
  const sctx = sprite.getContext('2d');
  if (!sctx) {
    releaseMosaicSprite(sprite);
    return null;
  }
  const rPx = (tileRadius / Math.max(1, cellSize)) * spriteSize;
  sctx.save();
  traceRoundedRect(sctx, 0, 0, spriteSize, spriteSize, rPx);
  sctx.clip();
  drawCoverBitmap(sctx, img, 0, 0, spriteSize, spriteSize);
  sctx.restore();
  if (hasHairline) {
    sctx.strokeStyle = 'rgba(255, 255, 255, 0.08)';
    sctx.lineWidth = 1.4;
    traceRoundedRect(sctx, 0.7, 0.7, spriteSize - 1.4, spriteSize - 1.4, Math.max(0, rPx - 0.7));
    sctx.stroke();
  }

  mosaicSpriteCache.set(key, sprite);
  wallBitmapRevision += 1;
  while (mosaicSpriteCache.size > maxMosaicSprites) {
    const oldest = mosaicSpriteCache.entries().next().value as [string, HTMLCanvasElement] | undefined;
    if (!oldest) break;
    mosaicSpriteCache.delete(oldest[0]);
    releaseMosaicSprite(oldest[1]);
  }
  return sprite;
}

function drawCoverBitmap(
  ctx: CanvasRenderingContext2D,
  img: HTMLImageElement,
  dx: number,
  dy: number,
  dw: number,
  dh: number,
) {
  const iw = img.naturalWidth || img.width;
  const ih = img.naturalHeight || img.height;
  if (!iw || !ih) return;
  const targetRatio = dw / dh;
  const imgRatio = iw / ih;
  let sx = 0;
  let sy = 0;
  let sw = iw;
  let sh = ih;
  if (imgRatio > targetRatio) {
    sw = ih * targetRatio;
    sx = (iw - sw) * 0.5;
  } else {
    sh = iw / targetRatio;
    sy = (ih - sh) * 0.5;
  }
  ctx.drawImage(img, sx, sy, sw, sh, dx, dy, dw, dh);
}

function wrapCanvasText(ctx: CanvasRenderingContext2D, text: string, maxW: number, maxLines: number): string[] {
  const clean = String(text || '').trim();
  if (!clean || maxW <= 16) return [];
  const lines: string[] = [];
  let remaining = clean;
  while (remaining.length > 0 && lines.length < maxLines) {
    if (ctx.measureText(remaining).width <= maxW) {
      lines.push(remaining);
      remaining = '';
      break;
    }
    let lo = 1;
    let hi = remaining.length;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (ctx.measureText(remaining.slice(0, mid)).width <= maxW) {
        lo = mid;
      } else {
        hi = mid - 1;
      }
    }
    let split = Math.max(1, lo);
    const spaceIdx = remaining.lastIndexOf(' ', split);
    if (spaceIdx > Math.floor(split * 0.45)) {
      split = spaceIdx;
    }
    const isLast = lines.length === maxLines - 1;
    let chunk = remaining.slice(0, split).trim();
    if (isLast && remaining.slice(split).trim().length > 0) {
      while (chunk.length > 1 && ctx.measureText(`${chunk}…`).width > maxW) {
        chunk = chunk.slice(0, -1);
      }
      chunk = `${chunk}…`;
      lines.push(chunk);
      remaining = '';
    } else {
      lines.push(chunk);
      remaining = remaining.slice(split).trim();
    }
  }
  return lines;
}

function getCachedLyricLayout(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxW: number,
  maxLines: number,
  fontKey: string,
): { lines: string[]; widths: number[] } {
  const key = `${fontKey}|${Math.round(maxW)}|${maxLines}|${text}`;
  const hit = lyricWrapCache.get(key);
  if (hit) {
    lyricWrapCache.delete(key);
    lyricWrapCache.set(key, hit);
    return hit;
  }
  const lines = wrapCanvasText(ctx, text, maxW, maxLines);
  const widths = lines.map((line) => ctx.measureText(line).width);
  const entry = { lines, widths };
  lyricWrapCache.set(key, entry);
  while (lyricWrapCache.size > MAX_LYRIC_WRAP_CACHE) {
    const oldest = lyricWrapCache.keys().next().value;
    if (!oldest) break;
    lyricWrapCache.delete(oldest);
  }
  return entry;
}

function formatClock(ms: number): string {
  const sec = Math.max(0, Math.floor((ms || 0) / 1000));
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

function computeInterpolatedNowMs(): number {
  const est = Math.max(0, player.getInterpolatedTimeMs());
  return player.durationMs > 0 ? Math.min(player.durationMs, est) : est;
}

function rebuildLayout(centerHero: boolean) {
  const tileSize = resolveFoliaTileSize(viewportW, viewportH);
  const gap = props.stageOptions?.gap ?? 2;
  const next = computeFolia2DLayout(player.queue, player.currentIndex, tileSize, gap);
  cachedLayout = next;
  wallCacheKey = '';
  if (!next) return;
  if (centerHero) {
    camZoom = 1;
    targetZoom = null;
    zoomBadgeText.value = '1.00×';
    const centered = computeCenteredHeroCamera(next, viewportW, viewportH, camZoom);
    camX = centered.camX;
    camY = centered.camY;
    targetCamX = null;
    targetCamY = null;
    velX = 0;
    velY = 0;
    pannedAway.value = false;
  } else {
    const clamped = clampFoliaCamera(next, camX, camY, viewportW, viewportH, 16, camZoom);
    camX = clamped.camX;
    camY = clamped.camY;
    updatePannedState();
  }
  markDirty();
}

function updatePannedState() {
  if (!cachedLayout) {
    pannedAway.value = false;
    return;
  }
  const centered = computeCenteredHeroCamera(cachedLayout, viewportW, viewportH, camZoom);
  const dist = Math.hypot(camX - centered.camX, camY - centered.camY);
  const away = dist > 72 || Math.abs(camZoom - 1) > 0.04;
  if (pannedAway.value !== away) {
    pannedAway.value = away;
  }
}

function recenterCamera(smooth = true) {
  if (!cachedLayout) return;
  const centered = computeCenteredHeroCamera(cachedLayout, viewportW, viewportH, 1);
  velX = 0;
  velY = 0;
  if (smooth) {
    targetZoom = 1;
    targetCamX = centered.camX;
    targetCamY = centered.camY;
    ensureRaf();
  } else {
    camZoom = 1;
    zoomBadgeText.value = '1.00×';
    targetZoom = null;
    camX = centered.camX;
    camY = centered.camY;
    targetCamX = null;
    targetCamY = null;
    pannedAway.value = false;
    markDirty();
  }
}

function drawPlayIcon(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  playing: boolean,
  scale = 1,
) {
  ctx.fillStyle = '#ffffff';
  if (playing) {
    ctx.fillRect(cx - 4.5 * scale, cy - 5.5 * scale, 3 * scale, 11 * scale);
    ctx.fillRect(cx + 1.5 * scale, cy - 5.5 * scale, 3 * scale, 11 * scale);
  } else {
    ctx.beginPath();
    ctx.moveTo(cx - 4 * scale, cy - 6 * scale);
    ctx.lineTo(cx + 6 * scale, cy);
    ctx.lineTo(cx - 4 * scale, cy + 6 * scale);
    ctx.closePath();
    ctx.fill();
  }
}

function drawPrevNextIcon(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  isNext: boolean,
  scale = 1,
) {
  ctx.fillStyle = 'rgba(255, 255, 255, 0.88)';
  const dir = isNext ? 1 : -1;
  ctx.beginPath();
  ctx.moveTo(cx - 5 * scale * dir, cy - 4.5 * scale);
  ctx.lineTo(cx + 3 * scale * dir, cy);
  ctx.lineTo(cx - 5 * scale * dir, cy + 4.5 * scale);
  ctx.closePath();
  ctx.fill();
  ctx.fillRect(cx + (dir > 0 ? 3.5 * scale : -5.5 * scale), cy - 4.5 * scale, 2 * scale, 9 * scale);
}

function drawPlayModeBadge(ctx: CanvasRenderingContext2D, cx: number, cy: number, scale = 1) {
  ctx.save();
  ctx.translate(cx, cy);
  ctx.scale(scale, scale);
  ctx.translate(-cx, -cy);
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.85)';
  ctx.lineWidth = 1.4;
  ctx.beginPath();
  if (player.playMode === 'shuffle') {
    ctx.moveTo(cx - 5, cy - 3);
    ctx.lineTo(cx + 5, cy + 3);
    ctx.moveTo(cx - 5, cy + 3);
    ctx.lineTo(cx + 5, cy - 3);
  } else if (player.playMode === 'repeat-one') {
    ctx.arc(cx, cy, 4.5, 0, Math.PI * 2);
    ctx.stroke();
    ctx.fillStyle = '#ffffff';
    ctx.font = `700 7px ${SYSTEM_FONT}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('1', cx, cy + 0.5);
    ctx.restore();
    return;
  } else {
    ctx.arc(cx, cy, 4.5, 0.25, Math.PI * 1.85);
  }
  ctx.stroke();
  ctx.restore();
}

function renderCanvasFrame() {
  const el = stageRef.value;
  const canvas = canvasRef.value;
  if (!el || !canvas) return;

  const cw = el.clientWidth || Math.round(el.getBoundingClientRect().width);
  const ch = el.clientHeight || Math.round(el.getBoundingClientRect().height);
  if (cw > 40 && ch > 40 && (cw !== viewportW || ch !== viewportH)) {
    viewportW = cw;
    viewportH = ch;
    rebuildLayout(!pannedAway.value);
  }
  if (viewportW <= 0 || viewportH <= 0) return;

  const dpr = Math.min(2, Math.max(1, window.devicePixelRatio || 1));
  const pixelW = Math.round(viewportW * dpr);
  const pixelH = Math.round(viewportH * dpr);
  if (canvas.width !== pixelW || canvas.height !== pixelH || lastRenderedDpr !== dpr) {
    canvas.width = pixelW;
    canvas.height = pixelH;
    lastRenderedCanvasW = pixelW;
    lastRenderedCanvasH = pixelH;
    lastRenderedDpr = dpr;
  }

  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  const layout = cachedLayout;
  const highContrast = props.stageOptions?.contrast === 'high';
  const highlightGlow = props.stageOptions?.highlightGlow !== false;
  const fluidColors = player.palette.fluidColors || ['#1b2436', '#271e38', '#1a2e2c', '#23273b'];
  const energy = Math.max(0, Math.min(1, Number(player.audioEnergy || 0)));

  // Dynamic Monet lattice atmospheric backdrop tinted directly by extracted album palette
  const baseGrad = ctx.createRadialGradient(
    viewportW * 0.28,
    viewportH * 0.25,
    12,
    viewportW * 0.5,
    viewportH * 0.5,
    Math.max(viewportW, viewportH) * 0.85,
  );
  baseGrad.addColorStop(0, fluidColors[0] || '#12182b');
  baseGrad.addColorStop(0.55, fluidColors[1] || '#090c16');
  baseGrad.addColorStop(1, '#05060b');
  ctx.fillStyle = baseGrad;
  ctx.fillRect(0, 0, viewportW, viewportH);

  if (!layout) return;

  const tileRadius = layout.gap === 0 ? 0 : layout.gap >= 6 ? 8 : 4;
  const showCaptions = Boolean(props.stageOptions?.showTileCaptions);
  const rimGlow = props.stageOptions?.rimGlow !== false;
  const z = clampFoliaZoom(camZoom);
  const visibleCells = computeVisibleFoliaCells(layout, camX, camY, viewportW, viewportH, 1, z);
  maxMosaicSprites = computeMosaicSpriteCapacity(visibleCells.length);
  spriteBudgetRemaining = MAX_SPRITES_PER_FRAME;
  spritesDeferred = false;

  // 1. Render background 1x1 album mosaic tiles via offscreen wall cache so stationary 175Hz karaoke frames blit in 1 GPU call
  const zoomQ = Math.round(z * 1000);
  const nextWallKey = `${Math.round(camX * dpr)}|${Math.round(camY * dpr)}|${zoomQ}|${pixelW}x${pixelH}|${layout.cols}x${layout.rows}:${layout.cellSize}:${layout.gap}|${showCaptions ? 1 : 0}|${wallBitmapRevision}`;
  if (typeof document !== 'undefined') {
    if (!wallCacheCanvas) {
      wallCacheCanvas = document.createElement('canvas');
    }
    if (wallCacheCanvas.width !== pixelW || wallCacheCanvas.height !== pixelH) {
      wallCacheCanvas.width = pixelW;
      wallCacheCanvas.height = pixelH;
      wallCacheKey = '';
    }
  }

  if (wallCacheCanvas && wallCacheKey === nextWallKey) {
    ctx.drawImage(wallCacheCanvas, 0, 0, viewportW, viewportH);
  } else {
    const targetCtx = wallCacheCanvas?.getContext('2d') || ctx;
    if (targetCtx !== ctx) {
      targetCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
      targetCtx.fillStyle = baseGrad;
      targetCtx.fillRect(0, 0, viewportW, viewportH);
    }

    const scaledSize = layout.cellSize * z;
    for (let i = 0; i < visibleCells.length; i += 1) {
      const cell = visibleCells[i];
      const sx = cell.x * z + camX;
      const sy = cell.y * z + camY;
      const size = scaledSize;
      const coverUrl = cell.song.coverUrl || '';
      const sprite = !showCaptions ? getMosaicTileSprite(coverUrl, tileRadius, layout.cellSize, layout.gap > 0) : null;

      if (sprite) {
        targetCtx.drawImage(sprite, sx, sy, size, size);
        continue;
      }

      targetCtx.save();
      traceRoundedRect(targetCtx, sx, sy, size, size, tileRadius * z);
      targetCtx.clip();

      targetCtx.fillStyle = TILE_FALLBACK_RGB[(cell.queueIndex + cell.col) % TILE_FALLBACK_RGB.length];
      targetCtx.fillRect(sx, sy, size, size);

      const img = requestCoverImage(coverUrl);
      if (img) {
        drawCoverBitmap(targetCtx, img, sx, sy, size, size);
      }

      if (showCaptions && size >= 64) {
        const grad = targetCtx.createLinearGradient(0, sy + size * 0.58, 0, sy + size);
        grad.addColorStop(0, 'rgba(0, 0, 0, 0)');
        grad.addColorStop(1, 'rgba(6, 7, 12, 0.78)');
        targetCtx.fillStyle = grad;
        targetCtx.fillRect(sx, sy + size * 0.56, size, size * 0.44);

        targetCtx.fillStyle = '#ffffff';
        targetCtx.textBaseline = 'bottom';
        targetCtx.textAlign = 'left';
        targetCtx.font = `600 10px ${SYSTEM_FONT}`;
        const caption = wrapCanvasText(targetCtx, player.displayTextOf(cell.song.title), size - 12, 1)[0] || '';
        if (caption) targetCtx.fillText(caption, sx + 6, sy + size - 6);
      }

      // Subtle crisp tile hairline so adjacent dark covers never bleed ambiguously
      if (layout.gap > 0) {
        targetCtx.strokeStyle = 'rgba(255, 255, 255, 0.08)';
        targetCtx.lineWidth = 1;
        traceRoundedRect(targetCtx, sx + 0.5, sy + 0.5, size - 1, size - 1, tileRadius * z);
        targetCtx.stroke();
      }
      targetCtx.restore();
    }

    if (wallCacheCanvas && targetCtx !== ctx) {
      wallCacheKey = spritesDeferred ? '' : nextWallKey;
      ctx.drawImage(wallCacheCanvas, 0, 0, viewportW, viewportH);
    }
  }

  // Monet radial spotlight vignette keeping eye anchored softly toward centered album hero
  const vignette = ctx.createRadialGradient(
    viewportW * 0.5,
    viewportH * 0.5,
    Math.min(viewportW, viewportH) * 0.18,
    viewportW * 0.5,
    viewportH * 0.5,
    Math.max(viewportW, viewportH) * 0.72,
  );
  vignette.addColorStop(0, 'rgba(6, 8, 16, 0.06)');
  vignette.addColorStop(0.68, 'rgba(6, 8, 16, 0.34)');
  vignette.addColorStop(1, 'rgba(4, 5, 10, 0.68)');
  ctx.fillStyle = vignette;
  ctx.fillRect(0, 0, viewportW, viewportH);

  // Hovered brick spotlight ring (pure GPU stroke, zero wall cache rebuild!)
  if (hoveredKey) {
    const hoveredCell = visibleCells.find((c) => c.key === hoveredKey);
    if (hoveredCell) {
      const hsx = hoveredCell.x * z + camX;
      const hsy = hoveredCell.y * z + camY;
      const hsize = layout.cellSize * z;
      ctx.save();
      ctx.strokeStyle = player.palette.accentDark || '#ffffff';
      ctx.lineWidth = 2.2;
      traceRoundedRect(ctx, hsx + 1, hsy + 1, hsize - 2, hsize - 2, tileRadius * z);
      ctx.stroke();
      ctx.restore();
    }
  }

  // 2. Render center Now-Playing lyric panel (v2.8.1 enlarged from the
  // 2x2 hero: wider + taller, wall still visible around it; desktop
  // clean-hero mode keeps the flush square artwork).
  const h = layout.hero;
  const panel = props.cleanHeroMode
    ? { x: h.x * z + camX, y: h.y * z + camY, width: h.width * z, height: h.height * z }
    : computeFoliaHeroPanelRect(layout, camX, camY, viewportW, viewportH, z);
  const hx = panel.x;
  const hy = panel.y;
  const hw = panel.width;
  const hh = panel.height;
  hitControls = [];

  if (hx + hw >= -24 && hx <= viewportW + 24 && hy + hh >= -24 && hy <= viewportH + 24) {
    const heroRadius = (layout.gap === 0 ? 8 : 14) * z;
    const heroCoverUrl = props.displayedCoverUrl || h.song.coverUrl || '';
    const heroImg = requestCoverImage(heroCoverUrl);
    if (heroImg && heroBlurKey !== heroCoverUrl) {
      buildBlurredHeroTexture(heroCoverUrl, heroImg);
    }

    // Audio-energy Monet pulse halo behind crisp 2x2 Hero album square
    if (player.isPlaying) {
      const haloExpand = (6 + energy * 18) * z;
      const haloColor = player.palette.accentDark || player.palette.accentLight || '#6b96ff';
      const haloGrad = ctx.createRadialGradient(
        hx + hw / 2,
        hy + hh / 2,
        hw * 0.42,
        hx + hw / 2,
        hy + hh / 2,
        hw * 0.68 + haloExpand,
      );
      haloGrad.addColorStop(0, `${haloColor}${Math.round((0.22 + energy * 0.36) * 255).toString(16).padStart(2, '0')}`);
      haloGrad.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = haloGrad;
      ctx.fillRect(hx - haloExpand * 2, hy - haloExpand * 2, hw + haloExpand * 4, hh + haloExpand * 4);
    }

    ctx.save();
    traceRoundedRect(ctx, hx, hy, hw, hh, heroRadius);
    ctx.clip();

    ctx.fillStyle = '#121521';
    ctx.fillRect(hx, hy, hw, hh);
    if (props.cleanHeroMode && heroImg) {
      // Desktop Folia mode: crisp sharp album artwork unobstructed by blurred mud
      drawCoverBitmap(ctx, heroImg, hx, hy, hw, hh);
      const sheen = ctx.createLinearGradient(0, hy, 0, hy + hh * 0.25);
      sheen.addColorStop(0, 'rgba(255, 255, 255, 0.14)');
      sheen.addColorStop(1, 'rgba(255, 255, 255, 0)');
      ctx.fillStyle = sheen;
      ctx.fillRect(hx, hy, hw, hh * 0.25);
    } else {
      if (heroBlurCanvas && heroBlurKey === heroCoverUrl) {
        ctx.drawImage(heroBlurCanvas, hx, hy, hw, hh);
      } else if (heroImg) {
        drawCoverBitmap(ctx, heroImg, hx, hy, hw, hh);
      }
    }

    // Balanced readability scrim over blurred cover art (sharper when high-contrast is enabled)
    if (!props.cleanHeroMode) {
    const scrim = ctx.createLinearGradient(0, hy, 0, hy + hh);
    scrim.addColorStop(0, highContrast ? 'rgba(6, 7, 14, 0.72)' : 'rgba(8, 10, 18, 0.56)');
    scrim.addColorStop(0.5, highContrast ? 'rgba(6, 7, 14, 0.60)' : 'rgba(8, 10, 18, 0.42)');
    scrim.addColorStop(1, highContrast ? 'rgba(4, 5, 10, 0.88)' : 'rgba(6, 8, 14, 0.76)');
    ctx.fillStyle = scrim;
    ctx.fillRect(hx, hy, hw, hh);

    const pad = Math.round(Math.max(12, hw * 0.065));
    const innerW = hw - pad * 2;

    // Top metadata (track title + artist)
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.font = `700 ${Math.round(Math.max(15, Math.min(24, hw * 0.05)))}px ${SYSTEM_FONT}`;
    ctx.fillStyle = '#ffffff';
    const titleLines = wrapCanvasText(ctx, player.displayTextOf(h.song.title), innerW, 1);
    if (titleLines[0]) {
      ctx.fillText(titleLines[0], hx + pad, hy + pad);
    }

    ctx.font = `500 ${Math.round(Math.max(12.5, Math.min(18, hw * 0.038)))}px ${SYSTEM_FONT}`;
    ctx.fillStyle = 'rgba(255, 255, 255, 0.68)';
    const artistLines = wrapCanvasText(ctx, player.displayTextOf(h.song.artist || ''), innerW, 1);
    if (artistLines[0]) {
      ctx.fillText(artistLines[0], hx + pad, hy + pad + Math.round(Math.max(24, hw * 0.062)));
    }

    // Center Folia Lyrics Block
    const nowMs = computeInterpolatedNowMs();
    const lines = player.lyrics.lines;
    let activeIdx = -1;
    if (lines.length > 0) {
      for (let i = 0; i < lines.length; i += 1) {
        if (lines[i].startMs <= nowMs + 140) activeIdx = i;
        else break;
      }
      if (activeIdx < 0) activeIdx = 0;
    }

    const activeLine = activeIdx >= 0 ? lines[activeIdx] : null;
    const nextLine = activeIdx >= 0 && activeIdx + 1 < lines.length ? lines[activeIdx + 1] : null;

    const lyricTop = hy + Math.round(hh * 0.32);
    // v2.8.1:面板歌詞字級吃設定滑桿值並放大（見 foliaHeroLyricFontPx）
    const lyricFontPx = foliaHeroLyricFontPx(hw, hh, settings.lyricFontSizePx);
    const lyricLineH = Math.round(lyricFontPx * 1.28);
    ctx.font = `800 ${lyricFontPx}px ${SYSTEM_FONT}`;

    if (activeLine && activeLine.text) {
      const cachedActive = getCachedLyricLayout(ctx, activeLine.text, innerW, 2, `a-${lyricFontPx}`);
      const wrappedActive = cachedActive.lines;
      const sweepRatio = computeActiveLineSweepRatio(activeLine, nowMs);
      const totalChars = wrappedActive.reduce((acc, s) => acc + Math.max(1, s.length), 0);
      let passedChars = 0;

      if (highContrast && wrappedActive.length > 0) {
        let maxRowW = 0;
        for (let r = 0; r < cachedActive.widths.length; r += 1) {
          maxRowW = Math.max(maxRowW, cachedActive.widths[r]);
        }
        const pillX = Math.max(hx + 6, hx + pad - 10);
        const pillW = Math.min(hw - 12, maxRowW + 20);
        const pillY = lyricTop - 6;
        const pillH = wrappedActive.length * lyricLineH + 10;
        ctx.save();
        ctx.fillStyle = 'rgba(255, 255, 255, 0.14)';
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.24)';
        ctx.lineWidth = 1;
        traceRoundedRect(ctx, pillX, pillY, pillW, pillH, 10);
        ctx.fill();
        ctx.stroke();
        ctx.restore();
      }

      for (let r = 0; r < wrappedActive.length; r += 1) {
        const rowText = wrappedActive[r];
        const ry = lyricTop + r * lyricLineH;
        const rowW = cachedActive.widths[r] ?? ctx.measureText(rowText).width;
        const rowLen = Math.max(1, rowText.length);
        const startRatio = passedChars / totalChars;
        const endRatio = (passedChars + rowLen) / totalChars;
        passedChars += rowLen;

        ctx.fillStyle = highContrast ? 'rgba(255, 255, 255, 0.34)' : 'rgba(255, 255, 255, 0.48)';
        ctx.fillText(rowText, hx + pad, ry);

        if (sweepRatio > startRatio) {
          const rowFrac = sweepRatio >= endRatio ? 1 : (sweepRatio - startRatio) / Math.max(0.001, endRatio - startRatio);
          const sweepW = rowW * Math.max(0, Math.min(1, rowFrac));
          ctx.save();
          ctx.beginPath();
          ctx.rect(hx + pad - 2, ry - 4, sweepW + 3, lyricLineH + 6);
          ctx.clip();
          if (highlightGlow) {
            ctx.strokeStyle = 'rgba(255, 255, 255, 0.26)';
            ctx.lineWidth = 3;
            ctx.strokeText(rowText, hx + pad, ry);
          }
          ctx.fillStyle = '#ffffff';
          ctx.fillText(rowText, hx + pad, ry);
          ctx.restore();
        }
      }

      const subStartY = lyricTop + wrappedActive.length * lyricLineH + 8;
      // v2.8.2 第 6 條：副行顯示翻譯或羅馬拼音（共用歌詞頁設定，
      // 有資料才顯示）；都沒有才退回下一行預覽。
      const subLine = pickLyricSubLine(activeLine, settings);
      if (subLine) {
        ctx.font = `500 ${Math.round(Math.max(11.5, lyricFontPx * 0.62))}px ${SYSTEM_FONT}`;
        ctx.fillStyle = highContrast ? 'rgba(255, 255, 255, 0.80)' : 'rgba(255, 255, 255, 0.72)';
        const subText = wrapCanvasText(ctx, subLine.text, innerW, 1)[0];
        if (subText) ctx.fillText(subText, hx + pad, subStartY);
      } else if (nextLine?.text) {
        ctx.font = `600 ${Math.round(Math.max(12, lyricFontPx * 0.66))}px ${SYSTEM_FONT}`;
        ctx.fillStyle = highContrast ? 'rgba(255, 255, 255, 0.34)' : 'rgba(255, 255, 255, 0.52)';
        const nextStr = wrapCanvasText(ctx, nextLine.text, innerW, 1)[0];
        if (nextStr) ctx.fillText(nextStr, hx + pad, subStartY);
      }
    } else {
      ctx.font = `700 ${Math.round(Math.max(15, hw * 0.072))}px ${SYSTEM_FONT}`;
      ctx.fillStyle = 'rgba(255, 255, 255, 0.78)';
      const fallbackText = player.displayTextOf(h.song.album || h.song.artist || '') || t('np.mosaicNoLyrics');
      const wrapped = wrapCanvasText(ctx, fallbackText, innerW, 2);
      wrapped.forEach((line, idx) => {
        ctx.fillText(line, hx + pad, lyricTop + idx * lyricLineH);
      });
    }

    // Bottom transport bar & progress scrubber (v2.8.1 enlarged panel:
    // bigger hit targets, icons scaled up, clock readable)
    const footerH = 54;
    const footerY = hy + hh - footerH - 6;
    const btnY = footerY + 20;
    const stepX = 44;
    const startX = hx + pad + 14;
    const iconScale = 1.45;

    drawPlayIcon(ctx, startX, btnY, player.isPlaying, iconScale);
    hitControls.push({ id: 'play', x: startX - 20, y: footerY, w: 40, h: 42 });

    drawPrevNextIcon(ctx, startX + stepX, btnY, false, iconScale);
    hitControls.push({ id: 'prev', x: startX + stepX - 20, y: footerY, w: 40, h: 42 });

    drawPlayModeBadge(ctx, startX + stepX * 2, btnY, iconScale);
    hitControls.push({ id: 'mode', x: startX + stepX * 2 - 20, y: footerY, w: 40, h: 42 });

    drawPrevNextIcon(ctx, startX + stepX * 3, btnY, true, iconScale);
    hitControls.push({ id: 'next', x: startX + stepX * 3 - 20, y: footerY, w: 40, h: 42 });

    const clockText = `${formatClock(nowMs)} / ${formatClock(player.durationMs)}`;
    ctx.font = `600 13.5px ${SYSTEM_FONT}`;
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = 'rgba(255, 255, 255, 0.72)';
    ctx.fillText(clockText, hx + hw - pad, btnY);

    // Thin interactive scrubber along bottom edge of hero card
    const barY = hy + hh - 9;
    const ratio = player.durationMs > 0 ? Math.max(0, Math.min(1, nowMs / player.durationMs)) : 0;
    ctx.fillStyle = 'rgba(255, 255, 255, 0.20)';
    ctx.fillRect(hx + pad, barY, innerW, 3.5);
    ctx.fillStyle = rimGlow ? player.palette.accentLight || '#ff5d7d' : '#ffffff';
    ctx.fillRect(hx + pad, barY, innerW * ratio, 3.5);
    hitControls.push({ id: 'scrub', x: hx + pad, y: barY - 12, w: innerW, h: 22 });
    } // close !props.cleanHeroMode embedded hero HUD

    ctx.restore();

    // Outer subtle luminous rim around active 2x2 hero tile (zero expensive per-frame blur pass)
    ctx.save();
    const accentRim = player.palette.accentDark || player.palette.accentLight || 'rgba(255, 96, 130, 0.85)';
    if (rimGlow) {
      ctx.globalAlpha = 0.28 + energy * 0.34;
      ctx.strokeStyle = accentRim;
      ctx.lineWidth = (4.2 + energy * 2.5) * z;
      traceRoundedRect(ctx, hx + 0.8, hy + 0.8, hw - 1.6, hh - 1.6, heroRadius);
      ctx.stroke();
      ctx.globalAlpha = 1;
    }
    ctx.strokeStyle = rimGlow ? accentRim : 'rgba(255, 255, 255, 0.36)';
    ctx.lineWidth = (rimGlow ? 1.8 : 1.2) * z;
    traceRoundedRect(ctx, hx + 0.8, hy + 0.8, hw - 1.6, hh - 1.6, heroRadius);
    ctx.stroke();
    ctx.restore();
  }
}

function markDirty() {
  dirty = true;
  ensureRaf();
}

function stopRaf() {
  if (rafId) {
    cancelAnimationFrame(rafId);
    rafId = 0;
  }
}

function ensureRaf() {
  if (!props.active || rafId) return;
  lastFrameTs = performance.now();
  rafId = requestAnimationFrame(stepFrame);
}

function stepFrame(now: number) {
  rafId = 0;
  if (!props.active) return;

  const dt = Math.min(0.05, Math.max(0.001, (now - lastFrameTs) / 1000));
  lastFrameTs = now;
  let needsMoreFrames = false;

  if (cachedLayout && !isDragging) {
    if (targetZoom !== null) {
      const kz = 1 - Math.exp(-14 * dt);
      const nextZ = camZoom + (targetZoom - camZoom) * kz;
      const stepZoom = computeZoomedFoliaCamera(
        cachedLayout,
        camX,
        camY,
        camZoom,
        nextZ,
        viewportW / 2,
        viewportH / 2,
        viewportW,
        viewportH,
        16,
      );
      camZoom = stepZoom.zoom;
      if (targetCamX === null) camX = stepZoom.camX;
      if (targetCamY === null) camY = stepZoom.camY;
      zoomBadgeText.value = `${camZoom.toFixed(2)}×`;
      if (Math.abs(targetZoom - camZoom) < 0.004) {
        camZoom = targetZoom;
        targetZoom = null;
        zoomBadgeText.value = `${camZoom.toFixed(2)}×`;
      } else {
        needsMoreFrames = true;
      }
      dirty = true;
    }
    if (targetCamX !== null && targetCamY !== null) {
      const k = 1 - Math.exp(-12 * dt);
      camX += (targetCamX - camX) * k;
      camY += (targetCamY - camY) * k;
      if (Math.hypot(targetCamX - camX, targetCamY - camY) < 0.4) {
        camX = targetCamX;
        camY = targetCamY;
        targetCamX = null;
        targetCamY = null;
        updatePannedState();
      } else {
        needsMoreFrames = true;
      }
      dirty = true;
    } else if (Math.abs(velX) > 8 || Math.abs(velY) > 8) {
      const clamped = clampFoliaCamera(cachedLayout, camX + velX * dt, camY + velY * dt, viewportW, viewportH, 16, camZoom);
      if (clamped.camX !== camX + velX * dt) velX = 0;
      if (clamped.camY !== camY + velY * dt) velY = 0;
      camX = clamped.camX;
      camY = clamped.camY;
      const friction = Math.exp(-5.4 * dt);
      velX *= friction;
      velY *= friction;
      updatePannedState();
      dirty = true;
      needsMoreFrames = true;
    } else if (velX !== 0 || velY !== 0) {
      velX = 0;
      velY = 0;
      updatePannedState();
    }
  }

  if (player.isPlaying) {
    dirty = true;
    needsMoreFrames = true;
  }

  if (dirty) {
    renderCanvasFrame();
    dirty = false;
    if (spritesDeferred) {
      needsMoreFrames = true;
    }
  }

  if (needsMoreFrames) {
    rafId = requestAnimationFrame(stepFrame);
  }
}

function getLocalPoint(clientX: number, clientY: number): { x: number; y: number } {
  const el = stageRef.value;
  if (!el) return { x: clientX, y: clientY };
  const rect = el.getBoundingClientRect();
  return { x: clientX - rect.left, y: clientY - rect.top };
}

function handlePointerDown(e: PointerEvent) {
  if (!props.active || (e.button !== 0 && e.pointerType === 'mouse')) return;
  activePointerId = e.pointerId;
  isDragging = true;
  didDragMove = false;
  targetCamX = null;
  targetCamY = null;
  velX = 0;
  velY = 0;
  dragStartX = e.clientX;
  dragStartY = e.clientY;
  dragOriginCamX = camX;
  dragOriginCamY = camY;
  lastMoveX = e.clientX;
  lastMoveY = e.clientY;
  lastMoveTs = performance.now();
  try {
    canvasRef.value?.setPointerCapture(e.pointerId);
  } catch {
    // ignore pointer capture issues on synthetic tests
  }
}

function handlePointerMove(e: PointerEvent) {
  if (!isDragging || e.pointerId !== activePointerId || !cachedLayout) {
    if (props.active && cachedLayout && !isDragging) {
      const pt = getLocalPoint(e.clientX, e.clientY);
      const hit = hitTestFoliaCanvasPoint(cachedLayout, camX, camY, pt.x, pt.y, camZoom);
      if (hit?.kind === 'tile') {
        if (hoveredKey !== hit.cell.key) {
          hoveredKey = hit.cell.key;
          dirty = true;
          ensureRaf();
        }
        hoveredTileMeta.value = {
          key: hit.cell.key,
          song: hit.cell.song,
          screenX: Math.min(Math.max(120, pt.x), Math.max(120, viewportW - 120)),
          screenY: Math.max(54, hit.cell.y * camZoom + camY - 10),
        };
      } else if (hoveredKey) {
        hoveredKey = '';
        hoveredTileMeta.value = null;
        dirty = true;
        ensureRaf();
      }
    }
    return;
  }
  const dx = e.clientX - dragStartX;
  const dy = e.clientY - dragStartY;
  if (!didDragMove && (Math.abs(dx) > 5 || Math.abs(dy) > 5)) {
    didDragMove = true;
    hoveredKey = '';
    hoveredTileMeta.value = null;
  }
  if (!didDragMove) return;

  const next = clampFoliaCamera(
    cachedLayout,
    dragOriginCamX + dx,
    dragOriginCamY + dy,
    viewportW,
    viewportH,
    16,
    camZoom,
  );
  camX = next.camX;
  camY = next.camY;
  const now = performance.now();
  const dt = Math.max(4, now - lastMoveTs);
  velX = ((e.clientX - lastMoveX) / dt) * 1000;
  velY = ((e.clientY - lastMoveY) / dt) * 1000;
  lastMoveX = e.clientX;
  lastMoveY = e.clientY;
  lastMoveTs = now;
  updatePannedState();
  markDirty();
}

function handlePointerLeave() {
  if (hoveredKey || hoveredTileMeta.value) {
    hoveredKey = '';
    hoveredTileMeta.value = null;
    markDirty();
  }
}

function handlePointerUp(e: PointerEvent) {
  if (e.pointerId !== activePointerId) return;
  isDragging = false;
  activePointerId = -1;
  try {
    canvasRef.value?.releasePointerCapture(e.pointerId);
  } catch {
    // ignore
  }

  if (didDragMove) {
    ensureRaf();
    return;
  }

  // Handle tap inside canvas
  const pt = getLocalPoint(e.clientX, e.clientY);
  for (const ctrl of hitControls) {
    if (pt.x >= ctrl.x && pt.x <= ctrl.x + ctrl.w && pt.y >= ctrl.y && pt.y <= ctrl.y + ctrl.h) {
      echoSystem.haptic('light');
      if (ctrl.id === 'play') void player.togglePlay();
      else if (ctrl.id === 'prev') void player.previous();
      else if (ctrl.id === 'next') void player.next();
      else if (ctrl.id === 'mode') player.cyclePlayMode();
      else if (ctrl.id === 'scrub' && player.durationMs > 0) {
        const ratio = Math.max(0, Math.min(1, (pt.x - ctrl.x) / Math.max(1, ctrl.w)));
        void player.seek(Math.round(ratio * player.durationMs));
      }
      markDirty();
      return;
    }
  }

  // Enlarged lyric panel (v2.8.1) swallows taps over the wall behind it.
  if (cachedLayout && !props.cleanHeroMode) {
    const panel = computeFoliaHeroPanelRect(cachedLayout, camX, camY, viewportW, viewportH, camZoom);
    if (pt.x >= panel.x && pt.x <= panel.x + panel.width && pt.y >= panel.y && pt.y <= panel.y + panel.height) {
      return;
    }
  }
  const hit = hitTestFoliaCanvasPoint(cachedLayout, camX, camY, pt.x, pt.y, camZoom);
  if (hit?.kind === 'tile') {
    echoSystem.haptic('medium');
    if (hit.cell.queueIndex === player.currentIndex) {
      void player.togglePlay();
    } else {
      void player.playQueue(player.queue, hit.cell.queueIndex);
    }
  }
}

function handleWheel(e: WheelEvent) {
  if (!props.active || !cachedLayout) return;
  targetCamX = null;
  targetCamY = null;
  targetZoom = null;

  // Desktop vertical wheel zooms camera cleanly around cursor; Shift+wheel or horizontal wheel pans
  if (!e.shiftKey && Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
    const pt = getLocalPoint(e.clientX, e.clientY);
    const factor = e.deltaY < 0 ? 1.11 : 0.90;
    const zoomed = computeZoomedFoliaCamera(
      cachedLayout,
      camX,
      camY,
      camZoom,
      camZoom * factor,
      pt.x,
      pt.y,
      viewportW,
      viewportH,
      16,
    );
    camX = zoomed.camX;
    camY = zoomed.camY;
    camZoom = zoomed.zoom;
    zoomBadgeText.value = `${camZoom.toFixed(2)}×`;
    hoveredTileMeta.value = null;
    updatePannedState();
    markDirty();
    return;
  }

  const clamped = clampFoliaCamera(
    cachedLayout,
    camX - e.deltaX,
    camY - e.deltaY,
    viewportW,
    viewportH,
    16,
    camZoom,
  );
  camX = clamped.camX;
  camY = clamped.camY;
  updatePannedState();
  markDirty();
}

function syncViewportSize() {
  const el = stageRef.value;
  if (!el) return;
  const rect = el.getBoundingClientRect();
  if (rect.width > 0 && rect.height > 0) {
    viewportW = Math.round(rect.width);
    viewportH = Math.round(rect.height);
    rebuildLayout(!pannedAway.value);
  }
}

watch(
  () => [props.active, player.queue.length, player.currentIndex, props.stageOptions?.gap],
  ([act], prev) => {
    const prevIdx = Array.isArray(prev) ? prev[2] : -1;
    const trackChanged = player.currentIndex !== prevIdx;
    rebuildLayout(!pannedAway.value || (trackChanged && props.stageOptions?.autoRecenter !== false));
    if (act) {
      pumpCoverQueue();
      ensureRaf();
    } else {
      stopRaf();
      clearMosaicSpritePool();
    }
  },
);

watch(
  () => [
    player.isPlaying,
    player.lyrics.lines.length,
    settings.lyricFontSizePx,
    props.displayedCoverUrl,
    settings.showTranslation,
    settings.showRomanization,
    props.stageOptions?.showTileCaptions,
    props.stageOptions?.rimGlow,
    props.stageOptions?.contrast,
    props.stageOptions?.highlightGlow,
    props.stageOptions?.autoRecenter,
    zhConvertVersion.value,
  ],
  () => {
    markDirty();
  },
);

// v2.8.2 第 6 條：面板副行切換（翻譯／發音／關閉）寫回共用設定。
const lyricSubToggleVisible = computed(
  () =>
    !props.cleanHeroMode &&
    Boolean(player.lyrics.hasTranslation || player.lyrics.hasRomanization),
);
const lyricSubLabel = computed(() => lyricSubModeLabel(lyricSubMode(settings)));
function cycleLyricSub() {
  const next = nextLyricSubSettings(settings);
  settings.showTranslation = next.showTranslation;
  settings.showRomanization = next.showRomanization;
  echoSystem.haptic('selection');
  markDirty();
}

const canShowRecenter = computed(() => pannedAway.value);

let resizeObs: ResizeObserver | null = null;
onMounted(() => {
  syncViewportSize();
  recenterCamera(false);
  if (typeof ResizeObserver !== 'undefined' && stageRef.value) {
    resizeObs = new ResizeObserver(() => {
      syncViewportSize();
    });
    resizeObs.observe(stageRef.value);
  }
  if (props.active) ensureRaf();
});

onUnmounted(() => {
  stopRaf();
  clearMosaicSpritePool();
  resizeObs?.disconnect();
  resizeObs = null;
});
</script>

<template>
  <div
    ref="stageRef"
    class="fc-root"
    data-folia-mosaic-stage
    @wheel.prevent="handleWheel"
  >
    <canvas
      ref="canvasRef"
      class="fc-canvas"
      data-folia-canvas
      @pointerdown="handlePointerDown"
      @pointermove="handlePointerMove"
      @pointerup="handlePointerUp"
      @pointercancel="handlePointerUp"
      @pointerleave="handlePointerLeave"
      @dblclick="recenterCamera(true)"
    />

    <!-- Floating Folia Hover Spotlight Pill -->
    <div
      v-if="hoveredTileMeta && !cleanHeroMode"
      class="fc-hover-pill pointer-events-none"
      :style="{
        left: `${hoveredTileMeta.screenX}px`,
        top: `${hoveredTileMeta.screenY}px`,
      }"
    >
      <span class="font-semibold truncate max-w-[180px]">{{ player.displayTextOf(hoveredTileMeta.song.title) }}</span>
      <span class="opacity-65 truncate max-w-[120px]">{{ player.displayTextOf(hoveredTileMeta.song.artist) }}</span>
    </div>
    <div
      v-else-if="hoveredTileMeta && cleanHeroMode"
      class="fc-hover-pill pointer-events-none"
      :style="{
        left: `${hoveredTileMeta.screenX}px`,
        top: `${hoveredTileMeta.screenY}px`,
      }"
    >
      <span class="font-semibold truncate max-w-[180px]">{{ player.displayTextOf(hoveredTileMeta.song.title) }}</span>
      <span class="opacity-65 truncate max-w-[120px]">{{ player.displayTextOf(hoveredTileMeta.song.artist) }}</span>
    </div>

    <div class="fc-bottom-pills">
      <button
        v-if="lyricSubToggleVisible"
        type="button"
        class="fc-recenter-btn am-tap"
        :aria-label="t('player.toggleRomanization')"
        data-folia-lyric-sub-toggle
        @click.stop="cycleLyricSub"
      >
        <span>{{ lyricSubLabel }}</span>
      </button>
      <button
        v-if="canShowRecenter"
        type="button"
        class="fc-recenter-btn am-tap"
        data-folia-recenter-btn
        @click.stop="recenterCamera(true); echoSystem.haptic('light')"
      >
        <Icon :icon="iconFocus2" class="w-3.5 h-3.5" />
        <span>{{ t('np.mosaicRecenter') }}</span>
      </button>
      <span
        v-if="zoomBadgeText !== '1.00×'"
        class="fc-zoom-pill tabular-nums"
      >
        {{ zoomBadgeText }}
      </span>
    </div>
  </div>
</template>

<style scoped>
.fc-root {
  position: relative;
  width: 100%;
  height: 100%;
  overflow: hidden;
  background: #08090f;
  user-select: none;
}

.fc-canvas {
  display: block;
  width: 100%;
  height: 100%;
  touch-action: none;
  cursor: grab;
}

.fc-bottom-pills {
  position: absolute;
  left: max(var(--safe-left), 16px);
  bottom: max(var(--safe-bottom), 14px);
  z-index: 20;
  display: inline-flex;
  align-items: center;
  gap: 8px;
}

.fc-recenter-btn {
  height: 30px;
  padding: 0 11px;
  border-radius: 999px;
  border: 0.5px solid rgba(255, 255, 255, 0.24);
  background: rgba(10, 12, 20, 0.72);
  backdrop-filter: blur(14px);
  color: rgba(255, 255, 255, 0.94);
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 11px;
  font-weight: 600;
  cursor: pointer;
}

.fc-zoom-pill {
  height: 28px;
  padding: 0 10px;
  border-radius: 999px;
  border: 0.5px solid rgba(255, 255, 255, 0.18);
  background: rgba(10, 12, 20, 0.58);
  backdrop-filter: blur(14px);
  color: rgba(255, 255, 255, 0.86);
  display: inline-flex;
  align-items: center;
  font-size: 11px;
  font-weight: 600;
}

.fc-hover-pill {
  position: absolute;
  transform: translate3d(-50%, -100%, 0);
  z-index: 22;
  padding: 5px 11px;
  border-radius: 999px;
  border: 0.5px solid rgba(255, 255, 255, 0.26);
  background: rgba(10, 12, 22, 0.78);
  backdrop-filter: blur(16px);
  color: #ffffff;
  font-size: 11.5px;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.42);
}
</style>
