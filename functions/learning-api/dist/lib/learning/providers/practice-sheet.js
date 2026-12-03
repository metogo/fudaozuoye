"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.runPracticeSheetGeneration = runPracticeSheetGeneration;
const practice_sheet_1 = require("../practice-sheet");
const config_1 = require("./config");
const model_support_1 = require("./model-support");
const provider_text_request_1 = require("./provider-text-request");
const request_controller_registry_1 = require("./request-controller-registry");
const PRACTICE_SHEET_SYSTEM_PROMPT = [
    "你是严谨的中国 K12 全学科教研命题老师，擅长根据学生错题与错因，命制「专属变式巩固卷」（A4 可直接打印作答）。",
    "命题核心红线：",
    "1. 每道错题对应命制 1 道精准变式题（若错题少于 3 道，可为薄弱点补足至 3~4 道，最多不超过 8 道）。",
    "2. 必须更换数字、语境或问法，严禁照抄原题，避免孩子靠背答案蒙混过关；同时精准命中原错因（如漏乘、进位、单位换算、易错字词等）。",
    "3. 严格自洽与零配图依赖：巩固卷是纯文字+公式 A4 打印卷，绝对禁止出现「如图」「看下图」「阴影部分如图」等依赖外部配图的描述！若原题含配图，请将其核心考点改写为条件完整、纯文字自洽的同类题，并在 bn 字段简短注明。",
    "4. 数学/理化公式必须使用 KaTeX 兼容的 $...$ 语法；填空或口算留空统一写中文括号「（　　）」或纯 LaTeX「(\\quad\\quad)」，严禁输出任何 HTML 标签（如 <span>、style=、color:、<br>）；务必自行验算每道题的答案与解析，确保 100% 准确无误、无歧义、无超纲。",
    "5. 按题型合理给出打印留白行数 ln（口算/填空/选择给 1~2 行，脱式/计算给 2~3 行，应用题/解答题给 4~5 行）。",
    "6. 只输出严格紧凑顶层 JSON（使用短键名以提速，不要 Markdown 代码块、不要多余说明文字）。",
].join("\n");
function buildPracticeSheetUserPrompt(payload) {
    const difficultyHint = payload.difficulty === "step_up"
        ? "难度策略：进阶提优（在巩固原考点的基础上，适度增加一步推理、逆向提问或复合条件，但严禁超纲）。"
        : "难度策略：同难度巩固（与原题同年级、同难度梯度，重点堵住原错因漏洞，建立独立做对的信心）。";
    const sourceSummary = payload.items
        .map((item, idx) => {
        const parts = [
            `[${idx + 1}]`,
            item.number ? `原题号:${item.number}` : "",
            `题干:${item.questionText}`,
            item.studentAnswer ? `孩子原答:${item.studentAnswer}` : "",
            item.errorTag ? `错因标签:${item.errorTag}` : "",
            item.reason ? `原批注:${item.reason}` : "",
            item.requiresDiagram ? "(原题含配图，请改写为纯文字自洽同类题)" : "",
        ].filter(Boolean);
        return parts.join(" | ");
    })
        .join("\n");
    const seedLine = payload.variationSeed
        ? `请使用全新的数字与生活情境出题（变式批次 #${payload.variationSeed}，不要与常规示例重复）。`
        : "";
    const focusConceptLine = payload.focusConcepts?.length
        ? `本次为薄弱知识点专项巩固卷，请紧扣以下薄弱知识点命题，并在每道题的 tg 字段标出对应薄弱知识点：${payload.focusConcepts.map((c) => `「${c}」`).join("、")}。`
        : "";
    return [
        difficultyHint,
        focusConceptLine,
        seedLine,
        "以下是需要针对性巩固的错题清单：",
        sourceSummary,
        "",
        "请直接输出严格紧凑顶层 JSON（不要 Markdown 代码块）：",
        '{"t":"四年级数学 · 专属错因巩固卷","st":"专攻「口诀混淆」「乘法分配律漏乘」 · 共 3 题","min":10,"w":"","qs":[',
        '{"tp":"口算","sn":"(3)","tg":"口诀混淆","q":"直接写出得数：$8 \\times 7 = (\\quad\\quad)$，$9 \\times 6 = (\\quad\\quad)$","ln":1,"h":"先默背对应乘法口诀，注意区分七八五十六与六九五十四。","a":"$56$，$54$","sol":"$8 \\times 7 = 56$，$9 \\times 6 = 54$。"},',
        '{"tp":"简便计算","sn":"7","tg":"防漏乘","q":"用简便方法计算：$25 \\times (40 + 8)$","ln":3,"h":"运用乘法分配律时，括号里的两个加数都要分别乘 $25$。","a":"$1200$","sol":"$25 \\times (40 + 8) = 25 \\times 40 + 25 \\times 8 = 1000 + 200 = 1200$。"}',
        "]}",
    ]
        .filter(Boolean)
        .join("\n");
}
function buildMockPracticeSheet(payload) {
    const isStepUp = payload.difficulty === "step_up";
    const seedOffset = (payload.variationSeed ?? 0) % 3;
    const generated = payload.items.slice(0, 6).map((item, idx) => {
        const tag = item.errorTag || "同类巩固";
        const text = item.questionText;
        const isRect = /长方形|周长|面积/.test(text);
        const isDistributive = /分配律|\([^)]*\+[^)]*\)/.test(text) || /漏乘/.test(tag);
        const isOralMul = /口诀|直接写出|×\s*\d\s*=|\\times\s*\d\s*=/.test(text);
        const isWordProblem = /应用|班|盒|一共|多少|棵|米|元/.test(text);
        if (isRect) {
            const len = [9, 11, 14][seedOffset];
            const wid = [4, 5, 6][seedOffset];
            return {
                tp: "应用题",
                sn: item.number || String(idx + 1),
                tg: tag,
                q: isStepUp
                    ? `一块长方形菜地，长 $${len + 3}$ 米，宽比长短 $${wid}$ 米。给菜地四周围上篱笆，至少需要多少米篱笆？`
                    : `一个长方形花坛，长 $${len}$ 米，宽 $${wid}$ 米。绕花坛走一圈，一共走了多少米？`,
                ln: 4,
                h: "长方形周长 = (长 + 宽) × 2，别忘了最后乘 2。",
                a: isStepUp ? `$${((len + 3) + (len + 3 - wid)) * 2}$ 米` : `$${(len + wid) * 2}$ 米`,
                sol: isStepUp
                    ? `先求宽：$${len + 3} - ${wid} = ${len + 3 - wid}$（米）；周长 $= (${len + 3} + ${len + 3 - wid}) \\times 2 = ${((len + 3) + (len + 3 - wid)) * 2}$（米）。`
                    : `周长 $= (${len} + ${wid}) \\times 2 = ${len + wid} \\times 2 = ${(len + wid) * 2}$（米）。`,
            };
        }
        if (isDistributive) {
            const k = [8, 4, 6][seedOffset];
            return {
                tp: "简便计算",
                sn: item.number || String(idx + 1),
                tg: tag,
                q: isStepUp
                    ? `用简便方法计算：$125 \\times (80 + ${k}) - 125 \\times ${k}$`
                    : `用简便方法计算：$25 \\times (40 + ${k})$`,
                ln: 3,
                h: "运用乘法分配律时，括号里的两个加数都要分别与外面的因数相乘，切忌漏乘。",
                a: isStepUp ? "$10000$" : `$${25 * (40 + k)}$`,
                sol: isStepUp
                    ? `$125 \\times 80 + 125 \\times ${k} - 125 \\times ${k} = 10000$。`
                    : `$25 \\times (40 + ${k}) = 25 \\times 40 + 25 \\times ${k} = 1000 + ${25 * k} = ${25 * (40 + k)}$。`,
            };
        }
        if (isOralMul) {
            const a1 = [8, 7, 9][seedOffset];
            const b1 = [7, 6, 8][seedOffset];
            return {
                tp: "口算",
                sn: item.number || String(idx + 1),
                tg: tag,
                q: isStepUp
                    ? `直接写出得数：$${a1} \\times ${b1} + ${a1} = (\\quad\\quad)$，$9 \\times 6 - 9 = (\\quad\\quad)$`
                    : `直接写出得数：$${a1} \\times ${b1} = (\\quad\\quad)$，$9 \\times 6 = (\\quad\\quad)$`,
                ln: 1,
                h: "先默背乘法口诀，再检查是否与相邻口诀混淆。",
                a: isStepUp ? `$${a1 * b1 + a1}$，$45$` : `$${a1 * b1}$，$54$`,
                sol: isStepUp
                    ? `$${a1} \\times ${b1} + ${a1} = ${a1 * b1} + ${a1} = ${a1 * b1 + a1}$；$9 \\times 6 - 9 = 54 - 9 = 45$。`
                    : `$${a1} \\times ${b1} = ${a1 * b1}$；$9 \\times 6 = 54$。`,
            };
        }
        if (isWordProblem) {
            const groups = [5, 6, 4][seedOffset];
            const each = [16, 15, 22][seedOffset];
            const extra = [14, 10, 12][seedOffset];
            return {
                tp: "应用题",
                sn: item.number || String(idx + 1),
                tg: tag,
                q: isStepUp
                    ? `图书馆把一批绘本分给 ${groups} 个班，每班分 ${each} 本后还剩下 ${extra} 本。如果改分给 ${groups + 1} 个班，平均每班能分到多少本？`
                    : `学校买来一批跳绳，分给 ${groups} 个班，每班分 ${each} 根，还剩 ${extra} 根作为备用，一共买来多少根跳绳？`,
                ln: 4,
                h: "先分步算出各班一共分到的数量，再加上剩余备用的数量，别漏写单位。",
                a: isStepUp ? `约 $${Math.floor((groups * each + extra) / (groups + 1))}$ 本` : `$${groups * each + extra}$ 根`,
                sol: isStepUp
                    ? `总数 $= ${groups} \\times ${each} + ${extra} = ${groups * each + extra}$（本），再除以 ${groups + 1} 检验余数。`
                    : `先算分出的：$${groups} \\times ${each} = ${groups * each}$（根）；再加备用：$${groups * each} + ${extra} = ${groups * each + extra}$（根）。`,
            };
        }
        return {
            tp: "计算巩固",
            sn: item.number || String(idx + 1),
            tg: tag,
            q: isStepUp
                ? `（进阶变式）列式计算并检验：$(38 + 47) \\times 4 - 90 = (\\quad\\quad)$`
                : `计算并检验：$48 + 37 = (\\quad\\quad)$，$9 \\times 8 = (\\quad\\quad)$`,
            ln: 2,
            h: "注意个位相加满十向前一位进 1，写完后逆运算验算一遍。",
            a: isStepUp ? "$250$" : "$85$，$72$",
            sol: isStepUp
                ? "先算括号内 $38 + 47 = 85$，再算 $85 \\times 4 = 340$，最后 $340 - 90 = 250$。"
                : "$48 + 37 = 85$，$9 \\times 8 = 72$。",
        };
    });
    return (0, practice_sheet_1.parsePracticeSheetResult)({
        t: isStepUp ? "专属进阶提优巩固卷" : "专属错因变式巩固卷",
        min: Math.max(8, generated.length * 3),
        qs: generated,
    }, payload);
}
async function runPracticeSheetGeneration(payload, reasoningLevel = "light", signal, fetcher = fetch, onQuestionReady) {
    const config = (0, config_1.getProviderConfig)("doubao", reasoningLevel);
    if (config.mock) {
        const document = buildMockPracticeSheet(payload);
        if (onQuestionReady) {
            for (const q of document.questions) {
                if (signal?.aborted)
                    break;
                await new Promise((resolve) => setTimeout(resolve, 420));
                if (signal?.aborted)
                    break;
                onQuestionReady({
                    index: q.index,
                    type: q.type,
                    ...(q.sourceNumber ? { sourceNumber: q.sourceNumber } : {}),
                    targetTag: q.targetTag,
                    stem: q.stem,
                    answerLines: q.answerLines,
                });
            }
        }
        return { document, modelId: "mock-practice-sheet", mode: "demo" };
    }
    const hasRequestyFallback = Boolean(process.env.REQUESTY_API_KEY?.trim());
    if ((!config.apiKey || !config.modelId) && !hasRequestyFallback) {
        throw new Error("出卷模型尚未配置完成，请稍后重试。");
    }
    const requests = new request_controller_registry_1.RequestControllerRegistry();
    let streamBuffer = "";
    let emittedCount = 0;
    const handleDelta = onQuestionReady
        ? (chunk) => {
            streamBuffer += chunk;
            const previews = (0, practice_sheet_1.extractCompletedPracticeQuestions)(streamBuffer);
            while (emittedCount < previews.length) {
                onQuestionReady(previews[emittedCount]);
                emittedCount += 1;
            }
        }
        : undefined;
    const text = await (0, provider_text_request_1.requestModelText)({ config, fetcher, requests, signal }, PRACTICE_SHEET_SYSTEM_PROMPT, buildPracticeSheetUserPrompt(payload), undefined, true, 90_000, signal, 5000, handleDelta);
    const parsed = (0, model_support_1.parseJsonObject)(text);
    const document = (0, practice_sheet_1.parsePracticeSheetResult)(parsed, payload);
    return {
        document,
        modelId: config.modelId,
        mode: "live",
    };
}
