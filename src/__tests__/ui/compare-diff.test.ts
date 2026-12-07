/**
 * Version comparison (src/ui/compare): page matching (id, name, added / removed / renamed,
 * compressed pages), the per-object change list with railway semantics (signal aspects, removed
 * track section, route points, parts of a symbol), bounds for "zoom to", the exports (CSV, .xlsx,
 * Markdown, HTML) and a large file (diff by id, linear).
 */
import { describe, it, expect } from 'vitest';
import { deflateRawSync } from 'node:zlib';
import { changeBounds, describePointsChange, diffDocuments, matchPages, pageHighlightXml, readComparable } from '../../ui/compare/document-diff';
import { changeListCsv, changeListHtml, changeListMarkdown, changeListTable, changeListXlsx, countsText } from '../../ui/compare/change-list';

const obj = (id: string, attrs: string, style: string, geo: string, parent = '1', edge = false): string =>
  `<object label="" id="${id}" ${attrs}><mxCell style="${style}" ${edge ? 'edge="1"' : 'vertex="1"'} parent="${parent}">${geo}</mxCell></object>`;
const box = (x: number, y: number, w = 20, h = 20): string => `<mxGeometry x="${x}" y="${y}" width="${w}" height="${h}" as="geometry"/>`;
const line = (x1: number, y1: number, x2: number, y2: number): string =>
  `<mxGeometry relative="1" as="geometry"><mxPoint x="${x1}" y="${y1}" as="sourcePoint"/><mxPoint x="${x2}" y="${y2}" as="targetPoint"/></mxGeometry>`;
const model = (cells: string): string => `<mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/>${cells}</root></mxGraphModel>`;
const diagram = (id: string, name: string, body: string): string => `<diagram id="${id}" name="${name}">${body}</diagram>`;
const mxfile = (...pages: string[]): string => `<mxfile host="railway-drawer">${pages.join('')}</mxfile>`;
const compress = (xml: string): string => deflateRawSync(Buffer.from(encodeURIComponent(xml))).toString('base64');

const SIGNAL = 'triangle;html=1;';
const TRACK = 'endArrow=none;html=1;strokeWidth=4;';

const BEFORE_MAIN = model(
  obj('s2', 'rdKind="signal" rdId="S2" rdAspects="3" rdDirection="nominal"', SIGNAL, box(100, 100)) +
    // a lamp of the signal symbol (a part)
    `<mxCell id="s2-lamp" value="" style="ellipse;fillColor=#ff0000;" vertex="1" parent="s2">${box(2, 2, 6, 6)}</mxCell>` +
    obj('tc3', 'rdKind="trackSection" rdId="TC3"', TRACK, line(0, 200, 300, 200), '1', true) +
    obj('r2', 'rdKind="route" rdId="R2" rdEntry="S1" rdExit="S2" rdPoints="W1:normal, W2:reverse"', 'endArrow=none;', line(0, 0, 50, 0), '1', true) +
    `<mxCell id="h1" value="Hut" style="shape=hexagon;" vertex="1" parent="1">${box(400, 40, 60, 40)}</mxCell>` +
    `<mxCell id="n1" value="Note A" style="text;html=1;" vertex="1" parent="1">${box(10, 300, 80, 20)}</mxCell>`
);
const AFTER_MAIN = model(
  obj('s2', 'rdKind="signal" rdId="S2" rdAspects="4" rdDirection="nominal"', SIGNAL, box(100, 100)) +
    `<mxCell id="s2-lamp" value="" style="ellipse;fillColor=#00ff00;" vertex="1" parent="s2">${box(2, 2, 6, 6)}</mxCell>` +
    obj('r2', 'rdKind="route" rdId="R2" rdEntry="S1" rdExit="S2" rdPoints="W1:reverse, W3:normal"', 'endArrow=none;', line(0, 0, 50, 0), '1', true) +
    `<mxCell id="h1" value="Hut" style="shape=hexagon;" vertex="1" parent="1">${box(480, 40, 60, 40)}</mxCell>` +
    `<mxCell id="n1" value="Note B" style="text;html=1;fontColor=#0000ff;" vertex="1" parent="1">${box(10, 300, 80, 20)}</mxCell>` +
    obj('bg9', 'rdKind="baliseGroup" rdId="BG9"', 'rounded=1;', box(200, 90))
);

const BEFORE = mxfile(
  diagram('main', 'Station', BEFORE_MAIN),
  diagram('p2', 'Old name', model(`<mxCell id="a" value="A" style="rounded=1;" vertex="1" parent="1">${box(0, 0)}</mxCell>`)),
  diagram('p3', 'Gone', model(`<mxCell id="g" value="G" style="" vertex="1" parent="1">${box(0, 0)}</mxCell>`))
);
const AFTER = mxfile(
  diagram('main', 'Station', AFTER_MAIN),
  `<diagram id="p2" name="New name">${compress(model(`<mxCell id="a" value="A" style="rounded=1;" vertex="1" parent="1">${box(0, 0)}</mxCell>`))}</diagram>`,
  diagram('p4', 'Added', model(`<mxCell id="x" value="X" style="" vertex="1" parent="1">${box(0, 0)}</mxCell>`))
);

describe('document diff', () => {
  it('reads every drawing page (compressed too) and matches pages by id, then name, then the main pages', async () => {
    const after = await readComparable(AFTER);
    expect(after.pages.map((p) => [p.id, p.name, p.index])).toEqual([
      ['main', 'Station', 0],
      ['p2', 'New name', 1],
      ['p4', 'Added', 2],
    ]);
    expect(after.pages[1].xml).toContain('<mxCell id="a"');
    const page = (id: string, name: string, index: number): { id: string; name: string; index: number; xml: string } => ({ id, name, index, xml: '' });
    const pairs = matchPages([page('a', 'One', 0), page('', 'Two', 1), page('c', 'Three', 2)], [page('x', 'Main', 0), page('', 'Two', 1), page('n', 'New', 2)]);
    expect(pairs.map(([b, a]) => [b?.name ?? null, a?.name ?? null])).toEqual([
      ['One', 'Main'],
      ['Two', 'Two'],
      ['Three', null],
      [null, 'New'],
    ]);
  });

  it('lists page and object changes with railway semantics, grouped by object', async () => {
    const diff = diffDocuments(await readComparable(BEFORE), await readComparable(AFTER));
    expect(diff.pages.map((p) => [p.name, p.status, p.renamed])).toEqual([
      ['Station', 'changed', false],
      ['New name', 'unchanged', true],
      ['Gone', 'removed', false],
      ['Added', 'added', false],
    ]);
    const summaries = diff.changes.map((c) => c.summary);
    expect(summaries.slice(0, 3)).toEqual(['Page "Old name" renamed to "New name"', 'Page "Gone" removed', 'Page "Added" added']);
    const main = diff.pages[0].objects;
    const by = (title: string) => main.find((c) => c.title === title)!;
    // the lamp's colour is a part of S2, not an object of its own
    expect(by('S2')).toMatchObject({ objectKind: 'signal', kindLabel: 'Signal', change: 'changed' });
    expect(by('S2').summary).toBe('S2: aspects 3 → 4, part ellipse s2-lamp changed');
    expect(main.some((c) => c.cellId === 's2-lamp')).toBe(false);
    expect(by('TC3').summary).toBe('TC3 removed');
    expect(by('Route R2').summary).toBe('Route R2: points W1 normal → reverse, points W3 added (normal), points W2 removed');
    expect(by('BG9')).toMatchObject({ change: 'added', summary: 'BG9 added' });
    expect(by('Hut')).toMatchObject({ objectKind: 'shape', change: 'moved', summary: 'Hut: moved' });
    expect(by('Note B').summary).toBe('Note B: label "Note A" → "Note B", style (fontColor)');
    // railway objects first (catalogue order), then the others
    expect(main.map((c) => c.title)).toEqual(['S2', 'BG9', 'TC3', 'Route R2', 'Hut', 'Note B']);
    expect(diff.counts).toEqual({ added: 3, removed: 3, moved: 1, changed: 4 });
    // highlight copy of the newer page: own top layer, the removed track section as a ghost
    const hl = pageHighlightXml(diff.pages[0]);
    expect(hl).toContain('rd-diff-layer');
    expect(hl).toContain('rdDiff=removed');
    // zoom targets: the old place of a removed object, the new place of a moved one
    expect(changeBounds(diff.pages[0], by('TC3'))).toEqual({ x: 0, y: 200, width: 300, height: 0 });
    expect(changeBounds(diff.pages[0], by('Hut'))).toEqual({ x: 480, y: 40, width: 60, height: 40 });
    expect(changeBounds(diff.pages[0], diff.changes[0])).toBeNull();
  });

  it('describes points lists and identical files', async () => {
    expect(describePointsChange('W1:N', 'W1:R')).toEqual(['points W1 normal → reverse']);
    expect(describePointsChange('garbage', 'other')).toEqual(['points garbage → other']);
    const same = diffDocuments(await readComparable(BEFORE), await readComparable(BEFORE));
    expect(same.changes).toEqual([]);
    expect(same.pages.every((p) => p.status === 'unchanged')).toBe(true);
  });

  it('exports the change list as CSV, .xlsx, Markdown and HTML', async () => {
    const diff = diffDocuments(await readComparable(BEFORE), await readComparable(AFTER));
    const meta = { title: 'Station', beforeLabel: 'Station.drawio (saved)', afterLabel: 'Current drawing', at: '2026-11-17 10:00' };
    const table = changeListTable(diff.changes);
    expect(table.columns).toEqual(['No.', 'Page', 'Object', 'Kind', 'Change', 'Details']);
    const csv = changeListCsv(diff.changes);
    expect(csv.startsWith('﻿No.,Page,Object,Kind,Change,Details\r\n')).toBe(true);
    expect(csv).toContain('Station,S2,Signal,Changed,aspects 3 → 4; part ellipse s2-lamp changed');
    expect(csv).toContain('Station,TC3,Track section,Removed,');
    const xlsx = changeListXlsx(diff.changes, meta);
    expect(String.fromCharCode(xlsx[0], xlsx[1])).toBe('PK');
    const md = changeListMarkdown(diff, diff.changes, meta);
    expect(md).toContain('# Change list — Station');
    expect(md).toContain('## Page "Station"');
    expect(md).toMatch(/\| \d+ \| Route R2 \| Route \| Changed \| points W1 normal → reverse; points W3 added \(normal\); points W2 removed \|/);
    expect(md).toContain('## Page "Gone" (removed)');
    const html = changeListHtml(diff, diff.changes, meta, [{ pageKey: diff.pages[0].key, before: '<svg xmlns="http://www.w3.org/2000/svg"/>', after: '<svg xmlns="http://www.w3.org/2000/svg"><g/></svg>' }]);
    expect(html).toContain("Content-Security-Policy");
    expect(html).not.toMatch(/<script/i);
    expect(html.match(/<img /g)).toHaveLength(2);
    expect(html).toContain('Route R2');
    expect(countsText([])).toBe('none');
    // markup in names is escaped
    const evil = { ...diff.changes[0], title: '<img src=x onerror=alert(1)>', details: ['a|b'] };
    expect(changeListHtml(diff, [evil], meta)).not.toContain('<img src=x');
    expect(changeListMarkdown(diff, [evil], meta)).toContain('a\\|b');
  });

  it('compares large files by id in linear time', async () => {
    const cells = (n: number, dx: number): string => {
      const parts: string[] = [];
      for (let i = 0; i < n; i++) parts.push(`<mxCell id="c${i}" value="Box ${i}" style="rounded=1;" vertex="1" parent="1">${box((i % 100) * 30 + (i % 50 === 0 ? dx : 0), Math.floor(i / 100) * 30)}</mxCell>`);
      return parts.join('');
    };
    const big = 8000;
    const before = mxfile(diagram('m', 'Big', model(cells(big, 0))));
    const after = mxfile(diagram('m', 'Big', model(cells(big, 7))));
    const t0 = performance.now();
    const diff = diffDocuments(await readComparable(before), await readComparable(after));
    const ms = performance.now() - t0;
    expect(diff.counts.moved).toBe(big / 50);
    // generous bound for a loaded CI machine; quadratic matching would take minutes
    expect(ms).toBeLessThan(20_000);
  }, 60_000);
});
