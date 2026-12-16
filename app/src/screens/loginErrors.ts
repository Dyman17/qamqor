// Where a login error is shown (design v5: an error belongs to its field, in words under it). Pure, so node --test runs it.
import type { MsgKey } from '../i18n/types';

export type ErrorTarget = 'name' | 'email' | 'password' | 'form';

/**
 * 'login.err.credentials' ("enter email and password") goes under the first empty one; the name, the short password and the taken
 * email go under their own field; everything else (wrong password, no network, a sleeping server) is about the whole form.
 */
export function errorTarget(key: MsgKey, filled: { email: boolean; password: boolean }): ErrorTarget {
  switch (key) {
    case 'login.err.credentials':
      return !filled.email ? 'email' : 'password';
    case 'login.err.name':
      return 'name';
    case 'login.err.passwordShort':
    case 'login.err.passwordLong':
      return 'password';
    case 'err.conflict.email':
      return 'email';
    default:
      return 'form';
  }
}

/** the server hashes with bcrypt, which reads only the first 72 BYTES: a longer password is refused here with a message instead of silently cut */
export const PASSWORD_MAX_BYTES = 72;
export const utf8Bytes = (s: string): number => unescape(encodeURIComponent(s)).length;
