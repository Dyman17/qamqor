// A hook the session calls just before it signs out: the push provider unsubscribes this phone while the token still works.
let hook: (() => void) | null = null;
export const setBeforeSignOut = (fn: (() => void) | null): void => {
  hook = fn;
};
export const runBeforeSignOut = (): void => {
  try {
    hook?.();
  } catch {
    /* a failed unsubscribe never blocks a sign-out */
  }
};
