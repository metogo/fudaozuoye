"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.resetFailoverCircuitForTests = resetFailoverCircuitForTests;
exports.isDoubaoCircuitOpen = isDoubaoCircuitOpen;
exports.getRequestyFallbackConfig = getRequestyFallbackConfig;
exports.shouldTriggerFailoverStatus = shouldTriggerFailoverStatus;
exports.fetchWithProviderFailover = fetchWithProviderFailover;
const model_support_1 = require("./model-support");
const transient_fetch_1 = require("./transient-fetch");
const DEFAULT_REQUESTY_URL = "https://router.requesty.ai/v1/chat/completions";
// Ordered fallback pools matching cuotiben/shared/models.js (vision-first for photo tasks).
const VISION_FALLBACK_MODELS = [
    "google/gemini-4-hydrogen",
    "openai/gpt-5.6-sol",
    "anthropic/claude-sonnet-5-5",
];
const TEXT_FALLBACK_MODELS = [
    "google/gemini-4-hydrogen",
    "openai/gpt-5.6-sol",
    "anthropic/claude-sonnet-5-5",
    "deepseek/deepseek-v4-pro-0813",
];
const AUTH_FAIL_COOLDOWN_MS = 5 * 60_000;
const TRANSIENT_FAIL_COOLDOWN_MS = 60_000;
const MODEL_FAIL_COOLDOWN_MS = 60_000;
const circuit = {
    doubaoDisabledUntil: 0,
    consecutiveTransientFails: 0,
    modelDisabledUntil: new Map(),
};
/** Exposed strictly for deterministic unit tests. */
function resetFailoverCircuitForTests() {
    circuit.doubaoDisabledUntil = 0;
    circuit.consecutiveTransientFails = 0;
    circuit.modelDisabledUntil.clear();
}
function isDoubaoCircuitOpen(now = Date.now()) {
    return circuit.doubaoDisabledUntil > now;
}
function getRequestyFallbackConfig(hasImage) {
    const apiKey = process.env.REQUESTY_API_KEY?.trim() ?? "";
    if (!apiKey)
        return null;
    const baseUrl = process.env.REQUESTY_BASE_URL?.trim() || DEFAULT_REQUESTY_URL;
    const customRaw = (hasImage ? process.env.REQUESTY_VISION_FALLBACK_MODELS : process.env.REQUESTY_FALLBACK_MODELS)?.trim()
        || process.env.REQUESTY_FALLBACK_MODELS?.trim();
    const baseList = customRaw
        ? customRaw.split(",").map((item) => item.trim()).filter(Boolean)
        : [...(hasImage ? VISION_FALLBACK_MODELS : TEXT_FALLBACK_MODELS)];
    const models = hasImage
        ? baseList.filter((m) => !m.startsWith("deepseek/"))
        : baseList;
    return models.length > 0 ? { apiKey, baseUrl, models } : null;
}
function shouldTriggerFailoverStatus(status) {
    return status === 401 || status === 402 || status === 403 || status === 429 || status >= 500;
}
function recordDoubaoFailure(status, now = Date.now()) {
    if (status === 401 || status === 402 || status === 403) {
        circuit.doubaoDisabledUntil = now + AUTH_FAIL_COOLDOWN_MS;
        circuit.consecutiveTransientFails = 0;
        return;
    }
    circuit.consecutiveTransientFails += 1;
    if (circuit.consecutiveTransientFails >= 2) {
        circuit.doubaoDisabledUntil = now + TRANSIENT_FAIL_COOLDOWN_MS;
    }
}
function recordDoubaoSuccess() {
    circuit.doubaoDisabledUntil = 0;
    circuit.consecutiveTransientFails = 0;
}
function pickCandidateModels(models, now = Date.now()) {
    const healthy = models.filter((m) => (circuit.modelDisabledUntil.get(m) ?? 0) <= now);
    return healthy.length > 0 ? healthy : models;
}
/**
 * Executes an upstream LLM HTTP request against the primary provider (Doubao) and,
 * on runtime key failure (401/402/403), rate limit (429), upstream outage (5xx), or
 * connection failure, transparently fails over to the configured Requesty model pool
 * (the same multi-model router used by /cuotiben/) with circuit-breaker protection.
 */
async function fetchWithProviderFailover(input) {
    const canFallback = input.providerId === "doubao" && Boolean(getRequestyFallbackConfig(Boolean(input.imageDataUrl)));
    const now = Date.now();
    const skipPrimary = canFallback && (!input.primaryApiKey || !input.primaryModelId || isDoubaoCircuitOpen(now));
    let primaryResponse = null;
    let primaryError = null;
    let primaryFailureStatus = null;
    if (!skipPrimary) {
        try {
            const response = await (0, transient_fetch_1.fetchWithTransientRetry)(input.fetcher, input.primaryBaseUrl, {
                method: "POST",
                headers: { "Content-Type": "application/json", Authorization: `Bearer ${input.primaryApiKey}` },
                body: JSON.stringify(input.primaryBody),
                signal: input.signal,
            });
            if (response.ok) {
                if (input.providerId === "doubao")
                    recordDoubaoSuccess();
                return {
                    response,
                    protocol: input.primaryProtocol,
                    usedModelId: input.primaryModelId,
                    usedFallback: false,
                };
            }
            primaryResponse = response;
            primaryFailureStatus = response.status;
            if (!canFallback || !shouldTriggerFailoverStatus(response.status)) {
                return {
                    response,
                    protocol: input.primaryProtocol,
                    usedModelId: input.primaryModelId,
                    usedFallback: false,
                };
            }
            recordDoubaoFailure(response.status);
            // Cancel/drain failed body cleanly before trying fallback
            void response.body?.cancel().catch(() => { });
        }
        catch (error) {
            primaryError = error;
            if (!canFallback || input.signal.aborted)
                throw error;
            recordDoubaoFailure(null);
        }
    }
    const fallback = getRequestyFallbackConfig(Boolean(input.imageDataUrl));
    if (!fallback) {
        if (primaryResponse) {
            return {
                response: primaryResponse,
                protocol: input.primaryProtocol,
                usedModelId: input.primaryModelId,
                usedFallback: false,
            };
        }
        throw primaryError ?? new Error("主模型不可用且未配置备用模型");
    }
    const candidates = pickCandidateModels(fallback.models);
    let lastFallbackResponse = null;
    let lastFallbackError = null;
    for (const modelId of candidates) {
        if (input.signal.aborted)
            break;
        const useJsonMode = Boolean(input.jsonMode) && !modelId.startsWith("anthropic/");
        const bodyObj = input.tool
            ? (0, model_support_1.chatToolBody)(modelId, input.system, input.prompt, input.tool, false, input.maxTokens ?? 3000)
            : {
                ...(0, model_support_1.chatBody)(modelId, input.system, input.prompt, input.imageDataUrl, useJsonMode, false, input.maxTokens),
                ...(input.stream ? { stream: true } : {}),
                ...(modelId.startsWith("deepseek/") ? { reasoning_effort: "low" } : {}),
            };
        try {
            const response = await input.fetcher(fallback.baseUrl, {
                method: "POST",
                headers: { "Content-Type": "application/json", Authorization: `Bearer ${fallback.apiKey}` },
                body: JSON.stringify(bodyObj),
                signal: input.signal,
            });
            if (response.ok) {
                circuit.modelDisabledUntil.delete(modelId);
                console.warn(JSON.stringify({
                    event: "provider_failover",
                    from: "doubao",
                    to: modelId,
                    reason: skipPrimary ? "circuit_open" : primaryFailureStatus ?? "network_error",
                    hasImage: Boolean(input.imageDataUrl),
                }));
                return {
                    response,
                    protocol: "chat-completions",
                    usedModelId: modelId,
                    usedFallback: true,
                };
            }
            lastFallbackResponse = response;
            if (shouldTriggerFailoverStatus(response.status) || response.status === 404) {
                circuit.modelDisabledUntil.set(modelId, Date.now() + MODEL_FAIL_COOLDOWN_MS);
                void response.body?.cancel().catch(() => { });
                continue;
            }
            return {
                response,
                protocol: "chat-completions",
                usedModelId: modelId,
                usedFallback: true,
            };
        }
        catch (error) {
            lastFallbackError = error;
            if (input.signal.aborted)
                throw error;
            circuit.modelDisabledUntil.set(modelId, Date.now() + MODEL_FAIL_COOLDOWN_MS);
        }
    }
    if (lastFallbackResponse) {
        return {
            response: lastFallbackResponse,
            protocol: "chat-completions",
            usedModelId: candidates[candidates.length - 1] ?? input.primaryModelId,
            usedFallback: true,
        };
    }
    if (primaryResponse) {
        return {
            response: primaryResponse,
            protocol: input.primaryProtocol,
            usedModelId: input.primaryModelId,
            usedFallback: false,
        };
    }
    throw lastFallbackError ?? primaryError ?? new Error("主备模型均暂时不可用，请稍后重试");
}
