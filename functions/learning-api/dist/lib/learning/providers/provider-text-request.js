"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.requestModelText = requestModelText;
const errors_1 = require("../errors");
const fallback_router_1 = require("./fallback-router");
const model_support_1 = require("./model-support");
async function requestModelText(context, system, prompt, imageDataUrl, jsonMode = false, timeoutMs = 60_000, externalSignal, maxTokens = 3000, onDelta) {
    const instructions = jsonMode ? `${system}\n${jsonMathInstruction}` : system;
    const controller = new AbortController();
    const release = context.requests.track(controller);
    const abort = () => controller.abort();
    externalSignal?.addEventListener("abort", abort, { once: true });
    context.signal?.addEventListener("abort", abort, { once: true });
    if (externalSignal?.aborted || context.signal?.aborted)
        controller.abort();
    let timedOut = false;
    const timeout = setTimeout(() => { timedOut = true; controller.abort(); }, timeoutMs);
    try {
        const primaryBody = {
            ...(context.config.protocol === "responses"
                ? (0, model_support_1.responsesBody)(context.config.modelId, instructions, prompt, imageDataUrl, maxTokens)
                : (0, model_support_1.chatBody)(context.config.modelId, instructions, prompt, imageDataUrl, jsonMode, context.config.id === "doubao", maxTokens)),
            ...(onDelta ? { stream: true } : {}),
        };
        const { response, protocol } = await (0, fallback_router_1.fetchWithProviderFailover)({
            providerId: context.config.id,
            primaryApiKey: context.config.apiKey,
            primaryBaseUrl: context.config.baseUrl,
            primaryModelId: context.config.modelId,
            primaryProtocol: context.config.protocol,
            primaryBody,
            system: instructions,
            prompt,
            imageDataUrl,
            jsonMode,
            stream: Boolean(onDelta),
            maxTokens,
            fetcher: context.fetcher,
            signal: controller.signal,
        });
        if (!response.ok)
            throw (0, errors_1.providerError)(`模型请求失败（${response.status}）`, response.status === 429 ? 429 : 502);
        if (onDelta)
            return await readTextStream(response, protocol, onDelta);
        const payload = await response.json();
        return (0, model_support_1.extractText)(payload, protocol);
    }
    catch (error) {
        if (error instanceof DOMException && error.name === "AbortError" && timedOut)
            throw (0, errors_1.providerError)("模型响应超时，请稍后重试同一模型", 504);
        throw error;
    }
    finally {
        controller.abort();
        clearTimeout(timeout);
        externalSignal?.removeEventListener("abort", abort);
        context.signal?.removeEventListener("abort", abort);
        release();
    }
}
const jsonMathInstruction = String.raw `JSON 公式协议：所有文本字段中的完整公式使用 $...$ 或 $$...$$。严格按 JSON 转义反斜杠：公式 \frac{1}{2} 在 JSON 字符串中写成 "$\\frac{1}{2}$"；公式换行命令的两个反斜杠在 JSON 中写成四个反斜杠。不得输出控制字符代替公式命令，不得把公式拆开到不同字段。`;
async function readTextStream(response, protocol, onDelta) {
    if (!response.body || !response.headers.get("content-type")?.includes("text/event-stream"))
        throw new Error("模型未建立流式连接");
    const reader = response.body.getReader(), decoder = new TextDecoder();
    let buffer = "", output = "", terminal = false;
    const accept = (text) => {
        output += text;
        if (output.length > 60000)
            throw new Error("模型输出超过安全长度");
        onDelta(text);
    };
    try {
        while (true) {
            const { value, done } = await reader.read();
            buffer += decoder.decode(value, { stream: !done });
            if (buffer.length > 100000)
                throw new Error("模型流式数据异常");
            const lines = buffer.split(/\r?\n/);
            buffer = lines.pop();
            for (const line of lines)
                terminal = (0, model_support_1.emitProviderDelta)(line, protocol, accept) || terminal;
            if (done)
                break;
        }
        if (buffer.trim())
            terminal = (0, model_support_1.emitProviderDelta)(buffer, protocol, accept) || terminal;
        if (!terminal || !output.trim())
            throw new Error("模型输出未完整结束");
        return output;
    }
    finally {
        await reader.cancel();
        reader.releaseLock();
    }
}
