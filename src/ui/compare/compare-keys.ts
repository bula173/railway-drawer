/**
 * @file compare-keys.ts
 * @brief The compare view's key interceptor (eager, tiny): the lazy view (compare-view.ts) sets
 *        its handler while it is open; boot/features.ts adds `compareKeydown` to the app keymap.
 */
let handler: ((e: KeyboardEvent) => boolean) | null = null;

export function setCompareKeyHandler(next: ((e: KeyboardEvent) => boolean) | null): void {
  handler = next;
}

/** True when the open compare view took the key. */
export function compareKeydown(e: KeyboardEvent): boolean {
  return handler ? handler(e) : false;
}
