/**
 * Origin of a stored track point (migration 0023). Written once with the row; rows written before it keep null in every field and are
 * never guessed. The server does not compute speed or heading from these points.
 *
 * - pointSource: GPS (the collar's fix), MANUAL (stored while the collar was in GPS_MANUAL: the operator's point is what the animal showed,
 *   the stored coordinates are still the collar's last fix, so a client must not read movement out of such a pair) or DEMO (simulated
 *   collar or demo animal). null = unknown (an old row).
 * - timeReliable: false when the sample time was not known to the collar (a gateway packet with timeValid=false) or the packet carried
 *   neither `timestamp` nor `ageSec` (server receive time was used).
 * - backfill: the packet was a queued (history) one.
 * - segmentId: opaque id of a run of points that may be joined by a line: same device, same source, in time order, every gap at most
 *   10 minutes, every time reliable. It changes with the device, the source, a longer gap or an unreliable point.
 *   A point joins the segment of the nearest EARLIER stored point of the device (never a later one), so a queue uploaded in time order
 *   after an outage joins itself, and a point landing between two others joins the earlier one. A queue uploaded newest-first does not
 *   join: each point finds nothing earlier of its own batch, so the segments stay apart (a missing join, never a wrong one). A point with
 *   the same time as a stored one is a segment of its own. Ids carry no meaning beyond equality.
 */
export type PointSource = 'GPS' | 'MANUAL' | 'DEMO';

/** Largest gap between two consecutive stored points of one segment. */
export const SEGMENT_GAP_MS = 10 * 60_000;

export interface PrevPoint {
  timestamp: Date;
  pointSource: string | null;
  timeReliable: boolean | null;
  segmentId: string | null;
}

export interface Provenance {
  pointSource: PointSource;
  timeReliable: boolean;
  backfill: boolean;
  segmentId: string;
}

export function decideProvenance(i: { source: PointSource; timeReliable: boolean; backfill: boolean; at: Date; prev: PrevPoint | null; newId: () => string }): Provenance {
  const { source, timeReliable, backfill, at, prev } = i;
  const joins =
    timeReliable &&
    prev !== null &&
    prev.segmentId !== null &&
    prev.pointSource === source &&
    prev.timeReliable === true &&
    at.getTime() > prev.timestamp.getTime() &&
    at.getTime() - prev.timestamp.getTime() <= SEGMENT_GAP_MS;
  return { pointSource: source, timeReliable, backfill, segmentId: joins ? (prev as PrevPoint).segmentId! : i.newId() };
}
