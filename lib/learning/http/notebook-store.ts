import { createHash } from "node:crypto";
import { ServiceError } from "../errors";
import {
  buildPhotoCosPath,
  uploadBytesToCos,
  type CosUploadResult,
} from "../photo-archive";
import { assertContentLength, assertRateLimit, assertSameOrigin } from "../request-guards";
import {
  sanitizeNotebookKnowledgeMeta,
  type NotebookKnowledgeMeta,
} from "../weak-knowledge-profile";
import { isSupabaseConfigured } from "../wechat/config";
import { resolveWechatSession } from "../wechat/oauth";
import { supabaseInsert, supabaseSelect, supabaseUpdate } from "../wechat/supabase";

const MAX_BODY_BYTES = 7 * 1024 * 1024;
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const MAX_BATCH_ITEMS = 30;
const DATA_URL_RE = /^data:(image\/(?:jpeg|jpg|png|webp));base64,([A-Za-z0-9+/=\s]+)$/i;

const NO_STORE_HEADERS = { "Cache-Control": "no-store" };

export interface NotebookAttemptRecord {
  id: string;
  answer: string;
  paper: boolean;
  ink?: {
    strokes: [number, number][][];
    autoTypeset?: boolean;
    proposedText?: string;
    transcript: string;
    transcriptNeedsReview?: boolean;
  };
  correct: boolean;
  date: number;
}

export interface NotebookLessonRecord {
  hint: string;
  steps: string[];
  check: string;
  answer?: string;
  provider: string;
  modelId: string;
  /** Optional knowledge-map concepts & relations persisted inside lesson JSONB for P2 weak-map aggregation. */
  knowledge?: NotebookKnowledgeMeta;
}

export interface NotebookQuestionPayload {
  id: string;
  date: number;
  q: string;
  child?: string;
  teacher?: string;
  subject?: string;
  source?: string;
  img?: string;
  attempts?: NotebookAttemptRecord[];
  lesson: NotebookLessonRecord;
}

interface NotebookItemRow {
  id: string;
  user_id: string;
  question_text: string;
  child_answer: string;
  teacher_note: string;
  subject: string;
  source: string;
  image_cos_url: string | null;
  image_cos_path: string | null;
  lesson: NotebookLessonRecord;
  attempts: NotebookAttemptRecord[];
  is_corrected: boolean;
  mistake_count: number;
  recorded_at_ms: number;
  deleted_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface NotebookStoreDeps {
  resolveSession?: typeof resolveWechatSession;
  uploadCos?: typeof uploadBytesToCos;
  isConfigured?: typeof isSupabaseConfigured;
  select?: typeof supabaseSelect;
  insert?: typeof supabaseInsert;
  update?: typeof supabaseUpdate;
}

function countMistakes(attempts: readonly NotebookAttemptRecord[] = []): number {
  return 1 + attempts.filter((a) => a && a.correct === false).length;
}

function isCorrected(attempts: readonly NotebookAttemptRecord[] = []): boolean {
  return attempts.length > 0 && attempts[attempts.length - 1]?.correct === true;
}

function cleanString(value: unknown, maxLen: number): string {
  if (typeof value !== "string") return "";
  return value.trim().slice(0, maxLen);
}

function cleanId(value: unknown): string {
  if (typeof value !== "string") return "";
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 120 || !/^[A-Za-z0-9_.:-]+$/.test(trimmed)) return "";
  return trimmed;
}

function sanitizeAttempts(raw: unknown): NotebookAttemptRecord[] {
  if (!Array.isArray(raw)) return [];
  const out: NotebookAttemptRecord[] = [];
  const seen = new Set<string>();
  for (const item of raw.slice(-50)) {
    if (!item || typeof item !== "object") continue;
    const obj = item as Record<string, unknown>;
    const id = cleanId(obj.id);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const attempt: NotebookAttemptRecord = {
      id,
      answer: typeof obj.answer === "string" ? obj.answer.slice(0, 6000) : "",
      paper: Boolean(obj.paper),
      correct: Boolean(obj.correct),
      date: typeof obj.date === "number" && Number.isFinite(obj.date) ? Math.trunc(obj.date) : Date.now(),
    };
    if (obj.ink && typeof obj.ink === "object") {
      const inkObj = obj.ink as Record<string, unknown>;
      if (Array.isArray(inkObj.strokes) && typeof inkObj.transcript === "string") {
        attempt.ink = {
          strokes: inkObj.strokes as [number, number][][],
          transcript: inkObj.transcript.slice(0, 4000),
          ...(typeof inkObj.autoTypeset === "boolean" ? { autoTypeset: inkObj.autoTypeset } : {}),
          ...(typeof inkObj.proposedText === "string" ? { proposedText: inkObj.proposedText.slice(0, 4000) } : {}),
          ...(typeof inkObj.transcriptNeedsReview === "boolean"
            ? { transcriptNeedsReview: inkObj.transcriptNeedsReview }
            : {}),
        };
      }
    }
    out.push(attempt);
  }
  return out;
}

function sanitizeLesson(raw: unknown): NotebookLessonRecord | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Record<string, unknown>;
  const hint = typeof obj.hint === "string" ? obj.hint.trim().slice(0, 4000) : "";
  const steps = Array.isArray(obj.steps)
    ? obj.steps
        .filter((s): s is string => typeof s === "string" && s.trim().length > 0)
        .slice(0, 20)
        .map((s) => s.slice(0, 4000))
    : [];
  const check = typeof obj.check === "string" ? obj.check.trim().slice(0, 4000) : "";
  const provider = cleanString(obj.provider, 40) || "doubao";
  const modelId = cleanString(obj.modelId, 120) || "doubao-notebook";
  if (!hint || steps.length === 0 || !check) return null;
  const answer = typeof obj.answer === "string" && obj.answer.trim() ? obj.answer.trim().slice(0, 4000) : undefined;
  const knowledge = sanitizeNotebookKnowledgeMeta(obj.knowledge);
  return {
    hint,
    steps,
    check,
    ...(answer ? { answer } : {}),
    ...(knowledge ? { knowledge } : {}),
    provider,
    modelId,
  };
}

function rowToSummary(row: NotebookItemRow) {
  return {
    id: row.id,
    date: Number(row.recorded_at_ms) || Date.parse(row.created_at) || Date.now(),
    q: Array.from(row.question_text || "").slice(0, 180).join(""),
    source: row.source || "",
    subject: row.subject || "unknown",
    isCorrected: Boolean(row.is_corrected),
    mistakeCount: typeof row.mistake_count === "number" ? row.mistake_count : countMistakes(row.attempts),
    img: row.image_cos_url || "",
  };
}

function rowToFullQuestion(row: NotebookItemRow) {
  return {
    id: row.id,
    date: Number(row.recorded_at_ms) || Date.parse(row.created_at) || Date.now(),
    q: row.question_text || "",
    child: row.child_answer || "",
    teacher: row.teacher_note || "",
    subject: row.subject || "unknown",
    source: row.source || "",
    img: row.image_cos_url || "",
    imageCosUrl: row.image_cos_url || null,
    imageCosPath: row.image_cos_path || null,
    attempts: Array.isArray(row.attempts) ? row.attempts : [],
    lesson: row.lesson,
  };
}

function extractCosPathFromUrl(url: string): string | null {
  try {
    const parsed = new URL(url);
    const path = parsed.pathname.replace(/^\/+/, "");
    return path || null;
  } catch {
    return null;
  }
}

async function resolveImageForCloud(
  rawImg: unknown,
  userId: string,
  uploadCos: typeof uploadBytesToCos,
  signal?: AbortSignal,
): Promise<{ imageCosUrl: string | null; imageCosPath: string | null }> {
  if (typeof rawImg !== "string" || !rawImg.trim()) {
    return { imageCosUrl: null, imageCosPath: null };
  }
  const trimmed = rawImg.trim();
  if (/^https?:\/\//i.test(trimmed)) {
    if (trimmed.length > 2048) {
      throw new ServiceError("图片地址过长。", 400, "INVALID_IMAGE_URL");
    }
    return {
      imageCosUrl: trimmed,
      imageCosPath: extractCosPathFromUrl(trimmed),
    };
  }
  const match = DATA_URL_RE.exec(trimmed);
  if (!match) {
    throw new ServiceError("图片格式不受支持，仅支持 JPG/PNG/WebP。", 400, "INVALID_IMAGE_FORMAT");
  }
  const mimeType = match[1].toLowerCase() === "image/jpg" ? "image/jpeg" : match[1].toLowerCase();
  const base64 = match[2].replace(/\s+/g, "");
  const bytes = new Uint8Array(Buffer.from(base64, "base64"));
  if (bytes.byteLength === 0) {
    return { imageCosUrl: null, imageCosPath: null };
  }
  if (bytes.byteLength > MAX_IMAGE_BYTES) {
    throw new ServiceError("错题图片过大，请重新裁剪后保存。", 413, "IMAGE_TOO_LARGE");
  }
  const imageSha256 = createHash("sha256").update(bytes).digest("hex");
  const cloudPath = buildPhotoCosPath({
    uploadType: "notebook",
    userId,
    imageSha256,
    mimeType,
  });
  let uploaded: CosUploadResult;
  try {
    uploaded = await uploadCos({
      bytes,
      mimeType,
      cloudPath,
      signal,
    });
  } catch {
    throw new ServiceError("错题图片上传云端失败，请稍后重试，原稿已保留。", 503, "COS_UPLOAD_FAILED", true);
  }
  return {
    imageCosUrl: uploaded.cosUrl,
    imageCosPath: uploaded.cosPath,
  };
}

function errorResponse(error: unknown) {
  if (error instanceof ServiceError) {
    return Response.json(
      { ok: false, error: { code: error.code, message: error.message } },
      { status: error.status, headers: NO_STORE_HEADERS },
    );
  }
  const message = error instanceof Error ? error.message : "错题本云端服务暂不可用，请稍后重试。";
  const status = message.includes("来源不合法") ? 403 : message.includes("过大") ? 413 : 500;
  return Response.json(
    { ok: false, error: { code: "NOTEBOOK_CLOUD_ERROR", message } },
    { status, headers: NO_STORE_HEADERS },
  );
}

export function createNotebookStoreHandlers(deps: NotebookStoreDeps = {}) {
  const resolveSession = deps.resolveSession ?? resolveWechatSession;
  const uploadCos = deps.uploadCos ?? uploadBytesToCos;
  const isConfigured = deps.isConfigured ?? isSupabaseConfigured;
  const select = deps.select ?? supabaseSelect;
  const insert = deps.insert ?? supabaseInsert;
  const update = deps.update ?? supabaseUpdate;

  async function requireAuth(request: Request) {
    if (!isConfigured()) {
      throw new ServiceError("云端错题本尚未配置。", 503, "SUPABASE_NOT_CONFIGURED");
    }
    const session = await resolveSession(request);
    if (!session) {
      throw new ServiceError("请先登录微信账号以同步云端错题本。", 401, "AUTH_REQUIRED");
    }
    return session;
  }

  return {
    /** GET /notebook/items[?full=1&ids=a,b,c] */
    async listItems(request: Request): Promise<Response> {
      try {
        const session = await requireAuth(request);
        assertRateLimit(request, 60, `notebook:list:${session.user.id}`);
        const url = new URL(request.url);
        const full = url.searchParams.get("full") === "1";
        const idsParam = url.searchParams.get("ids")?.trim() ?? "";
        const requestedIds = idsParam
          ? idsParam
              .split(",")
              .map((s) => cleanId(s))
              .filter(Boolean)
              .slice(0, 30)
          : [];

        const cols = full
          ? "id,user_id,question_text,child_answer,teacher_note,subject,source,image_cos_url,image_cos_path,lesson,attempts,is_corrected,mistake_count,recorded_at_ms,created_at,updated_at"
          : "id,user_id,question_text,subject,source,image_cos_url,is_corrected,mistake_count,recorded_at_ms,created_at";

        let query = `user_id=eq.${encodeURIComponent(session.user.id)}&deleted_at=is.null&select=${cols}&order=recorded_at_ms.desc&limit=500`;
        if (requestedIds.length > 0) {
          query += `&id=in.(${requestedIds.map((id) => encodeURIComponent(id)).join(",")})`;
        }

        const rows = await select<NotebookItemRow>("notebook_items", query, request.signal);
        return Response.json(
          {
            ok: true,
            authenticated: true,
            items: full ? rows.map(rowToFullQuestion) : rows.map(rowToSummary),
          },
          { headers: NO_STORE_HEADERS },
        );
      } catch (error) {
        return errorResponse(error);
      }
    },

    /** GET /notebook/items/detail?id=... */
    async getItem(request: Request): Promise<Response> {
      try {
        const session = await requireAuth(request);
        assertRateLimit(request, 60, `notebook:get:${session.user.id}`);
        const url = new URL(request.url);
        const id = cleanId(url.searchParams.get("id"));
        if (!id) {
          throw new ServiceError("缺少有效的错题编号。", 400, "INVALID_ITEM_ID");
        }
        const rows = await select<NotebookItemRow>(
          "notebook_items",
          `user_id=eq.${encodeURIComponent(session.user.id)}&id=eq.${encodeURIComponent(id)}&deleted_at=is.null&select=*&limit=1`,
          request.signal,
        );
        if (!rows[0]) {
          throw new ServiceError("这道题已移除，请返回错题本。", 404, "NOTEBOOK_ITEM_NOT_FOUND");
        }
        return Response.json(
          { ok: true, item: rowToFullQuestion(rows[0]) },
          { headers: NO_STORE_HEADERS },
        );
      } catch (error) {
        return errorResponse(error);
      }
    },

    /** POST /notebook/items  Body: { item } or { items: [...], mode?: "upsert" | "migrate" } */
    async upsertItems(request: Request): Promise<Response> {
      try {
        assertSameOrigin(request);
        assertContentLength(request, MAX_BODY_BYTES);
        const session = await requireAuth(request);
        assertRateLimit(request, 30, `notebook:upsert:${session.user.id}`);

        const body = (await request.json().catch(() => null)) as {
          item?: NotebookQuestionPayload;
          items?: NotebookQuestionPayload[];
          mode?: "upsert" | "migrate";
        } | null;
        if (!body || typeof body !== "object") {
          throw new ServiceError("请求数据格式不正确。", 400, "INVALID_BODY");
        }

        const rawItems = Array.isArray(body.items)
          ? body.items
          : body.item
            ? [body.item]
            : [];
        if (rawItems.length === 0 || rawItems.length > MAX_BATCH_ITEMS) {
          throw new ServiceError(`单次最多保存 ${MAX_BATCH_ITEMS} 道错题。`, 400, "INVALID_BATCH_SIZE");
        }

        const migrateMode = body.mode === "migrate";
        const nowIso = new Date().toISOString();
        const rowsToInsert: Record<string, unknown>[] = [];

        for (const raw of rawItems) {
          if (!raw || typeof raw !== "object") continue;
          const id = cleanId(raw.id);
          const q = typeof raw.q === "string" ? raw.q.trim().slice(0, 12000) : "";
          const lesson = sanitizeLesson(raw.lesson);
          if (!id || !q || !lesson) {
            throw new ServiceError("请先取得完整题目与解析后再保存。", 400, "INVALID_NOTEBOOK_ITEM");
          }
          const attempts = sanitizeAttempts(raw.attempts);
          const { imageCosUrl, imageCosPath } = await resolveImageForCloud(
            raw.img,
            session.user.id,
            uploadCos,
            request.signal,
          );
          const recordedAtMs =
            typeof raw.date === "number" && Number.isFinite(raw.date) && raw.date > 0
              ? Math.trunc(raw.date)
              : Date.now();
          rowsToInsert.push({
            id,
            user_id: session.user.id,
            question_text: q,
            child_answer: typeof raw.child === "string" ? raw.child.slice(0, 6000) : "",
            teacher_note: typeof raw.teacher === "string" ? raw.teacher.slice(0, 6000) : "",
            subject: cleanString(raw.subject, 48) || "unknown",
            source: cleanString(raw.source, 64) || "",
            image_cos_url: imageCosUrl,
            image_cos_path: imageCosPath,
            lesson,
            attempts,
            is_corrected: isCorrected(attempts),
            mistake_count: countMistakes(attempts),
            recorded_at_ms: recordedAtMs,
            deleted_at: null,
            updated_at: nowIso,
          });
        }

        const saved = await insert<NotebookItemRow[]>("notebook_items", rowsToInsert, {
          prefer: migrateMode
            ? "resolution=ignore-duplicates,return=representation"
            : "resolution=merge-duplicates,return=representation",
          signal: request.signal,
        });

        return Response.json(
          {
            ok: true,
            items: Array.isArray(saved) ? saved.map(rowToFullQuestion) : [],
          },
          { headers: NO_STORE_HEADERS },
        );
      } catch (error) {
        return errorResponse(error);
      }
    },

    /** POST /notebook/items/attempt  Body: { id, attempt } */
    async addAttempt(request: Request): Promise<Response> {
      try {
        assertSameOrigin(request);
        assertContentLength(request, 256 * 1024);
        const session = await requireAuth(request);
        assertRateLimit(request, 40, `notebook:attempt:${session.user.id}`);

        const body = (await request.json().catch(() => null)) as {
          id?: unknown;
          attempt?: unknown;
        } | null;
        const id = cleanId(body?.id);
        const sanitized = sanitizeAttempts(body?.attempt ? [body.attempt] : []);
        const attempt = sanitized[0];
        if (!id || !attempt) {
          throw new ServiceError("订正记录格式不正确。", 400, "INVALID_ATTEMPT");
        }

        const existingRows = await select<NotebookItemRow>(
          "notebook_items",
          `user_id=eq.${encodeURIComponent(session.user.id)}&id=eq.${encodeURIComponent(id)}&deleted_at=is.null&select=*&limit=1`,
          request.signal,
        );
        const existing = existingRows[0];
        if (!existing) {
          throw new ServiceError("这道题已移除，请返回错题本。", 404, "NOTEBOOK_ITEM_NOT_FOUND");
        }

        const currentAttempts = Array.isArray(existing.attempts) ? existing.attempts : [];
        if (currentAttempts.some((a) => a.id === attempt.id)) {
          return Response.json(
            {
              ok: true,
              attempts: currentAttempts,
              subject: existing.subject,
              isCorrected: existing.is_corrected,
              mistakeCount: existing.mistake_count,
            },
            { headers: NO_STORE_HEADERS },
          );
        }

        const nextAttempts = [...currentAttempts, attempt].slice(-50);
        const nextCorrected = attempt.correct;
        const nextMistakeCount = countMistakes(nextAttempts);

        await update<NotebookItemRow[]>(
          "notebook_items",
          `user_id=eq.${encodeURIComponent(session.user.id)}&id=eq.${encodeURIComponent(id)}`,
          {
            attempts: nextAttempts,
            is_corrected: nextCorrected,
            mistake_count: nextMistakeCount,
            updated_at: new Date().toISOString(),
          },
          { signal: request.signal },
        );

        return Response.json(
          {
            ok: true,
            attempts: nextAttempts,
            subject: existing.subject,
            isCorrected: nextCorrected,
            mistakeCount: nextMistakeCount,
          },
          { headers: NO_STORE_HEADERS },
        );
      } catch (error) {
        return errorResponse(error);
      }
    },

    /** POST /notebook/items/subject  Body: { id, subject } */
    async updateSubject(request: Request): Promise<Response> {
      try {
        assertSameOrigin(request);
        assertContentLength(request, 4096);
        const session = await requireAuth(request);
        assertRateLimit(request, 40, `notebook:subject:${session.user.id}`);

        const body = (await request.json().catch(() => null)) as {
          id?: unknown;
          subject?: unknown;
        } | null;
        const id = cleanId(body?.id);
        const subject = cleanString(body?.subject, 48);
        if (!id || !subject) {
          throw new ServiceError("缺少有效的题目编号或学科。", 400, "INVALID_SUBJECT");
        }

        const updated = await update<NotebookItemRow[]>(
          "notebook_items",
          `user_id=eq.${encodeURIComponent(session.user.id)}&id=eq.${encodeURIComponent(id)}&deleted_at=is.null`,
          {
            subject,
            updated_at: new Date().toISOString(),
          },
          { signal: request.signal },
        );
        if (!Array.isArray(updated) || updated.length === 0) {
          throw new ServiceError("这道题已移除，请返回错题本。", 404, "NOTEBOOK_ITEM_NOT_FOUND");
        }
        return Response.json({ ok: true, id, subject }, { headers: NO_STORE_HEADERS });
      } catch (error) {
        return errorResponse(error);
      }
    },

    /** POST /notebook/items/delete  Body: { id } */
    async deleteItem(request: Request): Promise<Response> {
      try {
        assertSameOrigin(request);
        assertContentLength(request, 4096);
        const session = await requireAuth(request);
        assertRateLimit(request, 40, `notebook:delete:${session.user.id}`);

        const body = (await request.json().catch(() => null)) as { id?: unknown } | null;
        const id = cleanId(body?.id);
        if (!id) {
          throw new ServiceError("缺少有效的题目编号。", 400, "INVALID_ITEM_ID");
        }

        const nowIso = new Date().toISOString();
        await update<NotebookItemRow[]>(
          "notebook_items",
          `user_id=eq.${encodeURIComponent(session.user.id)}&id=eq.${encodeURIComponent(id)}&deleted_at=is.null`,
          {
            deleted_at: nowIso,
            updated_at: nowIso,
          },
          { signal: request.signal },
        );
        return Response.json({ ok: true, id }, { headers: NO_STORE_HEADERS });
      } catch (error) {
        return errorResponse(error);
      }
    },
  };
}

const defaultHandlers = createNotebookStoreHandlers();
export const getNotebookItems = defaultHandlers.listItems;
export const getNotebookItemDetail = defaultHandlers.getItem;
export const postNotebookItems = defaultHandlers.upsertItems;
export const postNotebookAttempt = defaultHandlers.addAttempt;
export const postNotebookSubject = defaultHandlers.updateSubject;
export const postNotebookDelete = defaultHandlers.deleteItem;
