/**
 * @file test-spec.ts
 * @brief Scenarios as test cases: a test specification derived from the steps of scenarios (pure:
 *        DOMParser on the step snapshots, no maxGraph, no DOM insertion).
 *
 * One test case per scenario: ID (prefix + number, or an edited ID), title (scenario name),
 * objective (description), preconditions = the object states of step 1, linked requirement IDs
 * (scenario + steps), and one Given / When / Then row per step:
 * - Given: step 1 = the preconditions; later steps = the state after the previous step (its
 *   non-default states listed);
 * - When: the step's name (+ description) and the state changes against the previous step
 *   ("TC3: free → occupied", "S2: stop → proceed", "W1: normal → reverse", "R1: not set → set");
 * - Then: the expected states after the step (the changed objects' new states; step 1: its
 *   non-default states) plus the free text of an "Expected" section of the step's Markdown.
 * Every row has empty Pass/Fail and comment columns in the exports (test-spec-export.ts).
 */
import { parseSnapshotCells } from './scenario-diff';
import type { ScenarioData, ScenarioStepData } from './scenario-model';
import { DIMENSION_ATTR, effectiveValue, schemeDimensions, schemeIdOfData, stateOption } from '../railway/states';
import type { SchemeId, StateDimension } from '../railway/states';

/** The state of one railway object in a step snapshot. */
export interface ObjectState {
  /** Railway ID (`rdId`), else the cell id. */
  id: string;
  scheme: SchemeId;
  /** Effective value per dimension (missing attribute = the default). */
  values: Partial<Record<StateDimension, string>>;
  /** True when every dimension has its default value. */
  isDefault: boolean;
}

export interface TestStepRow {
  /** 1-based step number. */
  no: number;
  stepId: string;
  name: string;
  given: string;
  /** The action: step name, " — " description. */
  when: string;
  /** State changes against the previous step ("TC3: free → occupied"). */
  changes: string[];
  /** Expected states after the step ("Track section TC3 occupied"). */
  then: string[];
  /** Free text of the step's Markdown "Expected" section ('' = none). */
  expected: string;
  requirements: string[];
  /** PlantUML source of the step ('' = none / not included). */
  uml: string;
}

export interface TestCase {
  id: string;
  scenarioId: string;
  title: string;
  objective: string;
  /** Grouped object states of step 1 ("Track sections: TC1 free, TC2 occupied"). */
  preconditions: string[];
  /** The scenario's own requirement IDs plus those of its steps (first-seen order). */
  requirements: string[];
  steps: TestStepRow[];
}

export interface TestSpec {
  title: string;
  diagramName: string;
  /** "YYYY-MM-DD". */
  date: string;
  prefix: string;
  includeUml: boolean;
  cases: TestCase[];
}

export interface TestSpecOptions {
  /** Test ID prefix (default "TC-"). */
  prefix?: string;
  /** Number of the first test case (default 1). */
  startNumber?: number;
  /** Edited test IDs by scenario id (empty = generated). */
  ids?: Record<string, string>;
  /** Keep the steps' PlantUML sources (UML column / diagrams). */
  includeUml?: boolean;
  diagramName?: string;
  now?: Date;
}

export const DEFAULT_TEST_PREFIX = 'TC-';

const SCHEME_ORDER: readonly SchemeId[] = ['section', 'points', 'signal', 'route', 'levelCrossing', 'equipment'];
const SCHEME_GROUP: Readonly<Record<SchemeId, string>> = {
  section: 'Track sections',
  points: 'Points',
  signal: 'Signals',
  route: 'Routes',
  levelCrossing: 'Level crossings',
  equipment: 'Equipment',
};
const SCHEME_NOUN: Readonly<Record<SchemeId, string>> = {
  section: 'Track section',
  points: 'Points',
  signal: 'Signal',
  route: 'Route',
  levelCrossing: 'Level crossing',
  equipment: 'Equipment',
};

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

function word(scheme: SchemeId, dimension: StateDimension, value: string): string {
  return stateOption(scheme, dimension, value)?.word ?? value;
}

/** Railway objects with runtime states in a step snapshot, by `<scheme>:<id>`, sorted by group and ID. */
export function snapshotStates(xml: string): Map<string, ObjectState> {
  const list: ObjectState[] = [];
  for (const cell of parseSnapshotCells(xml).values()) {
    const scheme = schemeIdOfData(cell.data);
    if (!scheme) continue;
    // the scenario view's highlight copies are never states
    if (cell.parent === 'rd-diff-layer') continue;
    const values: Partial<Record<StateDimension, string>> = {};
    let isDefault = true;
    for (const dim of schemeDimensions(scheme)) {
      const v = effectiveValue(scheme, dim.dimension, cell.data[DIMENSION_ATTR[dim.dimension]] ?? '');
      values[dim.dimension] = v;
      if (v !== dim.defaultValue) isDefault = false;
    }
    list.push({ id: (cell.data.rdId ?? '').trim() || cell.id, scheme, values, isDefault });
  }
  list.sort((a, b) => SCHEME_ORDER.indexOf(a.scheme) - SCHEME_ORDER.indexOf(b.scheme) || collator.compare(a.id, b.id));
  const out = new Map<string, ObjectState>();
  for (const o of list) if (!out.has(`${o.scheme}:${o.id}`)) out.set(`${o.scheme}:${o.id}`, o);
  return out;
}

/** "TC1 occupied", "W1 reverse (locked)", "S2 proceed", "R1 set". */
function stateText(o: ObjectState): string {
  if (o.scheme === 'points') {
    const position = word('points', 'position', o.values.position ?? 'normal');
    const state = o.values.state && o.values.state !== 'free' ? ` (${word('points', 'state', o.values.state)})` : '';
    return `${o.id} ${position}${state}`;
  }
  const dim: StateDimension = o.scheme === 'signal' ? 'aspect' : 'state';
  return `${o.id} ${word(o.scheme, dim, o.values[dim] ?? '')}`;
}

/** Precondition lines: one per group ("Signals: S1 stop, S2 stop"); equipment only when not working. */
export function describeStates(states: Map<string, ObjectState>): string[] {
  const groups = new Map<SchemeId, string[]>();
  for (const o of states.values()) {
    if (o.scheme === 'equipment' && o.isDefault) continue;
    const list = groups.get(o.scheme) ?? [];
    list.push(stateText(o));
    groups.set(o.scheme, list);
  }
  return SCHEME_ORDER.filter((s) => groups.has(s)).map((s) => `${SCHEME_GROUP[s]}: ${groups.get(s)!.join(', ')}`);
}

/** The non-default states as one line ("TC1 occupied, R1 set"); '' when everything is at its default. */
function nonDefaultText(states: Map<string, ObjectState>): string {
  return [...states.values()].filter((o) => !o.isDefault).map(stateText).join(', ');
}

/**
 * State changes between two snapshots' states: "TC3: free → occupied", "S2: stop → proceed",
 * "W1: normal → reverse"; objects that appear: "TC9: — → occupied" only when not at the default.
 */
export function stateChanges(before: Map<string, ObjectState>, after: Map<string, ObjectState>): { changes: string[]; then: string[] } {
  const changes: string[] = [];
  const then: string[] = [];
  for (const [key, cur] of after) {
    const old = before.get(key);
    const parts: string[] = [];
    const now: string[] = [];
    for (const dim of schemeDimensions(cur.scheme)) {
      const d = dim.dimension;
      const to = cur.values[d] ?? dim.defaultValue;
      const from = old ? (old.values[d] ?? dim.defaultValue) : null;
      if (from === to || (from === null && to === dim.defaultValue)) continue;
      parts.push(`${from === null ? '—' : word(cur.scheme, d, from)} → ${word(cur.scheme, d, to)}`);
      now.push(word(cur.scheme, d, to));
    }
    if (parts.length) {
      changes.push(`${cur.id}: ${parts.join(', ')}`);
      then.push(`${SCHEME_NOUN[cur.scheme]} ${cur.id} ${now.join(', ')}`);
    }
  }
  return { changes, then };
}

/** Markdown inline marks removed (expected-results text in tables). */
function plainMarkdown(text: string): string {
  return text
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/(\*\*|__)(.+?)\1/g, '$2')
    .replace(/(^|[^*\w])[*_]([^*_\n]+)[*_](?=[^*\w]|$)/g, '$1$2')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/~~(.+?)~~/g, '$1');
}

const EXPECTED_HEADING = /^\s{0,3}#{1,6}\s*(?:\*\*|__)?\s*expected(?:\s+results?)?\s*:?\s*(?:\*\*|__)?\s*:?\s*$/i;
const EXPECTED_LABEL = /^\s{0,3}(?:[-*+]\s+)?(?:\*\*|__)?\s*expected(?:\s+results?)?\s*:\s*(?:\*\*|__)?\s*:?\s*(.*)$/i;

/**
 * The "Expected" part of a step's Markdown: a heading "Expected" / "Expected results" (until the
 * next heading) or a line "Expected: …" / "**Expected:** …" (that line and the following ones
 * until a blank line followed by a heading or another "Label:" paragraph). '' when there is none.
 */
export function extractExpected(markdown: string): string {
  if (!markdown.trim()) return '';
  const lines = markdown.replace(/\r\n?/g, '\n').split('\n');
  for (let i = 0; i < lines.length; i++) {
    const heading = EXPECTED_HEADING.test(lines[i]);
    const label = heading ? null : EXPECTED_LABEL.exec(lines[i]);
    if (!heading && !label) continue;
    const out: string[] = label && label[1].trim() ? [label[1].trim()] : [];
    for (let j = i + 1; j < lines.length; j++) {
      const line = lines[j];
      if (/^\s{0,3}#{1,6}\s/.test(line)) break;
      if (!heading && /^\s*$/.test(line) && j + 1 < lines.length && /^\s{0,3}(#{1,6}\s|(\*\*|__)?[A-Z][\w ]{0,30}:)/.test(lines[j + 1])) break;
      out.push(line.replace(/\s+$/, ''));
    }
    return plainMarkdown(out.join('\n').replace(/\n{3,}/g, '\n\n').trim());
  }
  return '';
}

function mergeRequirements(lists: Array<string[] | undefined>): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const list of lists) {
    for (const id of list ?? []) {
      if (seen.has(id.toUpperCase())) continue;
      seen.add(id.toUpperCase());
      out.push(id);
    }
  }
  return out;
}

function stepAction(step: ScenarioStepData): string {
  return step.description ? `${step.name} — ${step.description}` : step.name;
}

/** The test case of one scenario. */
export function deriveTestCase(scenario: ScenarioData, id: string, options: { includeUml?: boolean } = {}): TestCase {
  const states = scenario.steps.map((s) => snapshotStates(s.xml));
  const preconditions = states.length ? describeStates(states[0]) : [];
  const steps: TestStepRow[] = scenario.steps.map((step, i) => {
    let given: string;
    let changes: string[];
    let then: string[];
    if (i === 0) {
      given = 'Preconditions';
      changes = [];
      const initial = nonDefaultText(states[0]);
      then = [initial ? `Initial states: ${initial}` : 'All objects in their default state'];
    } else {
      const prevName = scenario.steps[i - 1].name;
      const before = nonDefaultText(states[i - 1]);
      given = `State after step ${i} (${prevName})${before ? `: ${before}` : ': all objects in their default state'}`;
      ({ changes, then } = stateChanges(states[i - 1], states[i]));
      if (then.length === 0) then = ['No state change'];
    }
    return {
      no: i + 1,
      stepId: step.id,
      name: step.name,
      given,
      when: stepAction(step),
      changes,
      then,
      expected: extractExpected(step.text),
      requirements: [...(step.requirements ?? [])],
      uml: options.includeUml ? step.uml : '',
    };
  });
  return {
    id,
    scenarioId: scenario.id,
    title: scenario.name,
    objective: scenario.description || `Verify "${scenario.name}" step by step (${scenario.steps.length} step${scenario.steps.length === 1 ? '' : 's'}).`,
    preconditions: preconditions.length ? preconditions : ['No railway objects with states in the first step'],
    requirements: mergeRequirements([scenario.requirements, ...scenario.steps.map((s) => s.requirements)]),
    steps,
  };
}

/** Generated test ID: prefix + 3-digit number ("TC-001"). */
export function testCaseId(prefix: string, n: number): string {
  return `${prefix}${String(n).padStart(3, '0')}`;
}

/** Test ID / prefix text: trimmed, control characters dropped, max 40 characters. */
export function cleanTestId(value: string): string {
  // eslint-disable-next-line no-control-regex
  return value.replace(/[\u0000-\u001f]/g, '').trim().slice(0, 40);
}

function isoDate(d: Date): string {
  const p = (n: number): string => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/** The test specification of `scenarios` (in the given order; scenarios without steps are skipped). */
export function buildTestSpec(scenarios: ScenarioData[], options: TestSpecOptions = {}): TestSpec {
  const prefix = cleanTestId(options.prefix ?? DEFAULT_TEST_PREFIX);
  const start = Number.isInteger(options.startNumber) && (options.startNumber ?? 0) > 0 ? options.startNumber! : 1;
  const used = new Set<string>();
  const cases = scenarios
    .filter((s) => s.steps.length > 0)
    .map((s, i) => {
      let id = cleanTestId(options.ids?.[s.id] ?? '') || testCaseId(prefix, start + i);
      // IDs stay unique (an edited ID may repeat a generated one)
      for (let k = 2; used.has(id.toUpperCase()); k++) id = `${cleanTestId(options.ids?.[s.id] ?? '') || testCaseId(prefix, start + i)}-${k}`;
      used.add(id.toUpperCase());
      return deriveTestCase(s, id, { includeUml: options.includeUml });
    });
  const diagramName = options.diagramName ?? '';
  return {
    title: diagramName ? `Test specification — ${diagramName}` : 'Test specification',
    diagramName,
    date: isoDate(options.now ?? new Date()),
    prefix,
    includeUml: options.includeUml === true,
    cases,
  };
}
