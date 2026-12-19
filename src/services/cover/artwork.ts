// 封面模型（照 Apple Music 架構原則獨立實作，不複製程式碼／素材）：
// - 靜態預覽幀與影片在同一個模型裡不可分：有影片必配靜幀墊底。
// - 每個 variant 自帶長寬比與失敗退回圖（fallback 是模型的一部分，
//   不是事後補救）。
// - 就緒才揭示：影片首幀就緒前只顯示靜幀；影片錯誤／心跳逾時
//   退回靜幀，容器不重建。
// - 本地與線上來源同一模型、同一解析入口：本地離線守衛只擋
//   「本地檔的遠端封面」，線上串流曲目的遠端封面永遠可顯示。
import type { Song } from '@/types/music';
import { coverUrlAtSize, coverNeededPx } from '@/utils/coverImage';

function isRemoteCoverUri(url: string): boolean {
  return (
    /^https?:\/\//i.test(url) &&
    !/^https?:\/\/(?:localhost|127\.0\.0\.1)\//i.test(url) &&
    !/^https?:\/\/asset\.localhost\//i.test(url)
  );
}

export type ArtworkVariantId =
  | 'square1x1'
  | 'tall3x4'
  | 'detailSquare'
  | 'detailTall'
  | 'backgroundMotion1x1'
  | 'wide21x9'
  | 'medium16x9';

export interface ArtworkVariant {
  id: ArtworkVariantId;
  /** 寬 / 高 */
  aspectRatio: number;
  /** 此 variant 失敗時退回的靜態圖（由 resolveArtwork 填入） */
  fallbackArt: string;
}

const VARIANT_ASPECT: Record<ArtworkVariantId, number> = {
  square1x1: 1,
  tall3x4: 3 / 4,
  detailSquare: 1,
  detailTall: 3 / 4,
  backgroundMotion1x1: 1,
  wide21x9: 21 / 9,
  medium16x9: 16 / 9,
};

export type ArtworkScene =
  | 'immersive'
  | 'square'
  | 'albumDetail'
  | 'background'
  | 'wide'
  | 'medium';

const SCENE_VARIANT: Record<ArtworkScene, ArtworkVariantId> = {
  immersive: 'tall3x4',
  square: 'square1x1',
  albumDetail: 'detailSquare',
  background: 'backgroundMotion1x1',
  wide: 'wide21x9',
  medium: 'medium16x9',
};

export interface Artwork {
  variant: ArtworkVariant;
  /** 靜態預覽幀（墊底，永遠先顯示）；空字串代表用品牌佔位 */
  previewFrame: string;
  /** 動態封面影片；與 previewFrame 同模型配對，就緒才揭示 */
  video: string;
  /** 依序嘗試的靜態候選（載入失敗逐一退回，最後品牌佔位） */
  candidates: string[];
  sourceKind: 'local' | 'remote' | 'placeholder';
  /** 同一容器識別：同歌同 variant 不重建 */
  containerKey: string;
}

/**
 * 遠端封面 URL 正規化：QQ／網易等線上來源常給 http:// 圖床地址，
 * WebView 以 https 來源載入時被混合內容擋下，封面整張消失
 * （酷狗來源有在源頭轉 https，外掛串流曲目沒有）。非本機／
 * 非區網的 http 遠端圖一律升 https；{size} 佔位與協定相對
 * 地址一併處理。
 */
export function normalizeCoverUrl(raw: string): string {
  let url = String(raw || '').trim();
  if (!url) return '';
  if (url.startsWith('//')) url = `https:${url}`;
  if (/^http:\/\//i.test(url)) {
    const host = url.replace(/^http:\/\//i, '').split(/[/:?#]/)[0].toLowerCase();
    const isLocalHost =
      host === 'localhost' ||
      host === '127.0.0.1' ||
      /^192\.168\./.test(host) ||
      /^10\./.test(host) ||
      /^172\.(1[6-9]|2\d|3[01])\./.test(host);
    if (!isLocalHost) url = url.replace(/^http:\/\//i, 'https://');
  }
  return url;
}

export type SongCoverFields = Partial<Song> & {
  picUrl?: string;
  albumPic?: string;
  imgUrl?: string;
  image?: string;
  artworkUrl?: string;
  cover?: string;
};

/** 封面候選欄位：正規欄位優先，外掛串流曲目的別名欄位補位。 */
export function songCoverCandidates(song: SongCoverFields | null | undefined): string[] {
  if (!song) return [];
  const raw = [
    song.coverUrl,
    song.coverThumbUrl,
    song.picUrl,
    song.albumPic,
    song.imgUrl,
    song.image,
    song.artworkUrl,
    song.cover,
  ];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const value of raw) {
    const url = normalizeCoverUrl(typeof value === 'string' ? value : '');
    if (!url || seen.has(url)) continue;
    seen.add(url);
    out.push(url);
  }
  return out;
}

export interface ResolveArtworkOptions {
  scene?: ArtworkScene;
  /** 是否本地檔（由 localOfflineGuard.isLocalSong 判定後傳入，避免循環相依） */
  isLocal?: boolean;
  localOfflineModeEnabled?: boolean;
  displayCssPx?: number;
  /** 即時提取的內嵌封面（本地歌無封面時） */
  extractedCoverUrl?: string;
  /** 已配對的動態封面影片（本地影片或抓取快取） */
  video?: string;
  /** iTunes 已下載補圖等覆寫封面 */
  overrideCoverUrl?: string;
}

/**
 * 單一解析入口：本地與線上同一模型。
 * - 線上串流曲目：遠端封面直接可用，本地離線守衛不擋。
 * - 本地檔＋離線模式：只用本地封面／縮圖／即時提取，擋遠端。
 * - 任何來源都沒有：previewFrame 為空，UI 顯示品牌佔位，
 *   永不整片空白。
 */
export function resolveArtwork(
  song: SongCoverFields | null | undefined,
  options: ResolveArtworkOptions = {},
): Artwork {
  const scene = options.scene || 'square';
  const variantId = SCENE_VARIANT[scene];
  const local = Boolean(options.isLocal);
  const guardRemote = Boolean(options.localOfflineModeEnabled) && local;

  const ordered: string[] = [];
  const push = (url: string) => {
    const clean = normalizeCoverUrl(url);
    if (clean && !ordered.includes(clean)) ordered.push(clean);
  };
  if (options.extractedCoverUrl) push(options.extractedCoverUrl);
  if (options.overrideCoverUrl) push(options.overrideCoverUrl);
  for (const candidate of songCoverCandidates(song)) push(candidate);

  const allowed = ordered.filter((url) => !(guardRemote && isRemoteCoverUri(url)));
  const needed = coverNeededPx(options.displayCssPx || 420);
  const candidates = allowed.map((url) => coverUrlAtSize(url, needed));
  const previewFrame = candidates[0] || '';
  const sourceKind: Artwork['sourceKind'] = !previewFrame
    ? 'placeholder'
    : isRemoteCoverUri(previewFrame)
      ? 'remote'
      : 'local';

  return {
    variant: {
      id: variantId,
      aspectRatio: VARIANT_ASPECT[variantId],
      fallbackArt: previewFrame,
    },
    previewFrame,
    video: String(options.video || '').trim(),
    candidates,
    sourceKind,
    containerKey: `${String(song?.id || song?.hash || 'none')}:${variantId}`,
  };
}

/**
 * 就緒才揭示的狀態流（純邏輯，可測）：
 * poster（靜幀）→ videoReady（首幀就緒才露出影片）
 * 任一錯誤／心跳逾時 → 回到 poster；靜幀載入失敗逐一退候選，
 * 候選用盡 → placeholder。容器不重建，只換狀態。
 */
export type ArtworkRevealState = 'poster' | 'videoReady' | 'placeholder';

export class ArtworkReveal {
  state: ArtworkRevealState;
  private candidateIndex = 0;

  constructor(private artwork: Artwork) {
    this.state = artwork.previewFrame ? 'poster' : 'placeholder';
  }

  get currentStatic(): string {
    return this.artwork.candidates[this.candidateIndex] || '';
  }

  /** 影片首幀就緒才揭示；無影片時呼叫無效。 */
  onVideoReady(): ArtworkRevealState {
    if (this.artwork.video) this.state = 'videoReady';
    return this.state;
  }

  /** 影片錯誤／心跳逾時：退回靜幀（模型內建退回）。 */
  onVideoError(): ArtworkRevealState {
    this.state = this.currentStatic ? 'poster' : 'placeholder';
    return this.state;
  }

  /** 靜幀載入失敗：退下一個候選，用盡顯示品牌佔位。 */
  onStaticError(): ArtworkRevealState {
    if (this.candidateIndex < this.artwork.candidates.length - 1) {
      this.candidateIndex += 1;
      this.state = 'poster';
    } else {
      this.state = 'placeholder';
    }
    return this.state;
  }
}
