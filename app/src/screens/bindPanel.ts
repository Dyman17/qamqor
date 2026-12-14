// What the "bind a collar" panel of the animal profile shows. Pure, so it is tested.
// "No free collars" is said only after a load that finished without error. While a refresh runs, a cached empty list is not
// that answer (a collar may have just been registered); after a failed refresh the cached list is stale, so it is not offered.
export type BindPanel =
  | { kind: 'loading' }
  | { kind: 'error' }
  | { kind: 'empty' }
  | { kind: 'list'; /** refresh in progress: the list is shown but not actionable */ disabled: boolean };

export function bindPanelState(p: { loading: boolean; hasData: boolean; failed: boolean; freeCount: number }): BindPanel {
  if (p.loading) return p.hasData && p.freeCount > 0 && !p.failed ? { kind: 'list', disabled: true } : { kind: 'loading' };
  if (p.failed || !p.hasData) return { kind: 'error' };
  return p.freeCount === 0 ? { kind: 'empty' } : { kind: 'list', disabled: false };
}
