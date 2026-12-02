-- ============================================================================
-- 增量迁移：微信用户表补充微信昵称、头像及可获取的用户资料字段
-- 执行方式：在 Supabase Dashboard -> SQL Editor 直接全文执行（兼容已有用户数据）
-- ============================================================================

-- 1. 增量扩展 users 表字段
alter table public.users
  add column if not exists wx_nickname text,
  add column if not exists wx_sex smallint,
  add column if not exists wx_province text,
  add column if not exists wx_city text,
  add column if not exists wx_country text,
  add column if not exists wx_language text,
  add column if not exists wx_privilege jsonb not null default '[]'::jsonb,
  add column if not exists wx_is_snapshot_user boolean not null default false,
  add column if not exists wx_oauth_scope text,
  add column if not exists wx_raw_profile jsonb not null default '{}'::jsonb,
  add column if not exists wx_profile_synced_at timestamptz;

create index if not exists idx_users_wx_nickname
  on public.users (wx_nickname)
  where wx_nickname is not null;

-- 2. 升级 upsert_wechat_user RPC：
--    - 当微信返回有效昵称/头像时自动落库并更新 display_name / avatar_url
--    - 若本次处于微信快照模式 (p_is_snapshot_user = true)，绝不覆盖已有的真实微信昵称/头像
--    - 保留微信返回的全部原始资料字段到 wx_raw_profile，便于后续排查与运营分析
drop function if exists public.upsert_wechat_user(text, text, text, text);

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
begin
  select (value)::text::integer
    into v_default_free
    from public.app_config
   where key = 'free_quota_default';
  v_default_free := coalesce(v_default_free, 5);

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

revoke all on function public.upsert_wechat_user(text, text, text, text, text, text, smallint, text, text, text, text, jsonb, boolean, text, jsonb) from public, anon, authenticated;
grant execute on function public.upsert_wechat_user(text, text, text, text, text, text, smallint, text, text, text, text, jsonb, boolean, text, jsonb) to service_role;
