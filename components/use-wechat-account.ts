"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { learningApiUrl } from "@/lib/learning/api-url";
import {
  buildWechatLoginUrl,
  getOrCreateAnonId,
  isWechatBrowser,
  resolveClientAbVariant,
} from "@/lib/browser/pay-ab";
import type {
  AuthMeResponse,
  CatalogProduct,
  PayAbVariant,
  PrivateCommunityConfig,
  ProductScope,
  WechatUserEntitlement,
  WechatUserProfile,
} from "@/lib/learning/wechat/types";

const UI_CACHE_KEY = "fdzy-wx-ui-cache-v1";
const UI_CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000;

const defaultCommunity: PrivateCommunityConfig = {
  wechatId: process.env.NEXT_PUBLIC_PRIVATE_COMMUNITY_WECHAT_ID || "",
  qrUrl: process.env.NEXT_PUBLIC_PRIVATE_COMMUNITY_QR_URL || "/brand/founder-wechat-qr.png?v=2",
  title: process.env.NEXT_PUBLIC_PRIVATE_COMMUNITY_TITLE || "加入首批用户专属反馈群",
  desc: process.env.NEXT_PUBLIC_PRIVATE_COMMUNITY_DESC || "添加主理人微信，辅导遇到卡点或想要新功能，直接优先安排",
};

interface CachedAccountUi {
  user: WechatUserProfile;
  entitlement: WechatUserEntitlement;
  cachedAt?: number;
}

function isEntitlementLikelyExpired(entitlement: WechatUserEntitlement): boolean {
  if (!entitlement.isMember || entitlement.isLifetime) return false;
  const expiryIso = entitlement.isPaidMember ? entitlement.membershipExpiresAt : entitlement.trialExpiresAt;
  if (!expiryIso) return false;
  const ts = Date.parse(expiryIso);
  return Number.isFinite(ts) && ts <= Date.now();
}

function syncCachedVipDomFlag(isVip: boolean): void {
  if (typeof document === "undefined") return;
  if (isVip) document.documentElement.setAttribute("data-cached-vip", "1");
  else document.documentElement.removeAttribute("data-cached-vip");
}

function parseUiCache(raw: string | null): CachedAccountUi | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<CachedAccountUi>;
    if (!parsed?.user?.id || !parsed?.entitlement) return null;
    if (typeof parsed.cachedAt === "number" && Date.now() - parsed.cachedAt > UI_CACHE_TTL_MS) {
      return null;
    }
    const entitlement = isEntitlementLikelyExpired(parsed.entitlement)
      ? { ...parsed.entitlement, isMember: false, isPaidMember: false, isTrial: false, trialDaysRemaining: 0 }
      : parsed.entitlement;
    return { user: parsed.user, entitlement, cachedAt: parsed.cachedAt };
  } catch {
    return null;
  }
}

function readUiCache(): CachedAccountUi | null {
  try {
    const fromLocal = parseUiCache(localStorage.getItem(UI_CACHE_KEY));
    if (fromLocal) return fromLocal;
  } catch {
    // Fall back to sessionStorage in restricted environments.
  }
  try {
    return parseUiCache(sessionStorage.getItem(UI_CACHE_KEY));
  } catch {
    return null;
  }
}

function writeUiCache(cache: CachedAccountUi | null): void {
  const payload = cache ? JSON.stringify({ ...cache, cachedAt: Date.now() }) : null;
  syncCachedVipDomFlag(Boolean(cache?.entitlement?.isMember && !isEntitlementLikelyExpired(cache.entitlement)));
  try {
    if (!payload) localStorage.removeItem(UI_CACHE_KEY);
    else localStorage.setItem(UI_CACHE_KEY, payload);
  } catch {
    // Ignore storage quota or private mode errors.
  }
  try {
    if (!payload) sessionStorage.removeItem(UI_CACHE_KEY);
    else sessionStorage.setItem(UI_CACHE_KEY, payload);
  } catch {
    // Ignore storage quota or private mode errors.
  }
}

interface UseWechatAccountOptions {
  onResumeAction?: (action: string) => void;
  onAuthError?: (message: string) => void;
}

export interface WechatAccountState {
  abVariant: PayAbVariant;
  isWechat: boolean;
  loading: boolean;
  payEnabled: boolean;
  authenticated: boolean;
  user: WechatUserProfile | null;
  entitlement: WechatUserEntitlement | null;
  catalog: CatalogProduct[];
  community: PrivateCommunityConfig;
  refresh: () => Promise<AuthMeResponse | null>;
  applyEntitlement: (partial: Partial<WechatUserEntitlement>) => void;
  startWechatLogin: (autoAction?: string) => void;
  logout: () => Promise<void>;
  trackFunnel: (eventName: string, skuCode?: string, payload?: Record<string, unknown>) => void;
}

export function useWechatAccount(
  sourceProduct: ProductScope = "tutoring",
  options: UseWechatAccountOptions = {},
): WechatAccountState {
  const [abVariant, setAbVariant] = useState<PayAbVariant>("legacy");
  const [isWechat, setIsWechat] = useState(false);
  const [loading, setLoading] = useState(false);
  const [payEnabled, setPayEnabled] = useState(false);
  const [authenticated, setAuthenticated] = useState(false);
  const [user, setUser] = useState<WechatUserProfile | null>(null);
  const [entitlement, setEntitlement] = useState<WechatUserEntitlement | null>(null);
  const [catalog, setCatalog] = useState<CatalogProduct[]>([]);
  const [community, setCommunity] = useState<PrivateCommunityConfig>(defaultCommunity);
  const visitedTrackedRef = useRef(false);
  const userRef = useRef<WechatUserProfile | null>(null);
  const optionsRef = useRef(options);
  useEffect(() => {
    optionsRef.current = options;
    userRef.current = user;
  });

  const trackFunnel = useCallback(
    (eventName: string, skuCode?: string, payload?: Record<string, unknown>) => {
      if (abVariant !== "pay") return;
      void fetch(learningApiUrl("/pay/funnel"), {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          eventName,
          abVariant: "pay",
          productScope: sourceProduct,
          skuCode,
          anonId: getOrCreateAnonId(),
          payload,
        }),
      }).catch(() => {});
    },
    [abVariant, sourceProduct],
  );

  const refresh = useCallback(async (): Promise<AuthMeResponse | null> => {
    setLoading(true);
    try {
      let response: Response | null = null;
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          response = await fetch(learningApiUrl(`/auth/me?_t=${Date.now()}`), {
            method: "GET",
            credentials: "include",
            cache: "no-store",
            signal: AbortSignal.timeout(10_000),
          });
          if (response.ok) break;
        } catch {
          if (attempt === 1) throw new Error("AUTH_ME_FAILED");
        }
      }
      if (!response || !response.ok) return null;
      const data = (await response.json()) as AuthMeResponse;
      setPayEnabled(Boolean(data.payEnabled));
      const authed = Boolean(data.authenticated && data.user && data.entitlement);
      setAuthenticated(authed);
      setUser(authed ? data.user : null);
      setEntitlement(authed ? data.entitlement : null);
      writeUiCache(authed && data.user && data.entitlement ? { user: data.user, entitlement: data.entitlement } : null);
      if (Array.isArray(data.catalog)) setCatalog(data.catalog);
      if (data.community) setCommunity(data.community);
      const effectiveVariant = resolveClientAbVariant(data.defaultAbVariant ?? "pay");
      setAbVariant(effectiveVariant);
      return data;
    } catch {
      return null;
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    let active = true;
    const timer = window.setTimeout(() => {
      if (!active) return;
      const detectedVariant = resolveClientAbVariant("pay");
      const wechat = isWechatBrowser();
      setAbVariant(detectedVariant);
      setIsWechat(wechat);

      if (detectedVariant === "pay") {
        // Hydrate optimistic UI display immediately while /auth/me revalidates from server.
        const cached = readUiCache();
        if (cached) {
          setAuthenticated(true);
          setUser(cached.user);
          setEntitlement(cached.entitlement);
          syncCachedVipDomFlag(Boolean(cached.entitlement.isMember));
        } else {
          syncCachedVipDomFlag(false);
        }
      } else {
        syncCachedVipDomFlag(false);
      }

      if (typeof window !== "undefined") {
        try {
          const params = new URLSearchParams(window.location.search);
          const resume = params.get("pay_resume");
          const err = params.get("wx_auth_err");
          if (resume || err) {
            if (resume) params.delete("pay_resume");
            if (err) params.delete("wx_auth_err");
            const qs = params.toString();
            const nextUrl = `${window.location.pathname}${qs ? `?${qs}` : ""}${window.location.hash}`;
            window.history.replaceState(window.history.state, "", nextUrl);
          }
          if (err) {
            optionsRef.current.onAuthError?.(
              err === "invalid_state" ? "微信登录状态已过期，请重新点击微信登录。" : "微信快捷登录未完成，请稍后重试。",
            );
          }
          if (resume && detectedVariant === "pay") {
            optionsRef.current.onResumeAction?.(resume);
          }
        } catch {
          // Ignore URL manipulation errors in restricted test environments.
        }
      }

      if (detectedVariant === "pay") {
        void refresh();
      }
    }, 0);

    // Revalidate when restored from iOS WeChat BFCache (swipe back / bottom back button).
    const onPageShow = (event: PageTransitionEvent) => {
      if (!active) return;
      if (event.persisted && resolveClientAbVariant("pay") === "pay") {
        void refresh();
      }
    };
    const onVisibilityChange = () => {
      if (!active) return;
      if (document.visibilityState === "visible" && resolveClientAbVariant("pay") === "pay") {
        void refresh();
      }
    };
    window.addEventListener("pageshow", onPageShow);
    document.addEventListener("visibilitychange", onVisibilityChange);

    return () => {
      active = false;
      window.clearTimeout(timer);
      window.removeEventListener("pageshow", onPageShow);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [refresh]);

  useEffect(() => {
    if (abVariant !== "pay" || visitedTrackedRef.current) return;
    visitedTrackedRef.current = true;
    trackFunnel("visit", undefined, { in_wechat: isWechat });
  }, [abVariant, isWechat, trackFunnel]);

  const applyEntitlement = useCallback((partial: Partial<WechatUserEntitlement>) => {
    setEntitlement((prev) => {
      const next: WechatUserEntitlement = prev
        ? { ...prev, ...partial }
        : {
            isMember: Boolean(partial.isMember),
            isPaidMember: partial.isPaidMember ?? Boolean(partial.isMember && !partial.isTrial),
            isTrial: Boolean(partial.isTrial),
            isLifetime: Boolean(partial.isLifetime),
            membershipExpiresAt: partial.membershipExpiresAt ?? null,
            trialStartedAt: partial.trialStartedAt ?? null,
            trialExpiresAt: partial.trialExpiresAt ?? null,
            trialDaysRemaining: partial.trialDaysRemaining ?? 0,
            freeQuotaTotal: partial.freeQuotaTotal ?? 5,
            freeQuotaUsed: partial.freeQuotaUsed ?? 0,
            freeQuotaRemaining: partial.freeQuotaRemaining ?? 5,
            packQuotaRemaining: partial.packQuotaRemaining ?? 0,
            currentPlanCode: partial.currentPlanCode ?? null,
            earlyBirdSeatNo: partial.earlyBirdSeatNo ?? null,
          };
      if (userRef.current) writeUiCache({ user: userRef.current, entitlement: next });
      return next;
    });
  }, []);

  const startWechatLogin = useCallback(
    (autoAction?: string) => {
      trackFunnel("login_click", undefined, { auto_action: autoAction ?? "none" });
      // Use replace() so browser back doesn't bounce back to a stale pre-login BFCache page.
      window.location.replace(
        buildWechatLoginUrl({
          sourceProduct,
          abVariant: "pay",
          autoAction,
        }),
      );
    },
    [sourceProduct, trackFunnel],
  );

  const logout = useCallback(async () => {
    await fetch(learningApiUrl("/auth/logout"), {
      method: "POST",
      credentials: "include",
    }).catch(() => {});
    writeUiCache(null);
    setAuthenticated(false);
    setUser(null);
    setEntitlement(null);
  }, []);

  return {
    abVariant,
    isWechat,
    loading,
    payEnabled,
    authenticated,
    user,
    entitlement,
    catalog,
    community,
    refresh,
    applyEntitlement,
    startWechatLogin,
    logout,
    trackFunnel,
  };
}
