"use client";

/* eslint-disable @next/next/no-img-element */

import { useUiText } from "./ui-language";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { BaseEdge, EdgeLabelRenderer, ReactFlow, getSmoothStepPath, useNodesInitialized, useReactFlow, type EdgeProps, type NodeTypes } from "@xyflow/react";
import type { ConceptMasteryMap, MapPoint, ProblemKnowledgeMap } from "@/lib/learning/knowledge-map";
import { mapImageFrame } from "@/lib/learning/knowledge-map-image";
import { generateQrSvgPath } from "@/lib/browser/qr-svg";
import { knowledgeMapEdges } from "./knowledge-map-edges";
import styles from "./problem-knowledge-map.module.css";

type Snapshot = {
  map: ProblemKnowledgeMap;
  positions: Record<string, MapPoint>;
  complete: boolean;
  problemText?: string;
  mastery?: ConceptMasteryMap;
  stuckIds?: ReadonlySet<string>;
};
const noop = () => undefined;
const exportProOptions = { hideAttribution: true };
const PRODUCT_QR = generateQrSvgPath("https://fudaozuoye.com", 2);

function isWechatBrowser(): boolean {
  return typeof navigator !== "undefined" && /MicroMessenger/i.test(navigator.userAgent);
}

function summarizeProblemText(raw?: string): string {
  if (!raw) return "";
  const compact = raw.replace(/\s+/g, " ").trim();
  if (!compact) return "";
  return compact.length > 84 ? `${compact.slice(0, 84)}…` : compact;
}

function ExportEdge({ id, sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition, markerEnd, style, label, labelStyle }: EdgeProps) {
  const [path, x, y] = getSmoothStepPath({ sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition });
  return <><BaseEdge id={id} path={path} markerEnd={markerEnd} style={style}/><EdgeLabelRenderer><div className={styles.exportEdgeLabel} style={{ ...labelStyle, transform: `translate(-50%, -50%) translate(${x}px, ${y}px)` }}>{label}</div></EdgeLabelRenderer></>;
}
const exportEdgeTypes = { smoothstep: ExportEdge };

export function KnowledgeMapExport({
  map,
  positions,
  complete,
  nodeTypes,
  problemText,
  mastery,
  stuckIds,
}: Snapshot & { nodeTypes: NodeTypes }) {
  const t = useUiText();
  const [snapshot, setSnapshot] = useState<(Snapshot & { host: Element }) | null>(null);
  const [result, setResult] = useState<{ url: string; filename: string; host: Element } | null>(null);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [error, setError] = useState("");
  const urlRef = useRef<string | null>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const hostRef = useRef<Element | null>(null);
  useEffect(() => () => { if (urlRef.current) URL.revokeObjectURL(urlRef.current); }, []);
  const finish = useCallback((blob: Blob | null, message?: string) => {
    setSnapshot(null);
    if (!blob) { setError(message || "图片导出失败，请重试"); return; }
    const url = URL.createObjectURL(blob);
    urlRef.current = url;
    const filename = `本题知识图谱-${new Date().toISOString().replace(/[:.]/g, "-")}.png`;
    setResult({ url, filename, host: hostRef.current ?? document.body });
    const inWechat = isWechatBrowser();
    setPreviewOpen(inWechat);
    if (!inWechat) {
      const link = document.createElement("a");
      link.href = url;
      link.download = filename;
      document.body.appendChild(link);
      link.click();
      link.remove();
    }
  }, []);
  const start = () => {
    if (snapshot || !map.nodes.length) return;
    if (urlRef.current) { URL.revokeObjectURL(urlRef.current); urlRef.current = null; }
    setError("");
    setResult(null);
    setPreviewOpen(false);
    const host = buttonRef.current!.closest("dialog") ?? document.body;
    hostRef.current = host;
    setSnapshot({
      map,
      positions: { ...positions },
      complete,
      problemText,
      mastery: mastery ? { ...mastery } : undefined,
      stuckIds: stuckIds ? new Set(stuckIds) : undefined,
      host,
    });
  };
  return <>
    <button ref={buttonRef} className="knowledge-map-export-button" onClick={start} disabled={!map.nodes.length || Boolean(snapshot)} aria-label={t("导出图片")} title={t("导出知识复习卡片，微信内可长按保存")} aria-busy={Boolean(snapshot)}>{snapshot ? t("导出中…") : t("导出图片")}</button>
    {(error || (result && !previewOpen)) && <div className={`knowledge-map-export-notice ${styles.exportNotice}`} role={error ? "alert" : "status"}>{error ? t(error) : <>{t("复习卡已生成 ·")}<button type="button" className={styles.exportNoticeBtn} onClick={() => setPreviewOpen(true)}>{t("查看预览")}</button>{" · "}<a href={result!.url} download={result!.filename}>{t("再次下载")}</a></>}</div>}
    {snapshot && createPortal(<ExportSheet snapshot={snapshot} nodeTypes={nodeTypes} finish={finish}/>, snapshot.host)}
    {result && previewOpen && createPortal(
      <div className={`knowledge-map-export-preview ${styles.exportPreviewBackdrop}`} role="dialog" aria-modal="true" aria-label={t("知识图谱复习卡预览")} onClick={(e) => { if (e.target === e.currentTarget) setPreviewOpen(false); }}>
        <div className={styles.exportPreviewCard}>
          <header className={styles.exportPreviewHeader}>
            <div>
              <strong>{t("知识图谱复习卡已生成")}</strong>
              <p>{t("微信内长按下方图片，可保存到相册或转发给孩子")}</p>
            </div>
            <button type="button" onClick={() => setPreviewOpen(false)} aria-label={t("关闭图片预览")} className={styles.exportPreviewClose}>✕</button>
          </header>
          <div className={styles.exportPreviewImageWrap}>
            <img src={result.url} alt={t("本题知识图谱复习卡")} className={styles.exportPreviewImage}/>
          </div>
          <footer className={styles.exportPreviewActions}>
            <a href={result.url} download={result.filename} className={styles.exportDownloadLink}>{t("再次下载")}</a>
            <button type="button" onClick={() => setPreviewOpen(false)} className={styles.exportCloseBtn}>{t("完成")}</button>
          </footer>
        </div>
      </div>,
      result.host,
    )}
  </>;
}

function ExportSheet({ snapshot, nodeTypes, finish }: { snapshot: Snapshot; nodeTypes: NodeTypes; finish: (blob: Blob | null, message?: string) => void }) {
  const t = useUiText();
  const sheet = useRef<HTMLDivElement>(null);
  const [frame, setFrame] = useState<ReturnType<typeof mapImageFrame> | null>(null);
  const problemSummary = useMemo(() => summarizeProblemText(snapshot.problemText), [snapshot.problemText]);
  const masteredCount = useMemo(
    () => snapshot.map.nodes.filter(n => snapshot.mastery?.[n.id] === "mastered").length,
    [snapshot.map.nodes, snapshot.mastery],
  );
  const focusReviewTitles = useMemo(
    () => snapshot.map.nodes
      .filter(n => (snapshot.mastery?.[n.id] === "weak" || snapshot.stuckIds?.has(n.id)) && snapshot.mastery?.[n.id] !== "mastered")
      .slice(0, 2)
      .map(n => n.title),
    [snapshot.map.nodes, snapshot.mastery, snapshot.stuckIds],
  );
  // Extra header/footer height for the optional problem excerpt + branded review footer.
  const extraChromeHeight = (problemSummary ? 52 : 0) + 46;
  const nodes = useMemo(() => snapshot.map.nodes.map(concept => ({
    id: concept.id,
    type: "concept",
    position: snapshot.positions[concept.id],
    data: {
      concept,
      root: concept.id === snapshot.map.rootId,
      expanded: true,
      childCount: snapshot.map.edges.filter(e => e.from === concept.id).length,
      dimmed: false,
      mastery: snapshot.mastery?.[concept.id],
      stuck: Boolean(snapshot.stuckIds?.has(concept.id)),
      dragLocked: true,
      toggle: noop,
    },
  })), [snapshot]);
  const edges = useMemo(() => knowledgeMapEdges(snapshot.map.edges, null, t), [snapshot, t]);
  useEffect(() => { const timer = setTimeout(() => finish(null, "图片导出超时，请重试"), 30000); return () => clearTimeout(timer); }, [finish]);
  return <div className={styles.exportStage} aria-hidden="true" inert>
    <div ref={sheet} className={`knowledge-map-export-sheet ${styles.exportSheet}`} style={{ width: frame?.width ?? 1024 }}>
      <header>
        <div>
          <strong>{t("本题知识图谱")}</strong>
          <small className={styles.exportSubtitle}>{t("一页知识复习卡 · 让知识连起来")}</small>
        </div>
        <span>
          {snapshot.complete ? t("共 {count} 个知识点", { count: nodes.length }) : t("生成中快照 · 已生成 {count} 个知识点", { count: nodes.length })}
          {masteredCount > 0 ? ` · ${t("已过关 {count} 个", { count: masteredCount })}` : ""}
        </span>
      </header>
      {problemSummary && (
        <div className={styles.exportProblemBar}>
          <span>{t("原题摘要")}</span>
          <p>{problemSummary}</p>
        </div>
      )}
      <div className={styles.canvas} style={{ width: frame?.width ?? 1024, height: frame?.height ?? 768 }}>
        <ReactFlow id="knowledge-map-export" defaultNodes={nodes} defaultEdges={edges} nodeTypes={nodeTypes} edgeTypes={exportEdgeTypes} proOptions={exportProOptions} nodesDraggable={false} nodesConnectable={false} elementsSelectable={false} panOnDrag={false} zoomOnScroll={false} minZoom={1} maxZoom={1}>
          <CaptureSheet sheet={sheet} extraChromeHeight={extraChromeHeight} setFrame={setFrame} finish={finish}/>
        </ReactFlow>
      </div>
      <footer className={styles.exportCardFooter}>
        <div className={styles.exportFooterTips}>
          {focusReviewTitles.length > 0 && (
            <strong>{t("重点回顾：{titles}", { titles: focusReviewTitles.join("、") })}</strong>
          )}
          <span>{t("AI 整理，请结合原题理解")}{!snapshot.complete && t(" · 本图仅包含导出时已生成的内容")}</span>
        </div>
        <div className={styles.exportBrandMark}>
          <div>
            <strong>{t("小逗号 · 专注作业")}</strong>
            <span>fudaozuoye.com</span>
          </div>
          <svg className={styles.exportQr} viewBox={`0 0 ${PRODUCT_QR.viewBoxSize} ${PRODUCT_QR.viewBoxSize}`} shapeRendering="crispEdges" aria-hidden="true">
            <rect width="100%" height="100%" fill="#ffffff"/>
            <path d={PRODUCT_QR.path} fill="#183f31"/>
          </svg>
        </div>
      </footer>
    </div>
  </div>;
}

function CaptureSheet({
  sheet,
  extraChromeHeight,
  setFrame,
  finish,
}: {
  sheet: React.RefObject<HTMLDivElement | null>;
  extraChromeHeight: number;
  setFrame: (frame: ReturnType<typeof mapImageFrame>) => void;
  finish: (blob: Blob | null, message?: string) => void;
}) {
  const initialized = useNodesInitialized();
  const flow = useReactFlow();
  useEffect(() => {
    if (!initialized) return;
    let cancelled = false;
    const capture = async () => {
      await document.fonts.ready;
      if (cancelled || !sheet.current) return;
      const frame = mapImageFrame(
        flow.getNodes().map(n => ({ ...n.position, width: n.measured?.width ?? 0, height: n.measured?.height ?? 0 })),
        extraChromeHeight,
      );
      setFrame(frame);
      await flow.setViewport(frame.viewport);
      // Let the resized canvas, edge labels and marker SVGs commit before taking the snapshot.
      await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
      if (cancelled || !sheet.current) return;
      const { toBlob } = await import("html-to-image");
      const blob = await toBlob(sheet.current, {
        backgroundColor: "#f6f8f4",
        width: frame.width,
        height: frame.sheetHeight,
        pixelRatio: frame.pixelRatio,
        filter: node => !(node instanceof Element && node.matches(".react-flow__attribution,.katex-mathml")),
      });
      if (!cancelled) finish(blob?.size ? blob : null);
    };
    void capture().catch(e => { if (!cancelled) finish(null, e instanceof Error ? e.message : "图片导出失败，请重试"); });
    return () => { cancelled = true; };
  }, [initialized, flow, sheet, extraChromeHeight, setFrame, finish]);
  return null;
}
