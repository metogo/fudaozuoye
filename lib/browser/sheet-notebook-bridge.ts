import type { SheetCheckItem, SheetCheckResult, SheetCheckStatus } from "@/lib/learning/sheet-check";
import type { PracticeSheetSourceItem } from "@/lib/learning/practice-sheet";
import type { Subject } from "@/lib/learning/types";
import { learningApiUrl } from "@/lib/learning/api-url";

export interface SheetCheckSessionState {
  file: File;
  previewUrl: string;
  result: SheetCheckResult;
  modelId: string;
  /** Public COS download URL of the uploaded worksheet photo (if archived). */
  sheetImageUrl?: string | null;
  /** Item IDs the parent/child has already opened for tutoring in this session. */
  tutoredItemIds: string[];
  /** Item IDs the parent manually marked as actually correct (override AI). */
  overriddenCorrectIds: string[];
  /** Item IDs already saved into /cuotiben/ IndexedDB. */
  savedNotebookIds: string[];
  /** Currently active item being tutored in the lesson view (if any). */
  activeItemId: string | null;
  /** Optional 1-question complimentary follow-up token minted by /learning/sheet-check. */
  followupToken: string | null;
  /** Whether the complimentary follow-up pass has already been used. */
  followupUsed: boolean;
}

const SUBJECT_TO_NOTEBOOK: Record<string, string> = {
  math: "数学",
  physics: "物理",
  chemistry: "化学",
  biology: "生物",
  chinese: "语文",
  english: "英语",
  history: "历史",
  geography: "地理",
  politics: "政治",
  mixed: "综合",
};

export function getEffectiveSheetStatus(
  item: Pick<SheetCheckItem, "id" | "status">,
  overriddenCorrectIds: readonly string[],
): SheetCheckStatus {
  if (overriddenCorrectIds.includes(item.id)) return "correct";
  return item.status;
}

export function computeEffectiveSheetCounts(
  items: readonly SheetCheckItem[],
  overriddenCorrectIds: readonly string[],
) {
  let correct = 0;
  let wrong = 0;
  let uncertain = 0;
  let unanswered = 0;
  for (const item of items) {
    const status = getEffectiveSheetStatus(item, overriddenCorrectIds);
    if (status === "correct") correct += 1;
    else if (status === "wrong") wrong += 1;
    else if (status === "unanswered") unanswered += 1;
    else uncertain += 1;
  }
  return { total: items.length, correct, wrong, uncertain, unanswered };
}

export function getSheetFocusItems(
  items: readonly SheetCheckItem[],
  overriddenCorrectIds: readonly string[],
): SheetCheckItem[] {
  const wrong: SheetCheckItem[] = [];
  const uncertain: SheetCheckItem[] = [];
  const unanswered: SheetCheckItem[] = [];
  for (const item of items) {
    const status = getEffectiveSheetStatus(item, overriddenCorrectIds);
    if (status === "wrong") wrong.push(item);
    else if (status === "uncertain") uncertain.push(item);
    else if (status === "unanswered") unanswered.push(item);
  }
  return [...wrong, ...uncertain, ...unanswered];
}

export function getNextUntutoredSheetItem(session: SheetCheckSessionState): SheetCheckItem | null {
  const focus = getSheetFocusItems(session.result.items, session.overriddenCorrectIds);
  const done = new Set(session.tutoredItemIds);
  if (session.activeItemId) done.add(session.activeItemId);
  return focus.find((item) => !done.has(item.id)) ?? null;
}

function stableNotebookId(item: SheetCheckItem): string {
  const raw = `${item.number}|${item.questionText.trim()}|${item.studentAnswer.trim()}`;
  let h1 = 0x811c9dc5;
  let h2 = 0x1000193;
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ (ch + i), 0x85ebca6b) >>> 0;
  }
  return `sheet-${h1.toString(16).padStart(8, "0")}${h2.toString(16).padStart(8, "0")}`;
}

function openNotebookDb(): Promise<IDBDatabase> {
  if (typeof indexedDB === "undefined") {
    return Promise.reject(new Error("当前浏览器暂不支持本地错题本存储。"));
  }
  return new Promise((resolve, reject) => {
    const request = indexedDB.open("shiti-family-live", 2);
    request.onupgradeneeded = () => {
      for (const name of ["questions", "list", "reviews"]) {
        if (!request.result.objectStoreNames.contains(name)) {
          request.result.createObjectStore(name, { keyPath: "id" });
        }
      }
    };
    request.onerror = () => reject(request.error ?? new Error("无法打开本地错题本数据库。"));
    request.onsuccess = () => resolve(request.result);
  });
}

function idbRead<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

/**
 * Batch-saves selected whole-sheet mistake items directly into /cuotiben/'s local IndexedDB
 * (`shiti-family-live`), deduplicating by question content so repeated taps stay idempotent.
 */
export async function saveSheetItemsToNotebook(
  items: readonly SheetCheckItem[],
  meta: { subject: string; modelId?: string; sheetImageUrl?: string | null },
): Promise<{ savedIds: string[]; addedCount: number; alreadySavedCount: number; syncedToCloud?: boolean }> {
  if (items.length === 0) return { savedIds: [], addedCount: 0, alreadySavedCount: 0 };
  const now = Date.now();
  const defaultSubject = SUBJECT_TO_NOTEBOOK[meta.subject] ?? "综合";
  const modelId = meta.modelId?.trim() || "doubao-sheet-check";
  const cosImageUrl = typeof meta.sheetImageUrl === "string" && /^https?:\/\//i.test(meta.sheetImageUrl.trim())
    ? meta.sheetImageUrl.trim()
    : "";

  const normalizedPayloads = items.map((item, idx) => {
    const recordId = stableNotebookId(item);
    const subjectLabel = item.subject ? (SUBJECT_TO_NOTEBOOK[item.subject] ?? defaultSubject) : defaultSubject;
    const hint = item.errorTag
      ? `易错点：${item.errorTag}`
      : "先对照题目条件，检查每一步的演算与单位。";
    const steps = [
      item.reason || "先重新审清题干与已知条件。",
      item.expectedAnswer ? `参考核对结果：${item.expectedAnswer}` : "结合原卷遮住答案独立再算一遍。",
    ];
    const check = item.expectedAnswer || "独立重算一遍并核对符号、进位与单位。";
    const date = now + idx;
    return {
      sourceItemId: item.id,
      record: {
        id: recordId,
        date,
        q: item.questionText,
        child: item.studentAnswer || "未作答",
        teacher: [item.errorTag ? `【${item.errorTag}】` : "", item.reason].filter(Boolean).join(" "),
        subject: subjectLabel,
        source: "整页批改",
        img: cosImageUrl,
        attempts: [],
        lesson: {
          hint,
          steps,
          check,
          provider: "doubao",
          modelId,
        },
      },
    };
  });

  // 1. Persist directly to cloud database (+ COS public URL) when authenticated.
  let syncedToCloud = false;
  if (typeof fetch === "function") {
    try {
      const res = await fetch(learningApiUrl("/notebook/items"), {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        signal: AbortSignal.timeout(12_000),
        body: JSON.stringify({
          items: normalizedPayloads.map((p) => p.record),
          mode: "upsert",
        }),
      });
      if (res.ok) syncedToCloud = true;
    } catch {
      // Fault-isolated: continue writing to local mirror if offline/guest.
    }
  }

  // 2. Mirror into local IndexedDB (or primary store when guest/offline).
  let addedCount = 0;
  let alreadySavedCount = 0;
  const savedIds: string[] = [];

  if (typeof indexedDB !== "undefined") {
    const db = await openNotebookDb();
    try {
      const tx = db.transaction(["questions", "list"], "readwrite");
      const committed = new Promise<void>((resolve, reject) => {
        tx.oncomplete = () => resolve();
        tx.onabort = () => reject(tx.error ?? new Error("错题本写入中断，请重试。"));
      });
      const questionsStore = tx.objectStore("questions");
      const listStore = tx.objectStore("list");

      for (const entry of normalizedPayloads) {
        const { sourceItemId, record } = entry;
        const existing = await idbRead(questionsStore.getKey(record.id));
        savedIds.push(sourceItemId);
        if (existing !== undefined) {
          alreadySavedCount += 1;
          continue;
        }
        await Promise.all([
          idbRead(questionsStore.add(record)),
          idbRead(
            listStore.add({
              id: record.id,
              date: record.date,
              q: Array.from(record.q).slice(0, 180).join(""),
              source: record.source,
              subject: record.subject,
              isCorrected: false,
              mistakeCount: 1,
              ...(record.img ? { img: record.img } : {}),
            }),
          ),
        ]);
        addedCount += 1;
      }

      await committed;
    } finally {
      db.close();
    }
  } else if (syncedToCloud) {
    for (const entry of normalizedPayloads) savedIds.push(entry.sourceItemId);
    addedCount = normalizedPayloads.length;
  } else {
    throw new Error("当前浏览器暂不支持本地错题本存储。");
  }

  if (typeof window !== "undefined") {
    window.dispatchEvent(new Event("bookchange"));
    if ("BroadcastChannel" in window) {
      try {
        const ch = new BroadcastChannel("shiti-book");
        ch.postMessage("refresh");
        ch.close();
      } catch {
        // Ignore BroadcastChannel errors in restricted WebViews.
      }
    }
  }
  return { savedIds, addedCount, alreadySavedCount, syncedToCloud };
}

const NOTEBOOK_TO_SUBJECT: Record<string, Subject | "mixed"> = {
  数学: "math",
  物理: "physics",
  化学: "chemistry",
  生物: "biology",
  语文: "chinese",
  英语: "english",
  历史: "history",
  地理: "geography",
  政治: "politics",
  道法: "politics",
  综合: "mixed",
};

/**
 * Reads up to 8 mistake items from /cuotiben/'s local IndexedDB (`shiti-family-live`)
 * for generating a printable variant practice sheet. Strictly read-only, bounded timeout,
 * and fault-isolated.
 */
export async function readNotebookPracticeItems(
  maxItems = 8,
  timeoutMs = 2500,
  pickedIds?: readonly string[],
): Promise<PracticeSheetSourceItem[]> {
  // 1. Try cloud notebook items first when signed in so practice sheets work across devices.
  if (typeof fetch === "function") {
    try {
      const params = new URLSearchParams({ full: "1" });
      if (pickedIds && pickedIds.length > 0) params.set("ids", pickedIds.join(","));
      const res = await fetch(`${learningApiUrl("/notebook/items")}?${params.toString()}`, {
        method: "GET",
        credentials: "include",
        cache: "no-store",
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (res.ok) {
        const data = (await res.json().catch(() => null)) as {
          ok?: boolean;
          items?: Array<{
            id: string;
            date?: number;
            q?: string;
            child?: string;
            teacher?: string;
            subject?: string;
            attempts?: Array<{ correct?: boolean }>;
          }>;
        } | null;
        if (data?.ok && Array.isArray(data.items) && data.items.length > 0) {
          const itemMap = new Map(data.items.map((row) => [row.id, row]));
          const ordered =
            pickedIds && pickedIds.length > 0
              ? pickedIds
                  .map((id) => itemMap.get(id))
                  .filter((row): row is NonNullable<typeof row> => Boolean(row))
              : [...data.items].sort((a, b) => {
                  const aDone = a.attempts?.at(-1)?.correct === true ? 1 : 0;
                  const bDone = b.attempts?.at(-1)?.correct === true ? 1 : 0;
                  if (aDone !== bDone) return aDone - bDone;
                  return (b.date ?? 0) - (a.date ?? 0);
                });
          const out: PracticeSheetSourceItem[] = [];
          for (const row of ordered) {
            if (out.length >= maxItems) break;
            const stem = (row.q || "").trim();
            if (stem.length < 2) continue;
            const teacher = (row.teacher || "").trim();
            const tagMatch = /【([^】]{2,14})】/.exec(teacher);
            const subLabel = row.subject || "";
            out.push({
              id: row.id,
              questionText: stem,
              studentAnswer: (row.child || "").trim() || undefined,
              errorTag: tagMatch?.[1] || undefined,
              reason: teacher || undefined,
              subject: NOTEBOOK_TO_SUBJECT[subLabel] ?? "math",
            });
          }
          if (out.length > 0) return out;
        }
      }
    } catch {
      // Fall back cleanly to local IndexedDB.
    }
  }

  if (typeof indexedDB === "undefined") return [];
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const work = (async () => {
      const db = await openNotebookDb();
      try {
        if (!db.objectStoreNames.contains("list")) return [];
        const tx = db.transaction(["list", "questions"], "readonly");
        const listRows = await idbRead<
          Array<{ id: string; date?: number; q?: string; subject?: string; isCorrected?: boolean }>
        >(tx.objectStore("list").getAll());
        const detailRows = db.objectStoreNames.contains("questions")
          ? await idbRead<
              Array<{ id: string; q?: string; child?: string; teacher?: string; subject?: string }>
            >(tx.objectStore("questions").getAll())
          : [];
        const listMap = new Map(listRows.map((row) => [row.id, row]));
        const detailMap = new Map(detailRows.map((row) => [row.id, row]));

        const orderedRows =
          pickedIds && pickedIds.length > 0
            ? pickedIds
                .map((id) => listMap.get(id))
                .filter((row): row is NonNullable<typeof row> => Boolean(row))
            : [...listRows].sort((a, b) => {
                const aDone = a.isCorrected ? 1 : 0;
                const bDone = b.isCorrected ? 1 : 0;
                if (aDone !== bDone) return aDone - bDone;
                return (b.date ?? 0) - (a.date ?? 0);
              });

        const result: PracticeSheetSourceItem[] = [];
        for (const row of orderedRows) {
          if (result.length >= maxItems) break;
          const detail = detailMap.get(row.id);
          const stem = (detail?.q || row.q || "").trim();
          if (stem.length < 2) continue;
          const teacher = (detail?.teacher || "").trim();
          const tagMatch = /【([^】]{2,14})】/.exec(teacher);
          const subLabel = detail?.subject || row.subject || "";
          result.push({
            id: row.id,
            questionText: stem,
            studentAnswer: (detail?.child || "").trim() || undefined,
            errorTag: tagMatch?.[1] || undefined,
            reason: teacher || undefined,
            subject: NOTEBOOK_TO_SUBJECT[subLabel] ?? "math",
          });
        }
        return result;
      } finally {
        db.close();
      }
    })();
    const timeout = new Promise<PracticeSheetSourceItem[]>((resolve) => {
      timer = setTimeout(() => resolve([]), timeoutMs);
    });
    return await Promise.race([work, timeout]);
  } catch {
    return [];
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}
