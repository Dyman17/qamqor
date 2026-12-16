import { useEffect, useRef } from 'react';
import { AppState } from 'react-native';
import { createPoller } from './poller';

/** Refreshes the screen data every 30 s (and at once when the app comes back to the foreground) while the screen is focused and the app is in the foreground (state/poller.ts: one request at a time,
 *  backoff after errors). `polls` are the `poll` functions of useLoad; the cycle counts as a success when all of them did. */
export function usePolling(navigation: any, polls: ReadonlyArray<() => Promise<boolean>>): void {
  const ref = useRef(polls);
  ref.current = polls;
  useEffect(() => {
    const poller = createPoller(async () => {
      const r = await Promise.all(ref.current.map((p) => p()));
      return r.every(Boolean);
    });
    let focused = navigation?.isFocused ? navigation.isFocused() : true;
    let active = AppState.currentState === 'active';
    const sync = () => (focused && active ? poller.start() : poller.stop());
    sync();
    const subs = [
      navigation?.addListener?.('focus', () => { focused = true; sync(); }),
      navigation?.addListener?.('blur', () => { focused = false; sync(); }),
      AppState.addEventListener('change', (s) => {
        const resumed = s === 'active' && !active;
        active = s === 'active';
        sync();
        // back from the background: the data is as old as the pause, so refresh now instead of after the next 30 s
        if (resumed && focused && !poller.busy()) void Promise.all(ref.current.map((p) => p()));
      }),
    ];
    return () => {
      poller.stop();
      subs.forEach((off) => (typeof off === 'function' ? off() : off?.remove?.()));
    };
  }, [navigation]);
}
