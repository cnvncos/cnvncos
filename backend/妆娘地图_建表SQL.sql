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

insert into tools (tool_id, name, enabled_for_all) values
  ('calendar', '画饼日历', true),
  ('mua', '妆娘地图', true)
on conflict (tool_id) do nothing;

-- 2. 妆娘点位：一个妆娘一个点，名字/区域/坐标都只有创建者和管理员可见
create table if not exists mua_entries (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null,
  name text not null,
  area text not null default '',
  px real not null,               -- 示意图上的横向百分比 0~100
  py real not null,               -- 示意图上的纵向百分比 0~100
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

-- 核对
select tool_id, name, enabled_for_all from tools order by tool_id;
