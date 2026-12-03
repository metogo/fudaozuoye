"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.postAnalyze = postAnalyze;
const curriculum_1 = require("../curriculum");
const providers_1 = require("../providers");
const mock_engine_1 = require("../mock-engine");
const request_guards_1 = require("../request-guards");
const server_state_1 = require("../server-state");
const problem_evidence_1 = require("../problem-evidence");
const problem_completeness_1 = require("../problem-completeness");
const mock_adapter_1 = require("../providers/mock-adapter");
const types_1 = require("../types");
const sse_1 = require("./sse");
const question_quota_1 = require("../question-quota");
const quota_bridge_1 = require("../wechat/quota-bridge");
const photo_archive_1 = require("../photo-archive");
const errors_1 = require("../errors");
const subjects = new Set(types_1.subjects);
const bands = new Set(["primary", "junior", "senior"]);
const reasoningLevels = new Set(["light", "medium", "high"]);
async function postAnalyze(request) {
    try {
        (0, request_guards_1.assertSameOrigin)(request);
        (0, request_guards_1.assertContentLength)(request, 7 * 1024 * 1024);
        if (!(0, server_state_1.hasValidConsent)(request))
            return new Response("请先完成监护人告知与同意", { status: 403 });
        (0, request_guards_1.assertRateLimit)(request, 30, (0, server_state_1.consentRateIdentity)(request) ?? undefined);
        const form = await request.formData();
        const requestedProvider = form.get("provider");
        const requestedReasoningLevel = form.get("reasoningLevel");
        const stage = form.get("stage");
        if (!(0, providers_1.isProviderId)(requestedProvider) || !reasoningLevels.has(requestedReasoningLevel) || (stage !== "recognize" && stage !== "recognize_text" && stage !== "full"))
            return new Response("推理强度或分析阶段不合法", { status: 400 });
        const reasoningLevel = requestedReasoningLevel;
        const provider = "doubao";
        const adapter = (0, providers_1.getProviderAdapter)(provider, reasoningLevel, request.signal);
        // `recognize` validates file bytes asynchronously. Await it here so an
        // invalid upload is converted by this route's error boundary to a stable
        // client response instead of escaping as a rejected handler promise.
        if (stage === "recognize")
            return await recognize(request, form, provider, adapter);
        if (stage === "recognize_text")
            return await recognizeText(form, provider, adapter);
        const raw = form.get("problem");
        if (typeof raw !== "string" || raw.length > 24_000)
            return new Response("缺少已确认的题目", { status: 400 });
        const problem = parseProblemSnapshot(JSON.parse(raw));
        if (adapter.mode === "demo" && !(0, mock_engine_1.isBuiltInMockProblem)(problem))
            return new Response(mock_adapter_1.DEMO_CUSTOM_INPUT_UNSUPPORTED_MESSAGE, { status: 400 });
        await (0, question_quota_1.authorizeQuestionEntry)(form, "full", JSON.stringify(problem));
        return (0, sse_1.sse)(async (send) => {
            const startedAt = Date.now();
            send("phase", { key: "mapping", label: "正在理解题目要解决什么" });
            const session = await adapter.prepareChatSession(problem, (key, label) => send("phase", { key, label }));
            send("perf.phase", { key: "session_ready", elapsedMs: Date.now() - startedAt });
            send("graph", (0, server_state_1.toClientState)(session));
            send("complete", { provider, modelId: adapter.modelId, mode: adapter.mode });
        });
    }
    catch (error) {
        const message = error instanceof Error ? error.message : "分析请求失败";
        return new Response(message, { status: error instanceof errors_1.ServiceError ? error.status : message.includes("过大") ? 413 : message.includes("频繁") ? 429 : 400 });
    }
}
async function recognizeText(form, provider, adapter) {
    const raw = form.get("text");
    if (typeof raw !== "string" || raw.trim().length < 3 || raw.length > 8_000)
        return new Response("请输入一道完整的题目", { status: 400 });
    await (0, question_quota_1.authorizeQuestionEntry)(form, "recognize_text", raw.trim());
    return (0, sse_1.sse)(async (send) => {
        const startedAt = Date.now();
        send("phase", { key: "recognizing", label: "正在读懂你发来的题目" });
        send("recognized", await adapter.recognizeTextProblem(raw.trim()));
        send("perf.phase", { key: "text_recognized", elapsedMs: Date.now() - startedAt });
        send("complete", { provider, modelId: adapter.modelId, mode: adapter.mode });
    });
}
async function recognize(request, form, provider, adapter) {
    const file = form.get("image");
    if (!(file instanceof File))
        return new Response("请先选择一道题的照片", { status: 400 });
    await (0, request_guards_1.assertImageFile)(file);
    if (adapter.mode === "demo")
        return new Response(mock_adapter_1.DEMO_CUSTOM_INPUT_UNSUPPORTED_MESSAGE, { status: 400 });
    const bytes = new Uint8Array(await file.arrayBuffer());
    await (0, question_quota_1.authorizeQuestionEntry)(form, "recognize", bytes);
    const rawTicket = form.get("entryTicket");
    let userId = null;
    let entryId = null;
    if ((0, quota_bridge_1.isPaidEntryTicket)(rawTicket)) {
        const verified = (0, quota_bridge_1.verifyPaidEntryTicket)(rawTicket, "recognize", (0, question_quota_1.questionHash)(bytes));
        userId = verified.userId;
        entryId = verified.entryId;
    }
    const archive = (0, photo_archive_1.startPhotoArchive)({
        bytes,
        mimeType: file.type,
        uploadType: "single_question",
        productScope: "tutoring",
        userId,
        entryId,
        request,
        metadata: { stage: "recognize" },
    });
    const imageDataUrl = `data:${file.type};base64,${Buffer.from(bytes).toString("base64")}`;
    return (0, sse_1.sse)(async (send) => {
        const startedAt = Date.now();
        send("phase", { key: "recognizing", label: "正在识别题干与你的作答" });
        try {
            const recognized = await adapter.recognizeProblem(imageDataUrl);
            send("recognized", recognized);
            send("perf.phase", { key: "image_recognized", elapsedMs: Date.now() - startedAt });
            await archive.finalize({
                subject: recognized.subject,
                gradeBand: recognized.gradeBand,
                metadata: {
                    confidence: recognized.confidence,
                    hasVisualContext: Boolean(recognized.visualContext?.related),
                },
            });
            send("complete", { provider, modelId: adapter.modelId, mode: adapter.mode });
        }
        finally {
            void archive.finalize();
        }
    });
}
function parseProblemSnapshot(value) {
    if (!value || typeof value !== "object")
        throw new Error("题目确认信息不完整");
    const item = value;
    (0, problem_completeness_1.assertProblemInformationComplete)(item);
    if (typeof item.text !== "string" || item.text.trim().length < 3 || item.text.length > 8_000 || typeof item.childWork !== "string" || item.childWork.length > 8_000 || !subjects.has(item.subject) || !bands.has(item.gradeBand) || !(0, curriculum_1.isSupportedSubjectBand)(item.subject, item.gradeBand))
        throw new Error("题目确认信息不合法");
    const gradeBand = item.gradeBand;
    return {
        text: item.text.trim(),
        childWork: item.childWork.trim(),
        subject: item.subject,
        gradeBand,
        learnerBand: gradeBand,
        confidence: typeof item.confidence === "number" && item.confidence >= 0 && item.confidence <= 1 ? item.confidence : 0,
        userRevised: item.userRevised === true,
        visualContext: (0, problem_evidence_1.parseProblemVisualContext)(item.visualContext),
    };
}
