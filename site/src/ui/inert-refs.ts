/** Reference-counted `inert`: several dialogs can be open at once, and the page behind them is released only when the last one closes.
 *  Elements that were already inert before we touched them are left alone. */
export interface Inertable { inert: boolean }
const owned = new Map<Inertable, number>();

/** Make `el` inert on behalf of one dialog. Returns whether this dialog now holds a reference (and must release it). */
export function acquireInert(el: Inertable): boolean {
  const n = owned.get(el);
  if (n !== undefined) { owned.set(el, n + 1); return true; }
  if (el.inert) return false; // inert for someone else's reason
  el.inert = true;
  owned.set(el, 1);
  return true;
}

export function releaseInert(el: Inertable): void {
  const n = owned.get(el);
  if (n === undefined) return;
  if (n <= 1) { owned.delete(el); el.inert = false; } else owned.set(el, n - 1);
}
