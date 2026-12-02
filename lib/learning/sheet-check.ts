import { subjects as supportedSubjects, type GradeBand, type Subject } from "./types";

export type SheetCheckStatus = "correct" | "wrong" | "uncertain" | "unanswered";
export type SheetPageQuality = "clear" | "partial" | "blurry";

export interface SheetCheckAnchor {
  /** Normalized horizontal coordinate on the worksheet image (4..96%). */
  x: number;
  /** Normalized vertical coordinate on the worksheet image (4..96%). */
  y: number;
}

export interface SheetCheckItem {
  id: string;
  number: string;
  questionText: string;
  studentAnswer: string;
  status: SheetCheckStatus;
  expectedAnswer: string;
  errorTag?: string;
  reason: string;
  confidence: number;
  requiresDiagram: boolean;
  anchor?: SheetCheckAnchor;
  subject?: Subject;
}

export interface SheetCheckCounts {
  total: number;
  correct: number;
  wrong: number;
  uncertain: number;
  unanswered: number;
}

export interface SheetCheckItemPreview {
  index: number;
  number: string;
  status: SheetCheckStatus;
  studentAnswer: string;
  questionText?: string;
  expectedAnswer?: string;
  errorTag?: string;
  reason?: string;
}

export interface SheetCheckResult {
  summary: string;
  subject: Subject | "mixed";
  gradeBand: GradeBand;
  pageQuality: SheetPageQuality;
  truncated: boolean;
  warning: string;
  counts: SheetCheckCounts;
  items: SheetCheckItem[];
}

const VALID_SUBJECTS = new Set<string>(supportedSubjects);
const VALID_BANDS = new Set<string>(["primary", "junior", "senior"]);
const VALID_STATUSES = new Set<string>(["correct", "wrong", "uncertain", "unanswered"]);
const VALID_QUALITIES = new Set<string>(["clear", "partial", "blurry"]);

const MAX_SHEET_ITEMS = 24;
const MIN_VERDICT_CONFIDENCE = 0.72;
const MIN_DIAGRAM_VERDICT_CONFIDENCE = 0.82;

function trimText(value: unknown, maxLen: number): string {
  if (typeof value !== "string") return "";
  return value.trim().slice(0, maxLen);
}

function clampConfidence(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return 0.5;
  return Math.max(0, Math.min(1, Number(value.toFixed(2))));
}

function parseAnchor(value: unknown): SheetCheckAnchor | undefined {
  if (!value || typeof value !== "object") return undefined;
  let x: number;
  let y: number;
  if (Array.isArray(value) && value.length >= 2) {
    x = Number(value[0]);
    y = Number(value[1]);
  } else {
    const raw = value as Record<string, unknown>;
    x = typeof raw.x === "number" ? raw.x : Number(raw.x);
    y = typeof raw.y === "number" ? raw.y : Number(raw.y);
  }
  if (!Number.isFinite(x) || !Number.isFinite(y) || x < 0 || y < 0) return undefined;
  let normX = x;
  let normY = y;
  // Support 0..1, 0..100 percentage, and 0..1000 VLM grounding coordinates.
  if (x <= 1 && y <= 1) {
    normX = x * 100;
    normY = y * 100;
  } else if (x > 100 || y > 100) {
    if (x > 1000 || y > 1000) return undefined;
    normX = x / 10;
    normY = y / 10;
  }
  if (normX < 2 || normX > 98 || normY < 2 || normY > 98) return undefined;
  return {
    x: Number(Math.max(5, Math.min(95, normX)).toFixed(1)),
    y: Number(Math.max(5, Math.min(95, normY)).toFixed(1)),
  };
}

const METADATA_HEADER_RE = /^(?:姓名|班级|学号|学校|日期|时间|得分|分数|成绩|满分|总分|考号|座位号)[:：\s]*$/;

function isMetadataHeaderEntry(number: string, questionText: string): boolean {
  const num = number.trim();
  const stem = questionText.trim();
  if (METADATA_HEADER_RE.test(num)) return true;
  if (METADATA_HEADER_RE.test(stem)) return true;
  return false;
}

export function computeSheetCounts(items: readonly Pick<SheetCheckItem, "status">[]): SheetCheckCounts {
  const counts: SheetCheckCounts = { total: items.length, correct: 0, wrong: 0, uncertain: 0, unanswered: 0 };
  for (const item of items) {
    if (item.status === "correct") counts.correct += 1;
    else if (item.status === "wrong") counts.wrong += 1;
    else if (item.status === "unanswered") counts.unanswered += 1;
    else counts.uncertain += 1;
  }
  return counts;
}

function normalizeStatus(value: unknown): SheetCheckStatus {
  if (typeof value !== "string") return "uncertain";
  const v = value.trim().toLowerCase();
  if (v === "c" || v === "correct") return "correct";
  if (v === "w" || v === "wrong") return "wrong";
  if (v === "x" || v === "unanswered") return "unanswered";
  if (v === "u" || v === "uncertain") return "uncertain";
  return VALID_STATUSES.has(v) ? (v as SheetCheckStatus) : "uncertain";
}

function unwrapSheetPayload(raw: unknown): Record<string, unknown> | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  let current = raw as Record<string, unknown>;
  for (let depth = 0; depth < 3; depth += 1) {
    if (
      Array.isArray(current.items) ||
      Array.isArray(current.questions) ||
      current.recognized === false ||
      current.ok === false
    ) {
      return current;
    }
    const nested = current.outputSchema ?? current.result ?? current.data ?? current.sheet ?? current.response;
    if (nested && typeof nested === "object" && !Array.isArray(nested)) {
      current = nested as Record<string, unknown>;
    } else {
      break;
    }
  }
  return current;
}

function normalizeRawSheetItem(entry: Record<string, unknown>, fallbackOrdinal: number): SheetCheckItem | null {
  const questionText = trimText(entry.questionText ?? entry.q, 1200);
  if (!questionText) return null;

  const rawNumber = trimText(entry.number ?? entry.n, 24);
  if (isMetadataHeaderEntry(rawNumber, questionText)) return null;
  const number = rawNumber || `第 ${fallbackOrdinal} 题`;
  const studentAnswer = trimText(entry.studentAnswer ?? entry.a, 800);
  const expectedAnswer = trimText(entry.expectedAnswer ?? entry.e, 800);
  let reason = trimText(entry.reason ?? entry.r, 480);
  const rawConf = entry.confidence ?? entry.cf;
  const confidence = clampConfidence(typeof rawConf === "number" ? rawConf : typeof rawConf === "string" ? Number(rawConf) : undefined);
  const rawDiag = entry.requiresDiagram ?? entry.dg;
  const requiresDiagram = rawDiag === true || rawDiag === 1 || rawDiag === "1";

  let status: SheetCheckStatus = normalizeStatus(entry.status ?? entry.s);
  if (!studentAnswer && (status === "correct" || status === "wrong")) {
    status = "unanswered";
    if (!reason) reason = "照片中未看到本题的学生手写作答。";
  } else if (
    (status === "correct" || status === "wrong") &&
    (confidence < MIN_VERDICT_CONFIDENCE || (requiresDiagram && confidence < MIN_DIAGRAM_VERDICT_CONFIDENCE))
  ) {
    status = "uncertain";
    const note = requiresDiagram
      ? "本题依赖原卷配图且整页缩略细节有限，建议对照原卷或单题框拍精讲复核。"
      : "本题手写或题干识别置信度偏低，建议对照原卷人工核对。";
    reason = reason ? `${reason}（${note}）` : note;
  }

  if (!reason) {
    reason = status === "correct"
      ? "作答与题意核验一致。"
      : status === "wrong"
        ? "作答与参考结果不一致，建议点击下方让小逗号一步步讲透。"
        : status === "unanswered"
          ? "暂未检测到手写作答，可直接让小逗号引导思考。"
          : "整页画面中信息不够充分，建议对照原卷核对。";
  }

  const rawSub = entry.subject ?? entry.sub;
  const itemSubject = typeof rawSub === "string" && VALID_SUBJECTS.has(rawSub)
    ? (rawSub as Subject)
    : undefined;
  const rawErrorTag = trimText(entry.errorTag ?? entry.t, 14).replace(/^[#【\[]|[】\]]$/g, "").trim();
  const errorTag = (status === "wrong" || status === "uncertain") && rawErrorTag ? rawErrorTag : undefined;
  const anchor = parseAnchor(entry.anchor ?? entry.xy);

  return {
    id: `item-${fallbackOrdinal}`,
    number,
    questionText,
    studentAnswer,
    status,
    expectedAnswer,
    ...(errorTag ? { errorTag } : {}),
    reason,
    confidence,
    requiresDiagram,
    ...(anchor ? { anchor } : {}),
    ...(itemSubject ? { subject: itemSubject } : {}),
  };
}

/**
 * Strictly validates and normalizes whole-sheet grading output from the vision model.
 * Supports both compact wire keys (n/q/a/s/e/t/r/cf/dg/xy) and full keys.
 * Enforces anti-misjudgment guardrails:
 * - Unwraps accidental outer wrappers (outputSchema/result/data) without failing.
 * - Filters out worksheet header metadata (姓名/班级/学号/得分).
 * - Blank student answer is never graded correct/wrong -> downgraded to "unanswered".
 * - Low confidence (< 0.72, or < 0.82 when diagram-dependent) -> downgraded to "uncertain".
 */
export function parseSheetCheckResult(raw: unknown): SheetCheckResult {
  const value = unwrapSheetPayload(raw);
  if (!value) {
    throw new Error("整页批改结果格式异常，请重试。");
  }
  if (value.recognized === false || value.ok === false) {
    const reason = trimText(value.failureReason ?? value.err, 160);
    throw new Error(
      reason
        ? `未能看清整页题目：${reason}。建议拍半页或 1 个大题区域后重试。`
        : "未在照片中识别到清晰的作业或试卷题目，请拉近镜头、保证光线充足后重拍（建议每次拍半页或 1 个大题区域）。",
    );
  }

  const rawItems = Array.isArray(value.items)
    ? value.items
    : Array.isArray(value.questions)
      ? value.questions
      : [];
  if (rawItems.length === 0) {
    throw new Error("未在照片中识别到可检查的题目，请确认照片清晰且包含完整题干后重拍。");
  }

  const truncatedByCap = rawItems.length > MAX_SHEET_ITEMS;
  const items: SheetCheckItem[] = [];
  for (let index = 0; index < Math.min(rawItems.length, MAX_SHEET_ITEMS); index += 1) {
    const entry = rawItems[index];
    if (!entry || typeof entry !== "object") continue;
    const normalized = normalizeRawSheetItem(entry as Record<string, unknown>, items.length + 1);
    if (normalized) items.push(normalized);
  }

  if (items.length === 0) {
    throw new Error("未在照片中提取到完整题干，请拉近镜头重拍或切换单题拍照。");
  }

  const counts = computeSheetCounts(items);
  const rawSubject = value.subject ?? value.sub;
  const subject: Subject | "mixed" = typeof rawSubject === "string" && VALID_SUBJECTS.has(rawSubject)
    ? (rawSubject as Subject)
    : "mixed";
  const rawBand = value.gradeBand ?? value.gb;
  const gradeBand: GradeBand = typeof rawBand === "string" && VALID_BANDS.has(rawBand)
    ? (rawBand as GradeBand)
    : "primary";
  const rawQuality = value.pageQuality ?? value.q;
  const pageQuality: SheetPageQuality = typeof rawQuality === "string" && VALID_QUALITIES.has(rawQuality)
    ? (rawQuality as SheetPageQuality)
    : "clear";
  const truncated = value.truncated === true || value.tr === true || value.tr === 1 || truncatedByCap;

  const warningParts: string[] = [];
  const rawWarning = trimText(value.warning ?? value.w, 240);
  if (rawWarning) warningParts.push(rawWarning);
  if (truncated) warningParts.push(`单张照片题目较多，本次仅列出前 ${items.length} 题，建议分半页重拍以确保不漏题。`);
  if (pageQuality === "blurry") warningParts.push("当前照片局部偏模糊或反光，标为「待核对」的题目请结合原卷确认。");

  const summary = `本页共核对 ${counts.total} 题：${counts.correct} 题答对，${counts.wrong} 题需订正${counts.uncertain ? `，${counts.uncertain} 题待核对` : ""}${counts.unanswered ? `，${counts.unanswered} 题未作答` : ""}。`;

  return {
    summary,
    subject,
    gradeBand,
    pageQuality,
    truncated,
    warning: warningParts.join(" "),
    counts,
    items,
  };
}

/**
 * Incrementally extracts completed item objects from a growing streaming JSON buffer
 * so the UI can render live per-question grading pulses and a real-time grading tray.
 * Supports both compact keys and legacy full keys with identical conservative guardrails.
 */
export function extractCompletedSheetItemPreviews(rawBuffer: string): SheetCheckItemPreview[] {
  const itemsKeyIdx = rawBuffer.indexOf("\"items\"");
  const questionsKeyIdx = itemsKeyIdx === -1 ? rawBuffer.indexOf("\"questions\"") : -1;
  const keyIdx = itemsKeyIdx !== -1 ? itemsKeyIdx : questionsKeyIdx;
  if (keyIdx === -1) return [];
  const arrayStart = rawBuffer.indexOf("[", keyIdx + 7);
  if (arrayStart === -1) return [];

  const previews: SheetCheckItemPreview[] = [];
  let inString = false;
  let escaped = false;
  let depth = 0;
  let objectStart = -1;

  for (let i = arrayStart + 1; i < rawBuffer.length; i += 1) {
    const ch = rawBuffer[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === "\"") {
        inString = false;
      }
      continue;
    }
    if (ch === "\"") {
      inString = true;
      continue;
    }
    if (ch === "{") {
      if (depth === 0) objectStart = i;
      depth += 1;
      continue;
    }
    if (ch === "}") {
      depth -= 1;
      if (depth === 0 && objectStart !== -1) {
        const slice = rawBuffer.slice(objectStart, i + 1);
        objectStart = -1;
        try {
          const parsed = JSON.parse(slice) as Record<string, unknown>;
          const normalized = normalizeRawSheetItem(parsed, previews.length + 1);
          if (!normalized) continue;
          previews.push({
            index: previews.length,
            number: normalized.number,
            status: normalized.status,
            studentAnswer: normalized.studentAnswer.slice(0, 120),
            questionText: normalized.questionText.slice(0, 140),
            expectedAnswer: normalized.expectedAnswer.slice(0, 120),
            ...(normalized.errorTag ? { errorTag: normalized.errorTag } : {}),
            ...(normalized.status === "wrong" || normalized.status === "uncertain"
              ? { reason: normalized.reason.slice(0, 140) }
              : {}),
          });
          if (previews.length >= MAX_SHEET_ITEMS) break;
        } catch {
          // Ignore malformed chunk; authoritative final parser handles the full response.
        }
      }
      continue;
    }
    if (ch === "]" && depth === 0) {
      break;
    }
  }
  return previews;
}
