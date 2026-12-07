/**
 * @file report-data.ts
 * @brief What the design report shows, collected from one tab: title block and revisions, the
 *        sheet plans of every drawing page, the railway tables of the shown page (interlocking
 *        table, conflict matrix, route table, balise summary, rule check results, object lists),
 *        the scenarios with steps and the test specification derived from them.
 */
import type { GraphDataModel } from '@maxgraph/core';
import type { DiagramDocument } from '../../document/diagram-document';
import { planSheets, type SheetPlan } from '../../print/sheet-plan';
import type { RevisionRow, TitleBlockValues } from '../../print/title-block';
import { ensureLegendLibrary } from '../../print/ui/legend-library';
import { buildConflictMatrixTable, buildConflictPairsTable, buildInterlockingTable, codeLegend, computeInterlocking } from '../../railway/interlocking';
import { buildReportTable, REPORTS, type Table } from '../../railway/report';
import { buildRouteTable, detectConflicts, routeRecords } from '../../railway/routes';
import { collectObjects, validateModelReport, type Issue } from '../../railway/validation';
import type { RuleNote } from '../../railway/rule-checks';
import { etcsEnvFromModel } from '../../railway/etcs/etcs-compute';
import { buildEtcsSummaryTable } from '../../railway/etcs/etcs-export';
import { analyseSpeedProfile, type SpeedAnalysis } from '../../railway/speed-profile/analysis';
import { normalizeTrainParams, readTrainParams } from '../../railway/speed-profile/braking';
import { buildSpeedProfile } from '../../railway/speed-profile/profile';
import type { ScenarioData } from '../../scenarios/scenario-model';
import { buildTestSpec, type TestSpec } from '../../scenarios/test-spec';
import { REPORT_TEXT, type ReportLang, type ReportSectionId } from './report-plan';

export interface ReportData {
  projectName: string;
  lang: ReportLang;
  titleBlock: TitleBlockValues;
  revisions: RevisionRow[];
  sheets: SheetPlan[];
  interlocking: { table: Table; matrix: Table; pairs: Table; legend: string; routes: number };
  routes: Table;
  balises: Table | null;
  checks: { issues: Issue[]; notes: RuleNote[]; errors: number; warnings: number };
  /** Speed profiles of the routes (at most MAX_SPEED_PROFILES); `skipped` routes left out. */
  speed: { profiles: SpeedProfileEntry[]; skipped: number };
  scenarios: ScenarioData[];
  testSpec: TestSpec;
  appendix: Table[];
}

export interface SpeedProfileEntry {
  route: string;
  analysis: SpeedAnalysis | null;
  /** Why there is no profile. */
  error?: string;
}

export const MAX_SPEED_PROFILES = 24;

/** The tab parts the report reads (TabData satisfies it). */
export interface ReportSource {
  name: string;
  document: DiagramDocument;
  graph: { getDataModel(): GraphDataModel };
}

const APPENDIX_COLUMN = /^(Kind|(?!Cell ).*\bID|Name|Type|Signal type|Track|km.*|Position.*|Length.*|Direction|Label)$/i;

/** Object list for the appendix: the identifying and km columns only (at most 8). */
export function appendixTable(table: Table, title: string): Table {
  const keep = table.columns.map((c, i) => (APPENDIX_COLUMN.test(c.replace(/\s*\[.*\]$/, '')) ? i : -1)).filter((i) => i >= 0).slice(0, 8);
  const cols = keep.length ? keep : table.columns.map((_c, i) => i).slice(0, 6);
  return { title, columns: cols.map((i) => table.columns[i]), rows: table.rows.map((r) => cols.map((i) => r[i] ?? '')) };
}

/** Collects the data of the wanted sections (the railway tables from the shown page's model). */
export async function collectReportData(source: ReportSource, wanted: ReadonlySet<ReportSectionId>, lang: ReportLang): Promise<ReportData> {
  const doc = source.document;
  const model = source.graph.getDataModel();
  const objects = collectObjects(model);
  const t = REPORT_TEXT[lang];
  const empty = (title: string): Table => ({ title, columns: [], rows: [] });

  let sheets: SheetPlan[] = [];
  if (wanted.has('sheets')) {
    await ensureLegendLibrary();
    sheets = await planSheets(doc);
  }
  const il = wanted.has('interlocking') ? computeInterlocking(objects) : null;
  const records = wanted.has('routes') ? routeRecords(objects) : [];
  let balises: Table | null = null;
  if (wanted.has('balises')) {
    const env = etcsEnvFromModel(model);
    balises = env.groups.length ? buildEtcsSummaryTable(env) : null;
  }
  let checks: ReportData['checks'] = { issues: [], notes: [], errors: 0, warnings: 0 };
  if (wanted.has('checks')) {
    const report = validateModelReport(model);
    checks = {
      issues: report.issues,
      notes: report.notes,
      errors: report.issues.filter((i) => i.severity === 'error').length,
      warnings: report.issues.filter((i) => i.severity === 'warning').length,
    };
  }
  const speed: ReportData['speed'] = { profiles: [], skipped: 0 };
  if (wanted.has('speed')) {
    const ids = (records.length ? records : routeRecords(objects)).map((r) => r.id);
    const params = readTrainParams(model) ?? normalizeTrainParams({ preset: 'etcs' });
    for (const route of ids.slice(0, MAX_SPEED_PROFILES)) {
      try {
        const built = buildSpeedProfile(model, { routes: [route] });
        speed.profiles.push(built.profile ? { route, analysis: analyseSpeedProfile(built.profile, params) } : { route, analysis: null, error: built.error ?? 'no profile' });
      } catch (error) {
        speed.profiles.push({ route, analysis: null, error: error instanceof Error ? error.message : String(error) });
      }
    }
    speed.skipped = Math.max(0, ids.length - MAX_SPEED_PROFILES);
  }
  const scenarios = doc.scenarios.list().filter((s) => s.steps.length > 0);
  const testSpec = buildTestSpec(wanted.has('testSpec') ? scenarios : [], { diagramName: source.name });
  const appendix = wanted.has('appendix')
    ? (
        [
          ['signals', t.signals],
          ['points', t.points],
          ['trackSections', t.sections],
        ] as const
      ).map(([id, title]) => appendixTable(buildReportTable(objects, REPORTS.find((r) => r.id === id)!), title))
    : [];
  return {
    projectName: doc.getProjectName() || source.name,
    lang,
    titleBlock: doc.titleBlock.get(),
    revisions: doc.titleBlock.revisions(),
    sheets,
    interlocking: il
      ? { table: buildInterlockingTable(il, lang), matrix: buildConflictMatrixTable(il, lang), pairs: buildConflictPairsTable(il, lang), legend: codeLegend(lang), routes: il.routes.length }
      : { table: empty(''), matrix: empty(''), pairs: empty(''), legend: '', routes: 0 },
    routes: wanted.has('routes') ? buildRouteTable(records, detectConflicts(records)) : empty(''),
    balises,
    checks,
    speed,
    scenarios: wanted.has('scenarios') ? scenarios : [],
    testSpec,
    appendix,
  };
}
