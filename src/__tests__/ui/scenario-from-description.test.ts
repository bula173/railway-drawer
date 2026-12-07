/**
 * Extras > Scenario from Description… (src/ui/scenario-from-description.ts): the command is
 * registered and lazy, and without a configured AI provider the dialog explains what to do, keeps
 * "Draw scenario" disabled and leads to the AI tab (no crash, nothing sent).
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { APP_COMMANDS } from '../../ui/commands';
import { openScenarioFromDescription } from '../../ui/scenario-from-description';
import type { TabManager } from '../../ui/tabs';

afterEach(() => {
  document.body.replaceChildren();
  localStorage.clear();
});

describe('Scenario from Description', () => {
  it('is a command (Extras menu, Scenarios panel) without a shortcut', () => {
    const cmd = APP_COMMANDS.find((c) => c.id === 'scenarioFromDescription');
    expect(cmd?.label).toBe('Scenario from Description…');
    expect(cmd?.shortcut).toBeUndefined();
  });

  it('no AI provider: explains it, Draw is disabled, "Open the AI tab" switches the right panel', () => {
    const aiSwitch = document.createElement('button');
    aiSwitch.className = 'right-panel-switch-btn';
    aiSwitch.dataset.rightPanel = 'ai';
    const clicked = vi.fn();
    aiSwitch.addEventListener('click', clicked);
    document.body.append(aiSwitch);
    const fetchImpl = vi.fn();
    const tabManager = { getActiveTab: () => null, openNewTab: vi.fn() } as unknown as TabManager;
    const modal = openScenarioFromDescription({ tabManager, notify: { success: vi.fn(), error: vi.fn() }, fetchImpl: fetchImpl as unknown as typeof fetch });
    const q = (id: string): HTMLElement => modal.dialog.querySelector(`[data-testid="${id}"]`) as HTMLElement;
    expect(q('sfd-no-provider').hidden).toBe(false);
    expect(q('sfd-no-provider').textContent).toContain('API key');
    expect((q('sfd-draw') as HTMLButtonElement).disabled).toBe(true);
    expect(document.activeElement).toBe(q('sfd-open-ai'));
    (q('sfd-example') as HTMLButtonElement).click();
    expect((q('sfd-text') as HTMLTextAreaElement).value).toContain('TR1');
    q('sfd-open-ai').click();
    expect(modal.closed).toBe(true);
    expect(clicked).toHaveBeenCalledTimes(1);
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(tabManager.openNewTab).not.toHaveBeenCalled();
  });
});
