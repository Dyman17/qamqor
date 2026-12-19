import { useEffect, useState } from 'react';
import { serverNow } from '../services/serverClock';
import { api } from '../services/api';
import { estimateMotion, type Motion } from '../services/motionEstimate.ts';

/** how far back the two newest points are looked for: the newest at most 10 min old plus a pair gap of at most 10 min */
const WINDOW_MS = 20 * 60_000;

/** The motion estimate of one animal from its last two track points. null = not loaded (or the request failed: nothing is shown, nothing guessed).
 *  Reloads when the animal or its last-seen time changes. */
export function useMotion(animalId: string | null, lastSeenAt: string | null | undefined): Motion | null {
  const [state, setState] = useState<{ id: string; at: string | null; m: Motion } | null>(null);
  const key = lastSeenAt ?? null;
  useEffect(() => {
    if (!animalId) return;
    let live = true;
    const now = serverNow();
    api
      .getTrack(animalId, { from: new Date(now - WINDOW_MS).toISOString(), limit: 2 })
      .then((pts) => { if (live) setState({ id: animalId, at: key, m: estimateMotion(pts, serverNow()) }); })
      .catch(() => { if (live) setState(null); });
    return () => { live = false; };
  }, [animalId, key]);
  return state && state.id === animalId ? state.m : null;
}
