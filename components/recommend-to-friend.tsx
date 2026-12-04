"use client";

/* eslint-disable @next/next/no-img-element */
import { useId, useRef, useState, type ReactNode, type RefObject } from "react";
import { useModalBackHistory } from "@/lib/browser/use-modal-back-history";
import { CloseIcon } from "./icons";
import { useUiText } from "./ui-language";
import "./recommend-to-friend.css";

const SHARE_POSTER_URL = `${process.env.NEXT_PUBLIC_BASE_PATH || ""}/brand/sheet-check-share-poster.png`;
const SHARE_URL = "https://fudaozuoye.com/";

export function RecommendToFriend({
  className,
  icon,
  nestedDialogRef,
}: {
  className?: string;
  icon?: ReactNode;
  // The sheet modal handles Back itself when it opens this nested dialog.
  nestedDialogRef?: RefObject<HTMLDialogElement | null>;
}) {
  const t = useUiText();
  const titleId = useId();
  const localDialogRef = useRef<HTMLDialogElement>(null);
  const dialogRef = nestedDialogRef ?? localDialogRef;
  const [shareOpen, setShareOpen] = useState(false);
  const [shareImageFailed, setShareImageFailed] = useState(false);
  const [shareCopyState, setShareCopyState] = useState<"idle" | "copied" | "manual">("idle");

  const open = () => {
    const dialog = dialogRef.current;
    if (!dialog || dialog.open) return;
    setShareImageFailed(false);
    setShareCopyState("idle");
    dialog.showModal();
    setShareOpen(true);
  };

  const close = () => dialogRef.current?.close();

  useModalBackHistory(shareOpen && !nestedDialogRef, "recommend-to-friend", close);

  const copyShareUrl = async () => {
    try {
      await navigator.clipboard.writeText(SHARE_URL);
      setShareCopyState("copied");
    } catch {
      setShareCopyState("manual");
    }
  };

  return (
    <>
      <button type="button" className={className} aria-haspopup="dialog" onClick={open}>
        {icon}
        <span>{t("推荐给朋友")}</span>
      </button>
      <dialog
        ref={dialogRef}
        className="friend-share-dialog"
        aria-labelledby={titleId}
        onClose={() => {
          if (!dialogRef.current?.open) setShareOpen(false);
        }}
        onCancel={(event) => {
          event.preventDefault();
          event.stopPropagation();
          close();
        }}
      >
        <header className="friend-share-header">
          <h2 id={titleId}>{t("推荐给朋友")}</h2>
          <button type="button" className="friend-share-close" onClick={close} aria-label={t("关闭弹窗")}>
            <CloseIcon className="h-5 w-5" />
          </button>
        </header>
        {shareOpen && (
          <>
            {shareImageFailed ? (
              <p className="friend-share-hint" role="status">{t("海报暂时无法显示，可以复制链接。")}</p>
            ) : (
              <>
                <img
                  className="friend-share-poster"
                  src={SHARE_POSTER_URL}
                  alt={t("小逗号整页批改与变式巩固示例海报")}
                  width={1200}
                  height={1560}
                  onError={() => setShareImageFailed(true)}
                />
                <p className="friend-share-hint">{t("在微信里也可以长按图片保存。")}</p>
              </>
            )}
            <div className="friend-share-actions">
              {!shareImageFailed && (
                <a className="friend-share-save" href={SHARE_POSTER_URL} download="小逗号-转发海报.png">
                  {t("保存海报")}
                </a>
              )}
              <button type="button" className="friend-share-copy" onClick={() => void copyShareUrl()}>
                {t("复制分享链接")}
              </button>
            </div>
            {shareCopyState === "copied" && <p className="friend-share-hint" role="status">{t("分享链接已复制，快发送给好友吧！")}</p>}
            {shareCopyState === "manual" && (
              <label className="friend-share-manual">
                {t("请手动复制链接")}
                <input type="url" readOnly value={SHARE_URL} onFocus={(event) => event.currentTarget.select()} />
              </label>
            )}
          </>
        )}
      </dialog>
    </>
  );
}
