import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  BUILTIN_LOCAL_MUSIC_ID,
  BUILTIN_LOCAL_MUSIC_MANIFEST,
  BUILTIN_LOCAL_MUSIC_SOURCE_URL,
  removeBuiltinLocalMusicRecord,
  isBuiltinPluginId,
} from '@/services/plugins/builtin/builtinLocalMusic';
import { validateRegistryIndex } from '@/services/plugins/registryClient';
import type { InstalledMelunePlugin } from '@/services/plugins/types';

const read = (path: string) => readFileSync(path, 'utf8');

// 商店 14 款套件原本的最低版本要求（取消前）
const STORE_PLUGINS: Array<[string, string]> = [
  ['melune-audio-match', '2.7.2-beta.4'],
  ['melune-connect', '2.8.0-beta.1'],
  ['melune-daily-checkin', '2.5.0'],
  ['melune-folia', '2.7.0-beta.3'],
  ['melune-local-music', '2.7.2-beta.2'],
  ['melune-lx-source-adapter', '2.8.5-beta.2'],
  ['melune-lyric-cleaner', '2.5.0'],
  ['melune-netease-cloud', '2.8.3-beta.1'],
  ['melune-playlist-import', '2.6.2'],
  ['melune-qishui-music', '2.8.3-beta.1'],
  ['melune-qq-music', '2.8.3-beta.1'],
  ['melune-smart-unblock', '2.8.0'],
  ['melune-song-download', '2.7.0-beta.4'],
  ['melune-team-vip', '2.5.0'],
];

describe('1.0.0 正式版：擴充套件版本限制全部取消', () => {
  it('registry 解析忽略 minAppVersion，14 款在 1.0.0 全部可安裝', () => {
    const index = validateRegistryIndex({
      protocol: 'melune-registry/v1',
      id: 'test',
      name: 'test',
      plugins: STORE_PLUGINS.map(([id, minAppVersion]) => ({
        protocol: 'melune-ext/v1',
        id,
        name: id,
        version: '1.0.0',
        author: 'test',
        description: id,
        entry: 'index.js',
        downloadUrl: `https://example.com/${id}.js`,
        sha256: 'a'.repeat(64),
        minAppVersion,
        permissions: [],
      })),
    });
    expect(index.plugins).toHaveLength(14);
    for (const p of index.plugins) {
      expect(p.minAppVersion).toBeUndefined();
    }
  });

  it('App 端安裝檢查不再擋版本', () => {
    const store = read('src/stores/plugins.ts');
    expect(store).toContain('版本限制全部取消');
    expect(store).not.toContain('compareSemver(appVersionCache, manifest.minAppVersion)');
  });
});

describe('本地音樂：內建曲庫頁與原套件並存', () => {
  it('原套件程式保留、清單權限含 media.local 與 player.control', () => {
    const code = read('src/services/plugins/builtin/melune-local-music.js');
    expect(createHash('sha256').update(code).digest('hex')).toBe(
      BUILTIN_LOCAL_MUSIC_MANIFEST.sha256,
    );
    expect(BUILTIN_LOCAL_MUSIC_MANIFEST.minAppVersion).toBeUndefined();
    expect(BUILTIN_LOCAL_MUSIC_MANIFEST.name).toBe('本地音樂');
    expect(isBuiltinPluginId(BUILTIN_LOCAL_MUSIC_ID)).toBe(true);
    expect(BUILTIN_LOCAL_MUSIC_MANIFEST.permissions).toContain('media.local');
    expect(BUILTIN_LOCAL_MUSIC_MANIFEST.permissions).toContain('player.control');
  });

  it('遷移只移除內建偽紀錄，商店安裝版原樣保留', () => {
    const storeRecord: InstalledMelunePlugin = {
      manifest: { ...BUILTIN_LOCAL_MUSIC_MANIFEST },
      code: 'store-code',
      sourceUrl: 'https://example.com/index.js',
      enabled: true,
      installedAt: 999,
      updatedAt: 999,
      grantedPermissions: [...BUILTIN_LOCAL_MUSIC_MANIFEST.permissions],
    };
    const installed: InstalledMelunePlugin[] = [
      { ...storeRecord, sourceUrl: BUILTIN_LOCAL_MUSIC_SOURCE_URL, code: 'builtin-code' },
    ];
    expect(removeBuiltinLocalMusicRecord(installed)).toBe(true);
    expect(installed).toHaveLength(0);
    const storeOnly = [{ ...storeRecord }];
    expect(removeBuiltinLocalMusicRecord(storeOnly)).toBe(false);
    expect(storeOnly[0].code).toBe('store-code');
  });

  it('商店不再標已內建擋取得，安裝／更新／停用／卸載不擋', () => {
    const hub = read('src/components/PluginHubTab.vue');
    expect(hub).not.toContain('已內建');
    const store = read('src/stores/plugins.ts');
    expect(store).not.toContain('內建固定功能不可卸載');
    expect(store).not.toContain('內建固定功能不可停用');
    expect(store).not.toContain('商店版本不視為更新');
    expect(store).toContain('removeBuiltinLocalMusicRecord');
  });
});
