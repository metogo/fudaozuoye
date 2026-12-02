"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.generateOutTradeNo = generateOutTradeNo;
exports.toWechatRfc3339 = toWechatRfc3339;
exports.createWechatJsapiPrepay = createWechatJsapiPrepay;
exports.queryWechatOrderByOutTradeNo = queryWechatOrderByOutTradeNo;
exports.fetchActiveCatalog = fetchActiveCatalog;
const node_crypto_1 = require("node:crypto");
const errors_1 = require("../errors");
const config_1 = require("./config");
const pay_crypto_1 = require("./pay-crypto");
const supabase_1 = require("./supabase");
const WECHAT_PAY_API_ORIGIN = "https://api.mch.weixin.qq.com";
const WECHAT_PAY_TIMEOUT_MS = 10_000;
function generateOutTradeNo(now = new Date()) {
    const beijing = new Date(now.getTime() + 8 * 3_600_000);
    const stamp = beijing.toISOString().replace(/[-:T.Z]/g, "").slice(0, 14);
    const suffix = (0, node_crypto_1.randomBytes)(5).toString("hex").toUpperCase();
    return `FDZY${stamp}${suffix}`;
}
function toWechatRfc3339(date) {
    const beijing = new Date(date.getTime() + 8 * 3_600_000);
    return `${beijing.toISOString().slice(0, 19)}+08:00`;
}
async function createWechatJsapiPrepay(input) {
    const cfg = (0, config_1.getWechatPayConfig)();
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
    const authorization = (0, pay_crypto_1.buildWechatPayAuthorization)({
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
    let response;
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
    }
    catch {
        throw new errors_1.ServiceError("连接微信支付服务超时，请稍后重试。", 503, "WECHAT_PAY_UNAVAILABLE", true);
    }
    const parsed = (await response.json().catch(() => null));
    if (!response.ok || !parsed?.prepay_id) {
        throw new errors_1.ServiceError(parsed?.message ? `拉起微信支付失败：${parsed.message}` : "拉起微信支付失败，请稍后重试。", 502, parsed?.code || "WECHAT_PREPAY_FAILED", true);
    }
    return { prepayId: parsed.prepay_id };
}
async function queryWechatOrderByOutTradeNo(outTradeNo, signal) {
    const cfg = (0, config_1.getWechatPayConfig)();
    const canonicalUrl = `/v3/pay/transactions/out-trade-no/${encodeURIComponent(outTradeNo)}?mchid=${encodeURIComponent(cfg.mchId)}`;
    const authorization = (0, pay_crypto_1.buildWechatPayAuthorization)({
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
    let response;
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
    }
    catch {
        throw new errors_1.ServiceError("查询微信支付状态超时，请稍后重试。", 503, "WECHAT_QUERY_TIMEOUT", true);
    }
    const parsed = (await response.json().catch(() => null));
    if (!response.ok || !parsed?.trade_state) {
        throw new errors_1.ServiceError(parsed?.message || "暂时无法查询微信支付状态。", 502, "WECHAT_QUERY_FAILED", true);
    }
    return {
        outTradeNo: parsed.out_trade_no || outTradeNo,
        tradeState: parsed.trade_state,
        transactionId: parsed.transaction_id ?? null,
        amountTotalFen: typeof parsed.amount?.total === "number" ? parsed.amount.total : null,
        successTime: parsed.success_time ?? null,
    };
}
async function fetchActiveCatalog(signal) {
    const rows = await (0, supabase_1.supabaseRpc)("get_active_catalog", {}, signal);
    if (!Array.isArray(rows))
        return [];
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
