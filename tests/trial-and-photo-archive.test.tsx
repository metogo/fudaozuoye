// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { buildEntitlement } from "@/lib/learning/wechat/oauth";
import { buildPhotoCosPath, startPhotoArchive } from "@/lib/learning/photo-archive";
import { WechatPaySheet } from "@/components/wechat-pay-sheet";
import type { CatalogProduct, PrivateCommunityConfig } from "@/lib/learning/wechat/types";

describe("7-day trial membership -> free 5-quota fallback lifecycle", () => {
  const baseNow = Date.parse("2026-12-03T04:00:00.000Z");

  it("grants full member privileges during the 7-day trial while preserving 5 free quotas", () => {
    const ent = buildEntitlement(
      {
        free_quota_total: 5,
        free_quota_used: 0,
        pack_quota_remaining: 0,
        membership_expires_at: null,
        trial_started_at: "2026-12-03T04:00:00.000Z",
        trial_expires_at: "2026-12-10T04:00:00.000Z",
        is_lifetime: false,
        current_plan_code: null,
        early_bird_seat_no: null,
      },
      baseNow,
    );

    expect(ent.isMember).toBe(true);
    expect(ent.isTrial).toBe(true);
    expect(ent.isPaidMember).toBe(false);
    expect(ent.trialDaysRemaining).toBe(7);
    expect(ent.freeQuotaTotal).toBe(5);
    expect(ent.freeQuotaRemaining).toBe(5);
  });

  it("reverts cleanly to a free user with 5 full free quotas once the 7-day trial expires", () => {
    const after7Days = Date.parse("2026-12-10T04:00:01.000Z");
    const ent = buildEntitlement(
      {
        free_quota_total: 5,
        free_quota_used: 0,
        pack_quota_remaining: 0,
        membership_expires_at: null,
        trial_started_at: "2026-12-03T04:00:00.000Z",
        trial_expires_at: "2026-12-10T04:00:00.000Z",
        is_lifetime: false,
        current_plan_code: null,
        early_bird_seat_no: null,
      },
      after7Days,
    );

    expect(ent.isMember).toBe(false);
    expect(ent.isTrial).toBe(false);
    expect(ent.isPaidMember).toBe(false);
    expect(ent.trialDaysRemaining).toBe(0);
    expect(ent.freeQuotaTotal).toBe(5);
    expect(ent.freeQuotaRemaining).toBe(5);
  });

  it("treats paid members as paid VIP (not trial) even if trial_expires_at is still in the future", () => {
    const ent = buildEntitlement(
      {
        free_quota_total: 5,
        free_quota_used: 0,
        pack_quota_remaining: 0,
        membership_expires_at: "2027-01-10T04:00:00.000Z",
        trial_started_at: "2026-12-03T04:00:00.000Z",
        trial_expires_at: "2026-12-10T04:00:00.000Z",
        is_lifetime: false,
        current_plan_code: "lite_monthly_2990",
        early_bird_seat_no: null,
      },
      baseNow,
    );

    expect(ent.isMember).toBe(true);
    expect(ent.isPaidMember).toBe(true);
    expect(ent.isTrial).toBe(false);
    expect(ent.trialDaysRemaining).toBe(0);
  });
});

describe("COS photo archival for single_question vs sheet_check", () => {
  it("builds distinct COS paths for single_question and sheet_check uploads", () => {
    const fixedDate = new Date("2026-12-03T08:00:00.000Z");
    const singlePath = buildPhotoCosPath({
      uploadType: "single_question",
      userId: "user-1234",
      imageSha256: "abcdef0123456789ffff",
      mimeType: "image/jpeg",
      now: fixedDate,
      nonce: "11223344",
    });
    const sheetPath = buildPhotoCosPath({
      uploadType: "sheet_check",
      userId: null,
      imageSha256: "99887766554433221100",
      mimeType: "image/png",
      now: fixedDate,
      nonce: "aabbccdd",
    });

    expect(singlePath).toBe("uploads/single_question/2026/12/03/user-1234/abcdef0123456789-11223344.jpg");
    expect(sheetPath).toBe("uploads/sheet_check/2026/12/03/anon/9988776655443322-aabbccdd.png");
  });

  it("uploads bytes to COS and stores upload_type='single_question' and 'sheet_check' in photo_uploads", async () => {
    const insertedRows: Array<{ table: string; row: Record<string, unknown> }> = [];
    const putCalls: Array<{ url: string; headers: Record<string, string> }> = [];

    const mockStorageClient = {
      async getUploadMetadata({ cloudPath }: { cloudPath: string }) {
        return {
          data: {
            url: `https://bucket.cos.ap-shanghai.myqcloud.com/${cloudPath}`,
            authorization: "q-sign-mock",
            token: "sts-token-mock",
            fileId: `cloud://env/${cloudPath}`,
            cosFileId: "cos-fid-123",
            download_url: `https://env.tcb.qcloud.la/${cloudPath}`,
          },
        };
      },
    };

    const mockFetch = (async (url: string | URL | Request, init?: RequestInit) => {
      putCalls.push({
        url: String(url),
        headers: (init?.headers ?? {}) as Record<string, string>,
      });
      return new Response("", { status: 200 });
    }) as typeof fetch;

    const mockInsert = (async (table: string, row: Record<string, unknown> | Record<string, unknown>[]) => {
      insertedRows.push({ table, row: Array.isArray(row) ? row[0] : row });
      return undefined as never;
    }) as typeof import("@/lib/learning/wechat/supabase").supabaseInsert;

    const singleHandle = startPhotoArchive(
      {
        bytes: new Uint8Array([1, 2, 3, 4]),
        mimeType: "image/jpeg",
        uploadType: "single_question",
        userId: "user-abc-1",
        entryId: "entry-single-1",
      },
      { enabled: true, storageClient: mockStorageClient, fetchImpl: mockFetch, insertImpl: mockInsert },
    );
    const singleResult = await singleHandle.finalize({ subject: "math", gradeBand: "primary" });

    const sheetHandle = startPhotoArchive(
      {
        bytes: new Uint8Array([5, 6, 7, 8, 9]),
        mimeType: "image/png",
        uploadType: "sheet_check",
        userId: "user-abc-1",
        entryId: "entry-sheet-1",
      },
      { enabled: true, storageClient: mockStorageClient, fetchImpl: mockFetch, insertImpl: mockInsert },
    );
    const sheetResult = await sheetHandle.finalize({
      subject: "math",
      gradeBand: "junior",
      metadata: { itemCount: 10, wrongCount: 3 },
    });

    expect(singleResult?.savedToDb).toBe(true);
    expect(sheetResult?.savedToDb).toBe(true);
    expect(putCalls).toHaveLength(2);
    expect(putCalls[0].url).toContain("/uploads/single_question/");
    expect(putCalls[1].url).toContain("/uploads/sheet_check/");

    expect(insertedRows).toHaveLength(2);
    expect(insertedRows[0].table).toBe("photo_uploads");
    expect(insertedRows[0].row.upload_type).toBe("single_question");
    expect(insertedRows[0].row.cos_url).toBe(singleResult?.downloadUrl);
    expect(String(insertedRows[0].row.cos_url)).toContain("https://env.tcb.qcloud.la/uploads/single_question/");
    expect(insertedRows[0].row.subject).toBe("math");

    expect(insertedRows[1].table).toBe("photo_uploads");
    expect(insertedRows[1].row.upload_type).toBe("sheet_check");
    expect(insertedRows[1].row.cos_url).toBe(sheetResult?.downloadUrl);
    expect(String(insertedRows[1].row.cos_url)).toContain("https://env.tcb.qcloud.la/uploads/sheet_check/");
    expect((insertedRows[1].row.metadata as { wrongCount?: number }).wrongCount).toBe(3);
  });

  it("isolates COS and database errors without throwing into the tutoring/grading flow", async () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const failingStorage = {
      async getUploadMetadata() {
        throw new Error("COS_UNREACHABLE");
      },
    };
    const handle = startPhotoArchive(
      {
        bytes: new Uint8Array([1, 2, 3]),
        mimeType: "image/jpeg",
        uploadType: "single_question",
      },
      { enabled: true, storageClient: failingStorage },
    );

    const res = await handle.finalize({ subject: "math" });
    expect(res).toBeNull();
    warnSpy.mockRestore();
  });
});

describe("WechatPaySheet 7-day trial display", () => {
  afterEach(() => {
    cleanup();
  });

  const catalog: CatalogProduct[] = [];
  const community: PrivateCommunityConfig = {
    wechatId: "xiaodouhao",
    qrUrl: "/brand/founder-wechat-qr.png",
    title: "首批反馈群",
    desc: "反馈群",
  };

  it("shows 7-day trial countdown and fallback notice without showing paid-only community card", () => {
    render(
      <WechatPaySheet
        open
        initialTab="account"
        isWechat
        authenticated
        user={{ id: "u-trial", displayName: "试用家长", avatarUrl: null }}
        entitlement={{
          isMember: true,
          isPaidMember: false,
          isTrial: true,
          isLifetime: false,
          membershipExpiresAt: null,
          trialStartedAt: "2026-12-03T04:00:00.000Z",
          trialExpiresAt: "2026-12-10T04:00:00.000Z",
          trialDaysRemaining: 6,
          freeQuotaTotal: 5,
          freeQuotaUsed: 0,
          freeQuotaRemaining: 5,
          packQuotaRemaining: 0,
          currentPlanCode: null,
          earlyBirdSeatNo: null,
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

    expect(screen.getByText("✦ 试用剩 6 天")).toBeTruthy();
    expect(screen.getByText(/7 天会员试用有效至/)).toBeTruthy();
    expect(screen.getByText(/到期后恢复 5 题免费/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "提前开通正式会员" })).toBeTruthy();
    expect(screen.queryByText("xiaodouhao")).toBeNull();
  });
});
