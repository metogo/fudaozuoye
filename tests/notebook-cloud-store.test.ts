import { describe, expect, it, vi } from "vitest";
import {
  createNotebookStoreHandlers,
  type NotebookQuestionPayload,
} from "@/lib/learning/http/notebook-store";
import type { AuthenticatedWechatUser } from "@/lib/learning/wechat/types";

const SAMPLE_PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=";
const SAMPLE_PNG_DATA_URL = `data:image/png;base64,${SAMPLE_PNG_BASE64}`;

function makeSession(userId = "11111111-1111-4111-8111-111111111111"): AuthenticatedWechatUser {
  return {
    sessionId: "sess-1",
    wxOpenid: "o_test_openid",
    abVariant: "pay",
    user: {
      id: userId,
      displayName: "测试家长",
      avatarUrl: null,
    },
    entitlement: {
      isMember: false,
      isPaidMember: false,
      isTrial: false,
      isLifetime: false,
      membershipExpiresAt: null,
      trialStartedAt: null,
      trialExpiresAt: null,
      trialDaysRemaining: 0,
      freeQuotaTotal: 5,
      freeQuotaUsed: 0,
      freeQuotaRemaining: 5,
      packQuotaRemaining: 0,
      currentPlanCode: null,
      earlyBirdSeatNo: null,
    },
  };
}

function makeItem(overrides: Partial<NotebookQuestionPayload> = {}): NotebookQuestionPayload {
  return {
    id: "q-math-001",
    date: 1733200000000,
    q: "已知 2x + 3 = 11，求 x 的值。",
    child: "x = 7",
    teacher: "移项要变号",
    subject: "math",
    source: "sheet",
    lesson: {
      hint: "先把常数项移到等号右边",
      steps: ["2x = 11 - 3 = 8", "x = 8 / 2 = 4"],
      check: "把 x = 4 代回原方程检验：2×4 + 3 = 11",
      answer: "x = 4",
      provider: "doubao",
      modelId: "doubao-seed-2-0-lite",
    },
    attempts: [],
    ...overrides,
  };
}

function jsonRequest(url: string, method: "GET" | "POST", body?: unknown): Request {
  return new Request(url, {
    method,
    headers: {
      origin: "https://fudaozuoye.com",
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
}

describe("notebook cloud store handlers", () => {
  it("rejects unauthenticated requests with 401 AUTH_REQUIRED", async () => {
    const handlers = createNotebookStoreHandlers({
      isConfigured: () => true,
      resolveSession: async () => null,
    });

    const listRes = await handlers.listItems(jsonRequest("https://fudaozuoye.com/api/notebook/items", "GET"));
    expect(listRes.status).toBe(401);
    const listJson = await listRes.json();
    expect(listJson.error.code).toBe("AUTH_REQUIRED");

    const upsertRes = await handlers.upsertItems(
      jsonRequest("https://fudaozuoye.com/api/notebook/items", "POST", { item: makeItem() }),
    );
    expect(upsertRes.status).toBe(401);
  });

  it("uploads base64 images to COS under uploads/notebook/ and stores public COS URL in Supabase", async () => {
    const uploadedCalls: Array<{ cloudPath: string; mimeType: string; size: number }> = [];
    const insertedPayloads: Array<{ rows: unknown; prefer?: string }> = [];

    const cosPublicUrl =
      "https://6d69-mini-0324-100046523669-03b06729f-1300000000.tcb.qcloud.la/uploads/notebook/2026/12/03/u1/abc.png";

    const handlers = createNotebookStoreHandlers({
      isConfigured: () => true,
      resolveSession: async () => makeSession("u1-1111-4111-8111-111111111111"),
      uploadCos: async ({ bytes, mimeType, cloudPath }) => {
        uploadedCalls.push({ cloudPath, mimeType, size: bytes.byteLength });
        return {
          cosPath: cloudPath,
          cosUrl: cosPublicUrl,
          cosOriginUrl: "https://private.cos.ap-shanghai.myqcloud.com/uploads/notebook/abc.png",
          cloudFileId: "cloud://env/uploads/notebook/abc.png",
          downloadUrl: cosPublicUrl,
        };
      },
      insert: async (_table, rows, options) => {
        insertedPayloads.push({ rows, prefer: options?.prefer });
        return (Array.isArray(rows) ? rows : [rows]).map((r) => ({
          ...r,
          created_at: "2026-12-03T06:00:00.000Z",
        })) as never;
      },
    });

    const res = await handlers.upsertItems(
      jsonRequest("https://fudaozuoye.com/api/notebook/items", "POST", {
        item: makeItem({ img: SAMPLE_PNG_DATA_URL }),
      }),
    );

    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.ok).toBe(true);
    expect(json.items).toHaveLength(1);
    expect(json.items[0].img).toBe(cosPublicUrl);
    expect(json.items[0].imageCosUrl).toBe(cosPublicUrl);

    expect(uploadedCalls).toHaveLength(1);
    expect(uploadedCalls[0].cloudPath).toMatch(/^uploads\/notebook\/\d{4}\/\d{2}\/\d{2}\//);
    expect(uploadedCalls[0].mimeType).toBe("image/png");
    expect(uploadedCalls[0].size).toBeGreaterThan(0);

    expect(insertedPayloads).toHaveLength(1);
    expect(insertedPayloads[0].prefer).toBe("resolution=merge-duplicates,return=representation");
    const savedRow = (insertedPayloads[0].rows as Array<Record<string, unknown>>)[0];
    expect(savedRow.user_id).toBe("u1-1111-4111-8111-111111111111");
    expect(savedRow.image_cos_url).toBe(cosPublicUrl);
    expect(savedRow.image_cos_path).toMatch(/^uploads\/notebook\//);
  });

  it("keeps existing public COS HTTPS URLs without re-uploading to COS and honors migrate mode", async () => {
    const uploadCos = vi.fn();
    let capturedPrefer: string | undefined;
    let capturedRows: Array<Record<string, unknown>> = [];

    const existingUrl =
      "https://6d69-mini-0324.tcb.qcloud.la/uploads/sheet_check/2026/12/03/u2/sheet.jpg";

    const handlers = createNotebookStoreHandlers({
      isConfigured: () => true,
      resolveSession: async () => makeSession("u2-1111-4111-8111-111111111111"),
      uploadCos,
      insert: async (_table, rows, options) => {
        capturedPrefer = options?.prefer;
        capturedRows = rows as Array<Record<string, unknown>>;
        return capturedRows.map((r) => ({ ...r, created_at: "2026-12-03T06:00:00.000Z" })) as never;
      },
    });

    const res = await handlers.upsertItems(
      jsonRequest("https://fudaozuoye.com/api/notebook/items", "POST", {
        mode: "migrate",
        items: [makeItem({ id: "q-sheet-1", img: existingUrl })],
      }),
    );

    expect(res.status).toBe(200);
    expect(uploadCos).not.toHaveBeenCalled();
    expect(capturedPrefer).toBe("resolution=ignore-duplicates,return=representation");
    expect(capturedRows[0].image_cos_url).toBe(existingUrl);
    expect(capturedRows[0].image_cos_path).toBe("uploads/sheet_check/2026/12/03/u2/sheet.jpg");
  });

  it("returns 503 COS_UPLOAD_FAILED when COS upload throws", async () => {
    const handlers = createNotebookStoreHandlers({
      isConfigured: () => true,
      resolveSession: async () => makeSession("u3-1111-4111-8111-111111111111"),
      uploadCos: async () => {
        throw new Error("COS_PUT_FAILED_503");
      },
    });

    const res = await handlers.upsertItems(
      jsonRequest("https://fudaozuoye.com/api/notebook/items", "POST", {
        item: makeItem({ img: SAMPLE_PNG_DATA_URL }),
      }),
    );

    expect(res.status).toBe(503);
    const json = await res.json();
    expect(json.error.code).toBe("COS_UPLOAD_FAILED");
  });

  it("lists summaries and full filtered items, and fetches single item detail", async () => {
    const sampleRow = {
      id: "q-1",
      user_id: "u4-1111-4111-8111-111111111111",
      question_text: "计算 3 + 5 = ?",
      child_answer: "9",
      teacher_note: "进位注意",
      subject: "math",
      source: "photo",
      image_cos_url: "https://6d69-test.tcb.qcloud.la/uploads/notebook/2026/12/03/u4/x.jpg",
      image_cos_path: "uploads/notebook/2026/12/03/u4/x.jpg",
      lesson: makeItem().lesson,
      attempts: [{ id: "att-1", answer: "8", paper: false, correct: true, date: 1733200001000 }],
      is_corrected: true,
      mistake_count: 1,
      recorded_at_ms: 1733200000000,
      deleted_at: null,
      created_at: "2026-12-03T06:00:00.000Z",
      updated_at: "2026-12-03T06:01:00.000Z",
    };

    const queries: string[] = [];
    const handlers = createNotebookStoreHandlers({
      isConfigured: () => true,
      resolveSession: async () => makeSession("u4-1111-4111-8111-111111111111"),
      select: async (_table, query) => {
        queries.push(query);
        if (query.includes("id=eq.missing")) return [] as never;
        return [sampleRow] as never;
      },
    });

    const summaryRes = await handlers.listItems(
      jsonRequest("https://fudaozuoye.com/api/notebook/items", "GET"),
    );
    expect(summaryRes.status).toBe(200);
    const summaryJson = await summaryRes.json();
    expect(summaryJson.items[0]).toMatchObject({
      id: "q-1",
      subject: "math",
      isCorrected: true,
      mistakeCount: 1,
      img: sampleRow.image_cos_url,
    });
    expect(summaryJson.items[0].lesson).toBeUndefined();

    const fullRes = await handlers.listItems(
      jsonRequest("https://fudaozuoye.com/api/notebook/items?full=1&ids=q-1,q-2", "GET"),
    );
    expect(fullRes.status).toBe(200);
    const fullJson = await fullRes.json();
    expect(fullJson.items[0].lesson.hint).toBe(makeItem().lesson.hint);
    expect(queries[1]).toContain("id=in.(q-1,q-2)");

    const detailRes = await handlers.getItem(
      jsonRequest("https://fudaozuoye.com/api/notebook/items/detail?id=q-1", "GET"),
    );
    expect(detailRes.status).toBe(200);
    const detailJson = await detailRes.json();
    expect(detailJson.item.img).toBe(sampleRow.image_cos_url);

    const missingRes = await handlers.getItem(
      jsonRequest("https://fudaozuoye.com/api/notebook/items/detail?id=missing", "GET"),
    );
    expect(missingRes.status).toBe(404);
  });

  it("appends attempts idempotently, updates subject, and soft-deletes items", async () => {
    let storedRow = {
      id: "q-5",
      user_id: "u5-1111-4111-8111-111111111111",
      question_text: "解方程 x - 2 = 3",
      child_answer: "1",
      teacher_note: "",
      subject: "math",
      source: "text",
      image_cos_url: null,
      image_cos_path: null,
      lesson: makeItem().lesson,
      attempts: [] as Array<Record<string, unknown>>,
      is_corrected: false,
      mistake_count: 1,
      recorded_at_ms: 1733200000000,
      deleted_at: null as string | null,
      created_at: "2026-12-03T06:00:00.000Z",
      updated_at: "2026-12-03T06:00:00.000Z",
    };

    const updateCalls: Array<{ query: string; patch: Record<string, unknown> }> = [];

    const handlers = createNotebookStoreHandlers({
      isConfigured: () => true,
      resolveSession: async () => makeSession("u5-1111-4111-8111-111111111111"),
      select: async () => (storedRow.deleted_at ? [] : [storedRow]) as never,
      update: async (_table, query, patch) => {
        updateCalls.push({ query, patch });
        storedRow = { ...storedRow, ...patch };
        return [storedRow] as never;
      },
    });

    // Wrong retry -> mistakeCount increases to 2, isCorrected false
    const wrongRes = await handlers.addAttempt(
      jsonRequest("https://fudaozuoye.com/api/notebook/items/attempt", "POST", {
        id: "q-5",
        attempt: { id: "att-1", answer: "4", paper: false, correct: false, date: 1733200010000 },
      }),
    );
    expect(wrongRes.status).toBe(200);
    const wrongJson = await wrongRes.json();
    expect(wrongJson.isCorrected).toBe(false);
    expect(wrongJson.mistakeCount).toBe(2);

    // Duplicate attempt id -> idempotent, no extra update call
    const dupRes = await handlers.addAttempt(
      jsonRequest("https://fudaozuoye.com/api/notebook/items/attempt", "POST", {
        id: "q-5",
        attempt: { id: "att-1", answer: "4", paper: false, correct: false, date: 1733200010000 },
      }),
    );
    expect(dupRes.status).toBe(200);
    expect(updateCalls).toHaveLength(1);

    // Correct retry -> isCorrected true, mistakeCount stays 2
    const rightRes = await handlers.addAttempt(
      jsonRequest("https://fudaozuoye.com/api/notebook/items/attempt", "POST", {
        id: "q-5",
        attempt: { id: "att-2", answer: "5", paper: false, correct: true, date: 1733200020000 },
      }),
    );
    expect(rightRes.status).toBe(200);
    const rightJson = await rightRes.json();
    expect(rightJson.isCorrected).toBe(true);
    expect(rightJson.mistakeCount).toBe(2);

    // Update subject
    const subjRes = await handlers.updateSubject(
      jsonRequest("https://fudaozuoye.com/api/notebook/items/subject", "POST", {
        id: "q-5",
        subject: "physics",
      }),
    );
    expect(subjRes.status).toBe(200);
    expect(storedRow.subject).toBe("physics");

    // Soft delete
    const delRes = await handlers.deleteItem(
      jsonRequest("https://fudaozuoye.com/api/notebook/items/delete", "POST", { id: "q-5" }),
    );
    expect(delRes.status).toBe(200);
    expect(typeof storedRow.deleted_at).toBe("string");
  });
});
