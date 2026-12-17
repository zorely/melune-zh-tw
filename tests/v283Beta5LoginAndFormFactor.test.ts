import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { describe, expect, it, vi } from 'vitest';

const ROOT = path.resolve(__dirname, '..');
const PLUGINS_ROOT = path.resolve(ROOT, '../melune-plugins');

function readApp(rel: string): string {
  return fs.readFileSync(path.join(ROOT, rel), 'utf8');
}

function loadPluginFactory(pluginId: string): { setup: (ctx: any) => Promise<void> } {
  const code = fs.readFileSync(path.join(PLUGINS_ROOT, 'plugins', pluginId, 'index.js'), 'utf8');
  const mod = { exports: {} as any };
  const sandbox = {
    module: mod,
    exports: mod.exports,
    defineMelunePlugin: (def: any) => def,
    URL,
    URLSearchParams,
    setTimeout: (...args: any[]) => (globalThis.setTimeout as any)(...args),
    clearTimeout: (...args: any[]) => (globalThis.clearTimeout as any)(...args),
    setInterval: (...args: any[]) => (globalThis.setInterval as any)(...args),
    clearInterval: (...args: any[]) => (globalThis.clearInterval as any)(...args),
    console,
  };
  vm.runInNewContext(code, sandbox, { filename: `${pluginId}/index.js` });
  return mod.exports;
}

function createPluginHarness(httpHandler: (opts: any) => Promise<any>) {
  const store = new Map<string, any>();
  let panelApi: any = null;
  let searchProvider: any = null;
  const toasts: string[] = [];
  const ctx = {
    storage: {
      async get(k: string, fallback: any) {
        return store.has(k) ? store.get(k) : fallback;
      },
      async set(k: string, v: any) {
        store.set(k, v);
      },
    },
    http: {
      request: vi.fn(httpHandler),
    },
    crypto: {
      md5Hex: () => 'deadbeefdeadbeefdeadbeefdeadbeef',
    },
    kugou: {
      searchSongs: vi.fn(async () => ({ songs: [], total: 0 })),
      getSongUrl: vi.fn(async () => null),
      createPlaylist: vi.fn(async () => ({ listId: 'pl_1' })),
      addTracksToPlaylist: vi.fn(async () => undefined),
      refreshPlaylists: vi.fn(async () => undefined),
    },
    player: {
      playTracks: vi.fn(async () => undefined),
    },
    ui: {
      toast: vi.fn((msg: string) => toasts.push(msg)),
      haptic: vi.fn(),
      refreshPanel: vi.fn(),
    },
    registerAudioResolver: vi.fn(),
    registerSearchProvider: vi.fn((p: any) => {
      searchProvider = p;
    }),
    registerPanel: vi.fn((p: any) => {
      panelApi = p;
    }),
  };
  return {
    ctx,
    store,
    toasts,
    getPanel: () => panelApi,
    getSearchProvider: () => searchProvider,
  };
}

describe('v2.8.3-beta.6 QQ/Qishui Protocol Fixes, Collapsible Source Settings, 3-Plugin Polish & Car/TV Upgrades', () => {
  it('1. QQ Music v1.2.0 completes WeChat QR login via Android comm.tmeLoginType=1 + music.login.LoginServer/Login', async () => {
    if (!fs.existsSync(PLUGINS_ROOT)) return;

    const musicuCalls: any[] = [];
    const harness = createPluginHarness(async (opts) => {
      const url = String(opts.url || '');
      if (url.includes('open.weixin.qq.com/connect/qrconnect')) {
        return { status: 200, url, headers: {}, setCookies: [], body: '<img src="/connect/qrcode/wx_uuid_001" />' };
      }
      if (url.includes('open.weixin.qq.com/connect/qrcode/wx_uuid_001')) {
        return { status: 200, url, headers: {}, setCookies: [], body: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='.repeat(2) };
      }
      if (url.includes('lp.open.weixin.qq.com/connect/l/qrconnect')) {
        return { status: 200, url, headers: {}, setCookies: [], body: "window.wx_errcode=405;window.wx_code='WX_AUTH_CODE_99';" };
      }
      if (url.includes('u.y.qq.com/cgi-bin/musicu.fcg')) {
        const body = JSON.parse(opts.body);
        musicuCalls.push({ headers: opts.headers, body });
        if (body.req?.module === 'music.login.LoginServer' && body.req?.method === 'Login') {
          return {
            status: 200,
            url,
            headers: {},
            setCookies: [],
            body: JSON.stringify({
              req: {
                code: 0,
                data: {
                  musicid: '987654321',
                  musickey: 'W_X_KEY_VALID_12345',
                  refresh_key: 'REF_1',
                  encrypt_uin: 'oK-z7eA*',
                  nick: '微信乐迷',
                },
              },
            }),
          };
        }
        return { status: 200, url, headers: {}, setCookies: [], body: JSON.stringify({}) };
      }
      if (url.includes('fcg_get_profile_homepage.fcg')) {
        return { status: 200, url, headers: {}, setCookies: [], body: JSON.stringify({ data: { creator: { nick: '微信乐迷' }, mymusic: [], mydiss: { list: [] } } }) };
      }
      return { status: 200, url, headers: {}, setCookies: [], body: '{}' };
    });

    const plugin = loadPluginFactory('melune-qq-music');
    await plugin.setup(harness.ctx);
    const panel = harness.getPanel();

    await panel.onAction('startWxQr');
    await new Promise((r) => setTimeout(r, 80));

    const loginCall = musicuCalls.find((c) => c.body?.req?.module === 'music.login.LoginServer');
    expect(loginCall).toBeTruthy();
    expect(String(loginCall.body.comm.tmeLoginType)).toBe('1');
    expect(loginCall.body.comm.tmeAppID).toBe('qqmusic');
    expect(loginCall.body.comm.ct).toBe('11');
    expect(loginCall.body.req.param).toEqual({ code: 'WX_AUTH_CODE_99', strAppid: 'wx48db31d50e334801' });

    const savedAuth = harness.store.get('qqm.auth.v1');
    expect(savedAuth?.uin).toBe('987654321');
    expect(savedAuth?.qqmusicKey).toBe('W_X_KEY_VALID_12345');
    expect(savedAuth?.nickname).toBe('微信乐迷');
  });

  it('2. QQ Music v1.2.0 completes QQ QR via check_sig(no-redirect) -> authorize(no-redirect) -> QQConnectLogin.LoginServer/QQLogin & supports Phone SMS', async () => {
    if (!fs.existsSync(PLUGINS_ROOT)) return;

    const qqCalls: any[] = [];
    const harness = createPluginHarness(async (opts) => {
      const url = String(opts.url || '');
      qqCalls.push({ url, method: opts.method, followRedirects: opts.followRedirects, headers: opts.headers, body: opts.body });
      if (url.includes('ptqrshow')) {
        return {
          status: 200,
          url,
          headers: {},
          setCookies: ['qrsig=TEST_QRSIG_ABC; Path=/; Expires=Mon, 14 Dec 2026 12:00:00 GMT'],
          body: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='.repeat(2),
        };
      }
      if (url.includes('/ptqrlogin?')) {
        return {
          status: 200,
          url,
          headers: {},
          setCookies: [],
          body: "ptuiCB('0','0','https://ssl.ptlogin2.graph.qq.com/check_sig?pttype=1&uin=1008611&ptsigx=SIGX_TOKEN_777','0','登录成功！', 'QQ乐迷')",
        };
      }
      if (url.includes('ssl.ptlogin2.graph.qq.com/check_sig')) {
        return {
          status: 302,
          url,
          headers: { location: 'https://graph.qq.com/oauth2.0/login_jump' },
          setCookies: [
            'p_skey=PSKEY_VALID_888; Path=/; Expires=Mon, 14 Dec 2026 12:00:00 GMT; Domain=graph.qq.com',
            'p_uin=o1008611; Path=/; Expires=Mon, 14 Dec 2026 12:00:00 GMT',
            'skey=@SKEY123; Path=/',
          ],
          body: '',
        };
      }
      if (url.includes('graph.qq.com/oauth2.0/authorize')) {
        return {
          status: 302,
          url,
          headers: { location: 'https://y.qq.com/portal/wx_redirect.html?code=QQ_OAUTH_CODE_555&state=state' },
          setCookies: [],
          body: '',
        };
      }
      if (url.includes('u.y.qq.com/cgi-bin/musicu.fcg')) {
        const body = JSON.parse(opts.body);
        if (body.req?.module === 'QQConnectLogin.LoginServer' && body.req?.method === 'QQLogin') {
          return {
            status: 200,
            url,
            headers: {},
            setCookies: [],
            body: JSON.stringify({
              req: {
                code: 0,
                data: {
                  musicid: '1008611',
                  musickey: 'Q_H_L_KEY_VALID_555',
                  nick: 'QQ乐迷',
                },
              },
            }),
          };
        }
        if (body.req?.module === 'music.login.LoginServer' && body.req?.method === 'SendPhoneAuthCode') {
          return { status: 200, url, headers: {}, setCookies: [], body: JSON.stringify({ req: { code: 20276, data: { securityURL: 'https://captcha.qq.com' } } }) };
        }
        if (body.req?.module === 'music.login.LoginServer' && body.req?.method === 'Login' && body.req?.param?.phoneNo) {
          return {
            status: 200,
            url,
            headers: {},
            setCookies: [],
            body: JSON.stringify({
              req: { code: 0, data: { musicid: '555666777', musickey: 'SMS_KEY_VALID_999', nick: '手机用户' } },
            }),
          };
        }
        return { status: 200, url, headers: {}, setCookies: [], body: '{}' };
      }
      return { status: 200, url, headers: {}, setCookies: [], body: '{}' };
    });

    const plugin = loadPluginFactory('melune-qq-music');
    await plugin.setup(harness.ctx);
    const panel = harness.getPanel();

    // Test Phone SMS captcha error clarity (20276) + SMS Login payload
    await panel.onAction('sendPhoneCode', { value: '13800138000' });
    expect(harness.toasts.some((m) => m.includes('20276'))).toBe(true);
    await panel.onAction('loginWithPhoneCode', { value: '123456' });
    expect(harness.store.get('qqm.auth.v1')?.qqmusicKey).toBe('SMS_KEY_VALID_999');

    // Now test QQ QR 4-step OAuth -> QQConnectLogin.LoginServer / QQLogin
    await panel.onAction('logout');
    vi.useFakeTimers();
    const startP = panel.onAction('startQqQr');
    await startP;
    await vi.advanceTimersByTimeAsync(2300);
    vi.useRealTimers();
    await new Promise((r) => setTimeout(r, 40));

    const checkSigCall = qqCalls.find((c) => c.url.includes('ssl.ptlogin2.graph.qq.com/check_sig'));
    expect(checkSigCall?.followRedirects).toBe(false);
    const authorizeCall = qqCalls.find((c) => c.url.includes('graph.qq.com/oauth2.0/authorize'));
    expect(authorizeCall?.followRedirects).toBe(false);
    expect(String(authorizeCall?.headers?.Cookie || '')).toContain('p_skey=PSKEY_VALID_888');
    expect(String(authorizeCall?.body || '')).toContain('scope=get_user_info%2Cget_app_friends');

    const qqLoginRpc = qqCalls
      .filter((c) => c.url.includes('musicu.fcg'))
      .map((c) => JSON.parse(c.body))
      .find((b) => b.req?.module === 'QQConnectLogin.LoginServer');
    expect(qqLoginRpc?.req?.method).toBe('QQLogin');
    expect(qqLoginRpc?.req?.param).toEqual({ code: 'QQ_OAUTH_CODE_555' });
    expect(String(qqLoginRpc?.comm?.tmeLoginType)).toBe('2');
    expect(harness.store.get('qqm.auth.v1')?.qqmusicKey).toBe('Q_H_L_KEY_VALID_555');
  });

  it('3. Qishui Music v1.2.0 harvests 302 hop-by-hop cookies with followRedirects:false (preserving comma Expires) and handles 2046 clearly', async () => {
    if (!fs.existsSync(PLUGINS_ROOT)) return;

    const qsCalls: any[] = [];
    const harness = createPluginHarness(async (opts) => {
      const url = String(opts.url || '');
      qsCalls.push({ url, followRedirects: opts.followRedirects, headers: opts.headers });
      if (url.includes('/passport/web/get_qrcode/')) {
        return {
          status: 200,
          url,
          headers: {},
          setCookies: ['ttwid=TTWID_1; Path=/; Expires=Mon, 14 Dec 2026 08:00:00 GMT'],
          body: JSON.stringify({ data: { token: 'QS_TOK_1', qrcode_index_url: 'https://qishui.douyin.com/qr/1' } }),
        };
      }
      if (url.includes('/passport/web/check_qrconnect/')) {
        return {
          status: 200,
          url,
          headers: {},
          setCookies: [],
          body: JSON.stringify({
            data: {
              status: 'confirmed',
              redirect_url: 'https://api.qishui.com/passport/hop1',
            },
          }),
        };
      }
      if (url === 'https://api.qishui.com/passport/hop1') {
        return {
          status: 302,
          url,
          headers: { location: '/passport/hop2' },
          setCookies: ['sid_tt=SID_TT_HOP1; Path=/; Expires=Mon, 14 Dec 2026 08:00:00 GMT; HttpOnly'],
          body: '',
        };
      }
      if (url === 'https://api.qishui.com/passport/hop2') {
        return {
          status: 302,
          url,
          headers: { location: 'https://api.qishui.com/passport/done' },
          setCookies: ['sessionid=SESSION_HOP2_VALID; Path=/; Expires=Tue, 15 Dec 2026 08:00:00 GMT; Secure'],
          body: '',
        };
      }
      if (url === 'https://api.qishui.com/passport/done') {
        return { status: 200, url, headers: {}, setCookies: [], body: 'ok' };
      }
      if (url.includes('/luna/pc/me?')) {
        return { status: 200, url, headers: {}, setCookies: [], body: JSON.stringify({ my_info: { id: 'u_99', nickname: '汽水乐迷', is_vip: true } }) };
      }
      if (url.includes('/luna/pc/me/playlist')) {
        return { status: 200, url, headers: {}, setCookies: [], body: JSON.stringify({ playlists: [{ id: 'pl_99', title: '我的汽水红心', count_tracks: 12 }] }) };
      }
      return { status: 200, url, headers: {}, setCookies: [], body: '{}' };
    });

    const plugin = loadPluginFactory('melune-qishui-music');
    await plugin.setup(harness.ctx);
    const panel = harness.getPanel();

    vi.useFakeTimers();
    await panel.onAction('startQr');
    await vi.advanceTimersByTimeAsync(2700);
    vi.useRealTimers();
    await new Promise((r) => setTimeout(r, 60));

    const hop1 = qsCalls.find((c) => c.url === 'https://api.qishui.com/passport/hop1');
    const hop2 = qsCalls.find((c) => c.url === 'https://api.qishui.com/passport/hop2');
    expect(hop1?.followRedirects).toBe(false);
    expect(hop2?.followRedirects).toBe(false);
    expect(String(hop2?.headers?.Cookie || '')).toContain('sid_tt=SID_TT_HOP1');

    const savedAuth = harness.store.get('qishui.auth.v1');
    expect(savedAuth?.cookie).toContain('sid_tt=SID_TT_HOP1');
    expect(savedAuth?.cookie).toContain('sessionid=SESSION_HOP2_VALID');
    expect(savedAuth?.cookie).not.toContain('Mon');
    expect(savedAuth?.nickname).toBe('汽水乐迷');
  });

  it('4. AudioSourcePriorityCard defaults collapsed with Apple disclosure toggle & PluginPanelRenderer supports editorial hero + collapsible qr-card', () => {
    const priorityCard = readApp('src/components/AudioSourcePriorityCard.vue');
    expect(priorityCard).toContain('const expanded = ref(false);');
    expect(priorityCard).toContain('data-audio-source-priority-toggle');
    expect(priorityCard).toContain('data-audio-source-priority-summary');
    expect(priorityCard).toContain('<SmoothCollapse :open="expanded">');

    const renderer = readApp('src/components/PluginPanelRenderer.vue');
    expect(renderer).toContain('data-plugin-editorial-hero');
    expect(renderer).toContain('data-plugin-profile-ribbon');
    expect(renderer).toContain('pr-banner-teal');
    expect(renderer).toContain("v-if=\"sub.type === 'qr-card'\"");
    expect(renderer).toContain('typeof item.rank === \'number\'');

    const echoHttp = readApp('src/native/echoHttp.ts');
    expect(echoHttp).toContain('(?:long|lp)\\.open\\.weixin\\.qq\\.com');
    expect(echoHttp).toContain('getSetCookie');
  });

  it('5. Android Car & Android TV ship multi-source search, driving scenes, hardware media keys, TV quick drawer & OLED poster screensaver with safe CSS', () => {
    const car = readApp('src/car/CarShell.vue');
    const carCss = readApp('src/car/car-cockpit.css');
    expect(car).toContain('data-car-status-bar');
    expect(car).toContain('data-car-scene-strip');
    expect(car).toContain('data-car-search-sources');
    expect(car).toContain('data-car-lyrics-size-toggle');
    expect(car).toContain('onCarHardwareKey');
    expect(carCss).not.toMatch(/oklch\(|oklab\(|color-mix\(|@layer|:where\(/);

    const tv = readApp('src/tv/TvShell.vue');
    const tvStage = readApp('src/tv/TvNowPlayingStage.vue');
    const tvCss = readApp('src/tv/tv-stage.css');
    expect(tv).toContain('data-tv-search-sources');
    expect(tv).toContain('data-tv-remote-connected');
    expect(tv).toContain('tvScreensaverChoices');
    expect(tvStage).toContain('data-tv-ktv-quick-drawer');
    expect(tvStage).toContain('data-tv-poster-screensaver');
    expect(tvStage).toContain('OLED_DRIFT_OFFSETS');
    expect(tvCss).not.toMatch(/oklch\(|oklab\(|color-mix\(|@layer|:where\(/);
  });

  it('6. Registry & app metadata align cleanly on v2.8.3-beta.6 (versionCode 80) and plugin versions 1.5.0 / 1.2.0 / 1.2.0', () => {
    const pkg = JSON.parse(readApp('package.json'));
    const tauri = JSON.parse(readApp('src-tauri/tauri.conf.json'));
    const gradle = readApp('android/app/build.gradle');
    const cargo = readApp('src-tauri/Cargo.toml');
    expect(pkg.version).toBe('2.8.3');
    expect(tauri.version).toBe('2.8.3');
    expect(gradle).toContain('versionCode 92');
    expect(gradle).toContain('versionName "2.8.3-miyin.2.6.3"');
    expect(cargo).toContain('version = "2.8.3"');

    if (fs.existsSync(PLUGINS_ROOT)) {
      const reg = JSON.parse(fs.readFileSync(path.join(PLUGINS_ROOT, 'melune-registry.json'), 'utf8'));
      const byId = new Map<string, any>(reg.plugins.map((p: any) => [p.id, p]));
      expect(byId.get('melune-netease-cloud')?.version).toBe('1.6.0');
      expect(byId.get('melune-qq-music')?.version).toBe('1.4.0');
      expect(byId.get('melune-qishui-music')?.version).toBe('1.3.0');
      for (const id of ['melune-netease-cloud', 'melune-qq-music', 'melune-qishui-music']) {
        expect(byId.get(id)?.name.length).toBeLessThanOrEqual(4);
      }
    }
  });
});
