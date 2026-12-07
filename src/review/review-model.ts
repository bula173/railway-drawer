/**
 * @file review-model.ts
 * @brief Comments and review statuses of a diagram (the V&V review record), pure data.
 *
 * A thread is pinned to a cell (`target.cellId`) or to a point of a page (`target.x/y`), always on
 * a drawing page (`target.pageId` = the page's `<diagram id>`). It has comments (author, ISO time,
 * plain/Markdown text) and a status open/resolved (who resolved it, when). A review status
 * ("to review / accepted / rejected / needs change") belongs to an object (`cellId`) or to a whole
 * page (no `cellId`) and keeps its history (who, when, note); the current status is the last entry.
 *
 * The data is stored in the file as JSON on the main page's `<diagram rdReview="…">`
 * (project-section.ts), so it travels with the .drawio file (GitLab, SharePoint, links) and draw.io
 * keeps it. Everything read from a file or the cache goes through `sanitizeReview` (caps, unique
 * ids, valid statuses / times, XML-invalid characters dropped). Every change is a new value
 * (the functions below never mutate their input), so an edit can be undone by swapping values
 * (review-edit.ts).
 */

export type ReviewStatus = 'toReview' | 'accepted' | 'rejected' | 'needsChange';
export type ThreadStatus = 'open' | 'resolved';

export const REVIEW_STATUSES: readonly ReviewStatus[] = ['toReview', 'accepted', 'rejected', 'needsChange'];

export const REVIEW_STATUS_LABELS: Readonly<Record<ReviewStatus, string>> = {
  toReview: 'To review',
  accepted: 'Accepted',
  rejected: 'Rejected',
  needsChange: 'Needs change',
};

/** Where a thread / status belongs: a page (`pageId`), one of its cells, or a point on it. */
export interface ReviewTarget {
  pageId: string;
  cellId?: string;
  x?: number;
  y?: number;
}

export interface ReviewComment {
  id: string;
  author: string;
  /** ISO 8601 time. */
  at: string;
  /** Plain text or Markdown (rendered sanitized). */
  text: string;
}

export interface ReviewThread {
  id: string;
  target: ReviewTarget;
  status: ThreadStatus;
  comments: ReviewComment[];
  resolvedBy?: string;
  resolvedAt?: string;
}

export interface ReviewStatusEntry {
  status: ReviewStatus;
  by: string;
  at: string;
  note: string;
}

export interface ReviewRecord {
  target: { pageId: string; cellId?: string };
  /** Oldest first; the last entry is the current status. */
  history: ReviewStatusEntry[];
}

export interface ReviewData {
  threads: ReviewThread[];
  statuses: ReviewRecord[];
}

export const REVIEW_FORMAT_VERSION = 1;

export const REVIEW_LIMITS = {
  threads: 5000,
  commentsPerThread: 500,
  statuses: 5000,
  historyPerStatus: 200,
  text: 10_000,
  note: 2000,
  author: 200,
  id: 100,
} as const;

export function emptyReview(): ReviewData {
  return { threads: [], statuses: [] };
}

export function isEmptyReview(data: ReviewData): boolean {
  return data.threads.length === 0 && data.statuses.length === 0;
}

/** Deep copy (plain JSON data). */
export function cloneReview(data: ReviewData): ReviewData {
  return JSON.parse(JSON.stringify(data)) as ReviewData;
}

// ---- sanitizing ---------------------------------------------------------------------------------

/** Text for the file: `\n` line ends, XML-invalid control characters dropped, capped. */
export function cleanText(value: unknown, max: number): string {
  if (typeof value !== 'string') return '';
  // eslint-disable-next-line no-control-regex
  const text = value.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f￾￿]/g, '');
  return text.length > max ? text.slice(0, max) : text;
}

function cleanLine(value: unknown, max: number): string {
  return cleanText(value, max).replace(/\s+/g, ' ').trim();
}

function cleanTime(value: unknown): string {
  if (typeof value !== 'string' || value.length > 40) return '';
  const t = Date.parse(value);
  return Number.isFinite(t) ? new Date(t).toISOString() : '';
}

function cleanNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? Math.round(value * 100) / 100 : undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function uniqueId(raw: unknown, used: Set<string>, prefix: string): string {
  let id = cleanLine(raw, REVIEW_LIMITS.id).replace(/[^A-Za-z0-9_.:-]/g, '');
  if (!id || used.has(id)) {
    let n = used.size + 1;
    do id = `${prefix}${n++}`;
    while (used.has(id));
  }
  used.add(id);
  return id;
}

function cleanTarget(raw: unknown): ReviewTarget | null {
  if (!isRecord(raw)) return null;
  const pageId = cleanLine(raw.pageId, REVIEW_LIMITS.id);
  const cellId = cleanLine(raw.cellId, REVIEW_LIMITS.id);
  const x = cleanNumber(raw.x);
  const y = cleanNumber(raw.y);
  const target: ReviewTarget = { pageId };
  if (cellId) target.cellId = cellId;
  else if (x !== undefined && y !== undefined) {
    target.x = x;
    target.y = y;
  }
  return target;
}

/** Cleans untrusted review data (file, cache); never throws. */
export function sanitizeReview(raw: unknown): ReviewData {
  const out = emptyReview();
  if (!isRecord(raw)) return out;
  const threadIds = new Set<string>();
  const commentIds = new Set<string>();
  const threads = Array.isArray(raw.threads) ? raw.threads.slice(0, REVIEW_LIMITS.threads) : [];
  for (const t of threads) {
    if (!isRecord(t)) continue;
    const target = cleanTarget(t.target);
    if (!target) continue;
    const comments: ReviewComment[] = [];
    for (const c of Array.isArray(t.comments) ? t.comments.slice(0, REVIEW_LIMITS.commentsPerThread) : []) {
      if (!isRecord(c)) continue;
      const text = cleanText(c.text, REVIEW_LIMITS.text);
      if (!text.trim()) continue;
      comments.push({ id: uniqueId(c.id, commentIds, 'c'), author: cleanLine(c.author, REVIEW_LIMITS.author) || 'Unknown', at: cleanTime(c.at), text });
    }
    if (comments.length === 0) continue;
    const thread: ReviewThread = { id: uniqueId(t.id, threadIds, 't'), target, status: t.status === 'resolved' ? 'resolved' : 'open', comments };
    if (thread.status === 'resolved') {
      const by = cleanLine(t.resolvedBy, REVIEW_LIMITS.author);
      const at = cleanTime(t.resolvedAt);
      if (by) thread.resolvedBy = by;
      if (at) thread.resolvedAt = at;
    }
    out.threads.push(thread);
  }
  const seenTargets = new Set<string>();
  const statuses = Array.isArray(raw.statuses) ? raw.statuses.slice(0, REVIEW_LIMITS.statuses) : [];
  for (const s of statuses) {
    if (!isRecord(s)) continue;
    const target = cleanTarget(s.target);
    if (!target) continue;
    const key = targetKey(target);
    if (seenTargets.has(key)) continue;
    const history: ReviewStatusEntry[] = [];
    for (const h of Array.isArray(s.history) ? s.history.slice(-REVIEW_LIMITS.historyPerStatus) : []) {
      if (!isRecord(h) || !REVIEW_STATUSES.includes(h.status as ReviewStatus)) continue;
      history.push({
        status: h.status as ReviewStatus,
        by: cleanLine(h.by, REVIEW_LIMITS.author) || 'Unknown',
        at: cleanTime(h.at),
        note: cleanText(h.note, REVIEW_LIMITS.note),
      });
    }
    if (history.length === 0) continue;
    seenTargets.add(key);
    out.statuses.push({ target: target.cellId ? { pageId: target.pageId, cellId: target.cellId } : { pageId: target.pageId }, history });
  }
  return out;
}

/** Same object/page = same key (point targets are never status targets). */
export function targetKey(target: { pageId: string; cellId?: string }): string {
  return `${target.pageId}\u0000${target.cellId ?? ''}`;
}

// ---- edits (new values) --------------------------------------------------------------------------

export interface EditContext {
  author: string;
  /** ISO time (default now). */
  at?: string;
  /** Id generator (default random). */
  newId?: (prefix: string) => string;
}

let idCounter = 0;
function randomId(prefix: string): string {
  idCounter = (idCounter + 1) % 1_000_000;
  return `${prefix}${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}${idCounter.toString(36)}`;
}

function ctxValues(ctx: EditContext): { author: string; at: string; newId: (prefix: string) => string } {
  return { author: cleanLine(ctx.author, REVIEW_LIMITS.author) || 'Unknown', at: ctx.at ?? new Date().toISOString(), newId: ctx.newId ?? randomId };
}

/** A new thread with its first comment; returns the new data and the thread id. */
export function addThread(data: ReviewData, target: ReviewTarget, text: string, ctx: EditContext): { data: ReviewData; threadId: string } {
  const { author, at, newId } = ctxValues(ctx);
  const next = cloneReview(data);
  const used = new Set(next.threads.map((t) => t.id));
  let threadId = newId('t');
  while (used.has(threadId)) threadId = newId('t');
  const clean = cleanTarget(target) ?? { pageId: '' };
  next.threads.push({ id: threadId, target: clean, status: 'open', comments: [{ id: newId('c'), author, at, text: cleanText(text, REVIEW_LIMITS.text) }] });
  return { data: next, threadId };
}

export function replyToThread(data: ReviewData, threadId: string, text: string, ctx: EditContext): ReviewData {
  const { author, at, newId } = ctxValues(ctx);
  const next = cloneReview(data);
  const thread = next.threads.find((t) => t.id === threadId);
  if (!thread || !text.trim()) return data;
  thread.comments.push({ id: newId('c'), author, at, text: cleanText(text, REVIEW_LIMITS.text) });
  return next;
}

export function setThreadStatus(data: ReviewData, threadId: string, status: ThreadStatus, ctx: EditContext): ReviewData {
  const { author, at } = ctxValues(ctx);
  const next = cloneReview(data);
  const thread = next.threads.find((t) => t.id === threadId);
  if (!thread || thread.status === status) return data;
  thread.status = status;
  if (status === 'resolved') {
    thread.resolvedBy = author;
    thread.resolvedAt = at;
  } else {
    delete thread.resolvedBy;
    delete thread.resolvedAt;
  }
  return next;
}

export function deleteThread(data: ReviewData, threadId: string): ReviewData {
  if (!data.threads.some((t) => t.id === threadId)) return data;
  const next = cloneReview(data);
  next.threads = next.threads.filter((t) => t.id !== threadId);
  return next;
}

/** Appends a status entry for an object (`cellId`) or a page; the history keeps the earlier ones. */
export function setReviewStatus(
  data: ReviewData,
  target: { pageId: string; cellId?: string },
  status: ReviewStatus,
  note: string,
  ctx: EditContext
): ReviewData {
  const { author, at } = ctxValues(ctx);
  const next = cloneReview(data);
  const key = targetKey(target);
  let record = next.statuses.find((r) => targetKey(r.target) === key);
  if (!record) {
    record = { target: target.cellId ? { pageId: target.pageId, cellId: target.cellId } : { pageId: target.pageId }, history: [] };
    next.statuses.push(record);
  }
  record.history.push({ status, by: author, at, note: cleanText(note, REVIEW_LIMITS.note) });
  if (record.history.length > REVIEW_LIMITS.historyPerStatus) record.history.splice(0, record.history.length - REVIEW_LIMITS.historyPerStatus);
  return next;
}

/** The current status of an object / page, or null. */
export function currentStatus(data: ReviewData, target: { pageId: string; cellId?: string }): ReviewStatusEntry | null {
  const key = targetKey(target);
  const record = data.statuses.find((r) => targetKey(r.target) === key);
  return record?.history[record.history.length - 1] ?? null;
}

// ---- store ---------------------------------------------------------------------------------------

/** The review data of one document (a project section); reads return copies, changes notify. */
export class ReviewStore {
  private data: ReviewData = emptyReview();
  private readonly listeners = new Set<() => void>();

  get(): ReviewData {
    return cloneReview(this.data);
  }

  /** Read-only view without copying (callers must not mutate it). */
  peek(): Readonly<ReviewData> {
    return this.data;
  }

  isEmpty(): boolean {
    return isEmptyReview(this.data);
  }

  /** Replaces everything (sanitized) and notifies. */
  replace(data: ReviewData): void {
    this.data = sanitizeReview(data);
    for (const listener of [...this.listeners]) listener();
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  toJSON(): { v: number } & ReviewData {
    return { v: REVIEW_FORMAT_VERSION, ...cloneReview(this.data) };
  }
}
