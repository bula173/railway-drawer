/**
 * @file scenario-from-description.ts
 * @brief "Scenario from Description…" without the UI (lazy chunk of the dialog
 *        src/ui/scenario-from-description.ts): a pasted free-text scenario description (Polish or
 *        English) is sent to the provider configured in the AI panel, which runs the usual tool loop
 *        (chat-loop.ts + tools.ts) on the active tab with a dedicated system prompt: the chat's own
 *        prompt plus the skill scenario-from-description (skills/skills-description.ts, which routes to
 *        subset026-procedure-scenario / etcs-train-movement-scenario / build-scenario). The run
 *        records every edit (one Undo for the whole run) and finds the scenario it created.
 *        The API key is read from the AI settings only; it is never logged or stored here.
 */
import { getSkill, renderSkill } from './skills';
import { ChatSession, describeApiError } from './chat/chat-loop';
import type { ToolCall, TurnResult } from './chat/chat-loop';
import type { AdapterLoader } from './chat/providers/load';
import type { AiSettings } from './chat/settings';
import { buildSystemPrompt } from './system-prompt';
import type { AiTarget } from './target';
import { executeAiTool } from './tools';
import type { ToolOutcome } from './tools';
import type { TurnEdits } from './undo-edits';

/** Tool rounds of one run: layout + balise data + 4 to 8 steps of 3 to 4 calls + checks. */
export const DESCRIPTION_MAX_TOOL_ROUNDS = 80;

export type DescriptionLanguage = 'auto' | 'pl' | 'en';
export type DescriptionLevel = 'auto' | '1' | '2' | '3' | 'none';

export interface DescriptionOptions {
  /** Language of step names, texts and DMI messages ('auto' = that of the description). */
  language: DescriptionLanguage;
  /** ETCS level hint ('auto' = from the description, 'none' = interlocking only, no ETCS). */
  level: DescriptionLevel;
  /** Look for a matching built-in template first. */
  useTemplate: boolean;
  /** The run draws into a new empty tab (else into the current drawing, keeping what is there). */
  newTab: boolean;
}

export const DEFAULT_DESCRIPTION_OPTIONS: Readonly<DescriptionOptions> = Object.freeze({ language: 'auto', level: 'auto', useTemplate: true, newTab: true });

/** Example description (the dialog's "Insert example"): the user's request in Polish. */
export { DESCRIPTION_EXAMPLE } from './skills/skills-description';

let cachedPrompt: string | null = null;

/**
 * System prompt of a run: the chat's prompt + the skill (stable text, no user data: cacheable).
 * The description and the options go into the user message.
 */
export function descriptionSystemPrompt(): string {
  if (cachedPrompt) return cachedPrompt;
  const skill = getSkill('scenario-from-description');
  if (!skill) throw new Error('skill scenario-from-description missing');
  cachedPrompt = `${buildSystemPrompt()}

# Task of this conversation: scenario from a description
The user pasted a scenario description in the app's "Scenario from Description…" dialog. Do the whole job in this one turn without asking questions: make sensible railway assumptions and name them in the final reply. Follow this guided workflow:

${renderSkill(skill)}`;
  return cachedPrompt;
}

const LANGUAGE_TEXT: Record<DescriptionLanguage, string> = {
  auto: 'the language of the description',
  pl: 'Polish',
  en: 'English',
};

const LEVEL_TEXT: Record<DescriptionLevel, string> = {
  auto: 'take the ETCS level(s) from the description',
  '1': 'ETCS Level 1 unless the description says otherwise',
  '2': 'ETCS Level 2 unless the description says otherwise',
  '3': 'ETCS Level 3 unless the description says otherwise',
  none: 'no ETCS: interlocking scenario only (routes, signals, points, occupancy), no show_etcs_state',
};

/** The user message of a run: the description verbatim plus the dialog's options. */
export function descriptionUserMessage(description: string, options: DescriptionOptions): string {
  return [
    'Draw this scenario and build it as an animated scenario (skill scenario-from-description):',
    '',
    '"""',
    description.trim(),
    '"""',
    '',
    'Options:',
    `- Language of step names, texts and DMI messages: ${LANGUAGE_TEXT[options.language]}.`,
    `- ETCS level: ${LEVEL_TEXT[options.level]}.`,
    options.useTemplate
      ? '- Layout: search the templates first (list_templates); use one when it fits, else draw with apply_railway_script.'
      : '- Layout: do not use templates; draw it with apply_railway_script.',
    options.newTab
      ? '- Drawing: the active tab is a new empty tab made for this scenario; draw everything there (insert_template with mode intoTab).'
      : '- Drawing: the active tab is the user\'s drawing; keep its objects, reuse their ids and add only what the scenario needs (insert_template with mode intoTab).',
    '- Finish with view_scenario {scenario, step: 1}.',
  ].join('\n');
}

export interface DescriptionRunEvents {
  onToolStart?(call: ToolCall): void;
  onToolEnd?(call: ToolCall, outcome: ToolOutcome): void;
  /** Streamed assistant text. */
  onText?(delta: string): void;
  /** A new assistant message starts. */
  onMessageStart?(): void;
}

export interface DescriptionRunOptions {
  description: string;
  options: DescriptionOptions;
  settings: () => AiSettings;
  /** The tab the tools act on (the active tab at the time of each call). */
  target: () => AiTarget | null;
  events?: DescriptionRunEvents;
  fetchImpl?: typeof fetch;
  loadAdapter?: AdapterLoader;
}

export interface DescriptionScenario {
  target: AiTarget;
  id: string;
  name: string;
  steps: number;
}

export interface DescriptionRunResult {
  turn: TurnResult;
  /** The model's final text (Markdown). */
  reply: string;
  /** Every edit of the run, per tool call (Undo). */
  edits: TurnEdits[];
  /** The scenario the run created (or the last one it changed); null when there is none. */
  scenario: DescriptionScenario | null;
}

export interface DescriptionRun {
  readonly done: Promise<DescriptionRunResult>;
  /** Cancels the run (the tool that is running finishes; nothing after it runs). */
  stop(): void;
}

/** Names of the scenarios a tool call refers to (create / build / add step / view). */
function scenarioRef(call: ToolCall): string | null {
  const input = call.input as Record<string, unknown> | null;
  if (!input || typeof input !== 'object') return null;
  if ((call.name === 'create_scenario' || call.name === 'build_scenario') && typeof input.name === 'string') return input.name;
  return typeof input.scenario === 'string' ? input.scenario : null;
}

/** Starts a run; `done` never rejects (API / network errors end with turn.end 'error' and a readable message). */
export function runScenarioFromDescription(run: DescriptionRunOptions): DescriptionRun {
  const chat = new ChatSession(descriptionSystemPrompt(), run.settings, { fetchImpl: run.fetchImpl, loadAdapter: run.loadAdapter, maxToolRounds: DESCRIPTION_MAX_TOOL_ROUNDS });
  const edits: TurnEdits[] = [];
  const before = new Set((run.target()?.scenarios?.().list() ?? []).map((s) => s.id));
  let lastRef: string | null = null;
  let reply = '';

  const runTool = async (call: ToolCall): Promise<ToolOutcome> => {
    const target = run.target();
    run.events?.onToolStart?.(call);
    let outcome: ToolOutcome;
    if (!target) outcome = { ok: false, summary: 'No tab', result: { error: 'No diagram tab is open in Railway Drawer.' }, edits: [] };
    else {
      outcome = await executeAiTool(target, call.name, call.input);
      if (outcome.edits.length > 0) edits.push({ target, edits: outcome.edits });
      if (outcome.ok) lastRef = scenarioRef(call) ?? lastRef;
    }
    run.events?.onToolEnd?.(call, outcome);
    return outcome;
  };

  const findScenario = (): DescriptionScenario | null => {
    const target = run.target();
    const list = target?.scenarios?.().list() ?? [];
    if (!target || list.length === 0) return null;
    const created = list.filter((s) => !before.has(s.id));
    const pick = (lastRef && [...created, ...list].find((s) => s.name === lastRef || s.id === lastRef)) || created[created.length - 1] || null;
    return pick && pick.steps.length > 0 ? { target, id: pick.id, name: pick.name, steps: pick.steps.length } : null;
  };

  const done = chat
    .send(descriptionUserMessage(run.description, run.options), (call) => runTool(call), {
      onMessageStart: () => {
        reply = '';
        run.events?.onMessageStart?.();
      },
      onText: (delta) => {
        reply += delta;
        run.events?.onText?.(delta);
      },
    })
    .then(
      (turn): DescriptionRunResult => ({ turn, reply: reply.trim(), edits, scenario: findScenario() }),
      // API / network errors end the run like any other end: the edits made so far stay undoable
      (error: unknown): DescriptionRunResult => ({ turn: { end: 'error', message: describeApiError(error) }, reply: reply.trim(), edits, scenario: findScenario() })
    );
  return { done, stop: () => chat.stop() };
}
