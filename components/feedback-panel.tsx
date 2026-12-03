"use client";

/* eslint-disable @next/next/no-img-element */
import { useState } from "react";
import { learningApiUrl } from "@/lib/learning/api-url";
import {
  FEEDBACK_EXPERIENCE_OPTIONS,
  FEEDBACK_REMARK_KEYWORD,
  FEEDBACK_SOURCE_PRESETS,
  isValidCnMobilePhone,
  normalizeCnPhone,
  type FeedbackExperience,
  type FeedbackSource,
  type FeedbackSubmitResponse,
} from "@/lib/learning/feedback";
import type { PrivateCommunityConfig } from "@/lib/learning/wechat/types";
import { useUiText } from "./ui-language";

export interface FeedbackPanelProps {
  source: FeedbackSource;
  community: PrivateCommunityConfig;
  authenticated: boolean;
  onDone?: () => void;
}

export function FeedbackPanel({
  source,
  community,
  authenticated,
  onDone,
}: FeedbackPanelProps) {
  const t = useUiText();
  const preset = FEEDBACK_SOURCE_PRESETS[source] ?? FEEDBACK_SOURCE_PRESETS.profile;

  const [experience, setExperience] = useState<FeedbackExperience | null>(null);
  const [issueCategory, setIssueCategory] = useState<string>("");
  const [detail, setDetail] = useState("");
  const [willingFollowUp, setWillingFollowUp] = useState(false);
  const [parentPhone, setParentPhone] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState<FeedbackSubmitResponse | null>(null);
  const [copiedKey, setCopiedKey] = useState<"wechat" | "remark" | null>(null);

  const copyText = async (text: string, key: "wechat" | "remark") => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      window.setTimeout(() => setCopiedKey((prev) => (prev === key ? null : prev)), 2200);
    } catch {
      setCopiedKey(null);
    }
  };

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (submitting) return;
    setError("");

    if (!experience) {
      setError("请先选择「刚才用得怎么样？」");
      return;
    }
    if (!issueCategory) {
      setError("请选择「主要遇到什么问题？」");
      return;
    }
    const cleanPhone = normalizeCnPhone(parentPhone);
    if (willingFollowUp) {
      if (!cleanPhone) {
        setError("勾选愿意接受回访后，请填写家长手机号");
        return;
      }
      if (!isValidCnMobilePhone(cleanPhone)) {
        setError("请填写有效的 11 位中国大陆手机号");
        return;
      }
    }

    setSubmitting(true);
    try {
      const response = await fetch(learningApiUrl("/feedback"), {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        signal: AbortSignal.timeout(15_000),
        body: JSON.stringify({
          source,
          experience,
          issueCategory,
          detail: detail.trim(),
          willingFollowUp,
          ...(willingFollowUp ? { parentPhone: cleanPhone } : {}),
        }),
      });
      const data = (await response.json().catch(() => null)) as
        | FeedbackSubmitResponse
        | { error?: { message?: string } }
        | null;

      if (!response.ok || !data || !("ok" in data) || !data.ok) {
        const msg =
          data && "error" in data && data.error?.message
            ? data.error.message
            : "提交失败，请稍后重试。";
        setError(msg);
        return;
      }
      setResult(data);
    } catch {
      setError("网络波动，反馈暂未发出，已保留你填写的内容，请重试。");
    } finally {
      setSubmitting(false);
    }
  };

  if (result) {
    const qrUrl = result.community?.qrUrl || community.qrUrl || "/brand/founder-wechat-qr.png?v=2";
    const wechatId = result.community?.wechatId || community.wechatId || "";
    const remark = result.remarkKeyword || FEEDBACK_REMARK_KEYWORD;

    return (
      <div className="space-y-4">
        <div className="rounded-2xl border border-emerald-200 bg-emerald-50/80 p-4 text-center">
          <div className="mx-auto flex h-11 w-11 items-center justify-center rounded-full bg-emerald-700 text-lg font-bold text-white">
            ✓
          </div>
          <h3 className="mt-2.5 text-base font-extrabold text-emerald-950">
            {t("感谢反馈！加我微信领取优惠券")}
          </h3>
          <p className="mt-1 text-xs leading-5 text-emerald-800">
            {result.alreadyClaimedCoupon
              ? t("本次新反馈已记录。你的微信账号此前已享受过一次反馈领券资格，仍欢迎随时联系交流。")
              : t("你的反馈已收到！每个微信账号限领一次优惠券（留不留手机号都能领）。")}
          </p>
        </div>

        <div className="rounded-2xl border-2 border-amber-300 bg-gradient-to-b from-amber-50/90 to-white p-4">
          <div className="flex items-center justify-between gap-2 rounded-xl bg-amber-100/90 px-3 py-2.5">
            <div className="min-w-0">
              <p className="text-[11px] font-semibold text-amber-800">{t("好友验证口令（重要）")}</p>
              <p className="mt-0.5 whitespace-nowrap text-[13px] font-extrabold text-amber-950">
                {t("加我微信，请备注“{remark}”", { remark })}
              </p>
            </div>
            <button
              type="button"
              onClick={() => void copyText(remark, "remark")}
              className="shrink-0 whitespace-nowrap rounded-lg bg-amber-900 px-2.5 py-1.5 text-[11px] font-semibold text-white transition active:scale-95"
            >
              {copiedKey === "remark" ? t("已复制") : t("复制「{remark}」", { remark })}
            </button>
          </div>

          <div className="mt-4 flex flex-col items-center">
            {qrUrl && (
              <>
                <span className="mb-2 inline-flex items-center gap-1 rounded-full bg-emerald-100/90 px-3 py-1 text-[11px] font-bold text-emerald-900">
                  {t("长按下方二维码 · 直接识别添加")}
                </span>
                <div className="rounded-2xl border border-stone-200 bg-white p-2.5 shadow-sm">
                  <img
                    src={qrUrl}
                    alt={t("主理人微信二维码")}
                    style={{ WebkitTouchCallout: "default" }}
                    className="h-44 w-44 rounded-xl object-contain"
                  />
                </div>
              </>
            )}
            <p className="mt-2.5 text-center text-xs font-semibold text-stone-700">
              {t("长按识别二维码添加好友，备注“{remark}”领取专属优惠券", { remark })}
            </p>
            {wechatId && (
              <div className="mt-3 flex w-full items-center justify-between gap-2 rounded-xl border border-stone-200 bg-stone-50 px-3 py-2">
                <div className="min-w-0">
                  <p className="text-[10px] text-stone-400">{t("主理人微信号")}</p>
                  <p className="truncate font-mono text-xs font-bold text-stone-900">{wechatId}</p>
                </div>
                <button
                  type="button"
                  onClick={() => void copyText(wechatId, "wechat")}
                  className="shrink-0 rounded-lg bg-stone-900 px-3 py-1.5 text-xs font-semibold text-white transition active:scale-95"
                >
                  {copiedKey === "wechat" ? t("已复制") : t("复制微信号")}
                </button>
              </div>
            )}
          </div>
        </div>

        {onDone && (
          <button
            type="button"
            onClick={onDone}
            className="min-h-11 w-full rounded-xl border border-stone-200 bg-white text-xs font-semibold text-stone-700 transition hover:bg-stone-50"
          >
            {t("完成并返回")}
          </button>
        )}
      </div>
    );
  }

  return (
    <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4">
      <div className="rounded-2xl border border-amber-200/80 bg-amber-50/75 px-3.5 py-2.5 text-xs leading-5 text-amber-950">
        <strong>{t("提交反馈即送专属优惠券")}</strong>
        <span className="text-amber-800">
          {t("（提交后加主理人微信备注“{remark}”领取，按微信账号限领一次，留不留手机号都能领）", {
            remark: FEEDBACK_REMARK_KEYWORD,
          })}
        </span>
      </div>

      {/* 1. 刚才用得怎么样？(必选) */}
      <fieldset className="space-y-2">
        <legend className="text-xs font-bold text-stone-900">
          {t("1. 刚才用得怎么样？")}<span className="ml-1 text-rose-600">*</span>
        </legend>
        <div className="grid grid-cols-3 gap-2">
          {FEEDBACK_EXPERIENCE_OPTIONS.map((opt) => {
            const active = experience === opt.value;
            return (
              <button
                key={opt.value}
                type="button"
                aria-pressed={active}
                onClick={() => {
                  setExperience(opt.value);
                  setError("");
                }}
                className={`min-h-11 rounded-xl border px-3 text-xs font-semibold transition active:scale-[.98] ${
                  active
                    ? "border-emerald-700 bg-emerald-700 text-white shadow-sm"
                    : "border-stone-200 bg-white text-stone-700 hover:border-stone-300"
                }`}
              >
                {t(opt.label)}
              </button>
            );
          })}
        </div>
      </fieldset>

      {/* 2. 主要遇到什么问题？(必选，选项随入口变化) */}
      <fieldset className="space-y-2">
        <legend className="text-xs font-bold text-stone-900">
          {t("2. 主要遇到什么问题？")}<span className="ml-1 text-rose-600">*</span>
        </legend>
        <div className="flex flex-wrap gap-2">
          {preset.issueOptions.map((item) => {
            const active = issueCategory === item;
            return (
              <button
                key={item}
                type="button"
                aria-pressed={active}
                onClick={() => {
                  setIssueCategory(item);
                  setError("");
                }}
                className={`min-h-9 rounded-full border px-3.5 text-xs font-semibold transition active:scale-[.98] ${
                  active
                    ? "border-emerald-700 bg-emerald-50 text-emerald-900 ring-1 ring-emerald-700/20"
                    : "border-stone-200 bg-white text-stone-600 hover:border-stone-300"
                }`}
              >
                {t(item)}
              </button>
            );
          })}
        </div>
      </fieldset>

      {/* 3. 具体哪里可以改？(选填) */}
      <div className="space-y-1.5">
        <label htmlFor="feedback-detail-input" className="block text-xs font-bold text-stone-900">
          {t("3. 具体哪里可以改？")}<span className="ml-1 font-normal text-stone-400">{t("选填")}</span>
        </label>
        <textarea
          id="feedback-detail-input"
          rows={3}
          maxLength={1000}
          value={detail}
          onChange={(e) => setDetail(e.target.value)}
          placeholder={t(preset.detailPlaceholder)}
          className="w-full resize-none rounded-2xl border border-stone-200 bg-white p-3.5 text-sm leading-6 text-stone-900 outline-none placeholder:text-stone-400 focus:border-emerald-600"
        />
      </div>

      {/* 4. 愿意接受回访吗？(默认不勾选，勾选后展开必填家长手机号) */}
      <div className="rounded-2xl border border-stone-200 bg-white p-3.5">
        <label className="flex cursor-pointer items-start gap-2.5">
          <input
            type="checkbox"
            checked={willingFollowUp}
            onChange={(e) => {
              setWillingFollowUp(e.target.checked);
              if (!e.target.checked) setParentPhone("");
              setError("");
            }}
            className="mt-0.5 h-4 w-4 shrink-0 rounded accent-emerald-700"
          />
          <span className="min-w-0">
            <span className="block text-xs font-bold text-stone-900">{t("愿意接受回访吗？")}</span>
            <span className="mt-0.5 block text-[11px] leading-4 text-stone-500">
              {t("默认不勾选，不留手机号也可直接提交反馈并领券")}
            </span>
          </span>
        </label>

        {willingFollowUp && (
          <div className="mt-3 border-t border-stone-100 pt-3">
            <label htmlFor="feedback-phone-input" className="block text-xs font-semibold text-stone-800">
              {t("家长手机号")}<span className="ml-1 text-rose-600">*</span>
            </label>
            <input
              id="feedback-phone-input"
              type="tel"
              inputMode="numeric"
              maxLength={14}
              value={parentPhone}
              onChange={(e) => {
                setParentPhone(e.target.value);
                setError("");
              }}
              placeholder={t("请输入 11 位手机号")}
              className="mt-1.5 min-h-11 w-full rounded-xl border border-stone-200 bg-stone-50/60 px-3.5 text-sm text-stone-900 outline-none placeholder:text-stone-400 focus:border-emerald-600 focus:bg-white"
            />
            <p className="mt-1.5 text-[11px] text-stone-500">{t("仅用于联系你了解本次反馈，绝不用于其他用途。")}</p>
          </div>
        )}
      </div>

      {!authenticated && (
        <p className="text-[11px] text-stone-500">
          {t("未登录也可以直接提交反馈；若已登录微信，系统会自动关联你的账号记录领券资格。")}
        </p>
      )}

      {error && (
        <p role="alert" className="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs font-medium text-rose-700">
          {t(error)}
        </p>
      )}

      <button
        type="submit"
        disabled={submitting}
        className="min-h-12 w-full rounded-2xl bg-gradient-to-r from-[#19473b] to-[#235d4d] px-4 text-sm font-bold text-white shadow-md transition active:scale-[.99] disabled:opacity-60"
      >
        {submitting ? t("正在提交反馈…") : t("提交反馈并查看领券方式")}
      </button>
    </form>
  );
}
