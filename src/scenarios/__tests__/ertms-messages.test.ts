/**
 * ERTMS message / packet dictionary (ertms-messages.ts): decoding a sequence-diagram label, the explanation shown
 * on the drawing, and the step editor's message insertion; the kind of link a message takes (drawing-messages.ts).
 */
import { describe, expect, it } from 'vitest';
import { decodeErtmsLabel, ERTMS_MESSAGES, ERTMS_PACKETS, explainErtmsLabel, insertErtmsMessage, ertmsMessage } from '../ertms-messages';
import { linkKind } from '../drawing-messages';

describe('ERTMS dictionary', () => {
  it('has unique message numbers, message directions by number and unique packets per direction', () => {
    const nids = ERTMS_MESSAGES.map((m) => m.nid);
    expect(new Set(nids).size).toBe(nids.length);
    for (const m of ERTMS_MESSAGES) expect(m.direction).toBe(m.nid >= 129 ? 'train-to-track' : 'track-to-train');
    const keys = ERTMS_PACKETS.map((p) => `${p.direction}:${p.nid}`);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it.each([
    ['M3 MA', 'M3', []],
    ['Message 136 position', 'M136', []],
    ['msg 132 (P0, P11)', 'M132', ['P0 Position Report', 'P11 Validated train data']],
    ['M3: P15 + P21 + P27', 'M3', ['P15 Level 2/3 Movement Authority', 'P21 Gradient Profile', 'P27 International Static Speed Profile']],
    ['M999 unknown', null, []],
    ['routes R1, R2 set', null, []],
  ])('decodes %s', (label, code, packets) => {
    const d = decodeErtmsLabel(label);
    expect(d.message?.code ?? null).toBe(code);
    expect(d.packets.map((p) => `${p.code} ${p.name}`)).toEqual(packets);
  });

  it('picks the packet meaning by the direction (P3 national values vs on-board telephone numbers)', () => {
    expect(decodeErtmsLabel('P3').packets[0].name).toBe('National Values');
    expect(decodeErtmsLabel('P3', true).packets[0].name).toBe('Onboard telephone numbers');
  });

  it('explains what the label does not already say', () => {
    expect(explainErtmsLabel('M3 MA')).toBe('Movement Authority');
    expect(explainErtmsLabel('M3 Movement Authority')).toBe('');
    expect(explainErtmsLabel('M24 with P15')).toBe('General message · P15 Level 2/3 Movement Authority');
    expect(explainErtmsLabel('routes R1, R2 set')).toBe('');
  });
});

describe('insertErtmsMessage', () => {
  const ma = ertmsMessage(3)!;
  const req = ertmsMessage(132)!;

  it('starts a diagram when the source is empty', () => {
    expect(insertErtmsMessage('', 0, req).text).toBe('@startuml\nparticipant Train\nparticipant RBC\nTrain -> RBC : M132 MA Request\n@enduml');
  });

  it('uses the declared train and RBC; inserts after the caret line, or before @enduml when the caret is past it', () => {
    const src = '@startuml\nparticipant "TR1 (OBU)" as TR1\nparticipant RBC1\nTR1 -> RBC1 : M132\n@enduml';
    const caret = src.indexOf('M132');
    const a = insertErtmsMessage(src, caret, ma);
    expect(a.text).toBe('@startuml\nparticipant "TR1 (OBU)" as TR1\nparticipant RBC1\nTR1 -> RBC1 : M132\nRBC1 -> TR1 : M3 Movement Authority\n@enduml');
    expect(a.text.slice(0, a.caret).endsWith('M3 Movement Authority')).toBe(true);
    const b = insertErtmsMessage(src, src.length, req);
    expect(b.text).toBe('@startuml\nparticipant "TR1 (OBU)" as TR1\nparticipant RBC1\nTR1 -> RBC1 : M132\nTR1 -> RBC1 : M132 MA Request\n@enduml');
  });
});

describe('linkKind', () => {
  it.each([
    ['TR1 (OBU)', 'RBC1', 'radio'],
    ['RBC1', 'Train', 'radio'],
    ['BG12', 'On-board', 'balise'],
    ['Interlocking', 'RBC1', 'wired'],
    ['LEU1', 'Balise group', 'wired'],
  ])('%s -> %s: %s', (a, b, kind) => {
    expect(linkKind(null, a, null, b)).toBe(kind);
  });
});
