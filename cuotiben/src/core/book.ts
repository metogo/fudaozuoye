export interface Attempt {
  id: string;
  answer: string;
  paper: boolean;
  ink?: { strokes: [number, number][][]; autoTypeset?: boolean; proposedText?: string; transcript: string; transcriptNeedsReview?: boolean };
  correct: boolean;
  date: number;
}
export interface Lesson {
  hint: string;
  steps: string[];
  check: string;
  answer?: string;
  provider: string;
  modelId: string;
}
export interface Question {
  id: string;
  date: number;
  q: string;
  child: string;
  teacher: string;
  subject?: string;
  source: string;
  img: string;
  attempts: Attempt[];
  lesson: Lesson;
}
type StoredQuestion = Omit<Question, 'img'> & { img: Blob | string };
type Summary = Pick<Question, 'id' | 'date' | 'q' | 'source' | 'subject'> & {
  isCorrected: boolean;
  mistakeCount: number;
  img?: string;
};
export type CloudSyncState = 'unknown' | 'cloud' | 'local';

export function countMistakes(attempts: Attempt[] = []): number {
  return 1 + attempts.filter(attempt => attempt.correct === false).length;
}
export function corrected(row: { attempts?: Attempt[]; isCorrected?: boolean }): boolean {
  return row.isCorrected ?? row.attempts?.at(-1)?.correct === true;
}

let cloudState: CloudSyncState = 'unknown';
let migrationStarted = false;

export function getCloudSyncState(): CloudSyncState {
  return cloudState;
}

function setCloudSyncState(next: CloudSyncState) {
  if (cloudState === next) return;
  cloudState = next;
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new Event('bookcloudstate'));
  }
}

function resolveCloudItemsBase(): string | null {
  if (typeof window === 'undefined' || typeof location === 'undefined' || typeof fetch !== 'function') {
    return null;
  }
  const hostname = location.hostname || '';
  const sameOriginApi = ['fudaozuoye.com', 'www.fudaozuoye.com'].includes(hostname);
  const envBase = (import.meta as unknown as { env?: Record<string, string | undefined> }).env?.VITE_TUTOR_API_BASE;
  let base = (sameOriginApi ? '/api' : (envBase || '/api')).replace(/\/$/, '');
  if (
    !sameOriginApi &&
    /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?(\/|$)/.test(base) &&
    hostname &&
    hostname !== 'localhost' &&
    hostname !== '127.0.0.1'
  ) {
    base = base.replace(/^http:\/\/(localhost|127\.0\.0\.1)/, `http://${hostname}`);
  }
  return `${base}/notebook/items`;
}

function notifyBookChange() {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new Event('bookchange'));
  }
  bus?.postMessage('refresh');
}

let opening: Promise<IDBDatabase> | undefined;
function database() {
  if (!opening) {
    opening = new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('shiti-family-live', 2);
      request.onupgradeneeded = () => {
        for (const name of ['questions', 'list', 'reviews']) {
          if (!request.result.objectStoreNames.contains(name)) request.result.createObjectStore(name, { keyPath: 'id' });
        }
      };
      request.onerror = () => reject(request.error);
      request.onsuccess = () => {
        const db = request.result;
        db.onversionchange = () => {
          db.close();
          opening = undefined;
        };
        resolve(db);
      };
    }).catch((error) => {
      opening = undefined;
      throw error;
    });
  }
  return opening;
}
function read<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function listLocal(): Promise<Summary[]> {
  const db = await database();
  const tx = db.transaction(['list', 'questions'], 'readwrite');
  const index = tx.objectStore('list');
  const summaries = await read<Summary[]>(index.getAll());
  // Backfill legacy list entries once, using the history in the same transaction.
  const rows = await Promise.all(summaries.map(async row => {
    if (typeof row.mistakeCount === 'number') return row;
    const question = await read<StoredQuestion | undefined>(tx.objectStore('questions').get(row.id));
    const summary = { ...row, mistakeCount: countMistakes(question?.attempts) };
    await read(index.put(summary));
    return summary;
  }));
  return rows.sort((a, b) => b.date - a.date);
}

interface ReviewHistory { id: string; attempts: Attempt[] }
async function getLocal(id: string): Promise<StoredQuestion> {
  const db = await database();
  const tx = db.transaction(['questions', 'list', 'reviews']);
  const [question, summary, history] = await Promise.all([
    read<StoredQuestion | undefined>(tx.objectStore('questions').get(id)),
    read<Summary | undefined>(tx.objectStore('list').get(id)),
    read<ReviewHistory | undefined>(tx.objectStore('reviews').get(id)),
  ]);
  if (!question || !summary) throw Error('这道题已移除，请返回错题本。');
  return { ...question, subject: summary.subject, attempts: history?.attempts ?? question.attempts ?? [] };
}

async function updateLocal<T>(stores: string[], action: (tx: IDBTransaction) => Promise<T>, notify = true): Promise<T> {
  const db = await database();
  const tx = db.transaction(stores, 'readwrite');
  const committed = new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error || Error('本地写入中断，请重试。'));
  });
  const work = action(tx).catch(error => {
    try {
      tx.abort();
    } catch (abortError) {
      if (!(abortError instanceof DOMException && abortError.name === 'InvalidStateError')) throw abortError;
    }
    throw error;
  });
  try {
    const [result] = await Promise.all([work, committed]);
    if (notify) notifyBookChange();
    return result;
  } catch (error) {
    if (error instanceof DOMException && error.name === 'QuotaExceededError')
      throw Error('浏览器存储空间不足。请先释放设备空间，再回来重试，之前收好的题仍在。');
    throw error;
  }
}

const bus = typeof window === 'undefined' || !window.BroadcastChannel ? null : new BroadcastChannel('shiti-book');
if (bus) bus.onmessage = () => window.dispatchEvent(new Event('bookchange'));

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '');
    reader.onerror = () => reject(reader.error || new Error('read failed'));
    reader.readAsDataURL(blob);
  });
}

async function mirrorCloudQuestionLocally(item: Question): Promise<void> {
  if (typeof indexedDB === 'undefined') return;
  try {
    await updateLocal(['questions', 'list', 'reviews'], async tx => {
      await Promise.all([
        read(tx.objectStore('questions').put({ ...item, img: item.img || '' })),
        read(tx.objectStore('list').put({
          id: item.id,
          date: item.date,
          q: Array.from(item.q).slice(0, 180).join(''),
          source: item.source,
          subject: item.subject,
          isCorrected: corrected(item),
          mistakeCount: countMistakes(item.attempts),
          img: item.img || '',
        })),
        read(tx.objectStore('reviews').put({ id: item.id, attempts: item.attempts ?? [] })),
      ]);
    }, false);
  } catch {
    // Local mirror is best-effort when cloud is authoritative.
  }
}

async function mirrorCloudSummariesLocally(items: Summary[]): Promise<void> {
  if (typeof indexedDB === 'undefined') return;
  try {
    await updateLocal(['list'], async tx => {
      const store = tx.objectStore('list');
      for (const item of items) {
        await read(store.put(item));
      }
    }, false);
  } catch {
    // Ignore local mirror failures when cloud is authoritative.
  }
}

async function migrateLocalItemsToCloud(base: string, cloudItems: Summary[]): Promise<void> {
  if (migrationStarted || typeof indexedDB === 'undefined') return;
  migrationStarted = true;
  try {
    const localSummaries = await listLocal();
    const cloudIds = new Set(cloudItems.map(item => item.id));
    const missing = localSummaries.filter(item => !cloudIds.has(item.id)).slice(0, 20);
    if (missing.length === 0) return;

    const payloads: Question[] = [];
    for (const summary of missing) {
      try {
        const full = await getLocal(summary.id);
        let img = '';
        if (typeof full.img === 'string') {
          img = full.img;
        } else if (full.img instanceof Blob) {
          img = await blobToDataUrl(full.img);
        }
        if (!full.lesson?.hint || !full.lesson?.steps?.length || !full.lesson?.check) continue;
        payloads.push({
          ...full,
          img,
          attempts: full.attempts ?? [],
        });
      } catch {
        // Skip unreadable local records.
      }
    }
    if (payloads.length === 0) return;

    let migratedAny = false;
    for (const payload of payloads) {
      try {
        const res = await fetch(base, {
          method: 'POST',
          credentials: 'include',
          headers: { 'Content-Type': 'application/json' },
          signal: AbortSignal.timeout(20_000),
          body: JSON.stringify({ items: [payload], mode: 'migrate' }),
        });
        if (!res.ok) continue;
        const data = (await res.json().catch(() => null)) as { ok?: boolean; items?: Question[] } | null;
        if (data?.ok && Array.isArray(data.items) && data.items.length > 0) {
          for (const synced of data.items) {
            await mirrorCloudQuestionLocally(synced);
          }
          migratedAny = true;
        }
      } catch {
        // Isolate per-item migration failures so other items still sync.
      }
    }
    if (migratedAny) {
      notifyBookChange();
    }
  } catch {
    // Non-fatal: will retry next session if needed.
  }
}

export async function list(): Promise<Summary[]> {
  const base = resolveCloudItemsBase();
  if (base) {
    try {
      const res = await fetch(`${base}?_t=${Date.now()}`, {
        method: 'GET',
        credentials: 'include',
        cache: 'no-store',
        signal: AbortSignal.timeout(8_000),
      });
      if (res.ok) {
        const data = (await res.json().catch(() => null)) as { ok?: boolean; items?: Summary[] } | null;
        if (data?.ok && Array.isArray(data.items)) {
          setCloudSyncState('cloud');
          void mirrorCloudSummariesLocally(data.items);
          void migrateLocalItemsToCloud(base, data.items);
          return data.items.sort((a, b) => b.date - a.date);
        }
      } else if (res.status === 401) {
        setCloudSyncState('local');
      }
    } catch {
      // Offline or transient timeout: gracefully fall back to local IndexedDB cache.
    }
  }
  return listLocal();
}

export async function get(id: string): Promise<StoredQuestion> {
  const base = resolveCloudItemsBase();
  if (base && cloudState !== 'local') {
    try {
      const res = await fetch(`${base}/detail?id=${encodeURIComponent(id)}&_t=${Date.now()}`, {
        method: 'GET',
        credentials: 'include',
        cache: 'no-store',
        signal: AbortSignal.timeout(8_000),
      });
      if (res.ok) {
        const data = (await res.json().catch(() => null)) as { ok?: boolean; item?: Question } | null;
        if (data?.ok && data.item) {
          setCloudSyncState('cloud');
          void mirrorCloudQuestionLocally(data.item);
          return data.item;
        }
      } else if (res.status === 404) {
        setCloudSyncState('cloud');
        throw Error('这道题已移除，请返回错题本。');
      } else if (res.status === 401) {
        setCloudSyncState('local');
      }
    } catch (error) {
      if (error instanceof Error && error.message.includes('已移除')) throw error;
      // Offline or transient timeout: fall back to local mirror.
    }
  }
  return getLocal(id);
}

export function saveQuestion(q: Question) {
  if (
    !q.lesson?.modelId ||
    !['doubao', 'requesty'].includes(q.lesson.provider) ||
    !q.lesson.hint?.trim() ||
    !q.lesson.steps?.length ||
    !q.lesson.check?.trim()
  )
    throw Error('请先取得真实模型的完整解析。');
  return storeQuestion(q);
}

async function storeQuestionLocal(q: Question) {
  let photo: Blob | string = q.img;
  if (photo) {
    if (/^https?:\/\//i.test(photo)) {
      // Keep cloud COS URL string directly without downloading binary bytes.
    } else if (/^data:image\/(?:jpeg|png|webp);base64,/i.test(photo)) {
      photo = await (await fetch(photo)).blob();
    } else {
      throw Error('本题选区格式无效，请重新圈题。');
    }
  }
  await updateLocal(['questions', 'list'], async tx => {
    const questions = tx.objectStore('questions');
    if (await read(questions.getKey(q.id)) !== undefined) return;
    await Promise.all([
      read(questions.add({ ...q, img: photo })),
      read(tx.objectStore('list').add({
        id: q.id,
        date: q.date,
        q: Array.from(q.q).slice(0, 180).join(''),
        source: q.source,
        subject: q.subject,
        isCorrected: corrected(q),
        mistakeCount: countMistakes(q.attempts),
        ...(typeof photo === 'string' && photo ? { img: photo } : {}),
      })),
    ]);
  });
}

async function storeQuestion(q: Question) {
  if (q.img && !/^https?:\/\//i.test(q.img) && !/^data:image\/(?:jpeg|png|webp);base64,/i.test(q.img)) {
    throw Error('本题选区格式无效，请重新圈题。');
  }
  const base = resolveCloudItemsBase();
  if (base && cloudState !== 'local') {
    const res = await fetch(base, {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      signal: AbortSignal.timeout(20_000),
      body: JSON.stringify({ item: q }),
    }).catch(() => null);

    if (res) {
      if (res.ok) {
        const data = (await res.json().catch(() => null)) as { ok?: boolean; items?: Question[] } | null;
        if (data?.ok) {
          setCloudSyncState('cloud');
          const saved = data.items?.[0] ?? q;
          await mirrorCloudQuestionLocally(saved);
          notifyBookChange();
          return;
        }
      } else if (res.status === 401) {
        setCloudSyncState('local');
      } else {
        const err = (await res.json().catch(() => null)) as { error?: { message?: string } } | null;
        throw Error(err?.error?.message || '云端保存失败，请稍后重试，原稿已保留。');
      }
    } else if (cloudState === 'cloud') {
      throw Error('网络连接失败，暂未保存到云端错题本，请稍后重试。');
    }
  }
  await storeQuestionLocal(q);
}

async function requireSummary(tx: IDBTransaction, id: string): Promise<Summary> {
  const row = await read<Summary | undefined>(tx.objectStore('list').get(id));
  if (!row) throw Error('这道题已移除，请返回错题本。');
  return row;
}

async function saveAttemptLocal(id: string, attempt: Attempt, notify = true) {
  return updateLocal(['questions', 'reviews', 'list'], async tx => {
    const reviews = tx.objectStore('reviews');
    const [summary, history] = await Promise.all([
      requireSummary(tx, id), read<ReviewHistory | undefined>(reviews.get(id)),
    ]);
    const attempts = history?.attempts ?? (await read<StoredQuestion>(tx.objectStore('questions').get(id)))?.attempts ?? [];
    if (attempts.some(a => a.id === attempt.id)) return { attempts, subject: summary.subject };
    const next = [...attempts, attempt];
    await Promise.all([
      read(reviews.put({ id, attempts: next })),
      read(tx.objectStore('list').put({ ...summary, isCorrected: attempt.correct, mistakeCount: countMistakes(next) })),
    ]);
    return { attempts: next, subject: summary.subject };
  }, notify);
}

export async function saveAttempt(id: string, attempt: Attempt) {
  const base = resolveCloudItemsBase();
  if (base && cloudState !== 'local') {
    const res = await fetch(`${base}/attempt`, {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      signal: AbortSignal.timeout(10_000),
      body: JSON.stringify({ id, attempt }),
    }).catch(() => null);
    if (res) {
      if (res.ok) {
        const data = (await res.json().catch(() => null)) as { ok?: boolean; attempts?: Attempt[]; subject?: string } | null;
        if (data?.ok && Array.isArray(data.attempts)) {
          setCloudSyncState('cloud');
          await saveAttemptLocal(id, attempt, false).catch(() => {});
          notifyBookChange();
          return { attempts: data.attempts, subject: data.subject };
        }
      } else if (res.status === 401) {
        setCloudSyncState('local');
      } else {
        const err = (await res.json().catch(() => null)) as { error?: { message?: string } } | null;
        throw Error(err?.error?.message || '云端保存订正记录失败，请重试。');
      }
    } else if (cloudState === 'cloud') {
      throw Error('网络连接失败，订正记录暂未同步，请重试。');
    }
  }
  return saveAttemptLocal(id, attempt, true);
}

async function removeLocal(id: string, notify = true) {
  return updateLocal(['questions', 'reviews', 'list'], async tx => {
    await Promise.all(Array.from(tx.objectStoreNames, name => read(tx.objectStore(name).delete(id))));
  }, notify);
}

export async function remove(id: string) {
  const base = resolveCloudItemsBase();
  if (base && cloudState !== 'local') {
    const res = await fetch(`${base}/delete`, {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      signal: AbortSignal.timeout(10_000),
      body: JSON.stringify({ id }),
    }).catch(() => null);
    if (res) {
      if (res.ok) {
        setCloudSyncState('cloud');
        await removeLocal(id, false).catch(() => {});
        notifyBookChange();
        return;
      } else if (res.status === 401) {
        setCloudSyncState('local');
      } else {
        const err = (await res.json().catch(() => null)) as { error?: { message?: string } } | null;
        throw Error(err?.error?.message || '云端移除失败，请重试。');
      }
    } else if (cloudState === 'cloud') {
      throw Error('网络连接失败，暂未从云端移除，请重试。');
    }
  }
  await removeLocal(id, true);
}

async function changeSubjectLocal(id: string, subject: string, notify = true) {
  return updateLocal(['list'], async tx => {
    const row = await requireSummary(tx, id);
    await read(tx.objectStore('list').put({ ...row, subject }));
  }, notify);
}

export async function changeSubject(id: string, subject: string) {
  const base = resolveCloudItemsBase();
  if (base && cloudState !== 'local') {
    const res = await fetch(`${base}/subject`, {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      signal: AbortSignal.timeout(10_000),
      body: JSON.stringify({ id, subject }),
    }).catch(() => null);
    if (res) {
      if (res.ok) {
        setCloudSyncState('cloud');
        await changeSubjectLocal(id, subject, false).catch(() => {});
        notifyBookChange();
        return;
      } else if (res.status === 401) {
        setCloudSyncState('local');
      } else {
        const err = (await res.json().catch(() => null)) as { error?: { message?: string } } | null;
        throw Error(err?.error?.message || '云端更新学科失败，请重试。');
      }
    } else if (cloudState === 'cloud') {
      throw Error('网络连接失败，学科更新暂未同步，请重试。');
    }
  }
  await changeSubjectLocal(id, subject, true);
}
