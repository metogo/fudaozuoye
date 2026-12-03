// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState, type ComponentProps } from "react";
import { LearningChat } from "@/components/learning-chat";
import { useModalBackHistory } from "@/lib/browser/use-modal-back-history";
import { createOAuthState, normalizeAutoAction, verifyOAuthState } from "@/lib/learning/wechat/oauth";

beforeEach(() => {
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    value: vi.fn(() => ({
      matches: false,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })),
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const baseChatProps: ComponentProps<typeof LearningChat> = {
  messages: [],
  session: null,
  stateToken: "",
  reasoningLevels: [{ id: "light", label: "轻度", available: true }],
  reasoningLevel: "light",
  ready: false,
  busy: false,
  loadingLabel: "",
  notice: "",
  retryLabel: "",
  reviewProblem: null,
  onReasoningLevel: vi.fn(),
  onFile: vi.fn(),
  onResponsePhoto: vi.fn(),
  onWhiteboard: vi.fn(),
  onSend: vi.fn(),
  onQuestion: vi.fn(),
  onChoice: vi.fn(),
  onSuggestion: vi.fn(),
  onConfirmProblem: vi.fn(),
  onRetryOriginal: vi.fn(),
  onRequestTransfer: vi.fn(),
  onNewProblem: vi.fn(),
  onRetry: vi.fn(),
};

describe("首页整页批改首击直达与返回栈隔离", () => {
  it("首页启动握手尚未完成（ready=false）时，整页批改按钮点击第一下即可立即响应", () => {
    const onOpenSheetCheck = vi.fn();
    render(<LearningChat {...baseChatProps} ready={false} onOpenSheetCheck={onOpenSheetCheck} />);

    const sheetButton = screen.getByRole("button", { name: /整页批改/ });
    expect(sheetButton.hasAttribute("disabled")).toBe(false);

    fireEvent.click(sheetButton);
    expect(onOpenSheetCheck).toHaveBeenCalledTimes(1);
  });

  it("整页批改 OAuth 自动恢复动作 sheet_check 可完整签名与验签往返", () => {
    expect(normalizeAutoAction("sheet_check")).toBe("sheet_check");
    const token = createOAuthState({
      abVariant: "pay",
      sourceProduct: "tutoring",
      autoAction: "sheet_check",
    });
    const decoded = verifyOAuthState(token);
    expect(decoded).toEqual({
      abVariant: "pay",
      sourceProduct: "tutoring",
      autoAction: "sheet_check",
    });
  });

  it("useModalBackHistory 拦截浏览器/微信返回键先关闭弹窗留在首页，不直接跳出上一页", () => {
    const pushSpy = vi.spyOn(window.history, "pushState");
    const backSpy = vi.spyOn(window.history, "back").mockImplementation(() => {});
    const onClosed = vi.fn();

    function Harness() {
      const [open, setOpen] = useState(true);
      const [nested, setNested] = useState(true);
      useModalBackHistory(open, "sheet-check", () => {
        if (nested) {
          setNested(false);
          return false;
        }
        setOpen(false);
        onClosed();
        return true;
      });
      return <div data-open={String(open)} data-nested={String(nested)} />;
    }

    const { container } = render(<Harness />);
    expect(pushSpy).toHaveBeenCalledWith(
      expect.objectContaining({ __fdzyModalBack: "sheet-check" }),
      "",
      window.location.href,
    );

    // First system back closes nested layer and re-pushes modal guard.
    window.history.replaceState({}, "", window.location.href);
    act(() => {
      window.dispatchEvent(new PopStateEvent("popstate", { state: {} }));
    });
    expect(container.firstElementChild?.getAttribute("data-nested")).toBe("false");
    expect(container.firstElementChild?.getAttribute("data-open")).toBe("true");
    expect(onClosed).not.toHaveBeenCalled();

    // Second system back closes the modal itself and stays on the homepage.
    window.history.replaceState({}, "", window.location.href);
    act(() => {
      window.dispatchEvent(new PopStateEvent("popstate", { state: {} }));
    });
    expect(container.firstElementChild?.getAttribute("data-open")).toBe("false");
    expect(onClosed).toHaveBeenCalledTimes(1);
    expect(backSpy).not.toHaveBeenCalled();
  });

  it("微信内冷启动核验会员态期间显示同步中感知态，不误闪免费登录文案，且整页批改角标为 Beta", () => {
    render(
      <LearningChat
        {...baseChatProps}
        ready
        onOpenSheetCheck={vi.fn()}
        payAccount={{
          abVariant: "pay",
          isWechat: true,
          loading: true,
          authenticated: false,
          entitlement: null,
          onOpenAccount: vi.fn(),
          onOpenPaywall: vi.fn(),
          onOpenWechatGuide: vi.fn(),
          onStartLogin: vi.fn(),
        }}
      />,
    );

    expect(screen.getByText("同步中…")).not.toBeNull();
    expect(screen.getByText("正在同步微信会员状态…")).not.toBeNull();
    expect(screen.queryByText("登录享 7 天 VIP 试用")).toBeNull();
    expect(screen.getByText("Beta")).not.toBeNull();
  });
});
