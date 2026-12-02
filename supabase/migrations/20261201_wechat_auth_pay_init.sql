-- ============================================================================
-- 辅导作业 + 错题本：微信快捷登录与微信支付 (JSAPI v3) 核心表结构与事务 RPC
-- 适用数据库：Supabase (PostgreSQL 15+)
-- 执行方式：在 Supabase Dashboard -> SQL Editor 中直接运行本脚本
-- 设计原则：
--   1. 金额统一使用整数分 (BIGINT)，杜绝浮点精度问题
--   2. 用户 / 会话 / 商品 / 订单 / 回调日志 / 退款 / 权益快照 / 权益账本 / 扣次流水解耦
--   3. 所有支付履约、早鸟名额扣减、解题扣次均通过 PostgreSQL 行锁事务 RPC 保证幂等与并发安全
--   4. 全表启用 RLS 且默认拒绝 anon/authenticated 访问，仅后端 service_role 可读写
-- ============================================================================

create extension if not exists pgcrypto;

-- ----------------------------------------------------------------------------
-- 通用触发器函数：自动维护 updated_at
-- ----------------------------------------------------------------------------
create or replace function public.set_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

-- ============================================================================
-- 1. 运行时配置表 (app_config)
--    用于热调整免费体验题数、早鸟开关、私域文案等，无需重新发版
-- ============================================================================
create table if not exists public.app_config (
  key text primary key,
  value jsonb not null,
  description text not null default '',
  updated_at timestamptz not null default now()
);

drop trigger if exists trg_app_config_updated_at on public.app_config;
create trigger trg_app_config_updated_at
  before update on public.app_config
  for each row execute function public.set_updated_at();

-- ============================================================================
-- 2. 微信用户主表 (users)
--    以微信公众号 openid 为唯一标识，预留 unionid 以便未来打通小程序/开放平台
-- ============================================================================
create table if not exists public.users (
  id uuid primary key default gen_random_uuid(),
  wx_openid text not null unique,
  wx_unionid text unique,
  display_name text not null,
  avatar_url text,
  first_ab_variant text not null default 'pay',
  source_product text not null default 'tutoring' check (source_product in ('tutoring', 'notebook')),
  status text not null default 'active' check (status in ('active', 'disabled')),
  last_login_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_users_created_at on public.users (created_at desc);

drop trigger if exists trg_users_updated_at on public.users;
create trigger trg_users_updated_at
  before update on public.users
  for each row execute function public.set_updated_at();

-- ============================================================================
-- 3. 服务端登录会话表 (user_sessions)
--    只存 token 的 SHA-256 哈希，支持主动吊销、审计和过期清理
-- ============================================================================
create table if not exists public.user_sessions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.users(id) on delete cascade,
  token_hash text not null unique,
  ab_variant text not null default 'pay',
  user_agent text,
  client_ip inet,
  expires_at timestamptz not null,
  revoked_at timestamptz,
  last_seen_at timestamptz not null default now(),
  created_at timestamptz not null default now()
);

create index if not exists idx_user_sessions_user_expires
  on public.user_sessions (user_id, expires_at desc);
create index if not exists idx_user_sessions_expires
  on public.user_sessions (expires_at);

-- ============================================================================
-- 4. 商品 SKU 与早鸟名额表 (products)
--    支持两档并行：
--      - lite 档：lite_monthly_2990（¥29.9 / 30天无限用，价格探针）
--      - annual 档：annual_early_5900（¥59 / 365天无限用，限量前100名，满额自动切 annual_std_9900 ¥99）
-- ============================================================================
create table if not exists public.products (
  id uuid primary key default gen_random_uuid(),
  code text not null unique,
  name text not null,
  badge_text text,
  description text not null default '',
  tier_group text not null check (tier_group in ('lite', 'annual')),
  billing_type text not null check (billing_type in ('subscription_days', 'quota_pack', 'lifetime')),
  duration_days integer not null default 0 check (duration_days >= 0),
  quota_amount integer not null default 0 check (quota_amount >= 0),
  price_fen bigint not null check (price_fen > 0),
  original_price_fen bigint check (original_price_fen is null or original_price_fen >= price_fen),
  stock_limit integer check (stock_limit is null or stock_limit > 0),
  stock_sold integer not null default 0 check (stock_sold >= 0),
  fallback_product_code text references public.products(code),
  is_active boolean not null default true,
  sort_order integer not null default 0,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_products_tier_active
  on public.products (tier_group, is_active, sort_order);

drop trigger if exists trg_products_updated_at on public.products;
create trigger trg_products_updated_at
  before update on public.products
  for each row execute function public.set_updated_at();

-- ============================================================================
-- 5. 支付订单主表 (payment_orders)
--    状态机：created -> paying -> paid -> refunding -> refunded
--            created/paying -> closed | failed
--    下单时冻结 product_snapshot，保证后续改价/改名不影响历史订单对账与履约
-- ============================================================================
create table if not exists public.payment_orders (
  id uuid primary key default gen_random_uuid(),
  out_trade_no text not null unique check (char_length(out_trade_no) between 6 and 32),
  user_id uuid not null references public.users(id),
  product_id uuid not null references public.products(id),
  product_code text not null,
  product_snapshot jsonb not null,
  amount_fen bigint not null check (amount_fen > 0),
  currency text not null default 'CNY',
  channel text not null default 'wechat_jsapi' check (channel in ('wechat_jsapi', 'wechat_h5', 'wechat_native')),
  status text not null default 'created'
    check (status in ('created', 'paying', 'paid', 'closed', 'refunding', 'refunded', 'failed')),
  wx_appid text not null,
  wx_mchid text not null,
  wx_openid text not null,
  wx_prepay_id text,
  wx_transaction_id text unique,
  idempotency_key text not null unique,
  ab_variant text not null default 'pay',
  source_product text not null default 'tutoring' check (source_product in ('tutoring', 'notebook')),
  client_ip inet,
  fail_reason text,
  expired_at timestamptz not null,
  paid_at timestamptz,
  closed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_payment_orders_user_created
  on public.payment_orders (user_id, created_at desc);
create index if not exists idx_payment_orders_status_expired
  on public.payment_orders (status, expired_at);
create index if not exists idx_payment_orders_product_active_hold
  on public.payment_orders (product_code, status, expired_at)
  where status in ('created', 'paying');

drop trigger if exists trg_payment_orders_updated_at on public.payment_orders;
create trigger trg_payment_orders_updated_at
  before update on public.payment_orders
  for each row execute function public.set_updated_at();

-- ============================================================================
-- 6. 微信支付回调审计与幂等表 (payment_webhook_events)
--    完整保留验签状态、原始报文与解密载荷，按 wx_event_id 去重
-- ============================================================================
create table if not exists public.payment_webhook_events (
  id uuid primary key default gen_random_uuid(),
  wx_event_id text not null unique,
  event_type text not null,
  resource_type text,
  out_trade_no text,
  wx_transaction_id text,
  signature_verified boolean not null default false,
  raw_headers jsonb not null default '{}'::jsonb,
  raw_body text not null,
  decrypted_payload jsonb,
  process_status text not null default 'received'
    check (process_status in ('received', 'processed', 'ignored', 'failed')),
  error_message text,
  received_at timestamptz not null default now(),
  processed_at timestamptz
);

create index if not exists idx_payment_webhook_out_trade_no
  on public.payment_webhook_events (out_trade_no);
create index if not exists idx_payment_webhook_received_at
  on public.payment_webhook_events (received_at desc);

-- ============================================================================
-- 7. 退款单表 (payment_refunds)
--    预留完整支付闭环，支持全额/部分退款与权益自动回收标记
-- ============================================================================
create table if not exists public.payment_refunds (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references public.payment_orders(id),
  out_refund_no text not null unique check (char_length(out_refund_no) between 6 and 64),
  wx_refund_id text unique,
  refund_fen bigint not null check (refund_fen > 0),
  total_fen bigint not null check (total_fen > 0),
  reason text not null default '',
  status text not null default 'pending'
    check (status in ('pending', 'processing', 'success', 'closed', 'abnormal')),
  revoke_entitlement boolean not null default true,
  entitlement_revoked_at timestamptz,
  operator text not null default 'system',
  raw_response jsonb,
  refunded_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint chk_refund_not_exceed_total check (refund_fen <= total_fen)
);

create index if not exists idx_payment_refunds_order_id
  on public.payment_refunds (order_id);

drop trigger if exists trg_payment_refunds_updated_at on public.payment_refunds;
create trigger trg_payment_refunds_updated_at
  before update on public.payment_refunds
  for each row execute function public.set_updated_at();

-- ============================================================================
-- 8. 用户当前权益快照表 (user_entitlements)
--    同时覆盖「辅导作业 H5」与「小逗号错题本」，鉴权 O(1) 主键查询
-- ============================================================================
create table if not exists public.user_entitlements (
  user_id uuid primary key references public.users(id) on delete cascade,
  free_quota_total integer not null default 5 check (free_quota_total >= 0),
  free_quota_used integer not null default 0 check (free_quota_used >= 0),
  pack_quota_remaining integer not null default 0 check (pack_quota_remaining >= 0),
  membership_expires_at timestamptz,
  is_lifetime boolean not null default false,
  current_plan_code text,
  early_bird_seat_no integer unique check (early_bird_seat_no is null or early_bird_seat_no > 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_user_entitlements_expires
  on public.user_entitlements (membership_expires_at desc)
  where membership_expires_at is not null;

drop trigger if exists trg_user_entitlements_updated_at on public.user_entitlements;
create trigger trg_user_entitlements_updated_at
  before update on public.user_entitlements
  for each row execute function public.set_updated_at();

-- ============================================================================
-- 9. 权益变动不可篡改账本 (entitlement_ledger)
--    每一笔初始赠送、购买发卡、扣次、退款扣回、人工补偿全留痕，支持财务对账
-- ============================================================================
create table if not exists public.entitlement_ledger (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.users(id),
  change_type text not null
    check (change_type in ('init_free', 'grant_purchase', 'consume_question', 'revoke_refund', 'manual_adjust')),
  delta_days integer not null default 0,
  delta_quota integer not null default 0,
  balance_after jsonb not null,
  ref_type text not null,
  ref_id text not null,
  idempotency_key text not null unique,
  note text not null default '',
  created_at timestamptz not null default now()
);

create index if not exists idx_entitlement_ledger_user_created
  on public.entitlement_ledger (user_id, created_at desc);

-- ============================================================================
-- 10. 解题扣次幂等流水表 (question_usage_logs)
--     按 entry_id 全局幂等，统一记录辅导作业 (tutoring) 和错题本 (notebook) 用量
-- ============================================================================
create table if not exists public.question_usage_logs (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.users(id),
  product_scope text not null check (product_scope in ('tutoring', 'notebook')),
  entry_id text not null unique,
  input_hash text not null,
  deduct_source text not null check (deduct_source in ('membership', 'free', 'pack')),
  ab_variant text not null default 'pay',
  created_at timestamptz not null default now()
);

create index if not exists idx_question_usage_user_created
  on public.question_usage_logs (user_id, created_at desc);
create index if not exists idx_question_usage_scope_created
  on public.question_usage_logs (product_scope, created_at desc);

-- ============================================================================
-- 11. AB 与价格探针转化漏斗埋点表 (funnel_events)
--     用于分析 29.9 vs 59/99 点击率、下单率、支付率及第几题触发转化
-- ============================================================================
create table if not exists public.funnel_events (
  id bigint generated always as identity primary key,
  user_id uuid references public.users(id),
  anon_id text,
  ab_variant text not null,
  product_scope text not null default 'tutoring' check (product_scope in ('tutoring', 'notebook')),
  event_name text not null,
  sku_code text,
  payload jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create index if not exists idx_funnel_events_variant_event_time
  on public.funnel_events (ab_variant, event_name, created_at desc);
create index if not exists idx_funnel_events_user_time
  on public.funnel_events (user_id, created_at desc)
  where user_id is not null;

-- ============================================================================
-- 12. 种子数据：初始配置与两档并行 SKU（含前 100 名早鸟自动切换）
-- ============================================================================
insert into public.app_config (key, value, description) values
  ('free_quota_default', '5'::jsonb, '新用户一次性免费体验题数（覆盖辅导作业+错题本，仅开启新题扣次）'),
  ('order_expire_minutes', '15'::jsonb, '未支付订单锁定早鸟名额与有效期（分钟）')
on conflict (key) do nothing;

-- 先插入无外键依赖的标准年卡与轻量月卡，再插入带 fallback 指向的早鸟年卡
insert into public.products (
  code, name, badge_text, description, tier_group, billing_type,
  duration_days, quota_amount, price_fen, original_price_fen,
  stock_limit, fallback_product_code, is_active, sort_order, metadata
) values
  (
    'lite_monthly_2990',
    '月度轻量会员',
    '灵活体验',
    '30 天无限次辅导解题 + 错题本全功能，适合先深度用一个月',
    'lite',
    'subscription_days',
    30,
    0,
    2990,
    null,
    null,
    null,
    true,
    10,
    '{"role":"price_probe","covers":["tutoring","notebook"]}'::jsonb
  ),
  (
    'annual_std_9900',
    '年度无限会员',
    '全年省心',
    '365 天无限次辅导解题 + 错题本全功能，覆盖语数英理化生全学科',
    'annual',
    'subscription_days',
    365,
    0,
    9900,
    null,
    null,
    null,
    true,
    30,
    '{"role":"standard_annual","covers":["tutoring","notebook"]}'::jsonb
  )
on conflict (code) do nothing;

insert into public.products (
  code, name, badge_text, description, tier_group, billing_type,
  duration_days, quota_amount, price_fen, original_price_fen,
  stock_limit, fallback_product_code, is_active, sort_order, metadata
) values
  (
    'annual_early_5900',
    '首批用户年卡',
    '首批限量 100 席',
    '365 天无限次辅导解题 + 错题本全功能，赠送首批用户专属反馈群权益',
    'annual',
    'subscription_days',
    365,
    0,
    5900,
    9900,
    100,
    'annual_std_9900',
    true,
    20,
    '{"role":"early_bird","early_bird":true,"private_community":true,"covers":["tutoring","notebook"]}'::jsonb
  )
on conflict (code) do nothing;

-- ============================================================================
-- 13. 事务 RPC 函数（仅授权给 service_role 调用）
-- ============================================================================

-- 13.1 静默登录：原子 Upsert 微信用户并初始化免费体验额度
create or replace function public.upsert_wechat_user(
  p_openid text,
  p_unionid text default null,
  p_ab_variant text default 'pay',
  p_source_product text default 'tutoring'
)
returns table (
  user_id uuid,
  wx_openid text,
  display_name text,
  is_new_user boolean,
  free_quota_total integer,
  free_quota_used integer,
  pack_quota_remaining integer,
  membership_expires_at timestamptz,
  is_lifetime boolean,
  current_plan_code text,
  early_bird_seat_no integer
)
language plpgsql
security definer
set search_path = public
as $$
#variable_conflict use_column
declare
  v_user public.users%rowtype;
  v_ent public.user_entitlements%rowtype;
  v_is_new boolean := false;
  v_default_free integer := 5;
  v_suffix text;
begin
  select (value)::text::integer
    into v_default_free
    from public.app_config
   where key = 'free_quota_default';
  v_default_free := coalesce(v_default_free, 5);

  v_suffix := upper(substr(md5(p_openid), 1, 4));

  insert into public.users (wx_openid, wx_unionid, display_name, first_ab_variant, source_product, last_login_at)
  values (p_openid, nullif(trim(p_unionid), ''), '小逗号同学·' || v_suffix, coalesce(nullif(p_ab_variant, ''), 'pay'), coalesce(nullif(p_source_product, ''), 'tutoring'), now())
  on conflict (wx_openid) do update
    set wx_unionid = coalesce(excluded.wx_unionid, public.users.wx_unionid),
        last_login_at = now()
  returning * into v_user;

  -- 判断是否首次初始化权益（并发安全）
  insert into public.user_entitlements (user_id, free_quota_total, free_quota_used)
  values (v_user.id, v_default_free, 0)
  on conflict (user_id) do nothing;

  if found then
    v_is_new := true;
    insert into public.entitlement_ledger (
      user_id, change_type, delta_days, delta_quota, balance_after,
      ref_type, ref_id, idempotency_key, note
    ) values (
      v_user.id,
      'init_free',
      0,
      v_default_free,
      jsonb_build_object('free_quota_total', v_default_free, 'free_quota_used', 0),
      'system',
      v_user.id::text,
      'init_free:' || v_user.id::text,
      '新用户首次登录赠送免费体验题数'
    ) on conflict (idempotency_key) do nothing;
  end if;

  select * into v_ent from public.user_entitlements where public.user_entitlements.user_id = v_user.id;

  return query
  select
    v_user.id,
    v_user.wx_openid,
    v_user.display_name,
    v_is_new,
    v_ent.free_quota_total,
    v_ent.free_quota_used,
    v_ent.pack_quota_remaining,
    v_ent.membership_expires_at,
    v_ent.is_lifetime,
    v_ent.current_plan_code,
    v_ent.early_bird_seat_no;
end;
$$;

-- 13.2 获取当前可售两档商品目录（自动判断早鸟 100 名是否满额并切换 99 元）
create or replace function public.get_active_catalog()
returns table (
  product_id uuid,
  code text,
  name text,
  badge_text text,
  description text,
  tier_group text,
  billing_type text,
  duration_days integer,
  quota_amount integer,
  price_fen bigint,
  original_price_fen bigint,
  stock_limit integer,
  stock_sold integer,
  stock_remaining integer,
  is_early_bird boolean,
  sort_order integer,
  metadata jsonb
)
language plpgsql
security definer
set search_path = public
as $$
#variable_conflict use_column
declare
  v_early public.products%rowtype;
  v_early_pending integer := 0;
  v_early_remaining integer := 0;
  v_use_early boolean := false;
begin
  select * into v_early
    from public.products
   where public.products.code = 'annual_early_5900'
     and public.products.is_active = true;

  if found and v_early.stock_limit is not null then
    select count(*)::integer into v_early_pending
      from public.payment_orders
     where public.payment_orders.product_code = v_early.code
       and public.payment_orders.status in ('created', 'paying')
       and public.payment_orders.expired_at > now();

    v_early_remaining := greatest(v_early.stock_limit - v_early.stock_sold - v_early_pending, 0);
    v_use_early := (v_early.stock_sold < v_early.stock_limit) and (v_early_remaining > 0);
  end if;

  return query
  select
    p.id,
    p.code,
    p.name,
    p.badge_text,
    p.description,
    p.tier_group,
    p.billing_type,
    p.duration_days,
    p.quota_amount,
    p.price_fen,
    p.original_price_fen,
    p.stock_limit,
    p.stock_sold,
    case
      when p.code = 'annual_early_5900' then v_early_remaining
      else null
    end as stock_remaining,
    coalesce((p.metadata->>'early_bird')::boolean, false) as is_early_bird,
    p.sort_order,
    p.metadata
  from public.products p
  where p.is_active = true
    and (
      p.code = 'lite_monthly_2990'
      or (v_use_early and p.code = 'annual_early_5900')
      or (not v_use_early and p.code = 'annual_std_9900')
    )
  order by p.sort_order asc;
end;
$$;

-- 13.3 原子创建支付订单（幂等 + 早鸟名额并发防超卖锁位）
create or replace function public.create_payment_order(
  p_user_id uuid,
  p_product_code text,
  p_out_trade_no text,
  p_idempotency_key text,
  p_wx_appid text,
  p_wx_mchid text,
  p_wx_openid text,
  p_ab_variant text default 'pay',
  p_source_product text default 'tutoring',
  p_client_ip inet default null,
  p_expire_minutes integer default 15
)
returns table (
  order_id uuid,
  out_trade_no text,
  product_code text,
  amount_fen bigint,
  status text,
  wx_prepay_id text,
  expired_at timestamptz,
  reused boolean,
  error_code text
)
language plpgsql
security definer
set search_path = public
as $$
#variable_conflict use_column
declare
  v_existing public.payment_orders%rowtype;
  v_product public.products%rowtype;
  v_pending_holds integer := 0;
  v_order public.payment_orders%rowtype;
begin
  -- 1. 幂等重入检查：同一个 idempotency_key 直接返回已有订单
  select * into v_existing
    from public.payment_orders
   where public.payment_orders.idempotency_key = p_idempotency_key;

  if found then
    return query
    select v_existing.id, v_existing.out_trade_no, v_existing.product_code, v_existing.amount_fen,
           v_existing.status, v_existing.wx_prepay_id, v_existing.expired_at, true, null::text;
    return;
  end if;

  -- 2. 锁定商品行，串行校验限量早鸟名额
  select * into v_product
    from public.products
   where public.products.code = p_product_code
     and public.products.is_active = true
   for update;

  if not found then
    return query
    select null::uuid, null::text, p_product_code, 0::bigint, 'failed'::text, null::text, null::timestamptz, false, 'PRODUCT_NOT_FOUND'::text;
    return;
  end if;

  -- 3. 若该用户已有同一商品的未过期待支付单，直接复用避免反复占座
  select * into v_existing
    from public.payment_orders
   where public.payment_orders.user_id = p_user_id
     and public.payment_orders.product_code = p_product_code
     and public.payment_orders.status in ('created', 'paying')
     and public.payment_orders.expired_at > now()
   order by public.payment_orders.created_at desc
   limit 1;

  if found then
    return query
    select v_existing.id, v_existing.out_trade_no, v_existing.product_code, v_existing.amount_fen,
           v_existing.status, v_existing.wx_prepay_id, v_existing.expired_at, true, null::text;
    return;
  end if;

  -- 4. 限量商品校验（已售 + 未过期锁单 < 上限）
  if v_product.stock_limit is not null then
    -- 先把明显过期的旧单标记关闭，及时释放名额
    update public.payment_orders
       set status = 'closed',
           closed_at = now(),
           fail_reason = 'ORDER_EXPIRED'
     where public.payment_orders.product_code = v_product.code
       and public.payment_orders.status in ('created', 'paying')
       and public.payment_orders.expired_at <= now();

    select count(*)::integer into v_pending_holds
      from public.payment_orders
     where public.payment_orders.product_code = v_product.code
       and public.payment_orders.status in ('created', 'paying')
       and public.payment_orders.expired_at > now();

    if (v_product.stock_sold + v_pending_holds) >= v_product.stock_limit then
      return query
      select null::uuid, null::text, p_product_code, v_product.price_fen, 'failed'::text, null::text, null::timestamptz, false, 'EARLY_BIRD_SOLD_OUT'::text;
      return;
    end if;
  end if;

  -- 5. 创建订单并冻结商品快照
  insert into public.payment_orders (
    out_trade_no, user_id, product_id, product_code, product_snapshot,
    amount_fen, currency, channel, status,
    wx_appid, wx_mchid, wx_openid, idempotency_key,
    ab_variant, source_product, client_ip, expired_at
  ) values (
    p_out_trade_no,
    p_user_id,
    v_product.id,
    v_product.code,
    jsonb_build_object(
      'code', v_product.code,
      'name', v_product.name,
      'billing_type', v_product.billing_type,
      'duration_days', v_product.duration_days,
      'quota_amount', v_product.quota_amount,
      'price_fen', v_product.price_fen,
      'original_price_fen', v_product.original_price_fen,
      'early_bird', coalesce((v_product.metadata->>'early_bird')::boolean, false)
    ),
    v_product.price_fen,
    'CNY',
    'wechat_jsapi',
    'created',
    p_wx_appid,
    p_wx_mchid,
    p_wx_openid,
    p_idempotency_key,
    coalesce(nullif(p_ab_variant, ''), 'pay'),
    coalesce(nullif(p_source_product, ''), 'tutoring'),
    p_client_ip,
    now() + make_interval(mins => greatest(coalesce(p_expire_minutes, 15), 5))
  )
  returning * into v_order;

  return query
  select v_order.id, v_order.out_trade_no, v_order.product_code, v_order.amount_fen,
         v_order.status, v_order.wx_prepay_id, v_order.expired_at, false, null::text;
end;
$$;

-- 13.4 支付成功履约（微信异步通知 & 主动查单共用同一幂等事务）
create or replace function public.fulfill_paid_order(
  p_out_trade_no text,
  p_wx_transaction_id text,
  p_paid_amount_fen bigint,
  p_paid_at timestamptz default now()
)
returns table (
  applied boolean,
  order_status text,
  user_id uuid,
  membership_expires_at timestamptz,
  early_bird_seat_no integer,
  error_code text
)
language plpgsql
security definer
set search_path = public
as $$
#variable_conflict use_column
declare
  v_order public.payment_orders%rowtype;
  v_product public.products%rowtype;
  v_ent public.user_entitlements%rowtype;
  v_duration_days integer := 0;
  v_quota_amount integer := 0;
  v_billing_type text;
  v_is_early boolean := false;
  v_new_expires timestamptz;
  v_new_seat integer;
begin
  -- 1. 锁订单行
  select * into v_order
    from public.payment_orders
   where public.payment_orders.out_trade_no = p_out_trade_no
   for update;

  if not found then
    return query select false, 'not_found'::text, null::uuid, null::timestamptz, null::integer, 'ORDER_NOT_FOUND'::text;
    return;
  end if;

  -- 2. 已履约则幂等返回
  if v_order.status = 'paid' then
    select * into v_ent from public.user_entitlements where public.user_entitlements.user_id = v_order.user_id;
    return query select false, 'paid'::text, v_order.user_id, v_ent.membership_expires_at, v_ent.early_bird_seat_no, null::text;
    return;
  end if;

  -- 3. 严格核对实付金额（防篡改/异常单）
  if v_order.amount_fen <> p_paid_amount_fen then
    return query select false, v_order.status, v_order.user_id, null::timestamptz, null::integer, 'AMOUNT_MISMATCH'::text;
    return;
  end if;

  -- 仅允许 created / paying / closed(超时前最后1秒在微信付款成功) 转入 paid
  if v_order.status not in ('created', 'paying', 'closed') then
    return query select false, v_order.status, v_order.user_id, null::timestamptz, null::integer, 'INVALID_ORDER_STATE'::text;
    return;
  end if;

  -- 4. 锁商品行并原子累计销量（真实已付款单永不拒单，确保收了钱必发权益）
  select * into v_product
    from public.products
   where public.products.id = v_order.product_id
   for update;

  update public.products
     set stock_sold = stock_sold + 1
   where public.products.id = v_order.product_id
   returning * into v_product;

  -- 5. 锁用户权益行
  insert into public.user_entitlements (user_id)
  values (v_order.user_id)
  on conflict (user_id) do nothing;

  select * into v_ent
    from public.user_entitlements
   where public.user_entitlements.user_id = v_order.user_id
   for update;

  v_billing_type := coalesce(v_order.product_snapshot->>'billing_type', v_product.billing_type);
  v_duration_days := coalesce((v_order.product_snapshot->>'duration_days')::integer, v_product.duration_days, 0);
  v_quota_amount := coalesce((v_order.product_snapshot->>'quota_amount')::integer, v_product.quota_amount, 0);
  v_is_early := coalesce((v_order.product_snapshot->>'early_bird')::boolean, false);

  -- 计算新有效期：若仍在会员期内，在原到期时间上顺延叠加；否则从当前起算
  v_new_expires := v_ent.membership_expires_at;
  if v_billing_type = 'subscription_days' and v_duration_days > 0 then
    v_new_expires := greatest(coalesce(v_ent.membership_expires_at, now()), now())
                     + make_interval(days => v_duration_days);
  end if;

  v_new_seat := v_ent.early_bird_seat_no;
  if v_is_early and v_new_seat is null then
    v_new_seat := v_product.stock_sold;
  end if;

  -- 6. 更新订单为 paid
  update public.payment_orders
     set status = 'paid',
         wx_transaction_id = p_wx_transaction_id,
         paid_at = coalesce(p_paid_at, now()),
         fail_reason = null
   where public.payment_orders.id = v_order.id;

  -- 7. 更新权益快照
  update public.user_entitlements
     set membership_expires_at = v_new_expires,
         is_lifetime = case when v_billing_type = 'lifetime' then true else is_lifetime end,
         pack_quota_remaining = pack_quota_remaining + case when v_billing_type = 'quota_pack' then v_quota_amount else 0 end,
         current_plan_code = v_order.product_code,
         early_bird_seat_no = v_new_seat
   where public.user_entitlements.user_id = v_order.user_id
   returning * into v_ent;

  -- 8. 写入不可篡改权益账本
  insert into public.entitlement_ledger (
    user_id, change_type, delta_days, delta_quota, balance_after,
    ref_type, ref_id, idempotency_key, note
  ) values (
    v_order.user_id,
    'grant_purchase',
    case when v_billing_type = 'subscription_days' then v_duration_days else 0 end,
    case when v_billing_type = 'quota_pack' then v_quota_amount else 0 end,
    jsonb_build_object(
      'membership_expires_at', v_ent.membership_expires_at,
      'is_lifetime', v_ent.is_lifetime,
      'pack_quota_remaining', v_ent.pack_quota_remaining,
      'early_bird_seat_no', v_ent.early_bird_seat_no
    ),
    'order',
    v_order.id::text,
    'grant_order:' || v_order.out_trade_no,
    '微信支付成功发放权益：' || coalesce(v_order.product_snapshot->>'name', v_order.product_code)
  ) on conflict (idempotency_key) do nothing;

  return query
  select true, 'paid'::text, v_order.user_id, v_ent.membership_expires_at, v_ent.early_bird_seat_no, null::text;
end;
$$;

-- 13.5 解题扣次原子事务（辅导作业 + 错题本统一入口，按 entry_id 幂等）
create or replace function public.consume_question_quota(
  p_user_id uuid,
  p_product_scope text,
  p_entry_id text,
  p_input_hash text,
  p_ab_variant text default 'pay'
)
returns table (
  allowed boolean,
  deduct_source text,
  free_quota_total integer,
  free_quota_used integer,
  free_quota_remaining integer,
  pack_quota_remaining integer,
  is_member boolean,
  membership_expires_at timestamptz,
  reason text
)
language plpgsql
security definer
set search_path = public
as $$
#variable_conflict use_column
declare
  v_existing public.question_usage_logs%rowtype;
  v_ent public.user_entitlements%rowtype;
  v_is_member boolean := false;
  v_source text;
begin
  -- 1. 锁用户权益行
  insert into public.user_entitlements (user_id)
  values (p_user_id)
  on conflict (user_id) do nothing;

  select * into v_ent
    from public.user_entitlements
   where public.user_entitlements.user_id = p_user_id
   for update;

  v_is_member := v_ent.is_lifetime or (v_ent.membership_expires_at is not null and v_ent.membership_expires_at > now());

  -- 2. 幂等检查：相同 entry_id 重试绝不重复扣次（同题不同内容尝试复用则拒绝）
  select * into v_existing
    from public.question_usage_logs
   where public.question_usage_logs.entry_id = p_entry_id;

  if found then
    if v_existing.user_id <> p_user_id or v_existing.input_hash <> p_input_hash then
      return query
      select false, null::text, v_ent.free_quota_total, v_ent.free_quota_used,
             greatest(v_ent.free_quota_total - v_ent.free_quota_used, 0),
             v_ent.pack_quota_remaining, v_is_member, v_ent.membership_expires_at, 'ENTRY_MISMATCH'::text;
      return;
    end if;

    return query
    select true, v_existing.deduct_source, v_ent.free_quota_total, v_ent.free_quota_used,
           greatest(v_ent.free_quota_total - v_ent.free_quota_used, 0),
           v_ent.pack_quota_remaining, v_is_member, v_ent.membership_expires_at, 'IDEMPOTENT_REUSE'::text;
    return;
  end if;

  -- 3. 按优先级放行/扣次：有效会员 > 免费体验额度 > 次卡加油包
  if v_is_member then
    v_source := 'membership';
  elsif v_ent.free_quota_used < v_ent.free_quota_total then
    v_source := 'free';
    update public.user_entitlements
       set free_quota_used = free_quota_used + 1
     where public.user_entitlements.user_id = p_user_id
     returning * into v_ent;
  elsif v_ent.pack_quota_remaining > 0 then
    v_source := 'pack';
    update public.user_entitlements
       set pack_quota_remaining = pack_quota_remaining - 1
     where public.user_entitlements.user_id = p_user_id
     returning * into v_ent;
  else
    return query
    select false, null::text, v_ent.free_quota_total, v_ent.free_quota_used,
           0, 0, false, v_ent.membership_expires_at, 'QUOTA_EXHAUSTED'::text;
    return;
  end if;

  -- 4. 记录扣次流水
  insert into public.question_usage_logs (
    user_id, product_scope, entry_id, input_hash, deduct_source, ab_variant
  ) values (
    p_user_id, p_product_scope, p_entry_id, p_input_hash, v_source, coalesce(nullif(p_ab_variant, ''), 'pay')
  );

  -- 仅在扣减免费次数或次卡包时写入账本（会员无限次记录在 question_usage_logs 避免账本膨胀）
  if v_source in ('free', 'pack') then
    insert into public.entitlement_ledger (
      user_id, change_type, delta_days, delta_quota, balance_after,
      ref_type, ref_id, idempotency_key, note
    ) values (
      p_user_id,
      'consume_question',
      0,
      -1,
      jsonb_build_object(
        'free_quota_remaining', greatest(v_ent.free_quota_total - v_ent.free_quota_used, 0),
        'pack_quota_remaining', v_ent.pack_quota_remaining
      ),
      'question_entry',
      p_entry_id,
      'consume:' || p_entry_id,
      '开启新题扣次 (' || p_product_scope || '/' || v_source || ')'
    ) on conflict (idempotency_key) do nothing;
  end if;

  return query
  select true, v_source, v_ent.free_quota_total, v_ent.free_quota_used,
         greatest(v_ent.free_quota_total - v_ent.free_quota_used, 0),
         v_ent.pack_quota_remaining, v_is_member, v_ent.membership_expires_at, 'OK'::text;
end;
$$;

-- ============================================================================
-- 14. 安全权限与 RLS（全表默认拒绝前端直连，仅服务端 service_role 可操作）
-- ============================================================================
alter table public.app_config enable row level security;
alter table public.users enable row level security;
alter table public.user_sessions enable row level security;
alter table public.products enable row level security;
alter table public.payment_orders enable row level security;
alter table public.payment_webhook_events enable row level security;
alter table public.payment_refunds enable row level security;
alter table public.user_entitlements enable row level security;
alter table public.entitlement_ledger enable row level security;
alter table public.question_usage_logs enable row level security;
alter table public.funnel_events enable row level security;

-- 显式回收 anon / authenticated 对所有表的默认权限，防止误操作暴露
revoke all on table
  public.app_config,
  public.users,
  public.user_sessions,
  public.products,
  public.payment_orders,
  public.payment_webhook_events,
  public.payment_refunds,
  public.user_entitlements,
  public.entitlement_ledger,
  public.question_usage_logs,
  public.funnel_events
from public, anon, authenticated;

-- 显式授予服务端 service_role 对所有表及自增序列的读写权限
grant all on table
  public.app_config,
  public.users,
  public.user_sessions,
  public.products,
  public.payment_orders,
  public.payment_webhook_events,
  public.payment_refunds,
  public.user_entitlements,
  public.entitlement_ledger,
  public.question_usage_logs,
  public.funnel_events
to service_role;

grant usage, select on all sequences in schema public to service_role;

-- 仅允许 service_role 执行事务 RPC
revoke all on function public.upsert_wechat_user(text, text, text, text) from public, anon, authenticated;
revoke all on function public.get_active_catalog() from public, anon, authenticated;
revoke all on function public.create_payment_order(uuid, text, text, text, text, text, text, text, text, inet, integer) from public, anon, authenticated;
revoke all on function public.fulfill_paid_order(text, text, bigint, timestamptz) from public, anon, authenticated;
revoke all on function public.consume_question_quota(uuid, text, text, text, text) from public, anon, authenticated;

grant execute on function public.upsert_wechat_user(text, text, text, text) to service_role;
grant execute on function public.get_active_catalog() to service_role;
grant execute on function public.create_payment_order(uuid, text, text, text, text, text, text, text, text, inet, integer) to service_role;
grant execute on function public.fulfill_paid_order(text, text, bigint, timestamptz) to service_role;
grant execute on function public.consume_question_quota(uuid, text, text, text, text) to service_role;
