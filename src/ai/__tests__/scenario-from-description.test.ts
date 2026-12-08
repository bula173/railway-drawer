/**
 * "Scenario from Description…" (src/ai/scenario-from-description.ts): the system prompt (chat
 * prompt + skill, stable, no user data), the user message (description verbatim + options) and a
 * whole run against the mocked Messages API: layout + scenario drawn on the tab, every edit recorded
 * (one Undo), the created scenario found; Cancel and API errors end the run without a crash.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { anthropicAdapter } from '../chat/providers/anthropic';
import { defaultSettings, withProvider } from '../chat/settings';
import { getSkill, renderSkill } from '../skills';
import { DEFAULT_DESCRIPTION_OPTIONS, DESCRIPTION_EXAMPLE, DESCRIPTION_MAX_TOOL_ROUNDS, descriptionSystemPrompt, descriptionUserMessage, runScenarioFromDescription } from '../scenario-from-description';
import { buildSystemPrompt } from '../system-prompt';
import { undoTurnEdits } from '../undo-edits';
import type { TestTarget } from './helpers';
import { createTestTarget } from './helpers';
import { fakeMessagesApi } from './sse';
import type { FakeReply } from './sse';

const KEY = 'sk-ant-test-0000000000000000';
const settings = withProvider(defaultSettings(), 'anthropic', { apiKey: KEY });
const SCRIPT = `railwayScript: 1
tracks:
  - { id: T1, startKm: 10, endKm: 14 }
signals:
  - { id: S2, track: T1, at: 11, direction: nominal, type: main }
  - { id: S4, track: T1, at: 13, direction: nominal, type: main }
sections:
  - { id: TS1, track: T1, startKm: 10, endKm: 12 }
  - { id: TS2, track: T1, startKm: 12, endKm: 14 }
trains:
  - { id: TR1, track: T1, at: 10.5, direction: nominal, etcsLevel: "1", length: 200 }
`;

let t: TestTarget | null = null;
afterEach(() => {
  t?.destroy();
  t = null;
});

const happyReplies = (): FakeReply[] => [
  { blocks: [{ type: 'text', text: 'Rysuję układ.' }, { type: 'tool_use', id: 'toolu_1', name: 'apply_railway_script', input: { script: SCRIPT } }] },
  {
    blocks: [
      {
        type: 'tool_use',
        id: 'toolu_2',
        name: 'build_scenario',
        input: {
          name: 'TR1 L1/L2',
          description: DESCRIPTION_EXAMPLE,
          steps: [
            { name: '1 Start w SR', states: [{ id: 'TS1', state: 'occupied' }], text: '**Expected:** TS1 zajęty.' },
            { name: '2 MA do S4', states: [{ id: 'TR1', at: 12.3 }, { id: 'TS2', state: 'occupied' }, { id: 'S2', aspect: 'proceed' }], text: '**Expected:** TS2 zajęty.' },
          ],
        },
      },
    ],
  },
  { blocks: [{ type: 'tool_use', id: 'toolu_3', name: 'view_scenario', input: { scenario: 'TR1 L1/L2', step: 1 } }] },
  { blocks: [{ type: 'text', text: 'Gotowe: scenariusz **TR1 L1/L2** z 2 krokami.' }] },
];

describe('prompt building', () => {
  it('system prompt = chat prompt + the skill, stable and without user data', () => {
    const p = descriptionSystemPrompt();
    expect(p).toBe(descriptionSystemPrompt());
    expect(p.startsWith(buildSystemPrompt())).toBe(true);
    expect(p).toContain(renderSkill(getSkill('scenario-from-description')!));
    expect(p).toContain('without asking questions');
    expect(p).not.toMatch(/\d{4}-\d{2}-\d{2}T/);
  });

  it('user message carries the description verbatim and every option', () => {
    const m = descriptionUserMessage(`  ${DESCRIPTION_EXAMPLE}\n`, DEFAULT_DESCRIPTION_OPTIONS);
    expect(m).toContain(`"""\n${DESCRIPTION_EXAMPLE}\n"""`);
    expect(m).toContain('the language of the description');
    expect(m).toContain('take the ETCS level(s) from the description');
    expect(m).toContain('search the templates first');
    expect(m).toContain('new empty tab');
    expect(m).toContain('view_scenario');
    const other = descriptionUserMessage('x', { language: 'en', level: 'none', useTemplate: false, newTab: false });
    expect(other).toContain('English');
    expect(other).toContain('no ETCS');
    expect(other).toContain('do not use templates');
    expect(other).toContain("the user's drawing; keep its objects");
  });
});

describe('runScenarioFromDescription (mocked Messages API)', () => {
  it('draws the layout, builds the scenario, records every edit and finds the scenario', async () => {
    t = createTestTarget();
    const target = t;
    const api = fakeMessagesApi(happyReplies());
    const tools: string[] = [];
    const run = runScenarioFromDescription({
      description: DESCRIPTION_EXAMPLE,
      options: DEFAULT_DESCRIPTION_OPTIONS,
      settings: () => settings,
      target: () => target,
      fetchImpl: api.fetch,
      loadAdapter: async () => anthropicAdapter,
      events: { onToolEnd: (call, outcome) => tools.push(`${outcome.ok ? 'ok' : 'err'} ${call.name}`) },
    });
    const result = await run.done;
    expect(result.turn.end).toBe('end_turn');
    expect(result.reply).toContain('Gotowe');
    expect(tools).toEqual(['ok apply_railway_script', 'ok build_scenario', 'ok view_scenario']);
    expect(result.scenario).toMatchObject({ name: 'TR1 L1/L2', steps: 2 });
    expect(result.scenario!.target).toBe(target);
    // the request: dedicated system prompt, description in the user message, no key in the body
    const body = api.requests[0].body;
    expect(JSON.stringify(body.system)).toContain('scenario-from-description');
    expect(JSON.stringify(body.messages)).toContain(DESCRIPTION_EXAMPLE);
    expect(JSON.stringify(body)).not.toContain(KEY);
    // one Undo for the whole run
    expect(result.edits.length).toBeGreaterThanOrEqual(2);
    const { undone, total } = undoTurnEdits(result.edits);
    expect(undone).toBe(total);
    expect(target.scenarios!().list()).toHaveLength(0);
    expect(target.graph.getDefaultParent().getChildCount()).toBe(0);
    expect(DESCRIPTION_MAX_TOOL_ROUNDS).toBeGreaterThan(30);
  });

  it('Cancel stops the run before the next tool; API errors end it with a readable message', async () => {
    t = createTestTarget();
    const target = t;
    const api = fakeMessagesApi(happyReplies());
    let stop = (): void => undefined;
    const run = runScenarioFromDescription({
      description: 'TR1 jedzie',
      options: DEFAULT_DESCRIPTION_OPTIONS,
      settings: () => settings,
      target: () => target,
      fetchImpl: api.fetch,
      loadAdapter: async () => anthropicAdapter,
      events: { onToolEnd: () => stop() },
    });
    stop = run.stop;
    const stopped = await run.done;
    expect(stopped.turn.end).toBe('stopped');
    expect(stopped.scenario).toBeNull();
    expect(stopped.edits.length).toBeGreaterThan(0);

    const failing = fakeMessagesApi([]);
    const err = await runScenarioFromDescription({ description: 'x', options: DEFAULT_DESCRIPTION_OPTIONS, settings: () => settings, target: () => target, fetchImpl: failing.fetch, loadAdapter: async () => anthropicAdapter }).done;
    expect(err.turn.end).toBe('error');
    expect(err.turn.message).toMatch(/rejected|no more replies/);
    expect(err.turn.message).not.toContain(KEY);
  });

  it('no tab: tools fail with a message, no crash', async () => {
    const api = fakeMessagesApi([{ blocks: [{ type: 'tool_use', id: 'toolu_1', name: 'get_drawing', input: {} }] }, { blocks: [{ type: 'text', text: 'No tab.' }] }]);
    const result = await runScenarioFromDescription({ description: 'x', options: DEFAULT_DESCRIPTION_OPTIONS, settings: () => settings, target: () => null, fetchImpl: api.fetch, loadAdapter: async () => anthropicAdapter }).done;
    expect(result.turn.end).toBe('end_turn');
    expect(result.scenario).toBeNull();
    expect(JSON.stringify(api.requests[1].body.messages)).toContain('No diagram tab is open');
  });
});
