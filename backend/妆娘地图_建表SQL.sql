-- 工具集：妆娘地图 + 工具开关
-- 执行方式：用 pooler IPv4 端点直连（见交接文档第十节）
-- 所有表开启 RLS 且不建 policy：前端只能用 publishable key 访问不到，一切读写经 mua-api 云函数（service_role）。

-- 1. 工具开关：控制哪个工具对非管理员开放
create table if not exists tools (
  tool_id text primary key,
  name text not null,
  enabled_for_all boolean not null default false,
  updated_at timestamptz not null default now()
);
alter table tools enable row level security;

-- 三行与生产一致（2026-12-29 实读核对）。note 的 enabled_for_all 虽是 true，但笔记仍属
-- 「开发中功能」：前端 DEV_TOOLS 分支先拦掉公共性判定，普通用户看不到入口。要放开笔记改前端闸，别靠改这个字段。
insert into tools (tool_id, name, enabled_for_all) values
  ('calendar', '画饼日历', true),
  ('mua', '妆娘地图', true),
  ('note', '笔记', true)
on conflict (tool_id) do nothing;

-- 2. 妆娘点位：一个妆娘一个点，名字/区域/坐标都只有创建者和管理员可见
create table if not exists mua_entries (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null,
  name text not null,
  area text not null default '',
  px real not null,               -- 旧：静态底图上的横向百分比 0~100（2026-12-01 起转为兼容字段，在线地图不再使用）
  py real not null,               -- 旧：静态底图上的纵向百分比 0~100
  lng numeric(10,7),              -- 2026-12-01 新增：经度，GCJ-02（高德/腾讯坐标系），在线地图点位用
  lat numeric(10,7),              -- 2026-12-01 新增：纬度，GCJ-02
  addr text not null default '',  -- 2026-12-01 新增：高德地址（完整门牌地址，逆地理编码/POI 搜索自动带出）
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table mua_entries enable row level security;
create index if not exists idx_mua_entries_user on mua_entries(user_id);

-- 3. 约妆信息：挂在妆娘下面，字段=时间/地点/角色/备注；只有创建者和管理员可见
create table if not exists mua_bookings (
  id uuid primary key default gen_random_uuid(),
  entry_id uuid not null references mua_entries(id) on delete cascade,
  user_id uuid not null,
  meet_time text not null default '',
  place text not null default '',
  role_name text not null default '',
  note text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table mua_bookings enable row level security;
create index if not exists idx_mua_bookings_entry on mua_bookings(entry_id);
create index if not exists idx_mua_bookings_user on mua_bookings(user_id);

-- 4. 2026-12-01 增量：在线地图坐标列（已在线上执行，幂等，可重复跑）
--    背景：妆娘地图计划从「官方静态底图 + px/py 百分比」改为「在线底图 + 真实经纬度」。
--    坐标系统一用 GCJ-02（高德/腾讯），入库前由前端从 WGS84 转换，不要存 WGS84 原值。
alter table mua_entries add column if not exists lng numeric(10,7);
alter table mua_entries add column if not exists lat numeric(10,7);

-- 5. 2026-12-01 增量：高德地址列（已在线上执行，幂等，可重复跑）
--    背景：搜索与地址改用高德在线服务，addr 存完整门牌地址，area 存所属区（均自动带出，可手改）。
alter table mua_entries add column if not exists addr text not null default '';

-- 核对
select tool_id, name, enabled_for_all from tools order by tool_id;

-- 6. 2026-12-01 23:2x 增量：妆娘备注（跟条目走，创建者/管理员可写）与个人星标（每人各自收藏，互不可见）
alter table mua_entries add column if not exists note text not null default '';

create table if not exists mua_stars (
  user_id uuid not null,
  entry_id uuid not null references mua_entries(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (user_id, entry_id)
);
alter table mua_stars enable row level security;
-- 只认本人：管理员也只看自己标的星，别人看不到你标了谁（用户拍板「个人收藏」）
drop policy if exists mua_stars_read on mua_stars;
create policy mua_stars_read on mua_stars for select using (user_id = auth.uid());
drop policy if exists mua_stars_insert on mua_stars;
create policy mua_stars_insert on mua_stars for insert with check (user_id = auth.uid());
drop policy if exists mua_stars_delete on mua_stars;
create policy mua_stars_delete on mua_stars for delete using (user_id = auth.uid());
create index if not exists idx_mua_stars_entry on mua_stars(entry_id);

-- 核对
select column_name from information_schema.columns where table_schema='public' and table_name='mua_entries' and column_name='note';
select tablename, policyname from pg_policies where tablename='mua_stars' order by policyname;

-- 7. 2026-12-02 增量：标记种类
--    每个标记归属一个种类（文本，跟条目走云端）；种类选项表是每人一套，RLS 只认本人。
--    内置四种由前端首次进入时幂等初始化，之后可改名/改色/删除（用户拍板「都能删改」）。
--    删除种类时标记上的 kind 文本保留，不丢数据（前端会提示引用数）。
alter table mua_entries add column if not exists kind text not null default '';

create table if not exists mua_kinds (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null,
  name text not null,
  color text not null default '#6366f1',
  sort int not null default 0,
  created_at timestamptz not null default now(),
  unique (user_id, name)
);
alter table mua_kinds enable row level security;
-- 个人种类：只认本人，管理员也看不到别人的种类表（与 mua_stars 相同口径）
drop policy if exists mua_kinds_read on mua_kinds;
create policy mua_kinds_read on mua_kinds for select to authenticated using (user_id = auth.uid());
drop policy if exists mua_kinds_insert on mua_kinds;
create policy mua_kinds_insert on mua_kinds for insert to authenticated with check (user_id = auth.uid());
drop policy if exists mua_kinds_update on mua_kinds;
create policy mua_kinds_update on mua_kinds for update to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());
drop policy if exists mua_kinds_delete on mua_kinds;
create policy mua_kinds_delete on mua_kinds for delete to authenticated using (user_id = auth.uid());
create index if not exists idx_mua_kinds_user on mua_kinds(user_id);

-- 核对
select column_name from information_schema.columns where table_schema='public' and table_name='mua_entries' and column_name='kind';
select tablename, policyname from pg_policies where tablename='mua_kinds' order by policyname;
