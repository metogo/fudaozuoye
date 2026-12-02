import { randomBytes } from "node:crypto";
import { ServiceError } from "../errors";
import { getWechatPayConfig } from "./config";
import { buildWechatPayAuthorization } from "./pay-crypto";
import { supabaseRpc } from "./supabase";
import type { CatalogProduct } from "./types";

const WECHAT_PAY_API_ORIGIN = "https://api.mch.weixin.qq.com";
const WECHAT_PAY_TIMEOUT_MS = 10_000;

export function generateOutTradeNo(now = new Date()): string {
  const beijing = new Date(now.getTime() + 8 * 3_600_000);
  const stamp = beijing.toISOString().replace(/[-:T.Z]/g, "").slice(0, 14);
  const suffix = randomBytes(5).toString("hex").toUpperCase();
  return `FDZY${stamp}${suffix}`;
}

export function toWechatRfc3339(date: Date): string {
  const beijing = new Date(date.getTime() + 8 * 3_600_000);
  return `${beijing.toISOString().slice(0, 19)}+08:00`;
}

interface WechatPrepayResponse {
  prepay_id?: string;
  code?: string;
  message?: string;
}

export async function createWechatJsapiPrepay(input: {
  outTradeNo: string;
  description: string;
  amountFen: number;
  openid: string;
  expiredAt: Date;
  signal?: AbortSignal;
}): Promise<{ prepayId: string }> {
  const cfg = getWechatPayConfig();
  const canonicalUrl = "/v3/pay/transactions/jsapi";
  const payload = {
    appid: cfg.appId,
    mchid: cfg.mchId,
    description: input.description.slice(0, 120),
    out_trade_no: input.outTradeNo,
    time_expire: toWechatRfc3339(input.expiredAt),
    notify_url: cfg.notifyUrl,
    amount: {
      total: input.amountFen,
      currency: "CNY",
    },
    payer: {
      openid: input.openid,
    },
  };
  const body = JSON.stringify(payload);
  const authorization = buildWechatPayAuthorization({
    method: "POST",
    canonicalUrl,
    body,
    mchId: cfg.mchId,
    serialNo: cfg.serialNo,
    privateKeyPem: cfg.privateKeyPem,
  });

  const signal = input.signal
    ? AbortSignal.any([input.signal, AbortSignal.timeout(WECHAT_PAY_TIMEOUT_MS)])
    : AbortSignal.timeout(WECHAT_PAY_TIMEOUT_MS);

  let response: Response;
  try {
    response = await fetch(`${WECHAT_PAY_API_ORIGIN}${canonicalUrl}`, {
      method: "POST",
      headers: {
        Authorization: authorization,
        Accept: "application/json",
        "Content-Type": "application/json",
        "User-Agent": "fudaozuoye-learning-api/1.0",
      },
      body,
      signal,
    });
  } catch {
    throw new ServiceError("连接微信支付服务超时，请稍后重试。", 503, "WECHAT_PAY_UNAVAILABLE", true);
  }

  const parsed = (await response.json().catch(() => null)) as WechatPrepayResponse | null;
  if (!response.ok || !parsed?.prepay_id) {
    throw new ServiceError(
      parsed?.message ? `拉起微信支付失败：${parsed.message}` : "拉起微信支付失败，请稍后重试。",
      502,
      parsed?.code || "WECHAT_PREPAY_FAILED",
      true,
    );
  }

  return { prepayId: parsed.prepay_id };
}

export interface WechatOrderQueryResult {
  outTradeNo: string;
  tradeState: "SUCCESS" | "REFUND" | "NOTPAY" | "CLOSED" | "REVOKED" | "USERPAYING" | "PAYERROR" | string;
  transactionId: string | null;
  amountTotalFen: number | null;
  successTime: string | null;
}

export async function queryWechatOrderByOutTradeNo(
  outTradeNo: string,
  signal?: AbortSignal,
): Promise<WechatOrderQueryResult> {
  const cfg = getWechatPayConfig();
  const canonicalUrl = `/v3/pay/transactions/out-trade-no/${encodeURIComponent(outTradeNo)}?mchid=${encodeURIComponent(cfg.mchId)}`;
  const authorization = buildWechatPayAuthorization({
    method: "GET",
    canonicalUrl,
    body: "",
    mchId: cfg.mchId,
    serialNo: cfg.serialNo,
    privateKeyPem: cfg.privateKeyPem,
  });

  const mergedSignal = signal
    ? AbortSignal.any([signal, AbortSignal.timeout(WECHAT_PAY_TIMEOUT_MS)])
    : AbortSignal.timeout(WECHAT_PAY_TIMEOUT_MS);

  let response: Response;
  try {
    response = await fetch(`${WECHAT_PAY_API_ORIGIN}${canonicalUrl}`, {
      method: "GET",
      headers: {
        Authorization: authorization,
        Accept: "application/json",
        "User-Agent": "fudaozuoye-learning-api/1.0",
      },
      signal: mergedSignal,
    });
  } catch {
    throw new ServiceError("查询微信支付状态超时，请稍后重试。", 503, "WECHAT_QUERY_TIMEOUT", true);
  }

  const parsed = (await response.json().catch(() => null)) as {
    out_trade_no?: string;
    trade_state?: string;
    transaction_id?: string;
    success_time?: string;
    amount?: { total?: number };
    message?: string;
  } | null;

  if (!response.ok || !parsed?.trade_state) {
    throw new ServiceError(parsed?.message || "暂时无法查询微信支付状态。", 502, "WECHAT_QUERY_FAILED", true);
  }

  return {
    outTradeNo: parsed.out_trade_no || outTradeNo,
    tradeState: parsed.trade_state,
    transactionId: parsed.transaction_id ?? null,
    amountTotalFen: typeof parsed.amount?.total === "number" ? parsed.amount.total : null,
    successTime: parsed.success_time ?? null,
  };
}

interface CatalogRow {
  product_id: string;
  code: string;
  name: string;
  badge_text: string | null;
  description: string;
  tier_group: "lite" | "annual";
  billing_type: "subscription_days" | "quota_pack" | "lifetime";
  duration_days: number;
  quota_amount: number;
  price_fen: number;
  original_price_fen: number | null;
  stock_limit: number | null;
  stock_sold: number;
  stock_remaining: number | null;
  is_early_bird: boolean;
  sort_order: number;
}

export async function fetchActiveCatalog(signal?: AbortSignal): Promise<CatalogProduct[]> {
  const rows = await supabaseRpc<CatalogRow[]>("get_active_catalog", {}, signal);
  if (!Array.isArray(rows)) return [];
  return rows.map((row) => ({
    productId: row.product_id,
    code: row.code,
    name: row.name,
    badgeText: row.badge_text,
    description: row.description,
    tierGroup: row.tier_group,
    billingType: row.billing_type,
    durationDays: Number(row.duration_days) || 0,
    quotaAmount: Number(row.quota_amount) || 0,
    priceFen: Number(row.price_fen),
    originalPriceFen: row.original_price_fen === null ? null : Number(row.original_price_fen),
    stockLimit: row.stock_limit === null ? null : Number(row.stock_limit),
    stockSold: Number(row.stock_sold) || 0,
    stockRemaining: row.stock_remaining === null ? null : Number(row.stock_remaining),
    isEarlyBird: Boolean(row.is_early_bird),
    sortOrder: Number(row.sort_order) || 0,
  }));
}
