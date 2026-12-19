import { useSyncExternalStore } from 'react';
import { serverClock } from './serverClock';

/** true while the phone's clock is more than two minutes off the server's (measured from the Date header of the answers) */
export const useClockWrong = (): boolean => useSyncExternalStore(serverClock.subscribe, serverClock.wrong, serverClock.wrong);
