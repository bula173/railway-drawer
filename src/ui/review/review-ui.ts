/**
 * @file review-ui.ts
 * @brief Comments & approvals, the UI (lazy chunk, loaded by install-review.ts):
 *        - comment markers: an HTML layer in the active tab's scroll container with one marker just
 *          outside the TOP-LEFT corner of each commented object (the problem badges sit top-right),
 *          or at the point of a point thread; never cells, so never saved, printed or exported;
 *        - the thread popover: the target's status (with history), its threads (author, time,
 *          sanitized Markdown), reply, resolve / reopen, delete, a new comment;
 *        - the right panel view "Review": threads and statuses per object / page with filters, jump
 *          to an object, the author name, the review record export (CSV / XLSX / PDF);
 *        - the commands Add Comment and Set Review Status (ui/commands/review.ts).
 *        Every edit is one undo step of the tab's model (review-edit.ts) and is stored in the
 *        .drawio file (rdReview on the main page's `<diagram>`).
 */
import type { Cell, Graph } from '@maxgraph/core';
import { off, on } from '../../core/event-bus';
import { onModelChange, onViewTransform } from '../../core/graph-events';
import { readObjectId } from '../../railway/object-data';
import { downloadBlob } from '../../railway/install-railway-data';
import { parseSnapshotCells } from '../../scenarios/scenario-diff';
import { renderMarkdown, sanitizeHtml } from '../../scenarios/markdown';
import { objectTitle } from '../compare/document-diff';
import { openAppModal } from '../app-dialogs';
import { ensurePanelShown } from '../side-panels';
import { globalNotificationManager } from '../notification';
import type { TabData, TabManager } from '../tabs';
import { isReviewMarkersOn, REVIEW_PANEL_ID } from './install-review';
import { isAccessAuthor, reviewAuthor, setStoredReviewerName, storedReviewerName } from './review-author';
import { applyReviewData } from '../../review/review-edit';
import { DEFAULT_FILTER, filterItems, formatReviewTime, reviewCounts } from '../../review/review-items';
import { tabReviewItems } from './review-names';
import type { NameInfo, ReviewFilter, ReviewItem } from '../../review/review-items';
import { REVIEW_STATUS_LABELS, REVIEW_STATUSES, addThread, currentStatus, deleteThread, replyToThread, setReviewStatus, setThreadStatus, targetKey } from '../../review/review-model';
import type { ReviewData, ReviewStatus, ReviewTarget, ReviewThread } from '../../review/review-model';
import './review.css';

// ---- helpers -------------------------------------------------------------------------------------

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function button(className: string, label: string, onClick: () => void, title?: string): HTMLButtonElement {
  const b = el('button', className, label);
  b.type = 'button';
  if (title) b.title = title;
  b.addEventListener('click', (e) => {
    e.stopPropagation();
    onClick();
  });
  return b;
}

/** The shown page's `<diagram id>`. */
export function shownPageId(tab: TabData): string {
  const doc = tab.document;
  return doc.listPages()[doc.shownPageIndex()]?.id ?? '';
}

function ctx(): { author: string } {
  return { author: reviewAuthor() };
}

/** Applies new review data to `tab` as one undo step. */
function apply(tab: TabData, next: ReviewData): void {
  if (next === tab.document.review.peek()) return;
  applyReviewData(tab.graph.getDataModel(), tab.document.review, next);
}

function cellName(tab: TabData, cellId: string): NameInfo | null {
  const cell = tab.graph.getDataModel().getCell(cellId);
  if (!cell) return null;
  const xml = `<mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/>${cellXml(cell)}</root></mxGraphModel>`;
  const parsed = parseSnapshotCells(xml).get(cellId);
  if (!parsed) return { title: readObjectId(cell) || `Object ${cellId}`, kindLabel: 'Object' };
  const t = objectTitle(parsed);
  return { title: t.title, kindLabel: t.kindLabel };
}

/** A minimal model XML of one cell (its value attributes, label, style, vertex / edge). */
function cellXml(cell: Cell): string {
  const esc = (s: string): string => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
  const value = cell.value as unknown;
  const style = typeof cell.style === 'string' ? cell.style : '';
  const kind = cell.isEdge() ? 'edge="1"' : 'vertex="1"';
  if (value && typeof value === 'object' && (value as Node).nodeType === 1) {
    const v = value as Element;
    const attrs = Array.from(v.attributes)
      .filter((a) => a.name !== 'id')
      .map((a) => `${a.name}="${esc(a.value)}"`)
      .join(' ');
    return `<object id="${esc(String(cell.getId()))}" ${attrs}><mxCell style="${esc(style)}" ${kind} parent="1"/></object>`;
  }
  return `<mxCell id="${esc(String(cell.getId()))}" value="${esc(String(value ?? ''))}" style="${esc(style)}" ${kind} parent="1"/>`;
}

function targetTitle(tab: TabData, target: { pageId: string; cellId?: string; x?: number; y?: number }): string {
  if (target.cellId) return cellName(tab, target.cellId)?.title ?? `Object ${target.cellId}`;
  if (target.x !== undefined && target.y !== undefined) return `Point (${Math.round(target.x)}, ${Math.round(target.y)})`;
  const page = tab.document.listPages().find((p) => p.id === target.pageId);
  return `Page "${page?.name ?? ''}"`;
}

function markdownInto(host: HTMLElement, text: string): void {
  host.replaceChildren(sanitizeHtml(renderMarkdown(text)));
}

// ---- markers -------------------------------------------------------------------------------------

/** Marker size (CSS px). */
export const MARKER_SIZE = 18;

/** Top-left of a marker for an object with screen bounds `b`: diagonally outside its top-left corner. */
export function markerPosition(b: { x: number; y: number }, size = MARKER_SIZE): { left: number; top: number } {
  return { left: Math.round(b.x - size - 1), top: Math.round(b.y - size - 1) };
}

interface MarkerGroup {
  key: string;
  target: ReviewTarget;
  threads: ReviewThread[];
}

/** The markers of the active tab's graph. */
class MarkerLayer {
  readonly layer: HTMLDivElement;
  private readonly markers = new Map<string, HTMLButtonElement>();
  private frame = 0;
  private readonly disposers: Array<() => void> = [];

  constructor(
    readonly tab: TabData,
    private readonly onOpen: (target: ReviewTarget, anchor: HTMLElement) => void
  ) {
    this.layer = el('div', 'rd-review-layer');
    this.layer.dataset.testid = 'review-markers';
    this.layer.setAttribute('aria-label', 'Comments on the canvas');
    for (const type of ['pointerdown', 'mousedown', 'touchstart', 'click', 'dblclick', 'contextmenu']) this.layer.addEventListener(type, (e) => e.stopPropagation());
    const graph = tab.graph;
    graph.container.append(this.layer);
    const schedule = (): void => this.schedule();
    graph.container.addEventListener('scroll', schedule, { passive: true });
    window.addEventListener('resize', schedule);
    this.disposers.push(
      () => graph.container.removeEventListener('scroll', schedule),
      () => window.removeEventListener('resize', schedule),
      onViewTransform(graph, schedule),
      onModelChange(graph, schedule),
      tab.document.review.subscribe(schedule)
    );
    this.render();
  }

  schedule(): void {
    if (this.frame) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = 0;
      this.render();
    });
  }

  private groups(): MarkerGroup[] {
    const pageId = shownPageId(this.tab);
    const out = new Map<string, MarkerGroup>();
    for (const thread of this.tab.document.review.peek().threads) {
      const t = thread.target;
      if (t.pageId !== pageId) continue;
      const point = !t.cellId && t.x !== undefined && t.y !== undefined;
      if (!t.cellId && !point) continue;
      const key = t.cellId ? `c:${t.cellId}` : `p:${thread.id}`;
      let g = out.get(key);
      if (!g) out.set(key, (g = { key, target: t, threads: [] }));
      g.threads.push(thread);
    }
    return [...out.values()];
  }

  private screenBounds(target: ReviewTarget): { x: number; y: number } | null {
    const graph = this.tab.graph;
    if (target.cellId) {
      const cell = graph.getDataModel().getCell(target.cellId);
      if (!cell || !cell.isVisible()) return null;
      const state = graph.view.getState(cell);
      return state ? { x: state.x, y: state.y } : null;
    }
    const { scale, translate } = graph.view;
    return { x: (target.x! + translate.x) * scale + MARKER_SIZE + 1, y: (target.y! + translate.y) * scale + MARKER_SIZE + 1 };
  }

  render(): void {
    if (this.frame) {
      cancelAnimationFrame(this.frame);
      this.frame = 0;
    }
    const keep = new Set<string>();
    if (isReviewMarkersOn()) {
      for (const g of this.groups()) {
        const b = this.screenBounds(g.target);
        if (!b) continue;
        keep.add(g.key);
        let marker = this.markers.get(g.key);
        if (!marker) {
          marker = el('button', 'rd-review-marker');
          marker.type = 'button';
          marker.dataset.testid = 'review-marker';
          marker.setAttribute('aria-haspopup', 'dialog');
          const m = marker;
          marker.addEventListener('click', (e) => {
            e.stopPropagation();
            const target = JSON.parse(m.dataset.target ?? '{}') as ReviewTarget;
            if (target.cellId) {
              const cell = this.tab.graph.getDataModel().getCell(target.cellId);
              if (cell) this.tab.graph.setSelectionCell(cell);
            }
            this.onOpen(target, m);
          });
          this.layer.append(marker);
          this.markers.set(g.key, marker);
        }
        const open = g.threads.filter((t) => t.status === 'open').length;
        const comments = g.threads.reduce((n, t) => n + t.comments.length, 0);
        marker.classList.toggle('rd-review-marker-resolved', open === 0);
        marker.dataset.target = JSON.stringify(g.target);
        marker.dataset.cellId = g.target.cellId ?? '';
        marker.dataset.open = String(open);
        const text = open > 0 ? String(open) : '✓';
        if (marker.textContent !== text) marker.textContent = text;
        const name = g.target.cellId ? cellName(this.tab, g.target.cellId)?.title ?? g.target.cellId : 'point';
        const label = `${name}: ${g.threads.length} comment thread${g.threads.length === 1 ? '' : 's'} (${open} open, ${comments} comment${comments === 1 ? '' : 's'})`;
        marker.setAttribute('aria-label', label);
        marker.title = label;
        const pos = markerPosition(b);
        marker.style.left = `${pos.left}px`;
        marker.style.top = `${pos.top}px`;
      }
    }
    for (const [key, marker] of this.markers) {
      if (keep.has(key)) continue;
      marker.remove();
      this.markers.delete(key);
    }
  }

  /** The marker of an object (popover anchor). */
  markerFor(target: { cellId?: string }): HTMLElement | null {
    return target.cellId ? (this.markers.get(`c:${target.cellId}`) ?? null) : null;
  }

  destroy(): void {
    if (this.frame) cancelAnimationFrame(this.frame);
    for (const d of this.disposers) d();
    this.layer.remove();
    this.markers.clear();
  }
}

// ---- popover -------------------------------------------------------------------------------------

/** A rectangle in client coordinates the popover is placed next to. */
type Anchor = HTMLElement | { left: number; top: number; right: number; bottom: number };

class ThreadPopover {
  private root: HTMLDivElement | null = null;
  private tab: TabData | null = null;
  private target: ReviewTarget | null = null;
  private anchor: Anchor | null = null;
  private unsubscribe: (() => void) | null = null;
  /** Esc closes the popover also when the focus left it (a re-render replaced the focused button). */
  private readonly onDocKey = (e: KeyboardEvent): void => {
    if (e.key !== 'Escape' || !this.root) return;
    if (document.querySelector('.rd-tpl-modal-overlay')) return;
    e.preventDefault();
    e.stopPropagation();
    this.close(true);
  };
  private readonly onDocDown = (e: Event): void => {
    const t = e.target as Node | null;
    if (!this.root || !t || this.root.contains(t)) return;
    if (t instanceof Element && (t.closest('.rd-review-marker') || t.closest('.rd-tpl-modal-overlay'))) return;
    this.close();
  };

  isOpen(): boolean {
    return this.root !== null;
  }

  open(tab: TabData, target: ReviewTarget, anchor: Anchor, opts: { compose?: boolean } = {}): void {
    this.close();
    this.tab = tab;
    this.target = target;
    this.anchor = anchor;
    const root = el('div', 'rd-review-pop');
    root.dataset.testid = 'review-popover';
    root.setAttribute('role', 'dialog');
    root.setAttribute('aria-label', `Comments: ${targetTitle(tab, target)}`);
    root.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        this.close(true);
      }
    });
    this.root = root;
    document.body.append(root);
    this.unsubscribe = tab.document.review.subscribe(() => this.render());
    document.addEventListener('pointerdown', this.onDocDown, true);
    document.addEventListener('keydown', this.onDocKey, true);
    this.render();
    if (opts.compose) root.querySelector<HTMLTextAreaElement>('[data-testid="review-new-text"]')?.focus();
    else root.querySelector<HTMLElement>('button, textarea, select')?.focus();
  }

  close(restoreFocus = false): void {
    if (!this.root) return;
    const anchor = this.anchor;
    this.root.remove();
    this.root = null;
    this.unsubscribe?.();
    this.unsubscribe = null;
    document.removeEventListener('pointerdown', this.onDocDown, true);
    document.removeEventListener('keydown', this.onDocKey, true);
    if (restoreFocus && anchor instanceof HTMLElement && anchor.isConnected) anchor.focus({ preventScroll: true });
    this.tab = null;
    this.target = null;
  }

  private place(): void {
    const root = this.root;
    if (!root || !this.anchor) return;
    const r = this.anchor instanceof HTMLElement ? this.anchor.getBoundingClientRect() : this.anchor;
    const w = root.offsetWidth;
    const h = root.offsetHeight;
    let left = r.right + 6;
    if (left + w > window.innerWidth - 8) left = Math.max(8, r.left - w - 6);
    const top = Math.max(8, Math.min(r.top, window.innerHeight - h - 8));
    root.style.left = `${Math.round(left)}px`;
    root.style.top = `${Math.round(top)}px`;
  }

  private render(): void {
    const root = this.root;
    const tab = this.tab;
    const target = this.target;
    if (!root || !tab || !target) return;
    const data = tab.document.review.peek();
    const key = targetKey(target);
    const threads = data.threads.filter((t) =>
      target.cellId || target.x === undefined ? targetKey(t.target) === key && (target.cellId ? true : t.target.x === undefined) : t.target.x === target.x && t.target.y === target.y && t.target.pageId === target.pageId
    );
    const draft = root.querySelector<HTMLTextAreaElement>('[data-testid="review-new-text"]')?.value ?? '';
    const replyDrafts = new Map<string, string>();
    root.querySelectorAll<HTMLTextAreaElement>('textarea[data-reply]').forEach((t) => replyDrafts.set(t.dataset.reply!, t.value));
    // the focused control is found again after the re-render (same test id in the same thread)
    const active = document.activeElement instanceof HTMLElement && root.contains(document.activeElement) ? document.activeElement : null;
    const focusKey = active ? `${active.closest<HTMLElement>('[data-thread-id]')?.dataset.threadId ?? ''}|${active.dataset.testid ?? ''}` : '';
    root.replaceChildren();

    const head = el('div', 'rd-review-pop-head');
    head.append(el('strong', 'rd-review-pop-title', targetTitle(tab, target)));
    head.append(button('rd-review-icon-btn', '×', () => this.close(true), 'Close (Esc)'));
    root.append(head);

    if (target.x === undefined || target.cellId) {
      const statusRow = el('div', 'rd-review-status-row');
      const current = currentStatus(data, target);
      const select = el('select', 'rd-review-select');
      select.dataset.testid = 'review-status-select';
      select.setAttribute('aria-label', 'Review status');
      select.append(new Option('No status', ''));
      for (const s of REVIEW_STATUSES) select.append(new Option(REVIEW_STATUS_LABELS[s], s));
      select.value = current?.status ?? '';
      select.addEventListener('change', () => {
        if (!select.value) return;
        apply(tab, setReviewStatus(tab.document.review.peek() as ReviewData, target, select.value as ReviewStatus, '', ctx()));
      });
      const label = el('label', 'rd-review-field');
      label.append(el('span', undefined, 'Status'), select);
      statusRow.append(label);
      if (current) statusRow.append(el('span', `rd-review-chip rd-review-chip-${current.status}`, `${REVIEW_STATUS_LABELS[current.status]} · ${current.by}`));
      root.append(statusRow);
      const record = data.statuses.find((r) => targetKey(r.target) === key);
      if (record && record.history.length > 0) {
        const details = el('details', 'rd-review-history');
        details.append(el('summary', undefined, `History (${record.history.length})`));
        const list = el('ol');
        for (const h of record.history) list.append(el('li', undefined, `${formatReviewTime(h.at)} — ${REVIEW_STATUS_LABELS[h.status]} by ${h.by}${h.note ? `: ${h.note}` : ''}`));
        details.append(list);
        root.append(details);
      }
    }

    const list = el('div', 'rd-review-threads');
    for (const thread of threads) list.append(this.threadNode(tab, thread, replyDrafts.get(thread.id) ?? ''));
    if (threads.length === 0) list.append(el('p', 'rd-review-empty', 'No comments yet.'));
    root.append(list);

    const compose = el('div', 'rd-review-compose');
    const text = el('textarea', 'rd-review-text');
    text.dataset.testid = 'review-new-text';
    text.rows = 3;
    text.placeholder = threads.length ? 'New comment thread (Markdown)…' : 'Write a comment (Markdown)…';
    text.setAttribute('aria-label', 'New comment');
    text.value = draft;
    const post = (): void => {
      if (!text.value.trim()) return;
      const { data: next } = addThread(tab.document.review.peek() as ReviewData, target, text.value, ctx());
      text.value = '';
      apply(tab, next);
    };
    text.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        post();
      }
    });
    const actions = el('div', 'rd-review-actions');
    actions.append(el('span', 'rd-review-as', `as ${reviewAuthor()}`), button('rd-review-btn rd-review-btn-primary', 'Comment', post, 'Add the comment (Ctrl+Enter)'));
    actions.lastElementChild!.setAttribute('data-testid', 'review-post');
    compose.append(text, actions);
    root.append(compose);
    if (focusKey) {
      const [threadId, testid] = focusKey.split('|');
      const scope = threadId ? root.querySelector<HTMLElement>(`[data-thread-id="${threadId}"]`) : root;
      const again = testid ? scope?.querySelector<HTMLElement>(`[data-testid="${testid}"]`) : null;
      (again ?? root.querySelector<HTMLElement>('[data-testid="review-new-text"]'))?.focus({ preventScroll: true });
    }
    this.place();
  }

  private threadNode(tab: TabData, thread: ReviewThread, replyDraft: string): HTMLElement {
    const node = el('section', `rd-review-thread${thread.status === 'resolved' ? ' rd-review-thread-resolved' : ''}`);
    node.dataset.testid = 'review-thread';
    node.dataset.threadId = thread.id;
    node.dataset.status = thread.status;
    for (const c of thread.comments) {
      const item = el('article', 'rd-review-comment');
      const meta = el('div', 'rd-review-meta');
      meta.append(el('span', 'rd-review-author', c.author), el('time', 'rd-review-time', formatReviewTime(c.at)));
      meta.querySelector('time')!.dateTime = c.at;
      const body = el('div', 'rd-review-body');
      markdownInto(body, c.text);
      item.append(meta, body);
      node.append(item);
    }
    if (thread.status === 'resolved') node.append(el('p', 'rd-review-resolved-note', `Resolved${thread.resolvedBy ? ` by ${thread.resolvedBy}` : ''}${thread.resolvedAt ? `, ${formatReviewTime(thread.resolvedAt)}` : ''}`));
    const reply = el('textarea', 'rd-review-text rd-review-reply');
    reply.rows = 2;
    reply.dataset.reply = thread.id;
    reply.dataset.testid = 'review-reply-text';
    reply.placeholder = 'Reply…';
    reply.setAttribute('aria-label', 'Reply');
    reply.value = replyDraft;
    const send = (): void => {
      if (!reply.value.trim()) return;
      const next = replyToThread(tab.document.review.peek() as ReviewData, thread.id, reply.value, ctx());
      reply.value = '';
      apply(tab, next);
    };
    reply.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        send();
      }
    });
    const actions = el('div', 'rd-review-actions');
    const replyBtn = button('rd-review-btn', 'Reply', send, 'Send the reply (Ctrl+Enter)');
    replyBtn.dataset.testid = 'review-reply';
    const resolve = button('rd-review-btn', thread.status === 'open' ? 'Resolve' : 'Reopen', () => {
      apply(tab, setThreadStatus(tab.document.review.peek() as ReviewData, thread.id, thread.status === 'open' ? 'resolved' : 'open', ctx()));
    });
    resolve.dataset.testid = thread.status === 'open' ? 'review-resolve' : 'review-reopen';
    const del = button('rd-review-btn rd-review-btn-danger', 'Delete', () => apply(tab, deleteThread(tab.document.review.peek() as ReviewData, thread.id)), 'Delete this thread (undo: Ctrl+Z)');
    actions.append(replyBtn, resolve, del);
    node.append(reply, actions);
    return node;
  }
}

// ---- status dialog -------------------------------------------------------------------------------

function targetsOf(tab: TabData, cells: readonly Cell[]): ReviewTarget[] {
  const pageId = shownPageId(tab);
  const ids = [...new Set(cells.map((c) => String(c.getId())))];
  return ids.length ? ids.map((cellId) => ({ pageId, cellId })) : [{ pageId }];
}

function applyStatus(tab: TabData, targets: readonly ReviewTarget[], status: ReviewStatus, note: string): void {
  let data = tab.document.review.peek() as ReviewData;
  for (const t of targets) data = setReviewStatus(data, t, status, note, ctx());
  apply(tab, data);
  const what = targets.length === 1 ? targetTitle(tab, targets[0]) : `${targets.length} objects`;
  globalNotificationManager.success(`Review status ${REVIEW_STATUS_LABELS[status]}: ${what}`);
}

function openStatusDialog(tab: TabData, targets: ReviewTarget[]): void {
  const what = targets.length === 1 ? targetTitle(tab, targets[0]) : `${targets.length} objects`;
  const modal = openAppModal({ title: `Review status — ${what}`, testId: 'review-status-dialog', className: 'rd-review-dialog' });
  const current = targets.length === 1 ? currentStatus(tab.document.review.peek(), targets[0]) : null;
  const group = el('div', 'rd-review-radio-group');
  group.setAttribute('role', 'radiogroup');
  group.setAttribute('aria-label', 'Status');
  const name = `rd-review-status-${Date.now()}`;
  for (const s of REVIEW_STATUSES) {
    const label = el('label', 'rd-review-radio');
    const input = el('input');
    input.type = 'radio';
    input.name = name;
    input.value = s;
    input.checked = (current?.status ?? 'accepted') === s;
    label.append(input, el('span', `rd-review-chip rd-review-chip-${s}`, REVIEW_STATUS_LABELS[s]));
    group.append(label);
  }
  const noteLabel = el('label', 'rd-review-field rd-review-field-block');
  const note = el('textarea', 'rd-review-text');
  note.rows = 3;
  note.dataset.testid = 'review-status-note';
  note.placeholder = 'Note (optional)';
  noteLabel.append(el('span', undefined, 'Note'), note);
  modal.body.append(group, noteLabel, el('p', 'rd-review-as', `as ${reviewAuthor()}`));
  const ok = el('button', 'rd-tpl-btn rd-tpl-btn-primary', 'Set Status');
  ok.type = 'button';
  ok.dataset.testid = 'review-status-ok';
  ok.addEventListener('click', () => {
    const chosen = group.querySelector<HTMLInputElement>('input:checked')?.value as ReviewStatus | undefined;
    if (!chosen) return;
    modal.close();
    applyStatus(tab, targets, chosen, note.value);
  });
  const cancel = el('button', 'rd-tpl-btn', 'Cancel');
  cancel.type = 'button';
  cancel.addEventListener('click', () => modal.close());
  modal.actions.append(cancel, ok);
  group.querySelector<HTMLInputElement>('input:checked')?.focus();
}

// ---- panel ---------------------------------------------------------------------------------------

class ReviewPanel {
  private filter: ReviewFilter = { ...DEFAULT_FILTER };
  private readonly list: HTMLDivElement;
  private readonly counts: HTMLParagraphElement;
  private readonly pageSelect: HTMLSelectElement;
  private readonly nameInput: HTMLInputElement;
  private items: ReviewItem[] = [];
  private seq = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private readonly container: HTMLElement,
    private readonly ui: ReviewUiController
  ) {
    container.replaceChildren();
    container.classList.add('rd-review-panel');
    container.dataset.testid = 'review-panel';
    const head = el('div', 'rd-review-panel-head');
    head.append(el('h2', 'rd-review-panel-title', 'Review'));

    const who = el('label', 'rd-review-field');
    who.append(el('span', undefined, 'Your name'));
    this.nameInput = el('input', 'rd-review-input');
    this.nameInput.type = 'text';
    this.nameInput.dataset.testid = 'review-author';
    this.nameInput.maxLength = 200;
    this.nameInput.addEventListener('change', () => {
      setStoredReviewerName(this.nameInput.value);
      this.ui.refreshAuthor();
    });
    who.append(this.nameInput);

    const filters = el('div', 'rd-review-filters');
    this.pageSelect = this.select('Page', [['all', 'All pages']], (v) => (this.filter.page = v));
    this.pageSelect.dataset.testid = 'review-filter-page';
    const threads = this.select('Comments', [['all', 'All'], ['open', 'Open'], ['resolved', 'Resolved']], (v) => (this.filter.threads = v as ReviewFilter['threads']));
    threads.dataset.testid = 'review-filter-threads';
    const statuses = this.select('Status', [['all', 'Any'], ['unset', 'No status'], ...REVIEW_STATUSES.map((s): [string, string] => [s, REVIEW_STATUS_LABELS[s]])], (v) => (this.filter.status = v as ReviewFilter['status']));
    statuses.dataset.testid = 'review-filter-status';
    for (const s of [this.pageSelect, threads, statuses]) filters.append(s.parentElement!);

    const tools = el('div', 'rd-review-tools');
    const pageComment = button('rd-review-btn', 'Comment on page', () => {
      const tab = this.ui.activeTab();
      if (tab) this.ui.openComposer(tab, { pageId: shownPageId(tab) }, this.list.getBoundingClientRect());
    }, 'Add a comment about the shown page');
    pageComment.dataset.testid = 'review-page-comment';
    const exportBtn = el('details', 'rd-review-export');
    const summary = el('summary', 'rd-review-btn', 'Export ▾');
    summary.dataset.testid = 'review-export';
    const menu = el('div', 'rd-review-export-menu');
    for (const [format, label] of [['csv', 'CSV'], ['xlsx', 'Excel (.xlsx)'], ['pdf', 'PDF']] as const) {
      const b = button('rd-review-export-item', label, () => {
        exportBtn.open = false;
        void this.export(format);
      });
      b.dataset.format = format;
      menu.append(b);
    }
    exportBtn.append(summary, menu);
    tools.append(pageComment, exportBtn);

    this.counts = el('p', 'rd-review-counts');
    this.counts.dataset.testid = 'review-counts';
    this.counts.setAttribute('aria-live', 'polite');
    this.list = el('div', 'rd-review-list');
    this.list.setAttribute('role', 'list');
    container.append(head, who, filters, tools, this.counts, this.list);
  }

  private select(label: string, options: Array<[string, string]>, set: (v: string) => void): HTMLSelectElement {
    const wrap = el('label', 'rd-review-field');
    wrap.append(el('span', undefined, label));
    const select = el('select', 'rd-review-select');
    for (const [v, t] of options) select.append(new Option(t, v));
    select.addEventListener('change', () => {
      set(select.value);
      this.renderList();
    });
    wrap.append(select);
    return select;
  }

  isVisible(): boolean {
    return !this.container.hidden;
  }

  /** Rebuilds the items (debounced; names are read from every page). */
  refresh(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.rebuild();
    }, 60);
  }

  async rebuild(): Promise<void> {
    const seq = ++this.seq;
    const tab = this.ui.activeTab();
    this.nameInput.value = isAccessAuthor() ? reviewAuthor() : storedReviewerName();
    this.nameInput.readOnly = isAccessAuthor();
    this.nameInput.title = isAccessAuthor() ? 'Signed in with Cloudflare Access' : 'Shown as the author of your comments (stored in this browser)';
    if (!tab) {
      this.items = [];
      this.renderList();
      return;
    }
    const pages = tab.document.listPages();
    const items = await tabReviewItems(tab);
    if (seq !== this.seq) return;
    const current = this.pageSelect.value;
    this.pageSelect.replaceChildren(new Option('All pages', 'all'), ...pages.map((p) => new Option(p.name || `Page ${p.index + 1}`, p.id)));
    this.pageSelect.value = pages.some((p) => p.id === current) ? current : 'all';
    this.filter.page = this.pageSelect.value;
    this.items = items;
    this.renderList();
  }

  private renderList(): void {
    const shown = filterItems(this.items, this.filter);
    const c = reviewCounts(this.items);
    const parts = [`${c.open} open`, `${c.resolved} resolved`, ...REVIEW_STATUSES.filter((s) => c.statuses[s] > 0).map((s) => `${c.statuses[s]} ${REVIEW_STATUS_LABELS[s].toLowerCase()}`)];
    this.counts.textContent = this.items.length ? `${parts.join(' · ')}${shown.length !== this.items.length ? ` — ${shown.length} of ${this.items.length} shown` : ''}` : '';
    this.list.replaceChildren();
    if (this.items.length === 0) {
      this.list.append(el('p', 'rd-review-empty', 'No comments or review statuses yet. Right-click an object > Add Comment (Ctrl+Alt+M), or set its status (Edit > Set Review Status).'));
      return;
    }
    if (shown.length === 0) this.list.append(el('p', 'rd-review-empty', 'Nothing matches the filters.'));
    for (const it of shown) this.list.append(this.itemNode(it));
  }

  private itemNode(it: ReviewItem): HTMLElement {
    const node = el('div', 'rd-review-item');
    node.setAttribute('role', 'listitem');
    node.dataset.testid = 'review-item';
    node.dataset.key = it.key;
    node.dataset.cellId = it.cellId;
    const main = button('rd-review-item-main', '', () => this.ui.jumpTo(it), it.missing ? 'The object was deleted' : 'Show it on the canvas and open its comments');
    main.dataset.testid = 'review-item-jump';
    const title = el('span', 'rd-review-item-title', `${it.title}${it.missing ? ' (deleted)' : ''}`);
    const sub = el('span', 'rd-review-item-sub', `${it.kindLabel} · ${it.pageName}`);
    main.append(title, sub);
    const badges = el('div', 'rd-review-item-badges');
    if (it.status) {
      const chip = el('span', `rd-review-chip rd-review-chip-${it.status.status}`, REVIEW_STATUS_LABELS[it.status.status]);
      chip.dataset.testid = 'review-item-status';
      chip.title = `${REVIEW_STATUS_LABELS[it.status.status]} by ${it.status.by}, ${formatReviewTime(it.status.at)}${it.status.note ? `: ${it.status.note}` : ''}`;
      badges.append(chip);
    }
    if (it.threads.length) {
      const n = el('span', `rd-review-count${it.openThreads ? '' : ' rd-review-count-done'}`, it.openThreads ? `${it.openThreads} open` : `${it.threads.length} resolved`);
      n.dataset.testid = 'review-item-threads';
      badges.append(n);
    }
    node.append(main, badges);
    const first = it.threads.find((t) => t.status === 'open') ?? it.threads[0];
    if (first?.comments[0]) {
      const c = first.comments[0];
      const snippet = c.text.replace(/\s+/g, ' ').slice(0, 120);
      node.append(el('p', 'rd-review-snippet', `${c.author}: ${snippet}${first.comments.length > 1 ? ` (+${first.comments.length - 1})` : ''}`));
    }
    return node;
  }

  private async export(format: 'csv' | 'xlsx' | 'pdf'): Promise<void> {
    const tab = this.ui.activeTab();
    if (!tab) return;
    await this.rebuild();
    const items = filterItems(this.items, this.filter);
    try {
      const { reviewRecordFile } = await import('./review-export');
      const file = await reviewRecordFile(format, items, { title: tab.document.getProjectName() || 'Diagram', at: new Date().toISOString() });
      downloadBlob(file.blob, file.fileName);
      globalNotificationManager.success(`Review record saved as ${file.fileName}`);
    } catch (error) {
      globalNotificationManager.error(`Review export failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
}

// ---- controller ----------------------------------------------------------------------------------

class ReviewUiController {
  private markers: MarkerLayer | null = null;
  private readonly popover = new ThreadPopover();
  private panel: ReviewPanel | null = null;
  private storeOff: (() => void) | null = null;

  private readonly onFollow = (): void => this.follow();
  private readonly onMarkers = (): void => this.markers?.render();

  constructor(readonly tabs: TabManager) {
    on('tab-changed', this.onFollow);
    on('tab-closed', this.onFollow);
    on('review-markers', this.onMarkers);
    this.follow();
  }

  activeTab(): TabData | null {
    return this.tabs.getActiveTab();
  }

  private follow(): void {
    const tab = this.activeTab();
    if (this.markers?.tab !== tab) {
      this.popover.close();
      this.markers?.destroy();
      this.markers = tab ? new MarkerLayer(tab, (target, anchor) => this.popover.open(tab, target, anchor)) : null;
    }
    this.storeOff?.();
    this.storeOff = tab ? tab.document.review.subscribe(() => this.panelRefresh()) : null;
    this.panelRefresh();
  }

  private panelRefresh(): void {
    if (this.panel?.isVisible()) this.panel.refresh();
  }

  refreshAuthor(): void {
    this.panel?.refresh();
  }

  showPanel(): void {
    const container = document.getElementById(REVIEW_PANEL_ID);
    if (!container) return;
    this.panel ??= new ReviewPanel(container, this);
    void this.panel.rebuild();
  }

  /** Client rectangle of an object (or its marker) for the popover. */
  private anchorFor(tab: TabData, target: ReviewTarget): Anchor {
    const marker = this.markers?.tab === tab ? this.markers.markerFor(target) : null;
    if (marker) return marker;
    const graph: Graph = tab.graph;
    const rect = graph.container.getBoundingClientRect();
    if (target.cellId) {
      const cell = graph.getDataModel().getCell(target.cellId);
      const state = cell ? graph.view.getState(cell) : null;
      if (state) {
        const left = rect.left + state.x - graph.container.scrollLeft;
        const top = rect.top + state.y - graph.container.scrollTop;
        return { left, top, right: left + state.width, bottom: top + state.height };
      }
    }
    if (target.x !== undefined && target.y !== undefined) {
      const { scale, translate } = graph.view;
      const left = rect.left + (target.x + translate.x) * scale - graph.container.scrollLeft;
      const top = rect.top + (target.y + translate.y) * scale - graph.container.scrollTop;
      return { left, top, right: left, bottom: top };
    }
    return { left: rect.left + 16, top: rect.top + 16, right: rect.left + 16, bottom: rect.top + 16 };
  }

  openComposer(tab: TabData, target: ReviewTarget, anchor?: Anchor): void {
    this.popover.open(tab, target, anchor ?? this.anchorFor(tab, target), { compose: true });
  }

  addComment(tab: TabData, cell: Cell | null, point: { clientX: number; clientY: number } | null): void {
    const pageId = shownPageId(tab);
    let target: ReviewTarget = { pageId };
    if (cell) target = { pageId, cellId: String(cell.getId()) };
    else if (point) {
      const graph = tab.graph;
      const rect = graph.container.getBoundingClientRect();
      const { scale, translate } = graph.view;
      const x = (point.clientX - rect.left + graph.container.scrollLeft) / scale - translate.x;
      const y = (point.clientY - rect.top + graph.container.scrollTop) / scale - translate.y;
      target = { pageId, x: Math.round(x), y: Math.round(y) };
    }
    if (cell) tab.graph.scrollCellToVisible(cell);
    this.openComposer(tab, target);
  }

  async jumpTo(it: ReviewItem): Promise<void> {
    const tab = this.activeTab();
    if (!tab) return;
    const page = tab.document.listPages().find((p) => p.id === it.pageId);
    if (page && !page.shown) {
      try {
        await tab.document.showPage(page.index);
      } catch (error) {
        globalNotificationManager.error(`Could not show the page: ${error instanceof Error ? error.message : String(error)}`);
        return;
      }
    }
    const target: ReviewTarget = it.cellId ? { pageId: it.pageId, cellId: it.cellId } : it.point ? { pageId: it.pageId, ...it.point } : { pageId: it.pageId };
    if (it.cellId) {
      const cell = tab.graph.getDataModel().getCell(it.cellId);
      if (cell) {
        tab.graph.setSelectionCell(cell);
        tab.graph.scrollCellToVisible(cell);
      }
    }
    this.markers?.render();
    this.popover.open(tab, target, this.anchorFor(tab, target));
  }

  statusCommand(tab: TabData, arg: string, cells: readonly Cell[]): void {
    const targets = targetsOf(tab, cells);
    if (arg === 'dialog') openStatusDialog(tab, targets);
    else if ((REVIEW_STATUSES as readonly string[]).includes(arg)) applyStatus(tab, targets, arg as ReviewStatus, '');
  }

  destroy(): void {
    off('tab-changed', this.onFollow);
    off('tab-closed', this.onFollow);
    off('review-markers', this.onMarkers);
    this.popover.close();
    this.markers?.destroy();
    this.storeOff?.();
  }
}

let controller: ReviewUiController | null = null;

/** Attaches the UI to the tabs (once). */
export function attachReviewUi(tabs: TabManager): void {
  if (controller?.tabs === tabs) return;
  controller?.destroy();
  controller = new ReviewUiController(tabs);
}

export function showReviewPanel(): void {
  controller?.showPanel();
}

/** Shows the right panel "Review" (from code: the switch button). */
export function revealReviewPanel(): void {
  ensurePanelShown('right');
  document.querySelector<HTMLButtonElement>('.right-panel-switch-btn[data-right-panel="review"]')?.click();
}

export function addCommentCommand(tab: TabData, cell: Cell | null, point: { clientX: number; clientY: number } | null): void {
  controller?.addComment(tab, cell, point);
}

export function reviewStatusCommand(tab: TabData, arg: string, cells: readonly Cell[]): void {
  controller?.statusCommand(tab, arg, cells);
}
