/**
 * The braking-model rules (rule-checks.ts, off by default): "overlap too short for line speed"
 * and "indication point before the previous signal", their thresholds, notes without speed data,
 * settings round trip.
 */
import { describe, expect, it } from 'vitest';
import { GraphDataModel } from '@maxgraph/core';
import { importDrawioXmlIntoModel } from '../../../services/drawio-xml';
import { checkRules } from '../../rule-checks';
import { defaultRuleSettings, parseRuleSettings, serializeRuleSettings } from '../../rule-settings';
import type { RuleSettings } from '../../rule-settings';
import { collectObjects } from '../../validation';
import { speedLayout } from './fixtures';
import type { SpeedLayoutOptions } from './fixtures';

const objectsOf = (opts: SpeedLayoutOptions = {}): ReturnType<typeof collectObjects> => {
  const model = new GraphDataModel();
  importDrawioXmlIntoModel(speedLayout(opts), model);
  return collectObjects(model);
};

function only(ids: Array<'overlap-braking' | 'indication-before-signal'>, params: Record<string, Record<string, number>> = {}): RuleSettings {
  const s = defaultRuleSettings();
  for (const c of Object.values(s)) c.enabled = false;
  for (const id of ids) {
    s[id].enabled = true;
    Object.assign(s[id].params, params[id] ?? {});
  }
  return s;
}

const FAST: SpeedLayoutOptions = { tc: { TC1: 'rdSpeedLimit="100"', TC2: 'rdSpeedLimit="100"', TC3: 'rdSpeedLimit="100"', TC4: 'rdSpeedLimit="100"' } };

describe('braking rules', () => {
  it('are off by default', () => {
    const d = defaultRuleSettings();
    expect(d['overlap-braking'].enabled).toBe(false);
    expect(d['indication-before-signal'].enabled).toBe(false);
    expect(checkRules(objectsOf(FAST)).issues.filter((i) => i.rule === 'overlap-braking' || i.rule === 'indication-before-signal')).toEqual([]);
  }, 30_000);

  it('overlap too short for line speed: 200 m overlap vs 100 km/h (634.5 m), fine at 30 km/h', () => {
    const r = checkRules(objectsOf(FAST), only(['overlap-braking']));
    const msgs = r.issues.filter((i) => i.rule === 'overlap-braking').map((i) => i.message);
    expect(msgs).toHaveLength(3);
    expect(msgs[0]).toMatch(/Overlap of route R1 is 200 m beyond S2; a train passing it at 100 km\/h needs 634\.5 m/);
    const slow = checkRules(objectsOf(FAST), only(['overlap-braking'], { 'overlap-braking': { speed: 30 } }));
    expect(slow.issues.filter((i) => i.rule === 'overlap-braking')).toEqual([]);
  }, 30_000);

  it('indication point before the previous signal: 400 m route vs 100 km/h; fine at 20 km/h', () => {
    const r = checkRules(objectsOf(FAST), only(['indication-before-signal']));
    const issues = r.issues.filter((i) => i.rule === 'indication-before-signal');
    expect(issues.map((i) => i.objectId).sort()).toEqual(['R1', 'R2', 'RB']);
    expect(issues.find((i) => i.objectId === 'R1')!.message).toMatch(/EoA at S2 \(100 km\/h\) lies 1216 m before it, 816 m before the previous signal S1/);
    const slow = checkRules(objectsOf(FAST), only(['indication-before-signal'], { 'indication-before-signal': { speed: 20 } }));
    expect(slow.issues.filter((i) => i.rule === 'indication-before-signal')).toEqual([]);
  }, 30_000);

  it('without speed data: skipped with a note', () => {
    const r = checkRules(objectsOf(), only(['overlap-braking', 'indication-before-signal']));
    expect(r.issues).toEqual([]);
    expect(r.notes.map((n) => n.message).join('\n')).toMatch(/Overlap too short for line speed: skipped for R1, R2, RB \(no speed limit/);
    expect(r.notes.map((n) => n.message).join('\n')).toMatch(/Indication point before the previous signal: skipped/);
  }, 30_000);

  it('settings: enabled + thresholds round trip through the stored JSON', () => {
    const s = only(['overlap-braking'], { 'overlap-braking': { decel: 1.1 } });
    const back = parseRuleSettings(serializeRuleSettings(s));
    expect(back['overlap-braking']).toEqual({ enabled: true, severity: 'warning', params: { speed: 0, decel: 1.1, reaction: 3 } });
  });
});
