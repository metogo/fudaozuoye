"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.runSheetCheck = runSheetCheck;
const sheet_check_1 = require("../sheet-check");
const config_1 = require("./config");
const model_support_1 = require("./model-support");
const provider_text_request_1 = require("./provider-text-request");
const request_controller_registry_1 = require("./request-controller-registry");
const SHEET_CHECK_SYSTEM_PROMPT = [
    "你是严谨的中国 K12 全学科作业与试卷整页批改助手，覆盖小学、初中、高中九学科。",
    "任务：从上到下、从左到右逐题核对照片中的正式题目与学生手写作答，输出极简紧凑 JSON（使用短键名以提速）。",
    "核心防误判红线：",
    "1. 严禁把相邻题答案串行。未作答时省略 a 且设 s=\"x\"。",
    "2. 宁可标 s=\"u\"（待核对），绝不乱判！字迹涂改难辨、缺条件、配图细节看不清、开放主观题或把握<0.75 时一律设 s=\"u\"。",
    "3. 禁止脑补图中看不见的数字或图形；依赖配图/几何图/图表时设 dg=1，否则省略 dg。",
    "4. 严禁把卷头学生信息（姓名、班级、学号、日期、得分、满分）当成题目输出；非作业或整页极模糊时输出 {\"ok\":false,\"err\":\"原因\"}。",
    "5. 数学/理化公式用 KaTeX 兼容 $...$，严禁 HTML。超出 20 题只输出前 20 题并设 tr=1。",
    "6. 极致省字规则（关键提速）：",
    "   - s=\"c\"（答对）和 s=\"x\"（未作答）的题目：绝对不要输出 e、t、r 字段！只输出 n, q, a(仅s=c), s, cf, xy（必要时加 dg:1）。",
    "   - 只有 s=\"w\"（错）或 s=\"u\"（待核对）才输出 e（简明参考答案）、t（3~6字错因短标签）、r（1句精炼点评，≤35字）。",
    "7. 每题输出 xy:[x,y]（0~100 整数百分比坐标，手写作答区或题号中心）用于原卷红笔批注。",
    "只输出严格紧凑 JSON（不要空格缩进、不要 Markdown 代码块、不要外包其他键）。",
].join("\n");
const SHEET_CHECK_USER_PROMPT = [
    "请逐题批改这张作业照片，直接输出紧凑顶层 JSON（s 取值：c=正确 w=有误 u=待核对 x=未作答）：",
    "{\"ok\":true,\"sub\":\"math\",\"gb\":\"primary\",\"q\":\"clear\",\"w\":\"\",\"items\":[",
    "{\"n\":\"(1)\",\"q\":\"36+48=\",\"a\":\"84\",\"s\":\"c\",\"cf\":0.99,\"xy\":[28,20]},",
    "{\"n\":\"(3)\",\"q\":\"9×7=\",\"a\":\"56\",\"s\":\"w\",\"e\":\"63\",\"t\":\"口诀混淆\",\"r\":\"七九六十三，应为63。\",\"cf\":0.99,\"xy\":[28,26]},",
    "{\"n\":\"9\",\"q\":\"应用题题干\",\"s\":\"x\",\"cf\":0.98,\"xy\":[45,84]}",
    "]}",
].join("\n");
function mockSheetCheckResult() {
    return (0, sheet_check_1.parseSheetCheckResult)({
        recognized: true,
        failureReason: "",
        subject: "math",
        gradeBand: "primary",
        pageQuality: "clear",
        truncated: false,
        summary: "本页共识别 3 题：1 题正确，1 题疑似有误，1 题待核对。",
        warning: "",
        items: [
            {
                number: "1",
                questionText: "计算：$28 + 37 = (\\quad)$",
                studentAnswer: "65",
                status: "correct",
                expectedAnswer: "$65$",
                errorTag: "",
                reason: "个位 $8+7=15$ 进 1，十位 $2+3+1=6$，计算正确。",
                confidence: 0.96,
                requiresDiagram: false,
                anchor: { x: 42, y: 22 },
                subject: "math",
            },
            {
                number: "2",
                questionText: "一个长方形的长是 8 厘米，宽是 3 厘米，它的周长是多少厘米？",
                studentAnswer: "11 厘米",
                status: "wrong",
                expectedAnswer: "22 厘米",
                errorTag: "漏乘 2",
                reason: "只算了一条长加一条宽（$8+3=11$），漏乘了 2；长方形有两条长和两条宽，周长应为 $(8+3)\\times 2 = 22$ 厘米。",
                confidence: 0.95,
                requiresDiagram: false,
                anchor: { x: 58, y: 48 },
                subject: "math",
            },
            {
                number: "3",
                questionText: "如图，求阴影部分的面积（单位：厘米）。",
                studentAnswer: "18",
                status: "uncertain",
                expectedAnswer: "",
                errorTag: "配图待复核",
                reason: "整页照片中配图尺寸标注偏小，建议点下方框拍原题+配图让小逗号精讲核对。",
                confidence: 0.65,
                requiresDiagram: true,
                anchor: { x: 52, y: 74 },
                subject: "math",
            },
        ],
    });
}
async function runSheetCheck(imageDataUrl, reasoningLevel = "light", signal, fetcher = fetch, onItemPreview) {
    const config = (0, config_1.getProviderConfig)("doubao", reasoningLevel);
    if (config.mock) {
        const result = mockSheetCheckResult();
        if (onItemPreview) {
            result.items.forEach((item, index) => {
                onItemPreview({
                    index,
                    number: item.number,
                    status: item.status,
                    studentAnswer: item.studentAnswer,
                    questionText: item.questionText,
                    expectedAnswer: item.expectedAnswer,
                    ...(item.errorTag ? { errorTag: item.errorTag } : {}),
                    ...(item.status === "wrong" || item.status === "uncertain" ? { reason: item.reason } : {}),
                });
            });
        }
        return { result, modelId: "mock-sheet-check", mode: "demo" };
    }
    const hasRequestyFallback = Boolean(process.env.REQUESTY_API_KEY?.trim());
    if ((!config.apiKey || !config.modelId) && !hasRequestyFallback) {
        throw new Error("视觉批改模型尚未配置完成，请稍后重试。");
    }
    const requests = new request_controller_registry_1.RequestControllerRegistry();
    let streamBuffer = "";
    let emittedCount = 0;
    const handleDelta = onItemPreview
        ? (chunk) => {
            streamBuffer += chunk;
            const previews = (0, sheet_check_1.extractCompletedSheetItemPreviews)(streamBuffer);
            while (emittedCount < previews.length) {
                onItemPreview(previews[emittedCount]);
                emittedCount += 1;
            }
        }
        : undefined;
    const text = await (0, provider_text_request_1.requestModelText)({ config, fetcher, requests, signal }, SHEET_CHECK_SYSTEM_PROMPT, SHEET_CHECK_USER_PROMPT, imageDataUrl, true, 90_000, signal, 6000, handleDelta);
    const parsed = (0, model_support_1.parseJsonObject)(text);
    return {
        result: (0, sheet_check_1.parseSheetCheckResult)(parsed),
        modelId: config.modelId,
        mode: "live",
    };
}
