"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Viewport } from "@xyflow/react";
import {
  collectWeakKnowledgeNodes,
  mapEvidence,
  parseConceptMastery,
  parseKnowledgeMap,
  resolveStuckNodeIds,
  type ConceptMastery,
  type ConceptMasteryMap,
  type MapConcept,
  type MapPoint,
  type ProblemKnowledgeMap,
  type WeakKnowledgeConcept,
} from "@/lib/learning/knowledge-map";
import { applyMapEvent, finishMapDraft, readMapStream, type KnowledgeMapDraft, type KnowledgeMapEvent } from "@/lib/learning/knowledge-map-stream";
import type { LearningSession } from "@/lib/learning/types";
import { createMapDeadline } from "@/lib/learning/knowledge-map-deadline";
import { damagedProblemFormulaMessage, hasDamagedFormula } from "@/lib/learning/formula-integrity";
import { learningApiUrl } from "@/lib/learning/api-url";

export interface SavedMap {
  identity: string;
  map: ProblemKnowledgeMap;
  positions?: Record<string, MapPoint>;
  expanded?: string[];
  viewport?: Viewport;
  mastery?: ConceptMasteryMap;
}
interface SavedMasteryRecord {
  identity: string;
  mastery: ConceptMasteryMap;
}
const empty: KnowledgeMapDraft = { plan: null, map: null };
const MAP_CACHE_PREFIX = "problem-knowledge-map-v2:";
const MASTERY_CACHE_PREFIX = "problem-knowledge-mastery-v1:";

/**
 * P2 contract: reads structured weak / unresolved stuck concepts for a given problem
 * without coupling the notebook store to React component internals.
 */
export function readSavedWeakConcepts(requestId: string, identity: string): WeakKnowledgeConcept[] {
  try {
    const rawMap = localStorage.getItem(MAP_CACHE_PREFIX + requestId);
    if (!rawMap || rawMap.length >= 100000) return [];
    const saved = JSON.parse(rawMap) as SavedMap;
    if (!saved || saved.identity !== identity || !saved.map) return [];
    let mastery: ConceptMasteryMap = saved.mastery ? parseConceptMastery(saved.mastery, saved.map) : {};
    const rawMastery = localStorage.getItem(MASTERY_CACHE_PREFIX + requestId);
    if (rawMastery && rawMastery.length < 20000) {
      const parsedMastery = JSON.parse(rawMastery) as SavedMasteryRecord;
      if (parsedMastery?.identity === identity) {
        mastery = { ...mastery, ...parseConceptMastery(parsedMastery.mastery, saved.map) };
      }
    }
    return collectWeakKnowledgeNodes(saved.map, mastery);
  } catch {
    return [];
  }
}

export function useKnowledgeMap(session: LearningSession, stateToken: string, enabled = true) {
  const [snapshot] = useState(() => ({
    session,
    stateToken,
    identity: JSON.stringify(session.problem),
    key: MAP_CACHE_PREFIX + session.requestId,
    masteryKey: MASTERY_CACHE_PREFIX + session.requestId,
  }));
  const [draft, setDraft] = useState(empty);
  const [root, setRoot] = useState<MapConcept | null>(null);
  const [saved, setSaved] = useState<SavedMap | null>(null);
  const savedLayout = useRef<SavedMap | null>(null);
  const [mastery, setMastery] = useState<ConceptMasteryMap>(() => {
    try {
      const raw = localStorage.getItem(MASTERY_CACHE_PREFIX + session.requestId);
      if (raw && raw.length < 20000) {
        const parsed = JSON.parse(raw) as SavedMasteryRecord;
        if (parsed?.identity === JSON.stringify(session.problem) && parsed.mastery && typeof parsed.mastery === "object") {
          const clean: ConceptMasteryMap = {};
          for (const [id, status] of Object.entries(parsed.mastery)) {
            if (status === "mastered" || status === "weak") clean[id] = status;
          }
          return clean;
        }
      }
    } catch { /* ignore invalid mastery cache */ }
    return {};
  });
  const [complete, setComplete] = useState(false);
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [storageNotice, setStorageNotice] = useState("");
  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    let deadline: ReturnType<typeof createMapDeadline> | undefined;
    let active = true;
    const run = async () => {
      const evidence = mapEvidence(snapshot.session);
      // A matching cache identity is not proof that the saved original is intact.
      if (hasDamagedFormula(evidence)) {
        setDraft(empty); setRoot(null); setSaved(null); setComplete(false);
        setError(damagedProblemFormulaMessage);
        return;
      }
      try {
        const raw = localStorage.getItem(snapshot.key);
        if (raw && raw.length < 100000) {
          const cached = JSON.parse(raw) as SavedMap;
          if (cached.identity === snapshot.identity) {
            const map = parseKnowledgeMap(cached.map, evidence);
            if (active) {
              savedLayout.current = cached;
              setSaved(cached);
              setDraft({ plan: null, map });
              if (cached.mastery) {
                setMastery(prev => ({ ...parseConceptMastery(cached.mastery, map), ...prev }));
              }
              setComplete(true);
            }
            return;
          }
        }
      } catch { /* Old or damaged cache does not prevent a fresh request. */ }
      let received = empty;
      try {
        deadline = createMapDeadline(3000);
        const response = await fetch(learningApiUrl("/learning/knowledge-map"), { method: "POST", credentials: "include", headers: { "Content-Type": "application/json", Accept: "text/event-stream" }, body: JSON.stringify({ stateToken: snapshot.stateToken, stream: true, earlyRoot: true }), signal: AbortSignal.any([controller.signal, deadline.signal]) });
        await readMapStream(response, (event, data) => {
          if (!active) return;
          if (event === "map.start") return;
          if (event === "map.root") {
            if (received.plan) throw new Error("知识清单确定后不能更换根节点");
            const node = (data as { node: MapConcept | null }).node;
            setRoot(node === null ? null : parseKnowledgeMap({ version: 1, overviewOnly: true, rootId: node.id, nodes: [node], edges: [] }, evidence, true).nodes[0]);
            return;
          }
          if (event === "complete") {
            const map = finishMapDraft(received, evidence);
            if ((data as { total: number }).total !== map.nodes.length) throw new Error("知识点数量与清单不一致");
            // Auto-generation also persists when the full-screen canvas was never opened.
            try { localStorage.setItem(snapshot.key, JSON.stringify({ identity: snapshot.identity, map })); }
            catch { setStorageNotice("浏览器暂时无法保存布局，本次仍可自由调整。"); }
            setDraft({ ...received, map }); setComplete(true);
          } else if (event === "map.plan" || event === "map.node") {
            if (`map.${(data as KnowledgeMapEvent).type}` !== event) throw new Error("图谱消息类型不一致");
            received = applyMapEvent(received, data as KnowledgeMapEvent, evidence);
            if (event === "map.node") setRoot(null);
            if (event === "map.plan") deadline!.planned(received.plan!.nodes.length);
            setDraft(received);
          } else throw new Error("图谱消息无法识别");
        });
      } catch (e) {
        if (active) { setRoot(null); setComplete(false); setError(e instanceof Error && e.name !== "TimeoutError" ? e.message : "这次整理超时了，已显示的知识点仍可查看。"); }
      } finally { deadline?.clear(); }
    };
    const start = setTimeout(() => { void run(); }, 0);
    return () => { active = false; clearTimeout(start); deadline?.clear(); controller.abort(); };
  }, [snapshot, attempt, enabled]);
  const masteryRef = useRef(mastery);
  useEffect(() => { masteryRef.current = mastery; }, [mastery]);
  const save = useCallback((data: Omit<SavedMap, "identity">) => {
    if (!complete) return; // Partial graphs must never masquerade as a complete cache.
    const currentMastery = Object.keys(masteryRef.current).length ? masteryRef.current : undefined;
    savedLayout.current = { ...data, ...(currentMastery ? { mastery: currentMastery } : {}), identity: snapshot.identity };
    try { localStorage.setItem(snapshot.key, JSON.stringify(savedLayout.current)); }
    catch { setStorageNotice("浏览器暂时无法保存布局，本次仍可自由调整。"); }
  }, [snapshot, complete]);
  const setConceptMastery = useCallback((nodeId: string, nextStatus: ConceptMastery) => {
    setMastery(prev => {
      const next = { ...prev };
      if (nextStatus === "unseen") delete next[nodeId];
      else next[nodeId] = nextStatus;
      masteryRef.current = next;
      try {
        localStorage.setItem(snapshot.masteryKey, JSON.stringify({ identity: snapshot.identity, mastery: next }));
      } catch { /* Non-fatal: in-memory mastery still updates smoothly. */ }
      if (savedLayout.current) {
        savedLayout.current = { ...savedLayout.current, mastery: next };
        try { localStorage.setItem(snapshot.key, JSON.stringify(savedLayout.current)); }
        catch { /* Non-fatal */ }
      }
      return next;
    });
  }, [snapshot]);
  const stuckIds = useMemo(
    () => (draft.map ? resolveStuckNodeIds(draft.map, snapshot.session) : new Set<string>()),
    [draft.map, snapshot.session],
  );
  const weakConcepts = useMemo(
    () => (draft.map ? collectWeakKnowledgeNodes(draft.map, mastery, stuckIds) : []),
    [draft.map, mastery, stuckIds],
  );
  const getSavedLayout = useCallback(() => savedLayout.current, []);
  const retry = () => { savedLayout.current = null; setDraft(empty); setRoot(null); setComplete(false); setError(""); setSaved(null); setAttempt(n => n + 1); };
  return { ...draft, root, saved, complete, error, attempt, storageNotice, snapshot, mastery, stuckIds, weakConcepts, setConceptMastery, save, getSavedLayout, retry };
}
