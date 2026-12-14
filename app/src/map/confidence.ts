// How far an animal's position can be trusted, from the SAME freshness rule as the herd headline (services/positionsHeadline).
import { freshMsOf } from '../services/positionsHeadline.ts';
import type { Confidence } from './types.ts';

export function positionConfidence(a: { collarId: string | null; lastSeenAt: string | null; expectedIntervalSec?: number | null }, now: number): Confidence {
  if (!a.collarId) return 'unconfirmed'; // no collar: the position (if any) is a manual / demo one
  const seen = a.lastSeenAt ? Date.parse(a.lastSeenAt) : NaN;
  if (!Number.isFinite(seen)) return 'unconfirmed';
  return now - seen <= freshMsOf(a) ? 'fresh' : 'stale';
}
