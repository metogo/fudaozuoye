import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  isDoubaoCircuitOpen,
  resetFailoverCircuitForTests,
} from "@/lib/learning/providers/fallback-router";
import { requestModelText } from "@/lib/learning/providers/provider-text-request";
import { RequestControllerRegistry } from "@/lib/learning/providers/request-controller-registry";
import type { ProviderConfig } from "@/lib/learning/providers/config";

const doubaoConfig: ProviderConfig = {
  id: "doubao",
  label: "豆包",
  apiKey: "dead-doubao-key",
  modelId: "doubao-seed-2-0-lite",
  baseUrl: "https://ark.cn-beijing.volces.com/api/v3/chat/completions",
  protocol: "chat-completions",
  mock: false,
};

function okChatJson(content: string): Response {
  return new Response(
    JSON.stringify({
      choices: [{ message: { content } }],
    }),
    { status: 200, headers: { "Content-Type": "application/json" } },
  );
}

describe("运行时豆包失效自动平滑兜底到 Requesty 多模型", () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    resetFailoverCircuitForTests();
    process.env.REQUESTY_API_KEY = "test-requesty-key";
    delete process.env.REQUESTY_FALLBACK_MODELS;
    delete process.env.REQUESTY_VISION_FALLBACK_MODELS;
  });

  afterEach(() => {
    resetFailoverCircuitForTests();
    for (const key of Object.keys(process.env)) {
      if (!(key in originalEnv)) delete process.env[key];
    }
    Object.assign(process.env, originalEnv);
    vi.restoreAllMocks();
  });

  it("豆包返回 401 Key 失效时，当次请求立即平滑切换到 Requesty 视觉模型，并开启熔断避免后续重复撞死 Key", async () => {
    const calls: Array<{ url: string; model: string }> = [];
    const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const body = JSON.parse(String(init?.body ?? "{}")) as { model?: string; thinking?: unknown };
      calls.push({ url, model: body.model ?? "" });
      if (url.includes("volces.com")) {
        return new Response(JSON.stringify({ error: { message: "Invalid API key" } }), { status: 401 });
      }
      // Requesty fallback must NOT carry Doubao-only thinking field
      expect(body.thinking).toBeUndefined();
      return okChatJson('{"ok":true}');
    });

    const first = await requestModelText(
      { config: doubaoConfig, fetcher: fetcher as unknown as typeof fetch, requests: new RequestControllerRegistry() },
      "sys",
      "prompt",
      "data:image/jpeg;base64,abc",
      true,
    );
    expect(first).toBe('{"ok":true}');
    expect(calls).toHaveLength(2);
    expect(calls[0].url).toContain("volces.com");
    expect(calls[1].url).toContain("router.requesty.ai");
    expect(calls[1].model).toBe("google/gemini-4-hydrogen");
    expect(isDoubaoCircuitOpen()).toBe(true);

    // 2nd request during circuit-open window skips dead Doubao completely
    const second = await requestModelText(
      { config: doubaoConfig, fetcher: fetcher as unknown as typeof fetch, requests: new RequestControllerRegistry() },
      "sys",
      "prompt2",
      "data:image/jpeg;base64,abc",
      true,
    );
    expect(second).toBe('{"ok":true}');
    expect(calls).toHaveLength(3);
    expect(calls[2].url).toContain("router.requesty.ai");
  });

  it("首个备用模型返回 503 时自动顺延到下一个模型，且带图请求自动过滤纯文本 deepseek", async () => {
    process.env.REQUESTY_FALLBACK_MODELS = "deepseek/deepseek-v4-pro-0813,google/gemini-4-hydrogen,openai/gpt-5.6-sol";
    const triedModels: string[] = [];
    const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const body = JSON.parse(String(init?.body ?? "{}")) as { model?: string };
      if (url.includes("volces.com")) return new Response("quota exceeded", { status: 402 });
      triedModels.push(body.model ?? "");
      if (body.model === "google/gemini-4-hydrogen") return new Response("upstream busy", { status: 503 });
      return okChatJson("fallback-ok");
    });

    const out = await requestModelText(
      { config: doubaoConfig, fetcher: fetcher as unknown as typeof fetch, requests: new RequestControllerRegistry() },
      "sys",
      "prompt",
      "data:image/jpeg;base64,abc",
      false,
    );
    expect(out).toBe("fallback-ok");
    expect(triedModels).toEqual(["google/gemini-4-hydrogen", "openai/gpt-5.6-sol"]);
  });

  it("客户端 400 错误不触发误熔断", async () => {
    const fetcher = vi.fn(async () => new Response("bad request", { status: 400 }));
    await expect(
      requestModelText(
        { config: doubaoConfig, fetcher: fetcher as unknown as typeof fetch, requests: new RequestControllerRegistry() },
        "sys",
        "prompt",
      ),
    ).rejects.toThrow(/400/);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(isDoubaoCircuitOpen()).toBe(false);
  });
});
