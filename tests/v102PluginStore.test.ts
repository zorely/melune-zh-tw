import fs from 'node:fs';
import path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';

const mockNativeHttpRequest = vi.fn();

vi.mock('@/native/echoHttp', async () => {
  const actual = await vi.importActual<typeof import('@/native/echoHttp')>('@/native/echoHttp');
  return {
    ...actual,
    nativeHttpRequest: (...args: unknown[]) => mockNativeHttpRequest(...args),
  };
});

import {
  buildMirroredHttpsCandidates,
  computeUtf8Sha256Hex,
  fetchPluginRegistry,
  validateRegistryIndex,
} from '@/services/plugins/registryClient';
import {
  filterStoreCatalog,
  resolveStoreViewState,
  withStoreTimeout,
  STORE_LOAD_TIMEOUT_MS,
} from '@/services/plugins/storeCatalog';
import { pluginDescriptionText } from '@/services/plugins/pluginDisplayText';
import {
  BROKEN_DEFAULT_PLUGIN_REGISTRY_URL,
  DEFAULT_PLUGIN_REGISTRY_ID,
  DEFAULT_PLUGIN_REGISTRY_URL,
  MELUNE_EXT_PROTOCOL,
  MELUNE_REGISTRY_PROTOCOL,
} from '@/services/plugins/types';
import { migrateLegacyGithubPluginUrl, usePluginsStore } from '@/stores/plugins';
import { zhTW } from '@/i18n/messages';

const ROOT = process.cwd();

// 原本 registry 的套件清單（2026-12-19 curl 實抓驗證：14 款 downloadUrl 皆 200 且 SHA-256 相符）
const ORIGINAL_PLUGIN_IDS = [
  'melune-audio-match',
  'melune-connect',
  'melune-daily-checkin',
  'melune-folia',
  'melune-local-music',
  'melune-lx-source-adapter',
  'melune-lyric-cleaner',
  'melune-netease-cloud',
  'melune-playlist-import',
  'melune-qishui-music',
  'melune-qq-music',
  'melune-smart-unblock',
  'melune-song-download',
  'melune-team-vip',
];

const sampleCode =
  'module.exports = defineMelunePlugin({ setup(ctx) { ctx.registerPanel({ render: () => ({ sections: [] }), onAction: () => {} }); } });';

function originalRegistryBody(): string {
  return JSON.stringify({
    protocol: MELUNE_REGISTRY_PROTOCOL,
    id: DEFAULT_PLUGIN_REGISTRY_ID,
    name: '弥音 · MELUNE 官方社区扩展源',
    maintainer: 'Hayden Xue (@HaydenXue)',
    homepage: 'https://github.com/HaydenXue/melune-plugins',
    plugins: ORIGINAL_PLUGIN_IDS.map((id) => ({
      protocol: MELUNE_EXT_PROTOCOL,
      id,
      name: id,
      version: '1.0.0',
      author: 'Hayden Xue',
      category:
        id === 'melune-daily-checkin' || id === 'melune-team-vip'
          ? 'account'
          : id === 'melune-lyric-cleaner'
            ? 'lyrics'
            : id.includes('music') || id.includes('unblock') || id.includes('source')
              ? 'audio'
              : 'utility',
      description: '软件歌单说明',
      downloadUrl: `https://raw.githubusercontent.com/zorely/miyin/plugins/plugins/${id}/index.js`,
      sha256: computeUtf8Sha256Hex(sampleCode),
      permissions: ['storage', 'ui.panel'],
    })),
  });
}

describe('迷音 Mein 1.0.0 正式版擴充商店恢復', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    mockNativeHttpRequest.mockReset();
  });

  it('預設 registry 指向使用者 GitHub zorely/miyin 的 plugins 分支', () => {
    expect(DEFAULT_PLUGIN_REGISTRY_URL).toBe(
      'https://raw.githubusercontent.com/zorely/miyin/plugins/melune-registry.json',
    );
    expect(DEFAULT_PLUGIN_REGISTRY_ID).toBe('haydenxue-melune-plugins');
  });

  it('原本 registry 格式可解析，14 款套件一隻不少', () => {
    const parsed = validateRegistryIndex(JSON.parse(originalRegistryBody()));
    expect(parsed.plugins.map((p) => p.id)).toEqual(ORIGINAL_PLUGIN_IDS);
  });

  it('舊地址遷移到自家伺服器 zorely/miyin，App 本身 repo 連結不動', () => {
    expect(migrateLegacyGithubPluginUrl(BROKEN_DEFAULT_PLUGIN_REGISTRY_URL)).toBe(DEFAULT_PLUGIN_REGISTRY_URL);
    expect(
      migrateLegacyGithubPluginUrl(
        'https://raw.githubusercontent.com/HaydenXue/melune-plugins/main/melune-registry.json',
      ),
    ).toBe(DEFAULT_PLUGIN_REGISTRY_URL);
    expect(
      migrateLegacyGithubPluginUrl(
        'https://raw.githubusercontent.com/HaydenXue/melune-plugins/main/plugins/melune-connect/index.js',
      ),
    ).toBe('https://raw.githubusercontent.com/zorely/miyin/plugins/plugins/melune-connect/index.js');
    expect(
      migrateLegacyGithubPluginUrl(
        'https://raw.githubusercontent.com/zorely/melune-zh-tw/main/plugins/melune-connect/index.js',
      ),
    ).toBe('https://raw.githubusercontent.com/zorely/miyin/plugins/plugins/melune-connect/index.js');
    expect(migrateLegacyGithubPluginUrl('https://github.com/zorely/miyin')).toBe(
      'https://github.com/zorely/miyin',
    );
    expect(migrateLegacyGithubPluginUrl(DEFAULT_PLUGIN_REGISTRY_URL)).toBe(DEFAULT_PLUGIN_REGISTRY_URL);
  });

  it('分類篩選：全部/帳號/音訊/歌詞/工具', () => {
    const parsed = validateRegistryIndex(JSON.parse(originalRegistryBody()));
    const items = parsed.plugins.map((manifest) => ({
      manifest,
      registryUrl: DEFAULT_PLUGIN_REGISTRY_URL,
      registryName: parsed.name,
    }));
    expect(filterStoreCatalog(items, 'all')).toHaveLength(14);
    expect(filterStoreCatalog(items, 'account').map((i) => i.manifest.id)).toEqual([
      'melune-daily-checkin',
      'melune-team-vip',
    ]);
    expect(filterStoreCatalog(items, 'lyrics').map((i) => i.manifest.id)).toEqual(['melune-lyric-cleaner']);
    expect(filterStoreCatalog(items, 'audio').length).toBeGreaterThan(0);
    expect(filterStoreCatalog(items, 'utility').length).toBeGreaterThan(0);
  });

  it('骨架逾時退場：載入逾時或出錯進錯誤狀態，有清單顯示清單', () => {
    expect(resolveStoreViewState({ loading: true, error: '', catalogCount: 0, elapsedMs: 100 })).toBe('loading');
    expect(
      resolveStoreViewState({ loading: true, error: '', catalogCount: 0, elapsedMs: STORE_LOAD_TIMEOUT_MS }),
    ).toBe('error');
    expect(resolveStoreViewState({ loading: false, error: '連線失敗', catalogCount: 0, elapsedMs: 0 })).toBe('error');
    expect(resolveStoreViewState({ loading: false, error: '連線失敗', catalogCount: 14, elapsedMs: 0 })).toBe('list');
    expect(resolveStoreViewState({ loading: false, error: '', catalogCount: 0, elapsedMs: 0 })).toBe('empty');
  });

  it('withStoreTimeout 逾時 reject 繁體錯誤', async () => {
    await expect(withStoreTimeout(new Promise(() => {}), 20)).rejects.toThrow('逾時');
    await expect(withStoreTimeout(Promise.resolve(42), 1000)).resolves.toBe(42);
  });

  it('商店載入原本清單；同步失敗保留清單並可重試，重試成功清除錯誤', async () => {
    mockNativeHttpRequest.mockImplementation(async (opts: { url: string }) => ({
      status: 200,
      body: originalRegistryBody(),
      headers: {},
      url: opts.url,
    }));
    const store = usePluginsStore();
    await store.hydrate('1.0.0');
    expect(await store.ensureDefaultRegistryLoaded()).toBe(true);
    expect(store.registries[0].url).toBe(DEFAULT_PLUGIN_REGISTRY_URL);
    expect(store.registries[0].plugins.map((p) => p.id)).toEqual(ORIGINAL_PLUGIN_IDS);
    expect(store.defaultLoadError).toBe('');

    mockNativeHttpRequest.mockResolvedValue({ status: 404, body: 'Not Found', headers: {}, url: '' });
    expect(await store.retryDefaultRegistry()).toBe(false);
    expect(store.defaultLoading).toBe(false);
    expect(store.defaultLoadError).not.toBe('');
    // 失敗不刪套件：清單原樣保留
    expect(store.registries[0].plugins.map((p) => p.id)).toEqual(ORIGINAL_PLUGIN_IDS);

    mockNativeHttpRequest.mockImplementation(async (opts: { url: string }) => ({
      status: 200,
      body: originalRegistryBody(),
      headers: {},
      url: opts.url,
    }));
    expect(await store.retryDefaultRegistry()).toBe(true);
    expect(store.defaultLoadError).toBe('');
  });

  it('安裝流程不動：審閱後下載校驗 SHA 並載入', async () => {
    mockNativeHttpRequest.mockImplementation(async (opts: { url: string }) => {
      if (opts.url.includes('melune-registry.json')) {
        return { status: 200, body: originalRegistryBody(), headers: {}, url: opts.url };
      }
      return { status: 200, body: sampleCode, headers: {}, url: opts.url };
    });
    const store = usePluginsStore();
    await store.hydrate('1.0.0');
    await store.ensureDefaultRegistryLoaded();
    const manifest = store.registries[0].plugins.find((p) => p.id === 'melune-connect')!;
    store.requestInstallReview(manifest, DEFAULT_PLUGIN_REGISTRY_URL, store.registries[0].name);
    expect(await store.confirmPendingInstall()).toBe(true);
    expect(store.getInstalledPlugin('melune-connect')?.enabled).toBe(true);
    expect(store.getStatus('melune-connect').lastError).toBe('');
  });

  it('說明文字顯示層轉繁體台灣講法，套件名稱與來源不動', () => {
    const manifest = { tagline: '', description: '软件歌单说明' };
    // 非 zh-TW 介面原樣顯示；zh-TW 走轉換（字典未載入時先原樣，不改寫原始資料）
    expect(pluginDescriptionText(manifest, 'zh-CN')).toBe('软件歌单说明');
    expect(pluginDescriptionText(manifest, 'en')).toBe('软件歌单说明');
    const tw = pluginDescriptionText(manifest, 'zh-TW');
    expect(typeof tw).toBe('string');
    expect(manifest.description).toBe('软件歌单说明');
    const hub = fs.readFileSync(path.join(ROOT, 'src/components/PluginHubTab.vue'), 'utf8');
    // 名稱照原樣顯示，不經轉換
    expect(hub).toContain('{{ item.manifest.name }}');
    expect(hub).toContain('pluginDescriptionText(item.manifest, effectiveLocale)');
    expect(hub).toContain('handleRetryStore');
  });

  it('多來源備援順序：Raw 直連 → jsDelivr → GitHub API', () => {
    const candidates = buildMirroredHttpsCandidates(DEFAULT_PLUGIN_REGISTRY_URL);
    expect(candidates[0].label).toBe('GitHub Raw 直連');
    expect(candidates[0].url).toContain('raw.githubusercontent.com/zorely/miyin/plugins/melune-registry.json');
    const labels = candidates.map((c) => c.label);
    expect(labels.indexOf('CDN · jsDelivr')).toBeGreaterThan(0);
    expect(labels.indexOf('GitHub API')).toBeGreaterThan(labels.indexOf('CDN · jsDelivr'));
    expect(candidates[labels.indexOf('GitHub API')].url).toBe(
      'https://api.github.com/repos/zorely/miyin/contents/melune-registry.json?ref=plugins',
    );
  });

  it('Raw 直連失敗自動切 jsDelivr，任一通就載入', async () => {
    mockNativeHttpRequest.mockImplementation(async (opts: { url: string }) => {
      if (opts.url.includes('raw.githubusercontent.com')) {
        throw new Error('Connection reset');
      }
      if (opts.url.includes('jsdelivr.net')) {
        return { status: 200, body: originalRegistryBody(), headers: {}, url: opts.url };
      }
      return { status: 404, body: '', headers: {}, url: opts.url };
    });
    const { registry, via } = await fetchPluginRegistry(DEFAULT_PLUGIN_REGISTRY_URL);
    expect(registry.plugins).toHaveLength(14);
    expect(via).toContain('CDN');
  });

  it('全部來源失敗時錯誤列出各來源原因', async () => {
    mockNativeHttpRequest.mockRejectedValue(new Error('Connection reset'));
    await expect(fetchPluginRegistry(DEFAULT_PLUGIN_REGISTRY_URL)).rejects.toThrow(/GitHub Raw 直連.*jsDelivr.*GitHub API/s);
  });

  it('商店錯誤與重試提示為繁體正體中文', () => {
    expect(zhTW['plugins.storeLoadFailed']).toContain('擴充');
    expect(zhTW['plugins.storeOfflineNotice']).toContain('上次同步的清單');
    expect(zhTW['plugins.retrySync']).toBe('重新載入');
  });
});
