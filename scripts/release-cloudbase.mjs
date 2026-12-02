import { spawn, execFile } from "node:child_process";
import { promisify } from "node:util";
import { cp, mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const REQUIRED_STATIC_FILES = [
  "index.html",
  "cuotiben/index.html",
  "MP_verify_RIvPFd4kLtoowQuV.txt",
  "brand/founder-wechat-qr.png",
];
const FORBIDDEN_STATIC_NAMES = new Set([
  ".git",
  ".next",
  "node_modules",
  "package.json",
  "package-lock.json",
  "pnpm-lock.yaml",
  "cloudbaserc.json",
  "supabase",
  "functions",
  "scripts",
  "tests",
]);
const FORBIDDEN_DEV_URL_PATTERN = /http:\/\/(?:127\.0\.0\.1|localhost|172\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+):\d+/;
const MIN_STATIC_FILE_COUNT = 20;
const MAX_STATIC_FILE_COUNT = 1000;
const STATE_FILE_URL = new URL("../.cloudbase-release-state.json", import.meta.url);

async function collectFiles(dir, matcher = () => true, results = []) {
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    const fullPath = join(dir, entry.name);
    if (entry.isDirectory()) await collectFiles(fullPath, matcher, results);
    else if (matcher(entry.name, fullPath)) results.push(fullPath);
  }
  return results;
}

/** Guard local static output before uploading directly. */
export async function verifyStaticBundle(outDirInput, expectedApiBase) {
  const outDir = outDirInput instanceof URL ? fileURLToPath(outDirInput) : outDirInput;
  for (const rel of REQUIRED_STATIC_FILES) {
    const info = await stat(join(outDir, rel)).catch(() => null);
    if (!info || !info.isFile() || info.size === 0) {
      throw new Error(`静态发布产物缺少关键文件或为空：${rel}，停止发布`);
    }
  }
  const allFiles = await collectFiles(outDir);
  if (allFiles.length < MIN_STATIC_FILE_COUNT || allFiles.length > MAX_STATIC_FILE_COUNT) {
    throw new Error(`静态发布产物文件数量异常（${allFiles.length} 个），停止发布以防误传`);
  }
  for (const file of allFiles) {
    const segments = relative(outDir, file).split(/[\\/]/);
    for (const seg of segments) {
      if (seg.startsWith(".env") || seg.startsWith(".") || FORBIDDEN_STATIC_NAMES.has(seg)) {
        throw new Error(`静态发布产物包含敏感或非构建文件（${relative(outDir, file)}），禁止发布`);
      }
    }
  }
  const bundles = [
    ...(await collectFiles(join(outDir, "_next/static/chunks"), name => name.endsWith(".js"))),
    ...(await collectFiles(join(outDir, "cuotiben/assets"), name => name.endsWith(".js"))),
  ];
  if (bundles.length === 0) throw new Error("静态发布产物缺少前端 JS bundle，停止发布");
  let foundApiBase = false;
  for (const file of bundles) {
    const text = await readFile(file, "utf8");
    if (expectedApiBase && text.includes(expectedApiBase)) foundApiBase = true;
    const leaked = text.match(FORBIDDEN_DEV_URL_PATTERN);
    if (leaked) throw new Error(`静态产物包含本地开发地址 (${leaked[0]})，禁止直接发布`);
  }
  if (expectedApiBase && !foundApiBase) {
    throw new Error(`静态产物未包含预期线上接口地址 (${expectedApiBase})，禁止直接发布`);
  }
  return allFiles.length;
}

/** Copy verified `out/` into a fresh OS temp directory so project-root secrets are physically unreachable. */
export async function prepareIsolatedStaticDir(outDirInput, expectedApiBase) {
  const outDir = outDirInput instanceof URL ? fileURLToPath(outDirInput) : outDirInput;
  const fileCount = await verifyStaticBundle(outDir, expectedApiBase);
  const stageDir = await mkdtemp(join(tmpdir(), "fdzy-hosting-"));
  try {
    await cp(outDir, stageDir, { recursive: true });
    await verifyStaticBundle(stageDir, expectedApiBase);
    return { stageDir, fileCount };
  } catch (error) {
    await rm(stageDir, { recursive: true, force: true }).catch(() => {});
    throw error;
  }
}

/** Deterministic SHA-256 fingerprint of all backend artifacts deployed to CloudBase learning-api. */
export async function computeBackendDistFingerprint(rootDirInput) {
  const rootDir = rootDirInput instanceof URL ? fileURLToPath(rootDirInput) : rootDirInput;
  const dirs = [
    "functions/learning-api/dist",
    "cuotiben/api",
    "cuotiben/server",
    "cuotiben/shared",
  ];
  const singleFiles = [
    "functions/learning-api/package.json",
    "functions/learning-api/package-lock.json",
  ];
  const files = [];
  for (const relDir of dirs) {
    files.push(...(await collectFiles(join(rootDir, relDir))));
  }
  for (const relFile of singleFiles) {
    const full = join(rootDir, relFile);
    const info = await stat(full).catch(() => null);
    if (info?.isFile()) files.push(full);
  }
  files.sort((a, b) => relative(rootDir, a).localeCompare(relative(rootDir, b)));
  if (files.length === 0) throw new Error("后端构建产物为空，无法计算指纹");
  const hash = createHash("sha256");
  for (const file of files) {
    hash.update(relative(rootDir, file));
    hash.update("\0");
    hash.update(await readFile(file));
    hash.update("\0");
  }
  return hash.digest("hex");
}

async function readReleaseState() {
  try {
    return JSON.parse(await readFile(STATE_FILE_URL, "utf8"));
  } catch {
    return null;
  }
}

async function writeReleaseState(patch) {
  const prev = (await readReleaseState()) ?? {};
  await writeFile(STATE_FILE_URL, JSON.stringify({ ...prev, ...patch, updatedAt: new Date().toISOString() }, null, 2));
}

async function verifyLiveStaticEndpoints(origin) {
  const mustOk = ["/", "/cuotiben/", "/MP_verify_RIvPFd4kLtoowQuV.txt"];
  const must404 = ["/.env.local", "/package.json"];
  await Promise.all([
    ...mustOk.map(async path => {
      const res = await fetch(`${origin}${path}`, { signal: AbortSignal.timeout(15_000) });
      if (res.status !== 200) throw new Error(`线上静态健康检查失败：${origin}${path} 返回 ${res.status}`);
    }),
    ...must404.map(async path => {
      const res = await fetch(`${origin}${path}`, { signal: AbortSignal.timeout(15_000) });
      if (res.status !== 404) throw new Error(`安全门禁拦截：${origin}${path} 返回 ${res.status}（必须为 404）`);
    }),
  ]);
}

export async function validateRelease(run) {
  await Promise.all([
    run("npm", ["run", "build:function"]),
    run("npm", ["run", "typecheck"]),
    run("npm", ["run", "lint"]),
  ]);
  await run("npm", ["run", "test"]);
  await run("npm", ["run", "build:cloudbase", "--", "--webpack"]);
}

/** A frontend deployment is unreachable until the live backend has passed. */
export async function releaseCloudbase(steps) {
  await steps.validate();
  const skipBackend = steps.shouldSkipBackend ? await steps.shouldSkipBackend() : false;
  let cases;
  if (skipBackend) {
    cases = await (steps.verifyBackendLight ? steps.verifyBackendLight() : steps.verifyBackend());
  } else {
    const before = await steps.configFingerprint();
    await steps.deployBackend();
    if (before !== await steps.configFingerprint()) throw new Error("线上函数配置发生变化，停止发布；不得自动覆盖或回滚密钥");
    cases = await steps.verifyBackend();
    if (steps.onBackendVerified) await steps.onBackendVerified();
  }
  await steps.deployFrontend();
  await steps.verifyBrowser(cases[0]);
}

async function main() {
  const args = new Set(process.argv.slice(2));
  const forceFull = args.has("--full");
  const useCloudBuild = args.has("--cloud-build");
  const config = JSON.parse(await readFile(new URL("../cloudbaserc.json", import.meta.url), "utf8"));
  const env = ["--env-id", config.envId];
  const rootDirUrl = new URL("..", import.meta.url);
  const run = (command, cmdArgs) => new Promise((resolve, reject) => {
    const child = spawn(command, cmdArgs, { stdio: "inherit" });
    child.once("error", reject);
    child.once("exit", code => code === 0 ? resolve() : reject(new Error(`${command} 执行失败，后续发布已停止`)));
  });

  let currentBackendFingerprint = null;
  await releaseCloudbase({
    validate: () => validateRelease(run),
    shouldSkipBackend: async () => {
      currentBackendFingerprint = await computeBackendDistFingerprint(rootDirUrl);
      if (forceFull) return false;
      const state = await readReleaseState();
      const unchanged = Boolean(state?.backendFingerprint && state.backendFingerprint === currentBackendFingerprint);
      if (unchanged) {
        console.log(JSON.stringify({ check: "backend-fingerprint", unchanged: true, action: "skip-backend-upload" }));
      }
      return unchanged;
    },
    configFingerprint: async () => {
      // Never print CLI detail responses: they contain secrets and signed code URLs.
      let stdout;
      try { ({ stdout } = await promisify(execFile)("tcb", ["fn", "detail", "learning-api", ...env, "--json"], { maxBuffer: 4000000 })); }
      catch { throw new Error("无法读取线上函数配置，停止发布"); }
      const { data } = JSON.parse(stdout.slice(stdout.indexOf("{")));
      if (!data?.Environment || !data.Runtime) throw new Error("线上配置快照不完整，停止发布");
      const variables = [...data.Environment.Variables].sort((a, b) => a.Key.localeCompare(b.Key));
      return createHash("sha256").update(JSON.stringify({ variables, runtime: data.Runtime, timeout: data.Timeout,
        memory: data.MemorySize, type: data.Type, protocol: data.ProtocolType })).digest("hex");
    },
    // Code-only update deliberately avoids cloudbaserc envVariables interpolation/config replacement.
    deployBackend: () => run("tcb", ["fn", "code", "update", "learning-api", "--dir", "functions/learning-api", ...env, "--json"]),
    verifyBackend: async () => {
      const apiBase = config.app.envVariables.NEXT_PUBLIC_API_BASE_URL;
      const { waitForKnowledgeMapBackend } = await import("./knowledge-map-release-gate.mjs");
      await waitForKnowledgeMapBackend(apiBase);
      const [
        { verifyQuestionStatistics },
        { verifyRecognition },
        { verifyNotebookRelease },
        { verifyKnowledgeMaps },
      ] = await Promise.all([
        import("./verify-question-statistics-release.mjs"),
        import("./verify-recognition-release.mjs"),
        import("./verify-notebook-release.mjs"),
        import("./verify-knowledge-map-release.mjs"),
      ]);
      const [, , , cases] = await Promise.all([
        verifyQuestionStatistics(apiBase),
        verifyRecognition(),
        verifyNotebookRelease(apiBase, "https://fudaozuoye.com"),
        verifyKnowledgeMaps({ skipReadinessWait: true }),
      ]);
      return cases;
    },
    verifyBackendLight: async () => {
      const { verifySingleKnowledgeMapCase } = await import("./verify-knowledge-map-release.mjs");
      return verifySingleKnowledgeMapCase();
    },
    onBackendVerified: async () => {
      if (currentBackendFingerprint) await writeReleaseState({ backendFingerprint: currentBackendFingerprint });
    },
    deployFrontend: async () => {
      const outDirUrl = new URL("../out", import.meta.url);
      const apiBase = config.app.envVariables.NEXT_PUBLIC_API_BASE_URL;
      if (useCloudBuild) {
        await verifyStaticBundle(outDirUrl, apiBase);
        await run("tcb", [
          "app", "deploy", config.app.serviceName, ...env,
          "--framework", "next",
          "--build-command", "npm run build:cloudbase -- --webpack",
          "--output-dir", "out",
          "--deploy-path", config.app.deployPath,
          "--enable-git-ignore",
          "--ignore", ".env*,.git/**,.codex/**,.agents/**,tests/**,docs/**,supabase/**,outputs/**,_bmad-output/**",
          "--force", "--json",
        ]);
      } else {
        const cloudPath = config.app.deployPath.replace(/^\/+/, "");
        const { stageDir, fileCount } = await prepareIsolatedStaticDir(outDirUrl, apiBase);
        console.log(JSON.stringify({ check: "isolated-static-stage", fileCount, deployPath: cloudPath }));
        try {
          await run("tcb", [
            "hosting", "deploy", stageDir, cloudPath, ...env,
            "--verify", "--safe",
            "--entry", "index.html,cuotiben/index.html",
            "--concurrency", "25",
            "--json",
          ]);
        } finally {
          await rm(stageDir, { recursive: true, force: true }).catch(() => {});
        }
      }
      await verifyLiveStaticEndpoints("https://fudaozuoye.com");
      console.log(JSON.stringify({ check: "live-static-audit", passed: true }));
    },
    verifyBrowser: async sample => (await import("./verify-knowledge-map-browser.mjs")).verifyKnowledgeMapBrowser(sample),
  });
  console.log("发布验收通过：配置未变，线上真实模型图谱、浏览器节点连线和图片导出均已验证。");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(error => { console.error(error.message); process.exitCode = 1; });
}
