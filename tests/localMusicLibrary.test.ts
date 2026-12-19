import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { LocalAudioTrackInfo } from '@/native/echoSystem';
import {
  LOCAL_PREFS_KEY,
  LOCAL_SCAN_CACHE_KEY,
  dedupeTracks,
  filterTracks,
  groupByAlbum,
  groupByArtist,
  groupByFolder,
  normalizeSafFolders,
  parseScanCache,
} from '@/services/localMusic/localLibrary';

const read = (path: string) => readFileSync(path, 'utf8');

function track(partial: Partial<LocalAudioTrackInfo>): LocalAudioTrackInfo {
  return {
    id: 'x',
    contentUri: 'content://media/1',
    title: '歌',
    artist: '歌手甲',
    album: '專輯一',
    duration: 200,
    sizeBytes: 1000,
    fileName: 'a.flac',
    folder: 'Music',
    mimeType: 'audio/flac',
    format: 'flac',
    dateAdded: 0,
    ...partial,
  };
}

describe('本地音樂內建曲庫頁邏輯', () => {
  const tracks = [
    track({ id: '1', contentUri: 'content://1', title: '甲歌' }),
    track({ id: '2', contentUri: 'content://2', title: '乙歌', album: '專輯二' }),
    track({
      id: '3',
      contentUri: 'content://3',
      title: '丙歌',
      artist: '歌手乙',
      folder: 'Download',
    }),
    // MediaStore 與 SAF 重複掃到同一檔案
    track({ id: '1dup', contentUri: 'content://1', title: '甲歌' }),
  ];

  it('去重、專輯／歌手／資料夾分組、搜尋', () => {
    const deduped = dedupeTracks(tracks);
    expect(deduped).toHaveLength(3);
    expect(groupByAlbum(deduped)).toHaveLength(3);
    expect(groupByArtist(deduped).map((g) => g.title)).toEqual(['歌手乙', '歌手甲']);
    expect(groupByFolder(deduped)).toHaveLength(2);
    expect(filterTracks(deduped, '乙歌')).toHaveLength(1);
    expect(filterTracks(deduped, '')).toHaveLength(3);
  });

  it('未知歌手／專輯以繁體顯示，快取與 SAF 解析容錯', () => {
    const groups = groupByArtist([track({ artist: '<unknown>' })]);
    expect(groups[0].title).toBe('未知歌手');
    expect(parseScanCache(null).tracks).toEqual([]);
    expect(parseScanCache({ tracks, scannedAt: '2026-12-19 08:00' }).tracks).toHaveLength(3);
    expect(
      normalizeSafFolders([
        { treeUri: 'content://tree/a', path: 'Music', label: '音樂' },
        { treeUri: 'content://tree/a', path: 'Music', label: '音樂' },
        { treeUri: '' },
      ]),
    ).toHaveLength(1);
  });

  it('與原套件共用同一份掃描快取與偏好儲存鍵', () => {
    expect(LOCAL_SCAN_CACHE_KEY).toBe('ext.data.melune-local-music:lastScan.v1');
    expect(LOCAL_PREFS_KEY).toBe('ext.data.melune-local-music:prefs.v1');
  });
});

describe('本地音樂入口與頁面文案（繁體）', () => {
  it('曲庫頁有清單／掃描／選資料夾／權限／空狀態，路由與固定入口齊全', () => {
    const view = read('src/views/LocalMusicView.vue');
    for (const text of [
      '本地音樂',
      '重新掃描',
      '選資料夾',
      '授權並掃描',
      '還沒有本地歌曲',
      '歌曲',
      '專輯',
      '歌手',
      '資料夾',
      'data-local-song-list',
      'data-local-scan-btn',
      'data-local-pick-folder-btn',
    ]) {
      expect(view).toContain(text);
    }
    expect(view).not.toContain('後臺自動生效');
    expect(read('src/router/index.ts')).toContain("path: '/local-music'");
    expect(read('src/views/LibraryView.vue')).toContain('data-library-local-music-entry');
    expect(read('src/components/PluginPanelRenderer.vue')).not.toContain('後臺自動生效');
  });
});

describe('啟動畫面無人物圖', () => {
  it('系統 splash 用品牌圖＋深藍底，黏土 splash 資產已移除', () => {
    for (const f of [
      'android/app/src/main/res/values/styles.xml',
      'android/app/src/main/res/values-night/styles.xml',
    ]) {
      const styles = read(f);
      expect(styles).toContain('windowSplashScreenAnimatedIcon">@drawable/ic_splash_brand');
      expect(styles).toContain('windowSplashScreenBackground">#0B1336');
      expect(styles).not.toContain('ic_splash_melune');
    }
    expect(existsSync('android/app/src/main/res/drawable/ic_splash_brand.xml')).toBe(true);
    expect(existsSync('android/app/src/main/res/drawable-nodpi/ic_splash_melune.png')).toBe(false);
    // App 內啟動頁只有文字與品牌文案，無圖片
    const overlay = read('src/components/SplashOverlay.vue');
    expect(overlay).not.toContain('<img');
    expect(overlay).not.toContain('clay');
  });
});
