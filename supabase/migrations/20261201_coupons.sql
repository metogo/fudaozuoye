-- ============================================================================
-- 增量迁移：优惠券系统（支持 1 折 / 5 折 / 9 折防猜测口令、锁券防超发、超时自动释放）
-- 执行方式：在 Supabase Dashboard -> SQL Editor 直接全文执行（兼容现有 11 张表，不清空数据）
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. 优惠券配置表 (coupons)
--    discount_bps 采用万分比表示实付比例：
--      1000 = 1 折（实付 10%，减 90%）
--      5000 = 5 折（实付 50%，减 50%）
--      9000 = 9 折（实付 90%，减 10%）
--    可直接在 Supabase 表编辑口令、折扣、总次数、每人限次、有效期与启停状态
-- ----------------------------------------------------------------------------
create table if not exists public.coupons (
  id uuid primary key default gen_random_uuid(),
  code text not null unique check (code = upper(trim(code)) and char_length(code) between 3 and 32),
  name text not null,
  discount_bps integer not null check (discount_bps between 1 and 9999),
  applicable_product_codes text[],
  min_amount_fen bigint not null default 0 check (min_amount_fen >= 0),
  max_total_uses integer check (max_total_uses is null or max_total_uses > 0),
  used_count integer not null default 0 check (used_count >= 0),
  max_uses_per_user integer not null default 1 check (max_uses_per_user > 0),
  is_public_selectable boolean not null default false,
  is_active boolean not null default true,
  starts_at timestamptz not null default now(),
  expires_at timestamptz,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

drop trigger if exists trg_coupons_updated_at on public.coupons;
create trigger trg_coupons_updated_at
  before update on public.coupons
  for each row execute function public.set_updated_at();

-- ----------------------------------------------------------------------------
-- 2. 增量扩展订单表 (payment_orders)
-- ----------------------------------------------------------------------------
alter table public.payment_orders
  add column if not exists original_amount_fen bigint,
  add column if not exists discount_fen bigint not null default 0,
  add column if not exists coupon_id uuid references public.coupons(id),
  add column if not exists coupon_code text,
  add column if not exists coupon_snapshot jsonb;

update public.payment_orders
   set original_amount_fen = amount_fen
 where original_amount_fen is null;

alter table public.payment_orders
  drop constraint if exists chk_payment_orders_discount_balance;
alter table public.payment_orders
  add constraint chk_payment_orders_discount_balance
  check (
    discount_fen >= 0
    and (original_amount_fen is null or original_amount_fen - discount_fen = amount_fen)
  );

-- ----------------------------------------------------------------------------
-- 3. 优惠券锁券 / 核销流水表 (coupon_redemptions)
--    状态流转：locked（下单锁定 15 分钟）-> used（支付成功核销）| released（取消/超时自动释放）
-- ----------------------------------------------------------------------------
create table if not exists public.coupon_redemptions (
  id uuid primary key default gen_random_uuid(),
  coupon_id uuid not null references public.coupons(id),
  user_id uuid not null references public.users(id),
  order_id uuid not null unique references public.payment_orders(id) on delete cascade,
  out_trade_no text not null,
  status text not null default 'locked' check (status in ('locked', 'used', 'released')),
  discount_fen bigint not null default 0 check (discount_fen >= 0),
  locked_at timestamptz not null default now(),
  used_at timestamptz,
  released_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_coupon_redemptions_coupon_status
  on public.coupon_redemptions (coupon_id, status);
create index if not exists idx_coupon_redemptions_user_coupon
  on public.coupon_redemptions (user_id, coupon_id, status);

drop trigger if exists trg_coupon_redemptions_updated_at on public.coupon_redemptions;
create trigger trg_coupon_redemptions_updated_at
  before update on public.coupon_redemptions
  for each row execute function public.set_updated_at();

-- ----------------------------------------------------------------------------
-- 4. 初始 3 档防猜测口令优惠券（可随时在 Supabase Table Editor 修改）
-- ----------------------------------------------------------------------------
insert into public.coupons (
  code, name, discount_bps, applicable_product_codes,
  max_total_uses, max_uses_per_user, is_public_selectable, is_active, metadata
) values
  (
    'DOU1K7M9',
    '专属 1 折优惠券',
    1000,
    null,
    20,
    1,
    false,
    true,
    '{"discount_label":"1折","tier":"internal_10"}'::jsonb
  ),
  (
    'DOU5R3W8',
    '专属 5 折优惠券',
    5000,
    null,
    100,
    1,
    false,
    true,
    '{"discount_label":"5折","tier":"promo_50"}'::jsonb
  ),
  (
    'DOU9X4N6',
    '专享 9 折优惠券',
    9000,
    null,
    null,
    1,
    false,
    true,
    '{"discount_label":"9折","tier":"share_90"}'::jsonb
  )
on conflict (code) do nothing;

-- ----------------------------------------------------------------------------
-- 5. RPC: 预览优惠券折后价（只读校验，不锁券）
-- ----------------------------------------------------------------------------
create or replace function public.preview_coupon(
  p_user_id uuid default null,
  p_coupon_code text default '',
  p_product_code text default ''
)
returns table (
  valid boolean,
  coupon_id uuid,
  coupon_code text,
  coupon_name text,
  discount_bps integer,
  original_amount_fen bigint,
  discount_fen bigint,
  final_amount_fen bigint,
  error_code text
)
language plpgsql
security definer
set search_path = public
as $$
#variable_conflict use_column
declare
  v_code text := upper(trim(coalesce(p_coupon_code, '')));
  v_product public.products%rowtype;
  v_coupon public.coupons%rowtype;
  v_active_locks integer := 0;
  v_user_used_or_locked integer := 0;
  v_final bigint;
  v_discount bigint;
begin
  select * into v_product
    from public.products
   where public.products.code = p_product_code
     and public.products.is_active = true;

  if not found then
    return query select false, null::uuid, v_code, null::text, null::integer, 0::bigint, 0::bigint, 0::bigint, 'PRODUCT_NOT_FOUND'::text;
    return;
  end if;

  if v_code = '' then
    return query select false, null::uuid, v_code, null::text, null::integer, v_product.price_fen, 0::bigint, v_product.price_fen, 'COUPON_EMPTY'::text;
    return;
  end if;

  select * into v_coupon
    from public.coupons
   where public.coupons.code = v_code;

  if not found or not v_coupon.is_active then
    return query select false, null::uuid, v_code, null::text, null::integer, v_product.price_fen, 0::bigint, v_product.price_fen, 'COUPON_NOT_FOUND'::text;
    return;
  end if;

  if v_coupon.starts_at > now() or (v_coupon.expires_at is not null and v_coupon.expires_at <= now()) then
    return query select false, v_coupon.id, v_coupon.code, v_coupon.name, v_coupon.discount_bps, v_product.price_fen, 0::bigint, v_product.price_fen, 'COUPON_EXPIRED'::text;
    return;
  end if;

  if v_coupon.applicable_product_codes is not null and not (v_product.code = any(v_coupon.applicable_product_codes)) then
    return query select false, v_coupon.id, v_coupon.code, v_coupon.name, v_coupon.discount_bps, v_product.price_fen, 0::bigint, v_product.price_fen, 'COUPON_NOT_APPLICABLE'::text;
    return;
  end if;

  if v_product.price_fen < v_coupon.min_amount_fen then
    return query select false, v_coupon.id, v_coupon.code, v_coupon.name, v_coupon.discount_bps, v_product.price_fen, 0::bigint, v_product.price_fen, 'COUPON_MIN_AMOUNT'::text;
    return;
  end if;

  -- 计算未过期的有效锁券数
  select count(*)::integer into v_active_locks
    from public.coupon_redemptions cr
    join public.payment_orders po on po.id = cr.order_id
   where cr.coupon_id = v_coupon.id
     and cr.status = 'locked'
     and po.status in ('created', 'paying')
     and po.expired_at > now();

  if v_coupon.max_total_uses is not null and (v_coupon.used_count + v_active_locks) >= v_coupon.max_total_uses then
    return query select false, v_coupon.id, v_coupon.code, v_coupon.name, v_coupon.discount_bps, v_product.price_fen, 0::bigint, v_product.price_fen, 'COUPON_EXHAUSTED'::text;
    return;
  end if;

  if p_user_id is not null then
    select count(*)::integer into v_user_used_or_locked
      from public.coupon_redemptions cr
      join public.payment_orders po on po.id = cr.order_id
     where cr.coupon_id = v_coupon.id
       and cr.user_id = p_user_id
       and (
         cr.status = 'used'
         or (cr.status = 'locked' and po.status in ('created', 'paying') and po.expired_at > now())
       );

    -- 若用户仅有一笔正在支付中的同券同商品待付单，允许继续预览并复用，不误报已用完
    if v_user_used_or_locked >= v_coupon.max_uses_per_user then
      declare
        v_reusable integer := 0;
      begin
        select count(*)::integer into v_reusable
          from public.coupon_redemptions cr
          join public.payment_orders po on po.id = cr.order_id
         where cr.coupon_id = v_coupon.id
           and cr.user_id = p_user_id
           and cr.status = 'locked'
           and po.status in ('created', 'paying')
           and po.expired_at > now();
        if (v_user_used_or_locked - v_reusable) >= v_coupon.max_uses_per_user then
          return query select false, v_coupon.id, v_coupon.code, v_coupon.name, v_coupon.discount_bps, v_product.price_fen, 0::bigint, v_product.price_fen, 'COUPON_USER_LIMIT'::text;
          return;
        end if;
      end;
    end if;
  end if;

  v_final := greatest(round((v_product.price_fen::numeric * v_coupon.discount_bps::numeric) / 10000.0)::bigint, 1);
  v_discount := greatest(v_product.price_fen - v_final, 0);

  return query
  select true, v_coupon.id, v_coupon.code, v_coupon.name, v_coupon.discount_bps,
         v_product.price_fen, v_discount, v_final, null::text;
end;
$$;

-- ----------------------------------------------------------------------------
-- 6. 升级 RPC: create_payment_order（支持可选优惠券码 + 原子锁券 + 换券自动释放旧锁）
-- ----------------------------------------------------------------------------
drop function if exists public.create_payment_order(uuid, text, text, text, text, text, text, text, text, inet, integer);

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
  p_expire_minutes integer default 15,
  p_coupon_code text default null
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
  v_coupon public.coupons%rowtype;
  v_coupon_code text := nullif(upper(trim(coalesce(p_coupon_code, ''))), '');
  v_pending_holds integer := 0;
  v_active_coupon_locks integer := 0;
  v_user_coupon_used integer := 0;
  v_original_fen bigint;
  v_final_fen bigint;
  v_discount_fen bigint := 0;
  v_coupon_snapshot jsonb := null;
  v_order public.payment_orders%rowtype;
begin
  -- 1. 幂等重入检查：同一个 idempotency_key 且优惠券一致时直接返回
  select * into v_existing
    from public.payment_orders
   where public.payment_orders.idempotency_key = p_idempotency_key;

  if found and coalesce(v_existing.coupon_code, '') = coalesce(v_coupon_code, '') then
    return query
    select v_existing.id, v_existing.out_trade_no, v_existing.product_code, v_existing.amount_fen,
           v_existing.status, v_existing.wx_prepay_id, v_existing.expired_at, true, null::text;
    return;
  end if;

  -- 2. 锁定商品行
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

  -- 3. 释放已过期订单及其锁券
  update public.payment_orders
     set status = 'closed',
         closed_at = now(),
         fail_reason = 'ORDER_EXPIRED'
   where public.payment_orders.status in ('created', 'paying')
     and public.payment_orders.expired_at <= now();

  update public.coupon_redemptions cr
     set status = 'released',
         released_at = now()
    from public.payment_orders po
   where cr.order_id = po.id
     and cr.status = 'locked'
     and po.status in ('closed', 'failed');

  -- 4. 若该用户已有同一商品 + 同一优惠券的未过期待付单，直接复用
  select * into v_existing
    from public.payment_orders
   where public.payment_orders.user_id = p_user_id
     and public.payment_orders.product_code = p_product_code
     and coalesce(public.payment_orders.coupon_code, '') = coalesce(v_coupon_code, '')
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

  -- 若该用户切换了优惠券或档位重新下单，关闭其旧未付单并立即释放旧锁券（防止用户换券被卡）
  update public.payment_orders
     set status = 'closed',
         closed_at = now(),
         fail_reason = 'REPLACED_BY_NEW_ORDER'
   where public.payment_orders.user_id = p_user_id
     and public.payment_orders.status in ('created', 'paying')
     and public.payment_orders.expired_at > now();

  update public.coupon_redemptions cr
     set status = 'released',
         released_at = now()
    from public.payment_orders po
   where cr.order_id = po.id
     and cr.user_id = p_user_id
     and cr.status = 'locked'
     and po.status = 'closed';

  -- 5. 早鸟限量校验
  if v_product.stock_limit is not null then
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

  v_original_fen := v_product.price_fen;
  v_final_fen := v_product.price_fen;

  -- 6. 若传入优惠券码，锁定 coupons 行并严格校验 + 计算折后实付分
  if v_coupon_code is not null then
    select * into v_coupon
      from public.coupons
     where public.coupons.code = v_coupon_code
     for update;

    if not found or not v_coupon.is_active then
      return query
      select null::uuid, null::text, p_product_code, v_original_fen, 'failed'::text, null::text, null::timestamptz, false, 'COUPON_NOT_FOUND'::text;
      return;
    end if;

    if v_coupon.starts_at > now() or (v_coupon.expires_at is not null and v_coupon.expires_at <= now()) then
      return query
      select null::uuid, null::text, p_product_code, v_original_fen, 'failed'::text, null::text, null::timestamptz, false, 'COUPON_EXPIRED'::text;
      return;
    end if;

    if v_coupon.applicable_product_codes is not null and not (v_product.code = any(v_coupon.applicable_product_codes)) then
      return query
      select null::uuid, null::text, p_product_code, v_original_fen, 'failed'::text, null::text, null::timestamptz, false, 'COUPON_NOT_APPLICABLE'::text;
      return;
    end if;

    if v_original_fen < v_coupon.min_amount_fen then
      return query
      select null::uuid, null::text, p_product_code, v_original_fen, 'failed'::text, null::text, null::timestamptz, false, 'COUPON_MIN_AMOUNT'::text;
      return;
    end if;

    select count(*)::integer into v_active_coupon_locks
      from public.coupon_redemptions cr
      join public.payment_orders po on po.id = cr.order_id
     where cr.coupon_id = v_coupon.id
       and cr.status = 'locked'
       and po.status in ('created', 'paying')
       and po.expired_at > now();

    if v_coupon.max_total_uses is not null and (v_coupon.used_count + v_active_coupon_locks) >= v_coupon.max_total_uses then
      return query
      select null::uuid, null::text, p_product_code, v_original_fen, 'failed'::text, null::text, null::timestamptz, false, 'COUPON_EXHAUSTED'::text;
      return;
    end if;

    select count(*)::integer into v_user_coupon_used
      from public.coupon_redemptions cr
     where cr.coupon_id = v_coupon.id
       and cr.user_id = p_user_id
       and cr.status in ('used', 'locked');

    if v_user_coupon_used >= v_coupon.max_uses_per_user then
      return query
      select null::uuid, null::text, p_product_code, v_original_fen, 'failed'::text, null::text, null::timestamptz, false, 'COUPON_USER_LIMIT'::text;
      return;
    end if;

    v_final_fen := greatest(round((v_original_fen::numeric * v_coupon.discount_bps::numeric) / 10000.0)::bigint, 1);
    v_discount_fen := greatest(v_original_fen - v_final_fen, 0);
    v_coupon_snapshot := jsonb_build_object(
      'id', v_coupon.id,
      'code', v_coupon.code,
      'name', v_coupon.name,
      'discount_bps', v_coupon.discount_bps,
      'discount_fen', v_discount_fen
    );
  end if;

  -- 7. 创建订单并冻结商品与优惠券快照
  insert into public.payment_orders (
    out_trade_no, user_id, product_id, product_code, product_snapshot,
    original_amount_fen, discount_fen, amount_fen,
    coupon_id, coupon_code, coupon_snapshot,
    currency, channel, status,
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
      'price_fen', v_original_fen,
      'original_price_fen', v_product.original_price_fen,
      'early_bird', coalesce((v_product.metadata->>'early_bird')::boolean, false)
    ),
    v_original_fen,
    v_discount_fen,
    v_final_fen,
    case when v_coupon_code is not null then v_coupon.id else null end,
    v_coupon_code,
    v_coupon_snapshot,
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

  -- 8. 写入锁券记录
  if v_coupon_code is not null then
    insert into public.coupon_redemptions (
      coupon_id, user_id, order_id, out_trade_no, status, discount_fen
    ) values (
      v_coupon.id, p_user_id, v_order.id, v_order.out_trade_no, 'locked', v_discount_fen
    );
  end if;

  return query
  select v_order.id, v_order.out_trade_no, v_order.product_code, v_order.amount_fen,
         v_order.status, v_order.wx_prepay_id, v_order.expired_at, false, null::text;
end;
$$;

-- ----------------------------------------------------------------------------
-- 7. 升级 RPC: fulfill_paid_order（支付成功同步核销优惠券并累计 used_count）
-- ----------------------------------------------------------------------------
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
  select * into v_order
    from public.payment_orders
   where public.payment_orders.out_trade_no = p_out_trade_no
   for update;

  if not found then
    return query select false, 'not_found'::text, null::uuid, null::timestamptz, null::integer, 'ORDER_NOT_FOUND'::text;
    return;
  end if;

  if v_order.status = 'paid' then
    select * into v_ent from public.user_entitlements where public.user_entitlements.user_id = v_order.user_id;
    return query select false, 'paid'::text, v_order.user_id, v_ent.membership_expires_at, v_ent.early_bird_seat_no, null::text;
    return;
  end if;

  if v_order.amount_fen <> p_paid_amount_fen then
    return query select false, v_order.status, v_order.user_id, null::timestamptz, null::integer, 'AMOUNT_MISMATCH'::text;
    return;
  end if;

  if v_order.status not in ('created', 'paying', 'closed') then
    return query select false, v_order.status, v_order.user_id, null::timestamptz, null::integer, 'INVALID_ORDER_STATE'::text;
    return;
  end if;

  select * into v_product
    from public.products
   where public.products.id = v_order.product_id
   for update;

  update public.products
     set stock_sold = stock_sold + 1
   where public.products.id = v_order.product_id
   returning * into v_product;

  -- 若订单使用了优惠券，正式核销并累加已用次数
  if v_order.coupon_id is not null then
    update public.coupon_redemptions
       set status = 'used',
           used_at = coalesce(p_paid_at, now())
     where public.coupon_redemptions.order_id = v_order.id
       and public.coupon_redemptions.status in ('locked', 'released');

    if found then
      update public.coupons
         set used_count = used_count + 1
       where public.coupons.id = v_order.coupon_id;
    end if;
  end if;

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

  v_new_expires := v_ent.membership_expires_at;
  if v_billing_type = 'subscription_days' and v_duration_days > 0 then
    v_new_expires := greatest(coalesce(v_ent.membership_expires_at, now()), now())
                     + make_interval(days => v_duration_days);
  end if;

  v_new_seat := v_ent.early_bird_seat_no;
  if v_is_early and v_new_seat is null then
    v_new_seat := v_product.stock_sold;
  end if;

  update public.payment_orders
     set status = 'paid',
         wx_transaction_id = p_wx_transaction_id,
         paid_at = coalesce(p_paid_at, now()),
         fail_reason = null
   where public.payment_orders.id = v_order.id;

  update public.user_entitlements
     set membership_expires_at = v_new_expires,
         is_lifetime = case when v_billing_type = 'lifetime' then true else is_lifetime end,
         pack_quota_remaining = pack_quota_remaining + case when v_billing_type = 'quota_pack' then v_quota_amount else 0 end,
         current_plan_code = v_order.product_code,
         early_bird_seat_no = v_new_seat
   where public.user_entitlements.user_id = v_order.user_id
   returning * into v_ent;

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
      'early_bird_seat_no', v_ent.early_bird_seat_no,
      'coupon_code', v_order.coupon_code,
      'discount_fen', v_order.discount_fen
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

-- ----------------------------------------------------------------------------
-- 8. 安全权限与 RLS（仅 service_role 可读写与执行）
-- ----------------------------------------------------------------------------
alter table public.coupons enable row level security;
alter table public.coupon_redemptions enable row level security;

revoke all on table public.coupons, public.coupon_redemptions from public, anon, authenticated;
grant all on table public.coupons, public.coupon_redemptions to service_role;

revoke all on function public.preview_coupon(uuid, text, text) from public, anon, authenticated;
revoke all on function public.create_payment_order(uuid, text, text, text, text, text, text, text, text, inet, integer, text) from public, anon, authenticated;
revoke all on function public.fulfill_paid_order(text, text, bigint, timestamptz) from public, anon, authenticated;

grant execute on function public.preview_coupon(uuid, text, text) to service_role;
grant execute on function public.create_payment_order(uuid, text, text, text, text, text, text, text, text, inet, integer, text) to service_role;
grant execute on function public.fulfill_paid_order(text, text, bigint, timestamptz) to service_role;
