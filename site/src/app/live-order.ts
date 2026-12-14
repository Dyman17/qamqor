/**
 * Live stream ordering. The server no longer broadcasts stale, retried or queued samples, but a client must not trust that alone:
 * an event older than what is already shown for the animal (an old queued LoRa packet, a reconnect replay) would move the live
 * marker backwards. Pure functions, no DOM: tested with node --test.
 */
export interface LiveEventStamp {
  lastSeenAt?: string | null;
  positionSource?: string | null;
  controlMode?: string | null;
}

const ms = (iso: string | null | undefined): number => (iso ? Date.parse(iso) : NaN);

/** The operator's point of a GPS_MANUAL collar: not a GPS sample, so its (collar ping) time says nothing about its freshness. */
export function isOperatorPosition(ev: LiveEventStamp): boolean {
  return ev.positionSource === 'MANUAL' || ev.controlMode === 'GPS_MANUAL';
}

/** true = apply the event. An event strictly older than the shown lastSeenAt is dropped; equal or newer, unparseable and operator GPS_MANUAL events are applied. */
export function acceptLiveEvent(shownLastSeenAt: string | null | undefined, ev: LiveEventStamp): boolean {
  if (isOperatorPosition(ev)) return true;
  const incoming = ms(ev.lastSeenAt);
  const shown = ms(shownLastSeenAt);
  if (Number.isNaN(incoming) || Number.isNaN(shown)) return true;
  return incoming >= shown;
}

/** The lastSeenAt to keep after an event: the later of the two, so even an applied operator event never moves it backwards. */
export function laterLastSeenAt(shownLastSeenAt: string | null | undefined, incoming: string | null | undefined): string | null {
  const a = ms(shownLastSeenAt);
  const b = ms(incoming);
  if (Number.isNaN(b)) return shownLastSeenAt ?? null;
  if (Number.isNaN(a) || b >= a) return incoming as string;
  return shownLastSeenAt as string;
}
