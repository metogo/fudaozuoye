// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ComponentProps } from "react";
import { ImageCropper } from "@/components/image-cropper";
import { LearningChat } from "@/components/learning-chat";
import type { ChatMessage, LearningSession } from "@/lib/learning/types";

const bridgeMocks = vi.hoisted(() => ({
  saveTutorProblemToNotebook: vi.fn(),
}));

vi.mock("@/lib/browser/sheet-notebook-bridge", () => ({
  saveTutorProblemToNotebook: bridgeMocks.saveTutorProblemToNotebook,
}));

vi.mock("@/components/lazy-rich-learning-text", () => ({
  RichLearningText: ({ text }: { text: string }) => <span>{text}</span>,
  preloadLearningText: vi.fn().mockResolvedValue(undefined),
}));

class MockFileReader {
  result: string | null = "data:image/png;base64,photo";
  onload: ((event: ProgressEvent<FileReader>) => void) | null = null;
  onerror: ((event: ProgressEvent<FileReader>) => void) | null = null;
  readAsDataURL() {
    this.onload?.({} as ProgressEvent<FileReader>);
  }
  abort() {}
}

const baseSession = {
  requestId: "req-photo-upgrade-1",
  createdAt: "2026-12-03T00:00:00Z",
  reasoningLevel: "light",
  problem: {
    subject: "math",
    gradeBand: "junior",
    text: "已知方程 x^2 - 4x + k = 0 有两个不相等的实数根，求 k 的取值范围。",
    childWork: "直接写了 k < 4，没写判别式大于 0",
    confidence: 0.95,
    userRevised: false,
  },
  nodes: [],
  flow: {
    stage: "core_explanation",
    activeGate: { id: "g1", kind: "understanding", title: "看懂第一步了吗", prompt: "判别式是什么？", options: [] },
    pathNodeIds: [],
    viewedSolution: false,
    suggestedQuestions: [],
  },
} as unknown as LearningSession;

const photoMsg: ChatMessage = {
  id: "u1",
  role: "user",
  kind: "user",
  text: "这道题我不会，想把它学懂。",
  imageUrl: "blob:uploaded-photo",
  imageAssetId: "asset-1",
  createdAt: "2026-12-03T00:00:00Z",
};

const lessonMsg: ChatMessage = {
  id: "a1",
  role: "assistant",
  kind: "assistant",
  text: "### 核心思路\n\n我们先看判别式 $\\Delta = b^2 - 4ac > 0$。",
  status: "complete",
  createdAt: "2026-12-03T00:00:02Z",
};

const baseProps: ComponentProps<typeof LearningChat> = {
  messages: [photoMsg, lessonMsg],
  session: baseSession,
  stateToken: "tok-1",
  reasoningLevels: [{ id: "light", label: "轻度", available: true }],
  reasoningLevel: "light",
  ready: true,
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

beforeEach(() => {
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal("FileReader", MockFileReader);
  HTMLElement.prototype.setPointerCapture = vi.fn();
  Element.prototype.scrollTo = vi.fn();
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    value: vi.fn(() => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() })),
  });
  bridgeMocks.saveTutorProblemToNotebook.mockResolvedValue({
    id: "nb-saved-1",
    alreadyExisted: false,
    syncedToCloud: true,
    weakCount: 1,
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("拍照解题页 P0/P1/P2 优化", () => {
  it("P0-1：裁切页支持四边中点手柄调整范围与重拍/换图", async () => {
    const onReplaceFile = vi.fn();
    render(
      <ImageCropper
        file={new File(["img"], "q.png", { type: "image/png" })}
        onConfirm={vi.fn()}
        onCancel={vi.fn()}
        onReplaceFile={onReplaceFile}
      />,
    );
    await screen.findByAltText("待裁剪的作业照片");

    const topEdge = screen.getByRole("button", { name: "拖动上边调整裁剪范围" });
    fireEvent.keyDown(topEdge, { key: "ArrowDown", shiftKey: true });
    expect(document.querySelector("[data-full-image]")?.getAttribute("data-full-image")).toBe("false");

    const replaceInput = screen.getByLabelText("重拍或更换照片") as HTMLInputElement;
    const nextFile = new File(["img2"], "q2.png", { type: "image/png" });
    fireEvent.change(replaceInput, { target: { files: [nextFile] } });
    expect(onReplaceFile).toHaveBeenCalledWith(nextFile);
  });

  it("P0-2 & P0-3：首讲等待期展示原图扫描缩略卡与取消入口；讲解中可从顶栏浮层随时对照原题", () => {
    const onNewProblem = vi.fn();
    const { rerender } = render(
      <LearningChat
        {...baseProps}
        session={null}
        messages={[photoMsg]}
        busy
        loadingLabel="正在读题"
        onNewProblem={onNewProblem}
      />,
    );

    expect(screen.getByAltText("已上传的原题照片")).not.toBeNull();
    expect(screen.getByText("识别题干与笔迹")).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "取消并换题" }));
    expect(onNewProblem).toHaveBeenCalledTimes(1);

    rerender(<LearningChat {...baseProps} />);
    fireEvent.click(screen.getByRole("button", { name: "对照原题" }));
    const overlay = screen.getByRole("dialog", { name: "对照原题" });
    expect(overlay).not.toBeNull();
    expect(overlay.textContent).toContain("已识别题干");
    fireEvent.click(screen.getByRole("button", { name: "关闭原题对照" }));
    expect(screen.queryByRole("dialog", { name: "对照原题" })).toBeNull();
  });

  it("P1-4/P1-5/P1-6：结题一键入错题本（失败可局部重试）、识图确认内嵌原图对照与重拍、顶栏学段微调讲法", async () => {
    const onQuestion = vi.fn();
    const completedSession = {
      ...baseSession,
      originalPassed: true,
      flow: { ...baseSession.flow, stage: "complete", activeGate: null },
    } as unknown as LearningSession;

    bridgeMocks.saveTutorProblemToNotebook.mockRejectedValueOnce(new Error("net"));
    const { rerender } = render(
      <LearningChat {...baseProps} session={completedSession} onQuestion={onQuestion} />,
    );

    // P1-6: Grade pacing menu
    fireEvent.click(screen.getByRole("button", { name: /模型识别为初中题/ }));
    fireEvent.click(screen.getByRole("menuitem", { name: /换更通俗的讲法/ }));
    expect(onQuestion).toHaveBeenCalledWith(expect.stringContaining("更通俗"));

    // P1-4: Save to notebook fails cleanly and retries locally
    fireEvent.click(screen.getByRole("button", { name: "一键收入错题本" }));
    expect(await screen.findByRole("button", { name: "收入错题本失败，点击重试" })).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "收入错题本失败，点击重试" }));
    expect(await screen.findByRole("button", { name: "已收入错题本 ✓" })).not.toBeNull();
    expect(screen.getByRole("link", { name: /去错题本/ })).not.toBeNull();

    // P1-5: RecognitionReview embeds original photo + retake button
    rerender(
      <LearningChat
        {...baseProps}
        reviewProblem={baseSession.problem}
      />,
    );
    expect(screen.getByAltText("待核对的原题照片")).not.toBeNull();
    expect(screen.getByLabelText("重新拍一张更清晰的照片")).not.toBeNull();
  });

  it("P2-7 & P2-8：有学生手写作答时展示诊断条；快捷追问随作答环节切换且始终走提问通道不误判答案", () => {
    const onQuestion = vi.fn();
    const onSend = vi.fn();
    const { rerender } = render(
      <LearningChat {...baseProps} onQuestion={onQuestion} onSend={onSend} />,
    );

    expect(screen.getByLabelText("已识别学生作答").textContent).toContain("直接写了 k < 4");
    fireEvent.click(screen.getByRole("button", { name: "举个生活里的例子" }));
    expect(onQuestion).toHaveBeenCalledWith("举个生活里的例子");
    expect(onSend).not.toHaveBeenCalled();

    // Switch to answerMode gate & empty childWork -> banner hidden, hint chip routes to onQuestion (not onSend!)
    const answerSession = {
      ...baseSession,
      problem: { ...baseSession.problem, childWork: "" },
      flow: {
        ...baseSession.flow,
        activeGate: { id: "g2", kind: "original_answer", title: "请作答", prompt: "k 的范围是？" },
      },
    } as unknown as LearningSession;
    rerender(<LearningChat {...baseProps} session={answerSession} onQuestion={onQuestion} onSend={onSend} />);
    expect(screen.queryByLabelText("已识别学生作答")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "给我一个小提示" }));
    expect(onQuestion).toHaveBeenCalledWith("给我一个小提示");
    expect(onSend).not.toHaveBeenCalled();
  });
});
