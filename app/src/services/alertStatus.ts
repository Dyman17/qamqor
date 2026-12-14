// Pure helpers for a failed alert status change (no RN imports, so node --test can run them).
import { errorTx } from './errors.ts';
import type { Tx } from '../i18n/types';

const statusOf = (e: unknown): number | undefined =>
  typeof e === 'object' && e !== null && typeof (e as { status?: unknown }).status === 'number' ? (e as { status: number }).status : undefined;

/** 409 on PATCH /alerts/:id/status means the alert was closed meanwhile; any other failure keeps the message of its error code. */
export function alertPatchErrorTx(e: unknown): Tx {
  return statusOf(e) === 409 ? { k: 'alerts.err.closed' } : errorTx(e);
}

/** 404 (gone) and 409 (closed elsewhere) mean the list is stale. */
export function alertPatchNeedsRefresh(e: unknown): boolean {
  const s = statusOf(e);
  return s === 404 || s === 409;
}

export interface CardError {
  key: string;
  id: string;
  /** a message, not a finished string: it is worded at render time, so a language switch re-words it */
  text: Tx;
  /** the row status when the failure happened */
  status: string;
}

/** The error text for a card, or null: another farm, another alert, or the row has changed since the failure. */
export function cardErrorVisible(err: CardError | null, key: string, item: { id: string; status: string }): Tx | null {
  return err && err.key === key && err.id === item.id && err.status === item.status ? err.text : null;
}
