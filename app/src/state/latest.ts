// "Only the newest request may write its answer." Each begin() invalidates every earlier token.
// A switch of farm calls begin() too, so a late answer for farm A cannot overwrite the state of farm B.
export interface Latest {
  begin(): () => boolean;
  invalidate(): void;
}

export function createLatest(): Latest {
  let gen = 0;
  return {
    begin() {
      const mine = ++gen;
      return () => mine === gen;
    },
    invalidate() {
      gen++;
    },
  };
}
