/* eslint-disable @next/next/no-img-element */
import { useUiText } from "./ui-language";
import { thinkingPresentation } from "@/lib/learning/thinking-presentation";
import styles from "./first-explanation-pending.module.css";

/** The stream announces a section heading before the model sends its first body token. */
export function hasExplanationBody(text: string): boolean {
  return text.replace(/^\s*#{1,6}(?:[ \t]+[^\n]*)?(?:\n|$)/, "").trim().length > 0;
}

function activeWaitingStep(label: string, hasHeading: boolean): 0 | 1 | 2 {
  if (hasHeading || /讲解起点|准备.*讲|继续讲解|梳理|组织/.test(label)) return 2;
  if (/识别|读题|读懂|理解题目|解析/.test(label)) return 1;
  return 0;
}

/** This occupies the first explanation's reading position, not a separate loading card. */
export function FirstExplanationPending({
  label,
  text = "",
  photoUrl,
  onCancel,
}: {
  label: string;
  text?: string;
  photoUrl?: string;
  onCancel?: () => void;
}) {
  const t = useUiText();
  // The server's real section heading is useful feedback even before model tokens arrive.
  const heading = text.match(/^\s*#{1,6}[ \t]+([^\n]+)/)?.[1].trim();
  const title = heading || thinkingPresentation(label === "正在继续讲解" ? "正在准备讲解" : label).title;
  const stage = activeWaitingStep(label, Boolean(heading));
  const stages = ["已收到题目", "识别题干与笔迹", "准备第一步思路"] as const;

  return <section className={`first-explanation-pending ${styles.reading}`} role="status" aria-live="polite" aria-atomic="true" aria-label={t("小逗号正在思考")}>
    <div className={styles.topRow}>
      <div className={styles.byline}><span className={styles.pulse} aria-hidden="true"/>{t("小逗号正在思考")}</div>
      {onCancel && (
        <button type="button" onClick={onCancel} className={`first-explanation-cancel ${styles.cancelBtn}`}>
          {t("取消并换题")}
        </button>
      )}
    </div>
    {photoUrl && (
      <div className={`first-explanation-photo-preview ${styles.photoCard}`}>
        <div className={styles.photoThumbWrap}>
          <img src={photoUrl} alt={t("已上传的原题照片")} className={styles.photoThumb}/>
          <span className={styles.scanBeam} aria-hidden="true"/>
        </div>
        <div className={styles.stageCol}>
          <p className={styles.stageCaption}>{t("正在对照照片准备引导讲解")}</p>
          <ol className={styles.stageList}>
            {stages.map((item, idx) => (
              <li
                key={item}
                className={idx < stage ? styles.stageDone : idx === stage ? styles.stageActive : styles.stageTodo}
              >
                <span className={styles.stageDot} aria-hidden="true">{idx < stage ? "✓" : idx + 1}</span>
                <span>{t(item)}</span>
              </li>
            ))}
          </ol>
        </div>
      </div>
    )}
    <h3 className={styles.title}>{t(title)}</h3>
    <div className={styles.lines} aria-hidden="true"><span/><span/><span/></div>
  </section>;
}
