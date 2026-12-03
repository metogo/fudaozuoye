"use client";

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  aggregatePersonalWeakKnowledgeProfile,
  buildTargetedPracticeSheetSelection,
  findConceptHistoryInProfile,
  notebookSubjectLabel,
  type NotebookProfileSourceItem,
} from "@/lib/learning/weak-knowledge-profile";
import type { PracticeSheetDifficulty, PracticeSheetSourceItem } from "@/lib/learning/practice-sheet";
import type { Subject } from "@/lib/learning/types";
import { readAllNotebookProfileItems } from "@/lib/browser/sheet-notebook-bridge";
import { CloseIcon } from "./icons";
import { useUiText } from "./ui-language";
import styles from "./weak-knowledge-map.module.css";

export interface WeakMapPracticeLaunchPayload {
  items: PracticeSheetSourceItem[];
  subject: Subject | "mixed";
  difficulty: PracticeSheetDifficulty;
  title: string;
  focusConcepts: string[];
}

export interface WeakKnowledgeMapModalProps {
  onClose: () => void;
  onLaunchPracticeSheet: (payload: WeakMapPracticeLaunchPayload) => void;
  /** Optional custom loader for testing or embedding. */
  loadItems?: () => Promise<{ items: NotebookProfileSourceItem[]; source: "cloud" | "local" | "empty" }>;
  /** Optional initial subject filter. */
  initialSubject?: string;
  /** Optional initial concept title to pre-select when jumping from a single-problem map node. */
  initialConceptTitle?: string;
}

const MAX_SELECT_CONCEPTS = 3;

export function WeakKnowledgeMapModal({
  onClose,
  onLaunchPracticeSheet,
  loadItems = readAllNotebookProfileItems,
  initialSubject = "all",
  initialConceptTitle,
}: WeakKnowledgeMapModalProps) {
  const t = useUiText();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [items, setItems] = useState<NotebookProfileSourceItem[]>([]);
  const [dataSource, setDataSource] = useState<"cloud" | "local" | "empty">("empty");
  const [subject, setSubject] = useState<string>(initialSubject);
  const [days, setDays] = useState<number | null>(null);
  const [selectedKeys, setSelectedKeys] = useState<string[]>([]);
  const [difficulty, setDifficulty] = useState<PracticeSheetDifficulty>("same");
  const [limitNotice, setLimitNotice] = useState("");

  useLayoutEffect(() => {
    const el = dialogRef.current;
    const opener = document.activeElement;
    if (el && !el.open) el.showModal();
    el?.focus({ preventScroll: true });
    return () => {
      if (el?.open) el.close();
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus({ preventScroll: true });
    };
  }, []);

  useEffect(() => {
    let active = true;
    const timer = window.setTimeout(() => {
      void loadItems()
        .then((res) => {
          if (!active) return;
          setItems(res.items);
          setDataSource(res.source);
          setError("");
        })
        .catch(() => {
          if (!active) return;
          setError("暂时无法读取错题本数据，请稍后重试。");
        })
        .finally(() => {
          if (active) setLoading(false);
        });
    }, 0);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [loadItems, attempt]);

  const retryLoad = () => {
    setLoading(true);
    setError("");
    setAttempt((n) => n + 1);
  };

  const profile = useMemo(
    () => aggregatePersonalWeakKnowledgeProfile(items, { subject, days }),
    [items, subject, days],
  );

  // Keep selected keys strictly within currently visible nodes
  const validSelectedKeys = useMemo(() => {
    const visibleSet = new Set(profile.nodes.map((n) => n.key));
    return selectedKeys.filter((key) => visibleSet.has(key));
  }, [profile.nodes, selectedKeys]);

  // Auto-select matched initial concept or top high-priority node on first load when nothing is selected yet
  const effectiveSelectedKeys = useMemo(() => {
    if (validSelectedKeys.length > 0) return validSelectedKeys;
    if (initialConceptTitle) {
      const matched = findConceptHistoryInProfile(profile, initialConceptTitle);
      if (matched) return [matched.key];
    }
    return profile.nodes.length > 0 ? [profile.nodes[0].key] : [];
  }, [validSelectedKeys, profile, initialConceptTitle]);

  const toggleConcept = (key: string) => {
    setLimitNotice("");
    setSelectedKeys((prev) => {
      const visibleSet = new Set(profile.nodes.map((n) => n.key));
      const existingVisible = prev.filter((k) => visibleSet.has(k));
      const base = existingVisible.length > 0 ? existingVisible : effectiveSelectedKeys;
      if (base.includes(key)) {
        return base.filter((k) => k !== key);
      }
      if (base.length >= MAX_SELECT_CONCEPTS) {
        setLimitNotice(t("一次专项巩固卷最多同时选 {max} 个薄弱知识点，聚焦攻克效果更好。", { max: MAX_SELECT_CONCEPTS }));
        return base;
      }
      return [...base, key];
    });
  };

  const selection = useMemo(
    () => buildTargetedPracticeSheetSelection(effectiveSelectedKeys, profile, items, 8),
    [effectiveSelectedKeys, profile, items],
  );

  const selectedNodes = useMemo(
    () => profile.nodes.filter((n) => effectiveSelectedKeys.includes(n.key)),
    [profile.nodes, effectiveSelectedKeys],
  );

  const close = () => {
    dialogRef.current?.close();
    onClose();
  };

  const handleLaunch = () => {
    if (selection.items.length === 0) return;
    close();
    onLaunchPracticeSheet({
      items: selection.items,
      subject: selection.subject,
      difficulty,
      title: selection.title,
      focusConcepts: selection.focusConcepts,
    });
  };

  if (typeof document === "undefined") return null;

  return createPortal(
    <dialog
      ref={dialogRef}
      tabIndex={-1}
      className={`weak-knowledge-map-dialog ${styles.page}`}
      aria-labelledby="weak-map-title"
      onCancel={(e) => {
        e.preventDefault();
        close();
      }}
    >
      <header className={styles.header}>
        <button type="button" onClick={close} aria-label={t("关闭薄弱知识图谱")} className={styles.backBtn}>
          <CloseIcon className={styles.closeSvg} />
        </button>
        <div className={styles.headerTitle}>
          <h1 id="weak-map-title">{t("个人高频薄弱知识图谱")}</h1>
          <p>
            {dataSource === "cloud"
              ? t("云端错题本实时聚合 · 点击薄弱点一键出卷")
              : t("本机错题本聚合 · 点击薄弱点一键出卷")}
          </p>
        </div>
        <span aria-hidden="true" />
      </header>

      <div className={styles.body}>
        {loading ? (
          <div className={styles.stateBox} role="status">
            <span className={styles.spinner} aria-hidden="true" />
            <p>{t("正在汇总错题本中的高频薄弱知识点…")}</p>
          </div>
        ) : error ? (
          <div className={styles.stateBox} role="alert">
            <p>{t(error)}</p>
            <button type="button" className={styles.retryBtn} onClick={retryLoad}>
              {t("重试加载")}
            </button>
          </div>
        ) : profile.totalQuestions === 0 && subject === "all" && days === null ? (
          <div className={styles.emptyBox}>
            <strong>{t("错题本里还没有记录")}</strong>
            <p>{t("先通过「整页批改」或单题「知识图谱」把错题和薄弱点收入错题本，这里会自动汇聚成孩子的个人高频薄弱图谱。")}</p>
          </div>
        ) : (
          <div className={styles.content}>
            {/* Summary Metrics */}
            <section className={styles.summaryBar} aria-label={t("薄弱学情概览")}>
              <div className={styles.metric}>
                <strong>{profile.nodes.length}</strong>
                <span>{t("薄弱知识点")}</span>
              </div>
              <div className={styles.metric}>
                <strong>{profile.unresolvedQuestions}</strong>
                <span>{t("待攻克错题")}</span>
              </div>
              <div className={styles.metric}>
                <strong>{profile.totalQuestions}</strong>
                <span>{t("当前范围错题")}</span>
              </div>
            </section>

            {/* Filters */}
            <div className={styles.filterRow}>
              <div className={styles.chipGroup} role="group" aria-label={t("按学科筛选")}>
                <button
                  type="button"
                  aria-pressed={subject === "all"}
                  className={`${styles.chip} ${subject === "all" ? styles.chipActive : ""}`}
                  onClick={() => setSubject("all")}
                >
                  {t("全部学科")}
                </button>
                {profile.subjects.map((sub) => (
                  <button
                    key={sub}
                    type="button"
                    aria-pressed={subject === sub}
                    className={`${styles.chip} ${subject === sub ? styles.chipActive : ""}`}
                    onClick={() => setSubject(sub)}
                  >
                    {t(notebookSubjectLabel(sub))}
                  </button>
                ))}
              </div>
              <div className={styles.chipGroup} role="group" aria-label={t("按时间筛选")}>
                {([
                  [null, "全部时间"],
                  [7, "近 7 天"],
                  [30, "近 30 天"],
                ] as const).map(([val, label]) => (
                  <button
                    key={String(val)}
                    type="button"
                    aria-pressed={days === val}
                    className={`${styles.chip} ${days === val ? styles.chipActive : ""}`}
                    onClick={() => setDays(val)}
                  >
                    {t(label)}
                  </button>
                ))}
              </div>
            </div>

            {/* Shared Foundation Insight */}
            {profile.sharedFoundations.length > 0 && (
              <section className={styles.insightCard} aria-label={t("共同前置薄弱根因")}>
                <span className={styles.insightEyebrow}>✦ {t("跨题根因洞察")}</span>
                {profile.sharedFoundations.map((insight) => (
                  <div key={insight.foundationKey} className={styles.insightRow}>
                    <p>
                      {t("「{foundation}」同时支撑了 {parents}，优先补牢这个前置基础，能一举打通多类错题。", {
                        foundation: insight.foundationTitle,
                        parents: insight.supportedTitles.map((name) => `「${name}」`).join("、"),
                      })}
                    </p>
                    {profile.nodes.some((n) => n.key === insight.foundationKey) && (
                      <button
                        type="button"
                        className={styles.insightSelectBtn}
                        onClick={() => setSelectedKeys([insight.foundationKey])}
                      >
                        {t("选中攻克")}
                      </button>
                    )}
                  </div>
                ))}
              </section>
            )}

            {/* Weak Concept Heatmap Grid */}
            {profile.nodes.length === 0 ? (
              <div className={styles.emptyBox}>
                <strong>{t("当前筛选范围内暂无可汇总的薄弱知识标签")}</strong>
                <p>
                  {profile.untaggedQuestions > 0
                    ? t("该范围有 {count} 道错题暂未标记知识点。打开单题「知识图谱」标为薄弱或通过「整页批改」收录后，这里会自动展示。", {
                        count: profile.untaggedQuestions,
                      })
                    : t("可以切换「全部学科」或「全部时间」查看其他错题记录。")}
                </p>
              </div>
            ) : (
              <>
                <div className={styles.sectionHead}>
                  <h2>{t("高频薄弱知识节点")}</h2>
                  <span>{t("点击选择 1–{max} 个节点生成专项巩固卷", { max: MAX_SELECT_CONCEPTS })}</span>
                </div>
                {limitNotice && (
                  <p className={styles.limitNotice} role="status">
                    {limitNotice}
                  </p>
                )}
                <div className={styles.nodeGrid} role="list" aria-label={t("高频薄弱知识点列表")}>
                  {profile.nodes.map((node) => {
                    const isSelected = effectiveSelectedKeys.includes(node.key);
                    const relatedDeps = profile.edges.filter(
                      (e) => e.fromKey === node.key || e.toKey === node.key,
                    );
                    const riskLabel =
                      node.riskLevel === "high"
                        ? t("高频薄弱")
                        : node.riskLevel === "medium"
                          ? t("待巩固")
                          : t("轻度留意");
                    return (
                      <div key={node.key} role="listitem">
                      <button
                        type="button"
                        data-weak-node={node.key}
                        data-risk={node.riskLevel}
                        aria-pressed={isSelected}
                        className={`${styles.nodeCard} ${styles[`risk_${node.riskLevel}`]} ${isSelected ? styles.nodeCardSelected : ""}`}
                        onClick={() => toggleConcept(node.key)}
                      >
                        <div className={styles.nodeTop}>
                          <span className={`${styles.riskPill} ${styles[`pill_${node.riskLevel}`]}`}>
                            {riskLabel}
                          </span>
                          <span className={styles.checkDot} aria-hidden="true">
                            {isSelected ? "✓" : ""}
                          </span>
                        </div>
                        <strong className={styles.nodeTitle}>{node.title}</strong>
                        <div className={styles.nodeStats}>
                          <span>{t("关联 {count} 题", { count: node.questionCount })}</span>
                          {node.unresolvedCount > 0 && (
                            <em>{t("{count} 题未订正", { count: node.unresolvedCount })}</em>
                          )}
                          <span>{t("累计错 {count} 次", { count: node.mistakeTotal })}</span>
                        </div>
                        {node.sampleReasons[0] && (
                          <p className={styles.nodeReason}>{node.sampleReasons[0]}</p>
                        )}
                        {relatedDeps.length > 0 && (
                          <div className={styles.nodeDeps}>
                            {relatedDeps.slice(0, 2).map((edge) => (
                              <span key={`${edge.fromKey}->${edge.toKey}`}>
                                {edge.fromKey === node.key
                                  ? `${t("依赖")} ${edge.toTitle}`
                                  : `${t("支撑")} ${edge.fromTitle}`}
                              </span>
                            ))}
                          </div>
                        )}
                      </button>
                      </div>
                    );
                  })}
                </div>

                {profile.untaggedQuestions > 0 && (
                  <p className={styles.boundaryNote}>
                    {t("另有 {count} 道历史错题未含知识标签，未计入本次图谱统计（不虚构知识点）。", {
                      count: profile.untaggedQuestions,
                    })}
                  </p>
                )}

                {/* Selected Nodes -> Linked Mistakes Preview */}
                {selectedNodes.length > 0 && (
                  <section className={styles.linkedBox} aria-label={t("已选薄弱点关联错题")}>
                    <h3>
                      {t("已选「{names}」· 命中 {count} 道关联错题", {
                        names: selectedNodes.map((n) => n.title).join(" + "),
                        count: selection.items.length,
                      })}
                    </h3>
                    <ul className={styles.linkedList}>
                      {selection.items.slice(0, 5).map((item) => (
                        <li key={item.id}>
                          <span className={item.status === "correct" ? styles.qStateDone : styles.qStateTodo}>
                            {item.status === "correct" ? t("已订正") : t("待订正")}
                          </span>
                          <p>{item.questionText}</p>
                        </li>
                      ))}
                    </ul>
                  </section>
                )}
              </>
            )}
          </div>
        )}
      </div>

      {profile.nodes.length > 0 && (
        <footer className={styles.dock}>
          <div className={styles.dockTop}>
            <span className={styles.dockMeta}>
              {t("已选 {concepts} 个薄弱点 · 自动匹配 {questions} 道关联错题出卷", {
                concepts: selectedNodes.length,
                questions: selection.items.length,
              })}
            </span>
            <div className={styles.diffSwitch} role="radiogroup" aria-label={t("巩固卷难度")}>
              <button
                type="button"
                role="radio"
                aria-checked={difficulty === "same"}
                className={difficulty === "same" ? styles.diffActive : ""}
                onClick={() => setDifficulty("same")}
              >
                {t("同难度")}
              </button>
              <button
                type="button"
                role="radio"
                aria-checked={difficulty === "step_up"}
                className={difficulty === "step_up" ? styles.diffActive : ""}
                onClick={() => setDifficulty("step_up")}
              >
                {t("进阶提优")}
              </button>
            </div>
          </div>
          <button
            type="button"
            disabled={selection.items.length === 0}
            className={styles.ctaBtn}
            onClick={handleLaunch}
          >
            {selection.focusConcepts.length > 0
              ? t("✦ 专攻「{name}」一键生成周末巩固卷 →", {
                  name:
                    selection.focusConcepts.length === 1
                      ? selection.focusConcepts[0]
                      : `${selection.focusConcepts[0]}等${selection.focusConcepts.length}项`,
                })
              : t("请先点击选择一个薄弱知识点")}
          </button>
        </footer>
      )}
    </dialog>,
    document.body,
  );
}
