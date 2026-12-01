// Supabase Edge Function: parse-log
// 解析日志 + 管理员权限管理。
//
// 权限模型（全部在后端判定，前端不持有任何名单）：
//   - 超级管理员 owner：admins 表里 is_owner=true 的账号（初始化 SQL 把 VN 设为 owner）
//   - 管理员 admin：admins 表里的所有账号（含 owner），可看全部日志
//   - 只有 owner 能增删管理员；owner 不可被删、不可删自己
//   - 判定按 user_id，不看用户名 —— 改用户名不掉权限，也无法靠同名冒领
//
// 安全性：前端只有 publishable key，parse_logs / admins 表都无 RLS policy，
//         一切读写都经本函数用 service_role 完成，前端无法直连表。
//
// 部署：Supabase 控制台 → Edge Functions → Create a new function
//       函数名必须叫 parse-log，把本文件全部内容粘进去。
//       Verify JWT 保持【开启】（本函数自己校验登录态，靠 JWT 拿 user_id）。

import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE_KEY  = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Content-Type": "application/json",
};

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: cors });
}

// 按账号名反查用户。账号名存在 auth.users 的 user_metadata.account 里，
// 而 auth.users 不通过 PostgREST 暴露，只能用 service_role 的 Admin API 遍历。
// 账号名大小写不敏感（英文账号），中文原样匹配。
async function findUserByAccount(db: any, nameLower: string) {
  const perPage = 200;
  for (let page = 1; page <= 20; page++) {
    const { data, error } = await db.auth.admin.listUsers({ page, perPage });
    if (error) return { error };
    const users = (data && data.users) || [];
    for (const u of users) {
      const meta = u.user_metadata || {};
      const acc = String(meta.account || "").toLowerCase();
      if (acc === nameLower) {
        return { user: u, username: String(meta.username || meta.display_name || "").trim() };
      }
    }
    if (users.length < perPage) break;
  }
  return { user: null };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ error: "method not allowed" }, 405);

  // 1. 校验登录态：必须有 Bearer JWT
  const auth = req.headers.get("Authorization") || "";
  if (!auth.startsWith("Bearer ")) return json({ error: "not logged in" }, 401);
  const jwt = auth.slice(7);

  // 用独立 authClient 校验 JWT（getUser 需带用户 token）；
  // 读写库一律用纯 service_role 的 db：两张表都开了 RLS 且无 policy，
  // 若用带用户 JWT 的 client 去查，会被当成 authenticated 角色而读不到 admins / 写不进 parse_logs。
  const authClient = createClient(SUPABASE_URL, SERVICE_KEY, {
    global: { headers: { Authorization: `Bearer ${jwt}` } },
  });
  const { data: userData, error: userErr } = await authClient.auth.getUser(jwt);
  if (userErr || !userData || !userData.user) return json({ error: "invalid token" }, 401);
  const user = userData.user;
  const uid = user.id;
  const db = createClient(SUPABASE_URL, SERVICE_KEY);

  // 3. 解析当前用户名（仅用于显示，不用于权限判定）
  const meta = user.user_metadata || {};
  let username = String(meta.username || meta.display_name || "").trim();
  const email = String(user.email || "");
  const { data: prof } = await db
    .from("profiles")
    .select("username, username_lower")
    .eq("user_id", uid)
    .maybeSingle();
  if (prof && (prof.username || prof.username_lower)) {
    username = prof.username || prof.username_lower;
  }

  // 4. 权限判定：完全查 admins 表，按 user_id
  const { data: myAdmin } = await db
    .from("admins")
    .select("user_id, is_owner")
    .eq("user_id", uid)
    .maybeSingle();
  const isAdmin = !!myAdmin;                       // 在表里就是管理员
  const isOwner = !!(myAdmin && myAdmin.is_owner); // 且是 owner

  let body: any;
  try {
    body = await req.json();
  } catch (_) {
    return json({ error: "bad json" }, 400);
  }
  const action = String(body.action || "");

  // whoami：告诉前端当前身份（入口显隐只依此判定）
  if (action === "whoami") {
    return json({ isAdmin, isOwner, username: username || null });
  }

  // write：登录用户写自己的一条日志
  if (action === "write") {
    const kind = String(body.kind || "free").slice(0, 20);
    const raw = String(body.raw || "").slice(0, 30000);
    const process = Array.isArray(body.process) ? body.process : [];
    const result = (body.result && typeof body.result === "object") ? body.result : {};
    const { data, error } = await db
      .from("parse_logs")
      .insert({
        user_id: uid,
        account: email,
        username: username,
        kind,
        raw,
        process,
        result,
        applied: false,
      })
      .select("id")
      .single();
    if (error) return json({ error: error.message }, 500);
    return json({ id: data.id });
  }

  // applied：只能更新自己的日志
  if (action === "applied") {
    const id = String(body.id || "");
    if (!id) return json({ error: "missing id" }, 400);
    const { error } = await db
      .from("parse_logs")
      .update({ applied: true })
      .eq("id", id)
      .eq("user_id", uid); // 关键：只能改自己的
    if (error) return json({ error: error.message }, 500);
    return json({ ok: true });
  }

  // list：管理员可读，查全部日志；可选 user_id 按人筛选
  if (action === "list") {
    if (!isAdmin) return json({ error: "forbidden" }, 403);
    const limit = Math.min(Math.max(parseInt(body.limit, 10) || 20, 1), 100);
    const offset = Math.max(parseInt(body.offset, 10) || 0, 0);
    const filterUid = String(body.user_id || "").slice(0, 64);
    let q = db.from("parse_logs").select("id", { count: "exact", head: true });
    let q2 = db.from("parse_logs")
      .select("id,user_id,account,username,kind,raw,process,result,applied,ai_input,ai_output,ai_model,prompt_tokens,completion_tokens,total_tokens,created_at")
      .order("created_at", { ascending: false });
    if (filterUid) { q = q.eq("user_id", filterUid); q2 = q2.eq("user_id", filterUid); }
    const { count, error: cntErr } = await q;
    if (cntErr) return json({ error: cntErr.message }, 500);
    const { data, error } = await q2.range(offset, offset + limit - 1);
    if (error) return json({ error: error.message }, 500);
    return json({ rows: data || [], total: count || 0 });
  }

  // listUsers：管理员可读，列出所有已注册账号 + 是否管理员标记 + 回收站状态
  if (action === "listUsers") {
    if (!isAdmin) return json({ error: "forbidden" }, 403);
    // 管理员表全量，做成 user_id -> 标记 的映射
    const { data: admins } = await db.from("admins").select("user_id, is_owner");
    const adminMap: Record<string, { isAdmin: boolean; isOwner: boolean }> = {};
    (admins || []).forEach(a => { adminMap[a.user_id] = { isAdmin: true, isOwner: !!a.is_owner }; });
    // 回收站全量，做成 user_id -> 记录 的映射（已删除账号仍在 auth.users 里，需要标出来）
    const { data: trashed } = await db.from("account_trash")
      .select("user_id, deleted_at, purge_at, purge_hold");
    const trashMap: Record<string, any> = {};
    (trashed || []).forEach((t: any) => { trashMap[t.user_id] = t; });
    const users: any[] = [];
    const perPage = 200;
    for (let page = 1; page <= 20; page++) {
      const { data, error } = await db.auth.admin.listUsers({ page, perPage });
      if (error) return json({ error: error.message }, 500);
      const batch = (data && data.users) || [];
      for (const u of batch) {
        const meta = u.user_metadata || {};
        const mark = adminMap[u.id] || { isAdmin: false, isOwner: false };
        const tr = trashMap[u.id];
        users.push({
          user_id: u.id,
          account: String(meta.account || ""),
          username: String(meta.username || meta.display_name || ""),
          isAdmin: mark.isAdmin,
          isOwner: mark.isOwner,
          inTrash: !!tr,
          deletedAt: tr ? tr.deleted_at : null,
          purgeAt: tr ? tr.purge_at : null,
          purgeHold: tr ? !!tr.purge_hold : false,
        });
      }
      if (batch.length < perPage) break;
    }
    users.sort((a, b) => (a.username || a.account || "").localeCompare(b.username || b.account || "", "zh-CN"));
    return json({ rows: users });
  }

  // userData：管理员可读，按 user_id 读该用户的日历数据（只读展示，不改动）
  if (action === "userData") {
    if (!isAdmin) return json({ error: "forbidden" }, 403);
    const targetUid = String(body.user_id || "").slice(0, 64);
    if (!targetUid) return json({ error: "缺少用户标识" }, 400);
    const { data, error } = await db
      .from("calendars")
      .select("data, updated_at")
      .eq("user_id", targetUid)
      .maybeSingle();
    if (error) return json({ error: error.message }, 500);
    return json({ data: data ? data.data : null, updated_at: data ? data.updated_at : null });
  }

  // —— 回收站管理（管理员）：恢复 / 改清理倒计时 / 不清理 / 立即清理 ——
  // 账号在回收站期间业务数据原地保留，userData 照常能看。
  if (action === "trashRestore" || action === "trashSetPurge" || action === "trashPurge") {
    if (!isAdmin) return json({ error: "forbidden" }, 403);
    const targetUid = String(body.user_id || "").slice(0, 64);
    if (!targetUid) return json({ error: "缺少用户标识" }, 400);

    // 恢复：先解禁登录，再删回收站记录（解禁失败则保留记录，管理员可重试）
    if (action === "trashRestore") {
      const { error: ubErr } = await db.auth.admin.updateUserById(targetUid, { ban_duration: "none" });
      if (ubErr) return json({ error: "解除封禁失败：" + ubErr.message }, 500);
      const { error } = await db.from("account_trash").delete().eq("user_id", targetUid);
      if (error) return json({ error: error.message }, 500);
      return json({ ok: true });
    }

    // 改倒计时：days>0 设剩余天数；days<=0 或留空视为「不清理」（也可显式传 hold=true）
    if (action === "trashSetPurge") {
      const rawText = String(body.days === null || body.days === undefined ? "" : body.days).trim();
      if (rawText === "") {
        // 留空 = 不清理
      } else {
        const raw = Number(rawText);
        if (!isFinite(raw)) return json({ error: "天数必须填数字，留空或填 0 表示不自动清理" }, 400);
        if (raw < 0) return json({ error: "天数不能为负数" }, 400);
      }
      const raw = rawText === "" ? 0 : Number(rawText);
      const hold = body.hold === true || raw <= 0;
      // 下限 1 天：避免填 0.5 变成「立即到期」被 cron 当天清掉
      const days = Math.min(Math.max(1, Math.floor(raw)), 3650);
      const patch: any = hold
        ? { purge_hold: true }
        : { purge_hold: false, purge_at: new Date(Date.now() + days * 86400000).toISOString() };
      const { data, error } = await db.from("account_trash").update(patch).eq("user_id", targetUid).select("purge_at, purge_hold").maybeSingle();
      if (error) return json({ error: error.message }, 500);
      return json({ ok: true, purgeAt: data ? data.purge_at : null, purgeHold: data ? !!data.purge_hold : hold });
    }

    // 立即清理：物理删除业务数据 + 登录凭证（不可恢复）
    if (action === "trashPurge") {
      // owner 绝不能被清理：唯一 owner 消失后没人能再赋管理员权限，站点会永久失去管理入口
      const { data: target } = await db.from("admins").select("is_owner").eq("user_id", targetUid).maybeSingle();
      if (target && target.is_owner) return json({ error: "超级管理员账号不能清理" }, 403);
      const { error } = await db.rpc("purge_trash_user", { p_uid: targetUid });
      if (error) return json({ error: error.message }, 500);
      return json({ ok: true });
    }
  }

  // stats：管理员看 token 累计消耗（真实调用产生的 token，缓存命中不写日志所以不计）
  if (action === "stats") {
    if (!isAdmin) return json({ error: "forbidden" }, 403);
    const dayStart = (() => {
      const n = new Date();
      const d = new Date(Date.UTC(n.getUTCFullYear(), n.getUTCMonth(), n.getUTCDate(), 16, 0, 0));
      if (n < d) d.setUTCDate(d.getUTCDate() - 1);
      return d.toISOString();
    })();
    // 拉 AI 日志的 token 字段做汇总（日志量小，全量累加足够）
    const { data, error } = await db
      .from("parse_logs")
      .select("total_tokens, prompt_tokens, completion_tokens, created_at")
      .eq("kind", "ai")
      .order("created_at", { ascending: false })
      .limit(5000);
    if (error) return json({ error: error.message }, 500);
    const rows = data || [];
    let all = 0, today = 0, calls = 0, todayCalls = 0;
    rows.forEach(r => {
      const t = Number(r.total_tokens) || 0;
      all += t; calls++;
      if (r.created_at && r.created_at >= dayStart) { today += t; todayCalls++; }
    });
    // 顺带查 DeepSeek 账户余额（GET，不消耗 token）。失败不影响 token 统计。
    let balance: any = null;
    try {
      const key = Deno.env.get("DEEPSEEK_API_KEY");
      if (key) {
        const br = await fetch("https://api.deepseek.com/user/balance", { headers: { Authorization: "Bearer " + key } });
        if (br.ok) {
          const bj = await br.json();
          const infos = bj.balance_infos || [];
          const cny = infos.find((x: any) => String(x.currency).toUpperCase() === "CNY") || infos[0];
          if (cny) balance = { available: !!bj.is_available, currency: cny.currency, total: cny.total_balance, toppedUp: cny.topped_up_balance, granted: cny.granted_balance };
        }
      }
    } catch (_) { /* 余额查询失败静默 */ }
    return json({ totalTokens: all, todayTokens: today, aiCalls: calls, todayCalls, balance });
  }

  // listAdmins：任何管理员都能看管理员列表（owner 才能操作增删）
  if (action === "listAdmins") {
    if (!isAdmin) return json({ error: "forbidden" }, 403);
    const { data, error } = await db
      .from("admins")
      .select("user_id, username, is_owner, added_by, created_at")
      .order("is_owner", { ascending: false })
      .order("created_at", { ascending: true });
    if (error) return json({ error: error.message }, 500);
    return json({ rows: data || [], isOwner });
  }

  // addAdmin：仅 owner。先按用户名查，查不到再按账号名反查，拿 user_id 加入 admins
  if (action === "addAdmin") {
    if (!isOwner) return json({ error: "仅超级管理员可添加管理员" }, 403);
    const name = String(body.username || "").trim().slice(0, 20);
    if (!name) return json({ error: "请填写用户名或账号" }, 400);
    const nameLower = name.toLowerCase();

    // 1) 先按用户名查 profiles（username_lower 是唯一索引）
    const { data: target, error: tErr } = await db
      .from("profiles")
      .select("user_id, username, username_lower")
      .eq("username_lower", nameLower)
      .maybeSingle();
    if (tErr) return json({ error: tErr.message }, 500);

    let targetUid = "";
    let displayName = name;
    if (target) {
      targetUid = target.user_id;
      displayName = target.username || name;
    } else {
      // 2) 用户名没命中 → 按账号名（user_metadata.account）反查
      const byAccount = await findUserByAccount(db, nameLower);
      if (byAccount.error) return json({ error: byAccount.error.message }, 500);
      if (byAccount.user) {
        targetUid = byAccount.user.id;
        displayName = byAccount.username || name;
      }
    }
    if (!targetUid) return json({ error: "找不到该用户名或账号对应的账号" }, 404);
    if (targetUid === uid) return json({ error: "你自己已经是超级管理员" }, 400);

    // 已在表里则视为成功（幂等）
    const { data: exist } = await db
      .from("admins")
      .select("user_id, is_owner")
      .eq("user_id", targetUid)
      .maybeSingle();
    if (exist) {
      if (exist.is_owner) return json({ error: "该账号已是超级管理员" }, 400);
      return json({ ok: true, already: true, username: displayName });
    }
    const { error: insErr } = await db
      .from("admins")
      .insert({ user_id: targetUid, username: displayName, is_owner: false, added_by: uid });
    if (insErr) return json({ error: insErr.message }, 500);
    return json({ ok: true, username: displayName });
  }

  // removeAdmin：仅 owner。不可删 owner，不可删自己
  if (action === "removeAdmin") {
    if (!isOwner) return json({ error: "仅超级管理员可移除管理员" }, 403);
    const targetUid = String(body.user_id || "");
    if (!targetUid) return json({ error: "缺少用户标识" }, 400);
    if (targetUid === uid) return json({ error: "不能移除你自己" }, 400);
    const { data: target } = await db
      .from("admins")
      .select("user_id, is_owner, username")
      .eq("user_id", targetUid)
      .maybeSingle();
    if (!target) return json({ error: "该账号不是管理员" }, 404);
    if (target.is_owner) return json({ error: "不能移除超级管理员" }, 400);
    const { error: delErr } = await db
      .from("admins")
      .delete()
      .eq("user_id", targetUid)
      .eq("is_owner", false); // 双保险：绝不可能删到 owner
    if (delErr) return json({ error: delErr.message }, 500);
    return json({ ok: true });
  }

  return json({ error: "unknown action" }, 400);
});
