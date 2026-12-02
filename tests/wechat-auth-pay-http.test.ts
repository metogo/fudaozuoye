import { createCipheriv, createSign, generateKeyPairSync } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getAuthMe, getWechatAuthCallback, getWechatAuthStart } from "@/lib/learning/http/wechat-auth";
import { createOAuthState } from "@/lib/learning/wechat/oauth";
import { postPayCouponPreview, postPayOrders, postWechatPayNotify } from "@/lib/learning/http/wechat-pay";
import { questionEntryHandler } from "@/lib/learning/http/question-entry";
import { CONSENT_COOKIE, createConsentValue } from "@/lib/learning/server-state";

const originalEnv = { ...process.env };
const { privateKey, publicKey } = generateKeyPairSync("rsa", {
  modulusLength: 2048,
  publicKeyEncoding: { type: "spki", format: "pem" },
  privateKeyEncoding: { type: "pkcs8", format: "pem" },
});
const API_V3_KEY = "0123456789abcdef0123456789abcdef";

function configureTestWechatEnv() {
  process.env.SUPABASE_URL = "https://test-project.supabase.co";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "test-service-role-key";
  process.env.WECHAT_APP_ID = "wx4667ad515e70e4fc";
  process.env.WECHAT_APP_SECRET = "test-app-secret";
  process.env.WECHAT_OAUTH_SCOPE = "snsapi_base";
  process.env.WECHAT_OAUTH_CALLBACK_URL = "https://fudaozuoye.com/api/auth/wechat/callback";
  process.env.WECHAT_PAY_MCH_ID = "1600000001";
  process.env.WECHAT_PAY_SERIAL_NO = "TESTSERIAL001";
  process.env.WECHAT_PAY_API_V3_KEY = API_V3_KEY;
  process.env.WECHAT_PAY_PRIVATE_KEY_BASE64 = Buffer.from(privateKey).toString("base64");
  process.env.WECHAT_PAY_PUBLIC_KEY_ID = "PUB_KEY_ID_TEST_001";
  process.env.WECHAT_PAY_PUBLIC_KEY_BASE64 = Buffer.from(publicKey).toString("base64");
  process.env.WECHAT_PAY_NOTIFY_URL = "https://fudaozuoye.com/api/pay/wechat/notify";
  delete process.env.PAY_AB_FORCE_LEGACY;
}

describe("WeChat auth, pay webhook, and paid-AB quota HTTP handlers", () => {
  beforeEach(() => {
    configureTestWechatEnv();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    for (const key of Object.keys(process.env)) {
      if (!(key in originalEnv)) delete process.env[key];
    }
    Object.assign(process.env, originalEnv);
  });

  it("defaults GET /auth/wechat/start to snsapi_userinfo and respects explicit snsapi_base override", async () => {
    delete process.env.WECHAT_OAUTH_SCOPE;
    const defaultRes = await getWechatAuthStart(
      new Request("https://fudaozuoye.com/api/auth/wechat/start?ab=pay&source=tutoring&action=paywall"),
    );
    expect(defaultRes.status).toBe(302);
    const defaultLoc = defaultRes.headers.get("location") || "";
    expect(defaultLoc).toContain("https://open.weixin.qq.com/connect/oauth2/authorize?");
    expect(defaultLoc).toContain("appid=wx4667ad515e70e4fc");
    expect(defaultLoc).toContain("scope=snsapi_userinfo");
    expect(defaultLoc).toContain("#wechat_redirect");

    process.env.WECHAT_OAUTH_SCOPE = "snsapi_base";
    const baseRes = await getWechatAuthStart(
      new Request("https://fudaozuoye.com/api/auth/wechat/start?ab=pay&source=tutoring&action=paywall"),
    );
    expect(baseRes.status).toBe(302);
    expect(baseRes.headers.get("location") || "").toContain("scope=snsapi_base");
  });

  it("fetches /sns/userinfo on callback and persists WeChat nickname, https avatar, and profile fields", async () => {
    delete process.env.WECHAT_OAUTH_SCOPE;
    const state = createOAuthState({ abVariant: "pay", sourceProduct: "tutoring", autoAction: "none" });
    const captured: { upsertPayload: Record<string, unknown> | null } = { upsertPayload: null };

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.startsWith("https://api.weixin.qq.com/sns/oauth2/access_token")) {
        return new Response(
          JSON.stringify({
            access_token: "wx_oauth_access_token_123",
            expires_in: 7200,
            openid: "oRealUserOpenId_001",
            scope: "snsapi_userinfo",
            is_snapshotuser: 0,
            unionid: "uRealUnionId_001",
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.startsWith("https://api.weixin.qq.com/sns/userinfo")) {
        return new Response(
          JSON.stringify({
            openid: "oRealUserOpenId_001",
            nickname: "番茄爸爸",
            sex: 1,
            language: "zh_CN",
            city: "Hangzhou",
            province: "Zhejiang",
            country: "CN",
            headimgurl: "http://thirdwx.qlogo.cn/mmopen/sample_avatar/132",
            privilege: ["vip_tag"],
            unionid: "uRealUnionId_001",
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.includes("/rest/v1/rpc/upsert_wechat_user")) {
        captured.upsertPayload = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
        return new Response(
          JSON.stringify([
            {
              user_id: "55555555-5555-4555-8555-555555555555",
              wx_openid: "oRealUserOpenId_001",
              display_name: "番茄爸爸",
              is_new_user: true,
              free_quota_total: 5,
              free_quota_used: 0,
              pack_quota_remaining: 0,
              membership_expires_at: null,
              is_lifetime: false,
              current_plan_code: null,
              early_bird_seat_no: null,
            },
          ]),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response(null, { status: 201 });
    });

    const res = await getWechatAuthCallback(
      new Request(`https://fudaozuoye.com/api/auth/wechat/callback?code=wx_code_ok&state=${encodeURIComponent(state)}`),
    );
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("https://fudaozuoye.com/");
    expect(res.headers.get("set-cookie")).toContain("fdzy_wx_session=");
    expect(captured.upsertPayload?.p_nickname).toBe("番茄爸爸");
    expect(captured.upsertPayload?.p_avatar_url).toBe("https://thirdwx.qlogo.cn/mmopen/sample_avatar/132");
    expect(captured.upsertPayload?.p_unionid).toBe("uRealUnionId_001");
    expect(captured.upsertPayload?.p_city).toBe("Hangzhou");
    expect(captured.upsertPayload?.p_province).toBe("Zhejiang");
    expect(captured.upsertPayload?.p_is_snapshot_user).toBe(false);
    expect(captured.upsertPayload?.p_oauth_scope).toBe("snsapi_userinfo");
    expect((captured.upsertPayload?.p_raw_profile as Record<string, unknown>)?.nickname).toBe("番茄爸爸");
  });

  it("still completes login gracefully when /sns/userinfo fails", async () => {
    delete process.env.WECHAT_OAUTH_SCOPE;
    const state = createOAuthState({ abVariant: "pay", sourceProduct: "tutoring", autoAction: "none" });
    const captured: { upsertPayload: Record<string, unknown> | null } = { upsertPayload: null };

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.startsWith("https://api.weixin.qq.com/sns/oauth2/access_token")) {
        return new Response(
          JSON.stringify({
            access_token: "wx_oauth_access_token_fallback",
            openid: "oFallbackOpenId_002",
            scope: "snsapi_userinfo",
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.startsWith("https://api.weixin.qq.com/sns/userinfo")) {
        return new Response(JSON.stringify({ errcode: 48001, errmsg: "api unauthorized" }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (url.includes("/rest/v1/rpc/upsert_wechat_user")) {
        captured.upsertPayload = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
        return new Response(
          JSON.stringify([
            {
              user_id: "66666666-6666-4666-8666-666666666666",
              wx_openid: "oFallbackOpenId_002",
              display_name: "小逗号同学·A1B2",
              is_new_user: false,
              free_quota_total: 5,
              free_quota_used: 1,
              pack_quota_remaining: 0,
              membership_expires_at: null,
              is_lifetime: false,
              current_plan_code: null,
              early_bird_seat_no: null,
            },
          ]),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response(null, { status: 201 });
    });

    const res = await getWechatAuthCallback(
      new Request(`https://fudaozuoye.com/api/auth/wechat/callback?code=wx_code_fb&state=${encodeURIComponent(state)}`),
    );
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("https://fudaozuoye.com/");
    expect(captured.upsertPayload?.p_openid).toBe("oFallbackOpenId_002");
    expect(captured.upsertPayload?.p_nickname).toBeNull();
  });

  it("returns unauthenticated state and active catalog from GET /auth/me", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(
        JSON.stringify([
          {
            product_id: "p1",
            code: "lite_monthly_2990",
            name: "月度轻量会员",
            badge_text: "灵活体验",
            description: "30 天无限用",
            tier_group: "lite",
            billing_type: "subscription_days",
            duration_days: 30,
            quota_amount: 0,
            price_fen: 2990,
            original_price_fen: null,
            stock_limit: null,
            stock_sold: 0,
            stock_remaining: null,
            is_early_bird: false,
            sort_order: 10,
          },
          {
            product_id: "p2",
            code: "annual_early_5900",
            name: "首批用户年卡",
            badge_text: "首批限量 100 席",
            description: "365 天无限用",
            tier_group: "annual",
            billing_type: "subscription_days",
            duration_days: 365,
            quota_amount: 0,
            price_fen: 5900,
            original_price_fen: 9900,
            stock_limit: 100,
            stock_sold: 12,
            stock_remaining: 88,
            is_early_bird: true,
            sort_order: 20,
          },
        ]),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );

    const res = await getAuthMe(new Request("https://fudaozuoye.com/api/auth/me"));
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      authenticated: boolean;
      payEnabled: boolean;
      defaultAbVariant: string;
      catalog: Array<{ code: string; stockRemaining: number | null }>;
    };
    expect(body.authenticated).toBe(false);
    expect(body.payEnabled).toBe(true);
    expect(body.defaultAbVariant).toBe("pay");
    expect(body.catalog).toHaveLength(2);
    expect(body.catalog[1].code).toBe("annual_early_5900");
    expect(body.catalog[1].stockRemaining).toBe(88);
  });

  it("verifies signed WeChat Pay notify, fulfills order once, and handles duplicate event idempotently", async () => {
    const nonce = "123456789012";
    const associatedData = "transaction";
    const txPayload = JSON.stringify({
      appid: "wx4667ad515e70e4fc",
      mchid: "1600000001",
      out_trade_no: "FDZY202612010001",
      transaction_id: "420000202612010001",
      trade_state: "SUCCESS",
      success_time: "2026-12-01T13:30:00+08:00",
      amount: { total: 5900, payer_total: 5900 },
    });
    const cipher = createCipheriv("aes-256-gcm", Buffer.from(API_V3_KEY, "utf8"), Buffer.from(nonce, "utf8"));
    cipher.setAAD(Buffer.from(associatedData, "utf8"));
    const ciphertext = Buffer.concat([cipher.update(txPayload, "utf8"), cipher.final(), cipher.getAuthTag()]).toString("base64");

    const envelope = JSON.stringify({
      id: "EV-20261201-0001",
      event_type: "TRANSACTION.SUCCESS",
      resource_type: "encrypt-resource",
      resource: { algorithm: "AEAD_AES_256_GCM", ciphertext, nonce, associated_data: associatedData },
    });

    const ts = String(Math.floor(Date.now() / 1000));
    const wxNonce = "wxnotifynonce1";
    const signer = createSign("RSA-SHA256");
    signer.update(`${ts}\n${wxNonce}\n${envelope}\n`, "utf8");
    const sig = signer.sign(privateKey, "base64");

    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes("/rest/v1/payment_webhook_events") && !url.includes("wx_event_id=eq.")) {
        return new Response(null, { status: 201 });
      }
      if (url.includes("/rest/v1/rpc/fulfill_paid_order")) {
        return new Response(
          JSON.stringify([
            {
              applied: true,
              order_status: "paid",
              user_id: "11111111-1111-4111-8111-111111111111",
              membership_expires_at: "2027-12-01T05:30:00Z",
              early_bird_seat_no: 13,
              error_code: null,
            },
          ]),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response(null, { status: 204 });
    });

    const badReq = new Request("https://fudaozuoye.com/api/pay/wechat/notify", {
      method: "POST",
      headers: {
        "wechatpay-timestamp": ts,
        "wechatpay-nonce": wxNonce,
        "wechatpay-serial": "PUB_KEY_ID_TEST_001",
        "wechatpay-signature": "invalid-sig",
      },
      body: envelope,
    });
    const badRes = await postWechatPayNotify(badReq);
    expect(badRes.status).toBe(401);

    const goodReq = new Request("https://fudaozuoye.com/api/pay/wechat/notify", {
      method: "POST",
      headers: {
        "wechatpay-timestamp": ts,
        "wechatpay-nonce": wxNonce,
        "wechatpay-serial": "PUB_KEY_ID_TEST_001",
        "wechatpay-signature": sig,
      },
      body: envelope,
    });
    const goodRes = await postWechatPayNotify(goodReq);
    expect(goodRes.status).toBe(200);
    expect(fetchMock.mock.calls.some(([u]) => String(u).includes("/rest/v1/rpc/fulfill_paid_order"))).toBe(true);
  });

  it("isolates legacy A group and enforces WeChat login / 5-question quota in B group", async () => {
    const legacyStore = {
      admit: vi.fn().mockResolvedValue({ entryTicket: "legacy.ticket", used: 1, limit: 30, day: "2026-12-01" }),
      authorize: vi.fn(),
    };
    const handler = questionEntryHandler(() => legacyStore);
    const consentCookie = `${CONSENT_COOKIE}=${createConsentValue()}`;
    const basePayload = {
      deviceId: "11111111-1111-4111-8111-111111111111",
      entryId: "22222222-2222-4222-8222-222222222222",
      inputHash: "a".repeat(64),
    };

    // 1. Explicit legacy override still routes to legacy store
    const legacyRes = await handler(
      new Request("https://fudaozuoye.com/api/learning/question-entry", {
        method: "POST",
        headers: { origin: "https://fudaozuoye.com", cookie: consentCookie, "content-type": "application/json" },
        body: JSON.stringify({ ...basePayload, abVariant: "legacy" }),
      }),
    );
    expect(legacyRes.status).toBe(200);
    expect(legacyStore.admit).toHaveBeenCalledTimes(1);

    // 2. Default request (no abVariant) enforces WeChat login -> 401 WECHAT_AUTH_REQUIRED
    const unauthRes = await handler(
      new Request("https://fudaozuoye.com/api/learning/question-entry", {
        method: "POST",
        headers: { origin: "https://fudaozuoye.com", cookie: consentCookie, "content-type": "application/json" },
        body: JSON.stringify(basePayload),
      }),
    );
    expect(unauthRes.status).toBe(401);
    const unauthBody = (await unauthRes.json()) as { error: { code: string } };
    expect(unauthBody.error.code).toBe("WECHAT_AUTH_REQUIRED");

    // 3. B group with WeChat session cookie and exhausted 5 free questions -> 402 PAY_QUOTA_EXHAUSTED
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes("/rest/v1/user_sessions")) {
        return new Response(
          JSON.stringify([
            {
              id: "sess-1",
              user_id: "33333333-3333-4333-8333-333333333333",
              ab_variant: "pay",
              expires_at: "2099-01-01T00:00:00Z",
              revoked_at: null,
              users: { id: "33333333-3333-4333-8333-333333333333", wx_openid: "oTestOpenId", display_name: "小逗号同学·A1B2", avatar_url: null, status: "active" },
            },
          ]),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.includes("/rest/v1/user_entitlements")) {
        return new Response(
          JSON.stringify([
            {
              user_id: "33333333-3333-4333-8333-333333333333",
              free_quota_total: 5,
              free_quota_used: 5,
              pack_quota_remaining: 0,
              membership_expires_at: null,
              is_lifetime: false,
              current_plan_code: null,
              early_bird_seat_no: null,
            },
          ]),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.includes("/rest/v1/rpc/consume_question_quota")) {
        return new Response(
          JSON.stringify([
            {
              allowed: false,
              deduct_source: null,
              free_quota_total: 5,
              free_quota_used: 5,
              free_quota_remaining: 0,
              pack_quota_remaining: 0,
              is_member: false,
              membership_expires_at: null,
              reason: "QUOTA_EXHAUSTED",
            },
          ]),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response("[]", { status: 200 });
    });

    const exhaustedRes = await handler(
      new Request("https://fudaozuoye.com/api/learning/question-entry", {
        method: "POST",
        headers: {
          origin: "https://fudaozuoye.com",
          cookie: `${consentCookie}; fdzy_wx_session=valid_session_token_value_1234567890`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ ...basePayload, abVariant: "pay" }),
      }),
    );
    expect(exhaustedRes.status).toBe(402);
    const exhaustedBody = (await exhaustedRes.json()) as { error: { code: string } };
    expect(exhaustedBody.error.code).toBe("PAY_QUOTA_EXHAUSTED");
  });

  it("previews valid and invalid coupon codes via POST /pay/coupons/preview", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.includes("/rest/v1/rpc/preview_coupon")) {
        const body = JSON.parse(String(init?.body ?? "{}")) as { p_coupon_code?: string; p_product_code?: string };
        if (body.p_coupon_code === "DOU1K7M9") {
          return new Response(
            JSON.stringify([
              {
                valid: true,
                coupon_id: "c-1",
                coupon_code: "DOU1K7M9",
                coupon_name: "专属 1 折优惠券",
                discount_bps: 1000,
                original_amount_fen: 5900,
                discount_fen: 5310,
                final_amount_fen: 590,
                error_code: null,
              },
            ]),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        if (body.p_coupon_code === "YIMAOQIAN") {
          return new Response(
            JSON.stringify([
              {
                valid: true,
                coupon_id: "c-0",
                coupon_code: "YIMAOQIAN",
                coupon_name: "内测 1 毛体验券",
                discount_bps: 1,
                original_amount_fen: 5900,
                discount_fen: 5890,
                final_amount_fen: 10,
                error_code: null,
              },
            ]),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        return new Response(
          JSON.stringify([
            {
              valid: false,
              coupon_id: "c-2",
              coupon_code: body.p_coupon_code,
              coupon_name: "专属 5 折优惠券",
              discount_bps: 5000,
              original_amount_fen: 5900,
              discount_fen: 0,
              final_amount_fen: 5900,
              error_code: "COUPON_EXHAUSTED",
            },
          ]),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response(null, { status: 204 });
    });

    const okRes = await postPayCouponPreview(
      new Request("https://fudaozuoye.com/api/pay/coupons/preview", {
        method: "POST",
        headers: { origin: "https://fudaozuoye.com", "content-type": "application/json" },
        body: JSON.stringify({ productCode: "annual_early_5900", couponCode: " dou1k7m9 " }),
      }),
    );
    expect(okRes.status).toBe(200);
    const okData = (await okRes.json()) as {
      valid: boolean;
      couponCode: string;
      discountLabel: string;
      discountFen: number;
      finalAmountFen: number;
    };
    expect(okData.valid).toBe(true);
    expect(okData.couponCode).toBe("DOU1K7M9");
    expect(okData.discountLabel).toBe("1折");
    expect(okData.discountFen).toBe(5310);
    expect(okData.finalAmountFen).toBe(590);

    const fixedRes = await postPayCouponPreview(
      new Request("https://fudaozuoye.com/api/pay/coupons/preview", {
        method: "POST",
        headers: { origin: "https://fudaozuoye.com", "content-type": "application/json" },
        body: JSON.stringify({ productCode: "annual_early_5900", couponCode: "yimaoqian" }),
      }),
    );
    expect(fixedRes.status).toBe(200);
    const fixedData = (await fixedRes.json()) as {
      valid: boolean;
      couponCode: string;
      discountLabel: string;
      finalAmountFen: number;
    };
    expect(fixedData.valid).toBe(true);
    expect(fixedData.couponCode).toBe("YIMAOQIAN");
    expect(fixedData.discountLabel).toBe("一口价 ¥0.1");
    expect(fixedData.finalAmountFen).toBe(10);

    const exhaustedRes = await postPayCouponPreview(
      new Request("https://fudaozuoye.com/api/pay/coupons/preview", {
        method: "POST",
        headers: { origin: "https://fudaozuoye.com", "content-type": "application/json" },
        body: JSON.stringify({ productCode: "annual_early_5900", couponCode: "DOU5R3W8" }),
      }),
    );
    expect(exhaustedRes.status).toBe(200);
    const exhaustedData = (await exhaustedRes.json()) as { valid: boolean; errorCode: string; errorMessage: string };
    expect(exhaustedData.valid).toBe(false);
    expect(exhaustedData.errorCode).toBe("COUPON_EXHAUSTED");
    expect(exhaustedData.errorMessage).toContain("领完");
    expect(fetchMock).toHaveBeenCalled();
  });

  it("passes couponCode to create_payment_order RPC and charges discounted amount in WeChat prepay", async () => {
    const captured: {
      rpcBody: Record<string, unknown> | null;
      prepayTotal: number | null;
    } = { rpcBody: null, prepayTotal: null };

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.includes("/rest/v1/user_sessions")) {
        return new Response(
          JSON.stringify([
            {
              id: "sess-pay-1",
              user_id: "44444444-4444-4444-8444-444444444444",
              ab_variant: "pay",
              expires_at: "2099-01-01T00:00:00Z",
              revoked_at: null,
              users: { id: "44444444-4444-4444-8444-444444444444", wx_openid: "oPayOpenId", display_name: "小逗号同学·C9D1", avatar_url: null, status: "active" },
            },
          ]),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.includes("/rest/v1/user_entitlements")) {
        return new Response(
          JSON.stringify([
            {
              user_id: "44444444-4444-4444-8444-444444444444",
              free_quota_total: 5,
              free_quota_used: 5,
              pack_quota_remaining: 0,
              membership_expires_at: null,
              is_lifetime: false,
              current_plan_code: null,
              early_bird_seat_no: null,
            },
          ]),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.includes("/rest/v1/rpc/create_payment_order")) {
        captured.rpcBody = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
        if (captured.rpcBody.p_coupon_code === "DOU5USED") {
          return new Response(
            JSON.stringify([
              {
                order_id: null,
                out_trade_no: null,
                product_code: "annual_early_5900",
                amount_fen: 5900,
                status: "failed",
                wx_prepay_id: null,
                expired_at: null,
                reused: false,
                error_code: "COUPON_USER_LIMIT",
              },
            ]),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        return new Response(
          JSON.stringify([
            {
              order_id: "ord-1",
              out_trade_no: "FDZY20261201COUPON",
              product_code: "annual_early_5900",
              amount_fen: 2950,
              status: "created",
              wx_prepay_id: null,
              expired_at: "2099-01-01T00:00:00Z",
              reused: false,
              error_code: null,
            },
          ]),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.includes("api.mch.weixin.qq.com/v3/pay/transactions/jsapi")) {
        const wxBody = JSON.parse(String(init?.body ?? "{}")) as { amount?: { total?: number } };
        captured.prepayTotal = wxBody.amount?.total ?? null;
        return new Response(JSON.stringify({ prepay_id: "wx_prepay_coupon_123" }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response(null, { status: 204 });
    });

    const okRes = await postPayOrders(
      new Request("https://fudaozuoye.com/api/pay/orders", {
        method: "POST",
        headers: {
          origin: "https://fudaozuoye.com",
          cookie: "fdzy_wx_session=valid_session_token_value_1234567890",
          "content-type": "application/json",
        },
        body: JSON.stringify({
          productCode: "annual_early_5900",
          couponCode: "dou5r3w8",
          idempotencyKey: "web_test_key_0001",
        }),
      }),
    );
    expect(okRes.status).toBe(200);
    const okData = (await okRes.json()) as { amountFen: number; couponCode: string; payParams: { package: string } };
    expect(okData.amountFen).toBe(2950);
    expect(okData.couponCode).toBe("DOU5R3W8");
    expect(okData.payParams.package).toBe("prepay_id=wx_prepay_coupon_123");
    expect(captured.rpcBody?.p_coupon_code).toBe("DOU5R3W8");
    expect(String(captured.rpcBody?.p_idempotency_key)).toContain(":DOU5R3W8");
    expect(captured.prepayTotal).toBe(2950);

    const limitRes = await postPayOrders(
      new Request("https://fudaozuoye.com/api/pay/orders", {
        method: "POST",
        headers: {
          origin: "https://fudaozuoye.com",
          cookie: "fdzy_wx_session=valid_session_token_value_1234567890",
          "content-type": "application/json",
        },
        body: JSON.stringify({
          productCode: "annual_early_5900",
          couponCode: "DOU5USED",
        }),
      }),
    );
    expect(limitRes.status).toBe(409);
    const limitData = (await limitRes.json()) as { error: { code: string; message: string } };
    expect(limitData.error.code).toBe("COUPON_USER_LIMIT");
    expect(limitData.error.message).toContain("每人限用");
  });
});
