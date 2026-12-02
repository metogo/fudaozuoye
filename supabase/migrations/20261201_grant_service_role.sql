-- ============================================================================
-- 补充授权：为 Supabase service_role 显式授予 11 张支付/用户表及序列权限
-- 说明：主建表脚本已同步更新；如果你已执行过初版建表脚本，在 SQL Editor 补跑本段即可。
-- ============================================================================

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
