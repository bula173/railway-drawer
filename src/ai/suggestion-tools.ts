/**
 * @file suggestion-tools.ts
 * @brief AI tools `suggest_next_objects` / `apply_suggestion`: the editor's smart suggestions engine
 *        (src/railway/suggestions, docs/architecture/suggestions.md) for the assistant / MCP, so the
 *        AI uses the same placement by topology / km, symbols, data and numbering as the hover bar.
 */
import { applySuggestionById, loadSuggestionLibraries, parseSuggestionId, suggestFor } from '../railway/suggestions/engine';
import type { SuggestionTarget } from '../railway/suggestions/engine';
import { readAttr } from '../railway/object-data';
import { collectObjects } from '../railway/validation';
import { fail, ok, validIdsText } from './tool-kit';
import type { Executor } from './tool-kit';

export const suggestNextObjects: Executor = async (target, input) => {
  const model = target.graph.getDataModel();
  const cellId = typeof input.cellId === 'string' ? input.cellId.trim() : '';
  const trackId = typeof input.trackId === 'string' ? input.trackId.trim() : '';
  let t: SuggestionTarget;
  if (cellId) t = { cellId };
  else if (trackId && typeof input.km === 'number') t = { trackId, km: input.km, ...(input.side === 'above' ? { side: 'above' as const } : {}) };
  else return fail('give cellId, or trackId + km');
  const set = suggestFor(model, t, await loadSuggestionLibraries());
  if (!set) {
    const objects = collectObjects(model);
    return fail(cellId
      ? `no railway object "${cellId}" with suggestions (signals: ${validIdsText(objects, ['signal'])}; tracks: ${validIdsText(objects, ['track'])})`
      : `track "${trackId}" not found or without km start/end (tracks: ${validIdsText(objects, ['track'])})`);
  }
  const suggestions = set.suggestions.filter((s) => !s.opensDialog).map((s) => ({ id: s.id, label: s.label, description: s.title, creates: s.creates }));
  return ok(`${suggestions.length} suggestion(s) for ${set.subject.kind} ${set.subject.id}`, {
    subject: set.subject,
    ...(set.at ? { at: set.at } : {}),
    direction: set.direction,
    suggestions,
  });
};

export const applySuggestionTool: Executor = async (target, input) => {
  const id = String(input.suggestionId ?? '').trim();
  const parsed = parseSuggestionId(id);
  if (!parsed) return fail(`"${id}" is no suggestion id (take one from suggest_next_objects)`);
  const libs = await loadSuggestionLibraries();
  const found = suggestFor(target.graph.getDataModel(), parsed.target, libs)?.suggestions.find((s) => s.id === id || s.rule === parsed.rule);
  if (found?.opensDialog) return fail(`${found.label} opens a dialog in the app; use get_speed_profile / simulate_train_run / set_balise_packets`);
  const out = found ? applySuggestionById(target.graph, id, libs) : null;
  if (!out) return fail(`suggestion ${id} does not apply to the drawing any more; call suggest_next_objects again`);
  const cells = out.cells.map((c) => ({ cell: String(c.getId()), kind: readAttr(c, 'rdKind') || undefined, id: readAttr(c, 'rdId') || undefined }));
  return ok(`Applied ${out.suggestion.label}: ${out.suggestion.title}`, { applied: out.suggestion.id, created: out.suggestion.creates, selected: cells });
};
