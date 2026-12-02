import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { extractCompletedSheetItemPreviews, parseSheetCheckResult } from "@/lib/learning/sheet-check";
import { postSheetCheck } from "@/lib/learning/http/sheet-check";
import { CONSENT_COOKIE, createConsentValue } from "@/lib/learning/server-state";
import {
  claimSheetFollowupToken,
  signPaidEntryTicket,
  signSheetFollowupToken,
} from "@/lib/learning/wechat/quota-bridge";

const PNG_1X1 = Uint8Array.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
  0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4,
  0x89, 0x00, 0x00, 0x00, 0x0a, 0x49, 0x44, 0x41,
  0x54, 0x78, 0x9c, 0x63, 0x00, 0x01, 0x00, 0x00,
  0x05, 0x00, 0x01, 0x0d, 0x0a, 0x2d, 0xb4, 0x00,
  0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae,
  0x42, 0x60, 0x82,
]);

describe("整页批改协议解析与防误判守卫", () => {
  it("空白作答降级为 unanswered，低置信度和低把握配图题降级为 uncertain", () => {
    const parsed = parseSheetCheckResult({
      recognized: true,
      subject: "math",
      gradeBand: "primary",
      pageQuality: "clear",
      items: [
        { number: "1", questionText: "3 + 5 = ?", studentAnswer: "8", status: "correct", expectedAnswer: "8", reason: "正确", confidence: 0.96, requiresDiagram: false },
        { number: "2", questionText: "9 × 6 = ?", studentAnswer: "", status: "wrong", expectedAnswer: "54", reason: "", confidence: 0.9, requiresDiagram: false },
        { number: "3", questionText: "12 ÷ 4 = ?", studentAnswer: "4", status: "wrong", expectedAnswer: "3", reason: "手写较潦草", confidence: 0.65, requiresDiagram: false },
        { number: "4", questionText: "如图求阴影面积", studentAnswer: "12", status: "correct", expectedAnswer: "12", reason: "图较小", confidence: 0.78, requiresDiagram: true },
      ],
    });
    expect(parsed.items.map((i) => i.status)).toEqual(["correct", "unanswered", "uncertain", "uncertain"]);
    expect(parsed.counts).toEqual({ total: 4, correct: 1, wrong: 0, uncertain: 2, unanswered: 1 });
  });

  it("无法识别整页时返回可行动提示", () => {
    expect(() => parseSheetCheckResult({ recognized: false, failureReason: "画面过暗" })).toThrow(/画面过暗/);
  });

  it("超过 24 题自动截断并给出分半页重拍提示", () => {
    const many = Array.from({ length: 28 }, (_, i) => ({
      number: String(i + 1),
      questionText: `${i + 1} + 1 = ?`,
      studentAnswer: String(i + 2),
      status: "correct",
      expectedAnswer: String(i + 2),
      reason: "正确",
      confidence: 0.95,
      requiresDiagram: false,
    }));
    const parsed = parseSheetCheckResult({ recognized: true, items: many });
    expect(parsed.items).toHaveLength(24);
    expect(parsed.truncated).toBe(true);
    expect(parsed.warning).toContain("分半页重拍");
  });

  it("流式 JSON 片段中逐题提取已完成项并沿用防误判保守降级", () => {
    const partial = '{"recognized":true,"items":[{"number":"1","questionText":"2+3=?","studentAnswer":"5","status":"correct","confidence":0.95},{"number":"2","questionText":"9×7=?","studentAnswer":"","status":"wrong","confidence":0.92},{"number":"3","questionText":"截断中...';
    const previews = extractCompletedSheetItemPreviews(partial);
    expect(previews).toMatchObject([
      { index: 0, number: "1", status: "correct", studentAnswer: "5", questionText: "2+3=?" },
      { index: 1, number: "2", status: "unanswered", studentAnswer: "", questionText: "9×7=?" },
    ]);
  });

  it("解析错因短标签与卷面坐标锚点，自动丢弃越界噪点坐标", () => {
    const parsed = parseSheetCheckResult({
      recognized: true,
      items: [
        {
          number: "1",
          questionText: "3 + 5 = ?",
          studentAnswer: "8",
          status: "correct",
          errorTag: "不应保留",
          anchor: { x: 0.42, y: 0.25 },
          confidence: 0.96,
        },
        {
          number: "2",
          questionText: "9 × 7 = ?",
          studentAnswer: "56",
          status: "wrong",
          errorTag: "口诀混淆",
          anchor: { x: 64, y: 52 },
          confidence: 0.95,
        },
        {
          number: "姓名",
          questionText: "姓名：",
          studentAnswer: "小宇",
          status: "correct",
          confidence: 0.99,
        },
        {
          number: "3",
          questionText: "10 - 3 = ?",
          studentAnswer: "8",
          status: "wrong",
          errorTag: "计算粗心",
          anchor: { x: 1800, y: -5 },
          confidence: 0.94,
        },
        {
          number: "4",
          questionText: "6 + 7 = ?",
          studentAnswer: "13",
          status: "correct",
          anchor: { x: 640, y: 780 },
          confidence: 0.95,
        },
      ],
    });
    expect(parsed.items).toHaveLength(4);
    expect(parsed.items[0].errorTag).toBeUndefined();
    expect(parsed.items[0].anchor).toEqual({ x: 42, y: 25 });
    expect(parsed.items[1].errorTag).toBe("口诀混淆");
    expect(parsed.items[1].anchor).toEqual({ x: 64, y: 52 });
    expect(parsed.items[2].anchor).toBeUndefined();
    expect(parsed.items[3].anchor).toEqual({ x: 64, y: 78 });
  });

  it("模型意外多包一层 outputSchema/result 或使用 questions 字段时仍可稳定解析", () => {
    const wrapped = parseSheetCheckResult({
      outputSchema: {
        recognized: true,
        questions: [
          {
            number: "1",
            questionText: "9 × 7 = ?",
            studentAnswer: "56",
            status: "wrong",
            expectedAnswer: "63",
            errorTag: "口诀混淆",
            confidence: 0.95,
          },
        ],
      },
    });
    expect(wrapped.items).toHaveLength(1);
    expect(wrapped.items[0].status).toBe("wrong");
    expect(wrapped.items[0].errorTag).toBe("口诀混淆");
  });

  it("支持紧凑短键名协议（n/q/a/s/e/t/r/cf/dg/xy）及流式增量提取", () => {
    const compact = {
      ok: true,
      sub: "math",
      gb: "primary",
      q: "clear",
      items: [
        { n: "(1)", q: "36+48=", a: "84", s: "c", cf: 0.99, xy: [28, 20] },
        { n: "(3)", q: "9×7=", a: "56", s: "w", e: "63", t: "口诀混淆", r: "七九六十三，应为63。", cf: 0.99, xy: [28, 26] },
        { n: "8", q: "求长方形面积", a: "32", s: "w", e: "36", t: "口诀错", r: "9×4=36", cf: 0.78, dg: 1, xy: [55, 68] },
        { n: "9", q: "分粉笔应用题", s: "x", cf: 0.98, xy: [45, 84] },
      ],
    };
    const parsed = parseSheetCheckResult(compact);
    expect(parsed.subject).toBe("math");
    expect(parsed.items[0]).toMatchObject({ number: "(1)", status: "correct", studentAnswer: "84", anchor: { x: 28, y: 20 } });
    expect(parsed.items[1]).toMatchObject({ number: "(3)", status: "wrong", expectedAnswer: "63", errorTag: "口诀混淆" });
    // Diagram item with confidence 0.78 (< 0.82) must still downgrade to uncertain!
    expect(parsed.items[2].status).toBe("uncertain");
    expect(parsed.items[2].requiresDiagram).toBe(true);
    expect(parsed.items[3].status).toBe("unanswered");

    const streamed = extractCompletedSheetItemPreviews(JSON.stringify(compact));
    expect(streamed).toHaveLength(4);
    expect(streamed[1]).toMatchObject({ number: "(3)", status: "wrong", errorTag: "口诀混淆", expectedAnswer: "63" });
  });
});

describe("POST /learning/sheet-check 接口守卫与流式输出", () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    process.env.AI_MOCK_MODE = "true";
    process.env.SESSION_STATE_SECRET = "test-sheet-check-secret-0123456789abcdef";
  });

  afterEach(() => {
    for (const key of Object.keys(process.env)) {
      if (!(key in originalEnv)) delete process.env[key];
    }
    Object.assign(process.env, originalEnv);
  });

  it("未完成监护人同意时返回 403", async () => {
    const form = new FormData();
    form.set("image", new File([PNG_1X1], "sheet.png", { type: "image/png" }));
    const res = await postSheetCheck(new Request("https://fudaozuoye.com/api/learning/sheet-check", {
      method: "POST",
      headers: { origin: "https://fudaozuoye.com" },
      body: form,
    }));
    expect(res.status).toBe(403);
  });

  it("携带有效同意与凭据时返回 SSE 批改结果", async () => {
    const hash = createHash("sha256").update(PNG_1X1).digest("hex");
    const ticket = signPaidEntryTicket({
      userId: "11111111-1111-4111-8111-111111111111",
      entryId: "22222222-2222-4222-8222-222222222222",
      inputHash: hash,
      scope: "tutoring",
      expires: Date.now() + 60_000,
    });
    const form = new FormData();
    form.set("image", new File([PNG_1X1], "sheet.png", { type: "image/png" }));
    form.set("entryTicket", ticket);
    form.set("reasoningLevel", "light");
    const res = await postSheetCheck(new Request("https://fudaozuoye.com/api/learning/sheet-check", {
      method: "POST",
      headers: {
        origin: "https://fudaozuoye.com",
        cookie: `${CONSENT_COOKIE}=${createConsentValue()}`,
      },
      body: form,
    }));
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/event-stream");
    const body = await res.text();
    expect(body).toContain("event: phase");
    expect(body).toContain("event: item.preview");
    expect(body).toContain("event: result");
    expect(body).toContain("event: complete");
    expect(body).toContain("sheetFollowupToken");
  });

  it("附赠首题精讲券仅限同用户首次题目有效，同题重试幂等，换第 2 题拒绝", () => {
    const userId = "11111111-1111-4111-8111-111111111111";
    const sheetEntryId = "33333333-3333-4333-8333-333333333333";
    const token = signSheetFollowupToken(userId, sheetEntryId);
    const hash1 = "a".repeat(64);
    const hash2 = "b".repeat(64);
    expect(claimSheetFollowupToken(token, "99999999-9999-4999-8999-999999999999", hash1)).toBe(false);
    expect(claimSheetFollowupToken(token, userId, hash1)).toBe(true);
    expect(claimSheetFollowupToken(token, userId, hash1)).toBe(true);
    expect(claimSheetFollowupToken(token, userId, hash2)).toBe(false);
  });
});
