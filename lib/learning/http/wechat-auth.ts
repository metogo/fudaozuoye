import { ServiceError } from "../errors";
import { assertRateLimit, assertSameOrigin } from "../request-guards";
import {
  getDefaultAbVariant,
  getPayAbQueryParam,
  getPrivateCommunityConfig,
  getWechatOAuthConfig,
  isSupabaseConfigured,
  isWechatOAuthConfigured,
  isWechatPayConfigured,
  normalizeAbVariant,
} from "../wechat/config";
import {
  buildClearSessionCookie,
  buildSessionSetCookie,
  buildWechatAuthorizeUrl,
  createOAuthState,
  exchangeWechatCode,
  fetchWechatUserInfo,
  loginOrRegisterWechatUser,
  normalizeAutoAction,
  resolveWechatSession,
  revokeWechatSession,
  verifyOAuthState,
} from "../wechat/oauth";
import { fetchActiveCatalog } from "../wechat/pay-client";
import { supabaseInsert } from "../wechat/supabase";
import type { AuthMeResponse, ProductScope } from "../wechat/types";

function isSecureRequest(request: Request): boolean {
  const proto = request.headers.get("x-forwarded-proto") || new URL(request.url).protocol;
  return proto.startsWith("https") || process.env.NODE_ENV === "production";
}

function buildReturnRedirectUrl(request: Request, sourceProduct: ProductScope, abVariant: string, autoAction: string, authError?: string): string {
  // Redirect back to the exact custom domain where the OAuth callback set the HttpOnly session cookie.
  let origin = "https://fudaozuoye.com";
  try {
    origin = new URL(getWechatOAuthConfig().callbackUrl).origin;
  } catch {
    origin = process.env.MEMBERSHIP_PUBLIC_ORIGIN?.trim() || new URL(request.url).origin;
  }
  const basePath = sourceProduct === "notebook" ? "/cuotiben/" : "/";
  const target = new URL(basePath, origin);
  if (abVariant === "legacy") {
    target.searchParams.set(getPayAbQueryParam(), "0");
  }
  if (autoAction && autoAction !== "none") target.searchParams.set("pay_resume", autoAction);
  if (authError) target.searchParams.set("wx_auth_err", authError);
  return target.toString();
}

export async function getWechatAuthStart(request: Request): Promise<Response> {
  try {
    assertRateLimit(request, 30);
    if (!isWechatOAuthConfigured() || !isSupabaseConfigured()) {
      throw new ServiceError("微信登录服务尚未配置完成", 503, "WECHAT_OAUTH_NOT_CONFIGURED");
    }
    const url = new URL(request.url);
    const abVariant = normalizeAbVariant(url.searchParams.get("ab"), "pay");
    const sourceProduct: ProductScope = url.searchParams.get("source") === "notebook" ? "notebook" : "tutoring";
    const autoAction = normalizeAutoAction(url.searchParams.get("action"));
    const state = createOAuthState({ abVariant, sourceProduct, autoAction });
    const authorizeUrl = buildWechatAuthorizeUrl(state);
    return new Response(null, {
      status: 302,
      headers: {
        Location: authorizeUrl,
        "Cache-Control": "no-store",
      },
    });
  } catch (error) {
    const known = error instanceof ServiceError ? error : null;
    return new Response(
      JSON.stringify({ error: { code: known?.code ?? "WECHAT_AUTH_START_FAILED", message: known?.message ?? "无法发起微信登录" } }),
      {
        status: known?.status ?? 500,
        headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
      },
    );
  }
}

export async function getWechatAuthCallback(request: Request): Promise<Response> {
  const url = new URL(request.url);
  const code = url.searchParams.get("code")?.trim() ?? "";
  const rawState = url.searchParams.get("state")?.trim() ?? "";
  const decoded = verifyOAuthState(rawState);
  const sourceProduct: ProductScope = decoded?.sourceProduct ?? "tutoring";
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
    assertRateLimit(request, 30);
    const exchanged = await exchangeWechatCode(code, request.signal);
    const configuredScope = getWechatOAuthConfig().scope;
    const effectiveScope = exchanged.scope || configuredScope;
    const canFetchUserInfo = Boolean(exchanged.accessToken) && effectiveScope.includes("snsapi_userinfo");
    const profile = canFetchUserInfo
      ? await fetchWechatUserInfo({
          accessToken: exchanged.accessToken!,
          openid: exchanged.openid,
          signal: request.signal,
        })
      : null;

    const login = await loginOrRegisterWechatUser({
      openid: exchanged.openid,
      unionid: profile?.unionid || exchanged.unionid,
      abVariant,
      sourceProduct,
      request,
      profile,
      isSnapshotUser: exchanged.isSnapshotUser,
      oauthScope: effectiveScope,
    });

    void supabaseInsert(
      "funnel_events",
      {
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
      },
      { prefer: "return=minimal" },
    ).catch(() => {});

    const headers = new Headers({
      Location: buildReturnRedirectUrl(request, sourceProduct, abVariant, autoAction),
      "Cache-Control": "no-store",
    });
    headers.append("Set-Cookie", buildSessionSetCookie(login.sessionToken, login.maxAgeSeconds, isSecureRequest(request)));
    return new Response(null, { status: 302, headers });
  } catch {
    return new Response(null, {
      status: 302,
      headers: {
        Location: buildReturnRedirectUrl(request, sourceProduct, abVariant, "none", "oauth_failed"),
        "Cache-Control": "no-store",
      },
    });
  }
}

export async function getAuthMe(request: Request): Promise<Response> {
  try {
    assertRateLimit(request, 90);
    const payEnabled = isWechatPayConfigured() && isWechatOAuthConfigured();
    const [session, catalog] = await Promise.all([
      isSupabaseConfigured() ? resolveWechatSession(request).catch(() => null) : Promise.resolve(null),
      isSupabaseConfigured() ? fetchActiveCatalog(request.signal).catch(() => []) : Promise.resolve([]),
    ]);

    const body: AuthMeResponse = {
      authenticated: Boolean(session),
      payEnabled,
      abQueryParam: getPayAbQueryParam(),
      defaultAbVariant: getDefaultAbVariant(),
      user: session?.user ?? null,
      entitlement: session?.entitlement ?? null,
      catalog,
      community: getPrivateCommunityConfig(),
    };
    return Response.json(body, {
      headers: {
        "Cache-Control": "private, no-store, no-cache, must-revalidate",
        Vary: "Cookie",
      },
    });
  } catch (error) {
    const known = error instanceof ServiceError ? error : null;
    return Response.json(
      { error: { code: known?.code ?? "AUTH_ME_FAILED", message: known?.message ?? "暂时无法读取登录状态" } },
      { status: known?.status ?? 503, headers: { "Cache-Control": "no-store" } },
    );
  }
}

export async function postAuthLogout(request: Request): Promise<Response> {
  try {
    assertSameOrigin(request);
    assertRateLimit(request, 30);
    await revokeWechatSession(request);
    const headers = new Headers({ "Content-Type": "application/json", "Cache-Control": "no-store" });
    headers.append("Set-Cookie", buildClearSessionCookie(isSecureRequest(request)));
    return new Response(JSON.stringify({ ok: true }), { status: 200, headers });
  } catch (error) {
    const known = error instanceof ServiceError ? error : null;
    return Response.json(
      { error: { code: known?.code ?? "LOGOUT_FAILED", message: known?.message ?? "退出登录失败" } },
      { status: known?.status ?? 400, headers: { "Cache-Control": "no-store" } },
    );
  }
}
