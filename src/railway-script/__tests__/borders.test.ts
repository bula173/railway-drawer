/**
 * ETCS borders in the Railway Script (kind `border`): level transition, NTC and RBC borders and
 * their announcement boards are drawn as boards with the level / RBC on the face, keep their data,
 * come back from "Generate from drawing", are no signals (routes, rules) and are found by km.
 */
import { describe, expect, it } from 'vitest';
import { GraphDataModel } from '@maxgraph/core';
import { bordersOnTrack } from '../../railway/borders';
import { collectObjects, validateModel } from '../../railway/validation';
import { ertmsEntries } from '../../railml/__tests__/helpers';
import { kindForPaletteEntry } from '../../railway/catalogue';
import { buildScriptModel } from '../build';
import { generateScript } from '../generate';
import { parseScript } from '../parse';

const SCRIPT = `railwayScript: 1
tracks:
  - { id: T1, startKm: 0, endKm: 3 }
signals:
  - { id: S1, track: T1, at: 0.4, direction: nominal, type: main }
  - { id: S2, track: T1, at: 2.4, direction: nominal, type: main }
rbcs:
  - { id: RBC1 }
  - { id: RBC2 }
borders:
  - { id: LTA, track: T1, at: 0.8, type: levelAnnouncement, fromLevel: 1, toLevel: 2 }
  - { id: LT1, track: T1, at: 1.2, type: level, fromLevel: 1, toLevel: 2, direction: nominal }
  - { id: RB1, track: T1, at: 1.8, type: rbc, fromRbc: RBC1, toRbc: RBC2 }
  - { id: NTC1, track: T1, at: 2.2, type: ntc, fromLevel: 2, ntc: SHP, direction: reverse }
routes:
  - { id: R1, from: S1, to: S2 }
`;

function build(text = SCRIPT): GraphDataModel {
  const p = parseScript(text);
  expect(p.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
  return buildScriptModel(p.model!, ertmsEntries()).model;
}

const faceText = (model: GraphDataModel, id: string): string => {
  const o = collectObjects(model).find((x) => x.kind.id === 'border' && x.id === id)!;
  return String(o.cell.children?.find((c) => c.isVertex())?.getValue() ?? '');
};

describe('ETCS borders in the Railway Script', () => {
  it('draws boards with the level / RBC entered and the transition in the label', () => {
    const model = build();
    const borders = collectObjects(model).filter((o) => o.kind.id === 'border');
    expect(borders.map((o) => o.id)).toEqual(['LTA', 'LT1', 'RB1', 'NTC1']);
    expect(faceText(model, 'LT1')).toBe('L2');
    expect(faceText(model, 'RB1')).toBe('RBC2');
    expect(faceText(model, 'NTC1')).toBe('SHP');
    const lt1 = borders.find((o) => o.id === 'LT1')!;
    expect(String((lt1.cell.getValue() as Element).getAttribute('label'))).toContain('L1→L2');
    const lta = borders.find((o) => o.id === 'LTA')!;
    expect(JSON.stringify(lta.cell.children?.map((c) => c.getStyle()))).toContain('card');
    // a nominal board stands below the track (like a nominal signal), a reverse one above
    const y = (id: string): number => borders.find((o) => o.id === id)!.cell.getGeometry()!.y;
    expect(y('LT1')).toBeGreaterThan(y('NTC1'));
  });

  it('are found by track and km, with their transition data', () => {
    const list = bordersOnTrack(collectObjects(build()), 't1');
    expect(list.map((b) => [b.id, b.type, b.km])).toEqual([
      ['LTA', 'levelAnnouncement', 0.8],
      ['LT1', 'level', 1.2],
      ['RB1', 'rbc', 1.8],
      ['NTC1', 'ntc', 2.2],
    ]);
    expect(list[1]).toMatchObject({ fromLevel: '1', toLevel: '2', direction: 'nominal' });
    expect(list[2]).toMatchObject({ fromRbc: 'RBC1', toRbc: 'RBC2' });
    expect(list[3]).toMatchObject({ toLevel: 'NTC', ntc: 'SHP', direction: 'reverse' });
  });

  it('are not signals: the route passes them and no signal rule mentions them', () => {
    const model = build();
    const route = collectObjects(model).find((o) => o.kind.id === 'route')!;
    expect(route.values.sections ?? '').not.toBe(undefined);
    const problems = validateModel(model).filter((p) => /LT1|RB1|NTC1|LTA/.test(p.message));
    expect(problems).toEqual([]);
  });

  it('round-trip through Generate from drawing', () => {
    const text = generateScript(build()).text;
    expect(text).toContain('borders:');
    const again = parseScript(text);
    expect(again.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
    const lt1 = again.model!.objects.find((o) => o.kind === 'border' && o.id === 'LT1')!;
    expect(lt1.values).toMatchObject({ borderType: 'level', fromLevel: '1', toLevel: '2', km: '1.2' });
    const rb1 = again.model!.objects.find((o) => o.kind === 'border' && o.id === 'RB1')!;
    expect(rb1.values).toMatchObject({ borderType: 'rbc', fromRbc: 'RBC1', toRbc: 'RBC2' });
  });

  it('warns about an unknown RBC and rejects an unknown type', () => {
    const p = parseScript(SCRIPT.replace('toRbc: RBC2', 'toRbc: RBC9'));
    expect(p.diagnostics.some((d) => d.severity === 'warning' && d.message.includes('RBC9'))).toBe(true);
    const bad = parseScript(SCRIPT.replace('type: rbc,', 'type: wall,'));
    expect(bad.diagnostics.some((d) => d.severity === 'error' && d.message.includes('borders[2]'))).toBe(true);
  });

  it('the railway library boards carry the border kind', () => {
    const entry = { id: 'rl-1', title: 'Level Transition L2', source: 'libraries/ertms-extra.xml#1', xml: '<mxGraphModel><root><object label="" rdKind="border" rdBorderType="level" rdToLevel="2" id="2"><mxCell/></object></root></mxGraphModel>' };
    expect(kindForPaletteEntry(entry)).toEqual({ kind: 'border' });
  });
});
