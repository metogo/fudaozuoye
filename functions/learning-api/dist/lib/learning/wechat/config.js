"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.decodePemEnv = decodePemEnv;
exports.isSupabaseConfigured = isSupabaseConfigured;
exports.getSupabaseConfig = getSupabaseConfig;
exports.isWechatOAuthConfigured = isWechatOAuthConfigured;
exports.getWechatCookieName = getWechatCookieName;
exports.getWechatOAuthConfig = getWechatOAuthConfig;
exports.isWechatPayConfigured = isWechatPayConfigured;
exports.getWechatPayConfig = getWechatPayConfig;
exports.getPayAbQueryParam = getPayAbQueryParam;
exports.getDefaultAbVariant = getDefaultAbVariant;
exports.normalizeAbVariant = normalizeAbVariant;
exports.getPrivateCommunityConfig = getPrivateCommunityConfig;
const errors_1 = require("../errors");
function readEnv(name) {
    return process.env[name]?.trim() ?? "";
}
function readFirstEnv(...names) {
    for (const name of names) {
        const value = readEnv(name);
        if (value)
            return value;
    }
    return "";
}
function defaultPublicOrigin() {
    const configured = readFirstEnv("WECHAT_PUBLIC_ORIGIN", "MEMBERSHIP_PUBLIC_ORIGIN");
    if (configured && /^https?:\/\//i.test(configured))
        return configured.replace(/\/$/, "");
    return "https://fudaozuoye.com";
}
function decodePemEnv(rawValue, base64Value) {
    for (const candidate of [base64Value.trim(), rawValue.trim()]) {
        if (!candidate)
            continue;
        const unescaped = candidate.replace(/\\n/g, "\n").trim();
        if (unescaped.includes("BEGIN "))
            return unescaped;
        const decoded = Buffer.from(candidate.replace(/\s+/g, ""), "base64").toString("utf8").trim();
        if (decoded.includes("BEGIN "))
            return decoded;
    }
    return "";
}
function isSupabaseConfigured() {
    return Boolean(readEnv("SUPABASE_URL") && readEnv("SUPABASE_SERVICE_ROLE_KEY"));
}
function getSupabaseConfig() {
    const url = readEnv("SUPABASE_URL").replace(/\/$/, "");
    const serviceRoleKey = readEnv("SUPABASE_SERVICE_ROLE_KEY");
    if (!url || !serviceRoleKey) {
        throw new errors_1.ServiceError("会员与支付数据服务尚未配置", 503, "SUPABASE_NOT_CONFIGURED");
    }
    const parsedTimeout = Number(readEnv("SUPABASE_TIMEOUT_MS"));
    const timeoutMs = Number.isFinite(parsedTimeout) && parsedTimeout >= 1000 && parsedTimeout <= 30_000 ? parsedTimeout : 8000;
    return { url, serviceRoleKey, timeoutMs };
}
function isWechatOAuthConfigured() {
    return Boolean(readEnv("WECHAT_APP_ID") && readEnv("WECHAT_APP_SECRET"));
}
function getWechatCookieName() {
    return readEnv("WECHAT_AUTH_COOKIE_NAME") || "fdzy_wx_session";
}
function getWechatOAuthConfig() {
    const appId = readEnv("WECHAT_APP_ID");
    const appSecret = readEnv("WECHAT_APP_SECRET");
    const callbackUrl = readEnv("WECHAT_OAUTH_CALLBACK_URL") || `${defaultPublicOrigin()}/api/auth/wechat/callback`;
    if (!appId || !appSecret) {
        throw new errors_1.ServiceError("微信登录服务尚未配置完成", 503, "WECHAT_OAUTH_NOT_CONFIGURED");
    }
    const rawScope = readEnv("WECHAT_OAUTH_SCOPE");
    const scope = rawScope === "snsapi_base" ? "snsapi_base" : "snsapi_userinfo";
    const ttlRaw = Number(readEnv("WECHAT_AUTH_SESSION_TTL_DAYS"));
    const sessionTtlDays = Number.isFinite(ttlRaw) && ttlRaw >= 1 && ttlRaw <= 365 ? Math.floor(ttlRaw) : 30;
    return {
        appId,
        appSecret,
        scope,
        callbackUrl,
        cookieName: getWechatCookieName(),
        sessionTtlDays,
    };
}
function isWechatPayConfigured() {
    const privateKeyPem = decodePemEnv(readFirstEnv("WECHAT_PAY_PRIVATE_KEY", "WECHAT_PRIVATE_KEY"), readEnv("WECHAT_PAY_PRIVATE_KEY_BASE64"));
    const verifyKeys = collectWechatVerifyKeys();
    return Boolean(isSupabaseConfigured() &&
        readEnv("WECHAT_APP_ID") &&
        readFirstEnv("WECHAT_PAY_MCH_ID", "WECHAT_MCH_ID") &&
        readFirstEnv("WECHAT_PAY_SERIAL_NO", "WECHAT_MERCHANT_SERIAL") &&
        readFirstEnv("WECHAT_PAY_API_V3_KEY", "WECHAT_API_V3_KEY") &&
        privateKeyPem &&
        verifyKeys.length > 0);
}
function collectWechatVerifyKeys() {
    const keys = [];
    const pubKeyId = readEnv("WECHAT_PAY_PUBLIC_KEY_ID");
    const pubKeyPem = decodePemEnv(readFirstEnv("WECHAT_PAY_PUBLIC_KEY", "WECHAT_PUBLIC_KEY"), readEnv("WECHAT_PAY_PUBLIC_KEY_BASE64"));
    if (pubKeyId && pubKeyPem)
        keys.push({ serial: pubKeyId, pem: pubKeyPem });
    const certSerial = readEnv("WECHAT_PAY_PLATFORM_CERT_SERIAL_NO");
    const certPem = decodePemEnv(readEnv("WECHAT_PAY_PLATFORM_CERT"), readEnv("WECHAT_PAY_PLATFORM_CERT_BASE64"));
    if (certSerial && certPem)
        keys.push({ serial: certSerial, pem: certPem });
    return keys;
}
function getWechatPayConfig() {
    const appId = readEnv("WECHAT_APP_ID");
    const mchId = readFirstEnv("WECHAT_PAY_MCH_ID", "WECHAT_MCH_ID");
    const serialNo = readFirstEnv("WECHAT_PAY_SERIAL_NO", "WECHAT_MERCHANT_SERIAL");
    const apiV3Key = readFirstEnv("WECHAT_PAY_API_V3_KEY", "WECHAT_API_V3_KEY");
    const privateKeyPem = decodePemEnv(readFirstEnv("WECHAT_PAY_PRIVATE_KEY", "WECHAT_PRIVATE_KEY"), readEnv("WECHAT_PAY_PRIVATE_KEY_BASE64"));
    const verifyKeys = collectWechatVerifyKeys();
    const notifyUrl = readEnv("WECHAT_PAY_NOTIFY_URL") || `${defaultPublicOrigin()}/api/pay/wechat/notify`;
    if (!appId || !mchId || !serialNo || !apiV3Key || !privateKeyPem || verifyKeys.length === 0) {
        throw new errors_1.ServiceError("微信支付服务尚未配置完成", 503, "WECHAT_PAY_NOT_CONFIGURED");
    }
    if (Buffer.byteLength(apiV3Key, "utf8") !== 32) {
        throw new errors_1.ServiceError("微信支付 API v3 密钥长度配置异常", 500, "WECHAT_PAY_CONFIG_INVALID");
    }
    const rawExpire = Number(readEnv("WECHAT_PAY_ORDER_EXPIRE_MINUTES"));
    const orderExpireMinutes = Number.isFinite(rawExpire) && rawExpire >= 5 && rawExpire <= 120 ? Math.floor(rawExpire) : 15;
    return {
        appId,
        mchId,
        serialNo,
        apiV3Key,
        privateKeyPem,
        verifyKeys,
        notifyUrl,
        orderExpireMinutes,
    };
}
function getPayAbQueryParam() {
    return readEnv("PAY_AB_QUERY_PARAM") || "pay_ab";
}
function getDefaultAbVariant() {
    const forceLegacy = readEnv("PAY_AB_FORCE_LEGACY").toLowerCase();
    if (forceLegacy === "true" || forceLegacy === "1")
        return "legacy";
    return "pay";
}
function normalizeAbVariant(raw, fallback = getDefaultAbVariant()) {
    if (typeof raw !== "string")
        return fallback;
    const value = raw.trim().toLowerCase();
    if (value === "pay" || value === "1" || value === "b" || value === "paid")
        return "pay";
    if (value === "legacy" || value === "0" || value === "a" || value === "free")
        return "legacy";
    return fallback;
}
function getPrivateCommunityConfig() {
    return {
        wechatId: readEnv("NEXT_PUBLIC_PRIVATE_COMMUNITY_WECHAT_ID") || readEnv("PRIVATE_COMMUNITY_WECHAT_ID"),
        qrUrl: readEnv("NEXT_PUBLIC_PRIVATE_COMMUNITY_QR_URL") || readEnv("PRIVATE_COMMUNITY_QR_URL") || "/brand/founder-wechat-qr.png?v=2",
        title: readEnv("NEXT_PUBLIC_PRIVATE_COMMUNITY_TITLE") || "加入首批用户专属反馈群",
        desc: readEnv("NEXT_PUBLIC_PRIVATE_COMMUNITY_DESC") || "添加主理人微信，辅导遇到卡点或想要新功能，直接优先安排",
    };
}
