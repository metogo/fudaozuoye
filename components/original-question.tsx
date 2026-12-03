"use client";

/* eslint-disable @next/next/no-img-element */

import { useEffect, useId, useState } from "react";
import { createPortal } from "react-dom";
import type { ChatMessage, ProblemSnapshot } from "@/lib/learning/types";
import { BookIcon, ChevronIcon, CloseIcon } from "./icons";
import { useUiText } from "./ui-language";
import { MessageTime } from "./message-time";
import { RichLearningText } from "./lazy-rich-learning-text";
import { useModalBackHistory } from "@/lib/browser/use-modal-back-history";

/** A reading aid only: the original message stays intact in session/export data. */
export function OriginalQuestion({ message, problem }: { message: ChatMessage; problem?: ProblemSnapshot }) {
  const t = useUiText();
  const [expanded, setExpanded] = useState(false);
  const [brokenImage, setBrokenImage] = useState<string>();
  const contentId = useId();
  // The fixed intake phrase identifies photo messages in older sessions without an asset key.
  const photo = Boolean(message.imageAssetId || message.imageUrl || message.text === "这道题我不会，想把它学懂。");
  const showImage = Boolean(message.imageUrl && brokenImage !== message.imageUrl);
  const recoveredProblem = photo && !showImage ? problem : undefined;
  return <section className="original-question shrink-0 border-b border-emerald-900/10 pb-1">
    <button type="button" aria-expanded={expanded} aria-controls={contentId} onClick={() => setExpanded(value => !value)}
      className="original-question-toggle flex min-h-11 w-full items-center gap-2 text-left text-xs text-[#516c5c] transition hover:text-emerald-900 focus-visible:rounded-lg focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-700">
      <BookIcon className="h-4 w-4"/>
      <span className="flex-1">{t(expanded ? "收起原题" : "查看原题")}</span>
      <ChevronIcon className={`h-3.5 w-3.5 transition-transform motion-reduce:transition-none ${expanded ? "rotate-90" : ""}`}/>
    </button>
    <div id={contentId} hidden={!expanded} className="original-question-content pb-4 pt-2">
      {expanded && <><div className="rounded-2xl bg-[#f1f6f3] p-3 sm:p-4">
        {showImage && <img src={message.imageUrl} onError={() => setBrokenImage(message.imageUrl)} alt={t("学生发送的题目")} className="max-h-[60vh] w-full rounded-lg object-contain"/>}
        {photo && !showImage && <p role="status" className="mb-3 text-xs leading-5 text-[#7a6952]">{t(recoveredProblem ? "原图在当前浏览器不可用，以下是已识别的题目内容。" : "原图在当前浏览器不可用，题干尚未识别完成。")}</p>}
        {recoveredProblem ? <div className="original-question-recovered text-sm leading-7 text-[#254c3c]">
          <RichLearningText text={recoveredProblem.text}/>
          {recoveredProblem.visualContext?.related && <div className="mt-3 border-t border-emerald-900/10 pt-3">
            <p className="mb-1 text-xs text-[#708878]">{t("已识别的配图信息")}</p>
            <RichLearningText text={recoveredProblem.visualContext.summary}/>
            <ul>{recoveredProblem.visualContext.facts.map((fact, index) => <li key={index}><RichLearningText text={fact.text}/></li>)}</ul>
          </div>}
          {recoveredProblem.childWork && <div className="mt-3"><p className="text-xs text-[#708878]">{t("照片中的已有作答")}</p><RichLearningText text={recoveredProblem.childWork}/></div>}
        </div> : (!photo || (showImage && message.text !== "这道题我不会，想把它学懂。")) && <p className="whitespace-pre-wrap break-words text-sm leading-7 text-[#254c3c]">{message.text}</p>}
      </div><MessageTime createdAt={message.createdAt}/></>}
    </div>
  </section>;
}

/** Floating original-problem viewer accessible from the header at any turn without losing scroll position. */
export function OriginalQuestionOverlay({
  message,
  problem,
  onClose,
}: {
  message: ChatMessage;
  problem?: ProblemSnapshot;
  onClose: () => void;
}) {
  const t = useUiText();
  const [brokenImage, setBrokenImage] = useState<string>();
  const [zoomed, setZoomed] = useState(false);

  useModalBackHistory(true, "original-question-overlay", () => {
    onClose();
    return true;
  });

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  const photo = Boolean(message.imageAssetId || message.imageUrl || message.text === "这道题我不会，想把它学懂。");
  const showImage = Boolean(message.imageUrl && brokenImage !== message.imageUrl);

  const overlay = (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={t("对照原题")}
      className="original-question-overlay fixed inset-0 z-[60] flex items-end justify-center bg-stone-950/55 px-3 pt-3 pb-[max(12px,env(safe-area-inset-bottom))] backdrop-blur-[3px] sm:items-center sm:p-3"
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className="flex max-h-[86dvh] w-full max-w-xl flex-col overflow-hidden rounded-3xl border border-emerald-900/15 bg-[#f8faf7] shadow-2xl">
        <header className="flex shrink-0 items-center justify-between border-b border-emerald-900/10 bg-white px-4 py-3">
          <div className="flex items-center gap-2 text-sm font-semibold text-emerald-950">
            <BookIcon className="h-4 w-4 text-emerald-800"/>
            <span>{t("对照原题")}</span>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={t("关闭原题对照")}
            className="flex h-9 w-9 items-center justify-center rounded-full bg-stone-100 text-stone-600 transition hover:bg-stone-200"
          >
            <CloseIcon className="h-4 w-4"/>
          </button>
        </header>
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-4">
          {showImage && (
            <div className="mb-3 overflow-auto rounded-2xl border border-emerald-900/10 bg-white p-2">
              <img
                src={message.imageUrl}
                onError={() => setBrokenImage(message.imageUrl)}
                onClick={() => setZoomed((v) => !v)}
                alt={t("学生发送的题目")}
                className={`mx-auto cursor-zoom-in rounded-xl transition-transform ${zoomed ? "w-[150%] max-w-none cursor-zoom-out" : "max-h-[46dvh] w-full object-contain"}`}
              />
              <p className="mt-1.5 text-center text-[10px] text-stone-400">
                {t(zoomed ? "点击还原图片大小" : "点击图片可放大查看细节")}
              </p>
            </div>
          )}
          {problem?.text ? (
            <div className="rounded-2xl border border-emerald-900/10 bg-white p-3.5 text-sm leading-7 text-stone-800">
              <p className="mb-1 text-[11px] font-semibold text-emerald-800/80">{t("已识别题干")}</p>
              <RichLearningText text={problem.text}/>
              {problem.visualContext?.related && (
                <div className="mt-3 border-t border-emerald-900/10 pt-2.5 text-xs text-stone-600">
                  <p className="mb-1 font-semibold text-emerald-900/70">{t("已识别的配图信息")}</p>
                  <RichLearningText text={problem.visualContext.summary} compact/>
                  {problem.visualContext.facts.length > 0 && (
                    <ul className="mt-1 list-disc space-y-0.5 pl-4">
                      {problem.visualContext.facts.map((fact, idx) => (
                        <li key={idx}><RichLearningText text={fact.text} compact/></li>
                      ))}
                    </ul>
                  )}
                </div>
              )}
              {problem.childWork && (
                <div className="mt-3 rounded-xl bg-amber-50/80 p-2.5 text-xs text-amber-950">
                  <p className="mb-1 font-semibold text-amber-800">{t("照片中的已有作答")}</p>
                  <RichLearningText text={problem.childWork} compact/>
                </div>
              )}
            </div>
          ) : photo && !showImage ? (
            <div className="rounded-2xl border border-emerald-900/10 bg-white p-3.5 text-sm leading-7 text-stone-600" role="status">
              <p>{t("原图在当前浏览器不可用，题干尚未识别完成。")}</p>
            </div>
          ) : !photo ? (
            <div className="rounded-2xl border border-emerald-900/10 bg-white p-3.5 text-sm leading-7 text-stone-800">
              <p className="whitespace-pre-wrap break-words">{message.text}</p>
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );

  if (typeof document === "undefined") return null;
  return createPortal(overlay, document.body);
}
