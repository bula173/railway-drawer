/**
 * @file uml-playback.ts
 * @brief The messages of a step's sequence diagram played one after the other in the scenario view:
 *        the side panel's diagram (plantuml-sequence-svg.ts groups each message: `g.rd-uml-msg` with
 *        `data-from` / `data-to` / `data-label`) shows the messages not yet sent faint, the one being sent
 *        highlighted with a dot running from the sender to the receiver; `onMessage` lets the drawing show
 *        the same message between the two systems (drawing-messages.ts). Server-rendered SVG has no such
 *        groups: nothing is played. Uses the Web Animations API (allowed by the CSP; no inline script).
 */

export interface PlayedMessage {
  index: number;
  from: string;
  to: string;
  fromId: string;
  toId: string;
  label: string;
}

export interface UmlPlaybackOptions {
  /** Time for one message (ms). */
  perMessageMs: number;
  /** Called when a message starts (the drawing shows it too). */
  onMessage?(message: PlayedMessage, durationMs: number): void;
}

export interface UmlPlayback {
  readonly done: Promise<void>;
  /** Shows every message at once (the next step, the view closed). */
  stop(): void;
}

const SVG_NS = 'http://www.w3.org/2000/svg';

/** The message groups of the diagram shown in `host`. */
export function messageGroups(host: ParentNode): SVGGElement[] {
  return Array.from(host.querySelectorAll<SVGGElement>('svg g.rd-uml-msg'));
}

export function readMessage(g: Element): PlayedMessage {
  return {
    index: Number(g.getAttribute('data-msg') ?? 0),
    from: g.getAttribute('data-from') ?? '',
    to: g.getAttribute('data-to') ?? '',
    fromId: g.getAttribute('data-from-id') ?? '',
    toId: g.getAttribute('data-to-id') ?? '',
    label: g.getAttribute('data-label') ?? '',
  };
}

/** The arrow line of a message: from its tail to its head (a self message: its polyline's ends). */
function arrowEnds(g: SVGGElement): { x1: number; y1: number; x2: number; y2: number } | null {
  const line = g.querySelector('line');
  if (line) return { x1: Number(line.getAttribute('x1')), y1: Number(line.getAttribute('y1')), x2: Number(line.getAttribute('x2')), y2: Number(line.getAttribute('y2')) };
  const poly = g.querySelector('polyline');
  const pts = (poly?.getAttribute('points') ?? '').trim().split(/\s+/).map((p) => p.split(',').map(Number));
  if (pts.length < 2) return null;
  return { x1: pts[0][0], y1: pts[0][1], x2: pts[pts.length - 1][0], y2: pts[pts.length - 1][1] };
}

/** Plays the messages of the diagram in `host`; null when it has none. */
export function playUmlMessages(host: HTMLElement, opts: UmlPlaybackOptions): UmlPlayback | null {
  const groups = messageGroups(host);
  if (groups.length === 0 || typeof setTimeout !== 'function') return null;
  for (const g of groups) g.classList.add('rd-uml-msg-pending');
  host.dataset.umlPlaying = 'true';
  const animations: Animation[] = [];
  const dots: Element[] = [];
  let timer: ReturnType<typeof setTimeout> | null = null;
  let stopped = false;
  let resolve: () => void = () => undefined;
  const done = new Promise<void>((r) => (resolve = r));

  const end = (): void => {
    for (const g of groups) g.classList.remove('rd-uml-msg-pending', 'rd-uml-msg-active');
    for (const a of animations) a.cancel();
    for (const d of dots) d.remove();
    delete host.dataset.umlPlaying;
    delete host.dataset.umlMessage;
    resolve();
  };
  const stop = (): void => {
    if (stopped) return;
    stopped = true;
    if (timer) clearTimeout(timer);
    end();
  };
  const play = (i: number): void => {
    if (stopped) return;
    if (i > 0) groups[i - 1].classList.remove('rd-uml-msg-active');
    // the previous message's dot has arrived: one dot at a time
    for (const d of dots.splice(0)) d.remove();
    if (i >= groups.length) {
      stopped = true;
      end();
      return;
    }
    const g = groups[i];
    g.classList.remove('rd-uml-msg-pending');
    g.classList.add('rd-uml-msg-active');
    host.dataset.umlMessage = String(i);
    const moveMs = Math.round(opts.perMessageMs * 0.75);
    const ends = arrowEnds(g);
    if (ends && typeof (g as Element).animate === 'function') {
      const dot = document.createElementNS(SVG_NS, 'circle');
      dot.setAttribute('class', 'rd-uml-msg-dot');
      dot.setAttribute('cx', String(ends.x1));
      dot.setAttribute('cy', String(ends.y1));
      dot.setAttribute('r', '4');
      g.appendChild(dot);
      dots.push(dot);
      const dx = ends.x2 - ends.x1;
      const dy = ends.y2 - ends.y1;
      const run = dot.animate([{ transform: 'translate(0px, 0px)' }, { transform: `translate(${dx}px, ${dy}px)` }], { duration: moveMs, easing: 'ease-in-out', fill: 'forwards' });
      animations.push(run);
    }
    opts.onMessage?.(readMessage(g), moveMs);
    timer = setTimeout(() => play(i + 1), opts.perMessageMs);
  };
  play(0);
  return { done, stop };
}
