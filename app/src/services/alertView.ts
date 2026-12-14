// What the alerts' right pane shows for the selected id. Pure: node --test runs the code the screen uses.
// The pane works from the UNFILTERED history, so a filter that hides the selected event never closes it. A refresh or "load more"
// never changes which event is selected; an event that is not in the current records is shown from the last copy, read-only.
import type { AlertItem } from '../types';

export type AlertPane =
  | { kind: 'empty' }
  /** the event is in the records (or they are still being read): its actions work */
  | { kind: 'live'; item: AlertItem }
  /** the records were read and the event is not in them: the last known copy, no actions */
  | { kind: 'stale'; item: AlertItem };

export function resolveAlertPane(selectedId: string | null, items: readonly AlertItem[], remembered: AlertItem | null, recordsRead: boolean, reading: boolean): AlertPane {
  if (!selectedId) return { kind: 'empty' };
  const found = items.find((a) => a.id === selectedId);
  if (found) return { kind: 'live', item: found };
  const last = remembered && remembered.id === selectedId ? remembered : null;
  if (!last) return { kind: 'empty' };
  // while the records are being read the copy stands in for the event; only a finished read can say it is missing
  return recordsRead && !reading ? { kind: 'stale', item: last } : { kind: 'live', item: last };
}

/** the event's own place: the coordinates the server stored with the event, never the animal's current position */
export function eventPlace(a: Pick<AlertItem, 'lat' | 'lng'>): { lat: number; lng: number } | null {
  const ok = (v: unknown, lim: number): v is number => typeof v === 'number' && Number.isFinite(v) && Math.abs(v) <= lim;
  return ok(a.lat, 90) && ok(a.lng, 180) ? { lat: a.lat, lng: a.lng } : null;
}
