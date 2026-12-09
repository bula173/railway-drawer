/**
 * @file etcs-overlay-hook.ts
 * @brief The ETCS overlay follows its trains in the editor, the eager part (small): the graph installer
 *        (setup-graph.ts 'etcs-overlay-follow', editor graphs only).
 *
 * show_etcs_state keeps its input on the overlay layer (`rdEtcsState`). An edit that moves a train the
 * overlay shows (its train, or one of its other trains: drag, arrow keys, set_states, place_on_track, …)
 * gets the overlay drawn again from that input at the new position (etcs-overlay-follow.ts), appended to
 * the SAME edit (like auto-occupancy, which runs before it and sets the train's km), so one Ctrl+Z undoes
 * the move and the redrawn overlay. The front, the MA arrow and the braking curves then start at the new
 * front; the MA (routes / EoA) stays as it was given. Undo / redo replay edits without BEFORE_UNDO, so they
 * never redraw; an edit that draws the overlay itself (show_etcs_state), loading a file or switching pages
 * (RootChange) are left alone. Only the listener is eager; which trains an edit moved and the redraw are
 * lazy (import() on the first edit while the drawing has an overlay; that edit then gets the redraw as
 * an edit of its own).
 */
import type { EventObject, EventSource, Graph } from '@maxgraph/core';
import { InternalEvent } from '@maxgraph/core';
import { reportLoadFailure } from '../core/load-failure';

/** The overlay layer (etcs-overlay-tool.ts ETCS_OVERLAY_LAYER_ID; not imported: that module is lazy). */
const LAYER_ID = 'rd-etcs-overlay';

type FollowModule = typeof import('./etcs-overlay-follow');
let logic: FollowModule | null = null;
let loading: Promise<FollowModule | null> | null = null;

function loadFollow(): Promise<FollowModule | null> {
  loading ??= import('./etcs-overlay-follow').then(
    (m) => (logic = m),
    (e: unknown) => {
      loading = null;
      reportLoadFailure('warn', 'Railway', 'the ETCS overlay could not follow the train', e);
      return null;
    }
  );
  return loading;
}

/** setup-graph.ts installer (after auto-occupancy): the overlay is drawn again when its train moves. */
export function installEtcsOverlayFollow(graph: Graph): () => void {
  const model = graph.getDataModel();
  let busy = false;
  const run = (m: FollowModule, changes: readonly unknown[]): void => {
    const moved = m.movedTrains(changes);
    if (!moved) return;
    busy = true;
    try {
      m.followTrains(graph, moved.trains, moved.refreshKm);
    } finally {
      busy = false;
    }
  };
  const onBeforeUndo = (_sender: EventSource, evt: EventObject): void => {
    if (busy || !graph.isEnabled() || !model.getCell(LAYER_ID)) return;
    const changes = (evt.getProperty('edit') as { changes?: unknown[] } | undefined)?.changes ?? [];
    if (logic) {
      run(logic, changes);
      return;
    }
    void loadFollow().then((m) => {
      if (m && graph.container) run(m, changes);
    });
  };
  model.addListener(InternalEvent.BEFORE_UNDO, onBeforeUndo);
  return () => model.removeListener(onBeforeUndo);
}
