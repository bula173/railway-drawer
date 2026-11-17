/**
 * Review model (src/review): edits, sanitizing of untrusted data, the `rdReview` attribute round
 * trip through a .drawio save / open and the tab cache, draw.io-style re-saves, and undo / redo of
 * review edits as model changes.
 */
import { describe, it, expect, afterEach } from 'vitest';
import type { Graph } from '@maxgraph/core';
import { UndoManager, InternalEvent } from '@maxgraph/core';
import { createTestGraph, cleanupTestGraph } from '../../__tests__/setup';
import { DiagramDocument } from '../../document/diagram-document';
import { registerDrawioCodecs } from '../../services/drawio-xml';
import {
  addThread,
  currentStatus,
  deleteThread,
  emptyReview,
  replyToThread,
  sanitizeReview,
  setReviewStatus,
  setThreadStatus,
  REVIEW_LIMITS,
  type ReviewData,
} from '../review-model';
import { REVIEW_ATTR, parseReviewAttribute, reviewAttributeValue } from '../project-section';
import { applyReviewData } from '../review-edit';

const T0 = '2026-11-17T10:00:00.000Z';
const T1 = '2026-11-17T11:30:00.000Z';
let seq = 0;
const ids = (prefix: string): string => `${prefix}${++seq}`;

function sample(): ReviewData {
  let data = emptyReview();
  const first = addThread(data, { pageId: 'p1', cellId: 's2' }, 'Is **S2** a 4-aspect signal?', { author: 'anna@example.com', at: T0, newId: ids });
  data = replyToThread(first.data, first.threadId, 'Yes, see\n- table 3\n- note <b>', { author: 'Jan Kowalski', at: T1, newId: ids });
  data = setThreadStatus(data, first.threadId, 'resolved', { author: 'anna@example.com', at: T1 });
  data = addThread(data, { pageId: 'p1', x: 120.5, y: 40 }, 'Point comment', { author: 'Jan Kowalski', at: T0, newId: ids }).data;
  data = setReviewStatus(data, { pageId: 'p1', cellId: 's2' }, 'needsChange', 'aspect count', { author: 'anna@example.com', at: T0 });
  data = setReviewStatus(data, { pageId: 'p1', cellId: 's2' }, 'accepted', '', { author: 'Jan Kowalski', at: T1 });
  data = setReviewStatus(data, { pageId: 'p1' }, 'toReview', 'whole page', { author: 'Jan Kowalski', at: T1 });
  return data;
}

const graphs: Graph[] = [];
function newDoc(): DiagramDocument {
  registerDrawioCodecs();
  const graph = createTestGraph();
  graphs.push(graph);
  return new DiagramDocument(graph);
}

afterEach(() => {
  while (graphs.length) cleanupTestGraph(graphs.pop()!);
});

describe('review model', () => {
  it('adds threads, replies, resolves and keeps the status history', () => {
    const data = sample();
    expect(data.threads).toHaveLength(2);
    const [t1, t2] = data.threads;
    expect(t1.target).toEqual({ pageId: 'p1', cellId: 's2' });
    expect(t1.comments.map((c) => c.author)).toEqual(['anna@example.com', 'Jan Kowalski']);
    expect(t1).toMatchObject({ status: 'resolved', resolvedBy: 'anna@example.com', resolvedAt: T1 });
    expect(t2.target).toEqual({ pageId: 'p1', x: 120.5, y: 40 });
    expect(currentStatus(data, { pageId: 'p1', cellId: 's2' })).toMatchObject({ status: 'accepted', by: 'Jan Kowalski' });
    expect(data.statuses[0].history.map((h) => h.status)).toEqual(['needsChange', 'accepted']);
    expect(currentStatus(data, { pageId: 'p1' })?.note).toBe('whole page');
    // reopen clears the resolver; delete removes the thread; the input is never mutated
    const reopened = setThreadStatus(data, t1.id, 'open', { author: 'x' });
    expect(reopened.threads[0].resolvedBy).toBeUndefined();
    expect(data.threads[0].status).toBe('resolved');
    expect(deleteThread(data, t2.id).threads).toHaveLength(1);
    expect(replyToThread(data, 'nope', 'x', { author: 'a' })).toBe(data);
  });

  it('sanitizes untrusted data: shapes, caps, ids, statuses, times and control characters', () => {
    const raw = {
      threads: [
        { id: 'a', target: { pageId: 'p', cellId: 'c1' }, status: 'weird', comments: [{ id: 'k', author: 'x'.repeat(500), at: 'not a date', text: 'ok\u0001\r\nline' }] },
        { id: 'a', target: { pageId: 'p' }, comments: [{ id: 'k', text: 'dup ids' }] },
        { id: 'b', target: { pageId: 'p' }, comments: [{ text: '   ' }] },
        { id: 'c', target: 'nope', comments: [{ text: 'x' }] },
        'garbage',
        { id: 'd', target: { pageId: 'p', x: Infinity, y: 2 }, comments: [{ text: 'y'.repeat(REVIEW_LIMITS.text + 50) }] },
      ],
      statuses: [
        { target: { pageId: 'p', cellId: 'c1' }, history: [{ status: 'accepted', by: 'm', at: T0, note: 'n' }, { status: 'bogus' }] },
        { target: { pageId: 'p', cellId: 'c1' }, history: [{ status: 'rejected' }] },
        { target: { pageId: 'p' }, history: [] },
      ],
      extra: '<script>',
    };
    const clean = sanitizeReview(raw);
    expect(clean.threads.map((t) => t.id)).toEqual(['a', 't2', 'd']);
    expect(clean.threads[0]).toMatchObject({ status: 'open' });
    expect(clean.threads[0].comments[0].author).toHaveLength(REVIEW_LIMITS.author);
    expect(clean.threads[0].comments[0].at).toBe('');
    expect(clean.threads[0].comments[0].text).toBe('ok\nline');
    expect(clean.threads[1].comments[0].id).not.toBe('k');
    expect(clean.threads[2].target).toEqual({ pageId: 'p' });
    expect(clean.threads[2].comments[0].text).toHaveLength(REVIEW_LIMITS.text);
    expect(clean.statuses).toHaveLength(1);
    expect(clean.statuses[0].history).toEqual([{ status: 'accepted', by: 'm', at: T0, note: 'n' }]);
    for (const bad of [null, 1, 'x', [], { threads: 'x', statuses: {} }]) expect(sanitizeReview(bad)).toEqual(emptyReview());
    expect(parseReviewAttribute('{not json')).toEqual(emptyReview());
  });

  it('round trips through a .drawio save / open, a draw.io-style re-save and the tab cache', async () => {
    const doc = newDoc();
    expect(doc.getProjectXml()).not.toContain(REVIEW_ATTR);
    const data = sample();
    doc.review.replace(data);
    const xml = doc.getProjectXml();
    const main = new DOMParser().parseFromString(xml, 'text/xml').getElementsByTagName('diagram')[0];
    const attr = main.getAttribute(REVIEW_ATTR)!;
    expect(JSON.parse(attr)).toMatchObject({ v: 1 });
    // newlines and markup survive as attribute text (escaped by the serializer)
    expect(xml).not.toContain('<b>');

    const doc2 = newDoc();
    doc2.applyParsedProject(await doc2.parseProjectXml(xml));
    expect(doc2.review.get()).toEqual(data);
    expect(doc2.getProjectXml().replace(/modified="[^"]*"/, '')).toBe(xml.replace(/modified="[^"]*"/, ''));

    // draw.io keeps unknown <diagram> attributes; it re-serializes with its own escaping (&#xa;)
    const drawioStyle = xml.replace(/&#10;/g, '&#xa;');
    const doc3 = newDoc();
    doc3.applyParsedProject(await doc3.parseProjectXml(drawioStyle));
    expect(doc3.review.get()).toEqual(data);

    // the tab cache
    const entry = JSON.parse(doc2.cacheEntryJson({ id: 't', name: 'x', now: 0, active: true }, undefined));
    const doc4 = newDoc();
    doc4.restoreCacheEntry(entry);
    expect(doc4.review.get()).toEqual(data);

    // a file without review data clears the tab's review
    const plain = newDoc().getProjectXml();
    doc2.applyParsedProject(await doc2.parseProjectXml(plain));
    expect(doc2.review.isEmpty()).toBe(true);
    expect(reviewAttributeValue(emptyReview())).toBe('');
  });

  it('review edits are model changes: undo / redo swap the data, listeners and the model change event fire', () => {
    const doc = newDoc();
    const model = doc.graph.getDataModel();
    const undo = new UndoManager();
    const listener = (_sender: unknown, evt: { getProperty(name: string): unknown }): void => undo.undoableEditHappened(evt.getProperty('edit') as never);
    model.addListener(InternalEvent.UNDO, listener);
    let changes = 0;
    model.addListener(InternalEvent.CHANGE, () => changes++);
    let notified = 0;
    doc.review.subscribe(() => notified++);

    const first = addThread(doc.review.get(), { pageId: 'p', cellId: '2' }, 'first', { author: 'a', at: T0 });
    applyReviewData(model, doc.review, first.data);
    const second = setThreadStatus(doc.review.get(), first.threadId, 'resolved', { author: 'b', at: T1 });
    applyReviewData(model, doc.review, second);
    expect(doc.review.peek().threads[0].status).toBe('resolved');
    expect(changes).toBe(2);
    expect(notified).toBe(2);

    undo.undo();
    expect(doc.review.peek().threads[0].status).toBe('open');
    undo.undo();
    expect(doc.review.isEmpty()).toBe(true);
    undo.redo();
    undo.redo();
    expect(doc.review.get()).toEqual(second);
  });
});
