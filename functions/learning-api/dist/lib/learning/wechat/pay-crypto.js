"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.generateNonce = generateNonce;
exports.signRsaSha256 = signRsaSha256;
exports.buildWechatPayAuthorization = buildWechatPayAuthorization;
exports.signJsapiPayParams = signJsapiPayParams;
exports.verifyWechatSignature = verifyWechatSignature;
exports.decryptWechatResource = decryptWechatResource;
const node_crypto_1 = require("node:crypto");
function generateNonce(byteLength = 16) {
    return (0, node_crypto_1.randomBytes)(byteLength).toString("hex");
}
function signRsaSha256(message, privateKeyPem) {
    const signer = (0, node_crypto_1.createSign)("RSA-SHA256");
    signer.update(message, "utf8");
    signer.end();
    return signer.sign(privateKeyPem, "base64");
}
function buildWechatPayAuthorization(input) {
    const timestamp = input.timestamp ?? String(Math.floor(Date.now() / 1000));
    const nonce = input.nonce ?? generateNonce(16);
    const message = `${input.method}\n${input.canonicalUrl}\n${timestamp}\n${nonce}\n${input.body}\n`;
    const signature = signRsaSha256(message, input.privateKeyPem);
    return `WECHATPAY2-SHA256-RSA2048 mchid="${input.mchId}",nonce_str="${nonce}",timestamp="${timestamp}",serial_no="${input.serialNo}",signature="${signature}"`;
}
function signJsapiPayParams(input) {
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
function verifyWechatSignature(input) {
    if (!input.timestamp || !input.nonce || !input.signatureBase64 || !input.serial)
        return false;
    const parsedTs = Number(input.timestamp);
    const now = input.nowSeconds ?? Math.floor(Date.now() / 1000);
    const maxSkew = input.maxSkewSeconds ?? 300;
    if (!Number.isFinite(parsedTs) || Math.abs(now - parsedTs) > maxSkew)
        return false;
    const matchedKey = input.verifyKeys.find((item) => item.serial === input.serial);
    if (!matchedKey)
        return false;
    try {
        const publicKey = (0, node_crypto_1.createPublicKey)(matchedKey.pem);
        const verifier = (0, node_crypto_1.createVerify)("RSA-SHA256");
        verifier.update(`${input.timestamp}\n${input.nonce}\n${input.body}\n`, "utf8");
        verifier.end();
        return verifier.verify(publicKey, input.signatureBase64, "base64");
    }
    catch {
        return false;
    }
}
function decryptWechatResource(input) {
    const key = Buffer.from(input.apiV3Key, "utf8");
    if (key.length !== 32)
        throw new Error("API v3 密钥长度必须为 32 字节");
    const iv = Buffer.from(input.nonce, "utf8");
    const raw = Buffer.from(input.ciphertext, "base64");
    if (raw.length < 17)
        throw new Error("微信回调密文长度异常");
    const authTag = raw.subarray(raw.length - 16);
    const encrypted = raw.subarray(0, raw.length - 16);
    const decipher = (0, node_crypto_1.createDecipheriv)("aes-256-gcm", key, iv);
    decipher.setAuthTag(authTag);
    if (input.associatedData)
        decipher.setAAD(Buffer.from(input.associatedData, "utf8"));
    return Buffer.concat([decipher.update(encrypted), decipher.final()]).toString("utf8");
}
