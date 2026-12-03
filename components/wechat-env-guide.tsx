"use client";

import { useMemo, useState } from "react";
import { buildWechatShareUrl } from "@/lib/browser/pay-ab";
import { generateQrSvgPath } from "@/lib/browser/qr-svg";
import { useUiText } from "./ui-language";

interface WechatEnvGuideProps {
  open: boolean;
  onClose: () => void;
  onCopyLink?: () => void;
  reason?: string;
}

export function WechatEnvBanner({ onOpenGuide }: { onOpenGuide: () => void }) {
  const t = useUiText();
  return (
    <div className="wechat-env-banner mx-auto mb-2 flex w-full max-w-2xl items-center justify-between gap-2 rounded-2xl border border-emerald-200/80 bg-emerald-50/85 px-3.5 py-2 text-xs text-emerald-950">
      <span className="min-w-0 leading-5">{t("当前为普通浏览器预览，去微信打开可快捷登录并开始解题")}</span>
      <button
        type="button"
        onClick={onOpenGuide}
        className="shrink-0 rounded-xl bg-emerald-700 px-3 py-1.5 text-[11px] font-semibold text-white transition hover:bg-emerald-800 active:scale-95"
      >
        {t("去微信打开")}
      </button>
    </div>
  );
}

export function WechatEnvGuide({ open, onClose, onCopyLink, reason }: WechatEnvGuideProps) {
  const t = useUiText();
  const [copied, setCopied] = useState(false);
  const shareUrl = useMemo(() => (open ? buildWechatShareUrl("pay") : ""), [open]);
  const qr = useMemo(() => {
    if (!shareUrl) return null;
    try {
      return generateQrSvgPath(shareUrl, 2);
    } catch {
      return null;
    }
  }, [shareUrl]);

  if (!open) return null;

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(shareUrl);
      setCopied(true);
      onCopyLink?.();
      window.setTimeout(() => setCopied(false), 2500);
    } catch {
      // Fallback for older browsers without Clipboard API
      const input = document.createElement("textarea");
      input.value = shareUrl;
      input.setAttribute("readonly", "");
      input.style.position = "fixed";
      input.style.opacity = "0";
      document.body.appendChild(input);
      input.select();
      document.execCommand("copy");
      document.body.removeChild(input);
      setCopied(true);
      onCopyLink?.();
      window.setTimeout(() => setCopied(false), 2500);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="wechat-env-guide-title"
      className="fixed inset-0 z-50 flex items-end justify-center bg-stone-950/45 p-3 backdrop-blur-[2px] sm:items-center"
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-md rounded-3xl border border-stone-200 bg-[#fbfaf7] p-5 text-stone-900 shadow-2xl">
        <div className="flex items-start justify-between gap-3">
          <div>
            <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-100 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-800">
              <span className="h-1.5 w-1.5 rounded-full bg-emerald-600" />
              {t("微信专属快捷登录")}
            </span>
            <h2 id="wechat-env-guide-title" className="mt-2 text-lg font-bold tracking-tight text-stone-950">
              {t("请在微信中打开小逗号")}
            </h2>
            <p className="mt-1 text-xs leading-5 text-stone-500">
              {reason ? t(reason) : t("微信内支持一键快捷登录、保存免费体验次数与微信支付，辅导作业和错题本自动同步权益。")}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={t("关闭引导")}
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-stone-400 transition hover:bg-stone-200/70 hover:text-stone-800"
          >
            ×
          </button>
        </div>

        {qr && (
          <div className="mt-4 flex flex-col items-center rounded-2xl border border-stone-200/90 bg-white p-4">
            <svg
              viewBox={`0 0 ${qr.viewBoxSize} ${qr.viewBoxSize}`}
              className="h-44 w-44"
              role="img"
              aria-label={t("微信扫码打开当前页面二维码")}
              shapeRendering="crispEdges"
            >
              <rect width={qr.viewBoxSize} height={qr.viewBoxSize} fill="#ffffff" />
              <path d={qr.path} fill="#1c1917" />
            </svg>
            <p className="mt-2 text-[11px] text-stone-500">{t("电脑端直接微信扫一扫 · 手机端可截图或复制下方链接")}</p>
          </div>
        )}

        <ol className="mt-4 space-y-1.5 rounded-2xl bg-stone-100/80 px-3.5 py-3 text-xs leading-5 text-stone-600">
          <li><strong className="text-stone-900">1.</strong> {t("点击下方「复制当前链接」")}</li>
          <li><strong className="text-stone-900">2.</strong> {t("打开微信，发送给「文件传输助手」或自己")}</li>
          <li><strong className="text-stone-900">3.</strong> {t("在微信内点击链接即可一键登录使用")}</li>
        </ol>

        <div className="mt-4 flex gap-2">
          <button
            type="button"
            onClick={copy}
            className="min-h-11 flex-1 rounded-2xl bg-emerald-700 px-4 text-sm font-semibold text-white transition hover:bg-emerald-800 active:scale-[.98]"
          >
            {copied ? t("已复制链接，去微信粘贴打开") : t("复制当前链接")}
          </button>
          <button
            type="button"
            onClick={onClose}
            className="min-h-11 rounded-2xl border border-stone-200 bg-white px-4 text-xs font-semibold text-stone-600 transition hover:bg-stone-100"
          >
            {t("先逛逛")}
          </button>
        </div>
      </div>
    </div>
  );
}
