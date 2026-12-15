/**
 * The seam to the push provider. The dispatcher only knows this interface; tests use a fake and nothing in the test suite ever
 * reaches Google. `available` is false when no credentials are configured: push is then cleanly OFF (no outbox rows are written).
 */
export type PushLocale = 'ru' | 'kk';

export interface PushMessage {
  /** The device token. Never logged, never returned by any route. */
  token: string;
  locale: PushLocale;
  /** Opaque ids only: no animal, farm or collar names, no coordinates. */
  alertId: string;
  farmId: string;
  /** One notification per event: a repeat replaces the earlier one on the phone. */
  tag: string;
  /** Seconds the provider may hold the message (the rest of the relevance window). */
  ttlSec: number;
}

export type PushResult =
  | { ok: true }
  /** The token is dead (uninstalled, rotated, malformed): the subscription must be removed. */
  | { ok: false; kind: 'invalid-token'; code: string }
  /** Worth another try inside the relevance window (provider unavailable, quota, network). */
  | { ok: false; kind: 'temporary'; code: string }
  /** Retrying cannot help (misconfigured credentials, rejected payload). */
  | { ok: false; kind: 'permanent'; code: string };

export abstract class PushSender {
  abstract readonly available: boolean;
  abstract send(message: PushMessage): Promise<PushResult>;
}

/** Used without credentials. */
export class DisabledPushSender extends PushSender {
  readonly available = false;
  async send(): Promise<PushResult> {
    return { ok: false, kind: 'permanent', code: 'PUSH_DISABLED' };
  }
}
