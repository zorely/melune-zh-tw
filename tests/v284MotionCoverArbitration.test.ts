import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  CRAFT_PLAYER_PARAMS,
  MOTION_COVER_PRIORITY,
  electMotionCoverOwner,
  motionCoverLoadAction,
  type MotionCoverClaim,
} from '@/utils/motionCover';

const read = (path: string) => readFileSync(path, 'utf8');

function claim(
  owner: string,
  priority: number,
  seq: number,
  visible = true,
  active = true,
): MotionCoverClaim {
  return { owner, priority, seq, visible, active };
}

describe('v2.8.4 owner 仲裁登記表（迷你先佔→沉浸接管→退回迷你）', () => {
  it('迷你先佔時推舉迷你，沉浸出現立即接管，沉浸退場退回迷你', () => {
    const mini = claim('motion-cover-mini-1', MOTION_COVER_PRIORITY.miniPlayer, 1);
    expect(electMotionCoverOwner([mini])?.owner).toBe(mini.owner);

    const immersive = claim('motion-cover-np-cover-2', MOTION_COVER_PRIORITY.nowPlaying, 2);
    // 迷你仍登記（背景）也不能佔住：高優先權表面必須接管。
    expect(electMotionCoverOwner([mini, immersive])?.owner).toBe(immersive.owner);
    expect(electMotionCoverOwner([immersive, mini])?.owner).toBe(immersive.owner);

    // 沉浸退場（claim 移除）後次高表面立即接管，不停在無 owner。
    expect(electMotionCoverOwner([mini])?.owner).toBe(mini.owner);
  });

  it('專輯頁 60 高於迷你 50、低於全屏 100；不可見 claim 不推舉', () => {
    const mini = claim('mini', MOTION_COVER_PRIORITY.miniPlayer, 3);
    const album = claim('album', MOTION_COVER_PRIORITY.albumHeader, 2);
    const immersive = claim('np', MOTION_COVER_PRIORITY.nowPlaying, 1, false);
    expect(electMotionCoverOwner([mini, album, immersive])?.owner).toBe('album');
    expect(electMotionCoverOwner([immersive])).toBeNull();
    expect(electMotionCoverOwner([])).toBeNull();
  });

  it('同優先權最後登記者勝出（全屏封面與歌詞迷你封面交接）', () => {
    const cover = claim('np-cover', 100, 1);
    const lyricsMini = claim('np-mini', 100, 2);
    expect(electMotionCoverOwner([cover, lyricsMini])?.owner).toBe('np-mini');
  });
});

describe('v2.8.4 載入看門狗', () => {
  it('首幀逾時重試一次，再逾時明確失敗，不永遠載入中', () => {
    expect(motionCoverLoadAction(1000, false, 0)).toBe('wait');
    expect(motionCoverLoadAction(6000, false, 0)).toBe('retry');
    expect(motionCoverLoadAction(7000, false, 1)).toBe('wait');
    expect(motionCoverLoadAction(14000, false, 1)).toBe('fail');
    expect(motionCoverLoadAction(20000, true, 1)).toBe('wait');
  });
});

describe('v2.8.4 原生仲裁與起播接線', () => {
  const plugin = read(
    'android/app/src/main/java/com/xhd2005/puretone/plugins/MotionCoverPlugin.kt',
  );
  const component = read('src/components/MotionCover.vue');
  const mini = read('src/components/MiniPlayerPill.vue');
  const album = read('src/views/AlbumDetailView.vue');
  const sheet = read('src/components/NowPlayingSheet.vue');

  it('原生登記表推舉、退場接管、接管紀錄與診斷欄位齊全', () => {
    expect(plugin).toContain('private val claims = LinkedHashMap<String, ClaimPayload>()');
    expect(plugin).toContain('MotionCover.electOwner');
    expect(plugin).toContain('removeClaim(owner, "hide")');
    expect(plugin).toContain('removeClaim(owner, "release")');
    expect(plugin).toContain('takeoverLog');
    expect(plugin).toContain('"claims"');
    expect(plugin).toContain('playbackStateName');
    expect(plugin).toContain('loadElapsedMs');
    expect(plugin).toContain('LOAD_TIMEOUT');
  });

  it('首幀前 overlay 可見讓 surface 建立，交接強制起播', () => {
    expect(plugin).toContain('if (desiredVisible && playable) View.VISIBLE');
    expect(plugin).toContain('firstFrameBoost');
    expect(plugin).toContain('scheduleLoadWatchdog()');
  });

  it('背景表面不登記 claim：迷你與專輯頁在全屏開啟時撤銷', () => {
    expect(component).toContain('claim?: boolean');
    expect(mini).toContain(':claim="!ui.nowPlayingOpen"');
    expect(mini).toContain('label="mini"');
    expect(album).toContain(':claim="!ui.nowPlayingOpen"');
    expect(album).toContain('label="album"');
    expect(sheet).toContain('label="np-cover"');
  });

  it('沉浸靜態封面獨立墊底層，不依賴環形槽位', () => {
    expect(sheet).toContain('data-np-static-poster');
    expect(sheet).toContain('np-static-poster-art');
    expect(sheet).toContain("'is-video-ready': motionBackdropReady");
  });
});

describe('v2.8.4 專輯頁與 Craft 參數', () => {
  const album = read('src/views/AlbumDetailView.vue');
  const sheet = read('src/components/NowPlayingSheet.vue');
  const miniCss = read('src/styles/apple-music.css');

  it('專輯頁全幅動態封面、置中標題、藥丸列、點播放展開全屏', () => {
    expect(album).toContain('data-album-motion-header');
    expect(album).toContain('album-motion-gradient');
    expect(album).toContain('album-pill-row');
    expect(album).toContain('expandToNowPlaying()');
    expect(album).toContain("ui.openNowPlaying('cover')");
    expect(album).toContain('font-size: 32px');
  });

  it('Craft 參數常數與版面套用一致', () => {
    expect(CRAFT_PLAYER_PARAMS.coverControlOverlapPx).toBe(150);
    expect(CRAFT_PLAYER_PARAMS.vibrantAlphas).toEqual([0.94, 0.45, 0.18, 0.08]);
    expect(CRAFT_PLAYER_PARAMS.controlsHeightPercent).toBe(0.345);
    expect(CRAFT_PLAYER_PARAMS.miniPlayerHeightPx).toBe(59);
    expect(CRAFT_PLAYER_PARAMS.miniThumbPx).toBe(41);
    expect(CRAFT_PLAYER_PARAMS.sheetCornerRadiusPx).toBe(16);
    expect(sheet).toContain('rgba(8, 8, 12, 0.94)');
    expect(sheet).toContain('--np-controls-height-percent: 34.5%');
    expect(miniCss).toContain('--miniplayer-height: 59px');
  });

  it('版號 1.0.0 / versionCode 1', () => {
    const gradle = read('android/app/build.gradle');
    expect(gradle).toContain('versionCode 1');
    expect(gradle).toContain('applicationId "com.meinmusic"');
    expect(gradle).toContain('versionName "1.0.0"');
    expect(read('.github/workflows/zh-tw-build.yml')).toContain(
      'Miyin-Android-ARM64-v1.0.0.apk',
    );
  });
});
