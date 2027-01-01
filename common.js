/* 工具集公共层：账号 / 权限 / 本机锁 / 样式
 * 首页、妆娘工具共用；日历保留自身实现但读写同一套 localStorage 键，登录态天然互通。
 * 数据键前缀：账号态沿用 plan_calendar_*（兼容日历）；各工具数据用各自前缀（mua_*）。
 */
(function (global) {
  'use strict';

  const SUPABASE_URL = 'https://mlscnlvzzwqbrnulgchr.supabase.co';
  const SUPABASE_KEY = 'sb_publishable_Qqgv6G3Kj_IVGndu5bEEFA_IZ_fC8OU';
  const CLOUD_ON = !!SUPABASE_URL && !!SUPABASE_KEY;

  // —— 账号态键（与日历完全一致，保证一处登录处处登录）——
  // 官网试用版只允许使用独立的本机游客空间，不接入正式账号、跨页登录或云端写入。
  const trial=!!document.querySelector('meta[name="cos-plan-trial"]');
  const trialPrefix=trial?'cos-plan/trial-v1/':'';
  const ACC_KEY = trialPrefix+'plan_calendar_account_v1';
  const LAST_ACC_KEY = trialPrefix+'plan_calendar_last_account_v1';
  const IDLE_TS_KEY = trialPrefix+'plan_calendar_idle_ts_v1';
  const HINT_KEY = trialPrefix+'plan_calendar_hint_v1';
  // 仅标记过的兼容页面可以启用新版。开发环境用回环标志独立演练。
  const planRelease=location.origin==='https://cnvn.top';
  const loopback=['localhost','127.0.0.1','[::1]'].includes(location.hostname);
  const rollout=!trial&&!!document.querySelector('meta[name="cos-plan-client"][content="1"]')&&(planRelease||loopback&&!!document.querySelector('meta[name="cos-rollout"]'));
  const preview=trial||rollout||loopback&&!!document.querySelector('meta[name="cos-preview"]');
  function activeOwner(){
    if(trial)return '';
    const a=JSON.parse(localStorage.getItem(ACC_KEY)||'null');
    return a?.access&&a?.uid?a.uid:'';
  }
  const spaceOwner=preview?activeOwner():'';
  const prefix=trial?trialPrefix:preview?'cos-plan/'+(spaceOwner?'account/'+encodeURIComponent(spaceOwner):'guest')+'/':'';
  global.CalSpace=Object.freeze({preview,trial,rollout,prefix,owner:spaceOwner});
  if(preview){
    function checkSpace(){
      if(activeOwner()!==spaceOwner){
        document.documentElement.hidden=true;location.reload();
      }
    }
    window.addEventListener('storage',e=>{if(e.key===ACC_KEY||e.key===null)checkSpace()});
    window.addEventListener('pageshow',e=>{if(e.persisted)checkSpace()});
  }
  const PRIVACY_LOCK_KEY = prefix+'plan_calendar_privacy_lock_v1';
  // 全站偏好设置（三页共用 + 以后新页面直接接入；不属于业务数据，退出登录清数据时保留）
  const SETTINGS_KEY = trialPrefix+'cos_settings_v1';
  // 全站明暗主题：三页共用同一键，切一处另两页继承；兼容首页旧键
  const THEME_KEY = trialPrefix+'cos_theme_v1';
  const ACC_RE = /^[\u4e00-\u9fa5A-Za-z0-9]{2,20}$/;
  const USER_RE = /^[\u4e00-\u9fa5A-Za-z0-9]{1,20}$/;

  // —— 轻量存储 ——
  function lsGet(k, d) { try { const v = localStorage.getItem(k); return v === null ? d : v; } catch (e) { return d; } }
  function lsSet(k, v) { try { localStorage.setItem(k, v); } catch (e) {} }
  function lsDel(k) { try { localStorage.removeItem(k); } catch (e) {} }
  function loadHints() { try { return JSON.parse(lsGet(HINT_KEY, '{}')) || {}; } catch (e) { return {}; } }
  function saveHint(name, hint) { const h = loadHints(); if (hint) h[name] = hint; else delete h[name]; lsSet(HINT_KEY, JSON.stringify(h)); }

  // —— 全站偏好设置：所有页面读写同一个键。新增页面只要引 common.js + pwa.js 即自动获得 ——
  function loadSettings() { try { const s = JSON.parse(lsGet(SETTINGS_KEY, '{}')); return (s && typeof s === 'object' && !Array.isArray(s)) ? s : {}; } catch (e) { return {}; } }
  function getSetting(k, d) { const s = loadSettings(); return Object.prototype.hasOwnProperty.call(s, k) ? s[k] : d; }
  function setSetting(k, v) { const s = loadSettings(); s[k] = v; lsSet(SETTINGS_KEY, JSON.stringify(s)); }

  // —— 全站主题：同时写 data-theme 与 .dark，让两套旧选择器都生效 ——
  function getTheme() {
    const v = lsGet(THEME_KEY, '');
    if (v === 'dark' || v === 'light') return v;
    const old = lsGet(trialPrefix+'tool_hub_theme_v1', '');
    if (old === 'dark' || old === 'light') return old;
    return 'light';
  }
  function applyThemeAttrs(v) {
    const root = document.documentElement;
    if (!root) return;
    if (v === 'dark') { root.setAttribute('data-theme', 'dark'); root.classList.add('dark'); }
    else { root.setAttribute('data-theme', 'light'); root.classList.remove('dark'); }
  }
  function setTheme(mode) {
    const v = mode === 'dark' ? 'dark' : 'light';
    lsSet(THEME_KEY, v);
    lsSet(trialPrefix+'tool_hub_theme_v1', v); // 兼容仍读旧键的历史页面
    applyThemeAttrs(v);
    return v;
  }
  applyThemeAttrs(getTheme());
  try {
    window.addEventListener('storage', function (e) {
      if (e.key === THEME_KEY || e.key === trialPrefix+'tool_hub_theme_v1') applyThemeAttrs(getTheme());
    });
  } catch (e) {}

  let acc = null;
  try { acc = trial?null:JSON.parse(lsGet(ACC_KEY, 'null')) || null; } catch (e) { acc = null; }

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
  // 多个标签页共用同一份登录态：请求前从 localStorage 取最新 token，避免一边续期后另一边还在用旧凭证
  function adoptFromStore() {
    const l = readLocalAcc();
    if (!l || !acc || !l.uid || l.uid !== acc.uid || !l.access) return;
    acc.access = l.access;
    acc.refresh = l.refresh || acc.refresh;
    acc.exp = l.exp || acc.exp;
  }
  async function api(path, opt) {
    if(trial)throw Error('试用版不连接正式账号');
    opt = opt || {};
    adoptFromStore();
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
  // 隐私锁保持原样，本段只管「仍在正常使用时」的续期与同步。
  const TOKEN_AHEAD_MS = 5 * 60 * 1000;              // 距到期 5 分钟就算该续了（原来只留 1 分钟）
  const AUTH_LOCK_NAME = 'plan_calendar_auth_refresh_v1';
  const AUTH_CHANNEL_NAME = 'plan_calendar_auth_v1';
  let tokenRefreshing = null;
  let authCh = null;
  try { authCh = (!trial&&typeof BroadcastChannel !== 'undefined') ? new BroadcastChannel(AUTH_CHANNEL_NAME) : null; } catch (e) { authCh = null; }

  // 管理员模式：默认关，只存内存，刷新页面即失效。按钮能否出现由后端 can_admin_mode 判定。
  let adminModeOn = false, canAdminModeCache = null;
  const ADMIN_MODE_EVENT = 'cos_admin_mode_changed_v1';

  function readLocalAcc() { try { return JSON.parse(lsGet(ACC_KEY, 'null')) || null; } catch (e) { return null; } }
  function authBroadcast(type, extra) { if (!authCh) return; try { authCh.postMessage(Object.assign({ type: type }, extra || {})); } catch (e) {} }
  function adoptSharedAcc(next) {
    if (!next || !next.access || !next.uid) return false;
    if (acc && acc.uid !== next.uid) return false;    // 别把别的账号的 token 接过来
    acc = next;
    logAdminUid = ''; logAdminPromise = null; logIsAdmin = false; logIsOwner = false;
    toolAdminCache = null;
    adminModeOn = false; canAdminModeCache = null;
    return true;
  }
  // 静默退出（广播过来的失效/退出）：不重复弹提示
  // lock=false 表示「退出但保留本机数据」：本机留着真实数据，不能上隐私锁，否则下次无法上行
  function quietLogout(lock) {
    acc = null;
    adminModeOn = false; canAdminModeCache = null;
    if (lock !== false) lsSet(PRIVACY_LOCK_KEY, '1');
    lsDel(ACC_KEY);
    // 账号没了，本机锁就成了孤儿：下次打开 PIN 配置对不上会卡在解锁框，一起清掉
    lsDel(LOCK_KEY); hideLock();
    touchIdle(true);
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
    adminModeOn = false; canAdminModeCache = null;
    lsSet(PRIVACY_LOCK_KEY, '1');
    lsDel(ACC_KEY);
    lsDel(LOCK_KEY); hideLock();                      // 退出即解锁，避免留下验不过的孤儿 PIN 锁
    touchIdle(true);
    if (had) authBroadcast('logout');                 // 一个标签退出，其他标签同步退出
  }

  // —— 密保（security-qa，网关 Verify JWT 关闭，匿名可 get/reset）——
  async function qaApi(body, withAuth) {
    adoptFromStore();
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
  function clearToolAdminCache() { toolAdminCache = null; canAdminModeCache = null; setAdminMode(false); }

  // 后端判定「是否允许看到管理员模式按钮」：只返回布尔，不暴露名单
  async function canAdminMode(force) {
    if (!loggedIn()) { canAdminModeCache = null; return false; }
    if (!force && canAdminModeCache !== null) return canAdminModeCache;
    try {
      await ensureToken();
      const uid = acc.uid;
      const r = await api('/rest/v1/rpc/can_admin_mode', { method: 'POST', body: { uid: uid } });
      canAdminModeCache = r === true;
    } catch (e) { canAdminModeCache = false; }
    return canAdminModeCache;
  }
  function adminModeActive() { return loggedIn() && adminModeOn === true && canAdminModeCache !== false; }
  // 开发中功能放行判定（2026-12-15）：用后端 can_admin_mode（账号级权限），不能只看 adminModeActive
  // —— 管理员模式开关「只存内存」，整页导航（首页 → 笔记）时会丢失，超级管理员照样被拦。
  async function devAllowed() {
    if (!loggedIn()) return false;
    if (adminModeOn === true) return true;
    try { return await canAdminMode(); } catch (e) { return false; }
  }
  function devAllowedCached() { return loggedIn() && (adminModeOn === true || canAdminModeCache === true); }
  function setAdminMode(on) {
    const next = !!on && canAdminModeCache === true;
    if (adminModeOn === next) return;
    adminModeOn = next;
    try { window.dispatchEvent(new CustomEvent(ADMIN_MODE_EVENT, { detail: { on: next } })); } catch (e) {}
  }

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

  // —— 本机锁（可选，默认关闭）：只遮挡，不退出、不清数据、永不过期 ——
  const PIN_KEY = trialPrefix+'plan_calendar_pin_v1';
  const LOCK_KEY = trialPrefix+'plan_calendar_lock_v1';
  let lastActivity = Date.now(), hiddenAt = 0;

  function loadIdleTs() { const n = Number(lsGet(IDLE_TS_KEY, '')); return Number.isFinite(n) && n > 0 ? n : Date.now(); }
  function touchIdle(force) {
    const now = Date.now(); lastActivity = now;
    if (force || now - (touchIdle._p || 0) > 30000) { touchIdle._p = now; lsSet(IDLE_TS_KEY, String(now)); }
  }
  ['pointerdown', 'keydown', 'wheel', 'touchstart', 'input'].forEach(function (ev) {
    document.addEventListener(ev, function () { touchIdle(); }, { passive: true, capture: true });
  });
  document.addEventListener('visibilitychange', function () {
    if (document.hidden) { hiddenAt = Date.now(); touchIdle(true); return; }
    if (hiddenAt && Date.now() - hiddenAt >= 30000) checkIdle();
    hiddenAt = 0;
    if (loggedIn()) ensureToken().catch(function () {});
  });
  lastActivity = loadIdleTs();

  function pinConfig() {
    try {
      const c = JSON.parse(lsGet(PIN_KEY, 'null'));
      if (!c || !c.hash || !acc || c.uid !== acc.uid) return null;
      return c;
    } catch (e) { return null; }
  }
  function isLocked() { return lsGet(LOCK_KEY, '') === '1'; }
  async function pinHash(pin, salt) {
    const raw = 'cos::' + salt + '::' + pin;
    try {
      const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(raw));
      return Array.from(new Uint8Array(buf)).map(function (b) { return b.toString(16).padStart(2, '0'); }).join('');
    } catch (e) {
      // 非安全上下文（本地 file:// 打开）没有 crypto.subtle，退回轻量散列，仅防随手看
      let h1 = 5381, h2 = 52711;
      for (let i = 0; i < raw.length; i++) { const c = raw.charCodeAt(i); h1 = ((h1 * 33) ^ c) >>> 0; h2 = ((h2 * 31) + c) >>> 0; }
      return 'fnv' + h1.toString(16) + h2.toString(16);
    }
  }
  async function setPin(pin, idleMs) {
    if (!acc || !acc.uid) throw new Error('未登录');
    if (!/^\d{4}$/.test(pin)) throw new Error('PIN 需要 4 位数字');
    const salt = Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
    const hash = await pinHash(pin, salt);
    lsSet(PIN_KEY, JSON.stringify({ uid: acc.uid, hash: hash, salt: salt, idleMs: idleMs || 600000 }));
    lsDel(LOCK_KEY);
    hideLock();
  }
  async function checkPin(pin) {
    const cfg = pinConfig();
    if (!cfg) return false;
    return (await pinHash(pin, cfg.salt)) === cfg.hash;
  }
  function setPinIdle(idleMs) {
    const cfg = pinConfig();
    if (!cfg) return;
    cfg.idleMs = idleMs || 600000;
    lsSet(PIN_KEY, JSON.stringify(cfg));
  }
  function clearPin() { lsDel(PIN_KEY); lsDel(LOCK_KEY); hideLock(); }
  function checkIdle() {
    if (!loggedIn() || isLocked()) return;
    const cfg = pinConfig();
    if (!cfg || !cfg.idleMs) return;
    if (Date.now() - lastActivity >= cfg.idleMs) lockNow();
  }
  function lockNow() {
    if (!pinConfig() || !loggedIn() || isLocked()) return;
    lsSet(LOCK_KEY, '1');
    showLock();
  }
  function unlockNow() { lsDel(LOCK_KEY); hideLock(); }
  setInterval(checkIdle, 30000);

  // —— 多标签同步接收：BroadcastChannel 主通道 + storage 事件兜底 ——
  function handleAuthMessage(ev) {
    const d = ev && ev.data;
    if (!d || typeof d !== 'object') return;
    if (d.type === 'token') { adoptSharedAcc(d.acc); return; }
    if (d.type === 'expire' || d.type === 'logout') { quietLogout(); return; }
    if (d.type === 'logout_keep') { quietLogout(false); }
  }
  if (authCh) { try { authCh.onmessage = handleAuthMessage; } catch (e) {} }
  window.addEventListener('storage', function (e) {
    if (trial || e.key !== ACC_KEY) return;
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

  // ================= 公共账号面板（首页 / 标记地图 / 日历共用） =================
  const LAST_UID_KEY = trialPrefix+'plan_calendar_last_uid_v1';
  const CAL_KEEP_KEYS = [ACC_KEY, LAST_ACC_KEY, IDLE_TS_KEY, HINT_KEY, LAST_UID_KEY];

  // 本机是否存有日历业务数据（用于换账号提示、退出时是否提示清空）
  function hasLocalCalendarData() {
    const raw = lsGet(prefix+'plan_calendar_v13', '');
    if (raw && raw !== 'null' && raw !== '{}') return true;
    const saves = lsGet(prefix+'plan_calendar_saves_v1', '');
    return !!(saves && saves !== '[]' && saves !== 'null');
  }

  // 清空本机业务数据：日历全部数据键 + 地图撤回栈/缓存；保留登录态、账号记忆、上次登录 uid、闲置时间戳、密码提示
  function clearLocalDataKeys() {
    if(preview){
      if(!spaceOwner||activeOwner()!==spaceOwner||localStorage.getItem(prefix+'plan_calendar_pending_v1')||localStorage.getItem(prefix+'cos_calendar_recovery_v1'))throw Error('仍有待同步内容，请先同步或选择保留数据退出。');
      for(const k of Object.keys(localStorage))if(k.startsWith(prefix+'plan_calendar_')&&k!==prefix+'plan_calendar_migration_v1')localStorage.removeItem(k);
      return;
    }
    try {
      Object.keys(localStorage).forEach(function (k) {
        if (k.indexOf('plan_calendar_') === 0 && CAL_KEEP_KEYS.indexOf(k) < 0) { localStorage.removeItem(k); return; }
        if (k.indexOf('mua_') === 0) localStorage.removeItem(k);
      });
    } catch (e) {}
  }

  // 换账号检测：上次在本机登录的是另一个账号且本机有数据时，提示清空（默认清空）
  function guardAccountSwitch(uid, clearFn) {
    if(preview){
      if(uid&&spaceOwner!==uid){location.reload();return 'switched'}
      return 'none';
    }
    const last = lsGet(LAST_UID_KEY, '');
    if (!last || !uid || last === uid) { if (uid) lsSet(LAST_UID_KEY, uid); return 'none'; }
    const lastAcc = lsGet(LAST_ACC_KEY, '');
    lsSet(LAST_UID_KEY, uid);
    if (!hasLocalCalendarData()) return 'switched';
    let clear = true;
    try {
      clear = window.confirm('本机存有另一个账号' + (lastAcc ? '「' + lastAcc + '」' : '') + '的日历数据。\n\n点「确定」：清空本机数据，从当前账号云端重新拉取（推荐）\n点「取消」：保留本机数据，可能与当前账号混淆');
    } catch (e) { clear = true; }
    if (clear) { try { (typeof clearFn === 'function' ? clearFn : clearLocalDataKeys)(); } catch (e) {} }
    return clear ? 'cleared' : 'kept';
  }

  async function setSecurityQA(question, answer) {
    if (!loggedIn()) throw new Error('未登录');
    const r = await qaApi({ action: 'set', question: question, answer: answer }, true);
    return !!(r && r.ok);
  }

  // 修改密码：先验旧密码拿新 token，再验密保，最后改密码（与日历同一口径）
  async function changePassword(oldP, answer, newP) {
    if (!oldP) throw new Error('请先输入旧密码');
    if (!answer) throw new Error('请填写密保答案');
    if (newP.length < 6 || newP.length > 20) throw new Error('新密码需要 6~20 位');
    if (newP === oldP) throw new Error('新密码不能和旧密码相同');
    const j = await tokenLogin(acc.account, oldP);
    acc.access = j.access_token;
    acc.refresh = j.refresh_token || acc.refresh;
    acc.exp = Date.now() + ((j.expires_in || 3600) * 1000);
    saveAccLocal();
    let vr = null;
    try { vr = await qaApi({ action: 'verify', answer: answer }, true); }
    catch (ve) {
      if (ve && ve.net) throw new Error('网络连不上服务器，请检查网络后重试');
      if (ve && ve.status === 401) throw new Error('登录状态已过期，请退出后重新登录');
      throw new Error('密保校验失败：' + ((ve && ve.message) || '请稍后重试'));
    }
    if (!vr || !vr.ok) {
      if (vr && vr.result === 'no_qa') throw new Error('当前账号还没设置密保，请先在「密保问题」里设置后再改密码');
      if (vr && vr.result === 'locked') throw new Error('密保尝试次数过多，请 10 分钟后再试');
      throw new Error('密保答案不正确');
    }
    await api('/auth/v1/user', { method: 'PUT', body: { password: newP } });
  }

  async function usernameExists(name, selfUid) {
    try {
      const taken = await api('/rest/v1/rpc/username_exists', { method: 'POST', body: { p_name_lower: String(name).toLowerCase(), p_self: selfUid || null } });
      return taken === true;
    } catch (e) {
      const m = String((e && e.message) || '');
      if ((e && e.status === 404) || /does not exist|schema cache/i.test(m)) return false;
      throw e;
    }
  }

  async function renameUser(v) {
    if (!USER_RE.test(v)) throw new Error('用户名需为 1~20 位中文、字母或数字');
    if (acc && v === acc.username) throw new Error('新用户名和当前用户名相同');
    if (await usernameExists(v, acc.uid)) throw new Error('用户名「' + v + '」已被使用，请换一个');
    try {
      await api('/rest/v1/profiles?on_conflict=user_id', {
        method: 'POST',
        headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
        body: [{ user_id: acc.uid, username: v, updated_at: new Date().toISOString() }]
      });
    } catch (pe) {
      const pm = String((pe && pe.message) || '');
      if ((pe && pe.status === 409) || /duplicate key|23505/i.test(pm)) throw new Error('用户名「' + v + '」已被使用，请换一个');
      if (!((pe && pe.status === 404) || /does not exist|schema cache/i.test(pm))) throw pe;
    }
    const meta = Object.assign({}, (acc && acc.meta) || {}, { username: v, display_name: v });
    await api('/auth/v1/user', { method: 'PUT', body: { data: meta } });
    acc.meta = meta;
    acc.username = v;
    saveAccLocal();
  }

  // 退出登录：保留本机数据（不上隐私锁）/ 清空本机数据（上隐私锁）
  async function logoutKeepData() {
    const had = loggedIn();
    if (had) { const tk = acc.access; api('/auth/v1/logout', { method: 'POST', headers: { Authorization: 'Bearer ' + tk } }).catch(function () {}); }
    acc = null;
    lsDel(ACC_KEY);
    lsDel(LOCK_KEY); hideLock();                      // 退出即解锁，避免留下验不过的孤儿 PIN 锁
    touchIdle(true);
    authBroadcast('logout_keep');
  }
  async function logoutClearData() {
    if(preview)clearLocalDataKeys();
    const had = loggedIn();
    if (had) { const tk = acc.access; api('/auth/v1/logout', { method: 'POST', headers: { Authorization: 'Bearer ' + tk } }).catch(function () {}); }
    if(!preview)clearLocalDataKeys();
    acc = null;
    lsSet(PRIVACY_LOCK_KEY, '1');
    lsDel(ACC_KEY);
    lsDel(LOCK_KEY); hideLock();                      // 退出即解锁，避免留下验不过的孤儿 PIN 锁
    touchIdle(true);
    authBroadcast('logout');
  }

  // —— 锁屏遮罩（本机锁开启后才出现）——
  const LOCK_CSS = '.cl-mask{position:fixed;inset:0;background:rgba(15,23,42,.72);backdrop-filter:blur(3px);display:flex;align-items:center;justify-content:center;padding:16px;z-index:4000}'
    + '.cl-mask[hidden]{display:none}'
    + '.cl-box{background:var(--panel,#fff);color:var(--text,#1e293b);border:1px solid var(--line,#e2e8f0);border-radius:16px;width:100%;max-width:330px;padding:22px 18px;text-align:center;box-shadow:0 18px 50px rgba(15,23,42,.35);font-family:inherit}'
    + '.cl-title{font-size:17px;font-weight:700;margin-bottom:4px}'
    + '.cl-sub{font-size:12px;color:var(--sub,#94a3b8);margin-bottom:12px}'
    + '.cl-input{width:100%;text-align:center;letter-spacing:10px;font-size:22px;border:1px solid var(--line,#e2e8f0);background:var(--bg,#f4f6fb);color:var(--text,#1e293b);border-radius:10px;padding:10px 8px;outline:none;font-family:inherit}'
    + '.cl-input:focus{border-color:var(--brand,#6366f1)}'
    + '.cl-msg{min-height:16px;font-size:12px;color:var(--danger,#e11d48);margin:6px 0}'
    + '.cl-btn{width:100%;border:1px solid var(--line,#e2e8f0);background:var(--panel,#fff);color:var(--text,#1e293b);border-radius:9px;padding:10px;font-size:13px;cursor:pointer;font-family:inherit;margin-top:8px}'
    + '.cl-btn.primary{background:var(--brand,#6366f1);border-color:var(--brand,#6366f1);color:#fff}'
    + '.cl-btn:hover{border-color:var(--brand,#6366f1)}'
    + 'html.dark .cl-box{background:#1e293b;color:#e2e8f0;border-color:#334155}'
    + 'html.dark .cl-input{background:#0f172a;border-color:#334155;color:#e2e8f0}'
    + 'html.dark .cl-btn{background:#1e293b;border-color:#334155;color:#e2e8f0}';
  const LOCK_HTML = '<div class="cl-mask" id="cosLockMask" hidden><div class="cl-box">'
    + '<div class="cl-title">已锁定</div><div class="cl-sub">输入 4 位 PIN 继续使用</div>'
    + '<input class="cl-input" id="clInput" type="password" inputmode="numeric" maxlength="4" autocomplete="off" placeholder="····">'
    + '<div class="cl-msg" id="clMsg"></div>'
    + '<button class="cl-btn primary" id="clUnlock" type="button">解锁</button>'
    + '<button class="cl-btn" id="clPwd" type="button">用账号密码解锁</button>'
    + '</div></div>';
  let lockReady = false;
  function clMsg(t) { const e = document.getElementById('clMsg'); if (e) e.textContent = t || ''; }
  function buildLock() {
    if (lockReady) return;
    const st = document.createElement('style');
    st.textContent = LOCK_CSS;
    document.head.appendChild(st);
    const box = document.createElement('div');
    box.innerHTML = LOCK_HTML;
    document.body.appendChild(box.firstChild);
    lockReady = true;
    const input = document.getElementById('clInput');
    document.getElementById('clUnlock').onclick = doUnlock;
    document.getElementById('clPwd').onclick = function () {
      // 解除本机锁标记（保留 PIN 配置与本机数据），退出登录后直接回首页登录框
      // 不清 LOCK_KEY 会导致刷新后锁屏再次盖住登录框，用户卡在「PIN 失效/再点又刷新」的死循环
      lsDel(LOCK_KEY);
      hideLock();
      logoutKeepData().then(function () { location.replace('/?login=1'); });
    };
    input.addEventListener('input', function () {
      clMsg('');
      this.value = this.value.replace(/\D/g, '').slice(0, 4);
      if (this.value.length === 4) doUnlock();
    });
    input.addEventListener('keydown', function (e) { if (e.key === 'Enter') doUnlock(); });
    // 其他标签锁定/解锁时同步
    window.addEventListener('storage', function (ev) {
      if (ev.key !== LOCK_KEY) return;
      if (ev.newValue === '1') showLock(); else hideLock();
    });
  }
  function showLock() {
    // 孤儿锁兜底：账号已退出或 PIN 配置对不上当前账号时，PIN 永远验不过，
    // 直接解掉锁标记，让人去登录，别卡在解锁框（页面启动/跨标签同步/定时锁屏都走这里）
    if (!loggedIn() || !pinConfig()) {
      if (isLocked()) lsDel(LOCK_KEY);
      hideLock();
      return;
    }
    buildLock();
    const m = document.getElementById('cosLockMask');
    if (!m) return;
    m.hidden = false;
    const input = document.getElementById('clInput');
    if (input) { input.value = ''; setTimeout(function () { try { input.focus(); } catch (e) {} }, 30); }
    clMsg('');
  }
  function hideLock() { const m = document.getElementById('cosLockMask'); if (m) m.hidden = true; }
  async function doUnlock() {
    const input = document.getElementById('clInput');
    const v = ((input && input.value) || '').trim();
    if (v.length !== 4) return clMsg('请输入 4 位 PIN');
    if (!pinConfig()) { clMsg('本机锁已失效，请用账号密码解锁'); return; }
    if (await checkPin(v)) { unlockNow(); }
    else { clMsg('PIN 不正确'); if (input) { input.value = ''; input.focus(); } }
  }

  // —— 账号面板：DOM 只建一次，三页共用 ——
  const PA_CSS = '.pa-mask{position:fixed;inset:0;background:rgba(15,23,42,.55);display:flex;align-items:center;justify-content:center;padding:16px;z-index:3000}'
    + '.pa-mask[hidden]{display:none}'
    + '.pa-modal{background:var(--panel,#fff);color:var(--text,#1e293b);border:1px solid var(--line,#e2e8f0);border-radius:16px;width:100%;max-width:430px;max-height:92vh;overflow:auto;box-shadow:0 12px 40px rgba(15,23,42,.25);padding:18px;font-family:inherit}'
    + '.pa-head{display:flex;align-items:center;justify-content:space-between;margin-bottom:10px;font-size:16px;font-weight:700}'
    + '.pa-x{border:0;background:transparent;color:var(--sub,#94a3b8);font-size:22px;line-height:1;cursor:pointer;padding:0 2px;font-family:inherit}'
    + '.pa-user{padding:10px 12px;border:1px solid var(--line,#e2e8f0);border-radius:10px;margin-bottom:10px}'
    + '.pa-name{font-size:16px;font-weight:700}'
    + '.pa-sub{font-size:12px;color:var(--sub,#94a3b8);margin-top:3px;word-break:break-all}'
    + '.pa-info{font-size:12px;color:var(--sub,#64748b);line-height:1.6;margin:6px 0}'
    + '.pa-grid{display:grid;grid-template-columns:1fr 1fr;gap:8px;margin:10px 0}'
    + '.pa-btn{border:1px solid var(--line,#e2e8f0);background:var(--panel,#fff);color:var(--text,#1e293b);border-radius:9px;padding:9px 10px;font-size:13px;cursor:pointer;font-family:inherit;transition:.15s}'
    + '.pa-btn:hover{border-color:var(--brand,#6366f1);color:var(--brand,#6366f1)}'
    + '.pa-btn:disabled{opacity:.6;cursor:default}'
    + '.pa-btn.pa-primary{background:var(--brand,#6366f1);border-color:var(--brand,#6366f1);color:#fff}'
    + '.pa-btn.pa-primary:hover{color:#fff;opacity:.92}'
    + '.pa-btn.pa-danger{border-color:rgba(225,29,72,.5);color:var(--danger,#e11d48)}'
    + '.pa-pane{border-top:1px solid var(--line,#e2e8f0);margin-top:10px;padding-top:10px}'
    + '.pa-field{margin-bottom:9px}'
    + '.pa-field label{display:block;font-size:12px;color:var(--sub,#64748b);margin-bottom:4px}'
    + '.pa-field input,.pa-field select{width:100%;border:1px solid var(--line,#e2e8f0);background:var(--bg,#f4f6fb);color:var(--text,#1e293b);border-radius:8px;padding:9px 10px;font-size:13px;font-family:inherit}'
    + '.pa-row{display:flex;gap:8px;flex-wrap:wrap;margin-top:8px}'
    + '.pa-row .pa-btn{flex:1}'
    + '.pa-msg{min-height:16px;font-size:12px;margin-top:8px;color:var(--danger,#e11d48);line-height:1.5}'
    + '.pa-msg.ok{color:var(--ok,#16a34a)}'
    + '.pa-list{margin-top:8px;max-height:46vh;overflow:auto}'
    + '.pa-bk{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:9px 0;border-bottom:1px solid var(--line,#e2e8f0)}'
    + '.pa-bk:last-child{border-bottom:0}'
    + '.pa-bk-date{font-size:13px;font-weight:600}'
    + '.pa-bk-sub{font-size:11px;color:var(--sub,#94a3b8);margin-top:2px}'
    + '.pa-diff{background:var(--bg,#f4f6fb);border:1px solid var(--line,#e2e8f0);border-radius:9px;padding:9px 10px;margin-top:8px;font-size:12px;line-height:1.7;max-height:40vh;overflow:auto}'
    + '.pa-diff b{display:block;margin-top:6px}'
    + '.pa-diff b:first-child{margin-top:0}'
    + '.pa-diff .ad{color:var(--ok,#16a34a)}'
    + '.pa-diff .ch{color:#b45309}'
    + '.pa-diff .dl{color:var(--danger,#e11d48)}'
    + 'html.dark .pa-modal{background:#1e293b;color:#e2e8f0;border-color:#334155}'
    + 'html.dark .pa-user,html.dark .pa-pane,html.dark .pa-bk{border-color:#334155}'
    + 'html.dark .pa-sub,html.dark .pa-info,html.dark .pa-field label{color:#94a3b8}'
    + 'html.dark .pa-btn{background:#1e293b;border-color:#334155;color:#e2e8f0}'
    + 'html.dark .pa-field input,html.dark .pa-field select{background:#0f172a;border-color:#334155;color:#e2e8f0}'
    + 'html.dark .pa-diff{background:#0f172a;border-color:#334155}';

  const PA_HTML = '<div class="pa-mask" id="paMask" hidden><div class="pa-modal">'
    + '<div class="pa-head"><span>账号</span><button class="pa-x" id="paClose" type="button" title="关闭">×</button></div>'
    + '<div class="pa-user"><div class="pa-name" id="paName">—</div><div class="pa-sub" id="paSub">—</div></div>'
    + '<div class="pa-info" id="paInfo"></div>'
    + '<div class="pa-grid">'
    + '<button class="pa-btn" id="paSync" type="button">立即同步</button>'
    + '<button class="pa-btn" id="paBackup" type="button">备份记录</button>'
    + '<button class="pa-btn" id="paPwd" type="button">修改密码</button>'
    + '<button class="pa-btn" id="paQa" type="button">密保问题</button>'
    + '<button class="pa-btn" id="paRename" type="button">修改用户名</button>'
    + '<button class="pa-btn" id="paLock" type="button">本机锁</button>'
    + '<button class="pa-btn" id="paAdminMode" type="button" hidden>管理员模式：关</button>'
    + '<button class="pa-btn pa-danger" id="paDelete" type="button" hidden>删除账号</button>'
    + '</div>'
    + '<div class="pa-pane" id="paPwdWrap" hidden>'
    + '<div class="pa-field"><label>旧密码</label><input type="password" id="paOldPass" maxlength="20" autocomplete="current-password"></div>'
    + '<div class="pa-field"><label id="paQaLabel">密保问题：读取中…</label><input type="text" id="paPwdAnswer" maxlength="50" placeholder="密保答案（不区分大小写）"></div>'
    + '<div class="pa-field"><label>新密码（6~20 位）</label><input type="password" id="paNewPass" maxlength="20" autocomplete="new-password"></div>'
    + '<div class="pa-field"><label>再输一遍新密码</label><input type="password" id="paNewPass2" maxlength="20" autocomplete="new-password"></div>'
    + '<div class="pa-row"><button class="pa-btn pa-primary" id="paPwdSave" type="button">确认修改密码</button></div>'
    + '</div>'
    + '<div class="pa-pane" id="paQaWrap" hidden>'
    + '<div class="pa-info" id="paQaStatus">正在读取密保状态…</div>'
    + '<div class="pa-field"><label>密保问题</label><select id="paQaSelect"></select><input type="text" id="paQaCustom" maxlength="60" placeholder="输入你的密保问题" hidden style="margin-top:6px"></div>'
    + '<div class="pa-field"><label>密保答案（1~50 字，不区分大小写）</label><input type="text" id="paQaAnswer" maxlength="50"></div>'
    + '<div class="pa-row"><button class="pa-btn pa-primary" id="paQaSave" type="button">保存密保</button></div>'
    + '</div>'
    + '<div class="pa-pane" id="paRenameWrap" hidden>'
    + '<div class="pa-field"><label>新用户名（1~20 位中文、字母或数字，不能与他人重复）</label><input type="text" id="paRenameInput" maxlength="20"></div>'
    + '<div class="pa-row"><button class="pa-btn pa-primary" id="paRenameSave" type="button">保存用户名</button></div>'
    + '</div>'
    + '<div class="pa-pane" id="paLockWrap" hidden>'
    + '<div class="pa-info" id="paLockStatus">正在读取本机锁状态…</div>'
    + '<div class="pa-field"><label id="paPin1Label">4 位数字 PIN</label><input type="password" inputmode="numeric" maxlength="4" id="paPin1" autocomplete="off" placeholder="4 位数字"></div>'
    + '<div class="pa-field"><label id="paPin2Label">再输一遍 PIN</label><input type="password" inputmode="numeric" maxlength="4" id="paPin2" autocomplete="off" placeholder="4 位数字"></div>'
    + '<div class="pa-field"><label>闲置多久自动锁屏</label><select id="paLockTime"><option value="300000">5 分钟</option><option value="600000">10 分钟</option><option value="1800000">30 分钟</option><option value="3600000">1 小时</option><option value="7200000">2 小时</option></select></div>'
    + '<div class="pa-row"><button class="pa-btn pa-primary" id="paLockSave" type="button">保存本机锁</button><button class="pa-btn pa-danger" id="paLockOff" type="button">关闭本机锁</button></div>'
    + '</div>'
    + '<div class="pa-pane" id="paLogoutWrap" hidden>'
    + '<div class="pa-info">退出登录后，本机数据是否一起清空？</div>'
    + '<div class="pa-row"><button class="pa-btn" id="paLogoutKeep" type="button">只退出（保留本机数据）</button><button class="pa-btn pa-danger" id="paLogoutClear" type="button">退出并清空本机数据</button></div>'
    + '</div>'
    + '<div class="pa-row" id="paLogoutRow" style="margin-top:10px"><button class="pa-btn pa-danger" id="paLogout" type="button">退出登录</button></div>'
    + '<div class="pa-msg" id="paMsg"></div>'
    + '</div></div>';

  const PA_QUESTIONS = ['你的出生城市是？', '你小学班主任姓什么？', '你第一只宠物叫什么？', '你童年最好的朋友叫什么？', '你最喜欢的书是哪一本？', '你母亲的生日是几月几日？'];
  let paReady = false, paOpts = {};

  function pa$(id) { return document.getElementById(id); }
  function paMsg(t, ok) { const e = pa$('paMsg'); if (!e) return; e.textContent = t || ''; e.className = 'pa-msg' + (ok ? ' ok' : ''); }
  function paPane(id) { ['paPwdWrap', 'paQaWrap', 'paRenameWrap', 'paLockWrap', 'paLogoutWrap'].forEach(function (x) { const e = pa$(x); if (e) e.hidden = x !== id; }); }

  function buildAccountPanel() {
    if (paReady) return;
    const st = document.createElement('style');
    st.id = 'paStyle';
    st.textContent = PA_CSS;
    document.head.appendChild(st);
    const box = document.createElement('div');
    box.innerHTML = PA_HTML;
    document.body.appendChild(box.firstChild);
    paReady = true;

    pa$('paClose').onclick = function () { pa$('paMask').hidden = true; };
    pa$('paMask').addEventListener('click', function (e) { if (e.target === pa$('paMask')) pa$('paMask').hidden = true; });

    pa$('paSync').onclick = doPanelSync;
    pa$('paBackup').onclick = function () {
      if (window.CalSync && CalSync.openBackups) CalSync.openBackups();
      else paMsg('同步模块未加载，请刷新页面后重试');
    };
    pa$('paPwd').onclick = function () {
      paPane('paPwdWrap');
      paMsg('');
      pa$('paOldPass').value = '';
      pa$('paNewPass').value = '';
      pa$('paNewPass2').value = '';
      pa$('paPwdAnswer').value = '';
      loadPwdQuestion();
      setTimeout(function () { pa$('paOldPass').focus(); }, 0);
    };
    pa$('paQa').onclick = function () {
      paPane('paQaWrap');
      paMsg('');
      fillQaSelect();
      pa$('paQaAnswer').value = '';
      loadQaStatus();
    };
    pa$('paRename').onclick = function () {
      paPane('paRenameWrap');
      paMsg('');
      const a = acc || {};
      pa$('paRenameInput').value = a.username || '';
      setTimeout(function () { pa$('paRenameInput').focus(); }, 0);
    };
    pa$('paLogout').onclick = function () { paPane('paLogoutWrap'); paMsg(''); };
    pa$('paLock').onclick = function () { paPane('paLockWrap'); paMsg(''); refreshLockPane(); };
    pa$('paAdminMode').onclick = function () {
      if (!canAdminModeCache) return;
      setAdminMode(!adminModeOn);
      this.textContent = adminModeOn ? '管理员模式：开' : '管理员模式：关';
      paMsg(adminModeOn ? '管理员模式已开启，管理员功能已显示' : '管理员模式已关闭', true);
    };
    pa$('paLockSave').onclick = async function () {
      const cfg = pinConfig();
      const v1 = (pa$('paPin1').value || '').trim();
      const v2 = (pa$('paPin2').value || '').trim();
      const ms = Number(pa$('paLockTime').value) || 600000;
      try {
        if (!cfg) {
          if (!/^\d{4}$/.test(v1)) return paMsg('PIN 需要 4 位数字');
          if (v1 !== v2) return paMsg('两次输入的 PIN 不一致');
          await setPin(v1, ms);
          paMsg('本机锁已开启：闲置 ' + lockTimeText(ms) + ' 后锁屏', true);
        } else {
          if (!(await checkPin(v1))) return paMsg('当前 PIN 不正确');
          if (v2) {
            if (!/^\d{4}$/.test(v2)) return paMsg('新 PIN 需要 4 位数字');
            await setPin(v2, ms);
          } else setPinIdle(ms);
          paMsg('本机锁已更新', true);
        }
        refreshLockPane();
      } catch (e) { paMsg(friendly(e)); }
    };
    pa$('paLockOff').onclick = async function () {
      if (!pinConfig()) return;
      const v1 = (pa$('paPin1').value || '').trim();
      if (!(await checkPin(v1))) return paMsg('当前 PIN 不正确');
      clearPin();
      paMsg('本机锁已关闭', true);
      refreshLockPane();
    };
    pa$('paDelete').onclick = function () {
      if (typeof paOpts.onDeleteAccount === 'function') {
        pa$('paMask').hidden = true;
        try { paOpts.onDeleteAccount(); } catch (e) {}
      }
    };

    pa$('paPwdSave').onclick = async function () {
      const b = this;
      const oldP = pa$('paOldPass').value || '';
      const ans = (pa$('paPwdAnswer').value || '').trim();
      const n1 = pa$('paNewPass').value || '';
      const n2 = pa$('paNewPass2').value || '';
      if (!oldP) return paMsg('请先输入旧密码');
      if (!ans) return paMsg('请填写密保答案');
      if (n1.length < 6 || n1.length > 20) return paMsg('新密码需要 6~20 位');
      if (n1 !== n2) return paMsg('两次输入的新密码不一致');
      b.disabled = true; b.textContent = '修改中…';
      paMsg('');
      try {
        await changePassword(oldP, ans, n1);
        pa$('paOldPass').value = ''; pa$('paNewPass').value = ''; pa$('paNewPass2').value = ''; pa$('paPwdAnswer').value = '';
        paPane('');
        paMsg('密码已修改，下次登录请用新密码', true);
      } catch (e) {
        const m = String((e && e.message) || '');
        paMsg(/Invalid login credentials/i.test(m) ? '旧密码不正确' : friendly(e));
      } finally { b.disabled = false; b.textContent = '确认修改密码'; }
    };

    pa$('paQaSave').onclick = async function () {
      const b = this;
      const q = readQaQuestion();
      const a = (pa$('paQaAnswer').value || '').trim();
      if (!q) return paMsg('请选择或填写密保问题');
      if (a.length < 1 || a.length > 50) return paMsg('密保答案需要 1~50 字');
      b.disabled = true; b.textContent = '保存中…';
      paMsg('');
      try {
        const ok = await setSecurityQA(q, a);
        if (!ok) return paMsg('保存失败：密保服务暂时不可用');
        pa$('paQaAnswer').value = '';
        pa$('paQaStatus').textContent = '当前密保问题：' + q;
        paMsg('密保已保存', true);
      } catch (e) { paMsg(friendly(e)); }
      finally { b.disabled = false; b.textContent = '保存密保'; }
    };

    pa$('paRenameSave').onclick = async function () {
      const b = this;
      const v = (pa$('paRenameInput').value || '').trim();
      b.disabled = true; b.textContent = '保存中…';
      paMsg('');
      try {
        await renameUser(v);
        pa$('paName').textContent = v;
        paPane('');
        paMsg('用户名已更新为「' + v + '」', true);
        if (typeof paOpts.onRenamed === 'function') { try { paOpts.onRenamed(v); } catch (e) {} }
      } catch (e) { paMsg(friendly(e)); }
      finally { b.disabled = false; b.textContent = '保存用户名'; }
    };

    pa$('paLogoutKeep').onclick = async function () {
      await logoutKeepData();
      finishPanelLogout('keep');
    };
    pa$('paLogoutClear').onclick = async function () {
      try{await logoutClearData();finishPanelLogout('clear')}
      catch(e){paMsg(friendly(e))}
    };

    pa$('paQaSelect').addEventListener('change', function () {
      const c = pa$('paQaCustom');
      c.hidden = this.value !== '__custom__';
      if (!c.hidden) setTimeout(function () { c.focus(); }, 0);
    });
  }

  function lockTimeText(ms) {
    return ({ 300000: '5 分钟', 600000: '10 分钟', 1800000: '30 分钟', 3600000: '1 小时', 7200000: '2 小时' })[ms] || '10 分钟';
  }
  function refreshLockPane() {
    const cfg = pinConfig();
    const st = pa$('paLockStatus');
    if (!st) return;
    pa$('paPin1').value = ''; pa$('paPin2').value = '';
    if (!cfg) {
      st.textContent = '未开启：不锁屏、也不自动退出。设置 4 位 PIN 后，闲置达到设定时间会盖住页面，输 PIN 即可继续。';
      pa$('paPin1Label').textContent = '4 位数字 PIN';
      pa$('paPin2Label').textContent = '再输一遍 PIN';
      pa$('paLockTime').value = '600000';
      pa$('paLockOff').hidden = true;
    } else {
      st.textContent = '已开启：闲置 ' + lockTimeText(cfg.idleMs) + ' 后锁屏（不退出登录、不删除数据）';
      pa$('paPin1Label').textContent = '当前 PIN';
      pa$('paPin2Label').textContent = '新 PIN（留空表示不改）';
      pa$('paLockTime').value = String(cfg.idleMs || 600000);
      pa$('paLockOff').hidden = false;
    }
  }

  function fillQaSelect() {
    const sel = pa$('paQaSelect');
    if (!sel || sel.dataset.ready === '1') return;
    sel.innerHTML = '<option value="">请选择密保问题</option>'
      + PA_QUESTIONS.map(function (q) { return '<option value="' + q.replace(/"/g, '&quot;') + '">' + q + '</option>'; }).join('')
      + '<option value="__custom__">自定义问题…</option>';
    sel.dataset.ready = '1';
  }
  function readQaQuestion() {
    const sel = pa$('paQaSelect'), c = pa$('paQaCustom');
    if (!sel) return '';
    if (sel.value === '__custom__') return c ? (c.value || '').trim() : '';
    return sel.value || '';
  }
  function setQaSelectValue(question) {
    fillQaSelect();
    const sel = pa$('paQaSelect'), c = pa$('paQaCustom');
    if (!sel) return;
    c.value = ''; c.hidden = true;
    if (!question) { sel.value = ''; return; }
    if (PA_QUESTIONS.indexOf(question) >= 0) sel.value = question;
    else { sel.value = '__custom__'; c.hidden = false; c.value = question; }
  }
  async function loadQaStatus() {
    const el = pa$('paQaStatus');
    const a = acc || {};
    el.textContent = '正在读取密保状态…';
    try {
      const r = await qaApi({ action: 'get', account: a.account }, true);
      const q = r && r.question;
      if (q) { el.textContent = '当前密保问题：' + q; setQaSelectValue(q); }
      else el.textContent = '还没有设置密保，忘记密码将无法自助重置';
    } catch (e) { el.textContent = '密保服务未部署或读取失败'; }
  }
  async function loadPwdQuestion() {
    const label = pa$('paQaLabel');
    const a = acc || {};
    label.textContent = '密保问题：读取中…';
    try {
      const r = await qaApi({ action: 'get', account: a.account }, true);
      label.textContent = (r && r.question) ? ('密保问题：' + r.question) : '当前账号还没设置密保，请先点「密保问题」设置后再改密码';
    } catch (e) { label.textContent = '密保服务未部署或读取失败'; }
  }

  function panelSyncInfo() {
    const el = pa$('paInfo');
    if (!el) return;
    try {
      el.textContent = (window.CalSync && CalSync.localStatus) ? CalSync.localStatus() : '尚未同步';
    } catch (e) { el.textContent = ''; }
  }

  async function doPanelSync() {
    const b = pa$('paSync');
    b.disabled = true; b.textContent = '同步中…';
    paMsg('');
    try {
      if (!(window.CalSync && CalSync.syncAll)) throw new Error('同步模块未加载，请刷新页面后重试');
      const out = await CalSync.syncAll({ page: paOpts.page || '', calendarSync: paOpts.calendarSync, mapRefresh: paOpts.mapRefresh });
      const bits = [];
      if (out && out.calendar) bits.push('日历：' + out.calendar);
      if (out && out.map) bits.push('地图：' + out.map);
      paMsg(bits.join('；') || '同步完成', true);
      panelSyncInfo();
      if (typeof paOpts.onSynced === 'function') { try { paOpts.onSynced(out); } catch (e) {} }
    } catch (e) { paMsg(friendly(e)); }
    finally { b.disabled = false; b.textContent = '立即同步'; }
  }

  function finishPanelLogout(mode) {
    const mask = pa$('paMask');
    if (mask) mask.hidden = true;
    if (typeof paOpts.onLogout === 'function') { try { paOpts.onLogout(mode); return; } catch (e) {} }
    try { location.reload(); } catch (e) {}
  }

  function openAccount(opts) {
    opts = opts || {};
    paOpts = opts;
    if (!loggedIn()) { if (typeof opts.onLogin === 'function') opts.onLogin(); return; }
    buildAccountPanel();
    const a = acc || {};
    pa$('paName').textContent = a.username || a.account || '已登录';
    pa$('paSub').textContent = '账号 ' + (a.account || '—') + ' · 数据仅本账号可读写';
    paPane('');
    paMsg('');
    panelSyncInfo();
    pa$('paDelete').hidden = !(typeof opts.onDeleteAccount === 'function');
    // 管理员模式按钮：后端判定后才显示；默认关，刷新页面不会保持
    const ab = pa$('paAdminMode');
    if (ab) {
      ab.hidden = true;
      canAdminMode().then(function (ok) {
        ab.hidden = !ok;
        ab.textContent = adminModeOn ? '管理员模式：开' : '管理员模式：关';
      });
    }
    pa$('paMask').hidden = false;
    if (opts.focusLogout) paPane('paLogoutWrap');
  }

  // 页面加载时若处于锁定状态，立即显示遮罩
  function bootLock() { if (isLocked()) showLock(); }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', bootLock);
  else setTimeout(bootLock, 0);

  // ===== 手机端左右滑「逐层返回」：弹窗/菜单 → 清单抽屉 → 首页（日历/地图回工具集）=====
  // 各页用 Cal.registerSwipeBack(fn) 注册自己的关闭器；fn() 返回 true 表示关掉了一层。
  // 后注册的先问（更内层优先）；全都没处理且页面声明 needHome 时跳回工具集首页。
  // 地图主区域 #map 内不触发（那里左右滑是平移地图）；首页本身不跳（已是最外层）。
  const swipeBackHandlers = [];
  function registerSwipeBack(fn) { if (typeof fn === 'function') swipeBackHandlers.push(fn); }

  // 关掉最上层可关的东西：公共账号面板 → PWA 更多设置 → 各页注册的弹窗/抽屉。
  // 返回 true 表示关掉了一层。
  function closeTopLayer() {
    const pm = document.getElementById('paMask');
    if (pm && !pm.hidden) { pm.hidden = true; return true; }
    const menu = document.querySelector('.pwa-more:not([hidden])');
    if (menu) { menu.hidden = true; return true; }
    for (let i = swipeBackHandlers.length - 1; i >= 0; i--) {
      try { if (swipeBackHandlers[i]()) return true; } catch (err) { /* 单个回调失败不影响其他层 */ }
    }
    return false;
  }

  // 轻提示（首页「再按一次退出」用；内联样式，不依赖各页 CSS）
  let backTipEl = null, backTipTimer = 0;
  function showBackTip(text) {
    if (!backTipEl) {
      backTipEl = document.createElement('div');
      backTipEl.style.cssText = 'position:fixed;left:50%;transform:translateX(-50%);' +
        'bottom:calc(env(safe-area-inset-bottom,0px) + 72px);background:rgba(0,0,0,.78);color:#fff;' +
        'font-size:13px;padding:8px 16px;border-radius:999px;z-index:99999;pointer-events:none;' +
        'transition:opacity .2s;opacity:0';
      document.body.appendChild(backTipEl);
    }
    backTipEl.textContent = text;
    backTipEl.style.opacity = '1';
    clearTimeout(backTipTimer);
    backTipTimer = setTimeout(function () { backTipEl.style.opacity = '0'; }, 1600);
  }

  // 统一的「返回」：关弹窗 → 回上一级页面 → 首页再按一次退出。
  // 返回值 true = 已消费（原生不退出）；false = 已到首页没有可退的（原生退出 App）。
  // fromGesture=true 表示来源是网页内左右滑：首页滑动不做任何事、也不弹退出提示。
  let lastBackAt = 0;
  function handleBack(fromGesture) {
    if (closeTopLayer()) return true;
    const home = location.pathname === '/' || location.pathname === '/index.html';
    if (!home) {
      // 工具页的「上一级」就是工具集首页。不用 history.back()：back 会同步卸载当前页，
      // 且历史里可能是 about:blank 之类的空白项（旧内嵌 WebView / 测试环境常见）。
      if (global.__cosNav) global.__cosNav('/'); else location.href = '/';
      return true;
    }
    if (fromGesture) return false;
    const now = Date.now();
    if (now - lastBackAt < 2000) return false;   // 2 秒内第二次返回 → 交给原生退出
    lastBackAt = now;
    showBackTip('再按一次退出');
    return true;
  }
  // App 内系统返回键 / 边缘手势由原生 evaluateJavascript 调它（见 MainActivity）。
  global.__cosBack = function () { try { return handleBack(false); } catch (e) { return false; } };
  // 站内跳转统一先让原生盖上加载层，避免跳转瞬间露出未完成的页面（v1.16）：
  // WebView 导航时会先清空再渲染，网页自己盖的遮罩会跟着旧 DOM 一起消失，所以必须由原生盖。
  global.__cosNav = function (url) {
    var go = function () { location.href = url; };
    try {
      if (window.Capacitor && typeof Capacitor.nativePromise === 'function') {
        var done = false;
        var once = function () { if (done) return; done = true; go(); };
        Capacitor.nativePromise('CosLoading', 'showOverlay', {}).then(once).catch(once);
        setTimeout(once, 500);   // 原生没响应也照常跳，不能把用户卡住
        return;
      }
    } catch (e) { /* 网页端直接跳 */ }
    go();
  };
  document.addEventListener('click', function (e) {
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    var a = e.target && e.target.closest ? e.target.closest('a[href]') : null;
    if (!a) return;
    if (a.target && a.target !== '_self') return;
    if (a.hasAttribute('download')) return;
    var href = a.getAttribute('href') || '';
    if (!href || href.charAt(0) === '#' || /^javascript:/i.test(href)) return;
    var abs;
    try { abs = new URL(href, location.href); } catch (err) { return; }
    if (abs.origin !== location.origin) return;                                        // 外链不拦
    if (abs.pathname === location.pathname && abs.search === location.search) return;  // 同页只改 hash
    e.preventDefault();
    global.__cosNav(abs.href);
  }, true);

  // 告诉原生「本页可以撤加载层了」：没这个标记时原生不调 __cosBack，避免网页还没加载完就误判。
  // 注意必须等首屏真正画出来再置位——原来脚本一执行就置 true，那时还没排版，
  // 加载层提前淡出就会露出半成品网页（v1.15）。
  // 「首屏真正画完」由各页主动标记：渲染函数末尾调用 window.__cosMarkReady()。
  // 只靠 window.load 不够——load 只代表资源加载完，此时页面的下拉、表格可能还是空的（v1.18 修）。
  global.__cosMarkReady = function () { global.__cosReady = true; };
  // 没主动标记的页面用兜底。
  // v1.21：去掉「DOM 静默 450ms 就撤」「DOMContentLoaded 后 3 秒硬撤」——日历页静默时往往只是
  // 还在等云端数据，被判成「画完」就会过早露出半成品页面（用户 12-15 反馈「3 秒就进去了、没加载好」）。
  // 现在只留三档长兜底：DOMContentLoaded 后 8 秒、window.load 后 4 秒、极端 12 秒。
  (function markReadyFallback() {
    var done = false, started = false;
    function fire() { if (done) return; done = true; global.__cosReady = true; }
    function start() {
      if (started) return;
      started = true;
      setTimeout(fire, 8000);
    }
    try {
      if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', start, { once: true });
      } else {
        start();
      }
      window.addEventListener('load', function () { setTimeout(fire, 4000); }, { once: true });
      setTimeout(fire, 12000);
    } catch (e) { fire(); }
  })();

  // 站内页面预热（v1.21）：任意页加载完 1.2 秒后，把其余三页拉进 HTTP 缓存。
  // 目的是切页时命中缓存、不必再走一次国内到 GitHub Pages 的建连（实测建连 ~21s）。
  // 省流量模式下跳过；WebView 也可能因低内存/省电自行跳过，所以加载遮罩与按钮保底逻辑仍然保留。
  (function prefetchSiblings() {
    if(trial)return;
    var pages = ['/', '/calendar/index.html', '/mua/index.html', '/note/index.html'];
    function run() {
      try {
        var c = navigator.connection || navigator.mozConnection || {};
        if (c.saveData) return;
      } catch (e) { }
      var here = location.pathname.replace(/index\.html$/, '');
      if (here.slice(-1) !== '/') here += '/';
      for (var i = 0; i < pages.length; i++) {
        var u = pages[i];
        if (u === here) continue;
        // 用 fetch 而不是 <link rel=prefetch>：两者都会写进 HTTP 缓存并被后续导航复用，
        // 但 fetch 的失败可以静默吃掉，不会在控制台留下 "Failed to load resource"（离线/本地服务器无目录索引时很吵）。
        try {
          fetch(u, { credentials: 'same-origin', priority: 'low' }).catch(function () { });
        } catch (e) { }
      }
    }
    try {
      if (document.readyState === 'complete') setTimeout(run, 1200);
      else window.addEventListener('load', function () { setTimeout(run, 1200); }, { once: true });
    } catch (e) { }
  })();
  function swipeBackIsMobile() {
    try { if (!('ontouchstart' in window) && !(navigator.maxTouchPoints > 0)) return false; } catch (e) { return false; }
    return screen.width < 700;
  }
  function initSwipeBack() {
    if (!swipeBackIsMobile()) return;
    let sx = 0, sy = 0, tracking = false, horiz = false;
    const TH = 60;
    document.addEventListener('touchstart', function (e) {
      if (e.touches.length !== 1) { tracking = false; return; }
      const t = e.touches[0];
      const tg = t.target;
      if (tg && tg.closest) {
        // 地图主区域内左右滑用于平移；输入框 / 下拉 / 可编辑区里左右滑是移光标、选文字、拖滑块，
        // 这些都不该触发返回（2026-12-14 补）
        if (tg.closest('#map') || tg.closest('input,textarea,select,[contenteditable=""],[contenteditable="true"]')) { tracking = false; return; }
      }
      sx = t.clientX; sy = t.clientY; tracking = true; horiz = false;
    }, { passive: true });
    document.addEventListener('touchmove', function (e) {
      if (!tracking || e.touches.length !== 1) return;
      const dx = e.touches[0].clientX - sx, dy = e.touches[0].clientY - sy;
      if (!horiz && Math.abs(dx) > 12 && Math.abs(dx) > Math.abs(dy) * 1.4) horiz = true;
    }, { passive: true });
    document.addEventListener('touchend', function (e) {
      if (!tracking) return;
      tracking = false;
      if (!horiz || !e.changedTouches || !e.changedTouches.length) return;
      const dx = e.changedTouches[0].clientX - sx;
      if (Math.abs(dx) <= TH) return; // 左右都算
      handleBack(true);               // 与 App 内返回键共用同一套逐层返回
    }, { passive: true });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', initSwipeBack);
  else setTimeout(initSwipeBack, 0);

  // 全站轻量飘字（2026-12-15）：底部居中，默认 1.6 秒淡出。
  // 样式全部内联，不依赖各页面的 CSS，首页/日历/地图/笔记都能直接调 toast('...')。
  function toast(msg, ms) {
    try {
      var t = document.getElementById('cosToast');
      if (!t) {
        t = document.createElement('div');
        t.id = 'cosToast';
        t.style.cssText = 'position:fixed;left:50%;bottom:12vh;transform:translate(-50%,8px);'
          + 'background:rgba(58,38,48,.92);color:#fff;font-size:13px;line-height:1.4;padding:9px 16px;'
          + 'border-radius:20px;opacity:0;pointer-events:none;transition:opacity .18s,transform .18s;'
          + 'z-index:99999;max-width:82vw;text-align:center;';
        document.body.appendChild(t);
      }
      t.textContent = msg;
      t.style.opacity = '1';
      t.style.transform = 'translate(-50%,0)';
      clearTimeout(toast._t);
      toast._t = setTimeout(function () {
        t.style.opacity = '0';
        t.style.transform = 'translate(-50%,8px)';
      }, ms || 1600);
    } catch (e) { }
  }
  global.toast = toast;

  global.Cal = {
    SUPABASE_URL: SUPABASE_URL, SUPABASE_KEY: SUPABASE_KEY, CLOUD_ON: CLOUD_ON,
    ACC_KEY: ACC_KEY, IDLE_TS_KEY: IDLE_TS_KEY,
    ACC_RE: ACC_RE, USER_RE: USER_RE,
    sha256Hex: sha256Hex, accountEmail: accountEmail, api: api, tokenLogin: tokenLogin, friendly: friendly,
    loggedIn: loggedIn, getAcc: function () { return acc; }, saveAccLocal: saveAccLocal, rememberAccount: rememberAccount, fillLastAccount: fillLastAccount, fmtTime: fmtTime,
    doLogin: doLogin, doRegister: doRegister, ensureToken: ensureToken, finishLogout: finishLogout,
    loadHints: loadHints, saveHint: saveHint,
    SETTINGS_KEY: SETTINGS_KEY, loadSettings: loadSettings, getSetting: getSetting, setSetting: setSetting,
    qaApi: qaApi, getQaQuestion: getQaQuestion, resetPasswordByQa: resetPasswordByQa,
    whoami: whoami, isAdmin: isAdmin, isOwner: isOwner,
    isToolAdmin: isToolAdmin, clearToolAdminCache: clearToolAdminCache,
    canAdminMode: canAdminMode, adminModeActive: adminModeActive, setAdminMode: setAdminMode,
    devAllowed: devAllowed, devAllowedCached: devAllowedCached,
    ADMIN_MODE_EVENT: ADMIN_MODE_EVENT,
    getToolEnabled: getToolEnabled, listToolEnabled: listToolEnabled, toolOpen: toolOpen,
    touchIdle: touchIdle,
    privacyLockOn: privacyLockOn, privacyLockOff: privacyLockOff,
    LAST_UID_KEY: LAST_UID_KEY,
    hasLocalCalendarData: hasLocalCalendarData, clearLocalDataKeys: clearLocalDataKeys,
    guardAccountSwitch: guardAccountSwitch,
    setSecurityQA: setSecurityQA, changePassword: changePassword, renameUser: renameUser, usernameExists: usernameExists,
    logoutKeepData: logoutKeepData, logoutClearData: logoutClearData,
    setPin: setPin, checkPin: checkPin, clearPin: clearPin, pinConfig: pinConfig,
    isLocked: isLocked, lockNow: lockNow, unlockNow: unlockNow,
    openAccount: openAccount,
    getTheme: getTheme, setTheme: setTheme,
    registerSwipeBack: registerSwipeBack, handleBack: handleBack, swipeBackHome: false,
    toast: toast
  };
})(window);
