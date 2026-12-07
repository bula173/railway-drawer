/**
 * @file compare-view.ts
 * @brief The compare view (lazy chunk): the newer version of a page on a read-only view graph
 *        (setup-graph.ts profile 'view') in place of the tab's graph div, which is only hidden, with
 *        the change highlights of the scenario engine (added green, removed red ghost, moved blue,
 *        changed orange). A bar names both versions, picks the page, shows the legend and counts,
 *        exports the change list (CSV / XLSX / Markdown / HTML with before / after images) and
 *        closes (Esc). A side list groups the changes by object in railway wording with filters
 *        (object kind, change type); a click shows the object's page and zooms to it.
 *        While open `body.rd-compare-viewing` disables the editor chrome (it acts on the hidden
 *        drawing); the keys come through compare-keys.ts.
 */
import { Graph, GraphDataModel } from '@maxgraph/core';
import { importModelXml, sanitizeXmlText } from '../../services/drawio-xml';
import { setupGraph } from '../setup-graph';
import { off, on } from '../../core/event-bus';
import { DIFF_COLORS, DIFF_LABELS } from '../../scenarios/scenario-diff';
import type { CellChangeKind } from '../../scenarios/scenario-diff';
import { downloadBlob } from '../../railway/install-railway-data';
import { fileBaseName } from '../../railway/report';
import { globalNotificationManager } from '../notification';
import { setCompareKeyHandler } from './compare-keys';
import { changeBounds, pageHighlightXml } from './document-diff';
import type { DocumentDiff, ObjectChange, PageDiff } from './document-diff';
import { CHANGE_WORDS, changeListCsv, changeListHtml, changeListMarkdown, changeListXlsx, countsText } from './change-list';
import type { CompareMeta, PageImages } from './change-list';
import './compare.css';

export type ChangeListFormat = 'csv' | 'xlsx' | 'md' | 'html';

const CHANGE_KINDS: readonly CellChangeKind[] = ['added', 'removed', 'moved', 'changed'];

export interface CompareFilter {
  /** Object kind id or 'all'. */
  kind: string;
  /** Shown change types. */
  changes: ReadonlySet<CellChangeKind>;
}

/** The changes the side list shows. */
export function filterChanges(changes: readonly ObjectChange[], filter: CompareFilter): ObjectChange[] {
  return changes.filter((c) => (filter.kind === 'all' || c.objectKind === filter.kind) && filter.changes.has(c.change));
}

/** The object kinds present, in list order, with their labels (filter options). */
export function changeKinds(changes: readonly ObjectChange[]): Array<{ id: string; label: string; count: number }> {
  const out = new Map<string, { id: string; label: string; count: number }>();
  for (const c of changes) {
    const k = out.get(c.objectKind);
    if (k) k.count++;
    else out.set(c.objectKind, { id: c.objectKind, label: c.kindLabel, count: 1 });
  }
  return [...out.values()];
}

/** Side list groups: per page (diff page order), the page rows first. */
export function groupByPage(diff: DocumentDiff, changes: readonly ObjectChange[]): Array<{ page: PageDiff; changes: ObjectChange[] }> {
  return diff.pages.map((page) => ({ page, changes: changes.filter((c) => c.pageKey === page.key) })).filter((g) => g.changes.length > 0);
}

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
  b.addEventListener('click', onClick);
  return b;
}

export interface CompareTab {
  id: string;
}

export class CompareView {
  private wrapper: HTMLDivElement | null = null;
  private host: HTMLDivElement | null = null;
  private graph: Graph | null = null;
  private focusRing: HTMLDivElement | null = null;
  private pageSelect: HTMLSelectElement | null = null;
  private kindSelect: HTMLSelectElement | null = null;
  private changeBoxes = new Map<CellChangeKind, HTMLInputElement>();
  private list: HTMLDivElement | null = null;
  private titleEl: HTMLElement | null = null;
  private countsEl: HTMLElement | null = null;
  private tabId: string | null = null;
  private diff: DocumentDiff | null = null;
  private meta: CompareMeta | null = null;
  private pageKey = '';
  private readonly onTabChanged = (): void => this.close();

  constructor(private readonly graphContainer: HTMLElement) {}

  isOpen(): boolean {
    return this.tabId !== null;
  }

  getGraph(): Graph | null {
    return this.graph;
  }

  getDiff(): DocumentDiff | null {
    return this.diff;
  }

  open(tab: CompareTab, diff: DocumentDiff, meta: CompareMeta): void {
    if (this.tabId) this.close();
    this.tabId = tab.id;
    this.diff = diff;
    this.meta = meta;
    this.ensureDom();
    const graph = this.ensureGraph();
    const live = document.getElementById(`graph-${tab.id}`);
    if (live) live.style.display = 'none';
    this.wrapper!.hidden = false;
    document.body.classList.add('rd-compare-viewing');
    this.titleEl!.textContent = `${meta.beforeLabel}  →  ${meta.afterLabel}`;
    this.titleEl!.title = `Before (older): ${meta.beforeLabel}\nAfter (newer): ${meta.afterLabel}`;
    this.countsEl!.textContent = diff.changes.length ? countsText(diff.changes) : 'No changes';
    // pages: the changed ones first in the picker's order of the file
    this.pageSelect!.replaceChildren(
      ...diff.pages.map((p) => {
        const marks = p.status === 'unchanged' ? (p.renamed ? ' (renamed)' : '') : ` (${p.status}${p.renamed ? ', renamed' : ''})`;
        return new Option(`${p.name}${marks}`, p.key);
      })
    );
    this.pageSelect!.disabled = diff.pages.length < 2;
    this.kindSelect!.replaceChildren(new Option('All objects', 'all'), ...changeKinds(diff.changes).map((k) => new Option(`${k.label} (${k.count})`, k.id)));
    for (const box of this.changeBoxes.values()) box.checked = true;
    const first = diff.pages.find((p) => p.status !== 'unchanged' || p.renamed) ?? diff.pages[0];
    setCompareKeyHandler((e) => this.handleKeydown(e));
    on('tab-changed', this.onTabChanged);
    void graph;
    this.showPage(first?.key ?? '');
    this.renderList();
    this.wrapper!.querySelector<HTMLElement>('.rd-cmp-close')?.focus();
  }

  close(): void {
    if (!this.tabId) return;
    const live = document.getElementById(`graph-${this.tabId}`);
    if (live) live.style.display = 'block';
    this.tabId = null;
    this.diff = null;
    this.graph?.getDataModel().clear();
    if (this.wrapper) this.wrapper.hidden = true;
    document.body.classList.remove('rd-compare-viewing');
    setCompareKeyHandler(null);
    off('tab-changed', this.onTabChanged);
  }

  private ensureGraph(): Graph {
    if (this.graph) return this.graph;
    const graph = new Graph(this.host!);
    setupGraph(graph, 'view');
    graph.setEnabled(false);
    graph.resetViewOnRootChange = false;
    this.graph = graph;
    return graph;
  }

  /** Shows a page of the diff (newer drawing + highlights), fitted. */
  showPage(key: string): void {
    const page = this.diff?.pages.find((p) => p.key === key);
    const graph = this.graph;
    if (!page || !graph) return;
    this.pageKey = key;
    if (this.pageSelect) this.pageSelect.value = key;
    const scratch = new GraphDataModel();
    importModelXml(sanitizeXmlText(pageHighlightXml(page)), scratch);
    graph.getDataModel().setRoot(scratch.getRoot()!);
    graph.refresh();
    this.focusRing!.hidden = true;
    this.fitAll();
    this.list?.querySelectorAll<HTMLElement>('.rd-cmp-page').forEach((h) => h.classList.toggle('rd-cmp-page-shown', h.dataset.pageKey === key));
  }

  /** The whole page centred in the view (at most 150 %). */
  private fitAll(): void {
    const graph = this.graph;
    const host = this.host;
    if (!graph || !host) return;
    graph.view.scaleAndTranslate(1, 0, 0);
    const b = graph.getGraphBounds();
    if (b.width <= 0 || b.height <= 0) return;
    this.zoomToRect({ x: b.x, y: b.y, width: b.width, height: b.height }, 30, 1.5);
  }

  /** Scale and translate so that `r` (graph units) is centred with `pad` px around it. */
  private zoomToRect(r: { x: number; y: number; width: number; height: number }, pad: number, max: number): number {
    const graph = this.graph!;
    const host = this.host!;
    const cw = host.clientWidth || 800;
    const ch = host.clientHeight || 600;
    const w = Math.max(r.width, 20);
    const h = Math.max(r.height, 20);
    const s = Math.min(max, Math.max(0.1, Math.min((cw - 2 * pad) / w, (ch - 2 * pad) / h)));
    host.scrollLeft = 0;
    host.scrollTop = 0;
    graph.view.scaleAndTranslate(s, cw / (2 * s) - (r.x + r.width / 2), ch / (2 * s) - (r.y + r.height / 2));
    return s;
  }

  /** Shows the change's page and zooms to its object. */
  reveal(change: ObjectChange): void {
    if (change.pageKey !== this.pageKey) this.showPage(change.pageKey);
    const page = this.diff?.pages.find((p) => p.key === change.pageKey);
    const graph = this.graph;
    const host = this.host;
    if (!page || !graph || !host) return;
    const b = changeBounds(page, change);
    if (!b) return;
    const s = this.zoomToRect(b, 80, 2);
    const t = graph.view.translate;
    const ring = this.focusRing!;
    ring.hidden = false;
    ring.style.left = `${Math.round((b.x + t.x) * s - 6)}px`;
    ring.style.top = `${Math.round((b.y + t.y) * s - 6)}px`;
    ring.style.width = `${Math.round(b.width * s + 12)}px`;
    ring.style.height = `${Math.round(b.height * s + 12)}px`;
    ring.style.borderColor = DIFF_COLORS[change.change];
  }

  private filter(): CompareFilter {
    const changes = new Set<CellChangeKind>();
    for (const [k, box] of this.changeBoxes) if (box.checked) changes.add(k);
    return { kind: this.kindSelect?.value ?? 'all', changes };
  }

  private renderList(): void {
    const list = this.list;
    const diff = this.diff;
    if (!list || !diff) return;
    list.replaceChildren();
    const shown = filterChanges(diff.changes, this.filter());
    if (diff.changes.length === 0) {
      list.append(el('p', 'rd-cmp-empty', 'No differences in the drawing pages.'));
      return;
    }
    if (shown.length === 0) list.append(el('p', 'rd-cmp-empty', 'No change matches the filters.'));
    for (const group of groupByPage(diff, shown)) {
      const head = button('rd-cmp-page', `Page "${group.page.name}"`, () => this.showPage(group.page.key), 'Show this page');
      head.dataset.pageKey = group.page.key;
      head.classList.toggle('rd-cmp-page-shown', group.page.key === this.pageKey);
      const count = el('span', 'rd-cmp-page-count', String(group.changes.length));
      head.append(count);
      list.append(head);
      const ul = el('ul', 'rd-cmp-changes');
      for (const c of group.changes) {
        const li = el('li');
        const row = button('rd-cmp-change', '', () => this.reveal(c), c.cellId ? 'Zoom to the object' : undefined);
        row.dataset.testid = 'compare-change';
        row.dataset.change = c.change;
        row.dataset.kind = c.objectKind;
        row.dataset.cellId = c.cellId;
        const sw = el('span', 'rd-cmp-swatch');
        sw.style.background = DIFF_COLORS[c.change];
        sw.setAttribute('aria-hidden', 'true');
        const text = el('span', 'rd-cmp-change-text');
        const line = el('span', 'rd-cmp-change-title', c.title);
        const sub = el('span', 'rd-cmp-change-sub', `${c.kindLabel} · ${CHANGE_WORDS[c.change]}`);
        text.append(line, sub);
        if (c.details.length) text.append(el('span', 'rd-cmp-change-details', c.details.join('; ')));
        row.append(sw, text);
        li.append(row);
        ul.append(li);
      }
      list.append(ul);
    }
  }

  private ensureDom(): void {
    if (this.wrapper) return;
    const wrapper = el('div', 'rd-cmp-view');
    wrapper.dataset.testid = 'compare-view';
    wrapper.hidden = true;
    const bar = el('div', 'rd-cmp-bar');
    bar.setAttribute('role', 'region');
    bar.setAttribute('aria-label', 'Compare');
    const badge = el('span', 'rd-cmp-badge', 'Compare');
    this.titleEl = el('span', 'rd-cmp-title');
    this.titleEl.dataset.testid = 'compare-title';
    const pageLabel = el('label', 'rd-cmp-field');
    pageLabel.append(el('span', undefined, 'Page'));
    this.pageSelect = el('select', 'rd-cmp-input');
    this.pageSelect.dataset.testid = 'compare-page';
    this.pageSelect.addEventListener('change', () => this.showPage(this.pageSelect!.value));
    pageLabel.append(this.pageSelect);
    const legend = el('span', 'rd-cmp-legend');
    legend.setAttribute('aria-label', 'Legend');
    for (const k of CHANGE_KINDS) {
      const item = el('span', 'rd-cmp-legend-item');
      const sw = el('span', 'rd-cmp-swatch');
      sw.style.background = DIFF_COLORS[k];
      item.append(sw, document.createTextNode(DIFF_LABELS[k]));
      legend.append(item);
    }
    this.countsEl = el('span', 'rd-cmp-counts');
    this.countsEl.dataset.testid = 'compare-counts';
    const exp = el('details', 'rd-cmp-export');
    const summary = el('summary', 'rd-cmp-btn', 'Export ▾');
    summary.dataset.testid = 'compare-export';
    const menu = el('div', 'rd-cmp-export-menu');
    for (const [format, label] of [['csv', 'CSV'], ['xlsx', 'Excel (.xlsx)'], ['md', 'Markdown'], ['html', 'HTML (with images)']] as const) {
      const b = button('rd-cmp-export-item', label, () => {
        exp.open = false;
        void this.exportList(format);
      });
      b.dataset.format = format;
      menu.append(b);
    }
    exp.append(summary, menu);
    const close = button('rd-cmp-btn rd-cmp-btn-primary rd-cmp-close', 'Close', () => this.close(), 'Back to editing (Esc)');
    close.dataset.testid = 'compare-close';
    bar.append(badge, this.titleEl, pageLabel, legend, this.countsEl, exp, close);

    const body = el('div', 'rd-cmp-body');
    const hostWrap = el('div', 'rd-cmp-host-wrap');
    this.host = el('div', 'rd-cmp-host');
    this.host.dataset.testid = 'compare-graph';
    this.focusRing = el('div', 'rd-cmp-focus');
    this.focusRing.hidden = true;
    this.focusRing.setAttribute('aria-hidden', 'true');
    hostWrap.append(this.host);
    this.host.append(this.focusRing);
    const side = el('aside', 'rd-cmp-side');
    side.setAttribute('aria-label', 'Changes');
    side.dataset.testid = 'compare-list';
    const filters = el('div', 'rd-cmp-filters');
    const kindLabel = el('label', 'rd-cmp-field');
    kindLabel.append(el('span', undefined, 'Objects'));
    this.kindSelect = el('select', 'rd-cmp-input');
    this.kindSelect.dataset.testid = 'compare-filter-kind';
    this.kindSelect.addEventListener('change', () => this.renderList());
    kindLabel.append(this.kindSelect);
    const types = el('div', 'rd-cmp-types');
    types.setAttribute('role', 'group');
    types.setAttribute('aria-label', 'Change types');
    for (const k of CHANGE_KINDS) {
      const l = el('label', 'rd-cmp-check');
      const box = el('input');
      box.type = 'checkbox';
      box.checked = true;
      box.dataset.change = k;
      box.addEventListener('change', () => this.renderList());
      this.changeBoxes.set(k, box);
      l.append(box, document.createTextNode(` ${CHANGE_WORDS[k]}`));
      types.append(l);
    }
    filters.append(kindLabel, types);
    this.list = el('div', 'rd-cmp-list');
    side.append(el('h3', 'rd-cmp-side-title', 'Changes'), filters, this.list);
    body.append(hostWrap, side);
    wrapper.append(bar, body);
    this.graphContainer.append(wrapper);
    this.wrapper = wrapper;
  }

  /** Images of the changed pages for the HTML report (before / after with highlights). */
  private async pageImages(): Promise<PageImages[]> {
    const diff = this.diff;
    if (!diff) return [];
    const { renderXmlToSvgDocument } = await import('../diagram-image-export');
    const out: PageImages[] = [];
    for (const p of diff.pages) {
      if (p.status === 'unchanged' && !p.renamed) continue;
      const before = p.before ? await renderXmlToSvgDocument(p.before.xml).catch(() => '') : '';
      const after = await renderXmlToSvgDocument(pageHighlightXml(p)).catch(() => '');
      out.push({ pageKey: p.key, before, after });
    }
    return out;
  }

  async exportList(format: ChangeListFormat): Promise<string | null> {
    const diff = this.diff;
    const meta = this.meta;
    if (!diff || !meta) return null;
    const changes = filterChanges(diff.changes, this.filter());
    const base = `${fileBaseName(meta.title || 'diagram')}-changes`;
    try {
      let blob: Blob;
      if (format === 'csv') blob = new Blob([changeListCsv(changes)], { type: 'text/csv;charset=utf-8' });
      else if (format === 'xlsx') blob = new Blob([changeListXlsx(changes, meta) as BlobPart], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
      else if (format === 'md') blob = new Blob([changeListMarkdown(diff, changes, meta)], { type: 'text/markdown;charset=utf-8' });
      else blob = new Blob([changeListHtml(diff, changes, meta, await this.pageImages())], { type: 'text/html;charset=utf-8' });
      const fileName = `${base}.${format}`;
      downloadBlob(blob, fileName);
      globalNotificationManager.success(`Change list saved as ${fileName}`);
      return fileName;
    } catch (error) {
      globalNotificationManager.error(`Export failed: ${error instanceof Error ? error.message : String(error)}`);
      return null;
    }
  }

  handleKeydown(e: KeyboardEvent): boolean {
    if (!this.tabId) return false;
    const target = e.target as HTMLElement | null;
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') return false;
    if (e.key === 'Escape') {
      // an open Export menu closes first
      const open = this.wrapper?.querySelector<HTMLDetailsElement>('details[open]');
      e.preventDefault();
      if (open) open.open = false;
      else this.close();
      return true;
    }
    const typing = !!target && (target.tagName === 'INPUT' || target.tagName === 'SELECT' || target.tagName === 'TEXTAREA' || target.isContentEditable);
    if (typing) return true;
    if ((e.key === ' ' || e.key === 'Enter') && (target instanceof HTMLButtonElement || target?.tagName === 'SUMMARY')) return true;
    if (e.key === 'Tab' || e.key.startsWith('Arrow')) return true;
    // the hidden drawing must not be edited: everything else is swallowed
    if (e.ctrlKey || e.metaKey || e.altKey || e.key === 'Delete' || e.key === 'Backspace' || e.key.length === 1) e.preventDefault();
    return true;
  }
}
