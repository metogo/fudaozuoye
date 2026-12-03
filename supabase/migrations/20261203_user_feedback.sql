-- ============================================================================
-- 增量迁移：产品反馈与家长回访表 (user_feedback)
-- 隐私原则：
--   1. 家长手机号仅存储在 user_feedback.parent_phone，绝不写入百度统计或 funnel_events
--   2. 严格开启 RLS 并回收 anon/authenticated 权限，仅服务端 service_role 可读写
--   3. 领券资格按已登录微信账号 (user_id) 标记一次，留不留手机号均可提交与领券
-- 执行方式：在 Supabase Dashboard -> SQL Editor 直接全文执行
-- ============================================================================

create table if not exists public.user_feedback (
  id uuid primary key default gen_random_uuid(),
  user_id uuid references public.users(id) on delete set null,
  source text not null default 'profile'
    check (source in ('profile', 'sheet_check', 'paywall', 'notebook', 'other')),
  experience text not null
    check (experience in ('smooth', 'slightly_stuck', 'not_completed')),
  issue_category text not null,
  detail text not null default '',
  willing_follow_up boolean not null default false,
  parent_phone text,
  coupon_eligible boolean not null default true,
  ab_variant text not null default 'pay',
  user_agent text,
  client_ip inet,
  created_at timestamptz not null default now()
);

create index if not exists idx_user_feedback_created
  on public.user_feedback (created_at desc);

create index if not exists idx_user_feedback_source_created
  on public.user_feedback (source, created_at desc);

create index if not exists idx_user_feedback_user_created
  on public.user_feedback (user_id, created_at desc)
  where user_id is not null;

create index if not exists idx_user_feedback_follow_up
  on public.user_feedback (willing_follow_up, created_at desc)
  where willing_follow_up = true;

alter table public.user_feedback enable row level security;
revoke all on table public.user_feedback from public, anon, authenticated;
grant all on table public.user_feedback to service_role;
