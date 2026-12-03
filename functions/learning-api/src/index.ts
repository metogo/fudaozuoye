import { createHash } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { postAnalyze } from "../../../lib/learning/http/analyze";
import { postQuestionAdmission } from "../../../lib/learning/http/question-entry";
import { postBoardCache } from "../../../lib/learning/http/board-cache";
import { postConsent } from "../../../lib/learning/http/consent";
import { postExpand } from "../../../lib/learning/http/expand";
import { getProviders } from "../../../lib/learning/http/providers";
import { postSolution } from "../../../lib/learning/http/solution";
import { postSimilarCheck } from "../../../lib/learning/http/similar";
import { postTransfer } from "../../../lib/learning/http/transfer";
import { postTutor } from "../../../lib/learning/http/tutor";
import { postTurn } from "../../../lib/learning/http/turn";
import { postEmphasis } from "../../../lib/learning/http/emphasis";
import { postKnowledgeMap } from "../../../lib/learning/http/knowledge-map";
import { postNodePractice } from "../../../lib/learning/http/node-practice";
import { postKnowledgeConnection } from "../../../lib/learning/http/knowledge-connection";
import { postSheetCheck } from "../../../lib/learning/http/sheet-check";
import { postPracticeSheet } from "../../../lib/learning/http/practice-sheet";
import { postFeedback } from "../../../lib/learning/http/feedback";
import {
  getNotebookItemDetail,
  getNotebookItems,
  postNotebookAttempt,
  postNotebookDelete,
  postNotebookItems,
  postNotebookSubject,
} from "../../../lib/learning/http/notebook-store";
import { postVerify } from "../../../lib/learning/http/verify";
import { getQuestionStatistics, postQuestionEntry } from "../../../lib/learning/http/question-statistics";
import { getAuthMe, getWechatAuthCallback, getWechatAuthStart, postAuthLogout } from "../../../lib/learning/http/wechat-auth";
import { getPayCatalog, getPayOrderList, getPayOrderStatus, postPayCouponPreview, postPayFunnel, postPayOrders, postWechatPayNotify } from "../../../lib/learning/http/wechat-pay";
import { normalizeAbVariant } from "../../../lib/learning/wechat/config";
import { admitPaidAbQuestion } from "../../../lib/learning/wechat/quota-bridge";
import { isDevLanOrigin } from "../../../lib/learning/request-guards";

const maximumRequestBytes = 8 * 1024 * 1024;

const routes: Record<string, (request: Request) => Promise<Response> | Response> = {
  "POST /consent": postConsent,
  "GET /providers": getProviders,
  "GET /auth/wechat/start": getWechatAuthStart,
  "GET /auth/wechat/callback": getWechatAuthCallback,
  "GET /auth/me": getAuthMe,
  "POST /auth/logout": postAuthLogout,
  "GET /pay/catalog": getPayCatalog,
  "POST /pay/coupons/preview": postPayCouponPreview,
  "POST /pay/orders": postPayOrders,
  "GET /pay/orders/status": getPayOrderStatus,
  "GET /pay/orders/list": getPayOrderList,
  "POST /pay/wechat/notify": postWechatPayNotify,
  "POST /pay/funnel": postPayFunnel,
  "GET /learning/statistics": getQuestionStatistics,
  "POST /learning/statistics": postQuestionEntry,
  "POST /learning/analyze": postAnalyze,
  "POST /learning/question-entry": postQuestionAdmission,
  "POST /learning/board-cache": postBoardCache,
  "POST /learning/expand": postExpand,
  "POST /learning/verify": postVerify,
  "POST /learning/transfer": postTransfer,
  "POST /learning/solution": postSolution,
  "POST /learning/similar": postSimilarCheck,
  "POST /learning/tutor": postTutor,
  "POST /learning/turn": postTurn,
  "POST /learning/emphasis": postEmphasis,
  "POST /learning/knowledge-map": postKnowledgeMap,
  "POST /learning/node-practice": postNodePractice,
  "POST /learning/knowledge-connection": postKnowledgeConnection,
  "POST /learning/sheet-check": postSheetCheck,
  "POST /learning/practice-sheet": postPracticeSheet,
  "POST /feedback": postFeedback,
  "GET /notebook/items": getNotebookItems,
  "GET /notebook/items/detail": getNotebookItemDetail,
  "POST /notebook/items": postNotebookItems,
  "POST /notebook/items/attempt": postNotebookAttempt,
  "POST /notebook/items/subject": postNotebookSubject,
  "POST /notebook/items/delete": postNotebookDelete,
};

export const main = createServer((request, response) => {
  void handle(request, response);
});

if (require.main === module) main.listen(Number(process.env.PORT ?? 9000), process.env.HOST?.trim() || "0.0.0.0");

async function handle(incoming: IncomingMessage, outgoing: ServerResponse): Promise<void> {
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
      for (const [key, value] of corsHeaders(incoming)) outgoing.setHeader(key, value);
      const { notebookHandler } = await import("../../../cuotiben/api/notebook.js");
      const origins = new Set(["https://fudaozuoye.com", "https://www.fudaozuoye.com"]);
      const appOrigin = process.env.PUBLIC_APP_ORIGIN?.trim();
      if (appOrigin) origins.add(appOrigin);
      if (isDevLanOrigin(incoming.headers.origin)) origins.add(incoming.headers.origin!);
      const payAbQuotaGate = async (req: IncomingMessage, body: Record<string, unknown>, signal: AbortSignal) => {
        if (normalizeAbVariant(body?.abVariant) !== "pay") return false;
        const headers = headersFromIncoming(req);
        const origin = process.env.PUBLIC_APP_ORIGIN?.trim() || headers.get("origin") || "https://fudaozuoye.com";
        const webReq = new Request(new URL(req.url ?? "/notebook", origin).toString(), { method: "POST", headers, signal });
        const entryId = typeof body.entryId === "string" ? body.entryId : "";
        const inputHash = createHash("sha256")
          .update(JSON.stringify({ q: body.q ?? "", child: body.child ?? "", task: body.task ?? "", image: typeof body.image === "string" ? body.image.slice(0, 1024) : "" }))
          .digest("hex");
        await admitPaidAbQuestion({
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
    for (const [key, value] of corsHeaders(incoming)) response.headers.set(key, value);
    await writeResponse(outgoing, response);
  } catch (error) {
    const message = error instanceof Error ? error.message : "服务请求失败";
    await writeResponse(outgoing, new Response(message, { status: message.includes("过大") ? 413 : 500 }));
  }
}

function corsHeaders(incoming: IncomingMessage): Headers {
  if (process.env.CORS_MANAGED_BY_GATEWAY === "true") return new Headers();
  const origin = incoming.headers.origin;
  const allowedOrigin = process.env.PUBLIC_APP_ORIGIN?.trim();
  const matched = Boolean(origin && ((allowedOrigin && origin === allowedOrigin) || isDevLanOrigin(origin)));
  if (!matched || !origin) return new Headers();
  return new Headers({
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Credentials": "true",
    "Access-Control-Allow-Headers": "Content-Type",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    Vary: "Origin",
  });
}

function normalizePath(pathname: string): string {
  const path = pathname.replace(/^\/api(?=\/|$)/, "") || "/";
  return path.length > 1 ? path.replace(/\/$/, "") : path;
}

function headersFromIncoming(incoming: IncomingMessage): Headers {
  const headers = new Headers();
  for (const [name, value] of Object.entries(incoming.headers)) {
    if (typeof value === "string") headers.set(name, value);
    else if (value) headers.set(name, value.join(", "));
  }
  return headers;
}

async function toWebRequest(incoming: IncomingMessage, signal: AbortSignal): Promise<Request> {
  const body = await readBody(incoming);
  const headers = headersFromIncoming(incoming);
  const origin = process.env.PUBLIC_APP_ORIGIN?.trim() || headers.get("origin") || `${headers.get("x-forwarded-proto") ?? "https"}://${headers.get("x-forwarded-host") ?? headers.get("host") ?? "localhost"}`;
  return new Request(new URL(incoming.url ?? "/", origin).toString(), { method: incoming.method, headers, body: body.length ? new Uint8Array(body) : undefined, signal });
}

async function readBody(incoming: IncomingMessage): Promise<Buffer> {
  const parts: Buffer[] = [];
  let size = 0;
  for await (const part of incoming) {
    const chunk = Buffer.isBuffer(part) ? part : Buffer.from(part);
    size += chunk.length;
    if (size > maximumRequestBytes) throw new Error("请求内容过大");
    parts.push(chunk);
  }
  return Buffer.concat(parts);
}

async function writeResponse(outgoing: ServerResponse, response: Response): Promise<void> {
  const setCookies = typeof response.headers.getSetCookie === "function" ? response.headers.getSetCookie() : [];
  response.headers.forEach((value, key) => {
    if (key.toLowerCase() === "set-cookie") return;
    outgoing.setHeader(key, value);
  });
  if (setCookies.length > 0) outgoing.setHeader("set-cookie", setCookies);
  outgoing.statusCode = response.status;
  if (!response.body) {
    outgoing.end();
    return;
  }
  const reader = response.body.getReader();
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    outgoing.write(Buffer.from(value));
  }
  outgoing.end();
}
