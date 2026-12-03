"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.normalizeAutoAction = normalizeAutoAction;
exports.createOAuthState = createOAuthState;
exports.verifyOAuthState = verifyOAuthState;
exports.buildWechatAuthorizeUrl = buildWechatAuthorizeUrl;
exports.exchangeWechatCode = exchangeWechatCode;
exports.fetchWechatUserInfo = fetchWechatUserInfo;
exports.hashSessionToken = hashSessionToken;
exports.extractCookieValue = extractCookieValue;
exports.buildSessionSetCookie = buildSessionSetCookie;
exports.buildClearSessionCookie = buildClearSessionCookie;
exports.buildEntitlement = buildEntitlement;
exports.loginOrRegisterWechatUser = loginOrRegisterWechatUser;
exports.resolveWechatSession = resolveWechatSession;
exports.revokeWechatSession = revokeWechatSession;
const node_crypto_1 = require("node:crypto");
const errors_1 = require("../errors");
const config_1 = require("./config");
const supabase_1 = require("./supabase");
const OAUTH_STATE_TTL_SECONDS = 600;
const WECHAT_OAUTH_TIMEOUT_MS = 8000;
const ACTION_TO_CODE = {
    none: "0",
    paywall: "1",
    pay_lite_monthly_2990: "2",
    pay_annual_early_5900: "3",
    pay_annual_std_9900: "4",
    sheet_check: "5",
};
const CODE_TO_ACTION = {
    "0": "none",
    "1": "paywall",
    "2": "pay_lite_monthly_2990",
    "3": "pay_annual_early_5900",
    "4": "pay_annual_std_9900",
    "5": "sheet_check",
};
function stateSecret() {
    const configured = process.env.SESSION_STATE_SECRET?.trim() || process.env.WECHAT_APP_SECRET?.trim();
    if (!configured && process.env.NODE_ENV === "production") {
        throw new errors_1.ServiceError("服务端会话密钥未配置", 500, "SESSION_SECRET_MISSING");
    }
    return (0, node_crypto_1.createHash)("sha256").update(configured || "wechat-oauth-dev-only-secret").digest();
}
function normalizeAutoAction(raw) {
    if (typeof raw !== "string")
        return "none";
    if (raw === "paywall")
        return "paywall";
    if (raw === "pay:lite_monthly_2990" || raw === "pay_lite_monthly_2990")
        return "pay_lite_monthly_2990";
    if (raw === "pay:annual_early_5900" || raw === "pay_annual_early_5900")
        return "pay_annual_early_5900";
    if (raw === "pay:annual_std_9900" || raw === "pay_annual_std_9900")
        return "pay_annual_std_9900";
    if (raw === "sheet_check")
        return "sheet_check";
    return "none";
}
/**
 * Compact [A-Za-z0-9_-] state strictly under WeChat's 128-byte limit.
 */
function createOAuthState(input, nowSeconds = Math.floor(Date.now() / 1000)) {
    const ab = input.abVariant === "pay" ? "p" : "l";
    const src = input.sourceProduct === "notebook" ? "n" : "t";
    const act = ACTION_TO_CODE[input.autoAction] ?? "0";
    const expHex = (nowSeconds + OAUTH_STATE_TTL_SECONDS).toString(16);
    const nonce = (0, node_crypto_1.randomBytes)(4).toString("hex");
    const body = `v1_${ab}_${src}_${act}_${expHex}_${nonce}`;
    const sig = (0, node_crypto_1.createHmac)("sha256", stateSecret()).update(body).digest("hex").slice(0, 24);
    return `${body}_${sig}`;
}
function verifyOAuthState(raw, nowSeconds = Math.floor(Date.now() / 1000)) {
    if (!raw || raw.length > 120)
        return null;
    const parts = raw.split("_");
    if (parts.length !== 7)
        return null;
    const [version, ab, src, act, expHex, nonce, sig] = parts;
    if (version !== "v1" || (ab !== "p" && ab !== "l") || (src !== "t" && src !== "n") || !(act in CODE_TO_ACTION)) {
        return null;
    }
    const exp = Number.parseInt(expHex, 16);
    if (!Number.isFinite(exp) || exp < nowSeconds || exp > nowSeconds + OAUTH_STATE_TTL_SECONDS + 60)
        return null;
    const body = `${version}_${ab}_${src}_${act}_${expHex}_${nonce}`;
    const expected = (0, node_crypto_1.createHmac)("sha256", stateSecret()).update(body).digest("hex").slice(0, 24);
    const actualBuf = Buffer.from(sig, "utf8");
    const expectedBuf = Buffer.from(expected, "utf8");
    if (actualBuf.length !== expectedBuf.length || !(0, node_crypto_1.timingSafeEqual)(actualBuf, expectedBuf))
        return null;
    return {
        abVariant: ab === "p" ? "pay" : "legacy",
        sourceProduct: src === "n" ? "notebook" : "tutoring",
        autoAction: CODE_TO_ACTION[act],
    };
}
function buildWechatAuthorizeUrl(state) {
    const cfg = (0, config_1.getWechatOAuthConfig)();
    const params = new URLSearchParams({
        appid: cfg.appId,
        redirect_uri: cfg.callbackUrl,
        response_type: "code",
        scope: cfg.scope,
        state,
    });
    return `https://open.weixin.qq.com/connect/oauth2/authorize?${params.toString()}#wechat_redirect`;
}
function normalizeHttpsUrl(raw) {
    if (typeof raw !== "string")
        return null;
    const trimmed = raw.trim();
    if (!trimmed)
        return null;
    if (trimmed.startsWith("http://"))
        return `https://${trimmed.slice(7)}`;
    if (trimmed.startsWith("https://"))
        return trimmed;
    return null;
}
function cleanOptionalText(raw, maxLen = 128) {
    if (typeof raw !== "string")
        return null;
    const trimmed = raw.trim();
    return trimmed ? trimmed.slice(0, maxLen) : null;
}
async function exchangeWechatCode(code, signal) {
    const cfg = (0, config_1.getWechatOAuthConfig)();
    const params = new URLSearchParams({
        appid: cfg.appId,
        secret: cfg.appSecret,
        code,
        grant_type: "authorization_code",
    });
    const mergedSignal = signal
        ? AbortSignal.any([signal, AbortSignal.timeout(WECHAT_OAUTH_TIMEOUT_MS)])
        : AbortSignal.timeout(WECHAT_OAUTH_TIMEOUT_MS);
    let response;
    try {
        response = await fetch(`https://api.weixin.qq.com/sns/oauth2/access_token?${params.toString()}`, {
            method: "GET",
            signal: mergedSignal,
        });
    }
    catch {
        throw new errors_1.ServiceError("微信登录授权超时，请重新点击微信登录。", 503, "WECHAT_OAUTH_TIMEOUT", true);
    }
    const data = (await response.json().catch(() => null));
    if (!response.ok || !data?.openid || data.errcode) {
        throw new errors_1.ServiceError(data?.errcode === 40029 || data?.errcode === 40163
            ? "微信登录授权已过期，请重新登录。"
            : "微信快捷登录失败，请稍后重试。", 401, "WECHAT_OAUTH_FAILED", true);
    }
    return {
        openid: data.openid,
        unionid: cleanOptionalText(data.unionid, 128),
        accessToken: cleanOptionalText(data.access_token, 512),
        scope: cleanOptionalText(data.scope, 64),
        isSnapshotUser: data.is_snapshotuser === 1 || data.is_snapshotuser === true,
    };
}
async function fetchWechatUserInfo(input) {
    const params = new URLSearchParams({
        access_token: input.accessToken,
        openid: input.openid,
        lang: "zh_CN",
    });
    const mergedSignal = input.signal
        ? AbortSignal.any([input.signal, AbortSignal.timeout(WECHAT_OAUTH_TIMEOUT_MS)])
        : AbortSignal.timeout(WECHAT_OAUTH_TIMEOUT_MS);
    try {
        const response = await fetch(`https://api.weixin.qq.com/sns/userinfo?${params.toString()}`, {
            method: "GET",
            signal: mergedSignal,
        });
        const data = (await response.json().catch(() => null));
        if (!response.ok || !data || typeof data.errcode === "number") {
            return null;
        }
        const rawSex = typeof data.sex === "number" && Number.isInteger(data.sex) ? data.sex : null;
        const privilege = Array.isArray(data.privilege)
            ? data.privilege.filter((item) => typeof item === "string" && item.trim().length > 0).slice(0, 20)
            : [];
        return {
            nickname: cleanOptionalText(data.nickname, 80),
            avatarUrl: normalizeHttpsUrl(data.headimgurl),
            unionid: cleanOptionalText(data.unionid, 128),
            sex: rawSex,
            province: cleanOptionalText(data.province, 64),
            city: cleanOptionalText(data.city, 64),
            country: cleanOptionalText(data.country, 64),
            language: cleanOptionalText(data.language, 32),
            privilege,
            rawProfile: data,
        };
    }
    catch {
        // Non-fatal: login still succeeds with openid even if userinfo endpoint times out.
        return null;
    }
}
function hashSessionToken(token) {
    return (0, node_crypto_1.createHash)("sha256").update(`fdzy-wx-session-v1:${token}`).digest("hex");
}
function extractCookieValue(request, cookieName) {
    const cookieHeader = request.headers.get("cookie");
    if (!cookieHeader)
        return null;
    for (const part of cookieHeader.split(";")) {
        const trimmed = part.trim();
        if (trimmed.startsWith(`${cookieName}=`)) {
            const value = trimmed.slice(cookieName.length + 1).trim();
            return value || null;
        }
    }
    return null;
}
function buildSessionSetCookie(token, maxAgeSeconds, secure) {
    const cookieName = (0, config_1.getWechatCookieName)();
    return `${cookieName}=${token}; Path=/; Max-Age=${maxAgeSeconds}; HttpOnly; SameSite=Lax${secure ? "; Secure" : ""}`;
}
function buildClearSessionCookie(secure) {
    const cookieName = (0, config_1.getWechatCookieName)();
    return `${cookieName}=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax${secure ? "; Secure" : ""}`;
}
function buildEntitlement(row, nowMs = Date.now()) {
    const expiresMs = row.membership_expires_at ? Date.parse(row.membership_expires_at) : NaN;
    const isPaidMember = Boolean(row.is_lifetime || (Number.isFinite(expiresMs) && expiresMs > nowMs));
    const trialExpiresMs = row.trial_expires_at ? Date.parse(row.trial_expires_at) : NaN;
    const isTrial = !isPaidMember && Number.isFinite(trialExpiresMs) && trialExpiresMs > nowMs;
    const trialDaysRemaining = isTrial ? Math.max(1, Math.ceil((trialExpiresMs - nowMs) / 86_400_000)) : 0;
    const isMember = isPaidMember || isTrial;
    const freeTotal = Math.max(0, Number(row.free_quota_total) || 0);
    const freeUsed = Math.max(0, Number(row.free_quota_used) || 0);
    return {
        isMember,
        isPaidMember,
        isTrial,
        isLifetime: Boolean(row.is_lifetime),
        membershipExpiresAt: row.membership_expires_at,
        trialStartedAt: row.trial_started_at ?? null,
        trialExpiresAt: row.trial_expires_at ?? null,
        trialDaysRemaining,
        freeQuotaTotal: freeTotal,
        freeQuotaUsed: freeUsed,
        freeQuotaRemaining: Math.max(0, freeTotal - freeUsed),
        packQuotaRemaining: Math.max(0, Number(row.pack_quota_remaining) || 0),
        currentPlanCode: row.current_plan_code,
        earlyBirdSeatNo: row.early_bird_seat_no === null ? null : Number(row.early_bird_seat_no),
    };
}
async function loginOrRegisterWechatUser(input) {
    const profile = input.profile ?? null;
    const rpcPayload = {
        p_openid: input.openid,
        p_unionid: profile?.unionid || input.unionid,
        p_ab_variant: input.abVariant,
        p_source_product: input.sourceProduct,
    };
    if (profile || input.isSnapshotUser || input.oauthScope) {
        rpcPayload.p_nickname = profile?.nickname ?? null;
        rpcPayload.p_avatar_url = profile?.avatarUrl ?? null;
        rpcPayload.p_sex = profile?.sex ?? null;
        rpcPayload.p_province = profile?.province ?? null;
        rpcPayload.p_city = profile?.city ?? null;
        rpcPayload.p_country = profile?.country ?? null;
        rpcPayload.p_language = profile?.language ?? null;
        rpcPayload.p_privilege = profile?.privilege ?? null;
        rpcPayload.p_is_snapshot_user = Boolean(input.isSnapshotUser);
        rpcPayload.p_oauth_scope = input.oauthScope ?? null;
        rpcPayload.p_raw_profile = profile?.rawProfile ?? null;
    }
    const rows = await (0, supabase_1.supabaseRpc)("upsert_wechat_user", rpcPayload, input.request.signal);
    const row = Array.isArray(rows) ? rows[0] : null;
    if (!row?.user_id) {
        throw new errors_1.ServiceError("无法创建微信账号会话，请稍后重试。", 500, "USER_UPSERT_FAILED");
    }
    const cfg = (0, config_1.getWechatOAuthConfig)();
    const maxAgeSeconds = cfg.sessionTtlDays * 86_400;
    const sessionToken = (0, node_crypto_1.randomBytes)(32).toString("base64url");
    const expiresAt = new Date(Date.now() + maxAgeSeconds * 1000).toISOString();
    const forwardedIp = input.request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || null;
    await (0, supabase_1.supabaseInsert)("user_sessions", {
        user_id: row.user_id,
        token_hash: hashSessionToken(sessionToken),
        ab_variant: input.abVariant,
        user_agent: (input.request.headers.get("user-agent") || "").slice(0, 500) || null,
        client_ip: forwardedIp && /^[0-9a-fA-F:.]+$/.test(forwardedIp) ? forwardedIp : null,
        expires_at: expiresAt,
    }, { prefer: "return=minimal", signal: input.request.signal });
    return { userId: row.user_id, isNewUser: Boolean(row.is_new_user), sessionToken, maxAgeSeconds };
}
async function resolveWechatSession(request) {
    if (!(0, config_1.isSupabaseConfigured)())
        return null;
    const token = extractCookieValue(request, (0, config_1.getWechatCookieName)());
    if (!token || token.length < 20 || token.length > 200)
        return null;
    const tokenHash = hashSessionToken(token);
    const sessions = await (0, supabase_1.supabaseSelect)("user_sessions", `select=id,user_id,ab_variant,expires_at,revoked_at,users(id,wx_openid,display_name,avatar_url,status)&token_hash=eq.${encodeURIComponent(tokenHash)}&revoked_at=is.null&limit=1`, request.signal);
    const session = sessions[0];
    if (!session || !session.users || session.users.status !== "active")
        return null;
    if (Date.parse(session.expires_at) <= Date.now())
        return null;
    let entRows;
    try {
        entRows = await (0, supabase_1.supabaseSelect)("user_entitlements", `select=user_id,free_quota_total,free_quota_used,pack_quota_remaining,membership_expires_at,trial_started_at,trial_expires_at,is_lifetime,current_plan_code,early_bird_seat_no&user_id=eq.${encodeURIComponent(session.user_id)}&limit=1`, request.signal);
    }
    catch (error) {
        if (error instanceof supabase_1.SupabaseClientError && error.pgCode === "42703") {
            entRows = await (0, supabase_1.supabaseSelect)("user_entitlements", `select=user_id,free_quota_total,free_quota_used,pack_quota_remaining,membership_expires_at,is_lifetime,current_plan_code,early_bird_seat_no&user_id=eq.${encodeURIComponent(session.user_id)}&limit=1`, request.signal);
        }
        else {
            throw error;
        }
    }
    const ent = entRows[0] ?? {
        user_id: session.user_id,
        free_quota_total: 5,
        free_quota_used: 0,
        pack_quota_remaining: 0,
        membership_expires_at: null,
        trial_started_at: null,
        trial_expires_at: null,
        is_lifetime: false,
        current_plan_code: null,
        early_bird_seat_no: null,
    };
    return {
        sessionId: session.id,
        wxOpenid: session.users.wx_openid,
        abVariant: (0, config_1.normalizeAbVariant)(session.ab_variant, "pay"),
        user: {
            id: session.users.id,
            displayName: session.users.display_name,
            avatarUrl: session.users.avatar_url,
        },
        entitlement: buildEntitlement(ent),
    };
}
async function revokeWechatSession(request) {
    if (!(0, config_1.isSupabaseConfigured)())
        return;
    const token = extractCookieValue(request, (0, config_1.getWechatCookieName)());
    if (!token)
        return;
    const tokenHash = hashSessionToken(token);
    await (0, supabase_1.supabaseUpdate)("user_sessions", `token_hash=eq.${encodeURIComponent(tokenHash)}&revoked_at=is.null`, { revoked_at: new Date().toISOString() }, { prefer: "return=minimal", signal: request.signal }).catch(() => { });
}
