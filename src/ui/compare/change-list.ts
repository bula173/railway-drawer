/**
 * @file change-list.ts
 * @brief The change list of a version comparison ("lista zmian do protokołu") as a table, CSV,
 *        .xlsx, Markdown and a self-contained HTML page with before / after images per page.
 *        Pure string / byte builders (the compare view renders the images and downloads).
 */
import { tableToCsv, type Table } from '../../railway/report';
import { buildXlsx } from '../../railway/xlsx';
import { escapeHtml } from '../../scenarios/markdown';
import { DIFF_COLORS, DIFF_LABELS } from '../../scenarios/scenario-diff';
import type { CellChangeKind } from '../../scenarios/scenario-diff';
import type { DocumentDiff, ObjectChange } from './document-diff';

export interface CompareMeta {
  /** Diagram / file name. */
  title: string;
  /** The older version ("Station.drawio (GitLab a1b2c3d)"). */
  beforeLabel: string;
  /** The newer version ("Current drawing"). */
  afterLabel: string;
  /** ISO time of the comparison. */
  at: string;
}

export const CHANGE_WORDS: Record<CellChangeKind, string> = { added: 'Added', removed: 'Removed', moved: 'Moved', changed: 'Changed' };

export const CHANGE_LIST_COLUMNS = ['No.', 'Page', 'Object', 'Kind', 'Change', 'Details'];

/** One row per object change (pages first, then each page's objects). */
export function changeListTable(changes: readonly ObjectChange[]): Table {
  return {
    title: 'Change list',
    columns: CHANGE_LIST_COLUMNS,
    rows: changes.map((c, i) => [i + 1, c.pageName, c.title, c.kindLabel, CHANGE_WORDS[c.change], c.details.join('; ')]),
  };
}

function metaRows(meta: CompareMeta): Table {
  return {
    title: 'Comparison',
    columns: ['Item', 'Value'],
    rows: [
      ['Diagram', meta.title],
      ['Before (older version)', meta.beforeLabel],
      ['After (newer version)', meta.afterLabel],
      ['Compared at', meta.at],
    ],
  };
}

export function changeListCsv(changes: readonly ObjectChange[]): string {
  return tableToCsv(changeListTable(changes));
}

/** Workbook: "Change list" + "Comparison" (what was compared). */
export function changeListXlsx(changes: readonly ObjectChange[], meta: CompareMeta): Uint8Array {
  return buildXlsx([changeListTable(changes), metaRows(meta)]);
}

function mdCell(text: string): string {
  return text.replace(/\\/g, '\\\\').replace(/\|/g, '\\|').replace(/\r?\n/g, ' ').replace(/([*_`[\]<>])/g, '\\$1');
}

/** Markdown protocol: heading, what was compared, counts, one table per page. */
export function changeListMarkdown(diff: DocumentDiff, changes: readonly ObjectChange[], meta: CompareMeta): string {
  const lines: string[] = [];
  lines.push(`# Change list — ${mdCell(meta.title)}`, '');
  lines.push(`- Before: ${mdCell(meta.beforeLabel)}`, `- After: ${mdCell(meta.afterLabel)}`, `- Compared: ${mdCell(meta.at)}`);
  lines.push(`- Changes: ${countsText(changes)}`, '');
  if (changes.length === 0) {
    lines.push('No changes.', '');
    return lines.join('\n');
  }
  const byPage = new Map<string, ObjectChange[]>();
  for (const c of changes) {
    if (!byPage.has(c.pageKey)) byPage.set(c.pageKey, []);
    byPage.get(c.pageKey)!.push(c);
  }
  let n = 0;
  for (const page of diff.pages) {
    const rows = byPage.get(page.key);
    if (!rows) continue;
    lines.push(`## Page "${mdCell(page.name)}"${page.status === 'added' ? ' (added)' : page.status === 'removed' ? ' (removed)' : ''}`, '');
    lines.push('| No. | Object | Kind | Change | Details |', '|---:|---|---|---|---|');
    for (const c of rows) lines.push(`| ${++n} | ${mdCell(c.title)} | ${mdCell(c.kindLabel)} | ${CHANGE_WORDS[c.change]} | ${mdCell(c.details.join('; '))} |`);
    lines.push('');
  }
  return lines.join('\n');
}

/** "2 added, 1 removed, 3 changed" ('' -> "none"). */
export function countsText(changes: readonly ObjectChange[]): string {
  const counts: Record<CellChangeKind, number> = { added: 0, removed: 0, moved: 0, changed: 0 };
  for (const c of changes) counts[c.change]++;
  const text = (Object.keys(counts) as CellChangeKind[])
    .filter((k) => counts[k] > 0)
    .map((k) => `${counts[k]} ${k}`)
    .join(', ');
  return text || 'none';
}

/** Images of one page for the HTML report (SVG documents; '' = none). */
export interface PageImages {
  pageKey: string;
  before: string;
  after: string;
}

function toBase64Utf8(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

const STYLE = `
body{font-family:system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;color:#1a1a1a;background:#fff;margin:24px;line-height:1.4}
h1{font-size:22px;margin:0 0 8px}h2{font-size:17px;margin:28px 0 8px;break-before:auto}
dl{display:grid;grid-template-columns:max-content 1fr;gap:2px 12px;margin:0 0 16px}dt{font-weight:600}dd{margin:0}
table{border-collapse:collapse;width:100%;font-size:13px;margin:8px 0 16px}th,td{border:1px solid #bbb;padding:4px 6px;text-align:left;vertical-align:top}
th{background:#eee}.k{display:inline-block;width:10px;height:10px;border-radius:2px;margin-right:6px;vertical-align:middle}
.imgs{display:grid;grid-template-columns:1fr 1fr;gap:12px}.imgs figure{margin:0;border:1px solid #ccc;padding:6px}
.imgs img{max-width:100%;height:auto;display:block}.imgs figcaption{font-size:12px;color:#444;margin-bottom:4px}
.legend span{margin-right:14px;font-size:12px}section{break-inside:avoid-page}
@media print{body{margin:0}.imgs{grid-template-columns:1fr 1fr}}`;

/**
 * One self-contained HTML page (no scripts, CSP meta): what was compared, the change list, and per
 * changed page the older drawing next to the newer one with the change highlights.
 */
export function changeListHtml(diff: DocumentDiff, changes: readonly ObjectChange[], meta: CompareMeta, images: readonly PageImages[] = []): string {
  const e = escapeHtml;
  const legend = (Object.keys(DIFF_COLORS) as CellChangeKind[])
    .map((k) => `<span><i class="k" style="background:${DIFF_COLORS[k]}"></i>${e(DIFF_LABELS[k])}</span>`)
    .join('');
  const row = (c: ObjectChange, i: number): string =>
    `<tr><td>${i + 1}</td><td>${e(c.pageName)}</td><td>${e(c.title)}</td><td>${e(c.kindLabel)}</td>` +
    `<td><i class="k" style="background:${DIFF_COLORS[c.change]}"></i>${CHANGE_WORDS[c.change]}</td><td>${e(c.details.join('; '))}</td></tr>`;
  const imageByPage = new Map(images.map((im) => [im.pageKey, im]));
  const pageSections = diff.pages
    .filter((p) => p.status !== 'unchanged' || p.renamed)
    .map((p) => {
      const im = imageByPage.get(p.key);
      const fig = (svg: string, caption: string): string =>
        svg
          ? `<figure><figcaption>${e(caption)}</figcaption><img alt="${e(caption)}" src="data:image/svg+xml;base64,${toBase64Utf8(svg)}"></figure>`
          : `<figure><figcaption>${e(caption)}</figcaption><p>—</p></figure>`;
      const imgs = im ? `<div class="imgs">${fig(im.before, `Before: ${meta.beforeLabel}`)}${fig(im.after, `After: ${meta.afterLabel} (changes highlighted)`)}</div>` : '';
      return `<section><h2>Page "${e(p.name)}" — ${e(p.status)}${p.renamed ? ` (renamed from "${e(p.before!.name)}")` : ''}</h2>${imgs}</section>`;
    })
    .join('');
  return (
    '<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">' +
    `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'">` +
    `<meta name="viewport" content="width=device-width, initial-scale=1"><title>${e(`Change list — ${meta.title}`)}</title><style>${STYLE}</style></head><body>` +
    `<h1>Change list — ${e(meta.title)}</h1>` +
    `<dl><dt>Before</dt><dd>${e(meta.beforeLabel)}</dd><dt>After</dt><dd>${e(meta.afterLabel)}</dd><dt>Compared</dt><dd>${e(meta.at)}</dd>` +
    `<dt>Changes</dt><dd>${e(countsText(changes))}</dd></dl>` +
    `<p class="legend">${legend}</p>` +
    (changes.length
      ? `<table><thead><tr>${CHANGE_LIST_COLUMNS.map((c) => `<th>${e(c)}</th>`).join('')}</tr></thead><tbody>${changes.map(row).join('')}</tbody></table>`
      : '<p>No changes.</p>') +
    pageSections +
    '</body></html>'
  );
}
