"use client";

import { useUiText } from "./ui-language";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Background, ReactFlow, applyNodeChanges, type NodeChange, type ReactFlowInstance } from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import { arrangeConcepts, pickNextRecommendedConcept, relationLabel, visibleConceptIds, type MapConcept, type ProblemKnowledgeMap } from "@/lib/learning/knowledge-map";
import type { LearningSession } from "@/lib/learning/types";
import {
  aggregatePersonalWeakKnowledgeProfile,
  findConceptHistoryInProfile,
  type PersonalWeakKnowledgeProfile,
} from "@/lib/learning/weak-knowledge-profile";
import { KnowledgeDetailSheet } from "./knowledge-detail-sheet";
import { RichLearningText } from "./lazy-rich-learning-text";
import styles from "./problem-knowledge-map.module.css";
import { useKnowledgeMap } from "./use-knowledge-map";
import { KnowledgeMapProgress } from "./knowledge-map-progress";
import { mapPlanPositions } from "@/lib/learning/knowledge-map-stream";
import { knowledgeMapEdges, pendingKnowledgeMapEdges } from "./knowledge-map-edges";
import { KnowledgeMapExport } from "./knowledge-map-export";
import { findMapFocus, type MapFocus } from "@/lib/learning/knowledge-map-preview";
import { knowledgeMapNodeTypes as nodeTypes, type ConceptNode } from "./knowledge-map-node";
import { KnowledgeMapActivity } from "./knowledge-map-activity";
import { KnowledgeExplanation } from "./knowledge-explanation";
import { useKnowledgeMapCamera } from "./use-knowledge-map-camera";
import { KnowledgeMapPathView } from "./knowledge-map-path-view";
import { readAllNotebookProfileItems, saveTutorProblemToNotebook } from "@/lib/browser/sheet-notebook-bridge";

const noDelete = null;
const proOptions = { hideAttribution: true };

function detectTouchNarrow(): boolean {
  if (typeof window === "undefined") return false;
  return window.innerWidth < 768 && Boolean(window.matchMedia?.("(pointer: coarse)")?.matches);
}

export function ProblemKnowledgeMapPage({
  session,
  stateToken,
  onClose,
  initialFocus,
  onAskConcept,
  onOpenWeakMap,
  askDisabled,
}: {
  session: LearningSession;
  stateToken: string;
  onClose: () => void;
  initialFocus?: MapFocus;
  onAskConcept?: (concept: MapConcept) => void;
  onOpenWeakMap?: (conceptTitle: string) => void;
  askDisabled?: boolean;
}) {
  const generation = useKnowledgeMap(session, stateToken);
  return <KnowledgeMapDialog generation={generation} onClose={onClose} initialFocus={initialFocus} onAskConcept={onAskConcept} onOpenWeakMap={onOpenWeakMap} askDisabled={askDisabled}/>;
}

export function KnowledgeMapDialog({
  generation,
  onClose,
  initialFocus,
  onAskConcept,
  onOpenWeakMap,
  askDisabled = false,
}: {
  generation: ReturnType<typeof useKnowledgeMap>;
  onClose: () => void;
  initialFocus?: MapFocus;
  onAskConcept?: (concept: MapConcept) => void;
  onOpenWeakMap?: (conceptTitle: string) => void;
  askDisabled?: boolean;
}) {
  const t = useUiText();
  const dialog = useRef<HTMLDialogElement>(null);
  const [viewMode, setViewMode] = useState<"graph" | "path">("graph");
  useLayoutEffect(() => {
    const el = dialog.current;
    const opener = document.activeElement;
    el?.showModal();
    // Move initial focus to the dialog container itself instead of the first button
    // so mobile/WebView browsers do not draw a persistent green focus ring on "返回".
    el?.focus({ preventScroll: true });
    // Release the native modal while it is still connected, before React removes
    // the portal. Passive cleanup runs too late to restore focus reliably.
    return () => {
      if (el?.open) el.close();
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus({ preventScroll: true });
    };
  }, []);
  const close = () => {
    dialog.current?.close();
    onClose();
  };
  const handleAskConcept = onAskConcept
    ? (concept: MapConcept) => {
        close();
        onAskConcept(concept);
      }
    : undefined;
  const handleOpenWeakMap = onOpenWeakMap
    ? (conceptTitle: string) => {
        close();
        onOpenWeakMap(conceptTitle);
      }
    : undefined;
  return createPortal(<dialog ref={dialog} tabIndex={-1} className={styles.page} aria-labelledby="knowledge-map-title" onCancel={(e) => { e.preventDefault(); close(); }}>
    <header className={styles.header}>
      <button onClick={close} aria-label={t("返回对话")} className={styles.back}><svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="m14 6-6 6 6 6" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"/></svg><span>{t("返回")}</span></button>
      <div className={styles.headerTitle}><h1 id="knowledge-map-title">{t("本题知识图谱")}</h1><p>{t("让知识连起来")}</p></div>
      <div className={styles.viewSwitch} role="group" aria-label={t("切换视图")}>
        <button type="button" aria-pressed={viewMode === "graph"} className={viewMode === "graph" ? styles.viewSwitchActive : ""} onClick={() => setViewMode("graph")}>{t("关系图")}</button>
        <button type="button" aria-pressed={viewMode === "path"} className={viewMode === "path" ? styles.viewSwitchActive : ""} onClick={() => setViewMode("path")}>{t("闯关路径")}</button>
      </div>
    </header>
    <MapCanvas key={`${generation.snapshot.key}:${generation.attempt}:${generation.saved ? "cached" : "live"}`} generation={generation} initialFocus={initialFocus} viewMode={viewMode} onAskConcept={handleAskConcept} onOpenWeakMap={handleOpenWeakMap} askDisabled={askDisabled}/>
  </dialog>, document.body);
}

const emptyMap: ProblemKnowledgeMap = { version: 1, overviewOnly: true, rootId: "pending-core", nodes: [], edges: [] };

function MapCanvas({
  generation,
  initialFocus,
  viewMode,
  onAskConcept,
  onOpenWeakMap,
  askDisabled,
}: {
  generation: ReturnType<typeof useKnowledgeMap>;
  initialFocus?: MapFocus;
  viewMode: "graph" | "path";
  onAskConcept?: (concept: MapConcept) => void;
  onOpenWeakMap?: (conceptTitle: string) => void;
  askDisabled: boolean;
}) {
  const t = useUiText();
  const { save, complete, plan, error, retry, storageNotice: notice, snapshot, mastery, stuckIds, weakConcepts, setConceptMastery } = generation;
  const { stateToken, key: cacheKey } = snapshot;
  const [announcement, setAnnouncement] = useState("");
  const [notebookState, setNotebookState] = useState<"idle" | "saving" | "saved" | "error">("idle");
  const [notebookFeedback, setNotebookFeedback] = useState("");
  const saveToNotebook = useCallback(async () => {
    if (!generation.map || !generation.map.nodes.length || notebookState === "saving") return;
    setNotebookState("saving");
    setNotebookFeedback("");
    try {
      const res = await saveTutorProblemToNotebook({
        session: snapshot.session,
        map: generation.map,
        mastery,
        stuckIds,
      });
      setNotebookState("saved");
      setNotebookFeedback(
        res.weakCount > 0
          ? t("已连同 {count} 个薄弱知识点收入错题本", { count: res.weakCount })
          : t("已收入错题本，可在薄弱图谱中统一复盘"),
      );
      setAnnouncement("已收入错题本");
    } catch {
      setNotebookState("error");
      setNotebookFeedback(t("收入错题本失败，请稍后重试"));
    }
  }, [generation.map, notebookState, snapshot.session, mastery, stuckIds, t]);
  const [touchNarrow, setTouchNarrow] = useState(detectTouchNarrow);
  useEffect(() => {
    const update = () => setTouchNarrow(detectTouchNarrow());
    window.addEventListener("resize", update);
    return () => window.removeEventListener("resize", update);
  }, []);
  const rootPreview = !generation.map && Boolean(generation.root);
  const map = useMemo(() => generation.map ?? (generation.root ? { ...emptyMap, rootId: generation.root.id, nodes: [generation.root] } : emptyMap), [generation.map, generation.root]);
  const slots = useMemo(() => plan ? mapPlanPositions(plan) : {}, [plan]);
  const [positions, setPositions] = useState<Record<string, { x: number; y: number }>>({});
  const interacted = useRef(false);
  const [measured, setMeasured] = useState<Record<string, { width: number; height: number }>>({});
  const [expansion, setExpansion] = useState<Record<string, boolean>>({});
  const expanded = useMemo(() => new Set(map.nodes.filter(n => expansion[n.id] ?? true).map(n => n.id)), [map, expansion]);
  const [entryFocus] = useState(() => complete ? initialFocus : undefined);
  const [selection, setSelection] = useState<{ id: string | null } | null>(null);
  const selected = rootPreview ? null : selection ? selection.id : findMapFocus(map.nodes, entryFocus)?.id ?? null;
  const [navStack, setNavStack] = useState<string[]>([]);
  const [detailTabByNode, setDetailTabByNode] = useState<{ id: string | null; tab: "learn" | "practice" }>({ id: null, tab: "learn" });
  const detailTab = detailTabByNode.id === selected ? detailTabByNode.tab : "learn";
  const setDetailTab = useCallback((tab: "learn" | "practice") => {
    setDetailTabByNode({ id: selected, tab });
  }, [selected]);
  const setSelected = useCallback((id: string | null) => {
    interacted.current = true;
    setNavStack([]);
    setSelection({ id });
  }, []);
  const expandAncestorsOf = useCallback((targetId: string) => {
    setExpansion(prev => {
      const next = { ...prev };
      let changed = false;
      const queue = [targetId];
      const seen = new Set<string>(queue);
      while (queue.length) {
        const cur = queue.shift()!;
        for (const edge of map.edges) {
          if (edge.to === cur) {
            if (next[edge.from] === false) {
              next[edge.from] = true;
              changed = true;
            }
            if (!seen.has(edge.from)) {
              seen.add(edge.from);
              queue.push(edge.from);
            }
          }
        }
      }
      return changed ? next : prev;
    });
  }, [map.edges]);
  const navigateToConcept = useCallback((targetId: string) => {
    if (!map.nodes.some(n => n.id === targetId)) return;
    interacted.current = true;
    expandAncestorsOf(targetId);
    if (selected && selected !== targetId) {
      setNavStack(prev => [...prev.slice(-7), selected]);
    }
    setSelection({ id: targetId });
    setDetailTabByNode({ id: targetId, tab: "learn" });
  }, [expandAncestorsOf, map.nodes, selected]);
  const navigateBackInSheet = useCallback(() => {
    if (!navStack.length) return;
    const previousId = navStack[navStack.length - 1];
    expandAncestorsOf(previousId);
    setNavStack(prev => prev.slice(0, -1));
    setSelection({ id: previousId });
    setDetailTabByNode({ id: previousId, tab: "learn" });
  }, [expandAncestorsOf, navStack]);
  const [personalProfile, setPersonalProfile] = useState<PersonalWeakKnowledgeProfile | null>(null);
  const profileRequestedRef = useRef(false);
  const hasWeakMapHandler = Boolean(onOpenWeakMap);
  const hasSelectedNode = Boolean(selected);
  useEffect(() => {
    // Load cross-problem weak profile lazily only once a node card is opened and the map stream
    // has settled, so it never competes with initial graph streaming.
    if (!hasWeakMapHandler || !complete || !hasSelectedNode || profileRequestedRef.current) return;
    let active = true;
    let settled = false;
    const timer = window.setTimeout(() => {
      if (!active || profileRequestedRef.current) return;
      profileRequestedRef.current = true;
      void readAllNotebookProfileItems(2500)
        .then((res) => {
          settled = true;
          if (!active || !res.items.length) return;
          setPersonalProfile(aggregatePersonalWeakKnowledgeProfile(res.items));
        })
        .catch(() => {
          settled = true;
          // Optional personal history lookup must never disturb the knowledge map.
        });
    }, 0);
    return () => {
      active = false;
      window.clearTimeout(timer);
      if (!settled) profileRequestedRef.current = false;
    };
  }, [hasWeakMapHandler, complete, hasSelectedNode]);
  const [flow, setFlow] = useState<ReactFlowInstance<ConceptNode> | null>(null);
  const [zoom, setZoom] = useState(100);
  const positionsRef = useRef(positions);
  const placed = useMemo(() => ({ ...arrangeConcepts(map), ...slots, ...positions }), [map, slots, positions]);
  useEffect(() => { positionsRef.current = placed; }, [placed]);
  const canvasRef = useRef<HTMLDivElement>(null);
  const visible = useMemo(() => visibleConceptIds(map, expanded), [map, expanded]);
  const related = useMemo(() => new Set(selected ? [selected, ...map.edges.filter(e => e.from === selected || e.to === selected).flatMap(e => [e.from, e.to])] : []), [map, selected]);
  const toggle = useCallback((id: string) => { interacted.current = true; setExpansion(prev => ({ ...prev, [id]: !expanded.has(id) })); setAnnouncement("知识分支已更新，可点击“查看全图”查看完整范围。"); }, [expanded]);
  const receivedIds = new Set(map.nodes.map(n => n.id));
  const next = !complete ? plan?.nodes.find(n => !receivedIds.has(n.id) && n.parents.every(id => receivedIds.has(id))) : undefined;
  const pendingId = next?.id ?? (!map.nodes.length ? "pending-core" : null);
  const showPending = !complete && pendingId && (!next?.parents.length || next.parents.some(id => visible.has(id) && expanded.has(id)));
  const activeNodeId = !complete && !error ? (showPending ? pendingId : map.nodes.at(-1)?.id) : undefined;
  const readyNodes: ConceptNode[] = useMemo(() => map.nodes.filter(n => visible.has(n.id)).map(concept => ({ id: concept.id, type: "concept", position: placed[concept.id], measured: measured[concept.id], selected: concept.id === selected, draggable: !rootPreview && !touchNarrow, selectable: !rootPreview, focusable: !rootPreview, ariaLabel: rootPreview ? concept.title : `${concept.title}，按回车查看，方向键移动`, data: { concept, active: concept.id === activeNodeId, preview: rootPreview, continuing: rootPreview && !plan, root: concept.id === map.rootId, expanded: expanded.has(concept.id), childCount: map.edges.filter(e => e.from === concept.id).length, dimmed: Boolean(selected && !related.has(concept.id)), mastery: mastery[concept.id], stuck: stuckIds.has(concept.id), dragLocked: touchNarrow, toggle } })), [map, placed, measured, expanded, selected, related, toggle, visible, rootPreview, plan, activeNodeId, touchNarrow, mastery, stuckIds]);
  const nodes: ConceptNode[] = useMemo(() => showPending ? [...readyNodes, {
    id: pendingId, type: "concept", position: placed[pendingId] ?? { x: 0, y: 0 }, measured: measured[pendingId], draggable: false, selectable: false, focusable: false,
    data: { concept: { id: pendingId, title: "", summary: "", application: "", evidence: "" }, root: map.nodes.length === 0, expanded: false, childCount: 0, dimmed: false, active: pendingId === activeNodeId, pending: true, stopped: Boolean(error), toggle },
  }] : readyNodes, [showPending, readyNodes, pendingId, placed, measured, map.nodes.length, error, toggle, activeNodeId]);
  const edges = useMemo(() => [
    ...knowledgeMapEdges(map.edges.filter(e => expanded.has(e.from) && visible.has(e.from) && visible.has(e.to)), selected, t, { compactLabels: true }),
    ...(showPending && next ? pendingKnowledgeMapEdges(next.parents.filter(id => visible.has(id) && expanded.has(id)), next.id, Boolean(error)) : []),
  ], [map, selected, visible, expanded, t, showPending, next, error]);
  const persist = useCallback((viewport = flow?.getViewport()) => { save({ map, positions: { ...placed, ...positionsRef.current }, expanded: [...expanded], viewport }); }, [map, placed, expanded, flow, save]);
  useEffect(() => { persist(); }, [expanded, persist]);
  useEffect(() => { const flush = () => persist(); window.addEventListener("pagehide", flush); return () => { persist(); window.removeEventListener("pagehide", flush); }; }, [persist]);
  const changes = useCallback((updates: NodeChange<ConceptNode>[]) => {
    // Controlled nodes must retain measurements across drag/selection/re-layout.
    // Dropping them makes React Flow hide nodes and excludes them from fitView.
    setMeasured(previous => {
      let next = previous;
      for (const change of updates) {
        if (change.type !== "dimensions" || !change.dimensions) continue;
        const { width, height } = change.dimensions;
        if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) continue;
        if (previous[change.id]?.width === width && previous[change.id]?.height === height) continue;
        if (next === previous) next = { ...previous };
        next[change.id] = { width, height };
      }
      return next;
    });
    const next = applyNodeChanges(updates, nodes);
    if (updates.some(u => u.type === "position")) {
      interacted.current = true;
      const nextPositions = { ...placed, ...positionsRef.current };
      next.forEach(n => { nextPositions[n.id] = n.position; });
      positionsRef.current = nextPositions;
      setPositions(nextPositions);
    }
  }, [nodes, placed]);
  const duration = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : 280;
  const recoverView = useCallback((animate = true) => {
    const canvas = canvasRef.current;
    if (!flow || !canvas || !map.nodes.length || !canvas.clientWidth || !canvas.clientHeight) return;
    // Use our canonical positions, not potentially stale internal node bounds.
    const boxes = [...visible].map(id => ({ ...(positionsRef.current[id] ?? placed[id]), width: measured[id]?.width ?? 194, height: measured[id]?.height ?? 160 }));
    const left = Math.min(...boxes.map(b => b.x)), top = Math.min(...boxes.map(b => b.y));
    const right = Math.max(...boxes.map(b => b.x + b.width)), bottom = Math.max(...boxes.map(b => b.y + b.height));
    const zoom = Math.max(.25, Math.min(1, (canvas.clientWidth - 48) / (right - left), (canvas.clientHeight - 140) / (bottom - top)));
    void flow.setViewport({ x: canvas.clientWidth / 2 - (left + right) / 2 * zoom, y: canvas.clientHeight / 2 + 12 - (top + bottom) / 2 * zoom, zoom }, { duration: animate && !window.matchMedia("(prefers-reduced-motion: reduce)").matches ? 650 : 0 });
  }, [flow, map.nodes.length, visible, placed, measured]);
  useKnowledgeMapCamera({ flow, canvas: canvasRef, target: viewMode === "graph" && activeNodeId ? { id: activeNodeId, position: placed[activeNodeId] ?? { x: 0, y: 0 }, measured: measured[activeNodeId] } : undefined, complete, error, selected, interacted, recoverView });
  const focus = map.nodes.find(n => n.id === selected && visible.has(n.id));
  const previousConcept = navStack.length ? map.nodes.find(n => n.id === navStack[navStack.length - 1]) ?? null : null;
  const nextRecommended = useMemo(
    () => (focus ? pickNextRecommendedConcept(map, focus.id, mastery, stuckIds) : null),
    [focus, map, mastery, stuckIds],
  );
  const focusHistoryNode = useMemo(
    () => (focus ? findConceptHistoryInProfile(personalProfile, focus.title) : null),
    [focus, personalProfile],
  );
  const focusRelatedLinks = useMemo(() => {
    if (!focus) return [];
    return map.edges
      .filter(e => e.from === focus.id || e.to === focus.id)
      .map(e => {
        const isPrereqTarget = e.from === focus.id;
        const targetId = isPrereqTarget ? e.to : e.from;
        const target = map.nodes.find(n => n.id === targetId);
        if (!target) return null;
        return {
          key: `${e.from}:${e.to}`,
          target,
          direction: isPrereqTarget ? ("prereq" as const) : ("supports" as const),
          relationText: relationLabel[e.kind],
          reason: e.reason,
        };
      })
      .filter((item): item is NonNullable<typeof item> => Boolean(item));
  }, [focus, map.edges, map.nodes]);
  useEffect(() => {
    if (viewMode !== "graph" || !selected || !flow) return;
    // The bottom card changes canvas height. Keep the selected node in the
    // remaining visible canvas instead of letting the card cover its anchor.
    const frame = requestAnimationFrame(() => {
      const point = positionsRef.current[selected];
      const canvas = canvasRef.current;
      const zoom = Math.max(.85, flow.getZoom());
      if (point && canvas) void flow.setViewport({ x: canvas.clientWidth / 2 - (point.x + 97) * zoom, y: canvas.clientHeight / 2 - (point.y + 64) * zoom, zoom }, { duration: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : 240 });
    });
    return () => cancelAnimationFrame(frame);
  }, [selected, flow, viewMode]);
  return <div className={styles.workspace}>
    <KnowledgeMapProgress count={generation.map?.nodes.length ?? 0} total={plan?.nodes.length ?? (complete ? map.nodes.length : null)} complete={complete} error={error} latest={rootPreview ? undefined : map.nodes.at(-1)?.title} rootPreview={rootPreview} retry={retry}/>
    {viewMode === "graph" ? <div ref={canvasRef} className={styles.canvas} aria-label={t("可拖拽的知识图谱")} onKeyDown={event => { if (event.key === "Enter" && event.target instanceof HTMLElement && event.target.classList.contains("react-flow__node")) { const id = event.target.getAttribute("data-id"); if (id && map.nodes.some(n => n.id === id)) setSelected(id); } }}>
      <ReactFlow<ConceptNode> nodes={nodes} edges={edges} nodeTypes={nodeTypes} proOptions={proOptions} onNodesChange={changes} onNodeClick={(_, node) => { if (!node.data.pending && !node.data.preview) setSelected(node.id); }} onPaneClick={() => setSelected(null)} onNodeDragStop={() => { persist(); setAnnouncement("节点位置已调整"); }} onInit={instance => {
        setFlow(instance);
        const width = canvasRef.current?.clientWidth || window.innerWidth;
        const zoom = Math.min(1, (width - 40) / 426);
        void instance.setViewport({ x: width / 2 - 97 * zoom, y: 90, zoom });
        setZoom(Math.round(zoom * 100));
      }} onMoveStart={event => { if (event) interacted.current = true; }} onMoveEnd={(_, viewport) => { setZoom(Math.round(viewport.zoom * 100)); persist(viewport); }}
        minZoom={.25} maxZoom={1.8} nodeDragThreshold={8} nodeClickDistance={6} nodesConnectable={false} edgesReconnectable={false} deleteKeyCode={noDelete} zoomOnDoubleClick={false} panOnScroll zoomOnScroll={false} zoomOnPinch panOnDrag selectionOnDrag={false} autoPanOnNodeDrag={!touchNarrow} preventScrolling ariaLabelConfig={{ "node.a11yDescription.default": "按回车查看知识，使用方向键移动节点，按 Escape 取消选择。" }}>
        <Background color="#bdcfc5" gap={24} size={1}/>
      </ReactFlow>
      <KnowledgeMapActivity active={!complete && !error} count={generation.map?.nodes.length ?? 0} total={plan?.nodes.length ?? null}/>
      <div className={styles.tools} role="group" aria-label={t("图谱视图工具")}><button aria-label={t("缩小图谱")} onClick={() => { interacted.current = true; void flow?.zoomOut({ duration: duration() }); }}>−</button><span className={styles.zoomReadout}>{zoom}%</span><button aria-label={t("放大图谱")} onClick={() => { interacted.current = true; void flow?.zoomIn({ duration: duration() }); }}>＋</button><i/><button disabled={!map.nodes.length} onClick={() => { interacted.current = true; recoverView(); }}>{t("查看全图")}</button><button className={touchNarrow ? styles.desktopOnlyTool : ""} disabled={!map.nodes.length} onClick={() => { interacted.current = true; const arranged = plan ? slots : arrangeConcepts(map); positionsRef.current = arranged; setPositions(arranged); setAnnouncement("已恢复整齐布局，知识关系没有改变。"); recoverView(); }}>{t("整理")}</button><KnowledgeMapExport map={generation.map ?? emptyMap} positions={placed} complete={complete} nodeTypes={nodeTypes} problemText={snapshot.session.problem.text} mastery={mastery} stuckIds={stuckIds}/></div>
      <div className={styles.hint}>{t(touchNarrow ? "点卡片看详解 · 拖空白移动 · 双指缩放" : "拖节点排布 · 拖空白移动 · 双指缩放")}</div>
    </div> : <KnowledgeMapPathView map={map} selected={selected} mastery={mastery} stuckIds={stuckIds} complete={complete} rootPreview={rootPreview} onSelect={setSelected}/>}
    {focus && (() => {
      const focusMastery = mastery[focus.id] ?? "unseen";
      const focusStuck = stuckIds.has(focus.id);
      const headerBadge = focusMastery === "mastered"
        ? <span className={`${styles.sheetStatusPill} ${styles.sheetStatusMastered}`}>✓ {t("已过关")}</span>
        : focusStuck
          ? <span className={`${styles.sheetStatusPill} ${styles.sheetStatusStuck}`}>● {t("本题卡点")}</span>
          : focusMastery === "weak"
            ? <span className={`${styles.sheetStatusPill} ${styles.sheetStatusWeak}`}>⚑ {t("已标薄弱")}</span>
            : null;
      return (
        <KnowledgeDetailSheet
          key={focus.id}
          title={focus.title}
          badge={headerBadge}
          breadcrumb={previousConcept ? { label: previousConcept.title, onBack: navigateBackInSheet } : null}
          tabs={
            <div className={styles.detailTabGroup} role="tablist" aria-label={t("知识卡片视图")}>
              <button
                type="button"
                role="tab"
                aria-selected={detailTab === "learn"}
                className={detailTab === "learn" ? styles.detailTabActive : ""}
                onClick={() => setDetailTab("learn")}
              >
                {t("看懂原理")}
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={detailTab === "practice"}
                className={detailTab === "practice" ? styles.detailTabActive : ""}
                onClick={() => setDetailTab("practice")}
              >
                {t("1 题秒测")}
                {focusMastery === "mastered" && <span className={styles.detailTabCheck} aria-hidden="true">✓</span>}
              </button>
            </div>
          }
          footer={
            <div className={styles.stickyActionBar}>
              <div className={styles.stickyMasteryRow} role="group" aria-label={t("知识点掌握标记")}>
                <button
                  type="button"
                  aria-pressed={focusMastery === "mastered"}
                  className={`${styles.stickyBtn} ${focusMastery === "mastered" ? styles.stickyBtnMastered : ""}`}
                  onClick={() => {
                    const nextStatus = focusMastery === "mastered" ? "unseen" : "mastered";
                    setConceptMastery(focus.id, nextStatus);
                    setAnnouncement(nextStatus === "mastered" ? `已点亮“${focus.title}”过关状态` : `已重置“${focus.title}”标记`);
                  }}
                >
                  {focusMastery === "mastered" ? `✓ ${t("已过关")}` : `✓ ${t("我懂了")}`}
                </button>
                <button
                  type="button"
                  aria-pressed={focusMastery === "weak"}
                  className={`${styles.stickyBtn} ${focusMastery === "weak" ? styles.stickyBtnWeak : ""}`}
                  onClick={() => {
                    const nextStatus = focusMastery === "weak" ? "unseen" : "weak";
                    setConceptMastery(focus.id, nextStatus);
                    setAnnouncement(nextStatus === "weak" ? `已将“${focus.title}”标记为薄弱` : `已重置“${focus.title}”标记`);
                  }}
                >
                  {focusMastery === "weak" ? `⚑ ${t("已标薄弱")}` : `⚑ ${t("标为薄弱")}`}
                </button>
              </div>
              {onAskConcept && (
                <button
                  type="button"
                  disabled={askDisabled}
                  className={`knowledge-ask-back-sticky ${styles.stickyAskBtn}`}
                  onClick={() => onAskConcept(focus)}
                >
                  <span>{askDisabled ? t("等待当前讲解完成后可细讲") : t("不太懂这个点，让小逗号细讲")}</span>
                  {!askDisabled && <span aria-hidden="true">→</span>}
                </button>
              )}
            </div>
          }
          onClose={() => setSelected(null)}
        >
          <KnowledgeExplanation
            key={`${cacheKey}:${focus.id}`}
            focus={focus}
            map={map}
            stateToken={stateToken}
            cacheKey={cacheKey}
            partial={!complete}
            mastery={focusMastery}
            isStuckPoint={focusStuck}
            activeTab={detailTab}
            hideInlineActions
            nextConcept={nextRecommended ? { id: nextRecommended.id, title: nextRecommended.title } : null}
            onJumpNext={navigateToConcept}
            historyNode={focusHistoryNode}
            onOpenWeakMap={onOpenWeakMap}
            onMasteryChange={nextStatus => {
              setConceptMastery(focus.id, nextStatus);
              setAnnouncement(nextStatus === "mastered" ? `已点亮“${focus.title}”过关状态` : nextStatus === "weak" ? `已将“${focus.title}”标记为薄弱` : `已重置“${focus.title}”标记`);
            }}
            onAskConcept={onAskConcept}
            askDisabled={askDisabled}
          />
          {detailTab === "learn" && (focusRelatedLinks.length > 0 || nextRecommended) && (
            <section className={`knowledge-roam-section ${styles.roamSection}`} aria-label={t("知识漫游导航")}>
              {focusRelatedLinks.length > 0 && (
                <>
                  <h3 className={styles.roamHeading}>{t("顺着图谱继续看")}</h3>
                  <div className={styles.roamList}>
                    {focusRelatedLinks.map(item => {
                      const targetMastery = mastery[item.target.id] ?? "unseen";
                      const targetStuck = stuckIds.has(item.target.id);
                      return (
                        <button
                          key={item.key}
                          type="button"
                          className={`knowledge-roam-card ${styles.roamCard}`}
                          onClick={() => navigateToConcept(item.target.id)}
                        >
                          <div className={styles.roamCardTop}>
                            <span className={`${styles.roamDirPill} ${item.direction === "prereq" ? styles.roamDirPrereq : styles.roamDirSupports}`}>
                              {item.direction === "prereq" ? t("先看前置") : t("它支撑了")}
                            </span>
                            <strong className={styles.roamTargetTitle}>{item.target.title}</strong>
                            {targetMastery === "mastered" ? (
                              <span className={styles.roamMiniMastered}>✓</span>
                            ) : targetStuck ? (
                              <span className={styles.roamMiniStuck}>●</span>
                            ) : targetMastery === "weak" ? (
                              <span className={styles.roamMiniWeak}>⚑</span>
                            ) : null}
                            <span className={styles.roamArrow} aria-hidden="true">→</span>
                          </div>
                          <div className={styles.roamReason}>
                            <span>{t(item.relationText)} · </span>
                            <RichLearningText text={item.reason} compact/>
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </>
              )}
              {nextRecommended && (
                <button
                  type="button"
                  className={`knowledge-next-recommended ${styles.nextRecBtn}`}
                  onClick={() => navigateToConcept(nextRecommended.id)}
                >
                  <span className={styles.nextRecCopy}>
                    <small>{t("推荐下一待攻克")}</small>
                    <strong>{nextRecommended.title}</strong>
                  </span>
                  <span aria-hidden="true">→</span>
                </button>
              )}
            </section>
          )}
        </KnowledgeDetailSheet>
      );
    })()}
    <footer className={styles.footer}>
      <div className={styles.footerMain}>
        {notebookFeedback ? <strong>{notebookFeedback}</strong> : <span>{notice ? t(notice) : t("每次进入自动整理 · 浏览图谱不改变学习进度")}</span>}
        <span>{t("AI 整理，请结合原题理解")}</span>
      </div>
      {generation.map && generation.map.nodes.length > 0 && (
        <button
          type="button"
          className={`knowledge-map-save-notebook ${styles.saveNotebookBtn} ${notebookState === "saved" ? styles.saveNotebookBtnDone : ""}`}
          disabled={notebookState === "saving"}
          onClick={() => void saveToNotebook()}
        >
          {notebookState === "saving"
            ? t("正在收入…")
            : notebookState === "saved"
              ? t("已收入错题本 ✓")
              : weakConcepts.length > 0
                ? t("带 {count} 个薄弱点入错题本", { count: weakConcepts.length })
                : t("收入错题本")}
        </button>
      )}
    </footer><p role="status" className={styles.sr}>{t(announcement)}</p>
  </div>;
}
