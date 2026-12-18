import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  staticCoverSourceLabel,
  visibleCoverUrlFor,
} from '@/services/playback/localOfflineGuard';
import type { Song } from '@/types/music';

const read = (path: string) => readFileSync(path, 'utf8');

function localSong(patch: Partial<Song>): Song {
  return {
    id: 'local_1',
    title: '聲音的隱喻',
    artist: '徐佳瑩',
    album: '聲音的隱喻',
    coverUrl: '',
    hash: 'local_1',
    localFilePath: 'content://media/external/audio/media/1',
    ...patch,
  } as Song;
}

describe('封面管線簡化：靜態第一優先、動態疊加、失敗退回', () => {
  it('本地離線擋遠端封面時退回本地縮圖，不整張消失', () => {
    const song = localSong({
      coverUrl: 'https://example.com/cover.jpg',
      coverThumbUrl: 'https://localhost/_capacitor_file_/cache/cover.thumb.jpg',
    });
    expect(visibleCoverUrlFor(song, true, 420)).toContain('_capacitor_file_');
    expect(staticCoverSourceLabel(song, true)).toContain('退回本地縮圖');
  });

  it('本地封面檔與已下載補圖直接顯示', () => {
    expect(
      visibleCoverUrlFor(
        localSong({ coverUrl: 'https://localhost/_capacitor_file_/cache/cover.jpg' }),
        true,
        420,
      ),
    ).toContain('cover.jpg');
    expect(
      visibleCoverUrlFor(localSong({ coverUrl: 'data:image/jpeg;base64,abc' }), true, 420),
    ).toContain('data:image');
    expect(staticCoverSourceLabel(localSong({ coverUrl: 'data:image/jpeg;base64,abc' }), true)).toContain(
      'iTunes 補圖',
    );
  });

  it('無封面來源時診斷明示佔位圖', () => {
    expect(visibleCoverUrlFor(localSong({}), true, 420)).toBe('');
    expect(staticCoverSourceLabel(localSong({}), true)).toContain('佔位圖');
    expect(staticCoverSourceLabel(localSong({}), true, 'file:///cache/x.jpg')).toContain('即時提取');
  });

  it('五處靜態必顯：沉浸墊底永遠渲染、方形/橫屏/專輯頁/迷你有佔位', () => {
    const np = read('src/components/NowPlayingSheet.vue');
    // 沉浸墊底不綁 displayedCoverUrl，無封面顯示佔位圖
    expect(np).toContain('data-np-static-poster-placeholder');
    expect(np).not.toContain(
      'v-if="displayedCoverUrl && immersiveCover && ui.nowPlayingMode === \'cover\' && !renderedLandscape"',
    );
    expect(np).toContain('extractLocalCoverUrl');
    expect(np).toContain('靜態封面來源');
    // 迷你與橫屏佔位
    expect(read('src/components/MiniPlayerPill.vue')).toContain('visibleCoverUrlFor');
    expect(read('src/components/LandscapeStudioStage.vue')).toContain('iconMusic');
    // 專輯頁動態 header 無靜幀佔位
    expect(read('src/views/AlbumDetailView.vue')).toContain('data-album-poster-placeholder');
    // 解碼失敗不空白
    expect(read('src/composables/useDecodedCover.ts')).toContain('解碼預載失敗也不空白');
    // 原生即時提取
    expect(
      read('android/app/src/main/java/com/xhd2005/puretone/plugins/EchoSystemPlugin.kt'),
    ).toContain('fun extractLocalCover');
  });

  it('1.0.1 四項入口在設定頁明顯處', () => {
    const settings = read('src/components/SettingsTabPanel.vue');
    for (const marker of [
      'data-entry-output-profiles',
      'data-entry-crossfade',
      'data-entry-queue-rules',
      'data-entry-spectrum',
      '輸出裝置設定檔',
      '切歌淡入淡出（Crossfade）',
      '插播佇列規則',
      '播放頁頻譜律動',
    ]) {
      expect(settings).toContain(marker);
    }
  });
});
