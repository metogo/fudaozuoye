// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useRef } from "react";
import { SelectionAsk } from "@/components/selection-ask";

function Harness({ disabled = false, onAsk = vi.fn() }: { disabled?: boolean; onAsk?: (text: string, range: Range) => void }) {
  const root = useRef<HTMLDivElement>(null);
  return <><div ref={root}>先读 <span>关键条件</span>，再列式。</div><SelectionAsk root={root} disabled={disabled} onAsk={onAsk}/></>;
}
function ParagraphHarness({ onAsk }: { onAsk: (text: string, range: Range) => void }) {
  const root = useRef<HTMLDivElement>(null);
  return <><div ref={root}><article className="chat-message"><div className="copyable-learning-text__prose"><p>先找条件，再列式。</p></div></article></div><SelectionAsk root={root} disabled={false} onAsk={onAsk}/></>;
}

function selectCondition() {
  const text = screen.getByText("关键条件").firstChild!;
  const range = document.createRange();
  range.setStart(text, 0); range.setEnd(text, text.textContent!.length);
  Object.defineProperty(range, "getClientRects", { value: () => [{ left: 100, top: 200, right: 160, bottom: 220, width: 60, height: 20 }] });
  window.getSelection()!.removeAllRanges(); window.getSelection()!.addRange(range);
  document.dispatchEvent(new Event("selectionchange"));
}

describe("选中文字后问一问", () => {
  afterEach(() => { cleanup(); window.getSelection()?.removeAllRanges(); vi.restoreAllMocks(); });

  it("轻点段落立即展示问一问浮层且不绘制重复自定义拖柄，点击问一问带入整段引用", () => {
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({ top: 80, bottom: 600 } as DOMRect);
    Object.defineProperty(Range.prototype, "getClientRects", { configurable: true, value: () => [{ left: 30, right: 300, top: 180, bottom: 240, width: 270, height: 60 }] });
    const ask = vi.fn(); render(<ParagraphHarness onAsk={ask}/>);
    const paragraph = screen.getByText("先找条件，再列式。");
    const down = new MouseEvent("pointerdown", { bubbles: true, button: 0 });
    fireEvent(paragraph, down); fireEvent.click(paragraph, { detail: 1 });
    expect(document.querySelector(".selection-ear")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "针对选中文字问一问" }));
    expect(ask).toHaveBeenCalledWith("先找条件，再列式。", expect.any(Range));
  });

  it("将当前可见选区与问一问入口关联起来，完全复用原生选区手柄", async () => {
    const ask = vi.fn();
    const rect = { left: 0, top: 0, right: 320, bottom: 400, width: 320, height: 400, x: 0, y: 0, toJSON: () => ({}) };
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(rect);
    render(<Harness onAsk={ask}/>);
    selectCondition();
    await screen.findByRole("button", { name: "针对选中文字问一问" });
    expect(document.querySelector(".selection-ear")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "针对选中文字问一问" }));
    expect(ask).toHaveBeenCalledWith("关键条件", expect.any(Range));
    expect(screen.queryByRole("button", { name: "针对选中文字问一问" })).toBeNull();
  });

  it("禁用状态、交互控件选区及 Escape 不会错误发起提问", async () => {
    const rect = { left: 0, top: 0, right: 320, bottom: 400, width: 320, height: 400, x: 0, y: 0, toJSON: () => ({}) };
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(rect);
    render(<Harness disabled/>);
    selectCondition();
    await new Promise((resolve) => setTimeout(resolve, 140));
    expect(screen.queryByRole("button", { name: "针对选中文字问一问" })).toBeNull();
    cleanup();
    render(<Harness/>);
    selectCondition();
    await screen.findByRole("button", { name: "针对选中文字问一问" });
    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("button", { name: "针对选中文字问一问" })).toBeNull());
    expect(window.getSelection()?.isCollapsed).toBe(true);
  });
  it("滚动立即清除浮层和选区，延迟更新不会让它重新出现", async () => {
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({ top: 0, bottom: 400 } as DOMRect);
    render(<Harness/>); selectCondition();
    await screen.findByRole("button", { name: "针对选中文字问一问" });
    fireEvent.scroll(screen.getByText("关键条件").parentElement!);
    expect(screen.queryByRole("button", { name: "针对选中文字问一问" })).toBeNull();
    expect(window.getSelection()?.isCollapsed).toBe(true);
    document.dispatchEvent(new Event("selectionchange"));
    await new Promise(resolve => setTimeout(resolve, 160));
    expect(screen.queryByRole("button", { name: "针对选中文字问一问" })).toBeNull();
  });
  it("点击时使用最新拖选而非延迟渲染的旧文字，清空选区后不误引用", async () => {
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({ top: 0, bottom: 400 } as DOMRect);
    const ask = vi.fn(); render(<Harness onAsk={ask}/>); selectCondition();
    const button = await screen.findByRole("button", { name: "针对选中文字问一问" });
    const range = window.getSelection()!.getRangeAt(0); range.setStart(range.startContainer, 2);
    fireEvent.click(button);
    expect(ask).toHaveBeenCalledWith("条件", expect.any(Range));
    expect(document.querySelector(".selection-ask-link")).toBeNull();
    selectCondition(); const next = await screen.findByRole("button", { name: "针对选中文字问一问" });
    window.getSelection()?.removeAllRanges(); fireEvent.click(next);
    expect(ask).toHaveBeenCalledTimes(1);
  });
});
