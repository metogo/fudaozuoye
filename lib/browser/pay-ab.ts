import { learningApiUrl } from "@/lib/learning/api-url";
import type { JsapiPayParams, PayAbVariant, ProductScope } from "@/lib/learning/wechat/types";

const AB_STORAGE_KEY = "fdzy-pay-ab-v1";
const ANON_ID_KEY = "fdzy-pay-anon-v1";
const PENDING_COUPON_KEY = "fdzy-pay-pending-coupon-v1";
export const PAY_AB_QUERY_KEY = "pay_ab";

export function parseAbFlag(raw: string | null | undefined): PayAbVariant | null {
  if (!raw) return null;
  const value = raw.trim().toLowerCase();
  if (value === "1" || value === "pay" || value === "b" || value === "paid") return "pay";
  if (value === "0" || value === "legacy" || value === "a" || value === "free") return "legacy";
  return null;
}

export function resolveClientAbVariant(defaultVariant: PayAbVariant = "pay"): PayAbVariant {
  if (typeof window === "undefined") return defaultVariant;
  try {
    const params = new URLSearchParams(window.location.search);
    const fromUrl = parseAbFlag(params.get(PAY_AB_QUERY_KEY));
    if (fromUrl) {
      sessionStorage.setItem(AB_STORAGE_KEY, fromUrl);
      return fromUrl;
    }
    const stored = parseAbFlag(sessionStorage.getItem(AB_STORAGE_KEY));
    if (stored) return stored;
  } catch {
    // Ignore storage access errors in private browsing modes.
  }
  return defaultVariant;
}

export function isWechatBrowser(userAgent?: string): boolean {
  const ua = userAgent ?? (typeof navigator !== "undefined" ? navigator.userAgent : "");
  return /MicroMessenger/i.test(ua);
}

export function withPayAbParam(url: string, variant: PayAbVariant): string {
  if (variant !== "legacy") return url;
  const [base, hash = ""] = url.split("#", 2);
  const [path, query = ""] = base.split("?", 2);
  const params = new URLSearchParams(query);
  params.set(PAY_AB_QUERY_KEY, "0");
  return `${path}?${params.toString()}${hash ? `#${hash}` : ""}`;
}

export function buildWechatShareUrl(variant: PayAbVariant = "pay"): string {
  if (typeof window === "undefined") return "https://fudaozuoye.com/";
  const url = new URL(window.location.href);
  url.searchParams.delete("pay_resume");
  url.searchParams.delete("wx_auth_err");
  if (variant === "legacy") url.searchParams.set(PAY_AB_QUERY_KEY, "0");
  else url.searchParams.delete(PAY_AB_QUERY_KEY);
  return url.toString();
}

export function buildWechatLoginUrl(input: {
  sourceProduct: ProductScope;
  abVariant?: PayAbVariant;
  autoAction?: string;
}): string {
  const params = new URLSearchParams({
    ab: input.abVariant ?? "pay",
    source: input.sourceProduct,
  });
  if (input.autoAction && input.autoAction !== "none") params.set("action", input.autoAction);
  return `${learningApiUrl("/auth/wechat/start")}?${params.toString()}`;
}

export function getOrCreateAnonId(): string {
  if (typeof window === "undefined") return "";
  try {
    const existing = localStorage.getItem(ANON_ID_KEY);
    if (existing) return existing;
    const next = typeof crypto !== "undefined" && crypto.randomUUID ? crypto.randomUUID() : `anon_${Date.now()}_${Math.random().toString(16).slice(2, 10)}`;
    localStorage.setItem(ANON_ID_KEY, next);
    return next;
  } catch {
    return "";
  }
}

export function savePendingCouponCode(code: string | null | undefined): void {
  if (typeof window === "undefined") return;
  try {
    const normalized = (code || "").trim().toUpperCase();
    if (normalized) sessionStorage.setItem(PENDING_COUPON_KEY, normalized);
    else sessionStorage.removeItem(PENDING_COUPON_KEY);
  } catch {
    // Ignore storage errors in private browsing.
  }
}

export function consumePendingCouponCode(): string {
  if (typeof window === "undefined") return "";
  try {
    const value = sessionStorage.getItem(PENDING_COUPON_KEY) || "";
    sessionStorage.removeItem(PENDING_COUPON_KEY);
    return value.trim().toUpperCase();
  } catch {
    return "";
  }
}

export function formatYuan(amountFen: number): string {
  const fen = Math.round(Number.isFinite(amountFen) ? amountFen : 0);
  if (fen % 100 === 0) return String(fen / 100);
  if (fen % 10 === 0) return (fen / 100).toFixed(1);
  return (fen / 100).toFixed(2);
}

export function formatDateZh(iso: string | null | undefined): string {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return `${date.getFullYear()}年${date.getMonth() + 1}月${date.getDate()}日`;
}

declare global {
  interface Window {
    WeixinJSBridge?: {
      invoke: (
        api: "getBrandWCPayRequest",
        params: JsapiPayParams,
        callback: (res: { err_msg?: string }) => void,
      ) => void;
    };
  }
}

export type WechatPayInvokeResult = "ok" | "cancel" | "fail" | "timeout";

export function invokeWechatJsapiPay(
  params: JsapiPayParams,
  readyTimeoutMs = 10_000,
  payTimeoutMs = 180_000,
): Promise<WechatPayInvokeResult> {
  return new Promise((resolve, reject) => {
    if (typeof window === "undefined") {
      reject(new Error("请在微信内打开页面完成支付"));
      return;
    }

    let settled = false;
    let readyTimer: number | null = null;
    let payTimer: number | null = null;

    const clearTimers = () => {
      if (readyTimer !== null) {
        window.clearTimeout(readyTimer);
        readyTimer = null;
      }
      if (payTimer !== null) {
        window.clearTimeout(payTimer);
        payTimer = null;
      }
    };

    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimers();
      fn();
    };

    const run = () => {
      // Bridge is ready: stop the bridge-init timer so user password/FaceID time never triggers a false timeout.
      if (readyTimer !== null) {
        window.clearTimeout(readyTimer);
        readyTimer = null;
      }
      const bridge = window.WeixinJSBridge;
      if (!bridge) {
        finish(() => reject(new Error("未检测到微信支付组件，请在微信内置浏览器中打开。")));
        return;
      }
      payTimer = window.setTimeout(() => {
        finish(() => resolve("timeout"));
      }, payTimeoutMs);
      bridge.invoke("getBrandWCPayRequest", params, (res) => {
        const msg = res?.err_msg || "";
        if (msg === "get_brand_wcpay_request:ok") finish(() => resolve("ok"));
        else if (msg === "get_brand_wcpay_request:cancel") finish(() => resolve("cancel"));
        else finish(() => resolve("fail"));
      });
    };

    const onReady = () => {
      document.removeEventListener("WeixinJSBridgeReady", onReady);
      run();
    };

    if (window.WeixinJSBridge) {
      run();
    } else {
      readyTimer = window.setTimeout(() => {
        document.removeEventListener("WeixinJSBridgeReady", onReady);
        finish(() => reject(new Error("等待微信支付组件超时，请在微信内重新打开页面。")));
      }, readyTimeoutMs);
      document.addEventListener("WeixinJSBridgeReady", onReady, false);
    }
  });
}
