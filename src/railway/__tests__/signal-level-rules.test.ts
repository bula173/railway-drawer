/**
 * Signals and ETCS levels: the default (stop) look of a Railway Script signal is red, a stop /
 * proceed aspect lights only the head lamp, and the balise-group-in-front rule skips signals in a
 * level 0 / NTC area (by the ETCS borders on the track).
 */
import { describe, expect, it } from 'vitest';
import { createTestGraph } from '../../__tests__/setup';
import { importDrawioXmlIntoModel } from '../../services/drawio-xml';
import { exportModelToDrawioXml } from '../../services/drawio-xml';
import { ertmsEntries } from '../../railml/__tests__/helpers';
import { buildScriptModel } from '../../railway-script/build';
import { parseScript } from '../../railway-script/parse';
import { trackLevelAt } from '../borders';
import type { BorderInfo } from '../borders';
import { signalLamps, setStateOnCells } from '../state-apply';
import { STATE_COLORS } from '../states';
import { collectObjects, validateModel } from '../validation';

const LINE = (borders: string): string => `railwayScript: 1
tracks:
  - { id: T1, startKm: 0, endKm: 4 }
signals:
  - { id: S1, track: T1, at: 0.8, direction: nominal, type: main }
  - { id: S2, track: T1, at: 2.8, direction: nominal, type: main }
  - { id: S3, track: T1, at: 3.2, direction: reverse, type: main }
baliseGroups:
  - { id: BG2, track: T1, at: 2.77, direction: nominal, balises: 2 }
${borders}`;

function messages(text: string): string[] {
  const p = parseScript(text);
  expect(p.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
  const model = buildScriptModel(p.model!, ertmsEntries()).model;
  return validateModel(model).filter((i) => i.rule === 'bg-signal-distance').map((i) => i.message);
}

describe('bg-signal-distance and ETCS levels', () => {
  it('fires for a signal without a balise group when the borders do not say the level', () => {
    expect(messages(LINE(''))).toEqual(expect.arrayContaining([expect.stringContaining('Signal S1 has no balise group in rear')]));
  });

  it('skips a signal in a level 0 area before a L0→L1 border (and an NTC area)', () => {
    const l0 = messages(LINE('borders:\n  - { id: LT1, track: T1, at: 1.5, type: level, fromLevel: 0, toLevel: 1, direction: nominal }\n'));
    expect(l0.some((m) => m.includes('S1'))).toBe(false);
    // reverse travel past the same border: from L1 back into L0 — S3 is in the L1 part
    expect(l0.some((m) => m.includes('S3'))).toBe(true);
    const ntc = messages(LINE('borders:\n  - { id: N1, track: T1, at: 0.5, type: ntc, fromLevel: 1, ntc: SHP }\n'));
    expect(ntc.some((m) => m.includes('S1'))).toBe(false);
  });

  it('trackLevelAt: last border passed, else the level left at the first one ahead', () => {
    const b = (km: number, from: string, to: string, direction: 'nominal' | 'reverse' = 'nominal'): BorderInfo => ({ id: `B${km}`, type: 'level', trackId: 'T1', km, direction, fromLevel: from, toLevel: to });
    const borders = [b(1, '0', '1'), b(2, '1', '2')];
    expect(trackLevelAt(borders, 'T1', 0.5, 'nominal')).toBe('0');
    expect(trackLevelAt(borders, 't1', 1.5, 'nominal')).toBe('1');
    expect(trackLevelAt(borders, 'T1', 2.5, 'nominal')).toBe('2');
    expect(trackLevelAt(borders, 'T1', 1.5, 'reverse')).toBe('1');
    expect(trackLevelAt(borders, 'T1', 0.5, 'reverse')).toBe('0');
    expect(trackLevelAt(borders, 'T2', 0.5, 'nominal')).toBeNull();
  });
});

describe('signal lamps', () => {
  it('a Railway Script signal is drawn at stop (red head lamp, no yellow) and an aspect lights the head lamp only', () => {
    const p = parseScript(LINE(''));
    const built = buildScriptModel(p.model!, ertmsEntries()).model;
    const graph = createTestGraph();
    importDrawioXmlIntoModel(exportModelToDrawioXml(built), graph.getDataModel());
    const signals = collectObjects(graph.getDataModel()).filter((o) => o.kind.id === 'signal');
    expect(signals.length).toBe(3);
    for (const s of signals) {
      const fills = signalLamps(graph, s.cell).map((l) => String((l.getStyle() as Record<string, unknown>).fillColor ?? ''));
      expect(fills.some((f) => f.includes('#e00000')), s.id).toBe(true);
      expect(fills.some((f) => f.toLowerCase().includes('#ffff00')), s.id).toBe(false);
      setStateOnCells(graph, [s.cell], 'aspect', 'stop');
      const lit = signalLamps(graph, s.cell).filter((l) => (l.getStyle() as Record<string, unknown>).fillColor === STATE_COLORS.lampStop);
      expect(lit.length, s.id).toBe(1);
    }
    graph.destroy();
  });
});
