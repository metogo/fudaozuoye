import { randomUUID } from "node:crypto";
import { ServiceError } from "../errors";
import { runSheetCheck } from "../providers/sheet-check";
import { authorizeQuestionEntry, questionHash } from "../question-quota";
import { sheetCheckStatisticsStore } from "../question-statistics";
import { assertContentLength, assertImageFile, assertRateLimit, assertSameOrigin } from "../request-guards";
import { consentRateIdentity, hasValidConsent } from "../server-state";
import type { ReasoningLevel } from "../types";
import { isPaidEntryTicket, signSheetFollowupToken, verifyPaidEntryTicket } from "../wechat/quota-bridge";
import { startPhotoArchive } from "../photo-archive";
import { sse } from "./sse";

const VALID_LEVELS = new Set<ReasoningLevel>(["light", "medium", "high"]);

export async function postSheetCheck(request: Request): Promise<Response> {
  try {
    assertSameOrigin(request);
    assertContentLength(request, 7 * 1024 * 1024);
    if (!hasValidConsent(request)) return new Response("请先完成监护人告知与同意", { status: 403 });
    assertRateLimit(request, 20, `sheet-check:${consentRateIdentity(request) ?? ""}`);

    const form = await request.formData();
    const file = form.get("image");
    if (!(file instanceof File)) return new Response("请先拍摄或选择一张作业/试卷照片", { status: 400 });
    await assertImageFile(file);

    const requestedLevel = form.get("reasoningLevel");
    const reasoningLevel: ReasoningLevel =
      typeof requestedLevel === "string" && VALID_LEVELS.has(requestedLevel as ReasoningLevel)
        ? (requestedLevel as ReasoningLevel)
        : "light";

    const bytes = new Uint8Array(await file.arrayBuffer());
    await authorizeQuestionEntry(form, "recognize", bytes);

    const rawTicket = form.get("entryTicket");
    let sheetFollowupToken: string | undefined;
    let userId: string | null = null;
    let entryId: string | null = null;
    if (isPaidEntryTicket(rawTicket)) {
      const verified = verifyPaidEntryTicket(rawTicket, "recognize", questionHash(bytes));
      userId = verified.userId;
      entryId = verified.entryId;
      sheetFollowupToken = signSheetFollowupToken(verified.userId, verified.entryId);
    }

    const archive = startPhotoArchive({
      bytes,
      mimeType: file.type,
      uploadType: "sheet_check",
      productScope: "tutoring",
      userId,
      entryId,
      request,
      metadata: { reasoningLevel },
    });

    const imageDataUrl = `data:${file.type};base64,${Buffer.from(bytes).toString("base64")}`;

    return sse(async (send) => {
      const startedAt = Date.now();
      send("phase", { key: "reading", label: "正在扫描卷面版式与手写作答…" });
      try {
        const { result, modelId, mode } = await runSheetCheck(
          imageDataUrl,
          reasoningLevel,
          request.signal,
          fetch,
          (preview) => {
            send("item.preview", preview);
          },
        );
        send("perf.phase", { key: "sheet_checked", elapsedMs: Date.now() - startedAt });
        send("result", result);
        if (process.env.CLOUDBASE_ENV_ID?.trim() && process.env.CLOUDBASE_APIKEY?.trim()) {
          void sheetCheckStatisticsStore()
            .record(entryId ?? randomUUID())
            .catch(() => {});
        }
        const archived = await archive.finalize({
          subject: result.subject,
          gradeBand: result.gradeBand,
          metadata: {
            itemCount: result.items.length,
            wrongCount: result.counts.wrong,
            uncertainCount: result.counts.uncertain,
            unansweredCount: result.counts.unanswered,
          },
        });
        send("complete", {
          provider: "doubao",
          modelId,
          mode,
          ...(sheetFollowupToken ? { sheetFollowupToken } : {}),
          ...(archived?.cosUrl ? { sheetImageUrl: archived.cosUrl } : {}),
        });
      } finally {
        void archive.finalize();
      }
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "整页检查请求失败，请稍后重试。";
    const status =
      error instanceof ServiceError
        ? error.status
        : message.includes("过大")
          ? 413
          : message.includes("频繁")
            ? 429
            : 400;
    return new Response(message, { status });
  }
}
