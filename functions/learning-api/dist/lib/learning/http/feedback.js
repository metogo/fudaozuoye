"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.postFeedback = postFeedback;
const node_crypto_1 = require("node:crypto");
const errors_1 = require("../errors");
const feedback_1 = require("../feedback");
const request_guards_1 = require("../request-guards");
const config_1 = require("../wechat/config");
const oauth_1 = require("../wechat/oauth");
const supabase_1 = require("../wechat/supabase");
function jsonResponse(body, status = 200) {
    return new Response(JSON.stringify(body), {
        status,
        headers: {
            "Content-Type": "application/json; charset=utf-8",
            "Cache-Control": "no-store",
        },
    });
}
async function postFeedback(request) {
    try {
        (0, request_guards_1.assertSameOrigin)(request);
        (0, request_guards_1.assertContentLength)(request, 32 * 1024);
        (0, request_guards_1.assertRateLimit)(request, 12, "feedback");
        const rawBody = await request.json().catch(() => null);
        const payload = (0, feedback_1.validateFeedbackPayload)(rawBody);
        const auth = await (0, oauth_1.resolveWechatSession)(request).catch(() => null);
        const userId = auth?.user.id ?? null;
        const abVariant = auth?.abVariant ?? "pay";
        const forwardedIp = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || null;
        const clientIp = forwardedIp && /^[0-9a-fA-F:.]+$/.test(forwardedIp) ? forwardedIp : null;
        const userAgent = (request.headers.get("user-agent") || "").slice(0, 500) || null;
        let couponEligible = true;
        let feedbackId = (0, node_crypto_1.randomUUID)();
        if ((0, config_1.isSupabaseConfigured)()) {
            // One coupon entitlement per WeChat user_id; repeat feedback is still accepted & stored.
            if (userId) {
                const prior = await (0, supabase_1.supabaseSelect)("user_feedback", `select=id&user_id=eq.${encodeURIComponent(userId)}&coupon_eligible=eq.true&limit=1`, request.signal).catch(() => []);
                if (prior.length > 0) {
                    couponEligible = false;
                }
            }
            // IMPORTANT: parent_phone is stored ONLY in `user_feedback` (never sent to analytics or funnel_events).
            const inserted = await (0, supabase_1.supabaseInsert)("user_feedback", {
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
            }, { prefer: "return=representation", signal: request.signal });
            if (Array.isArray(inserted) && inserted[0]?.id) {
                feedbackId = inserted[0].id;
            }
        }
        const responseBody = {
            ok: true,
            feedbackId,
            couponEligible,
            alreadyClaimedCoupon: !couponEligible,
            remarkKeyword: feedback_1.FEEDBACK_REMARK_KEYWORD,
            community: (0, config_1.getPrivateCommunityConfig)(),
        };
        return jsonResponse(responseBody, 200);
    }
    catch (error) {
        const known = error instanceof errors_1.ServiceError ? error : null;
        const message = error instanceof Error ? error.message : "提交反馈失败，请稍后重试。";
        const status = known?.status ?? (message.includes("频繁") ? 429 : message.includes("过大") ? 413 : 400);
        return jsonResponse({ error: { code: known?.code ?? "FEEDBACK_SUBMIT_FAILED", message } }, status);
    }
}
