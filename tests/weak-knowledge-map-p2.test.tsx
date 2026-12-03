// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  aggregatePersonalWeakKnowledgeProfile,
  buildNotebookKnowledgeMeta,
  buildTargetedPracticeSheetSelection,
  sanitizeNotebookKnowledgeMeta,
  type NotebookProfileSourceItem,
} from "@/lib/learning/weak-knowledge-profile";
import { normalizePracticeSheetRequest, parsePracticeSheetResult } from "@/lib/learning/practice-sheet";
import { createNotebookStoreHandlers } from "@/lib/learning/http/notebook-store";
import type { ProblemKnowledgeMap } from "@/lib/learning/knowledge-map";
import { WeakKnowledgeMapModal } from "@/components/weak-knowledge-map-modal";

const NOW = Date.parse("2026-12-03T12:00:00Z");

const sampleNotebookItems: NotebookProfileSourceItem[] = [
  {
    id: "q-1",
    date: NOW - 2 * 86_400_000,
    q: "用简便方法计算：25 × (40 + 4)",
    child: "25 × 40 + 4 = 1004",
    teacher: "【乘法分配律】 括号里第二个数漏乘 25",
    subject: "数学",
    isCorrected: false,
    mistakeCount: 3,
    lesson: {
      hint: "易错点：乘法分配律",
      knowledge: {
        rootTitle: "整数简便运算",
        concepts: [
          { title: "乘法分配律", isStuckPoint: true, stuckReason: "括号里加数漏乘外因数", mastery: "weak", source: "both" },
          { title: "括号展开与分配", mastery: "weak", source: "marked_weak" },
        ],
        edges: [
          { from: "整数简便运算", to: "乘法分配律", kind: "prerequisite" },
          { from: "乘法分配律", to: "括号展开与分配", kind: "prerequisite" },
        ],
      },
    },
  },
  {
    id: "q-2",
    date: NOW - 4 * 86_400_000,
    q: "计算：1.25 × (8 + 0.8)",
    child: "1.25 × 8 + 0.8 = 10.8",
    teacher: "【乘法分配律】 小数乘法同样漏乘第二项",
    subject: "数学",
    isCorrected: false,
    mistakeCount: 2,
    lesson: {
      hint: "易错点：乘法分配律",
      knowledge: {
        rootTitle: "小数简便运算",
        concepts: [
          { title: "小数乘法分配", isStuckPoint: true, mastery: "weak", source: "both" },
          { title: "乘法分配律", isStuckPoint: true, mastery: "weak", source: "stuck" },
          { title: "括号展开与分配", mastery: "unseen", source: "concept" },
        ],
        edges: [
          { from: "小数乘法分配", to: "括号展开与分配", kind: "prerequisite" },
        ],
      },
    },
  },
  {
    id: "q-3",
    date: NOW - 20 * 86_400_000,
    q: "一块长方形菜地长 12 米宽 5 米，求周长。",
    child: "12 + 5 = 17",
    teacher: "【长方形周长】 忘记乘 2",
    subject: "数学",
    isCorrected: true,
    mistakeCount: 1,
    lesson: { hint: "易错点：长方形周长" },
  },
  {
    id: "q-4",
    date: NOW - 1 * 86_400_000,
    q: "已知路程 120 米，时间 20 秒，求速度。",
    child: "2400",
    teacher: "【速度公式】 把除法算成乘法",
    subject: "物理",
    isCorrected: false,
    mistakeCount: 2,
    lesson: { hint: "易错点：速度公式" },
  },
  {
    id: "q-untagged",
    date: NOW - 3 * 86_400_000,
    q: "一道没有标注任何知识点的历史错题。",
    child: "未作答",
    teacher: "请再审题",
    subject: "数学",
    isCorrected: false,
    mistakeCount: 1,
    lesson: { hint: "仔细读题" },
  },
];

describe("P2 个人高频薄弱知识图谱聚合与专项巩固卷契约", () => {
  it("跨题聚合薄弱知识点、识别共同前置根因，并对无标签老题诚实统计不虚构", () => {
    const profile = aggregatePersonalWeakKnowledgeProfile(sampleNotebookItems, { nowMs: NOW });
    expect(profile.totalQuestions).toBe(5);
    expect(profile.analyzedQuestions).toBe(4);
    expect(profile.untaggedQuestions).toBe(1);
    expect(profile.nodes[0].title).toBe("乘法分配律");
    expect(profile.nodes[0].questionCount).toBe(2);
    expect(profile.nodes[0].unresolvedCount).toBe(2);
    expect(profile.nodes[0].riskLevel).toBe("high");
    expect(profile.sharedFoundations[0]?.foundationTitle).toBe("括号展开与分配");
    expect(profile.sharedFoundations[0]?.supportedTitles).toEqual(expect.arrayContaining(["乘法分配律", "小数乘法分配"]));
  });

  it("支持按学科和时间窗口筛选，且生成专项巩固卷选单优先未订正题", () => {
    const math7d = aggregatePersonalWeakKnowledgeProfile(sampleNotebookItems, {
      subject: "math",
      days: 7,
      nowMs: NOW,
    });
    expect(math7d.nodes.some((n) => n.title === "速度公式")).toBe(false);
    expect(math7d.nodes.some((n) => n.title === "长方形周长")).toBe(false);

    const picked = buildTargetedPracticeSheetSelection(
      [math7d.nodes[0].key],
      math7d,
      sampleNotebookItems,
    );
    expect(picked.focusConcepts).toEqual(["乘法分配律"]);
    expect(picked.title).toContain("乘法分配律");
    expect(picked.items.map((i) => i.id)).toEqual(["q-1", "q-2"]);
  });

  it("buildNotebookKnowledgeMeta 与 sanitizeNotebookKnowledgeMeta 对合法和损坏载荷均安全容错", () => {
    const map: ProblemKnowledgeMap = {
      version: 1,
      overviewOnly: true,
      rootId: "core",
      nodes: [
        { id: "core", title: "一元二次方程", summary: "", application: "", evidence: "原题" },
        { id: "k1", title: "根的判别式", summary: "", application: "", evidence: "两个实根", isStuckPoint: true },
      ],
      edges: [{ from: "core", to: "k1", kind: "prerequisite", reason: "先判根" }],
    };
    const meta = buildNotebookKnowledgeMeta(map, { k1: "weak" });
    expect(meta?.rootTitle).toBe("一元二次方程");
    expect(meta?.concepts.find((c) => c.title === "根的判别式")?.source).toBe("both");
    expect(meta?.edges).toEqual([{ from: "一元二次方程", to: "根的判别式", kind: "prerequisite" }]);
    expect(sanitizeNotebookKnowledgeMeta({ concepts: "bad" })).toBeUndefined();
  });

  it("巩固卷协议保留 focusConcepts 并优先写入 focusTags", () => {
    const req = normalizePracticeSheetRequest({
      items: [{ questionText: "25 × (40 + 4)", errorTag: "漏乘" }],
      focusConcepts: ["乘法分配律", "括号展开与分配", "乘法分配律"],
      title: "专攻「乘法分配律」周末巩固卷",
    });
    expect(req.focusConcepts).toEqual(["乘法分配律", "括号展开与分配"]);
    const doc = parsePracticeSheetResult(
      { qs: [{ tp: "计算", tg: "乘法分配律", q: "$25 \\times (40 + 8)$", ln: 2, h: "分别乘", a: "1200", sol: "1200" }] },
      req,
    );
    expect(doc.title).toBe("专攻「乘法分配律」周末巩固卷");
    expect(doc.focusTags[0]).toBe("乘法分配律");
  });

  it("云端错题本接口持久化 lesson.knowledge 且对老记录完全向后兼容", async () => {
    const insertedRows: Record<string, unknown>[] = [];
    const handlers = createNotebookStoreHandlers({
      isConfigured: () => true,
      resolveSession: async () => ({
        sessionId: "s1",
        wxOpenid: "openid-1",
        abVariant: "pay",
        user: { id: "user-1", displayName: "测试", avatarUrl: null },
        entitlement: {
          isMember: true,
          isLifetime: false,
          membershipExpiresAt: null,
          freeQuotaTotal: 5,
          freeQuotaUsed: 0,
          freeQuotaRemaining: 5,
          packQuotaRemaining: 0,
          currentPlanCode: null,
          earlyBirdSeatNo: null,
        },
      }),
      insert: async (_table, rows) => {
        const list = Array.isArray(rows) ? rows : [rows];
        insertedRows.push(...list);
        return list as never;
      },
    });

    const req = new Request("https://fudaozuoye.com/api/notebook/items", {
      method: "POST",
      headers: { "Content-Type": "application/json", origin: "https://fudaozuoye.com" },
      body: JSON.stringify({
        item: {
          id: "tutor-abc123",
          date: NOW,
          q: "用简便方法计算 25×(40+4)",
          subject: "数学",
          lesson: {
            hint: "易错点：乘法分配律",
            steps: ["分别乘 25"],
            check: "再算一遍",
            provider: "doubao",
            modelId: "knowledge-map",
            knowledge: {
              rootTitle: "整数简便运算",
              concepts: [{ title: "乘法分配律", isStuckPoint: true, mastery: "weak", source: "both" }],
              edges: [{ from: "整数简便运算", to: "乘法分配律", kind: "prerequisite" }],
            },
          },
        },
      }),
    });
    const res = await handlers.upsertItems(req);
    expect(res.status).toBe(200);
    expect((insertedRows[0]?.lesson as { knowledge?: { rootTitle?: string } })?.knowledge?.rootTitle).toBe("整数简便运算");
  });
});

describe("WeakKnowledgeMapModal DOM 交互与故障隔离", () => {
  beforeEach(() => {
    Object.defineProperty(HTMLDialogElement.prototype, "showModal", { configurable: true, value: vi.fn(function (this: HTMLDialogElement) { this.open = true; }) });
    Object.defineProperty(HTMLDialogElement.prototype, "close", { configurable: true, value: vi.fn(function (this: HTMLDialogElement) { this.open = false; }) });
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("渲染高频薄弱节点与共同根因，支持切换难度并一键触发专项巩固卷", async () => {
    const onClose = vi.fn();
    const onLaunch = vi.fn();
    render(
      <WeakKnowledgeMapModal
        onClose={onClose}
        onLaunchPracticeSheet={onLaunch}
        loadItems={async () => ({ items: sampleNotebookItems, source: "cloud" })}
      />,
    );

    await screen.findByText("乘法分配律");
    expect(screen.getByText(/跨题根因洞察/)).not.toBeNull();
    expect(screen.getByText(/另有 1 道历史错题未含知识标签/)).not.toBeNull();

    // Switch difficulty to step_up and launch targeted practice sheet
    fireEvent.click(screen.getByRole("radio", { name: "进阶提优" }));
    fireEvent.click(screen.getByRole("button", { name: /一键生成周末巩固卷/ }));

    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onLaunch).toHaveBeenCalledWith(
      expect.objectContaining({
        difficulty: "step_up",
        focusConcepts: ["乘法分配律"],
        subject: "math",
      }),
    );
    expect(onLaunch.mock.calls[0][0].items.map((i: { id: string }) => i.id)).toEqual(["q-1", "q-2"]);
  });

  it("加载失败时明确提示并支持局部重试，不锁死界面", async () => {
    const loader = vi
      .fn()
      .mockRejectedValueOnce(new Error("network"))
      .mockResolvedValueOnce({ items: sampleNotebookItems, source: "local" as const });

    render(
      <WeakKnowledgeMapModal
        onClose={vi.fn()}
        onLaunchPracticeSheet={vi.fn()}
        loadItems={loader}
      />,
    );

    expect(await screen.findByRole("alert")).toHaveProperty("textContent", expect.stringContaining("暂时无法读取错题本数据"));
    fireEvent.click(screen.getByRole("button", { name: "重试加载" }));
    await waitFor(() => expect(screen.getByText("乘法分配律")).not.toBeNull());
    expect(loader).toHaveBeenCalledTimes(2);
  });

  it("错题本为空时展示清晰引导空态，不虚构任何薄弱点", async () => {
    render(
      <WeakKnowledgeMapModal
        onClose={vi.fn()}
        onLaunchPracticeSheet={vi.fn()}
        loadItems={async () => ({ items: [], source: "empty" })}
      />,
    );
    expect(await screen.findByText("错题本里还没有记录")).not.toBeNull();
    expect(screen.queryByRole("button", { name: /一键生成周末巩固卷/ })).toBeNull();
  });
});
