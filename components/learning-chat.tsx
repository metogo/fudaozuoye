"use client";

/* eslint-disable @next/next/no-img-element */

import { useUiLocale, useUiText } from "./ui-language";
import { VisitorAnalyticsSettings } from "./visitor-analytics";
import { MissingProblemImage } from "./missing-problem-image";
import { memo, useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent, type FormEvent, type ReactNode, type ComponentProps } from "react";
import { createOptionalLearningFeature } from "./optional-learning-feature";
import { flushSync } from "react-dom";
import { parseLearningPrompt, stripLearningChoiceLabel } from "@/lib/learning/presentation";
import { ChatThinking } from "./chat-thinking";
import { gradeBandLabels } from "@/lib/learning/grade-pedagogy";
import type { ChatMessage, IllustrationAvailability, LearningChoice, LearningGate, LearningSession, ProblemSnapshot, ReasoningAvailability, ReasoningLevel, SuggestedQuestion } from "@/lib/learning/types";
import { ArrowIcon, BookIcon, CameraIcon, CheckIcon, ChevronIcon, DownloadIcon, ImageIcon, InfoIcon, KeyboardIcon, PencilIcon, QuestionIcon, RefreshIcon, SendIcon, ShareIcon, SparkIcon, TutorIcon } from "./icons";
import { CommaCompanion } from "./comma-companion";
import { HomeWelcomeHero } from "./home-welcome-hero";
import { HomeExamples } from "./home-examples";
import { homeExamples } from "@/lib/browser/home-examples";
import { RichLearningText, preloadLearningText } from "./lazy-rich-learning-text";
import { CopyableLearningText } from "./copyable-learning-text";
import { QuoteComposerMotion } from "./quote-composer-motion";
import { useQuoteScrollDismiss } from "./use-quote-scroll-dismiss";
import { useReadingHeader } from "./use-reading-header";
import headerStyles from "./reading-header.module.css";
import { SelectionHint } from "./selection-hint";
import { observeChatEdgeFade } from "@/lib/learning/chat-edge-fade";
import { MessageTime } from "./message-time";
import { BOARD_UI_ENABLED } from "@/lib/learning/ui-features";
import { KnowledgeMapPreview } from "./knowledge-map-preview";
import { ConversationMapPending } from "./conversation-map-pending";
import { FirstExplanationPending, hasExplanationBody } from "./first-explanation-pending";
import readingStyles from "./first-explanation-pending.module.css";
import { OriginalQuestion, OriginalQuestionOverlay } from "./original-question";
import { RepairOriginalQuestion } from "./repair-original-question";
import { supportsRectangleExperiment } from "@/lib/learning/rectangle-experiment";
import type { MapFocus } from "@/lib/learning/knowledge-map-preview";
import type { PayAbVariant, WechatUserEntitlement } from "@/lib/learning/wechat/types";
import { formatDateZh, withPayAbParam } from "@/lib/browser/pay-ab";
import { saveTutorProblemToNotebook } from "@/lib/browser/sheet-notebook-bridge";
import { WechatEnvBanner } from "./wechat-env-guide";
import { RecommendToFriend } from "./recommend-to-friend";
const StepBlank = createOptionalLearningFeature<ComponentProps<typeof import("./step-blank").StepBlank>>(() => import("./step-blank").then(module => ({ default: module.StepBlank })), "步骤练习");
const ConversationExport = createOptionalLearningFeature<ComponentProps<typeof import("./conversation-export").ConversationExport>>(() => import("./conversation-export").then(module => ({ default: module.ConversationExport })), "对话导出");
const ConversationKnowledgeMap = createOptionalLearningFeature<ComponentProps<typeof import("./conversation-knowledge-map").ConversationKnowledgeMap>>(() => import("./conversation-knowledge-map").then(module => ({ default: module.ConversationKnowledgeMap })), "知识图谱", <ConversationMapPending/>);
const SelectionAsk = createOptionalLearningFeature<ComponentProps<typeof import("./selection-ask").SelectionAsk>>(() => import("./selection-ask").then(module => ({ default: module.SelectionAsk })), "划词提问", null);
const RectangleExperiment = createOptionalLearningFeature<ComponentProps<typeof import("./rectangle-experiment").RectangleExperiment>>(() => import("./rectangle-experiment").then(module => ({ default: module.RectangleExperiment })), "小实验");

export interface LearningChatPayAccountProps {
  abVariant: PayAbVariant;
  isWechat: boolean;
  loading?: boolean;
  authenticated: boolean;
  displayName?: string | null;
  entitlement: WechatUserEntitlement | null;
  onOpenAccount: () => void;
  onOpenPaywall: () => void;
  onOpenWechatGuide: () => void;
  onStartLogin: () => void;
}

export interface SheetSessionBannerProps {
  activeNumber?: string;
  remainingCount: number;
  hasNextItem: boolean;
  nextItemNumber?: string;
  busy?: boolean;
  onReturnToSheet: () => void;
  onNextItem?: () => void;
}

interface LearningChatProps {
  payAccount?: LearningChatPayAccountProps;
  sheetSessionBanner?: SheetSessionBannerProps | null;
  vipTheme?: boolean;
  vipFlipping?: boolean;
  serviceStatus?: "loading" | "ready" | "error";
  serviceError?: string;
  onRetryService?: () => void;
  stateToken?: string;
  homeMotionPaused?: boolean;
  onTranscribeStep?: (gateId: string, blob: Blob, signal: AbortSignal) => Promise<{ text: string; confidence: number }>;
  messages: ChatMessage[];
  session: LearningSession | null;
  reasoningLevels: ReasoningAvailability[];
  reasoningLevel: ReasoningLevel;
  illustrationAvailability?: IllustrationAvailability;
  statisticsEnabled?: boolean;
  ready: boolean;
  busy: boolean;
  loadingLabel: string;
  notice: string;
  retryLabel: string;
  retryMessageId?: string | null;
  reviewProblem: ProblemSnapshot | null;
  onReasoningLevel: (level: ReasoningLevel) => void;
  onFile: (file: File, replaceProblem?: boolean) => void;
  onResponsePhoto: (file: File, intent: "answer" | "question") => void;
  onWhiteboard: (intent: "answer" | "question") => void;
  onOpenSheetCheck?: () => void;
  onOpenPersonalCenter?: () => void;
  onOpenWeakMap?: (conceptTitle?: string) => void;
  onSend: (text: string) => void | boolean | Promise<void | boolean>;
  onQuestion: (text: string, quote?: string) => void;
  onChoice: (gate: LearningGate, choice: LearningChoice) => void;
  onSuggestion: (suggestion: SuggestedQuestion) => void;
  onConfirmProblem: (problem: ProblemSnapshot) => void;
  onRetryOriginal: () => void;
  onRequestTransfer: () => void;
  onReopenBoard?: () => void;
  onNewProblem: () => void;
  onRetry: () => void;
}

export function LearningChat(props: LearningChatProps) {
  const t = useUiText();
  const isHome = !props.session && props.messages.length === 0 && !props.reviewProblem;
  const [knowledgeMapOpen, setKnowledgeMapOpen] = useState(false);
  const [knowledgeMapFocus, setKnowledgeMapFocus] = useState<MapFocus | undefined>();
  const [exportOpen, setExportOpen] = useState(false);
  const [originalOverlayKey, setOriginalOverlayKey] = useState<string | null>(null);
  const [pacingMenuKey, setPacingMenuKey] = useState<string | null>(null);
  const pacingMenuRef = useRef<HTMLDivElement | null>(null);
  const [input, setInput] = useState(() => isHome ? homeExamples[0].problem : "");
  const [inputOnHome, setInputOnHome] = useState(isHome);
  // Home examples are drafts, never answers in a newly opened lesson.
  if (inputOnHome !== isHome) {
    setInputOnHome(isHome);
    setInput(isHome ? homeExamples[0].problem : "");
  }
  const [selectedQuote, setSelectedQuote] = useState<{ text: string; requestId: string; range: Range } | null>(null);
  const quote = selectedQuote?.requestId === props.session?.requestId ? selectedQuote?.text : undefined;
  const [fileError, setFileError] = useState("");
  const [hasNewContent, setHasNewContent] = useState(false);
  const [suggestionsBelow, setSuggestionsBelow] = useState(false);
  const seenSuggestionGroups = useRef(new Set<string>());
  const suggestionsRef = useRef<HTMLDivElement | null>(null);
  const [questionGateId, setQuestionGateId] = useState<string | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const headerRef = useRef<HTMLElement | null>(null);
  const composerRef = useRef<HTMLFormElement | null>(null);
  const composerDockRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const nearBottomRef = useRef(true);
  const hasNewContentRef = useRef(false);
  const previousContentVersionRef = useRef("");
  const gate = props.session?.flow.activeGate ?? null;
  const answerMode = gate?.kind === "node_answer" || gate?.kind === "solution_recall_answer" || gate?.kind === "original_answer" || gate?.kind === "transfer_answer";
  const promptChoices = gate?.prompt ? parseLearningPrompt(gate.prompt).choices : [];
  const sessionAnswerChoices = gate?.answerChoices ?? choicesFromSession(props.session, gate);
  const answerChoices = sessionAnswerChoices ?? (promptChoices.length ? promptChoices : undefined);
  const choicesDerivedFromPrompt = !sessionAnswerChoices?.length && promptChoices.length > 0;
  const choiceAnswerMode = Boolean(answerChoices?.length);
  const questionMode = Boolean(quote || (answerMode && gate?.id && questionGateId === gate.id));
  const responseIntent = answerMode && !questionMode ? "answer" : "question";
  const hasPendingRetry = Boolean(props.retryLabel);
  const showResponseTools = Boolean(props.session && !quote && !hasPendingRetry && (!choiceAnswerMode || questionMode) && !props.reviewProblem);
  const currentTask = gate && !hasPendingRetry ? currentTaskCopy(props.session, gate, questionMode) : null;
  const canAttach = !props.session && !props.busy && !props.reviewProblem;
  useReadingHeader(scrollRef, headerRef, !isHome, props.session?.requestId ?? "pending");
  const edgeFadeEnabled = !isHome && !quote;
  useEffect(() => {
    const area = scrollRef.current, dock = composerDockRef.current;
    if (!edgeFadeEnabled || !area || !dock) return;
    return observeChatEdgeFade(area, dock);
  }, [edgeFadeEnabled]);
  useEffect(() => { if (!isHome) void preloadLearningText().catch(() => {}); }, [isHome]);
  const solutionDisplay = props.session?.flow.viewedSolution && gate?.kind !== "solution_review" ? "locked" as const : "normal" as const;
  const hasActiveChatStream = props.messages.some((message) => message.surface !== "board" && message.role === "assistant" && (message.status === "streaming" || message.status === "finishing"));
  const hasWritingChatStream = props.messages.some((message) => message.surface !== "board" && message.role === "assistant" && message.status === "streaming");
  const visibleChatMessages = useMemo(() => props.messages.filter((message) => message.surface !== "board"), [props.messages]);
  const initialReading = props.busy && !hasPendingRetry && !props.reviewProblem && !visibleChatMessages.some(message => message.role === "assistant" && message.kind === "assistant" && (hasExplanationBody(message.text) || message.status === "error"));
  const firstLessonComplete = visibleChatMessages.some(message => message.role === "assistant" && message.kind === "assistant" && message.status === "complete" && hasExplanationBody(message.text));
  const firstMessage = visibleChatMessages[0];
  const originalQuestion = firstMessage?.role === "user" && !firstMessage.reference && firstMessage.status !== "error" && !props.reviewProblem
    && !(props.retryLabel && props.retryMessageId === firstMessage.id) ? firstMessage : null;
  const activeProblemKey = props.session?.requestId ?? originalQuestion?.id ?? "home";
  const originalOverlayOpen = !isHome && originalOverlayKey === activeProblemKey;
  const pacingMenuOpen = !isHome && pacingMenuKey === activeProblemKey;
  useEffect(() => {
    if (!pacingMenuOpen) return;
    const onPointerDown = (event: PointerEvent) => {
      if (pacingMenuRef.current && event.target instanceof Node && !pacingMenuRef.current.contains(event.target)) {
        setPacingMenuKey(null);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setPacingMenuKey(null);
    };
    document.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [pacingMenuOpen]);
  const openKnowledgeMap = useCallback((focus?: MapFocus) => { setKnowledgeMapFocus(focus); setKnowledgeMapOpen(true); }, []);
  const activeSuggestions = useMemo(() => {
    const activeIds = new Set(props.session?.flow.suggestedQuestions?.map((item) => item.id));
    return visibleChatMessages.filter((message) => message.role === "assistant").flatMap((message) =>
      message.suggestions?.filter((item) => activeIds.has(item.id)) ?? []);
  }, [visibleChatMessages, props.session?.flow.suggestedQuestions]);
  const suggestionKey = JSON.stringify([props.session?.requestId, activeSuggestions.map((item) => [item.id, item.text])]);
  const showSuggestions = !props.busy && !hasPendingRetry && activeSuggestions.length > 0;
  const showSuggestionHint = showSuggestions && suggestionsBelow;
  const lastUserIndex = visibleChatMessages.reduce((last, message, index) => message.role === "user" ? index : last, -1);
  const hasAssistantOutputForCurrentTurn = props.busy && visibleChatMessages.slice(lastUserIndex + 1).some((message) => message.role === "assistant" && message.status !== "error");
  const isPreparingNextTurn = Boolean(props.session && props.busy && hasAssistantOutputForCurrentTurn && !hasWritingChatStream);

  useEffect(() => {
    if (!showSuggestions) return;
    const area = scrollRef.current;
    const target = suggestionsRef.current;
    const update = () => {
      const firstQuestion = target?.querySelector("button");
      if (!area || !firstQuestion) { setSuggestionsBelow(false); return; }
      const bounds = area.getBoundingClientRect();
      const question = firstQuestion.getBoundingClientRect();
      const dock = composerDockRef.current?.getBoundingClientRect();
      const bottom = Math.min(bounds.bottom, window.innerHeight, dock && dock.height > 0 ? dock.top : bounds.bottom);
      const visibleHeight = Math.min(bottom, question.bottom) - Math.max(bounds.top, question.top, 0);
      if (!quote && !knowledgeMapOpen && question.height > 0 && visibleHeight >= Math.min(question.height, 60)) seenSuggestionGroups.current.add(suggestionKey);
      setSuggestionsBelow(!seenSuggestionGroups.current.has(suggestionKey) && isSuggestionBelowViewport(bottom, question.top, question.height));
    };
    let frame: number | undefined;
    const schedule = () => {
      if (frame !== undefined) return;
      frame = requestAnimationFrame(() => { frame = undefined; update(); });
    };
    schedule();
    area?.addEventListener("scroll", schedule, { passive: true });
    window.addEventListener("resize", schedule);
    const observer = new ResizeObserver(schedule);
    if (area) observer.observe(area);
    if (area?.firstElementChild) observer.observe(area.firstElementChild);
    if (target) observer.observe(target);
    return () => {
      if (frame !== undefined) cancelAnimationFrame(frame); observer.disconnect();
      area?.removeEventListener("scroll", schedule); window.removeEventListener("resize", schedule);
    };
  }, [suggestionKey, showSuggestions, quote, knowledgeMapOpen]);

  useEffect(() => {
    const area = scrollRef.current;
    const latest = props.messages.at(-1);
    // Emptying a conversation is not an arrival of new teaching content.
    if (isHome) {
      previousContentVersionRef.current = "";
      nearBottomRef.current = true;
      hasNewContentRef.current = false;
      return;
    }
    const contentVersion = `${latest?.id ?? ""}:${latest?.text.length ?? 0}:${gate?.id ?? ""}:${props.busy}`;
    if (contentVersion === previousContentVersionRef.current) return;
    if (previousContentVersionRef.current && !nearBottomRef.current && !hasNewContentRef.current) {
      hasNewContentRef.current = true;
      setHasNewContent(true);
    }
    previousContentVersionRef.current = contentVersion;
    if (!area || !nearBottomRef.current) return;
    if (hasNewContentRef.current) {
      hasNewContentRef.current = false;
      setHasNewContent(false);
    }
    const frame = window.requestAnimationFrame(() => {
      if (!nearBottomRef.current) return;
      const selection = window.getSelection();
      if (selection && !selection.isCollapsed && selection.anchorNode && area.contains(selection.anchorNode)) return;
      area.scrollTo({ top: area.scrollHeight, behavior: "auto" });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [isHome, props.messages, props.busy, gate?.id]);

  useEffect(() => {
    const area = textareaRef.current;
    if (!area) return;
    if (!input) {
      area.style.height = "44px";
      return;
    }
    area.style.height = "0px";
    area.style.height = `${Math.min(isHome ? 240 : 128, Math.max(44, area.scrollHeight))}px`;
  }, [input, gate?.id, questionMode, isHome]);

  const dismissQuoteOnScroll = useCallback(() => {
    textareaRef.current?.blur();
    window.getSelection()?.removeAllRanges();
    setSelectedQuote(null);
  }, []);
  useQuoteScrollDismiss(Boolean(quote), composerRef, dismissQuoteOnScroll);
  const cancelQuote = () => {
    const area = scrollRef.current;
    const top = area?.scrollTop ?? 0;
    // End text editing/selection before returning ownership of gestures to the conversation.
    textareaRef.current?.blur();
    window.getSelection()?.removeAllRanges();
    flushSync(() => { setSelectedQuote(null); });
    if (area) { area.scrollTop = top; area.focus({ preventScroll: true }); }
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const text = input.trim();
    if (!text || props.busy) return;
    // Return the focused floating editor before onQuestion starts streaming and
    // disables the textarea. Use the same synchronous teardown as cancellation.
    // Keep `quote` from this render so clearing the UI cannot lose the request context.
    if (quote) cancelQuote();
    if (questionMode || gate?.kind === "step_answer") props.onQuestion(text, quote);
    else {
      const submitted = props.onSend(text);
      if (!props.session && (submitted instanceof Promise ? await submitted : submitted) === false) return;
    }
    setInput(current => current.trim() === text ? "" : current);
    setSelectedQuote(null);
    setQuestionGateId(null);
  };

  const fileChange = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.currentTarget.value = "";
    if (!file) return;
    if (!file.type.startsWith("image/")) return setFileError("请选择图片文件");
    if (file.size > 20 * 1024 * 1024) return setFileError("图片不能超过 20MB");
    setFileError("");
    props.onFile(file);
  };

  const retakeFileChange = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.currentTarget.value = "";
    if (!file) return;
    if (!file.type.startsWith("image/")) return setFileError("请选择图片文件");
    if (file.size > 20 * 1024 * 1024) return setFileError("图片不能超过 20MB");
    setFileError("");
    props.onFile(file, true);
  };

  const responsePhotoChange = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.currentTarget.value = "";
    if (!file) return;
    if (!file.type.startsWith("image/")) return setFileError("请选择图片文件");
    if (file.size > 20 * 1024 * 1024) return setFileError("图片不能超过 20MB");
    setFileError("");
    props.onResponsePhoto(file, responseIntent);
  };

  const updateScrollState = () => {
    const area = scrollRef.current;
    if (!area) return;
    const nextNearBottom = area.scrollHeight - area.scrollTop - area.clientHeight < 96;
    nearBottomRef.current = nextNearBottom;
    if (nextNearBottom && hasNewContentRef.current) {
      hasNewContentRef.current = false;
      setHasNewContent(false);
    }
  };

  const jumpToLatest = () => {
    const area = scrollRef.current;
    if (!area) return;
    nearBottomRef.current = true;
    if (hasNewContentRef.current) {
      hasNewContentRef.current = false;
      setHasNewContent(false);
    }
    area.scrollTo({ top: area.scrollHeight, behavior: "smooth" });
  };

  const effectiveVip = props.vipTheme ?? Boolean(props.payAccount?.entitlement?.isMember);

  return <main className={`${headerStyles.shell} learning-chat-shell mx-auto flex h-dvh w-full max-w-3xl flex-col overflow-hidden ${isHome ? `home-chat-shell${effectiveVip ? " home-vip-theme" : ""}${props.vipFlipping ? " home-vip-flipping" : ""}` : "lesson-chat-shell bg-[#f7f6f2]"}`}>
    <header ref={headerRef} className={`chat-header z-20 flex shrink-0 items-center justify-between px-4 backdrop-blur-xl sm:px-6 ${isHome ? "home-chat-header py-4" : "border-b border-stone-200/80 bg-[#f7f6f2]/92 py-3"}`}>
      <div className={`flex min-w-0 items-center ${isHome ? "gap-2.5" : "gap-2"}`}>
        {!isHome && (
          <button
            type="button"
            onClick={props.onNewProblem}
            aria-label={t("返回首页")}
            title={t("返回首页")}
            className="chat-back-home flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-stone-600 transition hover:bg-stone-200/60 hover:text-stone-950 active:scale-95"
          >
            <ChevronIcon className="h-5 w-5 rotate-180"/>
          </button>
        )}
        <CommaCompanion className="brand-mark" thinking={props.busy} canCelebrate={!props.notice && !hasPendingRetry} vip={effectiveVip}/>
        {isHome && <span className="home-brand whitespace-nowrap text-xs font-semibold tracking-wide text-stone-600">{t("专注作业")}</span>}
        {!isHome && props.session && (
          <div ref={pacingMenuRef} className="relative min-w-0">
            <button
              type="button"
              disabled={props.busy}
              aria-expanded={pacingMenuOpen}
              aria-haspopup="menu"
              onClick={() => setPacingMenuKey((current) => (current === activeProblemKey ? null : activeProblemKey))}
              className="lesson-grade-pill inline-flex max-w-full items-center gap-1 rounded-full border border-stone-200/80 bg-white/80 px-2.5 py-1 text-[10px] font-medium text-stone-500 transition hover:border-emerald-300 hover:text-emerald-900 disabled:opacity-55"
            >
              <span className="truncate">{t("模型识别为{grade}题", { grade: t(gradeBandLabels[props.session.problem.gradeBand]) })}</span>
              <ChevronIcon className={`h-2.5 w-2.5 shrink-0 transition-transform ${pacingMenuOpen ? "rotate-90" : ""}`}/>
            </button>
            {pacingMenuOpen && !props.busy && (
              <div
                role="menu"
                aria-label={t("微调讲解深度")}
                className="lesson-pacing-menu absolute left-0 top-[calc(100%+6px)] z-30 w-52 rounded-2xl border border-stone-200 bg-white p-1.5 shadow-xl"
              >
                <p className="px-2.5 py-1 text-[10px] font-medium text-stone-400">{t("学段判偏了？微调讲法")}</p>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setPacingMenuKey(null);
                    props.onQuestion(t("这道题对我来说有点难，请用更通俗、像给低年级同学讲一样的方式，把刚才的关键思路重新讲一遍。"));
                  }}
                  className="flex w-full items-center justify-between rounded-xl px-2.5 py-2 text-left text-xs font-medium text-stone-700 transition hover:bg-emerald-50 hover:text-emerald-900"
                >
                  <span>{t("换更通俗的讲法")}</span>
                  <span className="text-[10px] text-stone-400">{t("更易懂")}</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setPacingMenuKey(null);
                    const formulaSubject = ["math", "physics", "chemistry"].includes(props.session!.problem.subject);
                    props.onQuestion(
                      t(
                        formulaSubject
                          ? "请用更精炼的标准学科公式和严谨步骤，把这道题的关键推导梳理一遍。"
                          : "请用更精炼的标准学科思路和严谨步骤，把这道题的关键分析梳理一遍。",
                      ),
                    );
                  }}
                  className="flex w-full items-center justify-between rounded-xl px-2.5 py-2 text-left text-xs font-medium text-stone-700 transition hover:bg-emerald-50 hover:text-emerald-900"
                >
                  <span>{t(["math", "physics", "chemistry"].includes(props.session.problem.subject) ? "用标准公式讲" : "用标准步骤讲")}</span>
                  <span className="text-[10px] text-stone-400">{t("更严谨")}</span>
                </button>
              </div>
            )}
          </div>
        )}
      </div>
      <div className="chat-header-actions flex shrink-0 items-center gap-1.5">
        {isHome && props.payAccount?.abVariant === "pay" ? (
          <HeaderPayAccountPill
            account={props.payAccount}
            vip={effectiveVip}
            onOpenProfile={props.onOpenPersonalCenter ?? props.payAccount.onOpenAccount}
          />
        ) : (
          isHome && props.onOpenPersonalCenter && (
            <button
              type="button"
              onClick={props.onOpenPersonalCenter}
              aria-label={t("个人中心")}
              title={t("个人中心与意见反馈")}
              className="pay-account-pill pay-account-pill--icon flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-stone-200/90 bg-white/85 text-stone-600 transition hover:bg-white active:scale-95"
            >
              <ProfileGlyph className="h-4 w-4" />
            </button>
          )
        )}
        {!isHome && originalQuestion && (
          <button
            type="button"
            onClick={() => setOriginalOverlayKey(activeProblemKey)}
            aria-label={t("对照原题")}
            title={t("随时浮层对照原题")}
            className="chat-original-overlay-trigger flex min-h-11 min-w-11 items-center justify-center gap-1 rounded-xl px-2 text-xs font-medium text-stone-600 transition hover:bg-white hover:text-emerald-800"
          >
            <BookIcon className="h-[17px] w-[17px]"/>
            <span className="hidden min-[480px]:inline">{t("原题")}</span>
          </button>
        )}
        {props.messages.length > 0 && <button type="button" onClick={() => setExportOpen(true)} aria-label={t("导出 PDF")} title={t("导出当前全部对话")} className="chat-export-trigger flex min-h-11 min-w-11 items-center justify-center gap-1.5 rounded-xl px-2 text-xs font-medium text-stone-500 transition hover:bg-white hover:text-emerald-800"><DownloadIcon className="h-[18px] w-[18px]"/><span className="hidden min-[380px]:inline">{t("导出 PDF")}</span></button>}
        {props.session && <button type="button" onClick={props.onNewProblem} aria-label={t("开始新题")} title={t("开始新题")} className="chat-new-problem min-h-11 rounded-xl px-3 text-xs font-semibold text-stone-500 transition hover:bg-white hover:text-stone-900"><RefreshIcon className="h-[18px] w-[18px]"/><span>{t("开始新题")}</span></button>}
      </div>
    </header>

    <div ref={scrollRef} tabIndex={-1} aria-label={t("对话内容")} onScroll={updateScrollState} className={`chat-scroll min-h-0 flex-1 overflow-y-auto overscroll-y-contain px-4 sm:px-6 ${isHome ? "home-chat-scroll pb-5 pt-0" : "pb-7 pt-5"}`}>
      {isHome ? <EmptyConversation statisticsEnabled={props.statisticsEnabled} ready={props.ready} serviceStatus={props.serviceStatus} serviceError={props.serviceError} onRetryService={props.onRetryService} fileError={fileError} motionPaused={props.busy || props.homeMotionPaused} payAccount={props.payAccount} vip={effectiveVip}/> : <div className="mx-auto flex w-full max-w-2xl flex-col gap-4">
        {props.sheetSessionBanner && (
          <div className="sheet-lesson-bar flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-emerald-200/80 bg-[#f2f8f4] px-3.5 py-2.5 text-xs text-emerald-950 shadow-[0_2px_10px_rgba(20,66,54,0.05)]">
            <div className="flex min-w-0 items-center gap-2">
              <span className="h-2 w-2 shrink-0 rounded-full bg-emerald-600" aria-hidden="true" />
              <span className="truncate font-semibold">
                {props.sheetSessionBanner.activeNumber
                  ? t("整页批改 · 第 {num} 题", { num: props.sheetSessionBanner.activeNumber })
                  : t("整页批改进行中")}
                {props.sheetSessionBanner.remainingCount > 0
                  ? t(" · 还剩 {count} 题待订正", { count: props.sheetSessionBanner.remainingCount })
                  : t(" · 本页待订正题已全部听讲 ✓")}
              </span>
            </div>
            <div className="flex shrink-0 items-center gap-1.5">
              <button
                type="button"
                disabled={props.sheetSessionBanner.busy}
                onClick={props.sheetSessionBanner.onReturnToSheet}
                className="rounded-xl border border-emerald-200 bg-white px-2.5 py-1.5 text-[11.5px] font-semibold text-emerald-900 transition hover:bg-emerald-50 disabled:opacity-50"
              >
                {t("返回批改单")}
              </button>
              {props.sheetSessionBanner.hasNextItem && props.sheetSessionBanner.onNextItem && (
                <button
                  type="button"
                  disabled={props.sheetSessionBanner.busy}
                  onClick={props.sheetSessionBanner.onNextItem}
                  className="rounded-xl bg-[#19473b] px-2.5 py-1.5 text-[11.5px] font-semibold text-white transition hover:bg-[#21594b] disabled:opacity-50"
                >
                  {props.sheetSessionBanner.nextItemNumber
                    ? t("下一错题 ({num}) →", { num: props.sheetSessionBanner.nextItemNumber })
                    : t("下一道错题 →")}
                </button>
              )}
            </div>
          </div>
        )}
        {originalQuestion && <OriginalQuestion key={originalQuestion.id} message={originalQuestion} problem={props.session?.problem}/>}
        {originalQuestion && <RepairOriginalQuestion key={`repair:${originalQuestion.id}`} message={originalQuestion} problem={props.session?.problem} busy={props.busy} onFile={props.onFile}/>}
        {!props.reviewProblem && firstLessonComplete && props.session?.problem.childWork?.trim() && (
          <aside className="child-work-diagnostic flex items-start gap-2.5 rounded-2xl border border-amber-200/80 bg-amber-50/70 px-3.5 py-2.5 text-xs text-amber-950" aria-label={t("已识别学生作答")}>
            <span className="mt-1 h-1.5 w-1.5 shrink-0 rounded-full bg-amber-500" aria-hidden="true"/>
            <div className="min-w-0 flex-1">
              <p className="font-semibold text-amber-900">{t("已看到你的作答 · 顺着你的思路定位卡点")}</p>
              <p className="mt-0.5 line-clamp-2 text-[11.5px] leading-5 text-amber-900/85">
                {props.session.problem.childWork.trim()}
              </p>
            </div>
          </aside>
        )}
        {!props.reviewProblem && (props.session && props.stateToken
          ? <ConversationKnowledgeMap key={`map:${props.session.requestId}:${JSON.stringify(props.session.problem)}`} session={props.session} stateToken={props.stateToken} enabled={firstLessonComplete || knowledgeMapOpen} messages={visibleChatMessages} hideGuide={solutionDisplay === "locked"} open={knowledgeMapOpen} focus={knowledgeMapFocus} onOpen={openKnowledgeMap} onClose={() => setKnowledgeMapOpen(false)} askDisabled={props.busy || hasPendingRetry} onOpenWeakMap={props.onOpenWeakMap} onAskConcept={(concept) => { props.onQuestion(`我不太懂知识图谱里的「${concept.title}」，能结合这道题帮我用更简单的话细讲一下吗？`, concept.evidence || undefined); }}/>
          : props.busy && !props.session ? <ConversationMapPending/> : null)}
        <MessageList messages={visibleChatMessages} initialReading={Boolean(initialReading)} originalQuestionId={originalQuestion?.id} solutionDisplay={solutionDisplay} retryMessageId={props.retryLabel ? props.retryMessageId : null} busy={props.busy} onRetry={props.retryLabel ? props.onRetry : undefined}/>
        {props.reviewProblem && (props.reviewProblem.missingVisualInformation?.length
          ? <MissingProblemImage problem={props.reviewProblem} onFileChange={fileChange} busy={props.busy}/>
          : <RecognitionReview key={`${firstMessage?.id ?? "review"}:${props.reviewProblem.text}`} problem={props.reviewProblem} imageUrl={firstMessage?.role === "user" ? firstMessage.imageUrl : undefined} onRetake={retakeFileChange} onConfirm={props.onConfirmProblem} busy={props.busy}/>)}
        {initialReading ? <FirstExplanationPending label={props.loadingLabel} photoUrl={originalQuestion?.imageUrl} onCancel={props.onNewProblem} text={visibleChatMessages.find(message => message.role === "assistant" && message.kind === "assistant" && message.status === "streaming")?.text}/> : <ChatThinking active={props.busy && !hasActiveChatStream && !hasAssistantOutputForCurrentTurn} label={props.loadingLabel}/>}
        {isPreparingNextTurn && gate?.kind !== "step_answer" && <NextTurnPlaceholder/>}
        {(!props.busy || gate?.kind === "step_answer") && (!hasPendingRetry || gate?.kind === "step_answer") && gate && <GateCard busy={props.busy} onTranscribeStep={props.onTranscribeStep} gate={gate} answerChoices={answerChoices} choicesDerivedFromPrompt={choicesDerivedFromPrompt} allowFullSolution={!props.session?.flow.viewedSolution} illustrationAvailability={props.illustrationAvailability ?? { available: true }} onChoice={props.onChoice} onAnswer={props.onSend}
          knowledgeMapAction={!props.busy && !hasPendingRetry && !props.reviewProblem && props.session && props.stateToken ? <KnowledgeMapPreview key={`map-preview:${props.session.requestId}`} session={props.session} onOpen={openKnowledgeMap}/> : null}/>}
        {!gate && !props.busy && !hasPendingRetry && !props.reviewProblem && props.session && props.stateToken && <KnowledgeMapPreview key={`map-preview:${props.session.requestId}`} session={props.session} onOpen={openKnowledgeMap}/>}
        {props.session && !props.reviewProblem && !hasPendingRetry && gate && ["understanding", "solution_review", "post_solution"].includes(gate.kind)
          && props.session.flow.pathNodeIds.length === 0 && supportsRectangleExperiment(props.session.problem)
          && visibleChatMessages.some(message => message.role === "assistant" && message.kind === "assistant" && message.status === "complete")
          && <RectangleExperiment key={`rect-exp:${props.session.requestId}`} disabled={props.busy} onAsk={props.onQuestion}/>}
        {BOARD_UI_ENABLED && !props.busy && !hasPendingRetry && props.onReopenBoard && props.session?.flow.stage !== "complete" && <button type="button" onClick={props.onReopenBoard} className="flex min-h-11 w-full items-center justify-between rounded-2xl border border-stone-200 bg-white/70 px-4 text-left text-[11px] font-semibold text-stone-600 transition hover:border-stone-400 hover:bg-white active:scale-[.99]"><span>{t("再次查看刚才的板书")}</span><span className="text-[9px] font-normal text-stone-400">{t("不改变当前任务")}</span></button>}
        {!props.busy && props.session?.flow.stage === "complete" && !gate && <CompletionActions session={props.session} abVariant={props.payAccount?.abVariant ?? "pay"} onTransfer={props.onRequestTransfer} onNew={props.onNewProblem}/>}
        {!props.busy && props.session?.flow.stage === "reviewed_complete" && !gate && <ReviewCompletionActions session={props.session} abVariant={props.payAccount?.abVariant ?? "pay"} onRetryOriginal={props.onRetryOriginal} onTransfer={props.onRequestTransfer} onNew={props.onNewProblem}/>}
        {/* Async suggestions must follow all task controls so arriving questions cannot push a button out from under a tap. */}
        {showSuggestions && <div ref={suggestionsRef}><SuggestedQuestionTrail suggestions={activeSuggestions} onSuggestion={props.onSuggestion}/></div>}
      </div>}
    {exportOpen && <ConversationExport key={`export:${props.session?.requestId ?? "pending"}`} messages={props.messages} session={props.session} onClose={() => setExportOpen(false)}/>}
    {!isHome && originalOverlayOpen && originalQuestion && (
      <OriginalQuestionOverlay
        message={originalQuestion}
        problem={props.session?.problem}
        onClose={() => setOriginalOverlayKey(null)}
      />
    )}
    {props.session && <SelectionAsk key={`selection:${props.session.requestId}`} root={scrollRef} disabled={knowledgeMapOpen || exportOpen || originalOverlayOpen || Boolean(quote) || props.busy || hasPendingRetry || Boolean(props.reviewProblem)} onAsk={(text, range) => {
      if (text.length > 12000) { setFileError("选中文字过长，请将引用控制在 12000 字以内。"); return; }
      flushSync(() => {
        setSelectedQuote({ text, range, requestId: props.session!.requestId });
        setFileError("");
        setQuestionGateId(gate?.id ?? null);
      });
      textareaRef.current?.focus({ preventScroll: true });
    }}/>}
    </div>

    {props.notice && <div role="alert" className="chat-toast absolute inset-x-4 top-[68px] z-40 mx-auto flex max-w-md items-center gap-3 rounded-2xl bg-stone-950 px-4 py-3 text-xs leading-5 text-white shadow-2xl"><p className="min-w-0 flex-1"><InfoIcon className="mr-2 inline h-4 w-4 align-[-3px]"/>{t(props.notice)}</p>{props.retryLabel && <button type="button" disabled={props.busy} onClick={props.onRetry} className="min-h-11 shrink-0 rounded-xl bg-white px-3 text-[11px] font-semibold text-stone-950 disabled:opacity-40">{t(props.retryLabel)}</button>}</div>}
    <div ref={composerDockRef} className="chat-composer-dock shrink-0">
    <form ref={composerRef} onSubmit={submit} className={`chat-composer relative z-20 shrink-0 px-3 pb-[max(10px,env(safe-area-inset-bottom))] pt-3 backdrop-blur-xl sm:px-5 ${isHome ? "home-chat-composer" : "border-t border-stone-200/80 bg-[#f7f6f2]/95"}`}>
{quote && <div className="chat-quote-preview mx-auto mb-2 flex max-w-2xl gap-2 rounded-xl border border-emerald-900/10 bg-emerald-50/70 px-3 py-2" aria-label={t("正在引用的文字")}><div className="min-w-0 flex-1"><p className="mb-1 text-xs font-semibold text-emerald-800">{t("针对这段文字提问")}</p><div className="chat-quote-preview__body"><RichLearningText text={quote} compact/></div></div><button type="button" aria-label={t("取消引用")} className="chat-quote-preview__close" title={t("取消引用")} onClick={cancelQuote}><span aria-hidden="true">×</span></button></div>}
      {shouldShowChatJump(isHome, Boolean(quote), hasNewContent, showSuggestionHint) && <button type="button" onClick={() => {
        if (showSuggestionHint && suggestionsRef.current && scrollRef.current) {
          const area = scrollRef.current;
          area.scrollTo({ top: area.scrollTop + suggestionsRef.current.getBoundingClientRect().top - area.getBoundingClientRect().top - 12, behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
        } else jumpToLatest();
      }} className="chat-new-message absolute bottom-full left-1/2 z-30 mb-3 min-h-11 max-w-[90%] -translate-x-1/2 rounded-full bg-stone-950 px-4 py-2 text-xs font-semibold text-white shadow-xl">
        {t(chatJumpLabel(hasNewContent, showSuggestionHint))}
      </button>}
      {isHome && <div className="home-entry-actions mx-auto max-w-2xl">
        {props.onOpenSheetCheck ? (
          <div className="home-core-grid">
            <label className={`home-core-card home-core-card--solve ${!props.ready ? "is-unavailable" : ""}`}>
              <div className="home-core-card__head">
                <span className="home-core-card__lens" aria-hidden="true"><CameraIcon/></span>
                <ArrowIcon className="home-core-card__arrow"/>
              </div>
              <div className="home-core-card__body">
                <span className="home-core-card__title">{t("拍照解题")}</span>
                <span className="home-core-card__desc">{t("单题拍图 · 一步步讲透")}</span>
              </div>
              <input aria-label={t("拍照解题")} disabled={!props.ready} type="file" accept="image/*" capture="environment" className="sr-only" onChange={fileChange}/>
            </label>
            <button
              type="button"
              className="home-core-card home-core-card--sheet home-sheet-beta-entry"
              disabled={props.busy}
              onClick={props.onOpenSheetCheck}
            >
              <div className="home-core-card__head">
                <span className="home-core-card__sheet-icon" aria-hidden="true">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M14 2.5H7.2A2.2 2.2 0 0 0 5 4.7v14.6a2.2 2.2 0 0 0 2.2 2.2h9.6a2.2 2.2 0 0 0 2.2-2.2V7.5L14 2.5Z"/>
                    <path d="M14 2.5v5h5"/>
                    <path d="m9.2 14.4 2 2 4-4.2"/>
                  </svg>
                </span>
                <span className="home-core-card__badge">Beta</span>
              </div>
              <div className="home-core-card__body">
                <span className="home-core-card__title">{t("整页批改")}</span>
                <span className="home-core-card__desc">{t("整卷速查 · 错题一键讲")}</span>
              </div>
            </button>
          </div>
        ) : (
          <label className={`home-camera-action ${!props.ready ? "is-unavailable" : ""}`}>
            <span className="home-camera-copy"><span>{t("拍照发题")}</span><ArrowIcon/></span><span className="home-camera-lens"><CameraIcon/></span>
            <input aria-label={t("拍照发题")} disabled={!props.ready} type="file" accept="image/*" capture="environment" className="sr-only" onChange={fileChange}/>
          </label>
        )}
        <div className="home-secondary-actions">
          <label className={`home-secondary-action ${!props.ready ? "is-unavailable" : ""}`}>
            <ImageIcon className="h-6 w-6"/><span>{t("从相册选择题目")}</span><ChevronIcon className="home-action-chevron"/>
            <input aria-label={t("从相册选择题目")} disabled={!props.ready} type="file" accept="image/*" className="sr-only" onChange={fileChange}/>
          </label>
          <button type="button" aria-label={t("白板写题")} className="home-secondary-action" disabled={!props.ready} onClick={() => props.onWhiteboard("question")}><PencilIcon className="h-6 w-6"/><span>{t("白板写题")}</span><ChevronIcon className="home-action-chevron"/></button>
          <RecommendToFriend className="home-secondary-action" icon={<ShareIcon className="h-6 w-6" aria-hidden="true" />} />
        </div>
      </div>}
      {currentTask && !quote && <div className="mx-auto mb-2 flex max-w-2xl items-center gap-2 px-1"><span className="h-1.5 w-1.5 shrink-0 rounded-full bg-amber-500"/><div className="min-w-0 flex-1"><span className="mr-1.5 text-[9px] font-semibold tracking-[.08em] text-stone-400">{t("当前环节")}</span><span className="text-[11px] font-semibold text-stone-600">{t(currentTask.intent)}</span></div>{answerMode && <button type="button" disabled={props.busy} onClick={() => { setQuestionGateId(questionMode ? null : gate?.id ?? null); setSelectedQuote(null); setInput(""); textareaRef.current?.focus(); }} className="min-h-11 shrink-0 rounded-xl px-2 text-[10px] font-semibold text-stone-500 transition hover:text-stone-900 disabled:opacity-40">{questionMode ? t("返回作答") : t("改为提问")}</button>}</div>}
      {!isHome && props.session && !props.busy && !hasPendingRetry && !props.reviewProblem && !quote && (
        <div className="quick-followup-chips mx-auto mb-2 flex max-w-2xl items-center gap-1.5 overflow-x-auto pb-0.5" role="group" aria-label={t("快捷追问")}>
          {(answerMode
            ? [
                "给我一个小提示",
                ["math", "physics", "chemistry"].includes(props.session.problem.subject) ? "第一步该怎么列式？" : "第一步该从哪入手？",
                "这道题的关键条件是什么？",
              ]
            : ["举个生活里的例子", "为什么会想到这一步？", "这步最容易错在哪？"]
          ).map((prompt) => (
            <button
              key={prompt}
              type="button"
              onClick={() => props.onQuestion(t(prompt))}
              className="shrink-0 rounded-full border border-emerald-900/12 bg-white/90 px-3 py-1.5 text-[11px] font-medium text-emerald-900/85 transition hover:border-emerald-500/40 hover:bg-emerald-50 active:scale-95"
            >
              {t(prompt)}
            </button>
          ))}
        </div>
      )}
      {isHome && <div className={`home-input-toolbar mx-auto flex max-w-2xl items-center ${props.payAccount?.abVariant === "pay" ? "justify-between gap-2" : "justify-end"}`}>
        {props.payAccount?.abVariant === "pay" && <HomeQuotaStrip account={props.payAccount}/>}
        <HomeExamples disabled={!props.ready || props.busy || hasPendingRetry} value={input} onSelect={text => { setInput(text); setFileError(""); }}/>
      </div>}
      <div className={`composer-surface mx-auto flex max-w-2xl flex-col gap-2 rounded-[22px] border border-stone-200 bg-white p-2 shadow-[0_10px_30px_rgba(41,37,36,.1)] focus-within:border-stone-400 ${isHome ? "home-input-panel" : ""}`}>
        <div className="chat-composer__input-row flex w-full items-end gap-1">
          {isHome && <KeyboardIcon className="home-input-icon h-6 w-6 shrink-0"/>}
          {canAttach && !isHome && <div className="flex shrink-0 items-center">
            <label aria-label={t("拍照发题")} className={`flex h-11 w-11 items-center justify-center rounded-xl text-stone-500 transition hover:bg-stone-100 ${props.ready ? "cursor-pointer" : "cursor-not-allowed opacity-35"}`}><CameraIcon className="h-5 w-5"/><input disabled={!props.ready} type="file" accept="image/*" capture="environment" className="sr-only" onChange={fileChange}/></label>
            <label aria-label={t("从相册选择题目")} className={`flex h-11 w-11 items-center justify-center rounded-xl text-stone-500 transition hover:bg-stone-100 ${props.ready ? "cursor-pointer" : "cursor-not-allowed opacity-35"}`}><ImageIcon className="h-5 w-5"/><input disabled={!props.ready} type="file" accept="image/*" className="sr-only" onChange={fileChange}/></label>
            <button type="button" aria-label={t("白板写题")} title={t("白板写题")} disabled={!props.ready} onClick={() => props.onWhiteboard("question")} className="flex h-11 w-11 items-center justify-center rounded-xl text-stone-500 transition hover:bg-stone-100 hover:text-stone-900 disabled:cursor-not-allowed disabled:opacity-35"><PencilIcon className="h-5 w-5"/></button>
          </div>}
          {!isHome && showResponseTools && <div aria-label={t("输入方式")} className="flex shrink-0 items-center border-r border-stone-100 pr-1">
            <button type="button" disabled={props.busy} onClick={() => props.onWhiteboard(responseIntent)} aria-label={t(responseIntent === "answer" ? "打开白板作答" : "打开白板提问")} title={responseIntent === "answer" ? t("白板作答") : t("白板提问")} className="flex h-10 w-10 items-center justify-center rounded-xl text-stone-500 transition hover:bg-stone-100 hover:text-stone-900 disabled:opacity-35"><PencilIcon className="h-4 w-4"/></button>
            <label aria-label={t(responseIntent === "answer" ? "拍照作答" : "拍照提问")} title={responseIntent === "answer" ? t("拍照作答") : t("拍照提问")} className={`flex h-10 w-10 items-center justify-center rounded-xl text-stone-500 transition hover:bg-stone-100 hover:text-stone-900 ${props.busy ? "pointer-events-none opacity-35" : "cursor-pointer"}`}><CameraIcon className="h-4 w-4"/><input type="file" accept="image/*" capture="environment" className="sr-only" onChange={responsePhotoChange}/></label>
          </div>}
          <textarea ref={textareaRef} value={input} onChange={(event) => setInput(event.target.value)} rows={1} maxLength={questionMode ? 300 : answerMode ? 2_000 : props.session ? 300 : 8_000} disabled={props.busy || hasPendingRetry || Boolean(props.reviewProblem) || (choiceAnswerMode && !questionMode)} placeholder={hasPendingRetry ? t("请先重试刚才未完成的步骤") : quote ? t("想问这段文字的什么？") : questionMode ? t(currentTask?.placeholder ?? "") : choiceAnswerMode ? t("请点击上方选项作答") : t(currentTask?.placeholder ?? composerPlaceholder(props.session, props.ready))} aria-label={questionMode ? t("询问当前步骤") : answerMode ? t("输入你的答案") : t("输入题目或问题")} className="min-h-11 min-w-0 flex-1 resize-none overflow-y-auto bg-transparent px-2 py-2.5 text-sm leading-6 outline-none placeholder:text-stone-400 disabled:opacity-50"/>
          <button type="submit" disabled={props.busy || hasPendingRetry || !input.trim() || Boolean(props.reviewProblem) || (choiceAnswerMode && !questionMode) || (!props.session && !props.ready)} aria-label={questionMode ? t("发送问题") : answerMode ? t("提交答案") : t("发送")} className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-stone-950 text-white transition active:scale-95 disabled:bg-stone-200 disabled:text-stone-400"><SendIcon className="h-5 w-5"/></button>
        </div>
      </div>
      {isHome && <div className="home-reasoning-picker mx-auto max-w-2xl"><ReasoningLevelPicker levels={props.reasoningLevels} level={props.reasoningLevel} onLevel={props.onReasoningLevel}/></div>}
      {fileError && <p className="mx-auto mt-2 max-w-2xl px-2 text-[10px] text-red-700">{t(fileError)}</p>}
    </form>
    </div>
    <VisitorAnalyticsSettings surface={isHome ? "home" : knowledgeMapOpen ? "map" : "chat"}/>
    <QuoteComposerMotion range={quote ? selectedQuote!.range : null} formRef={composerRef} dockRef={composerDockRef} scrollRef={scrollRef}/>
  </main>;
}

export function shouldShowChatJump(isHome: boolean, quoting: boolean, hasNewContent: boolean, hasSuggestionsBelow: boolean): boolean {
  return !isHome && !quoting && (hasNewContent || hasSuggestionsBelow);
}

export function isSuggestionBelowViewport(viewportBottom: number, questionTop: number, questionHeight: number): boolean {
  return questionTop + Math.min(questionHeight, 60) > viewportBottom;
}

export function chatJumpLabel(hasNewContent: boolean, hasSuggestionsBelow: boolean): string {
  return hasSuggestionsBelow ? hasNewContent ? "有新讲解 · 猜你想问 ↓" : "下面有猜你想问 ↓" : "有新讲解 ↓";
}

function EmptyConversation({
  ready,
  serviceStatus = ready ? "ready" : "loading",
  serviceError,
  onRetryService,
  fileError,
  motionPaused,
  statisticsEnabled,
  payAccount,
  vip = false,
}: {
  statisticsEnabled?: boolean;
  ready: boolean;
  serviceStatus?: "loading" | "ready" | "error";
  serviceError?: string;
  onRetryService?: () => void;
  fileError: string;
  motionPaused?: boolean;
  payAccount?: LearningChatPayAccountProps;
  vip?: boolean;
}) {
  const t = useUiText();
  const [slowConnect, setSlowConnect] = useState(false);

  useEffect(() => {
    if (ready || serviceStatus === "error") return;
    const timer = window.setTimeout(() => setSlowConnect(true), 1200);
    return () => window.clearTimeout(timer);
  }, [ready, serviceStatus]);

  const showWakingHint = !ready && serviceStatus !== "error" && slowConnect;

  return <section className="empty-chat home-canvas relative mx-auto w-full max-w-2xl px-3 pb-6 pt-8 sm:px-4 sm:pb-8">
    {payAccount?.abVariant === "pay" && !payAccount.isWechat && <WechatEnvBanner onOpenGuide={payAccount.onOpenWechatGuide}/>}
    <HomeWelcomeHero active={!motionPaused} statisticsEnabled={statisticsEnabled} abVariant={payAccount?.abVariant ?? "pay"} vip={vip} vipNickname={payAccount?.displayName}/>
    {fileError && (
      <p className="relative z-10 mt-3 flex items-center gap-2 text-xs leading-5 text-red-700">
        <InfoIcon className="h-3.5 w-3.5 shrink-0"/>
        {t(fileError)}
      </p>
    )}
    {!fileError && !ready && serviceStatus === "error" && (
      <div className="home-startup-status home-startup-status--error relative z-10" role="status">
        <InfoIcon className="h-3.5 w-3.5 shrink-0"/>
        <span>{serviceError ? t(serviceError) : t("服务暂时无法准备")}</span>
        {onRetryService && (
          <button type="button" onClick={onRetryService} className="home-startup-status__retry">
            {t("重新连接")}
          </button>
        )}
      </div>
    )}
    {!fileError && showWakingHint && (
      <p className="home-startup-status relative z-10" role="status">
        <span className="home-startup-status__dot" aria-hidden="true"/>
        <span>{t("小逗号正在连线，马上就好…")}</span>
      </p>
    )}
  </section>;
}

function ProfileGlyph({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.9"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden="true"
    >
      <circle cx="12" cy="8" r="3.75" />
      <path d="M5.2 19.8a6.8 6.8 0 0 1 13.6 0" />
    </svg>
  );
}

function HeaderPayAccountPill({
  account,
  vip,
  onOpenProfile,
}: {
  account: LearningChatPayAccountProps;
  vip: boolean;
  onOpenProfile: () => void;
}) {
  const t = useUiText();
  if (!account.authenticated) {
    if (account.loading) {
      if (account.isWechat) {
        return (
          <button
            type="button"
            onClick={onOpenProfile}
            aria-label={t("正在同步会员状态")}
            title={t("正在同步微信会员状态…")}
            className="pay-account-pill pay-account-pill--syncing flex h-8 shrink-0 items-center gap-1.5 rounded-full border border-emerald-900/12 bg-white/90 px-2.5 text-[11px] font-medium text-stone-500 whitespace-nowrap transition active:scale-95"
          >
            <span className="pay-account-pill__spinner" aria-hidden="true" />
            <span>{t("同步中…")}</span>
          </button>
        );
      }
      return (
        <button
          type="button"
          onClick={onOpenProfile}
          aria-label={t("个人中心")}
          title={t("个人中心与意见反馈")}
          className="pay-account-pill pay-account-pill--icon pay-account-pill--loading flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-stone-200/80 bg-white/80 text-stone-400 transition active:scale-95"
        >
          <ProfileGlyph className="h-4 w-4" />
        </button>
      );
    }
    if (account.isWechat) {
      return (
        <button
          type="button"
          onClick={onOpenProfile}
          aria-label={t("个人中心")}
          title={t("个人中心与意见反馈")}
          className="pay-account-pill flex h-8 shrink-0 items-center gap-1 rounded-full border border-emerald-200/90 bg-emerald-50/90 px-2.5 text-[11px] font-semibold text-emerald-800 whitespace-nowrap transition hover:bg-emerald-100 active:scale-95"
        >
          <ProfileGlyph className="h-3.5 w-3.5 text-emerald-700" />
          <span>{t("登录")}</span>
        </button>
      );
    }
    return (
      <button
        type="button"
        onClick={onOpenProfile}
        aria-label={t("个人中心")}
        title={t("个人中心与意见反馈")}
        className="pay-account-pill pay-account-pill--icon flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-stone-200/90 bg-white/85 text-stone-600 transition hover:bg-white active:scale-95"
      >
        <ProfileGlyph className="h-4 w-4" />
      </button>
    );
  }
  const ent = account.entitlement;
  const isPaidMember = Boolean(ent?.isPaidMember ?? (ent?.isMember && !ent?.isTrial));
  if (vip && ent?.isMember) {
    const title = isPaidMember
      ? ent.earlyBirdSeatNo
        ? t("个人中心 · 首批会员 #{seat}", { seat: ent.earlyBirdSeatNo })
        : t("个人中心 · 无限会员")
      : t("个人中心 · 试用会员（剩 {days} 天）", { days: Math.max(1, ent.trialDaysRemaining ?? 7) });
    return (
      <button
        type="button"
        onClick={onOpenProfile}
        aria-label={t("个人中心")}
        title={title}
        className="pay-account-pill pay-account-pill--vip flex h-8 shrink-0 items-center gap-1 rounded-full border border-amber-300/90 bg-amber-50/95 px-2.5 text-[11px] font-semibold text-amber-900 whitespace-nowrap transition hover:bg-amber-100 active:scale-95"
      >
        <ProfileGlyph className="h-3.5 w-3.5 text-amber-700" />
        <span>VIP</span>
      </button>
    );
  }
  const remaining = ent?.freeQuotaRemaining ?? 5;
  const low = remaining <= 1;
  return (
    <button
      type="button"
      onClick={onOpenProfile}
      aria-label={t("个人中心")}
      title={remaining === 0 ? t("个人中心 · 免费额度已用完") : t("个人中心 · 剩 {count} 题", { count: remaining })}
      className={`pay-account-pill flex h-8 shrink-0 items-center gap-1 rounded-full border px-2.5 text-[11px] font-semibold whitespace-nowrap transition active:scale-95 ${
        low
          ? "border-amber-300 bg-amber-50 text-amber-900 hover:bg-amber-100"
          : "border-stone-200/90 bg-white/90 text-stone-700 hover:bg-white"
      }`}
    >
      <ProfileGlyph className={`h-3.5 w-3.5 ${low ? "text-amber-700" : "text-stone-500"}`} />
      <span>{remaining === 0 ? t("升级") : t("剩{count}", { count: remaining })}</span>
    </button>
  );
}

function formatExpiryDate(iso: string | null | undefined, locale: "zh" | "en"): string {
  if (!iso) return "";
  if (locale === "zh") return formatDateZh(iso);
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
}

function HomeQuotaStrip({ account }: { account: LearningChatPayAccountProps }) {
  const t = useUiText();
  const locale = useUiLocale();
  if (!account.authenticated) {
    if (account.isWechat && account.loading) {
      return (
        <span className="home-quota-syncing inline-flex min-w-0 items-center gap-1.5 truncate text-[11px] font-medium text-stone-500" role="status">
          <span className="home-quota-syncing__dot" aria-hidden="true" />
          <span className="truncate">{t("正在同步微信会员状态…")}</span>
        </span>
      );
    }
    return (
      <button
        type="button"
        onClick={account.isWechat ? account.onStartLogin : account.onOpenWechatGuide}
        className="truncate text-left text-[11px] font-medium text-stone-500 transition hover:text-emerald-800"
      >
        {account.isWechat ? t("登录享 7 天 VIP 试用") : t("微信打开享 7 天 VIP 试用")}
      </button>
    );
  }
  const ent = account.entitlement;
  const isPaidMember = Boolean(ent?.isPaidMember ?? (ent?.isMember && !ent?.isTrial));
  const isTrial = Boolean(ent?.isTrial && !isPaidMember);
  if (ent?.isMember) {
    const expiry = isPaidMember ? ent.membershipExpiresAt : ent.trialExpiresAt;
    const expiryText = formatExpiryDate(expiry, locale);
    return (
      <button
        type="button"
        onClick={account.onOpenAccount}
        className="truncate text-left text-[11px] font-semibold text-amber-800 transition hover:underline"
      >
        {isTrial
          ? t("✦ VIP 试用 · 剩 {days} 天", { days: Math.max(1, ent.trialDaysRemaining ?? 7) })
          : expiryText
            ? t("✦ VIP 会员 · 至 {date}", { date: expiryText })
            : t("✦ VIP 会员")}
      </button>
    );
  }
  const remaining = ent?.freeQuotaRemaining ?? 0;
  const total = ent?.freeQuotaTotal ?? 5;
  return (
    <button
      type="button"
      onClick={account.onOpenPaywall}
      className={`truncate text-left text-[11px] font-medium transition hover:underline ${remaining <= 1 ? "text-amber-700" : "text-stone-500"}`}
    >
      {remaining > 0
        ? t("免费剩 {remaining}/{total} 题 · 升级", { remaining, total })
        : t("免费额度已用完 · 升级会员")}
    </button>
  );
}

function ReasoningLevelPicker({ levels, level, onLevel }: { levels: ReasoningAvailability[]; level: ReasoningLevel; onLevel: (level: ReasoningLevel) => void }) {
  const t = useUiText();
  return <div className="flex min-h-11 w-full items-center justify-between gap-2 px-1"><span className="pl-1 text-[9px] font-semibold tracking-[.1em] text-stone-400">{t("推理强度")}</span><div className="flex items-center gap-0.5">{levels.map((item) => <button type="button" key={item.id} onClick={() => onLevel(item.id)} disabled={!item.available} aria-pressed={level === item.id} title={t(item.available ? `${item.label}推理` : `${item.label}推理尚未配置`)} className={`flex min-h-11 items-center gap-1.5 rounded-full px-3 text-[10px] font-semibold transition active:scale-[.98] ${level === item.id ? "bg-stone-100 text-stone-900" : "text-stone-500 hover:text-stone-700 disabled:opacity-35"}`}><span className={`h-1.5 w-1.5 rounded-full ${level === item.id ? "bg-emerald-500" : "bg-stone-300"}`}/>{t(item.label)}</button>)}</div></div>;
}

const MessageList = memo(function MessageList({ messages, initialReading, originalQuestionId, solutionDisplay, retryMessageId, busy, onRetry }: { messages: ChatMessage[]; initialReading: boolean; originalQuestionId?: string; solutionDisplay: "normal" | "locked"; retryMessageId?: string | null; busy: boolean; onRetry?: () => void }) {
  const firstLesson = messages.findIndex(message => message.role === "assistant" && message.kind === "assistant" && message.status !== "error" && hasExplanationBody(message.text));
  return messages.filter((message, index) => message.id !== originalQuestionId && !(initialReading && message.role === "assistant" && message.status === "streaming" && !hasExplanationBody(message.text)) && !(originalQuestionId && (initialReading || index < firstLesson)
    && message.kind === "milestone" && message.status !== "error"
    && ["题目已经读懂，先从核心思路开始", "先抓住这道题的核心"].includes(message.text))).map((message) => <div key={message.id} className={`chat-message-entry chat-message-entry--${message.role} ${message.id === messages[firstLesson]?.id ? readingStyles.arrival : ""}`}>
    <MessageBubble message={message} solutionDisplay={solutionDisplay} onRetry={message.id === retryMessageId ? onRetry : undefined} retryBusy={message.id === retryMessageId && busy}/>
    {message.id === messages[firstLesson]?.id && message.status === "complete" && !busy && <SelectionHint/>}
    <MessageTime createdAt={message.createdAt}/>
  </div>);
});

const MessageBubble = memo(function MessageBubble({ message, solutionDisplay, onRetry, retryBusy }: { message: ChatMessage; solutionDisplay: "normal" | "locked"; onRetry?: () => void; retryBusy?: boolean }) {
  const t = useUiText();
  if (message.kind === "milestone") return <div className="chat-milestone flex items-center gap-3 py-1"><span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-stone-200 bg-white"><CheckIcon className="h-4 w-4"/></span><div className="h-px flex-1 bg-stone-200"/><div className="shrink-0 text-[11px] font-semibold text-stone-500"><RichLearningText text={t(message.text)} compact/></div></div>;
  if (message.kind === "path") return <div className="chat-path rounded-2xl border border-amber-200/70 bg-amber-50/70 p-4"><p className="text-[10px] font-semibold tracking-[.12em] text-amber-800">{t("正在补回缺失的基础")}</p><div className="mt-2 text-sm font-semibold leading-6 text-stone-800"><RichLearningText text={message.text} compact/></div><p className="mt-1 text-[10px] text-stone-500">{t("理解后会自动回到刚才的原题步骤")}</p></div>;
  if (message.kind === "result") return <div className={`rounded-2xl border px-4 py-3 text-sm leading-6 ${message.text.startsWith("✓") ? "border-emerald-200 bg-emerald-50 text-emerald-900" : "border-amber-200 bg-amber-50 text-amber-900"}`}><RichLearningText text={message.text} compact/></div>;
  if (message.role === "assistant" && message.scopeLabel === "原题完整讲解") {
    if (message.status === "error") return <div className="rounded-2xl border border-red-100 bg-red-50/60 px-4 py-3"><p className="text-xs font-semibold text-red-800">{t("完整讲解未完成")}</p><MessageFailure onRetry={onRetry} busy={retryBusy}/></div>;
    if (solutionDisplay === "locked") return <div className="rounded-2xl border border-stone-200 bg-white px-4 py-3"><p className="text-[10px] font-semibold tracking-[.1em] text-amber-700">{t("完整讲解已收起")}</p><p className="mt-1 text-xs leading-5 text-stone-500">{t("接下来只保留学习任务，避免答案继续影响独立思考。")}</p></div>;
  }
  const mine = message.role === "user";
  return <article className={`chat-message flex ${mine ? `chat-message--student ${message.reference ? "chat-message--referenced " : ""}justify-end` : "chat-message--teacher justify-start"}`}>
    <div className={`max-w-[90%] ${mine ? "rounded-[22px_22px_6px_22px] bg-stone-950 text-white" : "rounded-[6px_22px_22px_22px] border border-stone-200 bg-white text-stone-900 shadow-sm"} px-4 py-3`}>
      {mine && message.reference && <blockquote className="chat-message-reference"><p className="chat-message-reference__label">{`${t("引用 ·")} ${message.reference.scopeLabel}`}</p><p className="chat-message-reference__summary">{message.reference.sourceSummary}</p></blockquote>}
      {message.scopeLabel && !mine && <div className="mb-1.5 text-[9px] font-semibold tracking-[.1em] text-amber-700">{t("关于「")}<RichLearningText text={message.scopeLabel} compact/>{t("」")}</div>}
      {message.imageUrl && <img src={message.imageUrl} alt={t("学生发送的题目")} className="mb-3 max-h-56 w-full rounded-xl object-contain"/>}
      {mine
        ? <p className="whitespace-pre-wrap text-[15px] leading-7">{message.text}</p>
        : <CopyableLearningText text={message.text} status={message.status} emphasis={message.emphasis}/>}
      {(message.status === "error" || onRetry) && <MessageFailure onRetry={onRetry} busy={retryBusy} mine={mine}/>}
    </div>
  </article>;
});

function MessageFailure({ onRetry, busy, mine }: { onRetry?: () => void; busy?: boolean; mine?: boolean }) {
  const t = useUiText();
  return <div className={`chat-message-failure ${mine ? "chat-message-failure--student" : ""}`}>
    <span>{onRetry ? t("本条处理未完成") : t("本条处理未完成，请重新发送问题或继续当前步骤。")}</span>
    {onRetry && <button type="button" className="chat-message-retry" disabled={busy} onClick={onRetry} aria-label={t("重试这条消息")} title={t("重新请求，不刷新页面")}><RefreshIcon/><span>{busy ? t("重试中") : t("重试")}</span></button>}
  </div>;
}

function SuggestedQuestionTrail({ suggestions, onSuggestion }: { suggestions: SuggestedQuestion[]; onSuggestion: (suggestion: SuggestedQuestion) => void }) {
  const t = useUiText();
  return <section className="suggested-question-trail mt-4" aria-label={t("猜你想问")}>
    <div className="suggested-question-trail__heading">
      <span className="suggested-question-trail__origin" aria-hidden="true"><SparkIcon className="h-3 w-3"/></span>
      <h3>{t("猜你想问")}</h3>
    </div>
    <div className="suggested-question-trail__branches">
      {suggestions.map((suggestion, index) => <button type="button" key={suggestion.id} onClick={() => onSuggestion(suggestion)} className="suggested-question-trail__question group">
        <span className="suggested-question-trail__index" aria-hidden="true">{String(index + 1).padStart(2, "0")}</span>
        <span className="min-w-0 flex-1">
          <span className="block text-[12px] font-semibold leading-5 text-stone-800">{suggestion.text}</span>
          <span className="mt-1 block truncate text-[9px] font-medium text-stone-400">{t("关联 ·")}{suggestion.scopeLabel}</span>
        </span>
        <ArrowIcon className="h-3.5 w-3.5 shrink-0 text-stone-300 transition group-hover:translate-x-0.5 group-hover:text-amber-600"/>
      </button>)}
    </div>
  </section>;
}

function GateCard({ gate, busy = false, onTranscribeStep, answerChoices, choicesDerivedFromPrompt, allowFullSolution, onChoice, onAnswer, knowledgeMapAction }: { gate: LearningGate; busy?: boolean; onTranscribeStep?: LearningChatProps["onTranscribeStep"]; answerChoices?: string[]; choicesDerivedFromPrompt: boolean; allowFullSolution: boolean; illustrationAvailability: IllustrationAvailability; onChoice: (gate: LearningGate, choice: LearningChoice) => void; onAnswer: (answer: string) => void; knowledgeMapAction?: ReactNode }) {
  const t = useUiText();
  // Hide illustrations for both new and previously saved gates; keep the underlying feature intact.
  const visibleOptions = (gate.options ?? []).filter((option) => option.id !== "view_illustration" && (BOARD_UI_ENABLED || option.id !== "view_board") && (allowFullSolution || option.id !== "full_solution"));
  const mainOptions = visibleOptions.filter((option) => option.id !== "view_board" && option.id !== "full_solution");
  const helperOptions = visibleOptions.filter((option) => option.id === "view_board" || option.id === "full_solution");
  const parsedPrompt = gate.prompt ? parseLearningPrompt(gate.prompt) : null;
  const isAnswerGate = gate.kind === "node_answer" || gate.kind === "solution_recall_answer" || gate.kind === "original_answer" || gate.kind === "transfer_answer";
  return <section data-gate-kind={gate.kind} className="chat-gate rounded-[24px] border border-stone-200 bg-white p-4 shadow-[0_14px_36px_rgba(41,37,36,.1)]" aria-label={t("当前学习任务")}>
    <div className="mb-3 flex items-start gap-3"><span className="chat-gate__avatar flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-stone-950 text-white"><TutorIcon className="h-4 w-4"/></span><div><p className="text-[9px] font-semibold tracking-[.14em] text-stone-400">{t("轮到你了")}</p><h2 className="mt-1 text-sm font-bold leading-6"><RichLearningText text={t(gate.title)} compact/></h2></div></div>
    <div className="chat-gate__body">
    {parsedPrompt?.body && gate.kind !== "step_answer" && <div className="learning-prompt mb-3 rounded-2xl border border-stone-200/80 bg-stone-50 px-4 py-4 text-stone-800"><p className="mb-2 text-[9px] font-bold tracking-[.14em] text-stone-400">{gate.kind === "original_answer" ? t("同一道原题") : gate.kind === "transfer_answer" ? t("同类练习") : gate.kind === "solution_recall_answer" ? t("关键步骤检查") : t("理解检查")}</p><RichLearningText text={parsedPrompt.body}/></div>}
    {gate.kind === "step_answer" && gate.stepBlank ? <StepBlank key={gate.id} gate={gate} busy={busy} onTranscribe={onTranscribeStep} onContinue={() => onChoice(gate, "continue")} onReveal={() => onChoice(gate, "view_step_answer")} onHint={() => onChoice(gate, "not_understood")}/> : isAnswerGate ? <>
      {mainOptions.some((option) => option.id === "not_understood") && <button type="button" onClick={() => onChoice(gate, "not_understood")} className="mb-3 min-h-11 w-full rounded-xl border border-stone-200 bg-white px-3 text-sm font-semibold text-stone-700">{t("还没懂，再讲一下")}</button>}
      <AnswerChoices choices={answerChoices} stripLabels={choicesDerivedFromPrompt} onAnswer={onAnswer}/>
      {!answerChoices?.length && <p className="text-[11px] leading-5 text-stone-500">{t("请在下方输入你的答案并发送。")}</p>}
    </> : mainOptions.length ? <div className="chat-gate__options grid grid-cols-2 gap-2">{mainOptions.map((option) => <button type="button" key={option.id} data-emphasis={option.emphasis} onClick={() => onChoice(gate, option.id)} className={`min-h-11 rounded-xl px-3 text-xs font-semibold transition active:scale-[.98] ${gate.kind === "solution_review" ? "col-span-2" : ""} ${option.emphasis === "primary" ? "bg-stone-950 text-white" : option.emphasis === "quiet" ? "col-span-2 text-stone-400 underline decoration-stone-300 underline-offset-4" : "border border-stone-200 text-stone-700 hover:border-stone-400"}`}>{option.id === "try" && <PencilIcon className="gate-action-icon"/>}{option.id === "not_understood" && <QuestionIcon className="gate-action-icon"/>}<span>{option.id === "try" ? t("这一步我来做") : t(option.label)}</span>{option.emphasis === "primary" && <ArrowIcon className="gate-action-arrow"/>}</button>)}</div> : !helperOptions.length && <p className="text-[11px] leading-5 text-stone-500">{t("可以在下方继续描述哪里不懂。")}</p>}
    {(helperOptions.length > 0 || knowledgeMapAction) && <div className="chat-gate__helpers" role="group" aria-label={t("辅助讲解")}>{helperOptions.map((option) => <button type="button" key={option.id} onClick={() => onChoice(gate, option.id)}>{option.id === "view_board" ? <PencilIcon className="gate-action-icon"/> : <BookIcon className="gate-action-icon"/>}<span>{t(option.label)}</span></button>)}{knowledgeMapAction}</div>}
    </div>
  </section>;
}

function AnswerChoices({ choices, stripLabels, onAnswer }: { choices?: string[]; stripLabels: boolean; onAnswer: (answer: string) => void }) {
  const t = useUiText();
  if (!choices?.length) return null;
  return <div className="mb-2 space-y-2" aria-label={t("答案选项")}><p className="text-[10px] font-semibold text-stone-400">{t("选择一个答案")}</p>{choices.map((choice, index) => {
    const displayed = choiceDisplayText(choice, index);
    return <button type="button" key={choice} onClick={() => onAnswer(stripLabels ? displayed : choice)} className="group flex min-h-12 w-full items-center gap-3 rounded-2xl border border-stone-200 bg-stone-50 px-3 text-left text-sm font-medium text-stone-800 transition hover:border-stone-400 hover:bg-white active:scale-[.99]"><span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full border border-stone-300 bg-white text-[10px] font-bold text-stone-500 group-hover:border-stone-950 group-hover:bg-stone-950 group-hover:text-white">{String.fromCharCode(65 + index)}</span><div className="min-w-0 flex-1 leading-6"><RichLearningText text={displayed} compact/></div></button>;
  })}</div>;
}

function choiceDisplayText(choice: string, index: number): string {
  return stripLearningChoiceLabel(choice, index);
}

function RecognitionReview({
  problem,
  imageUrl,
  onRetake,
  onConfirm,
  busy,
}: {
  problem: ProblemSnapshot;
  imageUrl?: string;
  onRetake?: (event: ChangeEvent<HTMLInputElement>) => void;
  onConfirm: (problem: ProblemSnapshot) => void;
  busy: boolean;
}) {
  const t = useUiText();
  const [text, setText] = useState(problem.text);
  const [photoExpanded, setPhotoExpanded] = useState(false);
  const [visualUse, setVisualUse] = useState<"solving" | "context" | "unrelated">(problem.visualContext?.related ? problem.visualContext.affectsSolving ? "solving" : "context" : "unrelated");
  const [visualFacts, setVisualFacts] = useState(problem.visualContext?.facts.map((fact) => fact.text).join("\n") ?? "");
  const factLines = visualFacts.split("\n").map((line) => line.trim()).filter(Boolean);
  const missingRequiredVisualFacts = visualUse === "solving" && factLines.length === 0;
  const confirm = () => onConfirm({
    ...problem,
    text: text.trim(),
    userRevised: true,
    visualContext: visualUse !== "unrelated" ? {
      related: true,
      affectsSolving: visualUse === "solving",
      summary: visualUse === "solving" ? factLines.join("；") : "与当前题目相关的辅助图片",
      facts: visualUse === "solving" ? factLines.map((fact, index) => ({ text: fact, source: problem.visualContext?.facts[index]?.source ?? "visual_relation", confidence: 1 })) : [],
      confidence: 1,
    } : { related: false, affectsSolving: false, summary: "", facts: [], confidence: 1 },
  });
  return <section className="recognition-review rounded-[24px] border border-amber-200 bg-amber-50/70 p-4">
    <p className="text-[10px] font-semibold tracking-[.12em] text-amber-800">{t("识别结果需要你确认")}</p>
    {imageUrl && (
      <div className="recognition-review__photo mt-2.5 overflow-hidden rounded-2xl border border-amber-200/80 bg-white p-2">
        <button
          type="button"
          onClick={() => setPhotoExpanded((v) => !v)}
          className="block w-full text-left"
          aria-expanded={photoExpanded}
        >
          <img
            src={imageUrl}
            alt={t("待核对的原题照片")}
            className={`w-full rounded-xl object-contain transition-all ${photoExpanded ? "max-h-[52dvh]" : "max-h-36"}`}
          />
          <span className="mt-1 block text-center text-[10px] font-medium text-amber-800/80">
            {t(photoExpanded ? "点击收起原图对照" : "点击展开原图方便对照改字")}
          </span>
        </button>
      </div>
    )}
    <label className="mt-3 block text-[11px] font-semibold text-stone-600">{t("题目文字")}</label>
    <textarea value={text} onChange={(event) => setText(event.target.value)} rows={5} className="mt-2 w-full resize-y rounded-2xl border border-amber-200 bg-white p-3 text-sm leading-6 outline-none focus:border-amber-500"/>
    {problem.visualContext ? <div className="mt-3 rounded-2xl border border-amber-200 bg-white p-3">
      <p className="text-[11px] font-semibold text-stone-700">{t("这道题需要看图吗？")}</p>
      <div className="mt-2 grid grid-cols-3 gap-2">
        <button type="button" aria-pressed={visualUse === "solving"} onClick={() => setVisualUse("solving")} className={`min-h-10 rounded-xl text-[11px] font-semibold ${visualUse === "solving" ? "bg-stone-950 text-white" : "border border-stone-200 text-stone-600"}`}>{t("解题需要")}</button>
        <button type="button" aria-pressed={visualUse === "context"} onClick={() => setVisualUse("context")} className={`min-h-10 rounded-xl text-[11px] font-semibold ${visualUse === "context" ? "bg-stone-950 text-white" : "border border-stone-200 text-stone-600"}`}>{t("辅助理解")}</button>
        <button type="button" aria-pressed={visualUse === "unrelated"} onClick={() => setVisualUse("unrelated")} className={`min-h-10 rounded-xl text-[11px] font-semibold ${visualUse === "unrelated" ? "bg-stone-950 text-white" : "border border-stone-200 text-stone-600"}`}>{t("与题无关")}</button>
      </div>
      {visualUse === "solving" ? <>
      <p className="mt-3 text-[11px] font-semibold text-stone-700">{t("图中信息")}</p>
      <p className="mt-1 text-[10px] leading-5 text-stone-500">{t("每行一条，只保留属于这道题、且能从图中直接看到的条件。")}</p>
      <textarea aria-label={t("图中信息")} value={visualFacts} onChange={(event) => setVisualFacts(event.target.value)} rows={Math.max(3, Math.min(6, factLines.length + 1))} className="mt-2 w-full resize-y rounded-xl border border-stone-200 bg-stone-50 p-3 text-xs leading-6 outline-none focus:border-amber-500"/>
      {missingRequiredVisualFacts ? <p className="mt-2 text-[10px] font-medium text-red-600">{t("这道题依赖配图，请补全图中条件或重新拍摄。")}</p> : null}
      </> : null}
    </div> : null}
    <button type="button" disabled={busy || text.trim().length < 3 || Boolean(missingRequiredVisualFacts)} onClick={confirm} className="mt-3 min-h-11 w-full rounded-xl bg-stone-950 text-sm font-semibold text-white disabled:opacity-35">{t("确认题目，开始讲解")}</button>
    {onRetake && (
      <label className={`mt-2 flex min-h-10 w-full cursor-pointer items-center justify-center gap-1.5 rounded-xl border border-amber-300/90 bg-white text-xs font-semibold text-amber-900 transition hover:bg-amber-50 ${busy ? "pointer-events-none opacity-45" : ""}`}>
        <CameraIcon className="h-4 w-4"/>
        <span>{t("重新拍一张更清晰的照片")}</span>
        <input type="file" accept="image/*" disabled={busy} aria-label={t("重新拍一张更清晰的照片")} className="sr-only" onChange={onRetake}/>
      </label>
    )}
  </section>;
}

function NextTurnPlaceholder() {
  const t = useUiText();
  return <section className="next-turn-placeholder chat-gate rounded-[24px] border border-stone-200 bg-white p-4 shadow-[0_14px_36px_rgba(41,37,36,.08)]" role="status" aria-live="polite" aria-label={t("下一步正在准备")}>
    <div className="flex items-start gap-3">
      <CommaCompanion thinking/>
      <div className="min-w-0 flex-1"><div className="next-turn-placeholder__eyebrow"><p className="text-[9px] font-semibold tracking-[.14em] text-stone-400">{t("下一步正在准备")}</p><span className="next-turn-placeholder__status">{t("即将出现")}</span></div><h2 className="mt-1 text-sm font-bold leading-6 text-stone-800">{t("接下来会轮到你")}</h2><p className="mt-1 text-[10px] leading-5 text-stone-400">{t("正在把刚才的内容整理成下一步互动")}</p></div>
    </div>
    <div className="next-turn-placeholder__preview mt-4 rounded-2xl border border-stone-100 bg-stone-50/70 p-3" aria-hidden="true">
      <span className="next-turn-placeholder__skeleton block h-2 w-2/3 rounded-full"/>
      <div className="mt-3 grid grid-cols-2 gap-2"><span className="next-turn-placeholder__skeleton block h-10 rounded-xl"/><span className="next-turn-placeholder__skeleton block h-10 rounded-xl"/></div>
    </div>
  </section>;
}

function SaveLessonToNotebookAction({
  session,
  abVariant,
  dark = false,
}: {
  session: LearningSession;
  abVariant: PayAbVariant;
  dark?: boolean;
}) {
  const t = useUiText();
  const [status, setStatus] = useState<"idle" | "saving" | "saved" | "error">("idle");
  const notebookHref = withPayAbParam(`${process.env.NEXT_PUBLIC_BASE_PATH || ""}/cuotiben/`, abVariant);

  const handleSave = async () => {
    if (status === "saving" || status === "saved") return;
    setStatus("saving");
    try {
      await saveTutorProblemToNotebook({ session });
      setStatus("saved");
    } catch {
      setStatus("error");
    }
  };

  return (
    <div className="mt-2.5 flex flex-wrap items-center gap-2">
      <button
        type="button"
        disabled={status === "saving" || status === "saved"}
        onClick={() => void handleSave()}
        className={`completion-save-notebook flex min-h-10 flex-1 items-center justify-center gap-1.5 rounded-xl px-3 text-xs font-semibold transition ${
          dark
            ? status === "saved"
              ? "border border-emerald-400/40 bg-emerald-500/20 text-emerald-200"
              : "border border-emerald-300/35 bg-emerald-500/15 text-emerald-200 hover:bg-emerald-500/25"
            : status === "saved"
              ? "border border-emerald-300 bg-emerald-50 text-emerald-800"
              : "border border-emerald-900/15 bg-emerald-50/80 text-emerald-900 hover:bg-emerald-100/80"
        }`}
      >
        <BookIcon className="h-3.5 w-3.5"/>
        <span>
          {status === "saving"
            ? t("正在收入…")
            : status === "saved"
              ? t("已收入错题本 ✓")
              : status === "error"
                ? t("收入错题本失败，点击重试")
                : t("一键收入错题本")}
        </span>
      </button>
      {status === "saved" && (
        <a
          href={notebookHref}
          className={`inline-flex min-h-10 items-center rounded-xl px-3 text-xs font-semibold underline underline-offset-4 ${
            dark ? "text-amber-200" : "text-emerald-800"
          }`}
        >
          {t("去错题本 / 出巩固卷 →")}
        </a>
      )}
    </div>
  );
}

function CompletionActions({ session, abVariant = "pay", onTransfer, onNew }: { session: LearningSession; abVariant?: PayAbVariant; onTransfer: () => void; onNew: () => void }) {
  const t = useUiText();
  const title = session.originalPassed ? "你已经独立解决了这道原题" : "你已经独立解决了一道同知识点题";
  const evidence = session.originalPassed ? "原题独立作答已经通过。" : "换了题目后仍能使用同一关键方法。";
  return <section className="completion-panel completion-panel--mastered rounded-[24px] bg-stone-950 p-5 text-white"><p className="text-[10px] font-semibold tracking-[.14em] text-emerald-400">{t("已验证掌握")}</p><h2 className="mt-2 text-xl font-bold tracking-[-.03em]">{t(title)}</h2><p className="mt-2 text-xs leading-5 text-stone-400">{t(evidence)}{session.flow.pathNodeIds.length ? ` ${t("这次还补过 {count} 个基础节点。", { count: session.flow.pathNodeIds.length })}` : ""} {t("还可以继续追问，不会丢失本题上下文。")}</p><div className="mt-4 grid grid-cols-2 gap-2"><button type="button" onClick={onTransfer} className="min-h-11 rounded-xl bg-white text-xs font-semibold text-stone-950">{t("再练一道同类题")}</button><button type="button" onClick={onNew} className="min-h-11 rounded-xl border border-white/15 text-xs font-semibold">{t("开始新题")}</button></div><SaveLessonToNotebookAction key={session.requestId} session={session} abVariant={abVariant} dark/><p className="mt-3 text-center text-[9px] text-stone-500">{t("同类题由 AI 生成，不冒充真题或高频题")}</p></section>;
}

function ReviewCompletionActions({ session, abVariant = "pay", onRetryOriginal, onTransfer, onNew }: { session?: LearningSession | null; abVariant?: PayAbVariant; onRetryOriginal: () => void; onTransfer: () => void; onNew: () => void }) {
  const t = useUiText();
  return <section className="completion-panel rounded-[24px] border border-stone-200 bg-white p-5 shadow-[0_14px_36px_rgba(41,37,36,.08)]"><p className="text-[10px] font-semibold tracking-[.14em] text-amber-700">{t("已学习 · 尚未验证掌握")}</p><h2 className="mt-2 text-xl font-bold tracking-[-.03em] text-stone-950">{t("关键步骤已经理解")}</h2><p className="mt-2 text-xs leading-5 text-stone-500">{t("你看过完整讲解，也说清了关键关系；但还没有独立做对一道题，因此暂不标记为“已掌握”。")}</p><div className="mt-4 grid gap-2"><button type="button" onClick={onRetryOriginal} className="min-h-11 rounded-xl bg-stone-950 px-3 text-xs font-semibold text-white">{t("遮住讲解，重做原题")}</button><button type="button" onClick={onTransfer} className="min-h-11 rounded-xl border border-stone-200 px-3 text-xs font-semibold text-stone-700">{t("换一道同知识点题")}</button><button type="button" onClick={onNew} className="min-h-11 rounded-xl px-3 text-xs font-semibold text-stone-400">{t("开始新题")}</button></div>{session && <SaveLessonToNotebookAction key={session.requestId} session={session} abVariant={abVariant}/>}</section>;
}

function composerPlaceholder(session: LearningSession | null, ready: boolean) {
  if (!ready && !session) return "正在唤醒小逗号，可先输入题目…";
  if (!session) return "输入一道题目…";
  return "继续问这道题…";
}

function currentTaskCopy(session: LearningSession | null, gate: LearningGate, questionMode: boolean): { intent: string; placeholder: string } {
  if (questionMode) return { intent: "解决你对当前步骤的疑问", placeholder: "具体说说你卡在哪一步…" };

  switch (gate.kind) {
    case "understanding": {
      const intent = session?.flow.stage === "core_explanation"
        ? "确认你是否理解核心思路"
        : session?.flow.stage === "remediation"
          ? "确认新的讲法是否解决了卡点"
          : "确认你是否理解当前这一步";
      return { intent, placeholder: "懂了、没懂，或直接问…" };
    }
    case "step_answer":
      return { intent: "试着填写这一步，或显示答案对照", placeholder: "有疑问可以在这里问…" };
    case "node_answer":
      return { intent: "用一道小题检验当前知识点", placeholder: "写下答案，也可以补充你的思路…" };
    case "solution_review":
      return { intent: "完整阅读解题过程，找出仍不清楚的步骤", placeholder: "可以继续问讲解中没看懂的步骤…" };
    case "solution_recall_answer":
      return { intent: "用自己的话说清一个关键步骤", placeholder: "写下你理解的关键步骤…" };
    case "post_solution":
      return { intent: "选择一种方式验证是否真正掌握", placeholder: "也可以告诉我你想怎样继续…" };
    case "original_answer":
      return { intent: "独立完成原题，验证是否真正掌握", placeholder: "写下答案和关键步骤…" };
    case "transfer_answer":
      return { intent: "完成同类题，验证方法能否迁移", placeholder: "写下这道同类题的答案和思路…" };
    case "needs_help":
      return { intent: "说清具体卡点，找到下一种讲法", placeholder: "告诉我具体卡在哪里…" };
  }
}

function choicesFromSession(session: LearningSession | null, gate: LearningGate | null): string[] | undefined {
  if (!session || !gate) return undefined;
  if (gate.kind === "solution_recall_answer") return undefined;
  if (gate.kind === "transfer_answer") return session.transferCheck?.choices;
  return session.nodes.find((node) => node.id === gate.nodeId)?.check.choices;
}

// Kept stateless so the server/client entry points and focused tests share the
// exact same task wording and answer-source rules.
export { choiceDisplayText, choicesFromSession, composerPlaceholder, currentTaskCopy };
