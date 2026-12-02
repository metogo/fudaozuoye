"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.getPayCatalog = getPayCatalog;
exports.postPayCouponPreview = postPayCouponPreview;
exports.postPayOrders = postPayOrders;
exports.getPayOrderStatus = getPayOrderStatus;
exports.getPayOrderList = getPayOrderList;
exports.postWechatPayNotify = postWechatPayNotify;
exports.postPayFunnel = postPayFunnel;
const node_crypto_1 = require("node:crypto");
const errors_1 = require("../errors");
const request_guards_1 = require("../request-guards");
const config_1 = require("../wechat/config");
const oauth_1 = require("../wechat/oauth");
const pay_client_1 = require("../wechat/pay-client");
const pay_crypto_1 = require("../wechat/pay-crypto");
const supabase_1 = require("../wechat/supabase");
function formatYuanCompact(amountFen) {
    const fen = Math.round(Number.isFinite(amountFen) ? amountFen : 0);
    if (fen % 100 === 0)
        return String(fen / 100);
    if (fen % 10 === 0)
        return (fen / 100).toFixed(1);
    return (fen / 100).toFixed(2);
}
function formatDiscountBpsLabel(discountBps, finalAmountFen) {
    if (typeof discountBps !== "number" || !Number.isFinite(discountBps) || discountBps <= 0 || discountBps >= 10000) {
        return null;
    }
    if (discountBps < 100) {
        return typeof finalAmountFen === "number" && finalAmountFen > 0
            ? `一口价 ¥${formatYuanCompact(finalAmountFen)}`
            : "内测特价";
    }
    const fold = discountBps / 1000;
    return `${Number.isInteger(fold) ? fold : Number(fold.toFixed(1))}折`;
}
function mapCouponErrorMessage(errorCode) {
    switch (errorCode) {
        case "COUPON_EMPTY":
            return { status: 400, message: "请输入优惠码。" };
        case "COUPON_NOT_FOUND":
            return { status: 400, message: "优惠码无效或已停用，请核对后重试。" };
        case "COUPON_EXPIRED":
            return { status: 400, message: "该优惠券已过期或尚未生效。" };
        case "COUPON_EXHAUSTED":
            return { status: 409, message: "该优惠券名额已领完。" };
        case "COUPON_USER_LIMIT":
            return { status: 409, message: "你已使用过该优惠券，每人限用 1 次。" };
        case "COUPON_NOT_APPLICABLE":
            return { status: 400, message: "该优惠券不适用于当前会员档位。" };
        case "COUPON_MIN_AMOUNT":
            return { status: 400, message: "当前方案未达到该优惠券的使用门槛。" };
        case "PRODUCT_NOT_FOUND":
            return { status: 400, message: "所选会员方案暂不可用，请刷新页面重试。" };
        default:
            return { status: 400, message: "当前优惠券暂不可用，请检查后重试。" };
    }
}
function normalizeCouponCodeInput(raw) {
    return typeof raw === "string" ? raw.trim().toUpperCase() : "";
}
async function getPayCatalog(request) {
    try {
        (0, request_guards_1.assertRateLimit)(request, 90);
        if (!(0, config_1.isSupabaseConfigured)()) {
            return Response.json({ catalog: [] }, { headers: { "Cache-Control": "no-store" } });
        }
        const catalog = await (0, pay_client_1.fetchActiveCatalog)(request.signal);
        return Response.json({ catalog }, { headers: { "Cache-Control": "no-store" } });
    }
    catch (error) {
        const known = error instanceof errors_1.ServiceError ? error : null;
        return Response.json({ error: { code: known?.code ?? "CATALOG_UNAVAILABLE", message: known?.message ?? "暂时无法读取会员方案，请稍后重试。" } }, { status: known?.status ?? 503, headers: { "Cache-Control": "no-store" } });
    }
}
async function postPayCouponPreview(request) {
    try {
        (0, request_guards_1.assertSameOrigin)(request);
        (0, request_guards_1.assertContentLength)(request, 2048);
        (0, request_guards_1.assertRateLimit)(request, 40);
        if (!(0, config_1.isSupabaseConfigured)()) {
            throw new errors_1.ServiceError("优惠券服务暂未配置。", 503, "COUPON_SERVICE_UNAVAILABLE");
        }
        const body = (await request.json().catch(() => null));
        if (!body || typeof body.productCode !== "string" || !/^[a-z0-9_]{3,40}$/.test(body.productCode)) {
            throw new errors_1.ServiceError("请选择有效的会员方案。", 400, "INVALID_PRODUCT_CODE");
        }
        const couponCode = normalizeCouponCodeInput(body.couponCode);
        if (!couponCode) {
            const result = {
                valid: false,
                couponCode: "",
                couponName: null,
                discountBps: null,
                discountLabel: null,
                originalAmountFen: 0,
                discountFen: 0,
                finalAmountFen: 0,
                errorCode: "COUPON_EMPTY",
                errorMessage: "请输入优惠码。",
            };
            return Response.json(result, { headers: { "Cache-Control": "no-store" } });
        }
        if (!/^[A-Z0-9_-]{3,32}$/.test(couponCode)) {
            const result = {
                valid: false,
                couponCode,
                couponName: null,
                discountBps: null,
                discountLabel: null,
                originalAmountFen: 0,
                discountFen: 0,
                finalAmountFen: 0,
                errorCode: "COUPON_NOT_FOUND",
                errorMessage: "优惠码格式不正确，请核对后重试。",
            };
            return Response.json(result, { headers: { "Cache-Control": "no-store" } });
        }
        const auth = await (0, oauth_1.resolveWechatSession)(request).catch(() => null);
        const rows = await (0, supabase_1.supabaseRpc)("preview_coupon", {
            p_user_id: auth?.user.id ?? null,
            p_coupon_code: couponCode,
            p_product_code: body.productCode,
        }, request.signal);
        const row = Array.isArray(rows) ? rows[0] : null;
        if (!row) {
            throw new errors_1.ServiceError("暂时无法校验优惠券，请稍后重试。", 500, "COUPON_PREVIEW_FAILED");
        }
        const discountBps = typeof row.discount_bps === "number" ? row.discount_bps : row.discount_bps ? Number(row.discount_bps) : null;
        const mappedError = row.valid ? null : mapCouponErrorMessage(row.error_code);
        const result = {
            valid: Boolean(row.valid),
            couponCode: row.coupon_code || couponCode,
            couponName: row.coupon_name ?? null,
            discountBps,
            discountLabel: formatDiscountBpsLabel(discountBps, Number(row.final_amount_fen || 0)),
            originalAmountFen: Number(row.original_amount_fen || 0),
            discountFen: Number(row.discount_fen || 0),
            finalAmountFen: Number(row.final_amount_fen || 0),
            errorCode: row.error_code ?? null,
            errorMessage: mappedError?.message ?? null,
        };
        void (0, supabase_1.supabaseInsert)("funnel_events", {
            user_id: auth?.user.id ?? null,
            ab_variant: "pay",
            product_scope: "tutoring",
            event_name: "coupon_apply",
            sku_code: body.productCode,
            payload: {
                coupon_code: result.couponCode,
                valid: result.valid,
                error_code: result.errorCode,
                discount_fen: result.discountFen,
            },
        }, { prefer: "return=minimal" }).catch(() => { });
        return Response.json(result, { headers: { "Cache-Control": "no-store" } });
    }
    catch (error) {
        const known = error instanceof errors_1.ServiceError ? error : null;
        return Response.json({ error: { code: known?.code ?? "COUPON_PREVIEW_FAILED", message: known?.message ?? "暂时无法校验优惠券，请稍后重试。" } }, { status: known?.status ?? 500, headers: { "Cache-Control": "no-store" } });
    }
}
async function postPayOrders(request) {
    try {
        (0, request_guards_1.assertSameOrigin)(request);
        (0, request_guards_1.assertContentLength)(request, 4096);
        (0, request_guards_1.assertRateLimit)(request, 20);
        const auth = await (0, oauth_1.resolveWechatSession)(request);
        if (!auth) {
            throw new errors_1.ServiceError("请先微信快捷登录后再开通会员。", 401, "WECHAT_AUTH_REQUIRED");
        }
        const body = (await request.json().catch(() => null));
        if (!body || typeof body.productCode !== "string" || !/^[a-z0-9_]{3,40}$/.test(body.productCode)) {
            throw new errors_1.ServiceError("请选择有效的会员方案。", 400, "INVALID_PRODUCT_CODE");
        }
        const couponCode = normalizeCouponCodeInput(body.couponCode);
        if (couponCode && !/^[A-Z0-9_-]{3,32}$/.test(couponCode)) {
            throw new errors_1.ServiceError("优惠码格式不正确，请核对后重试。", 400, "INVALID_COUPON_CODE");
        }
        const cfg = (0, config_1.getWechatPayConfig)();
        const productCode = body.productCode;
        const abVariant = (0, config_1.normalizeAbVariant)(body.abVariant, "pay");
        const sourceProduct = body.sourceProduct === "notebook" ? "notebook" : "tutoring";
        const couponSuffix = couponCode ? `:${couponCode}` : "";
        const idempotencyKey = typeof body.idempotencyKey === "string" && body.idempotencyKey.trim().length >= 8 && body.idempotencyKey.trim().length <= 120
            ? `${auth.user.id}:${body.idempotencyKey.trim()}${couponSuffix}`
            : `${auth.user.id}:${productCode}${couponSuffix}:${(0, node_crypto_1.randomUUID)()}`;
        const outTradeNo = (0, pay_client_1.generateOutTradeNo)();
        const forwardedIp = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || null;
        const clientIp = forwardedIp && /^[0-9a-fA-F:.]+$/.test(forwardedIp) ? forwardedIp : null;
        const rpcParams = {
            p_user_id: auth.user.id,
            p_product_code: productCode,
            p_out_trade_no: outTradeNo,
            p_idempotency_key: idempotencyKey,
            p_wx_appid: cfg.appId,
            p_wx_mchid: cfg.mchId,
            p_wx_openid: auth.wxOpenid,
            p_ab_variant: abVariant,
            p_source_product: sourceProduct,
            p_client_ip: clientIp,
            p_expire_minutes: cfg.orderExpireMinutes,
        };
        if (couponCode) {
            rpcParams.p_coupon_code = couponCode;
        }
        const rows = await (0, supabase_1.supabaseRpc)("create_payment_order", rpcParams, request.signal);
        const order = Array.isArray(rows) ? rows[0] : null;
        if (!order) {
            throw new errors_1.ServiceError("创建订单失败，请稍后重试。", 500, "ORDER_CREATE_FAILED");
        }
        if (order.error_code === "EARLY_BIRD_SOLD_OUT") {
            const catalog = await (0, pay_client_1.fetchActiveCatalog)(request.signal).catch(() => []);
            return Response.json({
                error: {
                    code: "EARLY_BIRD_SOLD_OUT",
                    message: "首批 100 名早鸟名额已被抢光，已为你切换为标准年卡方案。",
                },
                catalog,
            }, { status: 409, headers: { "Cache-Control": "no-store" } });
        }
        if (order.error_code?.startsWith("COUPON_")) {
            const mapped = mapCouponErrorMessage(order.error_code);
            throw new errors_1.ServiceError(mapped.message, mapped.status, order.error_code);
        }
        if (order.error_code || !order.out_trade_no || !order.expired_at) {
            throw new errors_1.ServiceError("所选会员方案暂不可用，请刷新页面重试。", 400, order.error_code || "ORDER_CREATE_FAILED");
        }
        if (order.status === "paid") {
            return Response.json({
                outTradeNo: order.out_trade_no,
                status: "paid",
                amountFen: Number(order.amount_fen),
                reused: true,
            }, { headers: { "Cache-Control": "no-store" } });
        }
        let prepayId = order.wx_prepay_id;
        if (!prepayId) {
            const descriptionMap = {
                lite_monthly_2990: "小逗号辅导-月度轻量会员(30天)",
                annual_early_5900: "小逗号辅导-首批用户年卡(365天)",
                annual_std_9900: "小逗号辅导-年度无限会员(365天)",
            };
            const prepay = await (0, pay_client_1.createWechatJsapiPrepay)({
                outTradeNo: order.out_trade_no,
                description: descriptionMap[order.product_code] || "小逗号辅导会员服务",
                amountFen: Number(order.amount_fen),
                openid: auth.wxOpenid,
                expiredAt: new Date(order.expired_at),
                signal: request.signal,
            });
            prepayId = prepay.prepayId;
            await (0, supabase_1.supabaseUpdate)("payment_orders", `out_trade_no=eq.${encodeURIComponent(order.out_trade_no)}&status=eq.created`, { wx_prepay_id: prepayId, status: "paying" }, { prefer: "return=minimal", signal: request.signal });
        }
        const payParams = (0, pay_crypto_1.signJsapiPayParams)({
            appId: cfg.appId,
            prepayId,
            privateKeyPem: cfg.privateKeyPem,
        });
        void (0, supabase_1.supabaseInsert)("funnel_events", {
            user_id: auth.user.id,
            ab_variant: abVariant,
            product_scope: sourceProduct,
            event_name: "order_create",
            sku_code: order.product_code,
            payload: {
                out_trade_no: order.out_trade_no,
                amount_fen: Number(order.amount_fen),
                reused: order.reused,
                coupon_code: couponCode || null,
            },
        }, { prefer: "return=minimal" }).catch(() => { });
        return Response.json({
            outTradeNo: order.out_trade_no,
            productCode: order.product_code,
            amountFen: Number(order.amount_fen),
            couponCode: couponCode || null,
            status: "paying",
            reused: order.reused,
            payParams,
        }, { headers: { "Cache-Control": "no-store" } });
    }
    catch (error) {
        const known = error instanceof errors_1.ServiceError ? error : null;
        return Response.json({ error: { code: known?.code ?? "ORDER_CREATE_FAILED", message: known?.message ?? "暂时无法发起微信支付，请稍后重试。" } }, { status: known?.status ?? 500, headers: { "Cache-Control": "no-store" } });
    }
}
async function getPayOrderStatus(request) {
    try {
        (0, request_guards_1.assertRateLimit)(request, 60);
        const auth = await (0, oauth_1.resolveWechatSession)(request);
        if (!auth) {
            throw new errors_1.ServiceError("请先微信快捷登录。", 401, "WECHAT_AUTH_REQUIRED");
        }
        const url = new URL(request.url);
        const outTradeNo = url.searchParams.get("outTradeNo")?.trim() ?? "";
        const shouldSync = url.searchParams.get("sync") === "1";
        if (!outTradeNo || !/^[A-Za-z0-9_-]{6,32}$/.test(outTradeNo)) {
            throw new errors_1.ServiceError("订单号格式不正确。", 400, "INVALID_ORDER_NO");
        }
        const rows = await (0, supabase_1.supabaseSelect)("payment_orders", `select=id,out_trade_no,user_id,product_code,product_snapshot,amount_fen,status,wx_prepay_id,wx_transaction_id,paid_at,created_at&out_trade_no=eq.${encodeURIComponent(outTradeNo)}&user_id=eq.${encodeURIComponent(auth.user.id)}&limit=1`, request.signal);
        const order = rows[0];
        if (!order) {
            throw new errors_1.ServiceError("未找到对应订单。", 404, "ORDER_NOT_FOUND");
        }
        let status = order.status;
        let paidAt = order.paid_at;
        // Fallback active query to WeChat Pay if webhook notification hasn't arrived yet.
        if (shouldSync && (status === "created" || status === "paying")) {
            try {
                const wxOrder = await (0, pay_client_1.queryWechatOrderByOutTradeNo)(outTradeNo, request.signal);
                if (wxOrder.tradeState === "SUCCESS" && wxOrder.transactionId && wxOrder.amountTotalFen !== null) {
                    const fulfilled = await (0, supabase_1.supabaseRpc)("fulfill_paid_order", {
                        p_out_trade_no: outTradeNo,
                        p_wx_transaction_id: wxOrder.transactionId,
                        p_paid_amount_fen: wxOrder.amountTotalFen,
                        p_paid_at: wxOrder.successTime || new Date().toISOString(),
                    }, request.signal);
                    if (fulfilled[0]?.order_status === "paid") {
                        status = "paid";
                        paidAt = wxOrder.successTime || new Date().toISOString();
                    }
                }
                else if (wxOrder.tradeState === "CLOSED" || wxOrder.tradeState === "REVOKED") {
                    status = "closed";
                    await (0, supabase_1.supabaseUpdate)("payment_orders", `out_trade_no=eq.${encodeURIComponent(outTradeNo)}&status=in.(created,paying)`, { status: "closed", closed_at: new Date().toISOString(), fail_reason: wxOrder.tradeState }, { prefer: "return=minimal", signal: request.signal }).catch(() => { });
                }
            }
            catch {
                // Active query failure is non-fatal; return current DB state so client can retry polling.
            }
        }
        const refreshedSession = status === "paid" ? await (0, oauth_1.resolveWechatSession)(request).catch(() => auth) : auth;
        return Response.json({
            outTradeNo: order.out_trade_no,
            productCode: order.product_code,
            productName: order.product_snapshot?.name || order.product_code,
            isEarlyBird: Boolean(order.product_snapshot?.early_bird),
            amountFen: Number(order.amount_fen),
            status,
            paidAt,
            entitlement: refreshedSession?.entitlement ?? auth.entitlement,
        }, { headers: { "Cache-Control": "no-store" } });
    }
    catch (error) {
        const known = error instanceof errors_1.ServiceError ? error : null;
        return Response.json({ error: { code: known?.code ?? "ORDER_STATUS_FAILED", message: known?.message ?? "暂时无法查询订单状态" } }, { status: known?.status ?? 500, headers: { "Cache-Control": "no-store" } });
    }
}
async function getPayOrderList(request) {
    try {
        (0, request_guards_1.assertRateLimit)(request, 30);
        const auth = await (0, oauth_1.resolveWechatSession)(request);
        if (!auth) {
            throw new errors_1.ServiceError("请先微信快捷登录。", 401, "WECHAT_AUTH_REQUIRED");
        }
        const rows = await (0, supabase_1.supabaseSelect)("payment_orders", `select=id,out_trade_no,user_id,product_code,product_snapshot,amount_fen,status,paid_at,created_at&user_id=eq.${encodeURIComponent(auth.user.id)}&order=created_at.desc&limit=20`, request.signal);
        const orders = rows.map((row) => ({
            outTradeNo: row.out_trade_no,
            productCode: row.product_code,
            productName: row.product_snapshot?.name || row.product_code,
            amountFen: Number(row.amount_fen),
            status: row.status,
            paidAt: row.paid_at,
            createdAt: row.created_at,
            isEarlyBird: Boolean(row.product_snapshot?.early_bird),
        }));
        return Response.json({ orders }, { headers: { "Cache-Control": "no-store" } });
    }
    catch (error) {
        const known = error instanceof errors_1.ServiceError ? error : null;
        return Response.json({ error: { code: known?.code ?? "ORDER_LIST_FAILED", message: known?.message ?? "暂时无法读取订单记录" } }, { status: known?.status ?? 500, headers: { "Cache-Control": "no-store" } });
    }
}
async function postWechatPayNotify(request) {
    const rawBody = await request.text();
    const timestamp = request.headers.get("wechatpay-timestamp") ?? "";
    const nonce = request.headers.get("wechatpay-nonce") ?? "";
    const signature = request.headers.get("wechatpay-signature") ?? "";
    const serial = request.headers.get("wechatpay-serial") ?? "";
    let cfg;
    try {
        cfg = (0, config_1.getWechatPayConfig)();
    }
    catch {
        return Response.json({ code: "FAIL", message: "微信支付未配置" }, { status: 500 });
    }
    let envelope;
    try {
        envelope = JSON.parse(rawBody);
    }
    catch {
        return Response.json({ code: "FAIL", message: "报文格式错误" }, { status: 400 });
    }
    const eventId = envelope.id?.trim() || `unknown_${Date.now()}`;
    const eventType = envelope.event_type?.trim() || "UNKNOWN";
    const signatureVerified = (0, pay_crypto_1.verifyWechatSignature)({
        timestamp,
        nonce,
        body: rawBody,
        signatureBase64: signature,
        serial,
        verifyKeys: cfg.verifyKeys,
    });
    if (!signatureVerified) {
        void (0, supabase_1.supabaseInsert)("payment_webhook_events", {
            wx_event_id: `bad_sig_${eventId}_${Date.now()}`,
            event_type: eventType,
            resource_type: envelope.resource_type ?? null,
            signature_verified: false,
            raw_headers: { timestamp, nonce, serial },
            raw_body: rawBody.slice(0, 16_000),
            process_status: "failed",
            error_message: "SIGNATURE_VERIFICATION_FAILED",
        }, { prefer: "return=minimal" }).catch(() => { });
        return Response.json({ code: "FAIL", message: "签名验证失败" }, { status: 401 });
    }
    let decrypted;
    try {
        const resource = envelope.resource;
        if (!resource?.ciphertext || !resource?.nonce)
            throw new Error("缺少回调加密资源");
        const plain = (0, pay_crypto_1.decryptWechatResource)({
            ciphertext: resource.ciphertext,
            nonce: resource.nonce,
            associatedData: resource.associated_data,
            apiV3Key: cfg.apiV3Key,
        });
        decrypted = JSON.parse(plain);
    }
    catch (error) {
        return Response.json({ code: "FAIL", message: error instanceof Error ? error.message : "解密失败" }, { status: 400 });
    }
    // Event-level idempotency insert
    let duplicateEvent = false;
    try {
        await (0, supabase_1.supabaseInsert)("payment_webhook_events", {
            wx_event_id: eventId,
            event_type: eventType,
            resource_type: envelope.resource_type ?? null,
            out_trade_no: decrypted.out_trade_no ?? null,
            wx_transaction_id: decrypted.transaction_id ?? null,
            signature_verified: true,
            raw_headers: { timestamp, nonce, serial },
            raw_body: rawBody.slice(0, 16_000),
            decrypted_payload: decrypted,
            process_status: "received",
        }, { prefer: "return=minimal" });
    }
    catch (error) {
        if (error instanceof supabase_1.SupabaseClientError && error.pgCode === "23505") {
            duplicateEvent = true;
        }
        else {
            return Response.json({ code: "FAIL", message: "写入回调日志失败" }, { status: 500 });
        }
    }
    if (duplicateEvent) {
        return Response.json({ code: "SUCCESS", message: "成功" }, { status: 200 });
    }
    if (eventType !== "TRANSACTION.SUCCESS" ||
        decrypted.trade_state !== "SUCCESS" ||
        !decrypted.out_trade_no ||
        !decrypted.transaction_id ||
        typeof decrypted.amount?.total !== "number") {
        await (0, supabase_1.supabaseUpdate)("payment_webhook_events", `wx_event_id=eq.${encodeURIComponent(eventId)}`, { process_status: "ignored", processed_at: new Date().toISOString() }, { prefer: "return=minimal" }).catch(() => { });
        return Response.json({ code: "SUCCESS", message: "成功" }, { status: 200 });
    }
    try {
        const fulfilled = await (0, supabase_1.supabaseRpc)("fulfill_paid_order", {
            p_out_trade_no: decrypted.out_trade_no,
            p_wx_transaction_id: decrypted.transaction_id,
            p_paid_amount_fen: decrypted.amount.total,
            p_paid_at: decrypted.success_time || new Date().toISOString(),
        });
        const row = Array.isArray(fulfilled) ? fulfilled[0] : null;
        if (!row || row.error_code) {
            await (0, supabase_1.supabaseUpdate)("payment_webhook_events", `wx_event_id=eq.${encodeURIComponent(eventId)}`, {
                process_status: "failed",
                error_message: row?.error_code || "FULFILL_EMPTY",
                processed_at: new Date().toISOString(),
            }, { prefer: "return=minimal" }).catch(() => { });
            return Response.json({ code: "FAIL", message: row?.error_code || "履约失败" }, { status: 500 });
        }
        await (0, supabase_1.supabaseUpdate)("payment_webhook_events", `wx_event_id=eq.${encodeURIComponent(eventId)}`, { process_status: "processed", processed_at: new Date().toISOString() }, { prefer: "return=minimal" }).catch(() => { });
        if (row.applied && row.user_id) {
            void (0, supabase_1.supabaseInsert)("funnel_events", {
                user_id: row.user_id,
                ab_variant: "pay",
                product_scope: "tutoring",
                event_name: "pay_success",
                payload: {
                    out_trade_no: decrypted.out_trade_no,
                    amount_fen: decrypted.amount.total,
                    early_bird_seat_no: row.early_bird_seat_no,
                },
            }, { prefer: "return=minimal" }).catch(() => { });
        }
        return Response.json({ code: "SUCCESS", message: "成功" }, { status: 200 });
    }
    catch (error) {
        await (0, supabase_1.supabaseUpdate)("payment_webhook_events", `wx_event_id=eq.${encodeURIComponent(eventId)}`, {
            process_status: "failed",
            error_message: error instanceof Error ? error.message.slice(0, 300) : "FULFILL_EXCEPTION",
            processed_at: new Date().toISOString(),
        }, { prefer: "return=minimal" }).catch(() => { });
        return Response.json({ code: "FAIL", message: "履约处理异常" }, { status: 500 });
    }
}
const ALLOWED_FUNNEL_EVENTS = new Set([
    "visit",
    "non_wechat_guide",
    "non_wechat_copy_link",
    "login_click",
    "quota_hit",
    "paywall_open",
    "sku_click",
    "coupon_apply",
    "pay_cancel",
    "pay_success_view",
    "community_copy",
]);
async function postPayFunnel(request) {
    try {
        (0, request_guards_1.assertSameOrigin)(request);
        (0, request_guards_1.assertContentLength)(request, 2048);
        (0, request_guards_1.assertRateLimit)(request, 90);
        if (!(0, config_1.isSupabaseConfigured)())
            return Response.json({ ok: true }, { headers: { "Cache-Control": "no-store" } });
        const body = (await request.json().catch(() => null));
        if (!body || typeof body.eventName !== "string" || !ALLOWED_FUNNEL_EVENTS.has(body.eventName)) {
            return Response.json({ ok: false }, { status: 400, headers: { "Cache-Control": "no-store" } });
        }
        const auth = await (0, oauth_1.resolveWechatSession)(request).catch(() => null);
        await (0, supabase_1.supabaseInsert)("funnel_events", {
            user_id: auth?.user.id ?? null,
            anon_id: typeof body.anonId === "string" ? body.anonId.slice(0, 64) : null,
            ab_variant: (0, config_1.normalizeAbVariant)(body.abVariant, "pay"),
            product_scope: body.productScope === "notebook" ? "notebook" : "tutoring",
            event_name: body.eventName,
            sku_code: typeof body.skuCode === "string" ? body.skuCode.slice(0, 40) : null,
            payload: body.payload && typeof body.payload === "object" && !Array.isArray(body.payload) ? body.payload : {},
        }, { prefer: "return=minimal", signal: request.signal }).catch(() => { });
        return Response.json({ ok: true }, { headers: { "Cache-Control": "no-store" } });
    }
    catch {
        return Response.json({ ok: true }, { headers: { "Cache-Control": "no-store" } });
    }
}
