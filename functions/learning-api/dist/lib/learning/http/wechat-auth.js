"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.getWechatAuthStart = getWechatAuthStart;
exports.getWechatAuthCallback = getWechatAuthCallback;
exports.getAuthMe = getAuthMe;
exports.postAuthLogout = postAuthLogout;
const errors_1 = require("../errors");
const request_guards_1 = require("../request-guards");
const config_1 = require("../wechat/config");
const oauth_1 = require("../wechat/oauth");
const pay_client_1 = require("../wechat/pay-client");
const supabase_1 = require("../wechat/supabase");
function isSecureRequest(request) {
    const proto = request.headers.get("x-forwarded-proto") || new URL(request.url).protocol;
    return proto.startsWith("https") || process.env.NODE_ENV === "production";
}
function buildReturnRedirectUrl(request, sourceProduct, abVariant, autoAction, authError) {
    // Redirect back to the exact custom domain where the OAuth callback set the HttpOnly session cookie.
    let origin = "https://fudaozuoye.com";
    try {
        origin = new URL((0, config_1.getWechatOAuthConfig)().callbackUrl).origin;
    }
    catch {
        origin = process.env.MEMBERSHIP_PUBLIC_ORIGIN?.trim() || new URL(request.url).origin;
    }
    const basePath = sourceProduct === "notebook" ? "/cuotiben/" : "/";
    const target = new URL(basePath, origin);
    if (abVariant === "legacy") {
        target.searchParams.set((0, config_1.getPayAbQueryParam)(), "0");
    }
    if (autoAction && autoAction !== "none")
        target.searchParams.set("pay_resume", autoAction);
    if (authError)
        target.searchParams.set("wx_auth_err", authError);
    return target.toString();
}
async function getWechatAuthStart(request) {
    try {
        (0, request_guards_1.assertRateLimit)(request, 30);
        if (!(0, config_1.isWechatOAuthConfigured)() || !(0, config_1.isSupabaseConfigured)()) {
            throw new errors_1.ServiceError("微信登录服务尚未配置完成", 503, "WECHAT_OAUTH_NOT_CONFIGURED");
        }
        const url = new URL(request.url);
        const abVariant = (0, config_1.normalizeAbVariant)(url.searchParams.get("ab"), "pay");
        const sourceProduct = url.searchParams.get("source") === "notebook" ? "notebook" : "tutoring";
        const autoAction = (0, oauth_1.normalizeAutoAction)(url.searchParams.get("action"));
        const state = (0, oauth_1.createOAuthState)({ abVariant, sourceProduct, autoAction });
        const authorizeUrl = (0, oauth_1.buildWechatAuthorizeUrl)(state);
        return new Response(null, {
            status: 302,
            headers: {
                Location: authorizeUrl,
                "Cache-Control": "no-store",
            },
        });
    }
    catch (error) {
        const known = error instanceof errors_1.ServiceError ? error : null;
        return new Response(JSON.stringify({ error: { code: known?.code ?? "WECHAT_AUTH_START_FAILED", message: known?.message ?? "无法发起微信登录" } }), {
            status: known?.status ?? 500,
            headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
        });
    }
}
async function getWechatAuthCallback(request) {
    const url = new URL(request.url);
    const code = url.searchParams.get("code")?.trim() ?? "";
    const rawState = url.searchParams.get("state")?.trim() ?? "";
    const decoded = (0, oauth_1.verifyOAuthState)(rawState);
    const sourceProduct = decoded?.sourceProduct ?? "tutoring";
    const abVariant = decoded?.abVariant ?? "pay";
    const autoAction = decoded?.autoAction ?? "none";
    if (!decoded || !code) {
        return new Response(null, {
            status: 302,
            headers: {
                Location: buildReturnRedirectUrl(request, sourceProduct, abVariant, "none", "invalid_state"),
                "Cache-Control": "no-store",
            },
        });
    }
    try {
        (0, request_guards_1.assertRateLimit)(request, 30);
        const exchanged = await (0, oauth_1.exchangeWechatCode)(code, request.signal);
        const configuredScope = (0, config_1.getWechatOAuthConfig)().scope;
        const effectiveScope = exchanged.scope || configuredScope;
        const canFetchUserInfo = Boolean(exchanged.accessToken) && effectiveScope.includes("snsapi_userinfo");
        const profile = canFetchUserInfo
            ? await (0, oauth_1.fetchWechatUserInfo)({
                accessToken: exchanged.accessToken,
                openid: exchanged.openid,
                signal: request.signal,
            })
            : null;
        const login = await (0, oauth_1.loginOrRegisterWechatUser)({
            openid: exchanged.openid,
            unionid: profile?.unionid || exchanged.unionid,
            abVariant,
            sourceProduct,
            request,
            profile,
            isSnapshotUser: exchanged.isSnapshotUser,
            oauthScope: effectiveScope,
        });
        void (0, supabase_1.supabaseInsert)("funnel_events", {
            user_id: login.userId,
            ab_variant: abVariant,
            product_scope: sourceProduct,
            event_name: login.isNewUser ? "register_success" : "login_success",
            payload: {
                auto_action: autoAction,
                oauth_scope: effectiveScope,
                has_nickname: Boolean(profile?.nickname),
                has_avatar: Boolean(profile?.avatarUrl),
                is_snapshot_user: exchanged.isSnapshotUser,
            },
        }, { prefer: "return=minimal" }).catch(() => { });
        const headers = new Headers({
            Location: buildReturnRedirectUrl(request, sourceProduct, abVariant, autoAction),
            "Cache-Control": "no-store",
        });
        headers.append("Set-Cookie", (0, oauth_1.buildSessionSetCookie)(login.sessionToken, login.maxAgeSeconds, isSecureRequest(request)));
        return new Response(null, { status: 302, headers });
    }
    catch {
        return new Response(null, {
            status: 302,
            headers: {
                Location: buildReturnRedirectUrl(request, sourceProduct, abVariant, "none", "oauth_failed"),
                "Cache-Control": "no-store",
            },
        });
    }
}
async function getAuthMe(request) {
    try {
        (0, request_guards_1.assertRateLimit)(request, 90);
        const payEnabled = (0, config_1.isWechatPayConfigured)() && (0, config_1.isWechatOAuthConfigured)();
        const [session, catalog] = await Promise.all([
            (0, config_1.isSupabaseConfigured)() ? (0, oauth_1.resolveWechatSession)(request).catch(() => null) : Promise.resolve(null),
            (0, config_1.isSupabaseConfigured)() ? (0, pay_client_1.fetchActiveCatalog)(request.signal).catch(() => []) : Promise.resolve([]),
        ]);
        const body = {
            authenticated: Boolean(session),
            payEnabled,
            abQueryParam: (0, config_1.getPayAbQueryParam)(),
            defaultAbVariant: (0, config_1.getDefaultAbVariant)(),
            user: session?.user ?? null,
            entitlement: session?.entitlement ?? null,
            catalog,
            community: (0, config_1.getPrivateCommunityConfig)(),
        };
        return Response.json(body, {
            headers: {
                "Cache-Control": "private, no-store, no-cache, must-revalidate",
                Vary: "Cookie",
            },
        });
    }
    catch (error) {
        const known = error instanceof errors_1.ServiceError ? error : null;
        return Response.json({ error: { code: known?.code ?? "AUTH_ME_FAILED", message: known?.message ?? "暂时无法读取登录状态" } }, { status: known?.status ?? 503, headers: { "Cache-Control": "no-store" } });
    }
}
async function postAuthLogout(request) {
    try {
        (0, request_guards_1.assertSameOrigin)(request);
        (0, request_guards_1.assertRateLimit)(request, 30);
        await (0, oauth_1.revokeWechatSession)(request);
        const headers = new Headers({ "Content-Type": "application/json", "Cache-Control": "no-store" });
        headers.append("Set-Cookie", (0, oauth_1.buildClearSessionCookie)(isSecureRequest(request)));
        return new Response(JSON.stringify({ ok: true }), { status: 200, headers });
    }
    catch (error) {
        const known = error instanceof errors_1.ServiceError ? error : null;
        return Response.json({ error: { code: known?.code ?? "LOGOUT_FAILED", message: known?.message ?? "退出登录失败" } }, { status: known?.status ?? 400, headers: { "Cache-Control": "no-store" } });
    }
}
