// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import {
  parseKnowledgeDetail,
  pickNextRecommendedConcept,
  type ProblemKnowledgeMap,
} from "@/lib/learning/knowledge-map";
import {
  aggregatePersonalWeakKnowledgeProfile,
  findConceptHistoryInProfile,
  type NotebookProfileSourceItem,
} from "@/lib/learning/weak-knowledge-profile";
import { KnowledgeMapDialog } from "@/components/problem-knowledge-map";
import type { LearningSession } from "@/lib/learning/types";

const bridgeMocks = vi.hoisted(() => ({
  readAllNotebookProfileItems: vi.fn(),
  saveTutorProblemToNotebook: vi.fn(),
}));

vi.mock("@/lib/browser/sheet-notebook-bridge", () => ({
  readAllNotebookProfileItems: bridgeMocks.readAllNotebookProfileItems,
  saveTutorProblemToNotebook: bridgeMocks.saveTutorProblemToNotebook,
}));

vi.mock("@/components/lazy-rich-learning-text", () => ({
  RichLearningText: ({ text }: { text: string }) => <span>{text}</span>,
}));

vi.mock("@xyflow/react", () => ({
  Background: () => null,
  Handle: () => null,
  MarkerType: { ArrowClosed: "arrowclosed" },
  Position: { Top: "top", Bottom: "bottom" },
  BaseEdge: () => null,
  EdgeLabelRenderer: ({ children }: { children?: ReactNode }) => <>{children}</>,
  getSmoothStepPath: () => ["M0 0", 0, 0],
  applyNodeChanges: (_changes: unknown, nodes: unknown) => nodes,
  useNodesInitialized: () => true,
  useReactFlow: () => ({ getNodes: () => [], setViewport: vi.fn() }),
  ReactFlow: ({
    nodes = [],
    onNodeClick,
  }: {
    nodes?: Array<{ id: string; data: { concept: { title: string } } }>;
    onNodeClick?: (e: unknown, node: unknown) => void;
  }) => (
    <div className="react-flow">
      {nodes.map((node) => (
        <button
          key={node.id}
          type="button"
          data-id={node.id}
          onClick={() => onNodeClick?.({}, node)}
        >
          {node.data.concept.title}
        </button>
      ))}
    </div>
  ),
}));

const session = {
  requestId: "req-detail-popup-1",
  createdAt: "2026-12-03T00:00:00Z",
  reasoningLevel: "light",
  problem: {
    subject: "math",
    gradeBand: "junior",
    text: "已知方程 x^2 - 4x + k = 0 有两个不相等的实数根，求 k 的取值范围。",
    childWork: "直接写了 k < 4 但没写判别式来源",
    confidence: 0.95,
    userRevised: false,
  },
  nodes: [],
  flow: {
    stage: "understanding",
    activeGate: { id: "g1", kind: "understanding", title: "理解检查", prompt: "看懂了吗" },
    pathNodeIds: [],
    viewedSolution: false,
    suggestedQuestions: [],
  },
} as unknown as LearningSession;

const threeNodeMap: ProblemKnowledgeMap = {
  version: 1,
  overviewOnly: true,
  rootId: "core",
  nodes: [
    {
      id: "core",
      title: "一元二次方程求根",
      summary: "",
      application: "",
      evidence: "方程 x^2 - 4x + k = 0 有两个不相等的实数根",
    },
    {
      id: "delta",
      title: "根的判别式",
      summary: "",
      application: "",
      evidence: "有两个不相等的实数根",
      isStuckPoint: true,
      stuckReason: "容易漏写判别式严格大于 0",
    },
    {
      id: "ineq",
      title: "一元一次不等式求解",
      summary: "",
      application: "",
      evidence: "",
    },
  ],
  edges: [
    { from: "core", to: "delta", kind: "prerequisite", reason: "先用判别式判断实根个数" },
    { from: "delta", to: "ineq", kind: "application", reason: "化简判别式后需要解一次不等式" },
  ],
};

function sse(detail: Record<string, unknown>) {
  return new Response(`event: complete\ndata: ${JSON.stringify({ detail })}\n\n`, {
    status: 200,
    headers: { "Content-Type": "text/event-stream" },
  });
}

beforeEach(() => {
  localStorage.clear();
  HTMLDialogElement.prototype.showModal = vi.fn(function (this: HTMLDialogElement) {
    this.setAttribute("open", "");
  });
  HTMLDialogElement.prototype.close = vi.fn(function (this: HTMLDialogElement) {
    this.removeAttribute("open");
  });
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    value: vi.fn(() => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() })),
  });
  bridgeMocks.readAllNotebookProfileItems.mockResolvedValue({ items: [], source: "empty" });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("节点详情弹窗 P0/P1/P2 纯逻辑契约", () => {
  it("parseKnowledgeDetail 保留合法易错提醒，坏公式易错提醒自动隔离丢弃而不破坏主讲解", () => {
    expect(
      parseKnowledgeDetail({
        summary: "判别式决定实数根个数。",
        application: "代入 a=1, b=-4, c=k。",
        commonMistake: "不要把严格大于 0 错写成大于等于 0。",
      }),
    ).toEqual({
      summary: "判别式决定实数根个数。",
      application: "代入 a=1, b=-4, c=k。",
      commonMistake: "不要把严格大于 0 错写成大于等于 0。",
    });

    expect(
      parseKnowledgeDetail({
        summary: "判别式决定实数根个数。",
        application: "代入 a=1, b=-4, c=k。",
        commonMistake: "损坏的公式 $x",
      }),
    ).toEqual({
      summary: "判别式决定实数根个数。",
      application: "代入 a=1, b=-4, c=k。",
    });
  });

  it("pickNextRecommendedConcept 优先推荐未过关卡点，其次薄弱与未学节点，全部过关返回 null", () => {
    const stuckIds = new Set(["delta"]);
    expect(pickNextRecommendedConcept(threeNodeMap, "core", {}, stuckIds)?.id).toBe("delta");
    expect(pickNextRecommendedConcept(threeNodeMap, "delta", { delta: "mastered" }, stuckIds)?.id).toBe("ineq");
    expect(
      pickNextRecommendedConcept(
        threeNodeMap,
        "core",
        { core: "mastered", delta: "mastered", ineq: "mastered" },
        stuckIds,
      ),
    ).toBeNull();
  });

  it("findConceptHistoryInProfile 精确命中历史薄弱概念且不误匹配过短片段", () => {
    const rows: NotebookProfileSourceItem[] = [
      {
        id: "nb-1",
        date: Date.now(),
        q: "已知方程有两个不等实根，求 m",
        subject: "math",
        isCorrected: false,
        mistakeCount: 3,
        lesson: {
          knowledge: {
            concepts: [{ title: "根的判别式", isStuckPoint: true, mastery: "weak" }],
          },
        },
      },
    ];
    const profile = aggregatePersonalWeakKnowledgeProfile(rows);
    expect(findConceptHistoryInProfile(profile, "根的判别式")?.questionCount).toBe(1);
    expect(findConceptHistoryInProfile(profile, "式")).toBeNull();
  });
});

describe("节点详情弹窗 P0/P1/P2 交互体验", () => {
  it("支持前置原题条件、独立易错提醒、节点内漫游与面包屑返回、1 题秒测过关跳下一节点、以及历史薄弱档案联动", async () => {
    bridgeMocks.readAllNotebookProfileItems.mockResolvedValue({
      source: "cloud",
      items: [
        {
          id: "nb-hist-1",
          date: Date.now(),
          q: "方程 x^2 - 2x + m = 0 有两个不等实根，求 m",
          subject: "math",
          isCorrected: false,
          mistakeCount: 2,
          lesson: {
            knowledge: {
              concepts: [{ title: "根的判别式", isStuckPoint: true, mastery: "weak" }],
            },
          },
        },
      ] satisfies NotebookProfileSourceItem[],
    });

    vi.stubGlobal(
      "fetch",
      vi.fn((url: string, init?: RequestInit) => {
        if (String(url).includes("/learning/node-practice")) {
          return Promise.resolve(
            new Response(
              JSON.stringify({
                practice: {
                  question: "方程有两个不等实根时，判别式应满足什么？",
                  options: ["大于 0", "等于 0", "小于 0"],
                  correctIndex: 0,
                  explanation: "两个不等实根对应判别式严格大于 0。",
                  connection: "回到原题即可写出 16 - 4k > 0。",
                },
              }),
              { status: 200, headers: { "Content-Type": "application/json" } },
            ),
          );
        }
        const body = init?.body ? JSON.parse(String(init.body)) : {};
        if (body.nodeId === "delta") {
          return Promise.resolve(
            sse({
              summary: "判别式 Δ = b^2 - 4ac 用于判断根的个数。",
              application: "把本题系数代入得到 16 - 4k > 0。",
              commonMistake: "别漏掉“不相等”要求严格大于 0，不能取等号。",
            }),
          );
        }
        return Promise.resolve(
          sse({
            summary: "这是前置知识点说明。",
            application: "在本题里用来化简最终范围。",
          }),
        );
      }),
    );

    const onOpenWeakMap = vi.fn();
    const onClose = vi.fn();
    const masteryState: Record<string, "unseen" | "mastered" | "weak"> = {};

    const generation = {
      map: threeNodeMap,
      root: threeNodeMap.nodes[0],
      plan: null,
      positions: {},
      expanded: ["core", "delta", "ineq"],
      viewport: undefined,
      saved: true,
      complete: true,
      error: "",
      storageNotice: "",
      attempt: 0,
      mastery: masteryState,
      stuckIds: new Set(["delta"]),
      weakConcepts: [],
      setConceptMastery: vi.fn((id: string, next: "unseen" | "mastered" | "weak") => {
        masteryState[id] = next;
      }),
      retry: vi.fn(),
      save: vi.fn(),
      snapshot: { key: "k-popup-1", session, stateToken: "tok" },
    };

    render(
      <KnowledgeMapDialog
        generation={generation as never}
        initialFocus={{ id: "delta", title: "根的判别式" }}
        onClose={onClose}
        onOpenWeakMap={onOpenWeakMap}
        onAskConcept={vi.fn()}
      />,
    );

    // P1: Pitfall tip + P0: Inline evidence inside 本题怎么用 region
    expect(await screen.findByText("别漏掉“不相等”要求严格大于 0，不能取等号。")).not.toBeNull();
    const appRegion = screen.getByRole("region", { name: "本题怎么用" });
    expect(appRegion.textContent).toContain("对应本题条件");
    expect(appRegion.textContent).toContain("有两个不相等的实数根");

    // P2: Historical weak badge appears from Mistake Book and opens WeakKnowledgeMapModal
    expect(await screen.findByText("错题本历史档案")).not.toBeNull();
    expect(screen.getByText(/已关联 1 道错题/)).not.toBeNull();

    // P0: Roam directly to linked concept inside the sheet and return via breadcrumb
    fireEvent.click(screen.getByRole("button", { name: /先看前置.*一元一次不等式求解/ }));
    expect(await screen.findByRole("heading", { name: "一元一次不等式求解" })).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /返回：根的判别式/ }));
    expect(await screen.findByRole("heading", { name: "根的判别式" })).not.toBeNull();

    // P1: Switch to "1 题秒测" tab -> auto-generates practice -> correct answer shows next-concept CTA
    fireEvent.click(screen.getByRole("tab", { name: /1 题秒测/ }));
    expect(await screen.findByText("方程有两个不等实根时，判别式应满足什么？")).not.toBeNull();
    fireEvent.click(screen.getByLabelText(/大于 0/));
    fireEvent.click(screen.getByRole("button", { name: "核对思路" }));
    expect(await screen.findByText(/已自动点亮「根的判别式」过关/)).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /继续攻克下一个：一元一次不等式求解/ }));
    expect(await screen.findByRole("heading", { name: "一元一次不等式求解" })).not.toBeNull();

    // Go back and click P2 history linkage button
    fireEvent.click(screen.getByRole("button", { name: /返回：根的判别式/ }));
    fireEvent.click(await screen.findByRole("button", { name: /专攻此考点/ }));
    await waitFor(() => {
      expect(onClose).toHaveBeenCalledTimes(1);
      expect(onOpenWeakMap).toHaveBeenCalledWith("根的判别式");
    });
  });
});
