"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.isNotebookRequest = isNotebookRequest;
exports.isDevLanOrigin = isDevLanOrigin;
exports.assertSameOrigin = assertSameOrigin;
exports.assertContentLength = assertContentLength;
exports.assertRateLimit = assertRateLimit;
exports.assertImageFile = assertImageFile;
const errors_1 = require("./errors");
const requestBuckets = new Map();
// The notebook forwards these requests through its own same-origin Vercel routes.
const notebookOrigins = new Set([
    "https://cuotiben-orpin.vercel.app",
    "https://cuotiben-qa-xiaoweis-projects-cf1fe430.vercel.app",
]);
const notebookPaths = new Set(["/consent", "/learning/question-entry", "/learning/analyze", "/learning/tutor", "/learning/solution"]);
function isNotebookRequest(request) {
    return notebookOrigins.has(request.headers.get("origin") ?? "") && request.method === "POST"
        && notebookPaths.has(new URL(request.url).pathname.replace(/^\/api(?=\/)/, ""));
}
function isDevLanOrigin(origin) {
    if (process.env.NODE_ENV !== "development" || !origin)
        return false;
    return /^http:\/\/(localhost|127\.0\.0\.1|10\.\d{1,3}\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3}|172\.(1[6-9]|2\d|3[0-1])\.\d{1,3}\.\d{1,3})(:\d+)?$/.test(origin);
}
function assertSameOrigin(request) {
    const origin = request.headers.get("origin");
    if (!origin) {
        if (process.env.NODE_ENV === "production")
            throw new Error("请求来源不合法");
        return;
    }
    const url = new URL(request.url);
    if (origin === process.env.PUBLIC_APP_ORIGIN?.trim() || origin === "https://fudaozuoye.com" || new URL(origin).host === url.host || isDevLanOrigin(origin))
        return;
    if (isNotebookRequest(request))
        return;
    throw new Error("请求来源不合法");
}
function assertContentLength(request, maxBytes) {
    const raw = request.headers.get("content-length");
    if (raw && Number(raw) > maxBytes)
        throw new Error("请求内容过大");
}
function assertRateLimit(request, limit = 50, identity) {
    const key = identity || request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || request.headers.get("x-real-ip") || "local";
    const now = Date.now();
    const bucket = requestBuckets.get(key);
    if (!bucket || bucket.resetAt <= now) {
        requestBuckets.set(key, { count: 1, resetAt: now + 60_000 });
        return;
    }
    bucket.count += 1;
    if (bucket.count > limit)
        throw new errors_1.ServiceError("请求过于频繁，请稍后再试", 429, "RATE_LIMITED", true);
}
async function assertImageFile(file) {
    const allowed = new Set(["image/jpeg", "image/png", "image/webp"]);
    if (!allowed.has(file.type))
        throw new Error("仅支持 JPEG、PNG 或 WebP 图片");
    if (file.size === 0 || file.size > 6 * 1024 * 1024)
        throw new Error("处理后的图片必须小于 6MB");
    const bytes = new Uint8Array(await file.slice(0, 12).arrayBuffer());
    const jpeg = bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
    const png = bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47;
    const webp = String.fromCharCode(...bytes.slice(0, 4)) === "RIFF" && String.fromCharCode(...bytes.slice(8, 12)) === "WEBP";
    if (!(jpeg || png || webp))
        throw new Error("图片内容与文件格式不一致");
}
