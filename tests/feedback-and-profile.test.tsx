// @vitest-environment jsdom
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { validateFeedbackPayload } from "@/lib/learning/feedback";
import { FeedbackPanel } from "@/components/feedback-panel";
import { PersonalCenterModal } from "@/components/personal-center-modal";
import type { PrivateCommunityConfig } from "@/lib/learning/wechat/types";

beforeAll(() => {
  if (typeof HTMLDialogElement !== "undefined") {
    HTMLDialogElement.prototype.showModal = function showModal() {
      this.setAttribute("open", "");
    };
    HTMLDialogElement.prototype.close = function close() {
      this.removeAttribute("open");
    };
  }
});

const community: PrivateCommunityConfig = {
  wechatId: "xiaodouhao_founder",
  qrUrl: "/brand/founder-wechat-qr.png?v=2",
  title: "主理人微信",
  desc: "加我微信，请备注小逗号",
};

describe("feedback validation rules", () => {
  it("accepts normal feedback without phone when willingFollowUp is false", () => {
    const parsed = validateFeedbackPayload({
      source: "sheet_check",
      experience: "slightly_stuck",
      issueCategory: "判错",
      detail: "第 3 题答对了，却被判错",
      willingFollowUp: false,
      parentPhone: "13800138000", // ignored when willingFollowUp is false
    });
    expect(parsed.source).toBe("sheet_check");
    expect(parsed.experience).toBe("slightly_stuck");
    expect(parsed.issueCategory).toBe("判错");
    expect(parsed.willingFollowUp).toBe(false);
    expect(parsed.parentPhone).toBeUndefined();
  });

  it("requires valid 11-digit mobile phone when willingFollowUp is checked", () => {
    expect(() =>
      validateFeedbackPayload({
        source: "profile",
        experience: "smooth",
        issueCategory: "没遇到问题",
        willingFollowUp: true,
        parentPhone: "",
      }),
    ).toThrow(/请填写家长手机号/);

    expect(() =>
      validateFeedbackPayload({
        source: "profile",
        experience: "smooth",
        issueCategory: "没遇到问题",
        willingFollowUp: true,
        parentPhone: "12345",
      }),
    ).toThrow(/有效的 11 位/);

    const ok = validateFeedbackPayload({
      source: "paywall",
      experience: "not_completed",
      issueCategory: "价格偏高",
      willingFollowUp: true,
      parentPhone: "138-0013-8000",
    });
    expect(ok.parentPhone).toBe("13800138000");
  });
});

describe("FeedbackPanel & PersonalCenterModal UI", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("shows entry-specific issue options and reveals phone input only when follow-up is checked", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          ok: true,
          feedbackId: "fb-1",
          couponEligible: true,
          alreadyClaimedCoupon: false,
          remarkKeyword: "小逗号",
          community,
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );

    render(<FeedbackPanel source="sheet_check" community={community} authenticated />);

    expect(screen.getByRole("button", { name: "漏题" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "判错" })).toBeTruthy();
    expect(screen.queryByLabelText(/家长手机号/)).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "有点卡" }));
    fireEvent.click(screen.getByRole("button", { name: "判错" }));

    // Check follow-up -> phone field appears with privacy note
    const checkbox = screen.getByRole("checkbox");
    fireEvent.click(checkbox);
    expect(screen.getByLabelText(/家长手机号/)).toBeTruthy();
    expect(screen.getByText(/仅用于联系你了解本次反馈/)).toBeTruthy();

    // Uncheck follow-up -> phone field disappears and normal feedback submits cleanly
    fireEvent.click(checkbox);
    expect(screen.queryByLabelText(/家长手机号/)).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: /提交反馈并查看领券方式/ }));

    await waitFor(() => {
      expect(screen.getByText(/感谢反馈！加我微信领取优惠券/)).toBeTruthy();
    });
    expect(screen.getByText(/加我微信，请备注“小逗号”/)).toBeTruthy();
    expect(screen.getByRole("img", { name: "主理人微信二维码" })).toBeTruthy();
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it("opens PersonalCenterModal with VIP-styled trial card and navigates to feedback form", () => {
    render(
      <PersonalCenterModal
        open
        initialView="overview"
        feedbackSource="profile"
        abVariant="pay"
        isWechat
        authenticated
        user={{ id: "u1", displayName: "小逗号家长", avatarUrl: null }}
        entitlement={{
          isMember: true,
          isPaidMember: false,
          isTrial: true,
          isLifetime: false,
          membershipExpiresAt: null,
          trialStartedAt: "2026-12-03T03:00:00Z",
          trialExpiresAt: "2026-12-10T03:00:00Z",
          trialDaysRemaining: 6,
          freeQuotaTotal: 5,
          freeQuotaUsed: 0,
          freeQuotaRemaining: 5,
          packQuotaRemaining: 0,
          currentPlanCode: null,
          earlyBirdSeatNo: null,
        }}
        community={community}
        onClose={() => {}}
        onStartLogin={() => {}}
        onOpenPaywall={() => {}}
        onOpenWechatGuide={() => {}}
        onLogout={async () => {}}
      />,
    );

    expect(screen.getByText("个人中心")).toBeTruthy();
    expect(screen.getByText("✦ 试用剩 6 天")).toBeTruthy();
    expect(screen.getByText(/VIP 试用会员/)).toBeTruthy();
    expect(screen.getByText("产品反馈 · 领专属优惠券")).toBeTruthy();
    expect(screen.getByRole("group", { name: "界面语言" })).toBeTruthy();

    fireEvent.click(screen.getByText("产品反馈 · 领专属优惠券"));
    expect(screen.getByText(/1\. 刚才用得怎么样？/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "拍照识别不准" })).toBeTruthy();
  });
});
