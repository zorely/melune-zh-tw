import { describe, expect, it } from 'vitest';
import {
  ArtworkReveal,
  normalizeCoverUrl,
  resolveArtwork,
} from '@/services/cover/artwork';
import { visibleCoverUrlFor } from '@/services/playback/localOfflineGuard';

describe('封面模型（Apple 架構原則）', () => {
  it('線上串流（QQ）http 封面升 https，本地離線守衛不擋線上來源', () => {
    const qqSong = {
      id: 'qq1',
      title: 'SNOWMAN',
      artist: '林家謙',
      coverUrl: 'http://y.gtimg.cn/music/photo_new/T002R300x300M000abc.jpg',
      resolvedUrl: 'https://stream.example.com/snowman.m4a',
      sourceTag: 'QQ音樂',
    } as never;
    expect(normalizeCoverUrl((qqSong as { coverUrl: string }).coverUrl)).toMatch(/^https:\/\/y\.gtimg\.cn\//);
    // 本地離線模式開著也不能擋線上來源封面
    expect(visibleCoverUrlFor(qqSong, true, 420)).toMatch(/^https:\/\/y\.gtimg\.cn\//);
    const art = resolveArtwork(qqSong, {
      scene: 'immersive',
      isLocal: false,
      localOfflineModeEnabled: true,
    });
    expect(art.sourceKind).toBe('remote');
    expect(art.variant.id).toBe('tall3x4');
    expect(art.variant.aspectRatio).toBeCloseTo(3 / 4);
    expect(art.variant.fallbackArt).toBe(art.previewFrame);
  });

  it('本地檔＋離線模式只用本地封面，遠端被擋時退回縮圖', () => {
    const localSong = {
      id: 'local_1',
      coverUrl: 'https://example.com/remote.jpg',
      coverThumbUrl: 'file:///data/cover-thumb.jpg',
      localFilePath: '/storage/Music/a.flac',
    } as never;
    expect(visibleCoverUrlFor(localSong, true, 420)).toBe('file:///data/cover-thumb.jpg');
    expect(visibleCoverUrlFor(localSong, false, 420)).toContain('example.com');
  });

  it('靜幀與影片同模型、就緒才揭示、失敗退回候選與佔位', () => {
    const art = resolveArtwork(
      { id: 's1', coverUrl: 'https://a.example/1.jpg', coverThumbUrl: 'https://a.example/2.jpg' } as never,
      { scene: 'square', video: 'file:///motion.mp4' },
    );
    expect(art.previewFrame).toBeTruthy();
    expect(art.video).toBe('file:///motion.mp4');
    const reveal = new ArtworkReveal(art);
    expect(reveal.state).toBe('poster');
    expect(reveal.onVideoReady()).toBe('videoReady');
    expect(reveal.onVideoError()).toBe('poster');
    expect(reveal.onStaticError()).toBe('poster');
    expect(reveal.currentStatic).toContain('2.jpg');
    expect(reveal.onStaticError()).toBe('placeholder');
  });

  it('無封面來源顯示佔位模型，不回空白假裝有圖', () => {
    const art = resolveArtwork({ id: 'x', coverUrl: '' } as never, { scene: 'immersive' });
    expect(art.sourceKind).toBe('placeholder');
    expect(art.previewFrame).toBe('');
    expect(new ArtworkReveal(art).state).toBe('placeholder');
  });

  it('外掛串流別名封面欄位補位', () => {
    const art = resolveArtwork(
      { id: 'p1', coverUrl: '', picUrl: 'http://y.gtimg.cn/pic.jpg' } as never,
      { scene: 'square' },
    );
    expect(art.previewFrame).toBe('https://y.gtimg.cn/pic.jpg');
  });
});
