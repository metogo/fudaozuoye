"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.postPracticeSheet = postPracticeSheet;
const errors_1 = require("../errors");
const practice_sheet_1 = require("../practice-sheet");
const practice_sheet_2 = require("../providers/practice-sheet");
const request_guards_1 = require("../request-guards");
const server_state_1 = require("../server-state");
const sse_1 = require("./sse");
const VALID_LEVELS = new Set(["light", "medium", "high"]);
async function postPracticeSheet(request) {
    try {
        (0, request_guards_1.assertSameOrigin)(request);
        (0, request_guards_1.assertContentLength)(request, 256 * 1024);
        if (!(0, server_state_1.hasValidConsent)(request))
            return new Response("请先完成监护人告知与同意", { status: 403 });
        (0, request_guards_1.assertRateLimit)(request, 20, `practice-sheet:${(0, server_state_1.consentRateIdentity)(request) ?? ""}`);
        const rawBody = (await request.json().catch(() => null));
        const payload = (0, practice_sheet_1.normalizePracticeSheetRequest)(rawBody);
        const requestedLevel = rawBody?.reasoningLevel;
        const reasoningLevel = typeof requestedLevel === "string" && VALID_LEVELS.has(requestedLevel)
            ? requestedLevel
            : "light";
        return (0, sse_1.sse)(async (send) => {
            const startedAt = Date.now();
            send("phase", { key: "analyzing", label: "正在拆解错因与考点结构…" });
            const { document, modelId, mode } = await (0, practice_sheet_2.runPracticeSheetGeneration)(payload, reasoningLevel, request.signal, fetch, (preview) => {
                send("question.ready", preview);
            });
            send("perf.phase", { key: "practice_sheet_ready", elapsedMs: Date.now() - startedAt });
            send("result", document);
            send("complete", {
                provider: "doubao",
                modelId,
                mode,
            });
        });
    }
    catch (error) {
        const message = error instanceof Error ? error.message : "变式巩固卷生成失败，请稍后重试。";
        const status = error instanceof errors_1.ServiceError
            ? error.status
            : message.includes("过大")
                ? 413
                : message.includes("频繁")
                    ? 429
                    : 400;
        return new Response(message, { status });
    }
}
