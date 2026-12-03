-- ============================================================================
-- 增量迁移：
--   1. 全量用户 7 天免费会员试用期（到期后自动转为免费用户，保留完整 5 次免费额度）
--   2. 拍照解题（single_question）与整页批改（sheet_check）图片 COS 存档表 (photo_uploads)
-- 适用数据库：Supabase (PostgreSQL 15+)
-- 执行方式：在 Supabase Dashboard -> SQL Editor 直接全文执行（幂等、兼容已有用户数据）
-- ============================================================================

-- ============================================================================
-- 一、7 天会员试用期配置与表结构扩展
-- ============================================================================

insert into public.app_config (key, value, description) values
  ('trial_days_default', '7'::jsonb, '新用户及未试用老用户默认赠送的免费会员试用天数（到期后自动转为免费用户并保留 5 次免费额度）')
on conflict (key) do update
  set value = excluded.value,
      description = excluded.description,
      updated_at = now();

-- 1. user_entitlements 增加试用起止时间，与正式付费会员 membership_expires_at 解耦
alter table public.user_entitlements
  add column if not exists trial_started_at timestamptz,
  add column if not exists trial_expires_at timestamptz;

create index if not exists idx_user_entitlements_trial_expires
  on public.user_entitlements (trial_expires_at desc)
  where trial_expires_at is not null;

-- 2. 扩展账本 change_type 与扣次流水 deduct_source 约束，允许记录试用发放与试用放行
alter table public.entitlement_ledger
  drop constraint if exists entitlement_ledger_change_type_check;
alter table public.entitlement_ledger
  add constraint entitlement_ledger_change_type_check
  check (change_type in ('init_free', 'grant_trial', 'grant_purchase', 'consume_question', 'revoke_refund', 'manual_adjust'));

alter table public.question_usage_logs
  drop constraint if exists question_usage_logs_deduct_source_check;
alter table public.question_usage_logs
  add constraint question_usage_logs_deduct_source_check
  check (deduct_source in ('membership', 'trial', 'free', 'pack'));

-- 3. 存量非付费用户一次性补发 7 天会员试用，并重置已消耗的免费次数（确保 7 天试用结束后完整恢复 5 次）
do $$
declare
  v_trial_days integer := 7;
  v_default_free integer := 5;
begin
  select (value)::text::integer into v_trial_days from public.app_config where key = 'trial_days_default';
  v_trial_days := greatest(coalesce(v_trial_days, 7), 0);

  select (value)::text::integer into v_default_free from public.app_config where key = 'free_quota_default';
  v_default_free := greatest(coalesce(v_default_free, 5), 0);

  if v_trial_days > 0 then
    with granted as (
      update public.user_entitlements ue
         set trial_started_at = now(),
             trial_expires_at = now() + make_interval(days => v_trial_days),
             free_quota_total = greatest(ue.free_quota_total, v_default_free),
             free_quota_used = 0
       where ue.trial_started_at is null
         and ue.is_lifetime = false
         and (ue.membership_expires_at is null or ue.membership_expires_at <= now())
      returning ue.user_id, ue.trial_expires_at, ue.free_quota_total
    )
    insert into public.entitlement_ledger (
      user_id, change_type, delta_days, delta_quota, balance_after,
      ref_type, ref_id, idempotency_key, note
    )
    select
      g.user_id,
      'grant_trial',
      v_trial_days,
      0,
      jsonb_build_object(
        'trial_expires_at', g.trial_expires_at,
        'free_quota_total', g.free_quota_total,
        'free_quota_used', 0
      ),
      'system',
      g.user_id::text,
      'grant_trial:backfill:' || g.user_id::text,
      '上线 7 天会员试用活动：为存量非付费用户补发 7 天试用并保留完整免费体验额度'
    from granted g
    on conflict (idempotency_key) do nothing;
  end if;
end $$;

-- 4. 升级 upsert_wechat_user：新用户自动开启 7 天会员试用 + 预留 5 次免费额度（到期后自动接续）
drop function if exists public.upsert_wechat_user(text, text, text, text, text, text, smallint, text, text, text, text, jsonb, boolean, text, jsonb);

create or replace function public.upsert_wechat_user(
  p_openid text,
  p_unionid text default null,
  p_ab_variant text default 'pay',
  p_source_product text default 'tutoring',
  p_nickname text default null,
  p_avatar_url text default null,
  p_sex smallint default null,
  p_province text default null,
  p_city text default null,
  p_country text default null,
  p_language text default null,
  p_privilege jsonb default null,
  p_is_snapshot_user boolean default false,
  p_oauth_scope text default null,
  p_raw_profile jsonb default null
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
  early_bird_seat_no integer,
  trial_started_at timestamptz,
  trial_expires_at timestamptz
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
  v_trial_days integer := 7;
  v_suffix text;
  v_clean_unionid text := nullif(trim(coalesce(p_unionid, '')), '');
  v_clean_nickname text := nullif(trim(coalesce(p_nickname, '')), '');
  v_clean_avatar text := nullif(trim(coalesce(p_avatar_url, '')), '');
  v_clean_province text := nullif(trim(coalesce(p_province, '')), '');
  v_clean_city text := nullif(trim(coalesce(p_city, '')), '');
  v_clean_country text := nullif(trim(coalesce(p_country, '')), '');
  v_clean_language text := nullif(trim(coalesce(p_language, '')), '');
  v_clean_scope text := nullif(trim(coalesce(p_oauth_scope, '')), '');
  v_is_snapshot boolean := coalesce(p_is_snapshot_user, false);
  v_has_profile boolean := (v_clean_nickname is not null or v_clean_avatar is not null or (p_raw_profile is not null and p_raw_profile <> '{}'::jsonb));
  v_initial_display text;
  v_trial_start timestamptz;
  v_trial_end timestamptz;
begin
  select (value)::text::integer
    into v_default_free
    from public.app_config
   where key = 'free_quota_default';
  v_default_free := greatest(coalesce(v_default_free, 5), 0);

  select (value)::text::integer
    into v_trial_days
    from public.app_config
   where key = 'trial_days_default';
  v_trial_days := greatest(coalesce(v_trial_days, 7), 0);

  v_suffix := upper(substr(md5(p_openid), 1, 4));
  v_initial_display := coalesce(v_clean_nickname, '小逗号同学·' || v_suffix);

  insert into public.users (
    wx_openid,
    wx_unionid,
    display_name,
    avatar_url,
    wx_nickname,
    wx_sex,
    wx_province,
    wx_city,
    wx_country,
    wx_language,
    wx_privilege,
    wx_is_snapshot_user,
    wx_oauth_scope,
    wx_raw_profile,
    wx_profile_synced_at,
    first_ab_variant,
    source_product,
    last_login_at
  )
  values (
    p_openid,
    v_clean_unionid,
    v_initial_display,
    v_clean_avatar,
    v_clean_nickname,
    p_sex,
    v_clean_province,
    v_clean_city,
    v_clean_country,
    v_clean_language,
    coalesce(p_privilege, '[]'::jsonb),
    v_is_snapshot,
    v_clean_scope,
    coalesce(p_raw_profile, '{}'::jsonb),
    case when v_has_profile then now() else null end,
    coalesce(nullif(p_ab_variant, ''), 'pay'),
    coalesce(nullif(p_source_product, ''), 'tutoring'),
    now()
  )
  on conflict (wx_openid) do update
    set wx_unionid = coalesce(excluded.wx_unionid, public.users.wx_unionid),
        wx_nickname = case
          when not v_is_snapshot and v_clean_nickname is not null then v_clean_nickname
          when public.users.wx_nickname is null and v_clean_nickname is not null then v_clean_nickname
          else public.users.wx_nickname
        end,
        display_name = case
          when not v_is_snapshot and v_clean_nickname is not null then v_clean_nickname
          when public.users.wx_nickname is null and v_clean_nickname is not null then v_clean_nickname
          else public.users.display_name
        end,
        avatar_url = case
          when not v_is_snapshot and v_clean_avatar is not null then v_clean_avatar
          when public.users.avatar_url is null and v_clean_avatar is not null then v_clean_avatar
          else public.users.avatar_url
        end,
        wx_sex = case
          when not v_is_snapshot and p_sex is not null then p_sex
          else coalesce(public.users.wx_sex, p_sex)
        end,
        wx_province = case
          when not v_is_snapshot and v_clean_province is not null then v_clean_province
          else coalesce(public.users.wx_province, v_clean_province)
        end,
        wx_city = case
          when not v_is_snapshot and v_clean_city is not null then v_clean_city
          else coalesce(public.users.wx_city, v_clean_city)
        end,
        wx_country = case
          when not v_is_snapshot and v_clean_country is not null then v_clean_country
          else coalesce(public.users.wx_country, v_clean_country)
        end,
        wx_language = case
          when not v_is_snapshot and v_clean_language is not null then v_clean_language
          else coalesce(public.users.wx_language, v_clean_language)
        end,
        wx_privilege = case
          when not v_is_snapshot and p_privilege is not null then p_privilege
          else public.users.wx_privilege
        end,
        wx_is_snapshot_user = case
          when not v_is_snapshot and v_has_profile then false
          when public.users.wx_profile_synced_at is null then v_is_snapshot
          else public.users.wx_is_snapshot_user
        end,
        wx_oauth_scope = coalesce(v_clean_scope, public.users.wx_oauth_scope),
        wx_raw_profile = case
          when not v_is_snapshot and p_raw_profile is not null and p_raw_profile <> '{}'::jsonb then p_raw_profile
          when (public.users.wx_raw_profile is null or public.users.wx_raw_profile = '{}'::jsonb) and p_raw_profile is not null then p_raw_profile
          else public.users.wx_raw_profile
        end,
        wx_profile_synced_at = case
          when not v_is_snapshot and v_has_profile then now()
          when public.users.wx_profile_synced_at is null and v_has_profile then now()
          else public.users.wx_profile_synced_at
        end,
        last_login_at = now()
  returning * into v_user;

  if v_trial_days > 0 then
    v_trial_start := now();
    v_trial_end := now() + make_interval(days => v_trial_days);
  end if;

  insert into public.user_entitlements (
    user_id, free_quota_total, free_quota_used, trial_started_at, trial_expires_at
  )
  values (
    v_user.id, v_default_free, 0, v_trial_start, v_trial_end
  )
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
      jsonb_build_object(
        'free_quota_total', v_default_free,
        'free_quota_used', 0,
        'trial_expires_at', v_trial_end
      ),
      'system',
      v_user.id::text,
      'init_free:' || v_user.id::text,
      '新用户首次登录预留 5 次免费体验题数（7 天试用到期后接续）'
    ) on conflict (idempotency_key) do nothing;

    if v_trial_days > 0 then
      insert into public.entitlement_ledger (
        user_id, change_type, delta_days, delta_quota, balance_after,
        ref_type, ref_id, idempotency_key, note
      ) values (
        v_user.id,
        'grant_trial',
        v_trial_days,
        0,
        jsonb_build_object(
          'trial_started_at', v_trial_start,
          'trial_expires_at', v_trial_end,
          'free_quota_total', v_default_free,
          'free_quota_used', 0
        ),
        'system',
        v_user.id::text,
        'grant_trial:' || v_user.id::text,
        '新用户首次登录赠送 7 天免费会员试用'
      ) on conflict (idempotency_key) do nothing;
    end if;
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
    v_ent.early_bird_seat_no,
    v_ent.trial_started_at,
    v_ent.trial_expires_at;
end;
$$;

-- 5. 升级 fulfill_paid_order：若用户在试用期内提前购买正式会员，顺延保留剩余试用天数不吃亏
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
  v_base_time timestamptz;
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
    v_base_time := greatest(
      coalesce(v_ent.membership_expires_at, now()),
      coalesce(v_ent.trial_expires_at, now()),
      now()
    );
    v_new_expires := v_base_time + make_interval(days => v_duration_days);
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

-- 6. 升级 consume_question_quota：
--    优先级：正式付费会员 (membership) > 7 天会员试用 (trial，不扣免费 5 次) > 免费 5 次 (free) > 次卡加油包 (pack)
drop function if exists public.consume_question_quota(uuid, text, text, text, text);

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
  is_paid_member boolean,
  is_trial boolean,
  membership_expires_at timestamptz,
  trial_expires_at timestamptz,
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
  v_is_paid_member boolean := false;
  v_is_trial boolean := false;
  v_is_member boolean := false;
  v_source text;
  v_default_free integer := 5;
  v_trial_days integer := 7;
begin
  select (value)::text::integer into v_default_free from public.app_config where key = 'free_quota_default';
  v_default_free := greatest(coalesce(v_default_free, 5), 0);

  select (value)::text::integer into v_trial_days from public.app_config where key = 'trial_days_default';
  v_trial_days := greatest(coalesce(v_trial_days, 7), 0);

  insert into public.user_entitlements (
    user_id,
    free_quota_total,
    free_quota_used,
    trial_started_at,
    trial_expires_at
  )
  values (
    p_user_id,
    v_default_free,
    0,
    case when v_trial_days > 0 then now() else null end,
    case when v_trial_days > 0 then now() + make_interval(days => v_trial_days) else null end
  )
  on conflict (user_id) do nothing;

  select * into v_ent
    from public.user_entitlements
   where public.user_entitlements.user_id = p_user_id
   for update;

  v_is_paid_member := v_ent.is_lifetime or (v_ent.membership_expires_at is not null and v_ent.membership_expires_at > now());
  v_is_trial := (not v_is_paid_member) and (v_ent.trial_expires_at is not null and v_ent.trial_expires_at > now());
  v_is_member := v_is_paid_member or v_is_trial;

  -- 幂等检查：相同 entry_id 重试绝不重复扣次
  select * into v_existing
    from public.question_usage_logs
   where public.question_usage_logs.entry_id = p_entry_id;

  if found then
    if v_existing.user_id <> p_user_id or v_existing.input_hash <> p_input_hash then
      return query
      select false, null::text, v_ent.free_quota_total, v_ent.free_quota_used,
             greatest(v_ent.free_quota_total - v_ent.free_quota_used, 0),
             v_ent.pack_quota_remaining, v_is_member, v_is_paid_member, v_is_trial,
             v_ent.membership_expires_at, v_ent.trial_expires_at, 'ENTRY_MISMATCH'::text;
      return;
    end if;

    return query
    select true, v_existing.deduct_source, v_ent.free_quota_total, v_ent.free_quota_used,
           greatest(v_ent.free_quota_total - v_ent.free_quota_used, 0),
           v_ent.pack_quota_remaining, v_is_member, v_is_paid_member, v_is_trial,
           v_ent.membership_expires_at, v_ent.trial_expires_at, 'IDEMPOTENT_REUSE'::text;
    return;
  end if;

  if v_is_paid_member then
    v_source := 'membership';
  elsif v_is_trial then
    -- 7 天试用期内不消耗 free_quota_used，确保到期后完整恢复 5 次免费额度
    v_source := 'trial';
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
           0, 0, false, false, false, v_ent.membership_expires_at, v_ent.trial_expires_at, 'QUOTA_EXHAUSTED'::text;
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
         v_ent.pack_quota_remaining, v_is_member, v_is_paid_member, v_is_trial,
         v_ent.membership_expires_at, v_ent.trial_expires_at, 'OK'::text;
end;
$$;

revoke all on function public.upsert_wechat_user(text, text, text, text, text, text, smallint, text, text, text, text, jsonb, boolean, text, jsonb) from public, anon, authenticated;
grant execute on function public.upsert_wechat_user(text, text, text, text, text, text, smallint, text, text, text, text, jsonb, boolean, text, jsonb) to service_role;

revoke all on function public.fulfill_paid_order(text, text, bigint, timestamptz) from public, anon, authenticated;
grant execute on function public.fulfill_paid_order(text, text, bigint, timestamptz) to service_role;

revoke all on function public.consume_question_quota(uuid, text, text, text, text) from public, anon, authenticated;
grant execute on function public.consume_question_quota(uuid, text, text, text, text) to service_role;

-- ============================================================================
-- 二、用户上传图片 COS 存档表 (photo_uploads)
--     upload_type 明确区分：
--       - 'single_question' : 拍照解题（单题）
--       - 'sheet_check'     : 整页批改（整页作业/试卷）
-- ============================================================================

create table if not exists public.photo_uploads (
  id uuid primary key default gen_random_uuid(),
  user_id uuid references public.users(id) on delete set null,
  upload_type text not null check (upload_type in ('single_question', 'sheet_check')),
  product_scope text not null default 'tutoring' check (product_scope in ('tutoring', 'notebook')),
  entry_id text,
  image_sha256 text not null,
  cos_path text not null,
  cos_url text not null,
  cloud_file_id text,
  download_url text,
  mime_type text not null,
  size_bytes integer not null check (size_bytes > 0),
  subject text,
  grade_band text,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create index if not exists idx_photo_uploads_type_created
  on public.photo_uploads (upload_type, created_at desc);

create index if not exists idx_photo_uploads_user_created
  on public.photo_uploads (user_id, created_at desc)
  where user_id is not null;

create index if not exists idx_photo_uploads_sha256
  on public.photo_uploads (image_sha256);

create unique index if not exists uq_photo_uploads_entry_type
  on public.photo_uploads (entry_id, upload_type)
  where entry_id is not null;

alter table public.photo_uploads enable row level security;
revoke all on table public.photo_uploads from public, anon, authenticated;
grant all on table public.photo_uploads to service_role;
