import { describe, expect, it, vi } from "vitest";
// @ts-expect-error The operational Node entrypoint is JavaScript, exercised directly here.
import { computeBackendDistFingerprint, prepareIsolatedStaticDir, releaseCloudbase, validateRelease, verifyStaticBundle } from "../scripts/release-cloudbase.mjs";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
// @ts-expect-error Exercise the same Node readiness check used by the release entrypoint.
import { waitForKnowledgeMapBackend } from "../scripts/knowledge-map-release-gate.mjs";

function steps() {
  return { validate: vi.fn(), configFingerprint: vi.fn().mockResolvedValue("same"), deployBackend: vi.fn(),
    verifyBackend: vi.fn().mockResolvedValue([{}]), deployFrontend: vi.fn(), verifyBrowser: vi.fn() };
}
function createValidOutDir(dir: string, apiBase: string) {
  mkdirSync(join(dir, "cuotiben/assets"), { recursive: true });
  mkdirSync(join(dir, "brand"), { recursive: true });
  mkdirSync(join(dir, "_next/static/chunks"), { recursive: true });
  writeFileSync(join(dir, "index.html"), "<html>ok</html>");
  writeFileSync(join(dir, "cuotiben/index.html"), "<html>notebook</html>");
  writeFileSync(join(dir, "MP_verify_RIvPFd4kLtoowQuV.txt"), "verify");
  writeFileSync(join(dir, "brand/founder-wechat-qr.png"), "pngdata");
  writeFileSync(join(dir, "_next/static/chunks/app.js"), `const api="${apiBase}";`);
  for (let i = 0; i < 16; i++) {
    writeFileSync(join(dir, `_next/static/chunks/chunk-${i}.js`), `export const n=${i};`);
  }
}

describe("发布不可跳过线上图谱验收", () => {
  it("正式发布检查覆盖测试代码，并行前置校验且要求全库零错误、零警告", async () => {
    const run = vi.fn<(command: string, args: string[]) => Promise<void>>().mockResolvedValue(undefined);
    await validateRelease(run);
    expect(run.mock.calls.slice(0, 3)).toEqual([
      ["npm", ["run", "build:function"]],
      ["npm", ["run", "typecheck"]],
      ["npm", ["run", "lint"]],
    ]);
    expect(run.mock.calls.slice(3)).toEqual([
      ["npm", ["run", "test"]],
      ["npm", ["run", "build:cloudbase", "--", "--webpack"]],
    ]);
    const manifest: { scripts: Record<string, string> } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
    expect(manifest.scripts.lint).toBe("eslint . --max-warnings 0");
    expect(manifest.scripts).not.toHaveProperty("lint:release");
  });
  it("全库 lint 未通过时停止构建与发布，不降级成局部检查", async () => {
    const run = vi.fn(async (_command: string, args: string[]) => {
      if (args[1] === "lint") throw new Error("lint failed");
    });
    const actions = steps();
    actions.validate.mockImplementation(() => validateRelease(run));
    await expect(releaseCloudbase(actions)).rejects.toThrow("lint failed");
    expect(run).not.toHaveBeenCalledWith("npm", ["run", "test"]);
    expect(run).not.toHaveBeenCalledWith("npm", ["run", "build:cloudbase", "--", "--webpack"]);
    expect(actions.configFingerprint).not.toHaveBeenCalled();
    expect(actions.deployBackend).not.toHaveBeenCalled();
    expect(actions.deployFrontend).not.toHaveBeenCalled();
  });
  it("顺序必须是检查、后端、配置核对、真实生成、前端、浏览器", async () => {
    const calls: string[] = [], actions = steps();
    for (const key of Object.keys(actions) as (keyof typeof actions)[]) actions[key].mockImplementation(async () => {
      calls.push(key); return key === "configFingerprint" ? "same" : [{}];
    });
    await releaseCloudbase(actions);
    expect(calls).toEqual(["validate", "configFingerprint", "deployBackend", "configFingerprint", "verifyBackend", "deployFrontend", "verifyBrowser"]);
  });
  it("仅前端变更且后端指纹未变时，跳过后端上传但仍执行轻量后端验证与浏览器验收", async () => {
    const calls: string[] = [];
    const actions = {
      ...steps(),
      shouldSkipBackend: vi.fn(async () => { calls.push("shouldSkipBackend"); return true; }),
      verifyBackendLight: vi.fn(async () => { calls.push("verifyBackendLight"); return [{ ok: true }]; }),
    };
    actions.validate.mockImplementation(async () => { calls.push("validate"); });
    actions.deployFrontend.mockImplementation(async () => { calls.push("deployFrontend"); });
    actions.verifyBrowser.mockImplementation(async () => { calls.push("verifyBrowser"); });
    await releaseCloudbase(actions);
    expect(calls).toEqual(["validate", "shouldSkipBackend", "verifyBackendLight", "deployFrontend", "verifyBrowser"]);
    expect(actions.deployBackend).not.toHaveBeenCalled();
    expect(actions.configFingerprint).not.toHaveBeenCalled();
  });
  it.each(["validate", "deployBackend", "verifyBackend"] as const)("%s失败后禁止发布前端", async key => {
    const actions = steps(); actions[key].mockRejectedValue(new Error("failure"));
    await expect(releaseCloudbase(actions)).rejects.toThrow();
    expect(actions.deployFrontend).not.toHaveBeenCalled();
  });
  it("配置变化时停止，不能静默覆盖生产密钥", async () => {
    const actions = steps(); actions.configFingerprint.mockResolvedValueOnce("before").mockResolvedValueOnce("after");
    await expect(releaseCloudbase(actions)).rejects.toThrow("配置发生变化");
    expect(actions.verifyBackend).not.toHaveBeenCalled();
    expect(actions.deployFrontend).not.toHaveBeenCalled();
  });
  it("浏览器失败不能报告发布验收成功", async () => {
    const actions = steps(); actions.verifyBrowser.mockRejectedValue(new Error("图谱未完成"));
    await expect(releaseCloudbase(actions)).rejects.toThrow("图谱未完成");
  });
  it("旧新实例交替返回时，必须连续两次收到新协议", async () => {
    const states = [false, true, false, true, true];
    const fetcher = vi.fn(async () => Response.json({ capabilities: { knowledgeMapStream: states.shift() ? 1 : undefined } }));
    await waitForKnowledgeMapBackend("https://example.invalid", fetcher, async () => undefined);
    expect(fetcher).toHaveBeenCalledTimes(5);
  });
  it("始终返回旧版本时到期失败，不会无限等待或假通过", async () => {
    vi.useFakeTimers();
    try {
      const fetcher = vi.fn(async () => Response.json({ providers: [] }));
      await expect(waitForKnowledgeMapBackend("https://example.invalid", fetcher, async (ms: number) => { vi.setSystemTime(Date.now() + ms); })).rejects.toThrow("禁止发布前端");
      expect(fetcher).toHaveBeenCalledTimes(30);
    } finally { vi.useRealTimers(); }
  });
  it("静态产物校验与隔离目录会拦截敏感文件、本地开发地址泄露及异常文件数", async () => {
    const dir = mkdtempSync(join(tmpdir(), "fdzy-static-guard-"));
    let stageDir = "";
    try {
      const apiBase = "https://prod.example.com/api";
      createValidOutDir(dir, apiBase);
      const count = await verifyStaticBundle(dir, apiBase);
      expect(count).toBe(21);

      const staged = await prepareIsolatedStaticDir(dir, apiBase);
      stageDir = staged.stageDir;
      expect(stageDir).not.toBe(dir);
      expect(staged.fileCount).toBe(21);

      writeFileSync(join(dir, ".env.local"), "SECRET=1");
      await expect(verifyStaticBundle(dir, apiBase)).rejects.toThrow("敏感或非构建文件");
      rmSync(join(dir, ".env.local"));

      writeFileSync(join(dir, "_next/static/chunks/app.js"), `const api="${apiBase}";const bad="http://127.0.0.1:9000";`);
      await expect(verifyStaticBundle(dir, apiBase)).rejects.toThrow("本地开发地址");

      writeFileSync(join(dir, "_next/static/chunks/app.js"), `const api="https://other.invalid";`);
      await expect(verifyStaticBundle(dir, apiBase)).rejects.toThrow("预期线上接口地址");
    } finally {
      rmSync(dir, { recursive: true, force: true });
      if (stageDir) rmSync(stageDir, { recursive: true, force: true });
    }
  });
  it("后端产物指纹随内容变化而变化", async () => {
    const dir = mkdtempSync(join(tmpdir(), "fdzy-backend-fp-"));
    try {
      mkdirSync(join(dir, "functions/learning-api/dist"), { recursive: true });
      writeFileSync(join(dir, "functions/learning-api/dist/index.js"), "console.log(1);");
      writeFileSync(join(dir, "functions/learning-api/package.json"), "{}");
      const first = await computeBackendDistFingerprint(dir);
      const second = await computeBackendDistFingerprint(dir);
      expect(first).toBe(second);
      writeFileSync(join(dir, "functions/learning-api/dist/index.js"), "console.log(2);");
      const changed = await computeBackendDistFingerprint(dir);
      expect(changed).not.toBe(first);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
