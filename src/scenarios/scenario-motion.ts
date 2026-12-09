/**
 * @file scenario-motion.ts
 * @brief The scenario view's motion (Animate), one lazy chunk loaded when the view opens with Animate on
 *        (scenario-view.ts), so the editor's main chunk does not carry it: the move between two steps
 *        (step-transition.ts), then the step's UML messages one by one (uml-playback.ts), each also on the
 *        drawing (drawing-messages.ts). Test hooks on the view: `data-step-moving`, `data-moved-cells`,
 *        `data-playing-messages`.
 */
import type { Graph } from '@maxgraph/core';
import { captureGeometries, startTransition } from './step-transition';
import type { StepTransition } from './step-transition';
import { playUmlMessages } from './uml-playback';
import type { UmlPlayback } from './uml-playback';
import { DrawingMessages } from './drawing-messages';

/**
 * Times of the step animation (ms): the move between the steps, then each UML message. Autoplay fits them
 * into its interval (the move about a third, the messages most of the rest); by hand (null) they take their time.
 */
export function motionTimes(intervalS: number | null, messages: number): { moveMs: number; perMessageMs: number } {
  if (intervalS === null) return { moveMs: 700, perMessageMs: 1100 };
  const total = intervalS * 1000;
  const moveMs = Math.round(Math.min(800, total * 0.3));
  const perMessageMs = Math.round(Math.max(250, Math.min(1100, (total * 0.85 - moveMs) / Math.max(1, messages))));
  return { moveMs, perMessageMs };
}

export class ScenarioMotion {
  private transition: StepTransition | null = null;
  private playback: UmlPlayback | null = null;
  private drawing: DrawingMessages | null = null;
  private seq = 0;

  constructor(
    private readonly graph: Graph,
    private readonly view: HTMLElement,
    private readonly umlEl: HTMLElement
  ) {}

  /** The geometries of the step shown now (before the next one replaces it). */
  capture(): ReturnType<typeof captureGeometries> {
    return captureGeometries(this.graph.getDataModel());
  }

  /** The graph shows the next step: glide to it from `before`. */
  move(before: ReturnType<typeof captureGeometries>, intervalS: number | null): void {
    const moving = startTransition(this.graph, before, motionTimes(intervalS, 1).moveMs);
    this.transition = moving;
    if (!moving) return;
    this.view.setAttribute('data-step-moving', 'true');
    this.view.setAttribute('data-moved-cells', String(moving.cells));
    void moving.done.then(() => {
      if (this.transition === moving) this.view.removeAttribute('data-step-moving');
    });
  }

  /** After the move: the step's UML messages one by one (once `umlShown` settled), each also on the drawing. */
  async play(umlShown: Promise<void>, intervalS: number | null): Promise<void> {
    const seq = ++this.seq;
    await Promise.all([umlShown, this.transition?.done]);
    const count = this.umlEl.querySelectorAll('svg g.rd-uml-msg').length;
    if (seq !== this.seq || count === 0) return;
    const drawing = (this.drawing ??= new DrawingMessages(this.graph));
    this.playback = playUmlMessages(this.umlEl, { perMessageMs: motionTimes(intervalS, count).perMessageMs, onMessage: (message, ms) => drawing.show(message, ms) });
    this.view.setAttribute('data-playing-messages', 'true');
    await this.playback?.done;
    if (seq !== this.seq) return;
    this.view.removeAttribute('data-playing-messages');
    drawing.clear();
    this.playback = null;
  }

  /** Ends the move and the messages at once (the step's exact drawing, every message shown). */
  stop(): void {
    this.seq++;
    this.transition?.finish();
    this.transition = null;
    this.view.removeAttribute('data-step-moving');
    this.playback?.stop();
    this.playback = null;
    this.drawing?.clear();
    this.view.removeAttribute('data-playing-messages');
  }

  destroy(): void {
    this.stop();
    this.drawing?.destroy();
    this.drawing = null;
  }
}
