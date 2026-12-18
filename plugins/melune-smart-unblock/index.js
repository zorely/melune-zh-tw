// melune-smart-unblock v2.1.0 (melune-ext/v1)
// Resilient multi-channel direct audio resolver (zero blocked third-party relays):
// - Tier 0: Pinned single-track source + KuGou Alt / ppage_id=356753938 favorite unlock
// - Tier 1: Installed audio-source plugins delegation (ctx.audio.resolveFromInstalledSources)
//           + Direct Kuwo + Direct NetEase (free tracks) + Optional custom self-hosted API
// - Tier 2: Direct Migu + Bilibili DASH pure audio (default ON with strict artist + 10s duration gate)
// - Full-track reachability & anti-preview-stub verification (rejects 11s-30s trial clips via Content-Range!)

module.exports = defineMelunePlugin({
  async setup(ctx) {
    const CONFIG_KEY = 'config.v3';
    const LEGACY_CONFIG_V2 = 'config.v2';
    const LEGACY_CONFIG_V1 = 'config.v1';
    const PINNED_KEY = 'pinned.v1';
    const PINNED_TTL_MS = 8 * 60 * 1000;
    const MOBILE_UA =
      'Mozilla/5.0 (Linux; Android 15; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Mobile Safari/537.36';
    const UNWANTED_RE =
      /(伴奏|卡拉ok|karaoke|instrumental|off\s*vocal|纯音乐版|纯钢琴|吉他弹唱|dj版|dj\s*remix|\bremix\b|慢摇|喊麦|翻唱|\bcover\b|live|现场版|演唱会|饭拍|纯享|剪辑|变速|0\.8x|0\.85x|1\.2x|sped\s*up|教学|鬼畜|reaction)/i;

    let savedCfg = await ctx.storage.get(CONFIG_KEY, null);
    if (!savedCfg || typeof savedCfg !== 'object') {
      const legacy = (await ctx.storage.get(LEGACY_CONFIG_V2, null)) || (await ctx.storage.get(LEGACY_CONFIG_V1, {})) || {};
      const legacyCh = (legacy && legacy.channels) || {};
      savedCfg = {
        autoFallback: typeof legacy.autoFallback === 'boolean' ? legacy.autoFallback : true,
        customApiBase: typeof legacy.customApiBase === 'string' ? legacy.customApiBase : '',
        channels: {
          installedSources: true,
          kugouAlt: legacyCh.kugouAlt !== false,
          kuwo: legacyCh.kuwo !== false,
          netease: legacyCh.netease !== false,
          migu: legacyCh.migu !== false,
          bilibili: true, // Default ON in v2.1 as strict-gated Tier-2 fallback
        },
      };
      await ctx.storage.set(CONFIG_KEY, savedCfg);
    }

    let config = {
      autoFallback: savedCfg.autoFallback !== false,
      customApiBase: String(savedCfg.customApiBase || '').trim().replace(/\/+$/, ''),
      channels: {
        installedSources: savedCfg.channels ? savedCfg.channels.installedSources !== false : true,
        kugouAlt: savedCfg.channels ? savedCfg.channels.kugouAlt !== false : true,
        kuwo: savedCfg.channels ? savedCfg.channels.kuwo !== false : true,
        netease: savedCfg.channels ? savedCfg.channels.netease !== false : true,
        migu: savedCfg.channels ? savedCfg.channels.migu !== false : true,
        bilibili: savedCfg.channels ? savedCfg.channels.bilibili !== false : true,
      },
    };
    let customApiDraft = config.customApiBase;
    let pinnedMap = await ctx.storage.get(PINNED_KEY, {});
    let biliCookie = '';
    let biliCookieAt = 0;

    function stripNoiseParens(val) {
      return String(val || '')
        .replace(/[（(【\[][^）)\]】]{0,42}[）)\]】]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
    }

    function normalizeText(val) {
      return String(val || '')
        .toLowerCase()
        .replace(/<[^>]+>/g, '')
        .replace(/[（(【\[].*?[）)\]】]/g, '')
        .replace(/\b(feat\.?|ft\.?|live|ver\.?|version|remaster(?:ed)?|hi-?res|flac|无损|音质|原唱|官方)\b/gi, '')
        .replace(/[^0-9a-zA-Z\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]+/g, '')
        .trim();
    }

    function escapeRegex(s) {
      return String(s || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    }

    function decodeHtml(input) {
      return String(input || '')
        .replace(/&nbsp;/gi, ' ')
        .replace(/&amp;/gi, '&')
        .replace(/&apos;|&#39;/g, "'")
        .replace(/&quot;/g, '"')
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/<[^>]+>/g, '')
        .trim();
    }

    /**
     * Kuwo search.kuwo.cn/r.s returns single-quoted JSON literals like {'abslist':[{'NAME':'...'}]}.
     * Convert single-quoted tokens into strict RFC-8259 JSON without mangling embedded apostrophes or quotes.
     */
    function parseKuwoJson(raw) {
      const text = String(raw || '').trim();
      if (!text) return null;
      try {
        return JSON.parse(text);
      } catch {
        // State-machine conversion for single-quoted JS object literals
      }
      let out = '';
      let inSingle = false;
      let inDouble = false;
      let escaped = false;
      for (let i = 0; i < text.length; i += 1) {
        const ch = text[i];
        if (escaped) {
          if (inSingle && ch === "'") {
            out += "'";
          } else {
            out += '\\' + ch;
          }
          escaped = false;
          continue;
        }
        if (ch === '\\') {
          escaped = true;
          continue;
        }
        if (inSingle) {
          if (ch === "'") {
            // Check whether this closes the single-quoted JSON token or is an apostrophe inside text
            const next = text.slice(i + 1).trimStart()[0];
            if (!next || next === ':' || next === ',' || next === '}' || next === ']') {
              inSingle = false;
              out += '"';
            } else {
              out += "'";
            }
          } else if (ch === '"') {
            out += '\\"';
          } else if (ch === '\n') {
            out += '\\n';
          } else if (ch === '\r') {
            out += '\\r';
          } else if (ch === '\t') {
            out += '\\t';
          } else {
            out += ch;
          }
          continue;
        }
        if (inDouble) {
          out += ch;
          if (ch === '"') inDouble = false;
          continue;
        }
        if (ch === "'") {
          inSingle = true;
          out += '"';
        } else if (ch === '"') {
          inDouble = true;
          out += '"';
        } else {
          out += ch;
        }
      }
      try {
        return JSON.parse(out);
      } catch {
        return null;
      }
    }

    function parseDuration(raw) {
      if (typeof raw === 'number' && Number.isFinite(raw)) {
        return raw > 10000 ? Math.round(raw / 1000) : Math.round(raw);
      }
      const str = String(raw || '').trim();
      if (!str) return 0;
      if (/^\d+$/.test(str)) {
        const n = Number(str);
        return n > 10000 ? Math.round(n / 1000) : n;
      }
      const parts = str.split(':').map(Number);
      if (parts.every(Number.isFinite)) {
        if (parts.length === 2) return parts[0] * 60 + parts[1];
        if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
      }
      return 0;
    }

    function getTrackKey(song) {
      if (song.hash) return `hash:${String(song.hash).toLowerCase()}`;
      if (song.id) return `id:${song.id}`;
      return `meta:${normalizeText(song.artist)}:${normalizeText(song.title)}`;
    }

    function buildSearchQuery(song) {
      const cleanTitle = stripNoiseParens(song.title) || String(song.title || '').trim();
      const firstArtist =
        String(song.artist || '')
          .split(/[/、&,，;；]+/)
          .map((s) => s.trim())
          .filter((s) => s && s !== '未知歌手')[0] || '';
      return `${cleanTitle} ${firstArtist}`.trim();
    }

    function matchSingleArtist(targetPart, candParts, candRawCombined) {
      const normPart = normalizeText(targetPart);
      if (!normPart) return 0;
      for (const cp of candParts) {
        if (cp === normPart) return 1;
        if (/^[a-z0-9]{1,3}$/i.test(normPart)) {
          const re = new RegExp(`(?:^|[\\s/、&,，·\\-_(\\[【])${escapeRegex(normPart)}(?:$|[\\s/、&,，·\\-_)\\]】])`, 'i');
          if (re.test(cp)) return 0.94;
          continue;
        }
        if (cp.includes(normPart) || normPart.includes(cp)) {
          const ratio = Math.min(cp.length, normPart.length) / Math.max(cp.length, normPart.length);
          if (ratio >= 0.5) return 0.9;
        }
      }
      if (/^[a-z0-9]{1,3}$/i.test(normPart)) {
        const re = new RegExp(`(?:^|[\\s/、&,，·\\-_(\\[【《])${escapeRegex(normPart)}(?:$|[\\s/、&,，·\\-_)\\]】》])`, 'i');
        return re.test(candRawCombined) ? 0.84 : 0;
      }
      if (normPart.length >= 2 && candRawCombined.toLowerCase().includes(normPart)) {
        return 0.8;
      }
      return 0;
    }

    function scoreCandidate(target, cand, opts = {}) {
      const targetTitleRaw = String(target.title || '');
      const candTitleRaw = String(cand.title || '');
      const a = normalizeText(targetTitleRaw);
      const b = normalizeText(candTitleRaw);
      if (!a || !b) return 0;

      if (!UNWANTED_RE.test(targetTitleRaw) && UNWANTED_RE.test(candTitleRaw)) {
        return 0;
      }

      let titleScore = 0;
      if (a === b) {
        titleScore = 1;
      } else if (a.includes(b) || b.includes(a)) {
        const ratio = Math.min(a.length, b.length) / Math.max(a.length, b.length);
        titleScore = ratio >= 0.62 ? 0.92 : ratio >= 0.42 ? 0.72 : 0.35;
      } else {
        const setA = new Set(a);
        const setB = new Set(b);
        let inter = 0;
        for (const ch of setA) if (setB.has(ch)) inter += 1;
        const union = setA.size + setB.size - inter;
        titleScore = union > 0 ? inter / union : 0;
      }
      if (titleScore < 0.55) return 0;

      const rawArtistA = String(target.artist || '').trim();
      const hasKnownArtist = Boolean(rawArtistA && rawArtistA !== '未知歌手');
      let artistScore = 0.7;
      if (hasKnownArtist) {
        const partsA = rawArtistA.split(/[/、&,，;；]+/).map((s) => s.trim()).filter(Boolean);
        const partsB = String(cand.artist || '')
          .split(/[/、&,，;；]+/)
          .map(normalizeText)
          .filter(Boolean);
        const rawCombined = `${cand.artist || ''} ${candTitleRaw}`;
        let bestPart = 0;
        let matchedCount = 0;
        for (const pa of partsA) {
          const s = matchSingleArtist(pa, partsB, rawCombined);
          if (s > bestPart) bestPart = s;
          if (s >= 0.78) matchedCount += 1;
        }
        artistScore = bestPart;
        if (partsA.length > 1 && matchedCount >= 2) {
          artistScore = Math.min(1, artistScore + 0.06);
        }
        if (artistScore < 0.45) return 0;
      }

      let durScore = 0.68;
      if (target.duration > 0 && cand.duration > 0) {
        const diff = Math.abs(target.duration - cand.duration);
        const maxDiff = opts.strictDuration ? 10 : 20;
        if (diff > maxDiff) return 0;
        if (diff <= 2) durScore = 1;
        else if (diff <= 5) durScore = 0.92;
        else if (diff <= 10) durScore = 0.76;
        else durScore = 0.5;
      }

      return Number((titleScore * 0.46 + artistScore * 0.38 + durScore * 0.16).toFixed(3));
    }

    function extractUrls(payload) {
      const urls = [];
      const visit = (val) => {
        if (!val) return;
        if (typeof val === 'string') {
          const t = val.trim();
          if (/^https?:\/\//i.test(t) && !urls.includes(t)) urls.push(t);
          return;
        }
        if (Array.isArray(val)) {
          val.forEach(visit);
          return;
        }
        if (typeof val === 'object') {
          ['url', 'play_url', 'playUrl', 'backupUrl', 'backup_url', 'backupUrls', 'data', 'info'].forEach((k) => {
            if (val[k]) visit(val[k]);
          });
        }
      };
      visit(payload);
      return urls;
    }

    function parseTotalBytesFromHeaders(headers) {
      if (!headers || typeof headers !== 'object') return 0;
      const cr = String(headers['content-range'] || headers['Content-Range'] || '').trim();
      const rangeMatch = /\/(\d+)$/.exec(cr);
      if (rangeMatch) return Number(rangeMatch[1]) || 0;
      const cl = Number(headers['content-length'] || headers['Content-Length'] || 0);
      return Number.isFinite(cl) && cl > 1024 ? cl : 0;
    }

    async function verifyReachable(url, headers = {}, expectedDurationSec = 0) {
      if (!/^https?:\/\//i.test(url)) return false;
      try {
        const res = await ctx.http.request({
          method: 'GET',
          url,
          headers: { 'User-Agent': MOBILE_UA, Range: 'bytes=0-1', ...headers },
          responseType: 'base64',
          connectTimeoutMs: 3500,
          readTimeoutMs: 4200,
          followRedirects: true,
        });
        if (res.status !== 200 && res.status !== 206) return false;
        const ct = String((res.headers && (res.headers['content-type'] || res.headers['Content-Type'])) || '').toLowerCase();
        if (ct.includes('text/html') || ct.includes('application/json') || ct.includes('text/plain')) {
          return false;
        }
        // Reject short 11s-30s VIP preview/trial stubs using Content-Range total byte count
        const totalBytes = parseTotalBytesFromHeaders(res.headers);
        if (totalBytes > 0) {
          const minRequired =
            expectedDurationSec >= 90 ? Math.max(700000, Math.round(expectedDurationSec * 7500)) : 280000;
          if (totalBytes < minRequired) {
            return false;
          }
        }
        return true;
      } catch {
        return false;
      }
    }

    async function findKugouAlt(song, quality) {
      if (!config.channels.kugouAlt) return [];
      const kw = buildSearchQuery(song);
      if (!kw) return [];
      try {
        const { songs } = await ctx.kugou.searchSongs(kw, 1, 16);
        const curHash = String(song.hash || '').toLowerCase();
        const out = [];
        for (const item of songs) {
          if (item.isGray) continue;
          const primaryHash =
            (quality === 'high' && (item.hashHigh || item.hashFlac)) ||
            (quality === 'flac' && item.hashFlac) ||
            (quality !== '128' && item.hash320) ||
            item.hash;
          if (!primaryHash || primaryHash.toLowerCase() === curHash) continue;
          const score = scoreCandidate(song, item);
          if (score < 0.7) continue;
          out.push({
            id: `kugou-alt:${primaryHash}`,
            channel: 'kugou-alt',
            channelLabel: '酷狗异版',
            hash: primaryHash,
            fallbackHashes: [item.hashHigh, item.hashFlac, item.hash320, item.hash].filter(Boolean),
            albumId: item.albumId,
            mixSongId: item.mixSongId,
            title: item.title,
            artist: item.artist,
            album: item.album,
            duration: item.duration,
            quality:
              primaryHash === item.hashHigh
                ? 'high'
                : primaryHash === item.hashFlac
                  ? 'flac'
                  : primaryHash === item.hash320
                    ? '320'
                    : '128',
            score: Math.min(1, Number((score + 0.05).toFixed(3))),
          });
        }
        return out.sort((a, b) => b.score - a.score).slice(0, 3);
      } catch {
        return [];
      }
    }

    async function findKuwoDirect(song) {
      if (!config.channels.kuwo) return [];
      const kw = buildSearchQuery(song);
      if (!kw) return [];
      try {
        const res = await ctx.http.getText(
          `https://search.kuwo.cn/r.s?all=${encodeURIComponent(kw)}&ft=music&itemset=web_2013&client=kt&pn=0&rn=6&rformat=json&encoding=utf8&vipver=1`,
          { 'User-Agent': MOBILE_UA, Referer: 'https://www.kuwo.cn/' },
          6000,
        );
        const parsed = parseKuwoJson(res && res.body);
        const list = parsed && parsed.abslist;
        if (!Array.isArray(list)) return [];
        const out = [];
        for (const item of list) {
          const rid = String((item && item.MUSICRID) || '').replace(/^MUSIC_/i, '').trim();
          const candTitle = decodeHtml((item && (item.SONGNAME || item.NAME)) || '');
          const candArtist = decodeHtml((item && item.ARTIST) || '').replace(/&/g, ' / ');
          const candAlbum = decodeHtml((item && item.ALBUM) || '');
          const candDur = parseDuration(item && item.DURATION);
          if (!rid || !candTitle) continue;
          const score = scoreCandidate(song, { title: candTitle, artist: candArtist, duration: candDur });
          if (score < 0.68) continue;
          out.push({
            id: `external:kuwo:${rid}`,
            channel: 'external',
            channelLabel: '酷我直连',
            provider: 'kuwo-direct',
            sourcePlatform: 'kuwo',
            externalId: rid,
            title: candTitle,
            artist: candArtist,
            album: candAlbum,
            duration: candDur,
            quality: '320',
            score: Math.min(1, Number((score + 0.025).toFixed(3))),
          });
        }
        return out.sort((a, b) => b.score - a.score).slice(0, 3);
      } catch {
        return [];
      }
    }

    async function findNeteaseDirect(song) {
      if (!config.channels.netease) return [];
      const kw = buildSearchQuery(song);
      if (!kw) return [];
      try {
        const data = await ctx.http.getJson(
          `https://music.163.com/api/cloudsearch/pc?s=${encodeURIComponent(kw)}&type=1&limit=8`,
          { 'User-Agent': MOBILE_UA, Referer: 'https://music.163.com/' },
          6000,
        );
        const list = data && data.result && data.result.songs;
        if (!Array.isArray(list)) return [];
        const out = [];
        for (const item of list) {
          const id = String((item && item.id) || '').trim();
          const candTitle = String((item && item.name) || '').trim();
          const candArtist = Array.isArray(item && item.ar)
            ? item.ar.map((a) => String((a && a.name) || '').trim()).filter(Boolean).join(' / ')
            : '';
          const candAlbum = String((item && item.al && item.al.name) || '').trim();
          const candDur = parseDuration(item && item.dt);
          if (!id || !candTitle) continue;
          // Skip strictly VIP-only tracks (fee=1) for unauthenticated outer/url; user's installed NetEase plugin handles VIP!
          const fee = Number(item && item.fee);
          if (fee === 1) continue;
          const score = scoreCandidate(song, { title: candTitle, artist: candArtist, duration: candDur });
          if (score < 0.68) continue;
          out.push({
            id: `external:netease:${id}`,
            channel: 'external',
            channelLabel: '网易云直连',
            provider: 'netease-direct',
            sourcePlatform: 'netease',
            externalId: id,
            title: candTitle,
            artist: candArtist,
            album: candAlbum,
            duration: candDur,
            quality: '320',
            score: Math.min(1, Number((score + 0.03).toFixed(3))),
          });
        }
        return out.sort((a, b) => b.score - a.score).slice(0, 3);
      } catch {
        return [];
      }
    }

    function normalizeMiguUrl(raw) {
      const str = String(raw || '').trim();
      if (!str) return '';
      if (/^ftp:\/\/218\.200\.160\.122:21/i.test(str)) {
        return str.replace(/^ftp:\/\/218\.200\.160\.122:21/i, 'https://freetyst.nf.migu.cn');
      }
      if (/^http:\/\//i.test(str)) {
        return str.replace(/^http:\/\//i, 'https://');
      }
      return /^https?:\/\//i.test(str) ? str : '';
    }

    async function findMiguDirect(song) {
      if (!config.channels.migu) return [];
      const kw = buildSearchQuery(song);
      if (!kw) return [];
      try {
        const data = await ctx.http.getJson(
          `https://pd.musicapp.migu.cn/MIGUM3.0/v1.0/content/search_all.do?text=${encodeURIComponent(kw)}&pageNo=1&pageSize=6&searchSwitch=%7B%22song%22:1%7D`,
          { channel: '0146921', 'User-Agent': MOBILE_UA },
          6000,
        );
        const list = data && data.songResultData && data.songResultData.result;
        if (!Array.isArray(list)) return [];
        const out = [];
        for (const item of list) {
          const cid = String((item && item.copyrightId) || '').trim();
          const contentId = String((item && item.contentId) || '').trim();
          const songId = String((item && item.id) || '').trim();
          const candTitle = String((item && item.name) || '').trim();
          const candArtist = Array.isArray(item && item.singers)
            ? item.singers.map((a) => String((a && a.name) || '').trim()).filter(Boolean).join(' / ')
            : '';
          const candAlbum = Array.isArray(item && item.albums) && item.albums[0] ? String(item.albums[0].name || '') : '';
          if (!cid || !candTitle) continue;
          const score = scoreCandidate(song, { title: candTitle, artist: candArtist, duration: 0 });
          if (score < 0.7) continue;
          const rates = [...((item && item.newRateFormats) || []), ...((item && item.rateFormats) || [])];
          let directUrl = '';
          let directQuality = '128';
          for (const rf of rates.reverse()) {
            const u = normalizeMiguUrl((rf && (rf.androidUrl || rf.url)) || '');
            if (u) {
              directUrl = u;
              directQuality =
                rf.formatType === 'SQ' || rf.formatType === 'ZQ'
                  ? 'flac'
                  : rf.formatType === 'HQ'
                    ? '320'
                    : '128';
              break;
            }
          }
          out.push({
            id: `external:migu:${cid}`,
            channel: 'external',
            channelLabel: '咪咕直连',
            provider: 'migu-direct',
            sourcePlatform: 'migu',
            externalId: `${cid}|${contentId}|${songId}`,
            url: directUrl || undefined,
            title: candTitle,
            artist: candArtist,
            album: candAlbum,
            duration: 0,
            quality: directQuality,
            score: Math.min(1, Number((score + 0.01).toFixed(3))),
          });
        }
        return out.sort((a, b) => b.score - a.score).slice(0, 2);
      } catch {
        return [];
      }
    }

    async function findCustomApi(song) {
      const base = String(config.customApiBase || '').trim().replace(/\/+$/, '');
      if (!base || !/^https?:\/\//i.test(base)) return [];
      const kw = buildSearchQuery(song);
      if (!kw) return [];
      try {
        const sep = base.includes('?') ? '&' : '?';
        const data = await ctx.http.getJson(
          `${base}${sep}title=${encodeURIComponent(song.title || '')}&artist=${encodeURIComponent(song.artist || '')}&name=${encodeURIComponent(kw)}`,
          { 'User-Agent': MOBILE_UA },
          6500,
        );
        const directUrls = extractUrls(data);
        if (directUrls.length > 0) {
          return [
            {
              id: `external:custom:${encodeURIComponent(kw).slice(0, 40)}`,
              channel: 'external',
              channelLabel: '自建解灰接口',
              provider: 'custom-api',
              sourcePlatform: 'custom',
              externalId: kw,
              url: directUrls[0],
              title: song.title,
              artist: song.artist,
              album: song.album || '',
              duration: song.duration || 0,
              quality: /\.flac(?:\?|$)/i.test(directUrls[0]) ? 'flac' : '320',
              score: 0.94,
            },
          ];
        }
      } catch {
        // non-fatal
      }
      return [];
    }

    async function getBiliCookie() {
      if (biliCookie && Date.now() - biliCookieAt < 60 * 60 * 1000) return biliCookie;
      const spi = await ctx.http.getJson('https://api.bilibili.com/x/frontend/finger/spi', { 'User-Agent': MOBILE_UA }, 4000);
      if (spi && spi.data && spi.data.b_3) {
        biliCookie = `buvid3=${spi.data.b_3}; buvid4=${spi.data.b_4 || ''}`;
        biliCookieAt = Date.now();
      }
      return biliCookie;
    }

    async function findBili(song) {
      if (!config.channels.bilibili) return [];
      const kw = `${buildSearchQuery(song)} 原版`;
      if (!kw.trim()) return [];
      const cookie = await getBiliCookie();
      const headers = { Referer: 'https://www.bilibili.com/', 'User-Agent': MOBILE_UA, ...(cookie ? { Cookie: cookie } : {}) };
      const sr = await ctx.http.getJson(
        `https://api.bilibili.com/x/web-interface/search/type?search_type=video&keyword=${encodeURIComponent(kw)}&page_size=8`,
        headers,
        5500,
      );
      const list = sr && sr.data && sr.data.result;
      if (!Array.isArray(list)) return [];
      const out = [];
      for (const item of list) {
        const bvid = String((item && item.bvid) || '').trim();
        const rawTitle = decodeHtml((item && item.title) || '');
        const dur = parseDuration(item && item.duration);
        if (!bvid || !rawTitle || (dur > 0 && (dur < 60 || dur > 660))) continue;
        const score = scoreCandidate(
          song,
          { title: rawTitle, artist: String((item && item.author) || ''), duration: dur },
          { strictDuration: true },
        );
        if (score < 0.72) continue;
        out.push({
          id: `external:bilibili:${bvid}`,
          channel: 'external',
          channelLabel: 'B站原版音频',
          provider: 'bilibili-dash',
          sourcePlatform: 'bilibili',
          externalId: bvid,
          title: rawTitle,
          artist: String((item && item.author) || song.artist),
          album: 'Bilibili 音频流',
          duration: dur,
          quality: '320',
          score: Number((score - 0.06).toFixed(3)),
        });
      }
      return out.sort((a, b) => b.score - a.score).slice(0, 2);
    }

    function formatTag(cand) {
      if (cand.channel === 'kugou-alt') return '酷狗异版';
      if (cand.sourcePlatform === 'netease') return '解灰 · 网易云';
      if (cand.sourcePlatform === 'kuwo') return '解灰 · 酷我';
      if (cand.sourcePlatform === 'migu') return '解灰 · 咪咕';
      if (cand.sourcePlatform === 'bilibili') return '解灰 · B站音频';
      if (cand.sourcePlatform === 'custom') return '解灰 · 自建源';
      return `解灰 · ${(cand.sourcePlatform || 'EXT').toUpperCase()}`;
    }

    async function resolveCandidate(cand, quality = '320', expectedDurationSec = 0) {
      if (cand.url && /^https?:\/\//i.test(cand.url)) {
        return { url: cand.url, quality: cand.quality || '320', headers: cand.headers, sourceTag: formatTag(cand) };
      }

      if (cand.channel === 'kugou-alt') {
        const hashes = Array.from(new Set([cand.hash, ...(cand.fallbackHashes || [])].filter(Boolean)));
        const qs =
          quality === 'high'
            ? ['high', 'flac', '320', '128', '']
            : quality === 'flac'
              ? ['flac', '320', '128', '']
              : ['320', '128', ''];
        for (const h of hashes) {
          for (const q of qs) {
            try {
              const res = await ctx.kugou.getSongUrl(h, q, {
                albumId: cand.albumId,
                albumAudioId: cand.mixSongId,
              });
              const urls = extractUrls(res && res.body);
              const rawLen = Number((res && res.body && (res.body.timeLength ?? (res.body.data && res.body.data.timeLength))) || 0);
              const actualSec = rawLen > 1000 ? rawLen / 1000 : rawLen;
              const targetDur = expectedDurationSec || cand.duration || 0;
              const shortTrial = targetDur >= 90 && actualSec > 0 && actualSec <= 75 && targetDur - actualSec >= 30;
              if (urls.length > 0 && !(res.body && res.body.free_part) && !(res.body && res.body.is_try_listen) && !shortTrial) {
                return { url: urls[0], quality: q || cand.quality || '128', sourceTag: formatTag(cand) };
              }
            } catch {
              // continue
            }
          }
        }
        if (cand.hash) {
          try {
            const favRes = await ctx.kugou.getSongUrl(cand.hash, '', {
              albumId: cand.albumId,
              albumAudioId: cand.mixSongId,
              ppageId: '356753938',
            });
            const urls = extractUrls(favRes && favRes.body);
            if (urls.length > 0 && !(favRes.body && favRes.body.free_part)) {
              return { url: urls[0], quality: '128', sourceTag: formatTag(cand) };
            }
          } catch {
            // continue
          }
        }
        return null;
      }

      if (cand.provider === 'kuwo-direct' && cand.externalId) {
        const rid = String(cand.externalId).replace(/^MUSIC_/i, '');
        const brOrder = quality === '128' ? ['128kmp3'] : ['320kmp3', '128kmp3'];
        for (const br of brOrder) {
          const data = await ctx.http.getJson(
            `https://antiserver.kuwo.cn/anti.s?type=convert_url3&rid=${encodeURIComponent(rid)}&br=${br}`,
            { 'User-Agent': MOBILE_UA, Referer: 'https://www.kuwo.cn/' },
            5000,
          ).catch(() => null);
          const url = String((data && data.url) || '').trim();
          if (/^https?:\/\//i.test(url)) {
            return {
              url,
              quality: br === '320kmp3' ? '320' : '128',
              headers: { Referer: 'https://www.kuwo.cn/' },
              sourceTag: formatTag(cand),
            };
          }
        }
        const rawText = await ctx.http.getText(
          `https://antiserver.kuwo.cn/anti.s?type=convert_url&rid=MUSIC_${encodeURIComponent(rid)}&format=mp3&response=url`,
          { 'User-Agent': MOBILE_UA, Referer: 'https://www.kuwo.cn/' },
          5000,
        ).catch(() => null);
        const fallbackUrl = String((rawText && rawText.body) || '').trim();
        if (/^https?:\/\//i.test(fallbackUrl)) {
          return {
            url: fallbackUrl,
            quality: '128',
            headers: { Referer: 'https://www.kuwo.cn/' },
            sourceTag: formatTag(cand),
          };
        }
        return null;
      }

      if (cand.provider === 'netease-direct' && cand.externalId) {
        return {
          url: `https://music.163.com/song/media/outer/url?id=${encodeURIComponent(cand.externalId)}.mp3`,
          quality: '128',
          headers: { Referer: 'https://music.163.com/' },
          sourceTag: formatTag(cand),
        };
      }

      if (cand.provider === 'migu-direct' && cand.externalId) {
        const [cid, contentId, songId] = String(cand.externalId).split('|');
        const info = await ctx.http.getJson(
          `https://c.musicapp.migu.cn/MIGUM2.0/v1.0/content/resourceinfo.do?copyrightId=${encodeURIComponent(cid)}&resourceType=2`,
          { channel: '0146921', 'User-Agent': MOBILE_UA },
          5000,
        ).catch(() => null);
        const resItem = info && Array.isArray(info.resource) ? info.resource[0] : null;
        const rates = [...((resItem && resItem.newRateFormats) || []), ...((resItem && resItem.rateFormats) || [])];
        for (const rf of rates.reverse()) {
          const u = normalizeMiguUrl((rf && (rf.androidUrl || rf.url)) || '');
          if (u) {
            return {
              url: u,
              quality: rf.formatType === 'SQ' || rf.formatType === 'ZQ' ? 'flac' : rf.formatType === 'HQ' ? '320' : '128',
              headers: { Referer: 'https://music.migu.cn/' },
              sourceTag: formatTag(cand),
            };
          }
        }
        if (songId || contentId) {
          const listen = await ctx.http.getJson(
            `https://app.c.nf.migu.cn/MIGUM2.0/strategy/listen-url/v2.4?netType=01&resourceType=2&songId=${encodeURIComponent(songId || contentId)}&toneFlag=HQ`,
            { channel: '0146921', 'User-Agent': MOBILE_UA },
            5000,
          ).catch(() => null);
          const u = normalizeMiguUrl((listen && listen.data && listen.data.url) || '');
          if (u) {
            return {
              url: u,
              quality: /\.flac(?:\?|$)/i.test(u) ? 'flac' : '320',
              headers: { Referer: 'https://music.migu.cn/' },
              sourceTag: formatTag(cand),
            };
          }
        }
        return null;
      }

      if (cand.provider === 'bilibili-dash' && cand.externalId) {
        const cookie = await getBiliCookie();
        const reqHeaders = { Referer: 'https://www.bilibili.com/', 'User-Agent': MOBILE_UA, ...(cookie ? { Cookie: cookie } : {}) };
        const view = await ctx.http.getJson(
          `https://api.bilibili.com/x/web-interface/view?bvid=${encodeURIComponent(cand.externalId)}`,
          reqHeaders,
          4500,
        );
        const cid = view && view.data && view.data.cid;
        if (!cid) return null;
        const play = await ctx.http.getJson(
          `https://api.bilibili.com/x/player/playurl?bvid=${encodeURIComponent(cand.externalId)}&cid=${cid}&fnval=16`,
          reqHeaders,
          5000,
        );
        const audios = (play && play.data && play.data.dash && play.data.dash.audio) || [];
        if (!audios.length) return null;
        const best = [...audios].sort((a, b) => Number((b && b.bandwidth) || 0) - Number((a && a.bandwidth) || 0))[0];
        const url = String((best && (best.baseUrl || best.base_url || (best.backupUrl && best.backupUrl[0]))) || '').trim();
        if (!/^https?:\/\//i.test(url)) return null;
        return {
          url,
          quality: Number((best && best.bandwidth) || 0) >= 180000 ? '320' : '128',
          headers: { Referer: 'https://www.bilibili.com/', 'User-Agent': MOBILE_UA },
          sourceTag: formatTag(cand),
        };
      }

      return null;
    }

    ctx.registerAudioResolver({
      id: 'melune-smart-unblock',
      label: '多通道直连解灰 v2.1',

      async getPinned(song) {
        return pinnedMap[getTrackKey(song)] || null;
      },

      async pin(song, candidate, resolvedUrl, headers) {
        const key = getTrackKey(song);
        pinnedMap[key] = {
          trackKey: key,
          channel: candidate.channel,
          provider: candidate.provider,
          sourcePlatform: candidate.sourcePlatform,
          externalId: candidate.externalId,
          hash: candidate.hash,
          fallbackHashes: candidate.fallbackHashes,
          title: candidate.title,
          artist: candidate.artist,
          quality: candidate.quality,
          url: resolvedUrl,
          headers: headers || candidate.headers,
          urlCachedAt: Date.now(),
        };
        await ctx.storage.set(PINNED_KEY, pinnedMap);
        ctx.ui.refreshPanel();
      },

      async unpin(song) {
        const key = getTrackKey(song);
        if (key in pinnedMap) {
          delete pinnedMap[key];
          await ctx.storage.set(PINNED_KEY, pinnedMap);
          ctx.ui.refreshPanel();
        }
      },

      async searchCandidates(song, quality) {
        const jobs = [
          config.channels.kugouAlt ? findKugouAlt(song, quality) : Promise.resolve([]),
          config.customApiBase ? findCustomApi(song) : Promise.resolve([]),
          config.channels.kuwo ? findKuwoDirect(song) : Promise.resolve([]),
          config.channels.netease ? findNeteaseDirect(song) : Promise.resolve([]),
          config.channels.migu ? findMiguDirect(song) : Promise.resolve([]),
          config.channels.bilibili ? findBili(song) : Promise.resolve([]),
        ];
        const settled = await Promise.allSettled(jobs);
        const merged = [];
        for (const s of settled) {
          if (s.status === 'fulfilled' && Array.isArray(s.value)) merged.push(...s.value);
        }
        return merged.sort((a, b) => b.score - a.score).slice(0, 14);
      },

      resolveCandidate,

      async resolveFallback(song, quality) {
        const pinned = pinnedMap[getTrackKey(song)];
        if (pinned) {
          if (pinned.url && Date.now() - pinned.urlCachedAt <= PINNED_TTL_MS) {
            return { url: pinned.url, quality: pinned.quality, sourceTag: formatTag(pinned), headers: pinned.headers };
          }
          const refreshed = await resolveCandidate(pinned, quality, song.duration);
          if (refreshed && refreshed.url) {
            pinnedMap[pinned.trackKey] = { ...pinned, url: refreshed.url, headers: refreshed.headers, urlCachedAt: Date.now() };
            void ctx.storage.set(PINNED_KEY, pinnedMap);
            return { url: refreshed.url, quality: refreshed.quality, sourceTag: formatTag(pinned), headers: refreshed.headers };
          }
        }

        if (!config.autoFallback) return null;

        // Tier 0: Delegate to other installed & logged-in source plugins (NetEase Cloud / QQ Music / Qishui)
        if (
          config.channels.installedSources &&
          ctx.audio &&
          typeof ctx.audio.resolveFromInstalledSources === 'function'
        ) {
          try {
            const peerRes = await ctx.audio.resolveFromInstalledSources(song, quality);
            if (peerRes && peerRes.url && (await verifyReachable(peerRes.url, peerRes.headers, song.duration))) {
              return peerRes;
            }
          } catch {
            // isolate peer source failures
          }
        }

        // Tier 1: KuGou Alt + Custom API + Direct Kuwo + Direct NetEase (free full tracks)
        const [kgList, customList, kwList, neList] = await Promise.all([
          config.channels.kugouAlt ? findKugouAlt(song, quality).catch(() => []) : Promise.resolve([]),
          config.customApiBase ? findCustomApi(song).catch(() => []) : Promise.resolve([]),
          config.channels.kuwo ? findKuwoDirect(song).catch(() => []) : Promise.resolve([]),
          config.channels.netease ? findNeteaseDirect(song).catch(() => []) : Promise.resolve([]),
        ]);
        const tier1 = [
          ...kgList.slice(0, 2),
          ...customList.slice(0, 1),
          ...kwList.slice(0, 2),
          ...neList.slice(0, 2),
        ].sort((a, b) => b.score - a.score);
        for (const cand of tier1) {
          const r = await resolveCandidate(cand, quality, song.duration);
          if (r && r.url && (await verifyReachable(r.url, r.headers, song.duration))) {
            return { url: r.url, quality: r.quality, sourceTag: formatTag(cand), headers: r.headers };
          }
        }

        // Tier 2: Direct Migu + Bilibili DASH pure audio (strict artist + 10s duration verified)
        const [miguList, biliList] = await Promise.all([
          config.channels.migu ? findMiguDirect(song).catch(() => []) : Promise.resolve([]),
          config.channels.bilibili ? findBili(song).catch(() => []) : Promise.resolve([]),
        ]);
        const tier2 = [...miguList.slice(0, 2), ...biliList.slice(0, 2)].sort((a, b) => b.score - a.score);
        for (const cand of tier2) {
          const r = await resolveCandidate(cand, quality, song.duration);
          if (r && r.url && (await verifyReachable(r.url, r.headers, song.duration))) {
            return { url: r.url, quality: r.quality, sourceTag: formatTag(cand), headers: r.headers };
          }
        }
        return null;
      },
    });

    ctx.registerPanel({
      getBadge() {
        const ch = config.channels || {};
        const enabledCh = [ch.installedSources, ch.kugouAlt, ch.kuwo, ch.netease, ch.migu, ch.bilibili].filter(Boolean).length;
        const pinnedCount = Object.keys(pinnedMap || {}).length;
        if (!config.autoFallback) return { text: '仅手动换源', tone: 'muted' };
        return {
          text: pinnedCount > 0 ? `${enabledCh}通道 · 锁${pinnedCount}首` : `${enabledCh}通道直连解灰`,
          tone: 'success',
        };
      },

      render() {
        const pinnedCount = Object.keys(pinnedMap || {}).length;
        const peerIds =
          ctx.audio && typeof ctx.audio.listOtherSourceIds === 'function'
            ? ctx.audio.listOtherSourceIds()
            : [];
        return {
          subtitle: 'v2.1 全面剔除已失效第三方中转，支持联动已安装网易云/QQ 音源 + 酷狗异版/酷我/网易云/咪咕/B站直连，自动拦截试听片段。',
          sections: [
            {
              title: '直连解灰引擎',
              blocks: [
                {
                  type: 'toggle',
                  id: 'autoFallback',
                  label: '官方无完整源时自动解灰',
                  sub: '优先走酷狗官方与收藏解锁，无完整流时自动跨源补全并校验完整时长',
                  value: Boolean(config.autoFallback),
                  action: 'toggle_auto',
                },
                {
                  type: 'toggle',
                  id: 'showPlayerShortcut',
                  label: '在播放页显示换源快捷按钮',
                  sub: '随时手动试听候选通道或锁定单曲音源',
                  value: typeof ctx.ui.getPlayerShortcutVisible === 'function' ? Boolean(ctx.ui.getPlayerShortcutVisible()) : true,
                  action: 'toggle_player_shortcut',
                },
                {
                  type: 'badge-list',
                  title: '启用的检索通道（点击开关）',
                  items: [
                    { label: `已装音源联动(${peerIds.length})`, active: Boolean(config.channels.installedSources), action: 'toggle_channel', payload: { key: 'installedSources' } },
                    { label: '酷狗异版', active: Boolean(config.channels.kugouAlt), action: 'toggle_channel', payload: { key: 'kugouAlt' } },
                    { label: '酷我直连', active: Boolean(config.channels.kuwo), action: 'toggle_channel', payload: { key: 'kuwo' } },
                    { label: '网易云直连', active: Boolean(config.channels.netease), action: 'toggle_channel', payload: { key: 'netease' } },
                    { label: '咪咕直连', active: Boolean(config.channels.migu), action: 'toggle_channel', payload: { key: 'migu' } },
                    { label: 'B站原版音频', active: Boolean(config.channels.bilibili), action: 'toggle_channel', payload: { key: 'bilibili' } },
                  ],
                },
              ],
            },
            {
              title: '单曲锁定与高级接口',
              blocks: [
                {
                  type: 'kv-grid',
                  columns: 2,
                  items: [
                    { label: '已锁定曲目', value: `${pinnedCount} 首`, accent: pinnedCount > 0 },
                    { label: '防试听校验', value: '严格歌手 + 时长 + 字节门槛' },
                  ],
                },
                {
                  type: 'collapsible',
                  id: 'customApiFold',
                  title: config.customApiBase ? '已配置自建解灰接口' : '可选：接入自建解灰 API',
                  badge: config.customApiBase ? '已启用' : '可选',
                  defaultOpen: Boolean(config.customApiBase),
                  blocks: [
                    {
                      type: 'text-input',
                      id: 'customApiInput',
                      label: '自建解灰接口 URL（返回含 url 字段的 JSON）',
                      placeholder: '例如 https://your-api.example.com/match',
                      value: customApiDraft,
                      action: 'save_custom_api',
                      submitLabel: '保存',
                      clearable: true,
                    },
                  ],
                },
                ...(pinnedCount > 0
                  ? [
                      {
                        type: 'button-row',
                        buttons: [{ id: 'clear-pins', label: '清空全部锁定音源', action: 'clear_pins', variant: 'danger' }],
                      },
                    ]
                  : []),
              ],
            },
          ],
        };
      },

      async onAction(action, payload) {
        if (action === 'toggle_auto') {
          config = { ...config, autoFallback: !config.autoFallback };
          await ctx.storage.set(CONFIG_KEY, config);
        } else if (action === 'toggle_player_shortcut') {
          const cur = typeof ctx.ui.getPlayerShortcutVisible === 'function' ? Boolean(ctx.ui.getPlayerShortcutVisible()) : true;
          if (typeof ctx.ui.setPlayerShortcutVisible === 'function') {
            ctx.ui.setPlayerShortcutVisible(!cur);
            ctx.ui.refreshPanel();
            ctx.ui.toast(!cur ? '已在播放页显示解灰换源按钮' : '已隐藏播放页解灰换源按钮');
          }
        } else if (action === 'toggle_channel' && payload && payload.key) {
          const k = payload.key;
          config = { ...config, channels: { ...config.channels, [k]: !config.channels[k] } };
          await ctx.storage.set(CONFIG_KEY, config);
        } else if (action === 'save_custom_api') {
          const val = String((payload && payload.value) || '').trim().replace(/\/+$/, '');
          if (val && !/^https?:\/\//i.test(val)) {
            ctx.ui.toast('接口地址需以 http:// 或 https:// 开头');
            return;
          }
          customApiDraft = val;
          config = { ...config, customApiBase: val };
          await ctx.storage.set(CONFIG_KEY, config);
          ctx.ui.toast(val ? '已保存自建解灰接口' : '已清除自建解灰接口');
        } else if (action === 'clear_pins') {
          pinnedMap = {};
          await ctx.storage.set(PINNED_KEY, pinnedMap);
          ctx.ui.toast('已清空全部锁定音源');
        }
      },
    });
  },
});
