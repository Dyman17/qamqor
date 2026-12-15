// The seven states of the urgent notifications (next.md 4.2) and the rule that says which one the phone is in. Pure.
// "Enabled" is claimed only when all four hold: the Android permission, the channel switched on, a registered installation, `available: true`.

export type PushState = 'on' | 'off' | 'denied' | 'channelOff' | 'noGoogle' | 'unavailable' | 'failed' | 'checking';

export interface PushFacts {
  /** the person's own choice stored on this phone (false until they pressed "Включить уведомления") */
  consent: boolean;
  /** Android permission; null = not asked / not known yet */
  permission: 'granted' | 'denied' | 'undetermined' | null;
  /** the "breach" channel is switched off in Android settings */
  channelOff: boolean;
  /** the phone has no Google Play services (no device token can exist) */
  noGoogle: boolean;
  /** this BUILD has no Firebase config (no google-services.json): no token can exist, the cause is the build, not the person; shown as "not working yet", no retry */
  noFirebase: boolean;
  /** the last registration of the installation: not tried, went through, or failed */
  registration: 'none' | 'ok' | 'failed';
  /** what the server says: null = not known; an old server without /push routes counts as false */
  available: boolean | null;
  /** a check is running right now */
  busy: boolean;
}

export function pushState(f: PushFacts): PushState {
  if (f.noGoogle) return 'noGoogle';
  if (!f.consent) return 'off';
  if (f.permission === 'denied') return 'denied';
  if (f.channelOff) return 'channelOff';
  if (f.noFirebase) return 'unavailable';
  if (f.busy && f.registration !== 'ok') return 'checking';
  if (f.registration === 'failed') return 'failed';
  if (f.registration === 'ok' && f.available === false) return 'unavailable';
  if (f.registration === 'ok' && f.available === true && f.permission === 'granted') return 'on';
  return f.busy ? 'checking' : 'failed';
}

/** where the state is told on the alerts screen: a banner over the list (they relied on it and it stopped), a quiet line under it, or nothing */
export function alertsPlacement(s: PushState, consent: boolean): 'banner' | 'line' | 'none' {
  switch (s) {
    case 'denied':
    case 'channelOff':
    case 'unavailable':
    case 'failed':
      return 'banner';
    case 'checking':
      return 'none';
    case 'on':
    case 'off':
    case 'noGoogle':
      return 'line';
    default:
      return consent ? 'banner' : 'line';
  }
}

/** a check shorter than a second shows nothing (next.md 4.2): the text of "checking" is for a slow one */
export const CHECKING_AFTER_MS = 1000;
