import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  MOTION_COVER_PRIORITY,
  isMotionCoverObscuredHit,
  motionCoverRetryDue,
  shouldAcceptMotionCoverShow,
} from '@/utils/motionCover';
import {
  COVER_THUMB_PX,
  coverNeededPx,
  coverSizeBucket,
  coverUrlAtSize,
  pickCoverUrl,
} from '@/utils/coverImage';

describe('motion cover obscured-hit classification (v2.8.1)', () => {
  it('only an unrelated element (real modal) obscures the cover', () => {
    expect(isMotionCoverObscuredHit('unrelated')).toBe(true);
    // Ring slot is pointer-events:none: hits land on ancestors.
    expect(isMotionCoverObscuredHit('ancestor')).toBe(false);
    expect(isMotionCoverObscuredHit('self-or-descendant')).toBe(false);
    expect(isMotionCoverObscuredHit('none')).toBe(false);
  });

  it('player chrome over the cover is not a modal (lyrics mini header)', () => {
    // The mini-header button sits exactly over the mini cover slot on
    // the lyrics page; classifying it as a modal hid the overlay there.
    expect(isMotionCoverObscuredHit('known-chrome')).toBe(false);
    const component = readFileSync('src/components/MotionCover.vue', 'utf8');
    expect(component).toContain('MOTION_COVER_CHROME_SELECTOR');
    const utils = readFileSync('src/utils/motionCover.ts', 'utf8');
    expect(utils).toContain('.np-mini-header');
  });
});

describe('motion cover owner arbitration (v2.8.1)', () => {
  const np = {
    owner: 'np',
    priority: MOTION_COVER_PRIORITY.nowPlaying,
    visible: true,
  };

  it('background surfaces cannot steal from now-playing', () => {
    expect(
      shouldAcceptMotionCoverShow(np, {
        owner: 'album',
        priority: MOTION_COVER_PRIORITY.albumHeader,
        visible: true,
      }),
    ).toBe(false);
    expect(
      shouldAcceptMotionCoverShow(np, {
        owner: 'shelf',
        priority: MOTION_COVER_PRIORITY.preview,
        visible: true,
      }),
    ).toBe(false);
  });

  it('higher priority takes over; same owner always re-asserts', () => {
    const album = {
      owner: 'album',
      priority: MOTION_COVER_PRIORITY.albumHeader,
      visible: true,
    };
    expect(shouldAcceptMotionCoverShow(album, np)).toBe(true);
    expect(shouldAcceptMotionCoverShow(np, { ...np })).toBe(true);
  });

  it('a hidden current owner yields to any visible surface', () => {
    expect(
      shouldAcceptMotionCoverShow(
        { ...np, visible: false },
        { owner: 'shelf', priority: MOTION_COVER_PRIORITY.preview, visible: true },
      ),
    ).toBe(true);
    expect(
      shouldAcceptMotionCoverShow(
        { owner: '', priority: 0, visible: false },
        { owner: 'shelf', priority: MOTION_COVER_PRIORITY.preview, visible: true },
      ),
    ).toBe(true);
  });

  it('an obscured owner never steals with visible=false', () => {
    expect(
      shouldAcceptMotionCoverShow(np, {
        owner: 'album',
        priority: MOTION_COVER_PRIORITY.albumHeader,
        visible: false,
      }),
    ).toBe(false);
    expect(shouldAcceptMotionCoverShow(np, { ...np, visible: false })).toBe(true);
  });

  it('failed sources retry after the cooldown instead of latching forever', () => {
    expect(motionCoverRetryDue(0, 1000)).toBe(true);
    expect(motionCoverRetryDue(1000, 2000)).toBe(false);
    expect(motionCoverRetryDue(1000, 6000)).toBe(true);
  });
});

describe('cover resolution selection (v2.8.1)', () => {
  it('needs at least 2x the CSS size, capped at 3x', () => {
    expect(coverNeededPx(56, 1)).toBe(112);
    expect(coverNeededPx(56, 2)).toBe(112);
    expect(coverNeededPx(420, 3)).toBe(1260);
    expect(coverNeededPx(420, 4)).toBe(1260);
  });

  it('buckets remote sizes for stable cache keys', () => {
    expect(coverSizeBucket(112)).toBe(480);
    expect(coverSizeBucket(700)).toBe(720);
    expect(coverSizeBucket(1260)).toBe(1200);
  });

  it('upgrades KuGou 480px covers for the player page, never downgrades', () => {
    const url = 'https://imge.kugou.com/stdmusic/480/20240101/abc.jpg';
    expect(coverUrlAtSize(url, 1260)).toBe(
      'https://imge.kugou.com/stdmusic/1200/20240101/abc.jpg',
    );
    expect(coverUrlAtSize(url, 112)).toBe(url);
    const big = 'https://imge.kugou.com/stdmusic/1200/20240101/abc.jpg';
    expect(coverUrlAtSize(big, 700)).toBe(big);
  });

  it('upgrades Apple mzstatic and {size} placeholder URLs', () => {
    expect(
      coverUrlAtSize('https://is1-ssl.mzstatic.com/image/thumb/x/100x100bb.jpg', 1080),
    ).toBe('https://is1-ssl.mzstatic.com/image/thumb/x/1080x1080bb.jpg');
    expect(coverUrlAtSize('https://example.com/{size}/cover.jpg', 700)).toBe(
      'https://example.com/720/cover.jpg',
    );
  });

  it('never rewrites local cover files (original resolution tier)', () => {
    const local = 'https://localhost/_capacitor_file_/data/cache/local_covers/abc.jpg';
    expect(coverUrlAtSize(local, 1260)).toBe(local);
    expect(coverUrlAtSize('blob:https://localhost/1234', 1260)).toBe(
      'blob:https://localhost/1234',
    );
    expect(coverUrlAtSize('/storage/emulated/0/Music/cover.jpg', 1260)).toBe(
      '/storage/emulated/0/Music/cover.jpg',
    );
  });

  it('list rows use the 480px thumb tier; large surfaces use the original', () => {
    const song = {
      coverUrl: 'https://localhost/_capacitor_file_/cache/abc.jpg',
      coverThumbUrl: 'https://localhost/_capacitor_file_/cache/abc.thumb.jpg',
    };
    // 56 CSS px row at DPR 3 = 168 device px, covered by the thumb.
    expect(pickCoverUrl(song, 56, 3)).toBe(song.coverThumbUrl);
    // Album-grid card 170 CSS px at DPR 2 = 340, still within thumb.
    expect(pickCoverUrl(song, 170, 2)).toBe(song.coverThumbUrl);
    // Player page must not upscale the thumb.
    expect(pickCoverUrl(song, 420, 3)).toBe(song.coverUrl);
    expect(COVER_THUMB_PX).toBe(480);
  });

  it('remote songs without a thumb upgrade by surface size', () => {
    const song = { coverUrl: 'https://imge.kugou.com/stdmusic/480/x/abc.jpg' };
    expect(pickCoverUrl(song, 56, 3)).toBe(song.coverUrl);
    expect(pickCoverUrl(song, 420, 3)).toContain('/stdmusic/1200/');
  });
});

describe('v2.8.1 motion-cover wiring', () => {
  const read = (path: string) => readFileSync(path, 'utf8');

  it('settings page exposes findable diagnostics under the toggle', () => {
    const settings = read('src/components/SettingsTabPanel.vue');
    expect(settings).toContain('MotionCoverDiagnostics');
    expect(settings).toContain('data-motion-cover-toggle');
    const diag = read('src/components/MotionCoverDiagnostics.vue');
    expect(diag).toContain('data-motion-cover-diagnostics');
    expect(diag).toContain('motionCoverNative.getState()');
    expect(diag).toContain("t('settings.motionCoverDiagTitle')");
  });

  it('native plugin arbitrates owners and retries failed sources', () => {
    const plugin = read(
      'android/app/src/main/java/com/xhd2005/puretone/plugins/MotionCoverPlugin.kt',
    );
    expect(plugin).toContain('MotionCover.shouldAcceptShow(');
    expect(plugin).toContain('MotionCover.retryDue(');
    expect(plugin).toContain('needsSurfaceRebind');
    const scanner = read(
      'android/app/src/main/java/com/xhd2005/puretone/plugins/EchoSystemPlugin.kt',
    );
    expect(scanner).toContain('MotionCover.inheritFolderCover(');
    expect(scanner).toContain('Size(1200, 1200)');
    expect(scanner).toContain('writeScaledJpeg(thumb, 480, 85, thumbTmp)');
  });

  it('lyrics page and album header keep the cover moving', () => {
    const np = read('src/components/NowPlayingSheet.vue');
    expect(np).toContain("ui.nowPlayingMode !== 'queue'");
    expect(np).toContain('data-np-mini-motion-cover');
    const album = read('src/views/AlbumDetailView.vue');
    expect(album).toContain('MOTION_COVER_PRIORITY.albumHeader');
    expect(album).toContain('album-motion-gradient');
  });
});
