// The state machine of the error boundary, without React: node --test runs it.
export interface BoundaryState {
  failed: boolean;
  /** how many times the tree failed since the app started (a restart shows the screen again if it fails again) */
  count: number;
}
export const BOUNDARY_START: BoundaryState = { failed: false, count: 0 };
export const boundaryFailed = (s: BoundaryState): BoundaryState => ({ failed: true, count: s.count + 1 });
