"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.postSheetCheck = postSheetCheck;
const node_crypto_1 = require("node:crypto");
const errors_1 = require("../errors");
const sheet_check_1 = require("../providers/sheet-check");
const question_quota_1 = require("../question-quota");
const question_statistics_1 = require("../question-statistics");
const request_guards_1 = require("../request-guards");
const server_state_1 = require("../server-state");
const quota_bridge_1 = require("../wechat/quota-bridge");
const photo_archive_1 = require("../photo-archive");
const sse_1 = require("./sse");
const VALID_LEVELS = new Set(["light", "medium", "high"]);
async function postSheetCheck(request) {
    try {
        (0, request_guards_1.assertSameOrigin)(request);
        (0, request_guards_1.assertContentLength)(request, 7 * 1024 * 1024);
        if (!(0, server_state_1.hasValidConsent)(request))
            return new Response("请先完成监护人告知与同意", { status: 403 });
        (0, request_guards_1.assertRateLimit)(request, 20, `sheet-check:${(0, server_state_1.consentRateIdentity)(request) ?? ""}`);
        const form = await request.formData();
        const file = form.get("image");
        if (!(file instanceof File))
            return new Response("请先拍摄或选择一张作业/试卷照片", { status: 400 });
        await (0, request_guards_1.assertImageFile)(file);
        const requestedLevel = form.get("reasoningLevel");
        const reasoningLevel = typeof requestedLevel === "string" && VALID_LEVELS.has(requestedLevel)
            ? requestedLevel
            : "light";
        const bytes = new Uint8Array(await file.arrayBuffer());
        await (0, question_quota_1.authorizeQuestionEntry)(form, "recognize", bytes);
        const rawTicket = form.get("entryTicket");
        let sheetFollowupToken;
        let userId = null;
        let entryId = null;
        if ((0, quota_bridge_1.isPaidEntryTicket)(rawTicket)) {
            const verified = (0, quota_bridge_1.verifyPaidEntryTicket)(rawTicket, "recognize", (0, question_quota_1.questionHash)(bytes));
            userId = verified.userId;
            entryId = verified.entryId;
            sheetFollowupToken = (0, quota_bridge_1.signSheetFollowupToken)(verified.userId, verified.entryId);
        }
        const archive = (0, photo_archive_1.startPhotoArchive)({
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
        return (0, sse_1.sse)(async (send) => {
            const startedAt = Date.now();
            send("phase", { key: "reading", label: "正在扫描卷面版式与手写作答…" });
            try {
                const { result, modelId, mode } = await (0, sheet_check_1.runSheetCheck)(imageDataUrl, reasoningLevel, request.signal, fetch, (preview) => {
                    send("item.preview", preview);
                });
                send("perf.phase", { key: "sheet_checked", elapsedMs: Date.now() - startedAt });
                send("result", result);
                if (process.env.CLOUDBASE_ENV_ID?.trim() && process.env.CLOUDBASE_APIKEY?.trim()) {
                    void (0, question_statistics_1.sheetCheckStatisticsStore)()
                        .record(entryId ?? (0, node_crypto_1.randomUUID)())
                        .catch(() => { });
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
            }
            finally {
                void archive.finalize();
            }
        });
    }
    catch (error) {
        const message = error instanceof Error ? error.message : "整页检查请求失败，请稍后重试。";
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
