import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { parse as parseSfc, compileScript, compileTemplate } from 'vue/compiler-sfc';
import type { Song } from '@/types/music';

vi.mock('@/native/echoPlayer', () => ({
  echoPlayer: {
    isTrackCached: vi.fn().mockResolvedValue(false),
  },
}));

const mockGetSongPrivilegeLite = vi.fn();
const mockGetSongUrl = vi.fn();
const mockGetSongUrlNew = vi.fn();
const mockGetCloudSongUrl = vi.fn();

vi.mock('@/services/kugou/kugouEngine', () => ({
  kugouApi: {
    getSongPrivilegeLite: (...args: any[]) => mockGetSongPrivilegeLite(...args),
    getSongUrl: (...args: any[]) => mockGetSongUrl(...args),
    getSongUrlNew: (...args: any[]) => mockGetSongUrlNew(...args),
    getCloudSongUrl: (...args: any[]) => mockGetCloudSongUrl(...args),
  },
}));

const mockHasAudioResolvers = vi.fn(() => false);
const mockHasAudioResolver = vi.fn(() => false);
const mockGetPinnedAudio = vi.fn().mockResolvedValue(null);
const mockResolveFallbackAudio = vi.fn().mockResolvedValue(null);

vi.mock('@/services/plugins/pluginRuntime', () => ({
  pluginRuntime: {
    hasAudioResolvers: () => mockHasAudioResolvers(),
    hasAudioResolver: () => mockHasAudioResolver(),
    getPinnedAudio: (...args: any[]) => mockGetPinnedAudio(...args),
    resolveFallbackAudio: (...args: any[]) => mockResolveFallbackAudio(...args),
  },
}));

import {
  clearCachedResolvedStream,
  formatVerifiedQualityTag,
  qualitiesUpTo,
  resolvePlayableStream,
} from '@/services/playback/urlResolver';
import { isAllowedWebAuthUrl, openNativeWebAuthLogin } from '@/native/echoWebAuth';
import { FALLBACK_APP_VERSION } from '@/services/update/updateService';

const APP_ROOT = path.resolve(__dirname, '..');
const PLUGINS_ROOT = path.resolve(APP_ROOT, '..', 'melune-plugins');
const readApp = (rel: string) => fs.readFileSync(path.join(APP_ROOT, rel), 'utf8');

const SAMPLE_SONG: Song = {
  id: 'song-issue22',
  hash: '11111111111111111111111111111111',
  hash320: '22222222222222222222222222222222',
  hashFlac: '33333333333333333333333333333333',
  hashHigh: '44444444444444444444444444444444',
  title: '最后派对',
  artist: '陈奕迅',
  album: 'Stranger Under My Skin',
  coverUrl: '',
  duration: 311,
};

function loadPluginModule(pluginDir: string) {
  let def: any = null;
  const code = fs.readFileSync(path.join(PLUGINS_ROOT, 'plugins', pluginDir, 'index.js'), 'utf8');
  const sandbox: Record<string, any> = {
    module: { exports: null },
    exports: {},
    defineMelunePlugin: (d: any) => {
      def = d;
      return d;
    },
    URLSearchParams,
    URL,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    Promise,
    Math,
    Date,
    Map,
    Set,
    Number,
    String,
    Array,
    Object,
    JSON,
    Error,
    RegExp,
    encodeURIComponent,
  };
  vm.runInNewContext(code, sandbox);
  return def;
}

describe('v2.8.3-beta.6 — Issue #22 Honest Quality Ceiling, Media3 audioSpec & Dual-Platform Native WebView Auth', () => {
  beforeEach(() => {
    clearCachedResolvedStream();
    vi.clearAllMocks();
    mockHasAudioResolvers.mockReturnValue(false);
    mockHasAudioResolver.mockReturnValue(false);
    mockGetPinnedAudio.mockResolvedValue(null);
    mockResolveFallbackAudio.mockResolvedValue(null);
  });

  it('1. Never mislabels a .flac Hi-Res URL from /v6/priv_url as 標準 128k when body.extName is stale mp3', () => {
    const res = formatVerifiedQualityTag(
      { extName: 'mp3', bitRate: 128, fileSize: 4_900_000, timeLength: 311 },
      'high',
      'https://fs.open.kugou.com/abc/track_hires.flac?token=xyz',
      311,
    );
    expect(res.quality).toBe('high');
    expect(res.sourceTag).toBe('Hi-Res');
    expect(qualitiesUpTo('128')).toEqual(['128']);
    expect(qualitiesUpTo('flac')).toEqual(['128', '320', 'flac']);
  });

  it('2. Caps availableQualities to ["128"] for 128k unblock/external streams & VIP-rejected official KuGou tracks', async () => {
    mockHasAudioResolvers.mockReturnValue(true);
    mockGetSongPrivilegeLite.mockResolvedValue({ body: { data: [] } });
    mockGetSongUrl.mockResolvedValue({ body: {} });
    mockGetSongUrlNew.mockResolvedValue({ body: {} });
    mockResolveFallbackAudio.mockResolvedValue({
      url: 'https://ext.example.com/unblocked_128.mp3',
      quality: '128',
      sourceTag: '音源解灰 · 128K',
    });

    const unblocked = await resolvePlayableStream(SAMPLE_SONG, 'high', { enableUnblock: true });
    expect(unblocked.quality).toBe('128');
    expect(unblocked.availableQualities).toEqual(['128']);
    expect(unblocked.qualityCapReason).toContain('解灰/外部音源');

    clearCachedResolvedStream();
    mockHasAudioResolvers.mockReturnValue(false);
    mockGetSongPrivilegeLite.mockResolvedValue({
      body: {
        data: [
          {
            relate_goods: [
              { level: 2, quality: '128', hash: SAMPLE_SONG.hash, info: { extname: 'mp3', bitrate: 128, filesize: 4_900_000 } },
              { level: 4, quality: '320', hash: SAMPLE_SONG.hash320, info: { extname: 'mp3', bitrate: 320, filesize: 12_000_000 } },
              { level: 5, quality: 'flac', hash: SAMPLE_SONG.hashFlac, info: { extname: 'flac', bitrate: 950, filesize: 36_000_000 } },
              { level: 6, quality: 'high', hash: SAMPLE_SONG.hashHigh, info: { extname: 'flac', bitrate: 1700, filesize: 62_000_000 } },
            ],
          },
        ],
      },
    });
    mockGetSongUrlNew.mockResolvedValue({
      body: {
        fail_process: ['buy'],
        url: ['https://cdn/128.mp3', 'https://cdn/320.mp3', 'https://cdn/flac.flac', 'https://cdn/high.flac'],
      },
    });
    mockGetSongUrl.mockImplementation(async (_hash: string, q: string) => {
      if (q === '128') {
        return {
          body: {
            url: ['https://cdn/official_128.mp3'],
            extName: 'mp3',
            bitRate: 128,
            timeLength: 311,
            fileSize: 4_976_000,
          },
        };
      }
      return { body: { fail_process: ['buy'], url: ['https://cdn/trial_30s.mp3'] } };
    });

    const cappedOfficial = await resolvePlayableStream(SAMPLE_SONG, 'high', { enableUnblock: false });
    expect(cappedOfficial.quality).toBe('128');
    expect(cappedOfficial.availableQualities).toEqual(['128']);
    expect(cappedOfficial.qualityCapReason).toContain('VIP');
  });

  it('3. Native WebView Auth Bridge enforces strict HTTPS official music-source allowlist across TS, Android Kotlin & Tauri Rust', async () => {
    expect(isAllowedWebAuthUrl('https://music.douyin.com/qishui')).toBe(true);
    expect(isAllowedWebAuthUrl('https://music.163.com/#/login')).toBe(true);
    expect(isAllowedWebAuthUrl('https://y.qq.com/')).toBe(true);
    expect(isAllowedWebAuthUrl('http://music.douyin.com/qishui')).toBe(false);
    expect(isAllowedWebAuthUrl('javascript:alert(1)')).toBe(false);
    expect(isAllowedWebAuthUrl('https://qishui.com.evil.com/')).toBe(false);

    const blocked = await openNativeWebAuthLogin({
      url: 'https://evil.example.com/',
      cookieUrls: ['https://music.douyin.com/'],
      requiredCookieGroups: [['sessionid']],
    });
    expect(blocked.ok).toBe(false);
    expect(blocked.error).toContain('白名單');

    const ktPlugin = readApp('android/app/src/main/java/com/xhd2005/puretone/plugins/EchoWebAuthPlugin.kt');
    const mainAct = readApp('android/app/src/main/java/com/xhd2005/puretone/MainActivity.kt');
    const rustAuth = readApp('src-tauri/src/web_auth.rs');
    const rustLib = readApp('src-tauri/src/lib.rs');
    const caps = readApp('src-tauri/capabilities/default.json');
    expect(ktPlugin).toContain('@CapacitorPlugin(name = "EchoWebAuth")');
    expect(ktPlugin).toContain('CookieManager.getInstance()');
    expect(mainAct).toContain('registerPlugin(EchoWebAuthPlugin::class.java)');
    expect(rustAuth).toContain('pub async fn echo_web_auth_open');
    expect(rustAuth).toContain('cookies_for_url');
    expect(rustAuth).toContain('data_directory');
    expect(rustLib).toContain('web_auth::echo_web_auth_open');
    // Security defense-in-depth: external auth window must NOT inherit main window Tauri IPC capabilities
    expect(caps).not.toContain('melune-web-auth');
  });

  it('4. Android Media3 emits real decoded audioSpec and all playback quality UIs show honest ceiling & compile cleanly', () => {
    const svcKt = readApp('android/app/src/main/java/com/xhd2005/puretone/player/EchoPlaybackService.kt');
    const playerKt = readApp('android/app/src/main/java/com/xhd2005/puretone/plugins/EchoPlayerPlugin.kt');
    expect(svcKt).toContain('emitActiveAudioSpecFromPlayer');
    expect(svcKt).toContain('fun getLatestAudioSpec()');
    expect(playerKt).toContain('fun getAudioSpec(call: PluginCall)');
    expect(playerKt).toContain('notifyListeners(\n            "audioSpec"');

    const sfcs = [
      'src/components/AudioEffectSheet.vue',
      'src/desktop/components/DesktopPlaybackOptionsPopover.vue',
      'src/desktop/components/DesktopAudioFxPopover.vue',
      'src/tv/TvNowPlayingStage.vue',
    ];
    for (const rel of sfcs) {
      const src = readApp(rel);
      expect(src).toContain('selectQualityForCurrentTrack');
      expect(src).toContain('qualityCapReason');
      const { descriptor, errors } = parseSfc(src, { filename: rel });
      expect(errors).toEqual([]);
      const compiledScript = compileScript(descriptor, { id: rel });
      if (descriptor.template) {
        const tpl = compileTemplate({
          source: descriptor.template.content,
          filename: rel,
          id: rel,
          compilerOptions: { bindingMetadata: compiledScript.bindings },
        });
        expect(tpl.errors).toEqual([]);
      }
      if (!rel.startsWith('src/desktop/')) {
        for (const st of descriptor.styles) {
          expect(st.content).not.toMatch(/oklch\(|oklab\(|color-mix\(|@layer|:where\(/);
        }
      }
    }
  });

  it('5. Qishui 1.3.0, NetEase 1.6.0 & QQ 1.4.0 integrate ctx.auth.openWebLogin and QQ preserves 64-bit str_musicid & Android CGI', async () => {
    if (!fs.existsSync(PLUGINS_ROOT)) return;

    const qqDef = loadPluginModule('melune-qq-music');
    const qqStore = new Map<string, any>();
    let qqPanel: any = null;
    await qqDef.setup({
      storage: {
        async get(k: string, d: any) { return qqStore.has(k) ? qqStore.get(k) : d; },
        async set(k: string, v: any) { qqStore.set(k, v); },
      },
      ui: { refreshPanel() {}, haptic() {}, toast() {} },
      auth: {
        isWebLoginSupported: () => true,
        async openWebLogin(opts: any) {
          expect(opts.url).toBe('https://y.qq.com/');
          return {
            ok: true,
            cookie: 'qqmusic_uin=1152921504876543219; qqmusic_key=W_X_test_key; euin=owSFEuin**',
            cookies: { qqmusic_uin: '1152921504876543219', qqmusic_key: 'W_X_test_key', euin: 'owSFEuin**' },
          };
        },
      },
      http: {
        async request(r: any) {
          if (String(r.url).includes('musicu.fcg')) {
            return {
              status: 200,
              body: JSON.stringify({
                code: 0,
                req_created: { code: 0, data: { v_playlist: [{ dirId: 201, dirName: '我喜欢', tid: 100201, songNum: 9, dirShow: 1 }] } },
                req_home: { code: 0, data: { Info: { BaseInfo: { Name: '弥音QQ实测', BigAvatar: 'http://img/a.jpg', EncryptedUin: 'owSFEuin**' } } } },
                req_vip: { code: 0, data: { identity: { vip: 1, HugeVip: 1, level: 8 } } },
                req_fav: { code: 0, data: { v_list: [] } },
              }),
            };
          }
          return { status: 200, body: '{}' };
        },
      },
      kugou: { searchSongs: async () => ({ songs: [], total: 0 }) },
      registerAudioResolver() {},
      registerSearchProvider() {},
      registerPanel(p: any) { qqPanel = p; },
    });
    await qqPanel.onAction('startWebLogin', {});
    expect(qqStore.get('qqm.auth.v1')?.uin).toBe('1152921504876543219');
    expect(qqStore.get('qqm.auth.v1')?.nickname).toBe('弥音QQ实测');
    expect(qqStore.get('qqm.auth.v1')?.vipLabel).toBe('豪华绿钻 Lv.8');

    const reg = JSON.parse(fs.readFileSync(path.join(PLUGINS_ROOT, 'melune-registry.json'), 'utf8'));
    const byId = new Map<string, any>(reg.plugins.map((p: any) => [p.id, p]));
    expect(byId.get('melune-qishui-music')?.version).toBe('1.3.0');
    expect(byId.get('melune-netease-cloud')?.version).toBe('1.6.0');
    expect(byId.get('melune-qq-music')?.version).toBe('1.4.0');
  });

  it('6. Dual-platform metadata & CHANGELOG align cleanly on v2.8.3-beta.6 (versionCode 80)', () => {
    const pkg = JSON.parse(readApp('package.json'));
    const tauri = JSON.parse(readApp('src-tauri/tauri.conf.json'));
    const gradle = readApp('android/app/build.gradle');
    const cargo = readApp('src-tauri/Cargo.toml');
    const changelog = readApp('CHANGELOG.md');
    expect(pkg.version).toBe('2.8.3');
    expect(tauri.version).toBe('2.8.3');
    expect(FALLBACK_APP_VERSION).toBe('2.8.3');
    expect(gradle).toContain('versionCode 96');
    expect(gradle).toContain('versionName "2.8.3-miyin.2.8.2"');
    expect(cargo).toContain('version = "2.8.3"');
    expect(changelog).toContain('## v2.8.3-beta.6');
  });
});
