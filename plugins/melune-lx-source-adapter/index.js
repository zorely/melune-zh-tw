/* global defineMelunePlugin */
// Pure Empty-Shell Custom Source Script Adapter (melune-ext/v1)
// Compliance Notice: Contains ZERO built-in third-party audio sources, URLs, or scripts.
// Users must explicitly acknowledge third-party script responsibility and import their own scripts.

module.exports = defineMelunePlugin({
  async setup(ctx) {
    const STORAGE_KEY = 'lx_adapter.state.v1';
    const MAX_SCRIPTS = 8;
    const MAX_SCRIPT_CHARS = 350000;

    let state = {
      disclaimerAccepted: false,
      enableAsAudioSource: true,
      scripts: [], // [{ id, name, version, author, description, homepage, sourceUrl, code, enabled, addedAt }]
    };

    try {
      const saved = await ctx.storage.get(STORAGE_KEY, null);
      if (saved && typeof saved === 'object') {
        state = {
          disclaimerAccepted: Boolean(saved.disclaimerAccepted),
          enableAsAudioSource: saved.enableAsAudioSource !== false,
          scripts: Array.isArray(saved.scripts) ? saved.scripts.filter((s) => s && typeof s.code === 'string') : [],
        };
      }
    } catch {
      // use clean empty default
    }

    let urlInput = '';
    let codeInput = '';
    let importing = false;
    let activeTab = 'scripts'; // 'scripts' | 'import' | 'about'

    // Compiled script runtime instances keyed by script.id
    const runtimes = new Map();

    async function saveState() {
      await ctx.storage.set(STORAGE_KEY, state);
    }

    function parseScriptHeader(code) {
      const text = String(code || '');
      const readTag = (tag) => {
        const re = new RegExp(`^\\s*\\*?\\s*@${tag}\\s+(.+)$`, 'mi');
        const m = re.exec(text);
        return m ? m[1].trim() : '';
      };
      return {
        name: readTag('name') || '未命名自定义音源脚本',
        description: readTag('description') || '用户自行导入的自定义音源脚本',
        version: readTag('version') || '1.0.0',
        author: readTag('author') || '第三方作者',
        homepage: readTag('homepage') || '',
      };
    }

    function makePureBufferPolyfill() {
      function utf8ToBytes(str) {
        const encoded = encodeURIComponent(String(str || ''));
        const bytes = [];
        for (let i = 0; i < encoded.length; i += 1) {
          if (encoded[i] === '%') {
            bytes.push(parseInt(encoded.slice(i + 1, i + 3), 16));
            i += 2;
          } else {
            bytes.push(encoded.charCodeAt(i));
          }
        }
        return new Uint8Array(bytes);
      }

      function bytesToUtf8(bytes) {
        let s = '';
        for (let i = 0; i < bytes.length; i += 1) {
          s += `%${bytes[i].toString(16).padStart(2, '0')}`;
        }
        try {
          return decodeURIComponent(s);
        } catch {
          return String.fromCharCode.apply(null, Array.from(bytes));
        }
      }

      function bytesToHex(bytes) {
        let out = '';
        for (let i = 0; i < bytes.length; i += 1) {
          out += bytes[i].toString(16).padStart(2, '0');
        }
        return out;
      }

      function hexToBytes(hex) {
        const clean = String(hex || '').replace(/[^0-9a-fA-F]/g, '');
        const out = new Uint8Array(Math.floor(clean.length / 2));
        for (let i = 0; i < out.length; i += 1) {
          out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16) || 0;
        }
        return out;
      }

      function bytesToBase64(bytes) {
        if (typeof btoa === 'function') {
          let bin = '';
          for (let i = 0; i < bytes.length; i += 1) bin += String.fromCharCode(bytes[i]);
          return btoa(bin);
        }
        return '';
      }

      function base64ToBytes(b64) {
        if (typeof atob === 'function') {
          const bin = atob(String(b64 || '').trim());
          const out = new Uint8Array(bin.length);
          for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
          return out;
        }
        return new Uint8Array(0);
      }

      return {
        from(input, encoding) {
          if (input instanceof Uint8Array) return new Uint8Array(input);
          if (Array.isArray(input)) return new Uint8Array(input);
          const enc = String(encoding || 'utf8').toLowerCase();
          if (enc === 'hex') return hexToBytes(input);
          if (enc === 'base64') return base64ToBytes(input);
          return utf8ToBytes(String(input || ''));
        },
        bufToString(buf, format) {
          const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf || 0);
          const fmt = String(format || 'utf8').toLowerCase();
          if (fmt === 'hex') return bytesToHex(bytes);
          if (fmt === 'base64') return bytesToBase64(bytes);
          return bytesToUtf8(bytes);
        },
      };
    }

    function encodeFormBody(obj) {
      if (!obj || typeof obj !== 'object') return '';
      return Object.keys(obj)
        .map((k) => `${encodeURIComponent(k)}=${encodeURIComponent(String(obj[k] == null ? '' : obj[k]))}`)
        .join('&');
    }

    function createSandboxedLxRuntime(scriptRecord) {
      const EVENT_NAMES = {
        request: 'request',
        inited: 'inited',
        updateAlert: 'updateAlert',
      };
      const handlers = {};
      let initedInfo = {
        openDevTools: false,
        status: false,
        sources: {},
      };
      let lastError = '';
      const bufferUtil = makePureBufferPolyfill();

      const lx = {
        EVENT_NAMES,
        version: '2.0.0',
        env: 'desktop',
        currentScriptInfo: {
          name: scriptRecord.name,
          description: scriptRecord.description,
          version: scriptRecord.version,
          author: scriptRecord.author,
          homepage: scriptRecord.homepage,
          rawScript: scriptRecord.code,
        },
        on(eventName, handler) {
          if (typeof handler === 'function') {
            handlers[String(eventName)] = handler;
          }
        },
        send(eventName, data) {
          if (eventName === EVENT_NAMES.inited && data && typeof data === 'object') {
            initedInfo = {
              openDevTools: Boolean(data.openDevTools),
              status: data.status !== false,
              sources: (data.sources && typeof data.sources === 'object') ? data.sources : {},
            };
          }
          return Promise.resolve();
        },
        request(url, options, callback) {
          const opts = (typeof options === 'function' ? {} : options) || {};
          const cb = typeof options === 'function' ? options : callback;
          const method = String(opts.method || 'GET').toUpperCase();
          const headers = { ...(opts.headers || {}) };
          let body;
          if (opts.formUrlEncoded && typeof opts.formUrlEncoded === 'object') {
            body = encodeFormBody(opts.formUrlEncoded);
            if (!headers['Content-Type'] && !headers['content-type']) {
              headers['Content-Type'] = 'application/x-www-form-urlencoded';
            }
          } else if (opts.form && typeof opts.form === 'object') {
            body = encodeFormBody(opts.form);
            if (!headers['Content-Type'] && !headers['content-type']) {
              headers['Content-Type'] = 'application/x-www-form-urlencoded';
            }
          } else if (opts.body !== undefined) {
            if (typeof opts.body === 'object' && opts.body !== null) {
              body = JSON.stringify(opts.body);
              if (!headers['Content-Type'] && !headers['content-type']) {
                headers['Content-Type'] = 'application/json';
              }
            } else {
              body = String(opts.body);
            }
          }

          let cancelled = false;
          const timeoutMs = Math.max(3000, Math.min(20000, Number(opts.timeout) || 10000));
          ctx.http
            .request({
              method,
              url: String(url || '').trim(),
              headers,
              body,
              connectTimeoutMs: Math.min(timeoutMs, 8000),
              readTimeoutMs: timeoutMs,
            })
            .then((res) => {
              if (cancelled || typeof cb !== 'function') return;
              const rawBody = String((res && res.body) || '');
              let parsedBody = rawBody;
              const trimmed = rawBody.trim();
              if ((trimmed.startsWith('{') && trimmed.endsWith('}')) || (trimmed.startsWith('[') && trimmed.endsWith(']'))) {
                try {
                  parsedBody = JSON.parse(trimmed);
                } catch {
                  parsedBody = rawBody;
                }
              }
              const respObj = {
                statusCode: Number((res && res.status) || 200),
                headers: (res && res.headers) || {},
                body: parsedBody,
                raw: rawBody,
              };
              cb(null, respObj, parsedBody);
            })
            .catch((err) => {
              if (cancelled || typeof cb !== 'function') return;
              cb(err instanceof Error ? err : new Error(String(err || 'Network error')), null, null);
            });

          return () => {
            cancelled = true;
          };
        },
        utils: {
          buffer: bufferUtil,
          crypto: {
            md5(str) {
              if (ctx.crypto && typeof ctx.crypto.md5 === 'function') {
                return ctx.crypto.md5(String(str || ''));
              }
              return '';
            },
            randomBytes(size) {
              const n = Math.max(0, Math.min(256, Number(size) || 16));
              const out = new Uint8Array(n);
              for (let i = 0; i < n; i += 1) {
                out[i] = Math.floor(Math.random() * 256);
              }
              return out;
            },
            aesEncrypt(buffer, mode, key, iv) {
              if (ctx.crypto && typeof ctx.crypto.aesEncrypt === 'function') {
                return ctx.crypto.aesEncrypt(buffer, mode, key, iv);
              }
              return bufferUtil.from(buffer);
            },
          },
          zlib: {
            inflate(buf) {
              return Promise.resolve(bufferUtil.from(buf));
            },
            deflate(buf) {
              return Promise.resolve(bufferUtil.from(buf));
            },
          },
        },
      };

      try {
        const sandboxGlobal = {
          lx,
          console: {
            log: (...args) => ctx.log.info(`[LX:${scriptRecord.name}] ${args.map(String).join(' ')}`),
            warn: (...args) => ctx.log.warn(`[LX:${scriptRecord.name}] ${args.map(String).join(' ')}`),
            error: (...args) => ctx.log.error(`[LX:${scriptRecord.name}] ${args.map(String).join(' ')}`),
          },
          setTimeout,
          clearTimeout,
          Promise,
          JSON,
          Math,
          Date,
          URL,
          URLSearchParams,
          encodeURIComponent,
          decodeURIComponent,
          Uint8Array,
        };
        sandboxGlobal.globalThis = sandboxGlobal;
        sandboxGlobal.window = sandboxGlobal;
        sandboxGlobal.self = sandboxGlobal;

        const runner = new Function(
          'lx',
          'globalThis',
          'window',
          'self',
          `"use strict";\n${scriptRecord.code}`,
        );
        runner(lx, sandboxGlobal, sandboxGlobal, sandboxGlobal);
      } catch (err) {
        lastError = (err && err.message) ? err.message : String(err || '脚本初始化异常');
        ctx.log.warn(`LX script init failed (${scriptRecord.name}): ${lastError}`);
      }

      return {
        record: scriptRecord,
        get status() {
          return Boolean(!lastError && typeof handlers[EVENT_NAMES.request] === 'function');
        },
        get sources() {
          return initedInfo.sources || {};
        },
        get error() {
          return lastError;
        },
        async requestMusicUrl(source, lxQuality, musicInfo) {
          const fn = handlers[EVENT_NAMES.request];
          if (typeof fn !== 'function') return '';
          const result = await fn({
            source,
            action: 'musicUrl',
            info: {
              type: lxQuality,
              musicInfo,
            },
          });
          const url = typeof result === 'string' ? result.trim() : String((result && result.url) || '').trim();
          return /^https?:\/\//i.test(url) ? url : '';
        },
      };
    }

    function rebuildRuntimes() {
      runtimes.clear();
      if (!state.disclaimerAccepted) return;
      for (const sc of state.scripts) {
        if (!sc.enabled) continue;
        runtimes.set(sc.id, createSandboxedLxRuntime(sc));
      }
    }

    rebuildRuntimes();

    function mapQualityOrder(preferred) {
      if (preferred === 'high') return ['flac24bit', 'flac', '320k', '128k'];
      if (preferred === 'flac') return ['flac', '320k', '128k'];
      if (preferred === '320') return ['320k', '128k'];
      return ['128k'];
    }

    function lxQualityToMelune(lxQ) {
      if (lxQ === 'flac24bit') return 'high';
      if (lxQ === 'flac') return 'flac';
      if (lxQ === '320k') return '320';
      return '128';
    }

    function buildLxMusicInfo(song, sourceCode) {
      const rawId = String((song && song.id) || '').trim();
      const cleanId = rawId.replace(/^(?:ncm|qqm|qishui)_/i, '');
      const hash = String((song && song.hash) || '').trim();
      const durationSec = Math.max(0, Math.round(Number((song && song.duration) || 0)));
      const min = Math.floor(durationSec / 60);
      const sec = String(durationSec % 60).padStart(2, '0');
      return {
        id: sourceCode === 'kg' && hash ? hash : cleanId || hash,
        songmid: sourceCode === 'kg' && hash ? hash : cleanId || hash,
        hash: hash || undefined,
        name: String((song && song.title) || '').trim(),
        singer: String((song && song.artist) || '').trim(),
        albumName: String((song && song.album) || '').trim(),
        albumId: song && song.albumId ? String(song.albumId) : '',
        interval: durationSec > 0 ? `${min}:${sec}` : '',
        source: sourceCode,
      };
    }

    function resolveCandidateSourcesForSong(song, declaredSources) {
      const declared = Object.keys(declaredSources || {}).filter((k) => {
        const cfg = declaredSources[k];
        return !cfg || !Array.isArray(cfg.actions) || cfg.actions.includes('musicUrl');
      });
      if (!declared.length) return [];
      const rawId = String((song && song.id) || '');
      const preferred = [];
      if (song && song.hash && declared.includes('kg')) preferred.push('kg');
      if (rawId.startsWith('ncm_') && declared.includes('wy')) preferred.push('wy');
      if (rawId.startsWith('qqm_') && declared.includes('tx')) preferred.push('tx');
      return preferred;
    }

    async function resolveViaRuntime(rt, song, preferredQuality) {
      if (!rt || !rt.status) return null;
      const candidateSources = resolveCandidateSourcesForSong(song, rt.sources);
      if (!candidateSources.length) return null;
      const desiredOrder = mapQualityOrder(preferredQuality);
      for (const srcCode of candidateSources) {
        const cfg = rt.sources[srcCode] || {};
        const supported = Array.isArray(cfg.qualitys) && cfg.qualitys.length ? cfg.qualitys : ['128k', '320k', 'flac'];
        const tryQualities = desiredOrder.filter((q) => supported.includes(q));
        const finalQualities = tryQualities.length ? tryQualities : [supported[0]];
        const musicInfo = buildLxMusicInfo(song, srcCode);
        for (const lxQ of finalQualities) {
          try {
            const url = await rt.requestMusicUrl(srcCode, lxQ, musicInfo);
            if (url) {
              return {
                url,
                quality: lxQualityToMelune(lxQ),
                sourceTag: `自定义源 · ${rt.record.name}`,
                sourcePlatform: srcCode === 'wy' ? 'netease' : `lx-${srcCode}`,
                externalId: srcCode === 'wy' ? String(musicInfo.songmid || '') : undefined,
              };
            }
          } catch {
            // try next quality/source
          }
        }
      }
      return null;
    }

    async function importScriptCode(rawCode, sourceUrl = '') {
      if (!state.disclaimerAccepted) {
        ctx.ui.toast('请先阅读并确认空壳适配器免责声明');
        return false;
      }
      const code = String(rawCode || '').trim();
      if (!code) {
        ctx.ui.toast('请先粘贴自定义音源脚本源码');
        return false;
      }
      if (code.length > MAX_SCRIPT_CHARS) {
        ctx.ui.toast('脚本体积超过 350KB 安全上限，请精简后再导入');
        return false;
      }
      if (!/\blx\s*\.\s*on\b|\bEVENT_NAMES\b/.test(code)) {
        ctx.ui.toast('未检测到标准 globalThis.lx 音源协议入口（lx.on / EVENT_NAMES）');
        return false;
      }
      const meta = parseScriptHeader(code);
      const id = `lx_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
      const record = {
        id,
        name: meta.name,
        version: meta.version,
        author: meta.author,
        description: meta.description,
        homepage: meta.homepage,
        sourceUrl: String(sourceUrl || '').trim(),
        code,
        enabled: true,
        addedAt: Date.now(),
      };
      const probe = createSandboxedLxRuntime(record);
      if (probe.error) {
        ctx.ui.toast(`脚本初始化失败：${probe.error}`, 3600);
        return false;
      }
      if (!probe.status) {
        ctx.ui.toast('脚本未注册 lx.on("request") 音源解析器，请检查脚本协议版本', 3400);
        return false;
      }
      state.scripts = [record, ...state.scripts].slice(0, MAX_SCRIPTS);
      await saveState();
      rebuildRuntimes();
      activeTab = 'scripts';
      codeInput = '';
      urlInput = '';
      const srcList = Object.keys(probe.sources || {}).join('/') || '未知';
      ctx.ui.haptic('success');
      ctx.ui.toast(`已导入「${record.name}」v${record.version}（支持平台：${srcList}）`, 3200);
      ctx.ui.refreshPanel();
      return true;
    }

    async function importScriptFromUrl(rawUrl) {
      if (!state.disclaimerAccepted) {
        ctx.ui.toast('请先阅读并确认空壳适配器免责声明');
        return;
      }
      const url = String(rawUrl || '').trim();
      if (!/^https?:\/\/[^\s]+$/i.test(url)) {
        ctx.ui.toast('请输入有效的 http(s):// 脚本直链');
        return;
      }
      importing = true;
      ctx.ui.refreshPanel();
      try {
        const res = await ctx.http.request({
          method: 'GET',
          url,
          headers: { 'User-Agent': 'MELUNE-CustomSourceAdapter/1.0' },
          connectTimeoutMs: 8000,
          readTimeoutMs: 12000,
        });
        const status = Number((res && res.status) || 0);
        const body = String((res && res.body) || '');
        if (status >= 400 || !body.trim()) {
          throw new Error(`HTTP ${status || '网络错误'}`);
        }
        await importScriptCode(body, url);
      } catch (err) {
        ctx.ui.toast(`拉取脚本失败：${(err && err.message) || '请检查链接是否可访问'}`, 3500);
      } finally {
        importing = false;
        ctx.ui.refreshPanel();
      }
    }

    ctx.registerAudioResolver({
      id: 'melune-lx-source-adapter',
      label: '自定义音源脚本适配器',
      async searchCandidates(song, quality) {
        if (!state.disclaimerAccepted || !state.enableAsAudioSource || !runtimes.size) return [];
        const cands = [];
        for (const rt of runtimes.values()) {
          if (!rt.status) continue;
          const srcs = resolveCandidateSourcesForSong(song, rt.sources);
          for (const srcCode of srcs) {
            cands.push({
              id: `external:lx-adapter:${rt.record.id}:${srcCode}`,
              channel: 'external',
              channelLabel: `自定义源 · ${rt.record.name}`,
              provider: 'custom',
              sourcePlatform: `lx-adapter:${rt.record.id}:${srcCode}`,
              externalId: String(song.hash || song.id || ''),
              title: song.title || '',
              artist: song.artist || '',
              album: song.album || '',
              duration: song.duration || 0,
              quality: quality || '320',
              score: 0.9,
            });
          }
        }
        return cands;
      },
      async resolveCandidate(cand, quality) {
        if (!state.disclaimerAccepted || !cand || !String(cand.sourcePlatform || '').startsWith('lx-adapter:')) {
          return null;
        }
        const parts = String(cand.sourcePlatform).split(':');
        const scriptId = parts[1] || '';
        const srcCode = parts[2] || '';
        const rt = runtimes.get(scriptId);
        if (!rt || !rt.status) return null;
        const desiredOrder = mapQualityOrder(quality);
        const cfg = rt.sources[srcCode] || {};
        const supported = Array.isArray(cfg.qualitys) && cfg.qualitys.length ? cfg.qualitys : ['128k', '320k', 'flac'];
        const tryQualities = desiredOrder.filter((q) => supported.includes(q));
        const finalQualities = tryQualities.length ? tryQualities : [supported[0]];
        const musicInfo = buildLxMusicInfo(
          {
            id: cand.externalId,
            hash: srcCode === 'kg' ? cand.externalId : '',
            title: cand.title,
            artist: cand.artist,
            album: cand.album,
            duration: cand.duration,
          },
          srcCode,
        );
        for (const lxQ of finalQualities) {
          try {
            const url = await rt.requestMusicUrl(srcCode, lxQ, musicInfo);
            if (url) {
              return {
                url,
                quality: lxQualityToMelune(lxQ),
                sourceTag: `自定义源 · ${rt.record.name}`,
              };
            }
          } catch {
            // continue
          }
        }
        return null;
      },
      async resolveFallback(song, quality) {
        if (!state.disclaimerAccepted || !state.enableAsAudioSource || !runtimes.size) return null;
        for (const rt of runtimes.values()) {
          const hit = await resolveViaRuntime(rt, song, quality);
          if (hit && hit.url) return hit;
        }
        return null;
      },
    });

    ctx.registerPanel({
      title: '自定义音源脚本适配器',
      subtitle: '纯空壳 LX 协议兼容层 · 零内置源',
      render() {
        const activeCount = Array.from(runtimes.values()).filter((r) => r.status).length;
        const sections = [];

        if (!state.disclaimerAccepted) {
          sections.push({
            blocks: [
              {
                type: 'hero-banner',
                compact: true,
                title: '纯空壳自定义音源协议适配器',
                subtitle:
                  '本插件仅为开源协议运行时兼容层，不内置、不提供、不推荐任何第三方音源脚本或音频接口。您自行导入的外部脚本完全由您个人承担合规责任。',
                badge: '纯空壳 · 零内置源',
                tone: 'slate',
              },
              {
                type: 'button-row',
                buttons: [
                  {
                    id: 'lxAcceptDisclaimer',
                    label: '我已知晓并启用空壳适配器',
                    action: 'acceptDisclaimer',
                    variant: 'primary',
                  },
                ],
              },
            ],
          });
          return { displayMode: 'page', sections };
        }

        sections.push({
          blocks: [
            {
              type: 'segmented',
              id: 'lxTab',
              value: activeTab,
              action: 'switchTab',
              options: [
                { id: 'scripts', label: `已导入脚本 (${state.scripts.length})` },
                { id: 'import', label: '导入脚本' },
                { id: 'about', label: '协议与设置' },
              ],
            },
          ],
        });

        if (activeTab === 'scripts') {
          sections.push({
            blocks: [
              {
                type: 'hero-banner',
                compact: true,
                title: activeCount > 0 ? `已就绪 ${activeCount} 个自定义脚本` : '尚未导入任何自定义脚本',
                subtitle:
                  activeCount > 0
                    ? '已接入弥音统一「音源优先级」与「换源」链路；可在设置中调整与酷狗/其他音源的顺序。'
                    : '本插件默认纯空壳，请切换到「导入脚本」页自行粘贴源码或输入脚本链接。',
                badge: state.enableAsAudioSource ? '解析通道开启' : '解析已暂停',
                tone: activeCount > 0 ? 'indigo' : 'slate',
                primaryAction: { label: '导入新脚本', action: 'switchTab', payload: { value: 'import' } },
              },
            ],
          });

          if (state.scripts.length > 0) {
            for (const sc of state.scripts) {
              const rt = runtimes.get(sc.id);
              const declaredKeys = rt ? Object.keys(rt.sources || {}) : [];
              const statusText = !sc.enabled
                ? '已停用'
                : rt && rt.status
                  ? `运行中 · 平台 ${declaredKeys.join('/') || '通用'}`
                  : `异常：${(rt && rt.error) || '未初始化'}`;
              sections.push({
                title: `${sc.name} v${sc.version}`,
                blocks: [
                  {
                    type: 'notice',
                    tone: sc.enabled && rt && rt.status ? 'success' : 'warning',
                    text: `${statusText} · 作者：${sc.author}${sc.description ? ` · ${sc.description}` : ''}`,
                  },
                  {
                    type: 'button-row',
                    buttons: [
                      {
                        id: `toggle_${sc.id}`,
                        label: sc.enabled ? '停用脚本' : '启用脚本',
                        action: 'toggleScript',
                        payload: { id: sc.id },
                        variant: sc.enabled ? 'secondary' : 'primary',
                      },
                      {
                        id: `remove_${sc.id}`,
                        label: '删除',
                        action: 'deleteScript',
                        payload: { id: sc.id },
                        variant: 'danger',
                      },
                    ],
                  },
                ],
              });
            }
          }
        } else if (activeTab === 'import') {
          sections.push({
            title: '方式一：从用户自定义链接导入 (.js)',
            blocks: [
              {
                type: 'text-input',
                id: 'lxScriptUrlInput',
                label: '自定义脚本 URL',
                placeholder: 'https://example.com/your-custom-source.js',
                value: urlInput,
                action: 'importUrl',
                submitLabel: importing ? '拉取中…' : '拉取并导入',
                clearable: true,
              },
            ],
          });
          sections.push({
            title: '方式二：直接粘贴自定义脚本源码',
            blocks: [
              {
                type: 'text-input',
                id: 'lxScriptCodeInput',
                label: '粘贴标准 globalThis.lx v2 协议 JS 脚本源码',
                placeholder: '// @name ...\n// @version ...\nconst { EVENT_NAMES, on, send, request } = globalThis.lx; ...',
                value: codeInput,
                action: 'importCode',
                submitLabel: '校验并导入',
                clearable: true,
              },
              {
                type: 'notice',
                tone: 'info',
                text: '安全提示：所有用户脚本仅在隔离沙箱中运行，仅开放 lx.request / lx.utils.buffer / lx.utils.crypto 接口，无法读取您的酷狗登录凭证。',
              },
            ],
          });
        } else {
          sections.push({
            title: '运行开关与合规说明',
            blocks: [
              {
                type: 'button-row',
                buttons: [
                  {
                    id: 'lxToggleSource',
                    label: state.enableAsAudioSource ? '停用全局音源解析' : '启用全局音源解析',
                    action: 'toggleEnableSource',
                    variant: state.enableAsAudioSource ? 'secondary' : 'primary',
                  },
                  {
                    id: 'lxClearAll',
                    label: '清空全部脚本',
                    action: 'clearAllScripts',
                    variant: 'danger',
                  },
                ],
              },
              {
                type: 'notice',
                tone: 'info',
                text: '支持协议：LX-Music Custom Source v2（EVENT_NAMES.inited / EVENT_NAMES.request / musicUrl，自动映射 kg/wy/tx 平台与 128k/320k/flac/flac24bit 音质）。本插件不附带任何内置音源。',
              },
            ],
          });
        }

        return { displayMode: 'page', sections };
      },

      async onAction(action, payload) {
        if (action === 'acceptDisclaimer') {
          state.disclaimerAccepted = true;
          await saveState();
          rebuildRuntimes();
          ctx.ui.haptic('success');
          ctx.ui.refreshPanel();
          return;
        }
        if (action === 'switchTab' && payload && payload.value) {
          activeTab = String(payload.value);
          ctx.ui.refreshPanel();
          return;
        }
        if (action === 'importUrl') {
          urlInput = String((payload && payload.value) || '');
          await importScriptFromUrl(urlInput);
          return;
        }
        if (action === 'importCode') {
          codeInput = String((payload && payload.value) || '');
          await importScriptCode(codeInput, '');
          return;
        }
        if (action === 'toggleScript' && payload && payload.id) {
          const id = String(payload.id);
          state.scripts = state.scripts.map((s) => (s.id === id ? { ...s, enabled: !s.enabled } : s));
          await saveState();
          rebuildRuntimes();
          ctx.ui.refreshPanel();
          return;
        }
        if (action === 'deleteScript' && payload && payload.id) {
          const id = String(payload.id);
          state.scripts = state.scripts.filter((s) => s.id !== id);
          await saveState();
          rebuildRuntimes();
          ctx.ui.toast('已删除自定义脚本');
          ctx.ui.refreshPanel();
          return;
        }
        if (action === 'toggleEnableSource') {
          state.enableAsAudioSource = !state.enableAsAudioSource;
          await saveState();
          ctx.ui.refreshPanel();
          return;
        }
        if (action === 'clearAllScripts') {
          state.scripts = [];
          await saveState();
          rebuildRuntimes();
          ctx.ui.toast('已清空全部自定义脚本');
          ctx.ui.refreshPanel();
        }
      },
    });
  },
});
