/**
 * Scenarios as test cases (test-spec.ts): states per step snapshot, Given/When/Then rows with the
 * state diffs, "Expected" Markdown sections, requirement links (model, .drawio round trip, cache
 * JSON), the XLSX / CSV / Markdown exports and the PDF (real jsPDF + DejaVu, text extracted).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ProjectService } from '../../services/project-service';
import { buildXlsx } from '../../railway/xlsx';
import { cleanRequirements, ScenarioSet, sanitizeScenarios } from '../scenario-model';
import type { ScenarioData } from '../scenario-model';
import { STEP_REQUIREMENTS_ATTR } from '../scenario-format';
import { buildTestSpec, deriveTestCase, describeStates, extractExpected, snapshotStates, stateChanges, testCaseId } from '../test-spec';
import { testSpecCsv, testSpecMarkdown, testSpecTables, testSpecFileName } from '../test-spec-export';
import { buildTestSpecPdf } from '../test-spec-pdf';
import { dejaVuFiles, pdfPageTexts, readZipText } from './pdf-text-helper';

const obj = (id: string, attrs: string, edge = false): string =>
  `<object id="c-${id}" label="${id}" rdId="${id}" ${attrs}><mxCell ${edge ? 'edge="1"' : 'vertex="1"'} parent="1" style=""><mxGeometry x="10" y="10" width="40" height="10" ${edge ? 'relative="1" ' : ''}as="geometry"/></mxCell></object>`;

function snapshot(states: { tc3?: string; tc4?: string; s2?: string; w1?: string; r1?: string; train?: number }): string {
  const cells = [
    obj('TC3', `rdKind="trackSection"${states.tc3 ? ` rdState="${states.tc3}"` : ''}`),
    obj('TC4', `rdKind="trackSection"${states.tc4 ? ` rdState="${states.tc4}"` : ''}`),
    obj('S2', `rdKind="signal" rdSignalType="main"${states.s2 ? ` rdAspect="${states.s2}"` : ''}`),
    obj('MB1', 'rdKind="signal" rdSignalType="markerBoard"'),
    obj('W1', `rdKind="points"${states.w1 ? ` rdPosition="${states.w1}"` : ''}`),
    obj('R1', `rdKind="route"${states.r1 ? ` rdState="${states.r1}"` : ''}`, true),
    obj('BG1', 'rdKind="baliseGroup"'),
  ].join('');
  return `<mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/>${cells}</root></mxGraphModel>`;
}

function scenario(): ScenarioData {
  return {
    id: 'scn-1',
    name: 'Wjazd na tor 2 — Łódź',
    description: 'Train enters track 2 on route R1',
    requirements: ['SRS-1', 'SRS-2'],
    steps: [
      { id: 'a', name: 'Initial', description: '', xml: snapshot({}), uml: '', text: '' },
      {
        id: 'b',
        name: 'Set route R1',
        description: 'Dispatcher sets R1',
        xml: snapshot({ r1: 'reserved', s2: 'proceed', w1: 'reverse', tc4: 'reserved' }),
        uml: '@startuml\nIXL -> S2 : proceed\n@enduml',
        text: '# Step\nSome text.\n\n## Expected\n- S2 shows **proceed**\n- W1 locked in *reverse*\n\n## Notes\nignored',
        requirements: ['SRS-2', 'SRS-7'],
      },
      {
        id: 'c',
        name: 'Train enters',
        description: '',
        xml: snapshot({ r1: 'occupied', s2: 'stop', w1: 'reverse', tc3: 'occupied', tc4: 'reserved' }),
        uml: '',
        text: 'Expected: TC3 shows occupied and S2 falls back to stop.\nSecond line.',
      },
    ],
  };
}

describe('test case derivation', () => {
  it('reads the object states of a snapshot (defaults filled, unlit signals and objects without states skipped)', () => {
    const states = snapshotStates(snapshot({ tc3: 'occupied' }));
    expect([...states.keys()]).toEqual(['section:TC3', 'section:TC4', 'points:W1', 'signal:S2', 'route:R1']);
    expect(states.get('section:TC3')).toMatchObject({ values: { state: 'occupied' }, isDefault: false });
    expect(states.get('points:W1')).toMatchObject({ values: { state: 'free', position: 'normal' }, isDefault: true });
    expect(describeStates(states)).toEqual(['Track sections: TC3 occupied, TC4 free', 'Points: W1 normal', 'Signals: S2 stop', 'Routes: R1 not set']);
  });

  it('describes state changes as "ID: from → to" and the expected states after the step', () => {
    const { changes, then } = stateChanges(snapshotStates(snapshot({})), snapshotStates(snapshot({ tc3: 'occupied', s2: 'proceed', w1: 'reverse', r1: 'reserved' })));
    expect(changes).toEqual(['TC3: free → occupied', 'W1: normal → reverse', 'S2: stop → proceed', 'R1: not set → set']);
    expect(then).toEqual(['Track section TC3 occupied', 'Points W1 reverse', 'Signal S2 proceed', 'Route R1 set']);
  });

  it('builds one test case per scenario: preconditions = step 1, Given/When/Then per step, requirements merged', () => {
    const tc = deriveTestCase(scenario(), 'TC-001', { includeUml: true });
    expect(tc).toMatchObject({ id: 'TC-001', title: 'Wjazd na tor 2 — Łódź', objective: 'Train enters track 2 on route R1' });
    expect(tc.preconditions).toEqual(['Track sections: TC3 free, TC4 free', 'Points: W1 normal', 'Signals: S2 stop', 'Routes: R1 not set']);
    expect(tc.requirements).toEqual(['SRS-1', 'SRS-2', 'SRS-7']);
    const [one, two, three] = tc.steps;
    expect(one).toMatchObject({ no: 1, given: 'Preconditions', when: 'Initial', changes: [], then: ['All objects in their default state'] });
    expect(two.given).toBe('State after step 1 (Initial): all objects in their default state');
    expect(two.when).toBe('Set route R1 — Dispatcher sets R1');
    expect(two.changes).toEqual(['TC4: free → reserved', 'W1: normal → reverse', 'S2: stop → proceed', 'R1: not set → set']);
    expect(two.expected).toBe('- S2 shows proceed\n- W1 locked in reverse');
    expect(two.requirements).toEqual(['SRS-2', 'SRS-7']);
    expect(two.uml).toContain('IXL -> S2');
    expect(three.given).toBe('State after step 2 (Set route R1): TC4 reserved, W1 reverse, S2 proceed, R1 set');
    expect(three.changes).toEqual(['TC3: free → occupied', 'S2: proceed → stop', 'R1: set → in use']);
    expect(three.then).toContain('Track section TC3 occupied');
    expect(three.expected).toBe('TC3 shows occupied and S2 falls back to stop.\nSecond line.');
    // without UML
    expect(deriveTestCase(scenario(), 'X').steps[1].uml).toBe('');
  });

  it('extracts "Expected" sections (heading, bold label, plain label) and nothing otherwise', () => {
    expect(extractExpected('## Expected results\nA\n\nB\n# Next\nC')).toBe('A\n\nB');
    expect(extractExpected('Intro\n\n**Expected:** the signal clears.\n\nNotes: x')).toBe('the signal clears.');
    expect(extractExpected('Expected result: one\ntwo')).toBe('one\ntwo');
    expect(extractExpected('No expectations here')).toBe('');
    expect(extractExpected('')).toBe('');
  });

  it('numbers test IDs with the prefix, keeps edited IDs unique and skips scenarios without steps', () => {
    const a = scenario();
    const b = { ...scenario(), id: 'scn-2', name: 'Second', requirements: undefined };
    const empty: ScenarioData = { id: 'scn-3', name: 'Empty', description: '', steps: [] };
    const spec = buildTestSpec([a, empty, b], { prefix: 'ATP-', diagramName: 'Stacja', now: new Date(2026, 10, 17) });
    expect(spec.cases.map((c) => c.id)).toEqual(['ATP-001', 'ATP-002']);
    expect(spec).toMatchObject({ title: 'Test specification — Stacja', date: '2026-11-17', prefix: 'ATP-' });
    const edited = buildTestSpec([a, b], { ids: { 'scn-1': 'TC-9', 'scn-2': 'TC-9' }, startNumber: 5 });
    expect(edited.cases.map((c) => c.id)).toEqual(['TC-9', 'TC-9-2']);
    expect(buildTestSpec([b], { startNumber: 5 }).cases[0].id).toBe(testCaseId('TC-', 5));
  });
});

describe('requirement IDs in the scenario model', () => {
  beforeEach(() => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });

  it('cleans lists and texts (separators, duplicates, caps) and keeps empty lists out of the data', () => {
    expect(cleanRequirements(' SRS-1, srs-1;REQ 2\n\n  REQ   3 ')).toEqual(['SRS-1', 'REQ 2', 'REQ 3']);
    expect(cleanRequirements(['A', 'B,C', 7])).toEqual(['A', 'B', 'C']);
    const set = new ScenarioSet();
    const s = set.create('S');
    const step = set.addStep(s.id, { name: 'one', xml: snapshot({}), requirements: 'R-1, R-2' });
    expect(step.requirements).toEqual(['R-1', 'R-2']);
    set.update(s.id, { requirements: ['SYS-1'] });
    set.updateStep(s.id, step.id, { requirements: '' });
    const [stored] = set.list();
    expect(stored.requirements).toEqual(['SYS-1']);
    expect('requirements' in stored.steps[0]).toBe(false);
    expect(sanitizeScenarios(JSON.parse(JSON.stringify(set.toJSON())))).toEqual(set.list());
  });

  it('round-trips through the .drawio file (index JSON + rdStepRequirements)', async () => {
    const service = new ProjectService();
    service.setProjectName('Stacja');
    const s = service.scenarios.create('Wjazd');
    service.scenarios.update(s.id, { requirements: ['SRS-1', 'SRS-2'] });
    service.scenarios.addStep(s.id, { name: 'one', xml: snapshot({}), requirements: ['REQ-ąę 1', 'REQ-2'] });
    service.scenarios.addStep(s.id, { name: 'two', xml: snapshot({ tc3: 'occupied' }) });
    const xml = service.generateProjectXml(snapshot({}));
    const pages = new DOMParser().parseFromString(xml, 'text/xml').getElementsByTagName('diagram');
    expect(pages[1].getAttribute(STEP_REQUIREMENTS_ATTR)).toBe('REQ-ąę 1, REQ-2');
    expect(pages[2].hasAttribute(STEP_REQUIREMENTS_ATTR)).toBe(false);
    expect(pages[0].getAttribute('rdScenarios')).toContain('"requirements":["SRS-1","SRS-2"]');
    const parsed = await new ProjectService().parseProjectXml(xml);
    expect(parsed.scenarios).toEqual(service.scenarios.list());
    expect(parsed.scenarios[0].requirements).toEqual(['SRS-1', 'SRS-2']);
    expect(parsed.scenarios[0].steps[0].requirements).toEqual(['REQ-ąę 1', 'REQ-2']);
  });
});

describe('test specification exports', () => {
  const spec = (): ReturnType<typeof buildTestSpec> =>
    buildTestSpec([scenario(), { ...scenario(), id: 'scn-2', name: '=SUM(A1) exit', requirements: undefined }], { diagramName: 'Stacja Łódź', includeUml: true, now: new Date(2026, 10, 17) });

  it('XLSX: a summary sheet and one sheet per test case with Pass/Fail columns', async () => {
    const tables = testSpecTables(spec());
    expect(tables.map((t) => t.title)).toEqual(['Summary', 'TC-001 Wjazd na tor 2 — Łódź', 'TC-002 =SUM(A1) exit']);
    expect(tables[0].columns).toContain('Result (Pass/Fail)');
    expect(tables[0].rows[0].slice(0, 5)).toEqual(['TC-001', 'Wjazd na tor 2 — Łódź', 'Train enters track 2 on route R1', 3, 'SRS-1, SRS-2, SRS-7']);
    const tc = tables[1];
    expect(tc.columns).toEqual(['Step', 'Given', 'When', 'Then', 'Expected result', 'Requirements', 'UML (PlantUML)', 'Result (Pass/Fail)', 'Actual result / comment']);
    expect(tc.rows[0][0]).toBe('Preconditions');
    expect(tc.rows[2][2]).toBe('Set route R1 — Dispatcher sets R1\n• TC4: free → reserved\n• W1: normal → reverse\n• S2: stop → proceed\n• R1: not set → set');
    // the workbook opens: one worksheet per table, text inline
    const files = await readZipText(buildXlsx(tables));
    expect([...files.keys()].filter((n) => n.startsWith('xl/worksheets/'))).toHaveLength(3);
    expect(files.get('xl/worksheets/sheet2.xml')).toContain('S2: stop → proceed');
    expect(files.get('xl/workbook.xml')).toContain('name="TC-001 Wjazd na tor 2 — Łódź"');
  });

  it('CSV: one row per step, BOM + CRLF, formula injection guarded', () => {
    const csv = testSpecCsv(spec());
    expect(csv.startsWith('﻿Test ID,Title,Objective,Preconditions')).toBe(true);
    const lines = csv.split('\r\n');
    expect(lines.filter((l) => /^TC-00\d,/.test(l))).toHaveLength(6);
    expect(csv).toContain(",'=SUM(A1) exit,");
    expect(csv).toContain(',2. Set route R1,State after step 1 (Initial): all objects in their default state,"Set route R1 — Dispatcher sets R1\n• TC4: free → reserved');
    expect(csv).toContain('Result (Pass/Fail)');
  });

  it('Markdown: summary table, per case objective / requirements / preconditions / step table, UML blocks', () => {
    const md = testSpecMarkdown(spec());
    expect(md).toContain('# Test specification — Stacja Łódź');
    expect(md).toContain('| TC-001 | Wjazd na tor 2 — Łódź | 3 | SRS-1, SRS-2, SRS-7 |   |');
    expect(md).toContain('## TC-002 =SUM(A1) exit');
    expect(md).toContain('- Track sections: TC3 free, TC4 free');
    expect(md).toContain('| 2 | State after step 1 (Initial): all objects in their default state | Set route R1 — Dispatcher sets R1<br>• TC4: free → reserved');
    expect(md).toContain('```plantuml\n@startuml\nIXL -> S2 : proceed\n@enduml\n```');
    expect(testSpecFileName('a/b: c', 'md')).toBe('a_b_ c - test specification.md');
  });

  it('PDF: real jsPDF with DejaVu: headings, Polish letters and the step table are extractable', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const fonts = await dejaVuFiles();
    const bytes = await buildTestSpecPdf(spec(), { loadFonts: async () => fonts, loadSvg2Pdf: null, rasterizeSvg: async () => ({ dataUrl: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', width: 10, height: 10 }) });
    const pages = pdfPageTexts(bytes);
    expect(pages.length).toBeGreaterThanOrEqual(3);
    const all = pages.join('\n');
    expect(pages[0]).toContain('Test specification — Stacja Łódź');
    expect(all).toContain('TC-001 Wjazd na tor 2 — Łódź');
    expect(all).toMatch(/Result\s*\(Pass\/Fail\)/);
    expect(all).toContain('S2: stop → proceed');
    expect(pages[pages.length - 1]).toContain(`Page ${pages.length} of ${pages.length}`);
  });
});

describe('test specification dialog', () => {
  it('previews the cases, edits prefix / IDs / requirement IDs (saved in the scenarios) and exports the chosen format', async () => {
    vi.useFakeTimers();
    try {
      const { openTestSpecDialog } = await import('../test-spec-dialog');
      const set = new ScenarioSet([scenario(), { ...scenario(), id: 'scn-2', name: 'Second', requirements: undefined }]);
      const exported: Array<{ ids: string[]; format: string; uml: boolean }> = [];
      const closed = openTestSpecDialog({
        set,
        diagramName: 'Stacja',
        initialScenarioId: 'scn-2',
        onExport: async (spec, format) => {
          exported.push({ ids: spec.cases.map((c) => c.id), format, uml: spec.includeUml });
        },
      });
      const dialog = document.querySelector('[data-testid="test-spec-dialog"]') as HTMLElement;
      expect(dialog).not.toBeNull();
      const preview = dialog.querySelector('[data-testid="test-spec-preview"]')!;
      expect(Array.from(preview.querySelectorAll('section h4')).map((h) => h.textContent)).toEqual(['TC-001 Second']);
      // check the first scenario too, change the prefix, edit an ID
      const rows = Array.from(dialog.querySelectorAll<HTMLElement>('.rd-ts-scenario'));
      (rows[0].querySelector('input[type="checkbox"]') as HTMLInputElement).click();
      const prefix = dialog.querySelector('[data-testid="test-spec-prefix"]') as HTMLInputElement;
      prefix.value = 'ATP-';
      prefix.dispatchEvent(new Event('input'));
      const id = rows[1].querySelector('.rd-ts-id') as HTMLInputElement;
      id.value = 'ATP-100';
      id.dispatchEvent(new Event('input'));
      vi.advanceTimersByTime(200);
      expect(Array.from(preview.querySelectorAll('section h4')).map((h) => h.textContent)).toEqual(['ATP-001 Wjazd na tor 2 — Łódź', 'ATP-100 Second']);
      // requirement IDs: scenario field and a step field write the model
      const req = rows[1].querySelector('.rd-ts-req') as HTMLInputElement;
      req.value = 'SYS-9; SYS-10';
      req.dispatchEvent(new Event('change'));
      expect(set.get('scn-2')?.requirements).toEqual(['SYS-9', 'SYS-10']);
      vi.advanceTimersByTime(200);
      const stepReq = preview.querySelectorAll<HTMLInputElement>('section[data-case-id="ATP-100"] .rd-ts-step-req')[0];
      stepReq.value = 'SYS-11';
      stepReq.dispatchEvent(new Event('change'));
      expect(set.get('scn-2')?.steps[0].requirements).toEqual(['SYS-11']);
      (dialog.querySelector('input[name="format"][value="csv"]') as HTMLInputElement).click();
      (dialog.querySelector('[data-testid="test-spec-uml"]') as HTMLInputElement).click();
      (dialog.querySelector('.rd-ts-export') as HTMLButtonElement).click();
      await vi.runAllTimersAsync();
      await closed;
      expect(exported).toEqual([{ ids: ['ATP-001', 'ATP-100'], format: 'csv', uml: true }]);
      expect(document.querySelector('[data-testid="test-spec-dialog"]')).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });
});
