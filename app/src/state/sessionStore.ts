import type { MembershipDto, UserDto } from '../types';

// Where the signed-in session lives.
//  native: the token alone in the secure store (Android Keystore), everything else (user, farms, chosen farm)
//          in plain storage. SecureStore values are small, so nothing big goes there.
//  web:    one JSON value in plain storage, exactly as before (SecureStore has no web support).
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
  /** secure store: the token only */
  token: 'qamqor.session.token.v2',
  /** secure store: random non-secret id of the session; the snapshot carries the same id */
  bind: 'qamqor.session.bind.v2',
  /** plain storage: session without the token */
  snapshot: 'qamqor.session.snapshot.v2',
  /** old plain-storage copy holding the token; the only key used on web */
  legacy: 'qamqor.session.v1',
  /** durable "signed out" marker (plain storage and, on native, the secure store). load() honours it before anything else,
   *  so a deletion that failed during logout cannot bring the session back. A new login removes it after its own save. */
  signedOut: 'qamqor.session.signedout.v2',
} as const;

/** SecureStore keeps small values; a documented safe size is 2048 bytes */
export const MAX_SECURE_BYTES = 2048;

/** What load() found. `unreadable` = a store could not be read right now: nothing is deleted, the caller may retry or offer login. */
export type LoadResult =
  | { status: 'session'; session: StoredSession; /** stored before bindings existed: must be confirmed by /auth/me, then bind() */ unbound: boolean }
  | { status: 'none' }
  | { status: 'unreadable' };

export interface ClearResult {
  /** every copy was deleted */
  complete: boolean;
  /** the signed-out marker was written somewhere */
  marked: boolean;
  /** a restart cannot bring the session back: complete or marked. false = tell the user. */
  durable: boolean;
}

export interface SessionStore {
  /** the stored session with its state; never throws */
  loadResult(): Promise<LoadResult>;
  /** a restored session or null (nothing, signed out, damaged or unreadable). Never throws. */
  load(): Promise<StoredSession | null>;
  /** false when the session could not be stored; it then lives in memory only. Never throws. */
  save(s: StoredSession): Promise<boolean>;
  /** writes the binding for an unbound record whose user was confirmed by the server */
  bind(s: StoredSession): Promise<boolean>;
  /** signs out durably: marker first, then every copy removed (each retried). Never throws. */
  clear(): Promise<ClearResult>;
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

type Snapshot = Omit<StoredSession, 'token'> & { bind?: string };

function isSnapshot(v: unknown): v is Snapshot {
  if (!v || typeof v !== 'object') return false;
  const o = v as Record<string, unknown>;
  const u = o.user as Record<string, unknown> | null;
  return (
    !!u &&
    typeof u === 'object' &&
    typeof u.id === 'string' &&
    Array.isArray(o.memberships) &&
    (o.farmId === null || typeof o.farmId === 'string')
  );
}

function parse(raw: string | null): unknown {
  if (raw == null) return undefined;
  try {
    return JSON.parse(raw);
  } catch {
    return undefined;
  }
}

function parseLegacy(raw: string | null): StoredSession | null {
  const v = parse(raw);
  if (!isSnapshot(v)) return null;
  const token = (v as { token?: unknown }).token;
  if (typeof token !== 'string' || !token) return null;
  return { token, user: v.user, memberships: v.memberships, farmId: v.farmId };
}

const RETRIES = 3;
const realDelay = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

type Read = { ok: true; value: string | null } | { ok: false };

export function createSessionStore(ports: { secure: KV | null; plain: KV; /** pause between read retries; tests pass a no-op */ delay?: (ms: number) => Promise<void> }): SessionStore {
  const { secure, plain } = ports;
  const delay = ports.delay ?? realDelay;
  let chain: Promise<unknown> = Promise.resolve();
  let writtenToken: string | null = null; // token known to be in the secure store
  let writtenBind: string | null = null; // its binding id; null for a session stored before bindings existed
  let legacyChecked = false; // true only after the legacy copy was really deleted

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

  /** a removal tried a few times */
  const removeRetry = async (fn: () => Promise<void>): Promise<boolean> => {
    for (let i = 0; i < RETRIES; i++) if (await attempt(fn)) return true;
    return false;
  };

  /** a read that is tried a few times: a transient error is not "missing" */
  async function read(kv: KV, key: string): Promise<Read> {
    for (let i = 0; i < RETRIES; i++) {
      try {
        return { ok: true, value: await kv.get(key) };
      } catch {
        if (i < RETRIES - 1) await delay(120 * (i + 1));
      }
    }
    return { ok: false };
  }

  async function writeToken(token: string): Promise<boolean> {
    if (!secure || utf8Bytes(token) > MAX_SECURE_BYTES) return false;
    if (writtenToken === token) return true;
    const ok = await attempt(async () => {
      await secure.set(KEYS.token, token);
      if ((await secure.get(KEYS.token)) !== token) throw new Error('read-back mismatch');
    });
    if (ok) writtenToken = token;
    return ok;
  }

  const snapshotJson = (s: StoredSession, bind: string | null) =>
    JSON.stringify({
      user: s.user,
      memberships: s.memberships,
      farmId: s.farmId,
      ...(bind ? { bind } : {}),
    } satisfies Snapshot);

  // the binding id is random and says nothing about the token; it only has to differ between logins
  const newBind = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;

  // A new login is written in an order where every interruption leaves the three values (snapshot id, token, keystore id)
  // disagreeing, and load() then returns null instead of a mix of two users:
  //   1. snapshot with the new id   (old token + old id: disagree)
  //   2. token                      (new token + old id: disagree)
  //   3. keystore id                (all agree)
  async function writeLogin(sec: KV, s: StoredSession): Promise<boolean> {
    if (utf8Bytes(s.token) > MAX_SECURE_BYTES) return false;
    const bind = newBind();
    if (!(await attempt(() => plain.set(KEYS.snapshot, snapshotJson(s, bind))))) return false;
    writtenToken = null;
    writtenBind = null;
    if (!(await writeToken(s.token))) return false;
    if (!(await attempt(() => sec.set(KEYS.bind, bind)))) return false;
    writtenBind = bind;
    return true;
  }

  async function removeAll(): Promise<boolean> {
    writtenToken = null;
    writtenBind = null;
    const tries: Promise<boolean>[] = [
      removeRetry(() => plain.remove(KEYS.snapshot)),
      removeRetry(() => plain.remove(KEYS.legacy)),
    ];
    if (secure) {
      const s = secure;
      tries.push(removeRetry(() => s.remove(KEYS.token)));
      tries.push(removeRetry(() => s.remove(KEYS.bind)));
    }
    return (await Promise.all(tries)).every(Boolean);
  }

  /** the signed-out marker: written to every store that takes it; true when at least one did */
  async function writeMarker(): Promise<boolean> {
    const r = await Promise.all([
      attempt(() => plain.set(KEYS.signedOut, '1')),
      secure ? attempt(() => secure.set(KEYS.signedOut, '1')) : Promise.resolve(false),
    ]);
    return r.some(Boolean);
  }
  /** a new login removes the marker only after its own save; false when it could not be removed */
  async function clearMarker(): Promise<boolean> {
    const r = await Promise.all([removeRetry(() => plain.remove(KEYS.signedOut)), secure ? removeRetry(() => secure.remove(KEYS.signedOut)) : Promise.resolve(true)]);
    return r.every(Boolean);
  }
  /** 'yes' (any store has it) | 'no' (a store answered and none has it) | 'unknown' (no store could be read).
   *  Residual risk: a marker that only the keystore holds (plain storage refused it) is missed while the keystore cannot be read. */
  async function markerState(): Promise<'yes' | 'no' | 'unknown'> {
    const reads = [await read(plain, KEYS.signedOut)];
    if (secure) reads.push(await read(secure, KEYS.signedOut));
    if (reads.some((r) => r.ok && r.value != null)) return 'yes';
    return reads.every((r) => !r.ok) ? 'unknown' : 'no';
  }

  async function loadWeb(): Promise<LoadResult> {
    const m = await markerState();
    if (m === 'unknown') return { status: 'unreadable' };
    if (m === 'yes') {
      await removeRetry(() => plain.remove(KEYS.legacy));
      return { status: 'none' };
    }
    const r = await read(plain, KEYS.legacy);
    if (!r.ok) return { status: 'unreadable' };
    const s = parseLegacy(r.value);
    if (!s && r.value != null) await attempt(() => plain.remove(KEYS.legacy)); // confirmed corrupt
    return s ? { status: 'session', session: s, unbound: false } : { status: 'none' };
  }

  async function loadNative(sec: KV): Promise<LoadResult> {
    // 0. signed out: nothing below may bring a session back, least of all the legacy copy
    const m = await markerState();
    if (m === 'unknown') return { status: 'unreadable' };
    if (m === 'yes') {
      await removeAll();
      return { status: 'none' };
    }

    // 1. new location. A read error is not "missing": nothing is deleted on it.
    const tok = await read(sec, KEYS.token);
    let unreadable = !tok.ok;
    if (tok.ok && tok.value) {
      const snapR = await read(plain, KEYS.snapshot);
      const bindR = await read(sec, KEYS.bind);
      if (!snapR.ok || !bindR.ok) {
        unreadable = true;
      } else {
        const snap = parse(snapR.value);
        const snapBind = isSnapshot(snap) ? (snap.bind ?? null) : null;
        // both ids absent = stored before bindings existed; otherwise they must be equal
        if (isSnapshot(snap) && snapBind === bindR.value) {
          writtenToken = tok.value;
          writtenBind = bindR.value;
          // a plaintext copy left from the old version is finished off on every start, not only during a migration
          legacyChecked = await attempt(() => plain.remove(KEYS.legacy));
          return {
            status: 'session',
            session: { token: tok.value, user: snap.user, memberships: snap.memberships, farmId: snap.farmId },
            unbound: bindR.value === null,
          };
        }
        // confirmed: damaged or the three values disagree -> falls through; leftovers are removed below if nothing else is found
      }
    }

    // 2. old plain-storage copy: migrate once
    const legR = await read(plain, KEYS.legacy);
    if (!legR.ok) unreadable = true;
    const old = legR.ok ? parseLegacy(legR.value) : null;
    if (old) {
      // bound and written like a login; the copy is deleted only after that succeeded (the next start tries again otherwise)
      if (!unreadable && (await writeLogin(sec, old))) {
        legacyChecked = await attempt(() => plain.remove(KEYS.legacy));
      }
      return { status: 'session', session: old, unbound: false };
    }

    // 3. nothing usable. If a read failed we do not know that: keep everything.
    if (unreadable) return { status: 'unreadable' };
    await removeAll();
    return { status: 'none' };
  }

  const loadResult = () =>
    run(async (): Promise<LoadResult> => {
      try {
        return secure ? await loadNative(secure) : await loadWeb();
      } catch {
        return { status: 'unreadable' };
      }
    });

  return {
    loadResult,
    load: async () => {
      const r = await loadResult();
      return r.status === 'session' ? r.session : null;
    },

    save: (s) =>
      run(async () => {
        try {
          if (!secure) {
            if (!(await attempt(() => plain.set(KEYS.legacy, JSON.stringify(s))))) return false;
            return await clearMarker();
          }
          if (writtenToken !== s.token) {
            // another login: see writeLogin. Whatever fails, nothing of the previous user may stay restorable.
            if (!(await writeLogin(secure, s))) {
              await removeAll();
              return false;
            }
          } else if (!(await attempt(() => plain.set(KEYS.snapshot, snapshotJson(s, writtenBind))))) {
            return false; // same login, only the snapshot (farm choice) is older: still one consistent session
          }
          if (!legacyChecked) legacyChecked = await attempt(() => plain.remove(KEYS.legacy));
          // the login is stored: only now may a leftover "signed out" marker go
          return await clearMarker();
        } catch {
          return false;
        }
      }),

    bind: (s) =>
      run(async () => {
        try {
          if (!secure || writtenBind !== null) return writtenBind !== null; // nothing to bind, or already bound
          return await writeLogin(secure, s);
        } catch {
          return false;
        }
      }),

    clear: () =>
      run(async (): Promise<ClearResult> => {
        legacyChecked = false;
        try {
          const marked = await writeMarker(); // first: if the process dies in the middle of the deletions, the restart is still signed out
          const complete = await removeAll();
          return { complete, marked, durable: complete || marked };
        } catch {
          return { complete: false, marked: false, durable: false };
        }
      }),
  };
}
