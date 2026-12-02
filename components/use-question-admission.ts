"use client";

import { useEffect, useRef, useState } from "react";
import { createQuestionAdmission, QuestionAdmissionError } from "@/lib/browser/question-admission";
import type { PayAbVariant, WechatUserEntitlement } from "@/lib/learning/wechat/types";

interface QuestionAdmissionOptions {
  abVariant?: PayAbVariant;
  onAuthRequired?: () => void;
  onQuotaExhausted?: (message: string) => void;
  onEntitlement?: (entitlement: Partial<WechatUserEntitlement>) => void;
}

export function useQuestionAdmission(setNotice: (message: string) => void, options: QuestionAdmissionOptions = {}) {
  const [access] = useState(createQuestionAdmission);
  const [admitting, setAdmitting] = useState(false);
  const request = useRef<AbortController | null>(null);
  const optionsRef = useRef(options);
  useEffect(() => {
    optionsRef.current = options;
  });
  useEffect(() => () => { request.current?.abort(); request.current = null; }, []);
  const admit = async (input: string | Blob, extra?: { sheetFollowupToken?: string }) => {
    if (request.current) return false;
    const controller = new AbortController();
    request.current = controller;
    setAdmitting(true);
    setNotice("");
    try {
      const result = await access.admit(
        input,
        AbortSignal.any([controller.signal, AbortSignal.timeout(10_000)]),
        optionsRef.current.abVariant === "pay"
          ? { abVariant: "pay", ...(extra?.sheetFollowupToken ? { sheetFollowupToken: extra.sheetFollowupToken } : {}) }
          : undefined,
      );
      if (result.entitlement) optionsRef.current.onEntitlement?.(result.entitlement);
      return !controller.signal.aborted;
    } catch (error) {
      if (!controller.signal.aborted) {
        if (error instanceof QuestionAdmissionError && error.code === "WECHAT_AUTH_REQUIRED" && optionsRef.current.onAuthRequired) {
          optionsRef.current.onAuthRequired();
          return false;
        }
        if (error instanceof QuestionAdmissionError && error.code === "PAY_QUOTA_EXHAUSTED" && optionsRef.current.onQuotaExhausted) {
          optionsRef.current.onQuotaExhausted(error.message);
          return false;
        }
        setNotice(error instanceof Error && error.name !== "TimeoutError"
          ? error.message : "暂时无法核对今日解题次数，请稍后重试。当前题目仍可继续学习。");
      }
      return false;
    } finally {
      if (request.current === controller) { request.current = null; setAdmitting(false); }
    }
  };
  const cancel = () => {
    request.current?.abort();
    request.current = null;
    setAdmitting(false);
  };
  return { admit, admitting, cancel, ticket: () => access.ticket };
}
