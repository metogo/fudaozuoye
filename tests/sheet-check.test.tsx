// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resolveSheetCheckBetaEnabled } from "@/lib/browser/sheet-beta";
import { SheetCheckModal } from "@/components/sheet-check-modal";

vi.mock("@/components/lazy-rich-learning-text", () => ({
  RichLearningText: ({ text }: { text: string }) => <span>{text}</span>,
}));

const PNG_1X1 = Uint8Array.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
  0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4,
  0x89, 0x00, 0x00, 0x00, 0x0a, 0x49, 0x44, 0x41,
  0x54, 0x78, 0x9c, 0x63, 0x00, 0x01, 0x00, 0x00,
  0x05, 0x00, 0x01, 0x0d, 0x0a, 0x2d, 0xb4, 0x00,
  0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae,
  0x42, 0x60, 0x82,
]);

describe("整页检查内测 URL 门控 (sheet_beta)", () => {
  beforeEach(() => {
    sessionStorage.clear();
    window.history.replaceState({}, "", "/");
  });
  afterEach(() => {
    sessionStorage.clear();
    window.history.replaceState({}, "", "/");
  });

  it("默认对所有用户开启（无需 URL 参数）", () => {
    expect(resolveSheetCheckBetaEnabled()).toBe(true);
  });

  it("支持 ?sheet_beta=0 临时关闭并在同标签页保持，?sheet_beta=1 立即恢复", () => {
    window.history.replaceState({}, "", "/?sheet_beta=0");
    expect(resolveSheetCheckBetaEnabled()).toBe(false);
    window.history.replaceState({}, "", "/");
    expect(resolveSheetCheckBetaEnabled()).toBe(false);
    window.history.replaceState({}, "", "/?sheet_beta=1");
    expect(resolveSheetCheckBetaEnabled()).toBe(true);
    window.history.replaceState({}, "", "/");
    expect(resolveSheetCheckBetaEnabled()).toBe(true);
  });
});

describe("SheetCheckModal 交互、防配图虚构分流与失败局部重试", () => {
  beforeEach(() => {
    Object.defineProperty(HTMLDialogElement.prototype, "showModal", {
      configurable: true,
      value: function (this: HTMLDialogElement) { this.setAttribute("open", ""); },
    });
    Object.defineProperty(HTMLDialogElement.prototype, "close", {
      configurable: true,
      value: function (this: HTMLDialogElement) { this.removeAttribute("open"); },
    });
    vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:sheet-preview");
    vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("纯文字错题直达精讲，含配图题带原图去裁剪，错误状态支持保留原图重试", async () => {
    const ssePayload = [
      `event: phase\ndata: ${JSON.stringify({ key: "reading", label: "正在逐题核对…" })}\n\n`,
      `event: item.preview\ndata: ${JSON.stringify({ index: 0, number: "1", status: "wrong", studentAnswer: "11 厘米" })}\n\n`,
      `event: result\ndata: ${JSON.stringify({
        summary: "本页共核对 2 题：0 题答对，1 题需订正，1 题待核对。",
        subject: "math",
        gradeBand: "primary",
        pageQuality: "clear",
        truncated: false,
        warning: "",
        counts: { total: 2, correct: 0, wrong: 1, uncertain: 1, unanswered: 0 },
        items: [
          {
            id: "item-1",
            number: "1",
            questionText: "一个长方形长 8 厘米宽 3 厘米，求周长。",
            studentAnswer: "11 厘米",
            status: "wrong",
            expectedAnswer: "22 厘米",
            errorTag: "漏乘 2",
            reason: "漏乘 2",
            confidence: 0.95,
            requiresDiagram: false,
            anchor: { x: 48, y: 36 },
          },
          {
            id: "item-2",
            number: "2",
            questionText: "如图求阴影面积。",
            studentAnswer: "18",
            status: "uncertain",
            expectedAnswer: "",
            errorTag: "配图待复核",
            reason: "配图尺寸需放大核对",
            confidence: 0.65,
            requiresDiagram: true,
            anchor: { x: 52, y: 72 },
          },
        ],
      })}\n\n`,
      `event: complete\ndata: ${JSON.stringify({ provider: "doubao", modelId: "mock", mode: "demo", sheetFollowupToken: "sf1.demo.sig" })}\n\n`,
    ].join("");

    let calls = 0;
    vi.stubGlobal("fetch", vi.fn(async () => {
      calls += 1;
      if (calls === 1) return new Response("服务短暂波动", { status: 503 });
      const stream = new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode(ssePayload));
          controller.close();
        },
      });
      return new Response(stream, { status: 200, headers: { "Content-Type": "text/event-stream" } });
    }));

    class FakeImage {
      naturalWidth = 600;
      naturalHeight = 850;
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      set src(_v: string) { queueMicrotask(() => this.onload?.()); }
    }
    vi.stubGlobal("Image", FakeImage);

    let resolveTutor!: () => void;
    const onTutorText = vi.fn(() => new Promise<boolean>((resolve) => {
      resolveTutor = () => resolve(true);
    }));
    const onTutorDiagram = vi.fn();
    const onClose = vi.fn();
    const admitImage = vi.fn(async () => "pay1.test.ticket");

    render(
      <SheetCheckModal
        reasoningLevel="light"
        admitImage={admitImage}
        onTutorTextQuestion={onTutorText}
        onTutorDiagramQuestion={onTutorDiagram}
        onClose={onClose}
      />,
    );

    // Sample demo pill is integrated into the tactile paper preview on idle screen
    expect(screen.getByRole("button", { name: /试批这张样卷/ })).toBeTruthy();

    const file = new File([PNG_1X1], "homework.png", { type: "image/png" });
    fireEvent.change(screen.getByLabelText("从相册选择整页卷子"), { target: { files: [file] } });

    expect(await screen.findByText(/服务短暂波动/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "用原照片重试" }));

    expect(await screen.findByText("本页共核对 2 题：0 题答对，1 题需订正，1 题待核对。")).toBeTruthy();
    expect(screen.getAllByText(/漏乘 2/).length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText(/赠 1 题免费精讲/)).toBeTruthy();

    // Test red-pen annotated pin lightbox
    fireEvent.click(screen.getAllByRole("button", { name: "原卷定位" })[0]);
    expect(screen.getByRole("dialog", { name: "原卷红笔批注预览" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "关闭" }));

    // Test manual override to correct & undo
    fireEvent.click(screen.getAllByRole("button", { name: "标为其实对了" })[0]);
    expect(screen.getByText("本页共核对 2 题：1 题答对，0 题需订正，1 题待核对。")).toBeTruthy();
    fireEvent.click(screen.getByText(/家长已改判正确/));
    fireEvent.click(screen.getByRole("button", { name: "撤销改判" }));
    expect(screen.getByText("本页共核对 2 题：0 题答对，1 题需订正，1 题待核对。")).toBeTruthy();

    // Direct-to-lesson handoff carries complimentary followupToken and keeps modal open until parent commits
    fireEvent.click(screen.getByRole("button", { name: /让小逗号一步步讲这题/ }));
    expect(onTutorText).toHaveBeenCalledWith(
      "一个长方形长 8 厘米宽 3 厘米，求周长。",
      { itemId: "item-1", followupToken: "sf1.demo.sig" },
    );
    expect(onClose).not.toHaveBeenCalled();
    expect(await screen.findByText("正在进入小逗号精讲…")).toBeTruthy();
    resolveTutor();
    await waitFor(() => expect(screen.queryByText("正在进入小逗号精讲…")).toBeNull());

    fireEvent.click(screen.getByRole("button", { name: /圈出原题与配图精讲/ }));
    expect(onTutorDiagram).toHaveBeenCalledWith(file, "2", "item-2");
  });
});
