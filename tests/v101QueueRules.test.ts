import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Song } from '@/types/music';
import {
  DEFAULT_QUEUE_RULES,
  decideQueueAdvance,
  firstPendingInsertIndex,
  insertRunStartIndex,
  isQueueInsert,
  pendingInsertIndices,
  queueInsertionIndex,
  sanitizeQueueRules,
  shouldPreserveInsertTags,
  stripQueueInsert,
  tagQueueInsert,
  type QueueRulesSettings,
} from '@/services/playback/queueRules';

const rootDir = resolve(__dirname, '..');
const readSrc = (rel: string) => readFileSync(resolve(rootDir, rel), 'utf8');

const song = (id: string, insert = false): Song =>
  ({
    id,
    hash: `h-${id}`,
    title: id,
    artist: 'artist',
    album: '',
    duration: 180,
    coverUrl: '',
    ...(insert ? { queueInsert: true } : {}),
  }) as Song;

const rules = (patch: Partial<QueueRulesSettings> = {}): QueueRulesSettings => ({
  ...DEFAULT_QUEUE_RULES,
  ...patch,
});

describe('v1.0.1 插播佇列規則（queueRules）', () => {
  it('預設：緊接目前曲目、播完回原清單、不清空舊插播、忽略隨機', () => {
    expect(DEFAULT_QUEUE_RULES).toEqual({
      insertPosition: 'next',
      endBehavior: 'resume',
      clearPendingOnAdd: false,
      ignoreShuffle: true,
    });
    expect(sanitizeQueueRules(null)).toEqual(DEFAULT_QUEUE_RULES);
    expect(sanitizeQueueRules({ insertPosition: 'bogus', endBehavior: 'stop', ignoreShuffle: false })).toEqual(
      rules({ endBehavior: 'stop', ignoreShuffle: false }),
    );
  });

  it('Play Next 插入位置：next 緊接目前曲目（排在舊待播之前）', () => {
    const queue = [song('a'), song('b'), song('x', true), song('c')];
    // 目前 b（index 1），待播插播 x 在 index 2
    expect(queueInsertionIndex(queue, 1, rules(), 'play-next')).toBe(2);
  });

  it('Play Next 插入位置：after-queue 排在待播插播之後（FIFO）', () => {
    const queue = [song('a'), song('b'), song('x', true), song('y', true), song('c')];
    expect(queueInsertionIndex(queue, 1, rules({ insertPosition: 'after-queue' }), 'play-next')).toBe(4);
    // 無待播插播時成為第一首插播（緊接目前曲目）
    expect(queueInsertionIndex([song('a'), song('b'), song('c')], 1, rules({ insertPosition: 'after-queue' }), 'play-next')).toBe(2);
  });

  it('加入佇列尾端：排在待播插播之後、回原清單之前', () => {
    const queue = [song('a'), song('b'), song('x', true), song('c'), song('d')];
    expect(queueInsertionIndex(queue, 1, rules(), 'append')).toBe(3);
    expect(queueInsertionIndex([song('a'), song('b')], 0, rules(), 'append')).toBe(1);
  });

  it('待播插播只算目前曲目之後的標記條目', () => {
    const queue = [song('x', true), song('a'), song('y', true), song('b'), song('z', true)];
    expect(pendingInsertIndices(queue, 1)).toEqual([2, 4]);
    expect(firstPendingInsertIndex(queue, 1)).toBe(2);
    expect(firstPendingInsertIndex(queue, 4)).toBe(-1);
  });

  it('佇列播完行為：resume 回原清單、stop 停止、repeat-queue 重播插播段', () => {
    const queue = [song('a'), song('x', true), song('y', true), song('b')];
    // 目前 y（插播段尾端，下一首是原清單 b）
    expect(decideQueueAdvance(queue, 2, rules(), true)).toEqual({ action: 'advance' });
    expect(decideQueueAdvance(queue, 2, rules({ endBehavior: 'stop' }), true)).toEqual({ action: 'stop' });
    expect(decideQueueAdvance(queue, 2, rules({ endBehavior: 'repeat-queue' }), true)).toEqual({
      action: 'repeat-queue',
      index: 1,
    });
    // 插播段中間（下一首仍是插播）一律往下
    expect(decideQueueAdvance(queue, 1, rules({ endBehavior: 'stop' }), true)).toEqual({ action: 'advance' });
    // 目前是原清單曲目不套用
    expect(decideQueueAdvance(queue, 0, rules({ endBehavior: 'stop' }), true)).toEqual({ action: 'advance' });
    // 手動切歌不套用播完行為
    expect(decideQueueAdvance(queue, 2, rules({ endBehavior: 'stop' }), false)).toEqual({ action: 'advance' });
    // 插播在清單尾端也算播完
    const tail = [song('a'), song('b'), song('x', true)];
    expect(decideQueueAdvance(tail, 2, rules({ endBehavior: 'stop' }), true)).toEqual({ action: 'stop' });
    expect(insertRunStartIndex(queue, 2)).toBe(1);
    expect(insertRunStartIndex(queue, 3)).toBe(-1);
  });

  it('標記副本不改原清單條目；離開佇列語境可移除標記', () => {
    const original = song('a');
    const tagged = tagQueueInsert(original);
    expect(isQueueInsert(original)).toBe(false);
    expect(isQueueInsert(tagged)).toBe(true);
    expect(tagged).not.toBe(original);
    expect(isQueueInsert(stripQueueInsert(tagged))).toBe(false);
    expect(stripQueueInsert(original)).toBe(original);
  });

  it('換新清單清標記、佇列同參照重入保留標記', () => {
    const queue = [song('a'), song('x', true)];
    expect(shouldPreserveInsertTags(queue, queue)).toBe(true);
    expect(shouldPreserveInsertTags([queue[1]], queue)).toBe(true);
    expect(shouldPreserveInsertTags([song('a'), song('x', true)], queue)).toBe(false);
    expect(shouldPreserveInsertTags([], queue)).toBe(false);
  });

  it('player store 接線：插播優先於隨機、播完行為、加入不移除原清單同曲', () => {
    const player = readSrc('src/stores/player.ts');
    expect(player).toContain('firstPendingInsertIndex(queue.value, currentIndex.value)');
    expect(player).toContain('decideQueueAdvance(queue.value, currentIndex.value, queueRules.value, isAutoAdvance)');
    expect(player).toContain('function addToQueueEnd(song: Song)');
    expect(player).toContain('function clearPendingInserts()');
    expect(player).toContain('queueRules: queueRules.value');
    // enqueueInsert 不再 splice 移除原清單同曲（舊 addToQueueNext 行為已移除）
    expect(player).not.toContain('const existing = queue.value.findIndex');
  });

  it('重啟後佇列不自動啟動播放：hydrate 只還原、不呼叫播放', () => {
    const player = readSrc('src/stores/player.ts');
    const hydrateStart = player.indexOf('async function hydrate()');
    const hydrateEnd = player.indexOf('watch(', hydrateStart);
    const hydrate = player.slice(hydrateStart, hydrateEnd);
    expect(hydrate).toContain('queueRules.value = sanitizeQueueRules(savedQueue.queueRules)');
    expect(hydrate).not.toContain('loadAndPlayCurrent(');
    expect(hydrate).not.toContain('echoPlayer.play(');
    expect(player).toContain('const isPlaying = ref(false)');
  });

  it('佇列介面：規則面板、插播徽章、加入佇列尾端入口', () => {
    expect(readSrc('src/components/QueueRulesPanel.vue')).toContain('data-queue-rules-panel');
    const np = readSrc('src/components/NowPlayingSheet.vue');
    expect(np).toContain('<QueueRulesPanel');
    expect(np).toContain("t('np.insertBadge')");
    const desktop = readSrc('src/desktop/DesktopRightInspector.vue');
    expect(desktop).toContain('<QueueRulesPanel');
    expect(desktop).toContain("t('np.insertBadge')");
    expect(readSrc('src/components/SongActionSheet.vue')).toContain('data-song-action-queue-end');
  });
});
