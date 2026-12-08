import { describe, expect, it } from 'vitest';
import { NATIONAL_VALUES_MD, RADIO_NOTATION_MD, S026_PROCEDURES, procedurePhasesMarkdown } from '../skills/subset026';
import { getResource } from '../skills/resources';
import { ETCS_SKILLS } from '../skills/skills-etcs';

describe('SUBSET-026 chapter 5 reference', () => {
  it('has a phase list for every procedure of the skill test (30) and more', () => {
    expect(S026_PROCEDURES.length).toBeGreaterThanOrEqual(30);
    expect(new Set(S026_PROCEDURES.map((p) => p.id)).size).toBe(S026_PROCEDURES.length);
    for (const p of S026_PROCEDURES) expect(p.phases.length, p.id).toBeGreaterThanOrEqual(3);
    for (const id of ['som-l2-valid', 'som-l0', 'eom', 'sh-driver', 'override', 'trip', 'reversing', 'l1-l2', 'l2-ntc', 'rbc-handover', 'es-unconditional', 'joining-splitting', 'ls', 'track-ahead-free']) {
      expect(S026_PROCEDURES.some((p) => p.id === id), id).toBe(true);
    }
  });

  it('gives section numbers only where certain, else "verify against the spec"', () => {
    for (const p of S026_PROCEDURES) if (p.section) expect(['5.4', '5.10', '5.15'], p.id).toContain(p.section);
    const md = procedurePhasesMarkdown();
    expect(md).toContain('section: verify against the spec');
    expect(md.split('\n')).toHaveLength(S026_PROCEDURES.length);
  });

  it('documents national values and the radio message notation in the prompt and the glossary resource', () => {
    for (const name of ['V_NVSHUNT', 'V_NVUNFIT', 'D_NVOVTRP', 'V_NVSTFF', 'V_NVONSIGHT', 'V_NVREL', 'D_NVROLL', 'T_NVOVTRP', 'D_NVSTFF', 'Q_NVEMRRLS']) expect(NATIONAL_VALUES_MD, name).toContain(name);
    expect(RADIO_NOTATION_MD).toMatch(/M24 General message \+ P41/);
    expect(RADIO_NOTATION_MD).toMatch(/P131/);
    const glossary = getResource('etcs-glossary')!.text();
    const prompt = ETCS_SKILLS.find((s) => s.name === 'subset026-procedure-scenario')!.body;
    for (const text of [glossary, prompt]) {
      expect(text).toContain('RBC / RBC handover');
      expect(text).toContain('V_NVSHUNT');
      expect(text).toContain('M3 MA + P131');
    }
    expect(glossary).not.toMatch(/not in the packet schema/);
    expect(prompt).not.toMatch(/not in the packet schema/);
  });
});
