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
} as const;

/** SecureStore keeps small values; a documented safe size is 2048 bytes */
export const MAX_SECURE_BYTES = 2048;

export interface SessionStore {
  /** a restored session, or null (nothing stored, damaged, unreadable). Never throws. */
  load(): Promise<StoredSession | null>;
  /** false when the session could not be stored; it then lives in memory only. Never throws. */
  save(s: StoredSession): Promise<boolean>;
  /** removes every copy; false when something could not be removed. Never throws. */
  clear(): Promise<boolean>;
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

export function createSessionStore(ports: { secure: KV | null; plain: KV }): SessionStore {
  const { secure, plain } = ports;
  let chain: Promise<unknown> = Promise.resolve();
  let writtenToken: string | null = null; // token known to be in the secure store
  let writtenBind: string | null = null; // its binding id; null for a session stored before bindings existed
  let legacyChecked = false;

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

  async function readBind(sec: KV): Promise<string | null> {
    try {
      return await sec.get(KEYS.bind);
    } catch {
      return null;
    }
  }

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
      attempt(() => plain.remove(KEYS.snapshot)),
      attempt(() => plain.remove(KEYS.legacy)),
    ];
    if (secure) {
      const s = secure;
      // one retry: a token left behind would bring the session back after logout
      tries.push(attempt(() => s.remove(KEYS.token)).then((ok) => ok || attempt(() => s.remove(KEYS.token))));
      tries.push(attempt(() => s.remove(KEYS.bind)).then((ok) => ok || attempt(() => s.remove(KEYS.bind))));
    }
    return (await Promise.all(tries)).every(Boolean);
  }

  async function loadWeb(): Promise<StoredSession | null> {
    let raw: string | null = null;
    try {
      raw = await plain.get(KEYS.legacy);
    } catch {
      return null;
    }
    const s = parseLegacy(raw);
    if (!s && raw != null) await attempt(() => plain.remove(KEYS.legacy));
    return s;
  }

  async function loadNative(sec: KV): Promise<StoredSession | null> {
    // 1. new location
    let token: string | null = null;
    try {
      token = await sec.get(KEYS.token);
    } catch {
      token = null; // keystore unreadable: treated as empty, the legacy copy may still save the session
    }
    if (token) {
      let snap: unknown;
      try {
        snap = parse(await plain.get(KEYS.snapshot));
      } catch {
        snap = undefined;
      }
      const bind = await readBind(sec);
      const snapBind = isSnapshot(snap) ? (snap.bind ?? null) : null;
      // both ids absent = stored before bindings existed (accepted); otherwise they must be equal
      if (isSnapshot(snap) && snapBind === bind) {
        writtenToken = token;
        writtenBind = bind;
        return { token, user: snap.user, memberships: snap.memberships, farmId: snap.farmId };
      }
    }
    // 2. old plain-storage copy: migrate once
    let raw: string | null = null;
    try {
      raw = await plain.get(KEYS.legacy);
    } catch {
      raw = null;
    }
    const old = parseLegacy(raw);
    if (old) {
      // the copy is deleted only after the token is verified in the keystore and the snapshot is written;
      // otherwise it stays and the next start tries again. The user stays signed in either way.
      if ((await writeToken(old.token)) && (await attempt(() => plain.set(KEYS.snapshot, snapshotJson(old, null))))) {
        await attempt(() => plain.remove(KEYS.legacy));
        legacyChecked = true;
      }
      return old;
    }
    // 3. nothing usable: remove the leftovers so the login screen is clean
    await removeAll();
    return null;
  }

  return {
    load: () =>
      run(async () => {
        try {
          return secure ? await loadNative(secure) : await loadWeb();
        } catch {
          return null;
        }
      }),

    save: (s) =>
      run(async () => {
        try {
          if (!secure) return await attempt(() => plain.set(KEYS.legacy, JSON.stringify(s)));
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
          return true;
        } catch {
          return false;
        }
      }),

    clear: () =>
      run(async () => {
        legacyChecked = false;
        try {
          return await removeAll();
        } catch {
          return false;
        }
      }),
  };
}
