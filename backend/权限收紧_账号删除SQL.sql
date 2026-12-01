-- ============================================================
-- 权限收紧 + 账号自助删除（2026-12-01）
-- 背景：profiles / tools 原来对匿名开放全表读（policy using(true)），
--       任何访客可枚举全部账号的用户名与 user_id。本次收紧为最小可见，
--       前端读取改走 security definer 函数，只返回结论不返回明细。
-- 依赖：妆娘地图_RLS权限SQL.sql 中的 is_tool_admin / is_tool_owner。
-- 全部语句幂等，可重复执行。
-- ============================================================

-- 1. profiles：本人可读自己那条，管理员可读全部；其余人（含匿名）不可读
drop policy if exists profiles_read on profiles;
create policy profiles_read on profiles for select to public
  using (auth.uid() = user_id or public.is_tool_admin(auth.uid()));

-- 2. tools：仅管理员可直读表（普通用户/匿名一律走 tool_open() 函数）
drop policy if exists tools_read on tools;
create policy tools_read on tools for select to authenticated
  using (public.is_tool_admin(auth.uid()));

-- 3. 工具是否可用：匿名/普通用户唯一入口。只返回布尔，不暴露表内容
create or replace function public.tool_open(p_tool_id text)
returns boolean language sql security definer set search_path = public, pg_temp as $$
  select coalesce((select t.enabled_for_all from public.tools t where t.tool_id = p_tool_id), false)
     or public.is_tool_admin(auth.uid());
$$;
revoke all on function public.tool_open(text) from public;
grant execute on function public.tool_open(text) to anon, authenticated;

-- 4. 用户名占用查询（注册/改名查重）。只返回是否被占用，不泄露占用者是谁
create or replace function public.username_exists(p_name_lower text, p_self uuid default null)
returns boolean language sql security definer set search_path = public, pg_temp as $$
  select exists(
    select 1 from public.profiles p
    where p.username_lower = p_name_lower
      and (p_self is null or p.user_id <> p_self)
  );
$$;
revoke all on function public.username_exists(text,uuid) from public;
grant execute on function public.username_exists(text,uuid) to anon, authenticated;

-- 5. 删除我的云端数据（第一步：只删业务数据，保留账号可再登录）
--    parse_logs 在 RLS 下无任何策略（默认全拒），必须走本函数以表属主身份清理。
create or replace function public.delete_my_data()
returns void language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if auth.uid() is null then raise exception '需要登录'; end if;
  delete from public.mua_bookings where user_id = auth.uid();
  delete from public.mua_entries   where user_id = auth.uid();
  delete from public.calendars     where user_id = auth.uid();
  delete from public.backups       where user_id = auth.uid();
  delete from public.parse_logs    where user_id = auth.uid();
  delete from public.profiles      where user_id = auth.uid();
end;
$$;
revoke all on function public.delete_my_data() from public;
grant execute on function public.delete_my_data() to authenticated;

-- 6. 连账号一起删（PIPL 删除权；auth.users 与业务表之间无外键级联，须先手工清业务数据）
create or replace function public.delete_my_account()
returns void language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if auth.uid() is null then raise exception '需要登录'; end if;
  -- 先清业务数据（防止只删账号留下孤儿数据）
  delete from public.mua_bookings where user_id = auth.uid();
  delete from public.mua_entries   where user_id = auth.uid();
  delete from public.calendars     where user_id = auth.uid();
  delete from public.backups       where user_id = auth.uid();
  delete from public.parse_logs    where user_id = auth.uid();
  delete from public.profiles      where user_id = auth.uid();
  -- 会话与凭据（部分表随 Supabase 版本存在，逐个判断）
  if to_regclass('auth.sessions') is not null then
    delete from auth.sessions where user_id = auth.uid();
  end if;
  if to_regclass('auth.refresh_tokens') is not null then
    delete from auth.refresh_tokens where user_id = auth.uid();
  end if;
  if to_regclass('auth.identities') is not null then
    delete from auth.identities where user_id = auth.uid();
  end if;
  if to_regclass('auth.mfa_factors') is not null then
    delete from auth.mfa_factors where user_id = auth.uid();
  end if;
  delete from auth.users where id = auth.uid();
end;
$$;
revoke all on function public.delete_my_account() from public;
grant execute on function public.delete_my_account() to authenticated;

-- ============ 核对 ============
select proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace
 where n.nspname = 'public'
   and proname in ('tool_open','username_exists','delete_my_data','delete_my_account')
 order by proname;

select tablename, policyname, cmd, qual from pg_policies
 where tablename in ('profiles','tools') order by tablename, policyname;
