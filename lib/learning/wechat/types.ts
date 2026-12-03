export type PayAbVariant = "legacy" | "pay";
export type ProductScope = "tutoring" | "notebook";

export interface WechatUserProfile {
  id: string;
  displayName: string;
  avatarUrl: string | null;
}

export interface WechatUserEntitlement {
  isMember: boolean;
  isPaidMember?: boolean;
  isTrial?: boolean;
  isLifetime: boolean;
  membershipExpiresAt: string | null;
  trialStartedAt?: string | null;
  trialExpiresAt?: string | null;
  trialDaysRemaining?: number;
  freeQuotaTotal: number;
  freeQuotaUsed: number;
  freeQuotaRemaining: number;
  packQuotaRemaining: number;
  currentPlanCode: string | null;
  earlyBirdSeatNo: number | null;
}

export interface AuthenticatedWechatUser {
  sessionId: string;
  user: WechatUserProfile;
  wxOpenid: string;
  abVariant: PayAbVariant;
  entitlement: WechatUserEntitlement;
}

export interface CatalogProduct {
  productId: string;
  code: string;
  name: string;
  badgeText: string | null;
  description: string;
  tierGroup: "lite" | "annual";
  billingType: "subscription_days" | "quota_pack" | "lifetime";
  durationDays: number;
  quotaAmount: number;
  priceFen: number;
  originalPriceFen: number | null;
  stockLimit: number | null;
  stockSold: number;
  stockRemaining: number | null;
  isEarlyBird: boolean;
  sortOrder: number;
}

export interface PrivateCommunityConfig {
  wechatId: string;
  qrUrl: string;
  title: string;
  desc: string;
}

export interface JsapiPayParams {
  appId: string;
  timeStamp: string;
  nonceStr: string;
  package: string;
  signType: "RSA";
  paySign: string;
}

export interface PaymentOrderSummary {
  outTradeNo: string;
  productCode: string;
  productName: string;
  amountFen: number;
  status: "created" | "paying" | "paid" | "closed" | "refunding" | "refunded" | "failed";
  paidAt: string | null;
  createdAt: string;
  isEarlyBird: boolean;
}

export interface CouponPreviewResult {
  valid: boolean;
  couponCode: string;
  couponName: string | null;
  discountBps: number | null;
  discountLabel: string | null;
  originalAmountFen: number;
  discountFen: number;
  finalAmountFen: number;
  errorCode: string | null;
  errorMessage: string | null;
}

export interface AuthMeResponse {
  authenticated: boolean;
  payEnabled: boolean;
  abQueryParam: string;
  defaultAbVariant: PayAbVariant;
  user: WechatUserProfile | null;
  entitlement: WechatUserEntitlement | null;
  catalog: CatalogProduct[];
  community: PrivateCommunityConfig;
}
