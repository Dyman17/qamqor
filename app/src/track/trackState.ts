// The state of the track screen (design v5, next.md section 3). Pure: node --test runs this code; the hook only feeds it answers.
import { mergePoints, TRACK_LIMIT, type TrackRange } from './segments.ts';
import type { TrackPoint } from '../types';

export interface TrackState {
  range: TrackRange;
  /** loading: nothing to show yet ("no points" is NEVER said before an answer); error: failed with nothing to show; ready: points (maybe none) */
  status: 'loading' | 'ready' | 'error';
  /** ascending in time */
  points: TrackPoint[];
  /** epoch ms of the last successful answer for THIS range; null = none */
  at: number | null;
  /** the last page was full: earlier points may exist */
  truncated: boolean;
  more: 'idle' | 'loading' | 'failed' | 'none';
  /** the last refresh failed, the older result stays on screen with its time */
  stale: boolean;
}

export type TrackAction =
  | { type: 'start'; range: TrackRange }
  | { type: 'ok'; range: TrackRange; points: TrackPoint[]; now: number }
  | { type: 'fail'; range: TrackRange }
  | { type: 'olderStart' }
  | { type: 'olderOk'; points: TrackPoint[] }
  | { type: 'olderFail' };

export const initTrack = (range: TrackRange): TrackState => ({ range, status: 'loading', points: [], at: null, truncated: false, more: 'idle', stale: false });

export function trackReduce(s: TrackState, a: TrackAction): TrackState {
  switch (a.type) {
    case 'start':
      // another range starts from nothing; the same range (a retry) keeps what it showed
      return a.range !== s.range ? initTrack(a.range) : { ...s, status: s.at !== null ? 'ready' : 'loading' };
    case 'ok':
      return a.range !== s.range ? s : { ...s, status: 'ready', points: a.points, at: a.now, truncated: a.points.length >= TRACK_LIMIT, more: 'idle', stale: false };
    case 'fail':
      if (a.range !== s.range) return s;
      return s.at !== null ? { ...s, status: 'ready', stale: true } : { ...s, status: 'error' };
    case 'olderStart':
      return { ...s, more: 'loading' };
    case 'olderOk': {
      const merged = mergePoints(s.points, a.points);
      const added = merged.length - s.points.length;
      const full = a.points.length >= TRACK_LIMIT;
      return { ...s, points: merged, truncated: full && added > 0, more: added === 0 ? 'none' : 'idle' };
    }
    case 'olderFail':
      return { ...s, more: 'failed' };
  }
}
