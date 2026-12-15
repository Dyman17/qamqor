// The notification the person tapped and the app could not open yet (signed out, another farm): kept until it is dealt with.
import { useSyncExternalStore } from 'react';
import type { OpenTarget } from './payload';

let current: OpenTarget | null = null;
const subs = new Set<() => void>();
export const setPending = (t: OpenTarget | null): void => {
  current = t;
  subs.forEach((f) => f());
};
export const getPending = (): OpenTarget | null => current;
export const usePending = (): OpenTarget | null =>
  useSyncExternalStore(
    (f) => {
      subs.add(f);
      return () => subs.delete(f);
    },
    () => current,
    () => current,
  );
