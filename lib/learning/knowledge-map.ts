import type { LearningSession } from "./types";
import { MAX_EVIDENCE_LENGTH } from "./evidence-segments";
import { assertFormulaIntegrity, damagedProblemFormulaMessage } from "./formula-integrity";
import { assertBalancedLearningMarkup } from "./presentation";

export interface MapConcept {
  id: string;
  title: string;
  summary: string;
  application: string;
  evidence: string;
  /** Optional model-identified stuck point backed by childWork / diagnostic context. */
  isStuckPoint?: boolean;
  /** Concise explanation (<=80 chars) of why this concept may be the student's stuck point. */
  stuckReason?: string;
}
export type ConceptMastery = "unseen" | "mastered" | "weak";
export type ConceptMasteryMap = Record<string, ConceptMastery>;

/**
 * Structured weak-concept contract reserved for P2 cross-problem notebook aggregation
 * and targeted weekend practice-sheet generation.
 */
export interface WeakKnowledgeConcept {
  id: string;
  title: string;
  evidence: string;
  isStuckPoint: boolean;
  stuckReason?: string;
  mastery: ConceptMastery;
  source: "stuck" | "marked_weak" | "both";
}

export interface KnowledgePathStage {
  stepNumber: number;
  rank: number;
  isCore: boolean;
  nodes: MapConcept[];
  /** For each node id in this stage, short reasons explaining how it supports upper concepts. */
  supportsByNodeId: Record<string, Array<{ parentId: string; parentTitle: string; kind: MapRelation["kind"]; reason: string }>>;
}
export interface MapRelation {
  from: string;
  to: string;
  kind: "prerequisite" | "application";
  reason: string;
}
export interface ProblemKnowledgeMap {
  version: 1;
  overviewOnly?: boolean;
  rootId: string;
  nodes: MapConcept[];
  edges: MapRelation[];
}
export type MapPoint = { x: number; y: number };
export interface KnowledgeDetail {
  summary: string;
  application: string;
  /** Optional concise pitfall reminder (<=100 chars) when clearly grounded in the problem/concept. */
  commonMistake?: string;
}
export function parseKnowledgeDetail(value: unknown): KnowledgeDetail {
  const detail = record(value);
  const parsed: KnowledgeDetail = { summary: clean(detail.summary, 700), application: clean(detail.application, 700) };
  assertBalancedLearningMarkup(parsed.summary, "知识说明");
  assertBalancedLearningMarkup(parsed.application, "本题怎么用");
  if (typeof detail.commonMistake === "string" && detail.commonMistake.trim()) {
    const trimmed = detail.commonMistake.trim().slice(0, 100);
    try {
      assertFormulaIntegrity(trimmed);
      assertBalancedLearningMarkup(trimmed, "易错提醒");
      parsed.commonMistake = trimmed;
    } catch {
      // Optional pitfall tip must never invalidate valid summary/application.
    }
  }
  return parsed;
}
export const relationLabel = { prerequisite: "需要先理解", application: "结合使用" };
const record = (v: unknown): Record<string, unknown> => {
  if (!v || typeof v !== "object" || Array.isArray(v)) throw new Error("知识图谱结构不完整");
  return v as Record<string, unknown>;
};
const clean = (v: unknown, max: number) => {
  if (typeof v !== "string" || !v.trim() || v.length > max) throw new Error("知识图谱内容不完整或过长");
  assertFormulaIntegrity(v);
  return v.trim();
};
const compact = (v: string) => v.replace(/\s+/g, "");

/** Validates a rooted DAG; layout direction always follows root → dependency. */
export function parseKnowledgeMap(value: unknown, evidenceSource: string, partial = false): ProblemKnowledgeMap {
  assertFormulaIntegrity(evidenceSource, damagedProblemFormulaMessage);
  const raw = record(value);
  if (!Array.isArray(raw.nodes) || raw.nodes.length < (partial ? 1 : 2) || raw.nodes.length > 16 || !Array.isArray(raw.edges) || raw.edges.length > 24) throw new Error("知识图谱规模不合法");
  const nodes = raw.nodes.map((v) => {
    const n = record(v);
    const id = clean(n.id, 40);
    if (!/^[a-zA-Z0-9_-]+$/.test(id) || ["__proto__", "constructor", "prototype"].includes(id)) throw new Error("知识点编号不合法");
    const evidence = typeof n.evidence === "string" ? n.evidence.trim() : "";
    assertFormulaIntegrity(evidence);
    if (evidence.length > MAX_EVIDENCE_LENGTH || (evidence && !compact(evidenceSource).includes(compact(evidence)))) throw new Error("知识点引用未对应本题原文");
    const isStuckPoint = n.isStuckPoint === true ? true : undefined;
    let stuckReason: string | undefined;
    if (isStuckPoint && typeof n.stuckReason === "string" && n.stuckReason.trim()) {
      const trimmedReason = n.stuckReason.trim().slice(0, 80);
      try {
        assertFormulaIntegrity(trimmedReason);
        assertBalancedLearningMarkup(trimmedReason, "卡点说明");
        stuckReason = trimmedReason;
      } catch {
        stuckReason = undefined;
      }
    }
    return {
      id,
      title: clean(n.title, 30),
      summary: raw.overviewOnly === true ? "" : clean(n.summary, 360),
      application: raw.overviewOnly === true ? "" : clean(n.application, 360),
      evidence,
      ...(isStuckPoint ? { isStuckPoint: true } : {}),
      ...(stuckReason ? { stuckReason } : {}),
    };
  });
  const ids = new Set(nodes.map(n => n.id));
  if (ids.size !== nodes.length || new Set(nodes.map(n => n.title)).size !== nodes.length) throw new Error("知识点重复");
  const rootId = clean(raw.rootId, 40);
  if (!ids.has(rootId)) throw new Error("缺少核心知识点");
  const edges: MapRelation[] = raw.edges.map(v => {
    const e = record(v);
    const from = clean(e.from, 40), to = clean(e.to, 40);
    if (!ids.has(from) || !ids.has(to) || from === to || to === rootId || !["prerequisite", "application"].includes(String(e.kind))) throw new Error("知识关系不合法");
    return { from, to, kind: e.kind as MapRelation["kind"], reason: clean(e.reason, 180) };
  });
  if (new Set(edges.map(e => `${e.from}:${e.to}`)).size !== edges.length) throw new Error("知识关系重复");
  const visited = new Set<string>();
  function visit(id: string, path: Set<string>) {
    if (path.has(id)) throw new Error("知识关系出现循环");
    if (path.size > 4) throw new Error("知识图谱层级过深");
    visited.add(id);
    for (const e of edges.filter(e => e.from === id)) visit(e.to, new Set([...path, id]));
  }
  visit(rootId, new Set());
  if (visited.size !== nodes.length) throw new Error("存在未关联的知识点");
  for (const id of [rootId, ...edges.filter(e => e.from === rootId).map(e => e.to)]) {
    if (!nodes.find(n => n.id === id)?.evidence) throw new Error("本题核心知识缺少题目依据");
  }
  return { version: 1, ...(raw.overviewOnly === true ? { overviewOnly: true } : {}), rootId, nodes, edges };
}

export function mapEvidence(session: LearningSession) {
  return [session.problem.text, session.problem.visualContext?.summary, ...(session.problem.visualContext?.facts.map(f => f.text) ?? [])].filter(Boolean).join("\n");
}

export function visibleConceptIds(map: ProblemKnowledgeMap, expanded: Set<string>) {
  const visible = new Set([map.rootId]);
  function visit(id: string) {
    if (!expanded.has(id)) return;
    for (const edge of map.edges.filter(e => e.from === id)) {
      if (!visible.has(edge.to)) { visible.add(edge.to); visit(edge.to); }
    }
  }
  visit(map.rootId);
  return visible;
}

/** Stable full-DAG ranks keep shared foundations below all their dependents. */
export function arrangeConcepts(map: ProblemKnowledgeMap): Record<string, MapPoint> {
  const ranks = new Map([[map.rootId, 0]]);
  for (let i = 0; i < map.nodes.length; i++) for (const e of map.edges) {
    const rank = ranks.get(e.from);
    if (rank !== undefined) ranks.set(e.to, Math.max(ranks.get(e.to) ?? 0, rank + 1));
  }
  const positions: Record<string, MapPoint> = {};
  for (const rank of new Set(ranks.values())) {
    const level = map.nodes.filter(n => ranks.get(n.id) === rank);
    level.forEach((n, i) => { positions[n.id] = { x: (i - (level.length - 1) / 2) * 232, y: rank * 208 }; });
  }
  return positions;
}

export function parseMapPositions(value: unknown, map: ProblemKnowledgeMap): Record<string, MapPoint> {
  const result = arrangeConcepts(map);
  if (!value || typeof value !== "object") return result;
  for (const n of map.nodes) {
    const p = (value as Record<string, MapPoint>)[n.id];
    if (p && Number.isFinite(p.x) && Number.isFinite(p.y) && Math.abs(p.x) < 100000 && Math.abs(p.y) < 100000) result[n.id] = { x: p.x, y: p.y };
  }
  return result;
}

export function parseConceptMastery(value: unknown, map: ProblemKnowledgeMap): ConceptMasteryMap {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const validIds = new Set(map.nodes.map(n => n.id));
  const result: ConceptMasteryMap = {};
  for (const [id, status] of Object.entries(value as Record<string, unknown>)) {
    if (!validIds.has(id)) continue;
    if (status === "mastered" || status === "weak" || status === "unseen") {
      if (status !== "unseen") result[id] = status;
    }
  }
  return result;
}

/**
 * Computes bottom-up learning stages (foundations first -> core problem concept last)
 * so narrow mobile screens can present a linear step-by-step path view.
 */
export function buildKnowledgeLearningPath(map: ProblemKnowledgeMap): KnowledgePathStage[] {
  if (!map.nodes.length) return [];
  const ranks = new Map([[map.rootId, 0]]);
  for (let i = 0; i < map.nodes.length; i++) {
    for (const e of map.edges) {
      const rank = ranks.get(e.from);
      if (rank !== undefined) ranks.set(e.to, Math.max(ranks.get(e.to) ?? 0, rank + 1));
    }
  }
  const byId = new Map(map.nodes.map(n => [n.id, n]));
  const distinctRanks = [...new Set(map.nodes.map(n => ranks.get(n.id) ?? 0))].sort((a, b) => b - a);
  return distinctRanks.map((rank, index) => {
    const nodes = map.nodes.filter(n => (ranks.get(n.id) ?? 0) === rank);
    const supportsByNodeId: KnowledgePathStage["supportsByNodeId"] = {};
    for (const node of nodes) {
      supportsByNodeId[node.id] = map.edges
        .filter(e => e.to === node.id)
        .map(e => ({
          parentId: e.from,
          parentTitle: byId.get(e.from)?.title ?? "",
          kind: e.kind,
          reason: e.reason,
        }))
        .filter(item => item.parentTitle);
    }
    return {
      stepNumber: index + 1,
      rank,
      isCore: rank === 0,
      nodes,
      supportsByNodeId,
    };
  });
}

/**
 * Conservatively identifies stuck concept IDs from explicit model markers or session
 * diagnostic nodes when genuine stuck evidence exists. Never invents stuck points.
 */
export function resolveStuckNodeIds(map: ProblemKnowledgeMap, session?: Pick<LearningSession, "nodes" | "problem"> | null): Set<string> {
  const stuck = new Set<string>();
  for (const node of map.nodes) {
    if (node.isStuckPoint) stuck.add(node.id);
  }
  if (stuck.size > 0 || !session) return stuck;
  const sessionNodes = Array.isArray(session.nodes) ? session.nodes : [];
  const strugglingSessionNodes = sessionNodes.filter(
    n => n.kind === "concept" && (n.state === "unknown" || n.state === "needs_help" || n.diagnosticEvidenceSource === "child_work"),
  );
  if (!strugglingSessionNodes.length) return stuck;
  const norm = (text: string) => text.replace(/[\s，。、；：！？（）()\-·]/g, "").toLowerCase();
  for (const sNode of strugglingSessionNodes) {
    const target = norm(sNode.title || "");
    if (target.length < 2) continue;
    for (const mNode of map.nodes) {
      const candidate = norm(mNode.title);
      if (candidate.length >= 2 && (candidate.includes(target) || target.includes(candidate))) {
        stuck.add(mNode.id);
        if (stuck.size >= 2) return stuck;
      }
    }
  }
  return stuck;
}

/**
 * Extracts weak / unresolved stuck concepts for the current problem.
 * Used both for in-map progress pills and as the P2 handoff contract to the error notebook.
 */
export function collectWeakKnowledgeNodes(
  map: ProblemKnowledgeMap,
  mastery: ConceptMasteryMap,
  stuckIds?: ReadonlySet<string>,
): WeakKnowledgeConcept[] {
  const effectiveStuck = stuckIds ?? new Set(map.nodes.filter(n => n.isStuckPoint).map(n => n.id));
  const result: WeakKnowledgeConcept[] = [];
  for (const node of map.nodes) {
    const status = mastery[node.id] ?? "unseen";
    const isStuck = effectiveStuck.has(node.id);
    if (status === "mastered") continue;
    if (status === "weak" || isStuck) {
      result.push({
        id: node.id,
        title: node.title,
        evidence: node.evidence,
        isStuckPoint: isStuck,
        ...(node.stuckReason ? { stuckReason: node.stuckReason } : {}),
        mastery: status,
        source: status === "weak" && isStuck ? "both" : status === "weak" ? "marked_weak" : "stuck",
      });
    }
  }
  return result;
}

/**
 * Picks the next best concept to review inside the detail sheet along the bottom-up
 * learning path: unmastered stuck points first, then marked-weak nodes, then unseen nodes.
 */
export function pickNextRecommendedConcept(
  map: ProblemKnowledgeMap,
  currentId: string,
  mastery: ConceptMasteryMap,
  stuckIds?: ReadonlySet<string>,
): MapConcept | null {
  const effectiveStuck = stuckIds ?? new Set(map.nodes.filter(n => n.isStuckPoint).map(n => n.id));
  const ordered = buildKnowledgeLearningPath(map).flatMap(stage => stage.nodes).filter(n => n.id !== currentId);
  if (!ordered.length) return null;
  const unmastered = ordered.filter(n => (mastery[n.id] ?? "unseen") !== "mastered");
  if (!unmastered.length) return null;
  return (
    unmastered.find(n => effectiveStuck.has(n.id)) ??
    unmastered.find(n => mastery[n.id] === "weak") ??
    unmastered[0] ??
    null
  );
}
