// @vitest-environment jsdom
import { describe, expect, it, vi, beforeAll, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, cleanup } from "@testing-library/react";
import {
  extractCompletedPracticeQuestions,
  normalizePracticeSheetRequest,
  parsePracticeSheetResult,
  sanitizePracticeText,
} from "@/lib/learning/practice-sheet";
import { PracticeSheetModal } from "@/components/practice-sheet-modal";
import { buildA4PdfBlob } from "@/lib/browser/practice-sheet-export";

beforeAll(() => {
  if (typeof HTMLDialogElement !== "undefined") {
    HTMLDialogElement.prototype.showModal = function showModal() {
      this.setAttribute("open", "");
    };
    HTMLDialogElement.prototype.close = function close() {
      this.removeAttribute("open");
    };
  }
});

describe("practice-sheet domain parser & streaming extractor", () => {
  it("normalizes source items and clamps invalid fields cleanly", () => {
    const req = normalizePracticeSheetRequest({
      items: [
        { number: "(3)", questionText: "9 × 7 =", studentAnswer: "56", errorTag: "口诀混淆" },
        { questionText: "a" }, // too short, skipped
      ],
      subject: "math",
      gradeBand: "primary",
      difficulty: "step_up",
    });
    expect(req.items).toHaveLength(1);
    expect(req.difficulty).toBe("step_up");
    expect(req.subject).toBe("math");
  });

  it("incrementally extracts completed questions from a partial JSON stream", () => {
    const partial =
      '{"t":"巩固卷","qs":[{"tp":"口算","sn":"(3)","tg":"口诀混淆","q":"$8\\\\times 7=$","ln":1,"a":"56"},{"tp":"计算","q":"$25\\\\times(40+8)$"';
    const previews = extractCompletedPracticeQuestions(partial);
    expect(previews).toHaveLength(1);
    expect(previews[0].targetTag).toBe("口诀混淆");
    expect(previews[0].type).toBe("口算");
  });

  it("parses compact JSON payload into structured printable A4 PracticeSheetDocument", () => {
    const req = normalizePracticeSheetRequest({
      items: [{ number: "7", questionText: "25×(40+4)", errorTag: "漏乘 4" }],
      subject: "math",
      gradeBand: "primary",
    });
    const doc = parsePracticeSheetResult(
      {
        t: "四年级数学 · 错因巩固卷",
        min: 10,
        qs: [
          {
            tp: "简便计算",
            sn: "7",
            tg: "防漏乘",
            q: "用简便方法计算：$25 \\times (40 + 8)$",
            ln: 3,
            h: "括号里的两项都要分别乘 25。",
            a: "$1200$",
            sol: "$25 \\times 40 + 25 \\times 8 = 1200$。",
          },
        ],
      },
      req,
    );
    expect(doc.title).toBe("四年级数学 · 错因巩固卷");
    expect(doc.questions).toHaveLength(1);
    expect(doc.questions[0].answerLines).toBe(3);
    expect(doc.focusTags).toContain("防漏乘");
  });

  it("strips leaked HTML span tags inside math blanks without revealing hidden answers", () => {
    const leaked =
      '直接写出得数：$8 \\times 9 = (</span><span style="color:transparent">72</span>)$，$140 - 58 = (</span><span style="color:';
    const cleaned = sanitizePracticeText(leaked);
    expect(cleaned).not.toContain("<span");
    expect(cleaned).not.toContain("</span>");
    expect(cleaned).not.toContain("color:");
    expect(cleaned).not.toContain("72");
    expect(cleaned).toContain("8 \\times 9 = (\\quad\\quad)");
  });
});

describe("PracticeSheetModal full-screen drafting -> ready -> print & error isolation", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("streams live questions onto the drafting sheet and settles into printable A4 preview", async () => {
    const sseBody = [
      `event: phase\ndata: ${JSON.stringify({ key: "analyzing", label: "正在拆解错因…" })}\n\n`,
      `event: question.ready\ndata: ${JSON.stringify({ index: 1, type: "简便计算", targetTag: "防漏乘", stem: "计算：25×(40+8)", answerLines: 3 })}\n\n`,
      `event: result\ndata: ${JSON.stringify({
        title: "四年级数学 · 专属错因巩固卷",
        subtitle: "专攻「防漏乘」 · 共 1 题",
        subject: "math",
        gradeBand: "primary",
        difficulty: "same",
        estimatedMinutes: 8,
        focusTags: ["防漏乘"],
        warning: "",
        createdAt: "2026-12-02T10:00:00.000Z",
        questions: [
          {
            id: "pq-1",
            index: 1,
            type: "简便计算",
            sourceNumber: "7",
            targetTag: "防漏乘",
            stem: "计算：25×(40+8)",
            answerLines: 3,
            hint: "别忘了括号里的两项都要乘。",
            answer: "1200",
            solution: "25×40 + 25×8 = 1200。",
          },
        ],
      })}\n\n`,
      `event: complete\ndata: ${JSON.stringify({ provider: "doubao", modelId: "mock", mode: "demo" })}\n\n`,
    ].join("");

    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(sseBody, {
        status: 200,
        headers: { "Content-Type": "text/event-stream" },
      }),
    );

    const printSpy = vi.spyOn(window, "print").mockImplementation(() => {});

    render(
      <PracticeSheetModal
        sourceItems={[{ id: "s1", number: "7", questionText: "25×(40+4)", errorTag: "漏乘 4" }]}
        autoStart
        onClose={() => {}}
      />,
    );

    await waitFor(
      () => {
        expect(screen.getByRole("button", { name: /打印 \/ 保存 A4 PDF/ })).toBeTruthy();
      },
      { timeout: 4000 },
    );

    expect(screen.getByText("四年级数学 · 专属错因巩固卷")).toBeTruthy();
    fireEvent.click(screen.getByRole("tab", { name: "独立答案与解析" }));
    expect(screen.getByText(/别忘了括号里的两项都要乘/)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: /打印 \/ 保存 A4 PDF/ }));
    expect(printSpy).toHaveBeenCalledTimes(1);
  });

  it("isolates generation failure with explicit error state and local retry", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response("上游出卷模型繁忙，请稍后再试", { status: 503 }),
    );

    render(
      <PracticeSheetModal
        sourceItems={[{ id: "s1", number: "7", questionText: "25×(40+4)", errorTag: "漏乘 4" }]}
        autoStart
        onClose={() => {}}
      />,
    );

    await waitFor(() => {
      expect(screen.getByText("本次出卷未完成")).toBeTruthy();
    });
    expect(screen.getByText(/上游出卷模型繁忙/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "重新出卷" })).toBeTruthy();
  });

  it("pre-selects only focus items in confirmation stage and lets parents toggle items before drafting", () => {
    render(
      <PracticeSheetModal
        sourceItems={[
          { id: "w1", number: "1", questionText: "25 × 44 =", errorTag: "漏乘 4", status: "wrong" },
          { id: "c1", number: "2", questionText: "12 × 5 =", status: "correct" },
        ]}
        initialSelectedIds={["w1"]}
        autoStart={false}
        onClose={() => {}}
      />,
    );

    const wrongRow = screen.getByRole("button", { name: /第 1 题/ });
    const correctRow = screen.getByRole("button", { name: /第 2 题/ });
    expect(wrongRow.getAttribute("aria-pressed")).toBe("true");
    expect(correctRow.getAttribute("aria-pressed")).toBe("false");

    fireEvent.click(correctRow);
    expect(correctRow.getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByRole("button", { name: /基于 2 题生成/ })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "只选错题" }));
    expect(correctRow.getAttribute("aria-pressed")).toBe("false");
    expect(screen.getByRole("button", { name: /基于 1 题生成/ })).toBeTruthy();
  });

  it("builds a valid A4 PDF 1.4 blob from exported page images", async () => {
    // 1x1 JPEG data URL
    const tinyJpeg =
      "data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AVN//2Q==";
    const blob = await buildA4PdfBlob([
      { label: "第 1 页", pngDataUrl: tinyJpeg, jpegDataUrl: tinyJpeg, width: 720, height: 1000 },
    ]);
    expect(blob.type).toBe("application/pdf");
    const text = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result ?? ""));
      reader.onerror = () => reject(reader.error);
      reader.readAsBinaryString(blob);
    });
    expect(text.startsWith("%PDF-1.4")).toBe(true);
    expect(text).toContain("/MediaBox [0 0 595.28 841.89]");
    expect(text.trim().endsWith("%%EOF")).toBe(true);
  });
});
