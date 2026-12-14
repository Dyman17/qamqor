import type { KV } from './sessionStore';

// SecureStore has no web support: the session stays in plain storage, as before.
export const secureKv: KV | null = null;
