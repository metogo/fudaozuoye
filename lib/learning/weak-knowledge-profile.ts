import type { ConceptMastery, ConceptMasteryMap, ProblemKnowledgeMap } from "./knowledge-map";
import type { PracticeSheetSourceItem } from "./practice-sheet";
import type { Subject } from "./types";

export interface NotebookWeakConcept {
  title: string;
  isStuckPoint?: boolean;
  stuckReason?: string;
  mastery?: ConceptMastery;
  source?: "stuck" | "marked_weak" | "both" | "concept" | "error_tag";
}

export interface NotebookKnowledgeEdge {
  from: string;
  to: string;
  kind: "prerequisite" | "application";
}

export interface NotebookKnowledgeMeta {
  rootTitle?: string;
  concepts: NotebookWeakConcept[];
  edges?: NotebookKnowledgeEdge[];
}

export interface NotebookProfileSourceItem {
  id: string;
  date: number;
  q: string;
  child?: string;
  teacher?: string;
  subject?: string;
  source?: string;
  isCorrected?: boolean;
  mistakeCount?: number;
  attempts?: Array<{ correct?: boolean; date?: number }>;
  lesson?: {
    hint?: string;
    steps?: string[];
    check?: string;
    answer?: string;
    knowledge?: NotebookKnowledgeMeta;
  };
}

export interface PersonalWeakConceptQuestionRef {
  id: string;
  q: string;
  subject: string;
  date: number;
  isCorrected: boolean;
  mistakeCount: number;
  stuckReason?: string;
}

export interface PersonalWeakConceptNode {
  key: string;
  title: string;
  questionCount: number;
  unresolvedCount: number;
  mistakeTotal: number;
  stuckHitCount: number;
  markedWeakCount: number;
  masteredHitCount: number;
  heatScore: number;
  riskLevel: "high" | "medium" | "low";
  subjects: string[];
  latestAt: number;
  sampleReasons: string[];
  questionIds: string[];
  questions: PersonalWeakConceptQuestionRef[];
}

export interface PersonalWeakKnowledgeEdge {
  fromKey: string;
  fromTitle: string;
  toKey: string;
  toTitle: string;
  kind: "prerequisite" | "application";
  weight: number;
}

export interface SharedFoundationInsight {
  foundationKey: string;
  foundationTitle: string;
  supportedTitles: string[];
  questionCount: number;
}

export interface PersonalWeakKnowledgeProfile {
  totalQuestions: number;
  analyzedQuestions: number;
  untaggedQuestions: number;
  unresolvedQuestions: number;
  subjects: string[];
  nodes: PersonalWeakConceptNode[];
  edges: PersonalWeakKnowledgeEdge[];
  sharedFoundations: SharedFoundationInsight[];
}

const MAX_CONCEPTS_PER_ITEM = 12;
const MAX_EDGES_PER_ITEM = 16;

const NOTEBOOK_SUBJECT_NORMALIZE: Record<string, Subject | "mixed"> = {
  math: "math",
  数学: "math",
  physics: "physics",
  物理: "physics",
  chemistry: "chemistry",
  化学: "chemistry",
  biology: "biology",
  生物: "biology",
  chinese: "chinese",
  语文: "chinese",
  english: "english",
  英语: "english",
  history: "history",
  历史: "history",
  geography: "geography",
  地理: "geography",
  politics: "politics",
  政治: "politics",
  道法: "politics",
  "道法/政治": "politics",
  mixed: "mixed",
  综合: "mixed",
};

const SUBJECT_DISPLAY_ZH: Record<string, string> = {
  math: "数学",
  physics: "物理",
  chemistry: "化学",
  biology: "生物",
  chinese: "语文",
  english: "英语",
  history: "历史",
  geography: "地理",
  politics: "政治",
  mixed: "综合",
};

export function normalizeConceptKey(title: string): string {
  return title
    .trim()
    .replace(/[\s，。、；：！？（）()【】[\]「」『』\-·・]/g, "")
    .toLowerCase();
}

export function normalizeNotebookSubjectKey(raw?: string): string {
  if (!raw || typeof raw !== "string") return "mixed";
  const trimmed = raw.trim();
  if (!trimmed || trimmed === "unknown") return "mixed";
  return NOTEBOOK_SUBJECT_NORMALIZE[trimmed.toLowerCase()] ?? NOTEBOOK_SUBJECT_NORMALIZE[trimmed] ?? "mixed";
}

export function notebookSubjectLabel(subjectKey: string): string {
  return SUBJECT_DISPLAY_ZH[subjectKey] ?? subjectKey;
}

function cleanShortText(value: unknown, maxLen: number): string {
  if (typeof value !== "string") return "";
  return value.trim().slice(0, maxLen);
}

/**
 * Safely sanitizes optional `lesson.knowledge` metadata for cloud/local notebook persistence.
 * Never throws on malformed optional payloads so core mistake saving remains fault-isolated.
 */
export function sanitizeNotebookKnowledgeMeta(raw: unknown): NotebookKnowledgeMeta | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const obj = raw as Record<string, unknown>;
  const rawConcepts = Array.isArray(obj.concepts) ? obj.concepts : [];
  const concepts: NotebookWeakConcept[] = [];
  const seenKeys = new Set<string>();

  for (const item of rawConcepts) {
    if (concepts.length >= MAX_CONCEPTS_PER_ITEM) break;
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    const title = cleanShortText(rec.title, 36);
    const key = normalizeConceptKey(title);
    if (title.length < 2 || !key || seenKeys.has(key)) continue;
    seenKeys.add(key);

    const mastery: ConceptMastery | undefined =
      rec.mastery === "mastered" || rec.mastery === "weak" || rec.mastery === "unseen"
        ? rec.mastery
        : undefined;
    const source: NotebookWeakConcept["source"] =
      rec.source === "stuck" ||
      rec.source === "marked_weak" ||
      rec.source === "both" ||
      rec.source === "concept" ||
      rec.source === "error_tag"
        ? rec.source
        : undefined;
    const isStuckPoint = rec.isStuckPoint === true ? true : undefined;
    const stuckReason = cleanShortText(rec.stuckReason, 80) || undefined;

    concepts.push({
      title,
      ...(isStuckPoint ? { isStuckPoint: true } : {}),
      ...(stuckReason ? { stuckReason } : {}),
      ...(mastery ? { mastery } : {}),
      ...(source ? { source } : {}),
    });
  }

  if (concepts.length === 0) return undefined;

  const rawEdges = Array.isArray(obj.edges) ? obj.edges : [];
  const edges: NotebookKnowledgeEdge[] = [];
  const seenEdges = new Set<string>();
  for (const item of rawEdges) {
    if (edges.length >= MAX_EDGES_PER_ITEM) break;
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    const from = cleanShortText(rec.from, 36);
    const to = cleanShortText(rec.to, 36);
    const fromKey = normalizeConceptKey(from);
    const toKey = normalizeConceptKey(to);
    if (!fromKey || !toKey || fromKey === toKey) continue;
    const edgeKey = `${fromKey}->${toKey}`;
    if (seenEdges.has(edgeKey)) continue;
    seenEdges.add(edgeKey);
    const kind = rec.kind === "application" ? "application" : "prerequisite";
    edges.push({ from, to, kind });
  }

  const rootTitle = cleanShortText(obj.rootTitle, 36) || undefined;
  return {
    ...(rootTitle ? { rootTitle } : {}),
    concepts,
    ...(edges.length > 0 ? { edges } : {}),
  };
}

/**
 * Extracts compact knowledge-map metadata from a single-problem map + mastery state
 * so saving a problem to the Mistake Book preserves its weak/stuck concepts and DAG relations.
 */
export function buildNotebookKnowledgeMeta(
  map: ProblemKnowledgeMap,
  mastery: ConceptMasteryMap,
  stuckIds?: ReadonlySet<string>,
): NotebookKnowledgeMeta | undefined {
  if (!map.nodes.length) return undefined;
  const effectiveStuck = stuckIds ?? new Set(map.nodes.filter(n => n.isStuckPoint).map(n => n.id));
  const titleById = new Map(map.nodes.map(n => [n.id, n.title.trim()]));
  const rootTitle = titleById.get(map.rootId);

  const concepts: NotebookWeakConcept[] = [];
  for (const node of map.nodes.slice(0, MAX_CONCEPTS_PER_ITEM)) {
    const status: ConceptMastery = mastery[node.id] ?? "unseen";
    const isStuck = effectiveStuck.has(node.id);
    const source: NotebookWeakConcept["source"] =
      status === "weak" && isStuck
        ? "both"
        : status === "weak"
          ? "marked_weak"
          : isStuck
            ? "stuck"
            : "concept";
    concepts.push({
      title: node.title.trim().slice(0, 36),
      ...(isStuck ? { isStuckPoint: true } : {}),
      ...(node.stuckReason ? { stuckReason: node.stuckReason.trim().slice(0, 80) } : {}),
      mastery: status,
      source,
    });
  }

  const edges: NotebookKnowledgeEdge[] = [];
  for (const edge of map.edges.slice(0, MAX_EDGES_PER_ITEM)) {
    const from = titleById.get(edge.from);
    const to = titleById.get(edge.to);
    if (!from || !to || from === to) continue;
    edges.push({ from, to, kind: edge.kind });
  }

  return sanitizeNotebookKnowledgeMeta({
    ...(rootTitle ? { rootTitle } : {}),
    concepts,
    edges,
  });
}

/**
 * Conservatively reads genuine error tags already recorded on legacy/sheet-check items.
 * Never fabricates tags when none exist on the record.
 */
export function extractRecordedErrorTags(item: Pick<NotebookProfileSourceItem, "teacher" | "lesson">): string[] {
  const tags: string[] = [];
  const seen = new Set<string>();
  const addTag = (raw: string) => {
    const cleaned = raw.trim().replace(/^易错点[:：]\s*/, "").slice(0, 24);
    const key = normalizeConceptKey(cleaned);
    if (cleaned.length < 2 || !key || seen.has(key)) return;
    seen.add(key);
    tags.push(cleaned);
  };

  const teacher = typeof item.teacher === "string" ? item.teacher : "";
  for (const match of teacher.matchAll(/【([^】]{2,24})】/g)) {
    addTag(match[1]);
  }
  const hint = typeof item.lesson?.hint === "string" ? item.lesson.hint.trim() : "";
  const hintMatch = /^易错点[:：]\s*([^。！？\n]{2,24})/.exec(hint);
  if (hintMatch?.[1]) {
    addTag(hintMatch[1]);
  }
  return tags;
}

function itemIsCorrected(item: NotebookProfileSourceItem): boolean {
  if (typeof item.isCorrected === "boolean") return item.isCorrected;
  if (Array.isArray(item.attempts) && item.attempts.length > 0) {
    return item.attempts[item.attempts.length - 1]?.correct === true;
  }
  return false;
}

function itemMistakeCount(item: NotebookProfileSourceItem): number {
  if (typeof item.mistakeCount === "number" && Number.isFinite(item.mistakeCount) && item.mistakeCount >= 1) {
    return Math.trunc(item.mistakeCount);
  }
  const wrongAttempts = Array.isArray(item.attempts)
    ? item.attempts.filter(a => a && a.correct === false).length
    : 0;
  return 1 + wrongAttempts;
}

export interface AggregateProfileOptions {
  /** Normalized subject key ("all", "math", "physics", ...) */
  subject?: string;
  /** Optional lookback window in days (e.g. 7 or 30); omit or null for all time. */
  days?: number | null;
  nowMs?: number;
}

/**
 * Aggregates cross-problem mistake book items into a personal high-frequency weak knowledge map.
 * Only uses genuine recorded knowledge concepts or explicit recorded error tags; never fabricates concepts.
 */
export function aggregatePersonalWeakKnowledgeProfile(
  allItems: readonly NotebookProfileSourceItem[],
  options: AggregateProfileOptions = {},
): PersonalWeakKnowledgeProfile {
  const nowMs = options.nowMs ?? Date.now();
  const subjectFilter = options.subject && options.subject !== "all" ? normalizeNotebookSubjectKey(options.subject) : "all";
  const cutoffMs =
    typeof options.days === "number" && Number.isFinite(options.days) && options.days > 0
      ? nowMs - options.days * 86_400_000
      : null;

  const subjectSet = new Set<string>();
  const filtered: NotebookProfileSourceItem[] = [];

  for (const item of allItems) {
    if (!item || !item.id || !item.q?.trim()) continue;
    const itemDate = Number(item.date) || 0;
    if (cutoffMs !== null && itemDate > 0 && itemDate < cutoffMs) continue;
    const subKey = normalizeNotebookSubjectKey(item.subject);
    subjectSet.add(subKey);
    if (subjectFilter !== "all" && subKey !== subjectFilter) continue;
    filtered.push(item);
  }

  interface MutableNode {
    key: string;
    title: string;
    questionIds: Set<string>;
    questions: PersonalWeakConceptQuestionRef[];
    unresolvedCount: number;
    mistakeTotal: number;
    stuckHitCount: number;
    markedWeakCount: number;
    masteredHitCount: number;
    subjects: Set<string>;
    latestAt: number;
    sampleReasons: Set<string>;
  }

  const nodeMap = new Map<string, MutableNode>();
  const edgeMap = new Map<string, PersonalWeakKnowledgeEdge>();

  let analyzedQuestions = 0;
  let untaggedQuestions = 0;
  let unresolvedQuestions = 0;

  for (const item of filtered) {
    const correctedFlag = itemIsCorrected(item);
    const mistakes = itemMistakeCount(item);
    const subKey = normalizeNotebookSubjectKey(item.subject);
    const itemDate = Number(item.date) || nowMs;
    if (!correctedFlag) unresolvedQuestions += 1;

    const meta = sanitizeNotebookKnowledgeMeta(item.lesson?.knowledge);
    const recordedTags = extractRecordedErrorTags(item);

    // Build concept list for this question:
    // Prefer explicit weak/stuck concepts from knowledge map; if none marked weak/stuck on the map,
    // include the map's core/root concept(s) when the question itself is unresolved; fall back to recorded error tags.
    let conceptsToApply: NotebookWeakConcept[] = [];
    if (meta && meta.concepts.length > 0) {
      const flagged = meta.concepts.filter(
        c => c.mastery === "weak" || (c.isStuckPoint && c.mastery !== "mastered"),
      );
      if (flagged.length > 0) {
        conceptsToApply = flagged;
      } else {
        // Keep root + non-mastered concepts so cross-problem patterns still emerge truthfully.
        const unmastered = meta.concepts.filter(c => c.mastery !== "mastered");
        conceptsToApply = (unmastered.length > 0 ? unmastered : meta.concepts).slice(0, 4);
      }
    } else if (recordedTags.length > 0) {
      conceptsToApply = recordedTags.map(tag => ({
        title: tag,
        isStuckPoint: !correctedFlag,
        source: "error_tag" as const,
      }));
    }

    if (conceptsToApply.length === 0) {
      untaggedQuestions += 1;
      continue;
    }

    analyzedQuestions += 1;

    const activeKeysInItem = new Set<string>();
    for (const c of conceptsToApply) {
      const key = normalizeConceptKey(c.title);
      if (!key || activeKeysInItem.has(key)) continue;
      activeKeysInItem.add(key);

      let entry = nodeMap.get(key);
      if (!entry) {
        entry = {
          key,
          title: c.title,
          questionIds: new Set(),
          questions: [],
          unresolvedCount: 0,
          mistakeTotal: 0,
          stuckHitCount: 0,
          markedWeakCount: 0,
          masteredHitCount: 0,
          subjects: new Set(),
          latestAt: 0,
          sampleReasons: new Set(),
        };
        nodeMap.set(key, entry);
      }

      if (!entry.questionIds.has(item.id)) {
        entry.questionIds.add(item.id);
        entry.mistakeTotal += mistakes;
        if (!correctedFlag) entry.unresolvedCount += 1;
        entry.subjects.add(subKey);
        if (itemDate > entry.latestAt) entry.latestAt = itemDate;
        if (c.isStuckPoint && c.mastery !== "mastered") entry.stuckHitCount += 1;
        if (c.mastery === "weak") entry.markedWeakCount += 1;
        if (c.mastery === "mastered") entry.masteredHitCount += 1;
        if (c.stuckReason) entry.sampleReasons.add(c.stuckReason);
        entry.questions.push({
          id: item.id,
          q: Array.from(item.q.trim()).slice(0, 90).join(""),
          subject: subKey,
          date: itemDate,
          isCorrected: correctedFlag,
          mistakeCount: mistakes,
          ...(c.stuckReason ? { stuckReason: c.stuckReason } : {}),
        });
      }
    }

    // Aggregate DAG relations across problems when both endpoints appear in the aggregated graph.
    if (meta?.edges?.length) {
      for (const e of meta.edges) {
        const fromKey = normalizeConceptKey(e.from);
        const toKey = normalizeConceptKey(e.to);
        if (!fromKey || !toKey || fromKey === toKey) continue;
        // Include edges connecting tracked concepts, or pointing from a tracked concept to a shared foundation.
        if (!activeKeysInItem.has(fromKey) && !activeKeysInItem.has(toKey)) continue;
        const edgeId = `${fromKey}->${toKey}`;
        const prev = edgeMap.get(edgeId);
        if (prev) {
          prev.weight += 1;
        } else {
          edgeMap.set(edgeId, {
            fromKey,
            fromTitle: e.from,
            toKey,
            toTitle: e.to,
            kind: e.kind,
            weight: 1,
          });
        }
      }
    }
  }

  const nodes: PersonalWeakConceptNode[] = Array.from(nodeMap.values())
    .map((entry) => {
      const questionCount = entry.questionIds.size;
      // Heat score weights unresolved errors, repeated occurrences, explicit stuck/weak markers, and recency.
      const recencyBoost = nowMs - entry.latestAt <= 7 * 86_400_000 ? 1.5 : 0;
      const heatScore = Number(
        (
          questionCount * 3 +
          entry.unresolvedCount * 2.5 +
          entry.stuckHitCount * 2 +
          entry.markedWeakCount * 2 +
          Math.max(0, entry.mistakeTotal - questionCount) * 1.2 +
          recencyBoost -
          entry.masteredHitCount * 1.5
        ).toFixed(1),
      );
      const riskLevel: "high" | "medium" | "low" =
        entry.unresolvedCount >= 2 ||
        (questionCount >= 2 && (entry.stuckHitCount >= 1 || entry.markedWeakCount >= 1)) ||
        heatScore >= 10
          ? "high"
          : entry.unresolvedCount >= 1 || entry.stuckHitCount >= 1 || entry.markedWeakCount >= 1 || heatScore >= 5
            ? "medium"
            : "low";

      const sortedQuestions = [...entry.questions].sort((a, b) => {
        if (a.isCorrected !== b.isCorrected) return a.isCorrected ? 1 : -1;
        if (b.mistakeCount !== a.mistakeCount) return b.mistakeCount - a.mistakeCount;
        return b.date - a.date;
      });

      return {
        key: entry.key,
        title: entry.title,
        questionCount,
        unresolvedCount: entry.unresolvedCount,
        mistakeTotal: entry.mistakeTotal,
        stuckHitCount: entry.stuckHitCount,
        markedWeakCount: entry.markedWeakCount,
        masteredHitCount: entry.masteredHitCount,
        heatScore,
        riskLevel,
        subjects: Array.from(entry.subjects),
        latestAt: entry.latestAt,
        sampleReasons: Array.from(entry.sampleReasons).slice(0, 2),
        questionIds: sortedQuestions.map(q => q.id),
        questions: sortedQuestions,
      };
    })
    .sort((a, b) => {
      if (b.heatScore !== a.heatScore) return b.heatScore - a.heatScore;
      if (b.questionCount !== a.questionCount) return b.questionCount - a.questionCount;
      return b.latestAt - a.latestAt;
    });

  const validNodeKeys = new Set(nodes.map(n => n.key));
  const edges = Array.from(edgeMap.values())
    .filter(e => validNodeKeys.has(e.fromKey) && validNodeKeys.has(e.toKey))
    .sort((a, b) => b.weight - a.weight);

  // Detect shared prerequisite foundations: a foundation node depended on by >= 2 distinct upper concepts.
  const supportersByFoundation = new Map<string, { title: string; parents: Set<string> }>();
  for (const edge of edgeMap.values()) {
    if (edge.kind !== "prerequisite") continue;
    let bucket = supportersByFoundation.get(edge.toKey);
    if (!bucket) {
      bucket = { title: edge.toTitle, parents: new Set() };
      supportersByFoundation.set(edge.toKey, bucket);
    }
    bucket.parents.add(edge.fromTitle);
  }
  const sharedFoundations: SharedFoundationInsight[] = [];
  for (const [foundationKey, info] of supportersByFoundation.entries()) {
    if (info.parents.size < 2) continue;
    const existingNode = nodeMap.get(foundationKey);
    sharedFoundations.push({
      foundationKey,
      foundationTitle: existingNode?.title ?? info.title,
      supportedTitles: Array.from(info.parents).slice(0, 4),
      questionCount: existingNode?.questionIds.size ?? info.parents.size,
    });
  }
  sharedFoundations.sort((a, b) => b.supportedTitles.length - a.supportedTitles.length);

  return {
    totalQuestions: filtered.length,
    analyzedQuestions,
    untaggedQuestions,
    unresolvedQuestions,
    subjects: Array.from(subjectSet),
    nodes,
    edges,
    sharedFoundations: sharedFoundations.slice(0, 3),
  };
}

/**
 * Builds a targeted weekend practice-sheet source list from 1..3 selected weak knowledge nodes.
 */
export function buildTargetedPracticeSheetSelection(
  selectedConceptKeys: readonly string[],
  profile: PersonalWeakKnowledgeProfile,
  allItems: readonly NotebookProfileSourceItem[],
  maxItems = 8,
): {
  questionIds: string[];
  focusConcepts: string[];
  title: string;
  subject: Subject | "mixed";
  items: PracticeSheetSourceItem[];
} {
  const pickedNodes = profile.nodes.filter(n => selectedConceptKeys.includes(n.key)).slice(0, 3);
  const focusConcepts = pickedNodes.map(n => n.title);
  const itemById = new Map(allItems.map(item => [item.id, item]));

  const conceptTitlesByQuestionId = new Map<string, string[]>();
  const candidateIds: string[] = [];
  const seenIds = new Set<string>();

  for (const node of pickedNodes) {
    for (const qRef of node.questions) {
      const list = conceptTitlesByQuestionId.get(qRef.id) ?? [];
      if (!list.includes(node.title)) list.push(node.title);
      conceptTitlesByQuestionId.set(qRef.id, list);
      if (!seenIds.has(qRef.id) && itemById.has(qRef.id)) {
        seenIds.add(qRef.id);
        candidateIds.push(qRef.id);
      }
    }
  }

  // Prioritize unresolved questions and higher mistake counts
  candidateIds.sort((aId, bId) => {
    const a = itemById.get(aId)!;
    const b = itemById.get(bId)!;
    const aDone = itemIsCorrected(a) ? 1 : 0;
    const bDone = itemIsCorrected(b) ? 1 : 0;
    if (aDone !== bDone) return aDone - bDone;
    const aHits = conceptTitlesByQuestionId.get(aId)?.length ?? 0;
    const bHits = conceptTitlesByQuestionId.get(bId)?.length ?? 0;
    if (bHits !== aHits) return bHits - aHits;
    return itemMistakeCount(b) - itemMistakeCount(a);
  });

  const chosenIds = candidateIds.slice(0, maxItems);
  const items: PracticeSheetSourceItem[] = [];
  const subjectKeys = new Set<Subject | "mixed">();

  for (const id of chosenIds) {
    const row = itemById.get(id);
    if (!row) continue;
    const stem = (row.q || "").trim();
    if (stem.length < 2) continue;
    const subKey = normalizeNotebookSubjectKey(row.subject) as Subject | "mixed";
    subjectKeys.add(subKey);
    const conceptTags = conceptTitlesByQuestionId.get(id) ?? [];
    const primaryTag = conceptTags[0] || extractRecordedErrorTags(row)[0];
    items.push({
      id: row.id,
      questionText: stem,
      studentAnswer: (row.child || "").trim() || undefined,
      errorTag: primaryTag ? primaryTag.slice(0, 32) : undefined,
      reason: (row.teacher || row.lesson?.hint || "").trim().slice(0, 280) || undefined,
      subject: subKey,
      status: itemIsCorrected(row) ? "correct" : "wrong",
    });
  }

  const subject: Subject | "mixed" =
    subjectKeys.size > 1 ? "mixed" : (Array.from(subjectKeys)[0] ?? "math");
  const title =
    focusConcepts.length === 1
      ? `专攻「${focusConcepts[0]}」周末巩固卷`
      : focusConcepts.length > 1
        ? `专攻「${focusConcepts[0]}」等 ${focusConcepts.length} 项薄弱点巩固卷`
        : "周末薄弱点专项巩固卷";

  return {
    questionIds: chosenIds,
    focusConcepts,
    title: title.slice(0, 60),
    subject,
    items,
  };
}

/**
 * Matches a concept title from the current problem's knowledge map against the student's
 * cross-problem weak-knowledge profile. Conservative matching prevents false links.
 */
export function findConceptHistoryInProfile(
  profile: PersonalWeakKnowledgeProfile | null | undefined,
  conceptTitle: string,
): PersonalWeakConceptNode | null {
  if (!profile || !profile.nodes.length) return null;
  const target = normalizeConceptKey(conceptTitle);
  if (target.length < 2) return null;
  const exact = profile.nodes.find((node) => node.key === target);
  if (exact) return exact;
  if (target.length < 4) return null;
  return (
    profile.nodes.find(
      (node) => node.key.length >= 4 && (node.key.includes(target) || target.includes(node.key)),
    ) ?? null
  );
}
