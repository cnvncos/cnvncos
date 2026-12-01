/* 工具集公共层：账号 / 权限 / 闲置 / 样式
 * 首页、妆娘工具共用；日历保留自身实现但读写同一套 localStorage 键，登录态天然互通。
 * 数据键前缀：账号态沿用 plan_calendar_*（兼容日历）；各工具数据用各自前缀（mua_*）。
 */
(function (global) {
  'use strict';

  const SUPABASE_URL = 'https://mlscnlvzzwqbrnulgchr.supabase.co';
  const SUPABASE_KEY = 'sb_publishable_Qqgv6G3Kj_IVGndu5bEEFA_IZ_fC8OU';
  const CLOUD_ON = !!SUPABASE_URL && !!SUPABASE_KEY;

  // —— 账号态键（与日历完全一致，保证一处登录处处登录）——
  const ACC_KEY = 'plan_calendar_account_v1';
  const LAST_ACC_KEY = 'plan_calendar_last_account_v1';
  const IDLE_TS_KEY = 'plan_calendar_idle_ts_v1';
  const HINT_KEY = 'plan_calendar_hint_v1';
  const PRIVACY_LOCK_KEY = 'plan_calendar_privacy_lock_v1';
  const IDLE_LIMIT = 24 * 60 * 60 * 1000;
  const ACC_RE = /^[\u4e00-\u9fa5A-Za-z0-9]{2,20}$/;
  const USER_RE = /^[\u4e00-\u9fa5A-Za-z0-9]{1,20}$/;

  // —— 轻量存储 ——
  function lsGet(k, d) { try { const v = localStorage.getItem(k); return v === null ? d : v; } catch (e) { return d; } }
  function lsSet(k, v) { try { localStorage.setItem(k, v); } catch (e) {} }
  function lsDel(k) { try { localStorage.removeItem(k); } catch (e) {} }
  function loadHints() { try { return JSON.parse(lsGet(HINT_KEY, '{}')) || {}; } catch (e) { return {}; } }
  function saveHint(name, hint) { const h = loadHints(); if (hint) h[name] = hint; else delete h[name]; lsSet(HINT_KEY, JSON.stringify(h)); }

  let acc = null;
  try { acc = JSON.parse(lsGet(ACC_KEY, 'null')) || null; } catch (e) { acc = null; }

  // —— SHA-256（账号→伪邮箱）——
  const SHA_K = [0x428a2f98,0x71374491,0xb5c0fbcf,0xe9b5dba5,0x3956c25b,0x59f111f1,0x923f82a4,0xab1c5ed5,0xd807aa98,0x12835b01,0x243185be,0x550c7dc3,0x72be5d74,0x80deb1fe,0x9bdc06a7,0xc19bf174,0xe49b69c1,0xefbe4786,0x0fc19dc6,0x240ca1cc,0x2de92c6f,0x4a7484aa,0x5cb0a9dc,0x76f988da,0x983e5152,0xa831c66d,0xb00327c8,0xbf597fc7,0xc6e00bf3,0xd5a79147,0x06ca6351,0x14292967,0x27b70a85,0x2e1b2138,0x4d2c6dfc,0x53380d13,0x650a7354,0x766a0abb,0x81c2c92e,0x92722c85,0xa2bfe8a1,0xa81a664b,0xc24b8b70,0xc76c51a3,0xd192e819,0xd6990624,0xf40e3585,0x106aa070,0x19a4c116,0x1e376c08,0x2748774c,0x34b0bcb5,0x391c0cb3,0x4ed8aa4a,0x5b9cca4f,0x682e6ff3,0x748f82ee,0x78a5636f,0x84c87814,0x8cc70208,0x90befffa,0xa4506ceb,0xbef9a3f7,0xc67178f2];
  function rotr(x, n) { return ((x >>> n) | (x << (32 - n))) >>> 0; }
  function sha256Hex(str) {
    const bytes = new TextEncoder().encode(str);
    const l = bytes.length, total = Math.ceil((l + 9) / 64) * 64;
    const m = new Uint8Array(total); m.set(bytes); m[l] = 0x80;
    const dv = new DataView(m.buffer), bits = l * 8;
    dv.setUint32(total - 8, Math.floor(bits / 4294967296), false);
    dv.setUint32(total - 4, bits >>> 0, false);
    const H = [0x6a09e667,0xbb67ae85,0x3c6ef372,0xa54ff53a,0x510e527f,0x9b05688c,0x1f83d9ab,0x5be0cd19];
    const w = new Uint32Array(64);
    for (let i = 0; i < total; i += 64) {
      for (let j = 0; j < 16; j++) w[j] = dv.getUint32(i + j * 4, false);
      for (let j = 16; j < 64; j++) {
        const a = w[j - 15], b = w[j - 2];
        const s0 = (rotr(a, 7) ^ rotr(a, 18) ^ (a >>> 3)) >>> 0;
        const s1 = (rotr(b, 17) ^ rotr(b, 19) ^ (b >>> 10)) >>> 0;
        w[j] = (w[j - 16] + s0 + w[j - 7] + s1) >>> 0;
      }
      let a = H[0], b = H[1], c = H[2], d = H[3], e = H[4], f = H[5], g = H[6], h = H[7];
      for (let j = 0; j < 64; j++) {
        const S1 = (rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)) >>> 0;
        const ch = ((e & f) ^ ((~e) & g)) >>> 0;
        const t1 = (h + S1 + ch + SHA_K[j] + w[j]) >>> 0;
        const S0 = (rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)) >>> 0;
        const maj = ((a & b) ^ (a & c) ^ (b & c)) >>> 0;
        const t2 = (S0 + maj) >>> 0;
        h = g; g = f; f = e; e = (d + t1) >>> 0; d = c; c = b; b = a; a = (t1 + t2) >>> 0;
      }
      H[0] = (H[0] + a) >>> 0; H[1] = (H[1] + b) >>> 0; H[2] = (H[2] + c) >>> 0; H[3] = (H[3] + d) >>> 0;
      H[4] = (H[4] + e) >>> 0; H[5] = (H[5] + f) >>> 0; H[6] = (H[6] + g) >>> 0; H[7] = (H[7] + h) >>> 0;
    }
    return H.map(function (x) { return x.toString(16).padStart(8, '0'); }).join('');
  }
  function accountEmail(name) { return sha256Hex('plan_calendar::' + name).slice(0, 32) + '@vn.com'; }
  function legacyAccountEmail(name) { return sha256Hex('plan_calendar::' + name).slice(0, 32) + '@qq.com'; }

  // —— 网络层 ——
  async function api(path, opt) {
    opt = opt || {};
    const ctl = new AbortController();
    const tid = setTimeout(function () { ctl.abort(); }, 15000);
    const headers = { apikey: SUPABASE_KEY };
    if (opt.auth !== false && acc && acc.access) headers.Authorization = 'Bearer ' + acc.access;
    if (opt.body !== undefined) headers['Content-Type'] = 'application/json';
    if (opt.headers) Object.assign(headers, opt.headers);
    let res, txt = '';
    try {
      res = await fetch(SUPABASE_URL + path, { method: opt.method || 'GET', headers: headers, body: opt.body !== undefined ? JSON.stringify(opt.body) : undefined, signal: ctl.signal });
      txt = await res.text();
    } catch (e) {
      clearTimeout(tid);
      const er = new Error(e && e.name === 'AbortError' ? '请求超时，请稍后再试' : '网络连不上服务器，请检查网络');
      er.net = true; throw er;
    }
    clearTimeout(tid);
    let data = null; try { data = txt ? JSON.parse(txt) : null; } catch (e) {}
    if (!res.ok) {
      const msg = (data && (data.msg || data.message || data.error_description || data.error)) || ('HTTP ' + res.status);
      const er = new Error(msg); er.status = res.status; er.data = data; throw er;
    }
    return data;
  }
  async function tokenLogin(name, pass) {
    const tryEmail = function (email) { return api('/auth/v1/token?grant_type=password', { method: 'POST', auth: false, body: { email: email, password: pass } }); };
    try {
      return await tryEmail(accountEmail(name));
    } catch (e) {
      const m = String((e && e.message) || '');
      const credential = !e.net && (e.status === 400 || /Invalid login credentials/i.test(m));
      if (!credential) throw e;
      return await tryEmail(legacyAccountEmail(name));
    }
  }
  function friendly(e) {
    const m = String((e && e.message) || e || '');
    if (e && e.net) return m;
    if (/Invalid login credentials/i.test(m)) return '账号或密码错误';
    if (/already registered|already been registered|User already exists/i.test(m)) return '这个账号已被注册，请切到「登录」';
    if (/Email not confirmed|email_not_confirmed/i.test(m)) return '账号还没激活：请联系作者';
    if (/Password should be at least|weak password/i.test(m)) return '密码太短，至少 6 位';
    if (/Signups not allowed/i.test(m)) return '服务端关闭了注册功能';
    if (/JWT expired|invalid_grant|refresh[\s_-]*token/i.test(m)) return '登录已过期，请重新登录';
    if (/duplicate key|23505|profiles_username_lower_uidx/i.test(m)) return '用户名已被使用，请换一个';
    return m || '未知错误';
  }

  // —— 账号状态 ——
  function loggedIn() { return !!(acc && acc.access && acc.uid); }
  function saveAccLocal() { lsSet(ACC_KEY, JSON.stringify(acc)); }
  function rememberAccount(name) { if (name) lsSet(LAST_ACC_KEY, name); }
  function fillLastAccount(inputId) { try { const el = document.getElementById(inputId); if (el && !el.value) { const v = lsGet(LAST_ACC_KEY, ''); if (v) el.value = v; } } catch (e) {} }
  function fmtTime(ts) { if (!ts) return '—'; const d = new Date(ts), p = function (n) { return String(n).padStart(2, '0'); }; return (d.getMonth() + 1) + '月' + p(d.getDate()) + '日 ' + p(d.getHours()) + ':' + p(d.getMinutes()); }

  async function doLogin(name, pass) {
    const j = await tokenLogin(name, pass);
    const meta = (j.user && j.user.user_metadata) || {};
    acc = { uid: j.user.id, account: name, username: meta.username || meta.display_name || '', meta: meta, access: j.access_token, refresh: j.refresh_token, exp: Date.now() + ((j.expires_in || 3600) * 1000), hint: loadHints()[name] || '' };
    rememberAccount(name); touchIdle(true); saveAccLocal();
    if (meta.username && !meta.display_name) {
      api('/auth/v1/user', { method: 'PUT', body: { data: Object.assign({}, meta, { display_name: meta.username }) } })
        .then(function (u) { if (u && u.user_metadata) { acc.meta = u.user_metadata; saveAccLocal(); } }).catch(function () {});
    }
    return acc;
  }
  async function doRegister(name, pass, hint, username) {
    const meta = { account: name, username: username || name, display_name: username || name, hint: hint || '' };
    const j = await api('/auth/v1/signup', { method: 'POST', auth: false, body: { email: accountEmail(name), password: pass, data: meta } });
    if (j && j.access_token) {
      acc = { uid: j.user.id, account: name, username: meta.username, meta: meta, access: j.access_token, refresh: j.refresh_token, exp: Date.now() + ((j.expires_in || 3600) * 1000), hint: hint || '' };
      rememberAccount(name); touchIdle(true); saveAccLocal(); return acc;
    }
    await doLogin(name, pass); return acc;
  }
  // —— 登录态续期：提前静默续 + 多标签原子互斥 + 广播同步（2026-12-01）——
  // 目标：正常使用时不再看到「登录已过期」；同一浏览器多标签不再互相顶掉 refresh token。
  // 24 小时闲置清空与隐私锁保持原样，本段只管「仍在正常使用时」的续期与同步。
  const TOKEN_AHEAD_MS = 5 * 60 * 1000;              // 距到期 5 分钟就算该续了（原来只留 1 分钟）
  const AUTH_LOCK_NAME = 'plan_calendar_auth_refresh_v1';
  const AUTH_CHANNEL_NAME = 'plan_calendar_auth_v1';
  let tokenRefreshing = null;
  let authCh = null;
  try { authCh = (typeof BroadcastChannel !== 'undefined') ? new BroadcastChannel(AUTH_CHANNEL_NAME) : null; } catch (e) { authCh = null; }

  function readLocalAcc() { try { return JSON.parse(lsGet(ACC_KEY, 'null')) || null; } catch (e) { return null; } }
  function authBroadcast(type, extra) { if (!authCh) return; try { authCh.postMessage(Object.assign({ type: type }, extra || {})); } catch (e) {} }
  function adoptSharedAcc(next) {
    if (!next || !next.access || !next.uid) return false;
    if (acc && acc.uid !== next.uid) return false;    // 别把别的账号的 token 接过来
    acc = next;
    logAdminUid = ''; logAdminPromise = null; logIsAdmin = false; logIsOwner = false;
    toolAdminCache = null;
    return true;
  }
  // 静默退出（广播过来的失效/退出）：各页面原有的 onIdleLock 回调负责 reload，这里不重复弹提示
  function quietLogout() {
    const had = !!acc;
    acc = null;
    lsSet(PRIVACY_LOCK_KEY, '1');
    lsDel(ACC_KEY);
    touchIdle(true);
    if (had && typeof idleCb === 'function') { try { idleCb(); } catch (e) {} }
  }
  async function doRefreshLocked() {
    // 锁内复查：另一个标签可能已经刷新并写回，直接用它的新凭证，不再请求一次
    const local = readLocalAcc();
    if (local && local.uid === acc.uid && local.refresh && local.refresh !== acc.refresh) {
      adoptSharedAcc(local);
      return;
    }
    // 等待锁期间已被广播/storage 同步成新凭证：不再重复刷新，否则会白白多一次 rotation
    if (acc.exp && acc.exp - Date.now() > TOKEN_AHEAD_MS) return;
    const usedRefresh = acc.refresh;
    const j = await api('/auth/v1/token?grant_type=refresh_token', { method: 'POST', auth: false, body: { refresh_token: usedRefresh } });
    acc.access = j.access_token; acc.refresh = j.refresh_token || usedRefresh;
    acc.exp = Date.now() + ((j.expires_in || 3600) * 1000);
    if (j.user) {
      if (j.user.id) acc.uid = j.user.id;
      if (j.user.user_metadata) { acc.meta = j.user.user_metadata; if (j.user.user_metadata.username) acc.username = j.user.user_metadata.username; }
    }
    saveAccLocal();                                  // 先把新凭证落盘，别的标签拿锁复查时能看到
    authBroadcast('token', { acc: acc });            // 再广播，让其他标签立刻同步内存态
  }
  async function refreshWithLock() {
    // 老浏览器没有 Web Locks：退回内存单例 + 锁内复查 + storage 广播兜底，不比原来差
    if (global.navigator && navigator.locks && typeof navigator.locks.request === 'function') {
      await navigator.locks.request(AUTH_LOCK_NAME, function () { return doRefreshLocked(); });
    } else {
      await doRefreshLocked();
    }
  }
  async function ensureToken() {
    if (!loggedIn()) throw new Error('未登录');
    if (acc.exp && acc.exp - Date.now() > TOKEN_AHEAD_MS) return;
    if (tokenRefreshing) return tokenRefreshing;
    tokenRefreshing = (async function () {
      try {
        await refreshWithLock();
      } catch (e) {
        // 凭证真的失效：所有标签一起退出重登，不要各弹各的「登录已过期」
        authBroadcast('expire', { reason: String((e && e.message) || '') });
        quietLogout();
        throw e;
      }
    })();
    try { await tokenRefreshing; } finally { tokenRefreshing = null; }
  }
  async function finishLogout() {
    const had = loggedIn();
    if (had) { const tk = acc.access; api('/auth/v1/logout', { method: 'POST', headers: { Authorization: 'Bearer ' + tk } }).catch(function () {}); }
    acc = null;
    lsSet(PRIVACY_LOCK_KEY, '1');
    lsDel(ACC_KEY);
    touchIdle(true);
    if (had) authBroadcast('logout');                 // 一个标签退出，其他标签同步退出
  }

  // —— 密保（security-qa，网关 Verify JWT 关闭，匿名可 get/reset）——
  async function qaApi(body, withAuth) {
    const headers = { 'Content-Type': 'application/json', apikey: SUPABASE_KEY };
    if (withAuth && acc && acc.access) headers.Authorization = 'Bearer ' + acc.access;
    const ctl = new AbortController();
    const tid = setTimeout(function () { ctl.abort(); }, 15000);
    try {
      const res = await fetch(SUPABASE_URL + '/functions/v1/security-qa', { method: 'POST', headers: headers, body: JSON.stringify(body), signal: ctl.signal });
      const txt = await res.text(); let data = null; try { data = txt ? JSON.parse(txt) : null; } catch (e) {}
      if (!res.ok) { const er = new Error((data && data.msg) || ('HTTP ' + res.status)); er.status = res.status; throw er; }
      return data;
    } finally { clearTimeout(tid); }
  }
  // 忘记密码：匿名调 security-qa 的 reset（网关 Verify JWT 关闭）
  async function getQaQuestion(accountName) { return await qaApi({ action: 'get', account: accountName }, false); }
  async function resetPasswordByQa(accountName, answer, newPass) {
    const r = await qaApi({ action: 'reset', account: accountName, answer: answer, newPassword: newPass }, false);
    const res = r && r.result;
    if (res === 'ok') return { ok: true };
    if (res === 'wrong') throw new Error('密保答案不正确');
    if (res === 'locked') throw new Error('尝试次数过多，请 10 分钟后再试');
    if (res === 'bad_password') throw new Error('新密码需要 6~20 位');
    throw new Error('该账号不存在，或没有设置密保问题');
  }

  // —— 权限（whoami 由 parse-log 后端判定，前端只存结果内存态）——
  let logIsAdmin = false, logIsOwner = false, logAdminUid = '', logAdminPromise = null;
  async function whoami(force) {
    if (!CLOUD_ON || !loggedIn()) { logIsAdmin = false; logIsOwner = false; logAdminUid = ''; logAdminPromise = null; return { isAdmin: false, isOwner: false }; }
    const uid = acc.uid;
    if (!force && logAdminUid === uid && logAdminPromise === 'done') return { isAdmin: logIsAdmin, isOwner: logIsOwner };
    if (logAdminPromise && logAdminPromise !== 'done') return logAdminPromise;
    logAdminUid = uid;
    logAdminPromise = (async function () {
      try {
        await ensureToken();
        const res = await fetch(SUPABASE_URL + '/functions/v1/parse-log', {
          method: 'POST', headers: { 'Content-Type': 'application/json', apikey: SUPABASE_KEY, Authorization: 'Bearer ' + acc.access },
          body: JSON.stringify({ action: 'whoami' })
        });
        const data = await res.json();
        logIsAdmin = !!(data && data.isAdmin); logIsOwner = !!(data && data.isOwner);
      } catch (e) { logIsAdmin = false; logIsOwner = false; }
      logAdminPromise = 'done';
      return { isAdmin: logIsAdmin, isOwner: logIsOwner };
    })();
    return logAdminPromise;
  }
  function isAdmin() { return loggedIn() && logIsAdmin === true; }
  function isOwner() { return loggedIn() && logIsOwner === true; }

  // 工具集管理员判定：直接调数据库 security definer 函数（后端判定，前端不存名单）
  let toolAdminCache = null; // null=未查, true/false
  async function isToolAdmin(force) {
    if (!loggedIn()) return false;
    if (!force && toolAdminCache !== null) return toolAdminCache;
    try {
      await ensureToken();
      const uid = acc.uid;
      const r = await api('/rest/v1/rpc/is_tool_admin', { method: 'POST', body: { uid: uid } });
      toolAdminCache = r === true;
    } catch (e) { toolAdminCache = false; }
    return toolAdminCache;
  }
  function clearToolAdminCache() { toolAdminCache = null; }

  // —— 工具开关 ——
  // 2026-12-01 权限收紧：tools 表仅管理员可直读（RLS），普通用户/匿名一律走后端 tool_open() 函数拿布尔结论。
  async function listToolEnabled() {
    try {
      const rows = await api('/rest/v1/tools?select=tool_id,name,enabled_for_all'); // 需登录态；管理员才能读到
      const out = {}; (rows || []).forEach(function (r) { out[r.tool_id] = r; }); return out;
    } catch (e) { return {}; }
  }
  // 工具是否对当前用户可用（后端函数判定：匿名看开关；登录用户=开关开启或自己是管理员）。前端不读表。
  // null = 判定失败（网络/权限异常），与「工具确实关闭(false)」区分，避免误锁工具
  async function toolOpen(toolId) {
    try {
      const r = await api('/rest/v1/rpc/tool_open', { method: 'POST', body: { p_tool_id: String(toolId || '') } });
      return r === true;
    } catch (e) { return null; }
  }
  async function getToolEnabled(toolId) { return await toolOpen(toolId); }

  // —— 闲置 24 小时（与日历同口径：只在页面不可见时累计）——
  let lastActivity = Date.now(), hiddenAt = 0, idleCb = null;
  function loadIdleTs() { const n = Number(lsGet(IDLE_TS_KEY, '')); return Number.isFinite(n) && n > 0 ? n : Date.now(); }
  function touchIdle(force) {
    const now = Date.now(); lastActivity = now;
    if (force || now - (touchIdle._p || 0) > 30000) { touchIdle._p = now; lsSet(IDLE_TS_KEY, String(now)); }
  }
  function checkIdle() {
    if (!loggedIn()) return;
    if (document.hidden && hiddenAt && Date.now() - hiddenAt >= IDLE_LIMIT) { if (typeof idleCb === 'function') idleCb(); }
  }
  function onIdleLock(cb) { idleCb = cb; }
  ['pointerdown', 'keydown', 'wheel', 'touchstart', 'input'].forEach(function (ev) {
    document.addEventListener(ev, function () { touchIdle(); }, { passive: true, capture: true });
  });
  document.addEventListener('visibilitychange', function () {
    if (document.hidden) { hiddenAt = Date.now(); touchIdle(true); }
    else { if (hiddenAt && Date.now() - hiddenAt >= IDLE_LIMIT) { if (typeof idleCb === 'function') idleCb(); } hiddenAt = 0; checkIdle(); if (loggedIn()) ensureToken().catch(function () {}); }
  });
  setInterval(checkIdle, 60000);
  lastActivity = loadIdleTs();
  function idleExpired() { return loggedIn() && Date.now() - lastActivity >= IDLE_LIMIT; }

  // —— 多标签同步接收：BroadcastChannel 主通道 + storage 事件兜底 ——
  function handleAuthMessage(ev) {
    const d = ev && ev.data;
    if (!d || typeof d !== 'object') return;
    if (d.type === 'token') { adoptSharedAcc(d.acc); return; }
    if (d.type === 'expire' || d.type === 'logout') { quietLogout(); }
  }
  if (authCh) { try { authCh.onmessage = handleAuthMessage; } catch (e) {} }
  window.addEventListener('storage', function (e) {
    if (e.key !== ACC_KEY) return;
    if (e.newValue === null) { if (acc) quietLogout(); return; }
    let next = null; try { next = JSON.parse(e.newValue); } catch (err) { return; }
    if (next && next.access && (!acc || next.refresh !== acc.refresh || next.exp !== acc.exp)) adoptSharedAcc(next);
  });
  // 提前静默续期：页面开着且用户在用时，到期前就续，不等到真的过期才报
  setInterval(function () {
    if (loggedIn() && !document.hidden && acc.exp && acc.exp - Date.now() <= TOKEN_AHEAD_MS) {
      ensureToken().catch(function () {});
    }
  }, 180000);

  function privacyLockOn() { try { return localStorage.getItem(PRIVACY_LOCK_KEY) === '1'; } catch (e) { return false; } }
  function privacyLockOff() { lsDel(PRIVACY_LOCK_KEY); }

  global.Cal = {
    SUPABASE_URL: SUPABASE_URL, SUPABASE_KEY: SUPABASE_KEY, CLOUD_ON: CLOUD_ON,
    ACC_KEY: ACC_KEY, IDLE_TS_KEY: IDLE_TS_KEY, IDLE_LIMIT: IDLE_LIMIT,
    ACC_RE: ACC_RE, USER_RE: USER_RE,
    sha256Hex: sha256Hex, accountEmail: accountEmail, api: api, tokenLogin: tokenLogin, friendly: friendly,
    loggedIn: loggedIn, getAcc: function () { return acc; }, saveAccLocal: saveAccLocal, rememberAccount: rememberAccount, fillLastAccount: fillLastAccount, fmtTime: fmtTime,
    doLogin: doLogin, doRegister: doRegister, ensureToken: ensureToken, finishLogout: finishLogout,
    loadHints: loadHints, saveHint: saveHint,
    qaApi: qaApi, getQaQuestion: getQaQuestion, resetPasswordByQa: resetPasswordByQa,
    whoami: whoami, isAdmin: isAdmin, isOwner: isOwner,
    isToolAdmin: isToolAdmin, clearToolAdminCache: clearToolAdminCache,
    getToolEnabled: getToolEnabled, listToolEnabled: listToolEnabled, toolOpen: toolOpen,
    touchIdle: touchIdle, idleExpired: idleExpired, onIdleLock: onIdleLock,
    privacyLockOn: privacyLockOn, privacyLockOff: privacyLockOff
  };
})(window);
