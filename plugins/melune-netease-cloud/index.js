// melune-netease-cloud v1.6.0 (melune-ext/v1)
// Apple Music Editorial Poster-Wall & Playlist Cover Hero Workbench for NetEase Cloud Music:
// - Official In-App WebView Login (`ctx.auth.openWebLogin`) on music.163.com — cleanly resolves -462 risk checks
// - Compact profile ribbon + editorial playlist/chart cover hero + tabular rank badges
// - Built-in zero-login NetEase search + registers MELUNE main Search Bar provider
// - Zero-login Playlist / Profile Share Link & UID direct reader + 4-concurrency importer
// - Collapsible PC Desktop QR Login (type: 3 + persistent 52-hex deviceId) & MUSIC_U Cookie Login
// - Direct NetEase high-quality / lossless FLAC audio.resolver

module.exports = defineMelunePlugin({
  async setup(ctx) {
    const STORAGE_AUTH_KEY = 'ncm.auth.v1';
    const STORAGE_PREFS_KEY = 'ncm.prefs.v1';
    const STORAGE_DEVICE_KEY = 'ncm.device.v2';
    const STORAGE_PUBLIC_KEY = 'ncm.public.v1';
    const EAPI_KEY = 'e82ckenh8dichen8';
    const NCM_PC_APPVER = '3.0.18.203152';
    const NCM_PC_VERSIONCODE = '3001800';
    const NCM_PC_OSVER = 'Microsoft-Windows-10-Professional-build-22631-64bit';
    const NCM_PC_UA =
      'Mozilla/5.0 (Windows NT 10.0; WOW64) AppleWebKit/537.36 (KHTML, like Gecko) Safari/537.36 Chrome/91.0.4472.164 NeteaseMusicDesktop/3.0.18.203152';

    const CURATED_CHARTS = [
      { id: '19723756', name: '云音乐飙升榜', sub: '每日急速升温', color: '#e11d48', coverUrl: '' },
      { id: '3778678', name: '云音乐热歌榜', sub: '全网高热金曲', color: '#ea580c', coverUrl: '' },
      { id: '3779629', name: '云音乐新歌榜', sub: '每日新声首发', color: '#2563eb', coverUrl: '' },
      { id: '2884035', name: '网易原创歌曲榜', sub: '独立原创佳作', color: '#7c3aed', coverUrl: '' },
      { id: '2250011882', name: '抖音排行榜', sub: '短视频热播单曲', color: '#0891b2', coverUrl: '' },
      { id: '3136952023', name: '华语怀旧经典', sub: '时光沉淀好歌', color: '#b45309', coverUrl: '' },
    ];
    const HOT_KEYWORDS = ['周杰伦', '王菲', '陈奕迅', '林俊杰', '邓紫棋', '陶喆', '粤语经典', '日系轻音'];

    function randomHex(len, upper) {
      const chars = upper ? '0123456789ABCDEF' : '0123456789abcdef';
      let out = '';
      for (let i = 0; i < len; i += 1) {
        out += chars[Math.floor(Math.random() * 16)];
      }
      return out;
    }

    let deviceProfile = await ctx.storage.get(STORAGE_DEVICE_KEY, null);
    if (!deviceProfile || !/^[0-9A-F]{32,64}$/.test(String(deviceProfile.deviceId || ''))) {
      deviceProfile = {
        deviceId: randomHex(52, true),
        nmtid: randomHex(32, false),
        createdAt: Date.now(),
      };
      await ctx.storage.set(STORAGE_DEVICE_KEY, deviceProfile);
    }

    let auth = await ctx.storage.get(STORAGE_AUTH_KEY, {
      musicU: '',
      uid: '',
      nickname: '',
      avatar: '',
      vipType: 0,
    });
    let publicProfile = await ctx.storage.get(STORAGE_PUBLIC_KEY, {
      uid: '',
      nickname: '',
    });
    let prefs = await ctx.storage.get(STORAGE_PREFS_KEY, {
      enableAsAudioSource: true,
      level: 'lossless',
    });

    let activeTab = 'browse'; // 'browse' | 'search' | 'connect' | 'settings'
    let qrState = { unikey: '', url: '', status: 'idle', statusText: '' };
    let qrPollTimer = null;
    let webLoginBusy = false;
    let manualCookieInput = '';
    let linkInput = '';
    let parsingLink = false;
    let searchQuery = '';
    let searching = false;
    let searchResults = [];
    let playlists = [];
    let loadingPlaylists = false;
    let chartCards = CURATED_CHARTS.map((c) => ({ ...c }));
    let selectedPlaylist = null;
    let importing = { active: false, playlistName: '', done: 0, total: 0, matched: 0, statusText: '' };

    function stopQrPolling() {
      if (qrPollTimer) {
        clearInterval(qrPollTimer);
        qrPollTimer = null;
      }
    }

    async function startNeteaseWebLogin() {
      if (!ctx.auth || typeof ctx.auth.openWebLogin !== 'function') {
        ctx.ui.toast('请先更新弥音客户端至 v2.8.3-beta.6 以上，即可使用官方网页安全登录', 3600);
        return;
      }
      if (webLoginBusy) return;
      stopQrPolling();
      webLoginBusy = true;
      ctx.ui.refreshPanel();
      try {
        const res = await ctx.auth.openWebLogin({
          url: 'https://music.163.com/#/login',
          title: '网易云音乐官方网页登录',
          cookieUrls: [
            'https://music.163.com/',
            'https://interface.music.163.com/',
            'https://163.com/',
          ],
          requiredCookieGroups: [['MUSIC_U']],
          userAgent:
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
          clearExistingCookies: true,
        });
        if (!res || !res.ok) {
          if (res && !res.cancelled && res.error) {
            ctx.ui.toast(res.error, 3400);
          }
          return;
        }
        const captured =
          String((res.cookies && res.cookies.MUSIC_U) || extractMusicU(res.cookie) || '').trim();
        if (captured.length < 16) {
          ctx.ui.toast('已关闭窗口但未获取到有效 MUSIC_U，请重试', 3200);
          return;
        }
        auth = { ...auth, musicU: captured };
        await ctx.storage.set(STORAGE_AUTH_KEY, auth);
        const ok = await fetchAccountProfile();
        if (!ok) {
          auth = { musicU: '', uid: '', nickname: '', avatar: '', vipType: 0 };
          await ctx.storage.set(STORAGE_AUTH_KEY, auth);
          ctx.ui.toast('获取网易云账号资料失败，请重试登录', 3200);
          return;
        }
        activeTab = 'browse';
        ctx.ui.haptic('success');
        ctx.ui.toast(`网易云官方网页登录成功：${auth.nickname}`);
        await loadUserPlaylists();
      } catch (e) {
        ctx.ui.toast(`官方网页登录失败：${(e && e.message) || '请重试'}`, 3400);
      } finally {
        webLoginBusy = false;
        ctx.ui.refreshPanel();
      }
    }

    function buildCookieHeader() {
      const parts = [
        'os=pc',
        `appver=${NCM_PC_APPVER}`,
        'channel=netease',
        `osver=${NCM_PC_OSVER}`,
        `deviceId=${deviceProfile.deviceId}`,
        `NMTID=${deviceProfile.nmtid}`,
      ];
      if (auth && auth.musicU) parts.push(`MUSIC_U=${auth.musicU}`);
      return parts.join('; ');
    }

    function extractMusicU(sources) {
      const list = Array.isArray(sources) ? sources : [sources];
      for (const raw of list) {
        const text = String(raw || '');
        if (!text) continue;
        for (const seg of text.split(/[\r\n;]+/)) {
          const m = /^\s*MUSIC_U=([^;\s,]+)/i.exec(seg);
          if (m && m[1] && m[1].trim().length >= 16) return m[1].trim();
        }
        const fb = /MUSIC_U=([^;\s\r\n,]+)/i.exec(text);
        if (fb && fb[1] && fb[1].trim().length >= 16) return fb[1].trim();
      }
      return '';
    }

    async function eapiPost(apiPath, payload = {}) {
      if (!ctx.crypto || typeof ctx.crypto.md5Hex !== 'function' || typeof ctx.crypto.aes128EcbHex !== 'function') {
        throw new Error('当前客户端版本不支持 EAPI 加密引擎，请升级弥音');
      }
      const seq = String(Math.floor(Math.random() * 1000)).padStart(4, '0');
      const headerObj = {
        osver: NCM_PC_OSVER,
        deviceId: deviceProfile.deviceId,
        os: 'pc',
        appver: NCM_PC_APPVER,
        versioncode: NCM_PC_VERSIONCODE,
        channel: 'netease',
        requestId: `${Date.now()}_${seq}`,
        ...(auth && auth.musicU ? { MUSIC_U: auth.musicU } : {}),
      };
      const bodyObj = { ...payload, e_r: false, header: JSON.stringify(headerObj) };
      const text = JSON.stringify(bodyObj);
      const digest = ctx.crypto.md5Hex(`nobody${apiPath}use${text}md5forencrypt`);
      const paramsHex = ctx.crypto.aes128EcbHex(`${apiPath}-36cd479b6b5-${text}-36cd479b6b5-${digest}`, EAPI_KEY);
      const eapiUrl = `https://interface.music.163.com${apiPath.replace(/^\/api\//, '/eapi/')}`;

      const res = await ctx.http.request({
        method: 'POST',
        url: eapiUrl,
        headers: {
          'User-Agent': NCM_PC_UA,
          Referer: 'https://music.163.com',
          'Content-Type': 'application/x-www-form-urlencoded',
          Cookie: buildCookieHeader(),
        },
        body: `params=${encodeURIComponent(paramsHex)}`,
        connectTimeoutMs: 7000,
        readTimeoutMs: 12000,
      });

      let json = null;
      try {
        json = res && res.body ? JSON.parse(res.body) : null;
      } catch {
        json = null;
      }
      const headerCookies = [];
      if (res && Array.isArray(res.setCookies)) headerCookies.push(...res.setCookies);
      if (res && res.headers && typeof res.headers['set-cookie'] === 'string') {
        headerCookies.push(res.headers['set-cookie']);
      }
      return { status: res ? res.status : 0, json, setCookies: headerCookies };
    }

    function normalizeNcmTrack(raw) {
      if (!raw || !raw.id || !raw.name) return null;
      const artists = Array.isArray(raw.ar)
        ? raw.ar.map((a) => String((a && a.name) || '').trim()).filter(Boolean)
        : Array.isArray(raw.artists)
          ? raw.artists.map((a) => String((a && a.name) || '').trim()).filter(Boolean)
          : [];
      return {
        ncmId: String(raw.id),
        title: String(raw.name || '').trim(),
        artist: artists.join(' / ') || '未知歌手',
        album: String(((raw.al && raw.al.name) || (raw.album && raw.album.name) || '')).trim(),
        coverUrl: String(((raw.al && raw.al.picUrl) || '')).replace(/^http:\/\//i, 'https://'),
        duration: Math.round(Number(raw.dt || raw.duration || 0) / 1000),
      };
    }

    async function hydrateChartCovers() {
      try {
        const res = await eapiPost('/api/toplist', {});
        const list = (res && res.json && Array.isArray(res.json.list) && res.json.list) || [];
        if (!list.length) return;
        const coverMap = new Map();
        for (const item of list) {
          if (item && item.id && item.coverImgUrl) {
            coverMap.set(String(item.id), {
              coverUrl: String(item.coverImgUrl).replace(/^http:\/\//i, 'https://'),
              sub: String(item.updateFrequency || '').trim(),
            });
          }
        }
        chartCards = chartCards.map((c) => {
          const hit = coverMap.get(c.id);
          return hit ? { ...c, coverUrl: hit.coverUrl, sub: hit.sub || c.sub } : c;
        });
        ctx.ui.refreshPanel();
      } catch {
        // non-fatal
      }
    }

    async function fetchAccountProfile() {
      const res = await eapiPost('/api/nuser/account/get', {});
      const profile = res && res.json && res.json.profile;
      const account = res && res.json && res.json.account;
      if (!profile || !profile.userId) return false;
      auth = {
        ...auth,
        uid: String(profile.userId),
        nickname: String(profile.nickname || `网易云用户 ${profile.userId}`),
        avatar: String(profile.avatarUrl || ''),
        vipType: Number((account && account.vipType) || profile.vipType || 0),
      };
      await ctx.storage.set(STORAGE_AUTH_KEY, auth);
      return true;
    }

    async function loadUserPlaylists(targetUidOverride) {
      const targetUid = String(targetUidOverride || (auth && auth.uid) || (publicProfile && publicProfile.uid) || '').trim();
      if (!targetUid) return false;
      loadingPlaylists = true;
      ctx.ui.refreshPanel();
      try {
        const res = await eapiPost('/api/user/playlist', {
          uid: Number(targetUid),
          limit: 60,
          offset: 0,
          includeVideo: false,
        });
        const list = (res && res.json && Array.isArray(res.json.playlist) && res.json.playlist) || [];
        playlists = list.map((pl) => ({
          id: String(pl.id),
          name: String(pl.name || '未命名歌单'),
          coverUrl: String(pl.coverImgUrl || '').replace(/^http:\/\//i, 'https://'),
          trackCount: Number(pl.trackCount || 0),
          creator: String((pl.creator && pl.creator.nickname) || ''),
          isOwned: String((pl.creator && pl.creator.userId) || '') === String(targetUid),
        }));
        if (!auth.musicU && list.length > 0) {
          const owned = list.find((pl) => String((pl.creator && pl.creator.userId) || '') === String(targetUid));
          const nick = String((owned && owned.creator && owned.creator.nickname) || publicProfile.nickname || `UID ${targetUid}`);
          publicProfile = { uid: targetUid, nickname: nick };
          await ctx.storage.set(STORAGE_PUBLIC_KEY, publicProfile);
        }
        return list.length > 0;
      } catch (e) {
        ctx.ui.toast(`拉取网易云歌单失败：${(e && e.message) || '请检查网络'}`);
        return false;
      } finally {
        loadingPlaylists = false;
        ctx.ui.refreshPanel();
      }
    }

    async function fetchNeteasePlaylistTracks(playlistId) {
      const detailRes = await eapiPost('/api/v6/playlist/detail', { id: Number(playlistId), n: 1000, s: 0 });
      const pl = detailRes && detailRes.json && detailRes.json.playlist;
      if (!pl) throw new Error('无法读取该网易云歌单（请确认歌单公开）');
      const trackIds = Array.isArray(pl.trackIds) ? pl.trackIds.map((t) => Number(t && t.id)).filter(Boolean) : [];
      const fallbackTracks = Array.isArray(pl.tracks) ? pl.tracks : [];
      if (!trackIds.length) {
        return {
          name: String(pl.name || '网易云歌单'),
          coverUrl: String(pl.coverImgUrl || '').replace(/^http:\/\//i, 'https://'),
          tracks: fallbackTracks.map(normalizeNcmTrack).filter(Boolean),
        };
      }
      const allTracks = [];
      const maxIds = trackIds.slice(0, 400);
      for (let i = 0; i < maxIds.length; i += 200) {
        const chunk = maxIds.slice(i, i + 200);
        const detail = await eapiPost('/api/v3/song/detail', { c: JSON.stringify(chunk.map((id) => ({ id }))) });
        const songs = (detail && detail.json && Array.isArray(detail.json.songs) && detail.json.songs) || [];
        for (const s of songs) {
          const norm = normalizeNcmTrack(s);
          if (norm) allTracks.push(norm);
        }
      }
      return {
        name: String(pl.name || '网易云歌单'),
        coverUrl: String(pl.coverImgUrl || '').replace(/^http:\/\//i, 'https://'),
        tracks: allTracks,
      };
    }

    async function openNeteasePlaylist(playlistId, playlistName) {
      const summary = playlists.find((p) => p.id === String(playlistId)) || chartCards.find((c) => c.id === String(playlistId));
      selectedPlaylist = {
        id: String(playlistId),
        name: playlistName || (summary && summary.name) || '网易云歌单',
        coverUrl: (summary && summary.coverUrl) || '',
        tracks: [],
        loading: true,
      };
      activeTab = 'browse';
      ctx.ui.refreshPanel();
      try {
        const res = await fetchNeteasePlaylistTracks(playlistId);
        if (selectedPlaylist && selectedPlaylist.id === String(playlistId)) {
          selectedPlaylist = {
            ...selectedPlaylist,
            name: res.name || selectedPlaylist.name,
            coverUrl: res.coverUrl || selectedPlaylist.coverUrl,
            tracks: res.tracks,
            loading: false,
          };
        }
      } catch (e) {
        ctx.ui.toast(`加载歌单失败：${(e && e.message) || '请稍后重试'}`);
        if (selectedPlaylist && selectedPlaylist.id === String(playlistId)) {
          selectedPlaylist = { ...selectedPlaylist, loading: false };
        }
      } finally {
        ctx.ui.refreshPanel();
      }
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
        const res = await eapiPost('/api/cloudsearch/pc', { s: kw, type: 1, limit: 30, offset: 0 });
        const list = (res && res.json && res.json.result && Array.isArray(res.json.result.songs) && res.json.result.songs) || [];
        searchResults = list.map(normalizeNcmTrack).filter(Boolean);
      } catch {
        searchResults = [];
        ctx.ui.toast('搜索网易云曲库失败，请稍后重试');
      } finally {
        searching = false;
        ctx.ui.refreshPanel();
      }
    }

    async function playNcmTrackList(tracks, startIndex) {
      if (!tracks || !tracks.length) return;
      if (!ctx.player || typeof ctx.player.playTracks !== 'function') {
        ctx.ui.toast('当前版本不支持插件直播，请升级弥音客户端');
        return;
      }
      const safeIdx = Math.max(0, Math.min(tracks.length - 1, Number(startIndex) || 0));
      const target = tracks[safeIdx];
      let firstUrl = '';
      try {
        const direct = await resolveNeteaseTrackUrl(target.ncmId, prefs.level === 'lossless' ? 'flac' : '320');
        if (direct && direct.url) firstUrl = direct.url;
      } catch {
        // fallback to audio.resolver / cross-source
      }
      const queueSongs = tracks.map((t, idx) => ({
        id: `ncm_${t.ncmId}`,
        hash: '',
        sourcePluginId: 'melune-netease-cloud',
        sourceTag: auth.musicU ? '网易云账号源' : '网易云音源',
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

    async function expandShortUrlIfNeeded(rawText) {
      const text = String(rawText || '').trim();
      const shortMatch = /https?:\/\/(?:163cn\.tv|163cn\.link)\/[A-Za-z0-9_-]+/i.exec(text);
      if (!shortMatch) return text;
      try {
        const res = await ctx.http.request({
          method: 'GET',
          url: shortMatch[0],
          headers: { 'User-Agent': NCM_PC_UA },
          connectTimeoutMs: 6000,
          readTimeoutMs: 8000,
        });
        const loc = (res && res.finalUrl) || (res && res.headers && (res.headers.location || res.headers.Location)) || '';
        const bodyUrl =
          res && typeof res.body === 'string'
            ? (res.body.match(/https?:\/\/(?:y\.)?music\.163\.com\/[^\s"'<>]+/i) || [])[0] || ''
            : '';
        return `${text} ${loc} ${bodyUrl}`.trim();
      } catch {
        return text;
      }
    }

    async function handlePublicLinkOrUidSubmit(rawValue) {
      const initial = String(rawValue || '').trim();
      if (!initial) {
        ctx.ui.toast('请粘贴网易云歌单链接、主页链接或 UID');
        return;
      }
      parsingLink = true;
      ctx.ui.refreshPanel();
      try {
        const expanded = await expandShortUrlIfNeeded(initial);
        const plMatch =
          /playlist(?:\?[^#\s]*?id=|\/)(\d+)/i.exec(expanded) ||
          /my\/m\/music\/playlist\?id=(\d+)/i.exec(expanded);
        if (plMatch && plMatch[1]) {
          linkInput = '';
          await openNeteasePlaylist(plMatch[1], '网易云分享歌单');
          return;
        }
        const userMatch =
          /user(?:\/home)?\?[^#\s]*?id=(\d+)/i.exec(expanded) ||
          /user\/(\d+)/i.exec(expanded);
        if (userMatch && userMatch[1]) {
          linkInput = '';
          selectedPlaylist = null;
          activeTab = 'browse';
          const ok = await loadUserPlaylists(userMatch[1]);
          ctx.ui.toast(ok ? `已免登录载入 ${playlists.length} 个公开歌单` : '未读取到公开歌单，请确认已设为公开');
          return;
        }
        const pureDigits = /^\d+$/.exec(expanded);
        if (pureDigits) {
          const numId = pureDigits[0];
          if (numId.length >= 9) {
            try {
              const res = await fetchNeteasePlaylistTracks(numId);
              if (res.tracks.length > 0) {
                linkInput = '';
                selectedPlaylist = { id: numId, name: res.name, coverUrl: res.coverUrl, tracks: res.tracks, loading: false };
                activeTab = 'browse';
                ctx.ui.refreshPanel();
                return;
              }
            } catch {
              // fall through to UID
            }
          }
          selectedPlaylist = null;
          activeTab = 'browse';
          const okUid = await loadUserPlaylists(numId);
          if (okUid) {
            linkInput = '';
            ctx.ui.toast(`已免登录载入 UID ${numId} 的 ${playlists.length} 个公开歌单`);
            return;
          }
          if (numId.length < 9) {
            linkInput = '';
            await openNeteasePlaylist(numId, '网易云歌单');
            return;
          }
        }
        ctx.ui.toast('未识别到网易云歌单链接或 UID，请在网易云点击「分享 → 复制链接」');
      } finally {
        parsingLink = false;
        ctx.ui.refreshPanel();
      }
    }

    async function startQrLogin() {
      stopQrPolling();
      qrState = { unikey: '', url: '', status: 'waiting', statusText: '正在生成 PC 通道安全二维码…' };
      ctx.ui.refreshPanel();
      try {
        const keyRes = await eapiPost('/api/login/qrcode/unikey', { type: 3 });
        const keyCode = Number((keyRes && keyRes.json && keyRes.json.code) || 0);
        const unikey = String((keyRes && keyRes.json && keyRes.json.unikey) || '').trim();
        if (keyCode === -462 || keyCode === 8821) {
          qrState = { unikey: '', url: '', status: 'blocked', statusText: `触发网易风控 (${keyCode})，建议改用上方免登录直读或 Cookie` };
          ctx.ui.refreshPanel();
          return;
        }
        if (!unikey) throw new Error('获取二维码凭证失败');
        qrState = {
          unikey,
          url: `https://music.163.com/login?codekey=${unikey}`,
          status: 'waiting',
          statusText: '建议用手机镜头直接扫电脑/另一台设备屏幕确认',
        };
        ctx.ui.refreshPanel();
        qrPollTimer = setInterval(async () => {
          if (!qrState.unikey || qrState.status === 'success' || qrState.status === 'expired' || qrState.status === 'blocked') {
            stopQrPolling();
            return;
          }
          try {
            const chk = await eapiPost('/api/login/qrcode/client/login', { key: qrState.unikey, type: 3 });
            const code = Number((chk && chk.json && chk.json.code) || 0);
            if (code === 800) {
              qrState = { ...qrState, status: 'expired', statusText: '二维码已过期，点击刷新重新生成' };
              stopQrPolling();
              ctx.ui.refreshPanel();
            } else if (code === 802) {
              qrState = { ...qrState, status: 'scanned', statusText: '已扫码，请在网易云 App 点击确认登录' };
              ctx.ui.refreshPanel();
            } else if (code === -462 || code === 8821) {
              qrState = { ...qrState, status: 'blocked', statusText: `网易环境校验拦截 (${code})，请改用免登录直读或 Cookie` };
              stopQrPolling();
              ctx.ui.refreshPanel();
            } else if (code === 803) {
              const musicU = extractMusicU(chk.setCookies) || extractMusicU((chk.json && chk.json.cookie) || '');
              stopQrPolling();
              if (!musicU) {
                qrState = { ...qrState, status: 'expired', statusText: '未捕获登录凭证，请改用 Cookie 登录' };
                ctx.ui.refreshPanel();
                return;
              }
              auth = { ...auth, musicU };
              await ctx.storage.set(STORAGE_AUTH_KEY, auth);
              await fetchAccountProfile();
              qrState = { ...qrState, status: 'success', statusText: `欢迎回来，${auth.nickname}` };
              activeTab = 'browse';
              ctx.ui.haptic('success');
              ctx.ui.toast(`网易云登录成功：${auth.nickname || '已认证'}`);
              void loadUserPlaylists();
            }
          } catch {
            // retry next tick
          }
        }, 2500);
      } catch (e) {
        qrState = { unikey: '', url: '', status: 'expired', statusText: `生成失败：${(e && e.message) || '网络异常'}` };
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
      return bestScore >= 0.62 ? best : null;
    }

    async function importNeteasePlaylist(playlistId, playlistName) {
      if (importing.active) {
        ctx.ui.toast('已有歌单正在导入中，请稍候');
        return;
      }
      importing = { active: true, playlistName: playlistName || '网易云歌单', done: 0, total: 0, matched: 0, statusText: '读取歌单曲目…' };
      ctx.ui.refreshPanel();
      try {
        const pre =
          selectedPlaylist && selectedPlaylist.id === String(playlistId) && selectedPlaylist.tracks.length > 0
            ? { name: selectedPlaylist.name, tracks: selectedPlaylist.tracks }
            : await fetchNeteasePlaylistTracks(playlistId);
        if (!pre.tracks.length) throw new Error('该歌单暂无可导入曲目');
        importing.playlistName = pre.name;
        importing.total = pre.tracks.length;
        ctx.ui.refreshPanel();

        const results = new Array(pre.tracks.length).fill(null);
        let cursor = 0;
        let finished = 0;
        let matchedCount = 0;
        const runWorker = async () => {
          while (true) {
            const idx = cursor;
            cursor += 1;
            if (idx >= pre.tracks.length) break;
            const hit = await matchToKugouSong(pre.tracks[idx]).catch(() => null);
            results[idx] = hit;
            finished += 1;
            if (hit) matchedCount += 1;
            importing.done = finished;
            importing.matched = matchedCount;
            if (finished % 4 === 0 || finished === pre.tracks.length) {
              importing.statusText = `4 并发匹配 ${finished}/${pre.tracks.length}（命中 ${matchedCount} 首）`;
              ctx.ui.refreshPanel();
            }
          }
        };
        await Promise.all(Array.from({ length: Math.min(4, pre.tracks.length) }, () => runWorker()));
        const matchedSongs = results.filter(Boolean);
        if (!matchedSongs.length) throw new Error('未能匹配到酷狗曲库曲目，请检查弥音登录态');
        const created = await ctx.kugou.createPlaylist(pre.name, false);
        const listId = created && (created.listId || created.id);
        if (!listId) throw new Error('创建云端歌单失败，请先登录弥音酷狗账号');
        for (let i = 0; i < matchedSongs.length; i += 30) {
          await ctx.kugou.addTracksToPlaylist(listId, matchedSongs.slice(i, i + 30));
        }
        await ctx.kugou.refreshPlaylists();
        ctx.ui.haptic('success');
        ctx.ui.toast(`已导入「${pre.name}」：写入 ${matchedSongs.length}/${pre.tracks.length} 首`, 3500);
      } catch (e) {
        ctx.ui.toast(`导入失败：${(e && e.message) || '未知错误'}`, 3500);
      } finally {
        importing = { active: false, playlistName: '', done: 0, total: 0, matched: 0, statusText: '' };
        ctx.ui.refreshPanel();
      }
    }

    async function searchNeteaseDirect(song) {
      const primaryArtist = String(song.artist || '').split(/[/、&,，]+/)[0] || '';
      const kw = `${song.title} ${primaryArtist}`.trim();
      if (!kw) return [];
      const res = await eapiPost('/api/cloudsearch/pc', { s: kw, type: 1, limit: 8, offset: 0 });
      const list = (res && res.json && res.json.result && Array.isArray(res.json.result.songs) && res.json.result.songs) || [];
      const targetT = normalizeCmp(song.title);
      const targetA = normalizeCmp(primaryArtist);
      const out = [];
      for (const raw of list) {
        const norm = normalizeNcmTrack(raw);
        if (!norm) continue;
        const ct = normalizeCmp(norm.title);
        const ca = normalizeCmp(norm.artist);
        let score = 0;
        if (ct === targetT) score += 0.55;
        else if (ct.includes(targetT) || targetT.includes(ct)) score += 0.38;
        else continue;
        if (targetA && (ca.includes(targetA) || targetA.includes(ca))) score += 0.35;
        else if (targetA) continue;
        if (song.duration > 0 && norm.duration > 0) {
          const diff = Math.abs(song.duration - norm.duration);
          if (diff > 18) continue;
          score += diff <= 4 ? 0.1 : 0.05;
        }
        out.push({
          id: `external:netease-eapi:${norm.ncmId}`,
          channel: 'external',
          channelLabel: auth.musicU ? '网易云登录源' : '网易云直连',
          provider: 'custom',
          sourcePlatform: 'netease',
          externalId: norm.ncmId,
          title: norm.title,
          artist: norm.artist,
          album: norm.album,
          duration: norm.duration,
          quality: prefs.level === 'lossless' ? 'flac' : '320',
          score: Math.min(1, Number(score.toFixed(3))),
        });
      }
      return out.sort((a, b) => b.score - a.score).slice(0, 4);
    }

    async function resolveNeteaseTrackUrl(ncmId, quality) {
      const level =
        quality === 'high' || quality === 'flac' || prefs.level === 'lossless'
          ? 'lossless'
          : quality === '320' || prefs.level === 'exhigh'
            ? 'exhigh'
            : 'standard';
      const res = await eapiPost('/api/song/enhance/player/url/v1', {
        ids: JSON.stringify([Number(ncmId)]),
        level,
        encodeType: 'flac',
      });
      const first = res && res.json && Array.isArray(res.json.data) ? res.json.data[0] : null;
      const url = String((first && first.url) || '').trim();
      if (!/^https?:\/\//i.test(url)) return null;
      if (first && first.freeTrialInfo && first.freeTrialInfo.end > 0) return null;
      const br = Number((first && first.br) || 0);
      const q = br >= 700000 || /\.flac(?:\?|$)/i.test(url) ? 'flac' : br >= 256000 ? '320' : '128';
      return {
        url: url.replace(/^http:\/\//i, 'https://'),
        quality: q,
        sourceTag: auth.musicU ? '网易云账号源' : '网易云音源',
        sourcePlatform: 'netease',
        externalId: String(ncmId),
      };
    }

    ctx.registerAudioResolver({
      id: 'melune-netease-cloud',
      label: '网易云音乐扩展源',
      async searchCandidates(song) {
        if (!prefs.enableAsAudioSource) return [];
        const rawId = String((song && song.id) || '');
        if (rawId.startsWith('ncm_')) {
          const ncmId = rawId.slice(4);
          if (/^\d+$/.test(ncmId)) {
            return [
              {
                id: `external:netease-eapi:${ncmId}`,
                channel: 'external',
                channelLabel: auth.musicU ? '网易云登录源' : '网易云直连',
                provider: 'custom',
                sourcePlatform: 'netease',
                externalId: ncmId,
                title: song.title || '',
                artist: song.artist || '',
                album: song.album || '',
                duration: song.duration || 0,
                quality: prefs.level === 'lossless' ? 'flac' : '320',
                score: 1,
              },
            ];
          }
        }
        return searchNeteaseDirect(song).catch(() => []);
      },
      async resolveCandidate(cand, quality) {
        if (!cand || cand.sourcePlatform !== 'netease' || !cand.externalId) return null;
        return resolveNeteaseTrackUrl(cand.externalId, quality);
      },
      async resolveFallback(song, quality) {
        const rawId = String((song && song.id) || '');
        if (rawId.startsWith('ncm_')) {
          const ncmId = rawId.slice(4);
          if (/^\d+$/.test(ncmId)) {
            const direct = await resolveNeteaseTrackUrl(ncmId, quality).catch(() => null);
            if (direct && direct.url) return direct;
          }
        }
        if (!prefs.enableAsAudioSource) return null;
        const cands = await searchNeteaseDirect(song).catch(() => []);
        for (const c of cands.slice(0, 2)) {
          const resolved = await resolveNeteaseTrackUrl(c.externalId, quality);
          if (resolved && resolved.url) return resolved;
        }
        return null;
      },
    });

    if (typeof ctx.registerSearchProvider === 'function') {
      ctx.registerSearchProvider({
        id: 'melune-netease-cloud',
        label: '网易云源',
        badge: 'NCM',
        async search(query, page = 1, pageSize = 30) {
          const kw = String(query || '').trim();
          if (!kw) return { songs: [], total: 0 };
          const limit = Math.max(1, Math.min(50, Number(pageSize) || 30));
          const offset = Math.max(0, (Math.max(1, Number(page) || 1) - 1) * limit);
          const res = await eapiPost('/api/cloudsearch/pc', { s: kw, type: 1, limit, offset });
          const rawList =
            (res && res.json && res.json.result && Array.isArray(res.json.result.songs) && res.json.result.songs) || [];
          const total = Number((res && res.json && res.json.result && res.json.result.songCount) || rawList.length) || 0;
          const songs = rawList
            .map(normalizeNcmTrack)
            .filter(Boolean)
            .map((t) => ({
              id: `ncm_${t.ncmId}`,
              hash: '',
              title: t.title,
              artist: t.artist,
              album: t.album || '',
              coverUrl: t.coverUrl || '',
              duration: t.duration || 0,
              sourcePluginId: 'melune-netease-cloud',
              sourceTag: '网易云源',
            }));
          return { songs, total };
        },
      });
    }

    void hydrateChartCovers();
    if ((auth && auth.musicU && auth.uid) || (publicProfile && publicProfile.uid)) {
      void loadUserPlaylists();
    }

    ctx.registerPanel({
      getBadge() {
        if (importing.active) return { text: `导入 ${importing.done}/${importing.total}`, tone: 'accent' };
        if (auth && auth.musicU) return { text: auth.nickname || '已登录', tone: 'success' };
        if (publicProfile && publicProfile.uid) return { text: publicProfile.nickname || '已绑定', tone: 'accent' };
        return { text: '免登录可用', tone: 'muted' };
      },

      render() {
        const loggedIn = Boolean(auth && auth.musicU);
        const hasPublic = Boolean(publicProfile && publicProfile.uid);

        const sections = [
          {
            blocks: [
              {
                type: 'segmented',
                id: 'ncmTab',
                value: activeTab,
                action: 'switchTab',
                options: [
                  { id: 'browse', label: '发现与歌单', badge: playlists.length ? String(playlists.length) : undefined },
                  { id: 'search', label: '搜索' },
                  { id: 'connect', label: loggedIn ? '账号' : '链接/登录' },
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
            const isChart = chartCards.some((c) => String(c.id) === String(selectedPlaylist.id));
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
                    : `共 ${selectedPlaylist.tracks.length} 首 · 点单曲即刻试听`,
                  coverUrl: heroCover,
                  tone: 'rose',
                  badge: isChart ? '网易云热榜' : '网易云歌单',
                  backAction: { label: '返回', action: 'closePlaylist' },
                  primaryAction: {
                    label: '播放全部',
                    action: 'playPlaylistAt',
                    payload: { index: 0 },
                    loading: selectedPlaylist.loading,
                  },
                  secondaryAction: {
                    label: '导入弥音',
                    action: 'importPlaylist',
                    payload: { id: selectedPlaylist.id, name: selectedPlaylist.name },
                    disabled: selectedPlaylist.loading || !selectedPlaylist.tracks.length,
                  },
                },
                {
                  type: 'track-list',
                  emptyText: selectedPlaylist.loading ? '正在拉取网易云曲目…' : '该歌单暂无曲目',
                  items: selectedPlaylist.tracks.slice(0, 150).map((t, idx) => ({
                    id: t.ncmId,
                    rank: isChart ? idx + 1 : undefined,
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
                      tone: 'rose',
                      avatarUrl: auth.avatar || undefined,
                      title: auth.nickname || '网易云用户',
                      badge: auth.vipType > 0 ? '黑胶 VIP' : '已登录',
                      subtitle: `已同步 ${playlists.length} 个歌单 · 支持无损 FLAC 播流`,
                      primaryAction: { label: '刷新', action: 'refreshPlaylists', loading: loadingPlaylists },
                      secondaryAction: { label: '账号', action: 'switchTab', payload: { value: 'connect' } },
                    }
                  : hasPublic
                    ? {
                        type: 'hero-banner',
                        compact: true,
                        tone: 'rose',
                        title: publicProfile.nickname || `UID ${publicProfile.uid}`,
                        badge: '免登录直读',
                        subtitle: `已挂载 ${playlists.length} 个公开歌单 · 零风控免扫码`,
                        primaryAction: { label: '刷新', action: 'refreshPlaylists', loading: loadingPlaylists },
                        secondaryAction: { label: '管理', action: 'switchTab', payload: { value: 'connect' } },
                      }
                    : {
                        type: 'hero-banner',
                        compact: true,
                        tone: 'rose',
                        title: '网易云音源已就绪',
                        badge: '免登录可用',
                        subtitle: '支持链接/UID 免登录直读歌单，或登录黑胶 VIP 畅听无损',
                        primaryAction: { label: '绑定/登录', action: 'switchTab', payload: { value: 'connect' } },
                      },
              ],
            });

            if (loggedIn || hasPublic) {
              sections.push({
                blocks: [
                  {
                    type: 'compact-header',
                    title: loggedIn ? `${auth.nickname} 的歌单` : `${publicProfile.nickname} 的公开歌单`,
                    subtitle: loadingPlaylists ? '正在同步歌单…' : `共 ${playlists.length} 个歌单`,
                    primaryAction: { label: '刷新', action: 'refreshPlaylists', loading: loadingPlaylists },
                  },
                  {
                    type: 'media-grid',
                    columns: 3,
                    emptyText: loadingPlaylists ? '加载中…' : '暂无歌单，可前往「链接/登录」导入',
                    items: playlists.slice(0, 18).map((pl) => ({
                      id: pl.id,
                      title: pl.name,
                      subtitle: `${pl.trackCount} 首`,
                      badge: pl.isOwned ? '自建' : '收藏',
                      coverUrl: pl.coverUrl,
                      placeholderColor: '#e11d48',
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
                  title: '网易云官方热榜',
                  subtitle: '免登录直接浏览 · 展开即播或一键迁入弥音',
                  secondaryAction: !loggedIn && !hasPublic ? { label: '粘贴链接', action: 'switchTab', payload: { value: 'connect' } } : undefined,
                },
                {
                  type: 'media-grid',
                  columns: 3,
                  items: chartCards.map((c) => ({
                    id: c.id,
                    title: c.name,
                    subtitle: c.sub,
                    badge: '热榜',
                    coverUrl: c.coverUrl,
                    placeholderColor: c.color,
                    action: 'openPlaylist',
                    payload: { id: c.id, name: c.name },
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
                id: 'ncmSearch',
                placeholder: '搜索网易云歌曲、歌手或专辑…',
                value: searchQuery,
                action: 'search',
                clearAction: 'clearSearch',
                submitLabel: searching ? '搜索中' : '搜索',
              },
              {
                type: 'filter-chips',
                items: HOT_KEYWORDS.map((kw) => ({
                  id: `kw-${kw}`,
                  label: kw,
                  active: searchQuery === kw,
                  action: 'search',
                  payload: { value: kw },
                })),
              },
              {
                type: 'track-list',
                title: searchResults.length ? `搜索结果（${searchResults.length}）` : undefined,
                emptyText: searching ? '正在检索网易云曲库…' : searchQuery ? '未找到匹配曲目' : '输入关键词或点选热词开始搜歌',
                items: searchResults.map((t, idx) => ({
                  id: t.ncmId,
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
                  avatarUrl: auth.avatar || undefined,
                  title: auth.nickname || '网易云用户',
                  subtitle: `UID ${auth.uid} · ${auth.vipType > 0 ? '黑胶 VIP 已激活，支持无损直听' : '已连接网易云登录态'}`,
                  badge: auth.vipType > 0 ? '黑胶 VIP' : '已登录',
                  tone: 'rose',
                  stats: [
                    { label: '已同步歌单', value: String(playlists.length) },
                    { label: '首选音质', value: prefs.level === 'lossless' ? 'FLAC' : prefs.level === 'exhigh' ? '320K' : '标准' },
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
                  title: '连接网易云歌单与账号',
                  subtitle: '一键「官方网页安全登录」彻底防 -462 风控并解锁隐私歌单与黑胶无损；也支持粘贴链接免登录直读',
                  badge: '官方网页登录',
                  tone: 'rose',
                },
                {
                  type: 'button-row',
                  buttons: [
                    {
                      id: 'ncmWebLogin',
                      label: webLoginBusy ? '登录窗已打开…' : '网页安全登录',
                      action: 'startWebLogin',
                      variant: 'primary',
                    },
                    { id: 'ncmStartQrTop', label: 'PC 扫码', action: 'startQr', variant: 'secondary' },
                  ],
                },
              ],
            });
          }

          sections.push({
            blocks: [
              {
                type: 'text-input',
                id: 'ncmPublicLinkInput',
                label: '粘贴网易云歌单链接 / 个人主页链接 / UID',
                placeholder: 'https://music.163.com/playlist?id=... 或纯数字 UID',
                value: linkInput,
                action: 'openPublicLink',
                submitLabel: parsingLink ? '解析中…' : '立即读取',
                clearable: true,
              },
              ...(hasPublic
                ? [
                    {
                      type: 'button-row',
                      buttons: [
                        { id: 'ncmGoPublic', label: `打开 ${publicProfile.nickname} 的歌单`, action: 'viewPublicPlaylists', variant: 'primary' },
                        { id: 'ncmUnbindPublic', label: '解绑 UID', action: 'clearPublicUid', variant: 'secondary' },
                      ],
                    },
                  ]
                : []),
            ],
          });

          if (!loggedIn) {
            sections.push({
              blocks: [
                {
                  type: 'collapsible',
                  id: 'ncmQrFold',
                  title: 'PC 通道扫码登录（解锁隐私歌单与 VIP 音质）',
                  badge: 'type: 3',
                  defaultOpen: Boolean(qrState.url),
                  blocks: qrState.url
                    ? [
                        {
                          type: 'qr-card',
                          id: 'ncmQrLogin',
                          value: qrState.url,
                          title: '网易云音乐 PC 通道扫码',
                          statusText: qrState.statusText,
                          subtitle: '请用另一台手机直接扫屏（网易云 App 对本机相册截屏扫图容易触发风控）。',
                          actionLabel: '刷新二维码',
                          action: 'startQr',
                        },
                      ]
                    : [
                        {
                          type: 'button-row',
                          buttons: [{ id: 'ncmGenQr', label: '生成 PC 通道登录二维码', action: 'startQr', variant: 'primary' }],
                        },
                      ],
                },
                {
                  type: 'collapsible',
                  id: 'ncmCookieFold',
                  title: '粘贴 MUSIC_U Cookie 登录（100% 稳定绕过扫码风控）',
                  badge: '最稳定',
                  blocks: [
                    {
                      type: 'text-input',
                      id: 'ncmCookieInput',
                      label: 'MUSIC_U 或完整 Cookie',
                      placeholder: '浏览器登录 music.163.com → F12 → Cookies → 复制 MUSIC_U',
                      value: manualCookieInput,
                      action: 'loginWithCookie',
                      submitLabel: '验证登录',
                      clearable: true,
                    },
                  ],
                },
              ],
            });
          }
        } else {
          sections.push({
            blocks: [
              {
                type: 'toggle',
                id: 'ncmEnableSource',
                label: '作为弥音解灰 / 换源音源通道',
                sub: '开启后，酷狗灰歌或换源面板可自动检索网易云曲库',
                value: Boolean(prefs.enableAsAudioSource),
                action: 'toggleAudioSource',
              },
              {
                type: 'filter-chips',
                title: '首选网易云播流音质',
                items: [
                  { id: 'ncm-std', label: '标准', active: prefs.level === 'standard', action: 'setLevel', payload: { level: 'standard' } },
                  { id: 'ncm-hq', label: '极高 320K', active: prefs.level === 'exhigh', action: 'setLevel', payload: { level: 'exhigh' } },
                  { id: 'ncm-sq', label: '无损 FLAC', active: prefs.level === 'lossless', action: 'setLevel', payload: { level: 'lossless' } },
                ],
              },
              {
                type: 'button-row',
                buttons: [{ id: 'ncmResetFp', label: `刷新设备指纹 (${deviceProfile.deviceId.slice(0, 8)}…)`, action: 'resetDeviceId', variant: 'secondary' }],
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
          await playNcmTrackList(searchResults, Number(payload.index || 0));
          return;
        }
        if (action === 'playPlaylistAt' && payload && selectedPlaylist) {
          await playNcmTrackList(selectedPlaylist.tracks, Number(payload.index || 0));
          return;
        }
        if (action === 'startWebLogin') {
          await startNeteaseWebLogin();
          return;
        }
        if (action === 'startQr') {
          await startQrLogin();
          return;
        }
        if (action === 'openPublicLink') {
          await handlePublicLinkOrUidSubmit(payload && payload.value);
          return;
        }
        if (action === 'viewPublicPlaylists') {
          selectedPlaylist = null;
          activeTab = 'browse';
          await loadUserPlaylists(publicProfile.uid);
          return;
        }
        if (action === 'clearPublicUid') {
          publicProfile = { uid: '', nickname: '' };
          await ctx.storage.set(STORAGE_PUBLIC_KEY, publicProfile);
          if (!auth.musicU) {
            playlists = [];
            selectedPlaylist = null;
          }
          ctx.ui.toast('已解绑免登录 UID');
          ctx.ui.refreshPanel();
          return;
        }
        if (action === 'loginWithCookie') {
          const raw = String((payload && payload.value) || '').trim();
          const cleaned = extractMusicU(raw) || raw.replace(/^MUSIC_U=/i, '').split(';')[0].trim();
          if (cleaned.length < 16) {
            ctx.ui.toast('请输入有效的 MUSIC_U Cookie 值');
            return;
          }
          manualCookieInput = '';
          auth = { ...auth, musicU: cleaned };
          await ctx.storage.set(STORAGE_AUTH_KEY, auth);
          const ok = await fetchAccountProfile();
          if (!ok) {
            auth = { musicU: '', uid: '', nickname: '', avatar: '', vipType: 0 };
            await ctx.storage.set(STORAGE_AUTH_KEY, auth);
            ctx.ui.toast('Cookie 无效或已过期，请检查后重试');
            return;
          }
          activeTab = 'browse';
          ctx.ui.haptic('success');
          ctx.ui.toast(`网易云登录成功：${auth.nickname}`);
          await loadUserPlaylists();
          return;
        }
        if (action === 'refreshPlaylists') {
          selectedPlaylist = null;
          await loadUserPlaylists();
          return;
        }
        if (action === 'openPlaylist' && payload && payload.id) {
          await openNeteasePlaylist(String(payload.id), String(payload.name || '网易云歌单'));
          return;
        }
        if (action === 'closePlaylist') {
          selectedPlaylist = null;
          ctx.ui.refreshPanel();
          return;
        }
        if (action === 'importPlaylist' && payload && payload.id) {
          await importNeteasePlaylist(String(payload.id), String(payload.name || '网易云歌单'));
          return;
        }
        if (action === 'resetDeviceId') {
          deviceProfile = { deviceId: randomHex(52, true), nmtid: randomHex(32, false), createdAt: Date.now() };
          await ctx.storage.set(STORAGE_DEVICE_KEY, deviceProfile);
          qrState = { unikey: '', url: '', status: 'idle', statusText: '' };
          ctx.ui.toast('已刷新全新 52 位随机设备指纹');
          ctx.ui.refreshPanel();
          return;
        }
        if (action === 'logout') {
          stopQrPolling();
          auth = { musicU: '', uid: '', nickname: '', avatar: '', vipType: 0 };
          playlists = [];
          selectedPlaylist = null;
          qrState = { unikey: '', url: '', status: 'idle', statusText: '' };
          await ctx.storage.set(STORAGE_AUTH_KEY, auth);
          if (publicProfile && publicProfile.uid) void loadUserPlaylists(publicProfile.uid);
          ctx.ui.toast('已退出网易云登录');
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
});
