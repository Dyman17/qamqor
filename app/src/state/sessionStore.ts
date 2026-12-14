import type { MembershipDto, UserDto } from '../types';

// Where the signed-in session lives: ONE record under ONE key (v3).
//   native: Android Keystore (SecureStore), within its 2048-byte limit.   web: the same single key in AsyncStorage.
// The record holds the whole truth: token, user id, chosen farm and the small display data. One key = one write, so there is
// no mixed state to bind or repair. Memberships (large, not secret) are cached in plain storage tagged with the user id and are
// used only when that id equals the record's; the cache is never a source of identity.
//
// Nothing of the older schemes (v1 plain copy, v2 token + snapshot + binding + marker) is read, ever: they are deleted on every
// start (best effort) and the user signs in once more.
//
// The module is pure: both stores are passed in, so it is tested without Expo.

export interface KV {
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<void>;
  remove(key: string): Promise<void>;
}

export interface StoredSession {
  token: string;
  user: UserDto;
  memberships: MembershipDto[];
  farmId: string | null;
}

export const KEYS = {
  record: 'qamqor.session.v3',
  cache: 'qamqor.cache.v3',
} as const;

/** old keys: only ever deleted. plain: v1 copy with token, v2 snapshot, v2 marker. secure: v2 token, binding, marker. */
export const OLD_PLAIN_KEYS = ['qamqor.session.v1', 'qamqor.session.snapshot.v2', 'qamqor.session.signedout.v2'] as const;
export const OLD_SECURE_KEYS = ['qamqor.session.token.v2', 'qamqor.session.bind.v2', 'qamqor.session.signedout.v2'] as const;

/** SecureStore keeps small values; a documented safe size is 2048 bytes */
export const MAX_SECURE_BYTES = 2048;

/** the value a logout writes before deleting the record */
const SIGNED_OUT = JSON.stringify({ v: 3, in: 0 });

export type LoadResult =
  | { status: 'session'; session: StoredSession }
  | { status: 'none' }
  /** a store could not be read right now: nothing was deleted, nothing else was tried */
  | { status: 'unreadable' };

export interface SessionStore {
  /** never throws */
  load(): Promise<LoadResult>;
  /** true = the record is stored (one write, read back). false = the session lives in memory only. Never throws. */
  save(s: StoredSession): Promise<boolean>;
  /** A write that follows the session (refresh, farm change). Inside the queue the record is read again and written only while it
   *  still holds the SAME user AND token; otherwise the write is dropped ('stale': the session ended or changed elsewhere) so a
   *  background task can never bring back an identity. Only save() (an explicit login/register) creates one. */
  saveFollowing(s: StoredSession): Promise<'written' | 'stale' | 'failed'>;
  /** logout: overwrite with a signed-out value, then delete; either one succeeding is durable. Never throws. */
  clear(): Promise<{ durable: boolean }>;
}

function utf8Bytes(s: string): number {
  let n = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c < 0x80) n += 1;
    else if (c < 0x800) n += 2;
    else if (c >= 0xd800 && c <= 0xdbff) {
      n += 4;
      i++;
    } else n += 3;
  }
  return n;
}

const isStr = (v: unknown): v is string => typeof v === 'string';

/** the parsed record: `in:0` signed out, an object signed in, null = corrupt */
type Rec = { in: 0 } | { in: 1; t: string; u: string; f: string | null; n?: { email: string; fullName: string; phone: string | null } };

function parseRecord(raw: string): Rec | null {
  let v: unknown;
  try {
    v = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!v || typeof v !== 'object') return null;
  const o = v as Record<string, unknown>;
  if (o.v !== 3) return null;
  if (o.in === 0) return { in: 0 };
  if (o.in !== 1 || !isStr(o.t) || !o.t || !isStr(o.u) || !o.u || !(o.f === null || isStr(o.f))) return null;
  const n = o.n as Record<string, unknown> | undefined;
  const display = n && isStr(n.email) && isStr(n.fullName) && (n.phone === null || isStr(n.phone)) ? { email: n.email, fullName: n.fullName, phone: n.phone as string | null } : undefined;
  return { in: 1, t: o.t, u: o.u, f: o.f as string | null, n: display };
}

const RETRIES = 3;
const realDelay = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export function createSessionStore(ports: { secure: KV | null; plain: KV; /** pause between read retries; tests pass a no-op */ delay?: (ms: number) => Promise<void> }): SessionStore {
  const { secure, plain } = ports;
  const delay = ports.delay ?? realDelay;
  const rec: KV = secure ?? plain; // where the record lives
  let chain: Promise<unknown> = Promise.resolve();

  // one operation at a time, in call order: a clear right after a save must win
  function run<T>(fn: () => Promise<T>): Promise<T> {
    const p = chain.then(fn);
    chain = p.catch(() => {});
    return p;
  }

  const attempt = async (fn: () => Promise<void>): Promise<boolean> => {
    try {
      await fn();
      return true;
    } catch {
      return false;
    }
  };
  const retry = async (fn: () => Promise<void>): Promise<boolean> => {
    for (let i = 0; i < RETRIES; i++) if (await attempt(fn)) return true;
    return false;
  };

  async function readRecord(): Promise<{ ok: true; value: string | null } | { ok: false }> {
    for (let i = 0; i < RETRIES; i++) {
      try {
        return { ok: true, value: await rec.get(KEYS.record) };
      } catch {
        if (i < RETRIES - 1) await delay(120 * (i + 1));
      }
    }
    return { ok: false };
  }

  async function cleanupOld(): Promise<void> {
    await Promise.all([
      ...OLD_PLAIN_KEYS.map((k) => attempt(() => plain.remove(k))),
      ...(secure ? OLD_SECURE_KEYS.map((k) => attempt(() => secure.remove(k))) : []),
    ]);
  }

  async function readCache(userId: string): Promise<{ user: UserDto | null; memberships: MembershipDto[] }> {
    try {
      const raw = await plain.get(KEYS.cache);
      const c = raw ? (JSON.parse(raw) as { userId?: unknown; user?: unknown; memberships?: unknown }) : null;
      // used only for the user the record names; anything else is ignored
      if (c && c.userId === userId && Array.isArray(c.memberships)) {
        const u = c.user as UserDto | undefined;
        return { user: u && u.id === userId ? u : null, memberships: c.memberships as MembershipDto[] };
      }
    } catch {
      /* the cache is optional */
    }
    return { user: null, memberships: [] };
  }

  return {
    load: () =>
      run(async (): Promise<LoadResult> => {
        try {
          const r = await readRecord();
          void cleanupOld(); // best effort on every start; never read
          if (!r.ok) return { status: 'unreadable' };
          if (r.value === null) return { status: 'none' };
          const parsed = parseRecord(r.value);
          if (!parsed) {
            await retry(() => rec.remove(KEYS.record)); // confirmed corrupt: clean login
            return { status: 'none' };
          }
          if (parsed.in === 0) {
            await attempt(() => rec.remove(KEYS.record)); // finish a logout whose delete had failed
            return { status: 'none' };
          }
          const cache = await readCache(parsed.u);
          const user: UserDto = parsed.n ? { id: parsed.u, ...parsed.n } : (cache.user ?? { id: parsed.u, email: '', fullName: '', phone: null });
          return { status: 'session', session: { token: parsed.t, user, memberships: cache.memberships, farmId: parsed.f } };
        } catch {
          return { status: 'unreadable' };
        }
      }),

    save: (s) =>
      run(async () => {
        try {
          const base = { v: 3, in: 1, t: s.token, u: s.user.id, f: s.farmId };
          const withUser = JSON.stringify({ ...base, n: { email: s.user.email, fullName: s.user.fullName, phone: s.user.phone } });
          // display data is a convenience: it goes into the record only when the whole record fits
          const json = !secure || utf8Bytes(withUser) <= MAX_SECURE_BYTES ? withUser : JSON.stringify(base);
          if (secure && utf8Bytes(json) > MAX_SECURE_BYTES) return false;
          const ok = await attempt(async () => {
            await rec.set(KEYS.record, json);
            if ((await rec.get(KEYS.record)) !== json) throw new Error('read-back mismatch');
          });
          if (!ok) return false;
          await attempt(() => plain.set(KEYS.cache, JSON.stringify({ userId: s.user.id, user: s.user, memberships: s.memberships })));
          return true;
        } catch {
          return false;
        }
      }),

    saveFollowing: (s) =>
      run(async () => {
        try {
          let raw: string | null;
          try {
            raw = await rec.get(KEYS.record);
          } catch {
            return 'failed'; // cannot tell whose record it is: write nothing
          }
          const cur = raw === null ? null : parseRecord(raw);
          if (!cur || cur.in !== 1 || cur.u !== s.user.id || cur.t !== s.token) return 'stale';
          const base = { v: 3, in: 1, t: s.token, u: s.user.id, f: s.farmId };
          const withUser = JSON.stringify({ ...base, n: { email: s.user.email, fullName: s.user.fullName, phone: s.user.phone } });
          const json = !secure || utf8Bytes(withUser) <= MAX_SECURE_BYTES ? withUser : JSON.stringify(base);
          if (secure && utf8Bytes(json) > MAX_SECURE_BYTES) return 'failed';
          const ok = await attempt(async () => {
            await rec.set(KEYS.record, json);
            if ((await rec.get(KEYS.record)) !== json) throw new Error('read-back mismatch');
          });
          if (!ok) return 'failed';
          await attempt(() => plain.set(KEYS.cache, JSON.stringify({ userId: s.user.id, user: s.user, memberships: s.memberships })));
          return 'written';
        } catch {
          return 'failed';
        }
      }),

    clear: () =>
      run(async () => {
        try {
          const overwritten = await retry(() => rec.set(KEYS.record, SIGNED_OUT));
          const deleted = await retry(() => rec.remove(KEYS.record));
          await attempt(() => plain.remove(KEYS.cache)); // not identity, but no reason to keep it
          return { durable: overwritten || deleted };
        } catch {
          return { durable: false };
        }
      }),
  };
}
