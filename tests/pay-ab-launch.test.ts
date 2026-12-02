// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildWechatShareUrl, resolveClientAbVariant, withPayAbParam } from "@/lib/browser/pay-ab";
import { getDefaultAbVariant } from "@/lib/learning/wechat/config";

describe("Full paid launch defaults & clean URLs", () => {
  const originalForceLegacy = process.env.PAY_AB_FORCE_LEGACY;

  beforeEach(() => {
    sessionStorage.clear();
    localStorage.clear();
    window.history.replaceState({}, "", "/");
    delete process.env.PAY_AB_FORCE_LEGACY;
  });

  afterEach(() => {
    sessionStorage.clear();
    localStorage.clear();
    window.history.replaceState({}, "", "/");
    if (originalForceLegacy === undefined) delete process.env.PAY_AB_FORCE_LEGACY;
    else process.env.PAY_AB_FORCE_LEGACY = originalForceLegacy;
  });

  it("defaults all bare visits to pay mode without requiring ?pay_ab=1", () => {
    expect(resolveClientAbVariant()).toBe("pay");
    expect(getDefaultAbVariant()).toBe("pay");
  });

  it("keeps production navigation and share URLs clean without ?pay_ab=1", () => {
    expect(withPayAbParam("/cuotiben/", "pay")).toBe("/cuotiben/");
    window.history.replaceState({}, "", "/?pay_ab=1&pay_resume=paywall&wx_auth_err=test");
    expect(buildWechatShareUrl("pay")).toBe(`${window.location.origin}/`);
  });

  it("still honors explicit ?pay_ab=0 and PAY_AB_FORCE_LEGACY=true as emergency fallbacks", () => {
    window.history.replaceState({}, "", "/?pay_ab=0");
    expect(resolveClientAbVariant()).toBe("legacy");
    expect(withPayAbParam("/cuotiben/", "legacy")).toBe("/cuotiben/?pay_ab=0");

    process.env.PAY_AB_FORCE_LEGACY = "true";
    expect(getDefaultAbVariant()).toBe("legacy");
  });
});
