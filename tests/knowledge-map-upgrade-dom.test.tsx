// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import type { Edge, Node, ReactFlowInstance, ReactFlowProps } from "@xyflow/react";

import {
  buildKnowledgeLearningPath,
  collectWeakKnowledgeNodes,
  parseKnowledgeMap,
  resolveStuckNodeIds,
  type MapConcept,
  type ProblemKnowledgeMap,
} from "@/lib/learning/knowledge-map";
import { knowledgeMapEdges } from "@/components/knowledge-map-edges";

type TestNode = Node<{
  concept: MapConcept;
  root: boolean;
  expanded: boolean;
  childCount: number;
  dimmed: boolean;
  mastery?: "unseen" | "mastered" | "weak";
  stuck?: boolean;
  dragLocked?: boolean;
  pending?: boolean;
  stopped?: boolean;
  toggle: (id: string) => void;
}, "concept">;

const exportMocks = vi.hoisted(() => ({
  toBlob: vi.fn(),
  download: vi.fn(),
  revoke: vi.fn(),
  setViewport: vi.fn().mockResolvedValue(true),
}));

let latestFlowProps: ReactFlowProps<TestNode> | undefined;

vi.mock("html-to-image", () => ({ toBlob: exportMocks.toBlob }));
vi.mock("@xyflow/react", async () => {
  const React = await import("react");
  const flowApi = {
    getZoom: () => 1,
    getViewport: () => ({ x: 0, y: 0, zoom: 1 }),
    getNodes: () => [{ id: "core", position: { x: 0, y: 0 }, measured: { width: 194, height: 148 } }],
    zoomIn: vi.fn(),
    zoomOut: vi.fn(),
    setViewport: exportMocks.setViewport,
  };
  return {
    Background: () => <i data-testid="background" />,
    BaseEdge: () => null,
    EdgeLabelRenderer: ({ children }: { children: ReactNode }) => <div>{children}</div>,
    getSmoothStepPath: () => ["M0,0", 0, 0] as const,
    Handle: () => null,
    MarkerType: { ArrowClosed: "arrowclosed" },
    Position: { Top: "top", Bottom: "bottom" },
    applyNodeChanges: (_changes: unknown, nodes: unknown) => nodes,
    useNodesInitialized: () => true,
    useReactFlow: () => flowApi,
    ReactFlow: ({ nodes, edges, nodeTypes, onNodeClick, onInit, children, ...props }: ReactFlowProps<TestNode>) => {
      if (props.id !== "knowledge-map-export") {
        latestFlowProps = { nodes, edges, onNodeClick, ...props };
      }
      const initRef = React.useRef(onInit);
      React.useEffect(() => {
        initRef.current?.(flowApi as unknown as ReactFlowInstance<TestNode>);
      }, []);
      return (
        <div data-testid={props.id === "knowledge-map-export" ? "export-flow" : "live-flow"}>
          {nodes?.map(node => {
            const NodeComp = nodeTypes?.concept;
            return (
              <div
                key={node.id}
                role="button"
                data-id={node.id}
                data-draggable={String(node.draggable)}
                className="react-flow__node"
                onClick={event => onNodeClick?.(event, node)}
              >
                {NodeComp ? (
                  <NodeComp
                    id={node.id}
                    data={node.data}
                    selected={node.selected === true}
                    type="concept"
                    dragging={false}
                    zIndex={0}
                    isConnectable={false}
                    draggable={Boolean(node.draggable)}
                    selectable
                    deletable={false}
                    positionAbsoluteX={node.position.x}
                    positionAbsoluteY={node.position.y}
                  />
                ) : null}
              </div>
            );
          })}
          {children}
        </div>
      );
    },
  };
});
vi.mock("@/components/lazy-rich-learning-text", () => ({
  RichLearningText: ({ text }: { text: string }) => <span>{text}</span>,
}));

import { ProblemKnowledgeMapPage } from "@/components/problem-knowledge-map";
import { KnowledgeMapExport } from "@/components/knowledge-map-export";
import { readSavedWeakConcepts } from "@/components/use-knowledge-map";
import { knowledgeMapNodeTypes } from "@/components/knowledge-map-node";

const threeLayerMap: ProblemKnowledgeMap = {
  version: 1,
  overviewOnly: true,
  rootId: "core",
  nodes: [
    { id: "core", title: "一元二次方程求根", summary: "", application: "", evidence: "已知方程有两个不等实根" },
    {
      id: "delta",
      title: "根的判别式",
      summary: "",
      application: "",
      evidence: "有两个不等实根",
      isStuckPoint: true,
      stuckReason: "学生作答漏掉了判别式大于 0 的条件",
    },
    { id: "ineq", title: "一元一次不等式", summary: "", application: "", evidence: "" },
  ],
  edges: [
    { from: "core", to: "delta", kind: "prerequisite", reason: "先用判别式确定参数范围。" },
    { from: "delta", to: "ineq", kind: "application", reason: "化简判别式后会得到关于参数的不等式。" },
  ],
};

const session = {
  requestId: "req-upgrade-1",
  problem: {
    text: "已知方程有两个不等实根，求参数范围。",
    childWork: "我直接令 Δ = 0 算了",
    subject: "math",
    gradeBand: "junior",
    visualContext: { summary: "", facts: [] },
  },
  nodes: [],
};

const frame = (event: string, data: unknown) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
const mapStreamResponse = (map: ProblemKnowledgeMap) => {
  const plan = {
    rootId: map.rootId,
    nodes: map.nodes.map(n => ({ id: n.id, parents: map.edges.filter(e => e.to === n.id).map(e => e.from) })),
  };
  return new Response(
    frame("map.plan", { type: "plan", plan }) +
      map.nodes
        .map(node => frame("map.node", { type: "node", node, edges: map.edges.filter(e => e.to === node.id) }))
        .join("") +
      frame("complete", { total: map.nodes.length }),
    { headers: { "Content-Type": "text/event-stream" } },
  );
};

describe("知识图谱 P0/P1 纯逻辑与数据契约", () => {
  it("保留合法卡点字段，不因可选卡点文案损坏而破坏整张图谱", () => {
    const parsed = parseKnowledgeMap(
      {
        ...threeLayerMap,
        nodes: threeLayerMap.nodes.map(n =>
          n.id === "delta" ? { ...n, stuckReason: "损坏公式 $x" } : n,
        ),
      },
      session.problem.text,
    );
    const delta = parsed.nodes.find(n => n.id === "delta");
    expect(delta?.isStuckPoint).toBe(true);
    expect(delta?.stuckReason).toBeUndefined();
  });

  it("无学生作答和无诊断卡点时不虚构卡点；有阻塞诊断节点时精准识别", () => {
    const plainMap: ProblemKnowledgeMap = {
      ...threeLayerMap,
      nodes: threeLayerMap.nodes.map(node => ({
        ...node,
        isStuckPoint: undefined,
        stuckReason: undefined,
      })),
    };
    expect([...resolveStuckNodeIds(plainMap, { problem: { ...session.problem, childWork: "" }, nodes: [] } as never)]).toEqual([]);
    const inferred = resolveStuckNodeIds(plainMap, {
      problem: session.problem,
      nodes: [{ kind: "concept", title: "根的判别式", state: "unknown" }],
    } as never);
    expect([...inferred]).toEqual(["delta"]);
  });

  it("闯关路径按从底层基础到本题核心顺序分层，并挂接上层因果说明", () => {
    const stages = buildKnowledgeLearningPath(threeLayerMap);
    expect(stages.map(s => ({ step: s.stepNumber, isCore: s.isCore, ids: s.nodes.map(n => n.id) }))).toEqual([
      { step: 1, isCore: false, ids: ["ineq"] },
      { step: 2, isCore: false, ids: ["delta"] },
      { step: 3, isCore: true, ids: ["core"] },
    ]);
    expect(stages[1].supportsByNodeId.delta[0].parentTitle).toBe("一元二次方程求根");
  });

  it("连线去噪模式默认隐藏重复的“需要先理解”标签，选中后高亮并展示", () => {
    const idle: Edge[] = knowledgeMapEdges(threeLayerMap.edges, null, t => t, { compactLabels: true });
    expect(idle.find(e => e.id === "core:delta")?.label).toBeUndefined();
    expect(idle.find(e => e.id === "delta:ineq")?.label).toBe("结合使用");

    const focused: Edge[] = knowledgeMapEdges(threeLayerMap.edges, "delta", t => t, { compactLabels: true });
    expect(focused.find(e => e.id === "core:delta")?.label).toBe("需要先理解");
  });

  it("薄弱点提取契约排除已过关节点，且与题目标识强绑定不串题", () => {
    expect(collectWeakKnowledgeNodes(threeLayerMap, {}).map(item => item.id)).toEqual(["delta"]);
    expect(collectWeakKnowledgeNodes(threeLayerMap, { delta: "mastered", ineq: "weak" }).map(item => item.id)).toEqual(["ineq"]);

    localStorage.clear();
    const idStr = JSON.stringify(session.problem);
    localStorage.setItem("problem-knowledge-map-v2:req-upgrade-1", JSON.stringify({ identity: idStr, map: threeLayerMap }));
    localStorage.setItem("problem-knowledge-mastery-v1:req-upgrade-1", JSON.stringify({ identity: idStr, mastery: { ineq: "weak" } }));
    expect(readSavedWeakConcepts("req-upgrade-1", idStr).map(i => i.id)).toEqual(["delta", "ineq"]);
    expect(readSavedWeakConcepts("req-upgrade-1", '{"text":"另一道题"}')).toEqual([]);
  });
});

describe("知识图谱 P0/P1 交互体验（移动端减负 / 闯关路径 / 点亮过关 / 反向细讲 / 微信导出）", () => {
  const originalWidth = window.innerWidth;
  const originalUserAgent = navigator.userAgent;

  beforeEach(() => {
    latestFlowProps = undefined;
    localStorage.clear();
    vi.clearAllMocks();
    vi.stubGlobal("fetch", vi.fn());
    Object.defineProperty(HTMLDialogElement.prototype, "showModal", { configurable: true, value: vi.fn(function (this: HTMLDialogElement) { this.open = true; }) });
    Object.defineProperty(HTMLDialogElement.prototype, "close", { configurable: true, value: vi.fn(function (this: HTMLDialogElement) { this.open = false; }) });
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    Object.defineProperty(window, "innerWidth", { configurable: true, value: originalWidth });
    Object.defineProperty(navigator, "userAgent", { configurable: true, value: originalUserAgent });
    vi.useRealTimers();
  });

  it("移动端触控窄屏默认锁定节点拖拽并隐藏 React Flow 水印，支持一键切换闯关路径", async () => {
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 390 });
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      value: (query: string) => ({ matches: query.includes("coarse") || query.includes("reduced-motion"), addEventListener: vi.fn(), removeEventListener: vi.fn() }),
    });
    vi.mocked(fetch).mockResolvedValueOnce(mapStreamResponse(threeLayerMap));

    render(<ProblemKnowledgeMapPage session={session as never} stateToken="tok" onClose={vi.fn()} />);
    await screen.findByText("根的判别式");

    expect(latestFlowProps?.proOptions).toEqual({ hideAttribution: true });
    expect(latestFlowProps?.nodes?.every(n => n.draggable === false)).toBe(true);
    expect(screen.getByText("点卡片看详解 · 拖空白移动 · 双指缩放")).not.toBeNull();
    expect(screen.getByText("本题卡点")).not.toBeNull();

    // Switch to learning-path view
    fireEvent.click(screen.getByRole("button", { name: "闯关路径" }));
    expect(screen.getByLabelText("闯关路径视图")).not.toBeNull();
    expect(screen.getByText("第 1 关 · 先打牢底层基础")).not.toBeNull();
    expect(screen.getByText("最终关 · 攻克本题核心")).not.toBeNull();
    expect(screen.getByText("学生作答漏掉了判别式大于 0 的条件")).not.toBeNull();
  });

  it("小练习答对自动点亮已过关、支持手动标记薄弱，并能一键回主对话细讲", async () => {
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 1024 });
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      value: () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }),
    });
    const onClose = vi.fn();
    const onAskConcept = vi.fn();

    vi.mocked(fetch)
      .mockResolvedValueOnce(mapStreamResponse(threeLayerMap))
      .mockResolvedValueOnce(
        new Response(frame("complete", { detail: { summary: "判别式用来判断根的个数。", application: "本题需令判别式大于 0。" } }), {
          headers: { "Content-Type": "text/event-stream" },
        }),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            practice: {
              question: "方程有两个不等实根时，判别式应满足什么？",
              options: ["大于 0", "等于 0", "小于 0"],
              correctIndex: 0,
              explanation: "有两个不等实根需要判别式大于 0。",
              connection: "回到原题即可列出不等式。",
            },
          }),
          { headers: { "Content-Type": "application/json" } },
        ),
      );

    render(
      <ProblemKnowledgeMapPage
        session={session as never}
        stateToken="tok"
        onClose={onClose}
        onAskConcept={onAskConcept}
      />,
    );
    await screen.findByText("根的判别式");

    // Open stuck concept detail sheet
    fireEvent.click(screen.getByText("根的判别式"));
    await screen.findByText("判别式用来判断根的个数。");
    expect(screen.getByText("学生作答漏掉了判别式大于 0 的条件")).not.toBeNull();

    // Complete node practice correctly -> auto-mastered!
    fireEvent.click(await screen.findByRole("button", { name: /练一道/ }));
    await screen.findByText("方程有两个不等实根时，判别式应满足什么？");
    fireEvent.click(screen.getByLabelText(/大于 0/));
    fireEvent.click(screen.getByRole("button", { name: "核对思路" }));

    await waitFor(() => {
      expect(screen.getByRole("button", { name: "✓ 已过关" }).getAttribute("aria-pressed")).toBe("true");
      expect(document.querySelector('[data-id="delta"] [data-mastery="mastered"]')).not.toBeNull();
    });
    // Mastery persisted and cleared from weak concepts list
    expect(readSavedWeakConcepts("req-upgrade-1", JSON.stringify(session.problem))).toEqual([]);

    // Manual toggle to weak
    fireEvent.click(screen.getByRole("button", { name: /标为薄弱/ }));
    expect(readSavedWeakConcepts("req-upgrade-1", JSON.stringify(session.problem)).map(item => item.id)).toEqual(["delta"]);

    // Ask back to main chat closes modal and sends concept
    fireEvent.click(screen.getByRole("button", { name: /不太懂这个点，让小逗号细讲/ }));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onAskConcept).toHaveBeenCalledWith(expect.objectContaining({ id: "delta", title: "根的判别式" }));
  });

  it("微信内置浏览器导出复习卡时弹出长按保存预览，不依赖失效的自动下载", async () => {
    vi.useFakeTimers();
    Object.defineProperty(navigator, "userAgent", {
      configurable: true,
      value: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) MicroMessenger/8.0.49",
    });
    Object.defineProperty(document, "fonts", { configurable: true, value: { ready: Promise.resolve() } });
    vi.stubGlobal("requestAnimationFrame", (cb: () => void) => setTimeout(cb, 1));
    vi.stubGlobal("cancelAnimationFrame", clearTimeout);
    vi.stubGlobal("URL", { createObjectURL: vi.fn(() => "blob:wechat-card"), revokeObjectURL: exportMocks.revoke });
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(exportMocks.download);
    exportMocks.toBlob.mockResolvedValueOnce(new Blob(["png"], { type: "image/png" }));

    render(
      <KnowledgeMapExport
        map={threeLayerMap}
        positions={{ core: { x: 0, y: 0 }, delta: { x: 0, y: 200 }, ineq: { x: 0, y: 400 } }}
        complete
        nodeTypes={knowledgeMapNodeTypes}
        problemText={session.problem.text}
        mastery={{ core: "mastered" }}
        stuckIds={new Set(["delta"])}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "导出图片" }));
    await act(async () => { await vi.advanceTimersByTimeAsync(20); });

    // Review card contains problem excerpt, focus review tip, and WeChat long-press preview
    expect(exportMocks.toBlob.mock.calls[0][0].textContent).toContain("原题摘要");
    expect(exportMocks.toBlob.mock.calls[0][0].textContent).toContain("重点回顾：根的判别式");
    expect(exportMocks.toBlob.mock.calls[0][0].textContent).toContain("fudaozuoye.com");
    expect(exportMocks.download).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog", { name: "知识图谱复习卡预览" })).not.toBeNull();
    expect(screen.getByText(/微信内长按下方图片/)).not.toBeNull();
  });
});
