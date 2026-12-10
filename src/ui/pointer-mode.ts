/**
 * @file pointer-mode.ts
 * @brief The toolbar's pointer modes: Select (the default: a click selects, a background drag draws the
 *        rubber band) and Pan (a left drag pans the canvas anywhere, like Space+drag, until Select or Esc).
 *        One mode for the app: a tab shown later gets it too (`tab-changed`). Buttons
 *        `[data-pointer-mode="select|pan"]` show it as aria-pressed.
 */
import { on } from '../core/event-bus';
import { commandRegistry } from './commands/registry';
import type { PanController } from './pan';

export type PointerMode = 'select' | 'pan';

let mode: PointerMode = 'select';

/** The pointer mode now. */
export function pointerMode(): PointerMode {
  return mode;
}

/** The mode on a tab's canvas (Space pan mode held meanwhile is left alone). */
function applyTo(pan: PanController | null | undefined): void {
  if (!pan) return;
  if (mode === 'pan') pan.enablePan(true);
  else if (pan.isSticky()) pan.disablePan();
}

function syncButtons(): void {
  document.querySelectorAll<HTMLElement>('[data-pointer-mode]').forEach((button) => {
    button.setAttribute('aria-pressed', String(button.dataset.pointerMode === mode));
  });
}

/** Sets the pointer mode on the active tab (`tab`: the commands' context tab). */
export function setPointerMode(tab: { panController: PanController } | null, next: PointerMode): void {
  mode = next;
  applyTo(tab?.panController);
  syncButtons();
}

/** Once (installToolbar): a tab shown later takes the mode; the buttons' first state. */
export function installPointerMode(): void {
  on('tab-changed', () => applyTo(commandRegistry.context('toolbar').tab?.panController));
  syncButtons();
}
