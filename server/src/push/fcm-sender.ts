import { Logger } from '@nestjs/common';
import { App, cert, deleteApp, initializeApp } from 'firebase-admin/app';
import { getMessaging } from 'firebase-admin/messaging';
import { FcmCredentials } from './push-config';
import { PUSH_CHANNEL_ID, PUSH_DATA_TYPE, PUSH_TEXT } from './push-messages';
import { PushMessage, PushResult, PushSender } from './push-sender';

// 'messaging/invalid-argument' is deliberately NOT here: it can also mean a bad payload, and a payload bug must not delete every subscription.
const INVALID_TOKEN_CODES = new Set([
  'messaging/registration-token-not-registered',
  'messaging/invalid-registration-token',
]);
const TEMPORARY_CODES = new Set([
  'messaging/internal-error',
  'messaging/server-unavailable',
  'messaging/unavailable',
  'messaging/device-message-rate-exceeded',
  'messaging/message-rate-exceeded',
  'messaging/topics-message-rate-exceeded',
  'app/network-error',
  'app/network-timeout',
]);

/** Pure: the provider's error code to our three kinds. Unknown codes are permanent (never retried blindly). */
export function classifyFcmError(code: string | undefined): 'invalid-token' | 'temporary' | 'permanent' {
  if (code && INVALID_TOKEN_CODES.has(code)) return 'invalid-token';
  if (code && TEMPORARY_CODES.has(code)) return 'temporary';
  return 'permanent';
}

/** The provider payload for one message: visible, localized, neutral, channel "breach", high priority, TTL, a tag per event. */
export function buildFcmPayload(m: PushMessage) {
  const text = PUSH_TEXT[m.locale] ?? PUSH_TEXT.ru;
  return {
    token: m.token,
    notification: { title: text.title, body: text.body },
    data: { type: PUSH_DATA_TYPE, alertId: m.alertId, farmId: m.farmId },
    android: {
      priority: 'high' as const,
      ttl: Math.max(1, Math.floor(m.ttlSec)) * 1000,
      collapseKey: m.tag,
      notification: { channelId: PUSH_CHANNEL_ID, tag: m.tag, priority: 'max' as const },
    },
  };
}

/** firebase-admin behind the PushSender interface. Credentials are passed in from the environment; nothing is read from a file. */
export class FcmPushSender extends PushSender {
  readonly available = true;
  private readonly logger = new Logger('FcmPushSender');
  private app: App | null = null;

  constructor(private readonly credentials: FcmCredentials) {
    super();
  }

  private messaging() {
    if (!this.app) {
      this.app = initializeApp({ credential: cert({ projectId: this.credentials.projectId, clientEmail: this.credentials.clientEmail, privateKey: this.credentials.privateKey }) }, 'qamqor-push');
    }
    return getMessaging(this.app);
  }

  async send(message: PushMessage): Promise<PushResult> {
    try {
      await this.messaging().send(buildFcmPayload(message));
      return { ok: true };
    } catch (e: any) {
      const code = typeof e?.code === 'string' ? e.code : typeof e?.errorInfo?.code === 'string' ? e.errorInfo.code : 'unknown';
      const kind = classifyFcmError(code);
      // The code only: the provider's message may quote the token.
      this.logger.warn(`FCM send failed: ${code} (${kind})`);
      return { ok: false, kind, code };
    }
  }

  async close(): Promise<void> {
    if (this.app) await deleteApp(this.app).catch(() => undefined);
    this.app = null;
  }
}
