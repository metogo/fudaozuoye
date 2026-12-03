"use client";

import { memo } from "react";
import { Handle, Position, type Node, type NodeProps } from "@xyflow/react";
import type { ConceptMastery, MapConcept } from "@/lib/learning/knowledge-map";
import { useUiText } from "./ui-language";
import { RichLearningText } from "./lazy-rich-learning-text";
import { MapActivityDots, MapRootContinuation } from "./knowledge-map-activity";
import styles from "./problem-knowledge-map.module.css";

export type ConceptNode = Node<{
  concept: MapConcept;
  root: boolean;
  expanded: boolean;
  childCount: number;
  dimmed: boolean;
  mastery?: ConceptMastery;
  stuck?: boolean;
  dragLocked?: boolean;
  active?: boolean;
  pending?: boolean;
  preview?: boolean;
  continuing?: boolean;
  stopped?: boolean;
  toggle: (id: string) => void;
}, "concept">;

const Concept = memo(function Concept({ id, data, selected }: NodeProps<ConceptNode>) {
  const t = useUiText();
  if (data.pending) return <div key="pending" className={`knowledge-map-pending ${styles.node} ${styles.pendingNode} ${data.active ? styles.generating : ""}`} data-active={data.active || undefined} data-stopped={Boolean(data.stopped)} aria-label={data.stopped ? t("等待继续整理") : data.root ? t("正在整理本题核心") : t("正在补充知识点")}>
    <Handle type="target" position={Position.Top} isConnectable={false}/>
    <span className={styles.nodeLabel}>{data.root ? t("本题核心") : t("下一个知识点")}{!data.stopped && <MapActivityDots/>}</span>
    <strong>{data.stopped ? t("等待继续整理") : data.root ? t("正在整理本题核心") : t("正在连接知识…")}</strong>
    <span className={styles.skeletonLines} aria-hidden="true"><i/><i/></span>
  </div>;
  const mastery = data.mastery ?? "unseen";
  const isMastered = mastery === "mastered";
  const isStuck = Boolean(data.stuck) && !isMastered;
  const isWeak = mastery === "weak" && !isMastered;
  const badgeText = isMastered
    ? t("已过关")
    : isStuck && isWeak
      ? t("卡点 · 待巩固")
      : isStuck
        ? t("本题卡点")
        : isWeak
          ? t("待巩固")
          : null;
  const stateClass = isMastered ? styles.nodeMastered : isStuck ? styles.nodeStuck : isWeak ? styles.nodeWeak : "";
  return <div className="knowledge-map-concept" style={{ position: "relative" }}>
    <div
      key="ready"
      data-active={data.active || undefined}
      data-mastery={mastery}
      data-stuck={isStuck ? "true" : undefined}
      className={`${styles.node} ${data.root ? styles.core : ""} ${stateClass} ${selected ? styles.selected : ""} ${data.dimmed ? styles.dimmed : ""} ${data.active ? styles.generating : ""}`}
    >
      <Handle type="target" position={Position.Top} isConnectable={false}/>
      <span className={styles.nodeLabel}>
        <span>{data.root ? t("本题核心") : t("关联知识")}</span>
        {!data.dragLocked && <span className={styles.dragGrip} aria-hidden="true">⠿</span>}
      </span>
      {badgeText && (
        <span className={`${styles.nodeBadge} ${isMastered ? styles.nodeBadgeMastered : isStuck ? styles.nodeBadgeStuck : styles.nodeBadgeWeak}`}>
          <i aria-hidden="true">{isMastered ? "✓" : isStuck ? "●" : "⚑"}</i>
          {badgeText}
        </span>
      )}
      <strong><RichLearningText text={data.concept.title} compact/></strong>
      {data.childCount > 0 ? <button className={`nodrag nopan ${styles.expand}`} onClick={(e) => { e.stopPropagation(); data.toggle(id); }} aria-expanded={data.expanded} aria-label={t(data.expanded ? "收起{title}的基础知识" : "展开{title}的基础知识", { title: data.concept.title })}>{data.expanded ? t("收起基础") : t("展开 {count} 个基础", { count: data.childCount })}<span aria-hidden="true">{data.expanded ? "−" : "+"}</span></button> : <span className={styles.leaf}>{t(data.preview ? "正在梳理关联知识" : "点击了解它在本题的作用")}</span>}
      <Handle type="source" position={Position.Bottom} isConnectable={false}/>
    </div>
    {data.continuing && !data.stopped && <MapRootContinuation/>}
  </div>;
});

export const knowledgeMapNodeTypes = { concept: Concept };
