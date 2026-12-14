<script setup lang="ts">
import { computed, nextTick, onUnmounted, ref, watch } from 'vue';
import { useRouter } from 'vue-router';
import { Icon } from '@iconify/vue';
import iconX from '@iconify/icons-tabler/x';
import iconCrosshair from '@iconify/icons-tabler/crosshair';
import iconPlayerPlayFilled from '@iconify/icons-tabler/player-play-filled';
import iconPlayerPauseFilled from '@iconify/icons-tabler/player-pause-filled';
import iconPlayerTrackNextFilled from '@iconify/icons-tabler/player-track-next-filled';
import iconPlaylist from '@iconify/icons-tabler/playlist';
import iconDisc from '@iconify/icons-tabler/disc';
import { fixCoverUrl, kugouApi } from '@/services/kugou/kugouEngine';
import { extractArtistRefsFromSong, navigateToArtistRef } from '@/services/playback/artistNavigation';
import {
  backfillMissingPlaylistCovers,
  getPlaylistCacheKey,
  getResolvedPlaylistCovers,
  hydratePlaylistCoverCache,
  isValidCoverUrl,
} from '@/services/playback/playlistCoverResolver';
import { usePlayerStore } from '@/stores/player';
import { usePlaylistsStore } from '@/stores/playlists';
import { usePluginsStore } from '@/stores/plugins';
import { useStatsStore } from '@/stores/stats';
import { useUiStore } from '@/stores/ui';
import { echoSystem } from '@/native/echoSystem';
import {
  computeVisiblePortraitWallCells,
  computeVisibleWatchHoneycombCells,
  hitTestPortraitWallCell,
  resolvePortraitWallGridSpec,
  type PortraitWallTab,
  type PortraitWallTileItem,
  type PortraitWallVisibleCell,
} from '@/utils/portraitWallLayout';

const router = useRouter();
const player = usePlayerStore();
const playlistsStore = usePlaylistsStore();
const plugins = usePluginsStore();
const stats = useStatsStore();
const ui = useUiStore();

const stageRef = ref<HTMLElement | null>(null);
const canvasRef = ref<HTMLCanvasElement | null>(null);

const activeTab = computed<PortraitWallTab>({
  get: () => ui.portraitCoverWallTab,
  set: (val) => {
    ui.portraitCoverWallTab = val;
  },
});

const activeMosaicPreset = computed(() =>
  plugins.registeredLandscapeStages.find((s) => s.id === 'mosaic' || s.engine === 'folia-canvas-mosaic') || null,
);
const stageGapPx = computed(() => {
  const opt = activeMosaicPreset.value?.options;
  const g = typeof opt?.portraitGap === 'number' ? opt.portraitGap : opt?.gap;
  if (g === 0) return 2;
  if (g === 6 || g === 12) return 12;
  return 8;
});

function resolveCleanCoverUrl(raw?: string): string {
  const fixed = fixCoverUrl(raw, 400);
  return isValidCoverUrl(fixed) ? fixed : '';
}

const artistAvatarMap = ref<Record<string, string>>({});
const resolvingClick = ref(false);
const hasFocusedArtist = ref(false);
const focusArtistTextRef = ref<HTMLElement | null>(null);
let currentFocusedArtist: PortraitWallTileItem | null = null;

const fallbackArtistCoverMap = computed(() => {
  const map = new Map<string, string>();
  const record = (artist?: string, coverUrl?: string) => {
    const cleanArtist = String(artist || '').trim().toLowerCase();
    const cleanCover = resolveCleanCoverUrl(coverUrl);
    if (cleanArtist && cleanCover && !map.has(cleanArtist)) {
      map.set(cleanArtist, cleanCover);
    }
  };
  player.queue.forEach((s) => record(s.artist, s.coverUrl));
  player.recentPlays.forEach((s) => record(s.artist, s.coverUrl));
  stats.topSongs.forEach((s) => record(s.artist, s.coverUrl));
  return map;
});

function pickSongCover(song: { artist?: string; coverUrl?: string }): string {
  return (
    resolveCleanCoverUrl(song.coverUrl) ||
    fallbackArtistCoverMap.value.get(String(song.artist || '').trim().toLowerCase()) ||
    ''
  );
}

const wallItems = computed<PortraitWallTileItem[]>(() => {
  const tab = activeTab.value;

  if (tab === 'queue') {
    const seen = new Set<string>();
    const list: PortraitWallTileItem[] = [];
    player.queue.forEach((song, idx) => {
      const key = `${song.hash || song.id}`;
      if (seen.has(key)) return;
      seen.add(key);
      list.push({
        id: `q-${key}`,
        title: song.title,
        subtitle: song.artist,
        coverUrl: pickSongCover(song),
        kind: 'queue',
        shape: 'square',
        queueIndex: idx,
        active: idx === player.currentIndex,
      });
    });
    if (list.length < 12) {
      for (const s of player.recentPlays) {
        const key = `${s.hash || s.id}`;
        if (seen.has(key)) continue;
        seen.add(key);
        list.push({
          id: `rec-${key}`,
          title: s.title,
          subtitle: s.artist,
          coverUrl: pickSongCover(s),
          kind: 'queue',
          shape: 'square',
          active: player.currentSong?.hash === s.hash,
        });
      }
    }
    return list;
  }

  if (tab === 'albums') {
    const albumMap = new Map<string, PortraitWallTileItem>();
    const registerAlbumTrack = (song: {
      id: string;
      hash: string;
      title: string;
      artist: string;
      album?: string;
      albumId?: string;
      coverUrl?: string;
    }) => {
      const albumTitle = String(song.album || '').trim() || song.title;
      const key = (song.albumId ? `id:${song.albumId}` : `name:${albumTitle}::${song.artist}`).toLowerCase();
      const normalizedCover = pickSongCover(song);
      if (albumMap.has(key)) {
        const existing = albumMap.get(key)!;
        if (!existing.coverUrl && normalizedCover) existing.coverUrl = normalizedCover;
        if (!existing.albumId && song.albumId) existing.albumId = song.albumId;
        return;
      }
      albumMap.set(key, {
        id: `alb-${key}`,
        title: albumTitle,
        subtitle: song.artist,
        coverUrl: normalizedCover,
        kind: 'albums',
        shape: 'square',
        albumId: song.albumId,
        albumName: albumTitle,
        artistName: song.artist,
      });
    };
    player.queue.forEach((s) => registerAlbumTrack(s));
    player.recentPlays.forEach((s) => registerAlbumTrack(s));
    for (const st of stats.topSongs) {
      registerAlbumTrack({
        id: st.key,
        hash: st.key,
        title: st.title,
        artist: st.artist,
        album: st.title,
        coverUrl: st.coverUrl,
      });
    }
    return Array.from(albumMap.values());
  }

  if (tab === 'artists') {
    const artistMap = new Map<string, PortraitWallTileItem>();
    const registerSongArtists = (song: { artist: string; artists?: Array<{ id: string; name: string }>; coverUrl?: string }) => {
      const refs = extractArtistRefsFromSong(song);
      for (const ref of refs) {
        const cleanName = ref.name.trim();
        if (!cleanName || cleanName === '未知歌手') continue;
        const key = (ref.id ? `id:${ref.id}` : cleanName.toLowerCase());
        const avatarOverride = artistAvatarMap.value[cleanName.toLowerCase()];
        const normalizedCover = resolveCleanCoverUrl(avatarOverride || song.coverUrl) || pickSongCover(song);
        if (artistMap.has(key)) {
          const existing = artistMap.get(key)!;
          if (!existing.coverUrl && normalizedCover) {
            existing.coverUrl = normalizedCover;
          }
          if (!existing.artistId && ref.id) existing.artistId = ref.id;
          continue;
        }
        artistMap.set(key, {
          id: `art-${key}`,
          title: cleanName,
          subtitle: '歌手主頁',
          coverUrl: normalizedCover,
          kind: 'artists',
          shape: 'circle',
          artistId: ref.id || undefined,
          artistName: cleanName,
        });
      }
    };
    player.queue.forEach((s) => registerSongArtists(s));
    player.recentPlays.forEach((s) => registerSongArtists(s));
    for (const st of stats.topSongs) {
      registerSongArtists({ artist: st.artist, coverUrl: st.coverUrl });
    }
    return Array.from(artistMap.values());
  }

  return playlistsStore.playlists.map((pl) => {
    const cacheKey = getPlaylistCacheKey(pl);
    const resolved = getResolvedPlaylistCovers(cacheKey, fixCoverUrl(pl.coverUrl, 400));
    const coverUrl = resolveCleanCoverUrl(resolved[0] || pl.coverUrl || '');
    return {
      id: `pl-${pl.id}`,
      title: pl.name,
      subtitle: `${pl.trackCount || 0} 首`,
      coverUrl,
      kind: 'playlists',
      shape: 'square',
      playlistId: pl.id,
    };
  });
});

// ---- Bounded Non-CORS LRU Cover & 80-Tile Sprite Cache (O(1) LRU + Explicit GPU Backing Release) ----
interface CachedCover {
  img: HTMLImageElement;
  status: 'loading' | 'ready' | 'error';
  retries: number;
}
const MAX_CACHE = 160;
const MAX_SPRITE_CACHE = 80;
const coverCache = new Map<string, CachedCover>();
const spriteCache = new Map<string, HTMLCanvasElement>();
const loadQueue: string[] = [];
let inFlightLoads = 0;

function releaseSpriteCanvas(canvas: HTMLCanvasElement) {
  canvas.width = 0;
  canvas.height = 0;
}

function clearSpritePool() {
  spriteCache.forEach((c) => releaseSpriteCanvas(c));
  spriteCache.clear();
}

function pumpCoverQueue() {
  if (!ui.portraitCoverWallOpen) return;
  while (inFlightLoads < 8 && loadQueue.length > 0) {
    const url = loadQueue.shift();
    if (!url) continue;
    const entry = coverCache.get(url);
    if (!entry || entry.status !== 'loading') continue;
    inFlightLoads += 1;
    entry.img.onload = () => {
      inFlightLoads = Math.max(0, inFlightLoads - 1);
      entry.status = entry.img.naturalWidth > 0 ? 'ready' : 'error';
      markDirty();
      pumpCoverQueue();
    };
    entry.img.onerror = () => {
      inFlightLoads = Math.max(0, inFlightLoads - 1);
      if (entry.retries < 2) {
        entry.retries += 1;
        entry.status = 'loading';
        const img = new Image();
        img.decoding = 'async';
        img.referrerPolicy = 'no-referrer';
        entry.img = img;
        setTimeout(() => {
          if (coverCache.get(url) === entry && entry.status === 'loading') {
            loadQueue.push(url);
            pumpCoverQueue();
          }
        }, 1200 * entry.retries);
      } else {
        entry.status = 'error';
      }
      pumpCoverQueue();
    };
    entry.img.src = url;
  }
}

function getCoverImg(url: string): HTMLImageElement | null {
  const clean = resolveCleanCoverUrl(url);
  if (!clean) return null;
  const cached = coverCache.get(clean);
  if (cached) {
    // O(1) LRU promotion via Map insertion order
    coverCache.delete(clean);
    coverCache.set(clean, cached);
    if (cached.status === 'ready' && cached.img.complete && cached.img.naturalWidth > 0) {
      return cached.img;
    }
    return null;
  }
  const img = new Image();
  img.decoding = 'async';
  img.referrerPolicy = 'no-referrer';
  coverCache.set(clean, { img, status: 'loading', retries: 0 });
  if (coverCache.size > MAX_CACHE) {
    const oldestKey = coverCache.keys().next().value;
    if (oldestKey) coverCache.delete(oldestKey);
  }
  loadQueue.push(clean);
  pumpCoverQueue();
  return null;
}

function getOrBakeTileSprite(
  cleanUrl: string,
  shape: 'circle' | 'square',
  radiusRatio: number,
  captionTitle: string,
  allowBake: boolean,
): HTMLCanvasElement | null {
  if (!cleanUrl || typeof document === 'undefined') return null;
  const capKey = captionTitle ? `|c:${captionTitle}` : '';
  const key = `${cleanUrl}|${shape}|${Math.round(radiusRatio * 100)}${capKey}`;
  const hit = spriteCache.get(key);
  if (hit) {
    spriteCache.delete(key);
    spriteCache.set(key, hit);
    return hit;
  }
  const img = getCoverImg(cleanUrl);
  if (!img || !allowBake) return null;

  const spriteSize = shape === 'circle' ? 192 : 224;
  const sprite = document.createElement('canvas');
  sprite.width = spriteSize;
  sprite.height = spriteSize;
  const sctx = sprite.getContext('2d');
  if (!sctx) {
    releaseSpriteCanvas(sprite);
    return null;
  }

  const rPx = shape === 'circle' ? spriteSize * 0.5 : Math.max(0, spriteSize * radiusRatio);
  sctx.save();
  if (shape === 'circle') {
    sctx.beginPath();
    sctx.arc(spriteSize * 0.5, spriteSize * 0.5, rPx, 0, Math.PI * 2);
  } else {
    traceRoundBox(sctx, 0, 0, spriteSize, spriteSize, rPx);
  }
  sctx.clip();
  drawCoverFit(sctx, img, 0, 0, spriteSize);

  // Bake playlist/album caption gradient & text ONCE into sprite (zero per-frame gradient/text overhead!)
  if (captionTitle && shape !== 'circle') {
    const grad = sctx.createLinearGradient(0, spriteSize * 0.52, 0, spriteSize);
    grad.addColorStop(0, 'rgba(0, 0, 0, 0)');
    grad.addColorStop(1, 'rgba(5, 6, 12, 0.86)');
    sctx.fillStyle = grad;
    sctx.fillRect(0, spriteSize * 0.52, spriteSize, spriteSize * 0.48);
    sctx.fillStyle = '#ffffff';
    sctx.font = '600 18px -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif';
    sctx.textAlign = 'left';
    sctx.textBaseline = 'bottom';
    const maxChars = 10;
    const label = captionTitle.length > maxChars ? `${captionTitle.slice(0, maxChars - 1)}…` : captionTitle;
    sctx.fillText(label, 12, spriteSize - 10);
  }
  sctx.restore();

  // Bake crisp subtle rim once inside sprite (zero per-frame stroke overhead)
  sctx.strokeStyle = shape === 'circle' ? 'rgba(255, 255, 255, 0.16)' : 'rgba(255, 255, 255, 0.14)';
  sctx.lineWidth = 1.5;
  if (shape === 'circle') {
    sctx.beginPath();
    sctx.arc(spriteSize * 0.5, spriteSize * 0.5, spriteSize * 0.5 - 0.75, 0, Math.PI * 2);
  } else {
    traceRoundBox(sctx, 0.75, 0.75, spriteSize - 1.5, spriteSize - 1.5, Math.max(0, rPx - 0.75));
  }
  sctx.stroke();

  spriteCache.set(key, sprite);
  while (spriteCache.size > MAX_SPRITE_CACHE) {
    const oldest = spriteCache.entries().next().value as [string, HTMLCanvasElement] | undefined;
    if (!oldest) break;
    spriteCache.delete(oldest[0]);
    releaseSpriteCanvas(oldest[1]);
  }
  return sprite;
}

const FALLBACK_COLORS = ['#1d243b', '#33203d', '#1c3430', '#3a2229', '#252a45', '#342c20'];

// ---- Single-Canvas 120Hz 2D Pan & Momentum Physics ----
let viewW = 0;
let viewH = 0;
let panX = 12;
let panY = 98;
let velX = 0;
let velY = 0;
let isDragging = false;
let didMove = false;
let activePointerId = -1;
let downX = 0;
let downY = 0;
let startPanX = 0;
let startPanY = 0;
let lastMoveX = 0;
let lastMoveY = 0;
let lastMoveAt = 0;
let rafId = 0;
let lastRafTs = 0;
let dirty = true;
let needsMoreBakes = false;
let motionSettleTimer: ReturnType<typeof setTimeout> | null = null;
let lastVisibleCells: PortraitWallVisibleCell[] = [];
let lastCellSize = 112;

function clearMotionSettleTimer() {
  if (motionSettleTimer) {
    clearTimeout(motionSettleTimer);
    motionSettleTimer = null;
  }
}

function traceRoundBox(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  const rad = Math.max(0, Math.min(r, Math.min(w, h) / 2));
  ctx.beginPath();
  if (rad <= 0.25) {
    ctx.rect(x, y, w, h);
    return;
  }
  ctx.moveTo(x + rad, y);
  ctx.lineTo(x + w - rad, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + rad);
  ctx.lineTo(x + w, y + h - rad);
  ctx.quadraticCurveTo(x + w, y + h, x + w - rad, y + h);
  ctx.lineTo(x + rad, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - rad);
  ctx.lineTo(x, y + rad);
  ctx.quadraticCurveTo(x, y, x + rad, y);
  ctx.closePath();
}

function drawCoverFit(ctx: CanvasRenderingContext2D, img: HTMLImageElement, x: number, y: number, s: number) {
  const iw = img.naturalWidth || img.width || 1;
  const ih = img.naturalHeight || img.height || 1;
  if (iw >= ih) {
    const sw = ih;
    ctx.drawImage(img, (iw - sw) * 0.5, 0, sw, ih, x, y, s, s);
  } else {
    const sh = iw;
    ctx.drawImage(img, 0, (ih - sh) * 0.5, iw, sh, x, y, s, s);
  }
}

function renderWall(nowMs: number) {
  const el = stageRef.value;
  const canvas = canvasRef.value;
  if (!el || !canvas) return;

  // Always read real untransformed clientWidth/clientHeight directly so 300x150 stretching NEVER occurs!
  const cw = el.clientWidth || Math.round(el.getBoundingClientRect().width);
  const ch = el.clientHeight || Math.round(el.getBoundingClientRect().height);
  if (cw > 20 && ch > 20) {
    viewW = cw;
    viewH = ch;
  }
  if (viewW <= 0 || viewH <= 0) return;

  const tabElapsed = Math.max(0, nowMs - tabAnimStartMs);
  const tabAnimating = tabAnimStartMs > 0 && tabElapsed < TAB_TRANSITION_MS;
  const isInMotion = isDragging || Math.abs(velX) > 6 || Math.abs(velY) > 6 || tabAnimating;
  const maxDpr = Math.min(2, Math.max(1, window.devicePixelRatio || 1));
  const dpr = isInMotion ? Math.min(1.5, maxDpr) : maxDpr;
  if (isInMotion) {
    clearMotionSettleTimer();
    motionSettleTimer = setTimeout(() => {
      motionSettleTimer = null;
      if (ui.portraitCoverWallOpen && !isDragging && Math.abs(velX) <= 6 && Math.abs(velY) <= 6) {
        markDirty();
      }
    }, 120);
  }

  const pxW = Math.round(viewW * dpr);
  const pxH = Math.round(viewH * dpr);
  if (canvas.width !== pxW || canvas.height !== pxH) {
    canvas.width = pxW;
    canvas.height = pxH;
  }

  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.fillStyle = activeTab.value === 'artists' ? '#000000' : '#07080d';
  ctx.fillRect(0, 0, viewW, viewH);

  const items = wallItems.value;
  const spec = resolvePortraitWallGridSpec(viewW, stageGapPx.value, items.length);
  lastCellSize = spec.cellSize;

  if (!items.length) {
    lastVisibleCells = [];
    currentFocusedArtist = null;
    if (hasFocusedArtist.value) hasFocusedArtist.value = false;
    ctx.fillStyle = 'rgba(255, 255, 255, 0.48)';
    ctx.font = '600 14px -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const emptyText =
      activeTab.value === 'playlists'
        ? '暫無播放清單，登入後即自動呈現您的雲端播放清單封面'
        : activeTab.value === 'artists'
          ? '暫無歌手記錄，先聽幾首歌吧'
          : '暫無封面內容，播放或收藏歌曲後即可呈現視界牆';
    ctx.fillText(emptyText, viewW * 0.5, viewH * 0.5);
    return;
  }

  const cells =
    activeTab.value === 'artists'
      ? computeVisibleWatchHoneycombCells(items, spec, panX, panY, viewW, viewH)
      : computeVisiblePortraitWallCells(items, spec, panX, panY, viewW, viewH);
  lastVisibleCells = cells;
  if (activeTab.value === 'artists') {
    // O(N) peak cell at last index is mathematically nearest screen center
    const centerArtist = cells.length ? cells[cells.length - 1].item : null;
    currentFocusedArtist = centerArtist;
    const nextHas = Boolean(centerArtist);
    if (hasFocusedArtist.value !== nextHas) hasFocusedArtist.value = nextHas;
    if (focusArtistTextRef.value) {
      const nextText = centerArtist?.title || '';
      if (focusArtistTextRef.value.textContent !== nextText) {
        focusArtistTextRef.value.textContent = nextText;
      }
    }
  } else {
    currentFocusedArtist = null;
    if (hasFocusedArtist.value) hasFocusedArtist.value = false;
  }

  const opt = activeMosaicPreset.value?.options;
  const showCaptions =
    activeTab.value === 'playlists' ||
    Boolean(opt?.portraitShowCaptions ?? opt?.showTileCaptions);

  const vcx = viewW * 0.5;
  const vcy = viewH * 0.5;
  const maxDiag = Math.max(180, Math.hypot(vcx, vcy));
  const MAX_BAKES_PER_FRAME = 2;
  const bakeBudgetStart = typeof performance !== 'undefined' ? performance.now() : 0;
  let bakesThisFrame = 0;
  needsMoreBakes = false;

  for (let i = 0; i < cells.length; i += 1) {
    const cell = cells[i];
    const baseSize = cell.drawSize ?? spec.cellSize;
    let s = baseSize;
    let drawX = cell.x;
    let drawY = cell.y;
    let tileAlpha = cell.alpha ?? 1;

    if (tabAnimating) {
      const cx = cell.x + baseSize * 0.5;
      const cy = cell.y + baseSize * 0.5;
      const delay = Math.min(0.28, (Math.hypot(cx - vcx, cy - vcy) / maxDiag) * 0.28);
      const rawT = Math.max(0, Math.min(1, (tabElapsed / TAB_TRANSITION_MS - delay) / (1 - delay)));
      const easeOutBack = 1 + 2.1 * Math.pow(rawT - 1, 3) + 1.1 * Math.pow(rawT - 1, 2);
      const animScale = Math.max(0.76, 0.82 + 0.18 * easeOutBack);
      s = baseSize * animScale;
      drawX = cx - s * 0.5;
      drawY = cy - s * 0.5;
      tileAlpha = (cell.alpha ?? 1) * Math.min(1, rawT * 1.25);
    }

    const isCircle = cell.item.shape === 'circle';
    const radiusRatio = isCircle ? 0.5 : spec.radius / Math.max(1, spec.cellSize);
    const tileRadius = isCircle ? s * 0.5 : radiusRatio * s;
    const cleanUrl = resolveCleanCoverUrl(cell.item.coverUrl);
    const captionTitle = showCaptions && !isCircle ? cell.item.title : '';
    const withinBudget =
      bakesThisFrame < MAX_BAKES_PER_FRAME &&
      (typeof performance === 'undefined' || performance.now() - bakeBudgetStart < 2.2);

    const key = cleanUrl
      ? `${cleanUrl}|${isCircle ? 'circle' : 'square'}|${Math.round(radiusRatio * 100)}${captionTitle ? `|c:${captionTitle}` : ''}`
      : '';
    const alreadyCachedSprite = key ? spriteCache.has(key) : false;
    const sprite = cleanUrl
      ? getOrBakeTileSprite(cleanUrl, isCircle ? 'circle' : 'square', radiusRatio, captionTitle, withinBudget)
      : null;
    if (sprite && !alreadyCachedSprite) {
      bakesThisFrame += 1;
    }

    if (sprite) {
      // Fast-path hot loop: 1 drawImage call per tile, ZERO per-tile clip(), gradient(), fillText(), or save/restore!
      ctx.globalAlpha = tileAlpha;
      ctx.drawImage(sprite, drawX, drawY, s, s);
      ctx.globalAlpha = 1;
    } else {
      const img = getCoverImg(cell.item.coverUrl);
      if (img) {
        needsMoreBakes = true;
      }
      ctx.save();
      ctx.globalAlpha = tileAlpha;
      if (isCircle) {
        ctx.beginPath();
        ctx.arc(drawX + s * 0.5, drawY + s * 0.5, s * 0.5, 0, Math.PI * 2);
        ctx.clip();
      }

      if (img) {
        drawCoverFit(ctx, img, drawX, drawY, s);
      } else {
        ctx.fillStyle = FALLBACK_COLORS[(cell.itemIndex + cell.col) % FALLBACK_COLORS.length];
        ctx.fillRect(drawX, drawY, s, s);
        ctx.fillStyle = 'rgba(255, 255, 255, 0.25)';
        ctx.font = `700 ${Math.round(Math.max(15, 22 * (s / Math.max(1, spec.cellSize))))}px sans-serif`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText('♪', drawX + s * 0.5, drawY + s * 0.5);
      }
      ctx.restore();
    }

    if (cell.item.active) {
      ctx.save();
      ctx.globalAlpha = tileAlpha;
      const badgeW = 22;
      const badgeH = 16;
      const bx = drawX + s - badgeW - 6;
      const by = drawY + 6;
      traceRoundBox(ctx, bx, by, badgeW, badgeH, 8);
      ctx.fillStyle = 'rgba(8, 10, 18, 0.72)';
      ctx.fill();
      ctx.fillStyle = '#ffffff';
      const barHeights = [5.5, 8.5, 4.5];
      for (let b = 0; b < 3; b += 1) {
        const bh = barHeights[b];
        ctx.fillRect(bx + 5 + b * 4.5, by + badgeH - 4 - bh, 2, bh);
      }
      ctx.strokeStyle = player.palette.accentLight || '#ff5d7d';
      ctx.lineWidth = 2.2;
      if (isCircle) {
        ctx.beginPath();
        ctx.arc(drawX + s * 0.5, drawY + s * 0.5, Math.max(1, s * 0.5 - 1), 0, Math.PI * 2);
      } else {
        traceRoundBox(ctx, drawX + 1, drawY + 1, s - 2, s - 2, tileRadius);
      }
      ctx.stroke();
      ctx.restore();
    }
  }
}

function stopRaf() {
  if (rafId) {
    cancelAnimationFrame(rafId);
    rafId = 0;
  }
  lastRafTs = 0;
}

function markDirty() {
  dirty = true;
  if (!rafId && ui.portraitCoverWallOpen) {
    lastRafTs = performance.now();
    rafId = requestAnimationFrame(stepFrame);
  }
}

function stepFrame(now: number) {
  rafId = 0;
  if (!ui.portraitCoverWallOpen) return;

  const dt = Math.min(0.05, Math.max(0.001, (now - lastRafTs) / 1000));
  lastRafTs = now;
  let needMore = false;

  if (!isDragging && (Math.abs(velX) > 6 || Math.abs(velY) > 6)) {
    panX += velX * dt;
    panY += velY * dt;
    const damp = Math.exp(-3.8 * dt);
    velX *= damp;
    velY *= damp;
    dirty = true;
    needMore = true;
  } else if (!isDragging) {
    velX = 0;
    velY = 0;
  }

  if (tabAnimStartMs > 0) {
    if (now - tabAnimStartMs < TAB_TRANSITION_MS) {
      dirty = true;
      needMore = true;
    } else {
      tabAnimStartMs = 0;
      dirty = true;
    }
  }

  if (dirty) {
    renderWall(now);
    dirty = false;
    if (needsMoreBakes) {
      dirty = true;
      needMore = true;
    }
  }

  if (needMore) {
    rafId = requestAnimationFrame(stepFrame);
  }
}

function recenterWall() {
  echoSystem.haptic('selection');
  velX = 0;
  velY = 0;
  panX = 12;
  panY = 98;
  markDirty();
}

function onPointerDown(e: PointerEvent) {
  if (e.button !== 0 && e.pointerType === 'mouse') return;
  activePointerId = e.pointerId;
  isDragging = true;
  didMove = false;
  velX = 0;
  velY = 0;
  downX = e.clientX;
  downY = e.clientY;
  startPanX = panX;
  startPanY = panY;
  lastMoveX = e.clientX;
  lastMoveY = e.clientY;
  lastMoveAt = performance.now();
  try {
    canvasRef.value?.setPointerCapture(e.pointerId);
  } catch {
    // ignore
  }
}

function onPointerMove(e: PointerEvent) {
  if (!isDragging || e.pointerId !== activePointerId) return;
  const dx = e.clientX - downX;
  const dy = e.clientY - downY;
  if (Math.hypot(dx, dy) > 7) didMove = true;
  panX = startPanX + dx;
  panY = startPanY + dy;

  const now = performance.now();
  const dtSec = Math.max(0.005, (now - lastMoveAt) / 1000);
  velX = (e.clientX - lastMoveX) / dtSec;
  velY = (e.clientY - lastMoveY) / dtSec;
  lastMoveX = e.clientX;
  lastMoveY = e.clientY;
  lastMoveAt = now;
  markDirty();
}

function closeWallAndNowPlaying() {
  ui.portraitCoverWallOpen = false;
  ui.nowPlayingLandscape = false;
  ui.nowPlayingOpen = false;
}

async function openAlbumDetailItem(item: PortraitWallTileItem) {
  if (resolvingClick.value) return;
  resolvingClick.value = true;
  echoSystem.haptic('light');
  try {
    let targetId = String(item.albumId || '').trim();
    if (!targetId) {
      ui.showToast('正在載入專輯詳情...', 1200);
      const q = [item.albumName || item.title, item.artistName || item.subtitle].filter(Boolean).join(' ');
      const found = await kugouApi.searchAlbums(q, 1, 6).catch(() => []);
      const exact =
        found.find((a) => a.name.toLowerCase() === (item.albumName || item.title).toLowerCase()) || found[0];
      if (exact?.id) targetId = exact.id;
    }
    if (!targetId) {
      ui.showToast('暫未找到對應線上專輯詳情');
      return;
    }
    closeWallAndNowPlaying();
    await router.push({
      path: `/album/${encodeURIComponent(targetId)}`,
      query: {
        name: item.albumName || item.title,
        ...(item.coverUrl ? { cover: item.coverUrl } : {}),
        ...(item.artistName ? { artist: item.artistName } : {}),
      },
    });
  } finally {
    resolvingClick.value = false;
  }
}

async function openArtistDetailItem(item: PortraitWallTileItem) {
  if (resolvingClick.value) return;
  resolvingClick.value = true;
  echoSystem.haptic('light');
  try {
    const ok = await navigateToArtistRef(
      { id: item.artistId || '', name: item.artistName || item.title },
      router,
      ui,
      { resolving: '正在前往歌手主頁...', notFound: '暫未匹配到該歌手主頁' },
    );
    if (ok) {
      closeWallAndNowPlaying();
    }
  } finally {
    resolvingClick.value = false;
  }
}

function onPointerUp(e: PointerEvent) {
  if (e.pointerId !== activePointerId) return;
  isDragging = false;
  activePointerId = -1;
  try {
    canvasRef.value?.releasePointerCapture(e.pointerId);
  } catch {
    // ignore
  }
  if (didMove) {
    velX = Math.max(-2200, Math.min(2200, velX));
    velY = Math.max(-2200, Math.min(2200, velY));
    markDirty();
    return;
  }

  const el = stageRef.value;
  if (!el) return;
  const rect = el.getBoundingClientRect();
  const hit = hitTestPortraitWallCell(lastVisibleCells, lastCellSize, e.clientX - rect.left, e.clientY - rect.top);
  if (!hit) return;

  const item = hit.item;
  if (item.kind === 'playlists' && item.playlistId) {
    echoSystem.haptic('light');
    closeWallAndNowPlaying();
    void router.push(`/playlist/${encodeURIComponent(item.playlistId)}`);
    return;
  }
  if (item.kind === 'albums') {
    void openAlbumDetailItem(item);
    return;
  }
  if (item.kind === 'artists') {
    void openArtistDetailItem(item);
    return;
  }
  if (typeof item.queueIndex === 'number' && item.queueIndex >= 0 && item.queueIndex < player.queue.length) {
    echoSystem.haptic('medium');
    if (item.queueIndex === player.currentIndex) {
      void player.togglePlay();
    } else {
      void player.playQueue(player.queue, item.queueIndex);
    }
    return;
  }
  const recentMatch = player.recentPlays.find((s) => `rec-${s.hash || s.id}` === item.id);
  if (recentMatch) {
    echoSystem.haptic('medium');
    void player.playQueue([recentMatch, ...player.queue.filter((q) => q.hash !== recentMatch.hash)], 0);
  }
}

function measureWall() {
  const el = stageRef.value;
  if (!el) return;
  const cw = el.clientWidth || Math.round(el.getBoundingClientRect().width);
  const ch = el.clientHeight || Math.round(el.getBoundingClientRect().height);
  if (cw > 20 && ch > 20) {
    viewW = cw;
    viewH = ch;
    markDirty();
  }
}

const TAB_TRANSITION_MS = 290;
let tabAnimStartMs = 0;
const tabPanMemory: Record<PortraitWallTab, { x: number; y: number }> = {
  playlists: { x: 12, y: 98 },
  albums: { x: 12, y: 98 },
  artists: { x: 12, y: 98 },
  queue: { x: 12, y: 98 },
};

const segTabIndex = computed(() => {
  if (activeTab.value === 'playlists') return 0;
  if (activeTab.value === 'albums') return 1;
  if (activeTab.value === 'artists') return 2;
  return -1;
});

function switchTab(tab: PortraitWallTab) {
  if (tab === activeTab.value) return;
  echoSystem.haptic('selection');
  tabPanMemory[activeTab.value] = { x: panX, y: panY };
  velX = 0;
  velY = 0;
  const targetPan = tabPanMemory[tab] || { x: 12, y: 98 };
  panX = targetPan.x;
  panY = targetPan.y;
  tabAnimStartMs = performance.now();
  activeTab.value = tab;
  if (tab === 'playlists' && !playlistsStore.playlists.length) {
    void playlistsStore.fetchPlaylists(false);
  }
  markDirty();
}

function openNowPlayingFromPill() {
  echoSystem.haptic('light');
  ui.portraitCoverWallOpen = false;
  if (player.currentSong) {
    ui.openNowPlaying('cover');
  } else {
    void router.push('/library');
  }
}

function openLandscapeFromWall() {
  echoSystem.haptic('light');
  if (!player.currentSong) {
    ui.showToast('請先點擊一首歌曲再進入橫屏矩陣');
    return;
  }
  ui.portraitCoverWallOpen = false;
  ui.openNowPlayingLandscape('mosaic');
}

// Watch stageRef dynamically because it sits inside v-if!
watch(
  stageRef,
  (el, _prev, onCleanup) => {
    if (!el) return;
    measureWall();
    void nextTick(() => measureWall());
    if (typeof ResizeObserver !== 'undefined') {
      const obs = new ResizeObserver(() => measureWall());
      obs.observe(el);
      onCleanup(() => obs.disconnect());
    }
  },
  { flush: 'post' },
);

watch(
  () => ui.portraitCoverWallOpen,
  (open) => {
    if (open) {
      void hydratePlaylistCoverCache();
      if (playlistsStore.playlists.length === 0) {
        void playlistsStore.fetchPlaylists(false).then(() => {
          void backfillMissingPlaylistCovers(playlistsStore.playlists);
        });
      } else {
        void backfillMissingPlaylistCovers(playlistsStore.playlists);
      }
      void nextTick(() => {
        measureWall();
        pumpCoverQueue();
        markDirty();
      });
    } else {
      stopRaf();
      clearMotionSettleTimer();
      clearSpritePool();
    }
  },
  { immediate: true },
);

watch(
  () => [activeTab.value, wallItems.value.map((w) => w.coverUrl).join('|'), player.currentIndex, stageGapPx.value],
  () => {
    if (ui.portraitCoverWallOpen) {
      markDirty();
    }
  },
);

onUnmounted(() => {
  stopRaf();
  clearMotionSettleTimer();
  clearSpritePool();
});
</script>

<template>
  <Transition name="am-sheet">
    <div
      v-if="ui.portraitCoverWallOpen"
      ref="stageRef"
      class="pw-root"
      data-folia-portrait-wall
    >
      <!-- Single-Canvas Infinite Brick Cover Wall -->
      <canvas
        ref="canvasRef"
        class="pw-canvas"
        @pointerdown="onPointerDown"
        @pointermove="onPointerMove"
        @pointerup="onPointerUp"
        @pointercancel="onPointerUp"
      />

      <!-- Top & bottom soft optical edge feathering so floating pills pop cleanly -->
      <div class="pw-top-vignette" />
      <div class="pw-bottom-vignette" />

      <!-- Floating Translucent Header + Segmented 歌单 ｜ 专辑 ｜ 歌手 Filter Capsule -->
      <header class="pw-header">
        <div class="flex items-center justify-between gap-2">
          <div class="pw-brand-pill px-3.5 py-1.5 rounded-full inline-flex items-center gap-2">
            <span class="text-[16px] font-bold tracking-tight text-white">封面視界</span>
            <span class="text-[11px] font-semibold text-white/65 tabular-nums">{{ wallItems.length }}</span>
          </div>

          <div class="flex items-center gap-1.5">
            <button
              type="button"
              class="pw-queue-toggle am-tap"
              :class="{ 'is-active': activeTab === 'queue' }"
              data-portrait-wall-queue-btn
              @click="switchTab(activeTab === 'queue' ? 'albums' : 'queue')"
            >
              在播佇列
            </button>
            <button
              type="button"
              class="pw-circle-btn am-tap"
              aria-label="查看回中"
              @click="recenterWall"
            >
              <Icon :icon="iconCrosshair" class="w-4.5 h-4.5 text-white/90" />
            </button>
            <button
              type="button"
              class="pw-circle-btn am-tap"
              aria-label="退出封面視界"
              data-portrait-wall-close
              @click="ui.portraitCoverWallOpen = false"
            >
              <Icon :icon="iconX" class="w-4.5 h-4.5 text-white" />
            </button>
          </div>
        </div>

        <div class="mt-2.5 flex justify-center">
          <div class="pw-seg-pill" data-portrait-wall-tabs>
            <div
              class="pw-seg-indicator"
              :style="{
                opacity: segTabIndex >= 0 ? 1 : 0,
                transform: `translate3d(${Math.max(0, segTabIndex) * 100}%, 0, 0) scale(${segTabIndex >= 0 ? 1 : 0.9})`,
              }"
            />
            <button
              type="button"
              class="pw-seg-btn am-tap"
              :class="{ 'is-active': activeTab === 'playlists' }"
              @click="switchTab('playlists')"
            >
              播放清單
            </button>
            <button
              type="button"
              class="pw-seg-btn am-tap"
              :class="{ 'is-active': activeTab === 'albums' }"
              @click="switchTab('albums')"
            >
              專輯
            </button>
            <button
              type="button"
              class="pw-seg-btn am-tap"
              :class="{ 'is-active': activeTab === 'artists' }"
              @click="switchTab('artists')"
            >
              歌手
            </button>
          </div>
        </div>
      </header>

      <!-- Centered Single Focus Artist Pill (Direct-DOM textContent: zero Vue reactivity during Watch Honeycomb pan!) -->
      <div
        v-show="activeTab === 'artists' && hasFocusedArtist"
        class="pw-artist-focus-wrap"
      >
        <button
          type="button"
          class="pw-artist-focus-pill am-tap"
          data-portrait-wall-focus-artist
          @click="currentFocusedArtist && openArtistDetailItem(currentFocusedArtist)"
        >
          <span ref="focusArtistTextRef" class="truncate" />
        </button>
      </div>

      <!-- Floating Bottom Frosted Mini-Player Bar -->
      <footer class="pw-footer">
        <button
          type="button"
          class="pw-dock-circle am-tap"
          aria-label="橫屏封面矩陣"
          @click="openLandscapeFromWall"
        >
          <Icon :icon="iconDisc" class="w-5 h-5 text-white/92" />
        </button>

        <div
          class="pw-mini-pill am-tap"
          role="button"
          tabindex="0"
          data-portrait-wall-mini
          @click="openNowPlayingFromPill"
        >
          <div class="pw-mini-thumb">
            <img
              v-if="player.currentSong?.coverUrl"
              :src="player.currentSong.coverUrl"
              alt=""
              class="w-full h-full object-cover"
            />
            <Icon v-else :icon="iconPlaylist" class="w-4 h-4 text-white/65" />
          </div>
          <div class="min-w-0 flex-1">
            <div class="text-[13px] font-semibold text-white truncate leading-tight">
              {{ player.currentSong?.title || '點擊封面開始聆聽' }}
            </div>
            <div class="text-[11px] text-white/65 truncate leading-tight mt-0.5">
              {{ player.currentSong?.artist || '迷音 · Folia 封面視界' }}
            </div>
          </div>
          <button
            type="button"
            class="pw-mini-play am-tap"
            aria-label="播放/暫停"
            @click.stop="player.togglePlay()"
          >
            <Icon
              :icon="player.isPlaying ? iconPlayerPauseFilled : iconPlayerPlayFilled"
              class="w-4 h-4 text-white"
            />
          </button>
        </div>

        <button
          type="button"
          class="pw-dock-circle pw-dock-accent am-tap"
          aria-label="下一首"
          @click="player.next()"
        >
          <Icon :icon="iconPlayerTrackNextFilled" class="w-4.5 h-4.5 text-white" />
        </button>
      </footer>
    </div>
  </Transition>
</template>

<style scoped>
.pw-root {
  position: fixed;
  top: 0;
  right: 0;
  bottom: 0;
  left: 0;
  z-index: 66;
  background: #07080d;
  overflow: hidden;
  user-select: none;
}

.pw-canvas {
  display: block;
  width: 100%;
  height: 100%;
  touch-action: none;
  cursor: grab;
}

.pw-canvas:active {
  cursor: grabbing;
}

.pw-top-vignette {
  position: absolute;
  top: 0;
  left: 0;
  right: 0;
  height: 148px;
  pointer-events: none;
  background: linear-gradient(180deg, rgba(7, 8, 13, 0.86) 0%, rgba(7, 8, 13, 0.44) 56%, rgba(7, 8, 13, 0) 100%);
}

.pw-bottom-vignette {
  position: absolute;
  left: 0;
  right: 0;
  bottom: 0;
  height: 112px;
  pointer-events: none;
  background: linear-gradient(0deg, rgba(7, 8, 13, 0.86) 0%, rgba(7, 8, 13, 0.36) 62%, rgba(7, 8, 13, 0) 100%);
}

.pw-header {
  position: absolute;
  top: max(var(--safe-top), 12px);
  left: 14px;
  right: 14px;
  z-index: 12;
  pointer-events: none;
}

.pw-brand-pill,
.pw-queue-toggle,
.pw-circle-btn,
.pw-seg-pill,
.pw-dock-circle,
.pw-mini-pill {
  pointer-events: auto;
  background: rgba(16, 18, 28, 0.78);
  border: 0.5px solid rgba(255, 255, 255, 0.22);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.18), 0 10px 26px rgba(0, 0, 0, 0.42);
}

.pw-queue-toggle {
  height: 32px;
  padding: 0 11px;
  border-radius: 999px;
  color: rgba(255, 255, 255, 0.84);
  font-size: 12px;
  font-weight: 600;
}

.pw-queue-toggle.is-active {
  background: rgba(255, 255, 255, 0.92);
  color: #101218;
}

.pw-circle-btn {
  width: 34px;
  height: 34px;
  border-radius: 50%;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}

.pw-seg-pill {
  position: relative;
  display: inline-grid;
  grid-template-columns: repeat(3, minmax(68px, 1fr));
  align-items: center;
  padding: 3px;
  border-radius: 999px;
}

.pw-seg-indicator {
  position: absolute;
  top: 3px;
  left: 3px;
  width: calc((100% - 6px) / 3);
  height: 30px;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.94);
  box-shadow: 0 4px 12px rgba(0, 0, 0, 0.24);
  transition:
    transform 300ms cubic-bezier(0.22, 1, 0.36, 1),
    opacity 200ms ease;
  pointer-events: none;
}

.pw-seg-btn {
  position: relative;
  z-index: 1;
  border: 0;
  border-radius: 999px;
  height: 30px;
  padding: 0 18px;
  background: transparent;
  color: rgba(255, 255, 255, 0.74);
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
  transition: color 220ms ease;
}

.pw-seg-btn.is-active {
  color: #101218;
}

.pw-artist-focus-wrap {
  position: absolute;
  left: 0;
  right: 0;
  bottom: calc(max(var(--safe-bottom), 16px) + 60px);
  z-index: 12;
  display: flex;
  justify-content: center;
  pointer-events: none;
}

.pw-artist-focus-pill {
  pointer-events: auto;
  max-width: 68vw;
  height: 30px;
  padding: 0 14px;
  border-radius: 999px;
  background: rgba(16, 18, 28, 0.82);
  border: 0.5px solid rgba(255, 255, 255, 0.22);
  box-shadow: 0 8px 20px rgba(0, 0, 0, 0.45);
  color: rgba(255, 255, 255, 0.94);
  font-size: 12.5px;
  font-weight: 600;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}

.pw-footer {
  position: absolute;
  left: 14px;
  right: 14px;
  bottom: max(var(--safe-bottom), 16px);
  z-index: 12;
  display: flex;
  align-items: center;
  gap: 10px;
  pointer-events: none;
}

.pw-dock-circle {
  width: 46px;
  height: 46px;
  border-radius: 50%;
  flex-shrink: 0;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}

.pw-dock-accent {
  background: linear-gradient(135deg, rgba(250, 36, 60, 0.86), rgba(255, 102, 74, 0.86));
  border-color: rgba(255, 255, 255, 0.28);
}

.pw-mini-pill {
  flex: 1;
  min-width: 0;
  height: 48px;
  padding: 0 8px 0 6px;
  border-radius: 999px;
  display: flex;
  align-items: center;
  gap: 10px;
  cursor: pointer;
}

.pw-mini-thumb {
  width: 36px;
  height: 36px;
  border-radius: 50%;
  overflow: hidden;
  background: rgba(255, 255, 255, 0.12);
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}

.pw-mini-play {
  width: 32px;
  height: 32px;
  border-radius: 50%;
  border: 0;
  background: rgba(255, 255, 255, 0.16);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}
</style>
