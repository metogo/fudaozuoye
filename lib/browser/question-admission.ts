import { learningApiUrl } from "@/lib/learning/api-url";
import type { PayAbVariant, WechatUserEntitlement } from "@/lib/learning/wechat/types";

const DEVICE_KEY = "learning-browser-id-v1";
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;

export class QuestionAdmissionError extends Error {
  readonly code?: string;
  readonly status?: number;

  constructor(message: string, code?: string, status?: number) {
    super(message);
    this.name = "QuestionAdmissionError";
    this.code = code;
    this.status = status;
  }
}

export function browserQuestionIdentity(storage: Storage = localStorage): string {
  const previous = storage.getItem(DEVICE_KEY);
  if (previous && UUID.test(previous)) return previous;
  const id = crypto.randomUUID();
  storage.setItem(DEVICE_KEY, id);
  if (storage.getItem(DEVICE_KEY) !== id) throw new Error("请允许浏览器保存必要的网站数据后再发题。");
  return id;
}

export function createQuestionAdmission() {
  let pending: { inputHash: string; entryId: string } | null = null;
  let activeTicket = "";
  return {
    get ticket() { return activeTicket; },
    async admit(
      input: string | Blob,
      signal: AbortSignal,
      options?: { abVariant?: PayAbVariant; sheetFollowupToken?: string },
    ): Promise<{ entitlement?: Partial<WechatUserEntitlement> }> {
      const bytes = typeof input === "string" ? new TextEncoder().encode(input.trim()) : await input.arrayBuffer();
      const hash = await crypto.subtle.digest("SHA-256", bytes);
      signal.throwIfAborted();
      const inputHash = Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, "0")).join("");
      if (pending?.inputHash !== inputHash) pending = { inputHash, entryId: crypto.randomUUID() };
      const attempt = pending;
      let deviceId: string;
      try {
        deviceId = navigator.locks
          ? await navigator.locks.request("learning-browser-identity", () => browserQuestionIdentity())
          : browserQuestionIdentity();
      } catch { throw new Error("请允许浏览器保存必要的网站数据后再发题。当前题目仍可继续学习。"); }
      signal.throwIfAborted();
      const payload = options?.abVariant === "pay"
        ? {
            deviceId,
            ...attempt,
            abVariant: "pay" as const,
            ...(options.sheetFollowupToken ? { sheetFollowupToken: options.sheetFollowupToken } : {}),
          }
        : { deviceId, ...attempt };
      const response = await fetch(learningApiUrl("/learning/question-entry"), {
        method: "POST", credentials: "include", headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload), signal,
      });
      const result = await response.json() as {
        entryTicket?: string;
        entitlement?: Partial<WechatUserEntitlement>;
        error?: { code?: string; message?: string };
      };
      signal.throwIfAborted();
      if (!response.ok) {
        throw new QuestionAdmissionError(
          result.error?.message || "暂时无法核对今日解题次数，请稍后重试。",
          result.error?.code,
          response.status,
        );
      }
      if (!result.entryTicket) throw new Error("发题凭据未准备好，请重试。");
      activeTicket = result.entryTicket;
      if (pending === attempt) pending = null;
      return { entitlement: result.entitlement };
    },
  };
}
