"use client";

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { learningApiUrl } from "@/lib/learning/api-url";
import { readSseResponse } from "@/lib/learning/client-sse";
import {
  sanitizePracticeText,
  type PracticeSheetDifficulty,
  type PracticeSheetDocument,
  type PracticeSheetQuestionPreview,
  type PracticeSheetSourceItem,
} from "@/lib/learning/practice-sheet";
import {
  buildA4PdfBlob,
  isRestrictedPrintWebView,
  renderPracticeSheetImages,
  triggerBlobDownload,
  type ExportedPracticePage,
} from "@/lib/browser/practice-sheet-export";
import type { GradeBand, ReasoningLevel, Subject } from "@/lib/learning/types";
import { CloseIcon, DownloadIcon, RefreshIcon } from "./icons";
import { RichLearningText } from "./lazy-rich-learning-text";
import { useUiLocale, useUiText } from "./ui-language";
import "./practice-sheet.css";

export interface PracticeSheetModalProps {
  sourceItems: PracticeSheetSourceItem[];
  /** Optional explicit initial selection IDs (e.g. only focus/wrong items from SheetCheck). */
  initialSelectedIds?: string[];
  subject?: Subject | "mixed";
  gradeBand?: GradeBand;
  initialDifficulty?: PracticeSheetDifficulty;
  /** Optional targeted sheet title (e.g. from Personal Weak Knowledge Map). */
  customTitle?: string;
  /** Optional targeted weak concept names to focus variant questions on. */
  focusConcepts?: string[];
  /** If true, start full-screen drafting immediately on open; otherwise show quick picker first. */
  autoStart?: boolean;
  reasoningLevel?: ReasoningLevel;
  onClose: () => void;
  /** Optional callback to jump straight back to SheetCheck camera after printing. */
  onGradePrintedSheet?: () => void;
}

type ModalPhase = "select" | "drafting" | "ready" | "error";
type PreviewTab = "paper" | "answers";

const DRAFTING_HINTS = [
  "正在分析每道错题的失分原因与考点…",
  "正在更换数字与生活情境，避免背答案…",
  "正在逐题验算答案与解题步骤…",
  "正在按 A4 纸张规格预留作答行距…",
];

function formatDateShort(iso: string, locale: "zh" | "en" = "zh"): string {
  try {
    const d = new Date(iso);
    if (locale === "en") return d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
    return `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日`;
  } catch {
    return "";
  }
}

function statusBadgeMeta(status?: PracticeSheetSourceItem["status"]): { label: string; tone: string } | null {
  if (status === "wrong") return { label: "有误", tone: "wrong" };
  if (status === "uncertain") return { label: "待核对", tone: "uncertain" };
  if (status === "unanswered") return { label: "未作答", tone: "unanswered" };
  if (status === "correct") return { label: "已做对", tone: "correct" };
  return null;
}

export function PracticeSheetModal({
  sourceItems,
  initialSelectedIds: explicitSelectedIds,
  subject = "math",
  gradeBand = "primary",
  initialDifficulty = "same",
  customTitle,
  focusConcepts,
  autoStart = true,
  reasoningLevel = "light",
  onClose,
  onGradePrintedSheet,
}: PracticeSheetModalProps) {
  const t = useUiText();
  const locale = useUiLocale();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const paperSheetRef = useRef<HTMLElement>(null);
  const answersSheetRef = useRef<HTMLElement>(null);
  const abortRef = useRef<AbortController | null>(null);
  const savedTitleRef = useRef<string | null>(null);

  const defaultSelectedIds = useMemo(() => {
    const validIds = new Set(sourceItems.map((item, i) => item.id || `src-${i + 1}`));
    if (explicitSelectedIds && explicitSelectedIds.length > 0) {
      const filtered = explicitSelectedIds.filter((id) => validIds.has(id)).slice(0, 8);
      if (filtered.length > 0) return filtered;
    }
    return sourceItems.slice(0, 6).map((item, i) => item.id || `src-${i + 1}`);
  }, [explicitSelectedIds, sourceItems]);

  const [selectedIds, setSelectedIds] = useState<string[]>(defaultSelectedIds);
  const [selectNotice, setSelectNotice] = useState("");
  const [difficulty, setDifficulty] = useState<PracticeSheetDifficulty>(initialDifficulty);
  const [variationSeed, setVariationSeed] = useState(0);
  const [phase, setPhase] = useState<ModalPhase>(autoStart && sourceItems.length > 0 ? "drafting" : "select");
  const [statusLabel, setStatusLabel] = useState("正在拆解错因与考点结构…");
  const [streamedQuestions, setStreamedQuestions] = useState<PracticeSheetQuestionPreview[]>([]);
  const [elapsedSec, setElapsedSec] = useState(0);
  const [hintIdx, setHintIdx] = useState(0);
  const [documentData, setDocumentData] = useState<PracticeSheetDocument | null>(null);
  const [stampAnimating, setStampAnimating] = useState(false);
  const [errorMessage, setErrorMessage] = useState("");
  const [activeTab, setActiveTab] = useState<PreviewTab>("paper");
  const [includeAnswersInPrint, setIncludeAnswersInPrint] = useState(true);
  const [showTagsOnPaper, setShowTagsOnPaper] = useState(false);
  const [printNotice, setPrintNotice] = useState("");
  const [exporting, setExporting] = useState(false);
  const [exportedPages, setExportedPages] = useState<ExportedPracticePage[] | null>(null);
  const [exportOverlayNotice, setExportOverlayNotice] = useState("");
  const [pdfDownloading, setPdfDownloading] = useState(false);

  const restrictedPrintWebView = useMemo(() => isRestrictedPrintWebView(), []);

  const focusItemIds = useMemo(
    () =>
      sourceItems
        .map((item, i) => ({ id: item.id || `src-${i + 1}`, status: item.status }))
        .filter((it) => it.status && it.status !== "correct")
        .map((it) => it.id),
    [sourceItems],
  );
  const hasCorrectItems = useMemo(
    () => sourceItems.some((item) => item.status === "correct"),
    [sourceItems],
  );

  const activeSourceItems = useMemo(() => {
    const picked = sourceItems.filter((item, i) => selectedIds.includes(item.id || `src-${i + 1}`));
    return picked.length > 0 ? picked.slice(0, 8) : sourceItems.slice(0, 6);
  }, [sourceItems, selectedIds]);

  const targetCount = Math.max(3, Math.min(8, activeSourceItems.length));

  // Open native modal dialog & lock body scroll cleanly
  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    const opener = document.activeElement;
    if (dialog && !dialog.open) dialog.showModal();
    dialog?.focus({ preventScroll: true });
    return () => {
      if (dialog?.open) dialog.close();
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus({ preventScroll: true });
    };
  }, []);

  // Restore document.title after printing
  useEffect(() => {
    const restoreTitle = () => {
      if (savedTitleRef.current !== null) {
        document.title = savedTitleRef.current;
        savedTitleRef.current = null;
      }
    };
    window.addEventListener("afterprint", restoreTitle);
    return () => {
      restoreTitle();
      window.removeEventListener("afterprint", restoreTitle);
      abortRef.current?.abort();
    };
  }, []);

  // Live timer & rotating craftsmanship status hints while drafting
  useEffect(() => {
    if (phase !== "drafting") return;
    const startedAt = Date.now();
    const tick = window.setInterval(() => {
      setElapsedSec(Math.round((Date.now() - startedAt) / 100) / 10);
    }, 200);
    const rotate = window.setInterval(() => {
      setHintIdx((prev) => (prev + 1) % DRAFTING_HINTS.length);
    }, 2800);
    return () => {
      window.clearInterval(tick);
      window.clearInterval(rotate);
    };
  }, [phase]);

  const runDrafting = useCallback(
    async (opts?: { nextDifficulty?: PracticeSheetDifficulty; nextSeed?: number }) => {
      const useDifficulty = opts?.nextDifficulty ?? difficulty;
      const useSeed = opts?.nextSeed ?? variationSeed;
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;

      setPhase("drafting");
      setErrorMessage("");
      setPrintNotice("");
      setStreamedQuestions([]);
      setElapsedSec(0);
      setHintIdx(0);
      setStampAnimating(false);
      setStatusLabel("正在拆解错因与考点结构…");

      let finalDoc: PracticeSheetDocument | null = null;
      let streamError = "";

      try {
        const response = await fetch(learningApiUrl("/learning/practice-sheet"), {
          method: "POST",
          credentials: "include",
          headers: { "Content-Type": "application/json" },
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(90_000)]),
          body: JSON.stringify({
            items: activeSourceItems,
            subject,
            gradeBand,
            difficulty: useDifficulty,
            ...(customTitle ? { title: customTitle } : {}),
            ...(focusConcepts && focusConcepts.length > 0 ? { focusConcepts } : {}),
            variationSeed: useSeed,
            reasoningLevel,
          }),
        });

        if (!response.ok) {
          const text = (await response.text().catch(() => "")).trim();
          throw new Error(text || "巩固卷出卷服务暂时忙碌，请稍后重试。");
        }

        await readSseResponse(response, (event, data) => {
          if (controller.signal.aborted) return;
          if (event === "phase" && data && typeof data === "object") {
            const label = (data as { label?: string }).label;
            if (label) setStatusLabel(label);
          } else if (event === "question.ready" && data && typeof data === "object") {
            const preview = data as PracticeSheetQuestionPreview;
            setStreamedQuestions((prev) => {
              if (prev.some((q) => q.index === preview.index)) return prev;
              return [...prev, preview];
            });
            setStatusLabel(`正在排版第 ${preview.index} 题…`);
          } else if (event === "result" && data && typeof data === "object") {
            finalDoc = data as PracticeSheetDocument;
          } else if (event === "error" && data && typeof data === "object") {
            streamError = (data as { message?: string }).message || "出卷过程中断，请重试。";
          }
        });

        if (controller.signal.aborted) return;
        if (streamError) throw new Error(streamError);
        if (!finalDoc) throw new Error("未收到完整巩固卷数据，请重试。");

        // Trigger the celebratory vermilion stamp before settling into ready preview
        setDocumentData(finalDoc);
        setStampAnimating(true);
        setStatusLabel("成卷核验完成！");

        await new Promise<void>((resolve) => {
          const t = window.setTimeout(resolve, 720);
          controller.signal.addEventListener("abort", () => {
            window.clearTimeout(t);
            resolve();
          }, { once: true });
        });
        if (controller.signal.aborted) return;
        setActiveTab("paper");
        setPhase("ready");
      } catch (err) {
        if (controller.signal.aborted) return;
        const msg = err instanceof Error && err.name === "TimeoutError"
          ? "出卷等待超时，请稍后点击重新出卷。"
          : err instanceof Error
            ? err.message
            : "生成变式巩固卷失败，请稍后重试。";
        setErrorMessage(msg);
        setPhase("error");
      }
    },
    [activeSourceItems, customTitle, difficulty, focusConcepts, gradeBand, reasoningLevel, subject, variationSeed],
  );

  // Auto-start drafting on mount if requested (StrictMode-safe: mark started only when callback fires)
  const autoStartedRef = useRef(false);
  useEffect(() => {
    if (!autoStart || autoStartedRef.current || sourceItems.length === 0) return;
    const timer = window.setTimeout(() => {
      if (autoStartedRef.current) return;
      autoStartedRef.current = true;
      void runDrafting();
    }, 60);
    return () => window.clearTimeout(timer);
  }, [autoStart, runDrafting, sourceItems.length]);

  const handleClose = () => {
    abortRef.current?.abort();
    if (dialogRef.current?.open) dialogRef.current.close();
    onClose();
  };

  const handleCancelDrafting = () => {
    abortRef.current?.abort();
    if (documentData) {
      setPhase("ready");
    } else if (sourceItems.length > 0) {
      setPhase("select");
    } else {
      handleClose();
    }
  };

  const handleSwitchDifficulty = (next: PracticeSheetDifficulty) => {
    if (next === difficulty && phase === "ready") return;
    setDifficulty(next);
    if (phase === "ready") {
      const nextSeed = variationSeed + 1;
      setVariationSeed(nextSeed);
      void runDrafting({ nextDifficulty: next, nextSeed });
    }
  };

  const handleRegenerate = () => {
    const nextSeed = variationSeed + 1;
    setVariationSeed(nextSeed);
    void runDrafting({ nextSeed });
  };

  const handleExportImages = async () => {
    if (!documentData || exporting) return;
    setExporting(true);
    setPrintNotice("");
    setExportOverlayNotice("");
    try {
      const pages = await renderPracticeSheetImages({
        paperEl: paperSheetRef.current,
        answersEl: answersSheetRef.current,
        includeAnswers: includeAnswersInPrint,
      });
      setExportedPages(pages);
    } catch (err) {
      setPrintNotice(
        err instanceof Error && err.message
          ? err.message
          : "高清卷面生成失败，请稍后重试或点击右上角在系统浏览器中打开。",
      );
    } finally {
      setExporting(false);
    }
  };

  const handleDownloadPdf = async () => {
    if (!documentData || !exportedPages || exportedPages.length === 0 || pdfDownloading) return;
    setPdfDownloading(true);
    setExportOverlayNotice("");
    try {
      const blob = await buildA4PdfBlob(exportedPages);
      const safeName = `${documentData.title.replace(/[\\/:*?"<>|]/g, "-") || "专属变式巩固卷"}.pdf`;
      triggerBlobDownload(blob, safeName);
      if (restrictedPrintWebView) {
        setExportOverlayNotice("已尝试发起 PDF 下载；若微信内置浏览器未弹出保存，直接长按上方高清卷面图片「保存图片 / 转发打印」即可。");
      } else {
        setExportOverlayNotice(`已保存 ${safeName}，可直接打开打印或转发。`);
      }
    } catch (err) {
      setExportOverlayNotice(
        err instanceof Error && err.message ? err.message : "PDF 生成失败，请直接长按上方高清图片保存。",
      );
    } finally {
      setPdfDownloading(false);
    }
  };

  const handlePrint = () => {
    if (!documentData) return;
    if (restrictedPrintWebView || typeof window.print !== "function") {
      void handleExportImages();
      return;
    }
    setPrintNotice("");
    savedTitleRef.current ??= document.title;
    document.title = documentData.title.replace(/[\\/:*?"<>|]/g, "-");
    try {
      window.print();
    } catch {
      void handleExportImages();
    }
  };

  const toggleSourceItem = (id: string) => {
    setSelectNotice("");
    setSelectedIds((prev) => {
      if (prev.includes(id)) {
        if (prev.length <= 1) {
          setSelectNotice("至少保留 1 道错题才能出卷。");
          return prev;
        }
        return prev.filter((item) => item !== id);
      }
      if (prev.length >= 8) {
        setSelectNotice("单张 A4 巩固卷最多勾选 8 题，留足手写空白更适合孩子作答。");
        return prev;
      }
      return [...prev, id];
    });
  };

  const milestoneStep = stampAnimating ? 3 : streamedQuestions.length > 0 ? 2 : 1;

  return createPortal(
    <div className="practice-sheet-root">
      <dialog
        ref={dialogRef}
        tabIndex={-1}
        aria-label={t("专属变式巩固卷")}
        className={`ps-dialog ${phase === "drafting" ? "ps-dialog--studio" : ""}`}
        onCancel={(event) => {
          event.preventDefault();
          handleClose();
        }}
      >
        <div className="ps-shell">
          {/* Top Chrome (hidden in print) */}
          <header className={`ps-header ${phase === "drafting" ? "ps-header--studio" : ""}`}>
            <div className="ps-header__brand">
              <span className="ps-header__seal" aria-hidden="true">{locale === "en" ? "A4" : "卷"}</span>
              <div className="ps-header__titles">
                <h2 className="ps-header__title">{t("专属变式巩固卷")}</h2>
                <span className="ps-header__sub">
                  {phase === "drafting"
                    ? t("全屏命题排版中 · A4 印刷规格")
                    : documentData
                      ? t("{count} 题 · 建议 {min} 分钟", { count: documentData.questions.length, min: documentData.estimatedMinutes })
                      : t("基于 {count} 道错题定制", { count: activeSourceItems.length })}
                </span>
              </div>
            </div>
            <button
              type="button"
              className="ps-close-btn"
              onClick={handleClose}
              aria-label={t("关闭巩固卷")}
            >
              <CloseIcon className="h-5 w-5" />
            </button>
          </header>

          {/* STAGE 1: Quick Selector */}
          {phase === "select" && (
            <>
              <div className="ps-body ps-select-stage">
                <div className="ps-select-hero">
                  <p className="ps-select-eyebrow">{t("A4 可打印 · 考前针对巩固")}</p>
                  <h3 className="ps-select-headline">{t("确认本次出卷题目与难度")}</h3>
                  <p className="ps-select-desc">
                    {focusItemIds.length > 0
                      ? t("已默认勾选本页需重点巩固的错题，可取消粗心题或加选其他题；自动换数换情境，附带独立答案解析页。")
                      : t("勾选 1–8 道题目生成全新变式卷，自动换数换情境，附带独立答案解析页。")}
                  </p>
                </div>

                <div className="ps-diff-switcher" role="radiogroup" aria-label={t("出卷难度")}>
                  <button
                    type="button"
                    role="radio"
                    aria-checked={difficulty === "same"}
                    className={`ps-diff-card ${difficulty === "same" ? "is-active" : ""}`}
                    onClick={() => setDifficulty("same")}
                  >
                    <strong>{t("同难度巩固")}</strong>
                    <span>{t("精准堵漏，建立独立做对的信心")}</span>
                  </button>
                  <button
                    type="button"
                    role="radio"
                    aria-checked={difficulty === "step_up"}
                    className={`ps-diff-card ${difficulty === "step_up" ? "is-active" : ""}`}
                    onClick={() => setDifficulty("step_up")}
                  >
                    <strong>{t("进阶提优")}</strong>
                    <span>{t("略加一层变式推理，检验真掌握")}</span>
                  </button>
                </div>

                <div className="ps-source-list">
                  <div className="ps-source-list__head">
                    <span>{t("已选 {count} / 最多 8 题", { count: activeSourceItems.length })}</span>
                    <div className="ps-source-quick">
                      {focusItemIds.length > 0 && hasCorrectItems && (
                        <button
                          type="button"
                          onClick={() => {
                            setSelectNotice("");
                            setSelectedIds(focusItemIds.slice(0, 8));
                          }}
                        >
                          {t("只选错题")}
                        </button>
                      )}
                      {sourceItems.length > 1 && (
                        <button
                          type="button"
                          onClick={() => {
                            setSelectNotice("");
                            setSelectedIds(
                              sourceItems.slice(0, 8).map((it, i) => it.id || `src-${i + 1}`),
                            );
                          }}
                        >
                          {t("选前 {count} 题", { count: Math.min(8, sourceItems.length) })}
                        </button>
                      )}
                    </div>
                  </div>
                  {selectNotice && <p className="ps-select-notice" role="status">{t(selectNotice)}</p>}
                  {sourceItems.map((item, idx) => {
                    const id = item.id || `src-${idx + 1}`;
                    const checked = selectedIds.includes(id);
                    const badge = statusBadgeMeta(item.status);
                    return (
                      <button
                        key={id}
                        type="button"
                        aria-pressed={checked}
                        className={`ps-source-row ${checked ? "is-checked" : ""}`}
                        onClick={() => toggleSourceItem(id)}
                      >
                        <span className="ps-source-check" aria-hidden="true">{checked ? "✓" : ""}</span>
                        <div className="ps-source-copy">
                          <div className="ps-source-meta">
                            {item.number && <span className="ps-source-num">{t("第 {num} 题", { num: item.number })}</span>}
                            {badge && (
                              <span className={`ps-source-status ps-source-status--${badge.tone}`}>
                                {t(badge.label)}
                              </span>
                            )}
                            {item.errorTag && <span className="ps-source-tag">{item.errorTag}</span>}
                          </div>
                          <p className="ps-source-stem">{item.questionText}</p>
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>

              <footer className="ps-select-footer">
                <button
                  type="button"
                  className="ps-primary-btn"
                  disabled={activeSourceItems.length === 0}
                  onClick={() => void runDrafting()}
                >
                  <span>
                    {t("✦ 开始全屏出卷（基于 {picked} 题生成 {target} 题）", {
                      picked: activeSourceItems.length,
                      target: targetCount,
                    })}
                  </span>
                  <span aria-hidden="true">→</span>
                </button>
              </footer>
            </>
          )}

          {/* STAGE 2: Full-Screen Immersive Drafting Studio */}
          {phase === "drafting" && (
            <section className="ps-studio-stage" aria-live="polite" aria-label={t("正在生成专属变式巩固卷")}>
              <div className="ps-studio-lamp" aria-hidden="true" />

              <div className="ps-studio-canvas">
                <article className={`ps-live-paper ${stampAnimating ? "is-stamped" : ""}`}>
                  <div className="ps-binding-margin" aria-hidden="true">
                    <span>{t("装 订 线 · 专 注 作 业 命 题 台")}</span>
                  </div>

                  {!stampAnimating && <div className="ps-typeset-beam" aria-hidden="true" />}

                  {stampAnimating && documentData && (
                    <div className="ps-vermilion-seal" aria-hidden="true">
                      <span className="ps-vermilion-seal__top">{t("已成卷")}</span>
                      <span className="ps-vermilion-seal__num">{t("共 {count} 题", { count: documentData.questions.length })}</span>
                    </div>
                  )}

                  <div className="ps-live-paper__content">
                    <header className="ps-paper-masthead">
                      <div className="ps-paper-masthead__kicker">
                        <span>{t("专注作业 · 小逗号教研命题")}</span>
                        <span className="ps-paper-masthead__live-pill">
                          {stampAnimating
                            ? t("✓ 排版核验完成")
                            : t("出卷中 {done}/{total}", { done: streamedQuestions.length, total: targetCount })}
                        </span>
                      </div>
                      <h3 className="ps-paper-masthead__title">
                        {difficulty === "step_up" ? t("专属进阶提优巩固卷") : t("专属错因变式巩固卷")}
                      </h3>
                      <div className="ps-paper-masthead__fields" aria-hidden="true">
                        <span>{t("姓名：________")}</span>
                        <span>{t("日期：________")}</span>
                        <span>{t("得分：_____")}</span>
                      </div>
                    </header>

                    <div className="ps-live-questions">
                      {streamedQuestions.map((q) => (
                        <div key={q.index} className="ps-live-q">
                          <div className="ps-live-q__head">
                            <span className="ps-live-q__num">{q.index}.</span>
                            <span className="ps-live-q__type">{q.type}</span>
                            <span className="ps-live-q__tag">{t("专攻 · {tag}", { tag: q.targetTag })}</span>
                          </div>
                          <div className="ps-live-q__stem">
                            <RichLearningText text={sanitizePracticeText(q.stem)} compact />
                          </div>
                          <div className="ps-live-q__lines" aria-hidden="true">
                            {Array.from({ length: Math.min(3, q.answerLines) }).map((_, idx) => (
                              <span key={idx} className="ps-ruled-line" />
                            ))}
                          </div>
                        </div>
                      ))}

                      {!stampAnimating && (
                        <div className="ps-drafting-slot">
                          <div className="ps-drafting-slot__head">
                            <span className="ps-pen-nib" aria-hidden="true">✒</span>
                            <span className="ps-drafting-slot__label">
                              {t("正在命制第 {num} 题…", { num: streamedQuestions.length + 1 })}
                            </span>
                          </div>
                          <div className="ps-drafting-skeleton">
                            <span className="ps-skel-line ps-skel-line--long" />
                            <span className="ps-skel-line ps-skel-line--mid" />
                            <span className="ps-skel-line ps-skel-line--short" />
                          </div>
                        </div>
                      )}
                    </div>
                  </div>
                </article>
              </div>

              <footer className="ps-studio-dock">
                <div className="ps-studio-steps" aria-label={t("出卷进度")}>
                  <span className={`ps-step-pill ${milestoneStep >= 1 ? "is-on" : ""}`}>
                    <span className="ps-step-pill__dot" />{t("① 错因拆解")}
                  </span>
                  <span className="ps-step-connector" aria-hidden="true" />
                  <span className={`ps-step-pill ${milestoneStep >= 2 ? "is-on" : ""}`}>
                    <span className="ps-step-pill__dot" />{t("② 变式命题")}
                  </span>
                  <span className="ps-step-connector" aria-hidden="true" />
                  <span className={`ps-step-pill ${milestoneStep >= 3 ? "is-on" : ""}`}>
                    <span className="ps-step-pill__dot" />{t("③ A4 核验")}
                  </span>
                </div>
                <p className="ps-studio-status">
                  {t(statusLabel)} · {t(DRAFTING_HINTS[hintIdx])}
                </p>
                <div className="ps-studio-meta">
                  <span className="ps-studio-timer">{t("已用时 {sec}s", { sec: elapsedSec.toFixed(1) })}</span>
                  <button type="button" className="ps-cancel-btn" onClick={handleCancelDrafting}>
                    {t("取消出卷")}
                  </button>
                </div>
              </footer>
            </section>
          )}

          {/* STAGE 3: Error Card */}
          {phase === "error" && (
            <section className="ps-body ps-error-stage">
              <div className="ps-error-card">
                <p className="ps-error-eyebrow">{t("本次出卷未完成")}</p>
                <h3 className="ps-error-title">{t("巩固卷生成中断，原有批改与错题未受影响")}</h3>
                <p className="ps-error-msg">{t(errorMessage)}</p>
                <div className="ps-error-actions">
                  <button type="button" className="ps-primary-btn" onClick={() => void runDrafting()}>
                    {t("重新出卷")}
                  </button>
                  <button type="button" className="ps-secondary-btn" onClick={() => setPhase("select")}>
                    {t("调整题目再试")}
                  </button>
                  <button type="button" className="ps-ghost-btn" onClick={handleClose}>
                    {t("返回")}
                  </button>
                </div>
              </div>
            </section>
          )}

          {/* STAGE 4: Ready A4 Preview + Print Export */}
          {phase === "ready" && documentData && (
            <>
              <div className="ps-ready-bar">
                <div className="ps-tab-rail" role="tablist" aria-label={t("巩固卷页面切换")}>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={activeTab === "paper"}
                    className={`ps-tab-btn ${activeTab === "paper" ? "is-active" : ""}`}
                    onClick={() => setActiveTab("paper")}
                  >
                    {t("试卷正面（给孩子写）")}
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={activeTab === "answers"}
                    className={`ps-tab-btn ${activeTab === "answers" ? "is-active" : ""}`}
                    onClick={() => setActiveTab("answers")}
                  >
                    {t("独立答案与解析")}
                  </button>
                </div>

                <div className="ps-ready-controls">
                  <div className="ps-mini-diff" role="group" aria-label={t("切换难度")}>
                    <button
                      type="button"
                      className={difficulty === "same" ? "is-active" : ""}
                      onClick={() => handleSwitchDifficulty("same")}
                    >
                      {t("同难度")}
                    </button>
                    <button
                      type="button"
                      className={difficulty === "step_up" ? "is-active" : ""}
                      onClick={() => handleSwitchDifficulty("step_up")}
                    >
                      {t("进阶提优")}
                    </button>
                  </div>
                  <button type="button" className="ps-regen-btn" onClick={handleRegenerate}>
                    <RefreshIcon className="h-3.5 w-3.5" />
                    <span>{t("换一套新题")}</span>
                  </button>
                  {!restrictedPrintWebView && (
                    <button
                      type="button"
                      className="ps-regen-btn"
                      disabled={exporting}
                      onClick={() => void handleExportImages()}
                    >
                      <span>{exporting ? t("渲染中…") : t("高清长图")}</span>
                    </button>
                  )}
                </div>
              </div>

              <div className="ps-body ps-preview-scroll">
                {documentData.warning && (
                  <p className="ps-warning-banner" role="note">{documentData.warning}</p>
                )}

                <article
                  ref={paperSheetRef}
                  className={`ps-a4-sheet ps-a4-sheet--paper ${activeTab === "paper" ? "is-visible-screen" : "is-hidden-screen"}`}
                  aria-label={t("学生作答卷面")}
                >
                  <div className="ps-binding-margin" aria-hidden="true">
                    <span>{t("装 订 线 · 专 注 作 业 考 前 巩 固 卷")}</span>
                  </div>

                  <div className="ps-a4-inner">
                    <header className="ps-a4-masthead">
                      <div className="ps-a4-masthead__top">
                        <span className="ps-a4-brand">{t("专注作业 · 小逗号专属变式卷")}</span>
                        <span className="ps-a4-stamp-badge">
                          {t("共 {count} 题 · 建议 {min} 分钟", { count: documentData.questions.length, min: documentData.estimatedMinutes })}
                        </span>
                      </div>
                      <h1 className="ps-a4-title">{documentData.title}</h1>
                      <p className="ps-a4-subtitle">{documentData.subtitle}</p>
                      <div className="ps-a4-student-row">
                        <span>{t("姓名：______________")}</span>
                        <span>{t("日期：{date}", { date: formatDateShort(documentData.createdAt, locale) || "____________" })}</span>
                        <span>{t("得分：________")}</span>
                      </div>
                    </header>

                    <ol className="ps-a4-list">
                      {documentData.questions.map((q) => (
                        <li key={q.id} className="ps-a4-item">
                          <div className="ps-a4-item__head">
                            <span className="ps-a4-item__num">{q.index}.</span>
                            <span className="ps-a4-item__type">[{q.type}]</span>
                            {showTagsOnPaper && (
                              <span className="ps-a4-item__tag">{t("专攻：{tag}", { tag: q.targetTag })}</span>
                            )}
                          </div>
                          <div className="ps-a4-item__stem">
                            <RichLearningText text={sanitizePracticeText(q.stem)} />
                          </div>
                          {q.boundaryNote && (
                            <p className="ps-a4-item__boundary">{t("注：{note}", { note: q.boundaryNote })}</p>
                          )}
                          <div className="ps-a4-item__workspace" aria-hidden="true">
                            {Array.from({ length: q.answerLines }).map((_, lineIdx) => (
                              <div key={lineIdx} className="ps-a4-ruled-line" />
                            ))}
                          </div>
                        </li>
                      ))}
                    </ol>

                    <footer className="ps-a4-footer">
                      <span>{t("由「小逗号」基于原错因生成变式，不冒充真题 · 做完可直接用「整页批改」一拍验收")}</span>
                    </footer>
                  </div>
                </article>

                <article
                  ref={answersSheetRef}
                  className={`ps-a4-sheet ps-a4-sheet--answers ${activeTab === "answers" ? "is-visible-screen" : "is-hidden-screen"} ${includeAnswersInPrint ? "is-print-included" : "is-print-excluded"}`}
                  aria-label={t("独立参考答案与解析页")}
                >
                  <div className="ps-a4-inner">
                    <header className="ps-a4-masthead ps-a4-masthead--answers">
                      <div className="ps-a4-masthead__top">
                        <span className="ps-a4-brand">{t("家长核对附页 · 请裁剪或单独保存")}</span>
                        <span className="ps-a4-stamp-badge ps-a4-stamp-badge--jade">{t("参考答案与解析")}</span>
                      </div>
                      <h2 className="ps-a4-title">{t("{title}（参考答案）", { title: documentData.title })}</h2>
                    </header>

                    <ol className="ps-answer-list">
                      {documentData.questions.map((q) => (
                        <li key={q.id} className="ps-answer-item">
                          <div className="ps-answer-item__head">
                            <span className="ps-answer-item__num">{t("第 {num} 题", { num: q.index })}</span>
                            <span className="ps-answer-item__tag">{t("对应薄弱点：{tag}", { tag: q.targetTag })}</span>
                            {q.sourceNumber && (
                              <span className="ps-answer-item__src">{t("源自原卷第 {num} 题", { num: q.sourceNumber })}</span>
                            )}
                          </div>
                          {q.answer && (
                            <div className="ps-answer-item__ans">
                              <span className="ps-answer-item__k">{t("参考答案")}</span>
                              <div className="ps-answer-item__v">
                                <RichLearningText text={sanitizePracticeText(q.answer)} compact />
                              </div>
                            </div>
                          )}
                          <div className="ps-answer-item__sol">
                            <span className="ps-answer-item__k">{t("核对解析")}</span>
                            <div className="ps-answer-item__v">
                              <RichLearningText text={sanitizePracticeText(q.solution)} compact />
                            </div>
                          </div>
                          <p className="ps-answer-item__hint">
                            <strong>{t("引导提示：")}</strong>
                            {q.hint}
                          </p>
                        </li>
                      ))}
                    </ol>
                  </div>
                </article>
              </div>

              <footer className="ps-ready-footer">
                <div className="ps-ready-toggles">
                  <label className="ps-toggle-item">
                    <input
                      type="checkbox"
                      checked={includeAnswersInPrint}
                      onChange={(e) => setIncludeAnswersInPrint(e.target.checked)}
                    />
                    <span>{t("打印附带独立答案页")}</span>
                  </label>
                  <label className="ps-toggle-item">
                    <input
                      type="checkbox"
                      checked={showTagsOnPaper}
                      onChange={(e) => setShowTagsOnPaper(e.target.checked)}
                    />
                    <span>{t("卷面显示考点标签")}</span>
                  </label>
                </div>
                {printNotice && <p className="ps-print-notice" role="status">{t(printNotice)}</p>}
                <div className="ps-ready-actions">
                  <button
                    type="button"
                    className="ps-primary-btn"
                    disabled={exporting}
                    onClick={handlePrint}
                  >
                    <DownloadIcon className="h-4 w-4" />
                    <span>
                      {exporting
                        ? t("正在生成高清卷面…")
                        : restrictedPrintWebView
                          ? t("保存高清 A4 卷")
                          : t("打印 / 保存 A4 PDF")}
                    </span>
                  </button>
                  {onGradePrintedSheet && (
                    <button
                      type="button"
                      className="ps-secondary-btn"
                      onClick={() => {
                        handleClose();
                        onGradePrintedSheet();
                      }}
                    >
                      {t("写完去拍卷验收 →")}
                    </button>
                  )}
                </div>
              </footer>

              {exportedPages && (
                <div className="ps-export-overlay" role="region" aria-label={t("高清 A4 卷面导出")}>
                  <div className="ps-export-overlay__head">
                    <div>
                      <strong>{t("高清 A4 卷面已生成（共 {count} 页）", { count: exportedPages.length })}</strong>
                      <p>{t("长按下方图片可「保存图片」或「转发给微信打印机 / 电脑」直接打印")}</p>
                    </div>
                    <button
                      type="button"
                      className="ps-close-btn"
                      onClick={() => setExportedPages(null)}
                      aria-label={t("返回试卷预览")}
                    >
                      <CloseIcon className="h-4 w-4" />
                    </button>
                  </div>
                  <div className="ps-export-overlay__body">
                    {exportedPages.map((page, idx) => (
                      <figure key={page.label} className="ps-export-page">
                        <figcaption>{t("{label}（长按保存 / 转发）", { label: t(page.label) })}</figcaption>
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img
                          src={page.pngDataUrl}
                          alt={`${documentData.title} ${t(page.label)}`}
                          className="ps-export-page__img"
                          data-page-index={idx + 1}
                        />
                      </figure>
                    ))}
                  </div>
                  <div className="ps-export-overlay__foot">
                    {exportOverlayNotice && (
                      <p className="ps-export-overlay__notice" role="status">{t(exportOverlayNotice)}</p>
                    )}
                    <div className="ps-export-overlay__actions">
                      <button
                        type="button"
                        className="ps-primary-btn"
                        disabled={pdfDownloading}
                        onClick={() => void handleDownloadPdf()}
                      >
                        <DownloadIcon className="h-4 w-4" />
                        <span>{pdfDownloading ? t("正在打包 A4 PDF…") : t("下载 A4 PDF 文件")}</span>
                      </button>
                      <button
                        type="button"
                        className="ps-secondary-btn"
                        onClick={() => setExportedPages(null)}
                      >
                        {t("返回试卷")}
                      </button>
                    </div>
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      </dialog>
    </div>,
    document.body,
  );
}
