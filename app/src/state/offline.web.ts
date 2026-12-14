import type { OfflineStore } from './offlineStore';

// The web build keeps today's behaviour: no offline snapshot (there is no secure store to hold the key).
export const offline: OfflineStore | null = null;
