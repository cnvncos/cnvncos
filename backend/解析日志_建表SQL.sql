-- ============================================================
-- 解析日志功能 · 建表 SQL
-- 用途：在 Supabase 控制台 → SQL Editor → New query 粘贴全部执行
-- 项目：mlscnlvzzwqbrnulgchr
-- ============================================================

-- 1. 日志表
create table if not exists public.parse_logs (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null,
  account text,
  username text,
  kind text not null default 'free',      -- free 自由输入 / readable 可读清单 / json 备份
  raw text not null default '',            -- 用户提交的原文（最多 3 万字符）
  process jsonb not null default '[]'::jsonb, -- 识别过程：逐行判定明细
  result jsonb not null default '{}'::jsonb,  -- 最终转化：条数汇总 + 明细
  applied boolean not null default false, -- 用户是否确认应用了这次解析
  ai_input text not null default '',       -- 预留：将来接大模型时的输入
  ai_output text not null default '',      -- 预留：将来接大模型时的输出
  created_at timestamptz not null default now()
);

-- 2. 索引（按时间倒序分页 + 按用户过滤）
create index if not exists parse_logs_created_at_idx on public.parse_logs (created_at desc);
create index if not exists parse_logs_user_id_idx on public.parse_logs (user_id);

-- 3. 开启 RLS，但不建任何 policy
--    → 前端拿 publishable key 无法直接读写此表，所有访问必须经 parse-log 函数（service_role）
alter table public.parse_logs enable row level security;
-- 故意不建 policy：anon / authenticated 角色都没有直接权限，安全性由 Edge Function 保证

-- 4. 授权 service_role 完整权限（Edge Function 用它绕过 RLS）
grant all on public.parse_logs to service_role;

-- ============================================================
-- 管理员表：存 user_id（不可变，改用户名不掉权限）
-- is_owner=true 的是超级管理员，只有 owner 能增删其他管理员；owner 不可被删
-- ============================================================
create table if not exists public.admins (
  user_id uuid primary key,
  username text,                 -- 冗余记录，方便查看（按 user_id 判定，名字可改不影响权限）
  is_owner boolean not null default false,
  added_by uuid,
  created_at timestamptz not null default now()
);

create index if not exists admins_is_owner_idx on public.admins (is_owner);

alter table public.admins enable row level security;
-- 同样不建 policy：前端无法直连，一切经 parse-log 函数
grant all on public.admins to service_role;

-- 5. 初始化超级管理员（把 VN 这个账号设为 owner）
--    user_id 从 profiles 按用户名查出，所以你就算改过用户名也能找到（只要 profiles 里有记录）
--    用户名大小写不敏感：lower() 包一层，库里存 VN 或 vn 都能命中
--    执行后可用下面这条核对是否插入成功：select * from public.admins;
insert into public.admins (user_id, username, is_owner, added_by)
select p.user_id, p.username_lower, true, null
from public.profiles p
where lower(p.username_lower) = 'vn'
on conflict (user_id) do update set is_owner = true;

-- ============================================================
-- 执行完上面部分后，再去 Edge Functions 部署 parse-log（见 解析日志_部署说明.md）
-- 注意：两张表无 RLS policy 是刻意设计，与 security_qa 表同样的模式。
-- 如果将来 owner 换人：把新账号 user_id 的 is_owner 设为 true、旧的设为 false 即可。
-- ============================================================
