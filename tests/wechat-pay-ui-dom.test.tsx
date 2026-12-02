// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { WechatEnvGuide } from "@/components/wechat-env-guide";
import { WechatPaySheet } from "@/components/wechat-pay-sheet";
import { formatYuan, invokeWechatJsapiPay } from "@/lib/browser/pay-ab";
import type { CatalogProduct, PrivateCommunityConfig } from "@/lib/learning/wechat/types";

const catalog: CatalogProduct[] = [
  {
    productId: "p1",
    code: "lite_monthly_2990",
    name: "月度轻量会员",
    badgeText: "灵活体验",
    description: "30 天无限次辅导解题 + 错题本全功能",
    tierGroup: "lite",
    billingType: "subscription_days",
    durationDays: 30,
    quotaAmount: 0,
    priceFen: 2990,
    originalPriceFen: null,
    stockLimit: null,
    stockSold: 0,
    stockRemaining: null,
    isEarlyBird: false,
    sortOrder: 10,
  },
  {
    productId: "p2",
    code: "annual_early_5900",
    name: "首批用户年卡",
    badgeText: "首批限量 100 席",
    description: "365 天无限次辅导解题 + 错题本全功能",
    tierGroup: "annual",
    billingType: "subscription_days",
    durationDays: 365,
    quotaAmount: 0,
    priceFen: 5900,
    originalPriceFen: 9900,
    stockLimit: 100,
    stockSold: 23,
    stockRemaining: 77,
    isEarlyBird: true,
    sortOrder: 20,
  },
];

const community: PrivateCommunityConfig = {
  wechatId: "xiaodouhao_founder",
  qrUrl: "/brand/founder-wechat-qr.png",
  title: "加入首批用户专属反馈群",
  desc: "添加主理人微信，反馈优先迭代",
};

describe("WeChat guide and paywall UI components", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("renders scannable QR code and copy button in non-WeChat browser guide", () => {
    const onClose = vi.fn();
    render(<WechatEnvGuide open onClose={onClose} />);
    expect(screen.getByText("请在微信中打开小逗号")).toBeTruthy();
    expect(screen.getByRole("img", { name: "微信扫码打开当前页面二维码" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "复制当前链接" })).toBeTruthy();
  });

  it("renders two-tier pricing (29.9 monthly + 59 early bird with remaining seats) and handles selection", () => {
    const onTrackFunnel = vi.fn();
    const onStartLogin = vi.fn();
    render(
      <WechatPaySheet
        open
        initialTab="plans"
        isWechat
        authenticated={false}
        user={null}
        entitlement={null}
        catalog={catalog}
        community={community}
        onClose={() => {}}
        onRequireWechatEnv={() => {}}
        onStartLogin={onStartLogin}
        onRefreshAccount={async () => {}}
        onLogout={async () => {}}
        onTrackFunnel={onTrackFunnel}
      />,
    );

    expect(screen.getByText("月度轻量会员")).toBeTruthy();
    expect(screen.getByText("29.9")).toBeTruthy();
    expect(screen.getByText("首批用户年卡")).toBeTruthy();
    expect(screen.getByText("59")).toBeTruthy();
    expect(screen.getByText(/首批仅剩 77 \/ 100 席/)).toBeTruthy();

    fireEvent.click(screen.getByText("月度轻量会员"));
    expect(onTrackFunnel).toHaveBeenCalledWith("sku_click", "lite_monthly_2990");

    fireEvent.click(screen.getByRole("button", { name: /微信快捷登录并开通 ¥29.9/ }));
    expect(onStartLogin).toHaveBeenCalledWith("pay:lite_monthly_2990");
  });

  it("displays private community card and early-bird seat number in member account view", () => {
    render(
      <WechatPaySheet
        open
        initialTab="account"
        isWechat
        authenticated
        user={{ id: "u1", displayName: "番茄爸爸", avatarUrl: "https://thirdwx.qlogo.cn/mmopen/sample/132" }}
        entitlement={{
          isMember: true,
          isLifetime: false,
          membershipExpiresAt: "2027-12-01T00:00:00Z",
          freeQuotaTotal: 5,
          freeQuotaUsed: 5,
          freeQuotaRemaining: 0,
          packQuotaRemaining: 0,
          currentPlanCode: "annual_early_5900",
          earlyBirdSeatNo: 18,
        }}
        catalog={catalog}
        community={community}
        onClose={() => {}}
        onRequireWechatEnv={() => {}}
        onStartLogin={() => {}}
        onRefreshAccount={async () => {}}
        onLogout={async () => {}}
        onTrackFunnel={() => {}}
      />,
    );

    expect(screen.getByText("番茄爸爸")).toBeTruthy();
    expect(screen.getByRole("img", { name: "番茄爸爸" }).getAttribute("src")).toBe("https://thirdwx.qlogo.cn/mmopen/sample/132");
    expect(screen.getByText("首批第 #18 号")).toBeTruthy();
    expect(screen.getByText("xiaodouhao_founder")).toBeTruthy();
  });

  it("formats exact cents in formatYuan without rounding away fen digits", () => {
    expect(formatYuan(5900)).toBe("59");
    expect(formatYuan(2990)).toBe("29.9");
    expect(formatYuan(299)).toBe("2.99");
    expect(formatYuan(1495)).toBe("14.95");
    expect(formatYuan(5310)).toBe("53.1");
    expect(formatYuan(1)).toBe("0.01");
  });

  it("applies coupon code, recalculates price on SKU switch, and clears cleanly", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async (_input, init) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as { productCode?: string; couponCode?: string };
      if (body.couponCode === "BADCODE") {
        return new Response(
          JSON.stringify({
            valid: false,
            couponCode: "BADCODE",
            couponName: null,
            discountBps: null,
            discountLabel: null,
            originalAmountFen: 5900,
            discountFen: 0,
            finalAmountFen: 5900,
            errorCode: "COUPON_NOT_FOUND",
            errorMessage: "优惠码无效或已停用，请核对后重试。",
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      const isLite = body.productCode === "lite_monthly_2990";
      return new Response(
        JSON.stringify({
          valid: true,
          couponCode: "DOU1K7M9",
          couponName: "专属 1 折优惠券",
          discountBps: 1000,
          discountLabel: "1折",
          originalAmountFen: isLite ? 2990 : 5900,
          discountFen: isLite ? 2691 : 5310,
          finalAmountFen: isLite ? 299 : 590,
          errorCode: null,
          errorMessage: null,
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    });

    render(
      <WechatPaySheet
        open
        initialTab="plans"
        isWechat
        authenticated
        user={{ id: "u1", displayName: "番茄爸爸", avatarUrl: "https://thirdwx.qlogo.cn/mmopen/sample/132" }}
        entitlement={null}
        catalog={catalog}
        community={community}
        onClose={() => {}}
        onRequireWechatEnv={() => {}}
        onStartLogin={() => {}}
        onRefreshAccount={async () => {}}
        onLogout={async () => {}}
        onTrackFunnel={() => {}}
      />,
    );

    const input = screen.getByLabelText("优惠券");
    fireEvent.change(input, { target: { value: "badcode" } });
    fireEvent.click(screen.getByRole("button", { name: "使用" }));

    await waitFor(() => {
      expect(screen.getByRole("alert").textContent).toContain("优惠码无效");
    });
    // Full price checkout button remains usable
    expect(screen.getByRole("button", { name: /微信立即支付 ¥59/ })).toBeTruthy();

    fireEvent.change(input, { target: { value: "dou1k7m9" } });
    fireEvent.click(screen.getByRole("button", { name: "使用" }));

    await waitFor(() => {
      expect(screen.getByText(/已立减 ¥53.1/)).toBeTruthy();
      expect(screen.getByRole("button", { name: /微信立即支付 ¥5.9/ })).toBeTruthy();
    });

    // Switch plan to monthly -> automatically re-previews coupon for 29.9 -> 2.99
    fireEvent.click(screen.getByText("月度轻量会员"));
    await waitFor(() => {
      expect(screen.getByText(/已立减 ¥26.91/)).toBeTruthy();
      expect(screen.getByRole("button", { name: /微信立即支付 ¥2.99/ })).toBeTruthy();
    });

    // Clear coupon -> restores full price 29.9
    fireEvent.click(screen.getByRole("button", { name: "取消" }));
    expect(screen.getByRole("button", { name: /微信立即支付 ¥29.9/ })).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("does not trigger bridge-ready timeout while user spends >10s completing WeChat Pay", async () => {
    vi.useFakeTimers();
    try {
      let payCallback: ((res: { err_msg?: string }) => void) | null = null;
      window.WeixinJSBridge = {
        invoke: (_api, _params, cb) => {
          payCallback = cb;
        },
      };

      const promise = invokeWechatJsapiPay(
        {
          appId: "wx4667ad515e70e4fc",
          timeStamp: "1796125000",
          nonceStr: "nonce123",
          package: "prepay_id=test_prepay",
          signType: "RSA",
          paySign: "sig123",
        },
        10_000,
        180_000,
      );

      // User takes 25 seconds entering password / FaceID — must NOT reject at 10s
      await vi.advanceTimersByTimeAsync(25_000);
      expect(payCallback).not.toBeNull();
      payCallback!({ err_msg: "get_brand_wcpay_request:ok" });

      await expect(promise).resolves.toBe("ok");
    } finally {
      delete window.WeixinJSBridge;
      vi.useRealTimers();
    }
  });
});
