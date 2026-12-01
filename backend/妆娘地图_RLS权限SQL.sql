-- 妆娘地图：用 PostgreSQL RLS 在数据库层做权限判定（替代云函数）
-- 判定在后端（数据库），前端只凭 JWT 直连表；admins 名单不外泄。
--
-- ⚠️ 历史版本说明（2026-12-01 补）：
--    本文件是「最初版本」。其中 tools / profiles 的策略（如 tools_read 对匿名开放）
--    已在 2026-12-01 的《权限收紧_账号删除SQL.sql》里被收紧为「仅管理员」，
--    并被《回收站_账号软删除SQL.sql》进一步扩展。
--    单独照本文件执行会让权限退回旧状态（匿名可读 tools）。
--    重建数据库请以《线上结构基线_20261201.sql》为准（该文件 = 线上现状），
--    或严格按 backend/执行顺序说明.md 的顺序执行。

-- 1. security definer 函数：判断当前用户是否管理员（绕过 RLS 读 admins，但不把表暴露给前端）
create or replace function public.is_tool_admin(uid uuid)
returns boolean language sql security definer set search_path = public, pg_temp as $$
  select exists(select 1 from admins where admins.user_id = uid);
$$;

create or replace function public.is_tool_owner(uid uuid)
returns boolean language sql security definer set search_path = public, pg_temp as $$
  select exists(select 1 from admins where admins.user_id = uid and admins.is_owner = true);
$$;

-- 前端只能调用 is_tool_admin(auth.uid())，不能直接 select admins
revoke all on function public.is_tool_admin(uuid) from public;
grant execute on function public.is_tool_admin(uuid) to anon, authenticated;
revoke all on function public.is_tool_owner(uuid) from public;
grant execute on function public.is_tool_owner(uuid) to anon, authenticated;

-- 2. tools 表：所有人可读；仅管理员可改
drop policy if exists tools_read on tools;
create policy tools_read on tools for select to anon, authenticated using (true);
drop policy if exists tools_admin_update on tools;
create policy tools_admin_update on tools for update to authenticated
  using (public.is_tool_admin(auth.uid())) with check (public.is_tool_admin(auth.uid()));

-- 3. mua_entries：创建者本人或管理员可读；只能创建自己的；只能改删自己的（管理员可改删全部）
drop policy if exists mua_entries_read on mua_entries;
create policy mua_entries_read on mua_entries for select to authenticated
  using (user_id = auth.uid() or public.is_tool_admin(auth.uid()));
drop policy if exists mua_entries_insert on mua_entries;
create policy mua_entries_insert on mua_entries for insert to authenticated
  with check (user_id = auth.uid());
drop policy if exists mua_entries_update on mua_entries;
create policy mua_entries_update on mua_entries for update to authenticated
  using (user_id = auth.uid() or public.is_tool_admin(auth.uid()))
  with check (user_id = auth.uid() or public.is_tool_admin(auth.uid()));
drop policy if exists mua_entries_delete on mua_entries;
create policy mua_entries_delete on mua_entries for delete to authenticated
  using (user_id = auth.uid() or public.is_tool_admin(auth.uid()));

-- 4. mua_bookings：同上。用 exists 关联可见的妆娘点位
drop policy if exists mua_bookings_read on mua_bookings;
create policy mua_bookings_read on mua_bookings for select to authenticated
  using (user_id = auth.uid() or public.is_tool_admin(auth.uid()));
drop policy if exists mua_bookings_insert on mua_bookings;
create policy mua_bookings_insert on mua_bookings for insert to authenticated
  with check (user_id = auth.uid() and exists(
    select 1 from mua_entries e where e.id = entry_id and (e.user_id = auth.uid() or public.is_tool_admin(auth.uid()))
  ));
drop policy if exists mua_bookings_update on mua_bookings;
create policy mua_bookings_update on mua_bookings for update to authenticated
  using (user_id = auth.uid() or public.is_tool_admin(auth.uid()))
  with check (user_id = auth.uid() or public.is_tool_admin(auth.uid()));
drop policy if exists mua_bookings_delete on mua_bookings;
create policy mua_bookings_delete on mua_bookings for delete to authenticated
  using (user_id = auth.uid() or public.is_tool_admin(auth.uid()));

-- 核对
select schemaname,tablename,policyname from pg_policies where tablename in ('tools','mua_entries','mua_bookings') order by tablename,policyname;
