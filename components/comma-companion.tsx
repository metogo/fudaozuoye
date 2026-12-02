"use client";

/* eslint-disable @next/next/no-img-element */
import { useUiText } from "./ui-language";
import { useEffect, useId, useState } from "react";

interface CommaCompanionProps {
  thinking?: boolean;
  canCelebrate?: boolean;
  vip?: boolean;
  className?: string;
}

export function CommaVipCrown({ size = "sm" }: { size?: "sm" | "lg" }) {
  const gradId = useId();
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 44 30"
      className={`comma-vip-crown comma-vip-crown--${size}`}
      fill="none"
    >
      <defs>
        <linearGradient id={gradId} x1="6" y1="4" x2="38" y2="27" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#FFEC94" />
          <stop offset="48%" stopColor="#FBC32D" />
          <stop offset="100%" stopColor="#D68B12" />
        </linearGradient>
      </defs>
      <path
        d="M8.5 24.5C7.6 24.5 6.9 23.8 6.7 22.9L4.4 11.4C4.2 10.3 5.4 9.5 6.4 10.1L14.2 15.1L20.8 6.4C21.4 5.6 22.6 5.6 23.2 6.4L29.8 15.1L37.6 10.1C38.6 9.5 39.8 10.3 39.6 11.4L37.3 22.9C37.1 23.8 36.4 24.5 35.5 24.5H8.5Z"
        fill={`url(#${gradId})`}
        stroke="#A66709"
        strokeWidth="1.45"
        strokeLinejoin="round"
      />
      <path d="M10.2 21.8H33.8" stroke="#FFF6C9" strokeWidth="1.7" strokeLinecap="round" opacity="0.82" />
      <circle cx="5.2" cy="9.2" r="2.1" fill="#FFE680" stroke="#A66709" strokeWidth="1.2" />
      <circle cx="22" cy="5.1" r="2.5" fill="#FFF2AD" stroke="#A66709" strokeWidth="1.2" />
      <circle cx="38.8" cy="9.2" r="2.1" fill="#FFE680" stroke="#A66709" strokeWidth="1.2" />
      <circle cx="22" cy="17.5" r="2.15" fill="#214F43" />
      <circle cx="21.3" cy="16.9" r="0.65" fill="#9DE3C9" />
    </svg>
  );
}

/** A local, fixed-size brand asset. It never owns input, scrolling or requests. */
export function CommaCompanion({ thinking = false, canCelebrate = true, vip = false, className = "" }: CommaCompanionProps) {
  const t = useUiText();
  const [previousThinking, setPreviousThinking] = useState(thinking);
  const [arrived, setArrived] = useState(false);
  // Adjust only on a prop transition, not every render or initial mount.
  if (previousThinking !== thinking) {
    setPreviousThinking(thinking);
    setArrived(!thinking && canCelebrate);
  }
  useEffect(() => {
    if (!arrived) return;
    const timer = window.setTimeout(() => setArrived(false), 1600);
    return () => window.clearTimeout(timer);
  }, [arrived]);
  const state = thinking ? "thinking" : arrived && canCelebrate ? "ready" : "idle";
  return <span className={`comma-companion ${vip ? "comma-companion--vip" : ""} ${className}`} data-state={state} role="img" aria-label={t("专注作业")}>
    {(["idle", "thinking", "ready"] as const).map(pose => <img key={pose} className={`comma-companion__pose comma-companion__pose--${pose}`} src={`/brand/comma-${pose}.webp`} alt="" aria-hidden="true" width={192} height={192} decoding="async" draggable={false}/>)}
    {vip && <CommaVipCrown size="sm" />}
  </span>;
}
