/**
 * @file report-plan.ts
 * @brief Design report planner (pure): the sections, their order and choice, Polish / English
 *        titles, numbering, the table of contents entries and how many pages the contents need,
 *        and the contents' page numbers once the sections are laid out.
 */

export type ReportSectionId = 'cover' | 'toc' | 'sheets' | 'interlocking' | 'routes' | 'balises' | 'checks' | 'speed' | 'scenarios' | 'testSpec' | 'appendix';
export type ReportLang = 'pl' | 'en';

export interface ReportSectionDef {
  id: ReportSectionId;
  title: Record<ReportLang, string>;
  /** Dialog hint (English UI). */
  hint: string;
  /** Cover and contents stay first (not movable). */
  fixed?: boolean;
  /** Off unless chosen (stored choice without `disabled`: these are off). */
  defaultOff?: boolean;
}

/** The sections in their default order. */
export const REPORT_SECTIONS: readonly ReportSectionDef[] = [
  { id: 'cover', title: { pl: 'Strona tytułowa', en: 'Cover page' }, hint: 'Project, title block data, revision table, date', fixed: true },
  { id: 'toc', title: { pl: 'Spis treści', en: 'Contents' }, hint: 'Table of contents with page numbers', fixed: true },
  { id: 'sheets', title: { pl: 'Arkusze rysunkowe', en: 'Drawing sheets' }, hint: 'Every drawing page as its print sheet (frame, title block, legend)' },
  { id: 'interlocking', title: { pl: 'Tablica zależności i macierz konfliktów', en: 'Interlocking table and conflict matrix' }, hint: 'Routes with points, flank, overlap, aspects; conflicts' },
  { id: 'routes', title: { pl: 'Zestawienie przebiegów', en: 'Route table' }, hint: 'Routes, paths and conflicts' },
  { id: 'balises', title: { pl: 'Dane balis (ETCS)', en: 'Balise data (ETCS)' }, hint: 'Summary per balise group' },
  { id: 'checks', title: { pl: 'Wyniki sprawdzeń reguł', en: 'Rule check results' }, hint: 'Errors, warnings and notes with counts' },
  { id: 'speed', title: { pl: 'Profile prędkości', en: 'Speed profiles' }, hint: 'Speed / gradient profile and braking curves per route (simplified model)', defaultOff: true },
  { id: 'scenarios', title: { pl: 'Scenariusze', en: 'Scenarios' }, hint: 'Every scenario step: drawing, UML, text' },
  { id: 'testSpec', title: { pl: 'Specyfikacja testów', en: 'Test specification' }, hint: 'Test cases derived from the scenarios' },
  { id: 'appendix', title: { pl: 'Załącznik: wykazy obiektów', en: 'Appendix: object lists' }, hint: 'Signals, points, track sections with km' },
];

export const DEFAULT_ORDER: readonly ReportSectionId[] = REPORT_SECTIONS.map((s) => s.id);

export function sectionDef(id: ReportSectionId): ReportSectionDef {
  return REPORT_SECTIONS.find((s) => s.id === id)!;
}

/** Texts of the report pages (Polish / English, after the title block language). */
export const REPORT_TEXT: Record<ReportLang, Record<string, string>> = {
  pl: {
    report: 'Raport projektowy',
    page: 'Strona',
    of: 'z',
    generated: 'Wygenerowano',
    drawingNumber: 'Nr rysunku',
    revision: 'Rewizja',
    revisions: 'Tabela rewizji',
    titleBlock: 'Dane tabliczki',
    field: 'Pole',
    value: 'Wartość',
    none: 'Brak danych.',
    noRoutes: 'Rysunek nie zawiera przebiegów.',
    noBalises: 'Rysunek nie zawiera grup balis.',
    noIssues: 'Brak błędów i ostrzeżeń.',
    noScenarios: 'Brak scenariuszy z krokami.',
    noSheets: 'Brak stron rysunku.',
    noSpeed: 'Brak profili prędkości (rysunek nie zawiera przebiegów).',
    keyPoints: 'Punkty charakterystyczne',
    speedModel: 'Uproszczony model hamowania (podobny do ETCS), nie certyfikowana implementacja SUBSET-026 §3.13.',
    moreRoutes: 'Pominięto dalsze przebiegi',
    errors: 'Błędy',
    warnings: 'Ostrzeżenia',
    notes: 'Uwagi',
    severity: 'Waga',
    rule: 'Reguła',
    object: 'Obiekt',
    message: 'Opis',
    error: 'błąd',
    warning: 'ostrzeżenie',
    steps: 'kroków',
    sheet: 'Arkusz',
    legend: 'Legenda',
    signals: 'Sygnalizatory',
    points: 'Rozjazdy',
    sections: 'Odcinki torowe',
    conflictPairs: 'Pary konfliktowe',
    summary: 'Zestawienie',
    title: 'Tytuł',
    stepCount: 'Kroki',
    requirements: 'Wymagania',
    result: 'Wynik (OK/NOK)',
    testId: 'ID testu',
  },
  en: {
    report: 'Design report',
    page: 'Page',
    of: 'of',
    generated: 'Generated',
    drawingNumber: 'Drawing no.',
    revision: 'Revision',
    revisions: 'Revision table',
    titleBlock: 'Title block',
    field: 'Field',
    value: 'Value',
    none: 'No data.',
    noRoutes: 'The drawing has no routes.',
    noBalises: 'The drawing has no balise groups.',
    noIssues: 'No errors or warnings.',
    noScenarios: 'No scenario with steps.',
    noSheets: 'No drawing pages.',
    noSpeed: 'No speed profiles (the drawing has no routes).',
    keyPoints: 'Key points',
    speedModel: 'Simplified ETCS-like braking model, not a certified SUBSET-026 §3.13 implementation.',
    moreRoutes: 'Further routes left out',
    errors: 'Errors',
    warnings: 'Warnings',
    notes: 'Notes',
    severity: 'Severity',
    rule: 'Rule',
    object: 'Object',
    message: 'Message',
    error: 'error',
    warning: 'warning',
    steps: 'steps',
    sheet: 'Sheet',
    legend: 'Legend',
    signals: 'Signals',
    points: 'Points',
    sections: 'Track sections',
    conflictPairs: 'Conflicting pairs',
    summary: 'Summary',
    title: 'Title',
    stepCount: 'Steps',
    requirements: 'Requirements',
    result: 'Result (Pass/Fail)',
    testId: 'Test ID',
  },
};

export interface ReportChoice {
  /** All sections in the chosen order (cover and contents first). */
  order: ReportSectionId[];
  /** Sections switched off. */
  disabled: ReportSectionId[];
}

/** A stored / untrusted choice made valid: known ids once each, missing ones appended, fixed ones first. */
export function normalizeChoice(raw: unknown): ReportChoice {
  const r = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const known = new Set<string>(DEFAULT_ORDER);
  const seen = new Set<ReportSectionId>();
  const order: ReportSectionId[] = [];
  for (const id of Array.isArray(r.order) ? r.order : []) {
    if (typeof id === 'string' && known.has(id) && !seen.has(id as ReportSectionId)) {
      seen.add(id as ReportSectionId);
      order.push(id as ReportSectionId);
    }
  }
  for (const id of DEFAULT_ORDER) if (!seen.has(id)) order.push(id);
  const fixed = order.filter((id) => sectionDef(id).fixed);
  const movable = order.filter((id) => !sectionDef(id).fixed);
  const disabled = (Array.isArray(r.disabled) ? r.disabled : REPORT_SECTIONS.filter((d) => d.defaultOff).map((d) => d.id)).filter((id): id is ReportSectionId => typeof id === 'string' && known.has(id));
  return { order: [...fixed.sort((a, b) => DEFAULT_ORDER.indexOf(a) - DEFAULT_ORDER.indexOf(b)), ...movable], disabled: [...new Set(disabled)] };
}

/** Moves a movable section one place up (-1) or down (+1) among the movable ones. */
export function moveSection(choice: ReportChoice, id: ReportSectionId, delta: -1 | 1): ReportChoice {
  if (sectionDef(id).fixed) return choice;
  const order = [...choice.order];
  const i = order.indexOf(id);
  const j = i + delta;
  if (i < 0 || j < 0 || j >= order.length || sectionDef(order[j]).fixed) return choice;
  [order[i], order[j]] = [order[j], order[i]];
  return { ...choice, order };
}

/** The enabled sections in order. */
export function enabledSections(choice: ReportChoice): ReportSectionId[] {
  const off = new Set(choice.disabled);
  return choice.order.filter((id) => !off.has(id));
}

/** What the document has (sub-entries of the contents). */
export interface ReportInputs {
  sheets: string[];
  scenarios: string[];
  testCases: string[];
  appendix: string[];
  /** Speed profiles (one per route). */
  speed?: string[];
}

export interface TocEntry {
  /** Unique key (`<section>` or `<section>/<n>`), mapped to a page after layout. */
  key: string;
  level: 0 | 1;
  /** Display number ("3", "3.2"). */
  number: string;
  title: string;
}

export interface PlannedSection {
  id: ReportSectionId;
  number: string;
  title: string;
  /** Contents sub-entries (sheets, scenarios, test cases, appendix lists). */
  entries: TocEntry[];
}

/** The numbered body sections (cover and contents are not numbered) with their contents entries. */
export function planReport(sections: ReportSectionId[], inputs: ReportInputs, lang: ReportLang): PlannedSection[] {
  const body = sections.filter((id) => id !== 'cover' && id !== 'toc');
  return body.map((id, i) => {
    const number = String(i + 1);
    const sub = id === 'sheets' ? inputs.sheets : id === 'scenarios' ? inputs.scenarios : id === 'testSpec' ? inputs.testCases : id === 'appendix' ? inputs.appendix : id === 'speed' ? inputs.speed ?? [] : [];
    return {
      id,
      number,
      title: sectionDef(id).title[lang],
      entries: sub.map((title, k) => ({ key: `${id}/${k}`, level: 1 as const, number: `${number}.${k + 1}`, title })),
    };
  });
}

/** The contents lines in order: each section, then its sub-entries. */
export function tocEntries(planned: PlannedSection[]): TocEntry[] {
  return planned.flatMap((s) => [{ key: s.id, level: 0 as const, number: s.number, title: s.title }, ...s.entries]);
}

/** Pages the contents need: `firstPage` lines fit on the first (it has the title), `perPage` on the others. */
export function tocPageCount(lines: number, firstPage: number, perPage: number): number {
  if (lines <= firstPage) return 1;
  return 1 + Math.ceil((lines - firstPage) / Math.max(1, perPage));
}

/** The contents split over its pages (same rule as tocPageCount). */
export function paginateToc<T>(entries: T[], firstPage: number, perPage: number): T[][] {
  const pages: T[][] = [entries.slice(0, firstPage)];
  for (let i = firstPage; i < entries.length; i += perPage) pages.push(entries.slice(i, i + perPage));
  return pages;
}

/** Contents entries with their page numbers (entries without a laid-out page are dropped). */
export function resolveTocPages(entries: TocEntry[], pages: ReadonlyMap<string, number>): Array<TocEntry & { page: number }> {
  return entries.filter((e) => pages.has(e.key)).map((e) => ({ ...e, page: pages.get(e.key)! }));
}

/** "Strona 3 z 12" / "Page 3 of 12". */
export function pageLabel(lang: ReportLang, page: number, total: number): string {
  const t = REPORT_TEXT[lang];
  return `${t.page} ${page} ${t.of} ${total}`;
}

/** "<project> - design report.pdf" (characters files cannot carry replaced). */
export function reportFileName(projectName: string, ext: 'pdf' | 'html'): string {
  // eslint-disable-next-line no-control-regex
  const clean = projectName.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '_').trim() || 'diagram';
  return `${clean} - design report.${ext}`;
}
