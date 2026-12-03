import { createHmac, timingSafeEqual } from "node:crypto";
import { ServiceError } from "../errors";
import { resolveWechatSession } from "./oauth";
import { supabaseRpc } from "./supabase";
import type { PayAbVariant, ProductScope, WechatUserEntitlement } from "./types";

const PAY_TICKET_PREFIX = "pay1.";
const SHEET_FOLLOWUP_PREFIX = "sf1.";
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const HASH = /^[a-f0-9]{64}$/;
const DAY_MS = 86_400_000;
const SHEET_FOLLOWUP_TTL_MS = 2 * 3_600_000;
const usedSheetFollowups = new Map<string, string>(); // sheetEntryId -> claimed inputHash

interface PayEntryTicket {
  userId: string;
  entryId: string;
  inputHash: string;
  scope: ProductScope;
  expires: number;
}

interface SheetFollowupPayload {
  userId: string;
  sheetEntryId: string;
  expires: number;
}

interface ConsumeQuotaRpcRow {
  allowed: boolean;
  deduct_source: "membership" | "trial" | "free" | "pack" | null;
  free_quota_total: number;
  free_quota_used: number;
  free_quota_remaining: number;
  pack_quota_remaining: number;
  is_member: boolean;
  is_paid_member?: boolean;
  is_trial?: boolean;
  membership_expires_at: string | null;
  trial_expires_at?: string | null;
  reason: string;
}

function ticketSigningKey(): string {
  const key = process.env.SESSION_STATE_SECRET?.trim();
  if (!key) throw new Error("QUESTION_QUOTA_SECRET_MISSING");
  return key;
}

export function isPaidEntryTicket(raw: unknown): raw is string {
  return typeof raw === "string" && raw.startsWith(PAY_TICKET_PREFIX);
}

export function signPaidEntryTicket(ticket: PayEntryTicket): string {
  const body = Buffer.from(JSON.stringify(ticket)).toString("base64url");
  const sig = createHmac("sha256", ticketSigningKey()).update(`question-entry-pay-v1:${body}`).digest("base64url");
  return `${PAY_TICKET_PREFIX}${body}.${sig}`;
}

export function signSheetFollowupToken(userId: string, sheetEntryId: string, now = Date.now()): string {
  const payload: SheetFollowupPayload = {
    userId: userId.toLowerCase(),
    sheetEntryId: sheetEntryId.toLowerCase(),
    expires: now + SHEET_FOLLOWUP_TTL_MS,
  };
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const sig = createHmac("sha256", ticketSigningKey()).update(`sheet-followup-v1:${body}`).digest("base64url");
  return `${SHEET_FOLLOWUP_PREFIX}${body}.${sig}`;
}

/**
 * Verifies a complimentary 1-question follow-up token minted by /learning/sheet-check.
 * Grants at most 1 follow-up question (bound to the same userId and first claimed inputHash).
 */
export function claimSheetFollowupToken(
  raw: unknown,
  expectedUserId: string,
  inputHash: string,
  now = Date.now(),
): boolean {
  if (typeof raw !== "string" || !raw.startsWith(SHEET_FOLLOWUP_PREFIX) || raw.length > 800) return false;
  const [body, signature, extra] = raw.slice(SHEET_FOLLOWUP_PREFIX.length).split(".");
  if (!body || !signature || extra !== undefined) return false;
  const expected = createHmac("sha256", ticketSigningKey()).update(`sheet-followup-v1:${body}`).digest();
  const actual = Buffer.from(signature, "base64url");
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return false;
  let payload: SheetFollowupPayload;
  try {
    payload = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as SheetFollowupPayload;
  } catch {
    return false;
  }
  if (
    !payload ||
    !UUID.test(payload.userId) ||
    !UUID.test(payload.sheetEntryId) ||
    !Number.isFinite(payload.expires) ||
    payload.expires <= now ||
    payload.userId.toLowerCase() !== expectedUserId.toLowerCase()
  ) {
    return false;
  }
  const previousHash = usedSheetFollowups.get(payload.sheetEntryId);
  if (previousHash && previousHash !== inputHash) return false;
  if (!previousHash) {
    if (usedSheetFollowups.size >= 4000) {
      const oldestKey = usedSheetFollowups.keys().next().value;
      if (oldestKey) usedSheetFollowups.delete(oldestKey);
    }
    usedSheetFollowups.set(payload.sheetEntryId, inputHash);
  }
  return true;
}

export function verifyPaidEntryTicket(raw: string, stage: "recognize" | "recognize_text" | "full", hash: string, now = Date.now()): PayEntryTicket {
  const invalid = () => new ServiceError("发题页面已更新或凭据已失效，请刷新页面后重新发题。已打开的题目仍可继续学习。", 403, "QUESTION_ENTRY_INVALID");
  if (!raw.startsWith(PAY_TICKET_PREFIX) || raw.length > 1400) throw invalid();
  const [body, signature, extra] = raw.slice(PAY_TICKET_PREFIX.length).split(".");
  if (!body || !signature || extra !== undefined) throw invalid();
  const expected = createHmac("sha256", ticketSigningKey()).update(`question-entry-pay-v1:${body}`).digest();
  const actual = Buffer.from(signature, "base64url");
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) throw invalid();
  let ticket: PayEntryTicket;
  try {
    ticket = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as PayEntryTicket;
  } catch {
    throw invalid();
  }
  if (
    !ticket ||
    !UUID.test(ticket.userId) ||
    !UUID.test(ticket.entryId) ||
    !HASH.test(ticket.inputHash) ||
    !Number.isFinite(ticket.expires) ||
    ticket.expires <= now
  ) {
    throw invalid();
  }
  if (stage !== "full" && ticket.inputHash !== hash) {
    throw new ServiceError("题目已变化，请重新发题。", 409, "QUESTION_ENTRY_CHANGED");
  }
  return ticket;
}

export interface PaidQuestionAdmissionResult {
  entryTicket: string;
  deductSource: "membership" | "trial" | "free" | "pack";
  entitlement: Pick<
    WechatUserEntitlement,
    | "isMember"
    | "isPaidMember"
    | "isTrial"
    | "membershipExpiresAt"
    | "trialExpiresAt"
    | "trialDaysRemaining"
    | "freeQuotaTotal"
    | "freeQuotaUsed"
    | "freeQuotaRemaining"
    | "packQuotaRemaining"
  >;
}

export async function admitPaidAbQuestion(input: {
  request: Request;
  productScope: ProductScope;
  entryId: string;
  inputHash: string;
  abVariant?: PayAbVariant;
  requireDeduction?: boolean;
  sheetFollowupToken?: string;
}): Promise<PaidQuestionAdmissionResult> {
  if (!UUID.test(input.entryId) || !HASH.test(input.inputHash)) {
    throw new ServiceError("发题信息不完整，请重试。", 400, "QUESTION_ENTRY_INVALID");
  }
  const auth = await resolveWechatSession(input.request);
  if (!auth) {
    throw new ServiceError("请先微信快捷登录后开始解题。", 401, "WECHAT_AUTH_REQUIRED");
  }

  // Non-new-question helper tasks or a valid complimentary 1st follow-up from whole-sheet check
  // require active login without burning an extra quota deduction.
  const complimentaryFollowup =
    input.requireDeduction !== false &&
    Boolean(input.sheetFollowupToken) &&
    claimSheetFollowupToken(input.sheetFollowupToken, auth.user.id, input.inputHash);

  if (input.requireDeduction === false || complimentaryFollowup) {
    const ent = auth.entitlement;
    const entryTicket = signPaidEntryTicket({
      userId: auth.user.id,
      entryId: input.entryId.toLowerCase(),
      inputHash: input.inputHash,
      scope: input.productScope,
      expires: Date.now() + 2 * DAY_MS,
    });
    return {
      entryTicket,
      deductSource: ent.isPaidMember ? "membership" : ent.isTrial ? "trial" : ent.isMember ? "membership" : "free",
      entitlement: {
        isMember: ent.isMember,
        isPaidMember: Boolean(ent.isPaidMember),
        isTrial: Boolean(ent.isTrial),
        membershipExpiresAt: ent.membershipExpiresAt,
        trialExpiresAt: ent.trialExpiresAt ?? null,
        trialDaysRemaining: ent.trialDaysRemaining ?? 0,
        freeQuotaTotal: ent.freeQuotaTotal,
        freeQuotaUsed: ent.freeQuotaUsed,
        freeQuotaRemaining: ent.freeQuotaRemaining,
        packQuotaRemaining: ent.packQuotaRemaining,
      },
    };
  }

  const rows = await supabaseRpc<ConsumeQuotaRpcRow[]>(
    "consume_question_quota",
    {
      p_user_id: auth.user.id,
      p_product_scope: input.productScope,
      p_entry_id: input.entryId.toLowerCase(),
      p_input_hash: input.inputHash,
      p_ab_variant: input.abVariant ?? "pay",
    },
    input.request.signal,
  );
  const row = Array.isArray(rows) ? rows[0] : null;
  if (!row) {
    throw new ServiceError("暂时无法核对会员与免费体验额度，请稍后重试。", 503, "QUESTION_QUOTA_UNAVAILABLE", true);
  }

  if (!row.allowed) {
    if (row.reason === "ENTRY_MISMATCH") {
      throw new ServiceError("题目已变化，请重新发题。", 409, "QUESTION_ENTRY_CHANGED");
    }
    throw new ServiceError(
      `7 天免费试用及 ${row.free_quota_total} 次免费体验均已用完，开通会员即可无限次辅导解题与使用错题本。已打开的题目仍可继续学习。`,
      402,
      "PAY_QUOTA_EXHAUSTED",
    );
  }

  const entryTicket = signPaidEntryTicket({
    userId: auth.user.id,
    entryId: input.entryId.toLowerCase(),
    inputHash: input.inputHash,
    scope: input.productScope,
    expires: Date.now() + 2 * DAY_MS,
  });

  const trialExpiresAt = row.trial_expires_at ?? auth.entitlement.trialExpiresAt ?? null;
  const trialExpiresMs = trialExpiresAt ? Date.parse(trialExpiresAt) : NaN;
  const isTrial = typeof row.is_trial === "boolean"
    ? row.is_trial
    : row.deduct_source === "trial";
  const isPaidMember = typeof row.is_paid_member === "boolean"
    ? row.is_paid_member
    : Boolean(row.is_member) && !isTrial;
  const trialDaysRemaining = isTrial && Number.isFinite(trialExpiresMs) && trialExpiresMs > Date.now()
    ? Math.max(1, Math.ceil((trialExpiresMs - Date.now()) / DAY_MS))
    : 0;

  return {
    entryTicket,
    deductSource: row.deduct_source ?? "free",
    entitlement: {
      isMember: Boolean(row.is_member),
      isPaidMember,
      isTrial,
      membershipExpiresAt: row.membership_expires_at,
      trialExpiresAt,
      trialDaysRemaining,
      freeQuotaTotal: Number(row.free_quota_total) || 5,
      freeQuotaUsed: Number(row.free_quota_used) || 0,
      freeQuotaRemaining: Number(row.free_quota_remaining) || 0,
      packQuotaRemaining: Number(row.pack_quota_remaining) || 0,
    },
  };
}
