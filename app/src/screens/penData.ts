import { useMemo } from 'react';
import { api } from '../services/api';
import { useLoad } from '../state/useLoad';
import { usePolling } from '../state/usePolling';
import { useMinuteNow } from '../ui/Fresh';
import { penDelivery, type PenDelivery } from '../services/delivery';
import type { Animal, GeofencePen } from '../types';

/** The three lists the pen screens read and the delivery of every pen (services/delivery.ts). `now` changes once a minute: the words never tick. */
export function usePenData(navigation: unknown) {
  const pens = useLoad(() => api.getGeofences(), navigation, undefined, { snapshot: 'geofences' });
  const animals = useLoad(() => api.getAnimals(), navigation, undefined, { snapshot: 'animals' });
  // the collars carry the delivery state; a failed read is NOT "no collars": it stays an error and no delivery is claimed
  const collars = useLoad(() => api.getCollars(), navigation);
  usePolling(navigation, [pens.poll, animals.poll, collars.poll]);
  const now = useMinuteNow();
  const deliveries = useMemo(() => {
    const m = new Map<string, PenDelivery>();
    for (const p of pens.data ?? []) m.set(p.id, penDelivery((animals.data ?? []).filter((a) => a.penId === p.id), animals.data ? collars.data : null, now));
    return m;
  }, [pens.data, animals.data, collars.data, now]);
  return { pens, animals, collars, now, deliveries };
}

export type PenData = ReturnType<typeof usePenData>;
export const animalsOfPen = (animals: readonly Animal[] | null, pen: GeofencePen): Animal[] => (animals ?? []).filter((a) => a.penId === pen.id);
