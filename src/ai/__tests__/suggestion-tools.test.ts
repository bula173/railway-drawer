/**
 * AI tools suggest_next_objects / apply_suggestion: the editor's smart suggestions for the
 * assistant (list, apply one = one undoable edit, unknown targets / stale ids fail with help).
 */
import { afterEach, describe, expect, it } from 'vitest';
import { importDrawioXmlIntoModel } from '../../services/drawio-xml';
import { collectObjects } from '../../railway/validation';
import { getToolDef } from '../tool-defs';
import { executeAiTool } from '../tools';
import type { TestTarget } from './helpers';
import { createTestTarget } from './helpers';

const LAYOUT = `<mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/>
<object label="" id="t1" rdKind="track" rdId="T1" rdKmStart="0" rdKmEnd="1"><mxCell style="endArrow=none;strokeWidth=6;" edge="1" parent="1"><mxGeometry relative="1" as="geometry"><mxPoint x="0" y="100" as="sourcePoint"/><mxPoint x="1000" y="100" as="targetPoint"/></mxGeometry></mxCell></object>
<object label="" id="s1" rdKind="signal" rdId="S1" rdSignalType="main" rdDirection="nominal"><mxCell style="triangle;" vertex="1" parent="1"><mxGeometry x="290" y="104" width="20" height="20" as="geometry"/></mxCell></object>
</root></mxGraphModel>`;

let t: TestTarget | null = null;
afterEach(() => {
  t?.destroy();
  t = null;
});

function target(): TestTarget {
  t = createTestTarget();
  importDrawioXmlIntoModel(LAYOUT, t.graph.getDataModel());
  t.fx.commands.clearHistory();
  return t;
}

describe('suggestion AI tools', () => {
  it('are defined (read-only list, mutating apply)', () => {
    expect(getToolDef('suggest_next_objects')?.mutating).toBe(false);
    expect(getToolDef('apply_suggestion')?.mutating).toBe(true);
  });

  it('lists the suggestions of a signal by its railway id and applies one as one undo step', async () => {
    const tt = target();
    const list = await executeAiTool(tt, 'suggest_next_objects', { cellId: 'S1' });
    expect(list.ok).toBe(true);
    const suggestions = list.result.suggestions as Array<{ id: string; label: string; creates: Array<{ id: string }> }>;
    const next = suggestions.find((s) => s.id.startsWith('next-signal:'))!;
    expect(next.creates[0].id).toBe('S2');
    const applied = await executeAiTool(tt, 'apply_suggestion', { suggestionId: next.id });
    expect(applied.ok).toBe(true);
    expect(applied.edits).toHaveLength(1);
    expect(collectObjects(tt.graph.getDataModel()).filter((o) => o.kind.id === 'signal').map((o) => o.id)).toEqual(['S1', 'S2']);
  });

  it('at a km of a track: the side gives the direction', async () => {
    const tt = target();
    const above = await executeAiTool(tt, 'suggest_next_objects', { trackId: 'T1', km: 0.7, side: 'above' });
    expect(above.result.direction).toBe('reverse');
    const sig = (above.result.suggestions as Array<{ id: string }>).find((s) => s.id.startsWith('track-signal:'))!;
    expect(sig.id).toBe('track-signal:track=T1@0.7/above');
    const applied = await executeAiTool(tt, 'apply_suggestion', { suggestionId: sig.id });
    expect(applied.ok).toBe(true);
    const s = collectObjects(tt.graph.getDataModel()).find((o) => o.id === 'S2')!;
    expect(s.values.direction).toBe('reverse');
    expect(s.values.km).toBe('0.7');
  });

  it('fails with help on unknown targets and stale ids', async () => {
    const tt = target();
    const none = await executeAiTool(tt, 'suggest_next_objects', { cellId: 'X9' });
    expect(none.ok).toBe(false);
    expect(String(none.result.error)).toMatch(/S1/);
    expect((await executeAiTool(tt, 'suggest_next_objects', {})).ok).toBe(false);
    expect((await executeAiTool(tt, 'apply_suggestion', { suggestionId: 'nonsense' })).ok).toBe(false);
    expect((await executeAiTool(tt, 'apply_suggestion', { suggestionId: 'next-signal:cell=nope' })).ok).toBe(false);
  });
});
