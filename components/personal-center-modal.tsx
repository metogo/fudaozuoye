"use client";

/* eslint-disable @next/next/no-img-element */
import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { learningApiUrl } from "@/lib/learning/api-url";
import { formatDateZh, formatYuan, withPayAbParam } from "@/lib/browser/pay-ab";
import {
  FEEDBACK_REMARK_KEYWORD,
  FEEDBACK_SOURCE_PRESETS,
  type FeedbackSource,
} from "@/lib/learning/feedback";
import type {
  PayAbVariant,
  PaymentOrderSummary,
  PrivateCommunityConfig,
  WechatUserEntitlement,
  WechatUserProfile,
} from "@/lib/learning/wechat/types";
import { ChevronIcon, CloseIcon } from "./icons";
import { FeedbackPanel } from "./feedback-panel";
import { UiLanguageSwitch, useUiLocale, useUiText } from "./ui-language";

export type PersonalCenterView = "overview" | "feedback" | "orders";

export interface PersonalCenterModalProps {
  open: boolean;
  initialView?: PersonalCenterView;
  feedbackSource?: FeedbackSource;
  abVariant: PayAbVariant;
  isWechat: boolean;
  authenticated: boolean;
  user: WechatUserProfile | null;
  entitlement: WechatUserEntitlement | null;
  community: PrivateCommunityConfig;
  onClose: () => void;
  onStartLogin: (autoAction?: string) => void;
  onOpenPaywall: () => void;
  onOpenWechatGuide: () => void;
  onOpenWeakMap?: () => void;
  onLogout: () => Promise<void>;
}

const baseNotebookUrl = `${process.env.NEXT_PUBLIC_BASE_PATH || ""}/cuotiben/`;

export function PersonalCenterModal({
  open,
  initialView = "overview",
  feedbackSource = "profile",
  abVariant,
  isWechat,
  authenticated,
  user,
  entitlement,
  community,
  onClose,
  onStartLogin,
  onOpenPaywall,
  onOpenWechatGuide,
  onOpenWeakMap,
  onLogout,
}: PersonalCenterModalProps) {
  const t = useUiText();
  const locale = useUiLocale();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [view, setView] = useState<PersonalCenterView>(initialView);
  const [activeFeedbackSource, setActiveFeedbackSource] = useState<FeedbackSource>(feedbackSource);
  const [orders, setOrders] = useState<PaymentOrderSummary[]>([]);
  const [ordersLoading, setOrdersLoading] = useState(false);
  const [ordersLoaded, setOrdersLoaded] = useState(false);
  const [ordersError, setOrdersError] = useState("");
  const [contactOpen, setContactOpen] = useState(false);
  const [copiedContact, setCopiedContact] = useState<"wechat" | "remark" | null>(null);
  const [brokenAvatarUrl, setBrokenAvatarUrl] = useState<string | null>(null);

  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      dialog.showModal();
    } else if (!open && dialog.open) {
      dialog.close();
    }
  }, [open]);

  const loadOrders = useCallback(async () => {
    if (!authenticated) return;
    setOrdersLoading(true);
    setOrdersError("");
    try {
      const res = await fetch(learningApiUrl("/pay/orders/list"), {
        credentials: "include",
        cache: "no-store",
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) throw new Error("订单读取失败");
      const data = (await res.json()) as { orders?: PaymentOrderSummary[] };
      setOrders(Array.isArray(data.orders) ? data.orders : []);
      setOrdersLoaded(true);
    } catch {
      setOrdersError("暂时无法读取订单记录，请稍后重试。");
    } finally {
      setOrdersLoading(false);
    }
  }, [authenticated]);

  const formatDate = (iso: string | null | undefined) => {
    if (!iso) return "";
    if (locale === "zh") return formatDateZh(iso);
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return "";
    return d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
  };

  const openOrdersView = () => {
    setView("orders");
    if (authenticated && !ordersLoaded && !ordersLoading) {
      void loadOrders();
    }
  };

  if (!open || typeof document === "undefined") return null;

  const avatarBroken = Boolean(user?.avatarUrl && brokenAvatarUrl === user.avatarUrl);

  const isPaidMember = Boolean(entitlement?.isPaidMember ?? (entitlement?.isMember && !entitlement?.isTrial));
  const isTrial = Boolean(entitlement?.isTrial && !isPaidMember);
  const isVipVisual = Boolean(entitlement?.isMember);
  const notebookUrl = withPayAbParam(baseNotebookUrl, abVariant);
  const qrUrl = community.qrUrl || "/brand/founder-wechat-qr.png?v=2";

  const copyText = async (text: string, key: "wechat" | "remark") => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedContact(key);
      window.setTimeout(() => setCopiedContact((prev) => (prev === key ? null : prev)), 2200);
    } catch {
      setCopiedContact(null);
    }
  };

  const title =
    view === "feedback"
      ? t(FEEDBACK_SOURCE_PRESETS[activeFeedbackSource].heading)
      : view === "orders"
        ? t("我的订单")
        : t("个人中心");

  return createPortal(
    <dialog
      ref={dialogRef}
      aria-label={t("个人中心")}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      className="fixed inset-0 z-50 m-0 h-[100dvh] max-h-[100dvh] w-screen max-w-none overflow-hidden border-0 bg-[#f6f4ee] p-0 text-stone-900 outline-none"
    >
      <div className="flex h-full min-h-0 w-full flex-col overflow-hidden">
        {/* Top Navigation Bar */}
        <header className="flex shrink-0 items-center justify-between gap-3 border-b border-stone-200/80 bg-[#faf8f3]/95 px-4 pb-3 pt-[max(12px,env(safe-area-inset-top))] backdrop-blur-md">
          <div className="flex min-w-0 items-center gap-2">
            {view !== "overview" && initialView === "overview" && (
              <button
                type="button"
                onClick={() => setView("overview")}
                aria-label={t("返回个人中心")}
                className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-stone-200 bg-white text-stone-600 transition hover:bg-stone-50"
              >
                <ChevronIcon className="h-4 w-4 rotate-180" />
              </button>
            )}
            <h2 className="truncate text-[16px] font-extrabold text-stone-950">{title}</h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={t("关闭个人中心")}
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-stone-200 bg-white text-stone-600 transition hover:bg-stone-50"
          >
            <CloseIcon className="h-4 w-4" />
          </button>
        </header>

        {/* Scrollable Body */}
        <div
          className="min-h-0 flex-1 overflow-y-auto overscroll-y-contain px-4 pb-[max(28px,env(safe-area-inset-bottom))] pt-4"
          style={{ WebkitOverflowScrolling: "touch", touchAction: "pan-y" }}
        >
          <div className="mx-auto w-full max-w-[540px] space-y-4">
            {view === "overview" && (
              <>
                {/* User & VIP/Trial Status Card */}
                <section
                  className={`rounded-3xl border p-4 shadow-sm ${
                    isVipVisual
                      ? "border-amber-300/90 bg-gradient-to-br from-amber-50 via-[#fffdf6] to-white"
                      : "border-stone-200 bg-white"
                  }`}
                >
                  <div className="flex items-center justify-between gap-3">
                    <div className="flex min-w-0 items-center gap-3">
                      {authenticated && user?.avatarUrl && !avatarBroken ? (
                        <img
                          src={user.avatarUrl}
                          alt={user.displayName || t("微信头像")}
                          referrerPolicy="no-referrer"
                          onError={() => setBrokenAvatarUrl(user.avatarUrl)}
                          className="h-12 w-12 shrink-0 rounded-full border border-amber-200 bg-stone-100 object-cover"
                        />
                      ) : (
                        <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full bg-emerald-900/10 text-lg font-extrabold text-emerald-900">
                          {authenticated ? (user?.displayName?.slice(0, 1) || (locale === "en" ? "C" : "小")) : (locale === "en" ? "Me" : "我")}
                        </div>
                      )}
                      <div className="min-w-0">
                        <p className="truncate text-base font-extrabold text-stone-950">
                          {authenticated ? user?.displayName || t("微信用户") : t("未登录微信账号")}
                        </p>
                        <p className="mt-0.5 text-xs text-stone-500">
                          {!authenticated
                            ? t("登录即享 7 天 VIP 会员免费试用")
                            : isPaidMember
                              ? entitlement?.isLifetime
                                ? t("永久无限会员 · 辅导解题与错题本全享")
                                : t("VIP 无限会员 · 有效至 {date}", { date: formatDate(entitlement?.membershipExpiresAt) })
                              : isTrial
                                ? t("VIP 试用会员 · 有效至 {date}（到期后恢复 {total} 题免费）", {
                                    date: formatDate(entitlement?.trialExpiresAt),
                                    total: entitlement?.freeQuotaTotal ?? 5,
                                  })
                                : t("免费体验剩余 {remaining} / {total} 题", {
                                    remaining: entitlement?.freeQuotaRemaining ?? 0,
                                    total: entitlement?.freeQuotaTotal ?? 5,
                                  })}
                        </p>
                      </div>
                    </div>

                    {authenticated && (
                      <span
                        className={`shrink-0 rounded-full px-3 py-1 text-[11px] font-bold ${
                          isVipVisual
                            ? "border border-amber-300 bg-amber-100 text-amber-950"
                            : "bg-stone-100 text-stone-600"
                        }`}
                      >
                        {isPaidMember
                          ? entitlement?.earlyBirdSeatNo
                            ? t("✦ 首批 #{seat}", { seat: entitlement.earlyBirdSeatNo })
                            : t("✦ 无限会员")
                          : isTrial
                            ? t("✦ 试用剩 {days} 天", { days: Math.max(1, entitlement?.trialDaysRemaining ?? 7) })
                            : t("免费体验")}
                      </span>
                    )}
                  </div>

                  <div className="mt-4 flex gap-2.5">
                    {!authenticated ? (
                      <button
                        type="button"
                        onClick={() => {
                          if (isWechat) {
                            onStartLogin();
                          } else {
                            onClose();
                            onOpenWechatGuide();
                          }
                        }}
                        className="min-h-11 flex-1 rounded-2xl bg-[#19473b] px-4 text-xs font-bold text-white transition active:scale-[.99]"
                      >
                        {isWechat ? t("微信快捷登录 · 领 7 天试用") : t("去微信打开并登录")}
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => {
                          onClose();
                          onOpenPaywall();
                        }}
                        className="min-h-11 flex-1 rounded-2xl bg-stone-950 px-4 text-xs font-bold text-white transition active:scale-[.99]"
                      >
                        {isPaidMember
                          ? t("续费 / 升级会员")
                          : isTrial
                            ? t("提前开通正式会员（顺延天数）")
                            : t("立即开通 VIP 无限使用")}
                      </button>
                    )}
                  </div>
                </section>

                {/* Highlighted Feedback & Coupon CTA Card */}
                <button
                  type="button"
                  onClick={() => {
                    setActiveFeedbackSource("profile");
                    setView("feedback");
                  }}
                  className="flex w-full items-center justify-between gap-3 rounded-3xl border border-emerald-200/90 bg-gradient-to-r from-emerald-50 via-[#f2faf6] to-amber-50/70 p-4 text-left shadow-sm transition active:scale-[.99]"
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="rounded-full bg-amber-500 px-2 py-0.5 text-[10px] font-extrabold text-white">
                        {t("填反馈领券")}
                      </span>
                      <span className="text-sm font-extrabold text-emerald-950">{t("产品反馈 · 领专属优惠券")}</span>
                    </div>
                    <p className="mt-1 text-xs leading-5 text-emerald-900/80">
                      {t("15 秒说说使用体验，提交后加主理人微信备注“{remark}”领取优惠券", { remark: FEEDBACK_REMARK_KEYWORD })}
                    </p>
                  </div>
                  <ChevronIcon className="h-4 w-4 shrink-0 text-emerald-800" />
                </button>

                {/* Menu List */}
                <section className="overflow-hidden rounded-3xl border border-stone-200 bg-white divide-y divide-stone-100">
                  <a
                    href={notebookUrl}
                    className="flex min-h-14 items-center justify-between gap-3 px-4 py-3 text-left transition hover:bg-stone-50"
                  >
                    <div>
                      <p className="text-sm font-bold text-stone-900">{t("我的错题本")}</p>
                      <p className="mt-0.5 text-[11px] text-stone-500">{t("复习错题、独立订正与选题生成巩固卷")}</p>
                    </div>
                    <ChevronIcon className="h-4 w-4 shrink-0 text-stone-400" />
                  </a>

                  {onOpenWeakMap && (
                    <button
                      type="button"
                      onClick={() => {
                        onClose();
                        onOpenWeakMap();
                      }}
                      className="flex min-h-14 w-full items-center justify-between gap-3 px-4 py-3 text-left transition hover:bg-stone-50"
                    >
                      <div>
                        <p className="text-sm font-bold text-stone-900">{t("个人高频薄弱知识图谱")}</p>
                        <p className="mt-0.5 text-[11px] text-stone-500">{t("跨题汇总高频失分点，按薄弱节点一键生成周末巩固卷")}</p>
                      </div>
                      <ChevronIcon className="h-4 w-4 shrink-0 text-stone-400" />
                    </button>
                  )}

                  {authenticated && (
                    <button
                      type="button"
                      onClick={openOrdersView}
                      className="flex min-h-14 w-full items-center justify-between gap-3 px-4 py-3 text-left transition hover:bg-stone-50"
                    >
                      <div>
                        <p className="text-sm font-bold text-stone-900">{t("我的订单")}</p>
                        <p className="mt-0.5 text-[11px] text-stone-500">{t("查看会员开通与支付记录")}</p>
                      </div>
                      <ChevronIcon className="h-4 w-4 shrink-0 text-stone-400" />
                    </button>
                  )}

                  <div>
                    <button
                      type="button"
                      onClick={() => setContactOpen((prev) => !prev)}
                      className="flex min-h-14 w-full items-center justify-between gap-3 px-4 py-3 text-left transition hover:bg-stone-50"
                    >
                      <div>
                        <p className="text-sm font-bold text-stone-900">{t("联系主理人")}</p>
                        <p className="mt-0.5 text-[11px] text-stone-500">
                          {t("长按二维码识别添加，备注“{remark}”优先响应", { remark: FEEDBACK_REMARK_KEYWORD })}
                        </p>
                      </div>
                      <ChevronIcon className={`h-4 w-4 shrink-0 text-stone-400 transition ${contactOpen ? "rotate-90" : ""}`} />
                    </button>
                    {contactOpen && (
                      <div className="border-t border-stone-100 bg-stone-50/70 px-4 py-4">
                        <div className="flex flex-col items-center">
                          <span className="mb-2 inline-flex items-center rounded-full bg-emerald-100/90 px-3 py-1 text-[11px] font-bold text-emerald-900">
                            {t("长按下方二维码 · 直接识别添加")}
                          </span>
                          <div className="rounded-2xl border border-stone-200 bg-white p-2 shadow-sm">
                            <img
                              src={qrUrl}
                              alt={t("主理人微信二维码")}
                              style={{ WebkitTouchCallout: "default" }}
                              className="h-36 w-36 rounded-xl object-contain"
                            />
                          </div>
                          <p className="mt-2 text-center text-xs font-semibold text-stone-700">
                            {t("长按识别二维码添加好友 · 请备注“{remark}”", { remark: FEEDBACK_REMARK_KEYWORD })}
                          </p>
                          <div className="mt-2.5 flex flex-wrap justify-center gap-2">
                            <button
                              type="button"
                              onClick={() => void copyText(FEEDBACK_REMARK_KEYWORD, "remark")}
                              className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-1.5 text-xs font-semibold text-amber-950"
                            >
                              {copiedContact === "remark"
                                ? t("已复制备注")
                                : t("复制备注「{remark}」", { remark: FEEDBACK_REMARK_KEYWORD })}
                            </button>
                            {community.wechatId && (
                              <button
                                type="button"
                                onClick={() => void copyText(community.wechatId, "wechat")}
                                className="rounded-lg bg-stone-900 px-3 py-1.5 text-xs font-semibold text-white"
                              >
                                {copiedContact === "wechat"
                                  ? t("已复制微信号")
                                  : t("复制微信号 {id}", { id: community.wechatId })}
                              </button>
                            )}
                          </div>
                        </div>
                      </div>
                    )}
                  </div>

                  <div className="flex min-h-14 items-center justify-between gap-3 px-4 py-3">
                    <div>
                      <p className="text-sm font-bold text-stone-900">{t("界面语言")}</p>
                      <p className="mt-0.5 text-[11px] text-stone-500">{t("切换中文 / English 界面文案")}</p>
                    </div>
                    <UiLanguageSwitch />
                  </div>
                </section>

                {authenticated && (
                  <button
                    type="button"
                    onClick={() => void onLogout().then(() => onClose())}
                    className="min-h-11 w-full rounded-2xl border border-stone-200 bg-white text-xs font-semibold text-stone-500 transition hover:bg-stone-50"
                  >
                    {t("退出当前微信登录")}
                  </button>
                )}
              </>
            )}

            {view === "feedback" && (
              <FeedbackPanel
                source={activeFeedbackSource}
                community={community}
                authenticated={authenticated}
                onDone={() => {
                  if (initialView === "overview") setView("overview");
                  else onClose();
                }}
              />
            )}

            {view === "orders" && (
              <div className="space-y-3">
                {ordersLoading ? (
                  <p className="rounded-2xl border border-stone-200 bg-white px-4 py-6 text-center text-xs text-stone-500">
                    {t("正在读取订单记录…")}
                  </p>
                ) : ordersError ? (
                  <div className="rounded-2xl border border-rose-200 bg-rose-50 p-4 text-center">
                    <p className="text-xs text-rose-700">{t(ordersError)}</p>
                    <button
                      type="button"
                      onClick={() => void loadOrders()}
                      className="mt-2.5 rounded-lg bg-stone-900 px-3.5 py-1.5 text-xs font-semibold text-white"
                    >
                      {t("重新加载")}
                    </button>
                  </div>
                ) : orders.length === 0 ? (
                  <p className="rounded-2xl border border-stone-200 bg-white px-4 py-6 text-center text-xs text-stone-500">
                    {t("暂无支付订单记录")}
                  </p>
                ) : (
                  orders.map((order) => (
                    <div
                      key={order.outTradeNo}
                      className="flex items-center justify-between gap-3 rounded-2xl border border-stone-200 bg-white px-4 py-3 text-xs"
                    >
                      <div className="min-w-0">
                        <p className="font-bold text-stone-900">{order.productName}</p>
                        <p className="mt-0.5 truncate text-[10px] text-stone-400">{order.outTradeNo}</p>
                      </div>
                      <div className="shrink-0 text-right">
                        <p className="font-extrabold text-stone-900">¥{formatYuan(order.amountFen)}</p>
                        <p
                          className={`mt-0.5 text-[10px] font-semibold ${
                            order.status === "paid" ? "text-emerald-700" : "text-stone-400"
                          }`}
                        >
                          {order.status === "paid" ? t("已支付") : order.status === "closed" ? t("已关闭") : t("待支付")}
                        </p>
                      </div>
                    </div>
                  ))
                )}
              </div>
            )}
          </div>
        </div>
      </div>
    </dialog>,
    document.body,
  );
}
