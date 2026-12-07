/**
 * @file skill-tool.ts
 * @brief The get_skill tool of the in-app chat (and MCP): a guided workflow or a reference text,
 *        so the system prompt only names the skills.
 */
import { fail, ok } from '../tool-kit';
import type { Executor } from '../tool-kit';
import { SKILLS, getSkill, renderSkill } from './index';
import { RESOURCES, getResource } from './resources';

export const getSkillTool: Executor = async (_target, input) => {
  if (typeof input.resource === 'string') {
    const r = getResource(input.resource);
    if (!r) return fail(`unknown resource "${input.resource}" (valid: ${RESOURCES.map((x) => x.id).join(', ')})`);
    return ok(`Resource ${r.id}`, { resource: r.id, uri: r.uri, title: r.title, text: r.text() });
  }
  if (typeof input.name !== 'string' || !input.name) {
    return ok(`${SKILLS.length} skill(s)`, {
      skills: SKILLS.map((s) => ({ name: s.name, title: s.title, description: s.description, args: s.args.map((a) => a.name) })),
      resources: RESOURCES.map((r) => ({ id: r.id, title: r.title, description: r.description })),
    });
  }
  const skill = getSkill(input.name);
  if (!skill) return fail(`unknown skill "${input.name}" (valid: ${SKILLS.map((s) => s.name).join(', ')})`);
  const args: Record<string, string> = {};
  if (input.args && typeof input.args === 'object') {
    for (const [k, v] of Object.entries(input.args as Record<string, unknown>)) if (typeof v === 'string') args[k] = v;
  }
  return ok(`Skill ${skill.name}`, { name: skill.name, title: skill.title, text: renderSkill(skill, args) });
};
