import { ServiceError } from "../errors";
import type { PayAbVariant, PrivateCommunityConfig } from "./types";

export interface SupabaseConfig {
  url: string;
  serviceRoleKey: string;
  timeoutMs: number;
}

export interface WechatOAuthConfig {
  appId: string;
  appSecret: string;
  scope: "snsapi_base" | "snsapi_userinfo";
  callbackUrl: string;
  cookieName: string;
  sessionTtlDays: number;
}

export interface WechatVerifyKey {
  serial: string;
  pem: string;
}

export interface WechatPayConfig {
  appId: string;
  mchId: string;
  serialNo: string;
  apiV3Key: string;
  privateKeyPem: string;
  verifyKeys: WechatVerifyKey[];
  notifyUrl: string;
  orderExpireMinutes: number;
}

function readEnv(name: string): string {
  return process.env[name]?.trim() ?? "";
}

function readFirstEnv(...names: string[]): string {
  for (const name of names) {
    const value = readEnv(name);
    if (value) return value;
  }
  return "";
}

function defaultPublicOrigin(): string {
  const configured = readFirstEnv("WECHAT_PUBLIC_ORIGIN", "MEMBERSHIP_PUBLIC_ORIGIN");
  if (configured && /^https?:\/\//i.test(configured)) return configured.replace(/\/$/, "");
  return "https://fudaozuoye.com";
}

export function decodePemEnv(rawValue: string, base64Value: string): string {
  for (const candidate of [base64Value.trim(), rawValue.trim()]) {
    if (!candidate) continue;
    const unescaped = candidate.replace(/\\n/g, "\n").trim();
    if (unescaped.includes("BEGIN ")) return unescaped;
    const decoded = Buffer.from(candidate.replace(/\s+/g, ""), "base64").toString("utf8").trim();
    if (decoded.includes("BEGIN ")) return decoded;
  }
  return "";
}

export function isSupabaseConfigured(): boolean {
  return Boolean(readEnv("SUPABASE_URL") && readEnv("SUPABASE_SERVICE_ROLE_KEY"));
}

export function getSupabaseConfig(): SupabaseConfig {
  const url = readEnv("SUPABASE_URL").replace(/\/$/, "");
  const serviceRoleKey = readEnv("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !serviceRoleKey) {
    throw new ServiceError("会员与支付数据服务尚未配置", 503, "SUPABASE_NOT_CONFIGURED");
  }
  const parsedTimeout = Number(readEnv("SUPABASE_TIMEOUT_MS"));
  const timeoutMs = Number.isFinite(parsedTimeout) && parsedTimeout >= 1000 && parsedTimeout <= 30_000 ? parsedTimeout : 8000;
  return { url, serviceRoleKey, timeoutMs };
}

export function isWechatOAuthConfigured(): boolean {
  return Boolean(readEnv("WECHAT_APP_ID") && readEnv("WECHAT_APP_SECRET"));
}

export function getWechatCookieName(): string {
  return readEnv("WECHAT_AUTH_COOKIE_NAME") || "fdzy_wx_session";
}

export function getWechatOAuthConfig(): WechatOAuthConfig {
  const appId = readEnv("WECHAT_APP_ID");
  const appSecret = readEnv("WECHAT_APP_SECRET");
  const callbackUrl = readEnv("WECHAT_OAUTH_CALLBACK_URL") || `${defaultPublicOrigin()}/api/auth/wechat/callback`;
  if (!appId || !appSecret) {
    throw new ServiceError("微信登录服务尚未配置完成", 503, "WECHAT_OAUTH_NOT_CONFIGURED");
  }
  const rawScope = readEnv("WECHAT_OAUTH_SCOPE");
  const scope = rawScope === "snsapi_base" ? "snsapi_base" : "snsapi_userinfo";
  const ttlRaw = Number(readEnv("WECHAT_AUTH_SESSION_TTL_DAYS"));
  const sessionTtlDays = Number.isFinite(ttlRaw) && ttlRaw >= 1 && ttlRaw <= 365 ? Math.floor(ttlRaw) : 30;
  return {
    appId,
    appSecret,
    scope,
    callbackUrl,
    cookieName: getWechatCookieName(),
    sessionTtlDays,
  };
}

export function isWechatPayConfigured(): boolean {
  const privateKeyPem = decodePemEnv(
    readFirstEnv("WECHAT_PAY_PRIVATE_KEY", "WECHAT_PRIVATE_KEY"),
    readEnv("WECHAT_PAY_PRIVATE_KEY_BASE64"),
  );
  const verifyKeys = collectWechatVerifyKeys();
  return Boolean(
    isSupabaseConfigured() &&
      readEnv("WECHAT_APP_ID") &&
      readFirstEnv("WECHAT_PAY_MCH_ID", "WECHAT_MCH_ID") &&
      readFirstEnv("WECHAT_PAY_SERIAL_NO", "WECHAT_MERCHANT_SERIAL") &&
      readFirstEnv("WECHAT_PAY_API_V3_KEY", "WECHAT_API_V3_KEY") &&
      privateKeyPem &&
      verifyKeys.length > 0,
  );
}

function collectWechatVerifyKeys(): WechatVerifyKey[] {
  const keys: WechatVerifyKey[] = [];
  const pubKeyId = readEnv("WECHAT_PAY_PUBLIC_KEY_ID");
  const pubKeyPem = decodePemEnv(
    readFirstEnv("WECHAT_PAY_PUBLIC_KEY", "WECHAT_PUBLIC_KEY"),
    readEnv("WECHAT_PAY_PUBLIC_KEY_BASE64"),
  );
  if (pubKeyId && pubKeyPem) keys.push({ serial: pubKeyId, pem: pubKeyPem });

  const certSerial = readEnv("WECHAT_PAY_PLATFORM_CERT_SERIAL_NO");
  const certPem = decodePemEnv(readEnv("WECHAT_PAY_PLATFORM_CERT"), readEnv("WECHAT_PAY_PLATFORM_CERT_BASE64"));
  if (certSerial && certPem) keys.push({ serial: certSerial, pem: certPem });
  return keys;
}

export function getWechatPayConfig(): WechatPayConfig {
  const appId = readEnv("WECHAT_APP_ID");
  const mchId = readFirstEnv("WECHAT_PAY_MCH_ID", "WECHAT_MCH_ID");
  const serialNo = readFirstEnv("WECHAT_PAY_SERIAL_NO", "WECHAT_MERCHANT_SERIAL");
  const apiV3Key = readFirstEnv("WECHAT_PAY_API_V3_KEY", "WECHAT_API_V3_KEY");
  const privateKeyPem = decodePemEnv(
    readFirstEnv("WECHAT_PAY_PRIVATE_KEY", "WECHAT_PRIVATE_KEY"),
    readEnv("WECHAT_PAY_PRIVATE_KEY_BASE64"),
  );
  const verifyKeys = collectWechatVerifyKeys();
  const notifyUrl = readEnv("WECHAT_PAY_NOTIFY_URL") || `${defaultPublicOrigin()}/api/pay/wechat/notify`;

  if (!appId || !mchId || !serialNo || !apiV3Key || !privateKeyPem || verifyKeys.length === 0) {
    throw new ServiceError("微信支付服务尚未配置完成", 503, "WECHAT_PAY_NOT_CONFIGURED");
  }
  if (Buffer.byteLength(apiV3Key, "utf8") !== 32) {
    throw new ServiceError("微信支付 API v3 密钥长度配置异常", 500, "WECHAT_PAY_CONFIG_INVALID");
  }

  const rawExpire = Number(readEnv("WECHAT_PAY_ORDER_EXPIRE_MINUTES"));
  const orderExpireMinutes = Number.isFinite(rawExpire) && rawExpire >= 5 && rawExpire <= 120 ? Math.floor(rawExpire) : 15;

  return {
    appId,
    mchId,
    serialNo,
    apiV3Key,
    privateKeyPem,
    verifyKeys,
    notifyUrl,
    orderExpireMinutes,
  };
}

export function getPayAbQueryParam(): string {
  return readEnv("PAY_AB_QUERY_PARAM") || "pay_ab";
}

export function getDefaultAbVariant(): PayAbVariant {
  const forceLegacy = readEnv("PAY_AB_FORCE_LEGACY").toLowerCase();
  if (forceLegacy === "true" || forceLegacy === "1") return "legacy";
  return "pay";
}

export function normalizeAbVariant(raw: unknown, fallback: PayAbVariant = getDefaultAbVariant()): PayAbVariant {
  if (typeof raw !== "string") return fallback;
  const value = raw.trim().toLowerCase();
  if (value === "pay" || value === "1" || value === "b" || value === "paid") return "pay";
  if (value === "legacy" || value === "0" || value === "a" || value === "free") return "legacy";
  return fallback;
}

export function getPrivateCommunityConfig(): PrivateCommunityConfig {
  return {
    wechatId: readEnv("NEXT_PUBLIC_PRIVATE_COMMUNITY_WECHAT_ID") || readEnv("PRIVATE_COMMUNITY_WECHAT_ID"),
    qrUrl: readEnv("NEXT_PUBLIC_PRIVATE_COMMUNITY_QR_URL") || readEnv("PRIVATE_COMMUNITY_QR_URL") || "/brand/founder-wechat-qr.png?v=2",
    title: readEnv("NEXT_PUBLIC_PRIVATE_COMMUNITY_TITLE") || "加入首批用户专属反馈群",
    desc: readEnv("NEXT_PUBLIC_PRIVATE_COMMUNITY_DESC") || "添加主理人微信，辅导遇到卡点或想要新功能，直接优先安排",
  };
}
