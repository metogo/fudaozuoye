# 微信快捷登录与微信支付（JSAPI v3）数据库设计说明

对应可执行 SQL：[20261201_wechat_auth_pay_init.sql](../supabase/migrations/20261201_wechat_auth_pay_init.sql)  
对应环境变量清单：[.env.wechat-pay.example](../.env.wechat-pay.example)

---

## 一、核心业务规格（已确认）

| 项目 | 规格 |
| --- | --- |
| 登录方式 | 微信公众号 OAuth2 静默登录（`snsapi_base`），AppID `wx4667ad515e70e4fc` |
| 用户唯一标识 | 微信 `openid`（预留 `unionid` 字段） |
| 权益覆盖范围 | 辅导作业主应用 (`tutoring`) + 同域错题本 (`notebook`) 共用账号与权益 |
| 免费体验额度 | 新用户总计 **5 题**（仅开启新题扣次；同题追问/图谱/练习/导出不扣次） |
| 探针档（方案 A） | `lite_monthly_2990`：**¥29.9 / 30 天无限用** |
| 首批早鸟主档 | `annual_early_5900`：**¥59 / 365 天无限用**（划线原价 ¥99，限量 **前 100 名**） |
| 满额自动切换 | 第 100 名早鸟锁满/售罄后，目录 RPC 自动切换为 `annual_std_9900`（**¥99 / 365 天无限用**） |
| 私域引流 | 支付成功页 + 会员中心展示主理人微信/群二维码，并为早鸟用户分配 `early_bird_seat_no` 席位号 |
| AB 内测隔离 | URL 参数 `?pay_ab=1` 走付费内测流，默认/无参走原流程 |

---

## 二、表关系总览

```text
users (1) ──< (N) user_sessions
  │
  ├── (1:1) user_entitlements          # 当前权益快照（O(1) 鉴权）
  ├── (1:N) entitlement_ledger         # 不可篡改权益账本（审计/对账）
  ├── (1:N) question_usage_logs        # 辅导作业 + 错题本统一扣次幂等流水
  ├── (1:N) funnel_events              # AB 与价格探针转化漏斗
  └── (1:N) payment_orders ──< (N) payment_refunds
                 │
                 ├── (N:1) products    # SKU 配置与早鸟 100 名库存
                 └── (1:N) payment_webhook_events  # 微信异步通知原始日志与幂等去重
```

---

## 三、专业支付设计关键保障

### 1. 订单状态机与金额校验
- `payment_orders.status` 严格限制在 `created -> paying -> paid -> refunding -> refunded` 及异常终态 `closed / failed`。
- 所有金额使用整数分 `BIGINT`（`2990`、`5900`、`9900`）。
- 下单时把商品价格、时长、早鸟标记写入 `product_snapshot`，即使后续调整商品价格或文案，老订单履约与财务对账仍完全以成交快照为准。
- 支付回调履约（`fulfill_paid_order`）强制校验 `v_order.amount_fen = p_paid_amount_fen`，金额不符直接拦截并记录 `AMOUNT_MISMATCH`。

### 2. 早鸟 100 名并发防超卖 & 已付款永不丢单
- **下单锁位防超卖**：`create_payment_order` 先 `FOR UPDATE` 锁定 `products` 行，自动清理已超过 15 分钟未付款的过期单，再判断 `stock_sold + 未过期待付订单数 < 100`；一旦满 100，立即拒绝新开 59 元单并返回 `EARLY_BIRD_SOLD_OUT`，前端自动刷新为 99 元年卡。
- **履约永不拒收真钱**：若极低概率出现某用户在订单过期临界点已在微信侧扣款成功，`fulfill_paid_order` 仍会正常履约发放 365 天权益并记入 `stock_sold`，绝不因为硬约束报错导致“扣了钱没给会员”。

### 3. 回调幂等 + 主动查单双保险
- 微信支付回调可能重发多次：
  1. `payment_webhook_events.wx_event_id` 唯一约束先做事件级去重并保留原始密文、验签结果与解密 JSON；
  2. `fulfill_paid_order` 在事务行锁内判断 `status = 'paid'` 时直接幂等返回；
  3. `entitlement_ledger.idempotency_key = 'grant_order:' || out_trade_no` 做第三层账本级幂等兜底。
- 前端收到微信 JSAPI 返回 `ok` 后轮询查单，如异步通知延迟，后端主动向微信查单并走同一个 `fulfill_paid_order` RPC，确保不会丢单也不会重复叠加天数。

### 4. 解题扣次全站幂等（辅导作业 + 错题本）
- `consume_question_quota` 以 `entry_id` 为全局唯一幂等键：
  - 网络重发 / 重新识别复用 `entry_id` 不重复扣次；
  - 篡改 `input_hash` 试图换题复用直接返回 `ENTRY_MISMATCH`；
  - 扣次优先级：`有效会员（无限次） > 免费 5 题 > 次卡包`；
  - 辅导作业传入 `product_scope = 'tutoring'`，错题本传入 `product_scope = 'notebook'`，共享同一份 5 题体验额度和会员有效期。

### 5. 数据安全（RLS）
- 全部 11 张表开启 Row Level Security，且不配置任何 `anon` / `authenticated` 读写策略；所有 RPC 函数仅向 `service_role` 授予 `EXECUTE`。
- 前端只请求同源 `/api/*`，绝不接触 `SUPABASE_SERVICE_ROLE_KEY`。

---

## 四、内测期常用分析 SQL（可直接在 Supabase SQL Editor 运行）

### 1. 查看两档定价探针转化对比（29.9 vs 59 vs 99）
```sql
select
  product_code,
  count(*) filter (where status in ('created', 'paying', 'paid', 'closed')) as orders_created,
  count(*) filter (where status = 'paid') as orders_paid,
  round(sum(amount_fen) filter (where status = 'paid') / 100.0, 2) as revenue_yuan,
  round(
    100.0 * count(*) filter (where status = 'paid') / nullif(count(*), 0),
    1
  ) as pay_conversion_pct
from public.payment_orders
where ab_variant = 'pay'
group by product_code
order by orders_paid desc;
```

### 2. 查看早鸟 100 席实时剩余情况
```sql
select * from public.get_active_catalog();
```

### 3. 查看用户在辅导作业 vs 错题本的扣次与撞墙分布
```sql
select
  product_scope,
  deduct_source,
  count(*) as total_questions,
  count(distinct user_id) as unique_users
from public.question_usage_logs
group by product_scope, deduct_source
order by product_scope, deduct_source;
```

### 4. 查看 B 组核心转化漏斗
```sql
select
  event_name,
  count(*) as total_events,
  count(distinct coalesce(user_id::text, anon_id)) as unique_visitors
from public.funnel_events
where ab_variant = 'pay'
group by event_name
order by unique_visitors desc;
```
