import { createCipheriv, createSign, createVerify, generateKeyPairSync } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  buildWechatPayAuthorization,
  decryptWechatResource,
  signJsapiPayParams,
  verifyWechatSignature,
} from "@/lib/learning/wechat/pay-crypto";
import { createOAuthState, verifyOAuthState } from "@/lib/learning/wechat/oauth";
import { isPaidEntryTicket, signPaidEntryTicket, verifyPaidEntryTicket } from "@/lib/learning/wechat/quota-bridge";
import { generateQrMatrix, generateQrSvgPath } from "@/lib/browser/qr-svg";

describe("WeChat Pay v3 cryptography", () => {
  const { privateKey, publicKey } = generateKeyPairSync("rsa", {
    modulusLength: 2048,
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });

  it("builds valid WECHATPAY2-SHA256-RSA2048 Authorization headers", () => {
    const body = JSON.stringify({ out_trade_no: "FDZY202612010001", amount: { total: 5900 } });
    const header = buildWechatPayAuthorization({
      method: "POST",
      canonicalUrl: "/v3/pay/transactions/jsapi",
      body,
      mchId: "1600000001",
      serialNo: "SERIAL123456",
      privateKeyPem: privateKey,
      timestamp: "1796100000",
      nonce: "abc123nonce",
    });

    expect(header).toContain('WECHATPAY2-SHA256-RSA2048 mchid="1600000001"');
    expect(header).toContain('serial_no="SERIAL123456"');
    const sigMatch = /signature="([^"]+)"/.exec(header);
    expect(sigMatch?.[1]).toBeTruthy();

    const verifier = createVerify("RSA-SHA256");
    verifier.update(`POST\n/v3/pay/transactions/jsapi\n1796100000\nabc123nonce\n${body}\n`, "utf8");
    expect(verifier.verify(publicKey, sigMatch![1], "base64")).toBe(true);
  });

  it("signs JSAPI getBrandWCPayRequest payload verifiable with public key", () => {
    const params = signJsapiPayParams({
      appId: "wx4667ad515e70e4fc",
      prepayId: "wx01120000prepayid",
      privateKeyPem: privateKey,
      timestamp: "1796100000",
      nonce: "nonce999",
    });

    expect(params.package).toBe("prepay_id=wx01120000prepayid");
    expect(params.signType).toBe("RSA");
    const verifier = createVerify("RSA-SHA256");
    verifier.update("wx4667ad515e70e4fc\n1796100000\nnonce999\nprepay_id=wx01120000prepayid\n", "utf8");
    expect(verifier.verify(publicKey, params.paySign, "base64")).toBe(true);
  });

  it("verifies WeChat webhook signatures and rejects tampered/expired payloads", () => {
    const body = '{"id":"evt_1","event_type":"TRANSACTION.SUCCESS"}';
    const ts = "1796100000";
    const nonce = "wxnonce123";
    const header = buildWechatPayAuthorization({
      method: "POST",
      canonicalUrl: "",
      body: "",
      mchId: "m",
      serialNo: "s",
      privateKeyPem: privateKey,
    });
    expect(header).toBeTruthy();

    // Sign the exact webhook canonical string: timestamp\nnonce\nbody\n
    const signed = signJsapiPayParams({
      appId: ts,
      prepayId: "unused",
      privateKeyPem: privateKey,
    });
    expect(signed.paySign).toBeTruthy();

    // Build exact webhook signature using crypto Sign
    const signer = createSign("RSA-SHA256");
    signer.update(`${ts}\n${nonce}\n${body}\n`, "utf8");
    const signatureBase64 = signer.sign(privateKey, "base64");

    const verifyKeys = [{ serial: "PUB_KEY_ID_TEST_01", pem: publicKey }];
    expect(
      verifyWechatSignature({
        timestamp: ts,
        nonce,
        body,
        signatureBase64,
        serial: "PUB_KEY_ID_TEST_01",
        verifyKeys,
        nowSeconds: 1796100050,
      }),
    ).toBe(true);

    // Wrong serial rejected
    expect(
      verifyWechatSignature({
        timestamp: ts,
        nonce,
        body,
        signatureBase64,
        serial: "WRONG_SERIAL",
        verifyKeys,
        nowSeconds: 1796100050,
      }),
    ).toBe(false);

    // Tampered body rejected
    expect(
      verifyWechatSignature({
        timestamp: ts,
        nonce,
        body: body + " ",
        signatureBase64,
        serial: "PUB_KEY_ID_TEST_01",
        verifyKeys,
        nowSeconds: 1796100050,
      }),
    ).toBe(false);

    // Expired timestamp (>300s) rejected
    expect(
      verifyWechatSignature({
        timestamp: ts,
        nonce,
        body,
        signatureBase64,
        serial: "PUB_KEY_ID_TEST_01",
        verifyKeys,
        nowSeconds: 1796100500,
      }),
    ).toBe(false);
  });

  it("decrypts AEAD_AES_256_GCM webhook notification resources", () => {
    const apiV3Key = "0123456789abcdef0123456789abcdef";
    const nonce = "123456789012";
    const associatedData = "transaction";
    const plaintext = JSON.stringify({ out_trade_no: "FDZY123", trade_state: "SUCCESS", amount: { total: 5900 } });

    const cipher = createCipheriv("aes-256-gcm", Buffer.from(apiV3Key, "utf8"), Buffer.from(nonce, "utf8"));
    cipher.setAAD(Buffer.from(associatedData, "utf8"));
    const encrypted = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final(), cipher.getAuthTag()]);

    const decrypted = decryptWechatResource({
      ciphertext: encrypted.toString("base64"),
      nonce,
      associatedData,
      apiV3Key,
    });
    expect(JSON.parse(decrypted)).toEqual({ out_trade_no: "FDZY123", trade_state: "SUCCESS", amount: { total: 5900 } });

    expect(() =>
      decryptWechatResource({
        ciphertext: encrypted.toString("base64"),
        nonce,
        associatedData,
        apiV3Key: "ffffffffffffffffffffffffffffffff",
      }),
    ).toThrow();
  });
});

describe("WeChat OAuth state, paid entry tickets, and offline QR SVG", () => {
  it("generates compact WeChat-safe OAuth state under 128 bytes and rejects tampering/expiry", () => {
    const state = createOAuthState(
      { abVariant: "pay", sourceProduct: "notebook", autoAction: "pay_annual_early_5900" },
      1_796_100_000,
    );
    expect(state.length).toBeLessThan(80);
    expect(state).toMatch(/^[A-Za-z0-9_-]+$/);

    expect(verifyOAuthState(state, 1_796_100_100)).toEqual({
      abVariant: "pay",
      sourceProduct: "notebook",
      autoAction: "pay_annual_early_5900",
    });
    expect(verifyOAuthState(`${state}x`, 1_796_100_100)).toBeNull();
    expect(verifyOAuthState(state, 1_796_100_900)).toBeNull();
  });

  it("signs and verifies paid-AB entry tickets without interfering with legacy tickets", () => {
    const hash = "a".repeat(64);
    const ticket = signPaidEntryTicket({
      userId: "11111111-1111-4111-8111-111111111111",
      entryId: "22222222-2222-4222-8222-222222222222",
      inputHash: hash,
      scope: "tutoring",
      expires: Date.now() + 60_000,
    });
    expect(isPaidEntryTicket(ticket)).toBe(true);
    expect(isPaidEntryTicket("legacy_base64.sig")).toBe(false);
    expect(verifyPaidEntryTicket(ticket, "recognize_text", hash).userId).toBe("11111111-1111-4111-8111-111111111111");
    expect(() => verifyPaidEntryTicket(ticket, "recognize_text", "b".repeat(64))).toThrow(/题目已变化/);
  });

  it("generates a valid QR matrix and SVG path for the paid AB URL", () => {
    const url = "https://fudaozuoye.com/?pay_ab=1";
    const matrix = generateQrMatrix(url);
    expect(matrix.length).toBe(29); // Version 3 (29x29) for 32-byte URL at ECC M
    // Verify top-left 7x7 finder pattern corners
    expect(matrix[0][0]).toBe(true);
    expect(matrix[0][6]).toBe(true);
    expect(matrix[6][0]).toBe(true);
    expect(matrix[3][3]).toBe(true);
    expect(matrix[1][1]).toBe(false);

    const svg = generateQrSvgPath(url, 2);
    expect(svg.viewBoxSize).toBe(33);
    expect(svg.path.startsWith("M")).toBe(true);
  });
});
