"use client";

/* eslint-disable @next/next/no-img-element */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { learningApiUrl } from "@/lib/learning/api-url";
import { QUESTION_STATISTICS_CHANGED } from "@/lib/learning/question-count-client";
import { readSseResponse } from "@/lib/learning/client-sse";
import {
  fetchDemoSheetFile,
  inspectSheetImageDimensions,
  prepareSheetUploadFile,
  type SheetCropBand,
  type SheetRotationDeg,
} from "@/lib/browser/sheet-image-prep";
import {
  computeEffectiveSheetCounts,
  getEffectiveSheetStatus,
  getSheetFocusItems,
  saveSheetItemsToNotebook,
  type SheetCheckSessionState,
} from "@/lib/browser/sheet-notebook-bridge";
import type {
  SheetCheckItem,
  SheetCheckItemPreview,
  SheetCheckResult,
  SheetCheckStatus,
} from "@/lib/learning/sheet-check";
import type {
  PracticeSheetDifficulty,
  PracticeSheetSourceItem,
} from "@/lib/learning/practice-sheet";
import type { ReasoningLevel } from "@/lib/learning/types";
import { CameraIcon, CloseIcon, ImageIcon } from "./icons";
import { RichLearningText } from "./lazy-rich-learning-text";
import { useUiLocale, useUiText } from "./ui-language";
import { useModalBackHistory } from "@/lib/browser/use-modal-back-history";
import "./sheet-check.css";

export interface SheetCheckModalProps {
  reasoningLevel: ReasoningLevel;
  isMember?: boolean;
  initialSession?: SheetCheckSessionState | null;
  onSessionChange?: (session: SheetCheckSessionState | null) => void;
  admitImage: (file: File) => Promise<string | null>;
  onTutorTextQuestion: (
    questionText: string,
    meta?: { itemId: string; followupToken?: string | null },
  ) => Promise<boolean | void> | void;
  onTutorDiagramQuestion: (sheetFile: File, itemNumber: string, itemId?: string) => void;
  onOpenPracticeSheet?: (payload: {
    items: PracticeSheetSourceItem[];
    initialSelectedIds?: string[];
    subject: SheetCheckResult["subject"];
    gradeBand: SheetCheckResult["gradeBand"];
    initialDifficulty: PracticeSheetDifficulty;
  }) => void;
  onOpenFeedback?: () => void;
  onClose: () => void;
}

type FilterKey = "all" | "wrong" | "attention" | "correct";

interface LivePopChip {
  uid: string;
  kind: "item" | "ambient";
  label: string;
  status?: SheetCheckStatus;
  slot: number;
}

const MAX_UPLOAD_BYTES = 6 * 1024 * 1024;
const SHEET_CHECK_TIMEOUT_MS = 100_000;
const CHIP_LIFETIME_MS = 2650;
const CHIP_STAGGER_MS = 280;

const STATUS_LABELS: Record<SheetCheckStatus, string> = {
  wrong: "需订正",
  uncertain: "待核对",
  correct: "已答对",
  unanswered: "未作答",
};

const LIVE_STATUS_LABELS: Record<SheetCheckStatus, string> = {
  wrong: "疑似有误",
  uncertain: "待核对",
  correct: "核对正确",
  unanswered: "未作答",
};

const SUBJECT_NAMES: Record<string, string> = {
  math: "数学",
  physics: "物理",
  chemistry: "化学",
  biology: "生物",
  chinese: "语文",
  english: "英语",
  history: "历史",
  geography: "地理",
  politics: "政治",
  mixed: "综合",
};

const AMBIENT_SCAN_PULSES = [
  "定位卷面题号与版式",
  "识读手写作答笔迹",
  "逐题核对算式与步骤",
];

const NOTEBOOK_URL = `${process.env.NEXT_PUBLIC_BASE_PATH || ""}/cuotiben/`;
const SHARE_POSTER_URL = `${process.env.NEXT_PUBLIC_BASE_PATH || ""}/brand/sheet-check-share-poster.png`;
const SHARE_URL = "https://fudaozuoye.com/";

function formatQuestionNumber(raw: string, locale: "zh" | "en" = "zh"): string {
  const clean = raw.trim();
  if (!clean) return locale === "en" ? "Question" : "题目";
  if (locale === "en") return /^Q\d/i.test(clean) ? clean : `Q${clean.replace(/^第|题$/g, "").trim()}`;
  if (/^第.+题$/.test(clean)) return clean;
  return `第 ${clean} 题`;
}

export function SheetCheckModal({
  reasoningLevel,
  isMember = false,
  initialSession = null,
  onSessionChange,
  admitImage,
  onTutorTextQuestion,
  onTutorDiagramQuestion,
  onOpenPracticeSheet,
  onOpenFeedback,
  onClose,
}: SheetCheckModalProps) {
  const t = useUiText();
  const locale = useUiLocale();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const shareDialogRef = useRef<HTMLDialogElement>(null);
  const abortRef = useRef<AbortController | null>(null);
  const cameraInputRef = useRef<HTMLInputElement>(null);
  const albumInputRef = useRef<HTMLInputElement>(null);
  const chipTimersRef = useRef<number[]>([]);
  const chipQueueTimerRef = useRef<number | null>(null);
  const chipQueueRef = useRef<Array<Omit<LivePopChip, "uid" | "slot">>>([]);
  const chipSlotRef = useRef(0);
  const chipUidRef = useRef(0);
  const receivedLivePreviewRef = useRef(false);
  const ownedPreviewUrlsRef = useRef<Set<string>>(new Set());

  const [sheetFile, setSheetFile] = useState<File | null>(initialSession?.file ?? null);
  const [previewUrl, setPreviewUrl] = useState(initialSession?.previewUrl ?? "");
  const [rotationDeg, setRotationDeg] = useState<SheetRotationDeg>(0);
  const [cropBand, setCropBand] = useState<SheetCropBand>("full");
  const [prepReason, setPrepReason] = useState("");
  const [demoLoading, setDemoLoading] = useState(false);

  const [phase, setPhase] = useState<"idle" | "prep" | "checking" | "done" | "error">(
    initialSession ? "done" : "idle",
  );
  const [progressLabel, setProgressLabel] = useState("正在扫描卷面版式与手写作答…");
  const [liveCount, setLiveCount] = useState(0);
  const [livePreviews, setLivePreviews] = useState<SheetCheckItemPreview[]>([]);
  const [liveChips, setLiveChips] = useState<LivePopChip[]>([]);
  const [errorMessage, setErrorMessage] = useState("");

  const [result, setResult] = useState<SheetCheckResult | null>(initialSession?.result ?? null);
  const [modelId, setModelId] = useState(initialSession?.modelId ?? "doubao-sheet-check");
  const [tutoredItemIds, setTutoredItemIds] = useState<string[]>(initialSession?.tutoredItemIds ?? []);
  const [overriddenCorrectIds, setOverriddenCorrectIds] = useState<string[]>(
    initialSession?.overriddenCorrectIds ?? [],
  );
  const [savedNotebookIds, setSavedNotebookIds] = useState<string[]>(
    initialSession?.savedNotebookIds ?? [],
  );
  const [followupToken, setFollowupToken] = useState<string | null>(initialSession?.followupToken ?? null);
  const [followupUsed, setFollowupUsed] = useState<boolean>(initialSession?.followupUsed ?? false);
  const [sheetImageUrl, setSheetImageUrl] = useState<string | null>(initialSession?.sheetImageUrl ?? null);

  const [filter, setFilter] = useState<FilterKey>("all");
  const [expandedCorrectIds, setExpandedCorrectIds] = useState<Record<string, boolean>>({});
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [launchingItemId, setLaunchingItemId] = useState<string | null>(null);
  const [notebookSaving, setNotebookSaving] = useState(false);
  const [notebookToast, setNotebookToast] = useState("");
  const [shareOpen, setShareOpen] = useState(false);
  const [shareImageFailed, setShareImageFailed] = useState(false);
  const [shareCopyState, setShareCopyState] = useState<"idle" | "copied" | "manual">("idle");

  const [lightboxOpen, setLightboxOpen] = useState(false);
  const [showPins, setShowPins] = useState(true);
  const [selectedPinId, setSelectedPinId] = useState<string | null>(null);

  const syncSessionUp = useCallback(
    (patch: Partial<SheetCheckSessionState> & { result?: SheetCheckResult; file?: File; previewUrl?: string }) => {
      if (!onSessionChange) return;
      const nextResult = patch.result ?? result;
      const nextFile = patch.file ?? sheetFile;
      const nextPreviewUrl = patch.previewUrl ?? previewUrl;
      if (!nextResult || !nextFile) return;
      onSessionChange({
        file: nextFile,
        previewUrl: nextPreviewUrl,
        result: nextResult,
        modelId: patch.modelId ?? modelId,
        tutoredItemIds: patch.tutoredItemIds ?? tutoredItemIds,
        overriddenCorrectIds: patch.overriddenCorrectIds ?? overriddenCorrectIds,
        savedNotebookIds: patch.savedNotebookIds ?? savedNotebookIds,
        activeItemId: patch.activeItemId !== undefined ? patch.activeItemId : initialSession?.activeItemId ?? null,
        followupToken: patch.followupToken !== undefined ? patch.followupToken : followupToken,
        followupUsed: patch.followupUsed !== undefined ? patch.followupUsed : followupUsed,
        sheetImageUrl: patch.sheetImageUrl !== undefined ? patch.sheetImageUrl : sheetImageUrl,
      });
    },
    [
      onSessionChange,
      result,
      sheetFile,
      previewUrl,
      modelId,
      tutoredItemIds,
      overriddenCorrectIds,
      savedNotebookIds,
      initialSession?.activeItemId,
      followupToken,
      followupUsed,
      sheetImageUrl,
    ],
  );

  const clearLiveChips = useCallback(() => {
    for (const timer of chipTimersRef.current) window.clearTimeout(timer);
    chipTimersRef.current = [];
    if (chipQueueTimerRef.current !== null) {
      window.clearTimeout(chipQueueTimerRef.current);
      chipQueueTimerRef.current = null;
    }
    chipQueueRef.current = [];
    setLiveChips([]);
  }, []);

  const scheduleChipDrain = useCallback(function drain() {
    if (chipQueueTimerRef.current !== null) return;
    const next = chipQueueRef.current.shift();
    if (!next) return;
    const uid = `chip-${++chipUidRef.current}`;
    const slot = chipSlotRef.current % 6;
    chipSlotRef.current += 1;
    setLiveChips((prev) => [...prev.slice(-4), { ...next, uid, slot }]);
    const removeTimer = window.setTimeout(() => {
      setLiveChips((prev) => prev.filter((item) => item.uid !== uid));
    }, CHIP_LIFETIME_MS);
    chipTimersRef.current.push(removeTimer);
    if (chipQueueRef.current.length > 0) {
      chipQueueTimerRef.current = window.setTimeout(() => {
        chipQueueTimerRef.current = null;
        drain();
      }, CHIP_STAGGER_MS);
    }
  }, []);

  const enqueueChip = useCallback(
    (chip: Omit<LivePopChip, "uid" | "slot">) => {
      chipQueueRef.current.push(chip);
      scheduleChipDrain();
    },
    [scheduleChipDrain],
  );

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

  useEffect(() => () => {
    abortRef.current?.abort();
    clearLiveChips();
    // Only revoke URLs that weren't handed off to parent session persistence.
    if (!onSessionChange) {
      for (const url of ownedPreviewUrlsRef.current) URL.revokeObjectURL(url);
      ownedPreviewUrlsRef.current.clear();
    }
  }, [clearLiveChips, onSessionChange]);

  useEffect(() => {
    if (phase !== "checking") return;
    let step = 0;
    const initialTimer = window.setTimeout(() => {
      if (!receivedLivePreviewRef.current) {
        enqueueChip({ kind: "ambient", label: AMBIENT_SCAN_PULSES[0] });
        step = 1;
      }
    }, 650);
    const interval = window.setInterval(() => {
      if (receivedLivePreviewRef.current) return;
      enqueueChip({ kind: "ambient", label: AMBIENT_SCAN_PULSES[step % AMBIENT_SCAN_PULSES.length] });
      step += 1;
    }, 1850);
    return () => {
      window.clearTimeout(initialTimer);
      window.clearInterval(interval);
    };
  }, [phase, enqueueChip]);

  const close = () => {
    abortRef.current?.abort();
    clearLiveChips();
    if (dialogRef.current?.open) dialogRef.current.close();
    onClose();
  };

  const openShare = () => {
    const dialog = shareDialogRef.current;
    if (!dialog || dialog.open) return;
    setShareImageFailed(false);
    setShareCopyState("idle");
    dialog.showModal();
    setShareOpen(true);
  };

  const closeShare = () => {
    shareDialogRef.current?.close();
    setShareOpen(false);
  };

  const copyShareUrl = async () => {
    try {
      await navigator.clipboard.writeText(SHARE_URL);
      setShareCopyState("copied");
    } catch {
      setShareCopyState("manual");
    }
  };

  useModalBackHistory(true, "sheet-check", () => {
    if (shareDialogRef.current?.open) {
      closeShare();
      return false;
    }
    if (lightboxOpen) {
      setLightboxOpen(false);
      return false;
    }
    if (phase === "prep") {
      setPhase(result ? "done" : "idle");
      return false;
    }
    close();
    return true;
  });

  const runCheck = async (
    file: File,
    opts: { rotationDeg?: SheetRotationDeg; cropBand?: SheetCropBand; previewOverride?: string } = {},
  ) => {
    abortRef.current?.abort();
    clearLiveChips();
    receivedLivePreviewRef.current = false;
    chipSlotRef.current = 0;
    const controller = new AbortController();
    abortRef.current = controller;

    const useRotation = opts.rotationDeg ?? 0;
    const useCropBand = opts.cropBand ?? "full";

    setPhase("checking");
    setErrorMessage("");
    setResult(null);
    setFilter("all");
    setLightboxOpen(false);
    setSelectedPinId(null);
    setExpandedCorrectIds({});
    setLaunchingItemId(null);
    setNotebookToast("");
    setLiveCount(0);
    setLivePreviews([]);
    setProgressLabel(useRotation !== 0 || useCropBand !== "full" ? "正在旋转与整理所选试卷区域…" : "正在整理照片清晰度…");

    try {
      const prepared = await prepareSheetUploadFile(file, { rotationDeg: useRotation, cropBand: useCropBand });
      if (prepared.size > MAX_UPLOAD_BYTES) {
        throw new Error("照片文件过大，请使用「仅上半页/下半页」或降低相机分辨率后重试。");
      }
      if (controller.signal.aborted) return;

      // If transformed, update previewUrl so pins & lightbox align 1:1 with the exact image sent to AI!
      let activePreviewUrl = opts.previewOverride ?? previewUrl;
      let activeFile = file;
      if (useRotation !== 0 || useCropBand !== "full") {
        const transformedUrl = URL.createObjectURL(prepared);
        ownedPreviewUrlsRef.current.add(transformedUrl);
        activePreviewUrl = transformedUrl;
        activeFile = prepared;
        setSheetFile(prepared);
        setPreviewUrl(transformedUrl);
        setRotationDeg(0);
        setCropBand("full");
      }

      setProgressLabel("正在核对登录与体验额度…");
      const entryTicket = await admitImage(prepared);
      if (controller.signal.aborted) return;
      if (!entryTicket) {
        close();
        return;
      }

      setProgressLabel("正在扫描卷面版式与手写作答…");
      const form = new FormData();
      form.set("image", prepared);
      form.set("reasoningLevel", reasoningLevel);
      form.set("entryTicket", entryTicket);

      const response = await fetch(learningApiUrl("/learning/sheet-check"), {
        method: "POST",
        body: form,
        credentials: "include",
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(SHEET_CHECK_TIMEOUT_MS)]),
      });

      if (!response.ok) {
        const text = (await response.text().catch(() => "")).trim();
        throw new Error(text || `整页批改暂时不可用（HTTP ${response.status}），请稍后重试。`);
      }

      let received: SheetCheckResult | null = null;
      let nextModelId = "doubao-sheet-check";
      let nextFollowupToken: string | null = null;
      let nextSheetImageUrl: string | null = null;
      await readSseResponse(response, (event, data) => {
        if (event === "phase" && data && typeof (data as { label?: string }).label === "string") {
          setProgressLabel((data as { label: string }).label);
        } else if (event === "item.preview" && data && typeof data === "object") {
          const preview = data as SheetCheckItemPreview;
          receivedLivePreviewRef.current = true;
          setLiveCount((count) => Math.max(count + 1, (preview.index ?? 0) + 1));
          setLivePreviews((prev) => {
            if (prev.some((p) => p.index === preview.index)) return prev;
            return [...prev, preview];
          });
          setProgressLabel("正在逐题核对答案与解题过程…");
          enqueueChip({
            kind: "item",
            status: preview.status,
            label: `${formatQuestionNumber(preview.number, locale)} · ${
              preview.errorTag ? preview.errorTag : t(LIVE_STATUS_LABELS[preview.status] ?? "已检出")
            }`,
          });
        } else if (event === "result") {
          received = data as SheetCheckResult;
        } else if (event === "complete" && data && typeof data === "object") {
          const payload = data as { modelId?: string; sheetFollowupToken?: string; sheetImageUrl?: string };
          if (typeof payload.modelId === "string" && payload.modelId.trim()) nextModelId = payload.modelId.trim();
          if (typeof payload.sheetFollowupToken === "string" && payload.sheetFollowupToken.trim()) {
            nextFollowupToken = payload.sheetFollowupToken.trim();
          }
          if (typeof payload.sheetImageUrl === "string" && payload.sheetImageUrl.trim()) {
            nextSheetImageUrl = payload.sheetImageUrl.trim();
          }
        }
      });

      if (controller.signal.aborted) return;
      if (!received) {
        throw new Error("整页批改未返回完整结果，原图已保留，请点击重试。");
      }
      clearLiveChips();
      setResult(received);
      window.dispatchEvent(new Event(QUESTION_STATISTICS_CHANGED));
      setModelId(nextModelId);
      setTutoredItemIds([]);
      setOverriddenCorrectIds([]);
      setSavedNotebookIds([]);
      setFollowupToken(nextFollowupToken);
      setFollowupUsed(false);
      setSheetImageUrl(nextSheetImageUrl);
      setPhase("done");
      syncSessionUp({
        file: activeFile,
        previewUrl: activePreviewUrl,
        result: received,
        modelId: nextModelId,
        tutoredItemIds: [],
        overriddenCorrectIds: [],
        savedNotebookIds: [],
        activeItemId: null,
        followupToken: nextFollowupToken,
        followupUsed: false,
        sheetImageUrl: nextSheetImageUrl,
      });
    } catch (error) {
      clearLiveChips();
      if (controller.signal.aborted) {
        setPhase("error");
        setErrorMessage("已取消本次整页批改，原照片已保留，可随时重试或旋转/选半页重扫。");
        return;
      }
      const message = error instanceof DOMException && error.name === "TimeoutError"
        ? "整页识别耗时较长已超时，建议使用下方「仅批改上半页/下半页」分段重扫。"
        : error instanceof Error
          ? error.message
          : "整页批改失败，请重试。";
      setPhase("error");
      setErrorMessage(message);
    }
  };

  const handleFilePicked = async (file: File | undefined, options: { forceAutoScan?: boolean } = {}) => {
    if (!file) return;
    const nextUrl = URL.createObjectURL(file);
    ownedPreviewUrlsRef.current.add(nextUrl);
    setSheetFile(file);
    setPreviewUrl(nextUrl);
    setRotationDeg(0);
    setCropBand("full");
    setPrepReason("");

    if (!options.forceAutoScan) {
      const dims = await inspectSheetImageDimensions(file);
      // Sideways landscape phone shot: gently offer 1-tap 90° rotation + half-page split before spending an API call.
      if (dims && dims.width > dims.height * 1.18) {
        setPrepReason("检测到照片为横向构图，可先一键摆正方向或选择半页区域再批改。");
        setPhase("prep");
        return;
      }
    }
    void runCheck(file, { previewOverride: nextUrl });
  };

  const handleTryDemoSheet = async () => {
    if (demoLoading) return;
    setDemoLoading(true);
    setErrorMessage("");
    try {
      const demoFile = await fetchDemoSheetFile();
      await handleFilePicked(demoFile, { forceAutoScan: true });
    } catch (error) {
      setPhase("error");
      setErrorMessage(error instanceof Error ? error.message : "示例试卷加载失败，请重试。");
    } finally {
      setDemoLoading(false);
    }
  };

  const openPrepAdjust = () => {
    if (!sheetFile) return;
    setRotationDeg(0);
    setCropBand("full");
    setPrepReason("可以向右旋转摆正卷面，或分上下半页批改以提升密集卷面准确度。");
    setPhase("prep");
  };

  const cancelChecking = () => {
    abortRef.current?.abort();
  };

  const effectiveCounts = useMemo(
    () => (result ? computeEffectiveSheetCounts(result.items, overriddenCorrectIds) : null),
    [result, overriddenCorrectIds],
  );

  const groupedItems = useMemo(() => {
    if (!result) return { focus: [] as SheetCheckItem[], correct: [] as SheetCheckItem[] };
    const focusAll = getSheetFocusItems(result.items, overriddenCorrectIds);
    const correctAll = result.items.filter(
      (i) => getEffectiveSheetStatus(i, overriddenCorrectIds) === "correct",
    );
    if (filter === "wrong") {
      return {
        focus: focusAll.filter((i) => getEffectiveSheetStatus(i, overriddenCorrectIds) === "wrong"),
        correct: [],
      };
    }
    if (filter === "attention") {
      return {
        focus: focusAll.filter((i) => {
          const st = getEffectiveSheetStatus(i, overriddenCorrectIds);
          return st === "uncertain" || st === "unanswered";
        }),
        correct: [],
      };
    }
    if (filter === "correct") return { focus: [], correct: correctAll };
    return { focus: focusAll, correct: correctAll };
  }, [result, overriddenCorrectIds, filter]);

  const allFocusItems = useMemo(
    () => (result ? getSheetFocusItems(result.items, overriddenCorrectIds) : []),
    [result, overriddenCorrectIds],
  );

  const anchoredItems = useMemo(
    () => (result ? result.items.filter((i) => Boolean(i.anchor)) : []),
    [result],
  );

  const selectedPinItem = useMemo(
    () => (selectedPinId && result ? result.items.find((i) => i.id === selectedPinId) ?? null : null),
    [selectedPinId, result],
  );

  const handleToggleOverrideCorrect = (item: SheetCheckItem) => {
    const alreadyOverridden = overriddenCorrectIds.includes(item.id);
    const next = alreadyOverridden
      ? overriddenCorrectIds.filter((id) => id !== item.id)
      : [...overriddenCorrectIds, item.id];
    setOverriddenCorrectIds(next);
    syncSessionUp({ overriddenCorrectIds: next });
  };

  const handleSaveToNotebook = async (itemsToSave: readonly SheetCheckItem[]) => {
    if (!result || notebookSaving || itemsToSave.length === 0) return;
    setNotebookSaving(true);
    setNotebookToast("");
    try {
      const outcome = await saveSheetItemsToNotebook(itemsToSave, {
        subject: result.subject,
        modelId,
        sheetImageUrl,
      });
      const merged = Array.from(new Set([...savedNotebookIds, ...outcome.savedIds]));
      setSavedNotebookIds(merged);
      syncSessionUp({ savedNotebookIds: merged });
      setNotebookToast(
        outcome.addedCount > 0
          ? `已收录 ${outcome.addedCount} 道错题到小逗号错题本`
          : "这些题目已在错题本中",
      );
    } catch (error) {
      setNotebookToast(error instanceof Error ? error.message : "收进错题本失败，请稍后重试。");
    } finally {
      setNotebookSaving(false);
    }
  };

  const handleTutorItem = async (item: SheetCheckItem) => {
    if (launchingItemId) return;
    const nextTutored = tutoredItemIds.includes(item.id) ? tutoredItemIds : [...tutoredItemIds, item.id];
    setTutoredItemIds(nextTutored);
    if (item.requiresDiagram && sheetFile) {
      syncSessionUp({ tutoredItemIds: nextTutored, activeItemId: item.id });
      onTutorDiagramQuestion(sheetFile, item.number, item.id);
      return;
    }
    const stem = item.questionText.trim();
    if (!stem) return;
    const passToken = !isMember && followupToken && !followupUsed ? followupToken : null;
    setLaunchingItemId(item.id);
    try {
      const started = await onTutorTextQuestion(stem, { itemId: item.id, followupToken: passToken });
      const usedPass = Boolean(passToken && started !== false);
      if (usedPass) setFollowupUsed(true);
      syncSessionUp({
        tutoredItemIds: nextTutored,
        activeItemId: item.id,
        followupUsed: usedPass ? true : followupUsed,
      });
    } finally {
      setLaunchingItemId(null);
    }
  };

  const handleCopyItem = async (item: SheetCheckItem) => {
    try {
      await navigator.clipboard?.writeText(item.questionText);
      setCopiedId(item.id);
      window.setTimeout(() => setCopiedId((prev) => (prev === item.id ? null : prev)), 1800);
    } catch {
      // Ignore clipboard permission errors in restricted WebViews.
    }
  };

  const toggleCorrectExpand = (itemId: string) => {
    setExpandedCorrectIds((prev) => ({ ...prev, [itemId]: !prev[itemId] }));
  };

  const openLightboxAtItem = (itemId?: string) => {
    setSelectedPinId(itemId ?? null);
    setShowPins(true);
    setLightboxOpen(true);
  };

  const attentionCount = (effectiveCounts?.uncertain ?? 0) + (effectiveCounts?.unanswered ?? 0);
  const allFocusSaved =
    allFocusItems.length > 0 && allFocusItems.every((item) => savedNotebookIds.includes(item.id));
  const showComplimentaryBadge = !isMember && Boolean(followupToken) && !followupUsed;

  const effectiveSummary = effectiveCounts
    ? locale === "en"
      ? `${effectiveCounts.total} checked: ${effectiveCounts.correct} correct, ${effectiveCounts.wrong} to fix${
          effectiveCounts.uncertain ? `, ${effectiveCounts.uncertain} to verify` : ""
        }${effectiveCounts.unanswered ? `, ${effectiveCounts.unanswered} blank` : ""}.`
      : `本页共核对 ${effectiveCounts.total} 题：${effectiveCounts.correct} 题答对，${effectiveCounts.wrong} 题需订正${
          effectiveCounts.uncertain ? `，${effectiveCounts.uncertain} 题待核对` : ""
        }${effectiveCounts.unanswered ? `，${effectiveCounts.unanswered} 题未作答` : ""}。`
    : result?.summary ?? "";

  return createPortal(
    <dialog
      ref={dialogRef}
      className={`sheet-check-dialog ${phase === "checking" ? "sheet-check-dialog--scanning" : ""}`}
      aria-label={t("整页批改")}
      tabIndex={-1}
      onCancel={(event) => {
        event.preventDefault();
        if (lightboxOpen) {
          setLightboxOpen(false);
          return;
        }
        close();
      }}
    >
      <div className="sheet-check-shell">
        <header className={`sheet-check-header ${phase === "checking" ? "sheet-check-header--immersive" : ""}`}>
          <div className="sheet-check-header__title">
            <span className="sheet-check-title">{t("整页批改")}</span>
            <span className="sheet-check-beta-pill">Beta</span>
          </div>
          <button type="button" className="sheet-check-close" onClick={close} aria-label={t("关闭整页批改")}>
            <CloseIcon className="h-5 w-5" />
          </button>
        </header>

        <input
          ref={cameraInputRef}
          aria-label={t("拍摄整页作业")}
          type="file"
          accept="image/*"
          capture="environment"
          className="sr-only"
          onChange={(event) => {
            const file = event.currentTarget.files?.[0];
            event.currentTarget.value = "";
            void handleFilePicked(file);
          }}
        />
        <input
          ref={albumInputRef}
          aria-label={t("从相册选择整页卷子")}
          type="file"
          accept="image/*"
          className="sr-only"
          onChange={(event) => {
            const file = event.currentTarget.files?.[0];
            event.currentTarget.value = "";
            void handleFilePicked(file);
          }}
        />

        {phase === "checking" ? (
          <div className="sheet-scan-stage" role="status" aria-live="polite">
            {previewUrl && (
              <>
                <img src={previewUrl} alt="" aria-hidden="true" className="sheet-scan-backdrop" />
                <img src={previewUrl} alt={t("正在批改的整页试卷")} className="sheet-scan-sheet" />
              </>
            )}

            <div className="sheet-scan-veil" aria-hidden="true" />
            <div className="sheet-scan-corners" aria-hidden="true">
              <span /><span /><span /><span />
            </div>

            <div className="sheet-wave-beam" aria-hidden="true">
              <div className="sheet-wave-ribbon" />
              <svg className="sheet-wave-crest" viewBox="0 0 1200 72" preserveAspectRatio="none">
                <defs>
                  <linearGradient id="sheetWaveFill" x1="0%" y1="0%" x2="0%" y2="100%">
                    <stop offset="0%" stopColor="#34d399" stopOpacity="0.28" />
                    <stop offset="68%" stopColor="#6ee7b7" stopOpacity="0.16" />
                    <stop offset="100%" stopColor="#ffffff" stopOpacity="0" />
                  </linearGradient>
                  <linearGradient id="sheetWaveStroke" x1="0%" y1="0%" x2="100%" y2="0%">
                    <stop offset="0%" stopColor="#a7f3d0" stopOpacity="0.3" />
                    <stop offset="30%" stopColor="#ffffff" stopOpacity="0.95" />
                    <stop offset="55%" stopColor="#6ee7b7" stopOpacity="0.98" />
                    <stop offset="80%" stopColor="#ffffff" stopOpacity="0.9" />
                    <stop offset="100%" stopColor="#a7f3d0" stopOpacity="0.3" />
                  </linearGradient>
                </defs>
                <path
                  className="sheet-wave-path-back"
                  d="M0,26 C150,48 300,6 450,26 C600,46 750,8 900,26 C1050,44 1140,14 1200,26 L1200,0 L0,0 Z"
                  fill="url(#sheetWaveFill)"
                />
                <path
                  className="sheet-wave-path-front"
                  d="M0,30 C160,8 320,52 480,28 C640,4 800,50 960,28 C1080,12 1150,36 1200,28"
                  fill="none"
                  stroke="url(#sheetWaveStroke)"
                  strokeWidth="3.2"
                  strokeLinecap="round"
                />
              </svg>
            </div>

            <div className="sheet-live-chips" aria-hidden="true">
              {liveChips.map((chip) => (
                <div
                  key={chip.uid}
                  className={`sheet-pop-chip sheet-pop-chip--slot-${chip.slot} ${
                    chip.kind === "ambient"
                      ? "sheet-pop-chip--ambient"
                      : `sheet-pop-chip--${chip.status ?? "uncertain"}`
                  }`}
                >
                  <span className="sheet-pop-chip__icon">
                    {chip.kind === "ambient"
                      ? "✦"
                      : chip.status === "correct"
                        ? "✓"
                        : chip.status === "wrong"
                          ? "✕"
                          : chip.status === "unanswered"
                            ? "○"
                            : "?"}
                  </span>
                  <span className="sheet-pop-chip__text">{chip.kind === "ambient" ? t(chip.label) : chip.label}</span>
                </div>
              ))}
            </div>

            <div className="sheet-scan-dock">
              {livePreviews.length > 0 && (
                <div className="sheet-live-tray" aria-label={t("实时批改清单")}>
                  <div className="sheet-live-tray__head">
                    <span>{t("实时批改清单")}</span>
                    <span className="sheet-live-tray__tallies">
                      {livePreviews.filter((p) => p.status === "wrong").length > 0 && (
                        <em className="is-wrong">
                          ✕ {t("{count} 错", { count: livePreviews.filter((p) => p.status === "wrong").length })}
                        </em>
                      )}
                      {livePreviews.filter((p) => p.status === "correct").length > 0 && (
                        <em className="is-correct">
                          ✓ {t("{count} 对", { count: livePreviews.filter((p) => p.status === "correct").length })}
                        </em>
                      )}
                    </span>
                  </div>
                  <div className="sheet-live-tray__rows">
                    {livePreviews.slice(-4).reverse().map((p) => (
                      <div key={p.index} className={`sheet-live-row sheet-live-row--${p.status}`}>
                        <span className="sheet-live-row__mark" aria-hidden="true">
                          {p.status === "correct" ? "✓" : p.status === "wrong" ? "✕" : p.status === "unanswered" ? "○" : "?"}
                        </span>
                        <span className="sheet-live-row__num">{formatQuestionNumber(p.number, locale)}</span>
                        {p.errorTag && <span className="sheet-live-row__tag">{p.errorTag}</span>}
                        <span className="sheet-live-row__detail">
                          {p.status === "wrong" && p.studentAnswer && p.expectedAnswer
                            ? `${p.studentAnswer} → ${p.expectedAnswer}`
                            : p.status === "unanswered"
                              ? t("未作答")
                              : p.studentAnswer || t(LIVE_STATUS_LABELS[p.status])}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
              <div className="sheet-scan-dock__card">
                <div className="sheet-scan-dock__info">
                  <span className="sheet-scan-dock__pulse" aria-hidden="true" />
                  <div className="sheet-scan-dock__copy">
                    <p className="sheet-scan-dock__title">
                      {liveCount > 0 ? t("已实时核对 {count} 道题，继续扫描中…", { count: liveCount }) : t(progressLabel)}
                    </p>
                    <p className="sheet-scan-dock__sub">
                      {liveCount > 0 ? t("整页识别完成后将汇总错题、错因标签与讲题入口") : t("正在逐题识别题干、手写作答与卷面位置")}
                    </p>
                  </div>
                </div>
                <button type="button" className="sheet-scan-dock__cancel" onClick={cancelChecking}>
                  {t("取消")}
                </button>
              </div>
            </div>
          </div>
        ) : (
          <div className="sheet-check-body">
            {phase === "idle" && (
              <section className="sheet-idle-stage">
                <div className="sheet-idle-hero">
                  <h2 className="sheet-idle-h1">
                    {t("拍一页作业，")}
                    <br />
                    <em>{t("红笔")}</em>{t("秒出对错。")}
                  </h2>
                  <p className="sheet-idle-sub">
                    {t("错题自动归类提炼错因，点哪题小逗号就讲哪题。")}
                  </p>
                </div>

                {/* Tactile annotated worksheet preview + integrated demo trial */}
                <div className="sheet-idle-visual">
                  <div className="sheet-idle-visual__glow" aria-hidden="true" />
                  <div className="sheet-idle-paper-back" aria-hidden="true" />
                  <div
                    className="sheet-idle-paper"
                    onClick={() => void handleTryDemoSheet()}
                    role="presentation"
                  >
                    <div className="sheet-idle-paper__scan" aria-hidden="true" />
                    <div className="sheet-idle-paper__head">
                      <span>{t("四年级数学 · 批阅预览")}</span>
                      <span>{t("3 对 · 2 错 · 1 空")}</span>
                    </div>
                    <div className="sheet-idle-paper__row">
                      <span className="sheet-idle-paper__math">
                        (1) 36 + 48 = <span className="sheet-idle-paper__hw">84</span>
                      </span>
                      <span className="sheet-idle-pin sheet-idle-pin--ok">✓ {t("正确")}</span>
                    </div>
                    <div className="sheet-idle-paper__row">
                      <span className="sheet-idle-paper__math">
                        (3) 9 × 7 = <span className="sheet-idle-paper__hw is-wrong">56</span>
                      </span>
                      <span className="sheet-idle-pin sheet-idle-pin--err">✕ {t("口诀混淆")}</span>
                    </div>
                    <div className="sheet-idle-paper__row">
                      <span className="sheet-idle-paper__math">
                        7. 25×(40+4) = <span className="sheet-idle-paper__hw is-wrong">1004</span>
                      </span>
                      <span className="sheet-idle-pin sheet-idle-pin--err">✕ {t("漏乘 4")}</span>
                    </div>
                    <div className="sheet-idle-paper__row">
                      <span className="sheet-idle-paper__math">{t("9. 分粉笔应用题…")}</span>
                      <span className="sheet-idle-pin sheet-idle-pin--empty">○ {t("未作答")}</span>
                    </div>
                  </div>
                  <button
                    type="button"
                    className="sheet-idle-demo-pill"
                    disabled={demoLoading}
                    onClick={() => void handleTryDemoSheet()}
                  >
                    <span className="sheet-idle-demo-pill__dot" aria-hidden="true" />
                    <span>{demoLoading ? t("正在准备样卷…") : t("手边没卷子？试批这张样卷 →")}</span>
                  </button>
                </div>

                {/* Thumb-zone actions */}
                <div className="sheet-idle-dock">
                  <button
                    type="button"
                    className="sheet-idle-camera-card"
                    onClick={() => cameraInputRef.current?.click()}
                  >
                    <span className="sheet-idle-camera-card__copy">
                      <span className="sheet-idle-camera-card__title">{t("拍摄整页作业")}</span>
                      <span className="sheet-idle-camera-card__sub">{t("竖直平拍 · 横向自动提示摆正")}</span>
                    </span>
                    <span className="sheet-idle-camera-card__lens" aria-hidden="true">
                      <CameraIcon className="h-6 w-6" />
                    </span>
                  </button>

                  <button
                    type="button"
                    className="sheet-idle-album-btn"
                    onClick={() => albumInputRef.current?.click()}
                  >
                    <ImageIcon className="h-[18px] w-[18px]" />
                    <span>{t("从相册选择卷子照片")}</span>
                  </button>

                  <div className="sheet-idle-foot">
                    {!isMember && <span className="sheet-idle-foot__gift">{t("✦ 赠 1 题免费精讲")}</span>}
                    <span>{t("字迹模糊保守标「待核对」")}</span>
                  </div>
                </div>
              </section>
            )}

            {phase === "prep" && sheetFile && previewUrl && (
              <section className="sheet-prep-stage">
                <div className="sheet-prep-card">
                  <div className="sheet-prep-head">
                    <h3>{t("调整卷面方向与批改范围")}</h3>
                    <p>{prepReason ? t(prepReason) : t("摆正卷面或分半页扫描，可显著提升手写识别准确度。")}</p>
                  </div>

                  <div className="sheet-prep-preview-wrap">
                    <div className={`sheet-prep-preview sheet-prep-preview--band-${cropBand}`}>
                      <img
                        src={previewUrl}
                        alt={t("待调整的试卷照片")}
                        style={{ transform: `rotate(${rotationDeg}deg)` }}
                      />
                      {cropBand !== "full" && (
                        <div className={`sheet-prep-mask sheet-prep-mask--${cropBand}`} aria-hidden="true" />
                      )}
                    </div>
                  </div>

                  <div className="sheet-prep-controls">
                    <button
                      type="button"
                      className="sheet-prep-rotate-btn"
                      onClick={() => setRotationDeg((deg) => (((deg + 90) % 360) as SheetRotationDeg))}
                    >
                      {rotationDeg > 0
                        ? t("↻ 向右旋转 90°（已转 {deg}°）", { deg: rotationDeg })
                        : t("↻ 向右旋转 90°")}
                    </button>

                    <div className="sheet-prep-bands" role="radiogroup" aria-label={t("批改范围")}>
                      {(
                        [
                          { key: "full", label: "整页批改" },
                          { key: "top", label: "仅上半页" },
                          { key: "bottom", label: "仅下半页" },
                        ] as const
                      ).map((band) => (
                        <button
                          key={band.key}
                          type="button"
                          role="radio"
                          aria-checked={cropBand === band.key}
                          className={`sheet-prep-band-btn ${cropBand === band.key ? "is-active" : ""}`}
                          onClick={() => setCropBand(band.key)}
                        >
                          {t(band.label)}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="sheet-prep-actions">
                    <button
                      type="button"
                      className="sheet-btn-primary"
                      onClick={() => void runCheck(sheetFile, { rotationDeg, cropBand })}
                    >
                      {t("开始整页批改 →")}
                    </button>
                    <button
                      type="button"
                      className="sheet-btn-secondary"
                      onClick={() => setPhase(result ? "done" : "idle")}
                    >
                      {t("返回")}
                    </button>
                  </div>
                </div>
              </section>
            )}

            {phase === "error" && (
              <section className="sheet-error-stage">
                {previewUrl && (
                  <div className="sheet-error-photo">
                    <img src={previewUrl} alt={t("已拍摄的作业照片")} />
                  </div>
                )}
                <div className="sheet-error-card">
                  <p className="sheet-error-title">{t("这次整页批改没有完成")}</p>
                  <p className="sheet-error-text">{t(errorMessage)}</p>
                  <div className="sheet-error-actions">
                    {sheetFile && (
                      <button type="button" className="sheet-btn-primary" onClick={() => void runCheck(sheetFile)}>
                        {t("用原照片重试")}
                      </button>
                    )}
                    {sheetFile && (
                      <button type="button" className="sheet-btn-secondary" onClick={openPrepAdjust}>
                        {t("旋转方向 / 仅扫半页重试")}
                      </button>
                    )}
                    <button type="button" className="sheet-btn-secondary" onClick={() => cameraInputRef.current?.click()}>
                      {t("重新拍摄")}
                    </button>
                    <button type="button" className="sheet-btn-secondary" onClick={() => albumInputRef.current?.click()}>
                      {t("换一张相册照片")}
                    </button>
                  </div>
                </div>
              </section>
            )}

            {phase === "done" && result && effectiveCounts && (
              <section className="sheet-report">
                {/* Editorial Paper Masthead */}
                <div className="sheet-report-hero">
                  <div className="sheet-report-hero__notch" aria-hidden="true" />
                  <div className="sheet-report-hero__top">
                    <div className="sheet-report-hero__left">
                      <span className="sheet-report-eyebrow">
                        {t("{subject} · 批阅报告 · 共 {total} 题", {
                          subject: t(SUBJECT_NAMES[result.subject] ?? "全科"),
                          total: effectiveCounts.total,
                        })}
                      </span>
                      <h2 className="sheet-report-headline">
                        {effectiveCounts.wrong > 0 ? (
                          locale === "en" ? (
                            <>
                              <span className="sheet-report-num sheet-report-num--wrong">
                                {effectiveCounts.wrong}
                              </span>{" "}
                              {effectiveCounts.wrong === 1 ? "item to fix" : "items to fix"}
                            </>
                          ) : (
                            <>
                              发现{" "}
                              <span className="sheet-report-num sheet-report-num--wrong">
                                {effectiveCounts.wrong}
                              </span>{" "}
                              处需订正
                            </>
                          )
                        ) : attentionCount > 0 ? (
                          locale === "en" ? (
                            <>
                              <span className="sheet-report-num sheet-report-num--attention">
                                {attentionCount}
                              </span>{" "}
                              to verify or blank
                            </>
                          ) : (
                            <>
                              有{" "}
                              <span className="sheet-report-num sheet-report-num--attention">
                                {attentionCount}
                              </span>{" "}
                              题待核对或未答
                            </>
                          )
                        ) : locale === "en" ? (
                          <>
                            All{" "}
                            <span className="sheet-report-num sheet-report-num--correct">
                              {effectiveCounts.correct}
                            </span>{" "}
                            correct
                          </>
                        ) : (
                          <>
                            本页{" "}
                            <span className="sheet-report-num sheet-report-num--correct">
                              {effectiveCounts.correct}
                            </span>{" "}
                            题全部答对
                          </>
                        )}
                      </h2>
                      <p className="sheet-report-summary">{effectiveSummary}</p>
                    </div>

                    {previewUrl && (
                      <button
                        type="button"
                        className="sheet-photo-stamp"
                        onClick={() => openLightboxAtItem()}
                        aria-label={t("放大查看原卷红笔批注")}
                      >
                        <img src={previewUrl} alt={t("原卷缩略图")} />
                        <span>{anchoredItems.length > 0 ? t("红笔原卷") : t("对照原卷")}</span>
                      </button>
                    )}
                  </div>

                  {/* Quick value bar */}
                  {result.items.length > 0 && (
                    <div className="sheet-hero-toolbar">
                      {onOpenPracticeSheet && (
                        <button
                          type="button"
                          className="sheet-practice-pill"
                          onClick={() => {
                            const focusIds = new Set(allFocusItems.map((it) => it.id));
                            const ordered = [
                              ...allFocusItems,
                              ...result.items.filter((it) => !focusIds.has(it.id)),
                            ];
                            const defaultPicked = (
                              allFocusItems.length > 0 ? allFocusItems : ordered
                            )
                              .slice(0, 6)
                              .map((it) => it.id);
                            onOpenPracticeSheet({
                              items: ordered.map((item) => ({
                                id: item.id,
                                number: item.number,
                                questionText: item.questionText,
                                studentAnswer: item.studentAnswer || undefined,
                                expectedAnswer: item.expectedAnswer || undefined,
                                errorTag: item.errorTag || undefined,
                                reason: item.reason || undefined,
                                subject: item.subject ?? result.subject,
                                requiresDiagram: item.requiresDiagram,
                                status: getEffectiveSheetStatus(item, overriddenCorrectIds),
                              })),
                              initialSelectedIds: defaultPicked,
                              subject: result.subject,
                              gradeBand: result.gradeBand,
                              initialDifficulty: allFocusItems.length > 0 ? "same" : "step_up",
                            });
                          }}
                        >
                          <span>✦ {allFocusItems.length > 0 ? t("生成变式巩固卷") : t("生成进阶巩固卷")}</span>
                        </button>
                      )}
                      {allFocusItems.length > 0 && (
                        allFocusSaved ? (
                          <a href={NOTEBOOK_URL} className="sheet-notebook-pill is-saved">
                            <span>✓ {t("已收进错题本")}</span>
                            <span>{t("去查看 →")}</span>
                          </a>
                        ) : (
                          <button
                            type="button"
                            className="sheet-notebook-pill"
                            disabled={notebookSaving}
                            onClick={() => void handleSaveToNotebook(allFocusItems)}
                          >
                            <span>
                              {notebookSaving
                                ? t("正在收录…")
                                : t("一键收进错题本（{count} 题）", { count: allFocusItems.length })}
                            </span>
                          </button>
                        )
                      )}
                      <button
                        type="button"
                        className="sheet-notebook-pill"
                        aria-haspopup="dialog"
                        onClick={openShare}
                      >
                        {t("推荐给朋友")}
                      </button>
                      {showComplimentaryBadge && (
                        <span className="sheet-gift-pill">{t("✦ 赠 1 题免费精讲")}</span>
                      )}
                    </div>
                  )}

                  {notebookToast && (
                    <p className="sheet-notebook-toast" role="status">{t(notebookToast)}</p>
                  )}

                  {result.warning && (
                    <div className="sheet-report-notice" role="note">
                      <span className="sheet-report-notice__dot" aria-hidden="true" />
                      <span>{result.warning}</span>
                    </div>
                  )}

                  {/* Unified Editorial Filter Rail */}
                  <div className="sheet-filter-rail" role="tablist" aria-label={t("按批改状态筛选")}>
                    {(
                      [
                        { key: "all", label: "全部", count: effectiveCounts.total, tone: "all" },
                        { key: "wrong", label: "需订正", count: effectiveCounts.wrong, tone: "wrong" },
                        { key: "attention", label: "待核对", count: attentionCount, tone: "attention" },
                        { key: "correct", label: "已答对", count: effectiveCounts.correct, tone: "correct" },
                      ] as const
                    ).map((tab) => (
                      <button
                        key={tab.key}
                        type="button"
                        role="tab"
                        aria-selected={filter === tab.key}
                        className={`sheet-filter-seg sheet-filter-seg--${tab.tone} ${filter === tab.key ? "is-active" : ""}`}
                        onClick={() => setFilter(tab.key)}
                      >
                        {tab.tone !== "all" && <span className="sheet-filter-seg__dot" aria-hidden="true" />}
                        <span>{t(tab.label)}</span>
                        <span className="sheet-filter-seg__num">{tab.count}</span>
                      </button>
                    ))}
                  </div>
                </div>

                {/* Focus Items: Wrong / Uncertain / Unanswered */}
                {groupedItems.focus.length > 0 && (
                  <div className="sheet-section-block">
                    {filter === "all" && (
                      <div className="sheet-section-label">
                        <span>{t("优先关注")}</span>
                        <span className="sheet-section-label__line" aria-hidden="true" />
                      </div>
                    )}
                    <div className="sheet-note-list">
                      {groupedItems.focus.map((item) => {
                        const status = getEffectiveSheetStatus(item, overriddenCorrectIds);
                        const isLaunching = launchingItemId === item.id;
                        const isTutored = tutoredItemIds.includes(item.id);
                        const isSaved = savedNotebookIds.includes(item.id);
                        return (
                          <article key={item.id} className={`sheet-note-card sheet-note-card--${status}`}>
                            <div className="sheet-note-card__head">
                              <div className="sheet-note-card__id-group">
                                <span className="sheet-note-card__num">{formatQuestionNumber(item.number, locale)}</span>
                                {item.errorTag && (
                                  <span className={`sheet-error-tag sheet-error-tag--${status}`}>
                                    {item.errorTag}
                                  </span>
                                )}
                                {isTutored && <span className="sheet-tutored-badge">{t("已听讲 ✓")}</span>}
                              </div>
                              <div className="sheet-note-card__marks">
                                {item.requiresDiagram && <span className="sheet-note-card__tag">{t("含配图")}</span>}
                                <span className={`sheet-note-card__verdict sheet-note-card__verdict--${status}`}>
                                  {status === "wrong" ? "✕" : status === "unanswered" ? "○" : "?"} {t(STATUS_LABELS[status])}
                                </span>
                              </div>
                            </div>

                            <div className="sheet-note-card__stem">
                              <RichLearningText text={item.questionText} />
                            </div>

                            {(item.studentAnswer || item.expectedAnswer) && (
                              <div className="sheet-answer-compare">
                                <div className="sheet-answer-col">
                                  <span className="sheet-answer-col__k">{t("卷面作答")}</span>
                                  <div
                                    className={`sheet-answer-col__v ${
                                      item.studentAnswer
                                        ? status === "wrong"
                                          ? "is-student-wrong"
                                          : "is-student-ink"
                                        : "is-empty"
                                    }`}
                                  >
                                    {item.studentAnswer ? <RichLearningText text={item.studentAnswer} /> : t("未填写")}
                                  </div>
                                </div>
                                {item.expectedAnswer && (
                                  <div className="sheet-answer-col sheet-answer-col--ref">
                                    <span className="sheet-answer-col__k">{t("参考核对")}</span>
                                    <div className="sheet-answer-col__v is-ref">
                                      <RichLearningText text={item.expectedAnswer} />
                                    </div>
                                  </div>
                                )}
                              </div>
                            )}

                            <div className="sheet-teacher-note">
                              <span className="sheet-teacher-note__label">{t("批注")}</span>
                              <div className="sheet-teacher-note__body">
                                <RichLearningText text={item.reason} />
                              </div>
                            </div>

                            <div className="sheet-note-card__foot">
                              <button
                                type="button"
                                className="sheet-tutor-cta"
                                disabled={Boolean(launchingItemId)}
                                onClick={() => void handleTutorItem(item)}
                              >
                                {isLaunching ? (
                                  <>
                                    <span className="sheet-tutor-cta__spin" aria-hidden="true" />
                                    <span>{t("正在进入小逗号精讲…")}</span>
                                  </>
                                ) : item.requiresDiagram ? (
                                  <>
                                    <span>{t("圈出原题与配图精讲")}</span>
                                    <span aria-hidden="true">→</span>
                                  </>
                                ) : status === "unanswered" ? (
                                  <>
                                    <span>{t("让小逗号带孩子做这题")}</span>
                                    <span aria-hidden="true">→</span>
                                  </>
                                ) : (
                                  <>
                                    <span>{isTutored ? t("再听小逗号讲一遍") : t("让小逗号一步步讲这题")}</span>
                                    <span aria-hidden="true">→</span>
                                  </>
                                )}
                              </button>
                              <button
                                type="button"
                                className="sheet-copy-btn"
                                onClick={() => void handleCopyItem(item)}
                                aria-label={t("复制本题题干")}
                              >
                                {copiedId === item.id ? t("已复制") : t("复制")}
                              </button>
                            </div>

                            {/* Quiet parent utilities row */}
                            <div className="sheet-note-card__micro">
                              {item.anchor && previewUrl && (
                                <button
                                  type="button"
                                  className="sheet-micro-link"
                                  onClick={() => openLightboxAtItem(item.id)}
                                >
                                  {t("原卷定位")}
                                </button>
                              )}
                              <button
                                type="button"
                                className={`sheet-micro-link ${isSaved ? "is-done" : ""}`}
                                disabled={notebookSaving || isSaved}
                                onClick={() => void handleSaveToNotebook([item])}
                              >
                                {isSaved ? t("已入错题本 ✓") : t("+ 收错题本")}
                              </button>
                              <button
                                type="button"
                                className="sheet-micro-link sheet-micro-link--override"
                                onClick={() => handleToggleOverrideCorrect(item)}
                              >
                                {t("标为其实对了")}
                              </button>
                            </div>
                          </article>
                        );
                      })}
                    </div>
                  </div>
                )}

                {/* Correct Items: Calm Compact Jade Ledger */}
                {groupedItems.correct.length > 0 && (
                  <div className="sheet-section-block">
                    {filter === "all" && (
                      <div className="sheet-section-label sheet-section-label--correct">
                        <span>{t("已答对 · {count} 题", { count: groupedItems.correct.length })}</span>
                        <span className="sheet-section-label__line" aria-hidden="true" />
                      </div>
                    )}
                    <div className="sheet-correct-ledger">
                      {groupedItems.correct.map((item) => {
                        const expanded = Boolean(expandedCorrectIds[item.id]);
                        const isLaunching = launchingItemId === item.id;
                        const wasOverridden = overriddenCorrectIds.includes(item.id);
                        return (
                          <div key={item.id} className={`sheet-ledger-row ${expanded ? "is-expanded" : ""}`}>
                            <button
                              type="button"
                              className="sheet-ledger-row__summary"
                              aria-expanded={expanded}
                              onClick={() => toggleCorrectExpand(item.id)}
                            >
                              <span className="sheet-ledger-row__tick" aria-hidden="true">✓</span>
                              <span className="sheet-ledger-row__num">{formatQuestionNumber(item.number, locale)}</span>
                              <span className="sheet-ledger-row__preview">
                                {wasOverridden ? t("（家长已改判正确）") : ""}
                                {item.questionText}
                              </span>
                              {item.studentAnswer && (
                                <span className="sheet-ledger-row__ans">{item.studentAnswer}</span>
                              )}
                              <span className="sheet-ledger-row__chev" aria-hidden="true">{expanded ? t("收起") : t("详情")}</span>
                            </button>
                            {expanded && (
                              <div className="sheet-ledger-row__detail">
                                <div className="sheet-ledger-row__stem">
                                  <RichLearningText text={item.questionText} />
                                </div>
                                <div className="sheet-ledger-row__reason">
                                  <RichLearningText text={item.reason} />
                                </div>
                                <div className="sheet-ledger-row__actions">
                                  <button
                                    type="button"
                                    className="sheet-ledger-row__tutor"
                                    disabled={Boolean(launchingItemId)}
                                    onClick={() => void handleTutorItem(item)}
                                  >
                                    {isLaunching ? t("正在进入小逗号精讲…") : t("也想听小逗号讲讲思路 →")}
                                  </button>
                                  {wasOverridden && (
                                    <button
                                      type="button"
                                      className="sheet-ledger-row__undo"
                                      onClick={() => handleToggleOverrideCorrect(item)}
                                    >
                                      {t("撤销改判")}
                                    </button>
                                  )}
                                </div>
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}

                {groupedItems.focus.length === 0 && groupedItems.correct.length === 0 && (
                  <p className="sheet-empty-filter">{t("当前筛选下没有题目。")}</p>
                )}

                <footer className="sheet-report-footer">
                  <p className="sheet-report-disclaimer">
                    {t("整页批改供家长快速筛查参考；如遇字迹误认，可随时点击「标为其实对了」手动纠偏。")}
                  </p>
                  <div className="sheet-report-footer__actions">
                    <button type="button" className="sheet-footer-btn" onClick={() => cameraInputRef.current?.click()}>
                      <CameraIcon className="h-4 w-4" />
                      <span>{t("拍下一页")}</span>
                    </button>
                    <button type="button" className="sheet-footer-btn" onClick={() => albumInputRef.current?.click()}>
                      <ImageIcon className="h-4 w-4" />
                      <span>{t("换张照片")}</span>
                    </button>
                    {sheetFile && (
                      <button type="button" className="sheet-footer-btn sheet-footer-btn--wide" onClick={openPrepAdjust}>
                        {t("↻ 旋转或分半页重扫这张")}
                      </button>
                    )}
                    {onOpenFeedback && (
                      <button type="button" className="sheet-footer-btn sheet-footer-btn--wide" onClick={onOpenFeedback}>
                        {t("批改有漏题或判错？反馈领优惠券 →")}
                      </button>
                    )}
                  </div>
                </footer>
              </section>
            )}
          </div>
        )}

        {/* Interactive Red-Pen Annotated Worksheet Lightbox */}
        {lightboxOpen && previewUrl && (
          <div
            className="sheet-lightbox"
            role="dialog"
            aria-label={t("原卷红笔批注预览")}
            onClick={() => setLightboxOpen(false)}
          >
            <div className="sheet-lightbox__bar" onClick={(e) => e.stopPropagation()}>
              <span>{anchoredItems.length > 0 ? t("原卷红笔批注（点标可看详情）") : t("原卷照片对照")}</span>
              <div className="sheet-lightbox__bar-btns">
                {anchoredItems.length > 0 && (
                  <button type="button" onClick={() => setShowPins((v) => !v)}>
                    {showPins ? t("隐藏批注") : t("显示批注")}
                  </button>
                )}
                <button type="button" onClick={() => setLightboxOpen(false)}>{t("关闭")}</button>
              </div>
            </div>
            <div className="sheet-lightbox__stage" onClick={(e) => e.stopPropagation()}>
              <div className="sheet-lightbox__canvas">
                <img src={previewUrl} alt={t("整页作业原图")} />
                {showPins &&
                  anchoredItems.map((item) => {
                    const status = getEffectiveSheetStatus(item, overriddenCorrectIds);
                    const isSelected = selectedPinId === item.id;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        className={`sheet-pin sheet-pin--${status} ${isSelected ? "is-selected" : ""}`}
                        style={{ left: `${item.anchor!.x}%`, top: `${item.anchor!.y}%` }}
                        aria-label={`${formatQuestionNumber(item.number, locale)} ${t(STATUS_LABELS[status])}`}
                        onClick={() => setSelectedPinId(isSelected ? null : item.id)}
                      >
                        <span className="sheet-pin__mark">
                          {status === "correct" ? "✓" : status === "wrong" ? "✕" : status === "unanswered" ? "○" : "?"}
                        </span>
                        <span className="sheet-pin__num">{item.number}</span>
                      </button>
                    );
                  })}
              </div>
            </div>

            {selectedPinItem && (
              <div className="sheet-lightbox__sheet" onClick={(e) => e.stopPropagation()}>
                <div className="sheet-lightbox__sheet-head">
                  <span className="sheet-lightbox__sheet-title">
                    {formatQuestionNumber(selectedPinItem.number, locale)}
                    {selectedPinItem.errorTag ? ` · ${selectedPinItem.errorTag}` : ""}
                  </span>
                  <span
                    className={`sheet-note-card__verdict sheet-note-card__verdict--${getEffectiveSheetStatus(
                      selectedPinItem,
                      overriddenCorrectIds,
                    )}`}
                  >
                    {t(STATUS_LABELS[getEffectiveSheetStatus(selectedPinItem, overriddenCorrectIds)])}
                  </span>
                </div>
                <p className="sheet-lightbox__sheet-reason">{selectedPinItem.reason}</p>
                <div className="sheet-lightbox__sheet-actions">
                  <button
                    type="button"
                    className="sheet-tutor-cta"
                    disabled={Boolean(launchingItemId)}
                    onClick={() => {
                      setLightboxOpen(false);
                      void handleTutorItem(selectedPinItem);
                    }}
                  >
                    <span>
                      {selectedPinItem.requiresDiagram ? t("圈出原题与配图精讲 →") : t("让小逗号一步步讲这题 →")}
                    </span>
                  </button>
                  <button
                    type="button"
                    className="sheet-copy-btn"
                    onClick={() => setSelectedPinId(null)}
                  >
                    {t("收起")}
                  </button>
                </div>
              </div>
            )}
          </div>
        )}
      </div>
      <dialog
        ref={shareDialogRef}
        className="sheet-share-dialog"
        aria-labelledby="sheet-share-title"
        onCancel={(event) => {
          event.preventDefault();
          event.stopPropagation();
          closeShare();
        }}
      >
        <header className="sheet-share-header">
          <h2 id="sheet-share-title">{t("推荐给朋友")}</h2>
          <button type="button" className="sheet-check-close" onClick={closeShare} aria-label={t("关闭弹窗")}>
            <CloseIcon className="h-5 w-5" />
          </button>
        </header>
        {shareOpen && (
          <>
            {shareImageFailed ? (
              <p className="sheet-share-hint" role="status">{t("海报暂时无法显示，可以复制链接。")}</p>
            ) : (
              <>
                <img
                  className="sheet-share-poster"
                  src={SHARE_POSTER_URL}
                  alt={t("小逗号整页批改与变式巩固示例海报")}
                  width={1200}
                  height={1560}
                  onError={() => setShareImageFailed(true)}
                />
                <p className="sheet-share-hint">{t("在微信里也可以长按图片保存。")}</p>
              </>
            )}
            <div className="sheet-share-actions">
              {!shareImageFailed && (
                <a className="sheet-practice-pill" href={SHARE_POSTER_URL} download="小逗号-转发海报.png">
                  {t("保存海报")}
                </a>
              )}
              <button type="button" className="sheet-notebook-pill" onClick={() => void copyShareUrl()}>
                {t("复制分享链接")}
              </button>
            </div>
            {shareCopyState === "copied" && <p className="sheet-share-hint" role="status">{t("分享链接已复制。")}</p>}
            {shareCopyState === "manual" && (
              <label className="sheet-share-manual">
                {t("请手动复制链接")}
                <input type="url" readOnly value={SHARE_URL} onFocus={(event) => event.currentTarget.select()} />
              </label>
            )}
          </>
        )}
      </dialog>
    </dialog>,
    document.body,
  );
}
