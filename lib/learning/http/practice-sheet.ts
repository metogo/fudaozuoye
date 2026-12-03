import { ServiceError } from "../errors";
import { normalizePracticeSheetRequest } from "../practice-sheet";
import { runPracticeSheetGeneration } from "../providers/practice-sheet";
import { assertContentLength, assertRateLimit, assertSameOrigin } from "../request-guards";
import { consentRateIdentity, hasValidConsent } from "../server-state";
import type { ReasoningLevel } from "../types";
import { sse } from "./sse";

const VALID_LEVELS = new Set<ReasoningLevel>(["light", "medium", "high"]);

export async function postPracticeSheet(request: Request): Promise<Response> {
  try {
    assertSameOrigin(request);
    assertContentLength(request, 256 * 1024);
    if (!hasValidConsent(request)) return new Response("请先完成监护人告知与同意", { status: 403 });
    assertRateLimit(request, 20, `practice-sheet:${consentRateIdentity(request) ?? ""}`);

    const rawBody = (await request.json().catch(() => null)) as Record<string, unknown> | null;
    const payload = normalizePracticeSheetRequest(rawBody);

    const requestedLevel = rawBody?.reasoningLevel;
    const reasoningLevel: ReasoningLevel =
      typeof requestedLevel === "string" && VALID_LEVELS.has(requestedLevel as ReasoningLevel)
        ? (requestedLevel as ReasoningLevel)
        : "light";

    return sse(async (send) => {
      const startedAt = Date.now();
      send("phase", { key: "analyzing", label: "正在拆解错因与考点结构…" });
      const { document, modelId, mode } = await runPracticeSheetGeneration(
        payload,
        reasoningLevel,
        request.signal,
        fetch,
        (preview) => {
          send("question.ready", preview);
        },
      );
      send("perf.phase", { key: "practice_sheet_ready", elapsedMs: Date.now() - startedAt });
      send("result", document);
      send("complete", {
        provider: "doubao",
        modelId,
        mode,
      });
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "变式巩固卷生成失败，请稍后重试。";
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
