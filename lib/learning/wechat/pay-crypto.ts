import { createDecipheriv, createPublicKey, createSign, createVerify, randomBytes } from "node:crypto";
import type { WechatVerifyKey } from "./config";
import type { JsapiPayParams } from "./types";

export function generateNonce(byteLength = 16): string {
  return randomBytes(byteLength).toString("hex");
}

export function signRsaSha256(message: string, privateKeyPem: string): string {
  const signer = createSign("RSA-SHA256");
  signer.update(message, "utf8");
  signer.end();
  return signer.sign(privateKeyPem, "base64");
}

export function buildWechatPayAuthorization(input: {
  method: "GET" | "POST";
  canonicalUrl: string;
  body: string;
  mchId: string;
  serialNo: string;
  privateKeyPem: string;
  timestamp?: string;
  nonce?: string;
}): string {
  const timestamp = input.timestamp ?? String(Math.floor(Date.now() / 1000));
  const nonce = input.nonce ?? generateNonce(16);
  const message = `${input.method}\n${input.canonicalUrl}\n${timestamp}\n${nonce}\n${input.body}\n`;
  const signature = signRsaSha256(message, input.privateKeyPem);
  return `WECHATPAY2-SHA256-RSA2048 mchid="${input.mchId}",nonce_str="${nonce}",timestamp="${timestamp}",serial_no="${input.serialNo}",signature="${signature}"`;
}

export function signJsapiPayParams(input: {
  appId: string;
  prepayId: string;
  privateKeyPem: string;
  timestamp?: string;
  nonce?: string;
}): JsapiPayParams {
  const timeStamp = input.timestamp ?? String(Math.floor(Date.now() / 1000));
  const nonceStr = input.nonce ?? generateNonce(16);
  const pkg = `prepay_id=${input.prepayId}`;
  const message = `${input.appId}\n${timeStamp}\n${nonceStr}\n${pkg}\n`;
  const paySign = signRsaSha256(message, input.privateKeyPem);
  return {
    appId: input.appId,
    timeStamp,
    nonceStr,
    package: pkg,
    signType: "RSA",
    paySign,
  };
}

export function verifyWechatSignature(input: {
  timestamp: string;
  nonce: string;
  body: string;
  signatureBase64: string;
  serial: string;
  verifyKeys: WechatVerifyKey[];
  maxSkewSeconds?: number;
  nowSeconds?: number;
}): boolean {
  if (!input.timestamp || !input.nonce || !input.signatureBase64 || !input.serial) return false;
  const parsedTs = Number(input.timestamp);
  const now = input.nowSeconds ?? Math.floor(Date.now() / 1000);
  const maxSkew = input.maxSkewSeconds ?? 300;
  if (!Number.isFinite(parsedTs) || Math.abs(now - parsedTs) > maxSkew) return false;

  const matchedKey = input.verifyKeys.find((item) => item.serial === input.serial);
  if (!matchedKey) return false;

  try {
    const publicKey = createPublicKey(matchedKey.pem);
    const verifier = createVerify("RSA-SHA256");
    verifier.update(`${input.timestamp}\n${input.nonce}\n${input.body}\n`, "utf8");
    verifier.end();
    return verifier.verify(publicKey, input.signatureBase64, "base64");
  } catch {
    return false;
  }
}

export function decryptWechatResource(input: {
  ciphertext: string;
  nonce: string;
  associatedData?: string;
  apiV3Key: string;
}): string {
  const key = Buffer.from(input.apiV3Key, "utf8");
  if (key.length !== 32) throw new Error("API v3 密钥长度必须为 32 字节");
  const iv = Buffer.from(input.nonce, "utf8");
  const raw = Buffer.from(input.ciphertext, "base64");
  if (raw.length < 17) throw new Error("微信回调密文长度异常");

  const authTag = raw.subarray(raw.length - 16);
  const encrypted = raw.subarray(0, raw.length - 16);
  const decipher = createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAuthTag(authTag);
  if (input.associatedData) decipher.setAAD(Buffer.from(input.associatedData, "utf8"));
  return Buffer.concat([decipher.update(encrypted), decipher.final()]).toString("utf8");
}
