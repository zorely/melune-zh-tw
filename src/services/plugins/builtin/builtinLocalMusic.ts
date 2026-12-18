// 本地音樂：App 內建固定功能（1.0.0 正式版起）。
// 程式隨 App 打包（MIT 授權，原作者 Hayden Xue，見倉庫 LICENSE），
// 開箱可用、不需到擴充商店取得；商店同名套件標示「已內建」。
import localMusicCode from './melune-local-music.js?raw';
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
  author: 'Hayden Xue (@HaydenXue)',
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
  permissions: ['storage', 'kugou.api', 'ui.panel'],
  hostPermissions: ['media.local', 'player.control'],
};

export function isBuiltinPluginId(pluginId: string): boolean {
  return pluginId === BUILTIN_LOCAL_MUSIC_ID;
}

/**
 * 確保本地音樂以內建固定功能存在於已安裝清單：
 * - 不存在 → 直接加入（開箱可用）
 * - 已從商店安裝 → 換成內建程式與清單，保留啟用狀態與安裝時間
 * 回傳是否變更了清單。
 */
export function ensureBuiltinLocalMusic(
  installed: InstalledMelunePlugin[],
  now = Date.now(),
): boolean {
  const idx = installed.findIndex((p) => p.manifest.id === BUILTIN_LOCAL_MUSIC_ID);
  if (idx < 0) {
    installed.unshift({
      manifest: { ...BUILTIN_LOCAL_MUSIC_MANIFEST },
      code: localMusicCode,
      sourceUrl: BUILTIN_LOCAL_MUSIC_SOURCE_URL,
      enabled: true,
      installedAt: now,
      updatedAt: now,
      grantedPermissions: [...BUILTIN_LOCAL_MUSIC_MANIFEST.permissions],
    });
    return true;
  }
  const existing = installed[idx];
  if (
    existing.sourceUrl === BUILTIN_LOCAL_MUSIC_SOURCE_URL &&
    existing.code === localMusicCode &&
    !existing.manifest.minAppVersion
  ) {
    return false;
  }
  installed.splice(idx, 1, {
    ...existing,
    manifest: { ...BUILTIN_LOCAL_MUSIC_MANIFEST },
    code: localMusicCode,
    sourceUrl: BUILTIN_LOCAL_MUSIC_SOURCE_URL,
    registryUrl: undefined,
    enabled: true,
    updatedAt: now,
    grantedPermissions: [...BUILTIN_LOCAL_MUSIC_MANIFEST.permissions],
  });
  return true;
}
