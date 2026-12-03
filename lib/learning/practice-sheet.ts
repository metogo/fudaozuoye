import { subjects as supportedSubjects, type GradeBand, type Subject } from "./types";

export type PracticeSheetDifficulty = "same" | "step_up";

export interface PracticeSheetSourceItem {
  id?: string;
  number?: string;
  questionText: string;
  studentAnswer?: string;
  expectedAnswer?: string;
  errorTag?: string;
  reason?: string;
  subject?: Subject | "mixed";
  requiresDiagram?: boolean;
  /** Optional UI-only grading status from SheetCheck so the pre-generation picker can show status badges. */
  status?: "wrong" | "uncertain" | "unanswered" | "correct";
}

export interface PracticeSheetRequestPayload {
  items: PracticeSheetSourceItem[];
  subject?: Subject | "mixed";
  gradeBand?: GradeBand;
  difficulty?: PracticeSheetDifficulty;
  title?: string;
  /** Optional targeted weak knowledge concepts (from Personal Weak Knowledge Map) to emphasize. */
  focusConcepts?: string[];
  /** Optional variation seed so clicking "换一套新题" generates distinct numbers/contexts. */
  variationSeed?: number;
}

export interface PracticeSheetQuestion {
  id: string;
  index: number;
  type: string;
  sourceNumber?: string;
  targetTag: string;
  stem: string;
  answerLines: number;
  hint: string;
  answer: string;
  solution: string;
  boundaryNote?: string;
}

export interface PracticeSheetQuestionPreview {
  index: number;
  type: string;
  sourceNumber?: string;
  targetTag: string;
  stem: string;
  answerLines: number;
}

export interface PracticeSheetDocument {
  title: string;
  subtitle: string;
  subject: Subject | "mixed";
  gradeBand: GradeBand;
  difficulty: PracticeSheetDifficulty;
  estimatedMinutes: number;
  focusTags: string[];
  warning: string;
  createdAt: string;
  questions: PracticeSheetQuestion[];
}

const VALID_SUBJECTS = new Set<string>(supportedSubjects);
const VALID_BANDS = new Set<string>(["primary", "junior", "senior"]);
const MAX_SOURCE_ITEMS = 8;
const MAX_OUTPUT_QUESTIONS = 10;

const SUBJECT_LABELS: Record<string, string> = {
  math: "数学",
  physics: "物理",
  chemistry: "化学",
  biology: "生物",
  chinese: "语文",
  english: "英语",
  history: "历史",
  geography: "地理",
  politics: "道法/政治",
  mixed: "综合",
};

const GRADE_LABELS: Record<GradeBand, string> = {
  primary: "小学",
  junior: "初中",
  senior: "高中",
};

function trimText(value: unknown, maxLen: number): string {
  if (typeof value !== "string") return "";
  return value.trim().slice(0, maxLen);
}

/**
 * Strips any leaked HTML tags (e.g. `</span><span style="color:transparent">72</span>`
 * occasionally hallucinated inside `$ ... $` blanks by LLMs) so KaTeX never renders raw
 * HTML markup as italic math variables or leaks hidden answers into student blanks.
 */
export function sanitizePracticeText(raw: string): string {
  if (!raw) return "";
  let text = raw.replace(/\r\n/g, "\n");
  text = text.replace(/<br\s*\/?>/gi, "\n");
  // Drop hidden/transparent/white spans along with their inner text so answers don't leak into blanks.
  text = text.replace(
    /<span\b[^>]*style\s*=\s*["'][^"']*color\s*:\s*(?:transparent|white|#fff(?:fff)?|rgba?\([^)]*,\s*0(?:\.0+)?\s*\))[^"']*["'][^>]*>[\s\S]*?<\/span>/gi,
    "\\quad\\quad",
  );
  // Replace inline HTML blanks inside parentheses like `(< /span><span ...>)`
  text = text.replace(
    /\(\s*(?:<\/?\s*(?:span|font|div|p|u|b|i|em|strong|mark)\b[^>]*>\s*)+\)/gi,
    "(\\quad\\quad)",
  );
  // Strip any remaining complete HTML tags anywhere (including inside $...$)
  text = text.replace(/<\/?\s*[a-zA-Z][a-zA-Z0-9-]*\b[^>]*>/g, "");
  // Strip truncated/unclosed HTML tag fragments such as `(< /span><span style="color:`
  text = text.replace(/<\/?\s*(?:span|font|div|p|style|script|img|a)\b[^$\n)]*/gi, "");
  // Normalize leftover empty parens inside math like `= ( )` -> `= (\quad\quad)`
  text = text.replace(/=\s*\(\s*\)/g, "= (\\quad\\quad)");
  // Repair unclosed left paren right before `$` after stripping a truncated span (e.g. `= ($` -> `= (\quad\quad)$`)
  text = text.replace(/=\s*\(\s*\$/g, "= (\\quad\\quad)$");
  text = text.replace(/[ \t]{2,}/g, " ");
  return text.trim();
}

function clampLines(value: unknown, fallback = 2): number {
  const num = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.max(1, Math.min(6, Math.round(num)));
}

export function normalizePracticeSheetRequest(raw: unknown): PracticeSheetRequestPayload {
  if (!raw || typeof raw !== "object") {
    throw new Error("请至少选择 1 道错题再生成巩固卷。");
  }
  const obj = raw as Record<string, unknown>;
  const rawItems = Array.isArray(obj.items) ? obj.items : [];
  const items: PracticeSheetSourceItem[] = [];

  for (let i = 0; i < rawItems.length && items.length < MAX_SOURCE_ITEMS; i += 1) {
    const entry = rawItems[i];
    if (!entry || typeof entry !== "object") continue;
    const item = entry as Record<string, unknown>;
    const questionText = trimText(item.questionText ?? item.q, 600);
    if (questionText.length < 2) continue;
    const rawSub = trimText(item.subject, 20).toLowerCase();
    items.push({
      id: trimText(item.id, 64) || `src-${items.length + 1}`,
      number: trimText(item.number, 24) || undefined,
      questionText,
      studentAnswer: trimText(item.studentAnswer ?? item.child, 240) || undefined,
      expectedAnswer: trimText(item.expectedAnswer, 240) || undefined,
      errorTag: trimText(item.errorTag, 32) || undefined,
      reason: trimText(item.reason ?? item.teacher, 280) || undefined,
      subject: VALID_SUBJECTS.has(rawSub) ? (rawSub as Subject) : rawSub === "mixed" ? "mixed" : undefined,
      requiresDiagram: Boolean(item.requiresDiagram),
    });
  }

  if (items.length === 0) {
    throw new Error("未找到有效的错题题干，请先勾选至少 1 道题目。");
  }

  const rawSubject = trimText(obj.subject, 20).toLowerCase();
  const subject: Subject | "mixed" = VALID_SUBJECTS.has(rawSubject)
    ? (rawSubject as Subject)
    : rawSubject === "mixed"
      ? "mixed"
      : (items[0].subject ?? "math");

  const rawBand = trimText(obj.gradeBand, 20).toLowerCase();
  const gradeBand: GradeBand = VALID_BANDS.has(rawBand) ? (rawBand as GradeBand) : "primary";

  const difficulty: PracticeSheetDifficulty = obj.difficulty === "step_up" ? "step_up" : "same";
  const variationSeed = typeof obj.variationSeed === "number" && Number.isFinite(obj.variationSeed)
    ? Math.max(0, Math.min(9999, Math.round(obj.variationSeed)))
    : undefined;
  const focusConcepts = Array.isArray(obj.focusConcepts)
    ? Array.from(
        new Set(
          obj.focusConcepts
            .map((entry) => trimText(entry, 32))
            .filter((entry) => entry.length >= 2),
        ),
      ).slice(0, 4)
    : undefined;

  return {
    items,
    subject,
    gradeBand,
    difficulty,
    title: trimText(obj.title, 60) || undefined,
    ...(focusConcepts && focusConcepts.length > 0 ? { focusConcepts } : {}),
    variationSeed,
  };
}

function unwrapPayload(raw: Record<string, unknown>): Record<string, unknown> {
  if (Array.isArray(raw.questions) || Array.isArray(raw.qs) || Array.isArray(raw.items)) return raw;
  for (const key of ["outputSchema", "result", "data", "sheet", "paper"]) {
    const nested = raw[key];
    if (nested && typeof nested === "object" && !Array.isArray(nested)) {
      const candidate = nested as Record<string, unknown>;
      if (Array.isArray(candidate.questions) || Array.isArray(candidate.qs) || Array.isArray(candidate.items)) {
        return candidate;
      }
    }
  }
  return raw;
}

export function parsePracticeSheetResult(
  rawInput: Record<string, unknown>,
  request: PracticeSheetRequestPayload,
): PracticeSheetDocument {
  const raw = unwrapPayload(rawInput);
  const rawList = Array.isArray(raw.qs)
    ? raw.qs
    : Array.isArray(raw.questions)
      ? raw.questions
      : Array.isArray(raw.items)
        ? raw.items
        : [];

  const questions: PracticeSheetQuestion[] = [];
  for (let i = 0; i < rawList.length && questions.length < MAX_OUTPUT_QUESTIONS; i += 1) {
    const entry = rawList[i];
    if (!entry || typeof entry !== "object") continue;
    const item = entry as Record<string, unknown>;
    const stem = sanitizePracticeText(trimText(item.q ?? item.stem ?? item.question, 900));
    if (stem.length < 2) continue;

    const index = questions.length + 1;
    const sourceFallback = request.items[Math.min(i, request.items.length - 1)];
    const type = sanitizePracticeText(trimText(item.tp ?? item.type, 16)) || "巩固题";
    const sourceNumber = trimText(item.sn ?? item.sourceNumber, 20) || sourceFallback?.number || undefined;
    const targetTag =
      sanitizePracticeText(trimText(item.tg ?? item.targetTag ?? item.errorTag, 24)) ||
      sourceFallback?.errorTag ||
      "同类巩固";
    const answerLines = clampLines(item.ln ?? item.answerLines, type.includes("应用") || type.includes("解答") ? 4 : 2);
    const hint = sanitizePracticeText(trimText(item.h ?? item.hint, 180)) || "先审清题目条件与单位，再分步书写核对。";
    const answer = sanitizePracticeText(trimText(item.a ?? item.answer, 320));
    const solution = sanitizePracticeText(trimText(item.sol ?? item.solution, 600)) || (answer ? `参考答案：${answer}` : "按步骤独立演算并检验结果。");
    const boundaryNote = sanitizePracticeText(trimText(item.bn ?? item.boundaryNote, 180)) || undefined;

    questions.push({
      id: `pq-${index}`,
      index,
      type,
      ...(sourceNumber ? { sourceNumber } : {}),
      targetTag,
      stem,
      answerLines,
      hint,
      answer,
      solution,
      ...(boundaryNote ? { boundaryNote } : {}),
    });
  }

  if (questions.length === 0) {
    throw new Error("本次未能生成有效变式题，请点击重试。");
  }

  const subject = request.subject ?? "math";
  const gradeBand = request.gradeBand ?? "primary";
  const difficulty = request.difficulty ?? "same";
  const subjectName = SUBJECT_LABELS[subject] ?? "全科";
  const gradeName = GRADE_LABELS[gradeBand] ?? "";

  const focusTagSet = new Set<string>();
  if (Array.isArray(request.focusConcepts)) {
    for (const concept of request.focusConcepts) {
      if (concept) focusTagSet.add(concept);
    }
  }
  for (const q of questions) {
    if (q.targetTag && q.targetTag !== "同类巩固") focusTagSet.add(q.targetTag);
  }
  for (const src of request.items) {
    if (src.errorTag) focusTagSet.add(src.errorTag);
  }
  const focusTags = Array.from(focusTagSet).slice(0, 6);

  const defaultTitle =
    request.title ||
    `${gradeName}${subjectName} · ${difficulty === "step_up" ? "进阶提优巩固卷" : "专属错因巩固卷"}`;
  const title = trimText(raw.title ?? raw.t, 48) || defaultTitle;
  const defaultSubtitle = focusTags.length > 0
    ? `专攻 ${focusTags.slice(0, 3).map((tag) => `「${tag}」`).join("")} · 共 ${questions.length} 题`
    : `基于本次 ${request.items.length} 道错题定制变式 · 共 ${questions.length} 题`;
  const subtitle = trimText(raw.subtitle ?? raw.st, 80) || defaultSubtitle;

  const rawMinutes = Number(raw.min ?? raw.estimatedMinutes);
  const estimatedMinutes = Number.isFinite(rawMinutes) && rawMinutes >= 3 && rawMinutes <= 60
    ? Math.round(rawMinutes)
    : Math.max(5, Math.min(30, questions.length * (difficulty === "step_up" ? 4 : 3)));

  const warning = trimText(raw.w ?? raw.warning, 200);

  return {
    title,
    subtitle,
    subject,
    gradeBand,
    difficulty,
    estimatedMinutes,
    focusTags,
    warning,
    createdAt: new Date().toISOString(),
    questions,
  };
}

/**
 * Incrementally extracts completed question objects from a streaming compact JSON buffer
 * so the full-screen drafting sheet can typeset each variant question live as it arrives.
 */
export function extractCompletedPracticeQuestions(streamBuffer: string): PracticeSheetQuestionPreview[] {
  const listMatch = /"(?:qs|questions|items)"\s*:\s*\[/.exec(streamBuffer);
  if (!listMatch) return [];

  const startIndex = listMatch.index + listMatch[0].length;
  const previews: PracticeSheetQuestionPreview[] = [];
  let inString = false;
  let escaped = false;
  let depth = 0;
  let objStart = -1;

  for (let i = startIndex; i < streamBuffer.length; i += 1) {
    const ch = streamBuffer[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
      continue;
    }
    if (ch === "{") {
      if (depth === 0) objStart = i;
      depth += 1;
      continue;
    }
    if (ch === "}") {
      depth -= 1;
      if (depth === 0 && objStart !== -1) {
        const slice = streamBuffer.slice(objStart, i + 1);
        objStart = -1;
        try {
          const item = JSON.parse(slice) as Record<string, unknown>;
          const stem = sanitizePracticeText(trimText(item.q ?? item.stem ?? item.question, 900));
          if (stem.length < 2) continue;
          const type = sanitizePracticeText(trimText(item.tp ?? item.type, 16)) || "巩固题";
          const sourceNumber = trimText(item.sn ?? item.sourceNumber, 20) || undefined;
          const targetTag = sanitizePracticeText(trimText(item.tg ?? item.targetTag ?? item.errorTag, 24)) || "同类巩固";
          const answerLines = clampLines(item.ln ?? item.answerLines, type.includes("应用") ? 4 : 2);
          previews.push({
            index: previews.length + 1,
            type,
            ...(sourceNumber ? { sourceNumber } : {}),
            targetTag,
            stem,
            answerLines,
          });
        } catch {
          // Ignore incomplete or malformed object slices during stream.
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
