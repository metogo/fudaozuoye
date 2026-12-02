-- ============================================================================
-- 补丁：修复 PL/pgSQL returns table 字段名与表列名冲突 (PostgreSQL 42702)
-- 在 Supabase Dashboard -> SQL Editor 直接全文执行即可，无需重建表或清数据
-- ============================================================================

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
  select * into v_existing
    from public.payment_orders
   where public.payment_orders.idempotency_key = p_idempotency_key;

  if found then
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

  if v_product.stock_limit is not null then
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
  insert into public.user_entitlements (user_id)
  values (p_user_id)
  on conflict (user_id) do nothing;

  select * into v_ent
    from public.user_entitlements
   where public.user_entitlements.user_id = p_user_id
   for update;

  v_is_member := v_ent.is_lifetime or (v_ent.membership_expires_at is not null and v_ent.membership_expires_at > now());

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

  insert into public.question_usage_logs (
    user_id, product_scope, entry_id, input_hash, deduct_source, ab_variant
  ) values (
    p_user_id, p_product_scope, p_entry_id, p_input_hash, v_source, coalesce(nullif(p_ab_variant, ''), 'pay')
  );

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
