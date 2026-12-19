/** Server-aligned clock. A phone with a wrong clock would otherwise show live animals as stale (or the other way round):
 *  freshness and relative times are computed against `nowMs()`, which follows the server's `Date` response header. */
let skew = 0;
let seen = false;

/** Feed the `Date` header of a response. Missing, unparsable or cached (Age > 0) responses are ignored. */
export function observeServerDate(dateHeader: string | null | undefined, localNow: number, ageHeader?: string | null): void {
  if (!dateHeader) return;
  if (ageHeader && Number(ageHeader) > 0) return;
  const server = Date.parse(dateHeader);
  if (!Number.isFinite(server)) return;
  // the header has one-second resolution: aim at the middle of that second
  const raw = server + 500 - localNow;
  skew = seen ? skew * 0.7 + raw * 0.3 : raw;
  seen = true;
}

export const clockSkewMs = (): number => skew;
export const nowMs = (): number => Date.now() + skew;
/** tests only */
export function resetClock(): void { skew = 0; seen = false; }
