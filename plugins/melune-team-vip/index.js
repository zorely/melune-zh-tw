// melune-team-vip v1.2.1 (melune-ext/v1)
// MIT License — Adapted for melune-ext/v1 from oneday5799/EchoMusicPlugins/auto-team-vip (v1.2.5).
// Zero-config automatic experience matching EchoMusic:
//   - Built-in default community v2 pool (overridable in collapsible advanced settings)
//   - Auto-team enabled out of the box when user installs this optional community plugin
//   - Clean EchoMusic-style UI: Period + Time Window + Created Team (with reward) + Joined Team (with reward) + Auto Switch
//   - Full (1)->(8) automatic state machine + heartbeat timer + per-account risk-control circuit breaker (12h cooldown).

let activeHeartbeatTimer = null;

module.exports = defineMelunePlugin({
  async setup(ctx) {
    const CONFIG_KEY = 'config.v3';
    const TOKENS_KEY = 'poolTokens.v2';
    const DISABLED_KEY = 'poolAuthDisabled.v2';
    const LAST_PERIOD_KEY = 'lastPeriodId.v2';
    const RISK_BLOCK_KEY = 'riskBlock.v1';

    const DEFAULT_COMMUNITY_POOL = 'https://echo-team-pool.oneday.vip';
    const COMPAT_PLUGIN_VERSION = '1.2.5';
    const TARGET_MEMBERS = 3;
    const RETRY_MAX = 3;
    const RETRY_DELAY_MS = 1800;
    const MIN_RUN_INTERVAL_MS = 8000;
    const HEARTBEAT_TICK_MS = 60_000;
    const FULLFLOW_INTERVAL_MS = 10 * 60_000;
    const JOINED_SNAPSHOT_INTERVAL_MS = 30 * 60_000;
    const INACTIVE_PROBE_INTERVAL_MS = 30 * 60_000;
    const RISK_COOLDOWN_MS = 12 * 60 * 60_000;
    const POOL_BACKOFF_STEPS_MS = [5, 15, 30].map((m) => m * 60_000);
    const POOL_EMPTY_BACKOFF_MS = [20, 30, 60].map((m) => m * 60_000);
    const POOL_429_BACKOFF_MS = 60_000;

    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    const logInfo = (msg) => typeof ctx.log === 'function' && ctx.log('info', msg);
    const logWarn = (msg) => typeof ctx.log === 'function' && ctx.log('warn', msg);

    let config = await ctx.storage.get(CONFIG_KEY, {
      autoEnabled: true,
      customPoolUrl: '',
    });
    let poolTokens = await ctx.storage.get(TOKENS_KEY, {});
    let poolAuthDisabled = await ctx.storage.get(DISABLED_KEY, {});
    let riskBlocks = await ctx.storage.get(RISK_BLOCK_KEY, {});
    if (!riskBlocks || typeof riskBlocks !== 'object') riskBlocks = {};

    let running = false;
    let runChain = Promise.resolve();
    let lastRunAt = 0;
    let lastFullAt = 0;
    let lastSnapshotAt = 0;
    let lastPanelFetchAt = 0;
    let stateUserId = '';

    const poolBackoff = { step: 0, nextAttemptAt: 0 };
    const poolEmptyBackoff = { step: 0, nextAttemptAt: 0 };
    let pool429Until = 0;

    const state = {
      period: null,
      periodState: 'unknown',
      created: null,
      joined: null,
      joinedChecked: false,
      statusMessage: '',
      statusTone: 'info',
      lastErrorDetail: '',
      flowSteps: [],
      lastSyncTime: '',
    };

    function pick(obj, keys, fallback = '') {
      if (!obj || typeof obj !== 'object') return fallback;
      for (const k of keys) {
        if (obj[k] !== undefined && obj[k] !== null && obj[k] !== '') return obj[k];
      }
      return fallback;
    }

    function normalizeHttps(raw) {
      const s = String(raw || '').trim().replace(/\/+$/, '');
      if (!s) return '';
      return /^https:\/\//i.test(s) ? s : '';
    }

    function getActivePoolBase() {
      return normalizeHttps(config.customPoolUrl) || DEFAULT_COMMUNITY_POOL;
    }

    function extractBody(resOrErr) {
      if (!resOrErr || typeof resOrErr !== 'object') return {};
      if (resOrErr.response && resOrErr.response.body && typeof resOrErr.response.body === 'object') {
        return resOrErr.response.body;
      }
      if (resOrErr.body && typeof resOrErr.body === 'object') return resOrErr.body;
      return resOrErr;
    }

    function normalizePeriod(body) {
      const d = (body && body.data) || body || {};
      const current = (d && (d.current_period_info || d.period_info)) || d;
      const periodId = String(pick(current, ['id', 'period_id', 'periodId', 'activity_id'], '')).trim();
      if (!periodId) return null;
      const total = Number(
        pick(current, ['team_member_count', 'member_count', 'team_num', 'target_member', 'limit', 'need_count'], TARGET_MEMBERS),
      );
      const statusRaw = Number(pick(current, ['status'], -1));
      return {
        periodId,
        periodName: String(pick(current, ['name', 'period_name', 'title'], `第 ${periodId} 期`)).trim(),
        startTime: String(pick(current, ['start_time'], '')).trim(),
        endTime: String(pick(current, ['end_time'], '')).trim(),
        active: statusRaw === 0,
        totalMembers: total >= TARGET_MEMBERS ? total : TARGET_MEMBERS,
      };
    }

    function normalizeTeamInfo(body) {
      const d = (body && body.data) || body || {};
      const toMembers = (list) => {
        if (!Array.isArray(list)) return [];
        const out = [];
        for (const m of list.slice(0, TARGET_MEMBERS)) {
          const userid = String(pick(m, ['userid', 'user_id'], ''));
          if (!userid) continue;
          out.push({
            userid,
            nick: String(pick(m, ['nick_name', 'nickname', 'nick'], '')).slice(0, 48),
            role: Number(pick(m, ['role'], 2)) === 1 ? 1 : 2,
            reward: String(pick(m, ['vip_desc', 'reward_desc'], '')).slice(0, 48),
          });
        }
        return out;
      };
      const toTeam = (t) => {
        if (!t || typeof t !== 'object') return null;
        const code = String(pick(t, ['team_code', 'code', 'teamCode'], '')).trim();
        if (!code) return null;
        const listLen = Array.isArray(t.member_list) ? t.member_list.length : 0;
        const mc = listLen > 0 ? listLen : Number(pick(t, ['member_count', 'count', 'members_count', 'current_count'], 1));
        const members = toMembers(t.member_list);
        let vipDesc = String(pick(t, ['vip_desc', 'reward_desc'], '')).trim();
        if (!vipDesc && members.length) {
          const ownReward = members.find((m) => m.reward);
          if (ownReward) vipDesc = ownReward.reward;
        }
        return {
          code,
          memberCount: Math.min(TARGET_MEMBERS, Math.max(1, Math.round(Number(mc) || 1))),
          captain: String(pick(t, ['captain'], '')),
          members,
          vipDesc,
        };
      };
      const createList = Array.isArray(d.my_create_team_list) ? d.my_create_team_list : [];
      const joinListRaw = d.my_join_team_list;
      const joinList = Array.isArray(joinListRaw) ? joinListRaw : [];
      return {
        created: toTeam(createList[0]),
        joined: toTeam(joinList[0]),
        joinedChecked: Array.isArray(joinListRaw),
      };
    }

    function parseBizResponse(resOrErr) {
      const body = extractBody(resOrErr);
      const isObj = Boolean(body) && typeof body === 'object';
      const statusNum = Number(pick(body, ['status'], NaN));
      const hasErrCode = isObj && (body.error_code !== undefined || body.errcode !== undefined || body.code !== undefined);
      const errorCode = Number(pick(body, ['error_code', 'errcode', 'code'], 0));
      const errorMsg = String(pick(body, ['error_msg', 'msg', 'message'], '')).trim();
      const httpStatus = Number((resOrErr && resOrErr.status) || 0);
      const httpOk = httpStatus >= 200 && httpStatus < 400;
      const bizOk = statusNum === 1 && (!hasErrCode || errorCode === 0);
      return { httpOk, bizOk, errorCode, errorMsg, body };
    }

    function resetViewStateForUser(uid) {
      const normUid = String(uid || '');
      if (stateUserId === normUid) return;
      stateUserId = normUid;
      state.period = null;
      state.periodState = 'unknown';
      state.created = null;
      state.joined = null;
      state.joinedChecked = false;
      state.statusMessage = '';
      state.statusTone = 'info';
      state.lastErrorDetail = '';
      state.flowSteps = [];
      state.lastSyncTime = '';
      lastRunAt = 0;
      lastFullAt = 0;
      lastSnapshotAt = 0;
      lastPanelFetchAt = 0;
    }

    function extractRiskControl(resOrErr, route = '') {
      const body = extractBody(resOrErr) || {};
      const headers = (resOrErr && (resOrErr.headers || (resOrErr.response && resOrErr.response.headers))) || {};
      const data = body && typeof body.data === 'object' && body.data ? body.data : {};
      const rawMsg = String(
        pick(body, ['error_msg', 'msg', 'message'], '') ||
          (resOrErr && typeof resOrErr.message === 'string' ? resOrErr.message : ''),
      ).trim();
      const ssaCode = String(
        body.ssaCode ??
          body.ssa_code ??
          data.ssaCode ??
          data.ssa_code ??
          headers['ssa-code'] ??
          headers['SSA-CODE'] ??
          '',
      ).trim();
      const bodyEventId = String(data.event_id ?? body.event_id ?? '').trim();
      const msgEventMatch = /bj_tx_event_[a-z0-9_]+/i.exec(rawMsg);
      const eventId = bodyEventId || ssaCode || (msgEventMatch ? msgEventMatch[0] : '');
      const errorCode = Number(pick(body, ['error_code', 'errcode', 'code'], 0));
      const isRisk =
        Boolean(eventId) ||
        errorCode === 20028 ||
        /安全验证|安全校验|触发风控|风控拦截|风险控制|验证事件/i.test(rawMsg);
      if (!isRisk) return null;
      return {
        isRisk: true,
        eventId,
        errorCode: Number.isFinite(errorCode) ? errorCode : 0,
        route,
        message: rawMsg || '酷狗活动接口返回安全风控校验',
      };
    }

    function getActiveRiskBlock(uid) {
      const key = String(uid || '');
      if (!key) return null;
      const entry = riskBlocks[key];
      if (!entry || typeof entry !== 'object') return null;
      if (!entry.until || Date.now() >= Number(entry.until)) {
        delete riskBlocks[key];
        void ctx.storage.set(RISK_BLOCK_KEY, riskBlocks).catch(() => {});
        return null;
      }
      return entry;
    }

    async function tripRiskBlock(uid, riskInfo) {
      const key = String(uid || '');
      if (!key) return null;
      const entry = {
        until: Date.now() + RISK_COOLDOWN_MS,
        eventId: String((riskInfo && riskInfo.eventId) || '').trim(),
        route: String((riskInfo && riskInfo.route) || '').trim(),
        errorCode: Number((riskInfo && riskInfo.errorCode) || 0) || 0,
        message: String((riskInfo && riskInfo.message) || '').trim(),
        triggeredAt: Date.now(),
      };
      riskBlocks[key] = entry;
      await ctx.storage.set(RISK_BLOCK_KEY, riskBlocks);
      return entry;
    }

    async function clearRiskBlock(uid) {
      const key = String(uid || '');
      if (!key || !riskBlocks[key]) return;
      delete riskBlocks[key];
      await ctx.storage.set(RISK_BLOCK_KEY, riskBlocks);
    }

    function formatClockAt(ts) {
      const d = new Date(ts);
      const pad = (n) => String(n).padStart(2, '0');
      return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
    }

    function formatRiskRemaining(untilTs) {
      const remMs = Math.max(60_000, Number(untilTs || 0) - Date.now());
      const totalMins = Math.ceil(remMs / 60_000);
      const hours = Math.floor(totalMins / 60);
      const mins = totalMins % 60;
      const clock = formatClockAt(untilTs);
      if (hours > 0 && mins > 0) return `约 ${hours} 小时 ${mins} 分钟（至 ${clock}）`;
      if (hours > 0) return `约 ${hours} 小时（至 ${clock}）`;
      return `约 ${mins} 分钟（至 ${clock}）`;
    }

    function buildRiskNoticeText(entry) {
      if (!entry) return '';
      const remain = formatRiskRemaining(entry.until);
      const evPart = entry.eventId ? `（事件 ${entry.eventId}）` : '';
      return `当前账号触发酷狗活动风控${evPart}，已自动暂停该账号后台组队 ${remain}，避免重复打扰，切回其他正常账号不受影响。请先在酷狗概念版完成一次安全校验，再点击上方「解除冷却并重试」。`;
    }

    function classifyJoinError(body) {
      const risk = extractRiskControl({ body }, '/team/join');
      if (risk) {
        return { kind: 'risk_control', errorCode: risk.errorCode, errorMsg: risk.message, risk };
      }
      const errorCode = Number(pick(body, ['error_code', 'errcode', 'code'], 0));
      const errorMsg = String(pick(body, ['error_msg', 'msg', 'message'], '')).trim();
      const msg = errorMsg.toLowerCase();
      let kind = 'transient';
      if (errorCode === 143004 || errorCode === 20006 || msg.includes('满') || msg.includes('full')) {
        kind = 'full';
      } else if (
        errorCode === 143010 ||
        errorCode === 143005 ||
        msg.includes('已加入') ||
        msg.includes('是队伍成员') ||
        msg.includes('已参') ||
        msg.includes('只能加入') ||
        msg.includes('joined')
      ) {
        kind = 'already_joined';
      } else if (
        errorCode === 143001 ||
        msg.includes('不存在') ||
        msg.includes('无效') ||
        msg.includes('已解散') ||
        msg.includes('组队码错误')
      ) {
        kind = 'invalid';
      }
      return { kind, errorCode, errorMsg };
    }

    function poolAvailable() {
      return Date.now() >= poolBackoff.nextAttemptAt && Date.now() >= pool429Until;
    }

    function poolWaitMinutes() {
      const rem = Math.max(poolBackoff.nextAttemptAt, pool429Until) - Date.now();
      return Math.max(1, Math.ceil(rem / 60_000));
    }

    function markPoolUp() {
      poolBackoff.step = 0;
      poolBackoff.nextAttemptAt = 0;
      pool429Until = 0;
    }

    function markPoolDown() {
      const idx = Math.min(poolBackoff.step, POOL_BACKOFF_STEPS_MS.length - 1);
      poolBackoff.nextAttemptAt = Date.now() + POOL_BACKOFF_STEPS_MS[idx];
      poolBackoff.step = Math.min(poolBackoff.step + 1, POOL_BACKOFF_STEPS_MS.length - 1);
    }

    function markPoolEmpty() {
      if (poolEmptyBackoff.nextAttemptAt > Date.now()) return;
      const idx = Math.min(poolEmptyBackoff.step, POOL_EMPTY_BACKOFF_MS.length - 1);
      poolEmptyBackoff.nextAttemptAt = Date.now() + POOL_EMPTY_BACKOFF_MS[idx];
      poolEmptyBackoff.step = Math.min(poolEmptyBackoff.step + 1, POOL_EMPTY_BACKOFF_MS.length - 1);
    }

    function clearPoolEmpty() {
      poolEmptyBackoff.step = 0;
      poolEmptyBackoff.nextAttemptAt = 0;
    }

    function isCfChallenge(status, text) {
      if (status !== 403 && status !== 503) return false;
      return /Attention Required|Just a moment|cf-browser-verification|cf_chl_|challenge-platform/i.test(String(text || ''));
    }

    async function poolPost(path, payload) {
      const base = getActivePoolBase();
      const headers = {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        'Accept-Language': 'zh-CN,zh;q=0.9',
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36',
        'X-Plugin-Version': COMPAT_PLUGIN_VERSION,
      };
      const attemptOnce = async () => {
        try {
          const res = await ctx.http.postJson(`${base}${path}`, payload, headers, 8000);
          const status = Number(res && res.status) || 0;
          const data = (res && res.json) || null;
          const bodyText = String((res && res.body) || '');
          if (isCfChallenge(status, bodyText)) {
            return {
              ok: false,
              status,
              data,
              cfChallenge: true,
              error: '码池请求被 Cloudflare 拦截。若正在使用代理/VPN 请关闭后重试。',
            };
          }
          if (status === 403 && data && (data.error === 'version_mismatch' || data.error === 'version_missing')) {
            return { ok: false, status: 403, data, error: data.message || '码池要求更新插件版本', needUpdate: true };
          }
          return { ok: status >= 200 && status < 300, status, data, error: (data && data.message) || '' };
        } catch (e) {
          return { ok: false, status: 0, data: null, error: (e && e.message) || '无法连接组队码池' };
        }
      };
      let r = await attemptOnce();
      if (!r.ok && !r.cfChallenge && (r.status === 0 || r.status >= 500)) {
        await sleep(500);
        r = await attemptOnce();
      }
      return r;
    }

    async function callKugouSafe(route, params, userid) {
      try {
        const res = await ctx.kugou.callRoute(route, params, { userid });
        const risk = extractRiskControl(res, route);
        return risk ? { ...res, risk } : res;
      } catch (e) {
        const wrapped = {
          status: Number(e && e.status) || 502,
          body: extractBody(e),
          headers: (e && (e.headers || (e.response && e.response.headers))) || undefined,
          message: e && typeof e.message === 'string' ? e.message : '',
        };
        const risk = extractRiskControl(wrapped, route);
        return risk ? { ...wrapped, risk } : wrapped;
      }
    }

    async function sendSnapshot(periodId, uid, teamInfo, confirm = false) {
      const authKey = `${periodId}:${uid}`;
      if (poolAuthDisabled[authKey]) return { status: 'disabled', msg: '本期码池校验停用（下期自动恢复）' };
      if (!confirm && !poolAvailable()) {
        return { status: 'down', msg: `码池暂时不可用，约 ${poolWaitMinutes()} 分钟后自动重试` };
      }

      const payload = {
        period_id: periodId,
        uid,
        token: poolTokens[uid] || '',
        created: teamInfo.created
          ? {
              code: teamInfo.created.code,
              member_count: teamInfo.created.memberCount,
              captain: teamInfo.created.captain || uid,
              members: teamInfo.created.members,
            }
          : null,
        joined: teamInfo.joined
          ? {
              code: teamInfo.joined.code,
              member_count: teamInfo.joined.memberCount,
              captain: teamInfo.joined.captain || '',
              members: teamInfo.joined.members,
            }
          : null,
        joined_checked: teamInfo.joinedChecked === true,
      };

      const r = await poolPost('/v2/snapshot', payload);
      if (r.ok) {
        markPoolUp();
        if (r.data && r.data.token) {
          poolTokens[uid] = r.data.token;
          await ctx.storage.set(TOKENS_KEY, poolTokens);
        }
        return { status: 'ok', msg: '快照同步成功' };
      }
      if (r.status === 401) {
        poolAuthDisabled[authKey] = true;
        await ctx.storage.set(DISABLED_KEY, poolAuthDisabled);
        return { status: 'disabled', msg: '身份校验失败，本期码池已停用（下期恢复）' };
      }
      if (r.status === 429) {
        pool429Until = Date.now() + POOL_429_BACKOFF_MS;
        return { status: 'down', msg: '码池限速中，1 分钟后自动重试' };
      }
      markPoolDown();
      return { status: 'down', msg: r.error || `码池暂时不可用，约 ${poolWaitMinutes()} 分钟后自动重试` };
    }

    function formatClock() {
      const d = new Date();
      const pad = (n) => String(n).padStart(2, '0');
      return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
    }

    async function executeFlow(reason, opts = {}) {
      const snapshotOnly = Boolean(opts.snapshotOnly);
      const force = Boolean(opts.force);
      const silent = Boolean(opts.silent);
      const manual = Boolean(opts.manual);

      const acc = ctx.kugou.getActiveAccount();
      if (!acc) {
        resetViewStateForUser('');
        state.statusTone = 'warning';
        state.statusMessage = '请先在「我的」登录酷狗账号';
        ctx.ui.refreshPanel();
        return;
      }
      const uid = String(acc.userid);
      resetViewStateForUser(uid);

      if (manual) {
        await clearRiskBlock(uid);
      } else {
        const activeBlock = getActiveRiskBlock(uid);
        if (activeBlock) {
          state.statusTone = 'warning';
          state.statusMessage = buildRiskNoticeText(activeBlock);
          state.lastErrorDetail = `risk_blocked uid=${uid} route=${activeBlock.route} event=${activeBlock.eventId || '-'} until=${new Date(activeBlock.until).toISOString()}`;
          ctx.ui.refreshPanel();
          return;
        }
      }

      if (!force && Date.now() - lastRunAt < MIN_RUN_INTERVAL_MS) return;

      lastRunAt = Date.now();
      if (!snapshotOnly) lastFullAt = lastRunAt;

      running = true;
      const steps = [
        { label: '查询当期活动', status: 'running', detail: '查询中…' },
        { label: '核验双维度队伍', status: 'idle', detail: '' },
      ];
      if (config.autoEnabled && !snapshotOnly) {
        steps.push({ label: '同步组队码池', status: 'idle', detail: '' });
        steps.push({ label: '自动匹配入队', status: 'idle', detail: '' });
      }
      state.flowSteps = steps;
      ctx.ui.refreshPanel();

      const abortIfRiskBlocked = async (res, stepIdx, stepLabel) => {
        if (!res || !res.risk) return false;
        const entry = await tripRiskBlock(uid, res.risk);
        if (steps[stepIdx]) {
          steps[stepIdx] = {
            label: stepLabel,
            status: 'failed',
            detail: '触发酷狗风控，已立即熔断冷却 12 小时',
          };
        }
        state.statusTone = 'warning';
        state.statusMessage = buildRiskNoticeText(entry);
        state.lastErrorDetail = `risk_control route=${res.risk.route} code=${res.risk.errorCode} event=${res.risk.eventId || '-'} msg=${res.risk.message}`;
        logWarn(`账号 ${uid} 在 ${res.risk.route} 触发酷狗风控 (${res.risk.eventId || res.risk.errorCode})，已自动冷却 12 小时`);
        if (!silent) {
          ctx.ui.toast('当前账号触发酷狗活动风控，已暂停后台组队 12 小时');
        }
        return true;
      };

      try {
        // ① GUARD
        const pRes = await callKugouSafe('/team/period/info', {}, uid);
        if (await abortIfRiskBlocked(pRes, 0, '查询当期活动')) return;
        const pParsed = parseBizResponse(pRes);
        const period = pParsed.bizOk ? normalizePeriod(pParsed.body) : null;
        if (!period) {
          state.period = null;
          state.periodState = 'error';
          const msg = pParsed.errorMsg || '暂未获取到活动期次';
          steps[0] = { label: '查询当期活动', status: 'failed', detail: msg };
          state.statusTone = 'error';
          state.statusMessage = msg;
          state.lastErrorDetail = `endpoint=/team/period/info status=${pRes.status} msg=${msg}`;
          logWarn(`期次查询失败: ${msg}`);
          return;
        }

        const lastPeriodId = await ctx.storage.get(LAST_PERIOD_KEY, '');
        if (lastPeriodId && lastPeriodId !== period.periodId) {
          clearPoolEmpty();
          const pruned = {};
          for (const k of Object.keys(poolAuthDisabled)) {
            if (k.startsWith(`${period.periodId}:`)) pruned[k] = poolAuthDisabled[k];
          }
          poolAuthDisabled = pruned;
          await ctx.storage.set(DISABLED_KEY, poolAuthDisabled);
        }
        await ctx.storage.set(LAST_PERIOD_KEY, period.periodId);

        state.period = period;
        state.periodState = period.active ? 'active' : 'inactive';
        steps[0] = {
          label: '查询当期活动',
          status: period.active ? 'success' : 'skipped',
          detail: period.active ? period.periodName : `${period.periodName}（未开启）`,
        };
        if (!period.active) {
          state.statusTone = 'warning';
          state.statusMessage = '当前活动期次未开启，下一期将自动继续';
          return;
        }

        // ② MYINFO
        steps[1] = { label: '核验双维度队伍', status: 'running', detail: '同步中…' };
        ctx.ui.refreshPanel();
        const infoRes = await callKugouSafe('/team/my/info', { period_id: period.periodId }, uid);
        if (await abortIfRiskBlocked(infoRes, 1, '核验双维度队伍')) return;
        const infoParsed = parseBizResponse(infoRes);
        if (!infoParsed.bizOk) {
          const msg = infoParsed.errorMsg || '获取队伍状态失败';
          steps[1] = { label: '核验双维度队伍', status: 'failed', detail: msg };
          state.statusTone = 'error';
          state.statusMessage = msg;
          return;
        }
        let myInfo = normalizeTeamInfo(infoParsed.body);
        state.created = myInfo.created;
        state.joined = myInfo.joined;
        state.joinedChecked = myInfo.joinedChecked;
        state.lastSyncTime = formatClock();

        // Auto OFF: zero external pool requests
        if (!config.autoEnabled) {
          lastSnapshotAt = Date.now();
          steps[1] = { label: '核验双维度队伍', status: 'success', detail: '已同步酷狗队伍状态' };
          state.statusMessage = '';
          return;
        }

        // Auto-create own team if missing
        if (!myInfo.created) {
          steps[1] = { label: '核验双维度队伍', status: 'running', detail: '自动创建我的队伍…' };
          ctx.ui.refreshPanel();
          const createRes = await callKugouSafe('/team/my', { period_id: period.periodId }, uid);
          if (await abortIfRiskBlocked(createRes, 1, '核验双维度队伍')) return;
          const reInfoRes = await callKugouSafe('/team/my/info', { period_id: period.periodId }, uid);
          if (await abortIfRiskBlocked(reInfoRes, 1, '核验双维度队伍')) return;
          const reInfoParsed = parseBizResponse(reInfoRes);
          if (reInfoParsed.bizOk) {
            myInfo = normalizeTeamInfo(reInfoParsed.body);
            state.created = myInfo.created;
            state.joined = myInfo.joined;
            state.joinedChecked = myInfo.joinedChecked;
          }
        }
        steps[1] = {
          label: '核验双维度队伍',
          status: 'success',
          detail: myInfo.created ? `已建队 ${myInfo.created.code}` : '已核验',
        };

        // ③ SNAPSHOT
        if (steps[2]) {
          steps[2] = { label: '同步组队码池', status: 'running', detail: '上报快照…' };
          ctx.ui.refreshPanel();
        }
        const snap = await sendSnapshot(period.periodId, uid, myInfo, false);
        lastSnapshotAt = Date.now();
        if (snap.status !== 'ok') {
          if (steps[2]) steps[2] = { label: '同步组队码池', status: 'failed', detail: snap.msg };
          state.statusTone = 'warning';
          state.statusMessage = snap.msg;
          state.lastErrorDetail = `pool=${getActivePoolBase()} period=${period.periodId} msg=${snap.msg}`;
          logWarn(`码池同步失败: ${snap.msg}`);
          return;
        }
        if (steps[2]) steps[2] = { label: '同步组队码池', status: 'success', detail: '快照已同步' };

        if (snapshotOnly || myInfo.joined) {
          if (steps[3]) {
            steps[3] = {
              label: '自动匹配入队',
              status: 'already',
              detail: myInfo.joined ? `已加入 ${myInfo.joined.code}` : '保活完成',
            };
          }
          state.statusMessage = '';
          state.lastErrorDetail = '';
          logInfo(`组队状态健康 (${reason})`);
          return;
        }

        // ⑤→⑦ ASSIGN / JOIN / RESULT
        if (steps[3]) {
          steps[3] = { label: '自动匹配入队', status: 'running', detail: '自动匹配车队中…' };
          ctx.ui.refreshPanel();
        }
        const excludedCodes = new Set();
        let joinedOk = false;
        let lastFailReason = '';

        for (let attempt = 1; attempt <= RETRY_MAX; attempt += 1) {
          if (!poolAvailable()) {
            lastFailReason = `码池暂时不可用，约 ${poolWaitMinutes()} 分钟后自动重试`;
            break;
          }
          const assignRes = await poolPost('/v2/join', {
            period_id: period.periodId,
            uid,
            token: poolTokens[uid] || '',
            exclude_codes: Array.from(excludedCodes).slice(0, 3),
          });
          if (!assignRes.ok) {
            if (assignRes.status === 401) {
              poolAuthDisabled[`${period.periodId}:${uid}`] = true;
              await ctx.storage.set(DISABLED_KEY, poolAuthDisabled);
              lastFailReason = '身份校验失败，本期码池停用（下期恢复）';
            } else if (assignRes.status === 429) {
              pool429Until = Date.now() + POOL_429_BACKOFF_MS;
              lastFailReason = '码池限速中，稍后自动重试';
            } else {
              markPoolDown();
              lastFailReason = assignRes.error || `码池暂时不可用，约 ${poolWaitMinutes()} 分钟后自动重试`;
            }
            break;
          }

          const d = assignRes.data || {};
          if (d.reason === 'already_joined') {
            joinedOk = true;
            break;
          }
          const targetCode = String(d.code || (d.team && d.team.team_code) || '').trim();
          const leaseId = String(d.lease_id || '').trim();
          if (d.reason === 'pool_empty' || !targetCode) {
            markPoolEmpty();
            lastFailReason = '当前码池暂无空位队伍，将自动持续等待匹配';
            break;
          }

          clearPoolEmpty();
          const joinRes = await callKugouSafe('/team/join', { team_code: targetCode }, uid);
          if (joinRes.risk) {
            if (leaseId) {
              await poolPost('/v2/join/result', {
                period_id: period.periodId,
                uid,
                token: poolTokens[uid] || '',
                lease_id: leaseId,
                result: 'failed',
                error_kind: 'transient',
              }).catch(() => {});
            }
            await abortIfRiskBlocked(joinRes, 3, '自动匹配入队');
            return;
          }
          const joinParsed = parseBizResponse(joinRes);
          if (joinParsed.bizOk) {
            if (leaseId) {
              await poolPost('/v2/join/result', {
                period_id: period.periodId,
                uid,
                token: poolTokens[uid] || '',
                lease_id: leaseId,
                result: 'success',
                error_kind: '',
              }).catch(() => {});
            }
            joinedOk = true;
            logInfo(`自动加入车队成功: ${targetCode}`);
            break;
          }

          const errInfo = classifyJoinError(joinParsed.body);
          if (errInfo.kind === 'risk_control') {
            if (leaseId) {
              await poolPost('/v2/join/result', {
                period_id: period.periodId,
                uid,
                token: poolTokens[uid] || '',
                lease_id: leaseId,
                result: 'failed',
                error_kind: 'transient',
              }).catch(() => {});
            }
            await abortIfRiskBlocked({ risk: errInfo.risk }, 3, '自动匹配入队');
            return;
          }
          lastFailReason = errInfo.errorMsg || `入队失败（错误码 ${errInfo.errorCode || '-'}）`;
          if (leaseId) {
            await poolPost('/v2/join/result', {
              period_id: period.periodId,
              uid,
              token: poolTokens[uid] || '',
              lease_id: leaseId,
              result: 'failed',
              error_kind: errInfo.kind,
            }).catch(() => {});
          }
          if (errInfo.kind === 'already_joined') {
            joinedOk = true;
            break;
          }
          if (errInfo.kind === 'full' || errInfo.kind === 'invalid') {
            excludedCodes.add(targetCode);
          }
          if (attempt < RETRY_MAX) await sleep(RETRY_DELAY_MS);
        }

        // ⑧ VERIFY
        const verifyRes = await callKugouSafe('/team/my/info', { period_id: period.periodId }, uid);
        if (await abortIfRiskBlocked(verifyRes, 3, '自动匹配入队')) return;
        const verifyParsed = parseBizResponse(verifyRes);
        if (verifyParsed.bizOk) {
          myInfo = normalizeTeamInfo(verifyParsed.body);
          state.created = myInfo.created;
          state.joined = myInfo.joined;
          state.joinedChecked = myInfo.joinedChecked;
          state.lastSyncTime = formatClock();
          await sendSnapshot(period.periodId, uid, myInfo, true).catch(() => {});
        }

        if (myInfo.joined || joinedOk) {
          if (steps[3]) {
            steps[3] = {
              label: '自动匹配入队',
              status: 'success',
              detail: myInfo.joined ? `已加入 ${myInfo.joined.code}` : '已确认入队',
            };
          }
          state.statusMessage = '';
          state.lastErrorDetail = '';
          if (!silent && myInfo.joined) {
            ctx.ui.haptic('success');
            ctx.ui.toast(`已自动加入车队 ${myInfo.joined.code}`);
          }
        } else {
          if (steps[3]) steps[3] = { label: '自动匹配入队', status: 'failed', detail: lastFailReason || '暂未匹配到空位' };
          state.statusTone = 'warning';
          state.statusMessage = lastFailReason || '本轮暂未匹配成功，将自动重试';
          state.lastErrorDetail = `period=${period.periodId} msg=${state.statusMessage}`;
        }
      } finally {
        running = false;
        ctx.ui.refreshPanel();
      }
    }

    function enqueueFlow(reason, opts = {}) {
      runChain = runChain.then(() => executeFlow(reason, opts)).catch(() => {});
      return runChain;
    }

    async function manualJoinCode(rawCode) {
      const code = String(rawCode || '').trim();
      if (!code) {
        ctx.ui.toast('请输入队伍邀请码');
        return;
      }
      const acc = ctx.kugou.getActiveAccount();
      if (!acc) {
        ctx.ui.toast('请先登录酷狗账号');
        return;
      }
      const uid = String(acc.userid);
      resetViewStateForUser(uid);
      await clearRiskBlock(uid);
      running = true;
      ctx.ui.refreshPanel();
      let riskTriggered = false;
      try {
        const res = await callKugouSafe('/team/join', { team_code: code }, uid);
        if (res.risk) {
          riskTriggered = true;
          const entry = await tripRiskBlock(uid, res.risk);
          state.statusTone = 'warning';
          state.statusMessage = buildRiskNoticeText(entry);
          state.lastErrorDetail = `risk_control route=/team/join code=${res.risk.errorCode} event=${res.risk.eventId || '-'} msg=${res.risk.message}`;
          ctx.ui.toast('当前账号触发酷狗活动风控，已暂停后台组队 12 小时');
          return;
        }
        const parsed = parseBizResponse(res);
        if (!parsed.bizOk) {
          ctx.ui.toast(parsed.errorMsg || `加入失败（错误码 ${parsed.errorCode || '-'}）`);
          return;
        }
        ctx.ui.haptic('success');
        ctx.ui.toast(`已加入队伍 ${code}`);
      } finally {
        running = false;
        ctx.ui.refreshPanel();
      }
      if (!riskTriggered) {
        await enqueueFlow('after_manual_join', { force: true, silent: true });
      }
    }

    if (activeHeartbeatTimer) {
      clearInterval(activeHeartbeatTimer);
      activeHeartbeatTimer = null;
    }
    activeHeartbeatTimer = setInterval(() => {
      if (!config.autoEnabled || running) return;
      const acc = ctx.kugou.getActiveAccount();
      if (!acc) return;
      const uid = String(acc.userid);
      resetViewStateForUser(uid);
      if (getActiveRiskBlock(uid)) return;
      const now = Date.now();
      if (state.periodState === 'inactive') {
        if (now - lastRunAt >= INACTIVE_PROBE_INTERVAL_MS) void enqueueFlow('heartbeat_inactive', { silent: true });
        return;
      }
      if (state.joined) {
        if (now - lastSnapshotAt >= JOINED_SNAPSHOT_INTERVAL_MS) {
          void enqueueFlow('heartbeat_joined', { snapshotOnly: true, silent: true });
        }
        return;
      }
      if (now >= poolEmptyBackoff.nextAttemptAt && now - lastFullAt >= FULLFLOW_INTERVAL_MS) {
        void enqueueFlow('heartbeat_retry', { silent: true });
      }
    }, HEARTBEAT_TICK_MS);

    ctx.onAppLaunch(async () => {
      if (!config.autoEnabled) return;
      const acc = ctx.kugou.getActiveAccount();
      if (acc && getActiveRiskBlock(String(acc.userid))) return;
      await sleep(1800);
      await enqueueFlow('app_launch', { force: true, silent: true });
    });

    ctx.onAuthLogin(async () => {
      if (!config.autoEnabled) return;
      const acc = ctx.kugou.getActiveAccount();
      if (acc) {
        resetViewStateForUser(String(acc.userid));
        if (getActiveRiskBlock(String(acc.userid))) {
          ctx.ui.refreshPanel();
          return;
        }
      }
      await sleep(1200);
      await enqueueFlow('auth_login', { force: true, silent: true });
    });

    ctx.registerPanel({
      getBadge() {
        const acc = ctx.kugou.getActiveAccount();
        if (!acc) return { text: '未登录', tone: 'muted' };
        const uid = String(acc.userid);
        if (getActiveRiskBlock(uid)) {
          return { text: '风控冷却中', tone: 'warning' };
        }
        const total = (state.period && state.period.totalMembers) || TARGET_MEMBERS;
        const pName = state.period ? state.period.periodName : '';
        if (state.joined && stateUserId === uid) {
          const full = state.joined.memberCount >= total;
          return {
            text: `${pName ? `${pName} ` : ''}${state.joined.memberCount}/${total}`,
            tone: full ? 'success' : 'accent',
          };
        }
        if (config.autoEnabled) {
          return { text: pName ? `${pName} 自动中` : '自动运行中', tone: 'accent' };
        }
        return { text: '已关闭', tone: 'muted' };
      },

      render() {
        const acc = ctx.kugou.getActiveAccount();
        if (!acc) {
          resetViewStateForUser('');
          return {
            sections: [
              {
                blocks: [
                  {
                    type: 'notice',
                    tone: 'info',
                    title: '请先登录酷狗账号',
                    text: '在「我的」登录账号后，自动组队将立即为您完成建队、匹配与瓜分 VIP。',
                  },
                ],
              },
            ],
          };
        }

        const uid = String(acc.userid);
        resetViewStateForUser(uid);
        const riskBlock = getActiveRiskBlock(uid);

        if (!running && !riskBlock && Date.now() - lastPanelFetchAt > 40_000) {
          lastPanelFetchAt = Date.now();
          void enqueueFlow('panel_open', {
            force: true,
            silent: true,
            snapshotOnly: Boolean(config.autoEnabled && state.joined),
          });
        }

        const total = (state.period && state.period.totalMembers) || TARGET_MEMBERS;
        const timeRange =
          state.period && state.period.startTime && state.period.endTime
            ? `${state.period.startTime} ~ ${state.period.endTime}`
            : state.period && state.period.endTime
              ? `活动截止 ${state.period.endTime}`
              : riskBlock
                ? `该账号后台组队冷却中（${formatRiskRemaining(riskBlock.until)}）`
                : '正在同步本期活动时间…';

        const createdSummary = state.created
          ? `${state.created.memberCount}/${total} 人${state.created.vipDesc ? ` · ${state.created.vipDesc}` : ''}`
          : riskBlock
            ? '风控冷却中'
            : '等待自动创建';
        const joinedSummary = state.joined
          ? `${state.joined.memberCount}/${total} 人${state.joined.vipDesc ? ` · ${state.joined.vipDesc}` : ''}`
          : riskBlock
            ? '已暂停自动匹配'
            : config.autoEnabled
              ? '自动匹配中…'
              : '尚未加入';

        const mainBlocks = [
          {
            type: 'hero-stat',
            label: state.period ? `活动期次 · ${state.period.periodName}` : '酷狗概念版组队瓜分 VIP',
            value: state.joined
              ? `${state.joined.memberCount}/${total}`
              : state.created
                ? `${state.created.memberCount}/${total}`
                : running
                  ? '…'
                  : '--',
            unit: state.joined && state.joined.memberCount >= total ? '已满员' : state.joined ? '已入队' : '',
            sub: timeRange,
            badge: riskBlock
              ? '风控冷却中'
              : config.autoEnabled
                ? state.joined
                  ? '自动保活'
                  : '自动组队中'
                : '已暂停',
          },
          {
            type: 'toggle',
            id: 'autoEnabled',
            label: '自动组队',
            sub: config.autoEnabled
              ? '全自动建队、匹配队友与定时保活；遇风控自动按账号冷却 12 小时'
              : '已关闭；关闭时仅查询队伍状态，不连接组队码池',
            value: Boolean(config.autoEnabled),
            action: 'toggle_auto',
          },
          {
            type: 'button-row',
            buttons: [
              {
                id: 'refresh-now',
                label: running ? '同步中…' : riskBlock ? '解除冷却并重试' : '立即刷新',
                action: 'run_now',
                variant: riskBlock ? 'primary' : 'secondary',
                loading: running,
              },
            ],
          },
        ];

        if (riskBlock) {
          mainBlocks.push({
            type: 'notice',
            tone: 'warning',
            title: '该账号触发酷狗活动风控，已自动暂停后台组队',
            text: buildRiskNoticeText(riskBlock),
          });
        } else if (state.statusMessage) {
          mainBlocks.push({ type: 'notice', tone: state.statusTone, text: state.statusMessage });
        }

        const teamBlocks = [];
        if (state.created) {
          teamBlocks.push({
            type: 'copy-code',
            label: `我创建的队伍（${createdSummary}）`,
            code: state.created.code,
            hint: state.created.members.length
              ? `成员：${state.created.members.map((m) => m.nick || m.userid).join('、')}`
              : undefined,
          });
        }
        if (state.joined) {
          teamBlocks.push({
            type: 'copy-code',
            label: `我加入的队伍（${joinedSummary}）`,
            code: state.joined.code,
            hint: state.joined.members.length
              ? `成员：${state.joined.members.map((m) => m.nick || m.userid).join('、')}`
              : undefined,
          });
        }
        if (!state.created && !state.joined) {
          teamBlocks.push({
            type: 'kv-grid',
            columns: 2,
            items: [
              { label: '我创建的队伍', value: createdSummary },
              { label: '我加入的队伍', value: joinedSummary },
            ],
          });
        }

        const advancedBlocks = [
          {
            type: 'text-input',
            id: 'manual_code',
            label: '手动加入好友队伍',
            placeholder: '输入好友邀请码（可选）',
            value: '',
            submitLabel: '加入',
            action: 'manual_join',
          },
          {
            type: 'text-input',
            id: 'custom_pool',
            label: '自定义自建 v2 码池（留空默认用社区池）',
            placeholder: '留空自动使用默认社区码池',
            value: config.customPoolUrl || '',
            submitLabel: '保存',
            action: 'save_custom_pool',
            hint: `当前正在使用：${config.customPoolUrl ? config.customPoolUrl : '内置默认社区 v2 码池'}`,
          },
        ];
        if (state.flowSteps.length) {
          advancedBlocks.push({ type: 'steps', items: state.flowSteps });
        }
        if (state.lastErrorDetail) {
          advancedBlocks.push({
            type: 'button-row',
            buttons: [{ id: 'copy-err', label: '复制错误详情', action: 'copy_error', variant: 'secondary' }],
          });
        }

        return {
          sections: [
            { title: '本期组队状态', blocks: mainBlocks },
            { title: '我的队伍', blocks: teamBlocks },
            {
              blocks: [
                {
                  type: 'collapsible',
                  id: 'team-advanced',
                  title: '更多选项（手动加队 / 自建码池）',
                  summary: config.customPoolUrl ? '已设自建池' : '默认免配置',
                  defaultOpen: false,
                  blocks: advancedBlocks,
                },
              ],
            },
          ],
        };
      },

      async onAction(action, payload) {
        if (action === 'toggle_auto') {
          config = { ...config, autoEnabled: Boolean(payload && payload.value) };
          await ctx.storage.set(CONFIG_KEY, config);
          if (config.autoEnabled) {
            await enqueueFlow('toggle_on', { force: true, silent: false, manual: true });
          } else {
            state.statusMessage = '';
            ctx.ui.refreshPanel();
          }
          return;
        }
        if (action === 'run_now') {
          await enqueueFlow('manual_refresh', { force: true, silent: false, manual: true });
          return;
        }
        if (action === 'manual_join') {
          await manualJoinCode(payload && payload.value);
          return;
        }
        if (action === 'save_custom_pool') {
          const raw = String((payload && payload.value) || '').trim();
          if (raw && !normalizeHttps(raw)) {
            ctx.ui.toast('自建码池必须使用 https:// 开头');
            return;
          }
          config = { ...config, customPoolUrl: normalizeHttps(raw) };
          await ctx.storage.set(CONFIG_KEY, config);
          markPoolUp();
          clearPoolEmpty();
          ctx.ui.toast(config.customPoolUrl ? '已切换至自建码池' : '已恢复默认社区码池');
          if (config.autoEnabled) await enqueueFlow('pool_changed', { force: true, silent: true });
          return;
        }
        if (action === 'copy_error' && state.lastErrorDetail) {
          await ctx.ui.copy(state.lastErrorDetail);
          ctx.ui.toast('已复制诊断详情');
        }
      },
    });
  },

  teardown() {
    if (activeHeartbeatTimer) {
      clearInterval(activeHeartbeatTimer);
      activeHeartbeatTimer = null;
    }
  },
});
