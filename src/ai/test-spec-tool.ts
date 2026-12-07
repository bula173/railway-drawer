/**
 * @file test-spec-tool.ts
 * @brief AI tool `generate_test_spec`: test cases derived from scenarios (scenarios/test-spec.ts),
 *        optional requirement IDs set first (one undoable edit, like the other scenario tools), an
 *        optional file (XLSX / CSV / Markdown / PDF) saved through `AiTarget.download`.
 */
import { buildTestSpec } from '../scenarios/test-spec';
import type { TestSpecFormat } from '../scenarios/test-spec-files';
import { requireSet, resolveScenario, resolveStep, scenarioEdit } from './scenario-tools';
import { fail, ok } from './tool-kit';
import type { Executor, Input } from './tool-kit';

export const generateTestSpec: Executor = async (target, input) => {
  const set = requireSet(target);
  const one = input.scenario !== undefined ? resolveScenario(set, input.scenario) : null;
  const stepReqs = Array.isArray(input.stepRequirements) ? (input.stepRequirements as Input[]) : [];
  if (!one && (input.requirements !== undefined || stepReqs.length > 0)) fail('requirements / stepRequirements need "scenario"');
  if (one && (input.requirements !== undefined || stepReqs.length > 0)) {
    // resolve every step first: nothing changes when one is unknown
    const steps = stepReqs.map((r) => ({ index: resolveStep(one, r.step), requirements: (r.requirements as string[]) ?? [] }));
    scenarioEdit(target, set, [one.id], () => {
      if (Array.isArray(input.requirements)) set.update(one.id, { requirements: input.requirements as string[] });
      for (const s of steps) set.updateStep(one.id, one.steps[s.index].id, { requirements: s.requirements });
    });
  }
  const scenarios = one ? [set.get(one.id)!] : set.list();
  if (!scenarios.some((s) => s.steps.length > 0)) fail(one ? `"${one.name}" has no steps` : 'no scenario has steps');
  const spec = buildTestSpec(scenarios, {
    prefix: typeof input.prefix === 'string' ? input.prefix : undefined,
    includeUml: input.includeUml === true,
    diagramName: target.tabName(),
  });
  let downloaded: string | undefined;
  if (typeof input.format === 'string') {
    if (!target.download) fail('saving files is not available here (omit "format" to get the test cases)');
    const { buildTestSpecFile } = await import('../scenarios/test-spec-files');
    const { blob, fileName } = await buildTestSpecFile(spec, input.format as TestSpecFormat);
    target.download!(fileName, blob, blob.type);
    downloaded = fileName;
  }
  const steps = spec.cases.reduce((n, c) => n + c.steps.length, 0);
  return ok(`Test specification: ${spec.cases.length} test case(s), ${steps} step(s)${downloaded ? ` (downloaded ${downloaded})` : ''}`, {
    ...(downloaded ? { downloaded } : {}),
    cases: spec.cases.map((c) => ({
      id: c.id,
      scenario: c.scenarioId,
      title: c.title,
      objective: c.objective,
      preconditions: c.preconditions,
      requirements: c.requirements,
      steps: c.steps.map((s) => ({
        n: s.no,
        given: s.given,
        when: s.when,
        ...(s.changes.length ? { changes: s.changes } : {}),
        then: s.then,
        ...(s.expected ? { expected: s.expected } : {}),
        ...(s.requirements.length ? { requirements: s.requirements } : {}),
      })),
    })),
  });
};
