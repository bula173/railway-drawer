/**
 * Design report planner (report-plan.ts): stored choice made valid, moving sections, numbering,
 * contents entries, contents page count / pagination and page numbers, labels and file name.
 */
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_ORDER,
  enabledSections,
  moveSection,
  normalizeChoice,
  pageLabel,
  paginateToc,
  planReport,
  reportFileName,
  resolveTocPages,
  tocEntries,
  tocPageCount,
} from '../report-plan';

const inputs = { sheets: ['Arkusz 1: Stacja', 'Arkusz 2: Szlak'], scenarios: ['Wjazd'], testCases: ['TC-001 Wjazd'], appendix: ['Sygnalizatory', 'Rozjazdy'], speed: ['R1'] };

describe('normalizeChoice', () => {
  it('defaults: every section in the default order, speed profiles off', () => {
    const c = normalizeChoice(null);
    expect(c.order).toEqual([...DEFAULT_ORDER]);
    expect(c.disabled).toEqual(['speed']);
    expect(enabledSections(c)).not.toContain('speed');
  });

  it('keeps known ids once, appends missing ones, puts cover and contents first', () => {
    const c = normalizeChoice({ order: ['appendix', 'toc', 'bogus', 'appendix', 'cover', 'sheets'], disabled: ['routes', 'nope', 'routes'] });
    expect(c.order.slice(0, 4)).toEqual(['cover', 'toc', 'appendix', 'sheets']);
    expect(new Set(c.order).size).toBe(DEFAULT_ORDER.length);
    expect(c.disabled).toEqual(['routes']);
    // an explicit (empty) disabled list turns the speed profiles on
    expect(normalizeChoice({ disabled: [] }).disabled).toEqual([]);
  });
});

describe('moveSection', () => {
  it('moves among the movable sections only', () => {
    const c = normalizeChoice({ disabled: [] });
    const down = moveSection(c, 'sheets', 1);
    expect(down.order.indexOf('interlocking')).toBeLessThan(down.order.indexOf('sheets'));
    // sheets is the first movable section: up would pass the contents
    expect(moveSection(c, 'sheets', -1)).toBe(c);
    expect(moveSection(c, 'cover', 1)).toBe(c);
    expect(moveSection(c, 'appendix', 1)).toBe(c);
  });
});

describe('planReport / contents', () => {
  it('numbers the body sections and their sub-entries', () => {
    const planned = planReport(['cover', 'toc', 'sheets', 'checks', 'speed', 'appendix'], inputs, 'pl');
    expect(planned.map((s) => [s.number, s.title])).toEqual([
      ['1', 'Arkusze rysunkowe'],
      ['2', 'Wyniki sprawdzeń reguł'],
      ['3', 'Profile prędkości'],
      ['4', 'Załącznik: wykazy obiektów'],
    ]);
    const entries = tocEntries(planned);
    expect(entries.map((e) => e.number)).toEqual(['1', '1.1', '1.2', '2', '3', '3.1', '4', '4.1', '4.2']);
    expect(entries.find((e) => e.number === '4.2')).toMatchObject({ key: 'appendix/1', level: 1, title: 'Rozjazdy' });
    expect(planReport(['sheets'], inputs, 'en')[0].title).toBe('Drawing sheets');
  });

  it('counts and splits the contents pages the same way', () => {
    expect(tocPageCount(0, 30, 40)).toBe(1);
    expect(tocPageCount(30, 30, 40)).toBe(1);
    expect(tocPageCount(31, 30, 40)).toBe(2);
    expect(tocPageCount(110, 30, 40)).toBe(3);
    const lines = Array.from({ length: 110 }, (_, i) => i);
    const pages = paginateToc(lines, 30, 40);
    expect(pages.map((p) => p.length)).toEqual([30, 40, 40]);
    expect(pages.length).toBe(tocPageCount(lines.length, 30, 40));
  });

  it('gives the entries their laid-out pages and drops those without one', () => {
    const entries = tocEntries(planReport(['sheets', 'checks'], inputs, 'en'));
    const resolved = resolveTocPages(entries, new Map([['sheets', 3], ['sheets/0', 4], ['sheets/1', 5], ['checks', 6]]));
    expect(resolved.map((e) => `${e.number}@${e.page}`)).toEqual(['1@3', '1.1@4', '1.2@5', '2@6']);
  });
});

describe('labels', () => {
  it('page x of y and the file name', () => {
    expect(pageLabel('pl', 3, 12)).toBe('Strona 3 z 12');
    expect(pageLabel('en', 1, 2)).toBe('Page 1 of 2');
    expect(reportFileName('Łódź: węzeł/A', 'pdf')).toBe('Łódź_ węzeł_A - design report.pdf');
    expect(reportFileName('  ', 'html')).toBe('diagram - design report.html');
  });
});
