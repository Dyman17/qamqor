// The state machine of the error boundary, without React: node --test runs it.
export interface BoundaryState {
  failed: boolean;
}
export const BOUNDARY_START: BoundaryState = { failed: false };
/** what getDerivedStateFromError returns: the one place that turns the boundary to "failed" */
export const boundaryFailed = (_s: BoundaryState = BOUNDARY_START): BoundaryState => ({ failed: true });

/** a second failure within this time means "Перезапустить" does not help: the second action is offered */
export const REPEAT_WINDOW_MS = 60_000;
/** the failures kept (their times); returns the new list and whether this one is a repeat */
export function recordFailure(times: readonly number[], now: number, windowMs = REPEAT_WINDOW_MS): { times: number[]; repeated: boolean } {
  const recent = times.filter((x) => now - x >= 0 && now - x <= windowMs);
  return { times: [...recent, now], repeated: recent.length >= 1 };
}
