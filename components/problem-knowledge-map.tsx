"use client";

import { useUiText } from "./ui-language";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Background, ReactFlow, applyNodeChanges, type NodeChange, type ReactFlowInstance } from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import { arrangeConcepts, relationLabel, visibleConceptIds, type MapConcept, type ProblemKnowledgeMap } from "@/lib/learning/knowledge-map";
import type { LearningSession } from "@/lib/learning/types";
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
import { saveTutorProblemToNotebook } from "@/lib/browser/sheet-notebook-bridge";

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
  askDisabled,
}: {
  session: LearningSession;
  stateToken: string;
  onClose: () => void;
  initialFocus?: MapFocus;
  onAskConcept?: (concept: MapConcept) => void;
  askDisabled?: boolean;
}) {
  const generation = useKnowledgeMap(session, stateToken);
  return <KnowledgeMapDialog generation={generation} onClose={onClose} initialFocus={initialFocus} onAskConcept={onAskConcept} askDisabled={askDisabled}/>;
}

export function KnowledgeMapDialog({
  generation,
  onClose,
  initialFocus,
  onAskConcept,
  askDisabled = false,
}: {
  generation: ReturnType<typeof useKnowledgeMap>;
  onClose: () => void;
  initialFocus?: MapFocus;
  onAskConcept?: (concept: MapConcept) => void;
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
  return createPortal(<dialog ref={dialog} tabIndex={-1} className={styles.page} aria-labelledby="knowledge-map-title" onCancel={(e) => { e.preventDefault(); close(); }}>
    <header className={styles.header}>
      <button onClick={close} aria-label={t("返回对话")} className={styles.back}><svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="m14 6-6 6 6 6" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"/></svg><span>{t("返回")}</span></button>
      <div className={styles.headerTitle}><h1 id="knowledge-map-title">{t("本题知识图谱")}</h1><p>{t("让知识连起来")}</p></div>
      <div className={styles.viewSwitch} role="group" aria-label={t("切换视图")}>
        <button type="button" aria-pressed={viewMode === "graph"} className={viewMode === "graph" ? styles.viewSwitchActive : ""} onClick={() => setViewMode("graph")}>{t("关系图")}</button>
        <button type="button" aria-pressed={viewMode === "path"} className={viewMode === "path" ? styles.viewSwitchActive : ""} onClick={() => setViewMode("path")}>{t("闯关路径")}</button>
      </div>
    </header>
    <MapCanvas key={`${generation.snapshot.key}:${generation.attempt}:${generation.saved ? "cached" : "live"}`} generation={generation} initialFocus={initialFocus} viewMode={viewMode} onAskConcept={handleAskConcept} askDisabled={askDisabled}/>
  </dialog>, document.body);
}

const emptyMap: ProblemKnowledgeMap = { version: 1, overviewOnly: true, rootId: "pending-core", nodes: [], edges: [] };

function MapCanvas({
  generation,
  initialFocus,
  viewMode,
  onAskConcept,
  askDisabled,
}: {
  generation: ReturnType<typeof useKnowledgeMap>;
  initialFocus?: MapFocus;
  viewMode: "graph" | "path";
  onAskConcept?: (concept: MapConcept) => void;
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
  const setSelected = useCallback((id: string | null) => { interacted.current = true; setSelection({ id }); }, []);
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
    {focus && <KnowledgeDetailSheet key={focus.id} title={focus.title} onClose={() => setSelected(null)}><KnowledgeExplanation key={`${cacheKey}:${focus.id}`} focus={focus} map={map} stateToken={stateToken} cacheKey={cacheKey} partial={!complete} mastery={mastery[focus.id] ?? "unseen"} isStuckPoint={stuckIds.has(focus.id)} onMasteryChange={nextStatus => { setConceptMastery(focus.id, nextStatus); setAnnouncement(nextStatus === "mastered" ? `已点亮“${focus.title}”过关状态` : nextStatus === "weak" ? `已将“${focus.title}”标记为薄弱` : `已重置“${focus.title}”标记`); }} onAskConcept={onAskConcept} askDisabled={askDisabled}/>{focus.evidence && <blockquote><small>{t("对应本题条件")}</small><RichLearningText text={focus.evidence}/></blockquote>}{map.edges.filter(e => e.from === focus.id || e.to === focus.id).map(e => <div className={styles.relation} key={`${e.from}:${e.to}`}><p><strong>{map.nodes.find(n => n.id === e.from)?.title}</strong> → <strong>{map.nodes.find(n => n.id === e.to)?.title}</strong></p><span>{t(relationLabel[e.kind])}</span><RichLearningText text={e.reason}/></div>)}</KnowledgeDetailSheet>}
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
