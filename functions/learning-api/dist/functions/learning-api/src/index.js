"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
Object.defineProperty(exports, "__esModule", { value: true });
exports.main = void 0;
const node_crypto_1 = require("node:crypto");
const node_http_1 = require("node:http");
const analyze_1 = require("../../../lib/learning/http/analyze");
const question_entry_1 = require("../../../lib/learning/http/question-entry");
const board_cache_1 = require("../../../lib/learning/http/board-cache");
const consent_1 = require("../../../lib/learning/http/consent");
const expand_1 = require("../../../lib/learning/http/expand");
const providers_1 = require("../../../lib/learning/http/providers");
const solution_1 = require("../../../lib/learning/http/solution");
const similar_1 = require("../../../lib/learning/http/similar");
const transfer_1 = require("../../../lib/learning/http/transfer");
const tutor_1 = require("../../../lib/learning/http/tutor");
const turn_1 = require("../../../lib/learning/http/turn");
const emphasis_1 = require("../../../lib/learning/http/emphasis");
const knowledge_map_1 = require("../../../lib/learning/http/knowledge-map");
const node_practice_1 = require("../../../lib/learning/http/node-practice");
const knowledge_connection_1 = require("../../../lib/learning/http/knowledge-connection");
const sheet_check_1 = require("../../../lib/learning/http/sheet-check");
const practice_sheet_1 = require("../../../lib/learning/http/practice-sheet");
const feedback_1 = require("../../../lib/learning/http/feedback");
const notebook_store_1 = require("../../../lib/learning/http/notebook-store");
const verify_1 = require("../../../lib/learning/http/verify");
const question_statistics_1 = require("../../../lib/learning/http/question-statistics");
const wechat_auth_1 = require("../../../lib/learning/http/wechat-auth");
const wechat_pay_1 = require("../../../lib/learning/http/wechat-pay");
const config_1 = require("../../../lib/learning/wechat/config");
const quota_bridge_1 = require("../../../lib/learning/wechat/quota-bridge");
const request_guards_1 = require("../../../lib/learning/request-guards");
const maximumRequestBytes = 8 * 1024 * 1024;
const routes = {
    "POST /consent": consent_1.postConsent,
    "GET /providers": providers_1.getProviders,
    "GET /auth/wechat/start": wechat_auth_1.getWechatAuthStart,
    "GET /auth/wechat/callback": wechat_auth_1.getWechatAuthCallback,
    "GET /auth/me": wechat_auth_1.getAuthMe,
    "POST /auth/logout": wechat_auth_1.postAuthLogout,
    "GET /pay/catalog": wechat_pay_1.getPayCatalog,
    "POST /pay/coupons/preview": wechat_pay_1.postPayCouponPreview,
    "POST /pay/orders": wechat_pay_1.postPayOrders,
    "GET /pay/orders/status": wechat_pay_1.getPayOrderStatus,
    "GET /pay/orders/list": wechat_pay_1.getPayOrderList,
    "POST /pay/wechat/notify": wechat_pay_1.postWechatPayNotify,
    "POST /pay/funnel": wechat_pay_1.postPayFunnel,
    "GET /learning/statistics": question_statistics_1.getQuestionStatistics,
    "POST /learning/statistics": question_statistics_1.postQuestionEntry,
    "POST /learning/analyze": analyze_1.postAnalyze,
    "POST /learning/question-entry": question_entry_1.postQuestionAdmission,
    "POST /learning/board-cache": board_cache_1.postBoardCache,
    "POST /learning/expand": expand_1.postExpand,
    "POST /learning/verify": verify_1.postVerify,
    "POST /learning/transfer": transfer_1.postTransfer,
    "POST /learning/solution": solution_1.postSolution,
    "POST /learning/similar": similar_1.postSimilarCheck,
    "POST /learning/tutor": tutor_1.postTutor,
    "POST /learning/turn": turn_1.postTurn,
    "POST /learning/emphasis": emphasis_1.postEmphasis,
    "POST /learning/knowledge-map": knowledge_map_1.postKnowledgeMap,
    "POST /learning/node-practice": node_practice_1.postNodePractice,
    "POST /learning/knowledge-connection": knowledge_connection_1.postKnowledgeConnection,
    "POST /learning/sheet-check": sheet_check_1.postSheetCheck,
    "POST /learning/practice-sheet": practice_sheet_1.postPracticeSheet,
    "POST /feedback": feedback_1.postFeedback,
    "GET /notebook/items": notebook_store_1.getNotebookItems,
    "GET /notebook/items/detail": notebook_store_1.getNotebookItemDetail,
    "POST /notebook/items": notebook_store_1.postNotebookItems,
    "POST /notebook/items/attempt": notebook_store_1.postNotebookAttempt,
    "POST /notebook/items/subject": notebook_store_1.postNotebookSubject,
    "POST /notebook/items/delete": notebook_store_1.postNotebookDelete,
};
exports.main = (0, node_http_1.createServer)((request, response) => {
    void handle(request, response);
});
if (require.main === module)
    exports.main.listen(Number(process.env.PORT ?? 9000), process.env.HOST?.trim() || "0.0.0.0");
async function handle(incoming, outgoing) {
    const requestAbort = new AbortController();
    incoming.once("aborted", () => requestAbort.abort());
    outgoing.once("close", () => requestAbort.abort());
    try {
        if (incoming.method === "OPTIONS") {
            const response = new Response(null, { status: 204, headers: corsHeaders(incoming) });
            await writeResponse(outgoing, response);
            return;
        }
        if (normalizePath((incoming.url ?? "/").split("?", 1)[0]) === "/notebook") {
            for (const [key, value] of corsHeaders(incoming))
                outgoing.setHeader(key, value);
            const { notebookHandler } = await Promise.resolve().then(() => __importStar(require("../../../cuotiben/api/notebook.js")));
            const origins = new Set(["https://fudaozuoye.com", "https://www.fudaozuoye.com"]);
            const appOrigin = process.env.PUBLIC_APP_ORIGIN?.trim();
            if (appOrigin)
                origins.add(appOrigin);
            if ((0, request_guards_1.isDevLanOrigin)(incoming.headers.origin))
                origins.add(incoming.headers.origin);
            const payAbQuotaGate = async (req, body, signal) => {
                if ((0, config_1.normalizeAbVariant)(body?.abVariant) !== "pay")
                    return false;
                const headers = headersFromIncoming(req);
                const origin = process.env.PUBLIC_APP_ORIGIN?.trim() || headers.get("origin") || "https://fudaozuoye.com";
                const webReq = new Request(new URL(req.url ?? "/notebook", origin).toString(), { method: "POST", headers, signal });
                const entryId = typeof body.entryId === "string" ? body.entryId : "";
                const inputHash = (0, node_crypto_1.createHash)("sha256")
                    .update(JSON.stringify({ q: body.q ?? "", child: body.child ?? "", task: body.task ?? "", image: typeof body.image === "string" ? body.image.slice(0, 1024) : "" }))
                    .digest("hex");
                await (0, quota_bridge_1.admitPaidAbQuestion)({
                    request: webReq,
                    productScope: "notebook",
                    entryId,
                    inputHash,
                    abVariant: "pay",
                    requireDeduction: body.task !== "ink",
                });
                return true;
            };
            await notebookHandler(process.env.REQUESTY_API_KEY, 115000, process.env, origins, payAbQuotaGate)(incoming, outgoing);
            return;
        }
        const request = await toWebRequest(incoming, requestAbort.signal);
        const path = normalizePath(new URL(request.url).pathname);
        const handler = routes[`${request.method} ${path}`];
        const response = handler ? await handler(request) : new Response("接口不存在", { status: 404 });
        for (const [key, value] of corsHeaders(incoming))
            response.headers.set(key, value);
        await writeResponse(outgoing, response);
    }
    catch (error) {
        const message = error instanceof Error ? error.message : "服务请求失败";
        await writeResponse(outgoing, new Response(message, { status: message.includes("过大") ? 413 : 500 }));
    }
}
function corsHeaders(incoming) {
    if (process.env.CORS_MANAGED_BY_GATEWAY === "true")
        return new Headers();
    const origin = incoming.headers.origin;
    const allowedOrigin = process.env.PUBLIC_APP_ORIGIN?.trim();
    const matched = Boolean(origin && ((allowedOrigin && origin === allowedOrigin) || (0, request_guards_1.isDevLanOrigin)(origin)));
    if (!matched || !origin)
        return new Headers();
    return new Headers({
        "Access-Control-Allow-Origin": origin,
        "Access-Control-Allow-Credentials": "true",
        "Access-Control-Allow-Headers": "Content-Type",
        "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
        Vary: "Origin",
    });
}
function normalizePath(pathname) {
    const path = pathname.replace(/^\/api(?=\/|$)/, "") || "/";
    return path.length > 1 ? path.replace(/\/$/, "") : path;
}
function headersFromIncoming(incoming) {
    const headers = new Headers();
    for (const [name, value] of Object.entries(incoming.headers)) {
        if (typeof value === "string")
            headers.set(name, value);
        else if (value)
            headers.set(name, value.join(", "));
    }
    return headers;
}
async function toWebRequest(incoming, signal) {
    const body = await readBody(incoming);
    const headers = headersFromIncoming(incoming);
    const origin = process.env.PUBLIC_APP_ORIGIN?.trim() || headers.get("origin") || `${headers.get("x-forwarded-proto") ?? "https"}://${headers.get("x-forwarded-host") ?? headers.get("host") ?? "localhost"}`;
    return new Request(new URL(incoming.url ?? "/", origin).toString(), { method: incoming.method, headers, body: body.length ? new Uint8Array(body) : undefined, signal });
}
async function readBody(incoming) {
    const parts = [];
    let size = 0;
    for await (const part of incoming) {
        const chunk = Buffer.isBuffer(part) ? part : Buffer.from(part);
        size += chunk.length;
        if (size > maximumRequestBytes)
            throw new Error("请求内容过大");
        parts.push(chunk);
    }
    return Buffer.concat(parts);
}
async function writeResponse(outgoing, response) {
    const setCookies = typeof response.headers.getSetCookie === "function" ? response.headers.getSetCookie() : [];
    response.headers.forEach((value, key) => {
        if (key.toLowerCase() === "set-cookie")
            return;
        outgoing.setHeader(key, value);
    });
    if (setCookies.length > 0)
        outgoing.setHeader("set-cookie", setCookies);
    outgoing.statusCode = response.status;
    if (!response.body) {
        outgoing.end();
        return;
    }
    const reader = response.body.getReader();
    while (true) {
        const { done, value } = await reader.read();
        if (done)
            break;
        outgoing.write(Buffer.from(value));
    }
    outgoing.end();
}
