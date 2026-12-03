"use client";

/* eslint-disable @next/next/no-img-element */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { learningApiUrl } from "@/lib/learning/api-url";
import {
  consumePendingCouponCode,
  formatDateZh,
  formatYuan,
  invokeWechatJsapiPay,
  savePendingCouponCode,
} from "@/lib/browser/pay-ab";
import type {
  CatalogProduct,
  CouponPreviewResult,
  JsapiPayParams,
  PaymentOrderSummary,
  PrivateCommunityConfig,
  ProductScope,
  WechatUserEntitlement,
  WechatUserProfile,
} from "@/lib/learning/wechat/types";
import { useUiLocale, useUiText } from "./ui-language";

export type PaySheetInitialTab = "plans" | "account" | "success";

interface WechatPaySheetProps {
  open: boolean;
  initialTab?: PaySheetInitialTab;
  triggerReason?: string;
  autoCheckoutSku?: string | null;
  sourceProduct?: ProductScope;
  isWechat: boolean;
  authenticated: boolean;
  user: WechatUserProfile | null;
  entitlement: WechatUserEntitlement | null;
  catalog: CatalogProduct[];
  community: PrivateCommunityConfig;
  onClose: () => void;
  onRequireWechatEnv: (reason: string) => void;
  onStartLogin: (autoAction?: string) => void;
  onRefreshAccount: () => Promise<unknown>;
  onLogout: () => Promise<void>;
  onTrackFunnel: (eventName: string, skuCode?: string, payload?: Record<string, unknown>) => void;
  onAutoCheckoutHandled?: () => void;
  onPaymentSuccess?: () => void;
  onOpenFeedback?: () => void;
  sheetBetaEnabled?: boolean;
}

const FALLBACK_CATALOG: CatalogProduct[] = [
  {
    productId: "fallback-lite",
    code: "lite_monthly_2990",
    name: "月度轻量会员",
    badgeText: "灵活体验",
    description: "30 天无限次辅导解题 + 错题本全功能",
    tierGroup: "lite",
    billingType: "subscription_days",
    durationDays: 30,
    quotaAmount: 0,
    priceFen: 2990,
    originalPriceFen: null,
    stockLimit: null,
    stockSold: 0,
    stockRemaining: null,
    isEarlyBird: false,
    sortOrder: 10,
  },
  {
    productId: "fallback-early",
    code: "annual_early_5900",
    name: "首批用户年卡",
    badgeText: "首批限量 100 席",
    description: "365 天无限次辅导解题 + 错题本全功能 + 首批用户反馈群",
    tierGroup: "annual",
    billingType: "subscription_days",
    durationDays: 365,
    quotaAmount: 0,
    priceFen: 5900,
    originalPriceFen: 9900,
    stockLimit: 100,
    stockSold: 0,
    stockRemaining: 100,
    isEarlyBird: true,
    sortOrder: 20,
  },
];

export function WechatPaySheet(props: WechatPaySheetProps) {
  const t = useUiText();
  const locale = useUiLocale();
  const formatDate = (iso: string | null | undefined) => {
    if (!iso) return "";
    if (locale === "zh") return formatDateZh(iso);
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return "";
    return d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
  };
  const {
    open,
    initialTab = "plans",
    triggerReason,
    autoCheckoutSku,
    sourceProduct = "tutoring",
    isWechat,
    authenticated,
    user,
    entitlement,
    catalog,
    community,
    onClose,
    onRequireWechatEnv,
    onStartLogin,
    onRefreshAccount,
    onLogout,
    onTrackFunnel,
    onAutoCheckoutHandled,
    onPaymentSuccess,
    onOpenFeedback,
    sheetBetaEnabled = false,
  } = props;

  const products = useMemo(() => (catalog.length > 0 ? catalog : FALLBACK_CATALOG), [catalog]);
  const defaultSku = useMemo(() => {
    const annual = products.find((item) => item.tierGroup === "annual");
    return annual?.code ?? products[0]?.code ?? "annual_early_5900";
  }, [products]);

  const [tab, setTab] = useState<PaySheetInitialTab>(initialTab);
  const [selectedSku, setSelectedSku] = useState<string>(autoCheckoutSku || defaultSku);
  const [paying, setPaying] = useState(false);
  const [pollingOrderNo, setPollingOrderNo] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState("");
  const [couponInput, setCouponInput] = useState("");
  const [couponLoading, setCouponLoading] = useState(false);
  const [couponError, setCouponError] = useState("");
  const [appliedCoupon, setAppliedCoupon] = useState<CouponPreviewResult | null>(null);
  const [appliedForSku, setAppliedForSku] = useState<string | null>(null);
  const [orders, setOrders] = useState<PaymentOrderSummary[]>([]);
  const [ordersLoaded, setOrdersLoaded] = useState(false);
  const [copiedWechat, setCopiedWechat] = useState(false);
  const [qrImageBroken, setQrImageBroken] = useState(false);
  const [avatarBroken, setAvatarBroken] = useState(false);
  const [paidSummary, setPaidSummary] = useState<{
    productName: string;
    membershipExpiresAt: string | null;
    earlyBirdSeatNo: number | null;
  } | null>(null);
  const autoCheckoutFiredRef = useRef(false);
  const openTrackedRef = useRef(false);
  const couponReqSeqRef = useRef(0);

  useEffect(() => {
    if (!open || initialTab !== "plans" || openTrackedRef.current) return;
    openTrackedRef.current = true;
    onTrackFunnel("paywall_open", undefined, { reason: triggerReason || "manual" });
  }, [open, initialTab, onTrackFunnel, triggerReason]);

  useEffect(() => {
    if (!open || tab !== "account" || !authenticated || ordersLoaded) return;
    let active = true;
    fetch(learningApiUrl("/pay/orders/list"), {
      method: "GET",
      credentials: "include",
      cache: "no-store",
      signal: AbortSignal.timeout(8000),
    })
      .then(async (res) => {
        if (!res.ok) return;
        const data = (await res.json()) as { orders?: PaymentOrderSummary[] };
        if (active && Array.isArray(data.orders)) setOrders(data.orders);
      })
      .catch(() => {})
      .finally(() => {
        if (active) setOrdersLoaded(true);
      });
    return () => {
      active = false;
    };
  }, [open, tab, authenticated, ordersLoaded]);

  const pollOrderStatus = useCallback(
    async (outTradeNo: string, maxAttempts = 6): Promise<boolean> => {
      setPollingOrderNo(outTradeNo);
      for (let attempt = 0; attempt < maxAttempts; attempt++) {
        try {
          const response = await fetch(
            `${learningApiUrl("/pay/orders/status")}?outTradeNo=${encodeURIComponent(outTradeNo)}&sync=${attempt >= 1 ? "1" : "0"}`,
            {
              method: "GET",
              credentials: "include",
              cache: "no-store",
              signal: AbortSignal.timeout(8000),
            },
          );
          if (response.ok) {
            const data = (await response.json()) as {
              status: string;
              productName: string;
              entitlement?: WechatUserEntitlement;
            };
            if (data.status === "paid") {
              setPollingOrderNo(null);
              setPaidSummary({
                productName: data.productName,
                membershipExpiresAt: data.entitlement?.membershipExpiresAt ?? null,
                earlyBirdSeatNo: data.entitlement?.earlyBirdSeatNo ?? null,
              });
              setTab("success");
              onPaymentSuccess?.();
              onTrackFunnel("pay_success_view", selectedSku, { out_trade_no: outTradeNo });
              await onRefreshAccount();
              return true;
            }
          }
        } catch {
          // Continue bounded retries
        }
        await new Promise((resolve) => window.setTimeout(resolve, 1500));
      }
      setPollingOrderNo(outTradeNo);
      setErrorMsg("支付结果同步稍慢，如果你已完成扣款，请点击下方「刷新支付状态」。");
      return false;
    },
    [onPaymentSuccess, onRefreshAccount, onTrackFunnel, selectedSku],
  );

  const previewCouponForSku = useCallback(async (rawCode: string, skuCode: string): Promise<CouponPreviewResult | null> => {
    const normalized = rawCode.trim().toUpperCase();
    const seq = ++couponReqSeqRef.current;
    if (!normalized) {
      setAppliedCoupon(null);
      setAppliedForSku(null);
      setCouponError("请输入优惠码。");
      return null;
    }

    setCouponLoading(true);
    setCouponError("");
    try {
      const response = await fetch(learningApiUrl("/pay/coupons/preview"), {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ productCode: skuCode, couponCode: normalized }),
        signal: AbortSignal.timeout(8000),
      });
      const data = (await response.json().catch(() => null)) as
        | (CouponPreviewResult & { error?: { code?: string; message?: string } })
        | null;
      if (seq !== couponReqSeqRef.current) return null;
      if (!response.ok) {
        setAppliedCoupon(null);
        setAppliedForSku(null);
        setCouponError(data?.error?.message || "暂时无法校验优惠券，请稍后重试。");
        return null;
      }
      if (!data?.valid) {
        setAppliedCoupon(null);
        setAppliedForSku(null);
        setCouponError(data?.errorMessage || "优惠码无效或暂不可用，请核对后重试。");
        return null;
      }
      setAppliedCoupon(data);
      setAppliedForSku(skuCode);
      setCouponInput(data.couponCode);
      setCouponError("");
      return data;
    } catch {
      if (seq !== couponReqSeqRef.current) return null;
      setAppliedCoupon(null);
      setAppliedForSku(null);
      setCouponError("优惠券校验超时，请检查网络后重试（不影响原价开通）。");
      return null;
    } finally {
      if (seq === couponReqSeqRef.current) {
        setCouponLoading(false);
      }
    }
  }, []);

  const clearAppliedCoupon = useCallback(() => {
    couponReqSeqRef.current += 1;
    setCouponInput("");
    setCouponError("");
    setCouponLoading(false);
    setAppliedCoupon(null);
    setAppliedForSku(null);
    savePendingCouponCode(null);
  }, []);

  const handleCheckout = useCallback(
    async (skuCode: string, overrideCouponCode?: string) => {
      setErrorMsg("");
      const activeCouponCode =
        overrideCouponCode !== undefined
          ? overrideCouponCode.trim().toUpperCase()
          : appliedCoupon?.valid && appliedForSku === skuCode
            ? appliedCoupon.couponCode
            : "";

      if (!isWechat) {
        onRequireWechatEnv("微信支付需要在微信内置浏览器中拉起，请先在微信中打开当前页面。");
        return;
      }
      if (!authenticated) {
        savePendingCouponCode(activeCouponCode || null);
        onStartLogin(`pay:${skuCode}`);
        return;
      }
      setPaying(true);
      let createdOutTradeNo: string | null = null;
      try {
        const response = await fetch(learningApiUrl("/pay/orders"), {
          method: "POST",
          credentials: "include",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            productCode: skuCode,
            abVariant: "pay",
            sourceProduct,
            ...(activeCouponCode ? { couponCode: activeCouponCode } : {}),
            idempotencyKey: `web_${skuCode}_${activeCouponCode || "none"}_${Math.floor(Date.now() / 15_000)}`,
          }),
          signal: AbortSignal.timeout(12_000),
        });
        const data = (await response.json().catch(() => null)) as {
          outTradeNo?: string;
          status?: string;
          payParams?: JsapiPayParams;
          error?: { code?: string; message?: string };
        } | null;

        if (!response.ok) {
          if (data?.error?.code === "EARLY_BIRD_SOLD_OUT") {
            await onRefreshAccount();
            setSelectedSku("annual_std_9900");
            if (activeCouponCode) {
              void previewCouponForSku(activeCouponCode, "annual_std_9900");
            }
          } else if (data?.error?.code?.startsWith("COUPON_") || data?.error?.code === "INVALID_COUPON_CODE") {
            setAppliedCoupon(null);
            setAppliedForSku(null);
            setCouponError(data?.error?.message || "该优惠券当前不可用。");
          }
          setErrorMsg(data?.error?.message || "暂时无法发起微信支付，请稍后重试。");
          return;
        }
        if (data?.status === "paid" && data.outTradeNo) {
          savePendingCouponCode(null);
          await pollOrderStatus(data.outTradeNo, 2);
          return;
        }
        if (!data?.outTradeNo || !data.payParams) {
          setErrorMsg("支付参数未就绪，请重试。");
          return;
        }

        createdOutTradeNo = data.outTradeNo;
        const result = await invokeWechatJsapiPay(data.payParams);
        if (result === "ok" || result === "timeout") {
          savePendingCouponCode(null);
          await pollOrderStatus(data.outTradeNo, 6);
        } else if (result === "cancel") {
          onTrackFunnel("pay_cancel", skuCode, { out_trade_no: data.outTradeNo });
          setErrorMsg("你已取消本次支付，随时可重新开通。");
        } else {
          setErrorMsg("微信支付未完成，如已扣款请点击刷新订单状态。");
          setPollingOrderNo(data.outTradeNo);
        }
      } catch (error) {
        if (createdOutTradeNo) setPollingOrderNo(createdOutTradeNo);
        setErrorMsg(error instanceof Error ? error.message : "发起微信支付失败，请稍后重试。");
      } finally {
        setPaying(false);
      }
    },
    [
      appliedCoupon,
      appliedForSku,
      authenticated,
      isWechat,
      onRefreshAccount,
      onRequireWechatEnv,
      onStartLogin,
      onTrackFunnel,
      pollOrderStatus,
      previewCouponForSku,
      sourceProduct,
    ],
  );

  useEffect(() => {
    if (!open || !autoCheckoutSku || autoCheckoutFiredRef.current || !authenticated || !isWechat) return;
    autoCheckoutFiredRef.current = true;
    const timer = window.setTimeout(() => {
      onAutoCheckoutHandled?.();
      const pendingCoupon = consumePendingCouponCode();
      if (pendingCoupon) {
        setCouponInput(pendingCoupon);
        void previewCouponForSku(pendingCoupon, autoCheckoutSku).then((preview) => {
          void handleCheckout(autoCheckoutSku, preview?.valid ? preview.couponCode : "");
        });
      } else {
        void handleCheckout(autoCheckoutSku);
      }
    }, 0);
    return () => window.clearTimeout(timer);
  }, [open, autoCheckoutSku, authenticated, isWechat, handleCheckout, onAutoCheckoutHandled, previewCouponForSku]);

  if (!open) return null;

  const activeProduct = products.find((item) => item.code === selectedSku) ?? products[0];
  const effectiveCoupon =
    appliedCoupon && appliedCoupon.valid && activeProduct && appliedForSku === activeProduct.code
      ? appliedCoupon
      : null;
  const payableFen = effectiveCoupon ? effectiveCoupon.finalAmountFen : (activeProduct?.priceFen ?? 5900);
  const copyWechatId = async () => {
    if (!community.wechatId) return;
    try {
      await navigator.clipboard.writeText(community.wechatId);
      setCopiedWechat(true);
      onTrackFunnel("community_copy");
      window.setTimeout(() => setCopiedWechat(false), 2500);
    } catch {
      setCopiedWechat(false);
    }
  };

  const renderCommunityCard = (seatNo?: number | null) => {
    if (!community.wechatId && qrImageBroken) return null;
    return (
      <div className="mt-4 rounded-2xl border border-emerald-200/80 bg-emerald-50/75 p-4">
        <div className="flex items-start justify-between gap-2">
          <div>
            <p className="text-xs font-bold text-emerald-950">{community.title}</p>
            <p className="mt-1 text-[11px] leading-5 text-emerald-800/90">{community.desc}</p>
          </div>
          {seatNo && (
            <span className="shrink-0 rounded-full bg-amber-100 px-2.5 py-0.5 text-[10px] font-bold text-amber-800">
              {t("首批第 #{seat} 号", { seat: seatNo })}
            </span>
          )}
        </div>
        <div className="mt-3 flex items-center gap-3">
          {community.qrUrl && !qrImageBroken && (
            <img
              src={community.qrUrl}
              alt={t("主理人微信二维码")}
              style={{ WebkitTouchCallout: "default" }}
              onError={() => setQrImageBroken(true)}
              className="h-24 w-24 shrink-0 rounded-xl border border-emerald-200 bg-white object-contain p-1"
            />
          )}
          <div className="min-w-0 flex-1">
            <p className="text-[11px] font-bold text-emerald-900">{t("长按左侧二维码直接识别添加")}</p>
            <p className="mt-0.5 text-[10.5px] text-emerald-700">{t("加微信请备注“小逗号”")}</p>
            {community.wechatId && (
              <>
                <p className="mt-1.5 flex items-baseline gap-1 truncate text-xs text-stone-600">
                  <span className="shrink-0 text-[10.5px] text-emerald-800">{t("微信号")}</span>
                  <span className="truncate font-mono font-bold text-stone-950">{community.wechatId}</span>
                </p>
                <button
                  type="button"
                  onClick={copyWechatId}
                  className="pay-coupon-apply-btn mt-1.5 !h-8 !bg-emerald-700 !px-3 !text-[12px] hover:!bg-emerald-800"
                >
                  {copiedWechat ? t("已复制微信号") : t("一键复制微信号")}
                </button>
              </>
            )}
          </div>
        </div>
      </div>
    );
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="wechat-pay-sheet-title"
      className="fixed inset-0 z-50 flex items-end justify-center bg-stone-950/45 p-0 backdrop-blur-[2px] sm:items-center sm:p-4"
      onClick={(event) => {
        if (event.target === event.currentTarget && !paying) onClose();
      }}
    >
      <div className="max-h-[90dvh] w-full max-w-lg overflow-y-auto rounded-t-3xl border border-stone-200 bg-[#fbfaf7] p-5 pb-[max(20px,env(safe-area-inset-bottom))] text-stone-900 shadow-2xl sm:rounded-3xl">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 id="wechat-pay-sheet-title" className="text-lg font-bold tracking-tight text-stone-950">
              {tab === "success" ? t("开通成功，欢迎加入小逗号") : tab === "account" ? t("我的学习权益") : t("解锁小逗号无限辅导")}
            </h2>
            {triggerReason && tab === "plans" && (
              <p className="mt-1 text-xs leading-5 text-amber-800">{t(triggerReason)}</p>
            )}
          </div>
          <button
            type="button"
            disabled={paying}
            onClick={onClose}
            aria-label={t("关闭弹窗")}
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-stone-400 transition hover:bg-stone-200/70 hover:text-stone-800 disabled:opacity-40"
          >
            ×
          </button>
        </div>

        {tab !== "success" && (
          <div className="mt-3 flex gap-1.5 rounded-2xl bg-stone-100 p-1">
            <button
              type="button"
              onClick={() => setTab("plans")}
              className={`min-h-9 flex-1 rounded-xl text-xs font-semibold transition ${tab === "plans" ? "bg-white text-stone-950 shadow-sm" : "text-stone-500"}`}
            >
              {t("会员方案")}
            </button>
            <button
              type="button"
              onClick={() => setTab("account")}
              className={`min-h-9 flex-1 rounded-xl text-xs font-semibold transition ${tab === "account" ? "bg-white text-stone-950 shadow-sm" : "text-stone-500"}`}
            >
              {t("我的权益与订单")}
            </button>
          </div>
        )}

        {tab === "success" && (
          <div className="mt-4">
            <div className="rounded-2xl border border-emerald-200 bg-white p-4">
              <p className="text-sm font-bold text-emerald-800">
                ✓ {t("{name}已即时生效", { name: paidSummary?.productName || t("会员") })}
              </p>
              <p className="mt-1.5 text-xs leading-5 text-stone-600">
                {paidSummary?.membershipExpiresAt
                  ? t("辅导作业 H5 与小逗号错题本现已全部解锁无限使用，有效期至 {date}。", {
                      date: formatDate(paidSummary.membershipExpiresAt),
                    })
                  : t("辅导作业 H5 与小逗号错题本现已全部解锁无限使用。")}
              </p>
            </div>
            {renderCommunityCard(paidSummary?.earlyBirdSeatNo ?? entitlement?.earlyBirdSeatNo)}
            <button
              type="button"
              onClick={onClose}
              className="mt-5 min-h-12 w-full rounded-2xl bg-stone-950 text-sm font-semibold text-white transition hover:bg-stone-800 active:scale-[.99]"
            >
              {t("继续去解题")}
            </button>
          </div>
        )}

        {tab === "plans" && (
          <div className="mt-4">
            {sheetBetaEnabled && (
              <div className="mb-3 rounded-2xl border border-emerald-200/80 bg-gradient-to-r from-[#eff8f3] to-[#f9f6ec] px-3.5 py-2.5 text-emerald-950">
                <p className="text-xs font-bold">{t("✦ 会员畅享：整页作业无限批改 · 错题连讲 · 一键入错题本")}</p>
                <p className="mt-0.5 text-[11px] leading-4 text-emerald-900/75">
                  {t("拍整页卷子秒标红笔对错，孩子错哪题点哪题一步步讲透，每晚省下 20 分钟检查作业。")}
                </p>
              </div>
            )}
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              {products.map((item) => {
                const selected = item.code === activeProduct?.code;
                const isAnnual = item.tierGroup === "annual";
                const cardCoupon = selected ? effectiveCoupon : null;
                const displayPriceFen = cardCoupon ? cardCoupon.finalAmountFen : item.priceFen;
                const strikePriceFen = cardCoupon
                  ? item.priceFen
                  : item.originalPriceFen && item.originalPriceFen > item.priceFen
                    ? item.originalPriceFen
                    : null;
                return (
                  <button
                    key={item.code}
                    type="button"
                    onClick={() => {
                      setSelectedSku(item.code);
                      setErrorMsg("");
                      onTrackFunnel("sku_click", item.code);
                      if (appliedCoupon?.couponCode) {
                        void previewCouponForSku(appliedCoupon.couponCode, item.code);
                      }
                    }}
                    className={`relative flex flex-col justify-between rounded-2xl border-2 p-4 text-left transition ${
                      selected
                        ? isAnnual
                          ? "border-emerald-700 bg-emerald-50/45 shadow-md"
                          : "border-stone-900 bg-white shadow-md"
                        : "border-stone-200 bg-white hover:border-stone-300"
                    }`}
                  >
                    <div>
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-sm font-bold text-stone-950">{t(item.name)}</span>
                        {cardCoupon?.discountLabel ? (
                          <span className="shrink-0 whitespace-nowrap rounded-full bg-emerald-100 px-2 py-0.5 text-[10px] font-bold text-emerald-800">
                            {cardCoupon.discountLabel.startsWith("一口价") || cardCoupon.discountLabel.startsWith("内测")
                              ? cardCoupon.discountLabel
                              : t("券后 {label}", { label: cardCoupon.discountLabel })}
                          </span>
                        ) : (
                          item.badgeText && (
                            <span
                              className={`shrink-0 whitespace-nowrap rounded-full px-2 py-0.5 text-[10px] font-bold ${
                                item.isEarlyBird ? "bg-amber-100 text-amber-800" : "bg-stone-100 text-stone-600"
                              }`}
                            >
                              {t(item.badgeText)}
                            </span>
                          )
                        )}
                      </div>
                      <div className="mt-2.5 flex items-baseline gap-1.5">
                        <span className={`text-xs font-semibold ${cardCoupon ? "text-emerald-700" : "text-stone-700"}`}>¥</span>
                        <span
                          className={`text-3xl font-extrabold tracking-tight ${
                            cardCoupon ? "text-emerald-700" : "text-stone-950"
                          }`}
                        >
                          {formatYuan(displayPriceFen)}
                        </span>
                        <span className="text-xs text-stone-500">{t("/{days}天", { days: item.durationDays })}</span>
                        {strikePriceFen && strikePriceFen > displayPriceFen && (
                          <span className="ml-1 text-xs text-stone-400 line-through">
                            ¥{formatYuan(strikePriceFen)}
                          </span>
                        )}
                      </div>
                      <p className="mt-2 text-[11px] leading-5 text-stone-500">{t(item.description)}</p>
                    </div>
                    {item.isEarlyBird && item.stockRemaining !== null && (
                      <p className="mt-2.5 rounded-xl bg-amber-50 px-2.5 py-1 text-[11px] font-semibold text-amber-800">
                        {t("首批仅剩 {remaining} / {limit} 席，满额自动恢复 ¥99", {
                          remaining: item.stockRemaining,
                          limit: item.stockLimit ?? 100,
                        })}
                      </p>
                    )}
                  </button>
                );
              })}
            </div>

            <div className="mt-3.5 rounded-2xl border border-stone-200/80 bg-white px-3.5 py-3">
              <div className="flex items-center justify-between gap-2">
                <label htmlFor="wechat-pay-coupon-input" className="text-xs font-semibold text-stone-800">
                  {t("优惠券")}
                </label>
                {effectiveCoupon ? (
                  <span className="text-[11px] font-semibold text-emerald-700">
                    {t("已立减 ¥{amount}", { amount: formatYuan(effectiveCoupon.discountFen) })}
                  </span>
                ) : (
                  <span className="text-[11px] text-stone-400">{t("输入优惠码立享折扣")}</span>
                )}
              </div>

              {effectiveCoupon ? (
                <div className="pay-coupon-applied">
                  <div className="pay-coupon-applied__info">
                    <div className="pay-coupon-applied__top">
                      <span className="pay-coupon-applied__name">
                        ✓ {effectiveCoupon.couponName || t("专属优惠券")}
                      </span>
                      {effectiveCoupon.discountLabel && (
                        <span className="pay-coupon-applied__tag">
                          {effectiveCoupon.discountLabel}
                        </span>
                      )}
                    </div>
                    <p className="pay-coupon-applied__code">{t("优惠码 {code}", { code: effectiveCoupon.couponCode })}</p>
                  </div>
                  <button
                    type="button"
                    disabled={paying || couponLoading}
                    onClick={clearAppliedCoupon}
                    className="pay-coupon-cancel-btn"
                  >
                    {t("取消")}
                  </button>
                </div>
              ) : (
                <div className="mt-2 flex items-center gap-2">
                  <input
                    id="wechat-pay-coupon-input"
                    type="text"
                    value={couponInput}
                    disabled={paying || couponLoading}
                    onChange={(event) => {
                      setCouponInput(event.target.value);
                      if (couponError) setCouponError("");
                    }}
                    onKeyDown={(event) => {
                      if (event.key === "Enter" && activeProduct && couponInput.trim() && !couponLoading && !paying) {
                        event.preventDefault();
                        void previewCouponForSku(couponInput, activeProduct.code);
                      }
                    }}
                    placeholder={t("输入优惠码（不区分大小写）")}
                    autoCapitalize="characters"
                    autoCorrect="off"
                    spellCheck={false}
                    className="pay-coupon-input disabled:opacity-50"
                  />
                  <button
                    type="button"
                    disabled={paying || couponLoading || !couponInput.trim() || !activeProduct}
                    onClick={() => activeProduct && void previewCouponForSku(couponInput, activeProduct.code)}
                    className="pay-coupon-apply-btn"
                  >
                    {couponLoading ? t("校验中…") : t("使用")}
                  </button>
                </div>
              )}

              {couponError && (
                <p className="mt-1.5 text-[11px] leading-4 text-red-700" role="alert">
                  {couponError}
                </p>
              )}
            </div>

            <ul className="mt-3.5 space-y-1.5 rounded-2xl border border-stone-200/80 bg-white px-4 py-3 text-xs text-stone-600">
              <li>✓ <strong className="text-stone-900">{t("辅导作业 H5 无限提问")}</strong>{t("：拍照 / 相册 / 白板 / 文字全学科不限题数")}</li>
              <li>✓ <strong className="text-stone-900">{t("小逗号错题本同步解锁")}</strong>{t("：录题解析、订正对照与复习全部通用")}</li>
              <li>✓ <strong className="text-stone-900">{t("完整讲解与知识图谱")}</strong>{t("：深度推理、划词追问与 PDF 导出全畅享")}</li>
            </ul>

            {errorMsg && (
              <div className="mt-3 rounded-2xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs leading-5 text-red-800">
                <p>{errorMsg}</p>
                {pollingOrderNo && (
                  <button
                    type="button"
                    onClick={() => void pollOrderStatus(pollingOrderNo, 3)}
                    className="mt-2 rounded-xl bg-red-700 px-3 py-1.5 text-[11px] font-semibold text-white"
                  >
                    {t("刷新支付状态")}
                  </button>
                )}
              </div>
            )}

            <button
              type="button"
              disabled={paying || couponLoading || !activeProduct}
              onClick={() => activeProduct && void handleCheckout(activeProduct.code)}
              className="mt-4 flex min-h-12 w-full items-center justify-center gap-2 rounded-2xl bg-emerald-700 px-4 text-sm font-bold text-white shadow-lg shadow-emerald-900/15 transition hover:bg-emerald-800 active:scale-[.99] disabled:opacity-50"
            >
              {paying ? (
                t("正在拉起微信支付…")
              ) : !isWechat ? (
                t("去微信打开并开通")
              ) : !authenticated ? (
                <>
                  <span>{t("微信快捷登录并开通 ¥{amount}", { amount: formatYuan(payableFen) })}</span>
                  {effectiveCoupon && activeProduct && effectiveCoupon.discountFen > 0 && (
                    <span className="text-xs font-normal text-emerald-100/80 line-through">
                      ¥{formatYuan(activeProduct.priceFen)}
                    </span>
                  )}
                </>
              ) : (
                <>
                  <span>{t("微信立即支付 ¥{amount}", { amount: formatYuan(payableFen) })}</span>
                  {effectiveCoupon && activeProduct && effectiveCoupon.discountFen > 0 && (
                    <span className="text-xs font-normal text-emerald-100/80 line-through">
                      ¥{formatYuan(activeProduct.priceFen)}
                    </span>
                  )}
                </>
              )}
            </button>
            <p className="mt-2 text-center text-[11px] text-stone-400">
              {t("已打开的题目随时可继续追问，开通会员后立即生效且自动续延有效期")}
            </p>
            {onOpenFeedback && (
              <div className="mt-3 text-center">
                <button
                  type="button"
                  onClick={onOpenFeedback}
                  className="text-xs font-semibold text-emerald-800 underline decoration-emerald-300 underline-offset-4 transition hover:text-emerald-950"
                >
                  {t("对会员权益或价格有疑问？反馈领优惠券 →")}
                </button>
              </div>
            )}
          </div>
        )}

        {tab === "account" && (
          <div className="mt-4">
            {!authenticated ? (
              <div className="rounded-2xl border border-stone-200 bg-white p-5 text-center">
                <p className="text-sm font-semibold text-stone-900">{t("尚未登录微信账号")}</p>
                <p className="mt-1 text-xs leading-5 text-stone-500">
                  {t("登录后即享 7 天 VIP 会员免费试用（到期后仍赠 5 题免费体验），权益跨页面自动同步。")}
                </p>
                <button
                  type="button"
                  onClick={() => {
                    if (!isWechat) onRequireWechatEnv("微信快捷登录仅支持在微信内置浏览器中使用。");
                    else onStartLogin("paywall");
                  }}
                  className="mt-4 min-h-11 rounded-2xl bg-emerald-700 px-5 text-xs font-semibold text-white transition hover:bg-emerald-800"
                >
                  {isWechat ? t("微信快捷登录") : t("去微信打开并登录")}
                </button>
              </div>
            ) : (
              <>
                <div className="rounded-2xl border border-stone-200 bg-white p-4">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-3">
                      {user?.avatarUrl && !avatarBroken && (
                        <img
                          src={user.avatarUrl}
                          alt={user.displayName || t("微信头像")}
                          referrerPolicy="no-referrer"
                          onError={() => setAvatarBroken(true)}
                          className="h-10 w-10 shrink-0 rounded-full border border-stone-200 bg-stone-100 object-cover"
                        />
                      )}
                      <div className="min-w-0">
                        <p className="truncate text-sm font-bold text-stone-950">{user?.displayName || t("微信用户")}</p>
                        <p className="mt-1 text-xs text-stone-500">
                          {entitlement?.isPaidMember ?? (entitlement?.isMember && !entitlement?.isTrial)
                            ? entitlement?.isLifetime
                              ? t("永久无限会员")
                              : t("无限会员有效至 {date}", { date: formatDate(entitlement?.membershipExpiresAt) })
                            : entitlement?.isTrial
                              ? t("7 天会员试用有效至 {date}（到期后恢复 {total} 题免费）", {
                                  date: formatDate(entitlement.trialExpiresAt),
                                  total: entitlement.freeQuotaTotal ?? 5,
                                })
                              : t("免费体验剩余 {remaining} / {total} 题", {
                                  remaining: entitlement?.freeQuotaRemaining ?? 0,
                                  total: entitlement?.freeQuotaTotal ?? 5,
                                })}
                        </p>
                      </div>
                    </div>
                    <span
                      className={`shrink-0 rounded-full px-3 py-1 text-[11px] font-bold ${
                        entitlement?.isMember
                          ? "bg-amber-100 text-amber-900"
                          : "bg-stone-100 text-stone-600"
                      }`}
                    >
                      {entitlement?.isPaidMember ?? (entitlement?.isMember && !entitlement?.isTrial)
                        ? t("✦ 无限会员")
                        : entitlement?.isTrial
                          ? t("✦ 试用剩 {days} 天", { days: Math.max(1, entitlement.trialDaysRemaining ?? 7) })
                          : t("免费体验")}
                    </span>
                  </div>
                  <div className="mt-3 flex gap-2">
                    <button
                      type="button"
                      onClick={() => setTab("plans")}
                      className="min-h-10 flex-1 rounded-xl bg-stone-950 px-3 text-xs font-semibold text-white"
                    >
                      {entitlement?.isPaidMember ?? (entitlement?.isMember && !entitlement?.isTrial)
                        ? t("续费 / 升级年卡")
                        : entitlement?.isTrial
                          ? t("提前开通正式会员")
                          : t("立即开通无限使用")}
                    </button>
                    <button
                      type="button"
                      onClick={() => void onLogout().then(() => setTab("plans"))}
                      className="min-h-10 rounded-xl border border-stone-200 px-3 text-xs font-medium text-stone-500 hover:bg-stone-50"
                    >
                      {t("退出")}
                    </button>
                  </div>
                </div>

                {(entitlement?.isPaidMember ?? (entitlement?.isMember && !entitlement?.isTrial)) &&
                  renderCommunityCard(entitlement?.earlyBirdSeatNo ?? null)}

                <div className="mt-4">
                  <p className="mb-2 text-xs font-semibold text-stone-500">{t("最近订单")}</p>
                  {!ordersLoaded ? (
                    <p className="text-xs text-stone-400">{t("正在加载订单…")}</p>
                  ) : orders.length === 0 ? (
                    <p className="rounded-2xl border border-stone-200/80 bg-white px-4 py-3 text-xs text-stone-400">{t("暂无支付订单")}</p>
                  ) : (
                    <div className="space-y-2">
                      {orders.map((order) => (
                        <div key={order.outTradeNo} className="flex items-center justify-between rounded-2xl border border-stone-200/80 bg-white px-3.5 py-2.5 text-xs">
                          <div className="min-w-0">
                            <p className="font-semibold text-stone-900">{order.productName}</p>
                            <p className="mt-0.5 text-[10px] text-stone-400">{order.outTradeNo}</p>
                          </div>
                          <div className="text-right">
                            <p className="font-bold text-stone-900">¥{formatYuan(order.amountFen)}</p>
                            <p className={`mt-0.5 text-[10px] font-semibold ${order.status === "paid" ? "text-emerald-700" : "text-stone-400"}`}>
                              {order.status === "paid" ? t("已支付") : order.status === "closed" ? t("已关闭") : t("待支付")}
                            </p>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
