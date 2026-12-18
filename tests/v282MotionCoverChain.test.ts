import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  animatedArtworkMatchScore,
  artworkAlbumCore,
  matchAnimatedArtworkRecord,
  normalizeArtworkName,
  pickMotionCoverSrc,
  primaryArtworkArtist,
  resolveMotionCoverPair,
  type AnimatedArtworkRecord,
} from '@/services/animatedArtwork/animatedArtwork';
import { ensureZhConvertLoaded } from '@/utils/zhConvert';
import { MOTION_COVER_PRIORITY } from '@/utils/motionCover';

const record = (artist: string, album: string, updatedAt = 1): AnimatedArtworkRecord => ({
  key: `${artist}|${album}`,
  artist,
  album,
  squarePath: '/data/aa-square.mp4',
  tallPath: '/data/aa-tall.mp4',
  bytes: 10,
  updatedAt,
});

describe('抓取快取 mapping 對應（v2.8.2）', () => {
  it('簡繁字形折疊後對得上', async () => {
    await ensureZhConvertLoaded();
    expect(normalizeArtworkName('徐佳莹')).toBe(normalizeArtworkName('徐佳瑩'));
    expect(normalizeArtworkName('给')).toBe(normalizeArtworkName('給'));
    const hit = matchAnimatedArtworkRecord(
      [record('徐佳瑩', '給')],
      '徐佳莹',
      '给',
    );
    expect(hit?.tallPath).toBe('/data/aa-tall.mp4');
  });

  it('標點、大小寫、全形差異對得上', () => {
    expect(normalizeArtworkName('Ｔａｙｌｏｒ　Ｓｗｉｆｔ')).toBe('taylor swift');
    expect(
      animatedArtworkMatchScore(record('Taylor Swift', 'Midnights'), 'taylor swift', 'Midnights!'),
    ).toBe(100);
  });

  it('feat. 與版次尾綴差異對得上', () => {
    expect(primaryArtworkArtist('徐佳瑩 feat. 某人')).toBe(normalizeArtworkName('徐佳瑩'));
    expect(primaryArtworkArtist('A & B')).toBe('a');
    expect(artworkAlbumCore('給 - Single')).toBe(normalizeArtworkName('給'));
    expect(artworkAlbumCore('Midnights (Deluxe Edition)')).toBe('midnights');
    expect(
      animatedArtworkMatchScore(
        record('Taylor Swift', 'Midnights'),
        'Taylor Swift feat. Lana Del Rey',
        'Midnights (Deluxe Edition)',
      ),
    ).toBe(80);
  });

  it('副標題帶歌手時互含對得上；不同專輯不誤配', () => {
    expect(
      animatedArtworkMatchScore(record('徐佳瑩', '給'), '徐佳瑩 · 12 首', '給'),
    ).toBeGreaterThanOrEqual(60);
    expect(
      matchAnimatedArtworkRecord([record('徐佳瑩', '給')], '徐佳瑩', '心裡學'),
    ).toBeNull();
    expect(
      matchAnimatedArtworkRecord([record('別人', '給')], '徐佳瑩', '給'),
    ).toBeNull();
  });

  it('舊紀錄 key 格式不同仍以原始名稱比對查得到', () => {
    const legacy = { ...record('徐佳瑩', '給'), key: '舊格式|key' };
    expect(matchAnimatedArtworkRecord([legacy], '徐佳瑩', '給')).toBe(legacy);
  });
});

describe('tall／square 來源選擇', () => {
  const pair = resolveMotionCoverPair({}, record('A', 'B'));

  it('沉浸全屏優先 tall、方形框用 square', () => {
    expect(pickMotionCoverSrc(pair, 'tall')).toBe('/data/aa-tall.mp4');
    expect(pickMotionCoverSrc(pair, 'square')).toBe('/data/aa-square.mp4');
  });

  it('無 tall 時沉浸退回 square 完整顯示', () => {
    const squareOnly = resolveMotionCoverPair(
      {},
      { ...record('A', 'B'), tallPath: undefined },
    );
    expect(pickMotionCoverSrc(squareOnly, 'tall')).toBe('/data/aa-square.mp4');
  });

  it('本地影片永遠優先於抓取快取', () => {
    const local = resolveMotionCoverPair(
      { localMotionCover: 'content://media/video/1' },
      record('A', 'B'),
    );
    expect(local.fromCache).toBe(false);
    expect(pickMotionCoverSrc(local, 'tall')).toBe('content://media/video/1');
  });

  it('owner 優先權：全屏 > 專輯頁 > 迷你 > 預覽', () => {
    expect(MOTION_COVER_PRIORITY.nowPlaying).toBeGreaterThan(
      MOTION_COVER_PRIORITY.albumHeader,
    );
    expect(MOTION_COVER_PRIORITY.albumHeader).toBeGreaterThan(
      MOTION_COVER_PRIORITY.miniPlayer,
    );
    expect(MOTION_COVER_PRIORITY.miniPlayer).toBeGreaterThan(
      MOTION_COVER_PRIORITY.preview,
    );
  });
});

describe('v2.8.2 動態封面鏈接線', () => {
  const read = (path: string) => readFileSync(path, 'utf8');

  it('影片權限會被請求，不再只問音訊', () => {
    const panel = read('src/components/LibraryManagementPanel.vue');
    expect(panel).toContain('checkLocalMediaPermissions');
    expect(panel).toContain('videoPermissionAsked');
    const echo = read('src/native/echoSystem.ts');
    expect(echo).toContain('videoGranted');
  });

  it('所有播放介面共用同一來源解析（含抓取快取）', () => {
    for (const path of [
      'src/components/NowPlayingSheet.vue',
      'src/components/LandscapeStudioStage.vue',
      'src/components/CoverFlowStage.vue',
      'src/components/MiniPlayerPill.vue',
    ]) {
      expect(read(path), path).toContain('motionCoverPairForSong');
    }
    expect(read('src/components/PluginPanelRenderer.vue')).toContain(
      'getAnimatedArtworkRecord',
    );
  });

  it('沉浸 tall 全寬 3:4 貼頂完整不裁、方形模糊延伸、專輯頁頂部 3:4', () => {
    const np = read('src/components/NowPlayingSheet.vue');
    expect(np).toContain('motionBackdropVariant');
    expect(np).toContain('is-motion-backdrop-square');
    // 靜態 preview 墊底：首幀 ready 前流體背景與靜態封面不退場，不黑屏。
    expect(np).toContain('v-if="!motionBackdropReady"');
    expect(np).toContain('.np-content.is-motion-backdrop .np-shared-artwork .art-layer');
    const album = read('src/views/AlbumDetailView.vue');
    expect(album).toContain("pickMotionCoverSrc(albumMotionCoverPair.value, 'tall')");
    expect(album).toContain('height: min(calc(100vw * 4 / 3), 78dvh)');
    expect(album).toContain('object-contain album-motion-poster');
    const plugin = read(
      'android/app/src/main/java/com/xhd2005/puretone/plugins/MotionCoverPlugin.kt',
    );
    expect(plugin).toContain('backdropTallLayout');
    expect(plugin).toContain('Gravity.TOP or Gravity.CENTER_HORIZONTAL');
    expect(plugin).not.toContain('aspectFillLayout');
    const cover = read(
      'android/app/src/main/java/com/xhd2005/puretone/plugins/MotionCover.kt',
    );
    expect(cover).toContain('containerWidthPx * 4 / 3');
  });

  it('owner 交接不中斷：首幀補發與暫停寬限', () => {
    const plugin = read(
      'android/app/src/main/java/com/xhd2005/puretone/plugins/MotionCoverPlugin.kt',
    );
    expect(plugin).toContain('beginPauseGrace');
    expect(plugin).toContain('PAUSE_GRACE_MS');
    // 同來源換 owner 時補發首幀，backdrop ready 才會亮。
    expect(plugin).toContain('src == currentSrc && firstFrameRendered');
    expect(plugin).toContain('errorCodeName');
    expect(plugin).toContain('trackCapForRect');
  });

  it('掃描發現：SAF 授權自動納入、去重掛回、大小寫不敏感', () => {
    const scanner = read(
      'android/app/src/main/java/com/xhd2005/puretone/plugins/EchoSystemPlugin.kt',
    );
    expect(scanner).toContain('trackObjByDedupeKey');
    expect(scanner).toContain('COLLATE NOCASE');
    expect(scanner).toContain('loadPersistedSafGrants');
    const motion = read(
      'android/app/src/main/java/com/xhd2005/puretone/plugins/MotionCover.kt',
    );
    expect(motion).toContain('"m4v"');
  });

  it('量測迴圈離屏後慢速重查，不依賴 IntersectionObserver 喚醒', () => {
    const cover = read('src/components/MotionCover.vue');
    expect(cover).toContain('recheckTimer');
    expect(cover).toContain("failed-source cooldown ending must not");
  });

  it('長按封面診斷與設定診斷共用同一面板', () => {
    const np = read('src/components/NowPlayingSheet.vue');
    expect(np).toContain('data-np-motion-diag-sheet');
    expect(np).toContain('armCoverLongPress');
    const diag = read('src/components/MotionCoverDiagnostics.vue');
    expect(diag).toContain('motionCoverDiagSource');
    expect(diag).toContain('motionCoverDiagOwner');
    expect(diag).toContain('requestVideoPermission');
  });

  it('開關預設開啟（本地影片優先、抓取仍使用者主動）', () => {
    const settings = read('src/stores/settings.ts');
    expect(settings).toContain('motionCoverEnabled: true');
    expect(settings).toContain('animatedArtworkEnabled: true');
  });
});
