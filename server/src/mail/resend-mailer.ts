import { Injectable, Logger } from '@nestjs/common';
import type { Mailer, MailMessage } from './mailer';

const RESEND_URL = 'https://api.resend.com/emails';
const DEFAULT_TIMEOUT_MS = 10_000;

/**
 * Real transport: Resend HTTP API over the global fetch (no SDK dependency).
 * Errors carry only the HTTP status: never the response body, the message text (it holds
 * reset/invite tokens), the recipient or the API key.
 */
@Injectable()
export class ResendMailer implements Mailer {
  private readonly logger = new Logger('Mailer');

  constructor(
    private readonly apiKey: string,
    private readonly from: string,
    private readonly timeoutMs: number = DEFAULT_TIMEOUT_MS,
  ) {}

  status(): 'none' | 'configured' {
    return 'configured';
  }

  async send(message: MailMessage): Promise<void> {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), this.timeoutMs);
    let res: Response;
    try {
      res = await fetch(RESEND_URL, {
        method: 'POST',
        headers: { Authorization: `Bearer ${this.apiKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ from: this.from, to: [message.to], subject: message.subject, text: message.text }),
        signal: ctrl.signal,
      });
    } catch (e: any) {
      // the original error is dropped on purpose: its text is not ours to log
      throw new Error(e?.name === 'AbortError' ? `Resend request timed out after ${this.timeoutMs} ms` : 'Resend request failed (network)');
    } finally {
      clearTimeout(timer);
    }
    void res.body?.cancel().catch(() => undefined);
    if (!res.ok) {
      this.logger.error(`Resend rejected a message: HTTP ${res.status}`);
      throw new Error(`Resend responded with HTTP ${res.status}`);
    }
  }
}
