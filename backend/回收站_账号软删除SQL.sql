-- ============================================================
-- 账号回收站（软删除）+ 到期自动清理（2026-12-01）
-- 设计：删除 = 打标记（account_trash 一条）+ 禁止登录，业务数据原地保留；
--       到期（默认 30 天）由 pg_cron 调用 purge_expired_trash() 真正物理删除。
--       管理员可恢复（解禁 + 删标记）、可改为不清理、可改倒计时。
-- 附带：收紧 profiles / tools 的 RLS（原 profiles_read / tools_read 对匿名全开）。
-- 全部语句幂等，可重复执行。
-- 依赖：妆娘地图_RLS权限SQL.sql 中的 is_tool_admin。
-- ============================================================

-- ---------- 1. 回收站表 ----------
create table if not exists public.account_trash (
  user_id    uuid primary key,
  username   text not null default '',
  account    text not null default '',
  deleted_at timestamptz not null default now(),
  purge_at   timestamptz not null,
  purge_hold boolean not null default false   -- true = 不自动清理
);
alter table public.account_trash enable row level security;
-- 不建任何 policy：匿名/普通用户一律不可读写，仅 service_role 与 security definer 函数可访问
create index if not exists idx_account_trash_purge on public.account_trash(purge_at) where purge_hold = false;

-- ---------- 2. 用户自助：把自己的账号移入回收站 ----------
-- 只标记 + 禁止登录，不删任何业务数据；返回计划清理时间。
create or replace function public.trash_my_account()
returns timestamptz
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_uid   uuid := auth.uid();
  v_name  text;
  v_acc   text;
  v_purge timestamptz;
begin
  if v_uid is null then raise exception '需要登录'; end if;

  -- 超级管理员不可删除：否则唯一 owner 进回收站后无人能恢复，30 天后 cron 会把 owner 一并物理删除
  if exists (select 1 from public.admins where user_id = v_uid and is_owner) then
    raise exception '超级管理员账号不能删除';
  end if;
  -- 已在回收站则不重置倒计时（避免管理员设的「不清理」被覆盖）
  if exists (select 1 from public.account_trash where user_id = v_uid) then
    raise exception '账号已在回收站';
  end if;

  select coalesce(p.username, p.username_lower, '') into v_name
    from public.profiles p where p.user_id = v_uid;
  -- 存真实账号名（user_metadata.account），不是 auth.users.email 里的伪邮箱
  select coalesce(u.raw_user_meta_data->>'account', u.email, '') into v_acc
    from auth.users u where u.id = v_uid;

  insert into public.account_trash(user_id, username, account, deleted_at, purge_at, purge_hold)
  values (v_uid, coalesce(v_name, ''), coalesce(v_acc, ''), now(), now() + interval '30 days', false)
  on conflict (user_id) do update
    set deleted_at = excluded.deleted_at,
        purge_at   = excluded.purge_at,
        purge_hold = false
  returning purge_at into v_purge;

  -- 踢掉现有会话 + 禁止再登录（管理员恢复时解禁）
  if to_regclass('auth.sessions') is not null then
    delete from auth.sessions where user_id = v_uid;
  end if;
  if to_regclass('auth.refresh_tokens') is not null then
    delete from auth.refresh_tokens where user_id = v_uid::text;
  end if;
  update auth.users set banned_until = '9999-12-31 00:00:00+00' where id = v_uid;

  return v_purge;
end;
$$;
revoke all on function public.trash_my_account() from public;
grant execute on function public.trash_my_account() to authenticated;

-- ---------- 3. 物理删除一个用户（业务数据 + 登录凭证）----------
-- 供清理函数与管理员「立即清理」调用；只允许 service_role。
create or replace function public.purge_trash_user(p_uid uuid)
returns boolean
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if p_uid is null then raise exception '缺少用户标识'; end if;

  delete from public.mua_bookings where user_id = p_uid;
  delete from public.mua_entries  where user_id = p_uid;
  delete from public.calendars    where user_id = p_uid;
  delete from public.backups      where user_id = p_uid;
  delete from public.parse_logs   where user_id = p_uid;
  delete from public.security_qa  where user_id = p_uid;
  delete from public.profiles     where user_id = p_uid;
  delete from public.admins       where user_id = p_uid;
  delete from public.account_trash where user_id = p_uid;

  if to_regclass('auth.sessions') is not null then
    delete from auth.sessions where user_id = p_uid;
  end if;
  if to_regclass('auth.refresh_tokens') is not null then
    delete from auth.refresh_tokens where user_id = p_uid::text;
  end if;
  if to_regclass('auth.identities') is not null then
    delete from auth.identities where user_id = p_uid;
  end if;
  if to_regclass('auth.mfa_factors') is not null then
    delete from auth.mfa_factors where user_id = p_uid;
  end if;
  delete from auth.users where id = p_uid;

  return true;
end;
$$;
-- 注意：Supabase 默认给 public schema 下新建函数授予 anon/authenticated 的 EXECUTE，
-- `revoke from public` 撤销不到它们，必须显式逐个 revoke，否则任何人凭前端明文 key
-- 就能直接 rpc 调本函数物理删除任意账号（2026-12-01 实测确认过漏洞）。
revoke all on function public.purge_trash_user(uuid) from public, anon, authenticated;
grant execute on function public.purge_trash_user(uuid) to service_role;

-- ---------- 4. 批量清理到期账号（pg_cron 定时调用）----------
create or replace function public.purge_expired_trash()
returns integer
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  r record;
  n integer := 0;
begin
  for r in
    select user_id from public.account_trash
     where purge_hold = false and purge_at <= now()
  loop
    -- 单个账号失败不能拖垮整批：否则 cron 每天卡在同一个账号，后面的永远清不掉
    begin
      perform public.purge_trash_user(r.user_id);
      n := n + 1;
    exception when others then
      raise warning '清理账号 % 失败：%', r.user_id, sqlerrm;
    end;
  end loop;
  return n;
end;
$$;
revoke all on function public.purge_expired_trash() from public, anon, authenticated;
grant execute on function public.purge_expired_trash() to service_role;

-- ---------- 5. 定时任务：每天北京时间 04:00 清理到期账号 ----------
-- pg_cron 的时区是 UTC，'0 20 * * *' = 北京时间次日 04:00
create extension if not exists pg_cron;

do $$
declare j record;
begin
  for j in select jobid from cron.job where jobname = 'purge-account-trash'
  loop
    perform cron.unschedule(j.jobid);
  end loop;
end $$;

select cron.schedule('purge-account-trash', '0 20 * * *', 'select public.purge_expired_trash();');

-- ---------- 5b. 下线旧的硬删函数（已由回收站取代）----------
drop function if exists public.delete_my_data();
drop function if exists public.delete_my_account();

-- ---------- 6. 权限收紧（原策略对匿名全开）----------
-- profiles：本人可读自己那条，管理员可读全部；其余人（含匿名）不可读
drop policy if exists profiles_read on public.profiles;
create policy profiles_read on public.profiles for select to public
  using (auth.uid() = user_id or public.is_tool_admin(auth.uid()));

-- tools：仅管理员可直读表（普通用户/匿名走 tool_open() 函数）
drop policy if exists tools_read on public.tools;
create policy tools_read on public.tools for select to authenticated
  using (public.is_tool_admin(auth.uid()));

-- ---------- 核对 ----------
select p.proname
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace
 where n.nspname = 'public'
   and p.proname in ('trash_my_account','purge_trash_user','purge_expired_trash')
 order by p.proname;

select tablename, policyname, cmd from pg_policies
 where tablename in ('profiles','tools') order by tablename, policyname;

select jobname, schedule, active from cron.job where jobname = 'purge-account-trash';

-- 安全核对：purge 类函数不能出现 anon/authenticated（应只有 postgres + service_role）
select p.proname, coalesce(array_to_string(p.proacl, ', '), 'DEFAULT') acl
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace
 where n.nspname = 'public' and p.proname in ('purge_trash_user','purge_expired_trash');
