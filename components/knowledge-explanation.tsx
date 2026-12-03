"use client";

import { useEffect, useState } from "react";
import { parseKnowledgeDetail, type ConceptMastery, type KnowledgeDetail, type MapConcept, type ProblemKnowledgeMap } from "@/lib/learning/knowledge-map";
import type { PersonalWeakConceptNode } from "@/lib/learning/weak-knowledge-profile";
import { RichLearningText } from "./lazy-rich-learning-text";
import { useUiText } from "./ui-language";
import styles from "./knowledge-explanation.module.css";
import { createOptionalLearningFeature } from "./optional-learning-feature";
import type { NodePracticeProps } from "./node-practice";
import { readMapStream } from "@/lib/learning/knowledge-map-stream";
import { knowledgeDetailIdentity } from "@/lib/learning/knowledge-detail-context";
import { learningApiUrl } from "@/lib/learning/api-url";

const NodePractice = createOptionalLearningFeature<NodePracticeProps>(() => import("./node-practice").then(module => ({ default: module.NodePractice })), "知识点小练习");

/** Keyed by question + concept by the parent. Later graph nodes must not restart this request. */
export function KnowledgeExplanation({
  focus: initialFocus,
  map: initialMap,
  stateToken,
  cacheKey,
  partial: initialPartial,
  mastery = "unseen",
  isStuckPoint = false,
  activeTab = "learn",
  hideInlineActions = false,
  nextConcept = null,
  onJumpNext,
  historyNode = null,
  onOpenWeakMap,
  onMasteryChange,
  onAskConcept,
  askDisabled = false,
}: {
  focus: MapConcept;
  map: ProblemKnowledgeMap;
  stateToken: string;
  cacheKey: string;
  partial: boolean;
  mastery?: ConceptMastery;
  isStuckPoint?: boolean;
  activeTab?: "learn" | "practice";
  hideInlineActions?: boolean;
  nextConcept?: { id: string; title: string } | null;
  onJumpNext?: (id: string) => void;
  historyNode?: PersonalWeakConceptNode | null;
  onOpenWeakMap?: (conceptTitle: string) => void;
  onMasteryChange?: (next: ConceptMastery) => void;
  onAskConcept?: (concept: MapConcept) => void;
  askDisabled?: boolean;
}) {
  const t = useUiText();
  const [{ focus, map, partial }] = useState(() => ({ focus: initialFocus, map: initialMap, partial: initialPartial }));
  const [detail, setDetail] = useState<KnowledgeDetail | null>(null);
  const [summary, setSummary] = useState<string | null>(null);
  const [error, setError] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    const key = `${cacheKey}:detail:${focus.id}`;
    const timer = setTimeout(async () => {
      let identity: string;
      try { identity = knowledgeDetailIdentity(map, focus.id); }
      catch { setError(true); return; }
      try {
        const raw = localStorage.getItem(key);
        if (raw && raw.length < 100000) {
          const cached = JSON.parse(raw);
          if (cached.identity === identity) { setDetail(parseKnowledgeDetail(cached.detail)); return; }
        }
      } catch { /* Invalid or unavailable storage cannot block fresh details. */ }
      try {
        const response = await fetch(learningApiUrl("/learning/knowledge-map"), { method: "POST", credentials: "include", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ stateToken, map, nodeId: focus.id, partial, stream: true }), signal: AbortSignal.any([controller.signal, AbortSignal.timeout(30000)]) });
        let parsed: KnowledgeDetail | undefined;
        await readMapStream(response, (event, data) => {
          if (controller.signal.aborted) return;
          const value = data as { summary?: unknown; detail?: unknown };
          if (event === "detail.summary") setSummary(parseKnowledgeDetail({ summary: value.summary, application: "pending" }).summary);
          else if (event === "complete") parsed = parseKnowledgeDetail(value.detail);
        });
        if (!parsed) throw new Error("详情暂未补充");
        if (controller.signal.aborted) return;
        setDetail(parsed);
        try { localStorage.setItem(key, JSON.stringify({ identity, detail: parsed })); } catch { /* Valid content remains visible without caching. */ }
      } catch { if (!controller.signal.aborted) { setSummary(null); setError(true); } }
    }, 0);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [focus, map, stateToken, cacheKey, attempt, partial]);
  const content = detail ?? (!map.overviewOnly ? focus : null);
  const pending = !detail && !error;
  const ready = !pending && !error;
  const showStuckBanner = isStuckPoint && mastery !== "mastered";
  const pitfallTip = detail?.commonMistake && detail.commonMistake !== focus.stuckReason ? detail.commonMistake : "";
  const inPracticeOnly = activeTab === "practice";

  return <div className={`knowledge-explanation ${styles.explanation}`} data-state={error ? "error" : pending ? "loading" : "ready"} data-tab={activeTab}>
    <div className={`${styles.status} ${ready ? styles.statusReady : ""}`} role={error ? "alert" : "status"} aria-label={t("知识讲解")}>
      {pending && <span className={`knowledge-detail-spinner ${styles.spinner}`} aria-hidden="true"/>}
      <span>{t(error ? "补充说明暂未加载，仍可浏览图谱。" : pending ? "正在整理知识讲解" : "知识讲解已就绪")}</span>
      {error && <button type="button" className="knowledge-detail-retry" onClick={() => { setError(false); setAttempt(n => n + 1); }}>{t("重试说明")}</button>}
    </div>

    <div hidden={inPracticeOnly}>
      {historyNode && historyNode.questionCount > 0 && (
        <div className={`knowledge-history-badge ${styles.historyBadge}`}>
          <div className={styles.historyCopy}>
            <strong>{t("错题本历史档案")}</strong>
            <span>
              {historyNode.unresolvedCount > 0
                ? t("已关联 {count} 道错题 · {unresolved} 题未订正", { count: historyNode.questionCount, unresolved: historyNode.unresolvedCount })
                : t("已关联 {count} 道错题 · 累计错 {mistakes} 次", { count: historyNode.questionCount, mistakes: historyNode.mistakeTotal })}
            </span>
          </div>
          {onOpenWeakMap && (
            <button type="button" className={`knowledge-history-open ${styles.historyBtn}`} onClick={() => onOpenWeakMap(historyNode.title)}>
              {t("专攻此考点 →")}
            </button>
          )}
        </div>
      )}

      {showStuckBanner && (
        <div className={`knowledge-stuck-banner ${styles.stuckBanner}`}>
          <strong>● {t("本题卡点")}</strong>
          <span>{focus.stuckReason || t("结合原题作答，这个知识点可能是当前最需要突破的地方。")}</span>
        </div>
      )}

      {!hideInlineActions && onMasteryChange && (
        <div className={`knowledge-mastery-bar ${styles.masteryBar}`} role="group" aria-label={t("知识点掌握标记")}>
          <button
            type="button"
            aria-pressed={mastery === "mastered"}
            className={`${styles.masteryBtn} ${mastery === "mastered" ? styles.masteryBtnActive : ""}`}
            onClick={() => onMasteryChange(mastery === "mastered" ? "unseen" : "mastered")}
          >
            {mastery === "mastered" ? `✓ ${t("已过关")}` : `✓ ${t("我懂了")}`}
          </button>
          <button
            type="button"
            aria-pressed={mastery === "weak"}
            className={`${styles.masteryBtn} ${mastery === "weak" ? styles.masteryBtnWeak : ""}`}
            onClick={() => onMasteryChange(mastery === "weak" ? "unseen" : "weak")}
          >
            {mastery === "weak" ? `⚑ ${t("已标薄弱")}` : `⚑ ${t("标为薄弱")}`}
          </button>
        </div>
      )}

      <section className={`knowledge-detail-section ${styles.section}`} aria-label={t("它是什么")} aria-busy={pending && !content && !summary}>
        <h3 className={styles.heading}>{t("它是什么")}</h3>
        <div className={styles.body}>
          {content || summary ? <div className={`knowledge-detail-content ${styles.content}`}><RichLearningText text={content?.summary ?? summary!}/></div>
            : error ? <p className={styles.unavailable}>{t("等待重试补充")}</p>
              : <div className={`knowledge-detail-skeleton ${styles.skeleton}`} aria-hidden="true"><i/><i/><i/></div>}
        </div>
      </section>

      {pitfallTip && (
        <aside className={`knowledge-pitfall-tip ${styles.pitfallTip}`} aria-label={t("易错提醒")}>
          <strong>{t("易错提醒")}</strong>
          <div className={styles.pitfallBody}><RichLearningText text={pitfallTip} compact/></div>
        </aside>
      )}

      <section className={`knowledge-detail-section ${styles.section}`} aria-label={t("本题怎么用")} aria-busy={pending && !content}>
        <h3 className={styles.heading}>{t("本题怎么用")}</h3>
        {focus.evidence && (
          <blockquote className={`knowledge-inline-evidence ${styles.inlineEvidence}`}>
            <small>{t("对应本题条件")}</small>
            <RichLearningText text={focus.evidence} compact/>
          </blockquote>
        )}
        <div className={styles.body}>
          {content ? <div className={`knowledge-detail-content ${styles.content}`}><RichLearningText text={content.application}/></div>
            : error ? <p className={styles.unavailable}>{t("等待重试补充")}</p>
              : <div className={`knowledge-detail-skeleton ${styles.skeleton}`} aria-hidden="true"><i/><i/><i/></div>}
        </div>
      </section>
    </div>

    <NodePractice
      focus={focus}
      map={map}
      stateToken={stateToken}
      partial={partial}
      autoOpen={inPracticeOnly}
      nextConcept={nextConcept}
      onJumpNext={onJumpNext}
      onOutcome={onMasteryChange ? ({ correct }) => {
        if (correct) onMasteryChange("mastered");
        else if (mastery !== "mastered") onMasteryChange("weak");
      } : undefined}
    />

    {!hideInlineActions && onAskConcept && (
      <div className={`knowledge-ask-back ${styles.askBack}`}>
        <button
          type="button"
          disabled={askDisabled}
          className={styles.askBackBtn}
          onClick={() => onAskConcept(focus)}
        >
          <span>{askDisabled ? t("等待当前讲解完成后可细讲") : t("不太懂这个点，让小逗号细讲")}</span>
          {!askDisabled && <span aria-hidden="true">→</span>}
        </button>
      </div>
    )}
  </div>;
}
