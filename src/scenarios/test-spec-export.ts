/**
 * @file test-spec-export.ts
 * @brief Test specification (test-spec.ts) as tables (XLSX: a summary sheet + one sheet per test
 *        case), CSV (one row per test step) and Markdown. Every format has empty Pass/Fail and
 *        comment columns for the test run. The XLSX writer (railway/xlsx.ts) is loaded by the caller.
 */
import type { Table } from '../railway/report';
import { tableToCsv } from '../railway/report';
import type { TestCase, TestSpec, TestStepRow } from './test-spec';

export const RESULT_COLUMN = 'Result (Pass/Fail)';

export const SUMMARY_COLUMNS = ['Test ID', 'Title', 'Objective', 'Steps', 'Requirements', RESULT_COLUMN, 'Executed by', 'Date', 'Comment'];
export const CASE_COLUMNS = ['Step', 'Given', 'When', 'Then', 'Expected result', 'Requirements', RESULT_COLUMN, 'Actual result / comment'];
export const CSV_COLUMNS = ['Test ID', 'Title', 'Objective', 'Preconditions', 'Case requirements', 'Step', 'Given', 'When', 'Then', 'Expected result', 'Step requirements', RESULT_COLUMN, 'Comment'];

/** The When cell: the action, then the state changes as bullet lines. */
export function whenText(step: TestStepRow): string {
  return [step.when, ...step.changes.map((c) => `• ${c}`)].join('\n');
}

/** The Then cell: the expected states, one per line. */
export function thenText(step: TestStepRow): string {
  return step.then.join('\n');
}

function caseTable(c: TestCase, includeUml: boolean): Table {
  const columns = includeUml ? [...CASE_COLUMNS.slice(0, 6), 'UML (PlantUML)', ...CASE_COLUMNS.slice(6)] : CASE_COLUMNS;
  const pre = ['Preconditions', c.preconditions.join('\n'), '', '', '', c.requirements.join(', ')];
  const rows = [
    [...pre, ...(includeUml ? [''] : []), '', ''],
    ...c.steps.map((s) => {
      const base = [`${s.no}. ${s.name}`, s.given, whenText(s), thenText(s), s.expected, s.requirements.join(', ')];
      return [...base, ...(includeUml ? [s.uml] : []), '', ''];
    }),
  ];
  return { title: `${c.id} ${c.title}`, columns, rows };
}

/** XLSX tables: "Summary" (one row per test case) + one sheet per test case (preconditions row + steps). */
export function testSpecTables(spec: TestSpec): Table[] {
  const summary: Table = {
    title: 'Summary',
    columns: SUMMARY_COLUMNS,
    rows: spec.cases.map((c) => [c.id, c.title, c.objective, c.steps.length, c.requirements.join(', '), '', '', '', '']),
  };
  return [summary, ...spec.cases.map((c) => caseTable(c, spec.includeUml))];
}

/** One flat table: a row per test step; the case fields on its first row only (Test ID on every row). */
export function testSpecFlatTable(spec: TestSpec): Table {
  const rows = spec.cases.flatMap((c) =>
    c.steps.map((s, i) => [
      c.id,
      i === 0 ? c.title : '',
      i === 0 ? c.objective : '',
      i === 0 ? c.preconditions.join('\n') : '',
      i === 0 ? c.requirements.join(', ') : '',
      `${s.no}. ${s.name}`,
      s.given,
      whenText(s),
      thenText(s),
      s.expected,
      s.requirements.join(', '),
      '',
      '',
    ])
  );
  return { title: spec.title, columns: CSV_COLUMNS, rows };
}

/** CSV (UTF-8 BOM, CRLF; railway/report.ts rules incl. formula-injection guard). */
export function testSpecCsv(spec: TestSpec): string {
  return tableToCsv(testSpecFlatTable(spec));
}

/** A Markdown table cell: pipes escaped, line breaks as `<br>`. */
export function mdCell(text: string): string {
  return text.replace(/\\/g, '\\\\').replace(/\|/g, '\\|').replace(/\r?\n/g, '<br>').trim() || ' ';
}

/** Markdown document: title, summary table, then per test case its fields and the step table. */
export function testSpecMarkdown(spec: TestSpec): string {
  const out: string[] = [`# ${spec.title}`, '', `Date: ${spec.date} · Test cases: ${spec.cases.length}`, ''];
  out.push('| Test ID | Title | Steps | Requirements | Result (Pass/Fail) |', '|---|---|---:|---|---|');
  for (const c of spec.cases) out.push(`| ${mdCell(c.id)} | ${mdCell(c.title)} | ${c.steps.length} | ${mdCell(c.requirements.join(', '))} |   |`);
  for (const c of spec.cases) {
    out.push('', `## ${c.id} ${c.title}`, '', `**Objective:** ${c.objective}`, '');
    if (c.requirements.length) out.push(`**Requirements:** ${c.requirements.join(', ')}`, '');
    out.push('**Preconditions:**', '', ...c.preconditions.map((p) => `- ${p}`), '');
    out.push('| # | Given | When | Then | Expected result | Requirements | Result (Pass/Fail) | Comment |', '|---:|---|---|---|---|---|---|---|');
    for (const s of c.steps) {
      out.push(
        `| ${s.no} | ${mdCell(s.given)} | ${mdCell(whenText(s))} | ${mdCell(thenText(s))} | ${mdCell(s.expected)} | ${mdCell(s.requirements.join(', '))} |   |   |`
      );
    }
    if (spec.includeUml) {
      for (const s of c.steps.filter((x) => x.uml.trim())) {
        out.push('', `**Step ${s.no} UML:**`, '', '```plantuml', s.uml.replace(/```/g, "'''"), '```');
      }
    }
  }
  return `${out.join('\n')}\n`;
}

/** "<diagram> - test specification.<ext>" (characters files cannot carry replaced). */
export function testSpecFileName(diagramName: string, ext: string): string {
  // eslint-disable-next-line no-control-regex
  const clean = diagramName.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '_').trim() || 'diagram';
  return `${clean} - test specification.${ext}`;
}
