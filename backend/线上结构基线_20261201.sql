-- ============================================================
-- 饼工具集 · 线上数据库结构基线（PUBLIC schema，自动导出）
-- 导出时间：2026-12-01（项目 mlscnlvzzwqbrnulgchr）
--
-- 用途：重建数据库 / 核对线上权限时的权威基线。
-- 特点：只含结构（表、约束、索引、函数、RLS、策略、授权、触发器、定时任务），
--       不含任何业务数据，不含任何密钥。
--
-- 与同目录其它 SQL 的关系：
--   `妆娘地图_建表SQL.sql` / `妆娘地图_RLS权限SQL.sql` 是最初版本，其中
--   tools_read 对匿名开放等条款已被后续「权限收紧」覆盖，**不要单独照它执行**。
--   重建请以本文件为准（本文件 = 线上现状）。
-- ============================================================

-- ---------- 1. 表结构 ----------
create table if not exists public.account_trash (
  user_id uuid not null,
  username text default ''::text not null,
  account text default ''::text not null,
  deleted_at timestamp with time zone default now() not null,
  purge_at timestamp with time zone not null,
  purge_hold boolean default false not null
);

create table if not exists public.admins (
  user_id uuid not null,
  username text,
  is_owner boolean default false not null,
  added_by uuid,
  created_at timestamp with time zone default now() not null
);

create table if not exists public.backups (
  id bigint not null,
  user_id uuid not null,
  data jsonb not null,
  created_at date default CURRENT_DATE not null
);

create table if not exists public.calendars (
  user_id uuid not null,
  data jsonb default '{}'::jsonb not null,
  hint text,
  updated_at timestamp with time zone default now() not null
);

create table if not exists public.mua_bookings (
  id uuid default gen_random_uuid() not null,
  entry_id uuid not null,
  user_id uuid not null,
  meet_time text default ''::text not null,
  place text default ''::text not null,
  role_name text default ''::text not null,
  note text default ''::text not null,
  created_at timestamp with time zone default now() not null,
  updated_at timestamp with time zone default now() not null
);

create table if not exists public.mua_entries (
  id uuid default gen_random_uuid() not null,
  user_id uuid not null,
  name text not null,
  area text default ''::text not null,
  px real not null,
  py real not null,
  created_at timestamp with time zone default now() not null,
  updated_at timestamp with time zone default now() not null,
  lng numeric(10,7),
  lat numeric(10,7),
  addr text
);

create table if not exists public.parse_logs (
  id uuid default gen_random_uuid() not null,
  user_id uuid not null,
  account text,
  username text,
  kind text default 'free'::text not null,
  raw text default ''::text not null,
  process jsonb default '[]'::jsonb not null,
  result jsonb default '{}'::jsonb not null,
  applied boolean default false not null,
  ai_input text default ''::text not null,
  ai_output text default ''::text not null,
  created_at timestamp with time zone default now() not null,
  prompt_tokens integer default 0 not null,
  completion_tokens integer default 0 not null,
  total_tokens integer default 0 not null,
  ai_model text default ''::text not null
);

create table if not exists public.profiles (
  user_id uuid not null,
  username text not null,
  username_lower text,
  updated_at timestamp with time zone default now() not null
);

create table if not exists public.security_qa (
  user_id uuid not null,
  account text not null,
  question text not null,
  answer_hash text not null,
  fail_count integer default 0 not null,
  locked_until timestamp with time zone,
  updated_at timestamp with time zone default now() not null
);

create table if not exists public.tools (
  tool_id text not null,
  name text not null,
  enabled_for_all boolean default false not null,
  updated_at timestamp with time zone default now() not null
);

-- ---------- 2. 主键 / 唯一 / 外键 / 检查约束 ----------
alter table public.account_trash add constraint account_trash_pkey PRIMARY KEY (user_id);  -- 仅在新建时执行
alter table public.admins add constraint admins_pkey PRIMARY KEY (user_id);  -- 仅在新建时执行
alter table public.backups add constraint backups_user_id_created_at_key UNIQUE (user_id, created_at);  -- 仅在新建时执行
alter table public.backups add constraint backups_pkey PRIMARY KEY (id);  -- 仅在新建时执行
alter table public.backups add constraint backups_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE;  -- 仅在新建时执行
alter table public.calendars add constraint calendars_pkey PRIMARY KEY (user_id);  -- 仅在新建时执行
alter table public.calendars add constraint calendars_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE;  -- 仅在新建时执行
alter table public.mua_bookings add constraint mua_bookings_pkey PRIMARY KEY (id);  -- 仅在新建时执行
alter table public.mua_bookings add constraint mua_bookings_entry_id_fkey FOREIGN KEY (entry_id) REFERENCES mua_entries(id) ON DELETE CASCADE;  -- 仅在新建时执行
alter table public.mua_entries add constraint mua_entries_pkey PRIMARY KEY (id);  -- 仅在新建时执行
alter table public.parse_logs add constraint parse_logs_pkey PRIMARY KEY (id);  -- 仅在新建时执行
alter table public.profiles add constraint profiles_pkey PRIMARY KEY (user_id);  -- 仅在新建时执行
alter table public.profiles add constraint profiles_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE;  -- 仅在新建时执行
alter table public.security_qa add constraint security_qa_pkey PRIMARY KEY (user_id);  -- 仅在新建时执行
alter table public.security_qa add constraint security_qa_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE;  -- 仅在新建时执行
alter table public.tools add constraint tools_pkey PRIMARY KEY (tool_id);  -- 仅在新建时执行

-- ---------- 3. 普通索引（不含约束自带） ----------
CREATE INDEX idx_account_trash_purge ON public.account_trash USING btree (purge_at) WHERE (purge_hold = false);
CREATE INDEX admins_is_owner_idx ON public.admins USING btree (is_owner);
CREATE INDEX idx_mua_bookings_entry ON public.mua_bookings USING btree (entry_id);
CREATE INDEX idx_mua_bookings_user ON public.mua_bookings USING btree (user_id);
CREATE INDEX idx_mua_entries_user ON public.mua_entries USING btree (user_id);
CREATE INDEX parse_logs_created_at_idx ON public.parse_logs USING btree (created_at DESC);
CREATE INDEX parse_logs_kind_created_idx ON public.parse_logs USING btree (kind, created_at DESC);
CREATE INDEX parse_logs_user_id_idx ON public.parse_logs USING btree (user_id);
CREATE UNIQUE INDEX profiles_username_lower_uidx ON public.profiles USING btree (username_lower);
CREATE UNIQUE INDEX security_qa_account_uidx ON public.security_qa USING btree (account);

-- ---------- 4. 函数（完整定义，含 security definer / search_path） ----------
-- 注意：mua_user_list() 只有线上有，早期 SQL 文件从未收录，重建时缺它会导致管理员筛选不可用。

-- handle_new_user()
CREATE OR REPLACE FUNCTION public.handle_new_user()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare uname text;
begin
  uname := coalesce(nullif(new.raw_user_meta_data->>'username',''), nullif(new.raw_user_meta_data->>'display_name',''));
  if uname is not null and uname <> '' then
    insert into public.profiles(user_id, username) values (new.id, uname);
  end if;
  return new;
end $function$
;

-- is_tool_admin(uid uuid)
CREATE OR REPLACE FUNCTION public.is_tool_admin(uid uuid)
 RETURNS boolean
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  select exists(select 1 from admins where admins.user_id = uid);
$function$
;

-- is_tool_owner(uid uuid)
CREATE OR REPLACE FUNCTION public.is_tool_owner(uid uuid)
 RETURNS boolean
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  select exists(select 1 from admins where admins.user_id = uid and admins.is_owner = true);
$function$
;

-- mua_user_list()
CREATE OR REPLACE FUNCTION public.mua_user_list()
 RETURNS TABLE(user_id uuid, username text, is_admin boolean)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
#variable_conflict use_column
begin
  if not exists(select 1 from admins a where a.user_id = auth.uid()) then
    raise exception '需要管理员权限';
  end if;
  return query
    select e.user_id,
           coalesce(p.username, p.username_lower, '')::text,
           exists(select 1 from admins a2 where a2.user_id = e.user_id)
    from (select distinct m.user_id from mua_entries m) e
    left join profiles p on p.user_id = e.user_id
    order by e.user_id;
end;
$function$
;

-- purge_expired_trash()
CREATE OR REPLACE FUNCTION public.purge_expired_trash()
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  r record;
  n integer := 0;
begin
  for r in
    select user_id from public.account_trash
     where purge_hold = false and purge_at <= now()
  loop
    perform public.purge_trash_user(r.user_id);
    n := n + 1;
  end loop;
  return n;
end;
$function$
;

-- purge_trash_user(p_uid uuid)
CREATE OR REPLACE FUNCTION public.purge_trash_user(p_uid uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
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
$function$
;

-- rls_auto_enable()
CREATE OR REPLACE FUNCTION public.rls_auto_enable()
 RETURNS event_trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog'
AS $function$
DECLARE
  cmd record;
  tbl name;
BEGIN
  FOR cmd IN
    SELECT *
    FROM pg_event_trigger_ddl_commands()
    WHERE command_tag IN ('CREATE TABLE', 'CREATE TABLE AS', 'SELECT INTO')
      AND object_type IN ('table','partitioned table')
  LOOP
     IF cmd.schema_name IS NOT NULL AND cmd.schema_name IN ('public') AND cmd.schema_name NOT IN ('pg_catalog','information_schema') AND cmd.schema_name NOT LIKE 'pg_toast%' AND cmd.schema_name NOT LIKE 'pg_temp%' THEN
      BEGIN
        SELECT c.relname INTO tbl FROM pg_catalog.pg_class c WHERE c.oid = cmd.objid;
        EXECUTE format('alter table if exists %I.%I enable row level security', cmd.schema_name, tbl);
        RAISE LOG 'rls_auto_enable: enabled RLS on %', cmd.object_identity;
      EXCEPTION
        WHEN OTHERS THEN
          RAISE LOG 'rls_auto_enable: failed to enable RLS on %', cmd.object_identity;
      END;
     ELSE
        RAISE LOG 'rls_auto_enable: skip % (either system schema or not in enforced list: %.)', cmd.object_identity, cmd.schema_name;
     END IF;
  END LOOP;
END;
$function$
;

-- tool_open(p_tool_id text)
CREATE OR REPLACE FUNCTION public.tool_open(p_tool_id text)
 RETURNS boolean
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  select coalesce((select t.enabled_for_all from public.tools t where t.tool_id = p_tool_id), false)
     or public.is_tool_admin(auth.uid());
$function$
;

-- trash_my_account()
CREATE OR REPLACE FUNCTION public.trash_my_account()
 RETURNS timestamp with time zone
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  v_uid   uuid := auth.uid();
  v_name  text;
  v_acc   text;
  v_purge timestamptz;
begin
  if v_uid is null then raise exception '需要登录'; end if;

  select coalesce(p.username, p.username_lower, '') into v_name
    from public.profiles p where p.user_id = v_uid;
  select coalesce(u.email, '') into v_acc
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
$function$
;

-- username_exists(p_name_lower text, p_self uuid)
CREATE OR REPLACE FUNCTION public.username_exists(p_name_lower text, p_self uuid DEFAULT NULL::uuid)
 RETURNS boolean
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  select exists(
    select 1 from public.profiles p
    where p.username_lower = p_name_lower
      and (p_self is null or p.user_id <> p_self)
  );
$function$
;

-- ---------- 5. 行级安全（RLS） ----------
alter table public.account_trash enable row level security;
alter table public.admins enable row level security;
alter table public.backups enable row level security;
alter table public.calendars enable row level security;
alter table public.mua_bookings enable row level security;
alter table public.mua_entries enable row level security;
alter table public.parse_logs enable row level security;
alter table public.profiles enable row level security;
alter table public.security_qa enable row level security;
alter table public.tools enable row level security;

-- ---------- 6. RLS 策略 ----------
create policy backups_delete on public.backups for delete to public using ((auth.uid() = user_id));
create policy backups_insert on public.backups for insert to public with check ((auth.uid() = user_id));
create policy backups_select on public.backups for select to public using ((auth.uid() = user_id));
create policy own_delete on public.calendars for delete to public using ((auth.uid() = user_id));
create policy own_insert on public.calendars for insert to public with check ((auth.uid() = user_id));
create policy own_select on public.calendars for select to public using ((auth.uid() = user_id));
create policy own_update on public.calendars for update to public using ((auth.uid() = user_id)) with check ((auth.uid() = user_id));
create policy mua_bookings_delete on public.mua_bookings for delete to authenticated using (((user_id = auth.uid()) OR is_tool_admin(auth.uid())));
create policy mua_bookings_insert on public.mua_bookings for insert to authenticated with check (((user_id = auth.uid()) AND (EXISTS ( SELECT 1
   FROM mua_entries e
  WHERE ((e.id = mua_bookings.entry_id) AND ((e.user_id = auth.uid()) OR is_tool_admin(auth.uid())))))));
create policy mua_bookings_read on public.mua_bookings for select to authenticated using (((user_id = auth.uid()) OR is_tool_admin(auth.uid())));
create policy mua_bookings_update on public.mua_bookings for update to authenticated using (((user_id = auth.uid()) OR is_tool_admin(auth.uid()))) with check (((user_id = auth.uid()) OR is_tool_admin(auth.uid())));
create policy mua_entries_delete on public.mua_entries for delete to authenticated using (((user_id = auth.uid()) OR is_tool_admin(auth.uid())));
create policy mua_entries_insert on public.mua_entries for insert to authenticated with check ((user_id = auth.uid()));
create policy mua_entries_read on public.mua_entries for select to authenticated using (((user_id = auth.uid()) OR is_tool_admin(auth.uid())));
create policy mua_entries_update on public.mua_entries for update to authenticated using (((user_id = auth.uid()) OR is_tool_admin(auth.uid()))) with check (((user_id = auth.uid()) OR is_tool_admin(auth.uid())));
create policy profiles_insert on public.profiles for insert to public with check ((auth.uid() = user_id));
create policy profiles_read on public.profiles for select to public using (((auth.uid() = user_id) OR is_tool_admin(auth.uid())));
create policy profiles_update on public.profiles for update to public using ((auth.uid() = user_id));
create policy tools_admin_update on public.tools for update to authenticated using (is_tool_admin(auth.uid())) with check (is_tool_admin(auth.uid()));
create policy tools_read on public.tools for select to authenticated using (is_tool_admin(auth.uid()));

-- ---------- 7. 表授权 ----------
-- 说明：Supabase 默认对 anon / authenticated 授予表级全量权限，真正拦截靠第 5/6 节的 RLS。
--       这里照实记录线上现状，不要因为看到 grant 就以为匿名能读——RLS 无对应 policy 即拒绝。
grant delete, insert, references, select, trigger, truncate, update on public.account_trash to anon;
grant delete, insert, references, select, trigger, truncate, update on public.account_trash to authenticated;
grant delete, insert, references, select, trigger, truncate, update on public.account_trash to service_role;
grant delete, insert, references, select, trigger, truncate, update on public.admins to anon;
grant delete, insert, references, select, trigger, truncate, update on public.admins to authenticated;
grant delete, insert, references, select, trigger, truncate, update on public.admins to service_role;
grant delete, insert, references, select, trigger, truncate, update on public.backups to anon;
grant delete, insert, references, select, trigger, truncate, update on public.backups to authenticated;
grant delete, insert, references, select, trigger, truncate, update on public.backups to service_role;
grant delete, insert, references, select, trigger, truncate, update on public.calendars to anon;
grant delete, insert, references, select, trigger, truncate, update on public.calendars to authenticated;
grant delete, insert, references, select, trigger, truncate, update on public.calendars to service_role;
grant delete, insert, references, select, trigger, truncate, update on public.mua_bookings to anon;
grant delete, insert, references, select, trigger, truncate, update on public.mua_bookings to authenticated;
grant delete, insert, references, select, trigger, truncate, update on public.mua_bookings to service_role;
grant delete, insert, references, select, trigger, truncate, update on public.mua_entries to anon;
grant delete, insert, references, select, trigger, truncate, update on public.mua_entries to authenticated;
grant delete, insert, references, select, trigger, truncate, update on public.mua_entries to service_role;
grant delete, insert, references, select, trigger, truncate, update on public.parse_logs to anon;
grant delete, insert, references, select, trigger, truncate, update on public.parse_logs to authenticated;
grant delete, insert, references, select, trigger, truncate, update on public.parse_logs to service_role;
grant delete, insert, references, select, trigger, truncate, update on public.profiles to anon;
grant delete, insert, references, select, trigger, truncate, update on public.profiles to authenticated;
grant delete, insert, references, select, trigger, truncate, update on public.profiles to service_role;
grant delete, insert, references, select, trigger, truncate, update on public.security_qa to anon;
grant delete, insert, references, select, trigger, truncate, update on public.security_qa to authenticated;
grant delete, insert, references, select, trigger, truncate, update on public.security_qa to service_role;
grant delete, insert, references, select, trigger, truncate, update on public.tools to anon;
grant delete, insert, references, select, trigger, truncate, update on public.tools to authenticated;
grant delete, insert, references, select, trigger, truncate, update on public.tools to service_role;

-- ---------- 8. 函数执行授权（anon / authenticated） ----------
-- handle_new_user: anon=yes, authenticated=yes
grant execute on function public.handle_new_user() to anon;
-- is_tool_admin: anon=yes, authenticated=yes
grant execute on function public.is_tool_admin(uid uuid) to anon;
-- is_tool_owner: anon=yes, authenticated=yes
grant execute on function public.is_tool_owner(uid uuid) to anon;
-- mua_user_list: anon=yes, authenticated=yes
grant execute on function public.mua_user_list() to anon;
-- purge_expired_trash: anon=yes, authenticated=yes
grant execute on function public.purge_expired_trash() to anon;
-- purge_trash_user: anon=yes, authenticated=yes
grant execute on function public.purge_trash_user(p_uid uuid) to anon;
-- rls_auto_enable: anon=yes, authenticated=yes
grant execute on function public.rls_auto_enable() to anon;
-- tool_open: anon=yes, authenticated=yes
grant execute on function public.tool_open(p_tool_id text) to anon;
-- trash_my_account: anon=yes, authenticated=yes
grant execute on function public.trash_my_account() to anon;
-- username_exists: anon=yes, authenticated=yes
grant execute on function public.username_exists(p_name_lower text, p_self uuid) to anon;

-- ---------- 9. 触发器 ----------
-- （无）

-- ---------- 10. pg_cron 定时任务 ----------
-- purge-account-trash  (0 20 * * *)
-- select public.purge_expired_trash();

-- ============================================================
-- 文件结束
-- ============================================================