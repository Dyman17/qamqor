import { useCallback, useEffect, useReducer, useRef } from 'react';
import { serverNow } from '../services/serverClock';
import { api } from '../services/api';
import { initTrack, trackReduce } from './trackState.ts';
import { trackQuery, type TrackRange } from './segments.ts';

/** Loads the track of one animal for a range and keeps it in the pure state of trackState.ts. A late answer for another range or animal is ignored there. */
export function useTrack(animalId: string, range: TrackRange) {
  const [state, dispatch] = useReducer(trackReduce, range, initTrack);
  const live = useRef({ animalId, range });
  live.current = { animalId, range };
  const stateRef = useRef(state);
  stateRef.current = state;

  const load = useCallback(() => {
    const started = { animalId, range };
    dispatch({ type: 'start', range });
    api
      .getTrack(animalId, trackQuery(range, serverNow(), null))
      .then((points) => {
        if (live.current.animalId === started.animalId) dispatch({ type: 'ok', range: started.range, points, now: serverNow() });
      })
      .catch(() => {
        if (live.current.animalId === started.animalId) dispatch({ type: 'fail', range: started.range });
      });
  }, [animalId, range]);

  useEffect(() => {
    load();
  }, [load]);

  const older = useCallback(() => {
    const first = stateRef.current.points[0];
    if (!first) return;
    const started = { animalId, range };
    dispatch({ type: 'olderStart' });
    api
      .getTrack(animalId, trackQuery(range, serverNow(), first.at))
      .then((points) => {
        if (live.current.animalId === started.animalId && live.current.range === started.range) dispatch({ type: 'olderOk', points });
      })
      .catch(() => {
        if (live.current.animalId === started.animalId && live.current.range === started.range) dispatch({ type: 'olderFail' });
      });
  }, [animalId, range]);

  return { state, reload: load, older };
}
