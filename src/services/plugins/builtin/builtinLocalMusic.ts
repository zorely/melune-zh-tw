// 本地音樂：App 內建曲庫頁（固定入口，見 views/LocalMusicView.vue）
// 與原「本地音樂」擴充套件並存（1.0.0 正式版）。
// 原套件保留在商店，可正常取得／開啟／更新／停用／卸載，不再被
// 內建註冊取代或擋下；兩者共用同一份掃描快取與 SAF 資料夾儲存。
// 套件程式（MIT 授權，原作者 Hayden Xue，見倉庫 LICENSE）保留在
// 同目錄 melune-local-music.js，不再隨 App 強制註冊。
import {
  MELUNE_EXT_PROTOCOL,
  type InstalledMelunePlugin,
  type MelunePluginManifest,
} from '../types';

export const BUILTIN_LOCAL_MUSIC_ID = 'melune-local-music';
export const BUILTIN_LOCAL_MUSIC_SOURCE_URL = 'builtin://melune-local-music';

export const BUILTIN_LOCAL_MUSIC_MANIFEST: MelunePluginManifest = {
  protocol: MELUNE_EXT_PROTOCOL,
  id: BUILTIN_LOCAL_MUSIC_ID,
  name: '本地音樂',
  version: '2.5.0',
  author: '迷音 Mein',
  license: 'MIT',
  description:
    '支援調起 Android 系統檔案管理器（SAF）直接選取本機音樂目錄，與 MediaStore 混合去重掃描無損音訊；原生提取並快取 FLAC/MP3/M4A 內嵌專輯封面，自動避開錄音，按需靜默補全歌詞與缺失封面。',
  tagline: '本機離線無損播放 · 自動讀取內嵌專輯封面 · 檔案管理器選目錄',
  featured: true,
  icon: 'music',
  category: 'utility',
  presentation: 'page',
  entrySurface: 'library',
  platforms: ['android', 'desktop'],
  entry: 'index.js',
  sha256: '80f80575e08eab0f39b84b5bb2add8f5ee8affb3352654ec7142fa0ac3473948',
  // hostPermissions 一併列入 permissions：registry 驗證會把兩者合併，
  // 先前內建註冊繞過驗證、granted 少了 media.local 與
  // player.control，套件 render 一呼叫 getCurrentTrack 就拋錯，
  // 面板回傳 null，畫面只剩一句空話。
  permissions: ['storage', 'kugou.api', 'ui.panel', 'media.local', 'player.control'],
  hostPermissions: ['media.local', 'player.control'],
};

export function isBuiltinPluginId(pluginId: string): boolean {
  return pluginId === BUILTIN_LOCAL_MUSIC_ID;
}

/**
 * 遷移：上一版把本地音樂強制註冊成內建套件（sourceUrl 為
 * builtin://），並取代商店安裝的版本。現在內建曲庫頁是原生固定
 * 入口，原套件恢復商店取得／開啟，因此只移除那筆內建偽紀錄；
 * 從商店安裝的本地音樂（sourceUrl 為 https）原樣保留。
 * 回傳是否變更了清單。
 */
export function removeBuiltinLocalMusicRecord(
  installed: InstalledMelunePlugin[],
): boolean {
  const idx = installed.findIndex(
    (p) =>
      p.manifest.id === BUILTIN_LOCAL_MUSIC_ID &&
      p.sourceUrl === BUILTIN_LOCAL_MUSIC_SOURCE_URL,
  );
  if (idx < 0) return false;
  installed.splice(idx, 1);
  return true;
}
