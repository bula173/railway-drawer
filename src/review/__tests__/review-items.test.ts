/**
 * Review panel / record model (src/review/review-items.ts): items per object / page / point with
 * railway names, filters, counts, the record table; and the exports (src/ui/review/review-export.ts:
 * CSV, .xlsx, PDF).
 */
import { describe, expect, it } from 'vitest';
import { addThread, emptyReview, replyToThread, setReviewStatus, setThreadStatus } from '../review-model';
import type { ReviewData } from '../review-model';
import { DEFAULT_FILTER, filterItems, reviewCounts, reviewItems, reviewRecordTable } from '../review-items';
import { reviewRecordCsv, reviewRecordFile, reviewRecordXlsx } from '../../ui/review/review-export';

const pages = [
  { id: 'main', name: 'Station' },
  { id: 'p2', name: 'Detail' },
];
const names = (pageId: string, cellId: string): { title: string; kindLabel: string } | null =>
  pageId === 'main' && cellId === 's2' ? { title: 'S2', kindLabel: 'Signal' } : pageId === 'main' && cellId === 'r1' ? { title: 'Route R1', kindLabel: 'Route' } : null;

let n = 0;
const ctx = (author: string, at: string): { author: string; at: string; newId: (p: string) => string } => ({ author, at, newId: (p) => `${p}${++n}` });

function sample(): ReviewData {
  let data = emptyReview();
  const a = addThread(data, { pageId: 'main', cellId: 's2' }, 'Aspect **4** needed?', ctx('anna@example.com', '2026-01-02T10:00:00.000Z'));
  data = replyToThread(a.data, a.threadId, 'Yes, see SRS-12', ctx('jan', '2026-01-02T11:00:00.000Z'));
  const b = addThread(data, { pageId: 'main' }, 'Title block missing', ctx('jan', '2026-01-03T09:00:00.000Z'));
  data = setThreadStatus(b.data, b.threadId, 'resolved', ctx('anna@example.com', '2026-01-03T10:00:00.000Z'));
  data = addThread(data, { pageId: 'p2', x: 40, y: 60 }, 'Łącznik here', ctx('jan', '2026-01-04T09:00:00.000Z')).data;
  data = addThread(data, { pageId: 'main', cellId: 'gone' }, 'Deleted one', ctx('jan', '2026-01-04T09:30:00.000Z')).data;
  data = setReviewStatus(data, { pageId: 'main', cellId: 'r1' }, 'needsChange', 'flank W3', ctx('anna@example.com', '2026-01-05T09:00:00.000Z'));
  data = setReviewStatus(data, { pageId: 'main', cellId: 'r1' }, 'accepted', '', ctx('anna@example.com', '2026-01-06T09:00:00.000Z'));
  return data;
}

describe('review items', () => {
  it('groups threads and statuses per target with railway names, page item first, point threads apart', () => {
    const items = reviewItems(sample(), pages, names);
    expect(items.map((i) => i.title)).toEqual(['Page "Station"', 'Object gone', 'Route R1', 'S2', 'Point (40, 60)']);
    const s2 = items.find((i) => i.title === 'S2')!;
    expect(s2.kindLabel).toBe('Signal');
    expect(s2.threads).toHaveLength(1);
    expect(s2.threads[0].comments).toHaveLength(2);
    expect(s2.openThreads).toBe(1);
    const r1 = items.find((i) => i.cellId === 'r1')!;
    expect(r1.status?.status).toBe('accepted');
    expect(r1.history.map((h) => h.status)).toEqual(['needsChange', 'accepted']);
    expect(items.find((i) => i.cellId === 'gone')!.missing).toBe(true);
    expect(items.find((i) => i.point)!.pageName).toBe('Detail');
  });

  it('filters by page, thread state and status; counts', () => {
    const items = reviewItems(sample(), pages, names);
    expect(filterItems(items, { ...DEFAULT_FILTER, page: 'p2' }).map((i) => i.kindLabel)).toEqual(['Point']);
    expect(filterItems(items, { ...DEFAULT_FILTER, threads: 'open' }).map((i) => i.title)).toEqual(['Object gone', 'S2', 'Point (40, 60)']);
    expect(filterItems(items, { ...DEFAULT_FILTER, threads: 'resolved' }).map((i) => i.title)).toEqual(['Page "Station"']);
    expect(filterItems(items, { ...DEFAULT_FILTER, status: 'accepted' }).map((i) => i.title)).toEqual(['Route R1']);
    expect(filterItems(items, { ...DEFAULT_FILTER, status: 'unset' })).toHaveLength(4);
    const c = reviewCounts(items);
    expect(c.open).toBe(3);
    expect(c.resolved).toBe(1);
    expect(c.statuses.accepted).toBe(1);
  });

  it('record table: status history then comments, one row each', () => {
    const t = reviewRecordTable(reviewItems(sample(), pages, names));
    expect(t.columns).toEqual(['No.', 'Page', 'Object', 'Kind', 'Entry', 'Thread', 'Status', 'Author', 'Time', 'Text']);
    const r1 = t.rows.filter((r) => r[2] === 'Route R1');
    expect(r1.map((r) => [r[4], r[6], r[9]])).toEqual([
      ['Status', 'Needs change', 'flank W3'],
      ['Status', 'Accepted', ''],
    ]);
    const s2 = t.rows.filter((r) => r[2] === 'S2');
    expect(s2.map((r) => [r[4], r[5], r[7]])).toEqual([
      ['Comment', 'Open', 'anna@example.com'],
      ['Reply', 'Open', 'jan'],
    ]);
    expect(t.rows.find((r) => r[2] === 'Page "Station"')![5]).toBe('Resolved by anna@example.com');
    expect(t.rows.find((r) => r[2] === 'Object gone (deleted)')).toBeTruthy();
    expect(t.rows.map((r) => r[0])).toEqual(t.rows.map((_, i) => i + 1));
  });
});

describe('review record exports', () => {
  const items = reviewItems(sample(), pages, names);
  const meta = { title: 'Station A', at: '2026-01-07T12:00:00.000Z' };

  it('CSV with header, quoting and Polish letters', () => {
    const csv = reviewRecordCsv(items);
    expect(csv.startsWith('﻿No.,Page,Object,Kind,Entry,Thread,Status,Author,Time,Text')).toBe(true);
    expect(csv).toContain('"Yes, see SRS-12"');
    expect(csv).toContain('Łącznik here');
  });

  it('XLSX workbook (zip) with the record and a summary sheet', () => {
    const bytes = reviewRecordXlsx(items, meta);
    expect(bytes[0]).toBe(0x50);
    expect(bytes[1]).toBe(0x4b);
    const text = new TextDecoder('latin1').decode(bytes);
    expect(text).toContain('xl/worksheets/sheet2.xml');
  });

  it('PDF and file names per format', async () => {
    const pdf = await reviewRecordFile('pdf', items, meta, { loadFonts: async () => null });
    expect(pdf.fileName).toBe('Station A-review.pdf');
    const head = new TextDecoder().decode(new Uint8Array(await pdf.blob.arrayBuffer()).slice(0, 5));
    expect(head).toBe('%PDF-');
    expect((await reviewRecordFile('csv', items, meta)).fileName).toBe('Station A-review.csv');
    expect((await reviewRecordFile('xlsx', [], meta)).blob.size).toBeGreaterThan(100);
  });
});
