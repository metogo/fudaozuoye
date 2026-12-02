-- ============================================================================
-- 增量迁移：优惠券支持固定一口价（例如内测 1 毛钱体验券 YIMAOQIAN）
-- 执行方式：在 Supabase Dashboard -> SQL Editor 直接执行
-- ============================================================================

alter table public.coupons
  add column if not exists fixed_final_amount_fen bigint
  check (fixed_final_amount_fen is null or fixed_final_amount_fen >= 1);

insert into public.coupons (
  code, name, discount_bps, fixed_final_amount_fen, applicable_product_codes,
  max_total_uses, max_uses_per_user, is_public_selectable, is_active, metadata
) values (
  'YIMAOQIAN',
  '内测 1 毛体验券',
  1,
  10,
  null,
  30,
  10,
  false,
  true,
  '{"discount_label":"一口价 ¥0.1","tier":"internal_test_10fen"}'::jsonb
)
on conflict (code) do update
   set fixed_final_amount_fen = excluded.fixed_final_amount_fen,
       discount_bps = excluded.discount_bps,
       name = excluded.name,
       max_total_uses = excluded.max_total_uses,
       max_uses_per_user = excluded.max_uses_per_user,
       is_active = true;

-- 更新 preview_coupon：若配置了 fixed_final_amount_fen，则任意档位实付精确为该分值（如 10 分 = ¥0.1）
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

  if v_coupon.fixed_final_amount_fen is not null then
    v_final := greatest(least(v_product.price_fen, v_coupon.fixed_final_amount_fen), 1);
  else
    v_final := greatest(round((v_product.price_fen::numeric * v_coupon.discount_bps::numeric) / 10000.0)::bigint, 1);
  end if;
  v_discount := greatest(v_product.price_fen - v_final, 0);

  return query
  select true, v_coupon.id, v_coupon.code, v_coupon.name, v_coupon.discount_bps,
         v_product.price_fen, v_discount, v_final, null::text;
end;
$$;

-- 更新 create_payment_order：支持 fixed_final_amount_fen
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
  select * into v_existing
    from public.payment_orders
   where public.payment_orders.idempotency_key = p_idempotency_key;

  if found and coalesce(v_existing.coupon_code, '') = coalesce(v_coupon_code, '') then
    return query
    select v_existing.id, v_existing.out_trade_no, v_existing.product_code, v_existing.amount_fen,
           v_existing.status, v_existing.wx_prepay_id, v_existing.expired_at, true, null::text;
    return;
  end if;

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

    if v_coupon.fixed_final_amount_fen is not null then
      v_final_fen := greatest(least(v_original_fen, v_coupon.fixed_final_amount_fen), 1);
    else
      v_final_fen := greatest(round((v_original_fen::numeric * v_coupon.discount_bps::numeric) / 10000.0)::bigint, 1);
    end if;
    v_discount_fen := greatest(v_original_fen - v_final_fen, 0);
    v_coupon_snapshot := jsonb_build_object(
      'id', v_coupon.id,
      'code', v_coupon.code,
      'name', v_coupon.name,
      'discount_bps', v_coupon.discount_bps,
      'fixed_final_amount_fen', v_coupon.fixed_final_amount_fen,
      'discount_fen', v_discount_fen
    );
  end if;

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

grant execute on function public.preview_coupon(uuid, text, text) to service_role;
grant execute on function public.create_payment_order(uuid, text, text, text, text, text, text, text, text, inet, integer, text) to service_role;
