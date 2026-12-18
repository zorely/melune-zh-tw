import type { Song } from '@/types/music';

/**
 * 獨立動態佇列（插播佇列）規則（v1.0.1，借鑑 Poweramp 的佇列結構獨立實作）。
 *
 * 模型：播放清單仍是單一實體陣列（原生 catalog／預取窗不變），但「加入佇列」
 * 的曲目以 `queueInsert` 標記成為獨立的邏輯佇列：
 * - 加入佇列不改原播放清單（原清單同曲不移除，插播是標記副本）。
 * - 待播插播 = 目前曲目之後、帶標記的條目，依清單順序播放。
 * - 插播播完依 `endBehavior` 回到原清單繼續／停止／重複插播佇列。
 * - 隨機模式可忽略（插播優先且依序），播完才恢復隨機。
 * - 重啟後佇列只還原、不自動啟動播放（hydrate 不呼叫播放）。
 */

export type QueueInsertPosition = 'next' | 'after-queue';
export type QueueEndBehavior = 'resume' | 'stop' | 'repeat-queue';

export interface QueueRulesSettings {
  /** 「下一首播放」的插入位置：緊接目前曲目（next）或排在待播插播之後（after-queue）。 */
  insertPosition: QueueInsertPosition;
  /** 待播插播播完後：回到原播放清單繼續／停止／重複插播佇列。 */
  endBehavior: QueueEndBehavior;
  /** 加入佇列時先清空舊的待播插播。 */
  clearPendingOnAdd: boolean;
  /** 隨機模式下插播優先依序播放（忽略隨機），播完恢復隨機。 */
  ignoreShuffle: boolean;
}

export const DEFAULT_QUEUE_RULES: QueueRulesSettings = {
  insertPosition: 'next',
  endBehavior: 'resume',
  clearPendingOnAdd: false,
  ignoreShuffle: true,
};

export function sanitizeQueueRules(raw: unknown): QueueRulesSettings {
  const src = (raw && typeof raw === 'object' ? raw : {}) as Partial<QueueRulesSettings>;
  return {
    insertPosition: src.insertPosition === 'after-queue' ? 'after-queue' : 'next',
    endBehavior:
      src.endBehavior === 'stop' || src.endBehavior === 'repeat-queue' ? src.endBehavior : 'resume',
    clearPendingOnAdd: src.clearPendingOnAdd === true,
    ignoreShuffle: src.ignoreShuffle !== false,
  };
}

export function isQueueInsert(song: Partial<Song> | null | undefined): boolean {
  return Boolean(song && song.queueInsert === true);
}

/** 標記副本：加入佇列不動原清單條目本身。 */
export function tagQueueInsert(song: Song): Song {
  return song.queueInsert === true ? song : { ...song, queueInsert: true };
}

/** 離開佇列語境（最近播放、換新清單）時移除標記，避免舊標記在新清單復活。 */
export function stripQueueInsert(song: Song): Song {
  if (song.queueInsert !== true) return song;
  const copy: Song = { ...song };
  delete copy.queueInsert;
  return copy;
}

/**
 * 判斷新清單是否就是目前佇列本身（點佇列列播放等同參照重入）：
 * 全部條目都是目前佇列的同一物件參照時保留插播標記，否則視為新清單並清標記。
 */
export function shouldPreserveInsertTags(incoming: readonly Song[], current: readonly Song[]): boolean {
  if (incoming.length === 0 || current.length === 0) return false;
  const refs = new Set<Song>(current);
  return incoming.every((s) => refs.has(s));
}

/** 待播插播的索引（目前曲目之後、帶標記），依播放順序。 */
export function pendingInsertIndices(queue: readonly Song[], currentIndex: number): number[] {
  const out: number[] = [];
  for (let i = Math.max(0, currentIndex + 1); i < queue.length; i += 1) {
    if (isQueueInsert(queue[i])) out.push(i);
  }
  return out;
}

export function firstPendingInsertIndex(queue: readonly Song[], currentIndex: number): number {
  const pending = pendingInsertIndices(queue, currentIndex);
  return pending.length > 0 ? pending[0] : -1;
}

/**
 * 插入位置：
 * - play-next + next：緊接目前曲目（新插播排在舊待播之前）。
 * - play-next + after-queue／append：排在最後一首待播插播之後（FIFO）；
 *   無待播插播時緊接目前曲目，成為第一首插播、播完回原清單。
 */
export function queueInsertionIndex(
  queue: readonly Song[],
  currentIndex: number,
  settings: QueueRulesSettings,
  mode: 'play-next' | 'append',
): number {
  const afterCurrent = Math.min(queue.length, Math.max(0, currentIndex + 1));
  if (mode === 'play-next' && settings.insertPosition === 'next') return afterCurrent;
  const pending = pendingInsertIndices(queue, currentIndex);
  if (pending.length === 0) return afterCurrent;
  return pending[pending.length - 1] + 1;
}

/** 包含 currentIndex 的連續插播段起點（重複佇列用）；目前非插播回 -1。 */
export function insertRunStartIndex(queue: readonly Song[], currentIndex: number): number {
  if (currentIndex < 0 || currentIndex >= queue.length || !isQueueInsert(queue[currentIndex])) return -1;
  let start = currentIndex;
  while (start > 0 && isQueueInsert(queue[start - 1])) start -= 1;
  return start;
}

export type QueueAdvanceDecision =
  | { action: 'advance' }
  | { action: 'stop' }
  | { action: 'repeat-queue'; index: number };

/**
 * 曲目自然播完（autoAdvance）且正好是插播段尾端（下一首不是插播）時，
 * 依 endBehavior 決定；手動切歌不套用（使用者意圖優先，一律 advance）。
 * resume = 回原清單下一首（實體順序即如此，含清單尾端繞回由呼叫端處理）。
 */
export function decideQueueAdvance(
  queue: readonly Song[],
  currentIndex: number,
  settings: QueueRulesSettings,
  autoAdvance: boolean,
): QueueAdvanceDecision {
  if (!autoAdvance) return { action: 'advance' };
  if (currentIndex < 0 || currentIndex >= queue.length) return { action: 'advance' };
  if (!isQueueInsert(queue[currentIndex])) return { action: 'advance' };
  const nextIdx = currentIndex + 1;
  if (nextIdx < queue.length && isQueueInsert(queue[nextIdx])) return { action: 'advance' };
  if (settings.endBehavior === 'stop') return { action: 'stop' };
  if (settings.endBehavior === 'repeat-queue') {
    const start = insertRunStartIndex(queue, currentIndex);
    if (start >= 0) return { action: 'repeat-queue', index: start };
  }
  return { action: 'advance' };
}
