// melune-qq-music v1.4.0 (melune-ext/v1)
// On-device QQ Music bridge plugin powered by official Android musicu.fcg CGI + In-App WebView Login:
// - Official In-App WebView Login (`ctx.auth.openWebLogin`) on y.qq.com (fallback alongside WeChat/QQ QR & SMS)
// - Protocol-verified QR Login (aligned with luren-dc/QQMusicApi):
//   * Precision-safe 64-bit str_musicid & camelCase encryptUin extraction (fixes WeChat login ID corruption!)
//   * WeChat QR: music.login.LoginServer/Login with Android comm + tmeLoginType=1
//   * QQ QR: check_sig (no-redirect) -> graph.qq.com/oauth2.0/authorize -> QQConnectLogin.LoginServer/QQLogin (tmeLoginType=2)
//   * Phone SMS Verification Login: SendPhoneAuthCode + Login (tmeLoginMethod=3, tmeLoginType=0)
//   * Real Profile, Avatar, VIP badge & Created/Liked/Collected/Private Playlists via Android CGI:
//     GetPlaylistByUin + GetHomepageHeader + vip_login_base + CgiGetPlaylistFavInfo + CgiGetDiss
// - Apple Music Editorial Poster-Wall & Playlist Cover Hero UI
// - Registers MELUNE main Search Bar provider & audio.resolver (FLAC/320K vkey + cross-source fallback)

module.exports = defineMelunePlugin({
  async setup(ctx) {
    const STORAGE_AUTH_KEY = 'qqm.auth.v1';
    const STORAGE_PREFS_KEY = 'qqm.prefs.v1';
    const STORAGE_SAVED_KEY = 'qqm.saved.v1';
    const STORAGE_DEVICE_KEY = 'qqm.device.v1';
    const QQ_UA =
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';
    const QQ_ANDROID_UA = 'QQMusic 20090008(android 14)';

    function randomHex(len) {
      const chars = '0123456789abcdef';
      let out = '';
      for (let i = 0; i < len; i += 1) out += chars[Math.floor(Math.random() * 16)];
      return out;
    }

    function randomUuid() {
      const h = randomHex(32);
      return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`;
    }

    let deviceProfile = await ctx.storage.get(STORAGE_DEVICE_KEY, null);
    if (!deviceProfile || !deviceProfile.guid || String(deviceProfile.guid).length < 16) {
      deviceProfile = { guid: randomHex(32), createdAt: Date.now() };
      await ctx.storage.set(STORAGE_DEVICE_KEY, deviceProfile);
    }

    const QQ_CHARTS = [
      { topId: 26, name: 'QQ 热歌榜', sub: '全站高热单曲', color: '#10b981', coverUrl: '' },
      { topId: 62, name: 'QQ 飙升榜', sub: '每日急速上升', color: '#0ea5e9', coverUrl: '' },
      { topId: 27, name: 'QQ 新歌榜', sub: '华语与全球首发', color: '#6366f1', coverUrl: '' },
      { topId: 4, name: '流行指数榜', sub: '实时热度风向', color: '#f59e0b', coverUrl: '' },
      { topId: 60, name: '抖音热歌榜', sub: '爆款热门旋律', color: '#ec4899', coverUrl: '' },
      { topId: 59, name: '香港地区榜', sub: '粤语人气新作', color: '#8b5cf6', coverUrl: '' },
    ];
    const HOT_KEYWORDS = ['周杰伦', '林俊杰', '陈奕迅', '王菲', '邓紫棋', '陶喆', '五月天', '粤语金曲'];

    let auth = await ctx.storage.get(STORAGE_AUTH_KEY, {
      uin: '',
      qqmusicKey: '',
      refreshKey: '',
      encryptUin: '',
      loginType: 0,
      rawCookie: '',
      nickname: '',
      avatar: '',
      vipLabel: '',
    });
    let savedPlaylists = await ctx.storage.get(STORAGE_SAVED_KEY, []);
    let prefs = await ctx.storage.get(STORAGE_PREFS_KEY, {
      enableAsAudioSource: true,
      level: 'flac', // 'standard' | '320' | 'flac'
    });

    let activeTab = 'browse'; // 'browse' | 'search' | 'connect' | 'settings'
    let chartCards = QQ_CHARTS.map((c) => ({ ...c }));
    let userPlaylists = [];
    let loadingUserPlaylists = false;
    let profileSyncError = '';
    let selectedPlaylist = null;
    let searchQuery = '';
    let searching = false;
    let searchResults = [];
    let linkInput = '';
    let parsingLink = false;
    let cookieInput = '';
    let phoneInput = '';
    let smsCodeInput = '';
    let smsStatusText = '';
    let smsSending = false;
    let smsSentAt = 0;
    let webLoginBusy = false;
    let qrState = { channel: 'wx', imageUrl: '', status: 'idle', statusText: '' };
    let qrPollGen = 0;
    let importing = { active: false, playlistName: '', done: 0, total: 0, matched: 0, statusText: '' };

    function stopQrPolling() {
      qrPollGen += 1;
    }

    function parseSetCookiesToMap(setCookies, existingMap) {
      const jar = existingMap instanceof Map ? new Map(existingMap) : new Map();
      const list = Array.isArray(setCookies) ? setCookies : setCookies ? [String(setCookies)] : [];
      for (const raw of list) {
        // Strictly take only the first name=value segment before ';' (NEVER split on ',' inside Expires!)
        const firstPart = String(raw || '').split(';')[0].trim();
        const eqIdx = firstPart.indexOf('=');
        if (eqIdx <= 0) continue;
        const name = firstPart.slice(0, eqIdx).trim();
        const val = firstPart.slice(eqIdx + 1).trim();
        if (!name || !val) continue;
        jar.set(name, val);
      }
      return jar;
    }

    function serializeCookieMap(jar) {
      return Array.from(jar.entries())
        .map(([k, v]) => `${k}=${v}`)
        .join('; ');
    }

    function extractCookieFromList(setCookies, name) {
      const jar = parseSetCookiesToMap(setCookies);
      if (jar.has(name)) return jar.get(name) || '';
      const lower = String(name || '').toLowerCase();
      for (const [k, v] of jar.entries()) {
        if (k.toLowerCase() === lower) return v;
      }
      return '';
    }

    function collectSetCookies(res) {
      const out = [];
      if (res && Array.isArray(res.setCookies)) out.push(...res.setCookies);
      if (res && res.headers) {
        const hdr = res.headers['set-cookie'] || res.headers['Set-Cookie'];
        if (hdr && out.length === 0) out.push(String(hdr));
      }
      return out;
    }

    function computePtqrToken(qrsig) {
      let e = 0;
      const s = String(qrsig || '');
      for (let i = 0; i < s.length; i += 1) {
        e += (e << 5) + s.charCodeAt(i);
      }
      return 2147483647 & e;
    }

    function computeGtk(pSkey) {
      let h = 5381;
      const s = String(pSkey || '');
      for (let i = 0; i < s.length; i += 1) {
        h += (h << 5) + s.charCodeAt(i);
      }
      return h & 0x7fffffff;
    }

    function inferLoginType(explicitType, musickey) {
      const n = Number(explicitType || 0);
      if (n === 1 || n === 2 || n === 6) return n;
      const key = String(musickey || '');
      if (key.startsWith('W_X')) return 1;
      if (key.startsWith('Q_H_L')) return 2;
      return n > 0 ? n : 2;
    }

    function normalizeHttpsUrl(rawUrl) {
      const clean = String(rawUrl || '').trim();
      if (!clean) return '';
      return clean.replace(/^http:\/\//i, 'https://');
    }

    function extractExactRawMusicId(rawBody) {
      const strMatch = /"str_musicid"\s*:\s*"(\d+)"/.exec(String(rawBody || ''));
      if (strMatch && strMatch[1]) return strMatch[1];
      const numMatch = /"musicid"\s*:\s*(\d{5,})/.exec(String(rawBody || ''));
      if (numMatch && numMatch[1]) return numMatch[1];
      return '';
    }

    function buildAndroidComm(extra = {}) {
      const hasAuth = Boolean(auth && auth.uin && auth.qqmusicKey);
      const uinStr = hasAuth ? String(auth.uin).trim() : '';
      const uidPart = uinStr || deviceProfile.guid;
      const comm = {
        ct: '11',
        cv: '20090008',
        v: '20090008',
        chid: '10003505',
        tmeAppID: 'qqmusic',
        traceid: `10002_${uidPart}_${Math.floor(Date.now() / 1000)}`,
        QIMEI36: '',
        OpenUDID: deviceProfile.guid,
        udid: deviceProfile.guid,
        os_ver: '14',
        phonetype: 'Pixel 8',
      };
      if (hasAuth) {
        comm.qq = uinStr;
        comm.authst = String(auth.qqmusicKey).trim();
        const lt = inferLoginType(auth.loginType, auth.qqmusicKey);
        if (lt > 0) comm.tmeLoginType = String(lt);
      }
      for (const [k, v] of Object.entries(extra || {})) {
        if (v === undefined || v === null || v === '') {
          delete comm[k];
        } else {
          comm[k] = String(v);
        }
      }
      return comm;
    }

    function buildAndroidLoginComm(extra = {}) {
      return buildAndroidComm({ qq: '', authst: '', tmeLoginType: '', ...extra });
    }

    async function musicuAndroidBatchPost(requestsMap, commExtra = {}) {
      const payload = {
        comm: buildAndroidComm(commExtra),
        ...requestsMap,
      };
      const headers = {
        'User-Agent': QQ_ANDROID_UA,
        'Content-Type': 'application/json',
      };
      if (auth && (auth.rawCookie || (auth.uin && auth.qqmusicKey))) {
        headers.Cookie =
          auth.rawCookie ||
          `uin=${auth.uin}; qqmusic_uin=${auth.uin}; qqmusic_key=${auth.qqmusicKey}; qm_keyst=${auth.qqmusicKey}; tmeLoginType=${inferLoginType(auth.loginType, auth.qqmusicKey)}`;
      }
      const res = await ctx.http.request({
        method: 'POST',
        url: 'https://u.y.qq.com/cgi-bin/musicu.fcg',
        headers,
        body: JSON.stringify(payload),
        connectTimeoutMs: 7000,
        readTimeoutMs: 12000,
      });
      try {
        return res && res.body ? JSON.parse(res.body) : null;
      } catch {
        return null;
      }
    }

    function describeQqLoginError(code, data) {
      const c = Number(code);
      const errMsg = String((data && (data.errMsg || data.msg || data.errmsg)) || '').trim();
      if (c === 1000 || c === 104401 || c === 104400) return `授权凭证无效或已过期 (${c})，请刷新二维码重新扫码`;
      if (c === 20261) return '登录参数校验未通过 (20261)，请重试或切换登录方式';
      if (c === 20271) return '短信验证码错误或已失效 (20271)，请核对后重试';
      if (c === 20272 || c === 20274) return `账号绑定状态异常 (${c})，请先在 QQ 音乐官方 App 确认账号绑定`;
      if (c === 20276) return '该手机号触发腾讯滑块安全验证 (20276)，建议使用上方微信或 QQ 扫码登录';
      if (c === 20277 || c === 20278 || c === 20450) return `账号当前受限 (${c})，暂无法通过此通道登录`;
      if (c === 20279) return '登录设备数已达上限 (20279)，请在 QQ 音乐官方 App 清理旧设备';
      if (c === 100001 || c === 104604) return `操作过于频繁 (${c})，请等待 1 分钟后再试`;
      return errMsg ? `QQ 音乐登录拒绝 (${c})：${errMsg}` : `QQ 音乐登录返回错误码 (${c})，请刷新重试或改用 Cookie`;
    }

    async function musicuAndroidLoginPost(moduleName, methodName, paramObj, commExtra = {}) {
      const payload = {
        comm: buildAndroidLoginComm(commExtra),
        req: {
          module: moduleName,
          method: methodName,
          param: paramObj || {},
        },
      };
      const res = await ctx.http.request({
        method: 'POST',
        url: 'https://u.y.qq.com/cgi-bin/musicu.fcg',
        headers: {
          'User-Agent': QQ_ANDROID_UA,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(payload),
        connectTimeoutMs: 7000,
        readTimeoutMs: 12000,
      });
      const rawBody = String((res && res.body) || '');
      let parsed = null;
      try {
        parsed = rawBody ? JSON.parse(rawBody) : null;
      } catch {
        parsed = null;
      }
      const reqNode = parsed && parsed.req;
      if (!reqNode || typeof reqNode !== 'object') {
        throw new Error(`QQ 音乐登录服务返回异常（HTTP ${res ? res.status : 0}），请检查网络后重试`);
      }
      const exactMusicId = extractExactRawMusicId(rawBody);
      if (exactMusicId && reqNode.data && typeof reqNode.data === 'object') {
        reqNode.data._exactMusicId = exactMusicId;
      }
      return reqNode;
    }

    async function finalizeQqLoginData(data, loginType) {
      // CRITICAL: Read str_musicid / raw-regex exact ID FIRST!
      // WeChat musicid is an unsigned 64-bit integer (> Number.MAX_SAFE_INTEGER), so JS JSON.parse corrupts data.musicid!
      const uin = String(
        (data && (data.str_musicid || data._exactMusicId || data.musicid || data.uin)) || '',
      )
        .replace(/\D/g, '')
        .trim();
      const musickey = String((data && (data.musickey || data.qqmusic_key || data.qm_keyst)) || '').trim();
      if (!uin || !musickey) {
        throw new Error('登录已响应但未返回完整 musickey，请刷新重试或改用 Cookie 兜底');
      }
      const effectiveLoginType = inferLoginType(
        (data && (data.loginType || data.login_type)) || loginType,
        musickey,
      );
      const refreshKey = String((data && (data.refresh_key || data.refreshKey)) || '').trim();
      // Upstream Tencent LoginServer returns camelCase `encryptUin` (NOT `encrypt_uin`)!
      const encryptUin = String((data && (data.encryptUin || data.encrypt_uin || data.euin)) || '').trim();
      const initialNick = String((data && (data.nick || data.nickname)) || '').trim();
      const initialAvatar = normalizeHttpsUrl(data && (data.headpic || data.avatar));
      const cookieParts = [
        `uin=${uin}`,
        `qqmusic_uin=${uin}`,
        `qqmusic_key=${musickey}`,
        `qm_keyst=${musickey}`,
        `tmeLoginType=${effectiveLoginType}`,
      ];
      if (encryptUin) cookieParts.push(`euin=${encryptUin}`);
      auth = {
        uin,
        qqmusicKey: musickey,
        refreshKey,
        encryptUin,
        loginType: effectiveLoginType,
        rawCookie: cookieParts.join('; '),
        nickname: initialNick || (effectiveLoginType === 1 ? '微信 QQ 音乐用户' : `QQ ${uin}`),
        avatar: initialAvatar,
        vipLabel: '',
      };
      await ctx.storage.set(STORAGE_AUTH_KEY, auth);
      stopQrPolling();
      qrState = { channel: effectiveLoginType === 2 ? 'qq' : 'wx', imageUrl: '', status: 'idle', statusText: '' };
      smsStatusText = '';
      smsCodeInput = '';
      profileSyncError = '';
      activeTab = 'browse';
      ctx.ui.haptic('success');
      ctx.ui.toast('QQ 音乐登录成功，正在同步昵称、绿钻与个人歌单…');
      await loadUserQqPlaylists(auth.uin);
      if (auth.nickname && auth.nickname !== '微信 QQ 音乐用户') {
        ctx.ui.toast(`已同步账号：${auth.nickname}${userPlaylists.length ? `（${userPlaylists.length} 个歌单）` : ''}`);
      }
      ctx.ui.refreshPanel();
    }

    async function exchangeQqMusicLoginCode(code, channel) {
      const isWx = channel === 'wx';
      const reqNode = isWx
        ? await musicuAndroidLoginPost(
            'music.login.LoginServer',
            'Login',
            { code: String(code), strAppid: 'wx48db31d50e334801' },
            { tmeLoginType: 1 },
          )
        : await musicuAndroidLoginPost(
            'QQConnectLogin.LoginServer',
            'QQLogin',
            { code: String(code) },
            { tmeLoginType: 2 },
          );
      if (Number(reqNode.code || 0) !== 0) {
        throw new Error(describeQqLoginError(reqNode.code, reqNode.data));
      }
      await finalizeQqLoginData(reqNode.data || {}, isWx ? 1 : 2);
    }

    async function sendQqPhoneAuthCode(rawPhone) {
      const cleanPhone = String(rawPhone ?? phoneInput).replace(/\D/g, '');
      phoneInput = cleanPhone;
      if (!/^1\d{10}$/.test(cleanPhone)) {
        smsStatusText = '请输入正确的 11 位中国大陆手机号';
        ctx.ui.toast(smsStatusText);
        ctx.ui.refreshPanel();
        return;
      }
      if (smsSending) return;
      smsSending = true;
      smsStatusText = '正在发送 QQ 音乐短信验证码…';
      ctx.ui.refreshPanel();
      try {
        const reqNode = await musicuAndroidLoginPost(
          'music.login.LoginServer',
          'SendPhoneAuthCode',
          { tmeAppid: 'qqmusic', areaCode: '86', phoneNo: cleanPhone },
          { tmeLoginMethod: 3 },
        );
        const code = Number(reqNode.code || 0);
        if (code === 0) {
          smsSentAt = Date.now();
          smsStatusText = `验证码已发送至 ${cleanPhone.slice(0, 3)}****${cleanPhone.slice(-4)}，请在下方输入后登录`;
          ctx.ui.haptic('success');
          ctx.ui.toast('短信验证码已发送');
        } else {
          smsStatusText = describeQqLoginError(code, reqNode.data);
          ctx.ui.toast(smsStatusText, 3600);
        }
      } catch (e) {
        smsStatusText = `发送失败：${(e && e.message) || '请检查网络连接'}`;
        ctx.ui.toast(smsStatusText);
      } finally {
        smsSending = false;
        ctx.ui.refreshPanel();
      }
    }

    async function loginWithQqPhoneCode(rawCode) {
      const cleanPhone = String(phoneInput || '').replace(/\D/g, '');
      const cleanCode = String(rawCode ?? smsCodeInput).replace(/\D/g, '');
      smsCodeInput = cleanCode;
      if (!/^1\d{10}$/.test(cleanPhone)) {
        ctx.ui.toast('请先在上方填写 11 位手机号并获取验证码');
        return;
      }
      if (cleanCode.length < 4) {
        ctx.ui.toast('请输入短信收到的数字验证码');
        return;
      }
      smsStatusText = '正在验证短信验证码并同步凭证…';
      ctx.ui.refreshPanel();
      try {
        const reqNode = await musicuAndroidLoginPost(
          'music.login.LoginServer',
          'Login',
          { phoneNo: cleanPhone, code: cleanCode, loginMode: 1 },
          { tmeLoginMethod: 3, tmeLoginType: 0 },
        );
        if (Number(reqNode.code || 0) !== 0) {
          throw new Error(describeQqLoginError(reqNode.code, reqNode.data));
        }
        await finalizeQqLoginData(reqNode.data || {}, 0);
      } catch (e) {
        smsStatusText = (e && e.message) || '手机验证码登录失败，请重试';
        ctx.ui.toast(smsStatusText, 3600);
        ctx.ui.refreshPanel();
      }
    }

    async function startQqWebLogin() {
      if (!ctx.auth || typeof ctx.auth.openWebLogin !== 'function') {
        ctx.ui.toast('请先更新弥音客户端至 v2.8.3-beta.6 以上，即可使用官方网页安全登录', 3600);
        return;
      }
      if (webLoginBusy) return;
      stopQrPolling();
      webLoginBusy = true;
      qrState = { channel: 'wx', imageUrl: '', status: 'waiting', statusText: '正在打开 QQ 音乐官方网页登录窗口…' };
      ctx.ui.refreshPanel();
      try {
        const res = await ctx.auth.openWebLogin({
          url: 'https://y.qq.com/',
          title: 'QQ 音乐官方网页登录',
          cookieUrls: [
            'https://y.qq.com/',
            'https://u.y.qq.com/',
            'https://c.y.qq.com/',
            'https://qq.com/',
          ],
          requiredCookieGroups: [
            ['qqmusic_key', 'uin'],
            ['qm_keyst', 'uin'],
            ['qqmusic_key', 'qqmusic_uin'],
            ['qm_keyst', 'qqmusic_uin'],
            ['qqmusic_key', 'wxuin'],
            ['qm_keyst', 'wxuin'],
          ],
          userAgent: QQ_UA,
          clearExistingCookies: true,
        });
        if (!res || !res.ok) {
          if (res && res.cancelled) {
            qrState = { channel: 'wx', imageUrl: '', status: 'idle', statusText: '' };
          } else {
            qrState = {
              channel: 'wx',
              imageUrl: '',
              status: 'error',
              statusText: (res && res.error) || '网页登录未完成，请重试',
            };
            ctx.ui.toast(qrState.statusText, 3200);
          }
          ctx.ui.refreshPanel();
          return;
        }
        const rawCookie = String(res.cookie || '').trim();
        const ck = res.cookies || {};
        const rawUin = String(ck.qqmusic_uin || ck.wxuin || ck.uin || ck.p_uin || '').replace(/^o/i, '').replace(/\D/g, '');
        const rawKey = String(ck.qqmusic_key || ck.qm_keyst || '').trim();
        const rawEuin = String(ck.euin || ck.encryptUin || '').trim();
        if (!rawUin || !rawKey) {
          throw new Error('已关闭登录窗口但未采集到完整 qqmusic_key / uin，请重试');
        }
        const effectiveLoginType = inferLoginType(Number(ck.tmeLoginType || 0), rawKey);
        profileSyncError = '';
        auth = {
          uin: rawUin,
          qqmusicKey: rawKey,
          refreshKey: '',
          encryptUin: rawEuin,
          loginType: effectiveLoginType,
          rawCookie,
          nickname: effectiveLoginType === 1 ? '微信 QQ 音乐用户' : `QQ ${rawUin}`,
          avatar: '',
          vipLabel: '',
        };
        await ctx.storage.set(STORAGE_AUTH_KEY, auth);
        qrState = { channel: effectiveLoginType === 2 ? 'qq' : 'wx', imageUrl: '', status: 'idle', statusText: '' };
        activeTab = 'browse';
        ctx.ui.haptic('success');
        ctx.ui.toast('QQ 音乐官方网页登录成功，正在同步昵称、绿钻与个人歌单…');
        await loadUserQqPlaylists(auth.uin);
        if (auth.nickname && auth.nickname !== '微信 QQ 音乐用户') {
          ctx.ui.toast(`已同步账号：${auth.nickname}${userPlaylists.length ? `（${userPlaylists.length} 个歌单）` : ''}`);
        }
      } catch (e) {
        qrState = {
          channel: 'wx',
          imageUrl: '',
          status: 'error',
          statusText: `官方网页登录失败：${(e && e.message) || '请重试'}`,
        };
        ctx.ui.toast(qrState.statusText, 3400);
      } finally {
        webLoginBusy = false;
        ctx.ui.refreshPanel();
      }
    }

    async function startWxQrLogin() {
      stopQrPolling();
      const myGen = qrPollGen;
      qrState = { channel: 'wx', imageUrl: '', status: 'waiting', statusText: '正在向微信开放平台申请登录二维码…' };
      ctx.ui.refreshPanel();
      try {
        const pageRes = await ctx.http.request({
          method: 'GET',
          url: 'https://open.weixin.qq.com/connect/qrconnect?appid=wx48db31d50e334801&redirect_uri=https%3A%2F%2Fy.qq.com%2Fportal%2Fwx_redirect.html%3Flogin_type%3D2%26surl%3Dhttps%253A%252F%252Fy.qq.com%252F&response_type=code&scope=snsapi_login&state=STATE&href=https%3A%2F%2Fy.qq.com%2Fmediastyle%2Fmusic_v17%2Fsrc%2Fcss%2Fpopup_wechat.css#wechat_redirect',
          headers: { 'User-Agent': QQ_UA, Referer: 'https://y.qq.com/' },
          connectTimeoutMs: 7000,
          readTimeoutMs: 12000,
        });
        const uuidMatch = /\/connect\/qrcode\/([a-zA-Z0-9_-]+)/.exec(String((pageRes && pageRes.body) || ''));
        if (!uuidMatch || !uuidMatch[1]) throw new Error('未能提取微信扫码 UUID');
        const uuid = uuidMatch[1];
        const imgRes = await ctx.http.request({
          method: 'GET',
          url: `https://open.weixin.qq.com/connect/qrcode/${uuid}`,
          headers: { 'User-Agent': QQ_UA, Referer: 'https://open.weixin.qq.com/' },
          responseType: 'base64',
          connectTimeoutMs: 7000,
          readTimeoutMs: 12000,
        });
        const b64 = String((imgRes && imgRes.body) || '').trim();
        const mime = b64.startsWith('iVBOR') ? 'image/png' : 'image/jpeg';
        const imageUrl = b64.length > 80 ? `data:${mime};base64,${b64}` : `https://open.weixin.qq.com/connect/qrcode/${uuid}`;
        if (myGen !== qrPollGen) return;
        qrState = { channel: 'wx', imageUrl, status: 'waiting', statusText: '请使用微信扫一扫授权登录 QQ 音乐' };
        ctx.ui.refreshPanel();

        // Serial long-poll loop (prevents overlapping requests)
        void (async () => {
          let lastCode = '';
          for (let round = 0; round < 45; round += 1) {
            if (myGen !== qrPollGen) return;
            try {
              const lpUrl = `https://lp.open.weixin.qq.com/connect/l/qrconnect?uuid=${encodeURIComponent(uuid)}&_=${Date.now()}${lastCode ? `&last=${lastCode}` : ''}`;
              const lpRes = await ctx.http.request({
                method: 'GET',
                url: lpUrl,
                headers: { 'User-Agent': QQ_UA, Referer: 'https://open.weixin.qq.com/' },
                connectTimeoutMs: 7000,
                readTimeoutMs: 22000,
                callTimeoutMs: 25000,
              });
              if (myGen !== qrPollGen) return;
              const body = String((lpRes && lpRes.body) || '');
              const errMatch = /window\.wx_errcode\s*=\s*(\d+)/.exec(body);
              const codeMatch = /window\.wx_code\s*=\s*['"]([^'"]*)['"]/.exec(body);
              const errCode = errMatch ? Number(errMatch[1]) : 408;
              if (errCode === 405 && codeMatch && codeMatch[1]) {
                qrState = { ...qrState, status: 'scanned', statusText: '微信授权成功，正在换取 QQ 音乐登录态…' };
                ctx.ui.refreshPanel();
                try {
                  await exchangeQqMusicLoginCode(codeMatch[1], 'wx');
                } catch (exErr) {
                  if (myGen === qrPollGen) {
                    qrState = {
                      ...qrState,
                      status: 'error',
                      statusText: (exErr && exErr.message) || '换取 QQ 音乐凭证失败，请刷新重试',
                    };
                    ctx.ui.toast(qrState.statusText, 3600);
                    ctx.ui.refreshPanel();
                  }
                }
                return;
              }
              if (errCode === 404) {
                lastCode = '404';
                qrState = { ...qrState, status: 'scanned', statusText: '已扫码，请在微信上点击「确认登录」' };
                ctx.ui.refreshPanel();
                continue;
              }
              if (errCode === 402 || errCode === 403) {
                qrState = { ...qrState, status: 'expired', statusText: errCode === 403 ? '已取消授权，请重新生成二维码' : '二维码已过期，请点击刷新' };
                ctx.ui.refreshPanel();
                return;
              }
            } catch {
              await new Promise((r) => setTimeout(r, 1500));
            }
          }
          if (myGen === qrPollGen) {
            qrState = { ...qrState, status: 'expired', statusText: '扫码超时，请点击刷新二维码' };
            ctx.ui.refreshPanel();
          }
        })();
      } catch (e) {
        if (myGen !== qrPollGen) return;
        qrState = { channel: 'wx', imageUrl: '', status: 'error', statusText: `微信二维码生成失败：${(e && e.message) || '请稍后重试'}` };
        ctx.ui.refreshPanel();
      }
    }

    async function authorizeQqQrFromCallback(redirectUrl) {
      const sigxMatch = /[?&]ptsigx=([^&]+)/.exec(redirectUrl);
      const uinMatch = /[?&]uin=([^&]+)/.exec(redirectUrl);
      const checkSigUrl =
        sigxMatch && uinMatch
          ? `https://ssl.ptlogin2.graph.qq.com/check_sig?uin=${encodeURIComponent(uinMatch[1])}` +
            `&pttype=1&service=ptqrlogin&nodirect=0&ptsigx=${encodeURIComponent(sigxMatch[1])}` +
            `&s_url=${encodeURIComponent('https://graph.qq.com/oauth2.0/login_jump')}` +
            `&ptlang=2052&ptredirect=100&aid=716027609&daid=383&j_later=0&low_login_hour=0&regmaster=0` +
            `&pt_login_type=3&pt_aid=0&pt_aaid=16&pt_light=0&pt_3rd_aid=100497308`
          : redirectUrl;

      const jRes = await ctx.http.request({
        method: 'GET',
        url: checkSigUrl,
        headers: { 'User-Agent': QQ_UA, Referer: 'https://xui.ptlogin2.qq.com/' },
        followRedirects: false,
        connectTimeoutMs: 7000,
        readTimeoutMs: 12000,
      });
      const cookieJar = parseSetCookiesToMap(collectSetCookies(jRes));
      const pSkey = cookieJar.get('p_skey') || '';
      if (!pSkey) {
        throw new Error('QQ 互联 check_sig 未返回 p_skey，建议刷新二维码或切换微信扫码');
      }
      const gtk = computeGtk(pSkey);
      const authParams = new URLSearchParams();
      authParams.set('response_type', 'code');
      authParams.set('client_id', '100497308');
      authParams.set('redirect_uri', 'https://y.qq.com/portal/wx_redirect.html?login_type=1&surl=https://y.qq.com/');
      authParams.set('scope', 'get_user_info,get_app_friends');
      authParams.set('state', 'state');
      authParams.set('switch', '');
      authParams.set('from_ptlogin', '1');
      authParams.set('src', '1');
      authParams.set('update_auth', '1');
      authParams.set('openapi', '1010_1030');
      authParams.set('g_tk', String(gtk));
      authParams.set('auth_time', String(Math.floor(Date.now() / 1000) * 1000));
      authParams.set('ui', randomUuid());
      const oauthRes = await ctx.http.request({
        method: 'POST',
        url: 'https://graph.qq.com/oauth2.0/authorize',
        headers: {
          'User-Agent': QQ_UA,
          Referer: 'https://graph.qq.com/oauth2.0/show',
          'Content-Type': 'application/x-www-form-urlencoded',
          Cookie: serializeCookieMap(cookieJar),
        },
        body: authParams.toString(),
        followRedirects: false,
        connectTimeoutMs: 7000,
        readTimeoutMs: 12000,
      });
      const loc = String(
        (oauthRes && oauthRes.headers && (oauthRes.headers.location || oauthRes.headers.Location)) ||
          (oauthRes && oauthRes.url) ||
          '',
      );
      const codeM = /[?&]code=([^&#\s]+)/.exec(loc);
      if (!codeM || !codeM[1]) {
        throw new Error('QQ 互联授权回调未返回 code，请重新扫码或改用微信 / 手机号登录');
      }
      await exchangeQqMusicLoginCode(codeM[1], 'qq');
    }

    async function startQqQrLogin() {
      stopQrPolling();
      const myGen = qrPollGen;
      qrState = { channel: 'qq', imageUrl: '', status: 'waiting', statusText: '正在向 QQ 互联申请登录二维码…' };
      ctx.ui.refreshPanel();
      try {
        const showRes = await ctx.http.request({
          method: 'GET',
          url: `https://ssl.ptlogin2.qq.com/ptqrshow?appid=716027609&e=2&l=M&s=3&d=72&v=4&t=${Math.random()}&daid=383&pt_3rd_aid=100497308`,
          headers: { 'User-Agent': QQ_UA, Referer: 'https://xui.ptlogin2.qq.com/' },
          responseType: 'base64',
          connectTimeoutMs: 7000,
          readTimeoutMs: 12000,
        });
        const qrsig = extractCookieFromList(collectSetCookies(showRes), 'qrsig');
        const b64 = String((showRes && showRes.body) || '').trim();
        if (!qrsig || b64.length < 80) throw new Error('未能获取 QQ 登录二维码或 qrsig');
        const ptqrtoken = computePtqrToken(qrsig);
        if (myGen !== qrPollGen) return;
        qrState = {
          channel: 'qq',
          imageUrl: `data:image/png;base64,${b64}`,
          status: 'waiting',
          statusText: '请使用手机 QQ 扫一扫授权登录 QQ 音乐',
        };
        ctx.ui.refreshPanel();

        void (async () => {
          for (let round = 0; round < 70; round += 1) {
            await new Promise((r) => setTimeout(r, 2200));
            if (myGen !== qrPollGen) return;
            try {
              const pollUrl = `https://ssl.ptlogin2.qq.com/ptqrlogin?u1=https%3A%2F%2Fgraph.qq.com%2Foauth2.0%2Flogin_jump&ptqrtoken=${ptqrtoken}&ptredirect=0&h=1&t=1&g=1&from_ui=1&ptlang=2052&action=0-0-${Date.now()}&js_ver=20102616&js_type=1&login_sig=&pt_uistyle=40&aid=716027609&daid=383&pt_3rd_aid=100497308&has_onekey=1`;
              const pRes = await ctx.http.request({
                method: 'GET',
                url: pollUrl,
                headers: { 'User-Agent': QQ_UA, Referer: 'https://xui.ptlogin2.qq.com/', Cookie: `qrsig=${qrsig}` },
                connectTimeoutMs: 6000,
                readTimeoutMs: 10000,
              });
              if (myGen !== qrPollGen) return;
              const txt = String((pRes && pRes.body) || '');
              const cb = /ptuiCB\('([^']*)','([^']*)','([^']*)','([^']*)','([^']*)'/.exec(txt);
              if (!cb) continue;
              const code = cb[1];
              const redirectUrl = cb[3];
              if (code === '67') {
                qrState = { ...qrState, status: 'scanned', statusText: '已扫码，请在手机 QQ 上点击「确认授权」' };
                ctx.ui.refreshPanel();
                continue;
              }
              if (code === '65' || code === '68') {
                qrState = {
                  ...qrState,
                  status: 'expired',
                  statusText: code === '68' ? '已拒绝 QQ 授权，请重新生成二维码' : 'QQ 二维码已过期，请点击刷新',
                };
                ctx.ui.refreshPanel();
                return;
              }
              if (code === '0' && redirectUrl) {
                qrState = { ...qrState, status: 'scanned', statusText: 'QQ 授权通过，正在换取 QQ 音乐凭证…' };
                ctx.ui.refreshPanel();
                try {
                  await authorizeQqQrFromCallback(redirectUrl);
                } catch (exErr) {
                  if (myGen === qrPollGen) {
                    qrState = {
                      ...qrState,
                      status: 'error',
                      statusText: (exErr && exErr.message) || 'QQ 登录换票失败，请刷新重试',
                    };
                    ctx.ui.toast(qrState.statusText, 3600);
                    ctx.ui.refreshPanel();
                  }
                }
                return;
              }
            } catch {
              // retry transient poll error
            }
          }
          if (myGen === qrPollGen) {
            qrState = { ...qrState, status: 'expired', statusText: '扫码超时，请点击刷新二维码' };
            ctx.ui.refreshPanel();
          }
        })();
      } catch (e) {
        if (myGen !== qrPollGen) return;
        qrState = { channel: 'qq', imageUrl: '', status: 'error', statusText: `QQ 二维码生成失败：${(e && e.message) || '请稍后重试'}` };
        ctx.ui.refreshPanel();
      }
    }

    async function resolveKugouUrlViaHost(bridgedSong, quality) {
      if (!bridgedSong || !bridgedSong.hash || !ctx.kugou || typeof ctx.kugou.getSongUrl !== 'function') return null;
      const res = await ctx.kugou.getSongUrl(bridgedSong.hash, quality || '320', {
        albumId: bridgedSong.albumId,
        albumAudioId: bridgedSong.mixSongId,
      }).catch(() => null);
      const body = res && res.body;
      const urls = [];
      if (body && Array.isArray(body.url)) urls.push(...body.url);
      else if (body && typeof body.url === 'string') urls.push(body.url);
      if (body && body.data && Array.isArray(body.data.url)) urls.push(...body.data.url);
      else if (body && body.data && typeof body.data.url === 'string') urls.push(body.data.url);
      const first = urls.find((u) => typeof u === 'string' && /^https?:\/\//i.test(u));
      if (!first) return null;
      return {
        url: first,
        quality: /\.flac(?:\?|$)/i.test(first) ? 'flac' : quality || '320',
      };
    }

    function buildQqHeaders(extra = {}) {
      const headers = {
        'User-Agent': QQ_UA,
        Referer: 'https://y.qq.com/',
        Origin: 'https://y.qq.com',
        ...extra,
      };
      if (auth && (auth.rawCookie || (auth.uin && auth.qqmusicKey))) {
        headers.Cookie =
          auth.rawCookie || `uin=${auth.uin}; qqmusic_key=${auth.qqmusicKey}; qm_keyst=${auth.qqmusicKey}`;
      }
      return headers;
    }

    async function musicuPost(bodyObj) {
      const comm = {
        ct: 19,
        cv: 1859,
        uin: auth && auth.uin ? String(auth.uin) : '0',
        ...(auth && auth.qqmusicKey ? { authst: auth.qqmusicKey } : {}),
      };
      const res = await ctx.http.request({
        method: 'POST',
        url: 'https://u.y.qq.com/cgi-bin/musicu.fcg',
        headers: buildQqHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ comm, ...bodyObj }),
        connectTimeoutMs: 7000,
        readTimeoutMs: 12000,
      });
      try {
        return res && res.body ? JSON.parse(res.body) : null;
      } catch {
        return null;
      }
    }

    function albumMidToCover(albumMid) {
      const m = String(albumMid || '').trim();
      return m ? `https://y.gtimg.cn/music/photo_new/T002R300x300M000${m}.jpg` : '';
    }

    function normalizeQqSong(raw) {
      if (!raw) return null;
      const mid = String(raw.mid || raw.songmid || '').trim();
      const title = String(raw.title || raw.name || raw.songname || '').trim();
      if (!mid || !title) return null;
      const singers = Array.isArray(raw.singer)
        ? raw.singer.map((s) => String((s && (s.name || s.title)) || '').trim()).filter(Boolean)
        : [];
      const albumMid = String((raw.album && (raw.album.mid || raw.album.pmid)) || raw.albummid || '').trim();
      const albumName = String((raw.album && (raw.album.name || raw.album.title)) || raw.albumname || '').trim();
      const mediaMid = String((raw.file && raw.file.media_mid) || raw.strMediaMid || mid).trim();
      return {
        qqMid: mid,
        mediaMid,
        title,
        artist: singers.join(' / ') || '未知歌手',
        album: albumName,
        coverUrl: albumMidToCover(albumMid),
        duration: Math.max(0, Math.round(Number(raw.interval || 0))),
      };
    }

    async function hydrateChartCovers() {
      try {
        const reqBody = {};
        for (const c of chartCards) {
          reqBody[`top_${c.topId}`] = {
            module: 'musicToplist.ToplistInfoServer',
            method: 'GetDetail',
            param: { topId: c.topId, offset: 0, num: 1, period: '' },
          };
        }
        const json = await musicuPost(reqBody);
        if (!json) return;
        chartCards = chartCards.map((c) => {
          const info = json[`top_${c.topId}`] && json[`top_${c.topId}`].data && json[`top_${c.topId}`].data.data;
          const cover = info && (info.frontPicUrl || info.mbFrontLogoUrl || info.headPicUrl);
          return cover
            ? {
                ...c,
                coverUrl: String(cover).replace(/^http:\/\//i, 'https://'),
                sub: String((info && info.updateTime) || c.sub),
              }
            : c;
        });
        ctx.ui.refreshPanel();
      } catch {
        // non-fatal
      }
    }

    async function openQqTopChart(topId, fallbackName) {
      const card = chartCards.find((c) => c.topId === Number(topId));
      selectedPlaylist = {
        id: `top_${topId}`,
        name: fallbackName || (card && card.name) || 'QQ 音乐榜单',
        coverUrl: (card && card.coverUrl) || '',
        isChart: true,
        tracks: [],
        loading: true,
      };
      activeTab = 'browse';
      ctx.ui.refreshPanel();
      try {
        const json = await musicuPost({
          detail: {
            module: 'musicToplist.ToplistInfoServer',
            method: 'GetDetail',
            param: { topId: Number(topId), offset: 0, num: 80, period: '' },
          },
        });
        const data = json && json.detail && json.detail.data;
        const list = (data && Array.isArray(data.songInfoList) && data.songInfoList) || [];
        const tracks = list.map(normalizeQqSong).filter(Boolean);
        if (selectedPlaylist && selectedPlaylist.id === `top_${topId}`) {
          selectedPlaylist = {
            ...selectedPlaylist,
            name: (data && data.data && data.data.title) || selectedPlaylist.name,
            tracks,
            loading: false,
          };
        }
      } catch {
        ctx.ui.toast('加载 QQ 音乐榜单失败，请稍后重试');
        if (selectedPlaylist && selectedPlaylist.id === `top_${topId}`) {
          selectedPlaylist = { ...selectedPlaylist, loading: false };
        }
      } finally {
        ctx.ui.refreshPanel();
      }
    }

    async function fetchQqPlaylistById(disstid, options = {}) {
      const numTid = Number(String(disstid || '').replace(/\D/g, '') || 0);
      const numDirId = Number(options.dirId || 0);
      const fallbackName = String(options.fallbackName || 'QQ 音乐歌单');
      const fallbackCover = normalizeHttpsUrl(options.fallbackCover || '');

      // Primary: Official Android CGI music.srfDissInfo.DissInfo/CgiGetDiss
      // Supports private playlists, WeChat logins, AND "我喜欢" (dirid=201)!
      try {
        const baseParam = {
          disstid: numDirId === 201 && !numTid ? 0 : numTid,
          dirid: numDirId,
          tag: 1,
          song_begin: 0,
          song_num: 150,
          userinfo: 1,
          orderlist: 1,
          onlysong: 0,
          ...(auth && auth.encryptUin ? { enc_host_uin: auth.encryptUin } : {}),
        };
        const firstJson = await musicuAndroidBatchPost({
          diss: {
            module: 'music.srfDissInfo.DissInfo',
            method: 'CgiGetDiss',
            param: baseParam,
          },
        });
        const dissNode = firstJson && firstJson.diss;
        const dissData = dissNode && Number(dissNode.code || 0) === 0 ? dissNode.data : null;
        if (dissData && (Array.isArray(dissData.songlist) || dissData.dirinfo)) {
          const dirinfo = dissData.dirinfo || {};
          const rawSongs = Array.isArray(dissData.songlist) ? [...dissData.songlist] : [];
          const totalSongNum = Number(dissData.total_song_num || rawSongs.length || 0);
          if (totalSongNum > rawSongs.length && rawSongs.length >= 150) {
            const page2Json = await musicuAndroidBatchPost({
              diss: {
                module: 'music.srfDissInfo.DissInfo',
                method: 'CgiGetDiss',
                param: { ...baseParam, song_begin: rawSongs.length, song_num: 150, userinfo: 0, tag: 0 },
              },
            }).catch(() => null);
            const more = page2Json && page2Json.diss && page2Json.diss.data && page2Json.diss.data.songlist;
            if (Array.isArray(more) && more.length) rawSongs.push(...more);
          }
          const tracks = rawSongs.map(normalizeQqSong).filter(Boolean);
          const resolvedId = String(dirinfo.id || dirinfo.tid || disstid || (numDirId ? `dir_${numDirId}` : ''));
          return {
            id: resolvedId,
            tid: Number(dirinfo.id || dirinfo.tid || numTid || 0),
            dirId: Number(dirinfo.dirid || dirinfo.dirId || numDirId || 0),
            name: String(dirinfo.title || dirinfo.dissname || dirinfo.dirName || fallbackName),
            coverUrl: normalizeHttpsUrl(dirinfo.picurl || dirinfo.picUrl || dirinfo.logo || fallbackCover),
            tracks,
          };
        }
      } catch {
        // fall through to legacy public web endpoint
      }

      if (!numTid) {
        throw new Error('无法读取该 QQ 音乐歌单，请确认已登录有效账号');
      }
      const url = `https://c.y.qq.com/qzone/fcg-bin/fcg_ucc_getcdinfo_byids_cp.fcg?type=1&json=1&utf8=1&onlysong=0&disstid=${encodeURIComponent(numTid)}&format=json&inCharset=utf8&outCharset=utf-8`;
      const res = await ctx.http.request({
        method: 'GET',
        url,
        headers: buildQqHeaders(),
        connectTimeoutMs: 7000,
        readTimeoutMs: 12000,
      });
      const json = res && res.body ? JSON.parse(res.body) : null;
      const cd = json && Array.isArray(json.cdlist) ? json.cdlist[0] : null;
      if (!cd) throw new Error('无法读取该 QQ 音乐歌单，请确认链接正确且歌单公开');
      const tracks = (Array.isArray(cd.songlist) ? cd.songlist : []).map(normalizeQqSong).filter(Boolean);
      return {
        id: String(cd.disstid || numTid),
        tid: numTid,
        dirId: numDirId,
        name: String(cd.dissname || fallbackName),
        coverUrl: normalizeHttpsUrl(cd.logo || fallbackCover),
        tracks,
      };
    }

    async function openQqPlaylist(disstid, fallbackName, extra = {}) {
      const keyId = String(disstid || (extra.dirId ? `dir_${extra.dirId}` : ''));
      selectedPlaylist = {
        id: keyId,
        tid: Number(extra.tid || String(disstid || '').replace(/\D/g, '') || 0),
        dirId: Number(extra.dirId || 0),
        name: fallbackName || 'QQ 音乐歌单',
        coverUrl: normalizeHttpsUrl(extra.coverUrl || ''),
        tracks: [],
        loading: true,
      };
      activeTab = 'browse';
      ctx.ui.refreshPanel();
      try {
        const res = await fetchQqPlaylistById(extra.tid || disstid, {
          dirId: extra.dirId,
          fallbackName,
          fallbackCover: extra.coverUrl,
        });
        if (selectedPlaylist && selectedPlaylist.id === keyId) {
          selectedPlaylist = { ...res, id: keyId, loading: false };
        }
        // Save non-personal public playlists to recent pinned list for instant re-open
        if (res.tid > 0 && !extra.dirId) {
          const nextSaved = [
            { id: String(res.tid), tid: res.tid, dirId: 0, name: res.name, coverUrl: res.coverUrl, trackCount: res.tracks.length },
            ...savedPlaylists.filter((p) => String(p.id) !== String(res.tid)),
          ].slice(0, 12);
          savedPlaylists = nextSaved;
          await ctx.storage.set(STORAGE_SAVED_KEY, nextSaved);
        }
      } catch (e) {
        ctx.ui.toast(`加载歌单失败：${(e && e.message) || '请检查网络'}`);
        if (selectedPlaylist && selectedPlaylist.id === keyId) {
          selectedPlaylist = { ...selectedPlaylist, loading: false };
        }
      } finally {
        ctx.ui.refreshPanel();
      }
    }

    function formatQqVipLabel(vipData) {
      if (!vipData || typeof vipData !== 'object') return '';
      const id = vipData.identity && typeof vipData.identity === 'object' ? vipData.identity : {};
      const level = Number(id.level || 0);
      const lvlSuffix = level > 0 ? ` Lv.${level}` : '';
      if (Number(vipData.svip || 0) > 0) return `超级会员${lvlSuffix}`;
      if (Number(id.HugeVip || id.huge_vip || 0) > 0) return `豪华绿钻${lvlSuffix}`;
      if (Number(id.vip || 0) > 0) return `绿钻 VIP${lvlSuffix}`;
      return '';
    }

    function mapCreatedPlaylistItem(raw) {
      if (!raw || typeof raw !== 'object') return null;
      if (raw.invalid === true) return null;
      const dirId = Number(raw.dirId ?? raw.dirid ?? 0);
      const tid = Number(raw.tid ?? raw.id ?? raw.dissid ?? 0);
      const dirShow = raw.dirShow === undefined ? 1 : Number(raw.dirShow);
      if (dirShow === 0 && dirId !== 201) return null;
      if (!tid && dirId !== 201) return null;
      const name = String(raw.dirName || raw.title || raw.dissname || raw.name || (dirId === 201 ? '我喜欢' : '自建歌单')).trim();
      const coverUrl = normalizeHttpsUrl(raw.bigpicUrl || raw.picUrl || raw.picurl || raw.albumPicUrl || raw.logo || '');
      const trackCount = Math.max(0, Number(raw.songNum ?? raw.songnum ?? raw.song_cnt ?? 0) || 0);
      return {
        id: tid ? String(tid) : `dir_${dirId}`,
        tid,
        dirId,
        name,
        coverUrl,
        trackCount,
        badge: dirId === 201 ? '红心' : '自建',
      };
    }

    function mapFavPlaylistItem(raw) {
      if (!raw || typeof raw !== 'object') return null;
      const tid = Number(raw.tid ?? raw.id ?? raw.dissid ?? 0);
      if (!tid) return null;
      const name = String(raw.title || raw.dirName || raw.dissname || raw.name || '收藏歌单').trim();
      const coverUrl = normalizeHttpsUrl(raw.picUrl || raw.picurl || raw.albumPicUrl || raw.logo || '');
      const trackCount = Math.max(0, Number(raw.songNum ?? raw.songnum ?? raw.song_cnt ?? 0) || 0);
      return {
        id: String(tid),
        tid,
        dirId: 0,
        name,
        coverUrl,
        trackCount,
        badge: '收藏',
      };
    }

    async function loadUserQqPlaylists(targetUinOverride) {
      const targetUin = String(targetUinOverride || (auth && auth.uin) || '').replace(/\D/g, '');
      if (!targetUin) return false;
      loadingUserPlaylists = true;
      profileSyncError = '';
      ctx.ui.refreshPanel();
      try {
        const batchReq = {
          req_created: {
            module: 'music.musicasset.PlaylistBaseRead',
            method: 'GetPlaylistByUin',
            param: { uin: targetUin },
          },
        };
        if (auth && auth.qqmusicKey) {
          batchReq.req_vip = {
            module: 'VipLogin.VipLoginInter',
            method: 'vip_login_base',
            param: {},
          };
        }
        let knownEuin = String((auth && auth.encryptUin) || '').trim();
        if (knownEuin) {
          batchReq.req_home = {
            module: 'music.UnifiedHomepage.UnifiedHomepageSrv',
            method: 'GetHomepageHeader',
            param: { uin: knownEuin, IsQueryTabDetail: 1 },
          };
          batchReq.req_fav = {
            module: 'music.musicasset.PlaylistFavRead',
            method: 'CgiGetPlaylistFavInfo',
            param: { uin: knownEuin, offset: 0, size: 50 },
          };
        }

        const json = await musicuAndroidBatchPost(batchReq);
        const createdNode = json && json.req_created;
        const createdRaw =
          createdNode && Number(createdNode.code || 0) === 0 && createdNode.data && Array.isArray(createdNode.data.v_playlist)
            ? createdNode.data.v_playlist
            : [];
        const createdMapped = createdRaw.map(mapCreatedPlaylistItem).filter(Boolean);
        // Pin "我喜欢" (dirId === 201) to the very front
        createdMapped.sort((a, b) => (a.dirId === 201 ? -1 : b.dirId === 201 ? 1 : 0));

        let nextNick = String((auth && auth.nickname) || '').trim();
        let nextAvatar = normalizeHttpsUrl((auth && auth.avatar) || '');
        let nextVipLabel = String((auth && auth.vipLabel) || '').trim();

        const vipNode = json && json.req_vip;
        if (vipNode && Number(vipNode.code || 0) === 0 && vipNode.data) {
          nextVipLabel = formatQqVipLabel(vipNode.data);
        }

        // Check nick/avatar on any created playlist item first
        for (const item of createdRaw) {
          if (item && item.nick && (!nextNick || /^QQ\s+\d+$|^微信\s*QQ/.test(nextNick))) {
            nextNick = String(item.nick).trim();
          }
          if (item && item.avatar && !nextAvatar) {
            nextAvatar = normalizeHttpsUrl(item.avatar);
          }
        }

        let favRaw =
          json && json.req_fav && Number(json.req_fav.code || 0) === 0 && json.req_fav.data && Array.isArray(json.req_fav.data.v_list)
            ? json.req_fav.data.v_list
            : [];
        let homeBase =
          json && json.req_home && Number(json.req_home.code || 0) === 0 && json.req_home.data && json.req_home.data.Info
            ? json.req_home.data.Info.BaseInfo
            : null;

        // If encryptUin was missing (e.g. legacy v1.2.0 or Cookie login), recover it from CgiGetDiss creator!
        if (!knownEuin && (createdMapped.length > 0 || auth.qqmusicKey)) {
          const probe = createdMapped[0] || { tid: 0, dirId: 201 };
          const dissProbe = await musicuAndroidBatchPost({
            diss: {
              module: 'music.srfDissInfo.DissInfo',
              method: 'CgiGetDiss',
              param: {
                disstid: probe.dirId === 201 && !probe.tid ? 0 : probe.tid,
                dirid: probe.dirId,
                tag: 1,
                song_begin: 0,
                song_num: 1,
                userinfo: 1,
                orderlist: 0,
              },
            },
          }).catch(() => null);
          const creator = dissProbe && dissProbe.diss && dissProbe.diss.data && dissProbe.diss.data.dirinfo && dissProbe.diss.data.dirinfo.creator;
          if (creator) {
            if (creator.encrypt_uin) knownEuin = String(creator.encrypt_uin).trim();
            if (creator.nick) nextNick = String(creator.nick).trim();
            if (creator.headurl) nextAvatar = normalizeHttpsUrl(creator.headurl);
          }
          if (knownEuin) {
            const followUp = await musicuAndroidBatchPost({
              req_home: {
                module: 'music.UnifiedHomepage.UnifiedHomepageSrv',
                method: 'GetHomepageHeader',
                param: { uin: knownEuin, IsQueryTabDetail: 1 },
              },
              req_fav: {
                module: 'music.musicasset.PlaylistFavRead',
                method: 'CgiGetPlaylistFavInfo',
                param: { uin: knownEuin, offset: 0, size: 50 },
              },
            }).catch(() => null);
            if (followUp && followUp.req_home && Number(followUp.req_home.code || 0) === 0 && followUp.req_home.data && followUp.req_home.data.Info) {
              homeBase = followUp.req_home.data.Info.BaseInfo;
            }
            if (followUp && followUp.req_fav && Number(followUp.req_fav.code || 0) === 0 && followUp.req_fav.data && Array.isArray(followUp.req_fav.data.v_list)) {
              favRaw = followUp.req_fav.data.v_list;
            }
          }
        }

        if (homeBase) {
          if (homeBase.Name) nextNick = String(homeBase.Name).trim();
          const bestAv = normalizeHttpsUrl(homeBase.BigAvatar || homeBase.Avatar || '');
          if (bestAv) nextAvatar = bestAv;
          if (homeBase.EncryptedUin && !knownEuin) knownEuin = String(homeBase.EncryptedUin).trim();
        }

        const seenIds = new Set(createdMapped.map((p) => p.id));
        const favMapped = favRaw.map(mapFavPlaylistItem).filter((p) => p && !seenIds.has(p.id));
        const merged = [...createdMapped, ...favMapped];
        userPlaylists = merged;

        if (auth && auth.uin) {
          const updatedCookie =
            knownEuin && auth.rawCookie && !/(?:^|[;\s])euin=/i.test(auth.rawCookie)
              ? `${auth.rawCookie}; euin=${knownEuin}`
              : auth.rawCookie;
          auth = {
            ...auth,
            encryptUin: knownEuin || auth.encryptUin || '',
            nickname: nextNick || auth.nickname || `QQ ${targetUin}`,
            avatar: nextAvatar || auth.avatar || '',
            vipLabel: nextVipLabel,
            rawCookie: updatedCookie,
          };
          await ctx.storage.set(STORAGE_AUTH_KEY, auth);
        }

        if (merged.length === 0) {
          const isLikelyLegacyCorruptedWxId =
            targetUin.length >= 16 && !knownEuin && (!createdNode || Number(createdNode.code || 0) !== 0 || createdRaw.length === 0);
          if (isLikelyLegacyCorruptedWxId) {
            profileSyncError =
              '检测到旧版微信登录存在 64 位账号精度丢失，请点击下方「退出并重新扫码」一次即可立即恢复真实昵称、头像与全部个人歌单。';
          } else if (createdNode && Number(createdNode.code || 0) !== 0) {
            profileSyncError = `QQ 音乐歌单服务返回错误码 (${createdNode.code})，登录凭证可能已过期，建议重新扫码登录。`;
          }
        }

        return merged.length > 0 || Boolean(homeBase && homeBase.Name);
      } catch (e) {
        profileSyncError = `同步 QQ 音乐资料与歌单失败：${(e && e.message) || '请检查网络连接后点击刷新'}`;
        return false;
      } finally {
        loadingUserPlaylists = false;
        ctx.ui.refreshPanel();
      }
    }

    async function resolveQqTrackUrl(qqMid, mediaMid, quality) {
      const mMid = mediaMid || qqMid;
      const tiers = [];
      if (auth && auth.qqmusicKey && (quality === 'high' || quality === 'flac' || prefs.level === 'flac')) {
        tiers.push({ filename: `F000${mMid}.flac`, q: 'flac' });
      }
      if (auth && auth.qqmusicKey && (quality === '320' || prefs.level === '320' || prefs.level === 'flac')) {
        tiers.push({ filename: `M800${mMid}.mp3`, q: '320' });
      }
      tiers.push({ filename: `M500${mMid}.mp3`, q: '128' });

      for (const tier of tiers) {
        try {
          const vkeyReq = {
            req_0: {
              module: 'vkey.GetVkeyServer',
              method: 'CgiGetVkey',
              param: {
                guid: deviceProfile.guid || '7823415620',
                songmid: [qqMid],
                songtype: [0],
                filename: [tier.filename],
                uin: auth && auth.uin ? String(auth.uin) : '0',
                loginflag: 1,
                platform: '20',
              },
            },
          };
          const json =
            auth && auth.qqmusicKey
              ? await musicuAndroidBatchPost(vkeyReq)
              : await musicuPost(vkeyReq);
          const data = json && json.req_0 && json.req_0.data;
          const info = data && Array.isArray(data.midurlinfo) ? data.midurlinfo[0] : null;
          const purl = String((info && info.purl) || '').trim();
          const sip = (data && Array.isArray(data.sip) && data.sip.find((s) => /^https?:\/\//i.test(s))) || 'https://ws.stream.qqmusic.qq.com/';
          if (purl) {
            const fullUrl = `${sip.replace(/^http:\/\//i, 'https://')}${purl}`;
            return {
              url: fullUrl,
              quality: tier.q,
              sourceTag: auth && auth.qqmusicKey ? 'QQ音乐账号源' : 'QQ音乐直连',
            };
          }
        } catch {
          // try lower tier
        }
      }
      return null;
    }

    function normalizeCmp(s) {
      return String(s || '')
        .toLowerCase()
        .replace(/[（(【\[].*?[）)\]】]/g, '')
        .replace(/[^0-9a-zA-Z\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]+/g, '')
        .trim();
    }

    async function matchToKugouSong(track) {
      const primaryArtist = String(track.artist || '').split(/[/、&,，]+/)[0] || '';
      const kw = `${track.title} ${primaryArtist}`.trim();
      if (!kw) return null;
      const { songs } = await ctx.kugou.searchSongs(kw, 1, 8);
      if (!Array.isArray(songs) || !songs.length) return null;
      const targetTitle = normalizeCmp(track.title);
      const targetArtist = normalizeCmp(primaryArtist);
      let best = null;
      let bestScore = 0;
      for (const cand of songs) {
        if (!cand || !cand.hash) continue;
        const ct = normalizeCmp(cand.title);
        const ca = normalizeCmp(cand.artist);
        let score = 0;
        if (ct === targetTitle) score += 0.6;
        else if (ct.includes(targetTitle) || targetTitle.includes(ct)) score += 0.42;
        if (targetArtist && (ca.includes(targetArtist) || targetArtist.includes(ca))) score += 0.3;
        if (track.duration > 0 && cand.duration > 0 && Math.abs(track.duration - cand.duration) <= 8) score += 0.1;
        if (!cand.isGray) score += 0.05;
        if (score > bestScore) {
          bestScore = score;
          best = cand;
        }
      }
      return bestScore >= 0.62 ? best : null;
    }

    async function playQqTrackList(tracks, startIndex) {
      if (!tracks || !tracks.length) return;
      if (!ctx.player || typeof ctx.player.playTracks !== 'function') {
        ctx.ui.toast('当前版本不支持插件直播，请升级弥音客户端');
        return;
      }
      const safeIdx = Math.max(0, Math.min(tracks.length - 1, Number(startIndex) || 0));
      const target = tracks[safeIdx];
      let firstUrl = '';
      try {
        const direct = await resolveQqTrackUrl(target.qqMid, target.mediaMid, prefs.level);
        if (direct && direct.url) firstUrl = direct.url;
      } catch {
        // fallback to audio.resolver / KuGou bridge
      }
      const queueSongs = tracks.map((t, idx) => ({
        id: `qqm_${t.qqMid}`,
        hash: '',
        title: t.title,
        artist: t.artist,
        album: t.album,
        coverUrl: t.coverUrl,
        duration: t.duration,
        ...(idx === safeIdx && firstUrl ? { resolvedUrl: firstUrl } : {}),
      }));
      await ctx.player.playTracks(queueSongs, safeIdx);
      ctx.ui.haptic('light');
    }

    async function runSearch(keyword) {
      const kw = String(keyword ?? searchQuery).trim();
      searchQuery = kw;
      if (!kw) {
        searchResults = [];
        ctx.ui.refreshPanel();
        return;
      }
      searching = true;
      ctx.ui.refreshPanel();
      try {
        const json = await musicuPost({
          req: {
            module: 'music.search.SearchCgiService',
            method: 'DoSearchForQQMusicDesktop',
            param: { query: kw, page_num: 1, num_per_page: 30, search_type: 0 },
          },
        });
        const list = (json && json.req && json.req.data && json.req.data.body && json.req.data.body.song && json.req.data.body.song.list) || [];
        searchResults = list.map(normalizeQqSong).filter(Boolean);
      } catch {
        searchResults = [];
        ctx.ui.toast('搜索 QQ 音乐失败，请稍后重试');
      } finally {
        searching = false;
        ctx.ui.refreshPanel();
      }
    }

    async function handleQqLinkSubmit(rawValue) {
      const initial = String(rawValue || '').trim();
      if (!initial) {
        ctx.ui.toast('请粘贴 QQ 音乐歌单分享链接或纯数字歌单 ID');
        return;
      }
      parsingLink = true;
      ctx.ui.refreshPanel();
      try {
        let text = initial;
        const shortUrl = /https?:\/\/(?:c6?\.y\.qq\.com|i\.y\.qq\.com|y\.qq\.com)\/[^\s"'<>]+/i.exec(initial);
        if (shortUrl && !/playlist\/\d+|id=\d+|disstid=\d+/i.test(shortUrl[0])) {
          try {
            const r = await ctx.http.request({
              method: 'GET',
              url: shortUrl[0],
              headers: buildQqHeaders(),
              connectTimeoutMs: 6000,
              readTimeoutMs: 8000,
            });
            text = `${initial} ${(r && r.finalUrl) || ''} ${(r && r.headers && (r.headers.location || r.headers.Location)) || ''} ${String((r && r.body) || '').slice(0, 2000)}`;
          } catch {
            // keep initial
          }
        }

        const plMatch =
          /(?:playlist\/|disstid=|[?&]id=)(\d{6,})/i.exec(text) ||
          /^\s*(\d{8,})\s*$/.exec(text);
        if (plMatch && plMatch[1]) {
          linkInput = '';
          await openQqPlaylist(plMatch[1], 'QQ 音乐分享歌单');
          return;
        }
        ctx.ui.toast('未识别到 QQ 音乐歌单 ID，请在 QQ 音乐点「分享 → 复制链接」后粘贴');
      } finally {
        parsingLink = false;
        ctx.ui.refreshPanel();
      }
    }

    async function importSelectedPlaylist() {
      if (!selectedPlaylist || !selectedPlaylist.tracks.length) return;
      if (importing.active) {
        ctx.ui.toast('已有歌单正在导入中，请稍候');
        return;
      }
      const tracks = selectedPlaylist.tracks;
      const name = selectedPlaylist.name || 'QQ 音乐歌单';
      importing = { active: true, playlistName: name, done: 0, total: tracks.length, matched: 0, statusText: '4 并发匹配弥音曲库…' };
      ctx.ui.refreshPanel();
      try {
        const results = new Array(tracks.length).fill(null);
        let cursor = 0;
        let finished = 0;
        let matchedCount = 0;
        const runWorker = async () => {
          while (true) {
            const idx = cursor;
            cursor += 1;
            if (idx >= tracks.length) break;
            const hit = await matchToKugouSong(tracks[idx]).catch(() => null);
            results[idx] = hit;
            finished += 1;
            if (hit) matchedCount += 1;
            importing.done = finished;
            importing.matched = matchedCount;
            if (finished % 4 === 0 || finished === tracks.length) {
              importing.statusText = `4 并发匹配 ${finished}/${tracks.length}（命中 ${matchedCount} 首）`;
              ctx.ui.refreshPanel();
            }
          }
        };
        await Promise.all(Array.from({ length: Math.min(4, tracks.length) }, () => runWorker()));
        const matchedSongs = results.filter(Boolean);
        if (!matchedSongs.length) throw new Error('未能匹配到酷狗曲库曲目，请检查弥音登录态');
        const created = await ctx.kugou.createPlaylist(name, false);
        const listId = created && (created.listId || created.id);
        if (!listId) throw new Error('创建云端歌单失败，请先登录弥音酷狗账号');
        for (let i = 0; i < matchedSongs.length; i += 30) {
          await ctx.kugou.addTracksToPlaylist(listId, matchedSongs.slice(i, i + 30));
        }
        await ctx.kugou.refreshPlaylists();
        ctx.ui.haptic('success');
        ctx.ui.toast(`已导入「${name}」：写入 ${matchedSongs.length}/${tracks.length} 首`, 3500);
      } catch (e) {
        ctx.ui.toast(`导入失败：${(e && e.message) || '未知错误'}`, 3500);
      } finally {
        importing = { active: false, playlistName: '', done: 0, total: 0, matched: 0, statusText: '' };
        ctx.ui.refreshPanel();
      }
    }

    async function searchQqCandidates(song) {
      const primaryArtist = String(song.artist || '').split(/[/、&,，]+/)[0] || '';
      const kw = `${song.title} ${primaryArtist}`.trim();
      if (!kw) return [];
      const json = await musicuPost({
        req: {
          module: 'music.search.SearchCgiService',
          method: 'DoSearchForQQMusicDesktop',
          param: { query: kw, page_num: 1, num_per_page: 6, search_type: 0 },
        },
      });
      const list = (json && json.req && json.req.data && json.req.data.body && json.req.data.body.song && json.req.data.body.song.list) || [];
      const targetT = normalizeCmp(song.title);
      const targetA = normalizeCmp(primaryArtist);
      const out = [];
      for (const raw of list) {
        const norm = normalizeQqSong(raw);
        if (!norm) continue;
        const ct = normalizeCmp(norm.title);
        const ca = normalizeCmp(norm.artist);
        let score = 0;
        if (ct === targetT) score += 0.55;
        else if (ct.includes(targetT) || targetT.includes(ct)) score += 0.38;
        else continue;
        if (targetA && (ca.includes(targetA) || targetA.includes(ca))) score += 0.35;
        else if (targetA) continue;
        if (song.duration > 0 && norm.duration > 0 && Math.abs(song.duration - norm.duration) <= 10) score += 0.1;
        out.push({
          id: `external:qqmusic:${norm.qqMid}`,
          channel: 'external',
          channelLabel: auth.qqmusicKey ? 'QQ音乐登录源' : 'QQ音乐直连',
          provider: 'custom',
          sourcePlatform: 'qqmusic',
          externalId: `${norm.qqMid}::${norm.mediaMid}`,
          title: norm.title,
          artist: norm.artist,
          album: norm.album,
          duration: norm.duration,
          quality: prefs.level === 'flac' ? 'flac' : '320',
          score: Math.min(1, Number(score.toFixed(3))),
        });
      }
      return out.sort((a, b) => b.score - a.score).slice(0, 3);
    }

    ctx.registerAudioResolver({
      id: 'melune-qq-music',
      label: 'QQ 音乐扩展源',
      async searchCandidates(song) {
        if (!prefs.enableAsAudioSource) return [];
        const rawId = String((song && song.id) || '');
        if (rawId.startsWith('qqm_')) {
          const mid = rawId.slice(4);
          return [
            {
              id: `external:qqmusic:${mid}`,
              channel: 'external',
              channelLabel: auth.qqmusicKey ? 'QQ音乐登录源' : 'QQ音乐直连',
              provider: 'custom',
              sourcePlatform: 'qqmusic',
              externalId: `${mid}::${mid}`,
              title: song.title || '',
              artist: song.artist || '',
              album: song.album || '',
              duration: song.duration || 0,
              quality: prefs.level === 'flac' ? 'flac' : '320',
              score: 1,
            },
          ];
        }
        return searchQqCandidates(song).catch(() => []);
      },
      async resolveCandidate(cand, quality) {
        if (!cand || cand.sourcePlatform !== 'qqmusic' || !cand.externalId) return null;
        const [qqMid, mediaMid] = String(cand.externalId).split('::');
        return resolveQqTrackUrl(qqMid, mediaMid || qqMid, quality);
      },
      async resolveFallback(song, quality) {
        const rawId = String((song && song.id) || '');
        if (rawId.startsWith('qqm_')) {
          const mid = rawId.slice(4);
          const direct = await resolveQqTrackUrl(mid, mid, quality).catch(() => null);
          if (direct && direct.url) return direct;
          // Seamless KuGou bridge when user plays a VIP QQ track without QQ login
          const bridged = await matchToKugouSong(song).catch(() => null);
          const bridgedStream = await resolveKugouUrlViaHost(bridged, quality);
          if (bridgedStream && bridgedStream.url) {
            return { ...bridgedStream, sourceTag: 'QQ歌单 · 弥音桥接' };
          }
          return null;
        }
        if (!prefs.enableAsAudioSource) return null;
        const cands = await searchQqCandidates(song).catch(() => []);
        for (const c of cands.slice(0, 2)) {
          const [qqMid, mediaMid] = String(c.externalId).split('::');
          const resolved = await resolveQqTrackUrl(qqMid, mediaMid || qqMid, quality);
          if (resolved && resolved.url) return resolved;
        }
        return null;
      },
    });

    if (typeof ctx.registerSearchProvider === 'function') {
      ctx.registerSearchProvider({
        id: 'melune-qq-music',
        label: 'QQ音乐',
        badge: 'QQ',
        async search(query, page = 1, pageSize = 30) {
          const kw = String(query || '').trim();
          if (!kw) return { songs: [], total: 0 };
          const json = await musicuPost({
            req: {
              module: 'music.search.SearchCgiService',
              method: 'DoSearchForQQMusicDesktop',
              param: {
                query: kw,
                page_num: Math.max(1, Number(page) || 1),
                num_per_page: Math.max(1, Math.min(50, Number(pageSize) || 30)),
                search_type: 0,
              },
            },
          });
          const rawList = (json && json.req && json.req.data && json.req.data.body && json.req.data.body.song && json.req.data.body.song.list) || [];
          const total = Number((json && json.req && json.req.data && json.req.data.meta && json.req.data.meta.sum) || rawList.length) || 0;
          const songs = rawList
            .map(normalizeQqSong)
            .filter(Boolean)
            .map((t) => ({
              id: `qqm_${t.qqMid}`,
              hash: '',
              title: t.title,
              artist: t.artist,
              album: t.album || '',
              coverUrl: t.coverUrl || '',
              duration: t.duration || 0,
              sourcePluginId: 'melune-qq-music',
              sourceTag: 'QQ音乐',
            }));
          return { songs, total };
        },
      });
    }

    void hydrateChartCovers();
    if (auth && auth.uin) void loadUserQqPlaylists(auth.uin);

    ctx.registerPanel({
      getBadge() {
        if (importing.active) return { text: `导入 ${importing.done}/${importing.total}`, tone: 'accent' };
        if (auth && auth.qqmusicKey) return { text: auth.nickname || '已登录', tone: 'success' };
        return { text: '免登录可用', tone: 'muted' };
      },

      render() {
        const loggedIn = Boolean(auth && auth.uin && auth.qqmusicKey);

        const sections = [
          {
            blocks: [
              {
                type: 'segmented',
                id: 'qqmTab',
                value: activeTab,
                action: 'switchTab',
                options: [
                  { id: 'browse', label: '发现与歌单' },
                  { id: 'search', label: '搜索' },
                  { id: 'connect', label: loggedIn ? '账号' : '扫码/链接' },
                  { id: 'settings', label: '设置' },
                ],
              },
            ],
          },
        ];

        if (importing.active) {
          sections.push({
            blocks: [
              {
                type: 'progress',
                label: `正在导入「${importing.playlistName}」`,
                current: importing.done,
                total: Math.max(1, importing.total),
                detail: importing.statusText,
              },
            ],
          });
        }

        if (activeTab === 'browse') {
          if (selectedPlaylist) {
            const heroCover =
              selectedPlaylist.coverUrl ||
              (selectedPlaylist.tracks[0] && selectedPlaylist.tracks[0].coverUrl) ||
              '';
            sections.push({
              blocks: [
                {
                  type: 'compact-header',
                  title: selectedPlaylist.name,
                  subtitle: selectedPlaylist.loading
                    ? '正在读取 QQ 音乐曲目…'
                    : `共 ${selectedPlaylist.tracks.length} 首 · 点单曲即刻试听`,
                  coverUrl: heroCover,
                  tone: 'emerald',
                  badge: selectedPlaylist.isChart ? 'QQ 官方榜单' : 'QQ 歌单',
                  backAction: { label: '返回', action: 'closePlaylist' },
                  primaryAction: {
                    label: '播放全部',
                    action: 'playPlaylistAt',
                    payload: { index: 0 },
                    loading: selectedPlaylist.loading,
                  },
                  secondaryAction: {
                    label: '导入弥音',
                    action: 'importSelected',
                    disabled: selectedPlaylist.loading || !selectedPlaylist.tracks.length,
                  },
                },
                {
                  type: 'track-list',
                  emptyText: selectedPlaylist.loading ? '正在拉取歌单曲目…' : '暂无可显示曲目',
                  items: selectedPlaylist.tracks.slice(0, 300).map((t, idx) => ({
                    id: t.qqMid,
                    rank: selectedPlaylist.isChart ? idx + 1 : undefined,
                    title: t.title,
                    artist: [t.artist, t.album].filter(Boolean).join(' · '),
                    coverUrl: t.coverUrl,
                    badge: `${Math.floor(t.duration / 60)}:${String(t.duration % 60).padStart(2, '0')}`,
                    badgeTone: 'muted',
                    action: 'playPlaylistAt',
                    payload: { index: idx },
                  })),
                },
              ],
            });
          } else {
            sections.push({
              blocks: [
                loggedIn
                  ? {
                      type: 'hero-banner',
                      compact: true,
                      tone: 'emerald',
                      avatarUrl: auth.avatar || undefined,
                      title: auth.nickname || `QQ ${auth.uin}`,
                      badge: auth.vipLabel || '已登录',
                      subtitle: `已同步 ${userPlaylists.length} 个歌单 · 支持无损 vkey 播流`,
                      primaryAction: { label: '刷新', action: 'refreshUserPlaylists', loading: loadingUserPlaylists },
                      secondaryAction: { label: '账号', action: 'switchTab', payload: { value: 'connect' } },
                    }
                  : {
                      type: 'hero-banner',
                      compact: true,
                      tone: 'emerald',
                      title: 'QQ 音乐音源已就绪',
                      badge: '免登录直听',
                      subtitle: '扫码或手机验证码登录可解锁个人红心歌单与绿钻音质',
                      primaryAction: { label: '去登录', action: 'switchTab', payload: { value: 'connect' } },
                    },
                ...(loggedIn && profileSyncError
                  ? [
                      { type: 'notice', text: profileSyncError, tone: 'warning' },
                      {
                        type: 'button-row',
                        buttons: [
                          { id: 'qqReloginFix', label: '退出并重新扫码', action: 'reloginQr', variant: 'primary' },
                          { id: 'qqRetrySync', label: '重试同步', action: 'refreshUserPlaylists', variant: 'secondary' },
                        ],
                      },
                    ]
                  : []),
              ],
            });

            if (userPlaylists.length) {
              sections.push({
                blocks: [
                  {
                    type: 'compact-header',
                    title: `${auth.nickname || '我的'} QQ 歌单`,
                    subtitle: `共 ${userPlaylists.length} 个歌单（红心 / 自建 / 收藏）`,
                    primaryAction: { label: '刷新', action: 'refreshUserPlaylists', loading: loadingUserPlaylists },
                  },
                  {
                    type: 'media-grid',
                    columns: 3,
                    items: userPlaylists.slice(0, 24).map((pl) => ({
                      id: pl.id,
                      title: pl.name,
                      subtitle: pl.trackCount ? `${pl.trackCount} 首` : 'QQ 歌单',
                      badge: pl.badge,
                      coverUrl: pl.coverUrl,
                      placeholderColor: '#10b981',
                      action: 'openPlaylist',
                      payload: { id: pl.id, tid: pl.tid, dirId: pl.dirId, name: pl.name, coverUrl: pl.coverUrl },
                    })),
                  },
                ],
              });
            }

            if (savedPlaylists.length) {
              sections.push({
                blocks: [
                  { type: 'compact-header', title: '最近打开的 QQ 歌单', subtitle: '支持直接展开收听或导入弥音' },
                  {
                    type: 'media-grid',
                    columns: 3,
                    items: savedPlaylists.slice(0, 6).map((pl) => ({
                      id: pl.id,
                      title: pl.name,
                      subtitle: `${pl.trackCount} 首`,
                      coverUrl: pl.coverUrl,
                      placeholderColor: '#10b981',
                      action: 'openPlaylist',
                      payload: { id: pl.id, name: pl.name },
                    })),
                  },
                ],
              });
            }

            sections.push({
              blocks: [
                {
                  type: 'compact-header',
                  title: 'QQ 音乐官方排行榜',
                  subtitle: '纯本地直连 musicu.fcg · 免登录即刻探索',
                  secondaryAction: { label: '粘贴链接', action: 'switchTab', payload: { value: 'connect' } },
                },
                {
                  type: 'media-grid',
                  columns: 3,
                  items: chartCards.map((c) => ({
                    id: String(c.topId),
                    title: c.name,
                    subtitle: c.sub,
                    badge: '榜单',
                    coverUrl: c.coverUrl,
                    placeholderColor: c.color,
                    action: 'openTopChart',
                    payload: { topId: c.topId, name: c.name },
                  })),
                },
              ],
            });
          }
        } else if (activeTab === 'search') {
          sections.push({
            blocks: [
              {
                type: 'search-bar',
                id: 'qqSearch',
                placeholder: '搜索 QQ 音乐歌曲、歌手或专辑…',
                value: searchQuery,
                action: 'search',
                clearAction: 'clearSearch',
                submitLabel: searching ? '搜索中' : '搜索',
              },
              {
                type: 'filter-chips',
                items: HOT_KEYWORDS.map((kw) => ({
                  id: `qqkw-${kw}`,
                  label: kw,
                  active: searchQuery === kw,
                  action: 'search',
                  payload: { value: kw },
                })),
              },
              {
                type: 'track-list',
                title: searchResults.length ? `搜索结果（${searchResults.length}）` : undefined,
                emptyText: searching ? '正在搜索 QQ 音乐曲库…' : searchQuery ? '未找到匹配曲目' : '输入关键词或点选热词开始搜歌',
                items: searchResults.map((t, idx) => ({
                  id: t.qqMid,
                  title: t.title,
                  artist: [t.artist, t.album].filter(Boolean).join(' · '),
                  coverUrl: t.coverUrl,
                  badge: `${Math.floor(t.duration / 60)}:${String(t.duration % 60).padStart(2, '0')}`,
                  badgeTone: 'muted',
                  action: 'playSearchAt',
                  payload: { index: idx },
                })),
              },
            ],
          });
        } else if (activeTab === 'connect') {
          if (loggedIn) {
            sections.push({
              blocks: [
                {
                  type: 'hero-banner',
                  tone: 'emerald',
                  avatarUrl: auth.avatar || undefined,
                  title: auth.nickname || `QQ ${auth.uin}`,
                  subtitle: `${auth.loginType === 1 ? '微信授权' : 'QQ 授权'} · ID ${auth.uin} · 已绑定 QQ 音乐安卓 CGI 凭证`,
                  badge: auth.vipLabel || '已登录',
                  stats: [
                    { label: '已同步歌单', value: String(userPlaylists.length) },
                    { label: '首选音质', value: prefs.level === 'flac' ? 'FLAC' : prefs.level === '320' ? '320K' : '标准' },
                  ],
                  primaryAction: { label: '查看我的歌单', action: 'switchTab', payload: { value: 'browse' } },
                  secondaryAction: { label: '退出登录', action: 'logout' },
                },
              ],
            });
          } else {
            sections.push({
              blocks: [
                {
                  type: 'hero-banner',
                  compact: true,
                  tone: 'emerald',
                  title: '连接 QQ 音乐账号',
                  subtitle: '推荐微信扫码或 QQ 扫码；也支持手机验证码与免登录链接直读',
                  badge: '三通道登录',
                },
                ...(qrState.imageUrl
                  ? [
                      {
                        type: 'qr-card',
                        id: 'qqQrLoginCard',
                        value: '',
                        imageUrl: qrState.imageUrl,
                        title: qrState.channel === 'wx' ? '微信扫码登录 QQ 音乐' : '手机 QQ 扫码登录 QQ 音乐',
                        statusText: qrState.statusText,
                        subtitle:
                          qrState.channel === 'wx'
                            ? '打开微信扫一扫完成授权，自动同步个人歌单与直连音源。'
                            : '打开手机 QQ 扫一扫确认授权，自动换取 QQ 音乐凭证。',
                        actionLabel: '刷新二维码',
                        action: qrState.channel === 'wx' ? 'startWxQr' : 'startQqQr',
                      },
                    ]
                  : qrState.statusText
                    ? [{ type: 'notice', text: qrState.statusText, tone: qrState.status === 'error' ? 'warning' : 'info' }]
                    : []),
                {
                  type: 'button-row',
                  buttons: [
                    { id: 'qqStartWxQr', label: '微信扫码', action: 'startWxQr', variant: 'primary' },
                    { id: 'qqStartQqQr', label: 'QQ 扫码', action: 'startQqQr', variant: 'secondary' },
                    {
                      id: 'qqWebLogin',
                      label: webLoginBusy ? '已打开…' : '网页登录',
                      action: 'startWebLogin',
                      variant: 'secondary',
                    },
                  ],
                },
              ],
            });
          }

          sections.push({
            blocks: [
              {
                type: 'text-input',
                id: 'qqLinkInput',
                label: '免登录直读：粘贴 QQ 音乐歌单链接或 ID',
                placeholder: 'https://y.qq.com/n/ryqq/playlist/... 或纯数字 ID',
                value: linkInput,
                action: 'openLink',
                submitLabel: parsingLink ? '解析中…' : '立即读取',
                clearable: true,
              },
            ],
          });

          sections.push({
            blocks: [
              ...(!loggedIn
                ? [
                    {
                      type: 'collapsible',
                      id: 'qqPhoneSmsFold',
                      title: '手机号验证码登录（免切 App 扫码）',
                      badge: '短信直登',
                      defaultOpen: Boolean(smsStatusText || smsSentAt > 0),
                      blocks: [
                        {
                          type: 'text-input',
                          id: 'qqPhoneInput',
                          label: '中国大陆手机号（+86）',
                          placeholder: '输入 11 位手机号，点右侧获取短信验证码',
                          value: phoneInput,
                          action: 'sendPhoneCode',
                          submitLabel: smsSending ? '发送中…' : '获取验证码',
                          clearable: true,
                        },
                        ...(smsStatusText
                          ? [
                              {
                                type: 'notice',
                                text: smsStatusText,
                                tone: /失败|错误|受限|滑块|20276/.test(smsStatusText) ? 'warning' : 'info',
                              },
                            ]
                          : []),
                        {
                          type: 'text-input',
                          id: 'qqSmsCodeInput',
                          label: '输入 6 位短信验证码',
                          placeholder: '输入收到的短信验证码',
                          value: smsCodeInput,
                          action: 'loginWithPhoneCode',
                          submitLabel: '验证码登录',
                          clearable: true,
                        },
                      ],
                    },
                  ]
                : []),
              {
                type: 'collapsible',
                id: 'qqCookieFold',
                title: loggedIn ? '更新 QQ 音乐 Cookie 凭证' : '备选：粘贴浏览器 Cookie 登录',
                badge: '最稳定',
                blocks: [
                  {
                    type: 'text-input',
                    id: 'qqCookieInput',
                    label: '粘贴 y.qq.com 完整 Cookie',
                    placeholder: '浏览器登录 y.qq.com → F12 → Cookies → 复制含 uin 与 qqmusic_key 的 Cookie',
                    value: cookieInput,
                    action: 'loginWithCookie',
                    submitLabel: '保存并同步',
                    clearable: true,
                  },
                ],
              },
            ],
          });
        } else {
          sections.push({
            blocks: [
              {
                type: 'toggle',
                id: 'qqEnableSource',
                label: '作为弥音解灰 / 换源音源通道',
                sub: '开启后，酷狗灰歌或换源面板可自动调用 QQ 音乐曲库匹配与播流',
                value: Boolean(prefs.enableAsAudioSource),
                action: 'toggleAudioSource',
              },
              {
                type: 'filter-chips',
                title: '首选 QQ 音乐播流音质',
                items: [
                  { id: 'qq-std', label: '标准 128K', active: prefs.level === 'standard', action: 'setLevel', payload: { level: 'standard' } },
                  { id: 'qq-hq', label: '高品 320K', active: prefs.level === '320', action: 'setLevel', payload: { level: '320' } },
                  { id: 'qq-sq', label: '无损 FLAC', active: prefs.level === 'flac', action: 'setLevel', payload: { level: 'flac' } },
                ],
              },
            ],
          });
        }

        return { displayMode: 'page', sections };
      },

      async onAction(action, payload) {
        if (action === 'switchTab' && payload && payload.value) {
          activeTab = String(payload.value);
          if (activeTab !== 'connect') stopQrPolling();
          ctx.ui.refreshPanel();
          return;
        }
        if (action === 'startWebLogin') {
          await startQqWebLogin();
          return;
        }
        if (action === 'startWxQr') {
          await startWxQrLogin();
          return;
        }
        if (action === 'startQqQr') {
          await startQqQrLogin();
          return;
        }
        if (action === 'sendPhoneCode') {
          await sendQqPhoneAuthCode(payload && payload.value);
          return;
        }
        if (action === 'loginWithPhoneCode') {
          await loginWithQqPhoneCode(payload && payload.value);
          return;
        }
        if (action === 'openTopChart' && payload && payload.topId) {
          await openQqTopChart(Number(payload.topId), String(payload.name || ''));
          return;
        }
        if (action === 'openPlaylist' && payload && (payload.id || payload.dirId)) {
          await openQqPlaylist(String(payload.id || ''), String(payload.name || ''), {
            tid: Number(payload.tid || 0),
            dirId: Number(payload.dirId || 0),
            coverUrl: String(payload.coverUrl || ''),
          });
          return;
        }
        if (action === 'reloginQr') {
          stopQrPolling();
          const prevChannel = auth && auth.loginType === 2 ? 'qq' : 'wx';
          auth = {
            uin: '',
            qqmusicKey: '',
            refreshKey: '',
            encryptUin: '',
            loginType: 0,
            rawCookie: '',
            nickname: '',
            avatar: '',
            vipLabel: '',
          };
          userPlaylists = [];
          profileSyncError = '';
          await ctx.storage.set(STORAGE_AUTH_KEY, auth);
          activeTab = 'connect';
          ctx.ui.refreshPanel();
          if (prevChannel === 'qq') await startQqQrLogin();
          else await startWxQrLogin();
          return;
        }
        if (action === 'closePlaylist') {
          selectedPlaylist = null;
          ctx.ui.refreshPanel();
          return;
        }
        if (action === 'playPlaylistAt' && payload && selectedPlaylist) {
          await playQqTrackList(selectedPlaylist.tracks, Number(payload.index || 0));
          return;
        }
        if (action === 'importSelected') {
          await importSelectedPlaylist();
          return;
        }
        if (action === 'search') {
          await runSearch(payload && payload.value);
          return;
        }
        if (action === 'clearSearch') {
          searchQuery = '';
          searchResults = [];
          ctx.ui.refreshPanel();
          return;
        }
        if (action === 'playSearchAt' && payload) {
          await playQqTrackList(searchResults, Number(payload.index || 0));
          return;
        }
        if (action === 'openLink') {
          await handleQqLinkSubmit(payload && payload.value);
          return;
        }
        if (action === 'refreshUserPlaylists') {
          const ok = await loadUserQqPlaylists();
          if (!ok) ctx.ui.toast(profileSyncError || '未拉取到个人歌单，请检查登录态或重新扫码');
          return;
        }
        if (action === 'loginWithCookie') {
          const raw = String((payload && payload.value) || '').trim();
          const uinMatch = /(?:^|[;\s])(?:qqmusic_|p_)?uin=o?(\d{5,})/i.exec(raw);
          const keyMatch = /(?:^|[;\s])(?:qqmusic_key|qm_keyst)=([^;\s]+)/i.exec(raw);
          const euinMatch = /(?:^|[;\s])(?:euin|encryptUin)=([^;\s]+)/i.exec(raw);
          const ltMatch = /(?:^|[;\s])tmeLoginType=(\d)/i.exec(raw);
          if (!uinMatch || !keyMatch) {
            ctx.ui.toast('未检测到有效的 uin 与 qqmusic_key/qm_keyst，请粘贴完整浏览器 Cookie');
            return;
          }
          cookieInput = '';
          profileSyncError = '';
          const parsedKey = keyMatch[1];
          auth = {
            uin: uinMatch[1],
            qqmusicKey: parsedKey,
            refreshKey: '',
            encryptUin: euinMatch ? euinMatch[1] : '',
            loginType: inferLoginType(ltMatch ? Number(ltMatch[1]) : 0, parsedKey),
            rawCookie: raw,
            nickname: `QQ ${uinMatch[1]}`,
            avatar: '',
            vipLabel: '',
          };
          await ctx.storage.set(STORAGE_AUTH_KEY, auth);
          ctx.ui.haptic('success');
          ctx.ui.toast('QQ 音乐 Cookie 已保存，正在同步昵称与个人歌单…');
          activeTab = 'browse';
          await loadUserQqPlaylists(auth.uin);
          return;
        }
        if (action === 'logout') {
          stopQrPolling();
          auth = {
            uin: '',
            qqmusicKey: '',
            refreshKey: '',
            encryptUin: '',
            loginType: 0,
            rawCookie: '',
            nickname: '',
            avatar: '',
            vipLabel: '',
          };
          userPlaylists = [];
          profileSyncError = '';
          smsStatusText = '';
          smsCodeInput = '';
          qrState = { channel: 'wx', imageUrl: '', status: 'idle', statusText: '' };
          await ctx.storage.set(STORAGE_AUTH_KEY, auth);
          ctx.ui.toast('已退出 QQ 音乐登录');
          ctx.ui.refreshPanel();
          return;
        }
        if (action === 'toggleAudioSource') {
          prefs = { ...prefs, enableAsAudioSource: !prefs.enableAsAudioSource };
          await ctx.storage.set(STORAGE_PREFS_KEY, prefs);
          ctx.ui.refreshPanel();
          return;
        }
        if (action === 'setLevel' && payload && payload.level) {
          prefs = { ...prefs, level: String(payload.level) };
          await ctx.storage.set(STORAGE_PREFS_KEY, prefs);
          ctx.ui.refreshPanel();
        }
      },
    });
  },
  teardown() {
    // Cleanup handled via generation token inside closure
  },
});
