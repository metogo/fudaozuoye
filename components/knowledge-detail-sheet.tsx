"use client";

import { useId, type ReactNode } from "react";
import { CloseIcon } from "./icons";
import { useUiText } from "./ui-language";
import { useKnowledgeSheetDrag } from "./use-knowledge-sheet-drag";
import styles from "./problem-knowledge-map.module.css";

export function KnowledgeDetailSheet({
  title,
  onClose,
  children,
  badge,
  breadcrumb,
  tabs,
  footer,
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
  badge?: ReactNode;
  breadcrumb?: { label: string; onBack: () => void } | null;
  tabs?: ReactNode;
  footer?: ReactNode;
}) {
  const t = useUiText();
  const id = useId();
  const { slot, height, expanded, dragging, handleProps } = useKnowledgeSheetDrag();
  return <div ref={slot} className={`knowledge-detail-slot ${styles.detailSlot}`}>
    <section className={`knowledge-detail-sheet ${styles.detail}`} style={{ height }} data-dragging={dragging} data-expanded={expanded} aria-label={t("{title}的知识说明", { title })}>
      <button type="button" className={`knowledge-detail-drag-handle ${styles.detailHandle}`} {...handleProps} aria-label={t(expanded ? "收回知识卡片" : "展开知识卡片")} aria-expanded={expanded} aria-controls={id}>
        <i aria-hidden="true"/><span>{t(expanded ? "下拉收回" : "上拉展开")}</span>
      </button>
      {breadcrumb && (
        <div className={`knowledge-detail-breadcrumb ${styles.detailBreadcrumb}`}>
          <button type="button" onClick={breadcrumb.onBack}>
            <span aria-hidden="true">←</span>
            <span>{t("返回：{title}", { title: breadcrumb.label })}</span>
          </button>
        </div>
      )}
      <header>
        <div className={styles.detailHeadingGroup}>
          <div className={styles.detailEyebrowRow}>
            <span>{t("知识卡片")}</span>
            {badge}
          </div>
          <h2>{title}</h2>
        </div>
        <button type="button" onClick={onClose} aria-label={t("关闭知识卡片")}><CloseIcon/></button>
      </header>
      {tabs && <div className={`knowledge-detail-tabs ${styles.detailTabs}`}>{tabs}</div>}
      <div id={id} className={styles.detailBody}>{children}</div>
      {footer && <div className={`knowledge-detail-footer ${styles.detailFooter}`}>{footer}</div>}
    </section>
  </div>;
}
