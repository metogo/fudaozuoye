"use client";

import { useEffect, useRef } from "react";

const STATE_KEY = "__fdzyModalBack";
const activeCounts = new Map<string, number>();
const pendingPopTimers = new Map<string, number>();

function currentGuardKey(): string | null {
  try {
    const state = window.history.state;
    if (state && typeof state === "object" && typeof (state as Record<string, unknown>)[STATE_KEY] === "string") {
      return (state as Record<string, unknown>)[STATE_KEY] as string;
    }
  } catch {
    // Ignore restricted history access.
  }
  return null;
}

function pushModalGuard(modalKey: string): void {
  try {
    const prev = window.history.state && typeof window.history.state === "object"
      ? (window.history.state as Record<string, unknown>)
      : {};
    window.history.pushState({ ...prev, [STATE_KEY]: modalKey }, "", window.location.href);
  } catch {
    // Ignore restricted history access in sandboxed environments.
  }
}

function replaceModalGuard(modalKey: string): void {
  try {
    const prev = window.history.state && typeof window.history.state === "object"
      ? (window.history.state as Record<string, unknown>)
      : {};
    window.history.replaceState({ ...prev, [STATE_KEY]: modalKey }, "", window.location.href);
  } catch {
    // Ignore restricted history access in sandboxed environments.
  }
}

/**
 * Intercepts browser/WeChat/system Back navigation while a full-screen modal is open
 * so pressing Back closes the modal and stays on the current page instead of jumping
 * back to the previous route (e.g., exiting `/` back to `/cuotiben/`).
 *
 * `onBack` may return `false` if it handled an internal step (such as closing a nested
 * lightbox) and wants the modal itself to remain open for the next Back press.
 */
export function useModalBackHistory(
  active: boolean,
  modalKey: string,
  onBack: () => boolean | void,
): void {
  const onBackRef = useRef(onBack);
  useEffect(() => {
    onBackRef.current = onBack;
  });

  useEffect(() => {
    if (!active || typeof window === "undefined") return;

    const pendingTimer = pendingPopTimers.get(modalKey);
    if (pendingTimer !== undefined) {
      window.clearTimeout(pendingTimer);
      pendingPopTimers.delete(modalKey);
    }

    const nextCount = (activeCounts.get(modalKey) ?? 0) + 1;
    activeCounts.set(modalKey, nextCount);

    const existingGuard = currentGuardKey();
    if (existingGuard !== modalKey) {
      // Handoff case (e.g. SheetCheckModal -> ImageCropper in the same commit): reuse the
      // retiring modal's guard entry via replaceState instead of leaking two history entries.
      if (
        existingGuard &&
        (activeCounts.get(existingGuard) ?? 0) === 0 &&
        pendingPopTimers.has(existingGuard)
      ) {
        const retiringTimer = pendingPopTimers.get(existingGuard);
        if (retiringTimer !== undefined) window.clearTimeout(retiringTimer);
        pendingPopTimers.delete(existingGuard);
        replaceModalGuard(modalKey);
      } else {
        pushModalGuard(modalKey);
      }
    }

    let closedByPop = false;
    const handlePopState = () => {
      // Only intercept when our guard entry was popped (or replaced by a lower entry).
      if (currentGuardKey() === modalKey) return;
      const result = onBackRef.current();
      if (result === false) {
        pushModalGuard(modalKey);
        return;
      }
      closedByPop = true;
    };

    window.addEventListener("popstate", handlePopState);
    return () => {
      window.removeEventListener("popstate", handlePopState);
      const remaining = Math.max(0, (activeCounts.get(modalKey) ?? 1) - 1);
      activeCounts.set(modalKey, remaining);
      if (remaining === 0 && !closedByPop) {
        const timer = window.setTimeout(() => {
          pendingPopTimers.delete(modalKey);
          if ((activeCounts.get(modalKey) ?? 0) === 0 && currentGuardKey() === modalKey) {
            try {
              window.history.back();
            } catch {
              // Ignore restricted history access.
            }
          }
        }, 0);
        pendingPopTimers.set(modalKey, timer);
      }
    };
  }, [active, modalKey]);
}
