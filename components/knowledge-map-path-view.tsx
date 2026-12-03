"use client";

import { useMemo } from "react";
import {
  buildKnowledgeLearningPath,
  relationLabel,
  type ConceptMasteryMap,
  type ProblemKnowledgeMap,
} from "@/lib/learning/knowledge-map";
import { RichLearningText } from "./lazy-rich-learning-text";
import { useUiText } from "./ui-language";
import styles from "./problem-knowledge-map.module.css";

export interface KnowledgeMapPathViewProps {
  map: ProblemKnowledgeMap;
  selected: string | null;
  mastery: ConceptMasteryMap;
  stuckIds: ReadonlySet<string>;
  complete: boolean;
  rootPreview?: boolean;
  onSelect: (id: string) => void;
}

export function KnowledgeMapPathView({
  map,
  selected,
  mastery,
  stuckIds,
  complete,
  rootPreview = false,
  onSelect,
}: KnowledgeMapPathViewProps) {
  const t = useUiText();
  const stages = useMemo(() => buildKnowledgeLearningPath(map), [map]);
  const masteredCount = useMemo(
    () => map.nodes.filter(n => mastery[n.id] === "mastered").length,
    [map.nodes, mastery],
  );
  const unresolvedStuckCount = useMemo(
    () => map.nodes.filter(n => stuckIds.has(n.id) && mastery[n.id] !== "mastered").length,
    [map.nodes, stuckIds, mastery],
  );

  if (!stages.length) {
    return (
      <div className={`knowledge-map-path-view ${styles.pathView}`} aria-label={t("闯关路径视图")}>
        <div className={styles.pathEmpty}>
          <p>{t("正在按由浅入深的顺序梳理闯关路径…")}</p>
        </div>
      </div>
    );
  }

  return (
    <div className={`knowledge-map-path-view ${styles.pathView}`} aria-label={t("闯关路径视图")}>
      <div className={styles.pathOverview}>
        <div className={styles.pathOverviewText}>
          <strong>{t("由基础到本题 · 逐关攻克")}</strong>
          <span>
            {t("已过关 {done} / {total} 个知识点", { done: masteredCount, total: map.nodes.length })}
            {unresolvedStuckCount > 0 ? ` · ${t("{count} 个卡点待攻克", { count: unresolvedStuckCount })}` : ""}
          </span>
        </div>
        {!complete && <span className={styles.pathLiveTag}>{t("持续补充中")}</span>}
      </div>

      <ol className={styles.pathStageList}>
        {stages.map((stage, stageIdx) => {
          const isLast = stageIdx === stages.length - 1;
          const stageLabel = stage.isCore
            ? t("最终关 · 攻克本题核心")
            : stageIdx === 0
              ? t("第 {step} 关 · 先打牢底层基础", { step: stage.stepNumber })
              : t("第 {step} 关 · 进阶串联", { step: stage.stepNumber });
          return (
            <li key={stage.rank} className={styles.pathStage}>
              <div className={styles.pathRail} aria-hidden="true">
                <span className={`${styles.pathStepDot} ${stage.isCore ? styles.pathStepDotCore : ""}`}>{stage.stepNumber}</span>
                {!isLast && <i className={styles.pathRailLine} />}
              </div>
              <div className={styles.pathStageBody}>
                <div className={styles.pathStageTitle}>{stageLabel}</div>
                <div className={styles.pathCards}>
                  {stage.nodes.map(node => {
                    const status = mastery[node.id] ?? "unseen";
                    const isMastered = status === "mastered";
                    const isStuck = stuckIds.has(node.id) && !isMastered;
                    const isWeak = status === "weak" && !isMastered;
                    const isSelected = selected === node.id;
                    const supports = stage.supportsByNodeId[node.id] ?? [];
                    const primarySupport = supports[0];
                    return (
                      <button
                        key={node.id}
                        type="button"
                        disabled={rootPreview}
                        data-path-node={node.id}
                        data-mastery={status}
                        data-stuck={isStuck ? "true" : undefined}
                        className={`${styles.pathCard} ${stage.isCore ? styles.pathCardCore : ""} ${isMastered ? styles.pathCardMastered : isStuck ? styles.pathCardStuck : isWeak ? styles.pathCardWeak : ""} ${isSelected ? styles.pathCardSelected : ""}`}
                        onClick={() => { if (!rootPreview) onSelect(node.id); }}
                      >
                        <div className={styles.pathCardTop}>
                          <strong className={styles.pathCardName}>
                            <RichLearningText text={node.title} compact />
                          </strong>
                          {isMastered ? (
                            <span className={`${styles.nodeBadge} ${styles.nodeBadgeMastered}`}>
                              <i aria-hidden="true">✓</i>{t("已过关")}
                            </span>
                          ) : isStuck ? (
                            <span className={`${styles.nodeBadge} ${styles.nodeBadgeStuck}`}>
                              <i aria-hidden="true">●</i>{isWeak ? t("卡点 · 待巩固") : t("本题卡点")}
                            </span>
                          ) : isWeak ? (
                            <span className={`${styles.nodeBadge} ${styles.nodeBadgeWeak}`}>
                              <i aria-hidden="true">⚑</i>{t("待巩固")}
                            </span>
                          ) : (
                            <span className={styles.pathCardArrow} aria-hidden="true">↗</span>
                          )}
                        </div>
                        {isStuck && node.stuckReason && (
                          <p className={styles.pathStuckReason}>{node.stuckReason}</p>
                        )}
                        {primarySupport ? (
                          <p className={styles.pathSupportNote}>
                            <span>{t(relationLabel[primarySupport.kind])}</span>
                            <em>→ {primarySupport.parentTitle}：</em>
                            {primarySupport.reason}
                          </p>
                        ) : node.evidence ? (
                          <p className={styles.pathEvidenceNote}>{t("对应条件：{evidence}", { evidence: node.evidence })}</p>
                        ) : null}
                      </button>
                    );
                  })}
                </div>
              </div>
            </li>
          );
        })}
      </ol>
    </div>
  );
}
