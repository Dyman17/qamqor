// The track of an animal as DRAWN and LISTED (design v5, next.md section 3). Pure: node --test runs this code.
// The server gives points, not movement. Points are joined by a line ONLY inside one `segmentId` (a change of id is a break that stays
// empty); a point whose time is unreliable, an operator-set position (MANUAL) and a row without a segment id (an older server) are never joined.
// No distance, no speed: they would be invented.
import { isDrawable } from '../map/geojson.ts';
import type { TFn } from '../i18n/types';
import type { TrackPoint } from '../types';

/** the biggest page the server returns (GET /animals/:id/track?limit) */
export const TRACK_LIMIT = 500;
/** a gap shorter than this says nothing */
const MIN_GAP_MS = 60_000;

export type PartKind =
  /** one segment of 2+ points: a solid line */
  | 'line'
  /** one reliable point: a marker, no line */
  | 'single'
  /** a point whose time the collar did not know: a separate grey ring */
  | 'unreliable'
  /** operator-set positions (GPS_MANUAL): grey dots */
  | 'manual'
  /** rows without a segment id (an older server): continuity unknown, dots */
  | 'unlinked';

export interface TrackPt {
  lat: number;
  lng: number;
  ms: number;
  at: string;
  accuracyM: number | null;
  isOutside: boolean;
  backfill: boolean;
}

export interface DrawnLine {
  kind: 'in' | 'out';
  points: TrackPt[];
}

export interface TrackPart {
  /** stable within one build: the index in time order */
  id: string;
  kind: PartKind;
  segmentId: string | null;
  source: 'GPS' | 'MANUAL' | 'DEMO' | null;
  points: TrackPt[];
  startMs: number;
  endMs: number;
  /** polylines of a 'line' part (inside grey, outside red); empty for every other kind */
  drawn: DrawnLine[];
  outsideNow: boolean;
  /** the start of the LAST outside run when the part ends outside */
  outsideSince: number | null;
  /** first and last outside point of the part (null = never outside) */
  outsideFrom: number | null;
  outsideTo: number | null;
}

export interface TrackGap {
  /** the gap lies between parts[after] and parts[after + 1] */
  after: number;
  ms: number;
}

export interface TrackModel {
  /** ascending in time */
  parts: TrackPart[];
  gaps: TrackGap[];
  gapCount: number;
  total: number;
  /** points that could not be drawn (bad coordinate or time) */
  dropped: number;
  firstMs: number | null;
  lastMs: number | null;
}

function toPt(p: TrackPoint): TrackPt | null {
  const ms = typeof p?.at === 'string' ? Date.parse(p.at) : Number.NaN;
  if (!Number.isFinite(ms) || !isDrawable(p.lng, p.lat)) return null;
  return { lat: p.lat, lng: p.lng, ms, at: p.at, accuracyM: typeof p.accuracyM === 'number' && Number.isFinite(p.accuracyM) ? p.accuracyM : null, isOutside: p.isOutside === true, backfill: p.backfill === true };
}

export function buildTrack(points: readonly TrackPoint[]): TrackModel {
  const items: { pt: TrackPt; seg: string | null; source: TrackPart['source']; reliable: boolean; i: number }[] = [];
  let dropped = 0;
  points.forEach((p, i) => {
    const pt = toPt(p);
    if (!pt) {
      dropped++;
      return;
    }
    const source = p.source === 'GPS' || p.source === 'MANUAL' || p.source === 'DEMO' ? p.source : null;
    items.push({ pt, seg: typeof p.segmentId === 'string' && p.segmentId ? p.segmentId : null, source, reliable: p.timeReliable !== false, i });
  });
  items.sort((a, b) => a.pt.ms - b.pt.ms || a.i - b.i);

  const groups: { seg: string | null; source: TrackPart['source']; unreliable: boolean; pts: TrackPt[] }[] = [];
  for (const it of items) {
    const g = groups[groups.length - 1];
    const joins = !!g && !g.unreliable && it.reliable && g.seg === it.seg && g.source === it.source;
    if (joins) g.pts.push(it.pt);
    else groups.push({ seg: it.seg, source: it.source, unreliable: !it.reliable, pts: [it.pt] });
  }

  const parts: TrackPart[] = groups.map((g, idx) => {
    const kind: PartKind = g.unreliable ? 'unreliable' : g.seg === null ? 'unlinked' : g.source === 'MANUAL' ? 'manual' : g.pts.length >= 2 ? 'line' : 'single';
    const drawn: DrawnLine[] = [];
    if (kind === 'line') {
      // the edge to a point is red when that point is outside: the line turns red where the animal crossed the border
      for (let i = 1; i < g.pts.length; i++) {
        const k: DrawnLine['kind'] = g.pts[i].isOutside ? 'out' : 'in';
        const last = drawn[drawn.length - 1];
        if (last && last.kind === k) last.points.push(g.pts[i]);
        else drawn.push({ kind: k, points: [g.pts[i - 1], g.pts[i]] });
      }
    }
    const outs = g.pts.filter((p) => p.isOutside);
    const last = g.pts[g.pts.length - 1];
    let outsideSince: number | null = null;
    if (last.isOutside) {
      let i = g.pts.length - 1;
      while (i > 0 && g.pts[i - 1].isOutside) i--;
      outsideSince = g.pts[i].ms;
    }
    return {
      id: String(idx),
      kind,
      segmentId: g.seg,
      source: g.source,
      points: g.pts,
      startMs: g.pts[0].ms,
      endMs: last.ms,
      drawn,
      outsideNow: last.isOutside,
      outsideSince,
      outsideFrom: outs.length ? outs[0].ms : null,
      outsideTo: outs.length ? outs[outs.length - 1].ms : null,
    };
  });

  const gaps: TrackGap[] = [];
  for (let i = 0; i + 1 < parts.length; i++) {
    const ms = parts[i + 1].startMs - parts[i].endMs;
    if (ms >= MIN_GAP_MS) gaps.push({ after: i, ms });
  }
  return {
    parts,
    gaps,
    gapCount: gaps.length,
    total: items.length,
    dropped,
    firstMs: items.length ? items[0].pt.ms : null,
    lastMs: items.length ? items[items.length - 1].pt.ms : null,
  };
}

// ---- request and merge -------------------------------------------------------------------------------------------------------------

export type TrackRange = 'day' | 'week';
export const RANGE_MS: Record<TrackRange, number> = { day: 24 * 3600 * 1000, week: 7 * 24 * 3600 * 1000 };

/** the query of GET /animals/:id/track; `olderThan` (the earliest time already shown) asks for the page before it */
export function trackQuery(range: TrackRange, now: number, olderThan: string | null): { from: string; to?: string; limit: number } {
  const q: { from: string; to?: string; limit: number } = { from: new Date(now - RANGE_MS[range]).toISOString(), limit: TRACK_LIMIT };
  if (olderThan) q.to = olderThan;
  return q;
}

const key = (p: TrackPoint) => `${p.at}|${p.lat}|${p.lng}|${p.source ?? ''}`;
/** the older page and what is shown: the same point (the bounds are inclusive) once, ascending by time */
export function mergePoints(shown: readonly TrackPoint[], older: readonly TrackPoint[]): TrackPoint[] {
  const seen = new Set<string>();
  const out: TrackPoint[] = [];
  for (const p of [...older, ...shown]) {
    const k = key(p);
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(p);
  }
  return out.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
}

// ---- durations ---------------------------------------------------------------------------------------------------------------------

export type DurUnit = 'd' | 'h' | 'm';
/** at most two units, the biggest first, never a zero part; under a minute is "1 min" (a gap of 0 minutes is not said) */
export function durationParts(ms: number): [DurUnit, number][] {
  const totalMin = Math.max(1, Math.round(ms / 60000));
  const d = Math.floor(totalMin / 1440);
  const h = Math.floor((totalMin % 1440) / 60);
  const m = totalMin % 60;
  const out: [DurUnit, number][] = [];
  if (d > 0) {
    out.push(['d', d]);
    if (h > 0) out.push(['h', h]);
  } else if (h > 0) {
    out.push(['h', h]);
    if (m > 0) out.push(['m', m]);
  } else out.push(['m', m]);
  return out;
}

export const durationText = (ms: number, t: TFn): string => durationParts(ms).map(([u, n]) => t(`dur.${u}` as const, { n })).join(' ');
