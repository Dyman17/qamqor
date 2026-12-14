// Error -> localized text. No RN imports, so node --test can run it.
// An error is shown by its server `code`; an unknown code gets a generic localized line, NEVER the server's own message.
import { txText } from '../i18n/translate.ts';
import type { MsgKey, TFn, Tx } from '../i18n/types';

const KNOWN_CODES = ['UNAUTHENTICATED', 'FORBIDDEN_ROLE', 'FORBIDDEN_FARM', 'NOT_FOUND', 'CONFLICT', 'RATE_LIMITED', 'VALIDATION', 'UNAVAILABLE', 'PAYLOAD_TOO_LARGE', 'CMD_SEQ_EXHAUSTED', 'LORA_TEST_NOT_SUPPORTED'] as const;

/** What a screen was doing when the server answered CONFLICT: the general CONFLICT text is neutral, these say what clashed. */
export type ConflictContext = 'tag' | 'collarCode' | 'collarBound' | 'email';
const CONFLICT_KEYS = { tag: 'err.conflict.tag', collarCode: 'err.conflict.collarCode', collarBound: 'err.conflict.collarBound', email: 'err.conflict.email' } as const;

const isApiLike = (e: unknown): e is { status: number; code: string } =>
  typeof e === 'object' && e !== null && typeof (e as { status?: unknown }).status === 'number' && typeof (e as { code?: unknown }).code === 'string';

/** The message of any error thrown by the API layer: a known code, the generic line, or "no connection" for a non-HTTP failure. */
export function errorTx(e: unknown, conflict?: ConflictContext): Tx {
  if (!isApiLike(e)) return { k: 'err.network' };
  if (e.code === 'CONFLICT' && conflict) return { k: CONFLICT_KEYS[conflict] };
  return (KNOWN_CODES as readonly string[]).includes(e.code) ? { k: `err.${e.code}` as MsgKey } : { k: 'err.generic' };
}

export const errorText = (e: unknown, t: TFn, conflict?: ConflictContext): string => txText(t, errorTx(e, conflict));
