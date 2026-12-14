/**
 * Live stream ordering. The server no longer broadcasts stale, retried or queued samples, but a client must not trust that alone:
 * an event older than what is already shown for the animal (an old queued LoRa packet, a reconnect replay) would move the live
 * marker backwards. Pure functions, no DOM: tested with node --test.
 */
export interface LiveEventStamp {
  /** Time of the last contact with the collar. It is NOT the time of the position (see positionAt). */
  lastSeenAt?: string | null;
  /**
   * Time of the position the event carries. null = the event carries no new position (pulse only, low accuracy, no operator point).
   * undefined = an older server without the field: positions are then ordered by lastSeenAt, as before.
   */
  positionAt?: string | null;
  lastHeartRateAt?: string | null;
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

/** What the client already shows for an animal (mutated by commitLivePosition). */
export interface LiveShown {
  /** Time of the shown position (mirrors the stored lastSeenAt of the animal). */
  lastSeenAt?: string | null;
  /** Time of the last GPS position applied from the stream. */
  positionAt?: string | null;
  /** Time of the last operator (GPS_MANUAL) move applied from the stream. */
  operatorAt?: string | null;
  positionSource?: string | null;
  lastHeartRateAt?: string | null;
}

export interface LiveDecision {
  /** Apply the position (lat, lng, accuracy), the zone and the mode of the event. */
  position: boolean;
  /** Apply the pulse of the event. */
  pulse: boolean;
  /** Apply the non-position data (control mode) of the event: with the position, or when the event says it carries none. */
  meta: boolean;
}

const geq = (incoming: string | null | undefined, shown: string | null | undefined): boolean => {
  const a = ms(incoming);
  const b = ms(shown);
  return Number.isNaN(a) || Number.isNaN(b) || a >= b;
};

const laterOrNull = (a: string | null | undefined, b: string | null | undefined): string | null =>
  Number.isNaN(ms(a)) ? (Number.isNaN(ms(b)) ? null : (b as string)) : Number.isNaN(ms(b)) ? (a as string) : ms(a) >= ms(b) ? (a as string) : (b as string);

/**
 * Orders an event against what is shown. With `positionAt` (new server) a position is ordered by ITS OWN time, separately from the
 * pulse (lastHeartRateAt) and from the contact time (lastSeenAt): a low-accuracy or pulse-only packet (positionAt null) never moves
 * the position, and cannot make a genuine fix that happened between those times look old. GPS positions are ordered among
 * themselves, operator moves among themselves (their own time). Without `positionAt` (older server) the old rule applies.
 */
export function decideLiveEvent(shown: LiveShown, ev: LiveEventStamp): LiveDecision {
  if (ev.positionAt === undefined) {
    const ok = acceptLiveEvent(shown.lastSeenAt, ev);
    return { position: ok, pulse: ok, meta: ok };
  }
  const pulse = geq(ev.lastHeartRateAt, shown.lastHeartRateAt);
  if (ev.positionAt === null) return { position: false, pulse, meta: true };
  const operator = isOperatorPosition(ev);
  // The shown clock of the same kind. Operator: the stream's last applied move or, for an animal shown as MANUAL (REST data), its
  // stored lastSeenAt (the move time). GPS: the stream's last applied fix, else the stored lastSeenAt unless the animal is shown as MANUAL.
  const manualShown = shown.positionSource === 'MANUAL';
  const known = operator
    ? laterOrNull(shown.operatorAt, manualShown ? shown.lastSeenAt : null)
    : shown.positionAt ?? (manualShown ? null : shown.lastSeenAt ?? null);
  const position = geq(ev.positionAt, known);
  return { position, pulse, meta: position };
}

/** After a position was applied: remember its time for the next comparison and keep lastSeenAt (the shown position time) forward only. */
export function commitLivePosition(shown: LiveShown, ev: LiveEventStamp): void {
  if (ev.positionAt === undefined) {
    if (ev.lastSeenAt) shown.lastSeenAt = laterLastSeenAt(shown.lastSeenAt, ev.lastSeenAt);
    return;
  }
  if (ev.positionAt === null) return;
  if (isOperatorPosition(ev)) {
    // keep the GPS clock where it was, so that the first real fix after the operator's move is compared with the last real one
    if (shown.positionAt === undefined && shown.positionSource !== 'MANUAL') shown.positionAt = shown.lastSeenAt ?? null;
    shown.operatorAt = laterLastSeenAt(shown.operatorAt, ev.positionAt);
  } else {
    shown.positionAt = laterLastSeenAt(shown.positionAt, ev.positionAt);
  }
  shown.lastSeenAt = laterLastSeenAt(shown.lastSeenAt, ev.positionAt);
}
