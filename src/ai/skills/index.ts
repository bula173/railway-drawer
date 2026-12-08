/**
 * @file index.ts
 * @brief Guided workflows ("skills") for drawing railway schematics and scenarios with the AI tools:
 *        one shared source for the MCP prompts (remote Worker and local server, mcp-server.ts), the
 *        in-app chat's get_skill tool and the Claude Code skill files written by the setup script.
 *        Each skill = steps with the exact tool sequence, data checklist, conventions, a worked
 *        example (tool calls as JSON, run headless by a unit test) and the verification. Pure.
 */
import { DESCRIPTION_SKILLS } from './skills-description';
import { ETCS_SKILLS } from './skills-etcs';
import { LAYOUT_SKILLS } from './skills-layout';
import { SCENARIO_SKILLS } from './skills-scenario';
import { SKILL_NAMES } from './names';
import type { SkillName } from './names';
import type { Skill, SkillCall } from './types';

export type { Skill, SkillArg, SkillCall } from './types';
export { SKILL_NAMES } from './names';
export type { SkillName } from './names';

export const SKILLS: readonly Skill[] = [...LAYOUT_SKILLS, ...ETCS_SKILLS, ...SCENARIO_SKILLS, ...DESCRIPTION_SKILLS].sort((a, b) => SKILL_NAMES.indexOf(a.name) - SKILL_NAMES.indexOf(b.name));

export function getSkill(name: string): Skill | undefined {
  return SKILLS.find((s) => s.name === name);
}

/** The worked example as pretty JSON (one call per line). */
export function exampleJson(skill: Skill): string {
  return callsJson(skill.example);
}

function callsJson(calls: readonly SkillCall[]): string {
  return `[\n${calls.map((c) => `  ${JSON.stringify({ tool: c.tool, input: c.input })}`).join(',\n')}\n]`;
}

/** The skill as Markdown, with the caller's argument values (prompt arguments) on top. */
export function renderSkill(skill: Skill, args: Record<string, string | undefined> = {}): string {
  const given = skill.args.filter((a) => args[a.name]?.trim()).map((a) => `- ${a.name}: ${args[a.name]?.trim()}`);
  const missing = skill.args.filter((a) => !args[a.name]?.trim()).map((a) => `- ${a.name}: ${a.description}`);
  const request = [
    given.length ? `Requested:\n${given.join('\n')}` : '',
    missing.length ? `${given.length ? 'Not given (choose sensible railway values or ask)' : 'Arguments (choose sensible railway values or ask)'}:\n${missing.join('\n')}` : '',
  ]
    .filter(Boolean)
    .join('\n\n');
  return `# ${skill.title}

${skill.description}

${request}

${skill.body.trim()}

## Worked example (tool calls in order; adapt ids and km)
${skill.exampleNote ? `${skill.exampleNote}\n` : ''}
~~~json
${exampleJson(skill)}
~~~

${(skill.moreExamples ?? []).map((x) => `## Worked example: ${x.title}\n${x.note ? `${x.note}\n` : ''}\n~~~json\n${callsJson(x.calls)}\n~~~\n`).join('\n')}
## Verify (always)
1. check_drawing: 0 errors (warnings explained in your reply).
2. check_layout: 0 issues; fix overlaps (move km, change side, larger page scale) and run it again.
3. export_drawing {"format": "png"} and look at the image: every label readable, nothing piled up,
   neutral tracks, no large empty area. In the app, look at light and dark theme if you can.
4. get_drawing: the Railway Script is stored and in sync (round trip), ids as planned.
${skill.verify ? `${skill.verify.trim()}\n` : ''}
References: resources railway-drawer://docs/railway-script, railway-drawer://docs/glossary,
railway-drawer://docs/etcs-glossary, railway-drawer://docs/lessons.
`;
}

export function isSkillName(name: string): name is SkillName {
  return (SKILL_NAMES as readonly string[]).includes(name);
}
