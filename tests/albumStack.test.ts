import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { zhTW } from '@/i18n/messages';

describe('album stack (疊盤) display mode', () => {
  it('has Taiwan Traditional labels', () => {
    expect(zhTW['album.displayStack']).toBe('疊盤');
    expect(zhTW['album.displayGrid']).toBe('格狀');
  });

  it('component is virtualized CSS-3D with spine text conversion', () => {
    const src = readFileSync(join(process.cwd(), 'src/components/AlbumStackView.vue'), 'utf8');
    expect(src).toContain('perspective: 900px');
    expect(src).toContain('preserve-3d');
    expect(src).toContain('rotateX');
    expect(src).toContain('convertToTraditional');
    expect(src).toContain('loading="lazy"');
    expect(src).toContain('WINDOW');
  });

  it('is wired into search, artist and desktop local albums with persisted preference', () => {
    for (const f of ['src/views/SearchView.vue', 'src/views/ArtistDetailView.vue', 'src/desktop/views/DesktopLocalMusicView.vue']) {
      const src = readFileSync(join(process.cwd(), f), 'utf8');
      expect(src, f).toContain('AlbumStackView');
      expect(src, f).toContain('AlbumDisplayToggle');
      expect(src, f).toContain("settings.albumDisplayMode === 'stack'");
    }
    const settings = readFileSync(join(process.cwd(), 'src/stores/settings.ts'), 'utf8');
    expect(settings).toContain("albumDisplayMode: 'grid'");
  });
});
