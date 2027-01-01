/* 工具集同步层：日历云端推拉 + 标记地图刷新 + 统一备份记录（日历 + 地图）
 * 依赖 common.js 的 Cal。三页都可引用；页面自己的实时逻辑通过 openAccount 传入的钩子优先执行。
 * 关键约定：
 *  - 日历有本地数据，必须判断「本机是否有未上传改动」，有则绝不覆盖本机，只提示去日历页处理；
 *  - 地图是在线直写、本机无业务副本，所以「同步」即从云端重新拉取；
 *  - 备份恢复必须先列出「补 / 改 / 删」并等待用户确认，恢复前把当前状态另存一份。
 */
(function (global) {
  'use strict';
  const Cal = global.Cal;
  if (!Cal) return;

  const prefix=global.CalSpace?.prefix||'';
  const K = {
    CAL: prefix+'plan_calendar_v13',
    UI: prefix+'plan_calendar_ui_v1',
    SAVES: prefix+'plan_calendar_saves_v1',
    SYNC: prefix+'plan_calendar_sync_v1',
    LOCAL_AT: prefix+'plan_calendar_local_at_v1',
    PENDING: prefix+'plan_calendar_pending_v1',
    BACKUP_LAST: 'plan_calendar_backup_last_v1::',
    MUA_BACKUP_LAST: 'mua_backup_last_v1::'
  };
  const CAL_UI_LOCAL_ONLY = ['scrollMain', 'scrollSide', 'mobile', 'mobileManual', 'mobileClass', 'fabRx', 'fabRy', 'undoRx', 'undoRy'];

  function lsGet(k, d) { try { const v = localStorage.getItem(k); return v === null ? d : v; } catch (e) { return d; } }
  function lsSet(k, v) { try { localStorage.setItem(k, v); } catch (e) {} }
  function lsDel(k) { try { localStorage.removeItem(k); } catch (e) {} }
  function jget(k, d) { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch (e) { return d; } }
  function uid() { const a = Cal.getAcc(); return (a && a.uid) || ''; }
  function enc(v) { return encodeURIComponent(String(v)); }
  function todayStr() { const d = new Date(); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); }
  function daysAgoStr(n) { const d = new Date(Date.now() - n * 86400000); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); }
  function esc(s) { return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'); }
  function fmtTime(ts) { return Cal.fmtTime(ts); }

  // —— 本机状态 ——
  function calMeta() { return jget(K.SYNC, {}) || {}; }
  function hasLocalCalendar() {
    const raw = lsGet(K.CAL, '');
    if (raw && raw !== 'null' && raw !== '{}') return true;
    const s = lsGet(K.SAVES, '');
    return !!(s && s !== '[]' && s !== 'null');
  }
  function calendarDirty() {
    if (lsGet(K.PENDING, '') || lsGet(prefix+'plan_calendar_force_push_v1', '') === '1') return true;
    const local = Number(lsGet(K.LOCAL_AT, '0')) || 0;
    const m = calMeta();
    const pushed = m.uid === uid() ? (m.lastPushAt || 0) : 0;
    return local > pushed;
  }
  function calendarVersion(row) {
    if (!row) return null;
    return { stamp: row.updated_at, rev: Number(row.data && row.data._rev) || 0 };
  }
  function sameVersion(base, row) {
    const current = calendarVersion(row);
    return !!(base && current && base.stamp === current.stamp && base.rev === current.rev);
  }
  // 更新按读到的版本做条件写。首次创建只允许 INSERT，不能把另一台设备刚创建的行覆盖掉。
  async function commitCalendar(request, user, data, base) {
    if(window.CalSpace?.trial)throw Error('试用版只保存在本机');
    if(global.CalSpace?.rollout){
      if(!data?.state?.planner)throw Error('新版需保存完整的计划资料');
      const ready=await request('/rest/v1/rpc/cos_plan_ready',{method:'POST',body:{}});
      if(ready!==true||CalPlan.account()!==user||global.CalSpace.owner!==user)throw Error('账号变化或服务端保护未就绪，已保留本机待传记录');
      CalPlan.validateSnapshot(data);
    }
    const rev = base ? base.rev + 1 : 1;
    const record = { data: Object.assign({}, data, { _rev: rev }), updated_at: new Date().toISOString() };
    if(data?.state?.planner){
      if(!window.CalPlan?.enabled)throw Error('此计划需要新版客户端，请先升级');
      CalPlan.validate(data.state.planner);
      record.data._planWrite={schema:1,revision:rev};
    }
    let path = '/rest/v1/calendars?select=updated_at';
    if (base) {
      path += '&user_id=eq.' + enc(user) + '&updated_at=eq.' + enc(base.stamp);
    } else {
      record.user_id = user;
    }
    let rows;
    try {
      rows = await request(path, {
        method: base ? 'PATCH' : 'POST', headers: { Prefer: 'return=representation' }, body: record
      });
    } catch (e) {
      if (e.status === 409) return null;
      throw e;
    }
    if (Array.isArray(rows) && rows.length === 0) return null;
    if (!rows || !rows[0] || !rows[0].updated_at) throw new Error('未收到日历保存确认');
    return { stamp: rows[0].updated_at, rev: rev };
  }
  function localStatus() {
    const m = calMeta();
    const bits = [];
    if (m.lastPushAt) bits.push('上次上传 ' + fmtTime(m.lastPushAt));
    if (m.lastPullAt) bits.push('上次拉取 ' + fmtTime(m.lastPullAt));
    return bits.join('　·　') || '尚未同步';
  }
  function calSummary(d) {
    if (!d) return '无数据';
    const st = d.state || {};
    let moved = 0;
    Object.keys(st.moved || {}).forEach(function (k) { moved += (st.moved[k] || []).length; });
    const items = (st.items || []).length;
    const saves = Array.isArray(d.saves) ? d.saves.length : 0;
    return moved + ' 个已定活动、' + items + ' 个待定、' + saves + ' 条存档';
  }

  // —— 日历本地快照 / 写入 ——
  function calendarSnapshot() {
    const out = { at: Date.now() };
    const st = jget(K.CAL, null);
    if (st) out.state = st;
    const ui = jget(K.UI, null);
    if (ui) out.ui = ui;
    const saves = jget(K.SAVES, null);
    if (Array.isArray(saves)) out.saves = saves;
    return out;
  }
  function writeCalendarLocal(data, version) {
    if (!data) return false;
    if(data.state?.planner&&!window.CalPlan?.enabled)throw Error('账号已升级，请刷新后进入画饼计划，原本机数据已保留');
    if(window.CalPlan?.enabled){
      if(!data.state||!Array.isArray(data.state.items)||!data.state.moved||!uid()||CalPlan.account()!==uid())throw Error('请先核对账号及日历数据');
      CalPlan.validateSnapshot(data,calMeta().planBase||calendarSnapshot());
      const saves=data.saves||[], meta={...calMeta(),uid:uid(),lastPullAt:Date.now(),version,lastPushAt:Date.parse(version.stamp),planBase:{state:data.state,saves}};
      const changes={[K.CAL]:JSON.stringify(data.state),[K.SAVES]:JSON.stringify(saves),[K.SYNC]:JSON.stringify(meta),[K.LOCAL_AT]:null,[K.PENDING]:null,
        [prefix+'plan_calendar_undo_v1']:null,[prefix+'plan_calendar_force_push_v1']:null,[prefix+'plan_calendar_privacy_lock_v1']:null};
      if(data.ui){
        const remote={...data.ui};
        CAL_UI_LOCAL_ONLY.forEach(k=>delete remote[k]);
        changes[K.UI]=JSON.stringify({...jget(K.UI,{}),...remote});
      }
      CalPlan.commit(changes);
      return true;
    }
    if (data.state) localStorage.setItem(K.CAL, JSON.stringify(data.state));
    if (data.ui) {
      const cur = jget(K.UI, {}) || {};
      const remote = Object.assign({}, data.ui);
      CAL_UI_LOCAL_ONLY.forEach(function (k) { delete remote[k]; });
      localStorage.setItem(K.UI, JSON.stringify(Object.assign({}, cur, remote)));
    }
    if (Array.isArray(data.saves)) localStorage.setItem(K.SAVES, JSON.stringify(data.saves));
    const m = calMeta();
    m.lastPullAt = Date.now();
    m.version = version;
    m.lastPushAt = Date.parse(version.stamp);
    m.uid = uid();
    localStorage.setItem(K.SYNC, JSON.stringify(m));
    lsDel(K.LOCAL_AT);
    lsDel(K.PENDING);
    lsDel('plan_calendar_force_push_v1');
    lsDel('plan_calendar_undo_v1');
    lsSet('plan_calendar_wiped_v1', '1');
    if (Cal.privacyLockOff) Cal.privacyLockOff();
    return true;
  }

  async function pullCalendarRow() {
    await Cal.ensureToken();
    const rows = await Cal.api('/rest/v1/calendars?select=data,updated_at&user_id=eq.' + enc(uid()));
    if (!Array.isArray(rows)) throw new Error('日历读取失败，请重试');
    return rows[0] || null;
  }

  // —— 地图快照 ——
  async function muaSnapshot() {
    await Cal.ensureToken();
    const u = enc(uid());
    const [entries, kinds, stars, bookings] = await Promise.all([
      Cal.api('/rest/v1/mua_entries?select=id,name,kind,area,addr,note,lng,lat,px,py,created_at,updated_at&user_id=eq.' + u + '&order=created_at.asc'),
      Cal.api('/rest/v1/mua_kinds?select=id,name,color,sort&user_id=eq.' + u + '&order=sort.asc'),
      Cal.api('/rest/v1/mua_stars?select=entry_id&user_id=eq.' + u),
      Cal.api('/rest/v1/mua_bookings?select=id,entry_id,meet_time,place,role_name,note&user_id=eq.' + u + '&order=created_at.asc')
    ]);
    if (![entries, kinds, stars, bookings].every(Array.isArray)) throw new Error('地图数据不完整，请重试');
    return { entries, kinds, stars, bookings, at: Date.now() };
  }
  function muaSummary(d) {
    if (!d) return '无数据';
    return (d.entries || []).length + ' 个标记、' + (d.kinds || []).length + ' 个种类、' + (d.bookings || []).length + ' 条计划、' + (d.stars || []).length + ' 个星标';
  }
  async function muaCounts() {
    const d = await muaSnapshot();
    return d.entries.length + ' 个标记、' + d.bookings.length + ' 条计划';
  }

  // —— 立即同步 ——
  async function syncAll(opts) {
    opts = opts || {};
    const out = { calendar: '', map: '' };

    // 首次进入必须先由日历核对旧副本，首页不允许绕过迁移或冲突处理。
    if(global.CalSpace?.rollout&&opts.page!=='calendar'){
      location.assign('/calendar/index.html');return {calendar:'请在画饼计划核对同步',map:''};
    }
    // 日历
    if (opts.page === 'calendar' && typeof opts.calendarSync === 'function') {
      await opts.calendarSync();
      out.calendar = '已在日历内完成双向同步';
    } else {
      const previous = lsGet(K.SYNC, '');
      const row = await pullCalendarRow();
      if (previous !== lsGet(K.SYNC, '')) {
        out.calendar = '同步期间日历有变化，请重试';
      } else if (calendarDirty()) {
        out.calendar = '本机有未上传的改动，请打开日历完成同步（本次未覆盖本机）';
      } else if (!hasLocalCalendar()) {
        if (row && row.data) { writeCalendarLocal(row.data, calendarVersion(row)); out.calendar = '已从云端拉取（' + calSummary(row.data) + '）'; }
        else out.calendar = '云端还没有数据';
      } else if (!row || !row.data) {
        out.calendar = '本机有数据但云端为空，请打开日历上传';
      } else {
        const cloudAt = new Date(row.updated_at).getTime() || 0;
        const m = calMeta();
        const pushed = m.uid === uid() ? (m.lastPushAt || 0) : 0;
        if (m.version ? !sameVersion(m.version, row) : cloudAt > pushed) {
          writeCalendarLocal(row.data, calendarVersion(row));
          out.calendar = '已拉取云端最新（' + calSummary(row.data) + '）';
        }
        else out.calendar = '已是最新';
      }
    }

    // 地图
    if (typeof opts.mapRefresh === 'function') {
      out.map = await opts.mapRefresh();
    } else {
      out.map = '已刷新（' + await muaCounts() + '）';
    }

    await ensureDailyBackup({});
    return out;
  }

  // —— 备份 ——
  async function manualBackup(opts, u, day) {
    const local = calendarSnapshot();
    const calendar = opts.calendar || (local.state ? local : null);
    if (calendar && !calendar.state) throw new Error('日历快照不完整，请先打开日历同步');
    const map = await muaSnapshot();
    if (!Cal.loggedIn() || uid() !== u) throw new Error('账号已变化，请重新备份');
    const saved = await Cal.api('/rest/v1/rpc/save_daily_snapshots', {
      method: 'POST', body: { p_day: day, p_calendar: calendar, p_map: map }
    });
    if (!saved || saved.map !== true || (calendar && saved.calendar !== true)) {
      throw new Error('未收到完整备份确认，请核对备份记录后重试');
    }
    if (saved.calendar) lsSet(K.BACKUP_LAST + u, day);
    lsSet(K.MUA_BACKUP_LAST + u, day);
    pruneBackups();
    return saved;
  }
  async function ensureDailyBackup(opts) {
    opts = opts || {};
    if (!Cal.loggedIn()) {
      if (opts.manual) throw new Error('请先登录再备份');
      return false;
    }
    if(global.CalSpace?.rollout&&(CalPlan.account()!==uid()||global.CalSpace.owner!==uid()||
        !hasLocalCalendar()||calMeta().reviewImport||!calMeta().version)){
      if(opts.manual)throw Error('请先进入画饼计划核对旧版资料并完成首次同步');
      return false;
    }
    const d = todayStr(), u = uid();
    if (opts.manual) return manualBackup(opts, u, d);
    const ck = K.BACKUP_LAST + u, mk = K.MUA_BACKUP_LAST + u;
    let wrote = false;
    if (lsGet(ck, '') !== d) {
      const cd = calendarSnapshot();
      if (cd.state || cd.saves) {
        try {
          await Cal.api('/rest/v1/backups?on_conflict=user_id,created_at', {
            method: 'POST', headers: { Prefer: 'resolution=ignore-duplicates,return=minimal' },
            body: [{ user_id: u, data: cd, created_at: d }]
          });
          lsSet(ck, d);
          wrote = true;
        } catch (e) {}
      }
    }
    if (lsGet(mk, '') !== d) {
      try {
        const md = await muaSnapshot();
        // 自动备份时地图为空就不写，避免空快照占掉当天、之后新增数据不覆盖
        const muaEmpty = !(md.entries || []).length && !(md.kinds || []).length && !(md.bookings || []).length && !(md.stars || []).length;
        if (!muaEmpty) {
          await Cal.api('/rest/v1/mua_backups?on_conflict=user_id,created_at', {
            method: 'POST', headers: { Prefer: 'resolution=ignore-duplicates,return=minimal' },
            body: [{ user_id: u, data: md, created_at: d }]
          });
          lsSet(mk, d);
          wrote = true;
        }
      } catch (e) {}
    }
    pruneBackups();
    return wrote;
  }
  function pruneBackups() {
    const u = enc(uid());
    const cut = daysAgoStr(6);
    Cal.api('/rest/v1/backups?user_id=eq.' + u + '&created_at=lt.' + cut, { method: 'DELETE' }).catch(function () {});
    Cal.api('/rest/v1/mua_backups?user_id=eq.' + u + '&created_at=lt.' + cut, { method: 'DELETE' }).catch(function () {});
  }
  async function listBackups() {
    await Cal.ensureToken();
    const u = enc(uid());
    const [c, m] = await Promise.all([
      Cal.api('/rest/v1/backups?select=id,created_at&user_id=eq.' + u + '&order=created_at.desc&limit=7'),
      Cal.api('/rest/v1/mua_backups?select=id,created_at&user_id=eq.' + u + '&order=created_at.desc&limit=7')
    ]);
    const map = {};
    (c || []).forEach(function (r) { const k = String(r.created_at); if (!map[k]) map[k] = {}; map[k].cal = r; });
    (m || []).forEach(function (r) { const k = String(r.created_at); if (!map[k]) map[k] = {}; map[k].mua = r; });
    return Object.keys(map).sort().reverse().map(function (k) { return { date: k, cal: map[k].cal || null, mua: map[k].mua || null }; });
  }
  async function loadBackupPayload(row) {
    const u = enc(uid());
    let cal = null, mua = null;
    if (row.cal) {
      const r = await Cal.api('/rest/v1/backups?select=data&id=eq.' + enc(row.cal.id) + '&user_id=eq.' + u);
      cal = r && r[0] ? r[0].data : null;
    }
    if (row.mua) {
      const r = await Cal.api('/rest/v1/mua_backups?select=data&id=eq.' + enc(row.mua.id) + '&user_id=eq.' + u);
      mua = r && r[0] ? r[0].data : null;
    }
    return { cal: cal, mua: mua };
  }

  // —— 差异计算 ——
  function byId(arr, keyFn) {
    const m = {};
    (arr || []).forEach(function (x) { const k = keyFn ? keyFn(x) : x.id; if (k != null) m[String(k)] = x; });
    return m;
  }
  function changedFields(a, b, fields) {
    const out = [];
    fields.forEach(function (f) {
      const av = a[f] == null ? '' : String(a[f]);
      const bv = b[f] == null ? '' : String(b[f]);
      if (av !== bv) out.push(f + '「' + (av || '空') + '」→「' + (bv || '空') + '」');
    });
    return out;
  }
  const CAL_ITEM_FIELDS = [['text', '名称'], ['star', '星标'], ['color', '颜色'], ['note', '备注'], ['period', '时段']];
  function diffCalendar(cur, tgt) {
    const out = { add: [], chg: [], del: [] };
    if(JSON.stringify(cur?.state?.planner||null)!==JSON.stringify(tgt?.state?.planner||null))out.chg.push('行程、资料、笔记或媒体关联有变化');
    const liftItems = function (d) {
      const st = (d && d.state) || {};
      const list = [];
      (st.items || []).forEach(function (it) { list.push({ key: 'i:' + (it.id || it.text), label: '待定「' + it.text + '」', it: it }); });
      Object.keys(st.moved || {}).forEach(function (dk) {
        (st.moved[dk] || []).forEach(function (it) { list.push({ key: 'm:' + dk + ':' + (it.id || it.text), label: '已定「' + it.text + '」（' + dk + '）', it: it }); });
      });
      return list;
    };
    const A = byId(liftItems(cur), function (x) { return x.key; });
    const B = byId(liftItems(tgt), function (x) { return x.key; });
    const seen = {};
    Object.keys(B).forEach(function (k) {
      const b = B[k], a = A[k];
      seen[k] = 1;
      if (!a) out.add.push(b.label);
      else {
        const f = [];
        if (a.label !== b.label) f.push('位置或名称不同');
        CAL_ITEM_FIELDS.forEach(function (p) { if (JSON.stringify(a.it[p[0]]) !== JSON.stringify(b.it[p[0]])) f.push(p[1] + '不同'); });
        if (f.length) out.chg.push(b.label + '：' + f.join('、'));
      }
    });
    Object.keys(A).forEach(function (k) { if (!seen[k]) out.del.push(A[k].label); });

    const sa = byId(((cur && cur.saves) || []), function (s) { return s.time + '|' + s.name; });
    const sb = byId(((tgt && tgt.saves) || []), function (s) { return s.time + '|' + s.name; });
    Object.keys(sb).forEach(function (k) {
      const b = sb[k], a = sa[k];
      const label = '存档「' + b.name + '」（' + b.time + '）';
      if (!a) out.add.push(label);
      else if (JSON.stringify(a) !== JSON.stringify(b)) out.chg.push(label + '内容不同');
    });
    Object.keys(sa).forEach(function (k) { if (!sb[k]) out.del.push('存档「' + sa[k].name + '」（' + sa[k].time + '）'); });
    return out;
  }
  const MUA_ENTRY_FIELDS = [['name', '名称'], ['kind', '种类'], ['area', '区域'], ['addr', '地址'], ['note', '备注'], ['lng', '经度'], ['lat', '纬度']];
  const MUA_KIND_FIELDS = [['name', '名称'], ['color', '颜色'], ['sort', '排序']];
  const MUA_BOOK_FIELDS = [['meet_time', '时间'], ['place', '地点'], ['role_name', '角色'], ['note', '备注']];
  function diffMua(cur, tgt) {
    const out = { add: [], chg: [], del: [] };
    cur = cur || {}; tgt = tgt || {};
    const parts = [
      { a: cur.entries, b: tgt.entries, fields: MUA_ENTRY_FIELDS, name: function (x) { return '标记「' + (x.name || '') + '」'; } },
      { a: cur.kinds, b: tgt.kinds, fields: MUA_KIND_FIELDS, name: function (x) { return '种类「' + (x.name || '') + '」'; } },
      { a: cur.bookings, b: tgt.bookings, fields: MUA_BOOK_FIELDS, name: function (x) { return '计划「' + (x.place || x.role_name || '未命名') + '」'; } }
    ];
    parts.forEach(function (p) {
      const A = byId(p.a, function (x) { return x.id; }), B = byId(p.b, function (x) { return x.id; });
      Object.keys(B).forEach(function (k) {
        const b = B[k], a = A[k];
        if (!a) out.add.push(p.name(b));
        else {
          const f = changedFields(a, b, p.fields.map(function (x) { return x[0]; }));
          if (f.length) out.chg.push(p.name(b) + '：' + f.join('、'));
        }
      });
      Object.keys(A).forEach(function (k) { if (!B[k]) out.del.push(p.name(A[k])); });
    });
    const sa = {}, sb = {};
    (cur.stars || []).forEach(function (s) { sa[s.entry_id] = 1; });
    (tgt.stars || []).forEach(function (s) { sb[s.entry_id] = 1; });
    const entryName = function (id) {
      const hit = (tgt.entries || []).concat(cur.entries || []).filter(function (x) { return x.id === id; })[0];
      return hit ? '「' + hit.name + '」' : id.slice(0, 8);
    };
    Object.keys(sb).forEach(function (id) { if (!sa[id]) out.add.push('星标 ' + entryName(id)); });
    Object.keys(sa).forEach(function (id) { if (!sb[id]) out.del.push('星标 ' + entryName(id)); });
    return out;
  }
  function diffTotal(d) {
    if (!d) return 0;
    return (d.add || []).length + (d.chg || []).length + (d.del || []).length;
  }

  // —— 恢复 ——
  function localRevision() {
    return [K.PENDING, K.LOCAL_AT, K.SYNC, K.CAL, K.SAVES].map(k => lsGet(k, '')).join('\n');
  }
  async function restoreCalendar(target, base, previous, user) {
    const version = await commitCalendar(Cal.api, user, target, base);
    if (!version) throw new Error('云端日历已变化，请重新查看差异');
    if (previous !== localRevision() || uid() !== user) throw new Error('恢复期间本机有修改，已保留本机内容，请打开日历对账');
    writeCalendarLocal(target, version);
  }
  async function restoreMua(target) {
    if (!target) return false;
    const u = uid();
    const cur = await muaSnapshot();
    const api = function (p, o) { return Cal.api(p, o); };

    const curK = byId(cur.kinds), tgtK = byId(target.kinds);
    // 种类先恢复：先删后补改
    for (const id of Object.keys(curK)) { if (!tgtK[id]) await api('/rest/v1/mua_kinds?id=eq.' + enc(id), { method: 'DELETE' }); }
    for (const id of Object.keys(tgtK)) {
      const t = tgtK[id], c = curK[id];
      if (!c) {
        await api('/rest/v1/mua_kinds', { method: 'POST', headers: { Prefer: 'return=minimal' }, body: [{ id: id, user_id: u, name: t.name, color: t.color || '#6366f1', sort: t.sort || 0 }] });
      } else if (changedFields(c, t, ['name', 'color', 'sort']).length) {
        await api('/rest/v1/mua_kinds?id=eq.' + enc(id), { method: 'PATCH', body: { name: t.name, color: t.color, sort: t.sort } });
      }
    }

    const curE = byId(cur.entries), tgtE = byId(target.entries);
    // 多出来的计划先删（外键依赖标记），再删标记
    const curB = byId(cur.bookings), tgtB = byId(target.bookings);
    for (const id of Object.keys(curB)) { if (!tgtB[id]) await api('/rest/v1/mua_bookings?id=eq.' + enc(id), { method: 'DELETE' }); }
    for (const id of Object.keys(curE)) { if (!tgtE[id]) await api('/rest/v1/mua_entries?id=eq.' + enc(id), { method: 'DELETE' }); }
    for (const id of Object.keys(tgtE)) {
      const t = tgtE[id], c = curE[id];
      const row = {
        name: t.name, kind: t.kind || '', area: t.area || '', addr: t.addr || '', note: t.note || '',
        lng: t.lng, lat: t.lat,
        px: t.px == null ? 0 : t.px, py: t.py == null ? 0 : t.py
      };
      if (!c) {
        await api('/rest/v1/mua_entries', {
          method: 'POST', headers: { Prefer: 'return=minimal' },
          body: [Object.assign({ id: id, user_id: u, created_at: t.created_at || new Date().toISOString(), updated_at: t.updated_at || new Date().toISOString() }, row)]
        });
      } else if (changedFields(c, t, ['name', 'kind', 'area', 'addr', 'note', 'lng', 'lat']).length) {
        await api('/rest/v1/mua_entries?id=eq.' + enc(id), { method: 'PATCH', body: Object.assign({ updated_at: new Date().toISOString() }, row) });
      }
    }
    for (const id of Object.keys(tgtB)) {
      const t = tgtB[id], c = curB[id];
      if (!c) {
        await api('/rest/v1/mua_bookings', {
          method: 'POST', headers: { Prefer: 'return=minimal' },
          body: [{ id: id, entry_id: t.entry_id, user_id: u, meet_time: t.meet_time || '', place: t.place || '', role_name: t.role_name || '', note: t.note || '' }]
        });
      } else if (changedFields(c, t, ['meet_time', 'place', 'role_name', 'note', 'entry_id']).length) {
        await api('/rest/v1/mua_bookings?id=eq.' + enc(id), { method: 'PATCH', body: { entry_id: t.entry_id, meet_time: t.meet_time, place: t.place, role_name: t.role_name, note: t.note } });
      }
    }

    const curS = {}, tgtS = {};
    (cur.stars || []).forEach(function (s) { curS[s.entry_id] = 1; });
    (target.stars || []).forEach(function (s) { tgtS[s.entry_id] = 1; });
    for (const eid of Object.keys(tgtS)) {
      if (!curS[eid]) await api('/rest/v1/mua_stars', { method: 'POST', headers: { Prefer: 'return=minimal' }, body: [{ user_id: u, entry_id: eid }] });
    }
    for (const eid of Object.keys(curS)) {
      if (!tgtS[eid]) await api('/rest/v1/mua_stars?user_id=eq.' + enc(u) + '&entry_id=eq.' + enc(eid), { method: 'DELETE' });
    }
    return true;
  }

  // —— 备份面板 ——
  const BK_CSS = '.bk-mask{position:fixed;inset:0;background:rgba(15,23,42,.55);display:flex;align-items:center;justify-content:center;padding:16px;z-index:3100}'
    + '.bk-mask[hidden]{display:none}'
    + '.bk-modal{background:var(--panel,#fff);color:var(--text,#1e293b);border:1px solid var(--line,#e2e8f0);border-radius:16px;width:100%;max-width:460px;max-height:92vh;overflow:auto;box-shadow:0 12px 40px rgba(15,23,42,.25);padding:18px;font-family:inherit}'
    + '.bk-head{display:flex;align-items:center;justify-content:space-between;margin-bottom:8px;font-size:16px;font-weight:700}'
    + '.bk-x{border:0;background:transparent;color:var(--sub,#94a3b8);font-size:22px;line-height:1;cursor:pointer;font-family:inherit;padding:0 2px}'
    + '.bk-info{font-size:12px;color:var(--sub,#64748b);line-height:1.6;margin-bottom:8px}'
    + '.bk-row{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:9px 0;border-bottom:1px solid var(--line,#e2e8f0)}'
    + '.bk-row:last-child{border-bottom:0}'
    + '.bk-date{font-size:13px;font-weight:600}'
    + '.bk-sub{font-size:11px;color:var(--sub,#94a3b8);margin-top:2px}'
    + '.bk-btn{border:1px solid var(--line,#e2e8f0);background:var(--panel,#fff);color:var(--text,#1e293b);border-radius:8px;padding:7px 12px;font-size:12px;cursor:pointer;font-family:inherit}'
    + '.bk-btn:hover{border-color:var(--brand,#6366f1);color:var(--brand,#6366f1)}'
    + '.bk-btn.primary{background:var(--brand,#6366f1);border-color:var(--brand,#6366f1);color:#fff}'
    + '.bk-btn.primary:hover{color:#fff;opacity:.92}'
    + '.bk-btn:disabled{opacity:.6;cursor:default}'
    + '.bk-diff{background:var(--bg,#f4f6fb);border:1px solid var(--line,#e2e8f0);border-radius:9px;padding:9px 10px;margin:8px 0;font-size:12px;line-height:1.7;max-height:38vh;overflow:auto}'
    + '.bk-diff b{display:block;margin-top:7px}'
    + '.bk-diff b:first-child{margin-top:0}'
    + '.bk-diff .ad{color:var(--ok,#16a34a)}'
    + '.bk-diff .ch{color:#b45309}'
    + '.bk-diff .dl{color:var(--danger,#e11d48)}'
    + '.bk-actions{display:flex;gap:8px;justify-content:flex-end;margin-top:10px;flex-wrap:wrap}'
    + '.bk-msg{min-height:16px;font-size:12px;color:var(--danger,#e11d48);line-height:1.5;margin-top:6px}'
    + '.bk-msg.ok{color:var(--ok,#16a34a)}'
    + 'html.dark .bk-modal{background:#1e293b;color:#e2e8f0;border-color:#334155}'
    + 'html.dark .bk-row{border-color:#334155}'
    + 'html.dark .bk-info,html.dark .bk-sub{color:#94a3b8}'
    + 'html.dark .bk-btn{background:#1e293b;border-color:#334155;color:#e2e8f0}'
    + 'html.dark .bk-diff{background:#0f172a;border-color:#334155}';
  const BK_HTML = '<div class="bk-mask" id="bkMask" hidden><div class="bk-modal">'
    + '<div class="bk-head"><span>备份记录</span><button class="bk-x" id="bkClose" type="button" title="关闭">×</button></div>'
    + '<div class="bk-info" id="bkInfo">备份包含日历与标记地图，每天一份，保留 7 天。</div>'
    + '<div id="bkBody"></div>'
    + '<div class="bk-msg" id="bkMsg"></div>'
    + '</div></div>';
  let bkReady = false, bkRows = [], bkPending = null;

  function bk$(id) { return document.getElementById(id); }
  function bkMsg(t, ok) { const e = bk$('bkMsg'); if (!e) return; e.textContent = t || ''; e.className = 'bk-msg' + (ok ? ' ok' : ''); }
  function buildBackupPanel() {
    if (bkReady) return;
    const st = document.createElement('style');
    st.textContent = BK_CSS;
    document.head.appendChild(st);
    const box = document.createElement('div');
    box.innerHTML = BK_HTML;
    document.body.appendChild(box.firstChild);
    bkReady = true;
    bk$('bkClose').onclick = function () { bk$('bkMask').hidden = true; };
    bk$('bkMask').addEventListener('click', function (e) { if (e.target === bk$('bkMask')) bk$('bkMask').hidden = true; });
  }

  function renderBackupList() {
    const body = bk$('bkBody');
    const rows = bkRows;
    let html = '<div class="bk-actions" style="justify-content:flex-start;margin:0 0 8px"><button class="bk-btn primary" id="bkNow" type="button">立即备份（覆盖今天）</button></div>';
    if (!rows.length) {
      html += '<div class="bk-info">还没有备份。点「立即备份」会同时保存日历和标记地图的当前状态。</div>';
    } else {
      html += rows.map(function (r, i) {
        const bits = [];
        bits.push(r.cal ? '日历' : '日历无');
        bits.push(r.mua ? '地图' : '地图无');
        return '<div class="bk-row"><div><div class="bk-date">' + esc(r.date) + '</div><div class="bk-sub">' + bits.join(' · ') + '</div></div>'
          + '<button class="bk-btn" data-bk-view="' + i + '" type="button">恢复</button></div>';
      }).join('');
    }
    body.innerHTML = html;
    const now = bk$('bkNow');
    if (now) now.onclick = async function () {
      const b = this; b.disabled = true; b.textContent = '备份中…'; bkMsg('');
      try {
        const saved = await ensureDailyBackup({ manual: true });
        try { await refreshBackupList(); }
        catch (e) { bkMsg('备份已保存，列表刷新失败，请重新打开'); return; }
        bkMsg(saved.calendar ? '已备份今天的日历与地图数据' : '已备份地图，本机无日历数据，未覆盖日历备份', true);
      } catch (e) { bkMsg(Cal.friendly(e)); }
      finally { b.disabled = false; b.textContent = '立即备份（覆盖今天）'; }
    };
    body.querySelectorAll('[data-bk-view]').forEach(function (btn) {
      btn.onclick = function () { showBackupDiff(Number(btn.dataset.bkView)); };
    });
  }
  async function refreshBackupList() {
    bkRows = await listBackups();
    renderBackupList();
  }
  async function showBackupDiff(idx) {
    const row = bkRows[idx];
    if (!row) return;
    bkMsg('');
    bk$('bkBody').innerHTML = '<div class="bk-info">正在读取 ' + esc(row.date) + ' 的备份…</div>';
    try {
      const payload = await loadBackupPayload(row);
      const user = uid(), previous = localRevision();
      const [rowCal, curMua] = await Promise.all([payload.cal ? pullCalendarRow() : null, muaSnapshot()]);
      const curCal = hasLocalCalendar() ? calendarSnapshot() : rowCal && rowCal.data;
      const dCal = diffCalendar(payload.cal ? curCal : null, payload.cal);
      const dMua = diffMua(payload.mua ? curMua : null, payload.mua);
      const total = diffTotal(dCal) + diffTotal(dMua);
      bkPending = { date: row.date, payload, total, user, previous, base: calendarVersion(rowCal), curCal };
      const section = function (title, d) {
        if (!diffTotal(d)) return '<b>' + title + '：无差异</b>';
        let h = '<b>' + title + '（补 ' + d.add.length + ' · 改 ' + d.chg.length + ' · 删 ' + d.del.length + '）</b>';
        const line = function (cls, arr) { return arr.slice(0, 30).map(function (t) { return '<div class="' + cls + '">· ' + esc(t) + '</div>'; }).join('') + (arr.length > 30 ? '<div>……另有 ' + (arr.length - 30) + ' 项</div>' : ''); };
        if (d.add.length) h += '<div><b>补</b>' + line('ad', d.add) + '</div>';
        if (d.chg.length) h += '<div><b>改</b>' + line('ch', d.chg) + '</div>';
        if (d.del.length) h += '<div><b>删</b>' + line('dl', d.del) + '</div>';
        return h;
      };
      bk$('bkBody').innerHTML = '<div class="bk-info">恢复到 ' + esc(row.date) + ' 的备份，会先备份当前状态。</div>'
        + '<div class="bk-diff">' + section('日历', dCal) + section('标记地图', dMua) + '</div>'
        + (total ? '' : '<div class="bk-info">当前数据与这份备份一致，无需恢复。</div>')
        + '<div class="bk-actions"><button class="bk-btn" id="bkBack" type="button">返回</button>'
        + '<button class="bk-btn primary" id="bkRestore" type="button"' + (total ? '' : ' disabled') + '>确认恢复</button></div>';
      bk$('bkBack').onclick = function () { bkPending = null; renderBackupList(); };
      bk$('bkRestore').onclick = doRestore;
    } catch (e) {
      bk$('bkBody').innerHTML = '<div class="bk-info">读取失败：' + esc(Cal.friendly(e)) + '</div><div class="bk-actions"><button class="bk-btn" id="bkBack" type="button">返回</button></div>';
      const back = bk$('bkBack');
      if (back) back.onclick = function () { renderBackupList(); };
    }
  }
  async function doRestore() {
    const p = bkPending;
    if (!p) return;
    const b = bk$('bkRestore');
    b.disabled = true; b.textContent = '恢复中…';
    bkMsg('');
    let started = false;
    try {
      const check = function () {
        if (uid() !== p.user || localRevision() !== p.previous) throw new Error('本机数据已变化，请重新查看差异');
      };
      check();
      if(global.CalPlan?.enabled){
        if(!p.payload.cal||(p.payload.mua&&diffTotal(diffMua(await muaSnapshot(),p.payload.mua))))throw Error('旧地图与计划需分别核对，暂不支持一键跨库覆盖');
        check();
        if(calendarDirty()||CalPlan.account()!==p.user||!sameVersion(p.base,await pullCalendarRow()))throw Error('计划已变化或有未上传编辑，请先同步');
        check();
        const d=CalPlan.clone(p.payload.cal);
        if(!Array.isArray(d.state?.items)||!d.state.moved||!Array.isArray(d.saves||[]))throw Error('备份不完整');
        CalPlan.validateSnapshot(d,p.curCal);
        const rollback=prefix+'restore_point';
        const copy=JSON.stringify(p.curCal);
        localStorage.setItem(rollback,copy);
        if(localStorage.getItem(rollback)!==copy)throw Error('未能保存恢复点');
        check();
        CalPlan.commit({[K.CAL]:JSON.stringify(d.state),[K.SAVES]:JSON.stringify(d.saves||[]),[K.SYNC]:JSON.stringify({...calMeta(),reviewImport:true}),
          [K.PENDING]:CalPlan.id(),[K.LOCAL_AT]:String(Date.now()),[prefix+'plan_calendar_undo_v1']:null});
        location.replace('/calendar/index.html');return;
      }
      await ensureDailyBackup({ manual: true, calendar: p.curCal });
      check();
      started = true;
      if (p.payload.cal) await restoreCalendar(p.payload.cal, p.base, p.previous, p.user);
      if (p.payload.mua) await restoreMua(p.payload.mua);
      bkMsg('已恢复到 ' + p.date + ' 的备份，页面即将刷新', true);
      bkPending = null;
      if (global.BroadcastChannel) {
        try { new global.BroadcastChannel('cos_data_changed_v1').postMessage({ type: 'restore' }); } catch (e) {}
      }
      setTimeout(function () { try { location.reload(); } catch (e) {} }, 900);
    } catch (e) {
      bkMsg(started ? '恢复中断：' + Cal.friendly(e) + '（已恢复的部分不会回退）' : '未开始恢复：' + Cal.friendly(e));
      b.disabled = false; b.textContent = '确认恢复';
    }
  }
  function openBackups() {
    buildBackupPanel();
    bk$('bkMask').hidden = false;
    bkMsg('');
    bk$('bkBody').innerHTML = '<div class="bk-info">加载中…</div>';
    refreshBackupList().catch(function (e) {
      bk$('bkBody').innerHTML = '<div class="bk-info">加载失败：' + esc(Cal.friendly(e)) + '（地图备份表可能还没建立）</div>';
    });
  }

  global.CalSync = {
    calendarVersion, sameVersion, commitCalendar,
    syncAll: syncAll,
    ensureDailyBackup: ensureDailyBackup,
    openBackups: openBackups,
    localStatus: localStatus,
    hasLocalCalendar: hasLocalCalendar,
    calendarDirty: calendarDirty,
    muaSnapshot: muaSnapshot,
    muaCounts: muaCounts,
    calendarSnapshot: calendarSnapshot,
    diffCalendar: diffCalendar,
    diffMua: diffMua
  };
})(window);

// 画饼计划。正式启用前须验证服务端版本保护、跨端恢复和安卓权限。
window.CalPlan=(()=>{
  'use strict';
  const {preview:enabled=false,prefix=''}=window.CalSpace||{};
  const id=()=>crypto.randomUUID();
  const clone=x=>x===undefined?undefined:JSON.parse(JSON.stringify(x));
  const iso=k=>k.split('-').map(n=>n.padStart(2,'0')).join('-');
  const key=iso=>iso.split('-').map(Number).join('-');
  const all=s=>[...(s.items||[]),...Object.values(s.moved||{}).flat()];
  const aid=x=>x.activityId||(x.gid?'g-'+x.gid:x.id?'d-'+x.id:x.rid?'r-'+x.rid:null);
  function activities(s){
    const list=new Map();
    function add(it,day){
      const a=aid(it); if(!a)return;
      if(!list.has(a))list.set(a,{id:a,name:it.text,days:[],items:[]});
      const g=list.get(a);g.items.push(it);
      if(day)g.days.push(iso(day));
    }
    (s.items||[]).forEach(x=>add(x));
    for(const [k,items] of Object.entries(s.moved||{}))items.forEach(x=>add(x,k));
    for(const g of list.values())g.days.sort();
    return list;
  }
  // 一份短期恢复记录保护跨键写入。先写旧值，逐项校验，最后解除保护。
  const journal=prefix+'cos_calendar_recovery_v1';
  function write(k,v){
    if(v===null)localStorage.removeItem(k);else localStorage.setItem(k,v);
    if(localStorage.getItem(k)!==v)throw Error('写入未确认');
  }
  const allowed=new Set(['v13','seeded_v1','ui_v1','saves_v1','autosave_v1','autosave_int_v1','autosave_last_v1','pending_v1','local_at_v1','force_push_v1','privacy_lock_v1','sync_v1','undo_v1','migration_v1'].map(k=>prefix+'plan_calendar_'+k));
  const account=()=>window.CalSpace?.trial?'':JSON.parse(localStorage.getItem('plan_calendar_account_v1')||'null')?.uid||'';
  function recover(checkRestore){
    const raw=localStorage.getItem(journal);if(!raw)return;
    const j=JSON.parse(raw);
    if(j.uid!==account()||!j.before||Object.keys(j.before).some(k=>!allowed.has(k)))throw Error('恢复记录需要原账号核对');
    if(j.ready&&checkRestore){
      let ok=false;
      try{checkRestore();ok=true}catch{ /* 重新解析失败，恢复旧版本 */ }
      if(ok){write(journal,null);return}
    }
    // 先释放新增占用，写满时也能回滚。恢复中断可再次执行。
    const entries=Object.entries(j.before);
    for(const [k,v] of entries)if((localStorage.getItem(k)?.length||0)>(v?.length||0))write(k,v);
    for(const [k,v] of entries)if(localStorage.getItem(k)!==v)write(k,v);
    write(journal,null);
  }
  function commit(changes,{verifyOnOpen=false}={}){
    if(enabled&&account()!==window.CalSpace.owner)throw Error('账号已变化，暂停保存');
    if(localStorage.getItem(journal))throw Error('存在未完成恢复，请先重新打开');
    const before={};
    for(const k in changes){
      if(!allowed.has(k))throw Error('无法识别的恢复项');
      before[k]=localStorage.getItem(k);
    }
    write(journal,JSON.stringify({uid:account(),before}));
    try{
      for(const [k,v] of Object.entries(changes))if(v!==before[k])write(k,v);
      // 完整备份在重开校验后才释放旧版本，未写完的事务自动回滚。
      write(journal,verifyOnOpen?JSON.stringify({uid:account(),before,ready:true}):null);
    }catch(err){recover();throw err}
  }
  const empty=()=>({version:1,events:{},people:{},places:{},notes:{},media:{}});
  const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
  function validate(p){
    if(p===undefined)return;
    if(!p||p.version!==1)throw Error('无法识别的计划版本，请先升级');
    for(const table of ['events','people','places','notes','media']){
      const t=p[table];
      if(!t||Array.isArray(t)||typeof t!=='object')throw Error('计划资料不完整');
      for(const [key,row] of Object.entries(t)){
        if(!/^[a-zA-Z0-9_-]{1,120}$/.test(key)||key in Object.prototype||!row||typeof row!=='object'||Array.isArray(row))throw Error('资料编号或内容无效');
      }
    }
    const plain=v=>!!v&&typeof v==='object'&&!Array.isArray(v);
    const valid=k=>/^[\w-]{1,120}$/.test(k)&&!(k in Object.prototype);
    const map=(v,test)=>{
      if(v===undefined)return;
      if(!plain(v)||Object.entries(v).some(([k,x])=>!test(k,x)))throw Error('资料或关联格式不正确');
    };
    const strings=(r,fields)=>fields.every(f=>r[f]==null||typeof r[f]==='string');
    const ids=new Set();
    for(const table of ['people','places','notes','events']){
      for(const r of Object.values(p[table])){
        if(!strings(r,['name','body','area','address','kind']))throw Error('资料文字有误');
        if(r.legacyRefs!==undefined&&(!Array.isArray(r.legacyRefs)||!r.legacyRefs.every(x=>plain(x)&&
            strings(x,['type','label','id'])&&typeof x.matched==='boolean')))throw Error('旧笔记引用异常');
        map(r.media,(k,v)=>valid(k)&&v===true&&Object.hasOwn(p.media,k));
        map(r.refs,(k,v)=>v===true&&/^(events|people|places):[\w-]+$/.test(k)&&valid(k.split(':')[1]));
        map(r.tasks,(k,v)=>valid(k)&&plain(v)&&typeof v.text==='string'&&typeof v.done==='boolean');
        map(r.places,(k,v)=>valid(k)&&v===true);
        map(r.rows,(k,v)=>{
          if(!valid(k)||ids.has(k)||!plain(v)||!strings(v,['type','memo','role','status','client','who','where','address','start','end','day','endDay']))return false;
          ids.add(k);
          for(const f of ['person','place'])if(v[f]&&!valid(v[f]))return false;
          for(const f of ['start','end'])if(v[f]&&!/^([01]\d|2[0-3]):[0-5]\d$/.test(v[f]))return false;
          for(const f of ['day','endDay'])if(v[f]&&(!/^\d{4}-\d\d-\d\d$/.test(v[f])||!Number.isFinite(Date.parse(v[f]))||new Date(v[f]).toISOString().slice(0,10)!==v[f]))return false;
          interval(v);return true;
        });
      }
    }
    for(const m of Object.values(p.media)){
      if(!['image','video'].includes(m.kind)||typeof m.name!=='string'||m.name.length>1024||
        m.size!==undefined&&(!Number.isSafeInteger(m.size)||m.size<1||m.size>(m.kind==='video'?500000000:50000000))||
        m.crc!==undefined&&(!Number.isInteger(m.crc)||m.crc<0||m.crc>4294967295)||Object.keys(m).some(k=>!['name','kind','size','crc'].includes(k)))throw Error('媒体定义无效');
    }
  }
  function validateState(s){
    const obj=x=>!!x&&typeof x==='object'&&!Array.isArray(x);
    const item=x=>obj(x)&&typeof x.text==='string'&&(!x.types||Array.isArray(x.types))&&
      (!x.period||obj(x.period)&&(!x.period.months||Array.isArray(x.period.months)));
    if(!obj(s)||!Array.isArray(s.items)||!s.items.every(item)||!obj(s.moved))throw Error('活动格式异常');
    for(const [day,rows] of Object.entries(s.moved)){
      const date=iso(day);
      if(!/^\d{4}-\d\d-\d\d$/.test(date)||!Number.isFinite(Date.parse(date))||
        new Date(date).toISOString().slice(0,10)!==date||!Array.isArray(rows)||!rows.every(item))throw Error('活动日期或内容无效');
    }
    for(const k of ['baseTypes','baseName','baseNote','baseAlarm','deletedBase','baseColor','baseStar']){
      if(s[k]!=null&&!obj(s[k]))throw Error('日历设置不完整');
    }
    if(s.types!=null&&(!Array.isArray(s.types)||!s.types.every(obj)))throw Error('活动种类无效');
    validate(s.planner);
  }
  function validateSnapshot(d,base){
    validateState(d?.state);
    if(base?.state?.planner&&!d.state.planner)throw Error('云端缺少新版计划资料，已停止覆盖，请核对版本');
    if((base?.saves?.length||d.saves!==undefined)&&!Array.isArray(d.saves))throw Error('存档数据不完整');
    for(const save of d.saves||[])validateState(save?.state);
  }
  // 只用原有稳定标识建立映射。未知或同名记录不推断属于同一场。
  function migrateState(source){
    validateState(source);
    const state=clone(source),seen=new Map();
    function add(item,day){
      const k=aid(item)||id();
      if(!/^[\w-]{1,120}$/.test(k)||k in Object.prototype)throw Error('旧活动编号无法识别');
      const dates=seen.get(k)||new Set();
      if(dates.has(day)||dates.has(null)||(!day&&dates.size))throw Error('多个旧活动使用同一编号，请先核对');
      dates.add(day);seen.set(k,dates);
      item.activityId=k;
      if(!item.rid)item.rid=item.id||id();
      if(day&&!item.id)item.id=id();
    }
    for(const it of state.items)add(it,null);
    for(const [date,list] of Object.entries(state.moved))for(const it of list)add(it,date);
    return state;
  }
  function stageLegacy(approve){
    if(!window.CalSpace.rollout)return 'inactive';
    const owner=window.CalSpace.owner,ls=localStorage,old='plan_calendar_';
    const target=prefix+old,mark=target+'migration_v1';
    if(ls.getItem(mark)||ls.getItem(target+'v13')!==null)return 'existing';
    if(account()!==owner||ls.getItem(journal))throw Error('账号或本机副本已变化');
    if(ls.getItem('cos_calendar_recovery_v1'))return 'unverified';
    const keys=['v13','saves_v1','ui_v1','sync_v1','pending_v1','local_at_v1','force_push_v1','privacy_lock_v1','last_uid_v1',
      'autosave_v1','autosave_int_v1','autosave_last_v1'];
    const before=Object.fromEntries(keys.map(k=>[k,ls.getItem(old+k)]));
    if(before.v13===null&&before.saves_v1===null)return 'none';
    const meta=JSON.parse(before.sync_v1||'{}');
    // 账号资料只认旧同步凭据中的本人 uid。游客区不接收任何带账号历史的旧副本。
    if(before.privacy_lock_v1==='1'||(owner?meta?.uid!==owner||
       before.last_uid_v1&&before.last_uid_v1!==owner:meta?.uid||before.last_uid_v1||meta?.version||meta?.lastPushAt))
       return 'unverified';
    const intact=()=>keys.every(k=>ls.getItem(target+k)===null);
    if(!intact())throw Error('新空间已有记录，请先核对');
    const oldState=JSON.parse(before.v13||'{"items":[],"moved":{}}');
    const oldSaves=JSON.parse(before.saves_v1||'[]');
    validateSnapshot({state:oldState,saves:oldSaves});
    if(!Array.isArray(oldSaves))throw Error('存档格式错误');
    const next=migrateState(oldState),saves=oldSaves.map(v=>({...v,state:migrateState(v.state)}));
    const counts={activities:activities(next).size,days:all(next).length,saves:saves.length};
    if(!approve(counts))return 'cancelled';
    if(account()!==owner||ls.getItem(mark)||!intact()||keys.some(k=>ls.getItem(old+k)!==before[k]))
      throw Error('账号或旧日历已修改，请刷新核对');
    const changes={[mark]:JSON.stringify({version:1,...counts}),[target+'v13']:JSON.stringify(next),
      [target+'saves_v1']:JSON.stringify(saves)};
    for(const k of ['ui_v1','autosave_v1','autosave_int_v1','autosave_last_v1']){
      if(before[k]!==null)changes[target+k]=before[k];
    }
    if(owner){
      changes[target+'sync_v1']=JSON.stringify({uid:owner,reviewImport:true,migrated:true});
      changes[target+'pending_v1']=id();
      changes[target+'local_at_v1']=String(Date.now());
    }
    commit(changes);
    return 'copied';
  }
  function migrateNotes(state,rows){
    const p=state.planner??=empty(),refs=new Map();
    function bind(key,target){
      if(refs.has(key)&&refs.get(key)!==target)refs.set(key,null);
      else refs.set(key,target);
    }
    for(const it of all(state))for(const key of [it.rid,it.id])if(key&&aid(it))bind('calendar:'+key,'events:'+aid(it));
    for(const table of ['people','places'])for(const k of Object.keys(p[table]))if(k.startsWith('m-'))bind('mua_entry:'+k.slice(2),table+':'+k);
    for(const [k,info] of Object.entries(p.events))for(const row of Object.keys(info.rows||{}))if(row.startsWith('b-'))bind('mua_booking:'+row.slice(2),'events:'+k);
    let added=0,unmatched=0;
    for(const row of rows){
      if(!/^[\w-]{1,110}$/.test(row.id)||!row.data||!Array.isArray(row.data.refs||[]))throw Error('旧笔记格式异常');
      const k='legacy-'+row.id,d=row.data;
      if(p.notes[k])continue;
      const note={name:d.title||'未命名笔记',body:d.body||'',refs:{},legacyRefs:[]};
      for(const r of d.refs||[]){
        const ref=refs.get(r.type+':'+r.id);
        if(ref)note.refs[ref]=true;
        else unmatched++;
        note.legacyRefs.push({type:String(r.type||''),id:String(r.id||''),label:String(r.label||''),matched:!!ref});
      }
      p.notes[k]=note;added++;
    }
    validate(p);
    return {added,unmatched};
  }
  // 按场次聚合。把日期和每日实例一起移动，独立的备注、星标等可以另行比较。
  function unpack(d){
    const {items,moved,planner,...settings}=d.state;
    validate(planner);
    const library=clone(planner||empty());
    for(const t of ['people','places','notes','events'])for(const v of Object.values(library[t]))v.media??={};
    for(const v of Object.values(library.notes)){v.tasks??={};v.refs??={}}
    for(const v of Object.values(library.people))v.places??={};
    const records={}, groups=activities(d.state);
    if(all(d.state).some(x=>!aid(x)))throw Error('缺少可核对的活动编号');
    for(const [k,g] of groups){
      if(!/^[\w-]+$/.test(k)||k in Object.prototype)throw Error('活动编号不正确');
      const days=[];
      for(const [date,entries] of Object.entries(moved))for(const x of entries)if(aid(x)===k)days.push([date,x]);
      if(!days.length&&g.items.length!==1||days.length&&days.length!==g.items.length)throw Error('场次有歧义');
      const rows=clone(days.length?days:[[null,g.items[0]]]);
      const rec={dates:rows,info:library.events[k]||{media:{}}};
      delete library.events[k];
      for(const f of ['text','note','types','star','alarm']){
        if(g.items.every(x=>same(x[f],g.items[0][f]))){
          if(g.items[0][f]!==undefined)rec[f]=clone(g.items[0][f]);
          for(const [,x] of rows)delete x[f];
        }
      }
      records[k]=rec;
    }
    return {records,library,settings,saves:d.saves||[]};
  }
  function merge(base,local,remote,choices={}){
    validateSnapshot(base);validateSnapshot(local,base);validateSnapshot(remote,base);
    const B=unpack(base),L=unpack(local),R=unpack(remote);
    const conflicts=[];
    function pick(b,l,r,path,depth){
      if(same(l,r)||same(b,r))return l;
      if(same(b,l))return r;
      if(depth>0&&[b,l,r].every(x=>x&&typeof x==='object'&&!Array.isArray(x))){
        const out={};
        for(const k of new Set([...Object.keys(l),...Object.keys(r),...Object.keys(b)])){
          if(k in Object.prototype)throw Error('无效字段');
          const field=pick(b[k],l[k],r[k],path.concat(k),depth-1);
          if(field!==undefined)out[k]=field;
        }
        return out;
      }
      const token=JSON.stringify(path);
      if(Object.hasOwn(choices,token))return choices[token]==='cloud'?r:l;
      conflicts.push({token,path,base:b,local:l,remote:r});
      return l;
    }
    // 只对已知结构拆分。预约时间和地址须整体决策，不能拼出不存在的预约。
    const settings=pick(B.settings,L.settings,R.settings,['日历设置'],1);
    const library={version:1};
    for(const t of ['events','people','places','notes','media']){
      const base=B.library[t], left=L.library[t], right=R.library[t];
      library[t]=pick(base,left,right,[t],t==='notes'?3:t==='media'?1:2);
    }
    const result={...settings,items:[],moved:{},planner:library};
    const copyNotes=[];
    for(const c of Object.keys(choices)){
      if(choices[c]!=='both')continue;
      const [table,k,field]=JSON.parse(c);
      if(table==='notes'&&field==='body'&&L.library.notes[k]&&R.library.notes[k]){
        copyNotes.push({...clone(R.library.notes[k]),name:R.library.notes[k].name+'（云端副本）'});
      }
    }
    for(const note of copyNotes)library.notes[id()]=note;
    const idx=new Map();
    for(const k of new Set([...Object.keys(L.records),...Object.keys(R.records),...Object.keys(B.records)])){
      const b=B.records[k],l=L.records[k],r=R.records[k];
      const path=['活动',k];
      let rec;
      if(b&&l&&r){
        rec={};
        for(const f of new Set([...Object.keys(l),...Object.keys(r),...Object.keys(b)])){
          if(f in Object.prototype)throw Error('无效字段');
          if(f==='info'){
            const detail={};
            for(const n of new Set([...Object.keys(l.info),...Object.keys(r.info),...Object.keys(b.info)])){
              if(n in Object.prototype)throw Error('无效资料');
              const v=pick(b.info[n]||{},l.info[n]||{},r.info[n]||{},path.concat(n),['media','notes','rows'].includes(n)?1:0);
              if(v&&Object.keys(v).length)detail[n]=v;
            }
            rec.info=detail;
          }else{
            const v=pick(b[f],l[f],r[f],path.concat(f),0);
            if(v!==undefined)rec[f]=v;
          }
        }
      }else if(b&&(!l!==!r)){
        const link='events:'+k;
        const survivor=(l?L:R).library.notes;
        const linked=Object.keys(survivor).filter(i=>survivor[i].refs?.[link]);
        const addedNote=linked.some(i=>!B.library.notes[i]?.refs?.[link]);
        // 删除活动时会连带移除旧引用。保留或另存时以幸存端为准，不复活主动解除的引用。
        function restoreLinks(target){
          for(const i of linked){
            const note=library.notes[i];
            if(note)(note.refs??={})['events:'+target]=true;
          }
        }
        const token=JSON.stringify(path);
        if(choices[token]==='copy'){
          const fresh=id(),data=clone(l||r);
          const info=data.info;
          info.rows=Object.fromEntries(Object.values(info.rows||{}).map(v=>[id(),{...v,status:'意向',day:'',endDay:'',start:'',end:''}]));
          result.items.push({activityId:fresh,rid:id(),text:(data.text||data.dates[0][1].text)+'（副本）',period:null,note:data.note||''});
          library.events[fresh]=info;
          restoreLinks(fresh);
          for(const n of Object.values(library.notes))if(n.refs?.[link]){delete n.refs[link];n.refs['events:'+fresh]=true}
        }else if(addedNote&&!choices[token]&&same(b,l||r)){
          conflicts.push({token,path,base:b,local:l,remote:r});rec=l;
        }else rec=pick(b,l,r,path,0);
        if(addedNote&&choices[token]&&choices[token]!=='copy')rec=choices[token]==='cloud'?r:l;
        if(rec&&choices[token])restoreLinks(k);
        if(!rec&&choices[token])for(const n of Object.values(library.notes))if(n.refs)delete n.refs[link];
      }else rec=pick(b,l,r,path,0);
      if(!rec){
        if(b)delete library.events[k];
        continue;
      }
      const {dates,info,...values}=rec;
      if(Object.keys(info).length)library.events[k]=info;
      for(const [day,it] of dates){
        const item={...it,...values};
        if(day)(result.moved[day]??=[]).push(item);
        else result.items.push(item);
      }
      idx.set(k,rec);
    }
    // 禁止因一端删资料而留下另一端新建的孤立引用。
    for(const rec of idx.values()){
      for(const r of Object.values(rec.info.rows||{})){
        if((r.person&&!library.people[r.person])||(r.place&&!library.places[r.place]))throw Error('关联资料已删除，请核对双方版本');
      }
    }
    const saves=pick(B.saves,L.saves,R.saves,['存档'],0);
    if(![base,local,remote].some(x=>x.state.planner))delete result.planner;
    if(!conflicts.length)validate(result.planner);
    return {state:clone(result),saves:clone(saves),conflicts};
  }
  // 所有时段按北京时间的日历日期计算，区间右端不含。
  function interval(r){
    if(!r.day||!r.start||!r.end||r.status==='已取消')return null;
    const a=Date.parse(r.day+'T'+r.start+':00+08:00');
    const b=Date.parse((r.endDay||r.day)+'T'+r.end+':00+08:00');
    if(!(a<b))throw Error('结束时间须晚于开始，跨日请选择结束日期');
    return [a,b];
  }
  function overlap(a,b){
    const x=interval(a),y=interval(b);
    return !!(x&&y&&x[0]<y[1]&&y[0]<x[1]&&
      ((a.person&&a.person===b.person)||(a.client&&a.client===b.client)));
  }
  function timeline(s){
    const p=s.planner||empty(), list=[];
    for(const g of activities(s).values()){
      for(const [k,row] of Object.entries(p.events[g.id]?.rows||{})){
        const r={...row,id:k,event:g.id,eventName:g.name};
        r.review=!!(r.day&&!g.days.includes(r.day));
        list.push(r);
      }
    }
    return list.sort((a,b)=>(a.day||'9999').localeCompare(b.day||'9999')||(a.start||'99').localeCompare(b.start||'99'));
  }
  function share(s,event,opts={}){
    const g=activities(s).get(event);
    if(!g)throw Error('活动已变更，请重新打开');
    const lines=[g.name,g.days.length?g.days.join('、'):'日期待定'];
    for(const r of timeline(s).filter(r=>r.event===event&&r.status!=='已取消')){
      if(opts.only&&!opts.only.includes(r.id))continue;
      const time=(r.day||'日期待定')+' '+(r.start||'时间待定')+(r.end?'–'+(r.endDay&&r.endDay!==r.day?r.endDay+' ':'')+r.end:'');
      lines.push([time,r.type,opts.person&&r.who,opts.place&&r.where,opts.address&&r.address,r.review&&'日期待核对'].filter(Boolean).join(' · '));
    }
    return lines.join('\n');
  }
  return {enabled,id,clone,iso,key,all,aid,activities,commit,recover,account,empty,validate,validateState,validateSnapshot,migrateState,stageLegacy,migrateNotes,merge,interval,overlap,timeline,share};
})();
