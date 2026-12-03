import { randomUUID } from "node:crypto";
import { ServiceError } from "../errors";
import {
  FEEDBACK_REMARK_KEYWORD,
  validateFeedbackPayload,
  type FeedbackSubmitResponse,
} from "../feedback";
import { assertContentLength, assertRateLimit, assertSameOrigin } from "../request-guards";
import { getPrivateCommunityConfig, isSupabaseConfigured } from "../wechat/config";
import { resolveWechatSession } from "../wechat/oauth";
import { supabaseInsert, supabaseSelect } from "../wechat/supabase";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}

export async function postFeedback(request: Request): Promise<Response> {
  try {
    assertSameOrigin(request);
    assertContentLength(request, 32 * 1024);
    assertRateLimit(request, 12, "feedback");

    const rawBody = await request.json().catch(() => null);
    const payload = validateFeedbackPayload(rawBody);

    const auth = await resolveWechatSession(request).catch(() => null);
    const userId = auth?.user.id ?? null;
    const abVariant = auth?.abVariant ?? "pay";
    const forwardedIp = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || null;
    const clientIp = forwardedIp && /^[0-9a-fA-F:.]+$/.test(forwardedIp) ? forwardedIp : null;
    const userAgent = (request.headers.get("user-agent") || "").slice(0, 500) || null;

    let couponEligible = true;
    let feedbackId: string = randomUUID();

    if (isSupabaseConfigured()) {
      // One coupon entitlement per WeChat user_id; repeat feedback is still accepted & stored.
      if (userId) {
        const prior = await supabaseSelect<{ id: string }>(
          "user_feedback",
          `select=id&user_id=eq.${encodeURIComponent(userId)}&coupon_eligible=eq.true&limit=1`,
          request.signal,
        ).catch(() => []);
        if (prior.length > 0) {
          couponEligible = false;
        }
      }

      // IMPORTANT: parent_phone is stored ONLY in `user_feedback` (never sent to analytics or funnel_events).
      const inserted = await supabaseInsert<Array<{ id: string }>>(
        "user_feedback",
        {
          user_id: userId,
          source: payload.source,
          experience: payload.experience,
          issue_category: payload.issueCategory,
          detail: payload.detail,
          willing_follow_up: payload.willingFollowUp,
          parent_phone: payload.willingFollowUp ? payload.parentPhone ?? null : null,
          coupon_eligible: couponEligible,
          ab_variant: abVariant,
          user_agent: userAgent,
          client_ip: clientIp,
        },
        { prefer: "return=representation", signal: request.signal },
      );
      if (Array.isArray(inserted) && inserted[0]?.id) {
        feedbackId = inserted[0].id;
      }
    }

    const responseBody: FeedbackSubmitResponse = {
      ok: true,
      feedbackId,
      couponEligible,
      alreadyClaimedCoupon: !couponEligible,
      remarkKeyword: FEEDBACK_REMARK_KEYWORD,
      community: getPrivateCommunityConfig(),
    };
    return jsonResponse(responseBody, 200);
  } catch (error) {
    const known = error instanceof ServiceError ? error : null;
    const message = error instanceof Error ? error.message : "提交反馈失败，请稍后重试。";
    const status = known?.status ?? (message.includes("频繁") ? 429 : message.includes("过大") ? 413 : 400);
    return jsonResponse(
      { error: { code: known?.code ?? "FEEDBACK_SUBMIT_FAILED", message } },
      status,
    );
  }
}
