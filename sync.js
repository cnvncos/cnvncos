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

  const K = {
    CAL: 'plan_calendar_v13',
    UI: 'plan_calendar_ui_v1',
    SAVES: 'plan_calendar_saves_v1',
    SYNC: 'plan_calendar_sync_v1',
    LOCAL_AT: 'plan_calendar_local_at_v1',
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
    const local = Number(lsGet(K.LOCAL_AT, '0')) || 0;
    const m = calMeta();
    const pushed = m.uid === uid() ? (m.lastPushAt || 0) : 0;
    return local > pushed + 2000;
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
  function writeCalendarLocal(data) {
    if (!data) return false;
    if (data.state) lsSet(K.CAL, JSON.stringify(data.state));
    if (data.ui) {
      const cur = jget(K.UI, {}) || {};
      const merged = Object.assign({}, cur, data.ui);
      CAL_UI_LOCAL_ONLY.forEach(function (k) { delete merged[k]; });
      lsSet(K.UI, JSON.stringify(merged));
    }
    if (Array.isArray(data.saves)) lsSet(K.SAVES, JSON.stringify(data.saves));
    const m = calMeta();
    m.lastPullAt = Date.now();
    m.uid = uid();
    lsSet(K.SYNC, JSON.stringify(m));
    if (Cal.privacyLockOff) Cal.privacyLockOff();
    return true;
  }

  async function pullCalendarRow() {
    await Cal.ensureToken();
    const rows = await Cal.api('/rest/v1/calendars?select=data,updated_at&user_id=eq.' + enc(uid()));
    return Array.isArray(rows) && rows[0] ? rows[0] : null;
  }
  async function pushCalendar(data) {
    await Cal.ensureToken();
    await Cal.api('/rest/v1/calendars?on_conflict=user_id', {
      method: 'POST',
      headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
      body: [{ user_id: uid(), data: data, updated_at: new Date().toISOString() }]
    });
    const m = calMeta();
    m.lastPushAt = Date.now();
    m.uid = uid();
    lsSet(K.SYNC, JSON.stringify(m));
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
    return { entries: entries || [], kinds: kinds || [], stars: stars || [], bookings: bookings || [], at: Date.now() };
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

    // 日历
    if (opts.page === 'calendar' && typeof opts.calendarSync === 'function') {
      await opts.calendarSync();
      out.calendar = '已在日历内完成双向同步';
    } else {
      const row = await pullCalendarRow();
      if (!hasLocalCalendar()) {
        if (row && row.data) { writeCalendarLocal(row.data); out.calendar = '已从云端拉取（' + calSummary(row.data) + '）'; }
        else out.calendar = '云端还没有数据';
      } else if (calendarDirty()) {
        out.calendar = '本机有未上传的改动，请打开日历完成同步（本次未覆盖本机）';
      } else if (!row || !row.data) {
        out.calendar = '本机有数据但云端为空，请打开日历上传';
      } else {
        const cloudAt = new Date(row.updated_at).getTime() || 0;
        const m = calMeta();
        const pushed = m.uid === uid() ? (m.lastPushAt || 0) : 0;
        if (cloudAt > pushed + 2000) { writeCalendarLocal(row.data); out.calendar = '已拉取云端最新（' + calSummary(row.data) + '）'; }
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
  async function ensureDailyBackup(opts) {
    opts = opts || {};
    if (!Cal.loggedIn()) return false;
    const manual = !!opts.manual;
    const d = todayStr(), u = uid();
    const ck = K.BACKUP_LAST + u, mk = K.MUA_BACKUP_LAST + u;
    let wrote = false;    if (manual || lsGet(ck, '') !== d) {
      const cd = calendarSnapshot();
      if (cd.state || cd.saves) {
        try {
          if (manual) await Cal.api('/rest/v1/backups?user_id=eq.' + enc(u) + '&created_at=eq.' + enc(d), { method: 'DELETE' });
          await Cal.api('/rest/v1/backups?on_conflict=user_id,created_at', {
            method: 'POST', headers: { Prefer: 'resolution=ignore-duplicates,return=minimal' },
            body: [{ user_id: u, data: cd, created_at: d }]
          });
          lsSet(ck, d);
          wrote = true;
        } catch (e) {}
      }
    }
    if (manual || lsGet(mk, '') !== d) {
      try {
        const md = await muaSnapshot();
        // 自动备份时地图为空就不写，避免空快照占掉当天、之后新增数据不覆盖
        const muaEmpty = !(md.entries || []).length && !(md.kinds || []).length && !(md.bookings || []).length && !(md.stars || []).length;
        if (!muaEmpty || manual) {
          if (manual) await Cal.api('/rest/v1/mua_backups?user_id=eq.' + enc(u) + '&created_at=eq.' + enc(d), { method: 'DELETE' });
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
  async function restoreCalendar(target) {
    if (!target) return false;
    await pushCalendar(target);
    writeCalendarLocal(target);
    return true;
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
        await ensureDailyBackup({ manual: true });
        await refreshBackupList();
        bkMsg('已备份今天的日历与地图数据', true);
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
      const curCal = hasLocalCalendar() ? calendarSnapshot() : null;
      const curMua = await muaSnapshot();
      const dCal = diffCalendar(curCal, payload.cal);
      const dMua = diffMua(curMua, payload.mua);
      const total = diffTotal(dCal) + diffTotal(dMua);
      bkPending = { date: row.date, payload: payload, total: total };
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
    try {
      // 先把当前状态另存一份，避免恢复错了无法回头
      try { await ensureDailyBackup({ manual: true }); } catch (e) {}
      if (p.payload.cal) await restoreCalendar(p.payload.cal);
      if (p.payload.mua) await restoreMua(p.payload.mua);
      bkMsg('已恢复到 ' + p.date + ' 的备份，页面即将刷新', true);
      bkPending = null;
      if (global.BroadcastChannel) {
        try { new global.BroadcastChannel('cos_data_changed_v1').postMessage({ type: 'restore' }); } catch (e) {}
      }
      setTimeout(function () { try { location.reload(); } catch (e) {} }, 900);
    } catch (e) {
      bkMsg('恢复中断：' + Cal.friendly(e) + '（已恢复的部分不会回退）');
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
