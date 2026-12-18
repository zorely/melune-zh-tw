// melune-qishui-music v1.4.0 (melune-ext/v1)
// On-device Qishui Music (汽水音乐 / Soda Music) bridge plugin:
// - Primary Zero-Login Share Link / Playlist Importer (always reliable, zero ByteDance 2046 risk)
// - Official In-App WebView Login (`ctx.auth.openWebLogin`) on https://www.douyin.com/ (replaces static download promo page)
//   with immediate /luna/pc/me verification & live diagnostics
// - Smart Cookie Parser (raw Cookie header / JSON export / bare sessionid) + optional self-hosted qishui-api
// - Experimental protocol QR folded cleanly with transparent 2046 notice
// - Apple Music Editorial Poster-Wall & Playlist Cover Hero UI (Signature Teal Accent)

module.exports = defineMelunePlugin({
  async setup(ctx) {
    const STORAGE_SAVED_KEY = 'qishui.saved.v1';
    const STORAGE_PREFS_KEY = 'qishui.prefs.v1';
    const STORAGE_AUTH_KEY = 'qishui.auth.v1';
    const STORAGE_DEVICE_KEY = 'qishui.device.v1';
    const QISHUI_API_BASE = 'https://api.qishui.com';
    const QISHUI_PC_UA = 'LunaPC/3.0.0(290101097)';
    const DESKTOP_CHROME_UA =
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';
    const MOBILE_UA =
      'Mozilla/5.0 (iPhone; CPU iPhone OS 17_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.2 Mobile/15E148 Safari/604.1';

    const TRENDING_COLLECTIONS = [
      { id: 'douyin_hot', qqTopId: 60, name: '汽水 × 抖音热歌榜', sub: '短视频爆款循环', color: '#06b6d4', coverUrl: '' },
      { id: 'soda_rise', qqTopId: 62, name: '全网飙升新声', sub: '24 小时热度激增', color: '#2563eb', coverUrl: '' },
      { id: 'soda_pop', qqTopId: 4, name: '汽水流行风向', sub: '年轻世代精选', color: '#7c3aed', coverUrl: '' },
      { id: 'soda_new', qqTopId: 27, name: '每日新歌速递', sub: '最新上架单曲', color: '#0ea5e9', coverUrl: '' },
      { id: 'soda_net', qqTopId: 28, name: '氛围与网络热曲', sub: '驾车夜听必刷', color: '#14b8a6', coverUrl: '' },
      { id: 'soda_hit', qqTopId: 26, name: '华语热播精选', sub: '高人气金曲合集', color: '#ec4899', coverUrl: '' },
    ];
    const HOT_KEYWORDS = ['抖音热歌', '氛围感', 'DJ 舞曲', '周杰伦', '王菲', '夜车电音', '粤语翻唱', '治愈民谣'];

    function randomDigits(len) {
      let s = String(1 + Math.floor(Math.random() * 8));
      while (s.length < len) s += String(Math.floor(Math.random() * 10));
      return s;
    }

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

    function randomBase64Url(len) {
      const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
      let out = '';
      for (let i = 0; i < len; i += 1) out += chars[Math.floor(Math.random() * chars.length)];
      return out;
    }

    let deviceProfile = await ctx.storage.get(STORAGE_DEVICE_KEY, null);
    if (!deviceProfile || !/^\d{16}$/.test(String(deviceProfile.deviceId || '')) || !/^\d{15}$/.test(String(deviceProfile.installId || ''))) {
      deviceProfile = {
        deviceId: randomDigits(16),
        installId: randomDigits(15),
        createdAt: Date.now(),
      };
      await ctx.storage.set(STORAGE_DEVICE_KEY, deviceProfile);
    }

    let auth = await ctx.storage.get(STORAGE_AUTH_KEY, {
      cookie: '',
      userId: '',
      nickname: '',
      avatar: '',
      isVip: false,
    });
    let savedPlaylists = await ctx.storage.get(STORAGE_SAVED_KEY, []);
    let prefs = await ctx.storage.get(STORAGE_PREFS_KEY, {
      enableAsAudioSource: true,
      apiBase: '', // optional self-hosted guowenye/qishui-api base URL, e.g. http://192.168.1.10:3000
      cookie: '', // optional sessionid cookie
      quality: 'highest', // 'medium' | 'higher' | 'highest'
    });
    if (!auth.cookie && prefs.cookie) {
      auth = { ...auth, cookie: prefs.cookie };
    }

    let activeTab = 'browse'; // 'browse' | 'search' | 'connect' | 'settings'
    let trendingCards = TRENDING_COLLECTIONS.map((c) => ({ ...c }));
    let userPlaylists = [];
    let loadingUserPlaylists = false;
    let apiRecommended = [];
    let selectedPlaylist = null;
    let searchQuery = '';
    let searching = false;
    let searchResults = [];
    let linkInput = '';
    let parsingLink = false;
    let apiBaseDraft = prefs.apiBase || '';
    let cookieDraft = auth.cookie || prefs.cookie || '';
    let suggestCookieFallback = false;
    let webLoginBusy = false;
    let lastAuthDiag = '';
    let qrState = { imageUrl: '', value: '', status: 'idle', statusText: '' };
    let qrPollGen = 0;
    let importing = { active: false, playlistName: '', done: 0, total: 0, matched: 0, statusText: '' };

    function stopQrPolling() {
      qrPollGen += 1;
    }

    function activeCookie() {
      return String((auth && auth.cookie) || (prefs && prefs.cookie) || '').trim();
    }

    function normalizePastedCookie(raw) {
      let text = String(raw || '').trim();
      if (!text) return '';
      // Support JSON cookie export arrays from browser extensions like EditThisCookie / Cookie-Editor
      if (text.startsWith('[') && text.endsWith(']')) {
        try {
          const arr = JSON.parse(text);
          if (Array.isArray(arr)) {
            const pairs = arr
              .filter((item) => item && typeof item.name === 'string' && typeof item.value === 'string')
              .map((item) => `${item.name.trim()}=${item.value.trim()}`);
            if (pairs.length) return pairs.join('; ');
          }
        } catch {
          // fall through
        }
      }
      // Strip leading "Cookie:" or DevTools header lines
      text = text
        .replace(/^cookie\s*:\s*/i, '')
        .replace(/[\r\n]+/g, '; ')
        .replace(/\s*;\s*/g, '; ')
        .replace(/^;+|;+$/g, '')
        .trim();
      // If user pasted a bare sessionid hex/token without "=", auto-wrap as sessionid=...
      if (text && !text.includes('=') && /^[a-z0-9_\-.]{16,}$/i.test(text)) {
        return `sessionid=${text}`;
      }
      return text;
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

    function mergeCookieString(current, rawSetCookieList) {
      const skip = new Set([
        'path',
        'domain',
        'expires',
        'max-age',
        'samesite',
        'secure',
        'httponly',
        'priority',
        'partitioned',
      ]);
      const map = new Map();
      // 1) Parse existing serialized Cookie header (semicolon-delimited only)
      for (const pair of String(current || '').split(';')) {
        const idx = pair.indexOf('=');
        if (idx <= 0) continue;
        const k = pair.slice(0, idx).trim();
        const v = pair.slice(idx + 1).trim();
        if (!k || !v || skip.has(k.toLowerCase())) continue;
        map.set(k, v);
      }
      // 2) Parse each Set-Cookie header strictly by taking only the first ';' segment (NEVER split on ',' inside Expires!)
      for (const rawHeader of rawSetCookieList || []) {
        const str = String(rawHeader || '').trim();
        if (!str) continue;
        const firstSeg = str.split(';')[0].trim();
        const idx = firstSeg.indexOf('=');
        if (idx <= 0) continue;
        const k = firstSeg.slice(0, idx).trim();
        const v = firstSeg.slice(idx + 1).trim();
        if (!k || !v || skip.has(k.toLowerCase())) continue;
        map.set(k, v);
      }
      return Array.from(map.entries())
        .map(([k, v]) => `${k}=${v}`)
        .join('; ');
    }

    function harvestCookiesFromPayload(payload, currentCookie) {
      let merged = String(currentCookie || '');
      if (!payload || typeof payload !== 'object') return merged;
      const d = (payload.data && typeof payload.data === 'object' ? payload.data : {}) || {};
      const authObj = (d.auth && typeof d.auth === 'object' ? d.auth : {}) || {};
      const stringSources = [payload.cookie, d.session_cookie, d.cookie, authObj.cookie];
      for (const raw of stringSources) {
        if (typeof raw === 'string' && raw.includes('=')) {
          merged = mergeCookieString(merged, raw.split(';').map((s) => s.trim()).filter(Boolean));
        }
      }
      const keyCandidates = [
        ['sessionid', d.sessionid || d.session_id || authObj.sessionid || authObj.session_id],
        ['sessionid_ss', d.sessionid_ss || authObj.sessionid_ss],
        ['sid_tt', d.sid_tt || authObj.sid_tt],
        ['sid_guard', d.sid_guard || authObj.sid_guard],
      ];
      const kvList = [];
      for (const [k, v] of keyCandidates) {
        if (typeof v === 'string' && v.trim()) kvList.push(`${k}=${v.trim()}`);
      }
      if (kvList.length) merged = mergeCookieString(merged, kvList);
      return merged;
    }

    async function followRedirectsCollectingCookies(startUrl, initialCookie, maxHops = 6) {
      let cookie = String(initialCookie || '');
      let currentUrl = String(startUrl || '').trim();
      let hops = 0;
      let lastStatus = 0;
      for (let i = 0; i < maxHops; i += 1) {
        if (!currentUrl || !/^https?:\/\//i.test(currentUrl)) break;
        hops += 1;
        const headers = {
          'User-Agent': QISHUI_PC_UA,
          Accept: 'application/json, text/html, */*',
        };
        if (cookie) headers.Cookie = cookie;
        const res = await ctx.http.request({
          method: 'GET',
          url: currentUrl,
          headers,
          followRedirects: false,
          connectTimeoutMs: 7000,
          readTimeoutMs: 12000,
        }).catch(() => null);
        if (!res) break;
        lastStatus = Number(res.status || 0);
        cookie = mergeCookieString(cookie, collectSetCookies(res));
        if (res.body && res.body.trim().startsWith('{')) {
          try {
            cookie = harvestCookiesFromPayload(JSON.parse(res.body), cookie);
          } catch {
            // non-JSON redirect body
          }
        }
        const loc = String((res.headers && (res.headers.location || res.headers.Location)) || '').trim();
        if (lastStatus >= 300 && lastStatus < 400 && loc) {
          try {
            currentUrl = new URL(loc, currentUrl).toString();
          } catch {
            break;
          }
          continue;
        }
        break;
      }
      return { cookie, hops, lastStatus };
    }

    function hasQishuiSessionCookie(cookieStr) {
      return /(?:^|;\s*)(?:sessionid|sessionid_ss|sid_guard|sid_tt|passport_csrf_token)=[^;\s]+/i.test(
        String(cookieStr || ''),
      );
    }

    function hasCoreQishuiSession(cookieStr) {
      return /(?:^|;\s*)(?:sessionid|sessionid_ss|sid_guard|sid_tt)=[^;\s]+/i.test(String(cookieStr || ''));
    }

    function buildPassportQuery(session, bizTraceId) {
      const params = new URLSearchParams();
      params.set('passport_jssdk_version', '2.4.13');
      params.set('passport_jssdk_type', 'normal');
      params.set('is_from_ttaccountsdk', '1');
      params.set('aid', '386088');
      params.set('language', 'zh');
      params.set('account_sdk_source', 'web');
      params.set('p_js_v', '2.4.13');
      params.set('p_js_t', 'pro');
      params.set('p_zt', '3.3.5');
      params.set('p_ver', '1.0.29');
      params.set('request_host', 'app://resources');
      params.set('p_bd', '1.0.0.41');
      params.set('is_new_login', '1');
      params.set('is_from_iesaccountsaas', '1');
      params.set('device_platform', 'PC');
      params.set('version_code', '3.5.2');
      params.set('account_sdk_source_info', '00');
      params.set('biz_trace_id', bizTraceId);
      params.set('device_id', deviceProfile.deviceId);
      params.set('install_id', deviceProfile.installId);
      params.set('did', deviceProfile.deviceId);
      params.set('iid', deviceProfile.installId);
      params.set('msToken', session.msToken);
      return params.toString();
    }

    async function requestQishuiPassport(session, path, formObj) {
      const bizTraceId = randomHex(8);
      const url = `${QISHUI_API_BASE}${path}?${buildPassportQuery(session, bizTraceId)}`;
      const bodyStr = new URLSearchParams(formObj).toString();
      const stub = ctx.crypto && typeof ctx.crypto.md5Hex === 'function'
        ? String(ctx.crypto.md5Hex(bodyStr)).toUpperCase()
        : '';
      const headers = {
        Accept: 'application/json, text/javascript',
        'User-Agent': QISHUI_PC_UA,
        'x-tt-passport-verify-portrait': session.portraitId,
        'x-tt-passport-trace-id': bizTraceId,
        'Content-Type': 'application/x-www-form-urlencoded',
      };
      if (stub) headers['x-ss-stub'] = stub;
      if (session.cookie) {
        headers.Cookie = session.cookie;
        const csrfMatch = /(?:^|;\s*)passport_csrf_token=([^;\s]+)/i.exec(session.cookie);
        if (csrfMatch && csrfMatch[1]) headers['x-tt-passport-csrf-token'] = csrfMatch[1];
      }
      const res = await ctx.http.request({
        method: 'POST',
        url,
        headers,
        body: bodyStr,
        connectTimeoutMs: 7000,
        readTimeoutMs: 12000,
      });
      session.cookie = mergeCookieString(session.cookie, collectSetCookies(res));
      let json = null;
      try {
        json = res && res.body ? JSON.parse(res.body) : null;
      } catch {
        json = null;
      }
      return { status: res ? res.status : 0, json, cookie: session.cookie };
    }

    async function fetchQishuiProfileAndPlaylists() {
      const cookie = activeCookie();
      if (!cookie) {
        lastAuthDiag = '未检测到汽水会话 Cookie';
        return false;
      }
      loadingUserPlaylists = true;
      lastAuthDiag = '';
      ctx.ui.refreshPanel();
      try {
        const meRes = await ctx.http.request({
          method: 'GET',
          url: `${QISHUI_API_BASE}/luna/pc/me?aid=386088&device_platform=PC&version_code=3.5.2&device_id=${deviceProfile.deviceId}&install_id=${deviceProfile.installId}`,
          headers: { 'User-Agent': QISHUI_PC_UA, Cookie: cookie, Accept: 'application/json' },
          connectTimeoutMs: 6000,
          readTimeoutMs: 10000,
        });
        const meStatus = Number((meRes && meRes.status) || 0);
        let meJson = null;
        try {
          meJson = meRes && meRes.body ? JSON.parse(meRes.body) : null;
        } catch {
          meJson = null;
        }
        const myInfo = meJson && (meJson.my_info || (meJson.data && meJson.data.my_info));
        if (myInfo && (myInfo.id || myInfo.nickname)) {
          const avObj = myInfo.medium_avatar_url || myInfo.avatar_url || myInfo.thumb_avatar_url || '';
          const avUrl =
            typeof avObj === 'string'
              ? avObj.replace(/^http:\/\//i, 'https://')
              : Array.isArray(avObj.urls) && avObj.urls[0] && avObj.uri
                ? `${avObj.urls[0]}${avObj.uri}~c5_200x200.jpg`.replace(/^http:\/\//i, 'https://')
                : '';
          auth = {
            cookie,
            userId: String(myInfo.id || auth.userId || ''),
            nickname: String(myInfo.nickname || auth.nickname || '汽水用户'),
            avatar: avUrl || auth.avatar || '',
            isVip: Boolean(myInfo.is_vip || /vip/i.test(String(myInfo.vip_stage || ''))),
          };
          await ctx.storage.set(STORAGE_AUTH_KEY, auth);
        } else {
          const apiCode = meJson && (meJson.status_code ?? meJson.err_no ?? (meJson.data && meJson.data.error_code));
          const apiMsg = String((meJson && (meJson.status_msg || meJson.message || (meJson.data && meJson.data.description))) || '').trim();
          lastAuthDiag = `汽水接口校验未通过（HTTP ${meStatus || '超时'}${apiCode !== undefined ? ` / code=${apiCode}` : ''}${apiMsg ? `：${apiMsg}` : ''}）。抖音网页会话与汽水独立鉴权域可能未互通，建议优先使用上方「免登录分享链接直解」或从桌面端抓取含 api.qishui.com 作用域的 sessionid。`;
        }

        const plRes = await ctx.http.request({
          method: 'GET',
          url: `${QISHUI_API_BASE}/luna/pc/me/playlist?cursor=&count=50&aid=386088&device_platform=PC&version_code=3.5.2&device_id=${deviceProfile.deviceId}&install_id=${deviceProfile.installId}`,
          headers: { 'User-Agent': QISHUI_PC_UA, Cookie: cookie, Accept: 'application/json' },
          connectTimeoutMs: 6000,
          readTimeoutMs: 12000,
        });
        let plJson = null;
        try {
          plJson = plRes && plRes.body ? JSON.parse(plRes.body) : null;
        } catch {
          plJson = null;
        }
        const rawList = (plJson && (plJson.playlists || (plJson.data && plJson.data.playlists))) || [];
        if (Array.isArray(rawList) && rawList.length) {
          userPlaylists = rawList
            .map((item) => {
              const pid = String((item && item.id) || '').trim();
              if (!pid) return null;
              const coverObj = item.url_cover || {};
              const cover =
                typeof coverObj === 'string'
                  ? coverObj
                  : Array.isArray(coverObj.urls) && coverObj.urls[0] && coverObj.uri
                    ? `${coverObj.urls[0]}${coverObj.uri}~c5_300x300.jpg`
                    : '';
              return {
                id: pid,
                name: String(item.title || item.public_title || '汽水歌单').trim(),
                trackCount: Number(item.count_tracks || (item.resource_cnt && item.resource_cnt.track_cnt) || 0),
                coverUrl: cover,
              };
            })
            .filter(Boolean);
        }
        const ok = Boolean(auth.userId || userPlaylists.length);
        if (ok) lastAuthDiag = '';
        return ok;
      } catch (err) {
        lastAuthDiag = `连接汽水接口失败：${(err && err.message) || '网络异常'}，建议直接使用「免登录分享链接直解」`;
        return false;
      } finally {
        loadingUserPlaylists = false;
        ctx.ui.refreshPanel();
      }
    }

    async function startQishuiWebLogin() {
      if (!ctx.auth || typeof ctx.auth.openWebLogin !== 'function') {
        ctx.ui.toast('请先更新弥音客户端至最新版本，即可使用官方网页安全登录', 3600);
        return;
      }
      if (webLoginBusy) return;
      stopQrPolling();
      webLoginBusy = true;
      lastAuthDiag = '';
      qrState = { imageUrl: '', value: '', status: 'waiting', statusText: '正在打开抖音 / 汽水官方登录页，请在弹窗内完成登录…' };
      ctx.ui.refreshPanel();
      try {
        const res = await ctx.auth.openWebLogin({
          url: 'https://www.douyin.com/',
          title: '抖音 / 汽水账号官方网页登录',
          cookieUrls: [
            'https://www.douyin.com/',
            'https://sso.douyin.com/',
            'https://music.douyin.com/',
            'https://www.qishui.com/',
            'https://api.qishui.com/',
          ],
          requiredCookieGroups: [['sessionid'], ['sid_tt'], ['sessionid_ss']],
          userAgent: DESKTOP_CHROME_UA,
          clearExistingCookies: true,
        });
        if (!res || !res.ok) {
          if (res && res.cancelled) {
            qrState = { imageUrl: '', value: '', status: 'idle', statusText: '' };
          } else {
            qrState = {
              imageUrl: '',
              value: '',
              status: 'error',
              statusText: (res && res.error) || '网页登录未完成，请重试',
            };
            ctx.ui.toast(qrState.statusText, 3200);
          }
          ctx.ui.refreshPanel();
          return;
        }
        const captured = normalizePastedCookie(res.cookie || '');
        if (!captured) {
          throw new Error('已关闭登录窗口但未采集到有效会话 Cookie');
        }
        auth = { ...auth, cookie: captured };
        prefs = { ...prefs, cookie: captured };
        cookieDraft = captured;
        await ctx.storage.set(STORAGE_AUTH_KEY, auth);
        await ctx.storage.set(STORAGE_PREFS_KEY, prefs);
        qrState = { imageUrl: '', value: '', status: 'waiting', statusText: '已采集会话，正在向 api.qishui.com 核验账号与歌单…' };
        ctx.ui.refreshPanel();
        const synced = await fetchQishuiProfileAndPlaylists();
        if (synced) {
          suggestCookieFallback = false;
          qrState = { imageUrl: '', value: '', status: 'idle', statusText: '' };
          activeTab = 'browse';
          ctx.ui.haptic('success');
          ctx.ui.toast(`已同步汽水账号：${auth.nickname || '汽水用户'}${userPlaylists.length ? `（${userPlaylists.length} 个歌单）` : ''}`);
        } else {
          // Do NOT fake login success when ByteDance blocks cross-domain api.qishui.com auth!
          auth = { cookie: '', userId: '', nickname: '', avatar: '', isVip: false };
          prefs = { ...prefs, cookie: '' };
          await ctx.storage.set(STORAGE_AUTH_KEY, auth);
          await ctx.storage.set(STORAGE_PREFS_KEY, prefs);
          suggestCookieFallback = true;
          qrState = {
            imageUrl: '',
            value: '',
            status: 'error',
            statusText: lastAuthDiag || '抖音网页会话未能通过汽水独立接口鉴权，建议直接使用上方「免登录分享链接直解」导入歌单！',
          };
          ctx.ui.toast('抖音网页会话未通过汽水接口鉴权，推荐使用免登录分享链接导入', 3800);
        }
      } catch (e) {
        qrState = {
          imageUrl: '',
          value: '',
          status: 'error',
          statusText: `官方网页登录失败：${(e && e.message) || '请重试'}`,
        };
        ctx.ui.toast(qrState.statusText, 3400);
      } finally {
        webLoginBusy = false;
        ctx.ui.refreshPanel();
      }
    }

    async function startQishuiQrLogin() {
      stopQrPolling();
      const myGen = qrPollGen;
      qrState = { imageUrl: '', value: '', status: 'waiting', statusText: '正在向汽水通行证申请二维码…' };
      ctx.ui.refreshPanel();
      try {
        const session = {
          msToken: `${randomBase64Url(118)}==`,
          portraitId: `${randomUuid()}.login`,
          cookie: '',
          isFrontier: false,
          token: '',
        };
        const res = await requestQishuiPassport(session, '/passport/web/get_qrcode/', {
          need_logo: 'false',
          need_short_url: 'false',
          service: QISHUI_API_BASE,
          next: QISHUI_API_BASE,
        });
        const data = (res && res.json && res.json.data) || {};
        const token = String(data.token || '').trim();
        const qrImg = String(data.qrcode || '').trim();
        const indexUrl = String(data.qrcode_index_url || '').trim();
        if (!token || (!qrImg && !indexUrl)) {
          throw new Error(String(data.description || '汽水二维码生成失败'));
        }
        session.token = token;
        session.isFrontier = Boolean(data.is_frontier);
        if (myGen !== qrPollGen) return;
        qrState = {
          imageUrl: qrImg.startsWith('data:image/') ? qrImg : '',
          value: indexUrl,
          status: 'waiting',
          statusText: '请使用「抖音 App」或「汽水音乐 App」扫码授权登录',
        };
        ctx.ui.refreshPanel();

        void (async () => {
          let rateLimitHits = 0;
          for (let round = 0; round < 65; round += 1) {
            await new Promise((r) => setTimeout(r, 2600));
            if (myGen !== qrPollGen) return;
            try {
              const chk = await requestQishuiPassport(session, '/passport/web/check_qrconnect/', {
                need_logo: 'false',
                need_short_url: 'false',
                is_frontier: session.isFrontier ? 'true' : 'false',
                token: session.token,
                is_new_login: '1',
                next: QISHUI_API_BASE,
              });
              if (myGen !== qrPollGen) return;
              const d = (chk && chk.json && chk.json.data) || {};
              const errCode = Number(d.error_code || 0);
              const rawStatus = String(d.status || '').toLowerCase();
              if (errCode === 7) {
                rateLimitHits += 1;
                if (rateLimitHits >= 3) {
                  suggestCookieFallback = true;
                  qrState = {
                    ...qrState,
                    statusText: `汽水通行证限流冷却中 (7 · 第 ${rateLimitHits} 次)，正在自动重试；也可直接在下方粘贴分享链接或 Cookie`,
                  };
                  ctx.ui.refreshPanel();
                }
                // Temporary rate-limit cooldown (5s, matching libresoda!)
                await new Promise((r) => setTimeout(r, 5000));
                continue;
              }
              rateLimitHits = 0;
              if (errCode === 2046 || d.verify_center_decision_conf) {
                suggestCookieFallback = true;
                qrState = {
                  ...qrState,
                  status: 'error',
                  statusText:
                    '触发抖音/汽水二次安全校验（2046），纯协议扫码无法弹出官方滑块。请直接点击下方「官方网页安全登录（零 2046）」一键登录！',
                };
                ctx.ui.toast('触发汽水 2046 安全校验，请改用「官方网页安全登录」', 3600);
                ctx.ui.refreshPanel();
                return;
              }
              if (rawStatus === 'scanned' || rawStatus === '2') {
                qrState = { ...qrState, status: 'scanned', statusText: '已扫码，请在手机端点击「确认登录」' };
                ctx.ui.refreshPanel();
                continue;
              }
              if (rawStatus === 'expired' || rawStatus === '5' || errCode === 2) {
                qrState = { ...qrState, status: 'expired', statusText: '二维码已过期，请点击刷新' };
                ctx.ui.refreshPanel();
                return;
              }
              const isConfirmed =
                rawStatus === 'confirmed' ||
                rawStatus === 'success' ||
                rawStatus === '3' ||
                Boolean(d.logged_in);
              if (isConfirmed) {
                qrState = { ...qrState, status: 'scanned', statusText: '已确认授权，正在逐跳采集汽水登录凭证…' };
                ctx.ui.refreshPanel();
                session.cookie = harvestCookiesFromPayload(chk && chk.json, session.cookie);
                const redir = String(d.redirect_url || '').trim();
                let hopInfo = { cookie: session.cookie, hops: 0, lastStatus: 0 };
                if (redir && /^https?:\/\//i.test(redir)) {
                  hopInfo = await followRedirectsCollectingCookies(redir, session.cookie, 6);
                  session.cookie = hopInfo.cookie;
                }
                if (!hasCoreQishuiSession(session.cookie)) {
                  // Fallback probe: verify whether harvested non-standard session cookies authenticate /luna/pc/me
                  let verifiedViaMe = false;
                  if (hasQishuiSessionCookie(session.cookie) || session.cookie.length > 24) {
                    const meProbe = await ctx.http.request({
                      method: 'GET',
                      url: `${QISHUI_API_BASE}/luna/pc/me?aid=386088&device_platform=PC&version_code=3.5.2&device_id=${deviceProfile.deviceId}&install_id=${deviceProfile.installId}`,
                      headers: { 'User-Agent': QISHUI_PC_UA, Cookie: session.cookie, Accept: 'application/json' },
                      connectTimeoutMs: 6000,
                      readTimeoutMs: 10000,
                    }).catch(() => null);
                    const meJson = meProbe && meProbe.body ? JSON.parse(meProbe.body) : null;
                    const myInfo = meJson && (meJson.my_info || (meJson.data && meJson.data.my_info));
                    if (myInfo && (myInfo.id || myInfo.nickname)) {
                      verifiedViaMe = true;
                    }
                  }
                  if (!verifiedViaMe) {
                    suggestCookieFallback = true;
                    throw new Error(
                      `扫码已确认（追踪 ${hopInfo.hops} 跳 / HTTP ${hopInfo.lastStatus || 200}），但字节未下发 sessionid（可能命中风控），请使用下方 Cookie 兜底登录或分享链接直解`,
                    );
                  }
                }
                suggestCookieFallback = false;
                auth = { ...auth, cookie: session.cookie };
                prefs = { ...prefs, cookie: session.cookie };
                cookieDraft = session.cookie;
                await ctx.storage.set(STORAGE_AUTH_KEY, auth);
                await ctx.storage.set(STORAGE_PREFS_KEY, prefs);
                stopQrPolling();
                qrState = { imageUrl: '', value: '', status: 'idle', statusText: '' };
                activeTab = 'browse';
                ctx.ui.haptic('success');
                ctx.ui.toast('汽水音乐扫码登录成功，正在同步个人歌单…');
                await fetchQishuiProfileAndPlaylists();
                return;
              }
            } catch (err) {
              if (myGen === qrPollGen && err && err.message && /Cookie|兜底|sessionid|2046/.test(err.message)) {
                qrState = { ...qrState, status: 'error', statusText: err.message };
                ctx.ui.toast(err.message, 3600);
                ctx.ui.refreshPanel();
                return;
              }
            }
          }
          if (myGen === qrPollGen) {
            qrState = { ...qrState, status: 'expired', statusText: '扫码超时，请点击刷新二维码' };
            ctx.ui.refreshPanel();
          }
        })();
      } catch (e) {
        if (myGen !== qrPollGen) return;
        qrState = { imageUrl: '', value: '', status: 'error', statusText: `汽水二维码生成失败：${(e && e.message) || '请稍后重试'}` };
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

    function cleanApiBase() {
      return String((prefs && prefs.apiBase) || '').trim().replace(/\/+$/, '');
    }

    async function callCustomQishuiApi(path) {
      const base = cleanApiBase();
      if (!base) return null;
      const headers = { 'User-Agent': MOBILE_UA };
      if (prefs.cookie) headers.Cookie = prefs.cookie;
      const res = await ctx.http.request({
        method: 'GET',
        url: `${base}${path}`,
        headers,
        connectTimeoutMs: 6000,
        readTimeoutMs: 12000,
      });
      try {
        return res && res.body ? JSON.parse(res.body) : null;
      } catch {
        return null;
      }
    }

    function extractRouterDataJson(html) {
      const str = String(html || '');
      const marker = str.indexOf('_ROUTER_DATA');
      if (marker < 0) return null;
      const start = str.indexOf('{', marker);
      if (start < 0) return null;
      let depth = 0;
      let inStr = false;
      let escaped = false;
      for (let i = start; i < str.length; i += 1) {
        const ch = str[i];
        if (inStr) {
          if (escaped) escaped = false;
          else if (ch === '\\') escaped = true;
          else if (ch === '"') inStr = false;
          continue;
        }
        if (ch === '"') inStr = true;
        else if (ch === '{') depth += 1;
        else if (ch === '}') {
          depth -= 1;
          if (depth === 0) {
            try {
              return JSON.parse(str.slice(start, i + 1));
            } catch {
              return null;
            }
          }
        }
      }
      return null;
    }

    function pickCoverUrl(obj) {
      if (!obj) return '';
      if (typeof obj === 'string') return obj.replace(/^http:\/\//i, 'https://');
      const urls = obj.urls || obj.url_list;
      const uri = obj.uri || '';
      if (Array.isArray(urls) && urls.length) {
        const prefix = String(urls[0] || '');
        if (uri && !prefix.includes(uri)) {
          return `${prefix}${uri}~c5_720x720.jpeg`.replace(/^http:\/\//i, 'https://');
        }
        return prefix.replace(/^http:\/\//i, 'https://');
      }
      return '';
    }

    function normalizeQishuiTrack(raw) {
      if (!raw) return null;
      const t = raw.track || raw.entity?.track || raw;
      const id = String(t.id || t.track_id || raw.id || '').trim();
      const title = String(t.name || t.title || raw.name || '').trim();
      if (!title) return null;
      const artistsArr = Array.isArray(t.artists)
        ? t.artists.map((a) => String((a && (a.name || a.title)) || '').trim()).filter(Boolean)
        : t.artist
          ? [String(t.artist)]
          : [];
      const albumName = String((t.album && (t.album.name || t.album.title)) || t.albumName || '').trim();
      const coverUrl =
        pickCoverUrl((t.album && t.album.url_cover) || t.cover || t.url_cover || raw.coverUrl) || '';
      const rawDur = Number(t.duration || t.duration_ms || 0);
      const duration = rawDur > 10000 ? Math.round(rawDur / 1000) : Math.round(rawDur);
      const directUrl = String(t.url || t.play_url || raw.playUrl || '').trim();
      return {
        qishuiId: id || `${title}_${artistsArr[0] || ''}`,
        title,
        artist: artistsArr.join(' / ') || '汽水音乐人',
        album: albumName,
        coverUrl,
        duration,
        directUrl: /^https?:\/\//i.test(directUrl) ? directUrl : '',
      };
    }

    async function fetchTrendingCollectionTracks(qqTopId) {
      const res = await ctx.http.request({
        method: 'POST',
        url: 'https://u.y.qq.com/cgi-bin/musicu.fcg',
        headers: { 'Content-Type': 'application/json', Referer: 'https://y.qq.com/', 'User-Agent': MOBILE_UA },
        body: JSON.stringify({
          detail: {
            module: 'musicToplist.ToplistInfoServer',
            method: 'GetDetail',
            param: { topId: Number(qqTopId), offset: 0, num: 60, period: '' },
          },
        }),
        connectTimeoutMs: 7000,
        readTimeoutMs: 10000,
      });
      const json = res && res.body ? JSON.parse(res.body) : null;
      const list = (json && json.detail && json.detail.data && json.detail.data.songInfoList) || [];
      return list
        .map((s) => {
          const albumMid = String((s.album && s.album.mid) || '').trim();
          const singers = Array.isArray(s.singer) ? s.singer.map((a) => a.name).filter(Boolean).join(' / ') : '热门歌手';
          return {
            qishuiId: `trend_${s.mid || s.id}`,
            title: String(s.title || s.name || '').trim(),
            artist: singers,
            album: String((s.album && s.album.name) || ''),
            coverUrl: albumMid ? `https://y.qq.com/music/photo_new/T002R300x300M000${albumMid}.jpg` : '',
            duration: Number(s.interval || 0),
            directUrl: '',
          };
        })
        .filter((x) => Boolean(x.title));
    }

    async function hydrateTrendingCovers() {
      if (cleanApiBase()) {
        try {
          const rec = await callCustomQishuiApi('/recommend/playlist');
          const list = (rec && (rec.data || rec.playlists || rec.list)) || [];
          if (Array.isArray(list) && list.length) {
            apiRecommended = list.slice(0, 12).map((p) => ({
              id: String(p.id || p.playlist_id || ''),
              name: String(p.title || p.name || '汽水推荐歌单'),
              sub: `${Number(p.count_tracks || p.trackCount || 0) || '精选'} 首`,
              coverUrl: pickCoverUrl(p.url_cover || p.cover || p.coverUrl),
            }));
            ctx.ui.refreshPanel();
            return;
          }
        } catch {
          // fallback to built-in trending
        }
      }
      try {
        const reqBody = {};
        for (const c of trendingCards) {
          reqBody[`top_${c.qqTopId}`] = {
            module: 'musicToplist.ToplistInfoServer',
            method: 'GetDetail',
            param: { topId: c.qqTopId, offset: 0, num: 1, period: '' },
          };
        }
        const res = await ctx.http.request({
          method: 'POST',
          url: 'https://u.y.qq.com/cgi-bin/musicu.fcg',
          headers: { 'Content-Type': 'application/json', Referer: 'https://y.qq.com/', 'User-Agent': MOBILE_UA },
          body: JSON.stringify(reqBody),
          connectTimeoutMs: 6000,
          readTimeoutMs: 10000,
        });
        const json = res && res.body ? JSON.parse(res.body) : null;
        if (!json) return;
        trendingCards = trendingCards.map((c) => {
          const info = json[`top_${c.qqTopId}`] && json[`top_${c.qqTopId}`].data && json[`top_${c.qqTopId}`].data.data;
          const cover = info && (info.frontPicUrl || info.headPicUrl);
          return cover ? { ...c, coverUrl: String(cover).replace(/^http:\/\//i, 'https://') } : c;
        });
        ctx.ui.refreshPanel();
      } catch {
        // non-fatal
      }
    }

    async function fetchQishuiSharePlaylist(playlistId) {
      // 1. If custom qishui-api configured, try it first
      if (cleanApiBase()) {
        const apiRes = await callCustomQishuiApi(`/playlist/detail?id=${encodeURIComponent(playlistId)}`).catch(() => null);
        const rawList =
          (apiRes && (apiRes.tracks || (apiRes.data && (apiRes.data.tracks || apiRes.data.media_resources)))) || [];
        if (Array.isArray(rawList) && rawList.length) {
          const plInfo = (apiRes && (apiRes.playlist || (apiRes.data && apiRes.data.playlist))) || {};
          return {
            id: String(playlistId),
            name: String(plInfo.title || plInfo.name || '汽水歌单'),
            coverUrl: pickCoverUrl(plInfo.url_cover || plInfo.cover),
            tracks: rawList.map(normalizeQishuiTrack).filter(Boolean),
          };
        }
      }

      // 2. Pure on-device zero-login H5 share page _ROUTER_DATA parser!
      const h5Res = await ctx.http.request({
        method: 'GET',
        url: `https://music.douyin.com/qishui/share/playlist?playlist_id=${encodeURIComponent(playlistId)}`,
        headers: { 'User-Agent': MOBILE_UA, Accept: 'text/html,application/xhtml+xml' },
        connectTimeoutMs: 7000,
        readTimeoutMs: 12000,
      });
      const rd = extractRouterDataJson(h5Res && h5Res.body);
      const loader = (rd && rd.loaderData) || {};
      const page = loader.playlist_page || loader.playlist || Object.values(loader).find((v) => v && (v.playlistInfo || v.trackList || v.medias)) || {};
      const info = page.playlistInfo || page.playlist || {};
      const rawTracks =
        (Array.isArray(page.audioWithLyricsOptionList) && page.audioWithLyricsOptionList.length && page.audioWithLyricsOptionList) ||
        (Array.isArray(page.medias) && page.medias.length && page.medias) ||
        (Array.isArray(page.trackList) && page.trackList.length && page.trackList) ||
        (Array.isArray(info.tracks) && info.tracks) ||
        [];
      const tracks = rawTracks.map(normalizeQishuiTrack).filter(Boolean);
      if (!tracks.length) {
        throw new Error('该汽水歌单暂未公开曲目或链接已失效，请确认已在汽水音乐设为公开歌单');
      }
      return {
        id: String(info.id || playlistId),
        name: String(info.title || info.name || '汽水分享歌单'),
        coverUrl: pickCoverUrl(info.url_cover || info.cover) || (tracks[0] && tracks[0].coverUrl) || '',
        tracks,
      };
    }

    async function fetchQishuiSingleTrack(trackId) {
      const seoRes = await ctx.http.request({
        method: 'GET',
        url: `https://beta-luna.douyin.com/luna/h5/seo_track?track_id=${encodeURIComponent(trackId)}`,
        headers: { 'User-Agent': MOBILE_UA },
        connectTimeoutMs: 6000,
        readTimeoutMs: 10000,
      });
      const json = seoRes && seoRes.body ? JSON.parse(seoRes.body) : null;
      const trackRaw = json && (json.track || (json.seo_track && json.seo_track.track));
      const norm = normalizeQishuiTrack(trackRaw);
      if (norm) return norm;
      const h5 = await ctx.http.request({
        method: 'GET',
        url: `https://music.douyin.com/qishui/share/track?track_id=${encodeURIComponent(trackId)}`,
        headers: { 'User-Agent': MOBILE_UA },
        connectTimeoutMs: 7000,
        readTimeoutMs: 10000,
      });
      const rd = extractRouterDataJson(h5 && h5.body);
      const page = rd && rd.loaderData && (rd.loaderData.track_page || Object.values(rd.loaderData).find((v) => v && v.track));
      const fallback = normalizeQishuiTrack(page && (page.track || page.audioWithLyricsOption));
      if (!fallback) throw new Error('未能解析该汽水音乐单曲链接');
      return fallback;
    }

    async function openQishuiShareLink(rawValue) {
      const initial = String(rawValue || '').trim();
      if (!initial) {
        ctx.ui.toast('请粘贴汽水音乐歌单或单曲分享链接');
        return;
      }
      parsingLink = true;
      ctx.ui.refreshPanel();
      try {
        let text = initial;
        const shortMatch = /https?:\/\/(?:qishui\.douyin\.com|luna\.douyin\.com|v\.douyin\.com)\/[^\s"'<>]+/i.exec(initial);
        if (shortMatch && !/playlist_id=\d+|track_id=\d+/i.test(shortMatch[0])) {
          try {
            const res = await ctx.http.request({
              method: 'GET',
              url: shortMatch[0],
              headers: { 'User-Agent': MOBILE_UA },
              connectTimeoutMs: 7000,
              readTimeoutMs: 10000,
            });
            text = `${initial} ${(res && res.finalUrl) || ''} ${(res && res.headers && (res.headers.location || res.headers.Location)) || ''}`;
            // Sometimes H5 HTML already loaded directly on the redirected page
            const rdDirect = extractRouterDataJson(res && res.body);
            if (rdDirect && rdDirect.loaderData && rdDirect.loaderData.playlist_page) {
              const pInfo = rdDirect.loaderData.playlist_page.playlistInfo;
              if (pInfo && pInfo.id) text += ` playlist_id=${pInfo.id}`;
            }
          } catch {
            // keep initial
          }
        }

        const plMatch = /playlist_id=(\d+)/i.exec(text) || /playlist\/(\d+)/i.exec(text);
        if (plMatch && plMatch[1]) {
          linkInput = '';
          const parsed = await fetchQishuiSharePlaylist(plMatch[1]);
          selectedPlaylist = { ...parsed, loading: false };
          activeTab = 'browse';
          const nextSaved = [
            { id: parsed.id, name: parsed.name, coverUrl: parsed.coverUrl, trackCount: parsed.tracks.length, tracks: parsed.tracks.slice(0, 120) },
            ...savedPlaylists.filter((p) => p.id !== parsed.id),
          ].slice(0, 10);
          savedPlaylists = nextSaved;
          await ctx.storage.set(STORAGE_SAVED_KEY, nextSaved);
          ctx.ui.haptic('success');
          ctx.ui.toast(`已解析汽水歌单「${parsed.name}」（共 ${parsed.tracks.length} 首）`);
          return;
        }

        const trackMatch = /track_id=(\d+)/i.exec(text) || /track\/(\d+)/i.exec(text);
        if (trackMatch && trackMatch[1]) {
          linkInput = '';
          const single = await fetchQishuiSingleTrack(trackMatch[1]);
          selectedPlaylist = { id: `track_${single.qishuiId}`, name: single.title, coverUrl: single.coverUrl, tracks: [single], loading: false };
          activeTab = 'browse';
          ctx.ui.haptic('success');
          ctx.ui.toast(`已解析汽水单曲《${single.title}》`);
          return;
        }

        if (/^\d{10,}$/.test(initial)) {
          linkInput = '';
          const parsed = await fetchQishuiSharePlaylist(initial);
          selectedPlaylist = { ...parsed, loading: false };
          activeTab = 'browse';
          return;
        }

        ctx.ui.toast('未识别到汽水音乐歌单/单曲链接，请在汽水音乐点击「分享 → 复制链接」后粘贴');
      } catch (e) {
        ctx.ui.toast(`解析失败：${(e && e.message) || '请检查链接是否有效'}`, 3400);
      } finally {
        parsingLink = false;
        ctx.ui.refreshPanel();
      }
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
      return bestScore >= 0.6 ? best : null;
    }

    async function resolveCustomQishuiPlayUrl(qishuiId) {
      if (!cleanApiBase() || !qishuiId || String(qishuiId).startsWith('trend_')) return null;
      const res = await callCustomQishuiApi(`/media/player?id=${encodeURIComponent(qishuiId)}&quality=${encodeURIComponent(prefs.quality || 'highest')}`).catch(() => null);
      const url = String((res && (res.url || (res.data && res.data.url))) || '').trim();
      if (!/^https?:\/\//i.test(url)) return null;
      return {
        url,
        quality: prefs.quality === 'highest' ? 'flac' : '320',
        sourceTag: '汽水音乐直连',
      };
    }

    async function playQishuiTrackList(tracks, startIndex) {
      if (!tracks || !tracks.length) return;
      if (!ctx.player || typeof ctx.player.playTracks !== 'function') {
        ctx.ui.toast('当前版本不支持插件直播，请升级弥音客户端');
        return;
      }
      const safeIdx = Math.max(0, Math.min(tracks.length - 1, Number(startIndex) || 0));
      const target = tracks[safeIdx];
      let resolvedUrl = target.directUrl || '';
      if (!resolvedUrl && cleanApiBase()) {
        const custom = await resolveCustomQishuiPlayUrl(target.qishuiId);
        if (custom && custom.url) resolvedUrl = custom.url;
      }
      // Seamless match against KuGou hash when playing out-of-the-box without custom qishui-api!
      let matchedHash = '';
      if (!resolvedUrl) {
        const hit = await matchToKugouSong(target).catch(() => null);
        if (hit && hit.hash) matchedHash = hit.hash;
      }
      const queueSongs = tracks.map((t, idx) => ({
        id: `qishui_${t.qishuiId}`,
        hash: idx === safeIdx ? matchedHash : '',
        title: t.title,
        artist: t.artist,
        album: t.album,
        coverUrl: t.coverUrl,
        duration: t.duration,
        ...(idx === safeIdx && resolvedUrl ? { resolvedUrl } : {}),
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
        if (cleanApiBase()) {
          const apiRes = await callCustomQishuiApi(`/search?q=${encodeURIComponent(kw)}`).catch(() => null);
          const list = (apiRes && (apiRes.tracks || apiRes.data || apiRes.list)) || [];
          if (Array.isArray(list) && list.length) {
            searchResults = list.map(normalizeQishuiTrack).filter(Boolean);
            return;
          }
        }
        // Zero-config fallback: instant search via MELUNE catalog so Search always works out-of-the-box!
        const res = await ctx.kugou.searchSongs(kw, 1, 25);
        searchResults = ((res && res.songs) || []).map((s) => ({
          qishuiId: `trend_${s.hash || s.id}`,
          title: s.title,
          artist: s.artist,
          album: s.album || '',
          coverUrl: s.coverUrl || '',
          duration: s.duration || 0,
          directUrl: '',
        }));
      } catch {
        searchResults = [];
        ctx.ui.toast('搜索失败，请检查网络连接');
      } finally {
        searching = false;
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
      const name = selectedPlaylist.name || '汽水音乐歌单';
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

    ctx.registerAudioResolver({
      id: 'melune-qishui-music',
      label: '汽水音乐扩展源',
      async searchCandidates(song) {
        if (!prefs.enableAsAudioSource || !cleanApiBase()) return [];
        const kw = `${song.title} ${String(song.artist || '').split(/[/、&,，]+/)[0] || ''}`.trim();
        const apiRes = await callCustomQishuiApi(`/search?q=${encodeURIComponent(kw)}`).catch(() => null);
        const list = (apiRes && (apiRes.tracks || apiRes.data || apiRes.list)) || [];
        return list
          .map(normalizeQishuiTrack)
          .filter(Boolean)
          .slice(0, 3)
          .map((t) => ({
            id: `external:qishui:${t.qishuiId}`,
            channel: 'external',
            channelLabel: '汽水音乐直连',
            provider: 'custom',
            sourcePlatform: 'qishui',
            externalId: t.qishuiId,
            title: t.title,
            artist: t.artist,
            album: t.album,
            duration: t.duration,
            quality: prefs.quality === 'highest' ? 'flac' : '320',
            score: 0.85,
          }));
      },
      async resolveCandidate(cand) {
        if (!cand || cand.sourcePlatform !== 'qishui' || !cand.externalId) return null;
        return resolveCustomQishuiPlayUrl(cand.externalId);
      },
      async resolveFallback(song, quality) {
        const rawId = String((song && song.id) || '');
        if (!rawId.startsWith('qishui_')) return null;
        const qId = rawId.slice(7);
        const custom = await resolveCustomQishuiPlayUrl(qId);
        if (custom && custom.url) return custom;
        // Seamless KuGou bridge for zero-config Qishui playlist playback (avoids 30s preview trap!)
        const bridged = await matchToKugouSong(song).catch(() => null);
        const bridgedStream = await resolveKugouUrlViaHost(bridged, quality);
        if (bridgedStream && bridgedStream.url) {
          return { ...bridgedStream, sourceTag: '汽水歌单 · 弥音桥接' };
        }
        return null;
      },
    });

    if (typeof ctx.registerSearchProvider === 'function') {
      ctx.registerSearchProvider({
        id: 'melune-qishui-music',
        label: '汽水音乐',
        badge: '汽水',
        async search(query, page = 1, pageSize = 25) {
          const kw = String(query || '').trim();
          if (!kw) return { songs: [], total: 0 };
          if (cleanApiBase()) {
            const apiRes = await callCustomQishuiApi(`/search?q=${encodeURIComponent(kw)}`).catch(() => null);
            const list = (apiRes && (apiRes.tracks || apiRes.data || apiRes.list)) || [];
            if (Array.isArray(list) && list.length) {
              const songs = list
                .map(normalizeQishuiTrack)
                .filter(Boolean)
                .map((t) => ({
                  id: `qishui_${t.qishuiId}`,
                  hash: '',
                  title: t.title,
                  artist: t.artist,
                  album: t.album || '',
                  coverUrl: t.coverUrl || '',
                  duration: t.duration || 0,
                  sourcePluginId: 'melune-qishui-music',
                  sourceTag: '汽水音乐',
                }));
              return { songs, total: songs.length };
            }
          }
          const kgRes = await ctx.kugou.searchSongs(kw, page, pageSize).catch(() => ({ songs: [], total: 0 }));
          const songs = ((kgRes && kgRes.songs) || []).map((s) => ({
            ...s,
            sourcePluginId: 'melune-qishui-music',
            sourceTag: '汽水 · 弥音曲库',
          }));
          return { songs, total: Number((kgRes && kgRes.total) || songs.length) || songs.length };
        },
      });
    }

    void hydrateTrendingCovers();
    if (activeCookie()) void fetchQishuiProfileAndPlaylists();

    ctx.registerPanel({
      getBadge() {
        if (importing.active) return { text: `导入 ${importing.done}/${importing.total}`, tone: 'accent' };
        if (activeCookie()) return { text: (auth && auth.nickname) || '已登录', tone: 'success' };
        if (cleanApiBase()) return { text: 'API 已连接', tone: 'success' };
        return { text: '免登录直读', tone: 'accent' };
      },

      render() {
        const hasCustomApi = Boolean(cleanApiBase());
        const loggedIn = Boolean(activeCookie());
        const sections = [
          {
            blocks: [
              {
                type: 'segmented',
                id: 'qishuiTab',
                value: activeTab,
                action: 'switchTab',
                options: [
                  { id: 'browse', label: '发现与歌单' },
                  { id: 'search', label: '搜索' },
                  { id: 'connect', label: loggedIn ? '账号/链接' : '扫码/链接' },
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
                    ? '正在读取曲目列表…'
                    : `共 ${selectedPlaylist.tracks.length} 首 · 点单曲即刻无损播放`,
                  coverUrl: heroCover,
                  tone: 'teal',
                  badge: selectedPlaylist.isChart ? '汽水热榜' : '汽水歌单',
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
                  items: selectedPlaylist.tracks.slice(0, 150).map((t, idx) => ({
                    id: t.qishuiId,
                    rank: selectedPlaylist.isChart ? idx + 1 : undefined,
                    title: t.title,
                    artist: [t.artist, t.album].filter(Boolean).join(' · '),
                    coverUrl: t.coverUrl,
                    badge: t.duration ? `${Math.floor(t.duration / 60)}:${String(t.duration % 60).padStart(2, '0')}` : undefined,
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
                      tone: 'teal',
                      avatarUrl: auth.avatar || undefined,
                      title: (auth && auth.nickname) || '汽水音乐用户',
                      badge: auth && auth.isVip ? '汽水 VIP' : '已登录',
                      subtitle: `已同步 ${userPlaylists.length} 个个人歌单 · 无感桥接弥音无损音源`,
                      primaryAction: { label: '刷新', action: 'refreshUserPlaylists', loading: loadingUserPlaylists },
                      secondaryAction: { label: '账号', action: 'switchTab', payload: { value: 'connect' } },
                    }
                  : {
                      type: 'hero-banner',
                      compact: true,
                      tone: 'teal',
                      title: '汽水音乐已就绪',
                      badge: '免登录直解',
                      subtitle: '一键官方网页登录同步红心与自建歌单，或粘贴分享链接直听',
                      primaryAction: { label: '去登录', action: 'switchTab', payload: { value: 'connect' } },
                    },
              ],
            });

            if (userPlaylists.length) {
              sections.push({
                blocks: [
                  {
                    type: 'compact-header',
                    title: `${(auth && auth.nickname) || '我的'} 汽水歌单`,
                    subtitle: `已同步 ${userPlaylists.length} 个个人歌单 · 播放无缝桥接弥音无损音源`,
                    primaryAction: { label: '刷新', action: 'refreshUserPlaylists', loading: loadingUserPlaylists },
                  },
                  {
                    type: 'media-grid',
                    columns: 3,
                    items: userPlaylists.slice(0, 12).map((pl) => ({
                      id: pl.id,
                      title: pl.name,
                      subtitle: pl.trackCount ? `${pl.trackCount} 首` : '汽水歌单',
                      badge: '我的',
                      coverUrl: pl.coverUrl,
                      placeholderColor: '#00c9a7',
                      action: 'openQishuiPlaylistId',
                      payload: { id: pl.id, name: pl.name },
                    })),
                  },
                ],
              });
            }

            if (savedPlaylists.length) {
              sections.push({
                blocks: [
                  {
                    type: 'compact-header',
                    title: '我导入的汽水歌单',
                    subtitle: `已保存 ${savedPlaylists.length} 个汽水分享歌单`,
                    primaryAction: { label: '解析新链接', action: 'switchTab', payload: { value: 'connect' } },
                  },
                  {
                    type: 'media-grid',
                    columns: 3,
                    items: savedPlaylists.slice(0, 9).map((pl) => ({
                      id: pl.id,
                      title: pl.name,
                      subtitle: `${pl.trackCount} 首`,
                      badge: '汽水',
                      coverUrl: pl.coverUrl,
                      placeholderColor: '#00c9a7',
                      action: 'openSavedPlaylist',
                      payload: { id: pl.id },
                    })),
                  },
                ],
              });
            }

            if (apiRecommended.length) {
              sections.push({
                blocks: [
                  { type: 'compact-header', title: '汽水音乐每日推荐', subtitle: '来自你的自建 qishui-api 服务' },
                  {
                    type: 'media-grid',
                    columns: 3,
                    items: apiRecommended.map((p) => ({
                      id: p.id,
                      title: p.name,
                      subtitle: p.sub,
                      coverUrl: p.coverUrl,
                      placeholderColor: '#00c9a7',
                      action: 'openQishuiPlaylistId',
                      payload: { id: p.id, name: p.name },
                    })),
                  },
                ],
              });
            }

            sections.push({
              blocks: [
                {
                  type: 'compact-header',
                  title: '汽水 × 抖音热播精选',
                  subtitle: '开箱免登录直听 · 点进歌单即可一键迁入弥音',
                  secondaryAction: { label: '粘贴链接', action: 'switchTab', payload: { value: 'connect' } },
                },
                {
                  type: 'media-grid',
                  columns: 3,
                  items: trendingCards.map((c) => ({
                    id: c.id,
                    title: c.name,
                    subtitle: c.sub,
                    badge: '热榜',
                    coverUrl: c.coverUrl,
                    placeholderColor: c.color,
                    action: 'openTrending',
                    payload: { qqTopId: c.qqTopId, name: c.name },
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
                id: 'qsSearch',
                placeholder: hasCustomApi ? '通过自建 qishui-api 搜索汽水曲库…' : '搜索抖音热歌、汽水热门曲目或歌手…',
                value: searchQuery,
                action: 'search',
                clearAction: 'clearSearch',
                submitLabel: searching ? '搜索中' : '搜索',
              },
              {
                type: 'filter-chips',
                items: HOT_KEYWORDS.map((kw) => ({
                  id: `qskw-${kw}`,
                  label: kw,
                  active: searchQuery === kw,
                  action: 'search',
                  payload: { value: kw },
                })),
              },
              {
                type: 'track-list',
                title: searchResults.length ? `搜索结果（${searchResults.length}）` : undefined,
                emptyText: searching ? '正在检索曲目…' : searchQuery ? '未找到匹配曲目' : '输入歌名或点选上方抖音热词',
                items: searchResults.map((t, idx) => ({
                  id: t.qishuiId,
                  title: t.title,
                  artist: [t.artist, t.album].filter(Boolean).join(' · '),
                  coverUrl: t.coverUrl,
                  badge: t.duration ? `${Math.floor(t.duration / 60)}:${String(t.duration % 60).padStart(2, '0')}` : undefined,
                  badgeTone: 'muted',
                  action: 'playSearchAt',
                  payload: { index: idx },
                })),
              },
            ],
          });
        } else if (activeTab === 'connect') {
          // #1 Primary Zero-Login Flow: Share Link Importer (100% reliable, zero ByteDance 2046风控)
          sections.push({
            blocks: [
              {
                type: 'hero-banner',
                compact: true,
                tone: 'teal',
                title: '免登录直解汽水歌单 / 单曲',
                subtitle: '在汽水音乐 App 点「分享 → 复制链接」粘贴即可解析全量曲目并 4 并发迁入弥音，完全绕开字节 2046 风控',
                badge: '零风控 · 推荐',
              },
              {
                type: 'text-input',
                id: 'qsLinkInput',
                label: '粘贴汽水音乐歌单或单曲分享口令 / 短链',
                placeholder: '支持直接粘贴整段汽水分享口令、短链或歌单 ID…',
                value: linkInput,
                action: 'openLink',
                submitLabel: parsingLink ? '解析中…' : '立即解析',
                clearable: true,
              },
            ],
          });

          if (loggedIn) {
            sections.push({
              blocks: [
                {
                  type: 'hero-banner',
                  tone: 'teal',
                  avatarUrl: auth.avatar || undefined,
                  title: (auth && auth.nickname) || '已登录汽水音乐',
                  subtitle: auth && auth.isVip
                    ? '汽水 VIP 已连接 · 已自动同步你的个人「我喜欢」与自建歌单，播放无缝桥接弥音无损音源。'
                    : '已登录汽水账号 · 支持同步个人歌单与解析任意汽水分享链接。',
                  badge: auth && auth.isVip ? '汽水 VIP' : '已登录',
                  stats: [
                    { label: '已同步歌单', value: String(userPlaylists.length) },
                    { label: '播流通道', value: hasCustomApi ? '自建 API' : '无损桥接' },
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
                  type: 'compact-header',
                  title: '抖音 / 汽水账号网页登录',
                  subtitle: '打开抖音官方网页完成登录并自动回传并实时核验汽水个人歌单',
                  badge: '需核验',
                },
                ...(qrState.statusText && !(qrState.imageUrl || qrState.value)
                  ? [{ type: 'notice', text: qrState.statusText, tone: qrState.status === 'error' ? 'warning' : 'info' }]
                  : []),
                ...(lastAuthDiag && !qrState.statusText
                  ? [{ type: 'notice', text: lastAuthDiag, tone: 'warning' }]
                  : []),
                {
                  type: 'button-row',
                  buttons: [
                    {
                      id: 'qsWebLogin',
                      label: webLoginBusy ? '登录窗已打开…' : '打开抖音官方网页登录',
                      action: 'startWebLogin',
                      variant: 'primary',
                    },
                  ],
                },
              ],
            });
          }

          sections.push({
            blocks: [
              {
                type: 'collapsible',
                id: 'qsCustomApiFold',
                title: hasCustomApi ? '已连接自建 qishui-api · Cookie / 实验性扫码' : '进阶：Cookie 智能粘贴 / 实验性协议扫码 / 自建 API',
                badge: hasCustomApi ? '已配置' : '进阶',
                defaultOpen: suggestCookieFallback || Boolean(qrState.imageUrl || qrState.value),
                blocks: [
                  {
                    type: 'text-input',
                    id: 'qsCookieInput',
                    label: '汽水 Cookie 或裸 sessionid（自动识别 Cookie: 前缀 / JSON 导出）',
                    placeholder: '粘贴含 sessionid / sid_tt 的汽水 Cookie，或直接粘贴 sessionid 值',
                    value: cookieDraft,
                    action: 'saveCookie',
                    submitLabel: '校验并同步',
                    clearable: true,
                  },
                  {
                    type: 'text-input',
                    id: 'qsApiBaseInput',
                    label: '自建开源 qishui-api 地址（直出汽水原流，可选）',
                    placeholder: '例如 http://192.168.1.10:3000（留空则走纯本地无损桥接）',
                    value: apiBaseDraft,
                    action: 'saveApiBase',
                    submitLabel: '保存地址',
                    clearable: true,
                  },
                  ...(qrState.imageUrl || qrState.value
                    ? [
                        {
                          type: 'qr-card',
                          id: 'qishuiQrLoginCard',
                          value: qrState.value || '',
                          imageUrl: qrState.imageUrl || undefined,
                          title: '实验性协议扫码（字节 2046 风控限制）',
                          statusText: qrState.statusText,
                          subtitle: '说明：字节通行证对非官方桌面端常触发 2046 二次滑块，如命中请使用上方免登录分享链接或 Cookie。',
                          actionLabel: '刷新二维码',
                          action: 'startQr',
                        },
                      ]
                    : [
                        {
                          type: 'button-row',
                          buttons: [
                            { id: 'qsStartQr', label: '实验性协议扫码（易命中 2046）', action: 'startQr', variant: 'secondary' },
                          ],
                        },
                      ]),
                ],
              },
            ],
          });
        } else {
          sections.push({
            blocks: [
              {
                type: 'toggle',
                id: 'qsEnableSource',
                label: '作为弥音解灰 / 换源音源通道',
                sub: hasCustomApi ? '已连接自建 qishui-api，可用于解灰检索与高品播流' : '配置自建 qishui-api 后可用于解灰换源；未配置时汽水歌单自动无感桥接播放',
                value: Boolean(prefs.enableAsAudioSource),
                action: 'toggleAudioSource',
              },
              {
                type: 'filter-chips',
                title: '首选汽水播流档位（连接自建 API 时生效）',
                items: [
                  { id: 'qs-med', label: '标准', active: prefs.quality === 'medium', action: 'setQuality', payload: { quality: 'medium' } },
                  { id: 'qs-high', label: '极高', active: prefs.quality === 'higher', action: 'setQuality', payload: { quality: 'higher' } },
                  { id: 'qs-max', label: '最高无损', active: prefs.quality === 'highest', action: 'setQuality', payload: { quality: 'highest' } },
                ],
              },
              ...(hasCustomApi
                ? [
                    {
                      type: 'button-row',
                      buttons: [{ id: 'qsClearApi', label: '断开自建 API 并恢复纯本地模式', action: 'clearCustomApi', variant: 'secondary' }],
                    },
                  ]
                : []),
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
          await startQishuiWebLogin();
          return;
        }
        if (action === 'startQr') {
          await startQishuiQrLogin();
          return;
        }
        if (action === 'refreshUserPlaylists') {
          const ok = await fetchQishuiProfileAndPlaylists();
          if (!ok) ctx.ui.toast('未拉取到汽水个人歌单，请检查登录态或 Cookie');
          return;
        }
        if (action === 'logout') {
          stopQrPolling();
          auth = { cookie: '', userId: '', nickname: '', avatar: '', isVip: false };
          prefs = { ...prefs, cookie: '' };
          cookieDraft = '';
          userPlaylists = [];
          qrState = { imageUrl: '', value: '', status: 'idle', statusText: '' };
          await ctx.storage.set(STORAGE_AUTH_KEY, auth);
          await ctx.storage.set(STORAGE_PREFS_KEY, prefs);
          ctx.ui.toast('已退出汽水音乐登录');
          ctx.ui.refreshPanel();
          return;
        }
        if (action === 'openTrending' && payload && payload.qqTopId) {
          const hitCard = trendingCards.find((c) => c.qqTopId === Number(payload.qqTopId));
          selectedPlaylist = {
            id: `trend_${payload.qqTopId}`,
            name: String(payload.name || '抖音热播'),
            coverUrl: (hitCard && hitCard.coverUrl) || '',
            isChart: true,
            tracks: [],
            loading: true,
          };
          activeTab = 'browse';
          ctx.ui.refreshPanel();
          try {
            const tracks = await fetchTrendingCollectionTracks(Number(payload.qqTopId));
            selectedPlaylist = { ...selectedPlaylist, tracks, loading: false };
          } catch {
            ctx.ui.toast('加载热播精选失败，请稍后重试');
            selectedPlaylist = { ...selectedPlaylist, loading: false };
          }
          ctx.ui.refreshPanel();
          return;
        }
        if (action === 'openSavedPlaylist' && payload && payload.id) {
          const hit = savedPlaylists.find((p) => p.id === String(payload.id));
          if (hit && Array.isArray(hit.tracks) && hit.tracks.length) {
            selectedPlaylist = { id: hit.id, name: hit.name, coverUrl: hit.coverUrl, tracks: hit.tracks, loading: false };
            activeTab = 'browse';
            ctx.ui.refreshPanel();
            return;
          }
          await openQishuiShareLink(`https://music.douyin.com/qishui/share/playlist?playlist_id=${payload.id}`);
          return;
        }
        if (action === 'openQishuiPlaylistId' && payload && payload.id) {
          await openQishuiShareLink(`https://music.douyin.com/qishui/share/playlist?playlist_id=${payload.id}`);
          return;
        }
        if (action === 'closePlaylist') {
          selectedPlaylist = null;
          ctx.ui.refreshPanel();
          return;
        }
        if (action === 'playPlaylistAt' && payload && selectedPlaylist) {
          await playQishuiTrackList(selectedPlaylist.tracks, Number(payload.index || 0));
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
          await playQishuiTrackList(searchResults, Number(payload.index || 0));
          return;
        }
        if (action === 'openLink') {
          await openQishuiShareLink(payload && payload.value);
          return;
        }
        if (action === 'saveApiBase') {
          const val = String((payload && payload.value) || '').trim().replace(/\/+$/, '');
          if (val && !/^https?:\/\//i.test(val)) {
            ctx.ui.toast('服务地址需以 http:// 或 https:// 开头');
            return;
          }
          apiBaseDraft = val;
          prefs = { ...prefs, apiBase: val };
          await ctx.storage.set(STORAGE_PREFS_KEY, prefs);
          ctx.ui.toast(val ? '已保存自建 qishui-api 地址' : '已切换回纯本地免配置模式');
          void hydrateTrendingCovers();
          ctx.ui.refreshPanel();
          return;
        }
        if (action === 'saveCookie') {
          const val = normalizePastedCookie((payload && payload.value) || '');
          cookieDraft = val;
          lastAuthDiag = '';
          if (val) {
            prefs = { ...prefs, cookie: val };
            auth = { ...auth, cookie: val };
            await ctx.storage.set(STORAGE_PREFS_KEY, prefs);
            await ctx.storage.set(STORAGE_AUTH_KEY, auth);
            ctx.ui.toast('正在校验汽水 Cookie 并拉取歌单…');
            const ok = await fetchQishuiProfileAndPlaylists();
            if (ok) {
              suggestCookieFallback = false;
              activeTab = 'browse';
              ctx.ui.haptic('success');
              ctx.ui.toast(`已同步汽水账号：${auth.nickname || '汽水用户'}${userPlaylists.length ? `（${userPlaylists.length} 个歌单）` : ''}`);
            } else {
              // Revert invalid cookie so badge doesn't falsely claim logged-in!
              auth = { cookie: '', userId: '', nickname: '', avatar: '', isVip: false };
              prefs = { ...prefs, cookie: '' };
              await ctx.storage.set(STORAGE_AUTH_KEY, auth);
              await ctx.storage.set(STORAGE_PREFS_KEY, prefs);
              suggestCookieFallback = true;
              ctx.ui.toast(lastAuthDiag || 'Cookie 校验未通过，请确认包含有效的 sessionid', 3800);
            }
            ctx.ui.refreshPanel();
          } else {
            auth = { cookie: '', userId: '', nickname: '', avatar: '', isVip: false };
            prefs = { ...prefs, cookie: '' };
            userPlaylists = [];
            await ctx.storage.set(STORAGE_PREFS_KEY, prefs);
            await ctx.storage.set(STORAGE_AUTH_KEY, auth);
            ctx.ui.toast('已清空汽水 Cookie');
            ctx.ui.refreshPanel();
          }
          return;
        }
        if (action === 'clearCustomApi') {
          apiBaseDraft = '';
          cookieDraft = '';
          apiRecommended = [];
          prefs = { ...prefs, apiBase: '', cookie: '' };
          await ctx.storage.set(STORAGE_PREFS_KEY, prefs);
          ctx.ui.toast('已断开自建 API，恢复纯本地模式');
          ctx.ui.refreshPanel();
          return;
        }
        if (action === 'toggleAudioSource') {
          prefs = { ...prefs, enableAsAudioSource: !prefs.enableAsAudioSource };
          await ctx.storage.set(STORAGE_PREFS_KEY, prefs);
          ctx.ui.refreshPanel();
          return;
        }
        if (action === 'setQuality' && payload && payload.quality) {
          prefs = { ...prefs, quality: String(payload.quality) };
          await ctx.storage.set(STORAGE_PREFS_KEY, prefs);
          ctx.ui.refreshPanel();
        }
      },
    });
  },
});
